// BRIEF-bridge-logs-button-taps-2026-12-12: a button tap in a group is one line
// in the bot's post log, written when the tap arrives. Unit tests drive
// tap-log.ts and the readers; the end-to-end tests run the real server.ts as a
// subprocess against a local Telegram stub, so the wiring is exercised too.
// Each test has a revert, run one at a time; see the AAR for the red runs.

import { test, expect, afterAll, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { tapEntry, tapKind, tapLabel, PERM_RE, OMF_RE, OPEN_RE } from './tap-log.ts'
import { safeTee } from './post-log.ts'
import { deliverPeerPosts, type PeerDeps, type PeerRecord, SeenPosts, PeerLimiter } from './peer-posts.ts'
import { priorPosts, type TeeLine } from './breakdown-signal.ts'

setDefaultTimeout(30_000)

const GROUP = '-1004286764447'
const BOT = 'MK_TestyBot'
const PEER = 'MK_MayaBot'
const MONTY_ID = '111'
const NOW = new Date('2026-12-12T10:00:00.000Z')

const base = {
  chat_type: 'supergroup',
  chat_id: GROUP,
  thread_id: 40,
  tap_on: 3001,
  user_id: MONTY_ID,
  label: 'Yes',
  allowed: true,
}
const row = (over: Partial<typeof base> & { raw: string }) => tapEntry({ ...base, ...over }, NOW)

// --- the row --------------------------------------------------------------------

test('tap log: a group tap of an agent button is one tap row, named by tap_on and user_id', () => {
  expect(row({ raw: 'yes' })).toEqual({
    ts: NOW.toISOString(), dir: 'in', type: 'tap', chat_id: GROUP, thread_id: 40,
    tap_on: 3001, data: 'yes', label: 'Yes', user_id: MONTY_ID, handler: 'agent',
  })
})

test('tap log: the row carries no message_id, from_id, from_user or from_is_bot, so a reader of posts passes it over', () => {
  const e = row({ raw: 'yes' }) as Record<string, unknown>
  for (const k of ['message_id', 'from_id', 'from_user', 'from_is_bot', 'text', 'delivered']) expect(k in e).toBe(false)
})

test('tap log: each handler kind names its own path', () => {
  expect(tapKind('yes')).toBe('agent')
  expect(tapKind('perm:allow:abcde')).toBe('permission')
  expect(tapKind('perm:more:abcde')).toBe('permission')
  expect(tapKind('omf:0123abcd')).toBe('open')
  expect(tapKind('open:WIP:Vera/notes.md')).toBe('open')
  expect(tapKind('al:ga:maxi:0123abcd')).toBe('alert')
  expect(tapKind('aw:dn:0123abcd')).toBe('alert')
  expect(row({ raw: 'perm:deny:abcde' })?.handler).toBe('permission')
  expect(row({ raw: 'omf:0123abcd' })?.handler).toBe('open')
  expect(row({ raw: 'al:ga:maxi:0123abcd' })?.handler).toBe('alert')
})

test('tap log: the route regexes are the ones the server matches, and each matches only its own form', () => {
  expect(PERM_RE.test('perm:allow:abcde')).toBe(true)
  expect(PERM_RE.test('perm:allow:abcdef')).toBe(false)
  expect(OMF_RE.test('omf:0123ab')).toBe(true)
  expect(OMF_RE.test('omf:xyz')).toBe(false)
  expect(OPEN_RE.test('open:WIP:x.md')).toBe(true)
  expect(OPEN_RE.test('open:x')).toBe(false)
})

test('tap log: a separate-questions tap is written with its mark taken off, and routed by what it marks', () => {
  const e = row({ raw: 'sq|perm:allow:abcde' })
  expect(e?.data).toBe('perm:allow:abcde')
  expect(e?.handler).toBe('permission')
})

test('tap log: a tap by someone not on the allowlist is written with handler refused', () => {
  expect(row({ raw: 'yes', allowed: false })?.handler).toBe('refused')
  expect(row({ raw: 'perm:allow:abcde', allowed: false })?.handler).toBe('refused')
})

test('tap log: a private-chat tap writes nothing', () => {
  expect(row({ raw: 'yes', chat_type: 'private', chat_id: MONTY_ID, thread_id: null })).toBeUndefined()
  expect(row({ raw: 'yes', chat_type: undefined })).toBeUndefined()
})

test('tap log: a frozen tap writes nothing, whether the frozen marker is bare or carries a row', () => {
  expect(row({ raw: 'fz' })).toBeUndefined()
  expect(row({ raw: 'fz:2' })).toBeUndefined()
  expect(row({ raw: 'sq|fz:2' })).toBeUndefined()
  expect(row({ raw: 'fzz' })?.handler).toBe('agent')
})

test('tap log: the label is the text of the button the tap carried, or null', () => {
  const markup = { inline_keyboard: [[{ text: 'Yes', callback_data: 'yes' }, { text: 'No', callback_data: 'no' }], [{ text: 'Other', callback_data: 'sq|other' }]] }
  expect(tapLabel('no', markup)).toBe('No')
  expect(tapLabel('sq|other', markup)).toBe('Other')
  expect(tapLabel('gone', markup)).toBeNull()
  expect(tapLabel('yes', undefined)).toBeNull()
})

test('tap log: a tee that throws does not stop the tap', () => {
  const boom = () => { throw new Error('disk full') }
  expect(() => safeTee(boom, row({ raw: 'yes' }) as Record<string, unknown>)).not.toThrow()
})

// --- the readers ----------------------------------------------------------------

// A tap row as this bridge's own tee writes it, as a peer's log would hold it.
const tapLine = (over: Partial<typeof base> = {}): Record<string, unknown> => ({
  ...(tapEntry({ ...base, ...over, raw: 'yes' }, NOW) as Record<string, unknown>), bot: PEER,
})

test('readers: deliverPeerPosts gives no post for a tap row, from either host\'s log', () => {
  const notified: unknown[] = []
  const deps: PeerDeps = {
    ownBot: () => BOT,
    // Present in topic 40: the thread entry is requireMention:false (peer-posts.ts).
    groups: () => ({ [GROUP]: { requireMention: true, allowFrom: [], threads: { '40': { requireMention: false } } } }),
    seen: new SeenPosts(undefined, () => NOW.getTime()),
    limiter: new PeerLimiter(10, () => NOW.getTime()),
    notify: e => notified.push(e),
    run: async () => ({ rc: 0, stdout: '', stderr: '', truncated: false }) as never,
    now: () => NOW.getTime(),
    stderr: () => {},
  }
  // The control: a peer's own post in the same topic is delivered, so the
  // deps reach the delivery path and the tap rows below are refused there.
  const peerPost: PeerRecord = { ts: NOW.toISOString(), dir: 'out', bot: PEER, chat_id: GROUP, thread_id: 40, message_id: 4001, reply_to: null, text: 'a post', edit: false }
  expect(deliverPeerPosts(deps, [peerPost])).toEqual([{ key: `${GROUP}:4001`, bot: PEER, delivered: true }])
  expect(deliverPeerPosts(deps, [tapLine() as PeerRecord])).toEqual([])
  expect(deliverPeerPosts(deps, [tapLine({ tap_on: 3002 }) as PeerRecord])).toEqual([])
  expect(notified.length).toBe(1)
})

test('readers: the breakdown module\'s priorPosts does not count a tap row as a post before his', () => {
  const posts: TeeLine[] = [
    { dir: 'out', chat_id: GROUP, thread_id: 40, message_id: 2990, text: 'question' },
    // A tap on an earlier message than the one being read, so a row that a
    // reader counted as a post would sit before it.
    tapLine({ chat_id: GROUP, thread_id: 40, tap_on: 2995 }) as TeeLine,
    { dir: 'in', chat_id: GROUP, thread_id: 40, message_id: 3000, text: 'his', from_id: MONTY_ID },
  ]
  expect(priorPosts(posts, GROUP, 40, 3001).map(e => e.message_id)).toEqual([2990, 3000])
  expect(priorPosts([tapLine({ chat_id: GROUP, thread_id: 40, tap_on: 2995 }) as TeeLine], GROUP, 40, 3001)).toEqual([])
})

// --- the wiring, end to end ------------------------------------------------------

const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups) c() })

async function until<T>(probe: () => T | undefined | false, ms = 10_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = probe()
    if (v) return v
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`)
    await Bun.sleep(25)
  }
}

type Calls = { method: string; body: Record<string, unknown> }

function startStub() {
  const queue: object[] = []
  const calls: Calls[] = []
  let update_id = 1000
  let message_id = 8000
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(new URL(req.url).pathname)
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
      if (!m || m[1] !== TOKEN) return reply(404, { ok: false, error_code: 404, description: 'Not Found' })
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) as Record<string, unknown> : {}
      calls.push({ method: m[2], body })
      switch (m[2]) {
        case 'getMe':
          return reply(200, { ok: true, result: { id: 42, is_bot: true, first_name: 'Testy', username: BOT, can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false } })
        case 'getUpdates':
          if (!queue.length) await Bun.sleep(100)
          return reply(200, { ok: true, result: queue.splice(0) })
        case 'sendMessage':
          return reply(200, { ok: true, result: { message_id: ++message_id, date: 0, chat: { id: Number(GROUP), type: 'supergroup' }, text: '' } })
        case 'getChatMember':
          return reply(200, { ok: true, result: { status: 'administrator', user: { id: 42, is_bot: true, first_name: 'Testy' } } })
      }
      return reply(200, { ok: true, result: true })
    },
  })
  cleanups.push(() => server.stop(true))
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    tap: (opts: { from: number; chat_type?: string; chat_id?: number; thread_id?: number; message_id: number; data: string; markup: unknown }) => {
      const chat_type = opts.chat_type ?? 'supergroup'
      const chat_id = opts.chat_id ?? Number(GROUP)
      queue.push({ update_id: ++update_id, callback_query: {
        id: `cb${update_id}`,
        from: { id: opts.from, is_bot: false, first_name: 'Monty', username: 'Monty' },
        chat_instance: '1',
        data: opts.data,
        message: {
          message_id: opts.message_id, date: 1795487000,
          chat: { id: chat_id, type: chat_type, title: 'FLEET' },
          ...(opts.thread_id != null ? { message_thread_id: opts.thread_id } : {}),
          text: 'Pick one.', reply_markup: opts.markup,
        },
      } })
    },
  }
}

const script = (file: string, body: string) => { writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755) }

function startBridge(apiRoot: string, opts: { teeDir?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'tap-log-'))
  const state = join(home, 'telegram-testy')
  mkdirSync(state)
  mkdirSync(join(home, 'bin'))
  const teeDir = opts.teeDir ?? join(home, 'tee')
  if (!opts.teeDir) mkdirSync(teeDir)
  writeFileSync(join(state, 'access.json'), JSON.stringify({
    dmPolicy: 'allowlist', allowFrom: [MONTY_ID], pending: {},
    groups: { [GROUP]: { requireMention: false, allowFrom: [] } },
  }))
  writeFileSync(join(home, 'topics.json'), JSON.stringify({ chat_id: GROUP, owner: 'Testy', topics: {} }))
  script(join(home, 'bin', 'monty-reactions'), 'cat > /dev/null')
  script(join(home, 'bin', 'fleet-andon'), 'echo \'{"found":false}\'')
  script(join(home, 'bin', 'dispatch'), 'cat > /dev/null')
  script(join(home, 'bin', 'tail-fleet-posts'), 'exit 0')
  const p = Bun.spawn(['bun', join(import.meta.dir, 'server.ts')], {
    env: {
      PATH: `${join(home, 'bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      HOME: home,
      AGENT_CLASS: 'Testy',
      TELEGRAM_STATE_DIR: state,
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_CHANNEL_ROLE: 'poll',
      TELEGRAM_API_ROOT: apiRoot,
      TELEGRAM_TEE_DIR: teeDir,
      MONTY_REACTIONS_BIN: join(home, 'bin', 'monty-reactions'),
      ALERT_TAP_ANDON: join(home, 'bin', 'fleet-andon'),
      ALERT_TAP_LOG: join(home, 'alert-taps.jsonl'),
      PAGE_TOPICS_FILE: join(home, 'topics.json'),
      TAIL_FLEET_POSTS_BIN: join(home, 'bin', 'tail-fleet-posts'),
      BRIDGE_GHOST_LOG: join(home, 'ghost.jsonl'),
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
  const messages = () => out.split('\n').filter(Boolean).map(l => JSON.parse(l))
  const send = (msg: object) => { p.stdin.write(JSON.stringify(msg) + '\n'); p.stdin.flush() }
  return {
    stderr: () => err,
    messages,
    tee: () => (existsSync(join(teeDir, `${BOT}.jsonl`))
      ? readFileSync(join(teeDir, `${BOT}.jsonl`), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
      : []),
    start: async () => {
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tap-log-test', version: '0' } } })
      await until(() => messages().find(m => m.id === 1))
      send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      await until(() => err.includes(`polling as @${BOT}`))
    },
    kill: () => p.kill('SIGKILL'),
  }
}

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const MARKUP = { inline_keyboard: [[{ text: 'Yes', callback_data: 'yes', style: 'primary' }, { text: 'No', callback_data: 'no' }]] }
const SEP_MARKUP = { inline_keyboard: [[{ text: 'Allow', callback_data: 'sq|perm:allow:abcde' }, { text: 'Deny', callback_data: 'sq|perm:deny:abcde' }]] }
const FROZEN_MARKUP = { inline_keyboard: [[{ text: '✓ Yes', callback_data: 'fz' }, { text: 'No', callback_data: 'no' }]] }

test('tap log, end to end: a group tap of an agent button is one row, and a private tap, a frozen tap and a refused tap are the other cases', async () => {
  const stub = startStub()
  const bridge = startBridge(stub.url)
  await bridge.start()
  stub.tap({ from: Number(MONTY_ID), message_id: 3001, data: 'yes', markup: MARKUP, thread_id: 40 })
  stub.tap({ from: Number(MONTY_ID), chat_type: 'private', chat_id: Number(MONTY_ID), message_id: 3002, data: 'yes', markup: MARKUP })
  stub.tap({ from: Number(MONTY_ID), message_id: 3003, data: 'fz', markup: FROZEN_MARKUP, thread_id: 40 })
  stub.tap({ from: 999, message_id: 3004, data: 'yes', markup: MARKUP, thread_id: 40 })
  await until(() => bridge.tee().filter(r => r.type === 'tap').length >= 2 || undefined)
  await Bun.sleep(300)
  const taps = bridge.tee().filter(r => r.type === 'tap')
  expect(taps.map(r => [r.tap_on, r.data, r.label, r.user_id, r.handler])).toEqual([
    [3001, 'yes', 'Yes', String(MONTY_ID), 'agent'],
    [3004, 'yes', 'Yes', '999', 'refused'],
  ])
  expect(taps[0]).toMatchObject({ dir: 'in', chat_id: GROUP, thread_id: 40, bot: BOT })
  expect(taps[0]).not.toHaveProperty('message_id')
  expect(taps[0]).not.toHaveProperty('from_id')
  bridge.kill()
})

test('tap log, end to end: a permission tap is written with handler permission, and its separate-questions mark is not in the data', async () => {
  const stub = startStub()
  const bridge = startBridge(stub.url)
  await bridge.start()
  stub.tap({ from: Number(MONTY_ID), message_id: 3010, data: 'sq|perm:allow:abcde', markup: SEP_MARKUP, thread_id: 40 })
  const row = await until(() => bridge.tee().find(r => r.type === 'tap'))
  expect(row).toMatchObject({ tap_on: 3010, data: 'perm:allow:abcde', label: 'Allow', handler: 'permission' })
  bridge.kill()
})

test('tap log, end to end: a post log that cannot be written costs one stderr line, and the tap is still answered', async () => {
  const stub = startStub()
  const blocked = mkdtempSync(join(tmpdir(), 'tap-log-blocked-'))
  const notADir = join(blocked, 'file')
  writeFileSync(notADir, 'not a directory')
  const bridge = startBridge(stub.url, { teeDir: notADir })
  await bridge.start()
  stub.tap({ from: Number(MONTY_ID), message_id: 3020, data: 'yes', markup: MARKUP, thread_id: 40 })
  await until(() => stub.calls.find(c => c.method === 'answerCallbackQuery') || undefined)
  await until(() => bridge.stderr().includes('post log write failed') || undefined)
  expect(stub.calls.some(c => c.method === 'answerCallbackQuery')).toBe(true)
  bridge.kill()
})

test('tap log: the server writes the row before any handler, and through safeTee', () => {
  const src = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  const at = src.indexOf('if (tapRow) safeTee(tee, tapRow)')
  expect(at).toBeGreaterThan(-1)
  expect(at).toBeLessThan(src.indexOf('const alertTap = parseAlertTap(data)'))
  expect(at).toBeLessThan(src.indexOf('if (permMatch) {'))
  expect(src).toContain("const omfMatch = OMF_RE.exec(data)")
  expect(src).toContain("const openMatch = OPEN_RE.exec(data)")
})
