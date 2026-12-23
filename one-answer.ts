/**
 * One answer in another agent's topic, then the work moves.
 *
 * Briefs: agents/Grady/design/BRIEF-one-answer-in-another-agents-topic-2026-12-22,
 * BRIEF-one-answer-two-more-ways-in-2026-12-22 (an order given in another
 * topic, and a topic open to all), and
 * BRIEF-a-breakdown-lets-werner-through-the-topic-gate-2026-12-23.
 * Monty's rules: FLEET 9648 msg 11743 (2026-12-17); his ask, 1656 msg 13076.
 *
 * WHY. He asks wherever he is, the agent answers there, and nothing moved the
 * work: the bridge's note came back after the post was out, and one naming of
 * an agent read as a standing invitation for 24 hours (1660, five posts).
 *
 * THIS RUNS BEFORE ANYTHING IS SENT AND CAN REFUSE (outbound.ts, runReply). It
 * covers a reply into a topic agents/topics/owners.json gives to another
 * agent. The reply goes through when any one of these holds, in this order, but
 * that 6 is asked before 3, so that a post it lets through spends no ask:
 *   1. the topic has no owner on record, is open to all on record, or is this agent's;
 *   2. it is at most two lines with a link to another topic (pointsElsewhere),
 *      and carries no file;
 *   3. Monty asked this agent here since its last full post in the topic,
 *      within 24 hours: tagged it (his @everyone tags all), named it, replied
 *      to one of its messages, tapped a button on one, or reacted to one; or,
 *      in any topic of the group, tagged, named or replied to it, or called
 *      everyone, in a post that names this topic (namesTopic, namesAgent);
 *   4. the owner's agent named this agent there since that post, within 24 hours;
 *   5. the owner has welcomed this agent there, unexpired (welcome-agent-to-topic);
 *   6. this agent is Werner, a breakdown watch is open on this topic, and its
 *      newest signal is under 24 hours old. An open watch alone is not enough:
 *      no watch ends by itself, so most topics have one. Any number of posts.
 * Otherwise nothing is sent, and the tool's error says where the post goes.
 * Sending the same again is held again. There is no override.
 *
 * A FULL POST is a delivered post by this agent's bot in the topic that rule 2
 * would not have passed. One reply is one post, however many parts it was split
 * into. An edit is no post. A line the bridge itself wrote (an /invite answer,
 * the answer at the usage limit) is marked `by_bridge` in the post log and is
 * not the agent's post: it never spends the agent's one answer. Nor does a post
 * rule 6 let through, marked `in_breakdown` there (outbound.ts).
 *
 * WHEN IT CANNOT TELL, THE REPLY GOES OUT, with one line on stderr: the owners
 * record, the post logs, the welcome record or, for Werner, the breakdown
 * watch's record unreadable, cut or late, or anything here throwing. A watch
 * record that cannot be read matters only where the other five would hold. The
 * whole check has one bound, ACCESS_TIMEOUT_MS.
 *
 * TWO REPLIES SECONDS APART. The log line of the first may not be written when
 * the second is checked, or the first may still be on its way out. So a full
 * post is taken down in memory (OwnPosts) in the same step that lets it
 * through, and removed only when nothing of it was delivered.
 *
 * REACTIONS. The post log's reaction line names no topic, so the logs are read
 * for every topic, and a reaction counts here when the message it is on is this
 * bot's own message in this topic. The line is written by the peer bots, which
 * are sent every reaction in the group (own-sent.ts).
 *
 * THE WELCOME RECORD is in the owner's own home, on the owner's host:
 * <OWNER>_HOME/state/topic-welcomes.json, written only by the owner's session.
 * Another host reads it over the mount, by a bounded subprocess, as the access
 * files are read (responder.ts).
 *
 * THE WATCH RECORD is breakdown-watch.json beside the post logs on maxi, where
 * Werner runs, written only by bring-werner-to-a-breakdown (monty-ops). Each
 * run of it writes the whole file, so a missing one is a failed read.
 *
 * EVERY HOLD is one line in this bot's post log, dir "held", type "hold", which
 * `tail-fleet-posts --holds` reads from both hosts.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { WATCH_AGENT, WATCH_FILE, watchKey } from './breakdown-kick.ts'
import { threadKey } from './group-gate.ts'
import { EVERYONE_RE } from './inbound-gate.ts'
import type { OutputRunner } from './invite-excuse.ts'
import type { NotePost } from './outbound.ts'
import { parsePeerRecords, PEER_READ_MAX_CHARS, TAIL_FLEET_POSTS_BIN, topicKey } from './peer-posts.ts'
import { isGroupChatId, safeTee, type Tee } from './post-log.ts'
import { inTopic, isPost, pointsElsewhere, RECENT_MS, summons, type LogRecord, type NoteDeps } from './post-notes.ts'
import { ACCESS_TIMEOUT_MS, oneAtATime, openToAll, ownerOf, type Owners, type OwnersRead } from './responder.ts'
import { botAgent } from './tag-relay.ts'

/** One full post of this agent's. No id: it was let through and is still on its way out. */
type OwnPost = { id?: number; at: number }

/** This bridge's own full posts, as it let them through. In memory only: the post log holds them after a restart. */
export class OwnPosts {
  private posts = new Map<string, OwnPost[]>()
  constructor(private now: () => number = Date.now) {}

  get(chat_id: string, thread_id: number | undefined): OwnPost[] {
    return this.posts.get(topicKey(chat_id, thread_id)) ?? []
  }

  /** Take a post down as it is let through. The returned function is told the ids delivered; none, and the post never was. */
  take(chat_id: string, thread_id: number | undefined): (ids: number[]) => void {
    const key = topicKey(chat_id, thread_id)
    const post: OwnPost = { at: this.now() }
    const recent = this.get(chat_id, thread_id).filter(p => post.at - p.at <= RECENT_MS)
    this.posts.set(key, [...recent, post])
    return ids => {
      if (ids.length > 0) post.id = Math.max(...ids)
      else this.posts.set(key, (this.posts.get(key) ?? []).filter(p => p !== post))
    }
  }
}

export type WelcomeRead = { ok: true; until?: number } | { ok: false; why: string }

/** The time of the newest breakdown signal of the watch open on a topic; none, and no watch is open there. */
export type SignalRead = { ok: true; at?: number } | { ok: false; why: string }

export type CheckDeps = Pick<NoteDeps, 'access' | 'agent' | 'bot' | 'roster' | 'ownMessage'> & {
  /** The topic owners record, read now (responder.ts, ownersReader). */
  readOwners: () => Promise<OwnersRead>
  /** The last 24 hours of every topic, every bot's, or undefined when they could not be read whole. */
  recent: () => Promise<LogRecord[] | undefined>
  /** The topic of one of this bot's own messages, when it is known (own-sent.ts). */
  ownThread: (chat_id: string, message_id: number) => number | undefined
  /** Until when the owner has welcomed this agent into the topic, by the owner's record. */
  welcome: (owner: string, thread_id: number | undefined, agent: string) => Promise<WelcomeRead>
  /** The breakdown watch on a topic, by the watch's own record. Asked for Werner only. */
  signal: (chat_id: string, thread_id: number | undefined) => Promise<SignalRead>
  own: OwnPosts
  /** The post log, for a hold. */
  tee?: Tee
  timeoutMs?: number
  now?: () => number
  stderr?: (line: string) => void
}

/** What the check found. `held` is the refusal; without it the reply goes out. */
export type ReplyCheck = {
  /** Why it goes: no owner or its own topic, a pointer, asked in, welcomed, Werner in a breakdown, or the check could not tell. `held` is this check's or work-home.ts's. */
  why: 'open' | 'pointer' | 'asked' | 'welcome' | 'breakdown' | 'unknown' | 'held'
  /** The topic's owner on record, when it was read. */
  owner?: string
  held?: string
  /** The one line on the result of the agent's one post in another agent's topic. */
  line?: string
  /** Told the ids that were delivered, once the send is over. */
  done?: (ids: number[]) => void
}

export const escaped = (words: string): string => words.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')

/**
 * Does this text name the topic? By its full name, when that is more than one
 * word ("Maya R&D"); or by its name, or what is left of it after its owner's
 * ("R&D"), with "channel", "topic" or "chat" after it ("Vera's channel"). A
 * one-word name alone never does: "Today" and "Page" are words he uses.
 */
export function namesTopic(text: string, name: string, owner: string): boolean {
  const said = (words: string, after = '') =>
    new RegExp(`(?<![\\p{L}\\p{N}_])${escaped(words)}${after}(?![\\p{L}\\p{N}_])`, 'iu').test(text)
  if (/\s/.test(name.trim()) && said(name)) return true
  const names = name.startsWith(`${owner} `) ? [name, name.slice(owner.length)] : [name]
  return names.some(n => n.trim() !== '' && said(n, "(?:['’]s?)?\\s+(?:channel|topic|chat)"))
}

/**
 * Does a post that names the topic name this agent? As a whole word, in the
 * name's own case or in all capitals ("TAKE THIS TO THE R&D CHANNEL GRADY"),
 * and beside a capitalized word too, which the bridge's name rule
 * (group-gate.ts) can read as a person's full name. Grady's ruling,
 * 2026-12-22: the post must also name the topic and buys one post, so a wrong
 * match costs little. For an order given in another topic only.
 */
export function namesAgent(text: string, agent: string): boolean {
  return new RegExp(`(?<![\\w@])(?:${agent}|${agent.toUpperCase()})(?!\\w)`).test(text)
}

/** The agent's own topic: the one with its name, else one it owns whose name begins with it ("Maya R&D"). */
export function ownTopic(record: Owners, agent: string): { name: string; thread: string } | undefined {
  const topics = Object.entries(record.names ?? {}).map(([thread, name]) => ({ thread, name }))
  return topics.find(t => t.name === agent)
    ?? topics.find(t => record.owners[t.thread] === agent && t.name.startsWith(`${agent} `))
}

const topicWords = (t: ReturnType<typeof ownTopic>): string =>
  t ? `your own topic (${t.name}, message_thread_id ${t.thread})` : 'your own topic'

export const firstPostLine = (owner: string, mine: ReturnType<typeof ownTopic>): string =>
  `This is your one post in ${owner}'s topic; the next goes in ${topicWords(mine)}, so say so there with the link.`

export const heldText = (owner: string, mine: ReturnType<typeof ownTopic>, posted: boolean): string =>
  `This is ${owner}'s topic and ${posted ? 'you have had your one answer here' : `neither Monty nor ${owner} has asked you in here in the last 24 hours`}, so nothing was sent. `
  + `Post it in ${topicWords(mine)} and leave one line with the link here, or ask ${owner} to welcome you. Sending the same thing again will be held again.`

/** The reader behind CheckDeps.recent: the fleet's one reader of the post logs, bounded as the notes' read is. */
export function recentPostsReader(deps: { run: OutputRunner; bin?: string; timeoutMs?: number; now?: () => number }): CheckDeps['recent'] {
  return async () => {
    const since = new Date((deps.now ?? Date.now)() - RECENT_MS).toISOString()
    const r = await deps.run([deps.bin ?? TAIL_FLEET_POSTS_BIN, '--json', '--since', since], deps.timeoutMs ?? ACCESS_TIMEOUT_MS, PEER_READ_MAX_CHARS)
    return r.rc !== 0 || r.truncated ? undefined : parsePeerRecords(r.stdout) as LogRecord[]
  }
}

/** Exit 3: no record in a home that is there, so nobody is welcomed. A home that is not there is a failed read. */
const WELCOME_ABSENT_RC = 3
const WELCOME_SH = `f="$1/state/topic-welcomes.json"; if [ -e "$f" ]; then exec /bin/cat -- "$f"; fi; if [ -d "$1" ]; then exit ${WELCOME_ABSENT_RC}; fi; echo "no home at $1" >&2; exit 1`

/** Reads an owner's welcome record by a bounded subprocess, at most one at a time per owner. */
export function welcomeReader(deps: { run: OutputRunner; homes?: Record<string, string | undefined>; timeoutMs?: number }): CheckDeps['welcome'] {
  const homes = deps.homes ?? process.env
  const readers = new Map<string, () => ReturnType<OutputRunner>>()
  return async (owner, thread_id, agent) => {
    const home = homes[`${owner.toUpperCase()}_HOME`]
    if (!home) return { ok: false, why: `${owner}'s home is not known here` }
    let read = readers.get(home)
    if (!read) {
      read = oneAtATime(() => deps.run(['/bin/sh', '-c', WELCOME_SH, 'welcome', home], deps.timeoutMs ?? ACCESS_TIMEOUT_MS, 1 << 20))
      readers.set(home, read)
    }
    const r = await read()
    if (r.rc === WELCOME_ABSENT_RC) return { ok: true }
    if (r.rc !== 0) return { ok: false, why: r.rc === 124 ? 'timed out' : `read exited ${r.rc}: ${r.stderr.trim().split('\n')[0] ?? ''}` }
    if (r.truncated) return { ok: false, why: 'it is over 1 MB' }
    try {
      const rows = (JSON.parse(r.stdout) as { welcomes?: unknown } | null)?.welcomes
      if (!Array.isArray(rows)) return { ok: false, why: 'it has no welcomes list' }
      const untils = rows
        .filter(w => w?.agent === agent && String(w.topic) === String(thread_id))
        .map(w => Date.parse(String(w.until)))
      if (untils.some(u => !Number.isFinite(u))) return { ok: false, why: 'a welcome in it has no end' }
      return untils.length > 0 ? { ok: true, until: Math.max(...untils) } : { ok: true }
    } catch (e) {
      return { ok: false, why: e instanceof Error ? e.message : String(e) }
    }
  }
}

/** Reads the breakdown watch's record by a bounded subprocess, at most one at a time. */
export function signalReader(deps: { run: OutputRunner; file?: string; timeoutMs?: number }): CheckDeps['signal'] {
  const read = oneAtATime(() => deps.run(['/bin/cat', '--', deps.file ?? WATCH_FILE], deps.timeoutMs ?? ACCESS_TIMEOUT_MS, PEER_READ_MAX_CHARS))
  return async (chat_id, thread_id) => {
    const r = await read()
    if (r.rc !== 0) return { ok: false, why: r.rc === 124 ? 'timed out' : `read exited ${r.rc}: ${r.stderr.trim().split('\n')[0] ?? ''}` }
    if (r.truncated) return { ok: false, why: 'it is over 4 MB' }
    try {
      const watches = (JSON.parse(r.stdout) as { watches?: unknown } | null)?.watches
      if (!watches || typeof watches !== 'object') return { ok: false, why: 'it has no watches' }
      const key = watchKey(chat_id, thread_id)
      if (!Object.hasOwn(watches, key)) return { ok: true }
      const at = Date.parse(String((watches as Record<string, { window_from?: unknown } | null>)[key]?.window_from))
      return Number.isFinite(at) ? { ok: true, at } : { ok: false, why: 'the watch on this topic has no signal time' }
    } catch (e) {
      return { ok: false, why: e instanceof Error ? e.message : String(e) }
    }
  }
}

type Event = { id?: number; at: number }

/** After every one of this agent's full posts: by message id where both have one, else by time. */
const afterAll = (e: Event, own: OwnPost[]): boolean =>
  own.every(o => (e.id !== undefined && o.id !== undefined ? e.id > o.id : e.at > o.at))

/** Asked since the last full post, asked only before it, or not asked in 24 hours. */
type Asked = 'since' | 'before' | 'no'

/** What the records say of rules 3 and 4, for a reply by this agent now. `topic` is the topic's name on record. */
export function askedIn(deps: CheckDeps, post: NotePost, owner: string, topic: string | undefined, records: LogRecord[], now: number): { posted: boolean; monty: Asked; owner: Asked } {
  const { chat_id, thread_id } = post
  const bot = deps.bot().toLowerCase()
  const monty = deps.access().allowFrom
  const at = (e: LogRecord) => Date.parse(String(e.ts))
  const recent = records.filter(e => String(e.chat_id) === chat_id && now - at(e) <= RECENT_MS)
  const here = recent.filter(e => inTopic(e, chat_id, thread_id))
  const mine = here.filter(isPost).filter(e => e.dir === 'out' && typeof e.bot === 'string' && e.bot.toLowerCase() === bot)
  const mineIds = new Set(mine.map(e => e.message_id))
  const ownMessage = (c: string, m: number) => mineIds.has(m) || deps.ownMessage(c, m)
  const reads = { ...deps, ownMessage }

  const own: OwnPost[] = [
    ...mine
      .filter(e => e.edit !== true && e.by_bridge !== true && e.in_breakdown !== true && !pointsElsewhere({ chat_id, thread_id, text: String(e.text ?? '') }))
      .map(e => ({ id: e.message_id, at: at(e) })),
    ...deps.own.get(chat_id, thread_id).filter(p => now - p.at <= RECENT_MS),
  ]

  // Rule 3: his posts, his taps and his reactions, each to or on a message of this agent's.
  // A post of his in another topic counts when it names this one: he sent the agent here.
  const asks: Event[] = []
  for (const e of recent) {
    if (e.dir !== 'in') continue
    if (e.type === 'tap') {
      if (inTopic(e, chat_id, thread_id) && monty.includes(String(e.user_id)) && typeof e.tap_on === 'number' && ownMessage(chat_id, e.tap_on)) asks.push({ at: at(e) })
    } else if (e.type === 'reaction') {
      const on = e.reaction_to
      if (e.action !== 'added' || typeof on !== 'number' || !monty.includes(String(e.user_id))) continue
      if (!mineIds.has(on) && !(deps.ownMessage(chat_id, on) && deps.ownThread(chat_id, on) === thread_id)) continue
      // Telegram gives his reaction to the second. Its end is taken, so one in the same second as the post is after it.
      const reacted = Date.parse(String(e.reacted_at))
      asks.push({ at: Number.isFinite(reacted) ? reacted + 999 : at(e) })
    } else if (isPost(e) && e.from_is_bot !== true && monty.includes(String(e.from_id))) {
      const text = String(e.text ?? '')
      const elsewhere = !inTopic(e, chat_id, thread_id)
      if (elsewhere && !(topic && namesTopic(text, topic, owner))) continue
      if (EVERYONE_RE.test(text) || summons(reads, post, e) || (elsewhere && namesAgent(text, deps.agent))) asks.push({ id: e.message_id, at: at(e) })
    }
  }

  // Rule 4: the owner's posts that name this agent, as each now stands. A reply alone names nobody.
  const theirs = new Map<number, LogRecord & { message_id: number }>()
  for (const e of here.filter(isPost)) {
    if (e.dir === 'out' && typeof e.bot === 'string' && botAgent(e.bot) === owner) theirs.set(e.message_id, e)
  }
  const named = [...theirs.values()]
    .filter(e => summons(reads, post, { ...e, reply_to: null }))
    .map(e => ({ id: e.message_id, at: at(e) }))

  const since = (events: Event[]): Asked => (events.some(e => afterAll(e, own)) ? 'since' : events.length > 0 ? 'before' : 'no')
  return { posted: own.length > 0, monty: since(asks), owner: since(named) }
}

const ASKED_WORDS: Record<Asked, string> = { since: 'since its last full post', before: 'only before its last full post', no: 'not in 24 hours' }

/**
 * The check on one reply, before it is sent. Never throws and never takes
 * longer than its bound: a reply it cannot decide goes out.
 */
export async function checkReply(deps: CheckDeps, post: NotePost): Promise<ReplyCheck> {
  // An agent with no verified name cannot be told apart from the owner.
  if (!isGroupChatId(post.chat_id) || !/^[A-Za-z][A-Za-z0-9]*$/.test(deps.agent)) return { why: 'open' }
  const { chat_id, thread_id } = post
  const pointer = !post.files && pointsElsewhere(post)
  const bound = deps.timeoutMs ?? ACCESS_TIMEOUT_MS
  let owner: string | undefined
  const unknown = (why: string): ReplyCheck => {
    const stderr = deps.stderr ?? ((l: string) => { process.stderr.write(l) })
    stderr(`telegram channel: the one-answer check could not tell, so the reply goes out: ${why}\n`)
    return { why: 'unknown', owner, ...(pointer ? {} : { done: deps.own.take(chat_id, thread_id) }) }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), bound) })
    const owners = await Promise.race([deps.readOwners(), late])
    if (owners === 'late') return unknown(`the topic owners record was not read in ${bound}ms`)
    if (!owners.ok) return unknown(`the topic owners record could not be read: ${owners.why}`)
    if (openToAll(owners.record, chat_id, thread_id)) return { why: 'open' }
    owner = ownerOf(owners.record, chat_id, thread_id)
    if (!owner || owner === deps.agent) return { why: 'open', owner }
    if (pointer) return { why: 'pointer', owner }
    if (!deps.bot()) return unknown('this bot does not know its own username yet')

    const reading = Promise.all([deps.recent(), deps.welcome(owner, thread_id, deps.agent)])
    // Rule 6, for Werner only, read beside the other two. Unread, the other ways are still asked.
    let signal: SignalRead | undefined
    if (deps.agent === WATCH_AGENT) {
      reading.catch(() => {}) // It is awaited below; until then its failure is nobody's.
      const watch = deps.signal(chat_id, thread_id).catch((err): SignalRead => ({ ok: false, why: String(err) }))
      const read = await Promise.race([watch, late])
      signal = read === 'late' ? { ok: false, why: `it was not read in ${bound}ms` } : read
      if (signal.ok && signal.at !== undefined && (deps.now ?? Date.now)() - signal.at < RECENT_MS) return { why: 'breakdown', owner }
    }

    const reads = await Promise.race([reading, late])
    if (reads === 'late') return unknown(`the post logs and the welcome record were not read in ${bound}ms`)
    const [records, welcome] = reads
    const now = (deps.now ?? Date.now)()
    const welcomed = welcome.ok && welcome.until !== undefined && welcome.until > now
    if (!records && !welcomed) return unknown('the post logs could not be read')

    // Nothing waits from here to the return, so two replies checked at once cannot both take the one post.
    const mine = ownTopic(owners.record, deps.agent)
    const asked = askedIn(deps, post, owner, owners.record.names?.[threadKey(thread_id)], records ?? [], now)
    if (asked.monty === 'since' || asked.owner === 'since') {
      // For a welcomed agent the line would not be so: its next post may go here too.
      return { why: 'asked', owner, ...(welcomed ? {} : { line: firstPostLine(owner, mine) }), done: deps.own.take(chat_id, thread_id) }
    }
    if (welcomed) return { why: 'welcome', owner, done: deps.own.take(chat_id, thread_id) }
    if (!welcome.ok) return unknown(`${owner}'s welcome record could not be read: ${welcome.why}`)
    if (signal && !signal.ok) return unknown(`the breakdown watch's record could not be read: ${signal.why}`)

    safeTee(deps.tee, {
      ts: new Date(now).toISOString(),
      dir: 'held',
      type: 'hold',
      chat_id,
      thread_id: thread_id ?? null,
      agent: deps.agent,
      owner,
      failed: {
        2: post.files ? 'it carries a file' : 'not two lines with a link to another topic',
        3: `Monty asked: ${ASKED_WORDS[asked.monty]}`,
        4: `${owner} named it: ${ASKED_WORDS[asked.owner]}`,
        5: welcome.until === undefined ? 'no welcome' : 'the welcome is over',
        ...(signal ? { 6: signal.at === undefined ? 'no breakdown watch here' : 'the newest breakdown signal is 24 hours old or more' } : {}),
      },
      text: [...post.text].slice(0, 80).join(''),
    })
    return { why: 'held', owner, held: heldText(owner, mine, asked.posted) }
  } catch (err) {
    return unknown(String(err))
  } finally {
    clearTimeout(timer)
  }
}
