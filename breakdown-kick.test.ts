// The breakdown watch kick (breakdown-kick.ts, third build item 2): the throttle, the open-watch
// read, the tee's filter for post lines, and a run that never holds up the post.
// Runs are stubbed; the one real spawn is a script that sleeps, to show the bridge does not wait.
import { test, expect } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createBreakdownKick, kickingTee, startWatchRun, watchOpenIn, MIN_RUN_GAP_MS, WATCH_AGENT } from './breakdown-kick.ts'
import type { TeeLine } from './breakdown-signal.ts'

const GROUP = '-1009'

function dir(): string {
  return mkdtempSync(join(tmpdir(), 'breakdown-kick-'))
}

/** A watch file as bring-werner-to-a-breakdown writes it: open watches keyed "<chat>/<thread>". */
function writeWatch(file: string, watches: Record<string, unknown>): void {
  writeFileSync(file, JSON.stringify({ closed: [], handled: {}, offset: 0, watches }))
}

test('throttle: a kick starts a run; one inside the gap starts none; one after the gap starts again', () => {
  let t = 1_000_000
  let starts = 0
  const kick = createBreakdownKick({ now: () => t, watchOpen: () => true, start: () => { starts++ } })
  kick.signal()
  expect(starts).toBe(1)
  t += MIN_RUN_GAP_MS - 1
  kick.signal()
  kick.post(GROUP, 38)
  expect(starts).toBe(1)
  t += 1
  kick.post(GROUP, 38)
  expect(starts).toBe(2)
  expect(MIN_RUN_GAP_MS).toBe(10_000)
})

test('throttle: a burst of posts in an open watch starts one run, not one per post', () => {
  let t = 0
  let starts = 0
  const kick = createBreakdownKick({ now: () => t, watchOpen: () => true, start: () => { starts++ } })
  for (let i = 0; i < 25; i++) { t += 100; kick.post(GROUP, 38) }
  expect(starts).toBe(1)
})

test('post: a post in a topic with no open watch starts nothing', () => {
  let starts = 0
  const kick = createBreakdownKick({ now: () => 0, watchOpen: (chat, thread) => chat === GROUP && thread === 1087, start: () => { starts++ } })
  kick.post(GROUP, 38)
  kick.post('-2222', 1087)
  expect(starts).toBe(0)
  kick.post(GROUP, 1087)
  expect(starts).toBe(1)
})

test('a run that throws costs nothing: the kick returns and the next one still counts from the gap', () => {
  let t = 0
  let starts = 0
  const kick = createBreakdownKick({ now: () => t, watchOpen: () => true, start: () => { starts++; throw new Error('no script') } })
  expect(() => kick.signal()).not.toThrow()
  t += MIN_RUN_GAP_MS
  expect(() => kick.post(GROUP, 38)).not.toThrow()
  expect(starts).toBe(2)
})

test('watch read: a topic is watched when breakdown-watch.json holds its key; "None" for a group with no topic', () => {
  const d = dir()
  try {
    const file = join(d, 'breakdown-watch.json')
    writeWatch(file, { [`${GROUP}/1087`]: { chat_id: GROUP, thread_id: 1087 }, [`${GROUP}/None`]: { chat_id: GROUP, thread_id: null } })
    expect(watchOpenIn(file, GROUP, 1087)).toBe(true)
    expect(watchOpenIn(file, GROUP, 38)).toBe(false)
    expect(watchOpenIn(file, GROUP, null)).toBe(true)
    expect(watchOpenIn(file, '-2222', 1087)).toBe(false)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('watch read: a missing or unreadable file is no watch', () => {
  const d = dir()
  try {
    expect(watchOpenIn(join(d, 'absent.json'), GROUP, 1087)).toBe(false)
    const bad = join(d, 'bad.json')
    writeFileSync(bad, '{ not json')
    expect(watchOpenIn(bad, GROUP, 1087)).toBe(false)
    const noWatches = join(d, 'none.json')
    writeFileSync(noWatches, JSON.stringify({ closed: [] }))
    expect(watchOpenIn(noWatches, GROUP, 1087)).toBe(false)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('tee: each group post line is kicked with its topic; the line is written first; reactions, taps, DMs and other lines are not posts', () => {
  const written: Record<string, unknown>[] = []
  const posts: [string, number | null][] = []
  const kick = { signal: () => {}, post: (c: string, t: number | null) => { posts.push([c, t]) } }
  const tee = kickingTee(e => { written.push(e) }, kick)
  tee({ dir: 'out', chat_id: GROUP, thread_id: 1087, message_id: 5, text: 'a' })
  tee({ dir: 'in', chat_id: GROUP, message_id: 6, from_id: '111', text: 'b' })
  tee({ dir: 'out', chat_id: '-2222', thread_id: undefined, message_id: 7 })
  tee({ type: 'reaction', chat_id: GROUP, message_id: 8 })
  tee({ type: 'tap', chat_id: GROUP, message_id: 9 })
  tee({ dir: 'in', chat_id: '111', message_id: 10 })
  expect(written).toHaveLength(6)
  expect(posts).toEqual([[GROUP, 1087], [GROUP, null], ['-2222', null]])
})

test('tee: with no kick the tee is returned as it was', () => {
  const inner = (_e: Record<string, unknown>) => {}
  expect(kickingTee(inner, undefined)).toBe(inner)
})

test('tee: a kick that throws never costs the line its write', () => {
  const written: Record<string, unknown>[] = []
  const kick = { signal: () => {}, post: () => { throw new Error('boom') } }
  const tee = kickingTee(e => { written.push(e) }, kick)
  expect(() => tee({ dir: 'out', chat_id: GROUP, thread_id: 38, message_id: 5 })).not.toThrow()
  expect(written).toHaveLength(1)
})

test('wiring: only the bridge of WATCH_AGENT builds the kick, and the tee and the signal hook both use it', () => {
  const src = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  expect(WATCH_AGENT).toBe('Werner')
  expect(src).toContain('const breakdownKick = ACCESS_AGENT === WATCH_AGENT')
  expect(src).toContain('const tee = topicOuts.wrap(sentKeyboards.wrap(ownSent.wrap(kickingTee(makeTee({ dir: TEE_DIR, bot: () => botUsername }), breakdownKick))))')
  expect(src).toContain('onSignal: breakdownKick ? () => breakdownKick.signal() : undefined')
})

test('run: a script that cannot start is named on stderr, and the start returns at once', async () => {
  const lines: string[] = []
  startWatchRun('/nonexistent/bring-werner-to-a-breakdown', s => { lines.push(s) })
  await new Promise(r => setTimeout(r, 300))
  expect(lines.join('')).toContain('did not start (post unaffected)')
})

test('run: a slow script does not hold up the bridge: the start returns before the script ends', async () => {
  const d = dir()
  try {
    const bin = join(d, 'slow')
    writeFileSync(bin, '#!/bin/sh\nsleep 3\n')
    chmodSync(bin, 0o755)
    const started = Date.now()
    startWatchRun(bin, () => {})
    expect(Date.now() - started).toBeLessThan(500)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})
