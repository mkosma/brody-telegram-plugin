/**
 * Settled asks are crossed out: when Monty answers a question the fleet asked
 * him in a group, the post that asked is marked, and the posts that point to
 * it are struck through.
 *
 * Spec: agents/Grady/design/BRIEF-a-settled-ask-is-crossed-out-2026-12-12.md
 * (agents 566e41a0), with its Corrections, which replace the brief where they
 * differ. Monty, FLEET 9647 msg 9775 (2026-12-12): "I hate seeing asks for my
 * attention on things I've already done."
 *
 * WHAT IS SO. An open question for him is a wait in promise-store, given to
 * Monty, with a `link` and a `yes_link` to the post that asked. Whoever hears
 * his answer closes the wait. Closing it changes no post, so this sweep does
 * it, in the bridge that owns the post: only a bot can edit its own posts.
 *
 * THE RULES.
 *   - the sweep runs every SETTLE_SWEEP_MS, beside the pin sweep;
 *   - the first run ever starts at now: no old post is touched;
 *   - a wait closed `kept` leaves "✓ Answered 5:05p" and one closed `declined`
 *     leaves "✓ Withdrawn 5:05p". `deferred` and `broken` do nothing. The time
 *     is his local time from disposed_at;
 *   - the asking post keeps its text, gains the line on a line of its own at
 *     the top, and loses its untapped buttons. A post a tap already marked, or
 *     one with separate questions, is left alone;
 *   - a pointing post (this bot's, in the chat of the ask, with a higher message
 *     id than the ask, carrying its link, whichever spelling) is marked on the
 *     settled link only (markLinks): a line is struck whole only when that link is
 *     the line's only link and the line is at most 300 characters; otherwise only
 *     the link's own words are struck, with the words after them, not struck. A
 *     link already struck is done. Another open wait on the same message leaves the
 *     post alone, and the last wait to close does the marking. Its keyboard is given
 *     back as it was, always: it may carry a question of its own. A pointing post
 *     with a copy button is left alone and counted, since its keyboard could not be
 *     given back. The asking post may be another bot's: only the marking needs this
 *     bot to hold it;
 *   - the day's list (pin.ts, kind 'list') is never an asking post, even when a wait
 *     names it: one of its lines settled, not the list. On 2026-12-19 a closed wait
 *     whose yes_link was the list stamped all nine lines "Answered". It is a pointing
 *     post, and the one that may be older than the ask it links to, since its owner
 *     edits it all day;
 *   - a deferred wait is closed: huddle opens a new one for the same link, and
 *     that one is the open wait;
 *   - nothing else about a post changes. The edit is built from the post log's
 *     Telegram text and entities, never from the markdown the agent wrote, and
 *     it gives back the link preview the post has;
 *   - a line is never added twice; a post an agent edited after the answer is
 *     the agent's, and the sweep does not touch it;
 *   - a Telegram error on an edit: 429, 5xx, and no answer from the network hold
 *     the row, and the cursor does not pass it, until RETRY_LIMIT tries, when the
 *     row is given up and logged. Any other refusal ends that post, logged with
 *     its reason; an edit past TELEGRAM_TEXT_MAX is not tried;
 *   - a post log line that does not parse is skipped and counted, and the post it
 *     was for is left alone.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { CHECK, SEPARATE_MARK, isFrozen, splitSeparate } from './button-state.ts'
import { isGroupChatId, outEntry, type Tee } from './post-log.ts'
import type { OutputRunner } from './invite-excuse.ts'

export const SETTLE_SWEEP_MS = 2 * 60 * 1000
/** Tries a row gets before it is given up and the cursor moves on. */
export const RETRY_LIMIT = 10
/** Telegram's cap on a text, in characters, after its entities are parsed. An edit past it is not tried. */
export const TELEGRAM_TEXT_MAX = 4096
export const SETTLE_LOG = process.env.TELEGRAM_SETTLE_LOG ?? join(homedir(), '.claude', 'logs', 'settle-sweep.jsonl')
/** The zone when resolve-monty-tz fails, as its other callers take it. */
export const FALLBACK_ZONE = 'America/Chicago'

export type Ent = { type: string; offset: number; length: number; [k: string]: unknown }
export type Button = Record<string, unknown>
export type Keyboard = Button[][]

/** A wait row as promise-store's `list --all --type wait --given-to Monty` writes it, as far as this module reads it. */
export type WaitRow = {
  id: string
  type?: string
  given_to?: string
  given_at?: string | null
  disposition?: string | null
  disposed_at?: string | null
  link?: string | null
  yes_link?: string | null
  _table?: string
}

/** The post log as it reads: its lines, the count of lines that did not parse, and the posts those lines were for. */
export type PostRead = {
  lines: Array<Record<string, unknown>>
  unparsed: number
  damaged: Array<{ chat_id: string; message_id: number }>
}

export type WaitRead = { ok: true; rows: WaitRow[] } | { ok: false; detail: string }

/** The cursor is the disposed_at of the last row handled; `done` names the rows handled at exactly that time. */
export type SettleState = { cursor: string; done: string[]; /** The row in hand, and how many of its tries have failed. */ tries?: { wait: string; n: number } }
export type SettleStore = { load: () => SettleState | undefined; save: (s: SettleState) => void }

export type SettleDeps = {
  /** This bridge's bot username, or undefined before polling has learned it. */
  bot: () => string | undefined
  /** Every wait on Monty, open and closed, from promise-store. */
  readWaits: () => Promise<WaitRead>
  /** This bot's post log, oldest first. undefined when a line cannot be read. */
  readPostLines: (bot: string) => PostRead | undefined
  /** editMessageText on a group post. Resolves with Telegram's answer, and throws Telegram's error. */
  edit: (chat_id: string, message_id: number, text: string, other: Record<string, unknown>) => Promise<unknown>
  /** The zone Monty is in, from resolve-monty-tz. Never throws. */
  zone: () => Promise<string>
  /** The day's lists this bot has pinned (pin.ts): marked line by line, never stamped whole. */
  lists: () => Array<{ chat_id: string; message_id: number }>
  store: SettleStore
  /** The post log, to record each edit the way the bridge records its other edits. */
  tee?: Tee
  /** One line per row handled: the wait, the posts edited, and what was left alone and why. */
  log: (line: Record<string, unknown>) => void
  stderr: (s: string) => void
  now?: () => Date
}

export type SweepStatus = 'bot-unknown' | 'first-run' | 'unread' | 'idle' | 'done' | 'retry'
export type SweepReport = { status: SweepStatus; rows: number }

// --- pure helpers -----------------------------------------------------------------

/**
 * A t.me link to a message in a supergroup or a topic: `https://t.me/c/<id>[/<topic>]/<message>`,
 * with an optional `?` or `#` tail. Both forms, with and without the topic, name the same message.
 */
const LINK_BODY = /https:\/\/t\.me\/c\/(\d+)\/(?:(\d+)\/)?(\d+)(?:[?#]\S*)?/
export function parseLink(url: unknown): { chat_id: string; thread_id: number | null; message_id: number } | undefined {
  if (typeof url !== 'string') return undefined
  const m = new RegExp(`^${LINK_BODY.source}$`).exec(url)
  if (!m) return undefined
  return { chat_id: `-100${m[1]}`, thread_id: m[2] ? Number(m[2]) : null, message_id: Number(m[3]) }
}

/** The message a link names, as a key that two spellings of one message share. */
export const messageKey = (chat_id: string, message_id: number): string => `${chat_id}/${message_id}`
const keyOf = (url: unknown): string | undefined => {
  const p = parseLink(url)
  return p && messageKey(p.chat_id, p.message_id)
}

/** Whether a link names this message in this chat. */
export function linkNames(url: unknown, chat_id: string, message_id: number): boolean {
  return keyOf(url) === messageKey(chat_id, message_id)
}

/** His local time in the fleet's form, `5:05p`, in the zone given. */
export function fleetTime(iso: string, zone: string): string {
  const d = new Date(iso)
  const fmt = (tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' })
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = fmt(zone).formatToParts(d)
  } catch {
    parts = fmt(FALLBACK_ZONE).formatToParts(d)
  }
  const h = Number(parts.find(p => p.type === 'hour')?.value)
  const m = String(Number(parts.find(p => p.type === 'minute')?.value)).padStart(2, '0')
  return `${h % 12 || 12}:${m}${h < 12 ? 'a' : 'p'}`
}

/** The words a closed wait leaves on its post: undefined for a disposition that leaves none. */
export function settleWord(disposition: string | null | undefined, time: string): string | undefined {
  if (disposition === 'kept') return `${CHECK}Answered ${time}`
  if (disposition === 'declined') return `${CHECK}Withdrawn ${time}`
  return undefined
}

/** Where each line of a text begins and ends, in UTF-16 units. */
export function lineSpans(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = []
  let start = 0
  for (;;) {
    const nl = text.indexOf('\n', start)
    out.push({ start, end: nl < 0 ? text.length : nl })
    if (nl < 0) return out
    start = nl + 1
  }
}

/**
 * Where a link is in a text: each plain t.me link in the text that names the
 * same message (either spelling, with or without a topic), and each text_link
 * entity that names it.
 */
export function linkRanges(text: string, entities: Ent[], url: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = []
  const want = keyOf(url)
  if (want === undefined) return out
  for (const m of text.matchAll(new RegExp(LINK_BODY.source, 'g'))) {
    if (keyOf(m[0]) === want) out.push({ start: m.index!, end: m.index! + m[0].length })
  }
  for (const e of entities) {
    if (e.type === 'text_link' && keyOf(e.url) === want) out.push({ start: e.offset, end: e.offset + e.length })
  }
  return out
}

export type Insert = { at: number; text: string }

/**
 * The text with `inserts` put in (each at an offset of the old text), every
 * entity moved to match, and a strikethrough over each `strikes` range. An
 * entity that starts where an insert goes moves past it; one that ends there
 * does not take the inserted words in.
 */
export function rebuild(
  text: string,
  entities: Ent[],
  inserts: Insert[],
  strikes: Array<{ start: number; end: number }>,
): { text: string; entities: Ent[] } {
  const ins = inserts.map((x, n) => ({ ...x, n })).sort((a, b) => a.at - b.at || a.n - b.n)
  let out = ''
  let last = 0
  for (const i of ins) {
    out += text.slice(last, i.at) + i.text
    last = i.at
  }
  out += text.slice(last)
  const mapStart = (x: number) => x + ins.reduce((s, i) => s + (i.at <= x ? i.text.length : 0), 0)
  const mapEnd = (x: number) => x + ins.reduce((s, i) => s + (i.at < x ? i.text.length : 0), 0)
  const moved = entities.map(e => {
    const s = mapStart(e.offset)
    return { ...e, offset: s, length: mapEnd(e.offset + e.length) - s }
  })
  const struck = strikes.map(k => {
    const s = mapStart(k.start)
    return { type: 'strikethrough', offset: s, length: mapEnd(k.end) - s }
  })
  return { text: out, entities: [...moved, ...struck] }
}

type Span = { start: number; end: number }
const overlaps = (a: Span, b: Span): boolean => a.start < b.end && a.end > b.start

/** The spans sorted, with each run of overlapping spans made one span: a link is counted once however many entities name it. */
export function mergeSpans(spans: Span[]): Span[] {
  const out: Span[] = []
  for (const s of [...spans].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = out[out.length - 1]
    if (last && s.start < last.end) last.end = Math.max(last.end, s.end)
    else out.push({ start: s.start, end: s.end })
  }
  return out
}

/** Every link in a text: each url or text_link entity, and each bare http(s) link. Any link at all, not only a message link. */
export function allLinks(text: string, entities: Ent[]): Span[] {
  const spans: Span[] = entities.filter(e => e.type === 'url' || e.type === 'text_link').map(e => ({ start: e.offset, end: e.offset + e.length }))
  for (const m of text.matchAll(/https?:\/\/\S+/g)) spans.push({ start: m.index!, end: m.index! + m[0].length })
  return mergeSpans(spans)
}

/** A line is struck whole only up to this many characters. */
export const WHOLE_LINE_MAX = 300

/**
 * The marks a pointing post takes for its settled links, from its Telegram text and entities. A link
 * whose words already lie in a strikethrough is done, whatever is written there. A line is struck whole
 * when the settled link is its only link and the line is at most WHOLE_LINE_MAX characters. Otherwise
 * only the link's own words are struck, and the words follow them, not struck. Each mark is one insert
 * (the words) and one strike. Two links to the settled ask on one line are counted as `ambiguous`: the
 * caller leaves that post alone rather than choose how many words it takes.
 */
export function markLinks(text: string, entities: Ent[], ranges: Span[], word: string): { inserts: Insert[]; strikes: Span[]; whole: number; words: number; already: number; ambiguous: number } {
  const all = mergeSpans(ranges)
  const fresh = all.filter(r => !entities.some(e => e.type === 'strikethrough' && e.offset <= r.start && e.offset + e.length >= r.end))
  const lines = lineSpans(text)
  const links = allLinks(text, entities)
  const byLine = new Map<number, Span[]>()
  for (const r of fresh) {
    const i = lines.findIndex(l => r.start >= l.start && r.start <= l.end)
    byLine.set(i, [...(byLine.get(i) ?? []), r])
  }
  const inserts: Insert[] = []
  const strikes: Span[] = []
  let whole = 0
  let words = 0
  // A line with two links to the settled ask is not guessed at: the caller leaves the post alone and counts it.
  let ambiguous = 0
  for (const [i, group] of byLine) {
    const line = lines[i]
    const linkCount = links.filter(l => overlaps(l, line)).length
    if (group.length === 1 && group[0].end <= line.end && linkCount === 1 && line.end - line.start <= WHOLE_LINE_MAX) {
      inserts.push({ at: line.end, text: ` ${word}` })
      strikes.push({ start: line.start, end: line.end })
      whole++
    } else {
      if (group.length > 1) ambiguous++
      for (const r of group) {
        inserts.push({ at: r.end, text: ` ${word}` })
        strikes.push(r)
        words++
      }
    }
  }
  return { inserts, strikes, whole, words, already: all.length - fresh.length, ambiguous }
}

/** The keyboard as the log keeps it, with the copy mark taken off: the markup Telegram is given back. */
export function restoreMarkup(keyboard: Keyboard): { inline_keyboard: Keyboard } {
  return { inline_keyboard: keyboard.map(row => row.map(({ copy: _mark, ...b }) => b)) }
}

const buttonsOf = (k: Keyboard): Button[] => k.flat()
export const hasCopy = (k: Keyboard): boolean => buttonsOf(k).some(b => b.copy === true)
export const hasSeparate = (k: Keyboard): boolean =>
  buttonsOf(k).some(b => typeof b.callback_data === 'string' && b.callback_data.startsWith(SEPARATE_MARK))
export const hasTapped = (k: Keyboard): boolean =>
  buttonsOf(k).some(b => (typeof b.text === 'string' && b.text.startsWith(CHECK))
    || (typeof b.callback_data === 'string' && isFrozen(splitSeparate(b.callback_data).data)))

/** A wait is open until it has a disposition. A `deferred` is a not-now: it is closed, and huddle opens a new wait for the same link. */
export const isOpen = (w: WaitRow): boolean => !w.disposition
const ms = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN)

// --- the post log, indexed -------------------------------------------------------------

/** One post of this bot, and its latest log line (the post as it now stands). */
export type Post = {
  chat_id: string
  message_id: number
  thread_id: number | null
  latest: Record<string, unknown>
}

/** The out lines of this bot's log in group chats, one Post per message. A later line replaces the post's latest. */
export function indexPosts(lines: Array<Record<string, unknown>>): Map<string, Post> {
  const posts = new Map<string, Post>()
  for (const e of lines) {
    if (e.dir !== 'out' || typeof e.message_id !== 'number' || typeof e.chat_id !== 'string') continue
    if (!isGroupChatId(e.chat_id)) continue
    posts.set(messageKey(e.chat_id, e.message_id), {
      chat_id: e.chat_id,
      message_id: e.message_id,
      thread_id: (e.thread_id as number | null | undefined) ?? null,
      latest: e,
    })
  }
  return posts
}

const keyboardOf = (p: Post): Keyboard => (Array.isArray(p.latest.keyboard) ? p.latest.keyboard as Keyboard : [])
const entitiesOf = (p: Post): Ent[] => (Array.isArray(p.latest.entities) ? p.latest.entities as Ent[] : [])

// --- the sweep ----------------------------------------------------------------------------

type Plan = {
  chat_id: string
  message_id: number
  thread_id: number | null
  role: 'ask' | 'pointing'
  text: string
  entities: Ent[]
  markup: { inline_keyboard: Keyboard }
  /** The preview as the post has it, so an edit cannot switch a preview on. Absent when the log has none. */
  link_preview_options?: unknown
  /** A pointing post's marks: lines struck whole, and link words struck. Absent for an asking post. */
  marks?: { whole: number; words: number }
}

/** Whether a wait other than this row's is open and names the message in this chat. */
const namedByOpenWait = (waits: WaitRow[], rowId: string, chat_id: string, message_id: number): boolean =>
  waits.some(w => w.id !== rowId && isOpen(w) && (linkNames(w.link, chat_id, message_id) || linkNames(w.yes_link, chat_id, message_id)))

/**
 * One pass: the waits closed since the cursor, oldest first. Stops at the first
 * row that must be tried again. It rejects only when the state cannot be written.
 */
export async function sweepSettled(deps: SettleDeps): Promise<SweepReport> {
  const now = (deps.now ?? (() => new Date()))()
  const bot = deps.bot()
  if (!bot) return { status: 'bot-unknown', rows: 0 }

  let state: SettleState | undefined
  try {
    state = deps.store.load()
  } catch (e) {
    deps.stderr(`settle: the sweep's state cannot be read, tried again next sweep: ${e}\n`)
    return { status: 'unread', rows: 0 }
  }
  if (!state) {
    deps.store.save({ cursor: now.toISOString(), done: [] })
    return { status: 'first-run', rows: 0 }
  }
  const start: SettleState = state

  const read = await deps.readWaits()
  if (!read.ok) {
    deps.stderr(`settle: the waits could not be read, tried again next sweep: ${read.detail}\n`)
    return { status: 'unread', rows: 0 }
  }
  const waits = read.rows.filter(r => (r._table ?? 'records') === 'records' && r.type === 'wait' && r.given_to === 'Monty')
  const pending = waits
    .filter(r => r.disposition && r.disposed_at)
    .filter(r => ms(r.disposed_at) > ms(start.cursor) || (ms(r.disposed_at) === ms(start.cursor) && !start.done.includes(r.id)))
    .sort((a, b) => ms(a.disposed_at) - ms(b.disposed_at) || a.id.localeCompare(b.id))
  if (pending.length === 0) return { status: 'idle', rows: 0 }

  // The post log and the zone are read at most once a sweep, and only when a row needs them.
  let lines: PostRead | undefined
  let linesRead = false
  let zone: string | undefined
  const zoneNow = async () => (zone ??= await deps.zone())
  let handled = 0

  let current: SettleState = start
  for (const row of pending) {
    if (!linesRead && settleWord(row.disposition, '') !== undefined) {
      linesRead = true
      lines = deps.readPostLines(bot)
    }
    const result = await settleRow({ row, waits, bot, deps, lines: () => lines, zone: zoneNow })
    if (result === 'retry') {
      // A row that keeps failing must not hold the rows after it for good: after RETRY_LIMIT tries it is given up.
      const n = (current.tries?.wait === row.id ? current.tries.n : 0) + 1
      if (n < RETRY_LIMIT) {
        deps.store.save({ ...current, tries: { wait: row.id, n } })
        return { status: 'retry', rows: handled }
      }
      deps.log({ ts: (deps.now ?? (() => new Date()))().toISOString(), wait: row.id, disposition: row.disposition ?? null, bot, status: 'given-up', tries: n, why: `tried ${n} times; the cursor moves on` })
    }
    handled++
    // The cursor moves only past a row that is handled, so a restart redoes at most the row in hand,
    // and a redone row finds its line already there.
    const t = ms(row.disposed_at)
    const before = ms(current.cursor)
    current = { cursor: new Date(t).toISOString(), done: t === before ? [...current.done, row.id] : [row.id] }
    deps.store.save(current)
  }
  return { status: 'done', rows: handled }
}

type RowCtx = {
  row: WaitRow
  waits: WaitRow[]
  bot: string
  deps: SettleDeps
  lines: () => PostRead | undefined
  zone: () => Promise<string>
}

async function settleRow(c: RowCtx): Promise<'done' | 'retry'> {
  const { row, waits, deps } = c
  const log = (fields: Record<string, unknown>) =>
    deps.log({ ts: (deps.now ?? (() => new Date()))().toISOString(), wait: row.id, disposition: row.disposition ?? null, bot: c.bot, ...fields })

  if (settleWord(row.disposition, '') === undefined) {
    log({ status: 'done', edited: [], left: [], already: [], why: 'nothing is written for this disposition' })
    return 'done'
  }

  const read = c.lines()
  if (read === undefined) {
    log({ status: 'retry', why: 'the post log could not be read' })
    return 'retry'
  }
  const index = indexPosts(read.lines)
  const damaged = new Set(read.damaged.map(d => messageKey(d.chat_id, d.message_id)))
  const askUrls = [row.link, row.yes_link].filter((u): u is string => parseLink(u) !== undefined)
  const askPosts = new Map<string, Post>()
  for (const u of askUrls) {
    const p = parseLink(u)!
    const post = index.get(`${p.chat_id}/${p.message_id}`)
    if (post) askPosts.set(`${post.chat_id}/${post.message_id}`, post)
  }
  const lists = new Set(deps.lists().map(l => messageKey(l.chat_id, l.message_id)))
  const isList = (post: Post) => lists.has(messageKey(post.chat_id, post.message_id))
  const edited: Array<Record<string, unknown>> = []
  const left: Array<Record<string, unknown>> = []
  const already: Array<Record<string, unknown>> = []

  const plans: Plan[] = []

  // Which posts this row writes is decided from the log alone. The zone is asked only when one of them is written,
  // so a closed wait that touches no post of this bot's costs no call.
  // 1. The asking post: marked at the top, untapped buttons removed.
  const asks: Post[] = []
  for (const post of askPosts.values()) {
    if (isList(post)) { left.push({ message_id: post.message_id, role: 'ask', why: "the day's list: only a line of it settled" }); continue }
    if (namedByOpenWait(waits, row.id, post.chat_id, post.message_id)) {
      left.push({ message_id: post.message_id, role: 'ask', why: 'another open wait names this post' })
      continue
    }
    const why = editBlock(post, row, damaged)
    if (why) { left.push({ message_id: post.message_id, role: 'ask', why }); continue }
    if (String(post.latest.rendered).split('\n')[0].startsWith(CHECK)) {
      already.push({ message_id: post.message_id, role: 'ask' })
      continue
    }
    const keyboard = keyboardOf(post)
    if (hasSeparate(keyboard)) { left.push({ message_id: post.message_id, role: 'ask', why: 'separate questions: rows_are_separate_questions' }); continue }
    if (hasTapped(keyboard)) { left.push({ message_id: post.message_id, role: 'ask', why: 'already marked by a tap' }); continue }
    asks.push(post)
  }

  // 2. The pointing posts: this bot's, sent since the wait was opened, carrying a link to the ask.
  // A pointing post is in the chat of an ask and sent after it: its message id is the higher. The asking
  // post may be another bot's, so this runs whether or not this bot holds the ask.
  const askChats = new Set(askUrls.map(u => parseLink(u)!.chat_id))
  const sentAfterAsk = (post: Post, u: string) => isList(post) || post.message_id > parseLink(u)!.message_id
  const points: Array<{ post: Post; rendered: string; ents: Ent[]; ranges: Array<{ start: number; end: number }> }> = []
  for (const post of index.values()) {
    if (!askChats.has(post.chat_id) || (askPosts.has(messageKey(post.chat_id, post.message_id)) && !isList(post))) continue
    const rendered = post.latest.rendered
    if (typeof rendered !== 'string') {
      // Without Telegram's text the post's links cannot be seen: counted, and left alone.
      if (askUrls.some(u => sentAfterAsk(post, u) && linkRanges(String(post.latest.text ?? ''), [], u).length > 0)) left.push({ message_id: post.message_id, role: 'pointing', why: 'logged without Telegram\'s text' })
      continue
    }
    const ents = entitiesOf(post)
    const own = askUrls.filter(u => sentAfterAsk(post, u) && linkRanges(rendered, ents, u).length > 0)
    if (own.length === 0) continue
    // Another open wait on a message this post points to: the last of those waits to close does the marking.
    if (own.some(u => namedByOpenWait(waits, row.id, parseLink(u)!.chat_id, parseLink(u)!.message_id))) {
      left.push({ message_id: post.message_id, role: 'pointing', why: 'another open wait names the message it points to' })
      continue
    }
    const why = editBlock(post, row, damaged)
    if (why) { left.push({ message_id: post.message_id, role: 'pointing', why }); continue }
    // Its keyboard could not be given back if it has a copy button, so it is left alone whatever is settled.
    if (hasCopy(keyboardOf(post))) {
      left.push({ message_id: post.message_id, role: 'pointing', why: 'a copy button: its keyboard could not be put back' })
      continue
    }
    points.push({ post, rendered, ents, ranges: own.flatMap(u => linkRanges(rendered, ents, u)) })
  }

  // The words, from his local time. Read once, and only when a post is to be written.
  let word = ''
  if (asks.length > 0 || points.length > 0) {
    try {
      word = settleWord(row.disposition, fleetTime(row.disposed_at!, await c.zone()))!
    } catch (e) {
      log({ status: 'retry', why: `the zone could not be read: ${e}` })
      return 'retry'
    }
  }

  // The plans: the asking posts, then the pointing posts, each built from the log's text and entities.
  for (const post of asks) {
    const built = rebuild(String(post.latest.rendered), entitiesOf(post), [{ at: 0, text: `${word}\n` }], [])
    plans.push({ chat_id: post.chat_id, message_id: post.message_id, thread_id: post.thread_id, role: 'ask', text: built.text, entities: built.entities, markup: { inline_keyboard: [] }, link_preview_options: post.latest.link_preview_options })
  }
  for (const { post, rendered, ents, ranges } of points) {
    const marks = markLinks(rendered, ents, ranges, word)
    if (marks.ambiguous > 0) { left.push({ message_id: post.message_id, role: 'pointing', why: 'two links to the settled ask on one line: left alone' }); continue }
    if (marks.inserts.length === 0) { already.push({ message_id: post.message_id, role: 'pointing' }); continue }
    const built = rebuild(rendered, ents, marks.inserts, marks.strikes)
    plans.push({
      chat_id: post.chat_id, message_id: post.message_id, thread_id: post.thread_id, role: 'pointing',
      text: built.text, entities: built.entities,
      markup: restoreMarkup(keyboardOf(post)),
      link_preview_options: post.latest.link_preview_options,
      marks: { whole: marks.whole, words: marks.words },
    })
  }

  // 3. The edits. A Telegram error other than the two ends is tried again on the next sweep.
  for (const plan of plans) {
    if (plan.text.length > TELEGRAM_TEXT_MAX) {
      left.push({ message_id: plan.message_id, role: plan.role, why: `the edit would be ${plan.text.length} characters, past Telegram's ${TELEGRAM_TEXT_MAX}` })
      continue
    }
    let answer: unknown
    try {
      const other: Record<string, unknown> = { entities: plan.entities, reply_markup: plan.markup }
      if (plan.link_preview_options !== undefined) other.link_preview_options = plan.link_preview_options
      answer = await deps.edit(plan.chat_id, plan.message_id, plan.text, other)
    } catch (e) {
      const why = describe(e)
      if (/message is not modified/i.test(why)) { already.push({ message_id: plan.message_id, role: plan.role, why: 'Telegram: not modified' }); continue }
      if (/message to edit not found/i.test(why)) { left.push({ message_id: plan.message_id, role: plan.role, why: 'Telegram: message to edit not found' }); continue }
      // A refusal that will not pass (a text Telegram cannot edit, a lost right) ends this post, and the row goes on.
      if (!retriable(e)) { left.push({ message_id: plan.message_id, role: plan.role, why: `Telegram refused the edit: ${why}` }); continue }
      deps.stderr(`settle: edit of message ${plan.message_id} failed, tried again next sweep: ${why}\n`)
      log({ status: 'retry', why: `edit of message ${plan.message_id} failed: ${why}`, edited, left, already })
      return 'retry'
    }
    edited.push({ message_id: plan.message_id, role: plan.role, ...(plan.marks ?? {}) })
    // The record holds the post as Telegram now has it, from its answer to the edit.
    const a = answer && typeof answer === 'object' ? answer as { text?: unknown; entities?: unknown; link_preview_options?: unknown } : undefined
    if (typeof a?.text === 'string') {
      const entry = {
        ...outEntry({
          chat_id: plan.chat_id, thread_id: plan.thread_id ?? undefined, message_id: plan.message_id,
          text: a.text, edit: true, reply_markup: plan.markup,
          rendered: a.text, entities: Array.isArray(a.entities) ? a.entities as unknown[] : [],
          link_preview_options: a.link_preview_options,
        }),
        settled_by: row.id,
      }
      deps.tee?.(entry)
      // The post log is read once a sweep. The next row of this sweep must see this edit, or it strikes the post again.
      read.lines.push(entry)
    }
  }

  const noAsk = askPosts.size === 0 ? { why: 'no post of this bot is named by the link or the yes_link' } : {}
  const unparsed = read.unparsed > 0 ? { unparsed: read.unparsed } : {}
  log({ status: 'done', edited, left, already, ...noAsk, ...unparsed })
  return 'done'
}

/**
 * Why this post may not be edited for this row, or undefined when it may. An
 * agent's edit after the answer is the agent's text, and wins.
 */
function editBlock(post: Post, row: WaitRow, damaged: Set<string>): string | undefined {
  if (damaged.has(messageKey(post.chat_id, post.message_id))) return 'a line of its log did not parse: left alone'
  if (typeof post.latest.rendered !== 'string') return 'logged without Telegram\'s text, so it cannot be edited from the log'
  if (post.latest.settled_by === undefined && ms(String(post.latest.ts)) > ms(row.disposed_at)) {
    return 'an agent edited it after the answer: its text wins'
  }
  return undefined
}

/**
 * Whether a failed edit may pass on a later try: Telegram's 429 and its 5xx, and a request that
 * got no answer at all. Any other Telegram refusal (a text it cannot edit, a lost right) will not.
 */
export function retriable(e: unknown): boolean {
  const code = (e as { error_code?: unknown } | undefined)?.error_code
  if (typeof code === 'number') return code === 429 || code >= 500
  // No Telegram answer at all is a network failure, which a later try may pass. A refusal Telegram described, with no code, is not.
  return (e as { description?: unknown } | undefined)?.description === undefined
}

function describe(e: unknown): string {
  return (e as { description?: string })?.description ?? (e instanceof Error ? e.message : String(e))
}

// --- production readers and writers ---------------------------------------------------

/** The sweep's state, one JSON file. Absent is the first run; a file that cannot be read throws. */
export function fileSettleStore(file: string): SettleStore {
  return {
    load: () => {
      let raw: string
      try {
        raw = readFileSync(file, 'utf8')
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw e
      }
      const d = JSON.parse(raw) as Partial<SettleState>
      if (typeof d.cursor !== 'string' || !Array.isArray(d.done)) throw new Error('the state has no cursor')
      const t = d.tries
      const tries = t && typeof t.wait === 'string' && typeof t.n === 'number' ? { wait: t.wait, n: t.n } : undefined
      return { cursor: d.cursor, done: d.done.map(String), ...(tries ? { tries } : {}) }
    },
    save: s => {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 })
      renameSync(tmp, file)
    },
  }
}

/**
 * This bot's post log (post-log.ts): the rotated generation, then the current
 * file. A line that does not parse is skipped and counted, and the post it was
 * for, where its ids can still be read, is set aside: its latest text may be the
 * copy before the line that was lost, and an older copy is the wrong thing to edit
 * from. A file that cannot be read at all is undefined: the sweep tries again.
 */
export function readPostLogLines(dir: string, bot: string, read: (f: string) => string = f => readFileSync(f, 'utf8')): PostRead | undefined {
  const out: PostRead = { lines: [], unparsed: 0, damaged: [] }
  for (const f of [join(dir, `${bot}.jsonl.1`), join(dir, `${bot}.jsonl`)]) {
    let raw: string
    try {
      raw = read(f)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
      return undefined
    }
    for (const l of raw.split('\n')) {
      if (!l.trim()) continue
      try {
        out.lines.push(JSON.parse(l) as Record<string, unknown>)
      } catch {
        out.unparsed++
        const chat_id = /"chat_id":"(-?\d+)"/.exec(l)?.[1]
        const message_id = /"message_id":(\d+)/.exec(l)?.[1]
        if (chat_id !== undefined && message_id !== undefined) out.damaged.push({ chat_id, message_id: Number(message_id) })
      }
    }
  }
  return out
}

/** The waits on Monty, from promise-store on this host (it routes to maxi itself). Off the event loop, bounded. */
export const WAITS_TIMEOUT_MS = 60_000
export const WAITS_MAX_BYTES = 64 * 1024 * 1024
export async function readWaitsOnMonty(run: OutputRunner): Promise<WaitRead> {
  let r: Awaited<ReturnType<OutputRunner>>
  try {
    r = await run(['promise-store', 'list', '--all', '--type', 'wait', '--given-to', 'Monty'], WAITS_TIMEOUT_MS, WAITS_MAX_BYTES)
  } catch (e) {
    return { ok: false, detail: `threw: ${e}` }
  }
  if (r.rc !== 0) return { ok: false, detail: `rc ${r.rc}: ${r.stderr.split('\n')[0]?.trim() ?? ''}` }
  if (r.truncated) return { ok: false, detail: 'the list was cut at its bound' }
  const rows: WaitRow[] = []
  for (const l of r.stdout.split('\n')) {
    if (!l.trim()) continue
    try {
      rows.push(JSON.parse(l) as WaitRow)
    } catch {
      return { ok: false, detail: 'a line of the list is not JSON' }
    }
  }
  return { ok: true, rows }
}

/** The zone Monty is in, from resolve-monty-tz. Asked once a sweep and only when there is something to write. Chicago when it fails. */
export async function resolveZone(run: OutputRunner): Promise<string> {
  try {
    const r = await run(['resolve-monty-tz'], 10_000, 256)
    const zone = r.stdout.trim()
    if (r.rc === 0 && zone) {
      new Intl.DateTimeFormat('en-US', { timeZone: zone })
      return zone
    }
  } catch {}
  return FALLBACK_ZONE
}

/** One line to the sweep's log. Never throws. */
export function appendSettleLog(file: string = SETTLE_LOG): (line: Record<string, unknown>) => void {
  return line => {
    try {
      mkdirSync(dirname(file), { recursive: true })
      appendFileSync(file, JSON.stringify(line) + '\n')
    } catch {}
  }
}
