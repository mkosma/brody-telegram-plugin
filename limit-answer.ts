/**
 * The answer at the limit: when this bridge delivers a post of Monty's that
 * its agent owes the answer to, and the session is then refused by the shared
 * Claude usage limit, the bridge says so for the agent, once, in the same
 * topic, as a reply to his post.
 *
 * Brief: agents/Grady/design/
 * BRIEF-an-answer-while-we-are-at-the-limit-and-voice-as-words-2026-12-14,
 * part 1.
 *
 * WHY. On 2026-12-14 the fleet was at its limit from 5:49a to 9:00a. Monty
 * wrote, sent a voice message, and asked "Vera, are you there? Is anybody
 * there?" Her bridge was up and delivered both; her session could not take a
 * turn, and nothing was said for three hours.
 *
 * HOW IT TELLS. A refused turn leaves a row in the session's transcript
 * within a second or two: `isApiErrorMessage: true`, `error: "rate_limit"`,
 * and text such as `You've hit your weekly limit · resets Sep 12 at 2am
 * (America/Chicago)`. Only a row written AFTER the delivery counts: an older
 * one says nothing about a session that has since recovered. The reset time
 * is `quotaLimits.resetsAt` when the row has it, else read from the text,
 * else left out of the answer.
 *
 * WHOSE TRANSCRIPT. The session's transcripts are the `.jsonl` files of its
 * project directory, ~/.claude/projects/<its working directory, slugged>.
 * The session id is not used: it changes on /clear while the bridge lives.
 * Only files written since the delivery are read, and only their tails.
 *
 * THE WORD IT GIVES. "I'll answer it then" is a word given for the agent, so
 * the post is first written to the agent's own queue with `dispatch send`
 * (the path the tag relay already uses, signed as the agent and checked by
 * its lock). If that write fails, the answer is posted without that sentence.
 *
 * NEVER IN THE WAY. The caller does not await it; nothing here rejects.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { closeSync, openSync, readSync, readdirSync, statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { threadKey } from './group-gate.ts'
import { namesAgents, RESPONDER_AGENT } from './responder.ts'
import { fleetTime } from './settle.ts'
import type { Tee } from './post-log.ts'

/** How long after a delivery a refusal is looked for, and how often. */
export const LIMIT_WATCH_MS = 60_000
export const LIMIT_POLL_MS = 2_000
/** How much of each transcript is read: its end. */
export const TAIL_BYTES = 256 * 1024
/** How long one answer covers a topic when the refusal names no reset time. */
export const NO_RESET_QUIET_MS = 60 * 60 * 1000
/**
 * The longest one answer covers a topic. A weekly limit can last days, and a
 * post of his the next day must not meet silence.
 */
export const MOST_QUIET_MS = 4 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

export type LimitRow = {
  /** When the row was written, epoch ms. */
  at: number
  /** When the limit resets, epoch ms, when the row says. */
  resetsAt?: number
}

/** The instant a wall-clock time is in a zone. Two passes settle a daylight-saving edge. */
export function zonedEpoch(y: number, mo: number, d: number, h: number, mi: number, zone: string): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi)
  let t = wall
  for (let i = 0; i < 2; i++) t = wall - (wallIn(t, zone) - t)
  return t
}

/** The zone's wall clock at an instant, as if it were UTC. */
function wallIn(t: number, zone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(t)).map(x => [x.type, Number(x.value)]))
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const RESETS_RE = /resets (?:([A-Z][a-z]{2}) (\d{1,2}) at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm) \(([^)]+)\)/

/**
 * The reset time a refusal's text names, or undefined when it cannot be read.
 * `resets 9am (America/Chicago)` is the next 9:00a after the row;
 * `resets Sep 12 at 2am (America/Chicago)` is that day, this year or next.
 */
export function resetFromText(text: string, rowAt: number): number | undefined {
  const m = RESETS_RE.exec(text)
  if (!m) return undefined
  const [, mon, day, hh, mm, half, zone] = m
  const h = (Number(hh) % 12) + (half === 'pm' ? 12 : 0)
  const mi = Number(mm ?? 0)
  if (Number(hh) < 1 || Number(hh) > 12 || mi > 59) return undefined
  try {
    const now = new Date(wallIn(rowAt, zone))
    if (mon) {
      const mo = MONTHS.indexOf(mon) + 1
      if (mo === 0) return undefined
      const t = zonedEpoch(now.getUTCFullYear(), mo, Number(day), h, mi, zone)
      return t > rowAt ? t : zonedEpoch(now.getUTCFullYear() + 1, mo, Number(day), h, mi, zone)
    }
    const t = zonedEpoch(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate(), h, mi, zone)
    return t > rowAt ? t : zonedEpoch(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate() + 1, h, mi, zone)
  } catch {
    // A zone Intl does not know.
    return undefined
  }
}

/**
 * The usage-limit refusals in a transcript's tail. A row counts when it is an
 * API error row of kind rate_limit that says the limit is hit: by its
 * quotaLimits, or by its text. Any other 429 is no usage limit. A line that
 * is not JSON (the tail's cut first line) is passed over.
 */
export function limitRows(tail: string): LimitRow[] {
  const rows: LimitRow[] = []
  for (const line of tail.split('\n')) {
    if (!line.includes('"rate_limit"')) continue
    let r: Record<string, unknown>
    try { r = JSON.parse(line) } catch { continue }
    if (r.type !== 'assistant' || r.isApiErrorMessage !== true || r.error !== 'rate_limit') continue
    const at = Date.parse(String(r.timestamp))
    if (!Number.isFinite(at)) continue
    const quota = r.quotaLimits as { status?: unknown; resetsAt?: unknown } | undefined
    const content = (r.message as { content?: Array<{ text?: unknown }> } | undefined)?.content
    const text = Array.isArray(content) ? content.map(c => (typeof c?.text === 'string' ? c.text : '')).join(' ') : ''
    if (quota?.status !== 'rejected' && !/hit your .*limit/i.test(text)) continue
    // quotaLimits before the text.
    const resetsAt = typeof quota?.resetsAt === 'number' && quota.resetsAt > 0 ? quota.resetsAt * 1000 : resetFromText(text, at)
    rows.push({ at, ...(resetsAt !== undefined ? { resetsAt } : {}) })
  }
  return rows
}

/**
 * When the limit resets, in his time and form: `9:00a` the same day,
 * `Saturday at 9:00a` on another, `Saturday 12/26 at 9:00a` a week or more
 * out. undefined when no reset is known or it is not ahead of now.
 */
export function untilPhrase(resetsAt: number | undefined, now: number, zone: string): string | undefined {
  if (resetsAt === undefined || resetsAt <= now) return undefined
  const time = fleetTime(new Date(resetsAt).toISOString(), zone)
  let days: number, reset: Date
  try {
    reset = new Date(wallIn(resetsAt, zone))
    const today = new Date(wallIn(now, zone))
    days = Math.round((Date.UTC(reset.getUTCFullYear(), reset.getUTCMonth(), reset.getUTCDate()) - Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) / DAY_MS)
  } catch {
    return undefined
  }
  if (days === 0) return time
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][reset.getUTCDay()]
  if (days < 7) return `${weekday} at ${time}`
  return `${weekday} ${reset.getUTCMonth() + 1}/${reset.getUTCDate()} at ${time}`
}

/** What the bridge says. `promised`: the post is in the agent's queue, so the word can be given. */
export function limitMessage(until: string | undefined, promised: boolean): string {
  const first = until
    ? `I can't answer until ${until}: we've used up our shared Claude limit.`
    : `I can't answer until our shared Claude limit resets.`
  return promised ? `${first} I have your message and I'll answer it then.` : first
}

/** The session's transcript directory: ~/.claude/projects/<its working directory, slugged>. */
export function transcriptDir(env: Record<string, string | undefined> = process.env, cwd: string = process.cwd(), home: string = homedir()): string {
  return join(home, '.claude', 'projects', (env.CLAUDE_PROJECT_DIR || cwd).replace(/[^A-Za-z0-9]/g, '-'))
}

/** The tail of each transcript in `dir` written at or after `since`. A file that cannot be read is passed over. */
export function readTails(dir: string, since: number, maxBytes: number = TAIL_BYTES): string[] {
  const tails: string[] = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.jsonl')) continue
    try {
      const file = join(dir, name)
      const st = statSync(file)
      if (st.mtimeMs < since) continue
      const len = Math.min(st.size, maxBytes)
      const buf = Buffer.alloc(len)
      const fd = openSync(file, 'r')
      try { readSync(fd, buf, 0, len, st.size - len) } finally { closeSync(fd) }
      tails.push(buf.toString('utf8'))
    } catch {}
  }
  return tails
}

const topicKey = (chat_id: string | number, thread: number | undefined) => `${chat_id}:${threadKey(thread)}`

/** One answer per topic until its reset time, or MOST_QUIET_MS if that is sooner. In memory: a restart forgets it. */
export class LimitAnswers {
  private until = new Map<string, number>()

  /** True, and the topic is covered until `until`, unless an earlier answer still covers it. */
  take(chat_id: string, thread: number | undefined, until: number, now: number): boolean {
    const k = topicKey(chat_id, thread)
    if ((this.until.get(k) ?? 0) > now) return false
    this.until.set(k, until)
    return true
  }

  /** The answer did not go out, so his next post in the topic gets one. */
  release(chat_id: string, thread: number | undefined): void {
    this.until.delete(topicKey(chat_id, thread))
  }
}

/** When this bot last posted in each topic, from its own out lines. */
export class TopicOuts {
  private last = new Map<string, number>()
  constructor(private now: () => number = Date.now) {}

  /** The same tee, noting the time of every out line handed to it. */
  wrap(tee: Tee): Tee {
    return entry => {
      if (entry.dir === 'out' && entry.chat_id != null) {
        this.last.set(topicKey(String(entry.chat_id), typeof entry.thread_id === 'number' ? entry.thread_id : undefined), this.now())
      }
      tee(entry)
    }
  }

  since(chat_id: string, thread: number | undefined, at: number): boolean {
    return (this.last.get(topicKey(chat_id, thread)) ?? -Infinity) >= at
  }
}

/**
 * Does this agent owe the answer? It is named by the responder stamp; and
 * for his @everyone, where all seven would say the same thing, one does:
 * Vera, who answers an untagged post under response rule 2.
 */
export function owesAnswer(responder: string | undefined, agent: string): boolean {
  if (!responder) return false
  if (responder === 'everyone') return agent === RESPONDER_AGENT
  return namesAgents(responder).includes(agent)
}

export type LimitPost = {
  chat_id: string
  thread_id?: number
  message_id: number
  /** When he posted it, ISO. */
  ts: string
  /** The responder stamp of this post (responder.ts), when there is one. */
  responder: string | undefined
}

export type LimitDeps = {
  agent: string
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** The tails of this session's transcripts written since `since`. */
  tails: (since: number) => string[]
  /** Has this bot posted in the topic at or after `at`? */
  agentPosted: (chat_id: string, thread: number | undefined, at: number) => boolean
  said: LimitAnswers
  zone: () => Promise<string>
  /** Write the post to the agent's own queue. rc 0 is written. */
  queue: (subject: string, body: string) => Promise<{ rc: number; stderr: string }>
  /** Post into the topic, as a reply to his message, and log it. */
  post: (chat_id: string, text: string, thread_id: number | undefined, reply_to: number) => Promise<void>
  stderr?: (line: string) => void
}

export type LimitOutcome = 'not-owed' | 'answered' | 'no-limit' | 'already-said' | 'said' | 'failed'

/**
 * Watch for a refusal after one delivered post of Monty's, and answer for the
 * agent if one comes. Resolves with what it did; never rejects.
 */
export async function answerAtLimit(deps: LimitDeps, post: LimitPost): Promise<LimitOutcome> {
  const stderr = deps.stderr ?? ((l: string) => { process.stderr.write(l) })
  try {
    if (!owesAnswer(post.responder, deps.agent)) return 'not-owed'
    const delivered = deps.now()
    let row: LimitRow | undefined
    for (;;) {
      if (deps.agentPosted(post.chat_id, post.thread_id, delivered)) return 'answered'
      // Only a row written after the delivery: an older one proves nothing.
      row = deps.tails(delivered).flatMap(limitRows).filter(r => r.at >= delivered).sort((a, b) => b.at - a.at)[0]
      if (row || deps.now() - delivered >= LIMIT_WATCH_MS) break
      await deps.sleep(LIMIT_POLL_MS)
    }
    if (!row) return 'no-limit'

    const now = deps.now()
    const until = untilPhrase(row.resetsAt, now, await deps.zone())
    const quietUntil = until !== undefined ? Math.min(row.resetsAt!, now + MOST_QUIET_MS) : now + NO_RESET_QUIET_MS

    // The word "I'll answer it then" is given only for a post that is in the agent's queue.
    const where = `${post.chat_id}/${post.thread_id ?? 'General'}`
    const queued = await deps.queue(
      `Answer Monty's post ${post.message_id} in ${where}: it came while we were at the Claude limit`,
      [
        `Monty posted while this session was refused by the shared Claude usage limit. Your bridge told him${until ? ` you can't answer until ${until}` : ' you can\'t answer until the limit resets'}, and that you have his message and will answer it then.`,
        '',
        `- chat_id: ${post.chat_id}`,
        `- thread_id: ${post.thread_id ?? '(General, none)'}`,
        `- message_id: ${post.message_id}`,
        `- posted: ${post.ts}`,
        '',
        'Answer it in that thread, as a reply to that message.',
        '',
      ].join('\n'),
    ).catch(e => ({ rc: 127, stderr: String(e) }))
    if (queued.rc !== 0) stderr(`telegram channel: limit answer: post ${post.message_id} not written to ${deps.agent}'s queue (exit ${queued.rc}): ${queued.stderr.trim().split('\n').pop() ?? ''}\n`)

    if (!deps.said.take(post.chat_id, post.thread_id, quietUntil, now)) return 'already-said'
    try {
      await deps.post(post.chat_id, limitMessage(until, queued.rc === 0), post.thread_id, post.message_id)
    } catch (e) {
      deps.said.release(post.chat_id, post.thread_id)
      throw e
    }
    return 'said'
  } catch (e) {
    stderr(`telegram channel: limit answer failed (delivery unaffected): ${e}\n`)
    return 'failed'
  }
}
