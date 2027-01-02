/**
 * A post that asks Monty says what happens without an answer (question-line.ts),
 * and the send path that asks it (outbound.ts, runReply).
 *
 * Brief: agents/Grady/design/BRIEF-a-question-says-what-happens-without-an-answer-2026-12-22.
 * Nothing here calls Telegram or the live promise-store: the last three cases run
 * its script on a throwaway database. The real server.ts is
 * run over a stub Bot API in post-notes.test.ts, "end to end, question".
 */

import { test, expect } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { spawnOutput } from './invite-excuse.ts'
import { MAX_CHUNK_LIMIT, runReply } from './outbound.ts'
import {
  asks, BECAUSE, checkQuestion, fileAskQueue, FLEET_CHAT, lineFor, MISSING, QUEUE_FOR_MS, readChoice, recordWaits, STOPPED_MAX,
  sweepAskQueue, waitId, withoutLine, type AskPost, type QuestionDeps, type Stopped,
} from './question-line.ts'

const ROSTER = ['Vera', 'Werner', 'Maya', 'Taiichi', 'Grady', 'Brody', 'Page']
const NOW = Date.parse('2026-12-23T02:00:05.500Z')
const HIS = 'https://t.me/c/4286764447/9647/13091'
const STOP = { act: 'the letter to Karl', because: ['his name'], his_words: HIS }
const button = (b: object) => ({ inline_keyboard: [[{ text: 'Yes', ...b }]] })

type Call = string[]
type Answer = { rc?: number; stdout?: string; stderr?: string }
/** A promise-store that answers each verb as told; anything not told is a success. */
function rig(o: { store?: (argv: Call) => Answer | undefined; roster?: string[] | undefined; now?: { at: number }; tellRc?: number } = {}) {
  const calls: Call[] = []
  const errs: string[] = []
  const lines: Array<Record<string, unknown>> = []
  const told: Array<{ subject: string; body: string }> = []
  let queued: AskPost[] = []
  const now = o.now ?? { at: NOW }
  const deps: QuestionDeps = {
    agent: 'Grady',
    roster: () => ('roster' in o ? o.roster : ROSTER),
    run: async argv => { calls.push(argv); return { rc: 0, stdout: '', stderr: '', truncated: false, ...o.store?.(argv) } },
    queue: { load: () => structuredClone(queued), save: p => { queued = structuredClone(p) } },
    tell: async (subject, body) => { told.push({ subject, body }); return { rc: o.tellRc ?? 0, stderr: 'no' } },
    tee: e => { lines.push(e) },
    now: () => now.at,
    stderr: l => { errs.push(l) },
  }
  const verbs = () => calls.map(c => c[1])
  return { deps, calls, errs, lines, told, now, verbs, queued: () => queued }
}

/** A reply through the real send path, over a stub API. */
async function reply(r: ReturnType<typeof rig>, args: Record<string, unknown>, limit?: number) {
  const sent: Array<{ text: string; other?: Record<string, any> }> = []
  let id = 13200
  const send = async () => ({ message_id: id++ })
  const api = { sendMessage: async (_c: string, text: string, other?: Record<string, unknown>) => { sent.push({ text, other }); return { message_id: id++, text } }, sendPhoto: send, sendDocument: send }
  let error: string | undefined
  let result = ''
  try {
    result = (await runReply(
      { api, loadAccess: () => (limit ? { textChunkLimit: limit } : {}), assertAllowedChat: () => {}, assertSendable: () => {}, stopTyping: () => {}, question: a => checkQuestion(r.deps, a) },
      { chat_id: FLEET_CHAT, message_thread_id: 9647, ...args },
    )).content[0].text
  } catch (e) { error = (e as Error).message }
  return { sent, error, result }
}
const flag = (argv: Call, name: string): string | undefined => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1] }

// --- does it ask? ---------------------------------------------------------------------

const asked = (text: string, o: { md?: boolean; reply_markup?: unknown; chat_id?: string } = {}) =>
  asks({ chat_id: FLEET_CHAT, text, md: false, ...o }, 'Grady', ROSTER)

test('question, asks: a question mark in the agent’s own words, or a callback button alone; a copy button alone is not one', () => {
  expect(asked('Send it?')).toBe(true)
  expect(asked('Send it.')).toBe(false)
  expect(asked('Done.', { reply_markup: button({ callback_data: 'yes' }) })).toBe(true)
  expect(asked('Done.', { reply_markup: button({ copy_text: { text: 'ls' } }) })).toBe(false)
  expect(asked('Send it?', { chat_id: '-100999' })).toBe(false)
})

test('question, asks: a question mark in a link’s address is not a question, and one after the link is', () => {
  expect(asked('Here: https://mail.google.com/mail/?authuser=x#all/1')).toBe(false)
  expect(asked('Here: mail.google.com/mail/?authuser=x')).toBe(false)
  expect(asked('[the draft](https://a.b/c?d=1)\\.', { md: true })).toBe(false)
  expect(asked('Did you see https://a.b/c?')).toBe(true)
  expect(asked('[ready?](https://a.b/c)', { md: true })).toBe(true)
})

test('question, asks: a question mark in code is not a question', () => {
  expect(asked('Run `ls a?.txt` now.')).toBe(false)
  expect(asked('```\nwhat?\n```\nThat is the log.')).toBe(false)
  // An escaped backtick opens no code.
  expect(asked('a \\` b? c \\`', { md: true })).toBe(true)
})

test('question, asks: a question mark in quoted text is not a question, in each kind of quote', () => {
  for (const q of ['You wrote "ready?" and I am.', 'You wrote “is it\nready?” and I am.', 'You wrote ‘isn’t it ready?’ and I am.', "You wrote 'isn't it ready?' and I am.", '> ready?\nI am.']) expect(`${q}: ${asked(q)}`).toBe(`${q}: false`)
  // An apostrophe opens no quote.
  expect(asked("It's Vera's. Isn't it the client's?")).toBe(true)
  expect(asked('You wrote "go". Which one?')).toBe(true)
})

test('question, asks: a post that tags another agent and has no button is for that agent; his own tag, or a button, is not that', () => {
  expect(asked('@Vera is it filed?')).toBe(false)
  expect(asked('@MK_VeraBot is it filed?')).toBe(false)
  expect(asked('@MK\\_VeraBot is it filed?', { md: true })).toBe(false)
  expect(asked('@Grady is it filed?')).toBe(true)
  expect(asked('@monty is it filed?')).toBe(true)
  expect(asked('@Vera is it filed?', { reply_markup: button({ callback_data: 'yes' }) })).toBe(true)
})

// --- the three choices ------------------------------------------------------------------

test('question, refused: with no choice nothing is sent, and the error gives the three in three lines', async () => {
  const r = rig()
  const got = await reply(r, { text: 'Send it?' })
  expect(got.error).toBe(MISSING)
  expect(got.sent).toEqual([])
  expect(MISSING.split('\n').slice(1).map(l => l.split(':')[0])).toEqual(['doing', 'stopped', 'nothing_waits'])
  expect(r.calls).toEqual([])
  expect(r.lines).toEqual([])
  // Sent again with one, it goes out.
  expect((await reply(r, { text: 'Send it?', without_answer: { nothing_waits: true } })).sent.map(s => s.text)).toEqual(['Send it?'])
})

test('question, doing: the line goes on the end, once, and it opens no wait', async () => {
  const r = rig()
  const got = await reply(r, { text: 'Is blue right?', without_answer: { doing: 'the blue one.' } })
  expect(got.sent.map(s => s.text)).toEqual(["Is blue right?\n\nI'm doing the blue one now. Tell me if you want it changed."])
  expect(got.result).toBe('sent (id: 13200)')
  expect(r.calls).toEqual([])
})

test('question, stopped: each reason in plain words, who else waits, and up to three', () => {
  for (const [name, said] of Object.entries(BECAUSE)) {
    const c = readChoice({ stopped: { ...STOP, because: name } })
    expect(c.ok && lineFor(c.choice, false)).toBe(`Stopped until you answer: the letter to Karl, because ${said}.`)
  }
  const c = readChoice({ stopped: [{ ...STOP, because: ['his name', 'money'], also_waiting: 'Karl' }, { ...STOP, act: 'the wire' }] })
  expect(c.ok && lineFor(c.choice, false)).toBe("Stopped until you answer: the letter to Karl, because it goes out in your name and it's your money. Also waiting: Karl.\nStopped until you answer: the wire, because it goes out in your name.")
  expect(readChoice({ stopped: Array(STOPPED_MAX).fill(STOP) }).ok).toBe(true)
  expect(readChoice({ stopped: Array(STOPPED_MAX + 1).fill(STOP) }).ok).toBe(false)
})

test('question, doing with stopped: both lines', () => {
  const c = readChoice({ doing: 'the other pages', stopped: STOP })
  expect(c.ok && lineFor(c.choice, false)).toBe("I'm doing the other pages now. Tell me if you want it changed.\nStopped until you answer: the letter to Karl, because it goes out in your name.")
})

test('question, refused: nothing_waits with another, an unknown one, an empty one, and a stopped that lacks a part', async () => {
  const bad: Array<[unknown, string]> = [
    [{ nothing_waits: true, doing: 'x' }, 'nothing_waits goes alone'],
    [{ nothing_waits: false }, 'nothing_waits is true or left out'],
    [{ later: 'x' }, 'no choice "later"'],
    [{}, 'without_answer is empty'],
    ['soon', 'not an object'],
    [{ doing: ' ' }, 'doing is empty'],
    [{ stopped: [] }, 'stopped is empty'],
    [{ stopped: { ...STOP, act: '' } }, 'needs act'],
    [{ stopped: { ...STOP, because: ['he is busy'] } }, '"he is busy" is not a reason'],
    [{ stopped: { ...STOP, because: [] } }, 'needs because'],
    [{ stopped: { ...STOP, because: ['money', 'his name', 'hard to undo'] } }, 'needs because'],
    [{ stopped: { ...STOP, because: ['his taste'] } }, '"his taste" is not a reason a question stops on him. A choice that can be changed later is not his to make first'],
    [{ stopped: { ...STOP, because: ['his taste', 'money'] } }, '"his taste" is not a reason'],
    [{ stopped: { ...STOP, his_words: '' } }, 'needs his_words'],
    [{ stopped: { ...STOP, who: 'Karl' } }, 'no "who"'],
  ]
  for (const [without_answer, why] of bad) {
    // The same whether or not the post asks.
    for (const text of ['Send it?', 'Sent.']) {
      const got = await reply(rig(), { text, without_answer })
      expect(got.sent).toEqual([])
      expect(got.error).toContain(why)
      expect(got.error!.split('\n').length).toBe(4)
    }
  }
})

test('question, a post that does not ask may leave it out, and one that gives it is accepted', async () => {
  const r = rig()
  expect((await reply(r, { text: 'Sent.' })).sent.map(s => s.text)).toEqual(['Sent.'])
  expect(r.lines).toEqual([])
  expect((await reply(r, { text: 'Sent.', without_answer: { doing: 'the next' } })).sent[0].text).toContain("I'm doing the next now.")
})

test('question, his words: a false link is refused by name, and nothing is sent', async () => {
  const r = rig({ store: a => a[1] === 'check-his-words' ? { rc: 2, stderr: `${HIS}: sent by MK_GradyBot, not Monty. It must be the link to a message HE sent\n` } : undefined })
  const got = await reply(r, { text: 'Send it?', without_answer: { stopped: STOP } })
  expect(got.sent).toEqual([])
  expect(got.error).toContain('sent by MK_GradyBot, not Monty')
  expect(r.verbs()).toEqual(['check-his-words'])
})

test('question, where it cannot tell the post goes out: his words unchecked, no roster, and a check that throws', async () => {
  for (const rc of [3, 75, 124, 127]) {
    const r = rig({ store: a => a[1] === 'check-his-words' ? { rc, stderr: 'no log' } : undefined })
    expect((await reply(r, { text: 'Send it?', without_answer: { stopped: STOP } })).sent.length).toBe(1)
    expect(r.errs.join('')).toContain('could not be checked, so the post goes out')
  }
  const blind = rig({ roster: undefined })
  expect((await reply(blind, { text: '@Vera ready?' })).sent.length).toBe(1)
  expect(blind.errs.join('')).toContain('could not read the roster')
  // A button needs no roster.
  expect((await reply(blind, { text: 'Go.', reply_markup: button({ callback_data: 'y' }) })).error).toBe(MISSING)
  const broken = rig()
  broken.deps.roster = () => { throw new Error('broke') }
  expect((await reply(broken, { text: 'Send it?' })).sent.length).toBe(1)
  expect(broken.errs.join('')).toContain('the question check failed, so the post goes out')
})

test('question, a server that hands no check refuses nothing', async () => {
  const api = { sendMessage: async (_c: string, text: string) => ({ message_id: 1, text }) } as never
  const r = await runReply({ api, loadAccess: () => ({}), assertAllowedChat: () => {}, assertSendable: () => {}, stopTyping: () => {} }, { chat_id: FLEET_CHAT, text: 'Send it?' })
  expect(r.content[0].text).toBe('sent (id: 1)')
})

test('question, MarkdownV2: the line is escaped, and plain text is not', async () => {
  const stopped = { ...STOP, act: 'v1.2 (the_new-one)!' }
  const md = await reply(rig(), { text: '*Ready?*', format: 'markdownv2', without_answer: { stopped } })
  expect(md.sent[0].text).toBe('*Ready?*\n\nStopped until you answer: v1\\.2 \\(the\\_new\\-one\\)\\!, because it goes out in your name\\.')
  const plain = await reply(rig(), { text: 'Ready?', without_answer: { stopped } })
  expect(plain.sent[0].text).toBe('Ready?\n\nStopped until you answer: v1.2 (the_new-one)!, because it goes out in your name.')
})

test('question, length: a post near Telegram’s limit keeps its text whole and the line whole, in a message of its own', async () => {
  const line = "I'm doing it now. Tell me if you want it changed."
  const fits = 'x'.repeat(MAX_CHUNK_LIMIT - line.length - 3) + '?'
  expect((await reply(rig(), { text: fits, without_answer: { doing: 'it' } })).sent.map(s => s.text)).toEqual([`${fits}\n\n${line}`])
  const over = `x${fits}`
  const got = await reply(rig(), { text: over, reply_markup: button({ callback_data: 'y' }), without_answer: { doing: 'it' } })
  expect(got.sent.map(s => s.text)).toEqual([over, line])
  // The buttons stay on the first.
  expect(got.sent.map(s => !!s.other?.reply_markup)).toEqual([true, false])
  const long = await reply(rig(), { text: 'a '.repeat(3000) + '?', without_answer: { doing: 'it' } })
  expect(long.sent.every(s => s.text.length <= MAX_CHUNK_LIMIT)).toBe(true)
  expect(long.sent[long.sent.length - 1].text).toEndWith(line)
})

test('question, the log: one line for each post that says it, with the choice, its contents and the message id', async () => {
  const r = rig()
  await reply(r, { text: 'Send it?', without_answer: { doing: 'the rest', stopped: STOP } })
  await reply(r, { text: 'Do I have it?', without_answer: { nothing_waits: true } })
  expect(r.lines).toEqual([
    { ts: new Date(NOW).toISOString(), dir: 'ask', type: 'ask', chat_id: FLEET_CHAT, thread_id: 9647, agent: 'Grady', sent_as: 13200, choice: 'doing+stopped', without_answer: { doing: 'the rest', stopped: [STOP] }, text: 'Send it?' },
    expect.objectContaining({ choice: 'nothing_waits', without_answer: { nothing_waits: true }, text: 'Do I have it?' }),
  ])
})

// --- the wait ---------------------------------------------------------------------------

test('question, stopped opens the wait: after the post, with every part, and the result names the row', async () => {
  const r = rig()
  const got = await reply(r, { text: 'Send it?', without_answer: { stopped: { ...STOP, also_waiting: 'Karl', document: '/Users/monty/WIP/a.md', recommendation: 'send it' } } })
  expect(r.verbs()).toEqual(['check-his-words', 'open'])
  const open = r.calls[1]
  const id = flag(open, '--id')!
  expect(id).toMatch(/^20261223T020005Z-W\d{2}$/)
  expect(got.result).toBe(`sent (id: 13200)\nopened your wait ${id} on Monty, on Page's list`)
  expect(Object.fromEntries(['type', 'principal', 'authored-by', 'given-to', 'link', 'summary', 'act', 'because', 'his-words', 'also-waiting', 'document', 'recommendation'].map(k => [k, flag(open, `--${k}`)]))).toEqual({
    'type': 'wait', 'principal': 'Grady', 'authored-by': 'Grady', 'given-to': 'Monty', 'link': 'https://t.me/c/4286764447/9647/13200',
    'summary': 'the letter to Karl', 'act': 'the letter to Karl', 'because': 'his name', 'his-words': HIS, 'also-waiting': 'Karl', 'document': '/Users/monty/WIP/a.md', 'recommendation': 'send it',
  })
  // Never shown to him.
  expect(got.sent[0].text).not.toContain('WIP')
})

const POST: AskPost = { chat_id: FLEET_CHAT, thread_id: 9647, message_id: 13200, at: new Date(NOW).toISOString(), text: 'Send it?', stopped: [{ ...STOP, because: ['his name'] } as Stopped] }
const row = (id: string, message_id: number, over: object = {}) => JSON.stringify({ id, principal: 'Grady', link: `https://t.me/c/4286764447/9647/${message_id}`, act: 'the letter', ...over })

test('question, a reply to an ask with an open wait of this agent’s updates that row and opens no second', async () => {
  const list = [row('OLD', 13100), row('OTHERS', 13100, { principal: 'Vera' }), row('ELSE', 13099)].join('\n')
  const r = rig({ store: a => a[1] === 'list' ? { stdout: list } : undefined })
  const got = await recordWaits(r.deps, { ...POST, reply_to: 13100 })
  expect(got).toEqual({ ok: true, rows: [{ id: 'OLD', updated: true }] })
  expect(r.verbs().filter(v => v === 'open')).toEqual([])
  const amended = r.calls.filter(c => c[1] === 'amend')
  expect(amended.every(c => flag(c, '--id') === 'OLD')).toBe(true)
  expect(amended.map(c => flag(c, '--field'))).toEqual(['act', 'because', 'his_words', 'summary', 'link'])
  // A reply to a post with no such wait opens one.
  const none = rig({ store: a => a[1] === 'list' ? { stdout: row('OTHERS', 13100, { principal: 'Vera' }) } : undefined })
  expect((await recordWaits(none.deps, { ...POST, reply_to: 13100 }) as { rows: unknown }).rows).toEqual([{ id: waitId(POST, 0), updated: false }])
})

test('question, the store down, slow, and back: the post stands, the row is tried again, and it is opened once', async () => {
  let down: Answer | undefined = { rc: 75, stderr: 'promise-store: CANONICAL STORE UNREACHABLE' }
  const r = rig({ store: a => a[1] === 'open' ? down : undefined })
  const got = await reply(r, { text: 'Send it?', without_answer: { stopped: STOP } })
  expect(got.sent.length).toBe(1)
  expect(got.result).toContain('not recorded yet (promise-store: CANONICAL STORE UNREACHABLE). The bridge tries again for a day.')
  expect(r.queued().length).toBe(1)
  down = { rc: 124 }
  await sweepAskQueue(r.deps)
  expect(r.queued().length).toBe(1)
  // The slow try had landed: the same id is there, and that is the row.
  down = { rc: 1, stderr: 'sqlite3.IntegrityError: UNIQUE constraint failed: records.id' }
  await sweepAskQueue(r.deps)
  expect(r.queued()).toEqual([])
  expect(new Set(r.calls.filter(c => c[1] === 'open').map(c => flag(c, '--id'))).size).toBe(1)
  expect(r.told).toEqual([])
})

test('question, a day with no store: one item to the agent’s own queue, then no more', async () => {
  const r = rig({ store: a => a[1] === 'open' ? { rc: 75, stderr: 'down' } : undefined })
  await reply(r, { text: 'Send it?', without_answer: { stopped: STOP } })
  r.now.at = NOW + QUEUE_FOR_MS - 1000
  await sweepAskQueue(r.deps)
  expect([r.told.length, r.queued().length]).toEqual([0, 1])
  r.now.at = NOW + QUEUE_FOR_MS
  await sweepAskQueue(r.deps)
  await sweepAskQueue(r.deps)
  expect([r.told.length, r.queued().length]).toEqual([1, 0])
  expect(r.told[0].body).toContain('https://t.me/c/4286764447/9647/13200')
  expect(r.told[0].body).toContain('the letter to Karl')
  // An item that did not arrive is tried again.
  const lost = rig({ store: a => a[1] === 'open' ? { rc: 75 } : undefined, tellRc: 1 })
  await reply(lost, { text: 'Send it?', without_answer: { stopped: STOP } })
  lost.now.at = NOW + QUEUE_FOR_MS
  await sweepAskQueue(lost.deps)
  expect(lost.queued().length).toBe(1)
})

test('question, the ids of one post’s waits, and of posts sent in the same second, are not the same', () => {
  const ids = [0, 1, 2].flatMap(i => [waitId(POST, i), waitId({ ...POST, message_id: 13201 }, i)])
  expect(new Set(ids).size).toBe(6)
  expect(ids.every(i => /^\d{8}T\d{6}Z-[A-Z]\d{2}$/.test(i))).toBe(true)
})

test('question, the queue file: kept across a restart, absent is empty, and a damaged one is not written over', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ask-queue-')), 'state', 'waits.json')
  expect(fileAskQueue(file).load()).toEqual([])
  fileAskQueue(file).save([POST])
  expect(fileAskQueue(file).load()).toEqual([POST])
  writeFileSync(file, 'not json')
  expect(() => fileAskQueue(file).load()).toThrow()
  expect(readFileSync(file, 'utf8')).toBe('not json')
})

test('question, pinned: the question is read without the bridge’s line, in both formats, and a line of the agent’s own stays', () => {
  const c = readChoice({ doing: 'the rest', stopped: [STOP, { ...STOP, act: 'the wire', also_waiting: 'Karl' }] })
  for (const md of [false, true]) expect(withoutLine(`Send it?\n\n${c.ok && lineFor(c.choice, md)}`)).toBe('Send it?')
  for (const own of ['Send it?', "Send it?\nI'm doing the rest now.", "I'm doing the rest.\n\nSend it?"]) expect(withoutLine(own)).toBe(own)
})

// --- with what else the bridge does to a post ----------------------------------------------

test('question, asks: an Open button is not a question, under the separate-questions mark or not; one beside an answer button is', () => {
  for (const callback_data of ['omf:abc', 'open:memex:Home', 'sq|omf:abc']) expect(asked('Filed.', { reply_markup: button({ callback_data }) })).toBe(false)
  expect(asked('Is it right?', { reply_markup: button({ callback_data: 'omf:abc' }) })).toBe(true)
  expect(asked('Filed.', { reply_markup: { inline_keyboard: [[{ text: 'Read it', callback_data: 'omf:abc' }], [{ text: 'Yes', callback_data: 'yes' }]] } })).toBe(true)
  // Any other callback is an answer, one whose name only begins alike too.
  expect(asked('Filed.', { reply_markup: button({ callback_data: 'opened-yes' }) })).toBe(true)
})

test('question, with the name and the links: the name goes first, the line last, and references in both are linked where they stand', async () => {
  const sent: Array<{ text: string; other: any }> = []
  const api = { sendMessage: async (_c: string, text: string, other: unknown) => { sent.push({ text, other }); return { message_id: 1, text } } } as never
  const deps = { api, loadAccess: () => ({}), assertAllowedChat: () => {}, assertSendable: () => {}, stopTyping: () => {}, name: async () => 'Grady', links: async () => ({ '47': { link: 'https://t.me/c/1/47', open: true } }), question: (a: Record<string, unknown>) => checkQuestion(rig().deps, a) }
  const args = { chat_id: FLEET_CHAT, message_thread_id: 40, text: '47 is next. Right?', without_answer: { doing: 'agents#12' } }
  await runReply(deps, args)
  expect(sent[0].text).toBe("Grady: 47 is next. Right?\n\nI'm doing agents#12 now. Tell me if you want it changed.")
  expect(sent[0].other.entities.map((e: any) => [sent[0].text.slice(e.offset, e.offset + e.length), e.url])).toEqual([['47', 'https://t.me/c/1/47'], ['agents#12', 'https://github.com/mkosma/agents/issues/12']])
  await runReply(deps, { ...args, format: 'markdownv2', text: '47 is next\\. Right?' })
  expect(sent[1].text).toBe("Grady: [47](https://t.me/c/1/47) is next\\. Right?\n\nI'm doing [agents\\#12](https://github.com/mkosma/agents/issues/12) now\\. Tell me if you want it changed\\.")
})

// --- the real promise-store ----------------------------------------------------------------

/**
 * The live script, never the live store: HOME is a temp dir, so the register it
 * would fall back to is in there too; the database, the post log and his id are
 * fixtures. `off` runs it as on mini, over a stand-in ssh that runs the command
 * it is given with this same script and database.
 */
const STORE = process.env.PROMISE_STORE_BIN ?? join(homedir(), 'dev/monty-ops/shell/bin/promise-store')
const hasStore = existsSync(STORE) && readFileSync(STORE, 'utf8').includes('check-his-words')
function realStore() {
  const home = mkdtempSync(join(tmpdir(), 'question-store-'))
  for (const d of ['tee', 'channels/telegram-stub', 'bin']) mkdirSync(join(home, d), { recursive: true })
  writeFileSync(join(home, 'channels/telegram-stub/access.json'), JSON.stringify({ allowFrom: ['111222333'] }))
  const post = (message_id: number, his: boolean) => JSON.stringify({ ts: '2026-12-22T12:00:00.000Z', chat_id: FLEET_CHAT, thread_id: 9647, message_id, bot: 'MK_StubBot', ...(his ? { dir: 'in', from_user: 'Monty', from_id: '111222333', from_is_bot: false } : { dir: 'out', edit: false }) })
  writeFileSync(join(home, 'tee/MK_StubBot.jsonl'), [post(13091, true), post(13100, false)].join('\n') + '\n')
  const db = join(home, 'store.db')
  const base = { HOME: home, TAIL_FLEET_POSTS_DIR: join(home, 'tee'), TAIL_FLEET_POSTS_HOST: 'maxi', TAIL_FLEET_POSTS_READ_MINI: '/usr/bin/true', PROMISE_STORE_ACCESS_GLOB: join(home, 'channels/*/access.json') }
  writeFileSync(join(home, 'bin/ssh'), `#!/bin/bash\n[ -e "${home}/down" ] && exit 255\ncmd="\${@: -1}"\nexport PROMISE_STORE_DB="${db}"; unset PROMISE_STORE_CANONICAL_HOST\neval "\${cmd/#\\/Users\\/monty\\/.local\\/bin\\/promise-store/${STORE}}"\n`)
  chmodSync(join(home, 'bin/ssh'), 0o755)
  const run = (off: boolean): QuestionDeps['run'] => (argv, ms, max) => {
    expect(argv[0]).toBe('promise-store')
    const env = off ? { ...base, PATH: `${join(home, 'bin')}:${process.env.PATH}`, PROMISE_STORE_CANONICAL_HOST: 'a-host-that-is-not-this-one' } : { ...base, PROMISE_STORE_DB: db }
    return spawnOutput(['env', '-u', 'PROMISE_STORE_DB', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), STORE, ...argv.slice(1)], ms, max)
  }
  const waits = async () => (await run(false)(['promise-store', 'list', '--type', 'wait', '--given-to', 'Monty'], 10_000, 1 << 20)).stdout.split('\n').filter(Boolean).map(l => JSON.parse(l))
  return { home, run, waits, init: () => run(false)(['promise-store', '--init'], 10_000), down: (is: boolean) => (is ? writeFileSync(join(home, 'down'), '') : rmSync(join(home, 'down'))) }
}

test.skipIf(!hasStore)('question, the real promise-store on a throwaway database: a wait is opened with every part, opened once, and updated by the next ask', async () => {
  const s = realStore()
  await s.init()
  const r = rig()
  r.deps.run = s.run(false)
  const stopped = { act: "Karl's letter: \"v2\" & $5", because: ['his name', 'money'], his_words: HIS, also_waiting: 'Karl', document: '/tmp/a b.md', recommendation: 'send it' }
  const got = await reply(r, { text: 'Send it?', without_answer: { stopped } })
  const [w, ...more] = await s.waits()
  expect(more).toEqual([])
  expect(got.result).toBe(`sent (id: 13200)\nopened your wait ${w.id} on Monty, on Page's list`)
  expect(w).toMatchObject({ principal: 'Grady', act: stopped.act, summary: stopped.act, because: 'his name, money', his_words: HIS, also_waiting: 'Karl', document: '/tmp/a b.md', recommendation: 'send it', link: 'https://t.me/c/4286764447/9647/13200' })
  // The same post again, as after a try that timed out and landed.
  const post = { ...POST, stopped: [{ ...stopped, because: ['his name', 'money'] } as Stopped] }
  expect(await recordWaits(r.deps, post)).toEqual({ ok: true, rows: [{ id: w.id, updated: false }] })
  // Asked again, in reply to it.
  expect(await recordWaits(r.deps, { ...post, message_id: 13300, reply_to: 13200, stopped: [{ act: 'the shorter letter', because: ['hard to undo'], his_words: 'searched: the log' }] })).toEqual({ ok: true, rows: [{ id: w.id, updated: true }] })
  const now = await s.waits()
  expect(now.map(x => [x.id, x.act, x.because, x.his_words, x.link])).toEqual([[w.id, 'the shorter letter', 'hard to undo', 'searched: the log', 'https://t.me/c/4286764447/9647/13300']])
}, 60_000)

test.skipIf(!hasStore)('question, the real promise-store: every reason is one it takes, and a link that is not his is refused before the post', async () => {
  const s = realStore()
  await s.init()
  const r = rig()
  r.deps.run = s.run(false)
  const bot = 'https://t.me/c/4286764447/9647/13100'
  const got = await reply(r, { text: 'Send it?', without_answer: { stopped: { ...STOP, his_words: bot } } })
  expect(got.sent).toEqual([])
  expect(got.error).toContain(`${bot}: sent by MK_StubBot, not Monty`)
  const all = Object.keys(BECAUSE).map((b, i) => recordWaits(r.deps, { ...POST, message_id: 14000 + i, stopped: [{ act: b, because: [b], his_words: 'searched: x' } as Stopped] }))
  expect((await Promise.all(all)).every(x => x.ok)).toBe(true)
  expect((await s.waits()).map(x => x.because).sort()).toEqual(Object.keys(BECAUSE).sort())
}, 60_000)

test.skipIf(!hasStore)('question, the real promise-store from mini: the words cross ssh whole, and a store that is down is tried again', async () => {
  const s = realStore()
  await s.init()
  const r = rig()
  r.deps.run = s.run(true)
  const act = `Karl's "v2" letter; $HOME & \`x\``
  s.down(true)
  const got = await reply(r, { text: 'Send it?', without_answer: { stopped: { ...STOP, act } } })
  // The words could not be checked, so the post went out, and its row waits.
  expect(got.sent.length).toBe(1)
  expect(got.result).toContain('CANONICAL STORE UNREACHABLE')
  expect(await s.waits()).toEqual([])
  s.down(false)
  await sweepAskQueue(r.deps)
  expect(r.queued()).toEqual([])
  expect((await s.waits()).map(x => [x.act, x.principal])).toEqual([[act, 'Grady']])
}, 60_000)
