// BRIEF-a-mid-task-yes-arrives-again-2026-12-14: a yes that lands while the
// session is working is handed over again once, when the session next goes
// idle. These are the unit drills for mid-task-redelivery.ts. The switch ships
// off, so every delivery test below turns it on in its own state dir.

import { test, expect, beforeEach } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  MidTaskRedelivery, localClock, readSwitch, readTurnFile, findClaudePid, replyCandidate, tapCandidate,
  redelivery, type Candidate, type Redelivery, type TurnState, STATE_FILE, LOG_FILE, SWITCH_FILE, TERMINAL_KEEP,
} from './mid-task-redelivery.ts'

const BOT_ID = 900001
const MONTY = '100200'
const CLAUDE = 4242
const WORK_AT = new Date(2026, 11, 14, 17, 9, 0).getTime() // 5:09p local

let stateDir: string
let turnDir: string
let turn: TurnState | null
let delivered: Redelivery[]
let lines: string[]
let clock: number

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'mid-task-'))
  stateDir = join(root, 'state')
  turnDir = join(root, 'turn')
  mkdirSync(stateDir, { recursive: true })
  mkdirSync(turnDir, { recursive: true })
  turn = { state: 'busy', at: WORK_AT - 1000 }
  delivered = []
  lines = []
  clock = WORK_AT
})

const switchOn = (on: boolean | 'missing' | 'broken' = true) => {
  const f = join(stateDir, SWITCH_FILE)
  if (on === 'missing') return
  writeFileSync(f, on === 'broken' ? '{not json' : JSON.stringify({ enabled: on }))
}

const make = (opts: { claudePid?: number } = {}) => new MidTaskRedelivery({
  stateDir,
  turnDir,
  claudePid: 'claudePid' in opts ? opts.claudePid : CLAUDE,
  turnState: () => turn,
  now: () => clock,
  deliver: r => { delivered.push(r) },
  stderr: s => { lines.push(s) },
})

const tapOf = (id: string, questionId = 555): Candidate => ({
  key: `tap:${id}`,
  kind: 'tap',
  chat_id: '-1001',
  answers_message_id: String(questionId),
  content: '[button tapped: delete:a]',
  meta: { chat_id: '-1001', callback_data: 'delete:a', message_id: String(questionId), user_id: MONTY },
})

const replyOf = (msgId: number, questionId = 555): Candidate => ({
  key: `reply:-1001:${msgId}`,
  kind: 'reply',
  chat_id: '-1001',
  message_id: String(msgId),
  answers_message_id: String(questionId),
  content: 'yes',
  meta: { chat_id: '-1001', message_id: String(msgId), user_id: MONTY },
})

// --- the one that lands while working --------------------------------------

test('a tap that lands while working is handed over again once, when the session goes idle', () => {
  switchOn()
  const m = make()
  m.arrival(tapOf('cb1'))
  expect(delivered).toHaveLength(0)

  clock += 60_000
  turn = { state: 'idle', at: clock } // Stop wrote idle after the arrival
  m.poll()
  expect(delivered).toHaveLength(1)
  const r = delivered[0]!
  expect(r.content.startsWith('You were working when this came at 5:09p. If you have already acted on it, do nothing.')).toBe(true)
  expect(r.content.endsWith('[button tapped: delete:a]')).toBe(true)
  expect(r.meta.second_copy).toBe('true')
  expect(r.meta.arrived_local).toBe('5:09p')
  expect(r.meta.answers_message_id).toBe('555')
  expect(r.meta.callback_data).toBe('delete:a') // the original meta comes along

  clock += 60_000
  m.poll()
  expect(delivered).toHaveLength(1) // never a second time
})

test('a tap that lands while idle is not handed over again', () => {
  switchOn()
  turn = { state: 'idle', at: WORK_AT - 5000 }
  const m = make()
  m.arrival(tapOf('cb1'))
  turn = { state: 'idle', at: clock + 1000 }
  clock += 2000
  m.poll()
  expect(delivered).toHaveLength(0)
  expect(m.snapshot()).toHaveLength(0)
  expect(lines.join('')).toContain('arrived=idle again=no')
})

test('two taps 11 seconds apart on two questions are each handed over again once', () => {
  switchOn()
  const m = make()
  m.arrival(tapOf('cb1', 501))
  clock += 11_000
  m.arrival(tapOf('cb2', 502))
  clock += 30_000
  turn = { state: 'idle', at: clock }
  m.poll()
  expect(delivered.map(d => d.meta.answers_message_id)).toEqual(['501', '502'])
  m.poll()
  expect(delivered).toHaveLength(2)
})

test('a typed reply is handed over again once, and the body names the message it answers', () => {
  switchOn()
  const m = make()
  m.arrival(replyOf(777, 555))
  clock += 1000
  turn = { state: 'idle', at: clock }
  m.poll()
  expect(delivered).toHaveLength(1)
  expect(delivered[0]!.meta.message_id).toBe('777')
  expect(delivered[0]!.meta.answers_message_id).toBe('555')
})

// --- not if it was dealt with ------------------------------------------------

test('a reply to the bot question after the message came means it is not sent again', () => {
  switchOn()
  const m = make()
  m.arrival(tapOf('cb1', 555))
  m.outbound({ chat_id: '-1001', reply_to: '555' })
  clock += 1000
  turn = { state: 'idle', at: clock }
  m.poll()
  expect(delivered).toHaveLength(0)
  expect(m.snapshot()[0]!.status).toBe('answered')
})

test('a reply quoting Monty\'s own message counts as dealt with', () => {
  switchOn()
  const m = make()
  m.arrival(replyOf(777, 555))
  m.outbound({ chat_id: '-1001', reply_to: '777' })
  turn = { state: 'idle', at: clock + 1000 }
  clock += 1000
  m.poll()
  expect(delivered).toHaveLength(0)
})

test('an edit of the question counts as dealt with', () => {
  switchOn()
  const m = make()
  m.arrival(tapOf('cb1', 555))
  m.outbound({ chat_id: '-1001', edit_of: '555' })
  turn = { state: 'idle', at: clock + 1000 }
  clock += 1000
  m.poll()
  expect(delivered).toHaveLength(0)
  expect(m.snapshot()[0]!.status).toBe('answered')
})

test('an unrelated post in the same topic does not count as an answer', () => {
  switchOn()
  const m = make()
  m.arrival(tapOf('cb1', 555))
  m.outbound({ chat_id: '-1001', reply_to: '999' })
  m.outbound({ chat_id: '-2002', reply_to: '555' })
  turn = { state: 'idle', at: clock + 1000 }
  clock += 1000
  m.poll()
  expect(delivered).toHaveLength(1)
})

// --- once, across restarts ------------------------------------------------------

test('a restart between the arrival and the idle delivers once in all', () => {
  switchOn()
  make().arrival(tapOf('cb1'))
  expect(existsSync(join(stateDir, STATE_FILE))).toBe(true)

  // The bridge restarts: a new instance over the same state dir.
  const second = make()
  turn = { state: 'idle', at: clock + 1000 }
  clock += 1000
  second.poll()
  expect(delivered).toHaveLength(1)

  // A third bridge after that must not send it again, nor re-admit the same update.
  const third = make()
  third.poll()
  third.arrival(tapOf('cb1'))
  turn = { state: 'busy', at: clock + 500 }
  clock += 500
  third.arrival(tapOf('cb1'))
  turn = { state: 'idle', at: clock + 1000 }
  clock += 1000
  third.poll()
  expect(delivered).toHaveLength(1)
  expect(readFileSync(join(stateDir, LOG_FILE), 'utf8')).toContain('already seen')
})

test('a restart before the idle keeps the pending copy and delivers it', () => {
  switchOn()
  make().arrival(tapOf('cb1'))
  const again = make()
  expect(again.snapshot().map(e => e.status)).toEqual(['pending'])
})

test('a pending copy whose session ended is expired, not delivered into the next session', () => {
  switchOn()
  make().arrival(tapOf('cb1'))
  const next = make({ claudePid: 9999 })
  turn = { state: 'idle', at: clock + 1000 }
  clock += 1000
  next.poll()
  expect(delivered).toHaveLength(0)
  expect(next.snapshot()[0]!.status).toBe('expired')
})

test('an entry is marked delivered on disk before its copy is sent', () => {
  switchOn()
  make().arrival(tapOf('cb1'))
  turn = { state: 'idle', at: clock + 1000 }
  clock += 1000
  let statusAtSend = ''
  const m = new MidTaskRedelivery({
    stateDir, turnDir, claudePid: CLAUDE, turnState: () => turn, now: () => clock,
    deliver: () => {
      statusAtSend = JSON.parse(readFileSync(join(stateDir, STATE_FILE), 'utf8')).entries[0].status
    },
    stderr: () => {},
  })
  m.poll()
  expect(statusAtSend).toBe('delivered')
})

// --- the switch ----------------------------------------------------------------

test('with the switch missing, broken, or off, nothing is delivered, and the log says what it would have done', () => {
  for (const s of ['missing', 'broken', false] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'mid-task-sw-'))
    stateDir = dir
    delivered = []
    lines = []
    turn = { state: 'busy', at: WORK_AT - 1000 }
    clock = WORK_AT
    if (s !== 'missing') writeFileSync(join(stateDir, SWITCH_FILE), s === 'broken' ? '{bad' : JSON.stringify({ enabled: false }))
    expect(readSwitch(stateDir)).toBe(false)
    const m = make()
    m.arrival(tapOf('cb1'))
    turn = { state: 'idle', at: clock + 1000 }
    clock += 1000
    m.poll()
    expect(delivered).toHaveLength(0)
    expect(m.snapshot()[0]!.status).toBe('skipped')
    expect(lines.join('')).toContain('would=yes')
  }
})

test('a switch turned on after a skipped copy does not deliver it late', () => {
  switchOn(false)
  make().arrival(tapOf('cb1'))
  turn = { state: 'idle', at: clock + 1000 }
  clock += 1000
  const m = make()
  m.poll()
  switchOn(true)
  m.poll()
  expect(delivered).toHaveLength(0)
})

test('the switch reads true only for {"enabled": true}', () => {
  switchOn(true)
  expect(readSwitch(stateDir)).toBe(true)
  writeFileSync(join(stateDir, SWITCH_FILE), '"yes"')
  expect(readSwitch(stateDir)).toBe(false)
})

// --- what the bridge cannot tell --------------------------------------------------

test('when the turn state cannot be read, nothing is tracked and the log says so', () => {
  switchOn()
  turn = null
  const m = make()
  m.arrival(tapOf('cb1'))
  expect(m.snapshot()).toHaveLength(0)
  expect(lines.join('')).toContain('turn state unreadable; not tracked')
})

test('with no claude ancestor, nothing is tracked', () => {
  switchOn()
  const m = make({ claudePid: undefined })
  m.arrival(tapOf('cb1'))
  expect(m.snapshot()).toHaveLength(0)
  expect(lines.join('')).toContain('cannot find the claude session')
})

test('an idle state older than the arrival does not deliver', () => {
  switchOn()
  const m = make()
  m.arrival(tapOf('cb1'))
  turn = { state: 'idle', at: WORK_AT - 10 }
  m.poll()
  expect(delivered).toHaveLength(0)
  expect(m.snapshot()[0]!.status).toBe('pending')
})

test('the log records every arrival and every decision, switch on or off', () => {
  switchOn(false)
  const m = make()
  m.arrival(tapOf('cb1'))
  turn = { state: 'idle', at: clock + 1000 }
  clock += 1000
  m.poll()
  const log = readFileSync(join(stateDir, LOG_FILE), 'utf8')
  expect(log).toContain('msg=555 key=tap:cb1')
  expect(log).toContain('arrived=working')
  expect(log).toContain('again=no')
  expect(log).toContain('would=yes')
})

// --- the content and the clock -----------------------------------------------------

test('localClock writes Monty\'s time form, hour:minute then a or p', () => {
  expect(localClock(new Date(2026, 11, 14, 17, 9).getTime())).toBe('5:09p')
  expect(localClock(new Date(2026, 11, 14, 9, 30).getTime())).toBe('9:30a')
  expect(localClock(new Date(2026, 11, 14, 0, 5).getTime())).toBe('12:05a')
})

test('redelivery opens with the stated sentence and keeps the original content', () => {
  const r = redelivery({ content: 'yes', meta: { a: '1' }, arrivedLocal: '5:09p', answers_message_id: '9' })
  expect(r.content).toBe('You were working when this came at 5:09p. If you have already acted on it, do nothing.\n\nyes')
  expect(r.meta).toEqual({ a: '1', second_copy: 'true', arrived_local: '5:09p', answers_message_id: '9' })
})

// --- who can speak to the agent this way ----------------------------------------------

test('a tap counts only when this bot posted the message and Monty sent it', () => {
  const base = {
    callback_query_id: 'cb1', sender_id: MONTY, chat_id: '-1001', content: 'x', meta: {},
    botId: BOT_ID, allowFrom: [MONTY],
  }
  expect(tapCandidate({ ...base, message: { message_id: 5, from: { id: BOT_ID, is_bot: true } } })?.key).toBe('tap:cb1')
  // a peer's message (another bot)
  expect(tapCandidate({ ...base, message: { message_id: 5, from: { id: 111, is_bot: true } } })).toBeNull()
  // a tap by another user id
  expect(tapCandidate({ ...base, sender_id: '555', message: { message_id: 5, from: { id: BOT_ID } } })).toBeNull()
  // no message to tell whose it is
  expect(tapCandidate({ ...base, message: undefined })).toBeNull()
})

test('a typed reply counts only when it answers a message this bot posted that asked something', () => {
  const base = { chat_id: '-1001', content: 'yes', meta: {}, botId: BOT_ID, allowFrom: [MONTY] }
  const asked = { message_id: 555, from: { id: BOT_ID, is_bot: true }, text: 'Delete it?' }
  const yes = (reply_to_message: unknown) => ({ message_id: 777, from: { id: Number(MONTY) }, reply_to_message }) as never
  expect(replyCandidate({ ...base, msg: yes(asked) })?.answers_message_id).toBe('555')
  // ends in no question, no buttons
  expect(replyCandidate({ ...base, msg: yes({ ...asked, text: 'Deleted.' }) })).toBeNull()
  // it carried buttons
  expect(replyCandidate({ ...base, msg: yes({ ...asked, text: 'Choose', reply_markup: { inline_keyboard: [[{}]] } }) })?.answers_message_id).toBe('555')
  // a reply to a peer or another user's message
  expect(replyCandidate({ ...base, msg: yes({ ...asked, from: { id: 111, is_bot: true } }) })).toBeNull()
  // a reply to Monty's own message
  expect(replyCandidate({ ...base, msg: yes({ ...asked, from: { id: Number(MONTY) } }) })).toBeNull()
  // not a reply at all
  expect(replyCandidate({ ...base, msg: { message_id: 777, from: { id: Number(MONTY) } } })).toBeNull()
  // from a user who is not Monty
  expect(replyCandidate({ ...base, msg: { message_id: 777, from: { id: 555 }, reply_to_message: asked } as never })).toBeNull()
  // a bot sending the reply
  expect(replyCandidate({ ...base, msg: { message_id: 777, from: { id: 111, is_bot: true }, reply_to_message: asked } as never })).toBeNull()
})

// --- the turn file and the claude ancestor -----------------------------------------------

test('readTurnFile returns the state and the file mtime, or null when unreadable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turn-'))
  expect(readTurnFile(dir, 1)).toBeNull()
  writeFileSync(join(dir, '77.json'), '{"state":"busy"}\n')
  const t = readTurnFile(dir, 77)
  expect(t?.state).toBe('busy')
  expect(t?.at).toBe(statSync(join(dir, '77.json')).mtimeMs)
  writeFileSync(join(dir, '78.json'), '{"state":"sleeping"}')
  expect(readTurnFile(dir, 78)).toBeNull()
  writeFileSync(join(dir, '79.json'), 'not json')
  expect(readTurnFile(dir, 79)).toBeNull()
})

test('findClaudePid walks up to the nearest process named claude', () => {
  const tree: Record<number, { ppid: number; comm: string }> = {
    300: { ppid: 200, comm: '/Applications/Bun/bun' },
    200: { ppid: 100, comm: 'sh' },
    100: { ppid: 1, comm: '/Users/monty/.local/bin/claude' },
  }
  expect(findClaudePid(300, pid => tree[pid] ?? null)).toBe(100)
  expect(findClaudePid(300, () => null)).toBeUndefined()
  expect(findClaudePid(300, pid => ({ ppid: 1, comm: 'launchd' }))).toBeUndefined()
})

test('the saved entries stay bounded: pending kept, finished entries capped', () => {
  switchOn()
  const m = make()
  for (let i = 0; i < TERMINAL_KEEP + 5; i++) {
    m.arrival(tapOf(`cb${i}`, 1000 + i))
    m.outbound({ chat_id: '-1001', reply_to: String(1000 + i) })
  }
  m.arrival(tapOf('pending', 9000))
  const onDisk = JSON.parse(readFileSync(join(stateDir, STATE_FILE), 'utf8'))
  expect(onDisk.entries.length).toBeLessThanOrEqual(TERMINAL_KEEP + 1)
  expect(onDisk.entries.some((e: { status: string }) => e.status === 'pending')).toBe(true)
})
