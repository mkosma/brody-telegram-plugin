/**
 * The bridge tells an agent where it is posting (post-notes.ts, and notesFor
 * in outbound.ts).
 *
 * Brief: agents/Grady/design/BRIEF-the-bridge-tells-an-agent-where-it-is-posting-2026-12-19,
 * parts B, C and D, and, for whose topic it is, the check that runs before the
 * send (one-answer.ts, its rules in one-answer.test.ts). Nothing here calls Telegram: the unit tests hand the send
 * path a stub API, and the end-to-end tests run the real server.ts against a
 * stub Bot API, with a stub in place of tail-fleet-posts.
 */

import { test, expect, afterAll, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { runReply, notesFor, NOTES_TIMEOUT_MS, type NotePost, type ReplyDeps } from './outbound.ts'
import { checkReply, firstPostLine, OwnPosts, type CheckDeps } from './one-answer.ts'
import { replyNotes, hearsUntagged, pointsElsewhere, startsWithName, topicPostsReader, ownerNote, nameNote, UNHEARD_NOTE, RECENT_MS, type NoteDeps, type LogRecord } from './post-notes.ts'
import { ACCESS_TIMEOUT_MS, type OwnersRead } from './responder.ts'
import type { GroupPolicy } from './group-gate.ts'

setDefaultTimeout(60_000)

const GROUP = '-1004286764447'
const DM = '8123456789'
const MONTY = '111'
const ME = 'Grady'

/** This bot's access: present (it hears every post) in the threads named, absent everywhere else. */
const groupsOpenIn = (...threads: string[]): Record<string, GroupPolicy> => ({
  [GROUP]: { requireMention: true, allowFrom: [], threads: Object.fromEntries(threads.map(t => [t, { requireMention: false }])) },
})

const ROSTER = ['Vera', 'Werner', 'Maya', 'Taiichi', 'Grady', 'Brody', 'Page']
const NOW = Date.parse('2026-12-19T18:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60_000
const HOUR = 60 * MIN

/** The owners record: thread -> agent. */
const ownersOf = (owners: Record<string, string>): OwnersRead => ({ ok: true, record: { chat_id: GROUP, owners } })

/** A post of Monty's in a topic, as a bridge logs it. */
const his = (thread: number, message_id: number, text: string, o: { at?: number; reply_to?: number } = {}): LogRecord =>
  ({ ts: ago(o.at ?? 10 * MIN), dir: 'in', chat_id: GROUP, thread_id: thread, message_id, reply_to: o.reply_to ?? null, from_user: 'monty', from_id: MONTY, from_is_bot: false, text, delivered: true, bot: 'MK_MayaBot' })
/** A post a fleet bot sent, as its own bridge logs it. */
const bots = (agent: string, thread: number, message_id: number, text: string, o: { at?: number; reply_to?: number; edit?: boolean } = {}): LogRecord =>
  ({ ts: ago(o.at ?? 10 * MIN), dir: 'out', chat_id: GROUP, thread_id: thread, message_id, reply_to: o.reply_to ?? null, text, edit: o.edit ?? false, keyboard: [], bot: `MK_${agent}Bot` })

/** Grady's bridge, present in topics 40, 41 and 42, so only the note under test can appear. */
type Deps = NoteDeps & { errs: string[]; readOwners: CheckDeps['readOwners'] }
function noteDeps(over: Partial<Deps> & { owners?: Record<string, string>; log?: LogRecord[] } = {}): Deps {
  const errs: string[] = []
  const { owners, log, ...rest } = over
  return {
    access: () => ({ allowFrom: [MONTY], groups: groupsOpenIn('40', '41', '42', 'general') }),
    isForum: () => true,
    agent: ME,
    bot: () => `MK_${ME}Bot`,
    readOwners: async () => ownersOf(owners ?? {}),
    roster: () => ROSTER,
    posts: async () => log ?? [],
    ownMessage: (_c, message_id) => message_id === 7000,
    now: () => NOW,
    stderr: l => { errs.push(l) },
    errs,
    ...rest,
  }
}

/** The check that runs before the send, over the same bridge: what server.ts hands to replyNotes. */
const checked = (deps: Deps, p: NotePost) => checkReply({
  access: deps.access, agent: deps.agent, bot: deps.bot, roster: deps.roster, ownMessage: deps.ownMessage, now: deps.now, stderr: deps.stderr,
  readOwners: deps.readOwners, recent: () => deps.posts(p.chat_id, p.thread_id), welcome: async () => ({ ok: true }), ownThread: () => undefined, own: new OwnPosts(deps.now),
}, p)
/** The notes of a reply as the bridge gives them: the check, then the notes. A held reply has none, and says HELD. */
const noted = async (deps: Deps, p: NotePost): Promise<string[]> => {
  const found = await checked(deps, p)
  return found.held !== undefined ? ['HELD'] : replyNotes(deps, p, found)
}

/** The same bridge, present in topic 40 alone: the access part B's tests turn on. */
const absentDeps = (over: Parameters<typeof noteDeps>[0] = {}) => noteDeps({ access: () => ({ allowFrom: [MONTY], groups: groupsOpenIn('40') }), ...over })

const post = (thread_id: number | undefined, text = 'Done.', chat_id = GROUP): NotePost => ({ chat_id, thread_id, text })

/** runReply over a stub API, with the notes wired as server.ts wires them. */
function replyWith(notes: ReplyDeps['notes']) {
  let next = 500
  const sent: Array<{ chat_id: string; text: string }> = []
  const deps: ReplyDeps = {
    api: {
      async sendMessage(chat_id: string, text: string) { sent.push({ chat_id, text }); return { message_id: next++, text } },
      async sendPhoto() { return { message_id: next++ } },
      async sendDocument() { return { message_id: next++ } },
    },
    loadAccess: () => ({ textChunkLimit: 10 }), assertAllowedChat: () => {}, assertSendable: () => {}, stopTyping: () => {},
    notes,
  }
  return {
    sent,
    reply: async (args: Record<string, unknown>) => (await runReply(deps, { chat_id: GROUP, text: 'Done.', ...args })).content[0].text,
  }
}

/** Collects what a block writes to stderr. */
async function stderrOf(run: () => Promise<unknown>): Promise<string> {
  const real = process.stderr.write
  let out = ''
  process.stderr.write = ((s: string | Uint8Array) => { out += String(s); return true }) as typeof process.stderr.write
  try { await run() } finally { process.stderr.write = real }
  return out
}

// --- the notes ride the result and never the post -------------------------------------

test('notes: the sent line stays the first line exactly, a note is a line after it, and the post is what the agent wrote', async () => {
  const r = replyWith(() => ['first note', 'second note'])
  expect(await r.reply({ message_thread_id: 41 })).toBe('sent (id: 500)\nfirst note\nsecond note')
  expect(r.sent).toEqual([{ chat_id: GROUP, text: 'Done.' }])
  // A reply in parts keeps its own first line.
  expect(await r.reply({ text: 'aaaaaaaaaabbbbbbbbbbccccc' })).toBe('sent 3 parts (ids: 501, 502, 503)\nfirst note\nsecond note')
  // No notes, and no notes wired: the plain line, as before.
  expect(await replyWith(() => []).reply({})).toBe('sent (id: 500)')
  expect(await replyWith(undefined).reply({})).toBe('sent (id: 500)')
})

test('notes: the notes are asked only after the whole reply has gone out', async () => {
  const order: string[] = []
  const r = replyWith(() => { order.push(`asked after ${r.sent.length} sent`); return [] })
  await r.reply({ text: 'aaaaaaaaaabbbbbbbbbb' })
  expect(order).toEqual(['asked after 2 sent'])
})

test('notes: never on a private chat', async () => {
  let asked = 0
  const r = replyWith(() => { asked++; return ['a note'] })
  expect(await r.reply({ chat_id: DM })).toBe('sent (id: 500)')
  expect(asked).toBe(0)
  expect(await replyNotes(noteDeps({ access: () => ({ allowFrom: [MONTY], groups: {} }) }), post(undefined, 'Done.', DM))).toEqual([])
})

test('notes: a failure in the notes leaves the plain sent result, and one line on stderr', async () => {
  for (const failing of [
    () => { throw new Error('boom') },
    async () => { throw new Error('boom') },
    () => 'not a list' as unknown as string[],
  ]) {
    const r = replyWith(failing)
    let text = ''
    const err = await stderrOf(async () => { text = await r.reply({}) })
    expect(text).toBe('sent (id: 500)')
    expect(r.sent.length).toBe(1)
    if (failing.toString().includes('boom')) expect(err.trim().split('\n')).toEqual([expect.stringContaining('the notes for a reply failed (post unaffected): Error: boom')])
  }
})

test('notes: a reply never waits on its notes past the bound of the reads behind them', async () => {
  expect(NOTES_TIMEOUT_MS).toBe(ACCESS_TIMEOUT_MS)
  const started = Date.now()
  let got: string[] = ['unset']
  const err = await stderrOf(async () => { got = await notesFor(() => new Promise<string[]>(() => {}), post(41), 150) })
  expect(got).toEqual([])
  expect(Date.now() - started).toBeLessThan(1500)
  expect(err).toContain('were not ready in 150ms (post unaffected)')
})

// --- part B: you can't hear him here ---------------------------------------------------

test('unheard: a reply into a topic where this bot hears only tagged posts says so, word for word', async () => {
  expect(await replyNotes(absentDeps(), post(41))).toEqual([
    "You don't hear untagged posts in this topic. His typed answer reaches you only as a reply to this message or with your name in it. If you need an answer, say so in the post, or take it to a topic you hear.",
  ])
  const r = replyWith(p => replyNotes(absentDeps(), p))
  expect(await r.reply({ message_thread_id: 41 })).toBe(`sent (id: 500)\n${UNHEARD_NOTE}`)
})

test('unheard: a reply into a topic this bot hears every post in adds nothing', async () => {
  expect(await replyNotes(absentDeps(), post(40))).toEqual([])
  const r = replyWith(p => replyNotes(absentDeps(), p))
  expect(await r.reply({ message_thread_id: 40 })).toBe('sent (id: 500)')
})

test('unheard: presence is decided as the gate decides it: the General topic, a group that is no forum, and a group allowFrom', async () => {
  // A forum's General topic has no thread id, and is present only by its own "general" entry.
  expect(hearsUntagged(absentDeps(), post(undefined))).toBe(false)
  expect(hearsUntagged(absentDeps({ access: () => ({ allowFrom: [MONTY], groups: groupsOpenIn('general') }) }), post(undefined))).toBe(true)
  // In a forum the group's own setting opens no topic; in a group that is no forum it is the setting.
  const groupOpen = () => ({ allowFrom: [MONTY], groups: { [GROUP]: { requireMention: false, allowFrom: [] } } })
  expect(hearsUntagged(absentDeps({ access: groupOpen, isForum: () => true }), post(41))).toBe(false)
  expect(hearsUntagged(absentDeps({ access: groupOpen, isForum: () => false }), post(41))).toBe(true)
  // A group that lets only someone else in does not hear him, open thread or not.
  const others = () => ({ allowFrom: [MONTY], groups: { [GROUP]: { requireMention: true, allowFrom: ['999'], threads: { '40': { requireMention: false } } } } })
  expect(hearsUntagged(absentDeps({ access: others }), post(40))).toBe(false)
  // A chat this bot has no entry for hears nothing.
  expect(hearsUntagged(absentDeps(), post(40, 'Done.', '-100999'))).toBe(false)
})

test('unheard: an access reader that throws leaves the plain sent result', async () => {
  const r = replyWith(p => replyNotes(absentDeps({ access: () => { throw new Error('access.json unreadable') } }), p))
  let text = ''
  const err = await stderrOf(async () => { text = await r.reply({ message_thread_id: 41 }) })
  expect(text).toBe('sent (id: 500)')
  expect(err).toContain('access.json unreadable')
  const f = replyWith(p => replyNotes(absentDeps({ isForum: () => { throw new Error('no forum record') } }), p))
  expect(await stderrOf(async () => { text = await f.reply({ message_thread_id: 41 }) })).toContain('no forum record')
  expect(text).toBe('sent (id: 500)')
})

// --- part C: this is another agent's topic ---------------------------------------------

const MAYAS = { owners: { '41': 'Maya', '40': ME } }

test("owner: a reply the check let go because it could not tell names the owner, word for word", async () => {
  const blind = { ...MAYAS, posts: async () => undefined }
  expect(await noted(noteDeps(blind), post(41))).toEqual([
    "This is Maya's topic. Stay only if Monty or Maya asked you in; otherwise one or two lines with a link, and take the rest to your own topic.",
  ])
  // With the unheard note, when this bot is absent there too: that one first.
  expect(await noted(absentDeps(blind), post(41))).toEqual([UNHEARD_NOTE, ownerNote('Maya')])
  // When it can tell, the reply is held, not noted.
  expect(await noted(noteDeps(MAYAS), post(41))).toEqual(['HELD'])
})

test("owner: no note in this agent's own topic, in a topic with no owner, or in another chat", async () => {
  expect(await noted(noteDeps(MAYAS), post(40))).toEqual([])
  expect(await noted(noteDeps(MAYAS), post(42))).toEqual([])
  expect(await noted(noteDeps({ ...MAYAS, access: () => ({ allowFrom: [MONTY], groups: { '-100999': { requireMention: false, allowFrom: [] } } }), isForum: () => false }), post(41, 'Done.', '-100999'))).toEqual([])
})

test("owner: an agent Monty or the owner asked in gets the one line, in place of the owner note and the unheard note", async () => {
  const line = [firstPostLine('Maya', undefined)]
  for (const deps of [noteDeps, absentDeps]) {
    expect(await noted(deps({ ...MAYAS, log: [his(41, 900, 'Grady what do you think?')] }), post(41))).toEqual(line)
    expect(await noted(deps({ ...MAYAS, log: [his(41, 900, 'yes go on', { reply_to: 7000 })] }), post(41))).toEqual(line)
    expect(await noted(deps({ ...MAYAS, log: [bots('Maya', 41, 910, 'Grady, is the bridge dropping these?')] }), post(41))).toEqual(line)
  }
  // His later post to Maya no longer ends the invitation: only this agent's own answer does.
  const earlier = [his(41, 900, 'Grady what do you think?', { at: 2 * HOUR }), his(41, 901, 'thanks Maya', { at: HOUR })]
  expect(await noted(noteDeps({ ...MAYAS, log: earlier }), post(41))).toEqual(line)
  expect(await noted(noteDeps({ ...MAYAS, log: [...earlier, bots('Grady', 41, 902, 'I think so.', { at: 30 * MIN })] }), post(41))).toEqual(['HELD'])
})

test('owner: a welcomed agent and a short pointer keep the unheard note where this bot is absent, and get no other', async () => {
  expect(await replyNotes(absentDeps(), post(41), { why: 'welcome', owner: 'Maya' })).toEqual([UNHEARD_NOTE])
  expect(await replyNotes(noteDeps(), post(41), { why: 'welcome', owner: 'Maya' })).toEqual([])
  expect(await noted(absentDeps(MAYAS), post(41, 'See https://t.me/c/4286764447/9648/12001'))).toEqual([UNHEARD_NOTE])
})

test('owner: left out for at most two lines with a link to another topic, and the post logs are not read for it', async () => {
  let reads = 0
  const deps = () => noteDeps({ ...MAYAS, posts: async () => { reads++; return [] } })
  const quiet = async (text: string, thread = 41) => (await noted(deps(), post(thread, text))).length === 0
  expect(await quiet('Taking this to Fleet R&D: https://t.me/c/4286764447/9648/12001')).toBe(true)
  expect(await quiet('Not here.\n\nContinued at https://t.me/c/4286764447/9648/12001')).toBe(true)
  expect(await quiet('Continued [in my topic](https://t.me/c/4286764447/1656/12001)')).toBe(true)
  expect(await quiet('Continued at https://t\\.me/c/4286764447/1656/12001')).toBe(true)
  expect(reads).toBe(0)
  // Three lines, a link back into this same topic, a link that names no topic, and no link at all.
  expect(await quiet('One.\nTwo.\nhttps://t.me/c/4286764447/9648/12001')).toBe(false)
  expect(await quiet('See https://t.me/c/4286764447/41/12001')).toBe(false)
  expect(await quiet('See https://t.me/c/4286764447/12001')).toBe(false)
  expect(await quiet('See https://example.com/9648/12001')).toBe(false)
  expect(await quiet('Two lines.\nNo link.')).toBe(false)
  // General is topic 1 in a link, and a topic of another chat is another topic.
  expect(pointsElsewhere(post(undefined, 'See https://t.me/c/4286764447/1/12001'))).toBe(false)
  expect(pointsElsewhere(post(undefined, 'See https://t.me/c/4286764447/40/12001'))).toBe(true)
  expect(pointsElsewhere(post(41, 'See https://t.me/c/999/41/12001'))).toBe(true)
})

test('owner: an owners record that cannot be read adds no note and one line on stderr, and the unheard note still stands', async () => {
  const deps = absentDeps({ readOwners: async () => ({ ok: false, why: 'timed out' }), log: [] })
  expect(await noted(deps, post(41))).toEqual([UNHEARD_NOTE])
  expect(deps.errs).toEqual(['telegram channel: the one-answer check could not tell, so the reply goes out: the topic owners record could not be read: timed out\n'])
})

test('owner: post logs that cannot be read show no invitation, so the note is given, with one line on stderr', async () => {
  const deps = noteDeps({ ...MAYAS, posts: async () => undefined })
  expect(await noted(deps, post(41))).toEqual([ownerNote('Maya')])
  expect(deps.errs.length).toBe(1)
  expect(deps.errs[0]).toContain('the post logs could not be read')
})

test('owner: an owners reader, a post reader, the roster or the own-sent record that throws still sends the reply, and says so on stderr', async () => {
  for (const [broken, notes] of [
    [noteDeps({ ...MAYAS, readOwners: async () => { throw new Error('owners reader broke') } }), []],
    [noteDeps({ ...MAYAS, posts: async () => { throw new Error('post reader broke') } }), [ownerNote('Maya')]],
    [noteDeps({ ...MAYAS, log: [his(41, 900, 'hello')], roster: () => { throw new Error('roster broke') } }), [ownerNote('Maya')]],
    [noteDeps({ ...MAYAS, log: [his(41, 900, 'hello', { reply_to: 7000 })], ownMessage: () => { throw new Error('own-sent broke') } }), [ownerNote('Maya')]],
  ] as Array<[Deps, string[]]>) {
    const r = replyWith(p => noted(broken, p))
    expect(await r.reply({ message_thread_id: 41 })).toBe(['sent (id: 500)', ...notes].join('\n'))
    expect(broken.errs.length).toBe(1)
    expect(broken.errs[0]).toContain('broke')
    expect(r.sent.length).toBe(1)
  }
})

test('owner: a bridge that does not know its agent gives no owner note', async () => {
  expect(await noted(noteDeps({ ...MAYAS, agent: '<Agent>' }), post(41))).toEqual([])
})

test("post reader: one topic's last 24 hours from the fleet's one reader, bounded like the owners read, and never a partial list", async () => {
  const calls: Array<{ argv: string[]; timeoutMs: number }> = []
  const lines = [his(41, 900, 'in 41'), his(40, 901, 'in 40'), { ...his(41, 902, 'another chat'), chat_id: '-100999' }, { ...his(41, 903, 'general'), thread_id: null }]
  const run = (rc: number, truncated = false) => async (argv: string[], timeoutMs: number) => {
    calls.push({ argv, timeoutMs })
    return { rc, stdout: lines.map(l => JSON.stringify(l)).join('\n') + '\nnot json\n', stderr: '', truncated }
  }
  const read = topicPostsReader({ run: run(0), bin: '/x/tail-fleet-posts', now: () => NOW })
  expect((await read(GROUP, 41))!.map(e => e.message_id)).toEqual([900])
  expect(calls[0]).toEqual({ argv: ['/x/tail-fleet-posts', '--json', '--since', new Date(NOW - RECENT_MS).toISOString(), '--thread', '41'], timeoutMs: ACCESS_TIMEOUT_MS })
  // General has no thread id: no --thread, and only the posts with none.
  expect((await read(GROUP, undefined))!.map(e => e.message_id)).toEqual([903])
  expect(calls[1].argv).toEqual(['/x/tail-fleet-posts', '--json', '--since', new Date(NOW - RECENT_MS).toISOString()])
  // A host that could not be read (exit 3), a timeout, and output cut at the bound are all "could not be read".
  expect(await topicPostsReader({ run: run(3) })(GROUP, 41)).toBeUndefined()
  expect(await topicPostsReader({ run: run(124) })(GROUP, 41)).toBeUndefined()
  expect(await topicPostsReader({ run: run(0, true) })(GROUP, 41)).toBeUndefined()
})

// --- part D: start with your name ------------------------------------------------------

test('name: in a topic with no owner where another agent posted in the last 24 hours, a reply that does not begin with this agent\'s name is told to, word for word', async () => {
  const log = [bots('Vera', 42, 920, 'Vera: the ledger is reconciled.')]
  expect(await noted(noteDeps({ ...MAYAS, log }), post(42, 'The build is green.'))).toEqual(['Several agents talk here: start with your name ("Grady: ...").'])
  const r = replyWith(p => noted(noteDeps({ ...MAYAS, log }), p))
  expect(await r.reply({ message_thread_id: 42, text: 'Green.' })).toBe(`sent (id: 500)\n${nameNote('Grady')}`)
  // After the unheard note, when this bot is absent there too.
  expect(await noted(absentDeps({ ...MAYAS, log }), post(42, 'The build is green.'))).toEqual([UNHEARD_NOTE, nameNote('Grady')])
})

test('name: a reply that begins with this agent\'s name adds nothing, and the post logs are not read for it', async () => {
  let reads = 0
  const deps = noteDeps({ ...MAYAS, posts: async () => { reads++; return [bots('Vera', 42, 920, 'Vera: hello')] } })
  for (const text of ['Grady: the build is green.', 'Grady here. Green.', '*Grady:* green', '  Grady, for the record: green', "Grady's read: green"]) {
    expect(await noted(deps, post(42, text))).toEqual([])
  }
  expect(reads).toBe(0)
  // The name somewhere else, another agent's name first, and a longer word are not it.
  for (const text of ['The build is green. Grady', 'Vera: Grady says green', 'Gradys build is green', 'grady: green']) {
    expect(startsWithName(text, 'Grady')).toBe(false)
  }
})

test('name: nothing where no other agent posted in the last 24 hours', async () => {
  const quiet = async (log: LogRecord[], thread = 42) => (await noted(noteDeps({ ...MAYAS, log }), post(thread, 'The build is green.'))).length === 0
  expect(await quiet([])).toBe(true)
  // This bot's own posts, his posts, a tap row, an older post, and another topic's posts are not another agent talking here.
  expect(await quiet([bots('Grady', 42, 920, 'earlier')])).toBe(true)
  expect(await quiet([his(42, 921, 'hello all')])).toBe(true)
  expect(await quiet([{ ts: ago(MIN), dir: 'in', type: 'tap', chat_id: GROUP, thread_id: 42, tap_on: 950, user_id: MONTY, data: 'x', bot: 'MK_VeraBot' }])).toBe(true)
  expect(await quiet([bots('Vera', 42, 920, 'Vera: hello', { at: 25 * HOUR })])).toBe(true)
  expect(await quiet([bots('Vera', 40, 920, 'Vera: hello')])).toBe(true)
  expect(await quiet([bots('Vera', 42, 920, 'Vera: hello', { at: 23 * HOUR })])).toBe(false)
  // A peer's post as this bridge logged its delivery (an in line) is not the out line of the bot that posted.
  expect(await quiet([{ ...his(42, 922, 'Vera: hello'), from_user: 'MK_VeraBot', from_id: null, from_is_bot: true, via: 'post-log' }])).toBe(true)
})

test('name: only in a topic with no owner: an owned topic never gets this one', async () => {
  const log = [bots('Vera', 41, 920, 'Vera: hello'), bots('Vera', 40, 921, 'Vera: hello')]
  expect(await noted(noteDeps({ ...MAYAS, log: [...log, his(41, 930, 'Grady?')] }), post(41, 'The build is green.'))).toEqual([firstPostLine('Maya', undefined)])
  expect(await replyNotes(noteDeps({ ...MAYAS, log }), post(41, 'The build is green.'), { why: 'welcome', owner: 'Maya' })).toEqual([])
  expect(await noted(noteDeps({ ...MAYAS, log }), post(40, 'The build is green.'))).toEqual([])
})

test('name: no note when the owner cannot be read, the post logs cannot be read, or this bot does not know its username', async () => {
  const log = [bots('Vera', 42, 920, 'Vera: hello')]
  const noOwners = noteDeps({ readOwners: async () => ({ ok: false, why: 'timed out' }), log })
  expect(await noted(noOwners, post(42, 'Green.'))).toEqual([])
  expect(noOwners.errs.length).toBe(1)
  const noPosts = noteDeps({ ...MAYAS, posts: async () => undefined })
  expect(await noted(noPosts, post(42, 'Green.'))).toEqual([])
  expect(noPosts.errs).toEqual(['telegram channel: the post logs could not be read, so nothing shows whether several agents talk in the topic\n'])
  expect(await noted(noteDeps({ ...MAYAS, log, bot: () => '' }), post(42, 'Green.'))).toEqual([])
  expect(await noted(noteDeps({ ...MAYAS, log, agent: '<Agent>' }), post(42, 'Green.'))).toEqual([])
})

test('name: a post reader that throws leaves the plain sent result', async () => {
  const r = replyWith(p => noted(noteDeps({ ...MAYAS, posts: async () => { throw new Error('post reader broke') } }), p))
  let text = ''
  const err = await stderrOf(async () => { text = await r.reply({ message_thread_id: 42, text: 'Green.' }) })
  expect(text).toBe('sent (id: 500)')
  expect(err).toContain('post reader broke')
})

// --- end to end: the real server.ts against a stub Bot API ----------------------------

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const BOT = `MK_${ME}Bot`
const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups) c() })

function startStub() {
  const calls: Array<{ method: string; body: Record<string, any> }> = []
  const queue: object[] = []
  let updateId = 1000
  let nextMessageId = 5000
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(new URL(req.url).pathname)
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
      if (!m || m[1] !== TOKEN) return reply(404, { ok: false, error_code: 404, description: 'Not Found' })
      let body: Record<string, any> = {}
      try { body = await req.json() as Record<string, any> } catch {}
      if (m[2] !== 'getUpdates') calls.push({ method: m[2], body })
      switch (m[2]) {
        case 'getMe':
          return reply(200, { ok: true, result: { id: 42, is_bot: true, first_name: ME, username: BOT, can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false } })
        case 'getUpdates': {
          if (queue.length === 0) await Bun.sleep(100)
          return reply(200, { ok: true, result: queue.splice(0).map(u => ({ update_id: updateId++, ...u })) })
        }
        case 'sendMessage':
          return reply(200, { ok: true, result: { message_id: nextMessageId++, date: 1, chat: { id: Number(body.chat_id), type: 'supergroup' }, text: body.text } })
      }
      return reply(200, { ok: true, result: true })
    },
  })
  cleanups.push(() => server.stop(true))
  return {
    url: `http://127.0.0.1:${server.port}`, calls,
    of: (method: string) => calls.filter(c => c.method === method),
    push: (u: object) => { queue.push(u) },
  }
}

async function until<T>(probe: () => T | undefined | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = probe()
    if (v) return v
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`)
    await Bun.sleep(25)
  }
}

/**
 * Grady's bridge. `groups` is its access; `owners` is the topic owners record
 * (thread -> agent); the stub tail-fleet-posts prints `posts`, one record a
 * line, or runs `tailScript` instead.
 */
async function startBridge(stub: ReturnType<typeof startStub>, o: { groups: Record<string, GroupPolicy>; owners?: Record<string, string>; ownersText?: string; posts?: object[]; tailScript?: string; env?: Record<string, string> }) {
  const home = mkdtempSync(join(tmpdir(), 'notes-e2e-'))
  const state = join(home, `telegram-${ME.toLowerCase()}`)
  mkdirSync(state)
  mkdirSync(join(home, 'bin'))
  mkdirSync(join(home, 'maya', 'state'), { recursive: true })
  writeFileSync(join(state, 'access.json'), JSON.stringify({ dmPolicy: 'allowlist', allowFrom: [MONTY], pending: {}, groups: o.groups }))
  const checkout = join(home, 'agents-checkout')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  const ownersFile = join(checkout, 'owners.json')
  writeFileSync(ownersFile, o.ownersText ?? JSON.stringify({ chat_id: GROUP, topics: Object.fromEntries(Object.entries(o.owners ?? {}).map(([t, a]) => [t, { name: `topic ${t}`, owner: a }])) }))
  const postsFile = join(home, 'posts.jsonl')
  writeFileSync(postsFile, (o.posts ?? []).map(p => JSON.stringify(p)).join('\n') + '\n')
  const script = (name: string, body: string) => { const p = join(home, 'bin', name); writeFileSync(p, `#!/bin/sh\n${body}\n`); chmodSync(p, 0o755); return p }
  const tail = script('tail-fleet-posts', o.tailScript ?? `echo "$*" >> "${home}/tail.calls"\ncat "${postsFile}"`)
  const p = Bun.spawn(['bun', join(import.meta.dir, 'server.ts')], {
    env: {
      PATH: `${join(home, 'bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      HOME: home,
      AGENT_CLASS: ME,
      TELEGRAM_STATE_DIR: state,
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_CHANNEL_ROLE: 'poll',
      TELEGRAM_API_ROOT: stub.url,
      TELEGRAM_TEE_DIR: join(home, 'tee'),
      TAIL_FLEET_POSTS_BIN: tail,
      PAGE_TOPICS_FILE: join(home, 'no-topics.json'),
      FLEET_HANDOFF_AGENTS: ROSTER.join(' '),
      RESPONDER_VERA_ACCESS: join(home, 'no-vera-access.json'),
      RESPONDER_OWNERS_FILE: ownersFile,
      RESPONDER_OWNERS_CHECKOUT: checkout,
      TELEGRAM_RESPONDER_LOG: join(home, 'bridge-responder.jsonl'),
      MAYA_HOME: join(home, 'maya'),
      ...o.env,
    },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })
  cleanups.push(() => p.kill('SIGKILL'))
  let out = ''
  let err = ''
  const pump = async (stream: ReadableStream<Uint8Array>, add: (s: string) => void) => {
    const dec = new TextDecoder()
    for await (const chunk of stream) add(dec.decode(chunk, { stream: true }))
  }
  void pump(p.stdout, s => { out += s })
  void pump(p.stderr, s => { err += s })
  const lines = () => out.split('\n').filter(Boolean).map(l => JSON.parse(l))
  const send = (msg: object) => { p.stdin.write(JSON.stringify(msg) + '\n'); p.stdin.flush() }
  let id = 1
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'notes-test', version: '0' } } })
  await until(() => lines().find(m => m.id === 1))
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  await until(() => err.includes(`polling as @${BOT}`))
  return {
    home,
    stderr: () => err,
    events: () => lines().filter(m => m.method === 'notifications/claude/channel').map(m => m.params),
    reply: async (args: Record<string, unknown>) => {
      const mine = ++id
      send({ jsonrpc: '2.0', id: mine, method: 'tools/call', params: { name: 'reply', arguments: { chat_id: GROUP, text: 'Done.', ...args } } })
      return ((await until(() => lines().find(m => m.id === mine))).result as { content: Array<{ text: string }> }).content[0].text
    },
    edit: async (args: Record<string, unknown>) => {
      const mine = ++id
      send({ jsonrpc: '2.0', id: mine, method: 'tools/call', params: { name: 'edit_message', arguments: { chat_id: GROUP, ...args } } })
      return ((await until(() => lines().find(m => m.id === mine))).result as { content: Array<{ text: string }> }).content[0].text
    },
    kill: () => p.kill('SIGKILL'),
  }
}

const from = { id: Number(MONTY), is_bot: false, first_name: 'Monty', username: 'monty' }
const forum = { id: Number(GROUP), type: 'supergroup', title: 'Fleet', is_forum: true }

test('end to end, unheard: a reply into a topic this bot is absent from carries the note, one into a topic it is present in does not, and the post is unchanged', async () => {
  const stub = startStub()
  // The group setting is open: before the bridge knows the chat is a forum, that is what decides.
  const bridge = await startBridge(stub, { groups: { [GROUP]: { requireMention: false, allowFrom: [], threads: { '40': { requireMention: false } } } }, owners: { '40': ME, '41': ME } })
  expect(await bridge.reply({ message_thread_id: 41 })).toMatch(/^sent \(id: \d+\)$/)
  // A message from the chat says it is a forum, where only the thread entry is presence.
  stub.push({ message: { message_id: 6000, date: 1, chat: forum, from, message_thread_id: 40, is_topic_message: true, text: 'hello' } })
  await until(() => bridge.events().some(e => e.meta.message_id === '6000'))
  const absent = await bridge.reply({ message_thread_id: 41 })
  expect(absent).toMatch(/^sent \(id: \d+\)\n/)
  expect(absent.split('\n').slice(1)).toEqual([UNHEARD_NOTE])
  expect(await bridge.reply({ message_thread_id: 40 })).toMatch(/^sent \(id: \d+\)$/)
  // Nothing was added to any post.
  expect(stub.of('sendMessage').map(c => c.body.text)).toEqual(['Done.', 'Done.', 'Done.'])
  bridge.kill()
})

test("end to end, one answer: in another agent's topic a reply is held until Monty or the owner asks, one goes out with one line, the next is held, and a pointer or a welcome goes through", async () => {
  const stub = startStub()
  const at = (ms: number) => new Date(Date.now() - ms).toISOString()
  const bridge = await startBridge(stub, { groups: groupsOpenIn('40', '41'), owners: { '40': ME, '41': 'Maya' } })
  const setPosts = (posts: object[]) => writeFileSync(join(bridge.home, 'posts.jsonl'), posts.map(p => JSON.stringify(p)).join('\n') + '\n')
  const out = () => stub.of('sendMessage').map(c => c.body.text)

  const held = await bridge.reply({ message_thread_id: 41, text: 'Unasked.' })
  expect(held).toStartWith("reply failed: This is Maya's topic and neither Monty nor Maya has asked you in here in the last 24 hours, so nothing was sent.")
  expect(await bridge.reply({ message_thread_id: 41, text: 'Unasked.' })).toBe(held)
  expect(out()).toEqual([])
  // The hold is a line of this bot's post log, and nothing a reader takes for a post.
  const tee = () => readFileSync(join(bridge.home, 'tee', `${BOT}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l))
  expect(tee().map(e => [e.dir, e.type, e.owner, e.thread_id, e.text, e.message_id])).toEqual([['held', 'hold', 'Maya', 41, 'Unasked.', undefined], ['held', 'hold', 'Maya', 41, 'Unasked.', undefined]])
  // Every topic's last day was asked of the post logs' one reader.
  expect(readFileSync(join(bridge.home, 'tail.calls'), 'utf8')).toMatch(/^--json --since \S+\n/)
  // His own topic, and a two-line pointer to another topic.
  expect(await bridge.reply({ message_thread_id: 40, text: 'Mine.' })).toMatch(/^sent \(id: \d+\)$/)
  expect(await bridge.reply({ message_thread_id: 41, text: 'In my topic: https://t.me/c/4286764447/40/5001' })).toMatch(/^sent \(id: \d+\)$/)
  // Monty names him there: one answer, with one line. The stub log never gains it, so the second is held on what the bridge sent.
  const asks = { ts: at(60_000), dir: 'in', chat_id: GROUP, thread_id: 41, message_id: 900, reply_to: null, from_user: 'monty', from_id: MONTY, from_is_bot: false, text: 'Grady what do you think?', delivered: true, bot: 'MK_MayaBot' }
  setPosts([asks])
  expect((await bridge.reply({ message_thread_id: 41, text: 'I think so.' })).split('\n').slice(1)).toEqual([firstPostLine('Maya', undefined)])
  expect(await bridge.reply({ message_thread_id: 41, text: 'And more.' })).toStartWith("reply failed: This is Maya's topic and you have had your one answer here")
  // Maya tags him: one more.
  setPosts([asks, { ts: at(0), dir: 'out', chat_id: GROUP, thread_id: 41, message_id: 9000, reply_to: null, text: '@MK_GradyBot is the bridge dropping these?', edit: false, keyboard: [], bot: 'MK_MayaBot' }])
  expect(await bridge.reply({ message_thread_id: 41, text: 'No.' })).toContain("your one post in Maya's topic")
  // Maya welcomes him, in her own home; an expired welcome is none.
  setPosts([])
  const welcome = (ms: number) => writeFileSync(join(bridge.home, 'maya', 'state', 'topic-welcomes.json'), JSON.stringify({ welcomes: [{ agent: ME, topic: '41', until: new Date(Date.now() + ms).toISOString() }] }))
  welcome(-1000)
  expect(await bridge.reply({ message_thread_id: 41, text: 'Late.' })).toStartWith("reply failed: This is Maya's topic")
  welcome(60_000)
  expect(await bridge.reply({ message_thread_id: 41, text: 'Welcomed.' })).toMatch(/^sent \(id: \d+\)$/)
  expect(await bridge.reply({ message_thread_id: 41, text: 'Again.' })).toMatch(/^sent \(id: \d+\)$/)
  expect(out()).toEqual(['Mine.', 'In my topic: https://t.me/c/4286764447/40/5001', 'I think so.', 'No.', 'Welcomed.', 'Again.'])
  bridge.kill()
})

test("end to end, one answer: an owners record or a post log that cannot be read, output that was cut, and a reader that hangs: each reply goes out", async () => {
  const said = 'the one-answer check could not tell, so the reply goes out: '
  const cases: Array<[Omit<Parameters<typeof startBridge>[1], 'groups'>, string]> = [
    [{ ownersText: 'not json' }, 'the topic owners record could not be read'],
    [{ owners: { '41': 'Maya' }, tailScript: 'echo "mini: UNREADABLE (timeout)" >&2; exit 3' }, 'the post logs could not be read'],
    [{ owners: { '41': 'Maya' }, tailScript: 'head -c 5000000 /dev/zero | tr "\\0" "x"' }, 'the post logs could not be read'],
    [{ owners: { '41': 'Maya' }, tailScript: 'sleep 30' }, 'the post logs'],
    [{ owners: { '41': 'Maya' }, env: { MAYA_HOME: '/nonexistent/maya' } }, "Maya's welcome record could not be read: read exited 1: no home at /nonexistent/maya"],
  ]
  await Promise.all(cases.map(async ([o, why]) => {
    const stub = startStub()
    const bridge = await startBridge(stub, { groups: groupsOpenIn('40', '41'), ...o })
    const started = Date.now()
    const text = await bridge.reply({ message_thread_id: 41 })
    expect(Date.now() - started).toBeLessThan(NOTES_TIMEOUT_MS + 3000)
    expect(text.split('\n')[0]).toMatch(/^sent \(id: \d+\)$/)
    expect(stub.of('sendMessage').length).toBe(1)
    expect(bridge.stderr().split('\n').filter(l => l.includes(said))).toEqual([expect.stringContaining(why)])
    bridge.kill()
  }))
})

test("end to end, work home: a reply and an edit that give another topic's work in detail are each held once, the gate speaks first, and the hold is one line that names what went out", async () => {
  const stub = startStub()
  const bridge = await startBridge(stub, { groups: groupsOpenIn('40', '42'), owners: { '40': ME, '41': 'Maya' } })
  const register = (work: object[]) => writeFileSync(join(bridge.home, 'agents-checkout', 'work-homes.json'), JSON.stringify({ chat_id: GROUP, topics: ['43'], work }))
  const tee = () => readFileSync(join(bridge.home, 'tee', `${BOT}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.dir === 'held')
  const details = 'Alden asked for the papers:\n1. one\n2. two\n3. three\n4. four'
  // No register, and one with no rows: nothing is held and nothing is said.
  expect(await bridge.reply({ message_thread_id: 42, text: details })).toMatch(/^sent \(id: \d+\)$/)
  register([])
  expect(await bridge.reply({ message_thread_id: 42, text: details })).toMatch(/^sent \(id: \d+\)$/)
  register([{ slug: 'alden', name: 'The Alden papers', topic: '43', topic_name: 'Papers', owner: 'Vera', home: 8800, pairs: [['Alden', 'papers']] }])
  const held = await bridge.reply({ message_thread_id: 42, text: details })
  expect(held).toStartWith('reply failed: This gives the details of work that has its home in another topic, so nothing was sent.')
  expect(held).toContain("The Alden papers (Vera's): https://t.me/c/4286764447/43/8800")
  const again = await bridge.reply({ message_thread_id: 42, text: details })
  expect(again).toMatch(/^sent \(id: \d+\)$/)
  const id = Number(/\d+/.exec(again)![0])
  expect(tee().map(e => [e.check, e.thread_id, e.work, e.again_of, e.sent_as])).toEqual([['work-home', 42, ['alden'], undefined, undefined], ['work-home', 42, undefined, tee()[0].ts, id]])
  // An edit of that message is a post here too: held once, then made. One to a line and the link is made at once.
  const edits = () => stub.of('editMessageText').length
  expect(await bridge.edit({ message_id: id, text: `${details}\n5. five` })).toStartWith('edit_message failed: This gives the details of work')
  expect(edits()).toBe(0)
  expect(await bridge.edit({ message_id: id, text: `${details}\n5. five` })).toStartWith(`edited (id: ${id})`)
  expect(await bridge.edit({ message_id: id, text: `${details}\nhttps://t.me/c/4286764447/43/8800` })).toStartWith(`edited (id: ${id})`)
  expect(edits()).toBe(2)
  // In Maya's topic the one-answer check holds it, and this one says nothing.
  const gate = await bridge.reply({ message_thread_id: 41, text: details })
  expect(gate).toStartWith("reply failed: This is Maya's topic")
  expect(gate).not.toContain('Alden')
  expect(bridge.stderr()).not.toContain('work-home check')
  bridge.kill()
})

test('end to end, name: in a topic with no owner where another bot posted, a reply is told to start with the name, and one that does is not', async () => {
  const stub = startStub()
  const bridge = await startBridge(stub, {
    groups: groupsOpenIn('40', '42'), owners: { '40': ME },
    posts: [{ ts: new Date(Date.now() - 60_000).toISOString(), dir: 'out', chat_id: GROUP, thread_id: 42, message_id: 920, reply_to: null, text: 'Vera: the ledger is reconciled.', edit: false, keyboard: [], bot: 'MK_VeraBot' }],
  })
  expect((await bridge.reply({ message_thread_id: 42, text: 'The build is green.' })).split('\n').slice(1)).toEqual([nameNote(ME)])
  expect(await bridge.reply({ message_thread_id: 42, text: 'Grady: the build is green.' })).toMatch(/^sent \(id: \d+\)$/)
  // His own topic has an owner: no such note there.
  expect(await bridge.reply({ message_thread_id: 40, text: 'The build is green.' })).toMatch(/^sent \(id: \d+\)$/)
  // No other bot has posted: nothing.
  writeFileSync(join(bridge.home, 'posts.jsonl'), '')
  expect(await bridge.reply({ message_thread_id: 42, text: 'The build is green.' })).toMatch(/^sent \(id: \d+\)$/)
  expect(stub.of('sendMessage').map(c => c.body.text)).toEqual(['The build is green.', 'Grady: the build is green.', 'The build is green.', 'The build is green.'])
  bridge.kill()
})

test('end to end, question: a post that asks is refused bare, sent with its line, and opens its wait; an edit is not asked', async () => {
  const stub = startStub()
  const bridge = await startBridge(stub, { groups: groupsOpenIn('40'), owners: { '40': ME } })
  const calls = join(bridge.home, 'store.calls')
  writeFileSync(join(bridge.home, 'bin', 'promise-store'), `#!/bin/sh\necho "$*" >> "${calls}"\n`)
  chmodSync(join(bridge.home, 'bin', 'promise-store'), 0o755)

  expect(await bridge.reply({ message_thread_id: 40, text: 'Send it?' })).toStartWith('reply failed: This post asks Monty something')
  expect(await bridge.reply({ message_thread_id: 40, text: 'Go.', reply_markup: { inline_keyboard: [[{ text: 'Yes', callback_data: 'yes' }]] } })).toStartWith('reply failed: This post asks Monty something')
  expect(stub.of('sendMessage')).toEqual([])
  expect(await bridge.reply({ message_thread_id: 40, text: 'Send it?', without_answer: { stopped: { act: 'the letter', because: ['his name'], his_words: 'searched: the post log' } } })).toMatch(/^sent \(id: 5000\)\nopened your wait \d{8}T\d{6}Z-W\d{2} on Monty, on Page's list$/)
  expect(stub.of('sendMessage').map(c => c.body.text)).toEqual(['Send it?\n\nStopped until you answer: the letter, because it goes out in your name.'])
  const ran = readFileSync(calls, 'utf8').trim().split('\n')
  expect(ran[0]).toBe('check-his-words searched: the post log')
  // The bridge reads the waits for its own sweeps too, so the open is found, not counted from the end.
  expect(ran.filter(l => l.startsWith('open ')).length).toBe(1)
  expect(await bridge.edit({ message_id: '5000', text: 'Send it now?' })).toStartWith('edited (id: 5000)')
  const tee = readFileSync(join(bridge.home, 'tee', `${BOT}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l))
  expect(tee.filter(e => e.type === 'ask').map(e => [e.dir, e.sent_as, e.choice])).toEqual([['ask', 5000, 'stopped']])
  bridge.kill()
})
