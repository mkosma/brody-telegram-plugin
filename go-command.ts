/**
 * `/go <words>` and bare `/go`: find a forum topic by its name, in one reply.
 *
 * Grady's BRIEF-go-finds-a-topic-2026-12-14 (Monty, FLEET 349 msg 7673: "I
 * can't find the channel for it - even if I know the name").
 *
 * BEFORE THE GATE, like /md. Every bridge in the group sees the command, so
 * exactly one answers: the bridge whose agent is WHO_ANSWERER. Every other
 * bridge drops it; it is never delivered as chat.
 *
 * AUTHORITY. Only a sender in this bridge's top-level `allowFrom`, and never a
 * bot. From anyone else every bridge drops it and nothing is posted.
 *
 * `/go <words>`. A match is every typed word found at the START of a word in
 * the topic's title, in any case, emoji ignored. Matches are linked, best
 * first, at most GO_MAX. Best: a title equal to the typed words; then a title
 * whose first word starts with the first typed word; then the shorter title;
 * then the topic Monty posted in most recently; then the name.
 * No match, but a near spelling: "No topic matches", then the near ones under
 * "Did you mean" (at most GO_NEAR_MAX). Nothing at all: "No topic matches",
 * then the whole list.
 *
 * Bare `/go`: every topic the bridges know, one per line, each linked. Order:
 * the topic where Monty posted most recently first, read from the post log;
 * topics he never posted in follow, by name, emoji ignored.
 *
 * TITLES come from topic-titles.ts, every bot's file read at the moment of the
 * command. The reply says how many topics this bridge knows in the group. A
 * topic nobody has posted in since its title was learned may be missing or
 * carry an old name. The Bot API has no call that lists a supergroup's topics
 * (https://core.telegram.org/bots/api, read 2026-12-20 at Bot API 10.5: the
 * topic methods create, edit, close, reopen, delete and unpin, and neither
 * getChat nor any other call returns the topics), so this is the only source.
 *
 * CLOSED AND DELETED topics are not known, and none is left out. A closed
 * topic still opens from its link. Telegram sends bots no update when a topic
 * is deleted, and the post log holds no line for a close, a delete or a
 * refused send, so nothing on disk says a topic is gone.
 *
 * LINKS. Each title is a text_link entity over the raw title, with no parse
 * mode, so brackets, asterisks, underscores, and emoji in a title need no
 * escaping and still link. The link is https://t.me/c/<id>/<thread>, where
 * <id> is the supergroup id without its leading -100.
 *
 * Replies longer than GO_CHUNK characters are split into more messages by
 * whole lines. Telegram's limit is 4096.
 *
 * One log line per command: the counts, never the words or the titles.
 */

import { appendFileSync, mkdirSync, readdirSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { readPostLogLines } from './settle.ts'
import { WHO_ANSWERER } from './invite-excuse.ts'

export const GO_MAX = 8
export const GO_NEAR_MAX = 3
export const GO_CHUNK = 3800
export const GO_LOG = process.env.TELEGRAM_GO_LOG ?? join(homedir(), '.claude', 'logs', 'bridge-go.jsonl')
/** The longest typed text echoed back in a header. */
const ECHO_MAX = 80
export const GO_COMMAND = { command: 'go', description: 'Find a topic by name, or list them all' }

export type GoTopic = { thread_id: number; name: string }

export type GoPlan =
  /** Not a /go in a group: the ordinary gate decides. */
  | { kind: 'none' }
  /** A /go this bridge does nothing about: dropped, never delivered as chat. */
  | { kind: 'ignore' }
  /** His /go: `words` is what he typed after the command, empty for the bare list. */
  | { kind: 'run'; chat_id: string; thread_id?: number; message_id?: number; words: string[]; typed: string }

/** `/go`, `/go words`, `/GO@MK_VeraBot words`: undefined when the text is not the command. */
export function parseGo(text: string): { words: string[]; typed: string } | undefined {
  const m = /^\/go(?:@[A-Za-z0-9_]+)?(?=\s|$)([\s\S]*)$/i.exec(text.trim())
  if (!m) return undefined
  const typed = m[1].trim()
  return { words: typed ? typed.split(/\s+/) : [], typed }
}

export type GoPlanDeps = { agent: string; loadAccess: () => { allowFrom: string[] } }
export type GoMessage = {
  chat_id: string
  chat_type?: string
  from?: { id: number; is_bot?: boolean }
  text?: string
  message_thread_id?: number
  message_id?: number
}

/** Synchronous, like planMd, so the post log records the decision with the inbound line. */
export function planGo(deps: GoPlanDeps, msg: GoMessage): GoPlan {
  if (msg.chat_type !== 'group' && msg.chat_type !== 'supergroup') return { kind: 'none' }
  if (msg.text == null) return { kind: 'none' }
  const cmd = parseGo(msg.text)
  if (!cmd) return { kind: 'none' }
  const his = !!msg.from && !msg.from.is_bot && deps.loadAccess().allowFrom.includes(String(msg.from.id))
  if (!his || deps.agent !== WHO_ANSWERER) return { kind: 'ignore' }
  return { kind: 'run', chat_id: msg.chat_id, thread_id: msg.message_thread_id, message_id: msg.message_id, words: cmd.words, typed: cmd.typed }
}

/** The searchable words of a text: lowercased, split on anything that is not a letter or digit, so an emoji is never a word or part of one. */
export function goWords(s: string): string[] {
  return s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 0)
}

/** Levenshtein distance, for near spellings only. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

/** Every typed word starts a word of the title. */
export function isMatch(query: string[], titleWords: string[]): boolean {
  return query.every(q => titleWords.some(t => t.startsWith(q)))
}

/** Every typed word is a prefix match, or within one edit of a title word or of its start. Words under 3 letters need an exact prefix. */
export function isNear(query: string[], titleWords: string[]): boolean {
  return query.every(q => titleWords.some(t => t.startsWith(q) || (q.length >= 3 && (distance(q, t) <= 1 || distance(q, t.slice(0, q.length)) <= 1))))
}

/** `https://t.me/c/<id>/<thread>` for a supergroup (-100<id>); undefined for any other chat. */
export function topicUrl(chat_id: string, thread_id: number): string | undefined {
  const m = /^-100(\d+)$/.exec(chat_id)
  return m ? `https://t.me/c/${m[1]}/${thread_id}` : undefined
}

/** Monty's latest post per topic in one chat, in ms, from every bot's post log in `dir`. */
export function lastMontyPosts(dir: string, allowFrom: string[], chat_id: string): Map<number, number> {
  const out = new Map<number, number>()
  let files: string[] = []
  try { files = readdirSync(dir).filter(f => f.endsWith('.jsonl')) } catch { return out }
  for (const f of files) {
    const read = readPostLogLines(dir, f.slice(0, -'.jsonl'.length))
    if (!read) continue
    for (const l of read.lines) {
      if (l.dir !== 'in' || String(l.chat_id) !== chat_id || typeof l.thread_id !== 'number') continue
      if (l.from_is_bot === true || !allowFrom.includes(String(l.from_id))) continue
      const at = Date.parse(String(l.ts))
      if (Number.isFinite(at)) out.set(l.thread_id, Math.max(out.get(l.thread_id) ?? 0, at))
    }
  }
  return out
}

/** By name as it is read, emoji ignored, so an emoji title sorts where its words do. */
function byName(a: GoTopic, b: GoTopic): number {
  return goWords(a.name).join(' ').localeCompare(goWords(b.name).join(' ')) || a.name.localeCompare(b.name)
}

export type GoResult = { kind: 'matches' | 'none' | 'list' | 'empty'; matches: number; near: number; known: number; chunks: number; sent: boolean }

/**
 * The matching topics, best first (at most GO_MAX), and the near spellings
 * (at most GO_NEAR_MAX, never a match). `recency` is the latest post per thread.
 */
export function findGo(query: string[], topics: GoTopic[], recency: Map<number, number>): { matches: GoTopic[]; near: GoTopic[]; total: number } {
  if (query.length === 0) return { matches: [], near: [], total: 0 }
  const titled = topics.map(t => ({ ...t, words: goWords(t.name) }))
  const best = (xs: typeof titled) => [...xs].sort((a, b) => {
    const exact = (x: typeof a) => (x.words.join(' ') === query.join(' ') ? 0 : 1)
    const first = (x: typeof a) => (x.words[0]?.startsWith(query[0]) ? 0 : 1)
    return exact(a) - exact(b) || first(a) - first(b) || a.words.length - b.words.length
      || (recency.get(b.thread_id) ?? -Infinity) - (recency.get(a.thread_id) ?? -Infinity)
      || byName(a, b)
  })
  const strip = ({ thread_id, name }: GoTopic) => ({ thread_id, name })
  const every = best(titled.filter(t => isMatch(query, t.words)))
  const matches = every.slice(0, GO_MAX).map(strip)
  const near = best(titled.filter(t => !isMatch(query, t.words) && isNear(query, t.words))).slice(0, GO_NEAR_MAX).map(strip)
  return { matches, near, total: every.length }
}

/** Every topic: the one Monty posted in most recently first, the rest by name. */
export function listGo(topics: GoTopic[], recency: Map<number, number>): GoTopic[] {
  return [...topics].sort((a, b) =>
    (recency.get(b.thread_id) ?? -Infinity) - (recency.get(a.thread_id) ?? -Infinity)
    || byName(a, b))
}

export type Piece = { text: string; entities: Array<{ type: 'text_link'; offset: number; length: number; url: string }> }
/** A line of the reply: a linked topic (`url` set, bulleted), or a plain label (`url` absent). */
export type GoLine = { title: string; url?: string }

/**
 * The reply as messages of at most GO_CHUNK characters: a head line, the
 * lines, and a foot line, split only between whole lines. Entity offsets are
 * UTF-16 units, as Telegram counts them.
 */
export function renderGo(head: string, lines: GoLine[], foot: string): Piece[] {
  const out: Piece[] = []
  let cur: Piece = { text: '', entities: [] }
  const add = (s: string, url?: string) => {
    if (url) cur.entities.push({ type: 'text_link', offset: cur.text.length, length: s.length, url })
    cur.text += s
  }
  const flush = () => {
    cur.text = cur.text.replace(/\n$/, '')
    if (cur.text) out.push(cur)
    cur = { text: '', entities: [] }
  }
  const room = (s: string) => cur.text.length > 0 && cur.text.length + s.length > GO_CHUNK
  add(head + '\n')
  for (const l of lines) {
    const title = l.title.replace(/\s+/g, ' ')
    if (l.url === undefined) {
      if (room(title + '\n')) flush()
      add(title + '\n')
    } else {
      if (room('• ' + title + '\n')) flush()
      add('• ')
      add(title, l.url)
      add('\n')
    }
  }
  if (room(foot)) flush()
  add(foot)
  flush()
  return out
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function echo(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > ECHO_MAX ? `${t.slice(0, ECHO_MAX - 1)}…` : t
}

export type GoDeps = {
  /** Every topic this bridge knows in the chat, read now (topic-titles.ts threads). */
  topics: (chat_id: string) => GoTopic[]
  /** Monty's latest post per topic in the chat (lastMontyPosts). */
  lastPosted: (chat_id: string) => Map<number, number>
  /** Post one message: plain text with entities, link previews off, in the thread, replying to `reply_to`. */
  send: (chat_id: string, text: string, entities: Piece['entities'], thread_id: number | undefined, reply_to: number | undefined) => Promise<void>
  /** One line per command. Counts only. */
  log?: (entry: Record<string, unknown>) => void
  stderr?: (line: string) => void
}

/** Answer his /go. Resolves the result, never rejects. */
export async function runGo(deps: GoDeps, plan: Extract<GoPlan, { kind: 'run' }>): Promise<GoResult> {
  const stderr = deps.stderr ?? ((l: string) => { process.stderr.write(l) })
  const known = deps.topics(plan.chat_id)
  const recency = deps.lastPosted(plan.chat_id)
  const linkable = known.filter(t => topicUrl(plan.chat_id, t.thread_id) != null)
  const toLine = (t: GoTopic): GoLine => ({ title: t.name, url: topicUrl(plan.chat_id, t.thread_id) })
  const foot = `This bridge knows ${plural(known.length, 'topic', 'topics')} in this group. A topic nobody has posted in since its title was learned may be missing or carry an old name.`
  const whole = listGo(linkable, recency).map(toLine)

  let kind: GoResult['kind']
  let chunks: Piece[]
  let matches = 0
  let near = 0
  if (plan.words.length === 0) {
    if (linkable.length === 0) {
      kind = 'empty'
      chunks = renderGo('No topic is known in this group yet.', [], foot)
    } else {
      kind = 'list'
      chunks = renderGo(`Every topic, most recent Monty post first (${plural(linkable.length, 'topic', 'topics')}):`, whole, foot)
    }
  } else {
    const found = findGo(goWords(plan.words.join(' ')), linkable, recency)
    matches = found.matches.length
    near = found.near.length
    if (matches > 0) {
      kind = 'matches'
      const head = found.total > matches
        ? `${found.total} topics match "${echo(plan.typed)}", the best ${matches}:`
        : `${plural(matches, 'topic matches', 'topics match')} "${echo(plan.typed)}":`
      chunks = renderGo(head, found.matches.map(toLine), foot)
    } else {
      kind = 'none'
      const lines: GoLine[] = []
      if (found.near.length > 0) lines.push({ title: 'Did you mean:' }, ...found.near.map(toLine))
      else if (whole.length > 0) lines.push({ title: 'Every topic:' }, ...whole)
      chunks = renderGo(`No topic matches "${echo(plan.typed)}".`, lines, foot)
    }
  }

  let sent = true
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]
    try {
      await deps.send(plan.chat_id, c.text, c.entities, plan.thread_id, i === 0 ? plan.message_id : undefined)
    } catch (err) {
      sent = false
      stderr(`telegram channel: /go post failed: ${err}\n`)
      break
    }
  }
  const result: GoResult = { kind, matches, near, known: known.length, chunks: chunks.length, sent }
  try { deps.log?.({ ts: new Date().toISOString(), command: 'go', ...result, words: plan.words.length }) } catch {}
  return result
}

/**
 * The bot's group `/` menu with /go added and nothing else removed or changed.
 */
export function menuWithGo<T extends { command: string; description: string }>(existing: T[]): Array<T | typeof GO_COMMAND> {
  return existing.some(c => c.command === GO_COMMAND.command) ? [...existing] : [...existing, GO_COMMAND]
}

/**
 * Register /go in the answering bot's group menu. Telegram shows the
 * all_group_chats list in groups when one is set, else the default list. The
 * list the group menu shows today is copied, /go added, and written back to the
 * all_group_chats scope. The private-chat menu is not touched.
 */
export async function registerGoMenu(api: {
  getMyCommands: (o?: { scope?: { type: 'all_group_chats' } }) => Promise<Array<{ command: string; description: string }>>
  setMyCommands: (c: Array<{ command: string; description: string }>, o: { scope: { type: 'all_group_chats' } }) => Promise<unknown>
}): Promise<void> {
  const scope = { type: 'all_group_chats' as const }
  let current = await api.getMyCommands({ scope })
  if (current.length === 0) current = await api.getMyCommands()
  await api.setMyCommands(menuWithGo(current), { scope })
}

/** Whether this bridge's agent is the one that answers /go. */
export function goAnswers(agent: string): boolean {
  return agent === WHO_ANSWERER
}

/** One line per /go in the /go log, counts only. Never throws. */
export function appendGoLog(entry: Record<string, unknown>, file: string = GO_LOG): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(entry) + '\n')
  } catch (e) {
    process.stderr.write(`telegram channel: /go log write failed: ${e}\n`)
  }
}
