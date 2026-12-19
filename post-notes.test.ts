/**
 * The bridge tells an agent where it is posting (post-notes.ts, and notesFor
 * in outbound.ts).
 *
 * Brief: agents/Grady/design/BRIEF-the-bridge-tells-an-agent-where-it-is-posting-2026-12-19,
 * parts B, C and D. Nothing here calls Telegram: the unit tests hand the send
 * path a stub API, and the end-to-end tests run the real server.ts against a
 * stub Bot API, with a stub in place of tail-fleet-posts.
 */

import { test, expect, afterAll, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { runReply, notesFor, NOTES_TIMEOUT_MS, type ReplyDeps } from './outbound.ts'
import { replyNotes, hearsUntagged, pointsElsewhere, startsWithName, topicPostsReader, ownerNote, nameNote, UNHEARD_NOTE, RECENT_MS, type NoteDeps, type NotePost, type LogRecord } from './post-notes.ts'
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
function noteDeps(over: Partial<NoteDeps> & { owners?: Record<string, string>; log?: LogRecord[] } = {}): NoteDeps & { errs: string[] } {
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

test("owner: a reply into a topic the owners record gives to another agent names the owner, word for word", async () => {
  expect(await replyNotes(noteDeps(MAYAS), post(41))).toEqual([
    "This is Maya's topic. Stay only if Monty or Maya asked you in; otherwise one or two lines with a link, and take the rest to your own topic.",
  ])
  const r = replyWith(p => replyNotes(noteDeps(MAYAS), p))
  expect(await r.reply({ message_thread_id: 41 })).toBe(`sent (id: 500)\n${ownerNote('Maya')}`)
  // With the unheard note, when this bot is absent there too: that one first.
  expect(await replyNotes(absentDeps(MAYAS), post(41))).toEqual([UNHEARD_NOTE, ownerNote('Maya')])
})

test("owner: no note in this agent's own topic, in a topic with no owner, or in another chat", async () => {
  expect(await replyNotes(noteDeps(MAYAS), post(40))).toEqual([])
  expect(await replyNotes(noteDeps(MAYAS), post(42))).toEqual([])
  expect(await replyNotes(noteDeps({ ...MAYAS, access: () => ({ allowFrom: [MONTY], groups: { '-100999': { requireMention: false, allowFrom: [] } } }), isForum: () => false }), post(41, 'Done.', '-100999'))).toEqual([])
})

test("owner: left out when Monty's newest post there within 24 hours tags this agent, names it, or replies to it", async () => {
  const quiet = async (log: LogRecord[]) => (await replyNotes(noteDeps({ ...MAYAS, log }), post(41))).length === 0
  expect(await quiet([his(41, 900, '@MK_GradyBot can you look at this?')])).toBe(true)
  expect(await quiet([his(41, 900, '@grady look')])).toBe(true)
  expect(await quiet([his(41, 900, 'Grady what do you think?')])).toBe(true)
  expect(await quiet([his(41, 900, 'yes go on', { reply_to: 7000 })])).toBe(true)
  // Not when it tags someone else, replies to someone else's message, or says nothing to this agent.
  expect(await quiet([his(41, 900, '@MK_PageBot can you look at this?')])).toBe(false)
  expect(await quiet([his(41, 900, 'yes go on', { reply_to: 7001 })])).toBe(false)
  expect(await quiet([his(41, 900, 'lovely track')])).toBe(false)
  // His NEWEST post decides: an older tag under a newer post to someone else is no invitation now.
  expect(await quiet([his(41, 900, 'Grady what do you think?', { at: 2 * HOUR }), his(41, 901, 'thanks Maya', { at: HOUR })])).toBe(false)
  // Within 24 hours.
  expect(await quiet([his(41, 900, 'Grady what do you think?', { at: 23 * HOUR })])).toBe(true)
  expect(await quiet([his(41, 900, 'Grady what do you think?', { at: 25 * HOUR })])).toBe(false)
  // In that topic, from him: another topic's tag, a bot's post in his name, a tap row and another user are not it.
  expect(await quiet([his(40, 900, 'Grady what do you think?')])).toBe(false)
  expect(await quiet([{ ...his(41, 900, 'Grady what do you think?'), from_id: '999' }])).toBe(false)
  expect(await quiet([{ ...his(41, 900, 'Grady what do you think?'), from_is_bot: true }])).toBe(false)
  expect(await quiet([his(41, 900, 'Grady what do you think?'), { ts: ago(MIN), dir: 'in', type: 'tap', chat_id: GROUP, thread_id: 41, tap_on: 950, user_id: MONTY, data: 'x' }])).toBe(true)
})

test("owner: left out when the owner's newest post there within 24 hours tags this agent, names it, or replies to it", async () => {
  const quiet = async (log: LogRecord[]) => (await replyNotes(noteDeps({ ...MAYAS, log }), post(41))).length === 0
  expect(await quiet([bots('Maya', 41, 910, '@MK_GradyBot is the bridge dropping these?')])).toBe(true)
  expect(await quiet([bots('Maya', 41, 910, 'Grady, is the bridge dropping these?')])).toBe(true)
  expect(await quiet([bots('Maya', 41, 910, 'Go on.', { reply_to: 7000 })])).toBe(true)
  expect(await quiet([bots('Maya', 41, 910, 'Now playing: Fugazi')])).toBe(false)
  // Another agent's tag there is not the owner's, nor Monty's.
  expect(await quiet([bots('Page', 41, 910, '@MK_GradyBot is the bridge dropping these?')])).toBe(false)
  // The owner's NEWEST post decides, as its latest line has it, and only within 24 hours.
  expect(await quiet([bots('Maya', 41, 910, 'Grady, look', { at: 2 * HOUR }), bots('Maya', 41, 911, 'Now playing: Fugazi', { at: HOUR })])).toBe(false)
  expect(await quiet([bots('Maya', 41, 910, 'Now playing', { at: 2 * HOUR }), bots('Maya', 41, 910, 'Grady, look', { at: HOUR, edit: true })])).toBe(true)
  expect(await quiet([bots('Maya', 41, 910, 'Grady, look', { at: 25 * HOUR })])).toBe(false)
  // Either one is enough: his newest post is to Maya, and hers asks this agent in.
  expect(await quiet([his(41, 900, 'thanks Maya'), bots('Maya', 41, 910, 'Grady, look')])).toBe(true)
})

test('owner: left out for at most two lines with a link to another topic, and the post logs are not read for it', async () => {
  let reads = 0
  const deps = () => noteDeps({ ...MAYAS, posts: async () => { reads++; return [] } })
  const quiet = async (text: string, thread = 41) => (await replyNotes(deps(), post(thread, text))).length === 0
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
  expect(await replyNotes(deps, post(41))).toEqual([UNHEARD_NOTE])
  expect(deps.errs).toEqual(['telegram channel: no note on whose topic a reply went to: the topic owners record could not be read: timed out\n'])
})

test('owner: post logs that cannot be read show no invitation, so the note is given, with one line on stderr', async () => {
  const deps = noteDeps({ ...MAYAS, posts: async () => undefined })
  expect(await replyNotes(deps, post(41))).toEqual([ownerNote('Maya')])
  expect(deps.errs.length).toBe(1)
  expect(deps.errs[0]).toContain('the post logs could not be read')
})

test('owner: an owners reader or a post reader that throws leaves the plain sent result', async () => {
  for (const broken of [
    noteDeps({ ...MAYAS, readOwners: async () => { throw new Error('owners reader broke') } }),
    noteDeps({ ...MAYAS, posts: async () => { throw new Error('post reader broke') } }),
    noteDeps({ ...MAYAS, log: [his(41, 900, 'hello')], roster: () => { throw new Error('roster broke') } }),
    noteDeps({ ...MAYAS, log: [his(41, 900, 'hello', { reply_to: 7000 })], ownMessage: () => { throw new Error('own-sent broke') } }),
  ]) {
    const r = replyWith(p => replyNotes(broken, p))
    let text = ''
    const err = await stderrOf(async () => { text = await r.reply({ message_thread_id: 41 }) })
    expect(text).toBe('sent (id: 500)')
    expect(err).toContain('broke')
    expect(r.sent.length).toBe(1)
  }
})

test('owner: a bridge that does not know its agent gives no owner note', async () => {
  expect(await replyNotes(noteDeps({ ...MAYAS, agent: '<Agent>' }), post(41))).toEqual([])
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
  expect(await replyNotes(noteDeps({ ...MAYAS, log }), post(42, 'The build is green.'))).toEqual(['Several agents talk here: start with your name ("Grady: ...").'])
  const r = replyWith(p => replyNotes(noteDeps({ ...MAYAS, log }), p))
  expect(await r.reply({ message_thread_id: 42, text: 'Green.' })).toBe(`sent (id: 500)\n${nameNote('Grady')}`)
  // After the unheard note, when this bot is absent there too.
  expect(await replyNotes(absentDeps({ ...MAYAS, log }), post(42, 'The build is green.'))).toEqual([UNHEARD_NOTE, nameNote('Grady')])
})

test('name: a reply that begins with this agent\'s name adds nothing, and the post logs are not read for it', async () => {
  let reads = 0
  const deps = noteDeps({ ...MAYAS, posts: async () => { reads++; return [bots('Vera', 42, 920, 'Vera: hello')] } })
  for (const text of ['Grady: the build is green.', 'Grady here. Green.', '*Grady:* green', '  Grady, for the record: green', "Grady's read: green"]) {
    expect(await replyNotes(deps, post(42, text))).toEqual([])
  }
  expect(reads).toBe(0)
  // The name somewhere else, another agent's name first, and a longer word are not it.
  for (const text of ['The build is green. Grady', 'Vera: Grady says green', 'Gradys build is green', 'grady: green']) {
    expect(startsWithName(text, 'Grady')).toBe(false)
  }
})

test('name: nothing where no other agent posted in the last 24 hours', async () => {
  const quiet = async (log: LogRecord[], thread = 42) => (await replyNotes(noteDeps({ ...MAYAS, log }), post(thread, 'The build is green.'))).length === 0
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

test('name: only in a topic with no owner: an owned topic gets the owner note or none, never this one', async () => {
  const log = [bots('Vera', 41, 920, 'Vera: hello'), bots('Vera', 40, 921, 'Vera: hello')]
  expect(await replyNotes(noteDeps({ ...MAYAS, log }), post(41, 'The build is green.'))).toEqual([ownerNote('Maya')])
  expect(await replyNotes(noteDeps({ ...MAYAS, log }), post(40, 'The build is green.'))).toEqual([])
})

test('name: no note when the owner cannot be read, the post logs cannot be read, or this bot does not know its username', async () => {
  const log = [bots('Vera', 42, 920, 'Vera: hello')]
  const noOwners = noteDeps({ readOwners: async () => ({ ok: false, why: 'timed out' }), log })
  expect(await replyNotes(noOwners, post(42, 'Green.'))).toEqual([])
  expect(noOwners.errs.length).toBe(1)
  const noPosts = noteDeps({ ...MAYAS, posts: async () => undefined })
  expect(await replyNotes(noPosts, post(42, 'Green.'))).toEqual([])
  expect(noPosts.errs).toEqual(['telegram channel: the post logs could not be read, so nothing shows whether several agents talk in the topic\n'])
  expect(await replyNotes(noteDeps({ ...MAYAS, log, bot: () => '' }), post(42, 'Green.'))).toEqual([])
})

test('name: a post reader that throws leaves the plain sent result', async () => {
  const r = replyWith(p => replyNotes(noteDeps({ ...MAYAS, posts: async () => { throw new Error('post reader broke') } }), p))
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
async function startBridge(stub: ReturnType<typeof startStub>, o: { groups: Record<string, GroupPolicy>; owners?: Record<string, string>; ownersText?: string; posts?: object[]; tailScript?: string }) {
  const home = mkdtempSync(join(tmpdir(), 'notes-e2e-'))
  const state = join(home, `telegram-${ME.toLowerCase()}`)
  mkdirSync(state)
  mkdirSync(join(home, 'bin'))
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

test("end to end, owner: a reply into another agent's topic names the owner until Monty or the owner asks this agent in, and a two-line pointer is left alone", async () => {
  const stub = startStub()
  const now = Date.now()
  const at = (ms: number) => new Date(now - ms).toISOString()
  const bridge = await startBridge(stub, { groups: groupsOpenIn('40', '41'), owners: { '40': ME, '41': 'Maya' } })
  const setPosts = (posts: object[]) => writeFileSync(join(bridge.home, 'posts.jsonl'), posts.map(p => JSON.stringify(p)).join('\n') + '\n')
  const notes = async (args: Record<string, unknown>) => (await bridge.reply(args)).split('\n').slice(1)

  expect(await notes({ message_thread_id: 41 })).toEqual([ownerNote('Maya')])
  // The topic's last day was asked of the post logs' one reader, for that topic.
  expect(readFileSync(join(bridge.home, 'tail.calls'), 'utf8')).toMatch(/--json --since \S+ --thread 41\n/)
  // His own topic, and a two-line pointer to another topic.
  expect(await notes({ message_thread_id: 40 })).toEqual([])
  expect(await notes({ message_thread_id: 41, text: 'Taking this to my topic: https://t.me/c/4286764447/40/5001' })).toEqual([])
  // Monty names him there.
  setPosts([{ ts: at(60_000), dir: 'in', chat_id: GROUP, thread_id: 41, message_id: 900, reply_to: null, from_user: 'monty', from_id: MONTY, from_is_bot: false, text: 'Grady what do you think?', delivered: true, bot: 'MK_MayaBot' }])
  expect(await notes({ message_thread_id: 41 })).toEqual([])
  // His next post there is to Maya: the invitation is over. Then Maya tags him.
  const toMaya = { ts: at(30_000), dir: 'in', chat_id: GROUP, thread_id: 41, message_id: 901, reply_to: null, from_user: 'monty', from_id: MONTY, from_is_bot: false, text: 'thanks Maya', delivered: true, bot: 'MK_MayaBot' }
  setPosts([toMaya])
  expect(await notes({ message_thread_id: 41 })).toEqual([ownerNote('Maya')])
  setPosts([toMaya, { ts: at(10_000), dir: 'out', chat_id: GROUP, thread_id: 41, message_id: 902, reply_to: null, text: '@MK_GradyBot is the bridge dropping these?', edit: false, keyboard: [], bot: 'MK_MayaBot' }])
  expect(await notes({ message_thread_id: 41 })).toEqual([])
  // Nothing was added to any post.
  expect(stub.of('sendMessage').every(c => !String(c.body.text).includes("Maya's topic"))).toBe(true)
  bridge.kill()
})

test('end to end, owner: an owners record that cannot be read, and a post reader that hangs, leave a reply sent and its result plain', async () => {
  const stub = startStub()
  const unreadable = await startBridge(stub, { groups: groupsOpenIn('40', '41'), ownersText: 'not json' })
  expect(await unreadable.reply({ message_thread_id: 41 })).toMatch(/^sent \(id: \d+\)$/)
  expect(unreadable.stderr()).toContain('no note on whose topic a reply went to: the topic owners record could not be read')
  unreadable.kill()
  // The reader of the post logs never answers: the reply's result comes back plain within the bound.
  const hung = await startBridge(stub, { groups: groupsOpenIn('40', '41'), owners: { '41': 'Maya' }, tailScript: 'sleep 30' })
  const started = Date.now()
  const text = await hung.reply({ message_thread_id: 41 })
  expect(Date.now() - started).toBeLessThan(NOTES_TIMEOUT_MS + 3000)
  expect(text.split('\n')[0]).toMatch(/^sent \(id: \d+\)$/)
  hung.kill()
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
