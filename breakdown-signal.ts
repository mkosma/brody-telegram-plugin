/**
 * The breakdown signal, in the bridge (part 2 of agents/Taiichi/design/
 * SPEC-breakdown-signal-2026-12-10.md, as ruled in
 * agents/Grady/design/BRIEF-breakdown-signal-in-the-bridge-2026-12-10.md).
 *
 * WHY. Monty's word "there is nowhere that this word lives when it is time for
 * an agent to keep this word". When his post marks a breakdown (a swear word or
 * a correction), the bridge of the agent he was answering adds the protocol to
 * that agent's inbound event, with the row id of the agent's own word. The
 * agent decides. Nothing is refused.
 *
 * TARGET, WITHOUT A CROSS-HOST READ.
 *   (a) his post replies to a message of this bot: this bridge is the target;
 *   (b) else, the most recent post in the topic before his, read from every
 *       bridge log in TEE_DIR on this host, is this bot's own, and is at most 12
 *       hours old: this bridge is the target. Each log is read from its last
 *       megabyte (BRIEF-breakdown-signal-hears-exclamation-marks-2026-12-12, item 4).
 * Only a delivered post is annotated. A dropped post is logged with
 * delivered:false and annotates nothing (the brief's ruling 4).
 *
 * THE SIGNAL WORDS are copied from agents/Taiichi/design/measure/
 * corrections-and-admissions.py (agents e72022b1), CORRECT and SWEAR. They are
 * copied, not imported: the measure script lives in another repo. ALL CAPS is
 * not a signal (the brief's ruling 2).
 *
 * THE LOG. One JSON line per signal post this bridge sees in a group, in
 * breakdown-signals.ndjson beside the post log. `target` says whether this bridge
 * is the target; a non-target bridge writes its line too, so the 12-18 reading
 * can see which bridges heard the post.
 */

import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync } from 'fs'
import { join } from 'path'
import { isGroupChatType, TEE_DIR } from './post-log.ts'
import type { OutputRunner } from './invite-excuse.ts'

/**
 * Copied from corrections-and-admissions.py, CORRECT (agents e72022b1), plus three
 * of Monty's own corrections the copy missed (BRIEF-breakdown-signal-hears-exclamation-marks-2026-12-12,
 * second build, item 5): "not what I meant" and "not what I wanted"; "not ok" and
 * "not okay"; and "incomplete" within four words after "your" or "feel". Two more
 * come from two of his posts that set off nothing on 2026-12-24
 * (BRIEF-breakdown-signal-hears-stop-giving-me-2026-12-24): "stop" and an "-ing"
 * word at the start of a sentence, "please" allowed before it, except "stop
 * playing" and "stop everything" (or something, or anything); and "you think I am" (or "I'm") "an idiot", "a moron", "stupid", or "dumb".
 */
export const CORRECT_RE = /\b(that'?s|this is|you'?re|it'?s) (wrong|not (right|true|so|correct))\b|\bnot true\b|\bincorrect\b|\byou said\b|\bwhy did(n'?t)? you\b|\bages ago\b|\b(already|i) told you\b|\bhallucinat\w*|\bnot what i (asked|said|meant|wanted)\b|\bstop\b.{0,20}\b(doing|saying)\b|\bi did not (ask|say)\b|\bnot ok(ay)?\b|\b(your|feel)\b(?:\W+\w+){0,3}?\W+incomplete\b|(?<=(?:^|[.!?\n])\s*(?:please\s+)?)\bstop\s+(?!(?:playing|everything|something|anything)\b)\w+ing\b|\byou think i(?: am|'m) (?:an idiot|a moron|stupid|dumb)\b/i

/**
 * Copied from corrections-and-admissions.py, SWEAR (agents e72022b1), plus three
 * of Monty's own swears that the copy missed: "bullshit" (no word start before
 * "shit"), "ffs" and "crap" (with "crappy"), whole words only
 * (BRIEF-breakdown-signal-hears-exclamation-marks-2026-12-12, item 3).
 */
export const SWEAR_RE = /\bf+u+c+k\w*|\bshit\w*|\bwtf\b|\bdamn\w*|\bgoddam\w*|\bbullshit\b|\bffs\b|\bcrap(?:py)?\b/i

/**
 * Two or more exclamation marks in a row. Not a breakdown by itself: he uses it
 * when he is delighted as well as when he is angry or urgent, so the agent reads
 * which (BRIEF-breakdown-signal-hears-exclamation-marks-2026-12-12, item 2).
 */
export const EMPHASIS_RE = /!{2,}/

/** Quoted text is not Monty speaking to the agent: a phrase inside quotes is no signal. */
const QUOTED_RE = /"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/g

/** The whole wait for the row read. Past it the post goes out with the line "could not be read". */
export const ROW_READ_MS = 2_000

/**
 * The code name the agent's word links to: an open intention of the agent's
 * whose held_by names this (promise-store amend --field held_by). A link, not a
 * wording: each agent words its own word, so no text match can find it
 * (BRIEF-breakdown-signal-finds-the-word-2026-12-12, finding 1).
 */
export const WORD_LINK = 'breakdown-signal'

/** Does a held_by value name the signal? Tokens, so 'breakdown-signal-old' does not. */
export function linksSignal(heldBy: unknown): boolean {
  return typeof heldBy === 'string' && heldBy.split(/[,\s]+/).includes(WORD_LINK)
}

/** One line of this bridge's post log, as far as this module reads it. */
export type TeeLine = {
  dir?: string
  chat_id?: string
  thread_id?: number | null
  message_id?: number | null
  /** The sender's Telegram id, on an inbound line. */
  from_id?: string | null
  /** The sender's username, on an inbound line: MK_<Agent>Bot for a fleet bot. */
  from_user?: string | null
  /** Whether the sender is a bot, on an inbound line. */
  from_is_bot?: boolean
  text?: string
  edit?: boolean
  /** When the line was written, ISO 8601. */
  ts?: string
}

/** One bridge's post log, as read on this host: the bot's username and its lines. */
export type TeeFile = { bot: string; lines: TeeLine[] }

/** Every bridge log in TEE_DIR: the ones read, and the names of the ones that could not be. */
export type TeeSet = { files: TeeFile[]; unread: string[] }

export type BreakdownInput = {
  chat_id: string
  chat_type: string | undefined
  thread_id: number | undefined
  message_id: number | undefined
  text: string
  /** The sender is on the bridge's allowFrom and is not a bot: Monty. */
  monty: boolean
  /** The message he replied to, when he replied. */
  reply_to_id?: number
  /** The author of that message, by username. */
  reply_to_from?: string
  /** The gate delivers this post to this bridge. */
  delivered: boolean
  /**
   * The responder of this post (responder.ts), as the bridge works it out, or
   * undefined when it cannot. Waited for with a bound, and only when rule (c)
   * could apply.
   */
  responder?: Promise<string | undefined>
}

export type BreakdownDeps = {
  /**
   * Called after each signal line is written for a Monty post in a group, by any
   * rule and delivered or not. Werner's bridge only (breakdown-kick.ts).
   */
  onSignal?: () => void
  /** This bot's username, read at each post ('' until polling has learned it). */
  bot: () => string
  /** The agent this bridge serves ('<Agent>' when unknown). */
  agent: string
  /** Every bridge log on this host, read at each signal post. */
  readTees: () => TeeSet
  /** The clock, in ms: when Monty's post arrived (Date.now in production). */
  now?: () => number
  /** Is this Telegram user id Monty's (on the bridge's allowFrom)? */
  isMonty: (fromId: string) => boolean
  /** promise-store's runner: spawnOutput in production. */
  run: OutputRunner
  /** One line for breakdown-signals.ndjson. */
  log: (entry: Record<string, unknown>) => void
  stderr?: (line: string) => void
}

/** What the bridge adds to the inbound event: the three attributes of the spec. */
export type BreakdownMark = {
  breakdown_signal: string
  breakdown_of: string
  breakdown_line: string
}

/** The longest the bridge waits for the responder of a post before it says there is none. */
export const RESPONDER_WAIT_MS = 2_000

/** Telegram bot usernames end in "bot", so a reply to one of those is a reply to a bot. */
const BOT_NAME_RE = /bot$/i

/** The agent a bot username names: MK_PageBot is Page. A name without that shape is the name itself. */
export function agentOfBot(username: string): string {
  const m = /^MK_(.+)Bot$/i.exec(username)
  return m ? m[1]! : username
}

/** The responder once it is known, or undefined when it is not known within RESPONDER_WAIT_MS. */
async function responderWithin(responder: Promise<string | undefined> | undefined): Promise<string | undefined> {
  if (!responder) return undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const bound = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), RESPONDER_WAIT_MS) })
  try {
    return await Promise.race([responder.catch(() => undefined), bound])
  } finally {
    clearTimeout(timer)
  }
}

export type RowRead =
  | { status: 'found'; id: string }
  | { status: 'none' }
  | { status: 'timeout' }
  /** Why the read failed, in one line of at most 200 characters: it goes in the log as row_detail. */
  | { status: 'unread'; detail: string }

/** Quotes and apostrophes as Telegram's keyboards type them: curly forms read as straight. */
function straight(s: string): string {
  return s.replace(/[’‘]/g, "'")
}

/** Lowercased, punctuation as spaces, one space between words, padded so a substring test matches whole words. */
function words(s: string): string {
  return ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
}

/** A token whose first letter is a capital, after any leading punctuation. */
function isCap(token: string | undefined): boolean {
  return token !== undefined && /^[^A-Za-z]*[A-Z]/.test(token)
}

/**
 * Is this match part of a song title the agent's own last post named? The
 * run is the match and its neighbors that are capitalized; it is a title when
 * it has two or more words and the agent's last post contains it.
 */
function isTitle(body: string, index: number, matched: string, lastPost: string | undefined): boolean {
  if (!lastPost) return false
  const toks = body.split(/\s+/)
  const start = body.slice(0, index).split(/\s+/).length - 1
  const end = body.slice(0, index + matched.length).split(/\s+/).length - 1
  if (!isCap(toks[start])) return false
  let a = start
  while (a > 0 && isCap(toks[a - 1])) a--
  let b = end
  while (b < toks.length - 1 && isCap(toks[b + 1])) b++
  if (b - a + 1 < 2) return false
  return words(lastPost).includes(words(toks.slice(a, b + 1).join(' ')))
}

/** Does the text carry a signal, outside quotes and outside a title the agent's last post named? */
function hits(re: RegExp, body: string, lastPost: string | undefined): boolean {
  for (const m of body.matchAll(new RegExp(re.source, re.flags + 'g'))) {
    if (!isTitle(body, m.index ?? 0, m[0], lastPost)) return true
  }
  return false
}

/**
 * The signal categories in Monty's text: "correction", "swear", "emphasis", or
 * any of them. The agent's last post, when given, is where a song title is
 * looked for.
 */
export function signalsIn(text: string, lastPost?: string): string[] {
  const body = straight(text).replace(QUOTED_RE, ' ')
  const out: string[] = []
  if (hits(CORRECT_RE, body, lastPost)) out.push('correction')
  if (hits(SWEAR_RE, body, lastPost)) out.push('swear')
  if (hits(EMPHASIS_RE, body, lastPost)) out.push('emphasis')
  return out
}

/** An inbound line from Monty. Outbound lines are this bot's own posts, never his. */
function isMontyLine(deps: BreakdownDeps, e: TeeLine): boolean {
  return e.dir === 'in' && e.from_id != null && deps.isMonty(e.from_id)
}

/** A fleet bot's username: MK_<Agent>Bot. */
const FLEET_USER_RE = /^MK_.+Bot$/i

/**
 * The fleet bot that wrote a line, or null for anyone else. A line this bridge
 * wrote (out) is its own file's bot. A line it received (in) is by the bot named
 * in from_user, when from_is_bot says a bot sent it. A bridge on a host sees
 * another bot's post only as a received line when that bot's own log is on
 * another host (BRIEF-breakdown-signal-hears-exclamation-marks-2026-12-12, fourth build, item 1).
 */
export function fleetBotOf(file: string, e: TeeLine): string | null {
  if (e.dir === 'out') return file
  if (e.dir === 'in' && e.from_is_bot === true && typeof e.from_user === 'string' && FLEET_USER_RE.test(e.from_user)) return e.from_user
  return null
}

/** The posts in this chat and topic before Monty's, oldest first. Edits are not posts. */
export function priorPosts(tee: TeeLine[], chat_id: string, thread_id: number | null, message_id: number): TeeLine[] {
  return tee
    .filter(e => e && !e.edit && e.chat_id === chat_id && (e.thread_id ?? null) === thread_id
      && typeof e.message_id === 'number' && e.message_id < message_id)
    .sort((a, b) => (a.message_id ?? 0) - (b.message_id ?? 0))
}

/**
 * The most the row read keeps of `promise-store mine --json`. The list is every
 * row the agent is party to: 58 KB for Brody and 50 KB for Vera today, and the
 * runner's default bound is 16 KB, which cut it (brief finding 3).
 */
export const ROW_LIST_MAX_CHARS = 4_000_000

/** One of the agent's own rows as `promise-store mine --json` writes it, as far as this module reads it. */
export type MineRow = { id?: string; type?: string; principal?: string; given_at?: string; held_by?: string | null }

/**
 * Read the agent's own open word from promise-store, bounded at ROW_READ_MS.
 * The word is the open intention the agent is the principal of (`mine` also
 * lists the rows given to it, which are not its word) whose held_by links the
 * signal. If several match, the newest by given_at. A timeout is 'timeout'. Any
 * other failure to read (a thrown runner, a nonzero exit, output that is not a
 * list) is 'unread'. Neither says the agent has no word. Only a successful read
 * with no linked row is 'none'.
 */
export async function readBreakdownRow(agent: string, run: OutputRunner): Promise<RowRead> {
  if (!agent || agent === '<Agent>') return unread('no agent name')
  let r: Awaited<ReturnType<OutputRunner>>
  try {
    r = await run(['promise-store', 'mine', agent, '--json'], ROW_READ_MS, ROW_LIST_MAX_CHARS)
  } catch (err) {
    return unread(`threw: ${err}`)
  }
  if (r.rc === 124) return { status: 'timeout' }
  if (r.rc !== 0) return unread(`rc ${r.rc}${firstLine(r.stderr) ? `: ${firstLine(r.stderr)}` : ''}`)
  // A cut list is never read as the whole of it, even where a prefix would parse.
  if (r.truncated) return unread('truncated')
  let rows: unknown
  try { rows = JSON.parse(r.stdout) } catch { return unread('not a list') }
  if (!Array.isArray(rows)) return unread('not a list')
  const matches = (rows as MineRow[])
    .filter(x => x?.type === 'intention' && x.principal === agent && linksSignal(x.held_by) && x.id)
    .sort((a, b) => String(b.given_at ?? '').localeCompare(String(a.given_at ?? '')))
  const row = matches[0]
  return row?.id ? { status: 'found', id: String(row.id) } : { status: 'none' }
}

function unread(detail: string): RowRead {
  return { status: 'unread', detail: detail.slice(0, 200) }
}

/** The first non-empty line of a runner's stderr, trimmed. */
function firstLine(text: string): string {
  return text.split('\n').map(l => l.trim()).find(l => l.length > 0) ?? ''
}

/**
 * The row sentence, shared by both lines. A "none" says only what was read: no
 * open intention is linked, and how to link one (the brief's item 2).
 */
function rowSentence(row: RowRead, agent: string): string {
  if (row.status === 'found') return `Your word on this is row ${row.id}.`
  if (row.status === 'timeout' || row.status === 'unread') return 'Your word on this could not be read.'
  return 'No open intention of yours is linked to this signal; if you gave this word, link it: '
    + `promise-store amend --id ROW --field held_by --value ${WORD_LINK} --why WHY --authored-by ${agent}.`
}

/**
 * The line the agent sees, as the spec words it. With `emphasis` alone (the
 * brief's item 2) he may be delighted, so the line asks the agent to read him
 * and says a breakdown only if he is angry at its last post. Otherwise the line
 * declares the breakdown: a swear or a correction is one.
 */
export function breakdownLine(row: RowRead, agent: string, emphasisOnly = false, latestBy?: string): string {
  // Rule (c): the post is in this topic, which is this agent's to answer, and the breakdown may be in another agent's post.
  const about = latestBy !== undefined ? `, which is yours to answer. The latest post before his was ${latestBy}'s.` : undefined
  if (emphasisOnly) {
    if (about !== undefined) {
      return `Monty used repeated exclamation marks in this topic${about} Read whether he is angry, urgent, or pleased. `
        + `If he is angry at that latest post, declare the breakdown and restore. ${rowSentence(row, agent)} `
        + 'If he is not, answer him as you would have, and do not mention breakdowns.'
    }
    return 'Monty used repeated exclamation marks. Read whether he is angry, urgent, or pleased. '
      + `If he is angry at something in your last post here, declare the breakdown and restore. ${rowSentence(row, agent)} `
      + 'If he is not, answer him as you would have, and do not mention breakdowns.'
  }
  const head = about !== undefined
    ? `Monty's post may mark a breakdown in this topic${about}`
    : "Monty's post may mark a breakdown in your last post here."
  const tail = 'Declare it and restore, or say plainly why this one is not a breakdown.'
  return `${head} ${rowSentence(row, agent)} ${tail}`
}

/**
 * The breakdown signal for one inbound post. Resolves to the mark to add to
 * the inbound event, or undefined. Never rejects: a failure costs one stderr
 * line and the post goes out unmarked.
 */
export async function breakdownSignal(deps: BreakdownDeps, p: BreakdownInput): Promise<BreakdownMark | undefined> {
  try {
    return await decide(deps, p)
  } catch (err) {
    const stderr = deps.stderr ?? (s => process.stderr.write(s))
    stderr(`telegram channel: breakdown signal failed (post unmarked): ${err}\n`)
    return undefined
  }
}

async function decide(deps: BreakdownDeps, p: BreakdownInput): Promise<BreakdownMark | undefined> {
  if (!p.monty || p.message_id == null || !isGroupChatType(p.chat_type)) return undefined
  // Cheap test first: the post log is read only for a post with a candidate word.
  if (signalsIn(p.text).length === 0) return undefined

  const bot = deps.bot()
  const thread = p.thread_id ?? null
  const now = (deps.now ?? Date.now)()
  const set = deps.readTees()
  const ownFile = bot !== '' ? set.files.find(f => f.bot.toLowerCase() === bot.toLowerCase()) : undefined
  // Every bridge's posts in this topic, so the latest one is found whichever bot wrote it.
  const before = priorPosts(set.files.flatMap(f => f.lines), p.chat_id, thread, p.message_id)
  // Monty often posts in bursts: rule (b) looks past his own earlier posts (brief ruling 1).
  const mostRecent = before.filter(e => !isMontyLine(deps, e)).pop()
  // This bot's own last post: the song-title test reads it (its own log only).
  const ownLast = priorPosts(ownFile?.lines ?? [], p.chat_id, thread, p.message_id).reverse().find(e => e.dir === 'out')
  const signals = signalsIn(p.text, ownLast?.text)
  if (signals.length === 0) return undefined
  // Werner's bridge is told of every signal once its line is written (breakdown-kick.ts).
  const logSignal = (entry: Record<string, unknown>): void => {
    deps.log(entry)
    try { deps.onSignal?.() } catch {}
  }

  // The bot's own line for the latest post, if it wrote it: its time says how old it is.
  const ownTop = mostRecent && ownFile?.lines.find(e => e.dir === 'out' && !e.edit
    && e.chat_id === p.chat_id && e.message_id === mostRecent.message_id)
  const topMs = ownTop?.ts ? Date.parse(ownTop.ts) : NaN
  const topAgeS = ownTop && !Number.isNaN(topMs) ? Math.round((now - topMs) / 1000) : null

  // The latest post by any fleet bot before his, and the bot that wrote it: the bot's own line in its file, or a line any bridge here received from it.
  // Both kinds are read, and the higher message id is the latest.
  const fleetLines = set.files.flatMap(f => priorPosts(f.lines, p.chat_id, thread, p.message_id)
    .flatMap(e => { const bot = fleetBotOf(f.bot, e); return bot === null ? [] : [{ bot, e }] }))
  const fleetTop = fleetLines.sort((a, b) => (a.e.message_id ?? 0) - (b.e.message_id ?? 0)).pop()
  const fleetMs = fleetTop?.e.ts ? Date.parse(fleetTop.e.ts) : NaN
  const fleetAgeS = fleetTop && !Number.isNaN(fleetMs) ? Math.round((now - fleetMs) / 1000) : null

  // Rule (a): his post replies to a message of this bot.
  const byReply = p.reply_to_from != null && bot !== '' && p.reply_to_from.toLowerCase() === bot.toLowerCase()
  // His post replies to another bot's message: that bot is the one he is speaking to, so rules (b) and (c) do not name this bot (brief item 1).
  const repliesToOtherBot = p.reply_to_from != null && BOT_NAME_RE.test(p.reply_to_from)
    && p.reply_to_from.toLowerCase() !== bot.toLowerCase()
  // Rule (b): the latest post before his, from any bridge here, is this bot's own, and at most 12 hours old.
  const byLast = !byReply && !repliesToOtherBot && ownTop !== undefined && topAgeS !== null && now - topMs <= TWELVE_HOURS_MS
  // Rule (c) (brief item 4): this agent answers the post, and the latest fleet post in the topic is another bot's, at most 12 hours old.
  // The responder is waited for only where rule (c) could apply.
  const cCould = !byReply && !byLast && !repliesToOtherBot && p.delivered && fleetTop !== undefined
    && fleetTop.bot.toLowerCase() !== bot.toLowerCase() && fleetAgeS !== null && now - fleetMs <= TWELVE_HOURS_MS
  const responder = cCould ? await responderWithin(p.responder) : undefined
  const byResponder = cCould && responder !== undefined && responder.split(',').includes(deps.agent)
  const target = byReply || byLast || byResponder
  const rule = byReply ? 'a' : byLast ? 'b' : byResponder ? 'c' : null
  const breakdownOf = byReply ? (p.reply_to_id ?? null)
    : byLast ? (mostRecent?.message_id ?? null)
      : byResponder ? (fleetTop?.e.message_id ?? null) : null
  const latestBy = byResponder && fleetTop ? agentOfBot(fleetTop.bot) : undefined

  const base = {
    ts: new Date().toISOString(),
    chat_id: p.chat_id,
    thread_id: thread,
    message_id: p.message_id,
    signals,
    bot,
    target,
    rule,
    delivered: p.delivered,
    own_last_message_id: ownLast?.message_id ?? null,
    breakdown_of: breakdownOf,
    top_message_id: mostRecent?.message_id ?? null,
    top_own: ownTop !== undefined,
    top_age_s: topAgeS,
    top_bot: fleetTop?.bot ?? null,
    top_fleet_age_s: fleetAgeS,
    responder: responder ?? null,
    unread_logs: set.unread,
  }

  if (!target) {
    logSignal({ ...base, row_id: null, row_reason: null })
    return undefined
  }
  if (!p.delivered || breakdownOf == null) {
    logSignal({ ...base, row_id: null, row_reason: 'not-delivered' })
    return undefined
  }

  const row = await readBreakdownRow(deps.agent, deps.run)
  logSignal({
    ...base,
    row_id: row.status === 'found' ? row.id : null,
    row_reason: row.status === 'found' ? null : row.status,
    row_detail: row.status === 'unread' ? row.detail : null,
  })
  return {
    breakdown_signal: signals.join(','),
    breakdown_of: String(breakdownOf),
    breakdown_line: breakdownLine(row, deps.agent, signals.length === 1 && signals[0] === 'emphasis', latestBy),
  }
}

/** How much of a bridge log is read: its last megabyte. Whole lines only. */
export const TEE_TAIL_BYTES = 1_048_576

/** 12 hours: the most recent post of this bot that still makes it the target by rule (b). */
export const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000

/** A bridge's log file in TEE_DIR: <bot username>.jsonl, the bot's username starting MK_. */
const BRIDGE_LOG_RE = /^MK_.*Bot\.jsonl$/

/** One line per post as JSON, a bad line skipped. */
function parseTeeLines(text: string): TeeLine[] {
  const out: TeeLine[] = []
  for (const line of text.split('\n')) {
    if (!line) continue
    try { out.push(JSON.parse(line) as TeeLine) } catch {}
  }
  return out
}

/**
 * The last `bytes` of a bridge log, whole lines only. Throws when the file cannot
 * be read: the caller names it as unread.
 */
export function readTeeTail(file: string, bytes = TEE_TAIL_BYTES): TeeLine[] {
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const len = Math.min(size, bytes)
    const buf = Buffer.alloc(len)
    let got = 0
    while (got < len) {
      const n = readSync(fd, buf, got, len - got, size - len + got)
      if (n === 0) break
      got += n
    }
    let text = buf.subarray(0, got).toString('utf8')
    // A tail that starts mid-line drops that partial line.
    if (size > len) {
      const nl = text.indexOf('\n')
      text = nl < 0 ? '' : text.slice(nl + 1)
    }
    return parseTeeLines(text)
  } finally {
    closeSync(fd)
  }
}

/**
 * Every bridge log in `dir`, each read from its tail. A log that cannot be read is
 * skipped and its file name listed in `unread`. A missing directory is no logs.
 */
export function readTeeSet(dir: string): TeeSet {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { files: [], unread: [] } : { files: [], unread: [dir] }
  }
  const files: TeeFile[] = []
  const unread: string[] = []
  for (const name of names.filter(n => BRIDGE_LOG_RE.test(n)).sort()) {
    try {
      files.push({ bot: name.slice(0, -'.jsonl'.length), lines: readTeeTail(join(dir, name)) })
    } catch {
      unread.push(name)
    }
  }
  return { files, unread }
}

/**
 * The file beside the post log: breakdown-signals.ndjson. Its name says it is not a
 * post log (BRIEF-signal-log-is-not-a-post-log-2026-12-12, part B, item 1).
 */
export const BREAKDOWN_LOG = join(TEE_DIR, 'breakdown-signals.ndjson')

/**
 * The name the log had before the rename. Read for the ⚡ marks until its lines are
 * joined into BREAKDOWN_LOG and the file is removed; never written again.
 */
export const BREAKDOWN_LOG_BEFORE_RENAME = join(TEE_DIR, 'breakdown-signals.jsonl')

/** The files a mark is read from: the current name, then the name before the rename. */
export const BREAKDOWN_LOGS: readonly string[] = [BREAKDOWN_LOG, BREAKDOWN_LOG_BEFORE_RENAME]

/** One line appended to the breakdown log. A failed write is one stderr line and never touches the post. */
export function appendBreakdownLog(entry: Record<string, unknown>, stderr: (s: string) => void = s => process.stderr.write(s)): void {
  try {
    mkdirSync(TEE_DIR, { recursive: true, mode: 0o700 })
    appendFileSync(BREAKDOWN_LOG, JSON.stringify(entry) + '\n', { mode: 0o600 })
  } catch (err) {
    stderr(`telegram channel: breakdown log write failed (post unaffected): ${err}\n`)
  }
}

/**
 * Is this message one this bridge marked with a breakdown signal? Its own lines in
 * the breakdown log say so: this bot wrote them, with target and delivered both
 * true, for this chat and message. Read from the files at each call, so a restart
 * forgets nothing. Each file is read on its own: one that cannot be read marks
 * nothing, and the others still decide, so the caller sends the reaction as it was
 * given only when no file marks it (BRIEF-breakdown-signal-hears-exclamation-marks-2026-12-12,
 * second build, item 3; fourth build, item 2).
 */
export function markedByBridge(files: string | readonly string[], bot: string, chat_id: string, message_id: number): boolean {
  if (bot === '') return false
  for (const file of typeof files === 'string' ? [files] : files) {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const line of text.split('\n')) {
      if (!line) continue
      let e: Record<string, unknown>
      try { e = JSON.parse(line) as Record<string, unknown> } catch { continue }
      if (e.target === true && e.delivered === true
        && typeof e.bot === 'string' && e.bot.toLowerCase() === bot.toLowerCase()
        && String(e.chat_id) === String(chat_id) && e.message_id === message_id) return true
    }
  }
  return false
}
