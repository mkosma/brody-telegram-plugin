/**
 * The responder stamp: every post of Monty's in a group reaches the session
 * with `responder`, the one agent the fleet response rules say answers it,
 * computed here by the bridge and never by an agent.
 *
 * Brief: agents/Grady/design/BRIEF-bridge-stamps-the-responder-2026-11-29,
 * with its Amendment 1 (the reply check is log-only), and
 * BRIEF-responder-stamp-the-one-open-bot-2026-11-30 (the one open bot), and
 * BRIEF-topic-owners-record-for-the-responder-stamp-2026-11-30 (the owner).
 *
 * WHY. Every open bot receives an untagged post with nothing on the event that
 * says who answers it, so each agent decided from memory, in parallel, and
 * three answered one post in 25 seconds (1879 msg 4867). Response rule 2
 * (FLEET.md) already says who: Vera, where she is open. Where she is excused,
 * Monty ruled on 2026-11-30 (FLEET 40 msg 5169, "88 yes", his yes to Vera's
 * 40 msg 4123): whichever agent the topic is open to treats an untagged post
 * as tagged to itself. Two open bots in one topic is not ruled. In an agent's
 * own topic, an untagged post is that agent's and Vera answers only when
 * tagged (FLEET.md rule 2: 1088 msg 5214, his yes on 40 msg 5219); which
 * topic is whose is the fleet's record, agents/topics/owners.json.
 *
 * THE VALUE. One of:
 *   - the tagged agent, or agents comma-separated in roster order, when the
 *     post tags any (a tag, a reply to that bot's message, or his name for
 *     it, read as group-gate.ts reads a mention);
 *   - `everyone` for his @everyone;
 *   - the topic's owner, when it tags nobody, the owners record names an
 *     owner for that topic, and the owner's bot is open there (not open: the
 *     owner never receives the post, so the rules below decide);
 *   - `Vera` when it tags nobody, no open owner took it, and Vera's bot is
 *     open in that topic (no other bot's access file is read, beyond the
 *     owner's);
 *   - the one agent open there, when it tags nobody, Vera is not open, and
 *     exactly one other roster bot is open in that topic (the 11-30 ruling);
 *   - `none-ruled` when it tags nobody, Vera is not open, and two or more
 *     other roster bots are open there (not ruled), or none is;
 *   - `unknown` when any access file it needed could not be read, when the
 *     owners record could not be read or names an owner off the roster, or
 *     when the roster could not be read and nothing tagged was found. Never a
 *     name on doubt.
 *
 * THE OWNERS RECORD. ~/dev/agents/agents/topics/owners.json on this host
 * (RESPONDER_OWNERS_FILE overrides; RESPONDER_OWNERS_CHECKOUT names the
 * checkout it lives in), read for every untagged post by the same bounded,
 * one-at-a-time subprocess the access files use. Absent from a present
 * checkout (a checkout from before the record) is no owners; any other
 * failure, a missing checkout included, is `unknown`, never "no owners".
 *
 * THE SAME ON EVERY BOT. The value depends on the post, the roster and the
 * roster bots' access files, never on the receiving bot's own presence or
 * settings, so every bridge stamps one post with one value. That is why a
 * bot's own mentionPatterns are not read here (no bridge has any set), and
 * why a bridge reads its own access file the way it reads a peer's.
 *
 * THE ACCESS FILES. Each roster bot's is
 * ~/.claude/channels/telegram-<agent>/access.json on the host its
 * `<AGENT>_HOME` names (agent-homes.env: Maya's is mini, the rest maxi),
 * local or over the mount. Each is read by an abandonable subprocess bounded
 * at ACCESS_TIMEOUT_MS, at most one at a time per bot (a post that arrives
 * while a read is out shares it), so a hung mount costs one stuck `cat` per
 * bot and a bounded wait, never a stuck bridge. Vera's is read first and
 * alone; the others only when she is not open, all at once. Vera's own
 * bridge uses the access it already loaded for hers.
 *
 * THE REPLY CHECK IS LOG-ONLY (Amendment 1). A reply from a bot that is not
 * the responder of the latest untagged post of his in the same topic, within
 * WOULD_REFUSE_WINDOW_MS, that does not reply_to one of the bot's own earlier
 * messages, writes one `would-refuse` line to RESPONDER_LOG and is sent. The
 * bridge cannot tell an answer from an unrelated post in the same topic, so
 * Grady reads these lines against the post log before anything bites.
 *
 * NOT `.jsonl` IN THE POST LOG DIR: `tail-fleet-posts` reads every `*.jsonl`
 * in ~/.agents/telegram-tee as a post log. The log is one file per host, in
 * ~/.claude/logs beside the alert tap log.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { appendFileSync, mkdirSync } from 'fs'
import { homedir, hostname } from 'os'
import { dirname, join } from 'path'
import { bareNamePattern, mentionReason, requireMentionFor, threadKey, type GateMessage, type GroupPolicy } from './group-gate.ts'
import { EVERYONE_RE, fromMonty } from './inbound-gate.ts'
import { spawnOutput, type OutputRunner } from './invite-excuse.ts'
import { botAgent } from './tag-relay.ts'

export const RESPONDER_AGENT = 'Vera'
export const ACCESS_TIMEOUT_MS = 2_000
export const VERA_ACCESS_TIMEOUT_MS = ACCESS_TIMEOUT_MS
export const WOULD_REFUSE_WINDOW_MS = 10 * 60 * 1000
export const RESPONDER_LOG = process.env.TELEGRAM_RESPONDER_LOG ?? join(homedir(), '.claude', 'logs', 'bridge-responder.jsonl')

export type Responder = string

/**
 * A roster bot's access file as this host addresses it: in the tree of the
 * host its `<AGENT>_HOME` names (`<root>/.agents/<Agent>`), else $MAXI's tree,
 * else by host name. RESPONDER_<AGENT>_ACCESS (RESPONDER_VERA_ACCESS for Vera)
 * overrides all three.
 */
export function accessPath(agent: string, host: string, env: Record<string, string | undefined> = process.env): string {
  const override = env[`RESPONDER_${agent.toUpperCase()}_ACCESS`]
  if (override) return override
  const home = /^(.+)\/\.agents\/[^/]+\/?$/.exec(env[`${agent.toUpperCase()}_HOME`] ?? '')
  const root = home ? home[1] : env.MAXI || (host === 'maxi' ? homedir() : '/Volumes/maxi')
  return join(root, '.claude', 'channels', `telegram-${agent.toLowerCase()}`, 'access.json')
}

/** Vera's access file as this host addresses it. */
export function veraAccessPath(host: string, env: Record<string, string | undefined> = process.env): string {
  return accessPath(RESPONDER_AGENT, host, env)
}

export type BotAccess = { groups: Record<string, GroupPolicy> }
export type VeraAccess = BotAccess

export type AccessRead = { ok: true; access: BotAccess } | { ok: false; why: string }
export type VeraRead = AccessRead

/**
 * Reads one bot's access file by a bounded subprocess, at most one at a time:
 * a read asked for while one is still out shares that read and its answer,
 * so a hung mount costs one stuck process, never one per post. Resolves,
 * never rejects.
 */
export function accessReader(deps: { run: OutputRunner; path: string; timeoutMs?: number }) {
  const readOnce = async (): Promise<AccessRead> => {
    let r: { rc: number; stdout: string; stderr: string }
    try {
      r = await deps.run(['/bin/cat', deps.path], deps.timeoutMs ?? ACCESS_TIMEOUT_MS, 1 << 20)
    } catch (e) {
      r = { rc: 127, stdout: '', stderr: String(e) }
    }
    if (r.rc !== 0) return { ok: false, why: r.rc === 124 ? 'timed out' : `cat exited ${r.rc}: ${r.stderr.trim().split('\n')[0] ?? ''}` }
    // A file cut at the bound is not read as the whole file, even where a prefix would parse.
    if (r.truncated) return { ok: false, why: 'the file is over 1 MB' }
    try {
      const parsed = JSON.parse(r.stdout) as { groups?: unknown }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, why: 'it is not a JSON object' }
      const groups = parsed.groups
      return { ok: true, access: { groups: groups && typeof groups === 'object' && !Array.isArray(groups) ? groups as Record<string, GroupPolicy> : {} } }
    } catch (e) {
      return { ok: false, why: e instanceof Error ? e.message : String(e) }
    }
  }
  return oneAtATime(readOnce)
}
export const veraAccessReader = accessReader

/** One read out at a time: a read asked for while one is out shares it and its answer. */
export function oneAtATime<T>(readOnce: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | undefined
  return (): Promise<T> => {
    if (!inFlight) inFlight = readOnce().finally(() => { inFlight = undefined })
    return inFlight
  }
}

/**
 * One accessReader per roster bot, each at its accessPath for this host,
 * made on first use and kept, so each bot's file has at most one read out.
 */
export function accessReaders(deps: { run: OutputRunner; host: string; env?: Record<string, string | undefined>; timeoutMs?: number }) {
  const readers = new Map<string, () => Promise<AccessRead>>()
  return (agent: string): Promise<AccessRead> => {
    let read = readers.get(agent)
    if (!read) {
      read = accessReader({ run: deps.run, path: accessPath(agent, deps.host, deps.env), timeoutMs: deps.timeoutMs })
      readers.set(agent, read)
    }
    return read()
  }
}

let defaultReaders: ((agent: string) => Promise<AccessRead>) | undefined
/** The readers a bridge uses when its caller passes none: this host's paths, the real runner. */
function defaultReadAccess(): (agent: string) => Promise<AccessRead> {
  return defaultReaders ??= accessReaders({ run: spawnOutput, host: hostname().split('.')[0] })
}

/** The owners record: the forum it describes and each listed topic's owner, by thread key. */
export type Owners = { chat_id: string; owners: Record<string, string>; /** Each listed topic's name, by thread key. */ names?: Record<string, string>; /** The thread keys of the topics open to every agent (`open_to_all`), read by one-answer.ts alone. */ openToAll?: string[] }
export type OwnersRead = { ok: true; record: Owners } | { ok: false; why: string }
export const NO_OWNERS: Owners = { chat_id: '', owners: {} }

/** The owners record and the checkout it lives in, as this host addresses them. */
export function ownersPath(env: Record<string, string | undefined> = process.env, home: string = homedir()): { file: string; checkout: string } {
  const file = env.RESPONDER_OWNERS_FILE
  if (file) return { file, checkout: env.RESPONDER_OWNERS_CHECKOUT || dirname(file) }
  const checkout = env.RESPONDER_OWNERS_CHECKOUT || join(home, 'dev', 'agents')
  return { file: join(checkout, 'agents', 'topics', 'owners.json'), checkout }
}

/** Exit 3: the file is absent and the checkout is there (no owners). Anything else nonzero is a failed read. */
const OWNERS_ABSENT_RC = 3
const OWNERS_SH = `if [ -e "$1" ]; then exec /bin/cat -- "$1"; fi; if [ -e "$2/.git" ]; then exit ${OWNERS_ABSENT_RC}; fi; echo "no checkout at $2" >&2; exit 1`

/** The record's text, parsed. A file that is not the record's shape is a failed read, not "no owners". */
export function parseOwners(text: string): OwnersRead {
  let d: unknown
  try {
    d = JSON.parse(text)
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) }
  }
  if (d === null || typeof d !== 'object' || Array.isArray(d)) return { ok: false, why: 'it is not a JSON object' }
  const { chat_id, topics } = d as { chat_id?: unknown; topics?: unknown }
  if (typeof chat_id !== 'string' || !chat_id) return { ok: false, why: 'it has no chat_id' }
  if (topics === null || typeof topics !== 'object' || Array.isArray(topics)) return { ok: false, why: 'its topics is not an object' }
  const owners: Record<string, string> = {}
  const names: Record<string, string> = {}
  const open: string[] = []
  for (const [thread, row] of Object.entries(topics as Record<string, unknown>)) {
    const { owner, name, open_to_all } = (row ?? {}) as { owner?: unknown; name?: unknown; open_to_all?: unknown }
    if (open_to_all === true) open.push(thread)
    if (typeof name === 'string' && name) names[thread] = name
    if (owner === undefined || owner === null || owner === '') continue
    if (typeof owner !== 'string') return { ok: false, why: `topic ${thread}'s owner is not a name` }
    owners[thread] = owner
  }
  return { ok: true, record: { chat_id, owners, names, ...(open.length > 0 ? { openToAll: open } : {}) } }
}

/**
 * Reads a record kept in the agents checkout by a bounded subprocess, at most
 * one at a time, as accessReader reads an access file. `absent` is its answer
 * for a file that is not there in a checkout that is. Resolves, never rejects.
 */
export function recordReader<T extends { ok: true }>(
  deps: { run: OutputRunner; file: string; checkout: string; timeoutMs?: number },
  record: { what: string; absent: T; parse: (text: string) => T | { ok: false; why: string } },
): () => Promise<T | { ok: false; why: string }> {
  const readOnce = async (): Promise<T | { ok: false; why: string }> => {
    let r: { rc: number; stdout: string; stderr: string; truncated?: boolean }
    try {
      r = await deps.run(['/bin/sh', '-c', OWNERS_SH, 'owners', deps.file, deps.checkout], deps.timeoutMs ?? ACCESS_TIMEOUT_MS, 1 << 20)
    } catch (e) {
      r = { rc: 127, stdout: '', stderr: String(e) }
    }
    if (r.rc === OWNERS_ABSENT_RC) return record.absent
    if (r.rc !== 0) return { ok: false, why: r.rc === 124 ? 'timed out' : `read exited ${r.rc}: ${r.stderr.trim().split('\n')[0] ?? ''}` }
    if (r.truncated) return { ok: false, why: `the ${record.what} file is over 1 MB` }
    return record.parse(r.stdout)
  }
  return oneAtATime(readOnce)
}

/** Reads the owners record (recordReader). No file is no owners. */
export function ownersReader(deps: { run: OutputRunner; file: string; checkout: string; timeoutMs?: number }): () => Promise<OwnersRead> {
  return recordReader(deps, { what: 'owners', absent: { ok: true, record: NO_OWNERS }, parse: parseOwners })
}

let defaultOwners: (() => Promise<OwnersRead>) | undefined
/** The owners reader a bridge uses when its caller passes none: this host's checkout, the real runner. */
function defaultReadOwners(): () => Promise<OwnersRead> {
  return defaultOwners ??= ownersReader({ run: spawnOutput, ...ownersPath() })
}

/** The owner the record names for this topic of this chat, if any. General is `general`. */
export function ownerOf(record: Owners, chat_id: number | string, threadId: number | undefined): string | undefined {
  if (String(chat_id) !== record.chat_id) return undefined
  return record.owners[threadKey(threadId)]
}

/** Does the record open this topic to every agent? Its owner is still who answers an untagged post there. */
export function openToAll(record: Owners, chat_id: number | string, threadId: number | undefined): boolean {
  return String(chat_id) === record.chat_id && record.openToAll?.includes(threadKey(threadId)) === true
}

/** Is this bot open (hears every post) in this topic, by its access, decided as its gate decides it? */
export function botOpen(access: BotAccess, chat: { id: number | string; is_forum?: boolean }, threadId: number | undefined, senderId: string): boolean {
  const policy = access.groups[String(chat.id)]
  if (!policy) return false
  const allow = policy.allowFrom ?? []
  if (allow.length > 0 && !allow.includes(senderId)) return false
  return !requireMentionFor(policy, threadId, chat.is_forum === true)
}

export type TagsInput = {
  message: GateMessage | undefined
  /** The roster, or undefined when it could not be read. */
  roster: string[] | undefined
  /** This bridge's agent and bot, so a tag of this bot is found without the roster. */
  ownAgent: string
  ownBot: string
}

/**
 * The agents a post of Monty's tags, in roster order, with any agent found
 * outside the roster (a `MK_<Name>Bot` tag or reply) after them. Each is read
 * by mentionReason, the gate's own test, as that agent's bridge would read it.
 */
export function taggedAgents(p: TagsInput): string[] {
  const text = p.message?.text ?? p.message?.caption ?? ''
  const entities = p.message?.entities ?? p.message?.caption_entities ?? []
  const named = new Set<string>()
  for (const e of entities) {
    if (e.type === 'mention') {
      const a = botAgent(text.slice(e.offset + 1, e.offset + e.length))
      if (a) named.add(a)
    }
  }
  const replied = p.message?.reply_to_message?.from?.username
  if (replied) { const a = botAgent(replied); if (a) named.add(a) }

  const candidates: Array<{ agent: string; bot: string }> = []
  const seen = new Set<string>()
  const add = (agent: string, bot: string) => {
    if (seen.has(agent)) return
    seen.add(agent)
    candidates.push({ agent, bot })
  }
  for (const a of p.roster ?? []) add(a, a === p.ownAgent && p.ownBot ? p.ownBot : `MK_${a}Bot`)
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(p.ownAgent)) add(p.ownAgent, p.ownBot || `MK_${p.ownAgent}Bot`)
  for (const a of named) add(a, `MK_${a}Bot`)

  return candidates.filter(c => mentionReason(p.message, c.bot, undefined, c.agent, true) !== undefined).map(c => c.agent)
}

export type ResponderInput = {
  from: { id: number; is_bot?: boolean } | undefined
  chat: { id: number | string; type?: string; is_forum?: boolean } | undefined
  message: GateMessage | undefined
  /** Monty's ids: this bridge's top-level allowFrom. */
  allowFrom: string[]
  roster: string[] | undefined
  ownAgent: string
  ownBot: string
  /** Vera's access, read now. Called only for a post that tags nobody. */
  readVera: () => Promise<AccessRead>
  /**
   * Another roster bot's access, read now. Called only for a post that tags
   * nobody where Vera is not open. Absent: this host's files, read by
   * accessReaders with the real runner.
   */
  readAccess?: (agent: string) => Promise<AccessRead>
  /**
   * The topic owners record, read now. Called only for a post that tags
   * nobody. Absent: this host's checkout, read by ownersReader with the real
   * runner.
   */
  readOwners?: () => Promise<OwnersRead>
}

export type ResponderResult = {
  responder: Responder
  /** True when the post tags an agent or everyone: the reply check never applies. */
  tagged: boolean
  /** Why it is unknown, for the log. */
  why?: string
}

/** The responder for one group post, or undefined for a post that is not Monty's in a group. Never rejects. */
export async function responderFor(p: ResponderInput): Promise<ResponderResult | undefined> {
  if (p.chat?.type !== 'group' && p.chat?.type !== 'supergroup') return undefined
  if (!fromMonty(p.allowFrom, p.from)) return undefined
  const text = p.message?.text ?? p.message?.caption ?? ''
  if (EVERYONE_RE.test(text)) return { responder: 'everyone', tagged: true }
  const tags = taggedAgents(p)
  if (tags.length > 0) return { responder: tags.join(','), tagged: true }
  if (!p.roster) return { responder: 'unknown', tagged: false, why: 'the roster ($FLEET_HANDOFF_AGENTS) could not be read' }
  const settle = async <T,>(read: () => Promise<T | { ok: false; why: string }>): Promise<T | { ok: false; why: string }> => {
    try {
      return await read()
    } catch (e) {
      return { ok: false, why: String(e) }
    }
  }
  const thread = p.message?.message_thread_id
  const sender = String(p.from!.id)
  const readAccess = p.readAccess ?? defaultReadAccess()

  // The topic's owner, when its bot is open here (FLEET.md rule 2, 1088 msg 5214).
  const owners = await settle<OwnersRead>(p.readOwners ?? defaultReadOwners())
  if (!owners.ok) return { responder: 'unknown', tagged: false, why: `the topic owners record could not be read: ${owners.why}` }
  const owner = ownerOf(owners.record, p.chat!.id, thread)
  if (owner) {
    if (!p.roster.includes(owner)) return { responder: 'unknown', tagged: false, why: `the topic owners record names ${owner}, who is not on the roster` }
    const ownerRead = await settle<AccessRead>(owner === RESPONDER_AGENT ? p.readVera : () => readAccess(owner))
    if (!ownerRead.ok) return { responder: 'unknown', tagged: false, why: `${owner}'s access file could not be read: ${ownerRead.why}` }
    if (botOpen(ownerRead.access, p.chat!, thread, sender)) return { responder: owner, tagged: false }
  }

  const read = await settle<AccessRead>(p.readVera)
  if (!read.ok) return { responder: 'unknown', tagged: false, why: `Vera's access file could not be read: ${read.why}` }
  if (botOpen(read.access, p.chat!, thread, sender)) return { responder: RESPONDER_AGENT, tagged: false }

  // Vera is not open here: the one roster bot open here answers (40 msg 5169).
  const others = p.roster.filter(a => a !== RESPONDER_AGENT)
  const reads = await Promise.all(others.map(a => settle<AccessRead>(() => readAccess(a))))
  const unreadable = others.flatMap((a, i) => { const r = reads[i]; return r.ok ? [] : [`${a}'s access file could not be read: ${r.why}`] })
  if (unreadable.length > 0) return { responder: 'unknown', tagged: false, why: unreadable.join('; ') }
  const open = others.filter((_, i) => { const r = reads[i]; return r.ok && botOpen(r.access, p.chat!, thread, sender) })
  if (open.length === 1) return { responder: open[0], tagged: false }
  return { responder: 'none-ruled', tagged: false }
}

/** A responder that names agents, as opposed to `everyone`, `none-ruled` or `unknown`. */
export function namesAgents(responder: Responder): string[] {
  if (responder === 'everyone' || responder === 'none-ruled' || responder === 'unknown') return []
  return responder.split(',').filter(Boolean)
}

type Latest = { message_id: number; at: number; responder: Responder; tagged: boolean }

/** The latest post of Monty's in each topic, with its responder. In memory only: a restart forgets it. */
export class TopicPosts {
  private latest = new Map<string, Latest>()
  constructor(private max = 1000) {}

  private key(chat_id: string | number, thread: number | undefined): string {
    return `${chat_id}:${threadKey(thread)}`
  }

  note(chat_id: string | number, thread: number | undefined, post: Latest): void {
    const k = this.key(chat_id, thread)
    const prev = this.latest.get(k)
    if (prev && prev.message_id > post.message_id) return
    this.latest.delete(k)
    this.latest.set(k, post)
    if (this.latest.size > this.max) this.latest.delete(this.latest.keys().next().value!)
  }

  get(chat_id: string | number, thread: number | undefined): Latest | undefined {
    return this.latest.get(this.key(chat_id, thread))
  }
}

export type WouldRefuseInput = {
  agent: string
  bot: string
  chat_id: string
  thread: number | undefined
  reply_to: number | undefined
  text: string
  now: number
  /** Is this message one of this bot's own sent messages? */
  ownMessage: (chat_id: string, message_id: number) => boolean
}

/**
 * The `would-refuse` line for a reply, or undefined when the reply is one the
 * check would let go. Amendment 1: the caller logs it and sends the reply.
 */
export function wouldRefuse(posts: TopicPosts, r: WouldRefuseInput): Record<string, unknown> | undefined {
  const post = posts.get(r.chat_id, r.thread)
  if (!post || post.tagged) return undefined
  if (r.now - post.at > WOULD_REFUSE_WINDOW_MS) return undefined
  const names = namesAgents(post.responder)
  if (names.length === 0 || names.includes(r.agent)) return undefined
  if (r.reply_to != null && r.ownMessage(r.chat_id, r.reply_to)) return undefined
  return {
    ts: new Date(r.now).toISOString(),
    kind: 'would-refuse',
    bot: r.bot || null,
    agent: r.agent,
    chat_id: r.chat_id,
    thread: threadKey(r.thread),
    message_id: post.message_id,
    responder: post.responder,
    ...(r.reply_to != null ? { reply_to: r.reply_to } : {}),
    text: [...(r.text ?? '')].slice(0, 80).join(''),
  }
}

/** One line to the responder log. A failed write is one stderr line and never touches the send. */
export function appendResponderLog(entry: Record<string, unknown>, file: string = RESPONDER_LOG, stderr: (s: string) => void = s => { process.stderr.write(s) }): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(entry) + '\n')
  } catch (e) {
    stderr(`telegram channel: responder log write failed: ${e}\n`)
  }
}
