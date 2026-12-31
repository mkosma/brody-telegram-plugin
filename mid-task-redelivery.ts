/**
 * Monty's answer that landed mid-task arrives again, once, when the session is free.
 *
 * BRIEF-a-mid-task-yes-arrives-again-2026-12-14, under DESIGN-a-yes-that-lands-mid-task-2026-12-12.
 *
 * WHY. A message put into the middle of a turn reaches the model with the
 * client's note that it is not from the user, so his yes to a question an
 * agent asked can be read as less than his word. With the switch on, that
 * answer is handed over once more when the session next goes idle, labeled as
 * a second copy. The note stays as it is. SWITCHED OFF: turning it on is his.
 *
 * WHICH MESSAGES. His tap on a button this bot posted, and his typed reply to
 * a post of this bot's that asked him something, by the bridge's own test of
 * that (question-line.ts). Never anyone else's message, a peer bot's, an
 * ordinary post, a reaction, or a permission answer.
 *
 * HOW IT KNOWS. The bridge cannot see a turn. hooks/turn-state.sh writes, per
 * `claude` process, whether it is in a turn and which messages were put into
 * the middle of one (`mid`). The bridge acts on `mid` and never on "busy", so
 * a "busy" left behind by a killed session or an ended turn redelivers
 * nothing. With no file, or no `claude` above it, it does nothing and says so.
 *
 * AT MOST ONCE. An entry is saved as delivered before the copy is sent, and if
 * that cannot be saved the copy is not sent, so no restart sends a second one.
 *
 * ONE COPY FOR EACH IDLE. A copy opens a turn, so a second one sent with it
 * could land in the middle of that turn, which is what this exists to undo.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { asks, withoutLine } from './question-line.ts'

/** In the bot's state dir: {"enabled": true} turns it on. Missing, unreadable, or anything else is off. */
export const SWITCH_FILE = 'mid-task-redelivery.json'
export const STATE_FILE = 'mid-task-redelivery-state.json'
export const LOG_FILE = 'mid-task-redelivery.log'
export const TURN_DIR = join(homedir(), '.claude', 'channels', 'turn-state')
export const POLL_MS = 2_000
/** An answer still waiting for its session after this is given up: `5:09p` must name one moment. */
export const WAIT_MAX_MS = 12 * 60 * 60 * 1000
/** Settled entries kept, so an update Telegram sends twice is known. */
export const SETTLED_KEEP = 200

/** What the hook wrote, and when. */
export type Turn = { state: 'busy' | 'idle'; mid: string[]; at: number }
export type ChannelEvent = { content: string; meta: Record<string, string> }
export type Answer = {
  /** `tap:<callback query id>` or `reply:<chat id>:<message id>`. */
  key: string
  chat_id: string
  /** His own message; a tap has none. */
  message_id?: string
  /** The post of this bot's that he answered. */
  answers: string
  event: ChannelEvent
}
type Entry = Answer & { session: number; came: number; mid?: true; answered?: true; settled?: number; delivered?: true }

export type Deps = {
  stateDir: string
  /** The `claude` this bridge serves (channel-role.ts). */
  session: number | undefined
  deliver: (event: ChannelEvent) => Promise<unknown>
  turnDir?: string
  now?: () => number
  stderr?: (line: string) => void
}

/** `5:09p`: how a time is written to an agent and to Monty, in this machine's zone. */
export function localClock(ms: number): string {
  const d = new Date(ms)
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}${d.getHours() < 12 ? 'a' : 'p'}`
}

export function switchedOn(stateDir: string): boolean {
  try { return JSON.parse(readFileSync(join(stateDir, SWITCH_FILE), 'utf8'))?.enabled === true } catch { return false }
}

export function readTurn(dir: string, session: number): Turn | undefined {
  try {
    const file = join(dir, `${session}.json`)
    const at = statSync(file).mtimeMs
    const t = JSON.parse(readFileSync(file, 'utf8'))
    if ((t?.state !== 'busy' && t?.state !== 'idle') || !Array.isArray(t.mid)) return undefined
    return { state: t.state, mid: t.mid, at }
  } catch { return undefined }
}

type From = { id: number; is_bot?: boolean }
type Entity = { type: string; offset: number; length: number }
type Post = { message_id: number; from?: From; text?: string; caption?: string; entities?: Entity[]; caption_entities?: Entity[]; reply_markup?: unknown }

/**
 * Did this post ask him something? The bridge's own test of a reply before it
 * goes out (question-line.ts), on the post as Telegram hands it back: code and
 * quotes are entities there and not marks, so they are blanked first. A post
 * that ends with the line that test adds has said that it asks.
 */
export function asked(post: Post, chat_id: string, agent: string, roster: string[]): boolean {
  const text = post.text ?? post.caption ?? ''
  const own = withoutLine(text)
  if (own !== text) return true
  let read = text
  for (const e of post.entities ?? post.caption_entities ?? []) {
    if (!['code', 'pre', 'blockquote', 'expandable_blockquote'].includes(e.type)) continue
    read = read.slice(0, e.offset) + ' '.repeat(e.length) + read.slice(e.offset + e.length)
  }
  return asks({ chat_id, text: read, md: false, reply_markup: post.reply_markup }, agent, roster)
}

type Who = { botId: number; allowFrom: string[] }

/** His typed reply to a post of this bot's that asked him something. */
export function replyAnswer(
  msg: { message_id: number; from?: From; text?: string; reply_to_message?: Post } | undefined,
  p: Who & { chat_id: string; agent: string; roster: string[]; event: ChannelEvent },
): Answer | undefined {
  const post = msg?.reply_to_message
  // `text`: a photo, a file, or a voice message is not typed.
  if (!msg?.from || msg.from.is_bot || !p.allowFrom.includes(String(msg.from.id)) || msg.text === undefined) return undefined
  if (!post || post.from?.id !== p.botId || !asked(post, p.chat_id, p.agent, p.roster)) return undefined
  return { key: `reply:${p.chat_id}:${msg.message_id}`, chat_id: p.chat_id, message_id: String(msg.message_id), answers: String(post.message_id), event: p.event }
}

/** His tap on a button this bot posted. */
export function tapAnswer(
  tap: { id: string; from: From; message?: { message_id: number; from?: From } },
  p: Who & { chat_id: string; event: ChannelEvent },
): Answer | undefined {
  if (tap.from.is_bot || !p.allowFrom.includes(String(tap.from.id)) || !tap.message || tap.message.from?.id !== p.botId) return undefined
  return { key: `tap:${tap.id}`, chat_id: p.chat_id, answers: String(tap.message.message_id), event: p.event }
}

export function secondCopy(a: Answer & { came: number }): ChannelEvent {
  const came = localClock(a.came)
  return {
    content: `You were working when this came at ${came}. If you have already acted on it, do nothing.\n\n${a.event.content}`,
    meta: { ...a.event.meta, second_copy: 'true', first_came: came, answers_message_id: a.answers },
  }
}

export class MidTaskRedelivery {
  private entries: Entry[]
  private readonly now: () => number
  private readonly turnDir: string

  constructor(private readonly d: Deps) {
    this.now = d.now ?? Date.now
    this.turnDir = d.turnDir ?? TURN_DIR
    this.entries = this.load()
  }

  /** An answer of his is about to go to the session. Never throws. */
  came(a: Answer): void {
    try {
      if (this.entries.some(e => e.key === a.key)) return
      if (this.d.session === undefined) return this.log(a, 'unknown', 'no', 'cannot tell: no claude session found above this bridge')
      if (!readTurn(this.turnDir, this.d.session)) return this.log(a, 'unknown', 'no', 'cannot tell: the session has no turn record')
      this.entries.push({ ...a, session: this.d.session, came: this.now() })
      this.save()
    } catch (err) { this.say(`could not be kept: ${err}`) }
  }

  /**
   * The agent sent a reply, or edited a post, and Telegram took it. `began` is
   * when it called the tool: one begun before the answer came does not deal with it.
   */
  sent(p: { chat_id: string; reply_to?: string; edited?: string; began: number }): void {
    let changed = false
    for (const e of this.entries) {
      if (e.settled !== undefined || e.answered || e.chat_id !== p.chat_id || p.began < e.came) continue
      if (p.edited === e.answers || (p.reply_to !== undefined && (p.reply_to === e.message_id || p.reply_to === e.answers))) {
        e.answered = true
        changed = true
      }
    }
    if (changed) this.save()
  }

  /** On a timer: settles what the session's turn record now decides, and sends at most one copy. */
  poll(): void {
    const waiting = this.entries.filter(e => e.settled === undefined)
    if (waiting.length === 0) return
    const turn = this.d.session === undefined ? undefined : readTurn(this.turnDir, this.d.session)
    // A copy sent since the session went idle has opened, or is opening, a turn.
    let free = turn?.state === 'idle' && !this.entries.some(e => e.delivered && e.settled! >= turn.at)
    for (const e of waiting) {
      const mine = e.session === this.d.session
      if (mine && !e.mid && turn?.mid.includes(`${e.event.meta.message_id}|${e.event.meta.ts}`)) {
        e.mid = true
        this.save()
      }
      const arrived = e.mid ? 'working' : 'unknown'
      if (!mine) this.settle(e, arrived, 'no', 'its session ended first')
      else if (this.now() - e.came > WAIT_MAX_MS) this.settle(e, arrived, 'no', 'the session was not seen to go idle in 12 hours')
      else if (turn?.state !== 'idle' || turn.at <= e.came) continue
      else if (!e.mid) this.settle(e, 'idle', 'no', 'it opened a turn of its own')
      else if (e.answered) this.settle(e, 'working', 'no', 'the agent has answered it')
      else if (!switchedOn(this.d.stateDir)) this.settle(e, 'working', 'no', 'the switch is off; it would have been')
      else if (free) {
        free = false
        e.delivered = true
        if (!this.settle(e, 'working', 'yes', 'the session went idle')) continue
        this.d.deliver(secondCopy(e)).catch(err => this.say(`the second copy of ${e.key} failed: ${err}`))
      }
    }
  }

  /** Settles one for good and writes its line. False when that could not be saved: then nothing may be sent. */
  private settle(e: Entry, arrived: string, again: 'yes' | 'no', why: string): boolean {
    e.settled = this.now()
    const saved = this.save()
    this.log(e, arrived, saved ? again : 'no', saved ? why : 'its record could not be saved')
    return saved
  }

  private log(a: Answer, arrived: string, again: string, why: string): void {
    const line = `${new Date(this.now()).toISOString()} message=${a.message_id ?? a.answers} ${a.message_id ? 'reply' : 'tap'} answers=${a.answers} arrived=${arrived} again=${again} why="${why}"\n`
    try { appendFileSync(join(this.d.stateDir, LOG_FILE), line, { mode: 0o600 }) } catch (err) { this.say(`log not written: ${err}`) }
  }

  private say(what: string): void {
    (this.d.stderr ?? (s => { process.stderr.write(s) }))(`telegram channel: mid-task redelivery: ${what}\n`)
  }

  private load(): Entry[] {
    try {
      const read = JSON.parse(readFileSync(join(this.d.stateDir, STATE_FILE), 'utf8'))
      if (!Array.isArray(read)) throw new Error('not a list')
      return read
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.say(`record unreadable, starting empty: ${err}`)
      return []
    }
  }

  private save(): boolean {
    const settled = this.entries.filter(e => e.settled !== undefined)
    const drop = new Set(settled.slice(0, Math.max(0, settled.length - SETTLED_KEEP)))
    this.entries = this.entries.filter(e => !drop.has(e))
    const file = join(this.d.stateDir, STATE_FILE)
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(this.entries) + '\n', { mode: 0o600 })
      renameSync(`${file}.tmp`, file)
      return true
    } catch (err) {
      this.say(`record not saved: ${err}`)
      return false
    }
  }
}
