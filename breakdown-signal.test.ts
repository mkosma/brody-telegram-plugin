// The breakdown signal (breakdown-signal.ts): the signal words, the exclusions,
// the two target rules, the dropped post, and the row read's three outcomes.
// Stubbed runner, post log and log sink: nothing here runs promise-store or
// writes outside the test.
import { test, expect } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { breakdownSignal, breakdownLine, signalsIn, readBreakdownRow, readTeeLines, ROW_READ_MS, type BreakdownDeps, type BreakdownInput, type TeeLine } from './breakdown-signal.ts'

const GROUP = '-1009'
const BOT = 'MK_BrodyBot'
const MONTY_ID = '111'
const ROW = '20261210T120000Z-I01'
const INTENTION = 'INTENTION: When I find that I told Monty something that was not so, or did not keep my word, I declare the breakdown and restore integrity in five steps.'

type Run = BreakdownDeps['run']

function rows(...r: object[]): string {
  return JSON.stringify(r)
}

function harness(opts: { tee?: TeeLine[]; run?: Run } = {}) {
  const logs: Record<string, unknown>[] = []
  const calls: { argv: string[]; ms: number }[] = []
  // Every call is recorded once, by the one runner the bridge is handed.
  const run: Run = opts.run ?? (async () => ({ rc: 0, stdout: rows({ id: ROW, type: 'intention', text: INTENTION }), stderr: '' }))
  const trackedRun: Run = async (argv, ms) => {
    calls.push({ argv, ms })
    return run(argv, ms)
  }
  const deps: BreakdownDeps = {
    bot: () => BOT,
    agent: 'Grady',
    readTee: () => opts.tee ?? [],
    isMonty: id => id === MONTY_ID,
    run: trackedRun,
    log: e => { logs.push(e) },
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
  { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 11, text: 'The row is closed.' },
]

// --- the signal words -------------------------------------------------------------

test('signal: each swearing word fires the swear category', () => {
  for (const w of ['fuck', 'Fucking', 'shit', 'wtf', 'damn', 'goddamn']) {
    expect(signalsIn(`${w} this one`)).toContain('swear')
  }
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

// --- the targets ------------------------------------------------------------------

test('target rule (a): a reply to a message of this bot makes this bridge the target', async () => {
  const { deps, logs } = harness({ tee: OWN_LAST })
  const mark = await breakdownSignal(deps, post({ reply_to_id: 11, reply_to_from: 'mk_brodybot' }))
  expect(logs).toHaveLength(1)
  expect(logs[0]).toMatchObject({ target: true, rule: 'a', delivered: true, breakdown_of: 11, own_last_message_id: 11, signals: ['correction'], row_id: ROW })
  expect(mark).toEqual({ breakdown_signal: 'correction', breakdown_of: '11', breakdown_line: breakdownLine({ status: 'found', id: ROW }) })
})

test('target rule (b): this bot\'s own last post is the most recent before his makes it the target', async () => {
  const { deps, logs } = harness({ tee: OWN_LAST })
  const mark = await breakdownSignal(deps, post({ reply_to_from: 'SomeoneElse' }))
  expect(logs[0]).toMatchObject({ target: true, rule: 'b', breakdown_of: 11, row_id: ROW })
  expect(mark?.breakdown_of).toBe('11')
})

test('target rule (b): Monty\'s own earlier post in a burst is skipped; this bot\'s post before it is the target', async () => {
  const tee: TeeLine[] = [
    { dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 11, text: 'The row is closed.' },
    { dir: 'in', chat_id: GROUP, thread_id: 38, message_id: 12, from_id: MONTY_ID, text: 'ok' },
  ]
  const { deps, logs } = harness({ tee })
  const mark = await breakdownSignal(deps, post({ message_id: 13, text: 'you said it was closed' }))
  expect(logs[0]).toMatchObject({ target: true, rule: 'b', breakdown_of: 11, own_last_message_id: 11, row_id: ROW })
  expect(mark?.breakdown_of).toBe('11')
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
  const counted: BreakdownDeps = { ...deps, readTee: () => { read++; return [] } }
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

// --- the dropped post -------------------------------------------------------------

test('dropped post: logged with delivered:false, annotates nothing, and reads no word', async () => {
  const { deps, logs, calls } = harness({ tee: OWN_LAST })
  const mark = await breakdownSignal(deps, post({ delivered: false }))
  expect(mark).toBeUndefined()
  expect(logs).toHaveLength(1)
  expect(logs[0]).toMatchObject({ target: true, rule: 'b', delivered: false, row_id: null, row_reason: 'not-delivered' })
  expect(calls).toHaveLength(0)
})

// --- the row read -----------------------------------------------------------------

test('row read: the agent\'s open intention with the phrase is the row id; the read is bounded at 2 s', async () => {
  const { deps, calls } = harness({ tee: OWN_LAST })
  await breakdownSignal(deps, post())
  expect(calls).toEqual([{ argv: ['promise-store', 'mine', 'Grady', '--json'], ms: ROW_READ_MS }])
  expect(ROW_READ_MS).toBe(2000)
})

test('row read: a task, or an intention without the words, is no word', async () => {
  const run: Run = async () => ({ rc: 0, stdout: rows({ id: 'T1', type: 'task', text: INTENTION }, { id: 'I2', type: 'intention', text: 'something else' }), stderr: '' })
  expect(await readBreakdownRow('Grady', run)).toEqual({ status: 'none' })
  expect(breakdownLine({ status: 'none' })).toContain('You have not given this word yet.')
})

test('row read: the words match case-insensitively, in any wording (Grady\'s row, not only the template)', async () => {
  const grady = 'When I find that I told Monty something that was not so, I declare it and run the five-step Restoration. The Breakdown is named in the topic.'
  const { deps } = harness({ tee: OWN_LAST, run: async () => ({ rc: 0, stdout: rows({ id: ROW, type: 'intention', text: grady }), stderr: '' }) })
  expect((await breakdownSignal(deps, post()))?.breakdown_line).toContain(`Your word on this is row ${ROW}.`)
})

test('row read: an intention with only one of the two words is not the word (a music breakdown, a restore with no breakdown)', async () => {
  const music = 'When a track stalls mid-set, I name the breakdown and keep the room in the music.'
  const restore = 'I restore the Roon queue when it drops.'
  const run: Run = async () => ({ rc: 0, stdout: rows({ id: 'M1', type: 'intention', text: music }, { id: 'R1', type: 'intention', text: restore }), stderr: '' })
  expect(await readBreakdownRow('Maya', run)).toEqual({ status: 'none' })
})

test('row read: a timeout says the row could not be read, never that none exists', async () => {
  const run: Run = async () => ({ rc: 124, stdout: '', stderr: '' })
  const { deps, logs } = harness({ tee: OWN_LAST, run })
  const mark = await breakdownSignal(deps, post())
  expect(mark?.breakdown_line).toContain('Your word on this could not be read.')
  expect(mark?.breakdown_line).not.toContain('not given')
  expect(logs[0]).toMatchObject({ row_id: null, row_reason: 'timeout' })
})

test('row read: a successful read with no row says the word is not given yet', async () => {
  const { deps } = harness({ tee: OWN_LAST, run: async () => ({ rc: 0, stdout: '[]', stderr: '' }) })
  expect((await breakdownSignal(deps, post()))?.breakdown_line).toContain('You have not given this word yet.')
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
  expect(breakdownLine({ status: 'found', id: ROW })).toBe(
    `Monty's post may mark a breakdown in your last post here. Your word on this is row ${ROW}. Declare it and restore, or say plainly why this one is not a breakdown.`,
  )
})

// --- the post log reader ----------------------------------------------------------

test('post log: a bad line is skipped, a missing file is no posts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'breakdown-tee-'))
  const file = join(dir, 'bot.jsonl')
  const good = JSON.stringify({ dir: 'out', chat_id: GROUP, message_id: 1 })
  writeFileSync(file, `${good}\nnot json\n${good}\n`)
  expect(readTeeLines(file)).toHaveLength(2)
  expect(readTeeLines(join(dir, 'absent.jsonl'))).toEqual([])
  rmSync(dir, { recursive: true, force: true })
})

// --- the bridge hands the mark to the inbound event -------------------------------

test('bridge: the inbound event carries the mark, and the mark comes from breakdownSignal', () => {
  const server = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  expect(server).toContain('breakdownSignal(breakdownDeps')
  expect(server).toContain('...(mark ?? {})')
})
