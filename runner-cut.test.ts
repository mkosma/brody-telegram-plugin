// The callers that parse a runner's stdout as data, and a cut output: each
// refuses or flags it, and none reads a cut prefix as the whole. Stubbed
// runners and logs only; nothing here runs a command.
import { test, expect } from 'bun:test'
import { accessReader, ownersReader } from './responder.ts'
import { inboundContext } from './inbound-context.ts'
import { SeenPosts, PeerLimiter, pollPeerPosts, type PeerDeps, type PeerEvent } from './peer-posts.ts'
import type { OutputRunner } from './invite-excuse.ts'

const GROUP = '-1009'
const T0 = Date.parse('2026-12-12T12:00:00Z')

test('access file: a cut read is refused, even where its prefix parses as JSON', async () => {
  const run: OutputRunner = async () => ({ rc: 0, stdout: '{"groups":{}}', stderr: '', truncated: true })
  expect(await accessReader({ run, path: '/x/access.json' })()).toEqual({ ok: false, why: 'the file is over 1 MB' })
  const whole: OutputRunner = async () => ({ rc: 0, stdout: '{"groups":{}}', stderr: '', truncated: false })
  expect((await accessReader({ run: whole, path: '/x/access.json' })()).ok).toBe(true)
})

test('owners file: a cut read is refused, not parsed', async () => {
  const run: OutputRunner = async () => ({ rc: 0, stdout: '{"chat_id":"-1009","owners":{}}', stderr: '', truncated: true })
  expect(await ownersReader({ run, file: '/x/owners.json', checkout: '/x' })()).toEqual({ ok: false, why: 'the owners file is over 1 MB' })
})

test('inbound context: a stamp read from a cut output is unknown, never a partial stamp', async () => {
  const run: OutputRunner = async () => ({ rc: 0, stdout: 'agent=Vera\ntopic=Alert', stderr: '', truncated: true })
  const stamp = await inboundContext(
    { cmd: 'stamp-cmd', allowFrom: () => ['111'], run, stderr: () => {} },
    { from: { id: 111 }, ts: '2026-12-12T12:00:00Z' },
  )
  expect(stamp).toEqual({ ctx: 'unknown' })
  const whole: OutputRunner = async () => ({ rc: 0, stdout: 'agent=Vera', stderr: '', truncated: false })
  expect(await inboundContext({ cmd: 'stamp-cmd', allowFrom: () => ['111'], run: whole }, { from: { id: 111 }, ts: '2026-12-12T12:00:00Z' })).toEqual({ ctx_agent: 'Vera' })
})

function peerDeps(run: OutputRunner, stderr: string[]): PeerDeps {
  const now = () => T0
  return {
    ownBot: () => 'MK_GradyBot',
    groups: () => ({ [GROUP]: { requireMention: false, allowFrom: [] } }),
    seen: new SeenPosts(undefined, now, undefined, () => {}),
    limiter: new PeerLimiter(1000, now),
    notify: (_e: PeerEvent) => {},
    run,
    now,
    stderr: l => stderr.push(l),
    bin: '/fixture/tail-fleet-posts',
  }
}

const postLine = (message_id: number) => JSON.stringify({ ts: new Date(T0).toISOString(), dir: 'out', bot: 'MK_MayaBot', chat_id: GROUP, thread_id: null, message_id, text: `post ${message_id}`, edit: false })

test('peer posts: a log read cut at its bound holds the cursor, so the posts past the cut are not skipped', async () => {
  const stderr: string[] = []
  const run: OutputRunner = async () => ({ rc: 0, stdout: postLine(1) + '\n' + postLine(2) + '\n', stderr: '', truncated: true })
  const deps = peerDeps(run, stderr)
  deps.seen.cursor = T0 - 60_000
  await pollPeerPosts(deps)
  expect(deps.seen.cursor).toBe(T0 - 60_000)
  expect(stderr.some(l => l.includes('the cursor is held'))).toBe(true)
})

test('peer posts: a whole read advances the cursor, as before', async () => {
  const stderr: string[] = []
  const run: OutputRunner = async () => ({ rc: 0, stdout: postLine(1) + '\n', stderr: '', truncated: false })
  const deps = peerDeps(run, stderr)
  deps.seen.cursor = T0 - 60_000
  await pollPeerPosts(deps)
  expect(deps.seen.cursor).toBe(T0)
  expect(stderr).toEqual([])
})
