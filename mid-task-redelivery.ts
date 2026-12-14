/**
 * A yes that lands mid-task arrives again when the session is free.
 *
 * BRIEF-a-mid-task-yes-arrives-again-2026-12-14, under DESIGN-a-yes-that-lands-mid-task-2026-12-12.
 *
 * WHY. A message that lands while Claude is in a turn reaches the model with a
 * note from the client that it is not from the user. Monty's answer to a
 * question an agent asked him, given while that agent was busy, can be read
 * as less than his word. So, when the switch is on, a copy of such an answer
 * is handed over again once, when the session next goes idle, labeled as a
 * second copy. Built switched off: turning it on is Monty's decision.
 *
 * WHAT COUNTS. Only his own tap on a button this bot posted, and his typed
 * reply to a message this bot posted that asked something (it carried buttons,
 * or ends in a question). Never another user's message, never a peer bot's,
 * never a reaction, never a permission reply.
 *
 * HOW THE BRIDGE KNOWS THE SESSION IS WORKING. A hook (hooks/turn-state.sh)
 * writes `{"state":"busy"|"idle"}` to ~/.claude/channels/turn-state/<claude
 * pid>.json on UserPromptSubmit and Stop. The bridge is a child of that same
 * claude process, so it finds the file by its own claude ancestor. The file's
 * mtime is the moment of the last transition. If the state cannot be read,
 * nothing is tracked and the bridge logs that it could not tell.
 *
 * AT MOST ONCE. An entry is marked delivered and saved before the copy is
 * sent, so a restart of the bridge cannot send it a second time.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { homedir } from 'os'
import { basename, join } from 'path'

export const SWITCH_FILE = 'mid-task-redelivery.json'
export const STATE_FILE = 'mid-task-redelivery-state.json'
export const LOG_FILE = 'mid-task-redelivery.log'
/** Finished entries kept for de-duplication; pending entries are always kept. */
export const TERMINAL_KEEP = 500
export const DEFAULT_TURN_DIR = join(homedir(), '.claude', 'channels', 'turn-state')

export type TurnState = { state: 'busy' | 'idle'; at: number }

export type Candidate = {
  /** Stable identity: `tap:<callback query id>` or `reply:<chat id>:<message id>`. */
  key: string
  kind: 'tap' | 'reply'
  chat_id: string
  /** Monty's typed message (reply only). */
  message_id?: string
  /** The bot's message he tapped or replied to. */
  answers_message_id: string
  /** The content delivered to the session the first time. */
  content: string
  /** The meta delivered to the session the first time. */
  meta: Record<string, string>
}

export type Redelivery = { content: string; meta: Record<string, string> }

type Status = 'pending' | 'delivered' | 'answered' | 'skipped' | 'expired'

export type Entry = Candidate & {
  claudePid: number
  arrivedAt: number
  arrivedLocal: string
  status: Status
  reason: string
  updatedAt: number
}

export type Deps = {
  stateDir: string
  /** The claude process this bridge is a child of. Undefined means the tracker tracks nothing. */
  claudePid?: number
  turnDir?: string
  turnState?: (claudePid: number) => TurnState | null
  now?: () => number
  deliver: (r: Redelivery) => void
  stderr?: (line: string) => void
}

type FromLike = { id: number | string; is_bot?: boolean } | undefined
type TextLike = { text?: string; caption?: string; reply_markup?: { inline_keyboard?: unknown[][] } }

/** `5:09p` for a moment in this machine's local time. */
export function localClock(ms: number): string {
  const s = new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
  const m = /^(\d{1,2}:\d{2})\s*([AP])M$/i.exec(s.trim())
  return m ? `${m[1]}${m[2]!.toLowerCase()}` : s
}

/** The switch is on only when the file exists, parses, and says `"enabled": true`. */
export function readSwitch(stateDir: string): boolean {
  try {
    return JSON.parse(readFileSync(join(stateDir, SWITCH_FILE), 'utf8'))?.enabled === true
  } catch {
    return false
  }
}

/** The turn state the hook wrote for one claude process, or null when it cannot be read. */
export function readTurnFile(turnDir: string, pid: number): TurnState | null {
  try {
    const file = join(turnDir, `${pid}.json`)
    const j = JSON.parse(readFileSync(file, 'utf8'))
    if (j?.state !== 'busy' && j?.state !== 'idle') return null
    return { state: j.state, at: statSync(file).mtimeMs }
  } catch {
    return null
  }
}

export type ProcInfo = { ppid: number; comm: string }

export function psLookup(pid: number): ProcInfo | null {
  try {
    const out = execFileSync('ps', ['-o', 'ppid=', '-o', 'comm=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    const m = /^(\d+)\s+(.+)$/.exec(out)
    return m ? { ppid: Number(m[1]), comm: m[2]! } : null
  } catch {
    return null
  }
}

/** The nearest ancestor whose executable is `claude`. */
export function findClaudePid(start: number = process.pid, lookup: (pid: number) => ProcInfo | null = psLookup): number | undefined {
  let pid = start
  for (let i = 0; i < 32 && pid > 1; i++) {
    const p = lookup(pid)
    if (!p) return undefined
    if (basename(p.comm) === 'claude') return pid
    pid = p.ppid
  }
  return undefined
}

/** A message this bot posted asked something: it carried buttons, or ends in a question. */
export function asksQuestion(m: TextLike): boolean {
  const hasButtons = (m.reply_markup?.inline_keyboard?.length ?? 0) > 0
  const text = (m.text ?? m.caption ?? '').trimEnd()
  return hasButtons || text.endsWith('?')
}

export type ReplyMsg = { message_id: number; from?: FromLike; reply_to_message?: TextLike & { message_id: number; from?: FromLike } }

/** Monty's typed reply to a question this bot posted, or null. */
export function replyCandidate(a: {
  msg: ReplyMsg | undefined
  chat_id: string
  content: string
  meta: Record<string, string>
  botId: number | undefined
  allowFrom: string[]
}): Candidate | null {
  const { msg, botId } = a
  if (botId === undefined || !msg?.from || msg.from.is_bot) return null
  if (!a.allowFrom.includes(String(msg.from.id))) return null
  const q = msg.reply_to_message
  if (!q || !q.from || Number(q.from.id) !== botId) return null
  if (!asksQuestion(q)) return null
  return {
    key: `reply:${a.chat_id}:${msg.message_id}`,
    kind: 'reply',
    chat_id: a.chat_id,
    message_id: String(msg.message_id),
    answers_message_id: String(q.message_id),
    content: a.content,
    meta: a.meta,
  }
}

/** Monty's tap on a button this bot posted, or null. */
export function tapCandidate(a: {
  callback_query_id: string
  sender_id: string
  message: { message_id: number; from?: FromLike } | undefined
  chat_id: string
  content: string
  meta: Record<string, string>
  botId: number | undefined
  allowFrom: string[]
}): Candidate | null {
  if (!a.allowFrom.includes(a.sender_id)) return null
  const m = a.message
  if (!m || a.botId === undefined || !m.from || Number(m.from.id) !== a.botId) return null
  return {
    key: `tap:${a.callback_query_id}`,
    kind: 'tap',
    chat_id: a.chat_id,
    answers_message_id: String(m.message_id),
    content: a.content,
    meta: a.meta,
  }
}

/** What the session is handed the second time. The body opens by saying so. */
export function redelivery(e: Pick<Entry, 'content' | 'meta' | 'arrivedLocal' | 'answers_message_id'>): Redelivery {
  return {
    content: `You were working when this came at ${e.arrivedLocal}. If you have already acted on it, do nothing.\n\n${e.content}`,
    meta: { ...e.meta, second_copy: 'true', arrived_local: e.arrivedLocal, answers_message_id: e.answers_message_id },
  }
}

export class MidTaskRedelivery {
  private entries: Entry[] = []
  private readonly turnDir: string
  private readonly now: () => number
  private readonly turn: (pid: number) => TurnState | null
  private readonly stderr: (line: string) => void

  constructor(private readonly d: Deps) {
    this.turnDir = d.turnDir ?? DEFAULT_TURN_DIR
    this.now = d.now ?? (() => Date.now())
    this.turn = d.turnState ?? ((pid: number) => readTurnFile(this.turnDir, pid))
    this.stderr = d.stderr ?? ((s: string) => { process.stderr.write(s) })
    this.entries = this.load()
    let changed = false
    for (const e of this.entries) {
      if (e.status === 'pending' && e.claudePid !== d.claudePid) {
        e.status = 'expired'
        e.reason = 'the session ended before it went idle'
        e.updatedAt = this.now()
        this.log(e, 'no', 'the session ended before it went idle')
        changed = true
      }
    }
    if (changed) this.save()
  }

  /** A copy of the entries, for tests and inspection. */
  snapshot(): Entry[] {
    return this.entries.map(e => ({ ...e }))
  }

  /**
   * A candidate has arrived. Its turn state is read here, before the
   * notification goes to the session, so the session's own response to the
   * notification cannot change what this reads.
   */
  arrival(c: Candidate): void {
    const msg = c.message_id ?? c.answers_message_id
    const head = `msg=${msg} key=${c.key} kind=${c.kind} answers=${c.answers_message_id}`
    const sw = readSwitch(this.d.stateDir) ? 'on' : 'off'
    if (this.entries.some(e => e.key === c.key)) {
      this.logLine(`${head} arrived=unknown again=no why="already seen; duplicate update"`)
      return
    }
    if (this.d.claudePid === undefined) {
      this.logLine(`${head} arrived=unknown again=no why="cannot find the claude session; not tracked"`)
      return
    }
    const t = this.turn(this.d.claudePid)
    if (!t) {
      this.logLine(`${head} arrived=unknown again=no why="turn state unreadable; not tracked"`)
      return
    }
    if (t.state === 'idle') {
      this.logLine(`${head} arrived=idle again=no why="session was idle"`)
      return
    }
    const now = this.now()
    this.entries.push({
      ...c,
      claudePid: this.d.claudePid,
      arrivedAt: now,
      arrivedLocal: localClock(now),
      status: 'pending',
      reason: 'arrived while working',
      updatedAt: now,
    })
    this.save()
    this.logLine(`${head} arrived=working again=pending why="once at idle" switch=${sw}`)
  }

  /** The bot sent something to a chat. A reply to the question, or an edit of it, is an answer. */
  outbound(o: { chat_id: string; reply_to?: string; edit_of?: string }): void {
    for (const e of this.entries) {
      if (e.status !== 'pending' || e.chat_id !== o.chat_id) continue
      const replied = o.reply_to !== undefined && (o.reply_to === e.answers_message_id || o.reply_to === e.message_id)
      const edited = o.edit_of !== undefined && o.edit_of === e.answers_message_id
      if (replied || edited) this.finish(e, 'answered', 'the agent answered in the topic after it came')
    }
  }

  /** Called on a timer. Delivers each pending copy once, when its session has gone idle after its arrival. */
  poll(): void {
    if (this.d.claudePid === undefined) return
    for (const e of this.entries) {
      if (e.status !== 'pending') continue
      const t = this.turn(e.claudePid)
      if (!t || t.state !== 'idle' || t.at <= e.arrivedAt) continue
      if (!readSwitch(this.d.stateDir)) {
        this.finish(e, 'skipped', 'the switch is off; would have been delivered again')
        continue
      }
      this.finish(e, 'delivered', 'delivered again once at idle')
      try {
        this.d.deliver(redelivery(e))
      } catch (err) {
        this.logLine(`msg=${e.message_id ?? e.answers_message_id} key=${e.key} deliver failed: ${err}`)
      }
    }
  }

  private finish(e: Entry, status: Status, reason: string): void {
    e.status = status
    e.reason = reason
    e.updatedAt = this.now()
    // Saved before any copy is sent: a restart after this line cannot send it again.
    this.save()
    const again = status === 'delivered' ? 'yes' : 'no'
    const would = status === 'skipped' ? ' would=yes' : ''
    this.log(e, again, `${reason}`, would)
  }

  private log(e: Entry, again: string, why: string, extra = ''): void {
    const msg = e.message_id ?? e.answers_message_id
    this.logLine(`msg=${msg} key=${e.key} kind=${e.kind} answers=${e.answers_message_id} arrived=working again=${again}${extra} why="${why}"`)
  }

  private logLine(fields: string): void {
    const line = `${new Date(this.now()).toISOString()} mid-task-redelivery ${fields}\n`
    try { this.stderr(line) } catch { /* a log that cannot print is not a reason to stop */ }
    try {
      mkdirSync(this.d.stateDir, { recursive: true, mode: 0o700 })
      appendFileSync(join(this.d.stateDir, LOG_FILE), line)
    } catch { /* same */ }
  }

  private load(): Entry[] {
    try {
      const j = JSON.parse(readFileSync(join(this.d.stateDir, STATE_FILE), 'utf8'))
      if (j?.v === 1 && Array.isArray(j.entries)) return j.entries as Entry[]
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logLine(`state unreadable, starting empty: ${err}`)
      }
    }
    return []
  }

  private save(): void {
    const pending = this.entries.filter(e => e.status === 'pending')
    const done = this.entries
      .filter(e => e.status !== 'pending')
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .slice(-TERMINAL_KEEP)
    const keep = new Set<Entry>([...pending, ...done])
    this.entries = this.entries.filter(e => keep.has(e))
    const file = join(this.d.stateDir, STATE_FILE)
    try {
      mkdirSync(this.d.stateDir, { recursive: true, mode: 0o700 })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify({ v: 1, entries: this.entries }, null, 2) + '\n', { mode: 0o600 })
      renameSync(tmp, file)
    } catch (err) {
      this.logLine(`state not saved: ${err}`)
    }
  }
}
