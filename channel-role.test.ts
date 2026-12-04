// BRIEF-bridge-polls-only-in-its-channel-session-2026-12-04: the bridge polls
// only when the `claude` that started it was launched with the server:telegram
// channel, and it kills the holder of bot.pid only when no live channel
// session owns that holder.
//
// End to end, in the style of poll-gate.test.ts: the real server.ts runs as a
// subprocess, the test is its MCP client over stdio, and a local stub stands in
// for the Telegram API. The server's parent is a shell script NAMED `claude`,
// so the server reads a real process table and finds a real ancestor.

import { test, expect, afterAll, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { TAIL_FLEET_POSTS_BIN } from './peer-posts.ts'
import { isClaude, namesChannel, nearestClaude, decideRole, liveHolderSession, MAX_LEVELS, type Proc } from './channel-role.ts'

setDefaultTimeout(60_000)

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const BOT = 'MK_TestyBot'
const GROUP = '-1004286764447'
const CHANNEL_ARGV = ['--remote-control', 'Testy', 'read your handoff', '--dangerously-load-development-channels', 'server:telegram', 'server:dispatch']
const SPARE_ARGV = ['--remote-control', 'Testy', '--session-kind', 'bg-spare']

const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups.reverse()) c() })

const kill9 = (pid: number) => { try { process.kill(pid, 'SIGKILL') } catch {} }
// A killed process nobody has reaped yet still answers kill(pid, 0).
function alive(pid: number): boolean {
  const stat = Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(pid)]).stdout.toString().trim()
  return stat !== '' && !stat.startsWith('Z')
}
const childrenOf = (pid: number) =>
  Bun.spawnSync(['pgrep', '-P', String(pid)]).stdout.toString().split('\n').filter(Boolean).map(Number)

async function until<T>(probe: () => T | undefined | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = probe()
    if (v) return v
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`)
    await Bun.sleep(25)
  }
}

function startStub() {
  const calls: Array<{ method: string; body: any }> = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(new URL(req.url).pathname)
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
      if (!m || m[1] !== TOKEN) return reply(404, { ok: false, error_code: 404, description: 'Not Found' })
      let body: any = {}
      try { body = await req.json() } catch {}
      calls.push({ method: m[2], body })
      switch (m[2]) {
        case 'getMe':
          return reply(200, { ok: true, result: { id: 42, is_bot: true, first_name: 'Testy', username: BOT, can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false } })
        case 'getUpdates':
          await Bun.sleep(200)
          return reply(200, { ok: true, result: [] })
        case 'sendMessage':
          return reply(200, { ok: true, result: { message_id: 900, date: 1, chat: { id: Number(GROUP), type: 'supergroup' }, text: body.text } })
      }
      return reply(200, { ok: true, result: true })
    },
  })
  cleanups.push(() => server.stop(true))
  return { url: `http://127.0.0.1:${server.port}`, calls, methods: () => calls.map(c => c.method) }
}

// A shell script named `claude`. ps shows it as `/bin/sh <dir>/claude <argv>`:
// an interpreter running a script of that name, with the argv the test gave.
// The script's last line is not its command, so the shell stays as the parent.
function fakeClaude(dir: string, body: string): string {
  mkdirSync(dir, { recursive: true })
  const script = join(dir, 'claude')
  writeFileSync(script, `#!/bin/sh\n${body}\nexit $?\n`)
  chmodSync(script, 0o755)
  return script
}

function newHome() {
  const home = mkdtempSync(join(tmpdir(), 'channel-role-'))
  const state = join(home, 'state')
  mkdirSync(state)
  writeFileSync(join(state, 'access.json'), JSON.stringify({
    dmPolicy: 'allowlist', allowFrom: ['111'], pending: {},
    groups: { [GROUP]: { requireMention: true, allowFrom: [], threads: { '40': { requireMention: false } } } },
  }))
  return { home, state, pidFile: join(state, 'bot.pid'), heartbeat: join(state, 'poll.heartbeat') }
}

// The real server.ts under a fake `claude` launched with `argv`. `before` runs
// in that same `claude`, ahead of the server. `run` is the command that starts
// the server, when something stands between it and that `claude`.
function startBridge(h: ReturnType<typeof newHome>, apiRoot: string, argv: string[], opts: { env?: Record<string, string>; before?: string; name?: string; run?: string } = {}) {
  const script = fakeClaude(join(h.home, opts.name ?? 'session'), `${opts.before ?? ''}\n${opts.run ?? 'bun "$SERVER_TS"'}`)
  const p = Bun.spawn([script, ...argv], {
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: h.home,
      SERVER_TS: join(import.meta.dir, 'server.ts'),
      TELEGRAM_STATE_DIR: h.state,
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_API_ROOT: apiRoot,
      TELEGRAM_TEE_DIR: join(h.home, 'tee'),
      TAIL_FLEET_POSTS_BIN,
      TAIL_FLEET_POSTS_HOST: 'maxi',
      TAIL_FLEET_POSTS_DIR: join(h.home, 'tee'),
      TAIL_FLEET_POSTS_READ_MINI: `${TAIL_FLEET_POSTS_BIN} --dump ${join(h.home, 'tee')}`,
      PAGE_TOPICS_FILE: join(h.home, 'no-topics.json'),
      ...opts.env,
    },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })
  cleanups.push(() => { for (const c of childrenOf(p.pid)) kill9(c); p.kill('SIGKILL') })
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
  return {
    // The fake `claude`: the session the server belongs to.
    session: p.pid,
    stderr: () => err,
    handshake: async () => {
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'channel-role-test', version: '0' } } })
      await until(() => lines().find(m => m.id === 1))
      send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    },
    call: async (name: string, args: object) => {
      const mine = ++id
      send({ jsonrpc: '2.0', id: mine, method: 'tools/call', params: { name, arguments: args } })
      const res = await until(() => lines().find(m => m.id === mine))
      return res.result as { content: Array<{ text: string }>; isError?: boolean }
    },
    // The server.ts under the fake `claude`.
    serverPid: () => until(() => childrenOf(p.pid).find(c => /server\.ts/.test(Bun.spawnSync(['ps', '-o', 'command=', '-p', String(c)]).stdout.toString()))),
  }
}

// A process whose parent has exited: launchd (pid 1) is its parent.
function orphan(): number {
  const pid = Number(Bun.spawnSync(['sh', '-c', 'sleep 300 >/dev/null 2>&1 & echo $!']).stdout.toString().trim())
  cleanups.push(() => kill9(pid))
  return pid
}

// A process under its own fake `claude` launched with `argv`: what a poller
// held by another session looks like in the process table.
async function holderUnder(h: ReturnType<typeof newHome>, name: string, argv: string[]) {
  const pidOut = join(h.home, `${name}.pid`)
  const script = fakeClaude(join(h.home, name), `sleep 300 >/dev/null 2>&1 &\necho $! > "${pidOut}"\nwait`)
  const p = Bun.spawn([script, ...argv], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  const pid = Number(await until(() => existsSync(pidOut) && readFileSync(pidOut, 'utf8').trim()))
  cleanups.push(() => { kill9(pid); p.kill('SIGKILL') })
  return { pid, session: p.pid }
}

const pidIn = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : undefined)

async function expectToolsOnly(stub: ReturnType<typeof startStub>, bridge: ReturnType<typeof startBridge>, h: ReturnType<typeof newHome>) {
  // A poller reaches getUpdates well inside this.
  await Bun.sleep(2000)
  expect(stub.methods()).not.toContain('getUpdates')
  expect(bridge.stderr()).not.toContain('polling as')
  expect(existsSync(h.heartbeat)).toBe(false)
  // Sending needs no poll.
  const sent = await bridge.call('reply', { chat_id: GROUP, text: 'still able to post', message_thread_id: 40 })
  expect(sent.isError).toBeFalsy()
  expect(stub.calls.filter(c => c.method === 'sendMessage').map(c => c.body.text)).toEqual(['still able to post'])
  expect(stub.methods()).not.toContain('getUpdates')
}

test('channel role: under a claude with no server:telegram channel the bridge never polls, leaves bot.pid and its holder alone, and reply still posts', async () => {
  const stub = startStub()
  const h = newHome()
  const holder = orphan()
  writeFileSync(h.pidFile, String(holder))
  const bridge = startBridge(h, stub.url, SPARE_ARGV)
  await bridge.handshake()
  await until(() => bridge.stderr().includes(`telegram channel: tools only, session ${bridge.session} has no server:telegram channel\n`))
  await expectToolsOnly(stub, bridge, h)
  expect(pidIn(h.pidFile)).toBe(String(holder))
  expect(alive(holder)).toBe(true)
  expect(bridge.stderr()).not.toContain('replacing stale poller')
})

test('channel role: under a claude launched with --dangerously-load-development-channels server:telegram the bridge polls and writes bot.pid', async () => {
  const stub = startStub()
  const h = newHome()
  const bridge = startBridge(h, stub.url, CHANNEL_ARGV)
  await bridge.handshake()
  await until(() => stub.methods().includes('getUpdates'))
  await until(() => bridge.stderr().includes(`polling as @${BOT}`))
  expect(pidIn(h.pidFile)).toBe(String(await bridge.serverPid()))
  await until(() => existsSync(h.heartbeat))
  // The walk decided it, not the fallback.
  expect(bridge.stderr()).not.toContain('cannot decide')
  expect(bridge.stderr()).not.toContain('tools only')
})

test('channel role: an orphaned holder is killed and replaced', async () => {
  const stub = startStub()
  const h = newHome()
  const holder = orphan()
  writeFileSync(h.pidFile, String(holder))
  const bridge = startBridge(h, stub.url, CHANNEL_ARGV)
  await bridge.handshake()
  await until(() => bridge.stderr().includes(`polling as @${BOT}`))
  expect(bridge.stderr()).toContain(`telegram channel: replacing stale poller pid=${holder}\n`)
  await until(() => !alive(holder))
  expect(pidIn(h.pidFile)).toBe(String(await bridge.serverPid()))
  expect(stub.methods()).toContain('getUpdates')
})

test('channel role: a holder whose claude has no channel is killed and replaced', async () => {
  const stub = startStub()
  const h = newHome()
  const holder = await holderUnder(h, 'spare', SPARE_ARGV)
  writeFileSync(h.pidFile, String(holder.pid))
  const bridge = startBridge(h, stub.url, CHANNEL_ARGV)
  await bridge.handshake()
  await until(() => bridge.stderr().includes(`polling as @${BOT}`))
  expect(bridge.stderr()).toContain(`telegram channel: replacing stale poller pid=${holder.pid}\n`)
  await until(() => !alive(holder.pid))
  expect(pidIn(h.pidFile)).toBe(String(await bridge.serverPid()))
})

test('channel role: a holder under a live channel session is not killed, and the new server serves tools only', async () => {
  const stub = startStub()
  const h = newHome()
  const holder = await holderUnder(h, 'first', CHANNEL_ARGV)
  writeFileSync(h.pidFile, String(holder.pid))
  const bridge = startBridge(h, stub.url, CHANNEL_ARGV, { name: 'second' })
  await bridge.handshake()
  await until(() => bridge.stderr().includes(`telegram channel: bot held by live channel session ${holder.session}, not taking it\n`))
  await expectToolsOnly(stub, bridge, h)
  expect(pidIn(h.pidFile)).toBe(String(holder.pid))
  expect(alive(holder.pid)).toBe(true)
  expect(bridge.stderr()).not.toContain('replacing stale poller')
})

// Not in the brief's list: the server a session's own client reconnects over.
// Left holding the bot it would exit with its closed stdin and nobody would poll.
test('channel role: a holder under this server\'s own channel session is replaced, as on a reconnect', async () => {
  const stub = startStub()
  const h = newHome()
  const bridge = startBridge(h, stub.url, CHANNEL_ARGV, { before: `sleep 300 >/dev/null 2>&1 &\necho $! > "${h.pidFile}"` })
  const holder = Number(await until(() => pidIn(h.pidFile)))
  cleanups.push(() => kill9(holder))
  await bridge.handshake()
  await until(() => bridge.stderr().includes(`polling as @${BOT}`))
  expect(bridge.stderr()).toContain(`telegram channel: replacing stale poller pid=${holder}\n`)
  await until(() => !alive(holder))
  expect(pidIn(h.pidFile)).toBe(String(await bridge.serverPid()))
})

// What the client spawns for itself: no `claude` in its argv[0], which is the
// installed binary. Here that binary is bash under the same kind of path, so ps
// shows `<dir>/claude/versions/9.9.9 -c ... --bg-spare ...`.
test('channel role: under a versioned claude binary with no channel, itself under a channel session, the bridge serves tools only and the session\'s poller survives', async () => {
  const stub = startStub()
  const h = newHome()
  const versions = join(h.home, 'share', 'claude', 'versions')
  mkdirSync(versions, { recursive: true })
  const binary = join(versions, '9.9.9')
  symlinkSync('/bin/bash', binary)
  const bridge = startBridge(h, stub.url, CHANNEL_ARGV, {
    before: `sleep 300 >/dev/null 2>&1 &\necho $! > "${h.pidFile}"`,
    run: `"${binary}" -c 'bun "$SERVER_TS"; exit $?' --bg-spare /tmp/spare.claim.sock`,
  })
  const holder = Number(await until(() => pidIn(h.pidFile)))
  cleanups.push(() => kill9(holder))
  const spare = await until(() => childrenOf(bridge.session).find(c => c !== holder))
  cleanups.push(() => { for (const c of childrenOf(spare)) kill9(c) })
  expect(Bun.spawnSync(['ps', '-o', 'command=', '-p', String(spare)]).stdout.toString()).toStartWith(`${binary} -c `)
  await bridge.handshake()
  await until(() => bridge.stderr().includes(`telegram channel: tools only, session ${spare} has no server:telegram channel\n`))
  await expectToolsOnly(stub, bridge, h)
  expect(pidIn(h.pidFile)?.trim()).toBe(String(holder))
  expect(alive(holder)).toBe(true)
  expect(bridge.stderr()).not.toContain('replacing stale poller')
})

test('channel role: TELEGRAM_CHANNEL_ROLE=poll polls under a claude with no channel', async () => {
  const stub = startStub()
  const h = newHome()
  const bridge = startBridge(h, stub.url, SPARE_ARGV, { env: { TELEGRAM_CHANNEL_ROLE: 'poll' } })
  await bridge.handshake()
  await until(() => stub.methods().includes('getUpdates'))
  await until(() => bridge.stderr().includes(`polling as @${BOT}`))
  expect(pidIn(h.pidFile)).toBe(String(await bridge.serverPid()))
  expect(bridge.stderr()).not.toContain('tools only')
})

test('channel role: TELEGRAM_CHANNEL_ROLE=tools serves tools only under a claude with the channel', async () => {
  const stub = startStub()
  const h = newHome()
  const bridge = startBridge(h, stub.url, CHANNEL_ARGV, { env: { TELEGRAM_CHANNEL_ROLE: 'tools' } })
  await bridge.handshake()
  await expectToolsOnly(stub, bridge, h)
  expect(pidIn(h.pidFile)).toBeUndefined()
})

// --- the walk, on argv read from maxi's process table on 2026-12-04 ---------------

const table = (...procs: Proc[]) => (pid: number) => procs.find(p => p.pid === pid) ?? null
const argv = (s: string) => s.split(' ')
const LIVE = argv('claude --remote-control Grady read your handoff --dangerously-load-development-channels server:telegram server:dispatch')
const WRAPPER = argv('zsh -c claude --remote-control Grady read\\ your\\ handoff --dangerously-load-development-channels server:telegram server:dispatch; __rc=$?')
const BUILDER = argv('claude --append-system-prompt-file /Users/monty/dev/agents/agents/Builder/Builder.md -p build it')
const SERVER = argv('/opt/homebrew/bin/bun run /Users/monty/dev/brody-telegram-plugin/server.ts')

test('channel role: what counts as claude, and what names the channel', () => {
  expect(isClaude(LIVE)).toBe(true)
  expect(isClaude(argv('/Users/monty/.local/bin/claude daemon run --origin transient'))).toBe(true)
  expect(isClaude(argv('node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/claude --channels server:telegram'))).toBe(true)
  expect(isClaude(argv('bun run /x/claude'))).toBe(true)
  // A session the client spawned for itself, as ps showed one on maxi.
  expect(isClaude(argv('/Users/monty/.local/share/claude/versions/2.1.336 --bg-spare /tmp/cc-daemon-501/x/spare/3212e44a.claim.sock'))).toBe(true)
  expect(isClaude(argv('/x/claude/versions/3'))).toBe(true)
  // A versioned path of something else, or one that is not a version.
  expect(isClaude(argv('/Users/monty/.local/share/node/versions/2.1.336 --bg-spare'))).toBe(false)
  expect(isClaude(argv('/opt/notclaude/versions/2.1.336'))).toBe(false)
  expect(isClaude(argv('versions/2.1.336'))).toBe(false)
  expect(isClaude(argv('/x/claude/versions/2.1.336/bin/helper'))).toBe(false)
  expect(isClaude(argv('/x/claude/versions/latest'))).toBe(false)
  expect(isClaude(argv('/x/claude/versions/2..1'))).toBe(false)
  // The shell that launched it, the server, and the desktop app are not it.
  expect(isClaude(WRAPPER)).toBe(false)
  expect(isClaude(SERVER)).toBe(false)
  expect(isClaude(argv('/Applications/Claude.app/Contents/MacOS/Claude'))).toBe(false)
  expect(isClaude(argv('tmux new-session -d -s Vera claude --remote-control Vera'))).toBe(false)
  expect(isClaude([])).toBe(false)

  expect(namesChannel(LIVE)).toBe(true)
  expect(namesChannel(argv('claude --channels server:dispatch server:telegram --verbose'))).toBe(true)
  expect(namesChannel(argv('claude --channels=server:telegram'))).toBe(true)
  expect(namesChannel(argv('claude --dangerously-load-development-channels server:dispatch,server:telegram'))).toBe(true)
  expect(namesChannel(BUILDER)).toBe(false)
  expect(namesChannel(argv('claude --dangerously-load-development-channels server:dispatch'))).toBe(false)
  // A value of some other option, or a word in the prompt, is not the flag's.
  expect(namesChannel(argv('claude --channels server:dispatch --append-system-prompt server:telegram'))).toBe(false)
  expect(namesChannel(argv('claude -p explain server:telegram'))).toBe(false)
})

test('channel role: the nearest claude decides, the walk is bounded, and an unreadable table polls as before', () => {
  // A spare under a daemon the live session started: the nearest claude is the spare.
  const spare = table(
    { pid: 50, ppid: 40, argv: argv('claude --session-kind bg-spare') },
    { pid: 40, ppid: 30, argv: argv('claude daemon run --origin transient') },
    { pid: 30, ppid: 20, argv: LIVE },
  )
  expect(decideRole({}, 50, spare)).toEqual({ role: 'tools', session: 50, log: 'telegram channel: tools only, session 50 has no server:telegram channel' })
  expect(decideRole({}, 30, spare)).toEqual({ role: 'poll', session: 30 })
  expect(decideRole({ TELEGRAM_CHANNEL_ROLE: 'poll' }, 50, spare)).toEqual({ role: 'poll' })
  expect(decideRole({ TELEGRAM_CHANNEL_ROLE: 'tools' }, 30, spare)).toEqual({ role: 'tools' })
  // Anything else is not an override.
  expect(decideRole({ TELEGRAM_CHANNEL_ROLE: 'yes' }, 30, spare).session).toBe(30)

  // No claude above: polls, and says it could not decide.
  const none = decideRole({}, 9, table({ pid: 9, ppid: 1, argv: argv('zsh') }))
  expect(none.role).toBe('poll')
  expect(none.log).toContain('cannot decide')
  const unreadable = decideRole({}, 9, () => { throw new Error('ps: not found') })
  expect(unreadable.role).toBe('poll')
  expect(unreadable.log).toContain('unreadable')
  expect(unreadable.log).toContain('cannot decide')

  // Bounded: a claude more than MAX_LEVELS up is not this server's session.
  const chain: Proc[] = Array.from({ length: MAX_LEVELS + 1 }, (_, i) => ({ pid: 100 + i, ppid: 101 + i, argv: argv('zsh') }))
  chain[MAX_LEVELS].argv = LIVE
  expect(nearestClaude(100, table(...chain))).toEqual({ kind: 'none' })
  chain[MAX_LEVELS - 1].argv = LIVE
  expect(nearestClaude(100, table(...chain)).kind).toBe('found')
})

test('channel role: which holder is stale', () => {
  const live = { pid: 30, ppid: 20, argv: LIVE }
  const t = table(
    live,
    { pid: 31, ppid: 30, argv: SERVER },                       // the live session's poller
    { pid: 60, ppid: 1, argv: SERVER },                        // orphaned
    { pid: 70, ppid: 71, argv: SERVER }, { pid: 71, ppid: 1, argv: argv('zsh') },   // no claude above
    { pid: 80, ppid: 81, argv: SERVER }, { pid: 81, ppid: 30, argv: BUILDER },      // a spare's, under the live session
    { pid: 90, ppid: 91, argv: SERVER },                       // its parent is gone
  )
  expect(liveHolderSession(31, 99, t)).toBe(30)
  expect(liveHolderSession(31, undefined, t)).toBe(30)
  // This server's own session: the server it replaces on a reconnect.
  expect(liveHolderSession(31, 30, t)).toBeNull()
  expect(liveHolderSession(60, 99, t)).toBeNull()
  expect(liveHolderSession(70, 99, t)).toBeNull()
  expect(liveHolderSession(80, 99, t)).toBeNull()
  expect(liveHolderSession(90, 99, t)).toBeNull()
  expect(liveHolderSession(12345, 99, t)).toBeNull()
  // An unreadable table kills, as before the check existed.
  expect(liveHolderSession(31, 99, () => { throw new Error('ps') })).toBeNull()
})
