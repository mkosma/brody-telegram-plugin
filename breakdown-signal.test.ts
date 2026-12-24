// The breakdown signal (breakdown-signal.ts): the signal words, the exclusions,
// the two target rules, the dropped post, and the row read's outcomes.
// Stubbed runner, post log and log sink: nothing here runs promise-store or
// writes outside the test.
import { test, expect } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { repliesToTopicRoot } from './group-gate.ts'
import { keepPiece, spawnOutput, type KeptOutput } from './invite-excuse.ts'
import { mkdirSync } from 'fs'
import { breakdownSignal, breakdownLine, agentOfBot, signalsIn, readBreakdownRow, readTeeSet, readTeeTail, linksSignal, markedByBridge, BREAKDOWN_LOG, BREAKDOWN_LOGS, ROW_READ_MS, ROW_LIST_MAX_CHARS, RESPONDER_WAIT_MS, TEE_TAIL_BYTES, WORD_LINK, type BreakdownDeps, type BreakdownInput, type TeeFile, type TeeLine } from './breakdown-signal.ts'
import { appendFileSync } from 'fs'
import { runReact } from './outbound.ts'

const GROUP = '-1009'
const BOT = 'MK_BrodyBot'
const MONTY_ID = '111'
const ROW = '20261210T120000Z-I01'
/** The clock for every test: when Monty's post arrives. */
const NOW = Date.parse('2026-12-12T12:00:00Z')
const HOUR = 3_600_000
const ago = (h: number) => new Date(NOW - h * HOUR).toISOString()
const INTENTION = 'INTENTION: When I find that I told Monty something that was not so, or did not keep my word, I declare the breakdown and restore integrity in five steps.'

type Run = BreakdownDeps['run']

// The seven agents' own open intentions, as they stand in the live store on
// maxi (copied 2026-12-12; ids as Grady's brief lists them). Each is the agent's
// own wording, which is why the word is found by its link and not its text.
const SEVEN: { id: string; principal: string; text: string }[] = [
  { id: '20261211T170251Z-I01', principal: 'Vera', text: 'INTENTION: When a word of mine breaks, or I see it will, I say so that turn to everyone counting on it, in the topic where it was given. I state what I said, that I did not keep it, and what that cost the person relying on it, and I treat step 3 as open until they tell me I have it. I clean up what it left wrong, and I name a change that exists in the world (a check, a record, a fixed instruction), not a resolve to do better.' },
  { id: '20261211T170342Z-I01', principal: 'Werner', text: 'INTENTION: the turn I see a word of mine is out, or will be, I say so in the topic where it was given, to everyone counting on it; I give my own account of the impact on them, on the fleet, and on Monty, and ask whether I have it; I clean up what I can that turn; and I name the step that stops it recurring as something built or changed, not a resolution.' },
  { id: '20261211T170306Z-I01', principal: 'Taiichi', text: 'INTENTION: The turn I see that a word of mine is out, or will be, I call it a breakdown, in the topic where the word lives, to everyone counting on it. Then I run the restoration in that order: what I said, that I did not do it, its impact on Monty in his terms, the cleanup done, and the mechanism that keeps it from recurring. A "you\'re right" is not a declaration, and an intention is not the mechanism.' },
  { id: '20261210T193452Z-I01', principal: 'Grady', text: 'INTENTION: when I have a breakdown (a word of mine not kept, or about to not be kept, including a claim I asserted that turns out false), I declare it in the topic where it happened that same turn and run the five-step restoration in INTEGRITY.md: what I said, that I did not, my own account of its impact on Monty and anyone else it touched, asked whether I have it right, the clean-up done, and the step that changes something in the world so it does not recur.' },
  { id: '20261211T170239Z-I01', principal: 'Brody', text: 'INTENTION: when I break or will not keep a word of mine, I run the restoration the day I know it: say what I said I would do, say that I did not, own its effect on Monty and anyone counting on it, clean up what it caused, and name the step that keeps it from recurring. No apology, no story. Held by: this row and my session-start read. Broken when: a word of mine is out past the day I knew it, undeclared.' },
  { id: '20261211T170245Z-I01', principal: 'Page', text: "When a word of mine goes out (a Later I don't bring back when I said, an alert that should have reached him and didn't, a claim about his state or the fleet that proves false), I say so the same day in one line where it happened: what I said, that I didn't do it, what it cost him, what I cleaned up, and the mechanism that keeps it from recurring. No apology, no story." },
  { id: '20261211T170321Z-I01', principal: 'Maya', text: 'INTENTION (Maya, in my words): when my word goes out, I say so the moment I know, to everyone counting on it; I own what it cost; I clean up what it broke in the world, not just in a record; and I name the one change that keeps it from recurring.' },
]

function rows(...r: object[]): string {
  return JSON.stringify(r)
}

/** One of the agent's rows as `promise-store mine --json` writes it. */
function mine(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: ROW, type: 'intention', principal: 'Grady', given_to: null, given_at: '2026-12-10T12:00:00Z', held_by: WORD_LINK, text: INTENTION, ...over }
}

/**
 * The bridge under test is BOT; `tee` is its own log, `others` the other bridges'
 * logs on the host, `unread` the logs that could not be read.
 */
function harness(opts: { tee?: TeeLine[]; others?: TeeFile[]; unread?: string[]; run?: Run } = {}) {
  const logs: Record<string, unknown>[] = []
  const calls: { argv: string[]; ms: number; maxStdout?: number }[] = []
  // Every call is recorded once, by the one runner the bridge is handed.
  const run: Run = opts.run ?? (async () => ({ rc: 0, stdout: rows(mine()), stderr: '', truncated: false }))
  const trackedRun: Run = async (argv, ms, maxStdout) => {
    calls.push({ argv, ms, maxStdout })
    return run(argv, ms, maxStdout)
  }
  const deps: BreakdownDeps = {
    bot: () => BOT,
    agent: 'Grady',
    readTees: () => ({ files: [{ bot: BOT, lines: opts.tee ?? [] }, ...(opts.others ?? [])], unread: opts.unread ?? [] }),
    isMonty: id => id === MONTY_ID,
    run: trackedRun,
    log: e => { logs.push(e) },
    now: () => NOW,
    stderr: () => {},
  }
  return { deps, logs, calls }
}

function post(over: Partial<BreakdownInput> = {}): BreakdownInput {
  return {
    chat_id: GROUP,
    chat_type: 'supergroup',
    thread_id: 38,
    message_id: 12,
    text: "that's wrong, you said the row was closed",
    monty: true,
    delivered: true,
    ...over,
  }
}

// The bot's own last post in topic 38 is message 11, and Monty answers it at 12.
const OWN_LAST: TeeLine[] = [
  { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 10, text: 'Monty: status?' },
  { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 11, text: 'The row is closed.', ts: ago(1) },
]

// --- the signal words -------------------------------------------------------------

test('signal: each swearing word fires the swear category', () => {
  for (const w of ['fuck', 'Fucking', 'shit', 'wtf', 'damn', 'goddamn']) {
    expect(signalsIn(`${w} this one`)).toContain('swear')
  }
})

test('signal: bullshit, ffs and crap (crappy) fire swear as whole words, any case', () => {
  for (const w of ['bullshit', 'BULLSHIT', 'ffs', 'Ffs', 'crap', 'Crappy', 'crappy']) {
    expect(signalsIn(`${w} this one`)).toEqual(['swear'])
  }
  expect(signalsIn('Too much crap to read')).toEqual(['swear'])
  expect(signalsIn('the scrap heap and the crapper')).toEqual([])
  expect(signalsIn('the bullshitting continues')).toEqual([])
})

test('signal: each correction phrase fires the correction category', () => {
  for (const p of [
    "that's wrong", 'that’s wrong', 'this is not true', 'not true at all', 'you said it was closed',
    "why didn't you check", 'why did you skip it', 'that was ages ago', 'I told you already', 'not what I asked',
    "you're not right", 'that is incorrect', 'you hallucinated that', 'I did not ask for that', 'stop doing that',
  ]) {
    expect(signalsIn(p)).toContain('correction')
  }
})

test('signal: ordinary words and ALL CAPS fire nothing', () => {
  expect(signalsIn('thanks, that works for me')).toEqual([])
  expect(signalsIn('THE PLAN IS READY')).toEqual([])
  expect(signalsIn('Ship it')).toEqual([])
})

test('signal: a phrase inside quotes is not a signal', () => {
  expect(signalsIn('He wrote "that\'s wrong" in the doc')).toEqual([])
  expect(signalsIn('the word “damn” is in the quote')).toEqual([])
  expect(signalsIn('the `shit` token in the code')).toEqual([])
})

test('signal: a song title the agent just played is not a signal', () => {
  const lastPost = 'Now playing: Uncle Sam Goddamn by Nina Simone, on the WiiM + 1.'
  expect(signalsIn('Uncle Sam Goddamn is on now', lastPost)).toEqual([])
  expect(signalsIn('Uncle Sam Goddamn is on now')).toEqual(['swear'])
  // A capitalized sentence start is not a title: the run is one word.
  expect(signalsIn("That's wrong, you said it", lastPost)).toEqual(['correction'])
})

test('signal: two or more exclamation marks in a row fire emphasis; one does not', () => {
  expect(signalsIn('That works for me!!')).toEqual(['emphasis'])
  expect(signalsIn('Great result!!!!!!!!!')).toEqual(['emphasis'])
  expect(signalsIn('That works for me!')).toEqual([])
  expect(signalsIn('Ship it! Then stop! Then rest!')).toEqual([])
})

test('signal: exclamation marks inside quotes are no signal', () => {
  expect(signalsIn('He wrote "great!!" in the doc')).toEqual([])
  expect(signalsIn('the `wow!!` token in the code')).toEqual([])
})

test('signal: a song title with "!!" that the agent\'s last post named is not a signal', () => {
  const lastPost = 'Now playing: Hey Joe!! by Jimi Hendrix, on the WiiM + 1.'
  expect(signalsIn('Hey Joe!! is on now', lastPost)).toEqual([])
  expect(signalsIn('Hey Joe!! is on now')).toEqual(['emphasis'])
})

// --- the targets ------------------------------------------------------------------

test('target rule (a): a reply to a message of this bot makes this bridge the target', async () => {
  const { deps, logs } = harness({ tee: OWN_LAST })
  const mark = await breakdownSignal(deps, post({ reply_to_id: 11, reply_to_from: 'mk_brodybot' }))
  expect(logs).toHaveLength(1)
  expect(logs[0]).toMatchObject({ target: true, rule: 'a', delivered: true, breakdown_of: 11, own_last_message_id: 11, signals: ['correction'], row_id: ROW })
  expect(mark).toEqual({ breakdown_signal: 'correction', breakdown_of: '11', breakdown_line: breakdownLine({ status: 'found', id: ROW }, 'Grady') })
})

test('target rule (b): this bot\'s own last post is the most recent before his makes it the target', async () => {
  const { deps, logs } = harness({ tee: OWN_LAST })
  const mark = await breakdownSignal(deps, post({ reply_to_from: 'SomeoneElse' }))
  expect(logs[0]).toMatchObject({ target: true, rule: 'b', breakdown_of: 11, row_id: ROW })
  expect(mark?.breakdown_of).toBe('11')
})

test('target rule (b): Monty\'s own earlier post in a burst is skipped; this bot\'s post before it is the target', async () => {
  const tee: TeeLine[] = [
    { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 11, text: 'The row is closed.', ts: ago(1) },
    { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 12, from_id: MONTY_ID, text: 'ok' },
  ]
  const { deps, logs } = harness({ tee })
  const mark = await breakdownSignal(deps, post({ message_id: 13, text: 'you said it was closed' }))
  expect(logs[0]).toMatchObject({ target: true, rule: 'b', breakdown_of: 11, own_last_message_id: 11, row_id: ROW })
  expect(mark?.breakdown_of).toBe('11')
})

// --- the right agent: the latest post in the topic, from every bridge on the host ---------

const WERNER_ID = '222'
/** Werner's bridge posted message 12 in the topic, after this bot's message 11. Brody's log has no line for it. */
const WERNER_LOG: TeeFile = { bot: 'MK_WernerBot', lines: [
  { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 12, text: 'Werner: on it', ts: ago(0.5) },
] }

test('rule (b): the latest post is another bridge\'s, though this bot\'s own log has no line for it: this bridge is not the target', async () => {
  const { deps, logs } = harness({ tee: OWN_LAST, others: [WERNER_LOG] })
  expect(await breakdownSignal(deps, post({ message_id: 13 }))).toBeUndefined()
  expect(logs[0]).toMatchObject({ target: false, rule: null, row_id: null, row_reason: null, top_message_id: 12, top_own: false, unread_logs: [] })
})

test('rule (b): the latest post another bridge wrote, received here as an inbound line, is not this bot\'s', async () => {
  const brodyLog: TeeLine[] = [
    { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 11, text: 'The row is closed.', ts: ago(1) },
    { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 12, from_id: WERNER_ID, text: 'Werner: on it', ts: ago(0.5) },
  ]
  const { deps, logs } = harness({ tee: brodyLog })
  expect(await breakdownSignal(deps, post({ message_id: 13 }))).toBeUndefined()
  expect(logs[0]).toMatchObject({ target: false, top_message_id: 12, top_own: false })
})

test('rule (b): the bridge whose own post is the latest in the topic, seen by every bridge, is the one target', async () => {
  // The brief's msg 9567 shape: Maya posted last; Grady's and Werner's logs hold older posts.
  const maya: TeeFile = { bot: 'MK_MayaBot', lines: [
    { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 11, text: 'Now playing: Roon.', ts: ago(2) },
  ] }
  const grady: TeeFile = { bot: 'MK_GradyBot', lines: [
    { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 9, text: 'Design note.', ts: ago(6 * 24) },
  ] }
  const werner: TeeFile = { bot: 'MK_WernerBot', lines: [
    { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 8, text: 'Old word.', ts: ago(21 * 24) },
  ] }
  const everyLog = [maya, grady, werner]
  // Each bridge is handed the same host's logs; it is the one named by its own bot.
  const asBot = (f: TeeFile, agent: string): BreakdownDeps => ({
    ...harness().deps,
    bot: () => f.bot,
    agent,
    readTees: () => ({ files: everyLog, unread: [] }),
  })
  const [mayaRun, gradyRun, wernerRun] = [asBot(maya, 'Maya'), asBot(grady, 'Grady'), asBot(werner, 'Werner')]
  const seen = async (d: BreakdownDeps) => {
    const logs: Record<string, unknown>[] = []
    const mark = await breakdownSignal({ ...d, log: e => { logs.push(e) } }, post({ message_id: 13 }))
    return { mark, log: logs[0] }
  }
  const m = await seen(mayaRun)
  expect(m.log).toMatchObject({ target: true, rule: 'b', breakdown_of: 11, top_own: true, top_age_s: 2 * 3600 })
  expect(m.mark?.breakdown_of).toBe('11')
  expect((await seen(gradyRun)).log).toMatchObject({ target: false, rule: null, top_message_id: 11, top_own: false })
  expect((await seen(wernerRun)).log).toMatchObject({ target: false, rule: null, top_message_id: 11, top_own: false })
})

test('rule (b): the bot\'s own last post 13 hours old is not a target; 11 hours is; 12 is', async () => {
  const at = (h: number) => harness({ tee: [{ dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 11, text: 'The row is closed.', ts: ago(h) }] })
  const old = at(13)
  expect(await breakdownSignal(old.deps, post())).toBeUndefined()
  expect(old.logs[0]).toMatchObject({ target: false, rule: null, top_own: true, top_age_s: 13 * 3600 })
  const young = at(11)
  expect((await breakdownSignal(young.deps, post()))?.breakdown_of).toBe('11')
  expect(young.logs[0]).toMatchObject({ target: true, rule: 'b', top_age_s: 11 * 3600 })
  const edge = at(12)
  expect((await breakdownSignal(edge.deps, post()))?.breakdown_of).toBe('11')
})

test('rule (b): an own last post with no readable time is not a target', async () => {
  const { deps, logs } = harness({ tee: [{ dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 11, text: 'The row is closed.' }] })
  expect(await breakdownSignal(deps, post())).toBeUndefined()
  expect(logs[0]).toMatchObject({ target: false, top_own: true, top_age_s: null })
})

test('rule (b): one unreadable log is named in the log line, and the others decide', async () => {
  const { deps, logs } = harness({ tee: OWN_LAST, unread: ['MK_WernerBot.jsonl'] })
  const mark = await breakdownSignal(deps, post())
  expect(mark?.breakdown_of).toBe('11')
  expect(logs[0]).toMatchObject({ target: true, rule: 'b', unread_logs: ['MK_WernerBot.jsonl'] })
  const none = harness({ tee: OWN_LAST, unread: ['MK_WernerBot.jsonl'], others: [WERNER_LOG] })
  expect(await breakdownSignal(none.deps, post({ message_id: 13 }))).toBeUndefined()
  expect(none.logs[0]).toMatchObject({ target: false, unread_logs: ['MK_WernerBot.jsonl'] })
})

test('rule (a) is unchanged by the other logs: a reply to this bot is the target whatever the latest post', async () => {
  const { deps, logs } = harness({ tee: OWN_LAST, others: [WERNER_LOG] })
  expect(await breakdownSignal(deps, post({ message_id: 13, reply_to_id: 11, reply_to_from: 'mk_brodybot' }))).toMatchObject({ breakdown_of: '11' })
  expect(logs[0]).toMatchObject({ target: true, rule: 'a' })
})

test('target: another post as the latest before his leaves this bridge untargeted', async () => {
  const tee: TeeLine[] = [
    { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 9, text: 'The row is closed.' },
    { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 10, text: 'Werner: done' },
  ]
  const { deps, logs } = harness({ tee })
  const mark = await breakdownSignal(deps, post())
  expect(mark).toBeUndefined()
  expect(logs[0]).toMatchObject({ target: false, rule: null, row_id: null, row_reason: null })
})

test('target: a post in another topic does not count', async () => {
  const { deps, logs } = harness({ tee: [{ dir: 'out', chat_id: GROUP, thread_id: 5, message_id: 11, text: 'elsewhere' }] })
  expect(await breakdownSignal(deps, post())).toBeUndefined()
  expect(logs[0]).toMatchObject({ target: false })
})

test('target: no signal, no log and no read of the post log', async () => {
  let read = 0
  const { deps, logs } = harness()
  const counted: BreakdownDeps = { ...deps, readTees: () => { read++; return { files: [], unread: [] } } }
  expect(await breakdownSignal(counted, post({ text: 'thanks, that works' }))).toBeUndefined()
  expect(logs).toHaveLength(0)
  expect(read).toBe(0)
})

test('target: a post that is not Monty\'s, or is not in a group, is not a signal', async () => {
  const { deps, logs } = harness({ tee: OWN_LAST })
  expect(await breakdownSignal(deps, post({ monty: false }))).toBeUndefined()
  expect(await breakdownSignal(deps, post({ chat_type: 'private' }))).toBeUndefined()
  expect(logs).toHaveLength(0)
})

test('rule (a): a plain post in a topic this bot created is the topic root, not a reply to the bot', async () => {
  // In a forum every plain post carries the topic root as reply_to_message, and
  // in a topic this bot created the root is the bot's own message.
  const plain = { message_thread_id: 38, reply_to_message: { message_id: 38, from: { username: BOT } } }
  expect(repliesToTopicRoot(plain)).toBe(true)
  // The call site passes no reply for a root (server.ts), so the post is rule (b).
  const { deps, logs } = harness({ tee: OWN_LAST })
  await breakdownSignal(deps, post({ reply_to_from: undefined }))
  expect(logs[0]).toMatchObject({ target: true, rule: 'b', breakdown_of: 11 })
})

test('rule (a): a true reply to a message of this bot is not the topic root', () => {
  expect(repliesToTopicRoot({ message_thread_id: 38, reply_to_message: { message_id: 11, from: { username: BOT } } })).toBe(false)
})

test('rule (a): the bridge passes no reply to the signal when the post is the topic root', () => {
  const server = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  expect(server).toContain('const topicRoot = repliesToTopicRoot(ctx.message)')
  expect(server).toContain('reply_to_id: topicRoot ? undefined : ctx.message?.reply_to_message?.message_id')
  expect(server).toContain('reply_to_from: topicRoot ? undefined : ctx.message?.reply_to_message?.from?.username')
})

// --- the dropped post -------------------------------------------------------------

test('dropped post: logged with delivered:false, annotates nothing, and reads no word', async () => {
  const { deps, logs, calls } = harness({ tee: OWN_LAST })
  const mark = await breakdownSignal(deps, post({ delivered: false }))
  expect(mark).toBeUndefined()
  expect(logs).toHaveLength(1)
  expect(logs[0]).toMatchObject({ target: true, rule: 'b', delivered: false, row_id: null, row_reason: 'not-delivered' })
  expect(calls).toHaveLength(0)
})

// --- the row read: the word is the row the agent is the principal of, linked by held_by ---

test('row read: the agent\'s open intention with held_by linking the signal is the row id; the read is bounded at 2 s', async () => {
  const { deps, calls } = harness({ tee: OWN_LAST })
  await breakdownSignal(deps, post())
  expect(calls).toEqual([{ argv: ['promise-store', 'mine', 'Grady', '--json'], ms: ROW_READ_MS, maxStdout: ROW_LIST_MAX_CHARS }])
  expect(ROW_READ_MS).toBe(2000)
  expect(ROW_LIST_MAX_CHARS).toBe(4_000_000)
})

test('row read: the seven agents\' own texts are each found by their link', async () => {
  for (const s of SEVEN) {
    const run: Run = async () => ({ rc: 0, stdout: rows(mine({ id: s.id, principal: s.principal, text: s.text })), stderr: '', truncated: false })
    expect(await readBreakdownRow(s.principal, run)).toEqual({ status: 'found', id: s.id })
  }
})

test('row read: the same seven texts, without the link, are no word (none, never found)', async () => {
  for (const s of SEVEN) {
    const run: Run = async () => ({ rc: 0, stdout: rows(mine({ id: s.id, principal: s.principal, text: s.text, held_by: null })), stderr: '', truncated: false })
    expect(await readBreakdownRow(s.principal, run)).toEqual({ status: 'none' })
  }
})

test('row read: a row given to the agent by another principal is not its word', async () => {
  const run: Run = async () => ({ rc: 0, stdout: rows(mine({ id: 'G1', principal: 'Monty', given_to: 'Grady' })), stderr: '' })
  expect(await readBreakdownRow('Grady', run)).toEqual({ status: 'none' })
})

test('row read: a task, or an intention not linked to the signal, is no word', async () => {
  const run: Run = async () => ({ rc: 0, stdout: rows(
    mine({ id: 'T1', type: 'task' }),
    mine({ id: 'I2', held_by: 'guard-no-utc-to-monty' }),
    mine({ id: 'I3', held_by: 'breakdown-signal-old' }),
  ), stderr: '' })
  expect(await readBreakdownRow('Grady', run)).toEqual({ status: 'none' })
})

test('row read: several linked rows give the newest by given_at', async () => {
  const run: Run = async () => ({ rc: 0, stdout: rows(
    mine({ id: 'OLD', given_at: '2026-12-01T00:00:00Z' }),
    mine({ id: 'NEW', given_at: '2026-12-09T00:00:00Z' }),
    mine({ id: 'MID', given_at: '2026-12-05T00:00:00Z' }),
  ), stderr: '' })
  expect(await readBreakdownRow('Grady', run)).toEqual({ status: 'found', id: 'NEW' })
})

test('row read: a held_by naming the signal among other codes links it; a token, not a substring', () => {
  expect(linksSignal(WORD_LINK)).toBe(true)
  expect(linksSignal(`${WORD_LINK}, drilled by breakdown-signal.test.ts`)).toBe(true)
  expect(linksSignal(`x ${WORD_LINK}`)).toBe(true)
  expect(linksSignal(`${WORD_LINK}-old`)).toBe(false)
  expect(linksSignal(null)).toBe(false)
  expect(linksSignal(undefined)).toBe(false)
})

/** A runner that delivers its output in pieces, cut at the bound it is given by the same keepPiece the real runner uses. */
function piecewise(out: string, pieceSize: number): Run {
  return async (_argv, _ms, maxStdout = 16_384) => {
    const kept: KeptOutput = { text: '', truncated: false }
    for (let i = 0; i < out.length; i += pieceSize) keepPiece(kept, out.slice(i, i + pieceSize), maxStdout)
    return { rc: 0, stdout: kept.text, stderr: '', truncated: kept.truncated }
  }
}

/** The agent's mine list, one row, padded to exactly `chars` characters. */
function mineList(chars: number): string {
  const base = JSON.stringify([mine({ text: '' })]).length
  return JSON.stringify([mine({ text: 'x'.repeat(chars - base) })])
}

test('row read: a 45,550-character list delivered in 8,192-character pieces is parsed whole', async () => {
  const list = mineList(45_550)
  expect(list.length).toBe(45_550)
  expect(await readBreakdownRow('Grady', piecewise(list, 8_192))).toEqual({ status: 'found', id: ROW })
})

test('row read: a list over the bound is unread, never none', async () => {
  expect(await readBreakdownRow('Grady', piecewise(mineList(ROW_LIST_MAX_CHARS + 100), 8_192))).toEqual({ status: 'unread', detail: 'truncated' })
})

test('row read: a cut output is unread even where its prefix parses as a list', async () => {
  const run: Run = async () => ({ rc: 0, stdout: rows(mine()), stderr: '', truncated: true })
  expect(await readBreakdownRow('Grady', run)).toEqual({ status: 'unread', detail: 'truncated' })
})

test('row read: the log says why a read was unread, in one line of at most 200 characters', async () => {
  const cases: [Run, string][] = [
    [async () => ({ rc: 127, stdout: '', stderr: 'promise-store: not found\nsecond line', truncated: false }), 'rc 127: promise-store: not found'],
    [async () => ({ rc: 1, stdout: '', stderr: '', truncated: false }), 'rc 1'],
    [async () => ({ rc: 0, stdout: 'not json', stderr: '', truncated: false }), 'not a list'],
    [async () => ({ rc: 0, stdout: '{"error":"x"}', stderr: '', truncated: false }), 'not a list'],
    [async () => ({ rc: 1, stdout: '', stderr: 'e'.repeat(500), truncated: false }), ('rc 1: ' + 'e'.repeat(500)).slice(0, 200)],
    [async () => { throw new Error('spawn failed') }, 'threw: Error: spawn failed'],
  ]
  for (const [run, detail] of cases) {
    const { deps, logs } = harness({ tee: OWN_LAST, run })
    await breakdownSignal(deps, post())
    expect(logs[0]).toMatchObject({ row_reason: 'unread', row_detail: detail })
    expect(String(logs[0].row_detail).length).toBeLessThanOrEqual(200)
  }
  const { deps, logs } = harness({ tee: OWN_LAST, run: async () => ({ rc: 0, stdout: '', stderr: '', truncated: true }) })
  await breakdownSignal(deps, post())
  expect(logs[0]).toMatchObject({ row_reason: 'unread', row_detail: 'truncated' })
  const found = harness({ tee: OWN_LAST })
  await breakdownSignal(found.deps, post())
  expect(found.logs[0]).toMatchObject({ row_id: ROW, row_detail: null })
  const timeout = harness({ tee: OWN_LAST, run: async () => ({ rc: 124, stdout: '', stderr: '', truncated: false }) })
  await breakdownSignal(timeout.deps, post())
  expect(timeout.logs[0]).toMatchObject({ row_reason: 'timeout', row_detail: null })
})

test('row read: a timeout says the row could not be read, never that none exists', async () => {
  const run: Run = async () => ({ rc: 124, stdout: '', stderr: '' })
  const { deps, logs } = harness({ tee: OWN_LAST, run })
  const mark = await breakdownSignal(deps, post())
  expect(mark?.breakdown_line).toContain('Your word on this could not be read.')
  expect(mark?.breakdown_line).not.toContain('not given')
  expect(logs[0]).toMatchObject({ row_id: null, row_reason: 'timeout' })
})

test('row read: a successful read with no linked row says what was read, and how to link one', async () => {
  const { deps } = harness({ tee: OWN_LAST, run: async () => ({ rc: 0, stdout: '[]', stderr: '' }) })
  const line = (await breakdownSignal(deps, post()))?.breakdown_line ?? ''
  expect(line).toContain('No open intention of yours is linked to this signal; if you gave this word, link it: ')
  expect(line).toContain('promise-store amend --id ROW --field held_by --value breakdown-signal --why WHY --authored-by Grady.')
  expect(line).not.toContain('not given')
  expect(breakdownLine({ status: 'none' }, 'Vera')).toContain('--authored-by Vera.')
})

test('row read: any failure to read says the row could not be read, never that none exists', async () => {
  const failures: Run[] = [
    async () => ({ rc: 127, stdout: '', stderr: 'not found' }),
    async () => ({ rc: 1, stdout: '[]', stderr: 'promise-store: error' }),
    async () => ({ rc: 0, stdout: 'not json', stderr: '' }),
    async () => ({ rc: 0, stdout: '{"error":"not a list"}', stderr: '' }),
    async () => { throw new Error('spawn failed') },
  ]
  for (const run of failures) {
    const { deps, logs } = harness({ tee: OWN_LAST, run })
    const mark = await breakdownSignal(deps, post())
    expect(mark?.breakdown_line).toContain('Your word on this could not be read.')
    expect(mark?.breakdown_line).not.toContain('not given')
    expect(logs[0]).toMatchObject({ row_id: null, row_reason: 'unread' })
  }
})

test('line: the row id is named, in the spec\'s words', () => {
  expect(breakdownLine({ status: 'found', id: ROW }, 'Grady')).toBe(
    `Monty's post may mark a breakdown in your last post here. Your word on this is row ${ROW}. Declare it and restore, or say plainly why this one is not a breakdown.`,
  )
})

test('line: emphasis alone gets its own line, with the row named and no declare-it tail', async () => {
  const { deps, logs } = harness({ tee: OWN_LAST })
  const mark = await breakdownSignal(deps, post({ text: 'This is amazing!!!!' }))
  expect(logs[0]).toMatchObject({ rule: 'b', row_id: ROW, signals: ['emphasis'] })
  expect(mark).toEqual({
    breakdown_signal: 'emphasis',
    breakdown_of: '11',
    breakdown_line: 'Monty used repeated exclamation marks. Read whether he is angry, urgent, or pleased. '
      + 'If he is angry at something in your last post here, declare the breakdown and restore. '
      + `Your word on this is row ${ROW}. `
      + 'If he is not, answer him as you would have, and do not mention breakdowns.',
  })
  expect(breakdownLine({ status: 'found', id: ROW }, 'Grady', true)).not.toContain('Declare it and restore, or say plainly')
})

test('line: emphasis alone with no row, or an unread one, keeps the row sentence of the present line', async () => {
  const none = harness({ tee: OWN_LAST, run: async () => ({ rc: 0, stdout: '[]', stderr: '' }) })
  const noneLine = (await breakdownSignal(none.deps, post({ text: 'Fine!!' })))?.breakdown_line ?? ''
  expect(noneLine).toContain('No open intention of yours is linked to this signal; if you gave this word, link it: ')
  expect(noneLine).toContain('--authored-by Grady.')
  expect(noneLine.startsWith('Monty used repeated exclamation marks. ')).toBe(true)
  const unread = harness({ tee: OWN_LAST, run: async () => ({ rc: 127, stdout: '', stderr: 'x', truncated: false }) })
  const unreadLine = (await breakdownSignal(unread.deps, post({ text: 'Fine!!' })))?.breakdown_line ?? ''
  expect(unreadLine).toContain('Your word on this could not be read. If he is not, answer him')
})

test('line: a swear or a correction with emphasis keeps the present line', async () => {
  const { deps } = harness({ tee: OWN_LAST })
  const swear = (await breakdownSignal(deps, post({ text: 'Wtf!!' })))?.breakdown_line ?? ''
  expect(swear).toBe(breakdownLine({ status: 'found', id: ROW }, 'Grady'))
  expect(swear).toContain('Declare it and restore, or say plainly why this one is not a breakdown.')
  const corr = harness({ tee: OWN_LAST })
  const correction = (await breakdownSignal(corr.deps, post({ text: "That's wrong!!" })))?.breakdown_line ?? ''
  expect(correction).toBe(breakdownLine({ status: 'found', id: ROW }, 'Grady'))
})

// --- the runner's cut ---------------------------------------------------------------

test('runner cut: keepPiece keeps at most max characters, and marks what it dropped', () => {
  const k: KeptOutput = { text: '', truncated: false }
  keepPiece(k, 'abcdef', 4)
  expect(k).toEqual({ text: 'abcd', truncated: true })
  const exact: KeptOutput = { text: '', truncated: false }
  keepPiece(exact, 'abcd', 4)
  expect(exact).toEqual({ text: 'abcd', truncated: false })
  const after: KeptOutput = { text: 'abcd', truncated: false }
  keepPiece(after, 'x', 4)
  expect(after).toEqual({ text: 'abcd', truncated: true })
})

test('runner cut: the same output keeps the same text in one piece or many', () => {
  const whole = 'y'.repeat(45_550)
  const one: KeptOutput = { text: '', truncated: false }
  keepPiece(one, whole, 16_384)
  const many: KeptOutput = { text: '', truncated: false }
  for (let i = 0; i < whole.length; i += 8_192) keepPiece(many, whole.slice(i, i + 8_192), 16_384)
  expect(one.text.length).toBe(16_384)
  expect(many).toEqual(one)
  expect(one.truncated).toBe(true)
})

test('runner cut: spawnOutput keeps 16,384 characters of a larger child output, with rc 0 and truncated', async () => {
  const r = await spawnOutput([process.execPath, '-e', "process.stdout.write('x'.repeat(45550))"], 20_000)
  expect(r.rc).toBe(0)
  expect(r.stdout.length).toBe(16_384)
  expect(r.truncated).toBe(true)
})

test('runner cut: spawnOutput with a bound that fits keeps the whole output, not truncated', async () => {
  const r = await spawnOutput([process.execPath, '-e', "process.stdout.write('x'.repeat(45550))"], 20_000, 4_000_000)
  expect(r.stdout.length).toBe(45_550)
  expect(r.truncated).toBe(false)
})

test('runner cut: a multi-byte character split across pieces is kept whole, not replaced', async () => {
  const r = await spawnOutput([process.execPath, '-e', "process.stdout.write('\\u00e9'.repeat(30000))"], 20_000, 4_000_000)
  expect(r.stdout).toBe('\u00e9'.repeat(30_000))
  expect(r.truncated).toBe(false)
})

// --- the post log reader ----------------------------------------------------------

test('post log: a bad line is skipped; a missing directory is no logs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'breakdown-tee-'))
  const good = JSON.stringify({ dir: 'out', chat_id: GROUP, message_id: 1 })
  writeFileSync(join(dir, 'MK_BrodyBot.jsonl'), `${good}\nnot json\n${good}\n`)
  expect(readTeeSet(dir)).toEqual({ files: [{ bot: 'MK_BrodyBot', lines: [JSON.parse(good), JSON.parse(good)] }], unread: [] })
  expect(readTeeSet(join(dir, 'absent'))).toEqual({ files: [], unread: [] })
  rmSync(dir, { recursive: true, force: true })
})

test('post log: every MK_*Bot.jsonl in the directory is read, and no other file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'breakdown-tee-'))
  const line = JSON.stringify({ dir: 'out', chat_id: GROUP, message_id: 1 })
  for (const f of ['MK_BrodyBot.jsonl', 'MK_MayaBot.jsonl', 'breakdown-signals.jsonl', 'breakdown-signals.ndjson', 'MK_BrodyBot.jsonl.bak', 'other.jsonl']) {
    writeFileSync(join(dir, f), `${line}\n`)
  }
  expect(readTeeSet(dir).files.map(f => f.bot)).toEqual(['MK_BrodyBot', 'MK_MayaBot'])
  rmSync(dir, { recursive: true, force: true })
})

test('post log: a log is read from its last megabyte, whole lines only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'breakdown-tee-'))
  const file = join(dir, 'MK_BrodyBot.jsonl')
  const lines: string[] = []
  for (let i = 1; i <= 3000; i++) lines.push(JSON.stringify({ dir: 'out', chat_id: GROUP, message_id: i, text: 'x'.repeat(600) }))
  writeFileSync(file, lines.join('\n') + '\n')
  expect(TEE_TAIL_BYTES).toBe(1_048_576)
  const tail = readTeeTail(file)
  expect(tail.length).toBeLessThan(3000)
  expect(tail.length).toBeGreaterThan(1000)
  expect(tail[tail.length - 1].message_id).toBe(3000)
  // The first line read is whole: the cut line is dropped, not parsed in part.
  expect(tail[0].message_id).toBe(3000 - tail.length + 1)
  // A file under the bound is read whole.
  writeFileSync(file, lines.slice(0, 10).join('\n') + '\n')
  expect(readTeeTail(file).map(l => l.message_id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  rmSync(dir, { recursive: true, force: true })
})

test('post log: a log that cannot be read is named as unread, and the others are read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'breakdown-tee-'))
  const line = JSON.stringify({ dir: 'out', chat_id: GROUP, message_id: 1 })
  writeFileSync(join(dir, 'MK_BrodyBot.jsonl'), `${line}\n`)
  // A directory where a log should be: it lists, and it cannot be read as a file.
  mkdirSync(join(dir, 'MK_WernerBot.jsonl'))
  const set = readTeeSet(dir)
  expect(set.unread).toEqual(['MK_WernerBot.jsonl'])
  expect(set.files.map(f => f.bot)).toEqual(['MK_BrodyBot'])
  rmSync(dir, { recursive: true, force: true })
})

// --- the bridge hands the mark to the inbound event -------------------------------

test('bridge: the inbound event carries the mark, and the mark comes from breakdownSignal', () => {
  const server = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  expect(server).toContain('breakdownSignal(breakdownDeps')
  expect(server).toContain('...(mark ?? {})')
})

// --- the marks a reaction reads (second build, item 3) ---------------------------------

/** A breakdown-log line as the bridge writes it, with the fields markedByBridge reads. */
function markLine(over: Record<string, unknown> = {}): string {
  return JSON.stringify({ ts: '2026-12-12T12:00:00.000Z', chat_id: GROUP, thread_id: 7, message_id: 900, signals: ['swear'], bot: BOT, target: true, rule: 'a', delivered: true, row_id: ROW, ...over })
}

function markFile(lines: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'breakdown-marks-'))
  const file = join(dir, 'breakdown-signals.jsonl')
  writeFileSync(file, lines.map(l => l + '\n').join(''))
  return file
}

test('marks: a delivered target line this bot wrote marks its message', () => {
  const file = markFile([markLine()])
  expect(markedByBridge(file, BOT, GROUP, 900)).toBe(true)
  // The bot name is read without case, as the module reads it everywhere.
  expect(markedByBridge(file, BOT.toLowerCase(), GROUP, 900)).toBe(true)
})

test('marks: a line that names another bot does not mark the message', () => {
  const file = markFile([markLine({ bot: 'MK_VeraBot' })])
  expect(markedByBridge(file, BOT, GROUP, 900)).toBe(false)
})

test('marks: a line with target false, or delivered false, does not mark the message', () => {
  const file = markFile([markLine({ target: false, rule: null }), markLine({ delivered: false, row_reason: 'not-delivered' })])
  expect(markedByBridge(file, BOT, GROUP, 900)).toBe(false)
})

test('marks: another message, or another chat, is not marked', () => {
  const file = markFile([markLine({ message_id: 901 }), markLine({ chat_id: '-2000', message_id: 900 })])
  expect(markedByBridge(file, BOT, GROUP, 900)).toBe(false)
})

test('marks: a file that is missing, or cannot be read, marks nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'breakdown-marks-'))
  expect(markedByBridge(join(dir, 'absent.jsonl'), BOT, GROUP, 900)).toBe(false)
  // A directory is not a readable log: the read throws, and the answer is no mark.
  expect(markedByBridge(dir, BOT, GROUP, 900)).toBe(false)
})

test('marks: a bad line is skipped, and a good line after it still marks', () => {
  const file = markFile(['{not json', markLine()])
  expect(markedByBridge(file, BOT, GROUP, 900)).toBe(true)
})

test('marks: the file is read at each call, so a line written later marks at once', () => {
  const file = markFile([markLine({ message_id: 901 })])
  expect(markedByBridge(file, BOT, GROUP, 900)).toBe(false)
  appendFileSync(file, markLine() + '\n')
  expect(markedByBridge(file, BOT, GROUP, 900)).toBe(true)
})

test('marks: with no bot name yet, nothing is marked', () => {
  const file = markFile([markLine()])
  expect(markedByBridge(file, '', GROUP, 900)).toBe(false)
})

// --- the reaction on a marked message (second build, item 1) --------------------------

/** runReact with a recording API: returns the emoji Telegram was sent. */
async function reactWith(emoji: string, marked?: (chat_id: string, message_id: number) => boolean): Promise<string> {
  const sent: string[] = []
  await runReact({
    api: { setMessageReaction: async (_c, _m, r) => { sent.push(r[0].emoji); return true } },
    assertAllowedChat: () => {},
    marked,
  }, { chat_id: GROUP, message_id: '900', emoji })
  return sent.join(',')
}

test('reaction: a 👀 on a message this bridge marked is sent as ⚡', async () => {
  const file = markFile([markLine()])
  expect(await reactWith('👀', (c, m) => markedByBridge(file, BOT, c, m))).toBe('⚡')
})

test('reaction: a 👀 on a message this bridge did not mark is sent as 👀', async () => {
  const file = markFile([markLine({ message_id: 901 })])
  expect(await reactWith('👀', (c, m) => markedByBridge(file, BOT, c, m))).toBe('👀')
  expect(await reactWith('👀')).toBe('👀')
})

test('reaction: a 👍 on a marked message is sent as 👍', async () => {
  const file = markFile([markLine()])
  expect(await reactWith('👍', (c, m) => markedByBridge(file, BOT, c, m))).toBe('👍')
})

test('reaction: a line that names another bot, or target false, does not turn a 👀 into ⚡', async () => {
  const other = markFile([markLine({ bot: 'MK_VeraBot' })])
  const untargeted = markFile([markLine({ target: false, rule: null })])
  expect(await reactWith('👀', (c, m) => markedByBridge(other, BOT, c, m))).toBe('👀')
  expect(await reactWith('👀', (c, m) => markedByBridge(untargeted, BOT, c, m))).toBe('👀')
})

test('reaction: an unreadable breakdown log sends 👀 as given', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'breakdown-marks-'))
  expect(await reactWith('👀', (c, m) => markedByBridge(dir, BOT, c, m))).toBe('👀')
  expect(await reactWith('👀', (c, m) => markedByBridge(join(dir, 'absent.jsonl'), BOT, c, m))).toBe('👀')
})

test('reaction answer: a 👀 sent as ⚡ says that this message set off the signal; any other reaction says reacted', async () => {
  const file = markFile([markLine()])
  const marked = (c: string, m: number) => markedByBridge(file, BOT, c, m)
  const answer = async (emoji: string, mark?: typeof marked) => (await runReact({
    api: { setMessageReaction: async () => true },
    assertAllowedChat: () => {},
    marked: mark,
  }, { chat_id: GROUP, message_id: '900', emoji })).content[0].text
  expect(await answer('👀', marked)).toBe('reacted ⚡ (this message set off the breakdown signal)')
  expect(await answer('👀')).toBe('reacted')
  expect(await answer('👍', marked)).toBe('reacted')
})

test('reaction: a group that does not allow ⚡ gets the 👀 instead, and the answer says so', async () => {
  const sent: string[] = []
  const run = (emoji: string, refusal: string, refuse: string) => runReact({
    api: { setMessageReaction: async (_c, _m, r) => {
      sent.push(r[0].emoji)
      if (r[0].emoji === refuse) throw new Error(`Call to 'setMessageReaction' failed! (400: Bad Request: ${refusal})`)
      return true
    } },
    assertAllowedChat: () => {},
    marked: () => true,
  }, { chat_id: GROUP, message_id: '900', emoji })
  expect((await run('👀', 'REACTION_INVALID', '⚡')).content[0].text)
    .toBe('reacted 👀 (this message set off the breakdown signal; this group does not allow ⚡)')
  expect(sent).toEqual(['⚡', '👀'])
  // Any other refusal, and a refusal of a reaction the agent chose itself, still fails.
  sent.length = 0
  await expect(run('👀', 'message to react not found', '⚡')).rejects.toThrow('not found')
  await expect(run('👍', 'REACTION_INVALID', '👍')).rejects.toThrow('REACTION_INVALID')
  expect(sent).toEqual(['⚡', '👍'])
})

test('instructions: the 👀 rule says that on a marked message the 👀 shows to him as ⚡', () => {
  const server = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  expect(server).toContain('On a message that carries a breakdown_signal, your 👀 shows to him as ⚡.')
  // The sentence sits in the 👀 rule itself, not at another line of the instructions.
  expect(server.indexOf('your 👀 shows to him as ⚡')).toBeGreaterThan(server.indexOf('React first, then do the work.'))
  expect(server.indexOf('your 👀 shows to him as ⚡')).toBeLessThan(server.indexOf('Reaction events arrive as'))
})

// --- Monty's own corrections (second build, item 5) ------------------------------------

test('corrections: "not what I wanted" and "not what I meant" beside asked and said fire correction', () => {
  expect(signalsIn('Your fix is not okay. Not what I wanted.')).toEqual(['correction'])
  expect(signalsIn('Not what I meant at all.')).toEqual(['correction'])
  expect(signalsIn('That is not what I asked.')).toEqual(['correction'])
})

test('corrections: "not ok" and "not okay" fire correction', () => {
  expect(signalsIn('That is not ok.')).toEqual(['correction'])
  expect(signalsIn('Honestly, not okay.')).toEqual(['correction'])
})

test('corrections: "incomplete" within four words after "your" or "feel" fires correction', () => {
  expect(signalsIn('Your restoration is incomplete.')).toEqual(['correction'])
  expect(signalsIn('I feel the fix is incomplete.')).toEqual(['correction'])
  // Four words after "your" is the edge: "incomplete" is the fourth.
  expect(signalsIn('Your fix, it is incomplete.')).toEqual(['correction'])
})

test('corrections: "incomplete" with no "your" or "feel" before it, or five words after, does not fire', () => {
  expect(signalsIn('the list is incomplete')).toEqual([])
  expect(signalsIn('Your fix, it is now clearly incomplete.')).toEqual([])
  expect(signalsIn('Your list of the open words is the one that is incomplete now.')).toEqual([])
})

// --- "stop giving me" and "you think I am an idiot" (BRIEF-breakdown-signal-hears-stop-giving-me-2026-12-24) ---

test('corrections: "stop" and an "-ing" word at the start of a sentence fires correction', () => {
  // Monty's post 13428, word for word.
  expect(signalsIn('Stop giving me alternatives I do not want. Stop it. Stop it.')).toEqual(['correction'])
  expect(signalsIn('stop promising that')).toEqual(['correction'])
  expect(signalsIn('Please stop asking me')).toEqual(['correction'])
  // After each sentence end, and on a new line.
  for (const before of ['No. ', 'No! ', 'Really? ', 'No\n']) {
    expect(signalsIn(`${before}Stop giving me options`)).toEqual(['correction'])
    expect(signalsIn(`${before}Please stop giving me options`)).toEqual(['correction'])
  }
})

test('corrections: "stop it", "stop playing", "stop" inside a sentence, and a quoted "stop giving me" do not fire', () => {
  // The exclamation marks are emphasis, as before; there is no correction.
  expect(signalsIn('Stop it!!! Play music')).toEqual(['emphasis'])
  expect(signalsIn('stop playing this')).toEqual([])
  expect(signalsIn('Please stop playing this')).toEqual([])
  // These end in "-ing" and are not something an agent is doing.
  expect(signalsIn('Stop everything')).toEqual([])
  expect(signalsIn('Please stop everything. Play Iona')).toEqual([])
  expect(signalsIn('Can we stop using Tailscale')).toEqual([])
  expect(signalsIn('He wrote "stop giving me" in the doc')).toEqual([])
  expect(signalsIn('"Stop giving me options" is the line he wrote')).toEqual([])
})

test('corrections: a title that starts with "Stop" and an "-ing" word, named by the agent\'s last post, does not fire', () => {
  const lastPost = 'Now playing: Stop Making Sense by Talking Heads, on the WiiM + 1.'
  expect(signalsIn('I like it. Stop Making Sense is great', lastPost)).toEqual([])
})

test('corrections: "you think I am" or "I\'m" an idiot, a moron, stupid, or dumb fires correction', () => {
  // Monty's post 13425, word for word.
  expect(signalsIn('Cannot transfer to chase. You think I am an idiot?')).toEqual(['correction'])
  for (const w of ['an idiot', 'a moron', 'stupid', 'dumb']) {
    for (const i of ['I am', "I'm", 'I’m']) {
      expect(signalsIn(`Do you think ${i} ${w}?`)).toEqual(['correction'])
    }
  }
})

test('corrections: "idiot" or "dumb" without "you think I am" does not fire', () => {
  expect(signalsIn("Where I said Nicole I'm an idiot")).toEqual([])
  expect(signalsIn('the hidden track is the dumb one')).toEqual([])
})

// --- third build: rule (b) names no bot he replies to (item 1); rule (c) names the responder (item 4) ---

const PAGE_LOG: TeeFile = { bot: 'MK_PageBot', lines: [
  { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 11, text: 'Page: status', ts: ago(0.5) },
] }
/** Brody's own older post in topic 38: not the latest. */
const BRODY_OLDER: TeeLine[] = [
  { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 9, text: 'The row is closed.', ts: ago(30) },
]
/** This host's bridges, each as the bridge named by `bot` and `agent` sees them, over the same harness clock. */
function asBridge(h: ReturnType<typeof harness>, bot: string, agent: string, files: TeeFile[]): BreakdownDeps {
  return { ...h.deps, bot: () => bot, agent, readTees: () => ({ files, unread: [] }) }
}

test('rule (b): a post that replies to another bot is not rule (b), though this bot\'s own post is the latest (item 1, msg 9570)', async () => {
  const { deps, logs } = harness({ tee: OWN_LAST })
  expect(await breakdownSignal(deps, post({ reply_to_id: 9, reply_to_from: 'MK_MayaBot' }))).toBeUndefined()
  expect(logs[0]).toMatchObject({ target: false, rule: null, top_own: true })
})

test('rule (c): the responder is marked when the latest post is another bot\'s and his post is untagged (item 4, msg 9614)', async () => {
  const h = harness({ tee: BRODY_OLDER })
  const deps = asBridge(h, BOT, 'Brody', [{ bot: BOT, lines: BRODY_OLDER }, PAGE_LOG])
  const mark = await breakdownSignal(deps, post({ message_id: 13, responder: Promise.resolve('Brody') }))
  expect(h.logs[0]).toMatchObject({ target: true, rule: 'c', delivered: true, breakdown_of: 11, top_bot: 'MK_PageBot', responder: 'Brody', top_own: false })
  expect(mark?.breakdown_of).toBe('11')
  expect(mark?.breakdown_line).toContain("Monty's post may mark a breakdown in this topic, which is yours to answer. The latest post before his was Page's.")
})

test('rule (c): a responder listed among several agents marks each of them; another agent alone does not', async () => {
  const h = harness({ tee: BRODY_OLDER })
  const deps = asBridge(h, BOT, 'Brody', [{ bot: BOT, lines: BRODY_OLDER }, PAGE_LOG])
  expect(await breakdownSignal(deps, post({ message_id: 13, responder: Promise.resolve('Maya,Brody') }))).toBeDefined()
  expect(await breakdownSignal(deps, post({ message_id: 13, responder: Promise.resolve('Page') }))).toBeUndefined()
  expect(h.logs[1]).toMatchObject({ target: false, rule: null, responder: 'Page' })
})

test('rule (c): Page\'s bridge, not open in the topic, logs its own undelivered rule (b) line (msg 9614)', async () => {
  const h = harness()
  const deps = asBridge(h, 'MK_PageBot', 'Page', [PAGE_LOG, { bot: BOT, lines: BRODY_OLDER }])
  expect(await breakdownSignal(deps, post({ message_id: 13, delivered: false, responder: Promise.resolve('Brody') }))).toBeUndefined()
  expect(h.logs[0]).toMatchObject({ target: true, rule: 'b', delivered: false, row_reason: 'not-delivered', breakdown_of: 11 })
})

test('rule (c): an undelivered post is no rule (c), and the responder is not waited for', async () => {
  const h = harness({ tee: BRODY_OLDER })
  const deps = asBridge(h, BOT, 'Brody', [{ bot: BOT, lines: BRODY_OLDER }, PAGE_LOG])
  expect(await breakdownSignal(deps, post({ message_id: 13, delivered: false, responder: Promise.resolve('Brody') }))).toBeUndefined()
  expect(h.logs[0]).toMatchObject({ target: false, rule: null, responder: null })
})

test('rule (c): a responder not known within the bound is no rule (c), and the post is not held', async () => {
  const h = harness({ tee: BRODY_OLDER })
  const deps = asBridge(h, BOT, 'Brody', [{ bot: BOT, lines: BRODY_OLDER }, PAGE_LOG])
  const started = Date.now()
  expect(await breakdownSignal(deps, post({ message_id: 13, responder: new Promise<string | undefined>(() => {}) }))).toBeUndefined()
  expect(Date.now() - started).toBeLessThan(RESPONDER_WAIT_MS + 1000)
  expect(h.logs[0]).toMatchObject({ target: false, rule: null, responder: null })
}, 10_000)

test('rule (c): the latest fleet post 13 hours old is not a target; 11 hours is', async () => {
  const at = (h: number): TeeFile => ({ bot: 'MK_PageBot', lines: [{ dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 11, text: 'Page: status', ts: ago(h) }] })
  const old = harness({ tee: BRODY_OLDER })
  expect(await breakdownSignal(asBridge(old, BOT, 'Brody', [{ bot: BOT, lines: BRODY_OLDER }, at(13)]), post({ message_id: 13, responder: Promise.resolve('Brody') }))).toBeUndefined()
  expect(old.logs[0]).toMatchObject({ target: false, rule: null, top_bot: 'MK_PageBot', top_fleet_age_s: 13 * 3600 })
  const young = harness({ tee: BRODY_OLDER })
  expect(await breakdownSignal(asBridge(young, BOT, 'Brody', [{ bot: BOT, lines: BRODY_OLDER }, at(11)]), post({ message_id: 13, responder: Promise.resolve('Brody') }))).toBeDefined()
  expect(young.logs[0]).toMatchObject({ target: true, rule: 'c', top_fleet_age_s: 11 * 3600 })
})

test('rule (c): his post replying to another bot marks neither (b) nor (c) (item 4, msg 9570)', async () => {
  const h = harness({ tee: OWN_LAST })
  const deps = asBridge(h, BOT, 'Brody', [{ bot: BOT, lines: OWN_LAST }, PAGE_LOG])
  expect(await breakdownSignal(deps, post({ message_id: 13, reply_to_id: 8, reply_to_from: 'MK_MayaBot', responder: Promise.resolve('Brody') }))).toBeUndefined()
  expect(h.logs[0]).toMatchObject({ target: false, rule: null })
})

test('line: rule (c) names the agent of the latest post, in the declare line and in the emphasis line', () => {
  expect(breakdownLine({ status: 'found', id: ROW }, 'Brody', false, 'Page')).toBe(
    `Monty's post may mark a breakdown in this topic, which is yours to answer. The latest post before his was Page's. Your word on this is row ${ROW}. Declare it and restore, or say plainly why this one is not a breakdown.`)
  expect(breakdownLine({ status: 'found', id: ROW }, 'Brody', true, 'Page')).toContain(
    "Monty used repeated exclamation marks in this topic, which is yours to answer. The latest post before his was Page's. Read whether")
  expect(agentOfBot('MK_PageBot')).toBe('Page')
  expect(agentOfBot('MK_MayaBot')).toBe('Maya')
  expect(agentOfBot('someone')).toBe('someone')
})

test('signal hook: onSignal runs once for each signal line, after the line is written; never for no signal', async () => {
  const h = harness({ tee: OWN_LAST })
  const seen: number[] = []
  const deps: BreakdownDeps = { ...h.deps, onSignal: () => { seen.push(h.logs.length) } }
  await breakdownSignal(deps, post())
  expect(seen).toEqual([1])
  await breakdownSignal(deps, post({ text: 'thanks, that works' }))
  expect(seen).toEqual([1])
  await breakdownSignal(deps, post({ chat_type: 'private' }))
  expect(seen).toEqual([1])
})

test('signal hook: a throwing onSignal leaves the post marked as it would be', async () => {
  const h = harness({ tee: OWN_LAST })
  const deps: BreakdownDeps = { ...h.deps, onSignal: () => { throw new Error('kick failed') } }
  expect(await breakdownSignal(deps, post())).toMatchObject({ breakdown_of: '11' })
  expect(h.logs).toHaveLength(1)
})

// --- fourth build: the signal log is breakdown-signals.ndjson, and both names mark (item 2) ---

test('log name: the bridge writes breakdown-signals.ndjson; the old breakdown-signals.jsonl is read for marks too', () => {
  expect(BREAKDOWN_LOG.endsWith('/breakdown-signals.ndjson')).toBe(true)
  expect(BREAKDOWN_LOGS).toEqual([BREAKDOWN_LOG, BREAKDOWN_LOG.replace(/breakdown-signals\.ndjson$/, 'breakdown-signals.jsonl')])
})

test('marks: a mark in the old breakdown-signals.jsonl alone marks, and so does one in the new name alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'breakdown-marks-'))
  const oldFile = join(dir, 'breakdown-signals.jsonl')
  const newFile = join(dir, 'breakdown-signals.ndjson')
  writeFileSync(oldFile, markLine({ message_id: 900 }) + '\n')
  writeFileSync(newFile, markLine({ message_id: 901 }) + '\n')
  expect(markedByBridge([newFile, oldFile], BOT, GROUP, 900)).toBe(true)
  expect(markedByBridge([newFile, oldFile], BOT, GROUP, 901)).toBe(true)
  expect(markedByBridge([newFile, oldFile], BOT, GROUP, 902)).toBe(false)
  // A name that is missing marks nothing; the other name still decides.
  expect(markedByBridge([join(dir, 'absent.ndjson'), oldFile], BOT, GROUP, 900)).toBe(true)
  rmSync(dir, { recursive: true, force: true })
})

// --- fourth build: the latest fleet post is read from received lines too (item 1) ---

/** Werner's own older post in topic 38, on maxi: not the latest. */
const WERNER_OLDER: TeeFile = { bot: 'MK_WernerBot', lines: [
  { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 9, text: 'Werner: old', ts: ago(20) },
] }

test('rule (c), maxi: Maya\'s post, received here, is the latest fleet post; an older Werner post is not named', async () => {
  // Maya's bridge is on mini, so on maxi her post is in the logs only as a line this bridge received.
  const brody: TeeLine[] = [
    { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 11, from_user: 'MK_MayaBot', from_id: '333', from_is_bot: true, text: 'Maya: status', ts: ago(0.5) },
  ]
  const h = harness({ tee: brody })
  const deps = asBridge(h, BOT, 'Brody', [{ bot: BOT, lines: brody }, WERNER_OLDER])
  const mark = await breakdownSignal(deps, post({ message_id: 13, responder: Promise.resolve('Brody') }))
  expect(h.logs[0]).toMatchObject({ target: true, rule: 'c', top_bot: 'MK_MayaBot', breakdown_of: 11, top_fleet_age_s: 1800 })
  expect(mark?.breakdown_line).toContain("The latest post before his was Maya's.")
})

test('rule (c), mini: Grady\'s post, received by Maya\'s bridge, is the latest; Maya, the responder, is marked', async () => {
  // Only Maya's log is on mini, so Grady's post is in it as a line this bridge received.
  const maya: TeeLine[] = [
    { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 9, text: 'Maya: old', ts: ago(30) },
    { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 11, from_user: 'MK_GradyBot', from_id: '444', from_is_bot: true, text: 'Grady: status', ts: ago(0.5) },
  ]
  const h = harness({ tee: maya })
  const deps = asBridge(h, 'MK_MayaBot', 'Maya', [{ bot: 'MK_MayaBot', lines: maya }])
  const mark = await breakdownSignal(deps, post({ message_id: 13, responder: Promise.resolve('Maya') }))
  expect(h.logs[0]).toMatchObject({ target: true, rule: 'c', top_bot: 'MK_GradyBot', breakdown_of: 11 })
  expect(mark?.breakdown_line).toContain("The latest post before his was Grady's.")
})

test('rule (c): the higher message id wins between a bridge\'s own post and a received one', async () => {
  // Page's post (its out line, id 11) and Maya's received post (id 12): Maya's is the latest.
  const brody: TeeLine[] = [
    { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 12, from_user: 'MK_MayaBot', from_id: '333', from_is_bot: true, text: 'Maya: status', ts: ago(0.5) },
  ]
  const h = harness({ tee: brody })
  const deps = asBridge(h, BOT, 'Brody', [{ bot: BOT, lines: brody }, PAGE_LOG])
  await breakdownSignal(deps, post({ message_id: 13, responder: Promise.resolve('Brody') }))
  expect(h.logs[0]).toMatchObject({ rule: 'c', top_bot: 'MK_MayaBot', breakdown_of: 12 })
})

test('rule (c): a received line from a bot that is not a fleet bot, or from a person, is not the latest fleet post', async () => {
  const brody: TeeLine[] = [
    { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 11, from_user: 'MK_MayaBot', from_id: '333', from_is_bot: true, text: 'Maya: status', ts: ago(0.5) },
    { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 12, from_user: 'SomeOtherBot', from_id: '555', from_is_bot: true, text: 'other bot', ts: ago(0.2) },
    { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 12, from_user: 'Someone', from_id: '666', from_is_bot: false, text: 'a person', ts: ago(0.2) },
  ]
  const h = harness({ tee: brody })
  const deps = asBridge(h, BOT, 'Brody', [{ bot: BOT, lines: brody }])
  await breakdownSignal(deps, post({ message_id: 13, responder: Promise.resolve('Brody') }))
  expect(h.logs[0]).toMatchObject({ rule: 'c', top_bot: 'MK_MayaBot', breakdown_of: 11 })
})
