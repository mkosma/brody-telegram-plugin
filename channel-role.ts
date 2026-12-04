// BRIEF-bridge-polls-only-in-its-channel-session-2026-12-04: is this server
// its session's channel, and is the holder of bot.pid stale?
//
// Any `claude` that loads an agent's .mcp.json starts a server.ts, including
// one launched without the channel flag, which can never receive a channel
// event. On 2026-12-04 two such spares each took Grady's bot from his live
// session and dropped what they polled. So the server asks the process table
// who started it: only a server under a `claude` whose argv names
// server:telegram polls, and only a holder that no live channel session owns
// is killed.

export type Proc = { pid: number; ppid: number; argv: string[] }
// null when no such process. Throws when the process table cannot be read.
export type ReadProc = (pid: number) => Proc | null

export const CHANNEL = 'server:telegram'
const CHANNEL_FLAGS = ['--dangerously-load-development-channels', '--channels']
const INTERPRETERS = new Set(['node', 'bun', 'sh', 'bash', 'zsh', 'dash'])
// How far up to look. A server sits one to three levels under its client
// (`bun run` wrapper, a shell); the bound keeps a walk from running to launchd
// through a tmux server that outlives every session.
export const MAX_LEVELS = 8

const base = (s: string) => s.slice(s.lastIndexOf('/') + 1)

// A session the client spawns for itself runs as the installed binary, not as
// `claude`: on maxi, 2026-12-04, a spare's argv[0] was
// /Users/monty/.local/share/claude/versions/2.1.336.
const VERSIONED = /\/claude\/versions\/\d+(\.\d+)*$/

// The Claude Code client: `claude ...`, its versioned binary
// (`.../claude/versions/2.1.336 ...`), or an interpreter running a script
// named `claude` (`node /path/to/claude ...`). Only the token straight after
// the interpreter counts, so `zsh -c claude ...`, the shell that launched it,
// is not one.
export function isClaude(argv: string[]): boolean {
  if (!argv.length) return false
  if (base(argv[0]) === 'claude' || VERSIONED.test(argv[0])) return true
  if (!INTERPRETERS.has(base(argv[0]))) return false
  const script = base(argv[0]) === 'bun' && argv[1] === 'run' ? argv[2] : argv[1]
  return script !== undefined && base(script) === 'claude'
}

// Does this argv give server:telegram to a channels flag? The flag takes
// several values (`--channels server:telegram server:dispatch`), so every
// token up to the next option is one of its values.
export function namesChannel(argv: string[]): boolean {
  for (let i = 0; i < argv.length; i++) {
    const flag = CHANNEL_FLAGS.find(f => argv[i] === f || argv[i].startsWith(f + '='))
    if (!flag) continue
    const values = argv[i] === flag ? [] : [argv[i].slice(flag.length + 1)]
    for (let j = i + 1; j < argv.length && !argv[j].startsWith('-'); j++) values.push(argv[j])
    if (values.some(v => v.split(',').includes(CHANNEL))) return true
  }
  return false
}

export function readProc(pid: number): Proc | null {
  const r = Bun.spawnSync(['ps', '-o', 'ppid=,command=', '-p', String(pid)], { stdout: 'pipe', stderr: 'ignore' })
  const m = /^\s*(\d+)\s+(.*\S)\s*$/.exec(r.stdout.toString().split('\n')[0] ?? '')
  // ps exits 1 with nothing on stdout for a pid that is gone.
  if (!m) return null
  return { pid, ppid: Number(m[1]), argv: m[2].split(/\s+/) }
}

export type Nearest = { kind: 'found'; proc: Proc } | { kind: 'none' } | { kind: 'unreadable'; why: string }

// The nearest `claude` at or above `pid`, at most MAX_LEVELS up.
export function nearestClaude(pid: number, read: ReadProc = readProc): Nearest {
  try {
    for (let level = 0; level < MAX_LEVELS && pid > 1; level++) {
      const p = read(pid)
      if (!p) return { kind: 'none' }
      if (isClaude(p.argv)) return { kind: 'found', proc: p }
      pid = p.ppid
    }
    return { kind: 'none' }
  } catch (err) {
    return { kind: 'unreadable', why: String(err) }
  }
}

export type Role = {
  role: 'poll' | 'tools'
  // The session's `claude`, when the walk found one.
  session?: number
  log?: string
}

// Poll, or serve tools only? An undecided walk polls, as before this check
// existed: a bridge that wrongly polls can be seen (409), one that wrongly
// stays silent is deaf with nothing reporting it.
export function decideRole(env: Record<string, string | undefined>, ppid: number, read: ReadProc = readProc): Role {
  // For tests only.
  const forced = env.TELEGRAM_CHANNEL_ROLE
  if (forced === 'poll' || forced === 'tools') return { role: forced }
  const near = nearestClaude(ppid, read)
  if (near.kind === 'found') {
    if (namesChannel(near.proc.argv)) return { role: 'poll', session: near.proc.pid }
    return {
      role: 'tools', session: near.proc.pid,
      log: `telegram channel: tools only, session ${near.proc.pid} has no ${CHANNEL} channel`,
    }
  }
  return {
    role: 'poll',
    log: near.kind === 'none'
      ? `telegram channel: no claude session found above pid ${ppid}, cannot decide the channel role, polling as before`
      : `telegram channel: process ancestry unreadable (${near.why}), cannot decide the channel role, polling as before`,
  }
}

// The live channel session that owns the pid in bot.pid, or null when the
// holder is stale and may be replaced: it is gone or orphaned, no `claude` is
// above it, that `claude` has no channel, or the ancestry cannot be read
// (which kills, as before this check existed). A holder under this server's
// OWN session is stale too: it is the server this one replaces when the client
// reconnects, and leaving it the bot would leave the session with no poller
// once it exits.
export function liveHolderSession(holder: number, ownSession: number | undefined, read: ReadProc = readProc): number | null {
  let p: Proc | null
  try { p = read(holder) } catch { return null }
  if (!p || p.ppid <= 1) return null
  const near = nearestClaude(p.ppid, read)
  if (near.kind !== 'found' || !namesChannel(near.proc.argv)) return null
  if (near.proc.pid === ownSession) return null
  return near.proc.pid
}
