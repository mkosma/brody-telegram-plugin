/**
 * The responder stamp: every post of Monty's in a group reaches the session
 * with `responder`, the one agent the fleet response rules say answers it,
 * computed here by the bridge and never by an agent.
 *
 * Brief: agents/Grady/design/BRIEF-bridge-stamps-the-responder-2026-11-29,
 * with its Amendment 1 (the reply check is log-only).
 *
 * WHY. Every open bot receives an untagged post with nothing on the event that
 * says who answers it, so each agent decided from memory, in parallel, and
 * three answered one post in 25 seconds (1879 msg 4867). Response rule 2
 * (FLEET.md) already says who: Vera, where she is open.
 *
 * THE VALUE. One of:
 *   - the tagged agent, or agents comma-separated in roster order, when the
 *     post tags any (a tag, a reply to that bot's message, or his name for
 *     it, read as group-gate.ts reads a mention);
 *   - `everyone` for his @everyone;
 *   - `Vera` when it tags nobody and Vera's bot is open in that topic;
 *   - `none-ruled` when it tags nobody and Vera is not open there (his to
 *     rule; wait 20261128T231142Z-W01);
 *   - `unknown` when Vera's access file could not be read, or when the roster
 *     could not be read and nothing tagged was found. Never `Vera` on doubt.
 *
 * THE SAME ON EVERY BOT. The value depends on the post, the roster and Vera's
 * access file, never on the receiving bot's own presence or settings, so
 * every bridge stamps one post with one value. That is why a bot's own
 * mentionPatterns are not read here (no bridge has any set).
 *
 * VERA'S ACCESS FILE. On maxi it is local; from mini it is read over the
 * mount. Either way it is read by an abandonable subprocess bounded at
 * VERA_ACCESS_TIMEOUT_MS, at most one at a time (a post that arrives while a
 * read is out shares it), so a hung mount costs one stuck `cat` and a bounded
 * wait, never a stuck bridge. Vera's own bridge uses
 * the access it already loaded.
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
import { homedir } from 'os'
import { dirname, join } from 'path'
import { bareNamePattern, mentionReason, requireMentionFor, threadKey, type GateMessage, type GroupPolicy } from './group-gate.ts'
import { EVERYONE_RE, fromMonty } from './inbound-gate.ts'
import type { OutputRunner } from './invite-excuse.ts'
import { botAgent } from './tag-relay.ts'

export const RESPONDER_AGENT = 'Vera'
export const VERA_ACCESS_TIMEOUT_MS = 2_000
export const WOULD_REFUSE_WINDOW_MS = 10 * 60 * 1000
export const RESPONDER_LOG = process.env.TELEGRAM_RESPONDER_LOG ?? join(homedir(), '.claude', 'logs', 'bridge-responder.jsonl')

export type Responder = string

/** Vera's access file as this host addresses it: $MAXI's tree, else by host name. RESPONDER_VERA_ACCESS overrides both. */
export function veraAccessPath(host: string, env: Record<string, string | undefined> = process.env): string {
  if (env.RESPONDER_VERA_ACCESS) return env.RESPONDER_VERA_ACCESS
  const root = env.MAXI || (host === 'maxi' ? homedir() : '/Volumes/maxi')
  return join(root, '.claude', 'channels', `telegram-${RESPONDER_AGENT.toLowerCase()}`, 'access.json')
}

export type VeraAccess = { groups: Record<string, GroupPolicy> }

export type VeraRead = { ok: true; access: VeraAccess } | { ok: false; why: string }

/**
 * Reads Vera's access file by a bounded subprocess, at most one at a time:
 * a read asked for while one is still out shares that read and its answer,
 * so a hung mount costs one stuck process, never one per post. Resolves,
 * never rejects.
 */
export function veraAccessReader(deps: { run: OutputRunner; path: string; timeoutMs?: number }) {
  let inFlight: Promise<VeraRead> | undefined
  const readOnce = async (): Promise<VeraRead> => {
    let r: { rc: number; stdout: string; stderr: string }
    try {
      r = await deps.run(['/bin/cat', deps.path], deps.timeoutMs ?? VERA_ACCESS_TIMEOUT_MS, 1 << 20)
    } catch (e) {
      r = { rc: 127, stdout: '', stderr: String(e) }
    }
    if (r.rc !== 0) return { ok: false, why: r.rc === 124 ? 'timed out' : `cat exited ${r.rc}: ${r.stderr.trim().split('\n')[0] ?? ''}` }
    try {
      const parsed = JSON.parse(r.stdout) as { groups?: unknown }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, why: 'it is not a JSON object' }
      const groups = parsed.groups
      return { ok: true, access: { groups: groups && typeof groups === 'object' && !Array.isArray(groups) ? groups as Record<string, GroupPolicy> : {} } }
    } catch (e) {
      return { ok: false, why: e instanceof Error ? e.message : String(e) }
    }
  }
  return (): Promise<VeraRead> => {
    if (!inFlight) inFlight = readOnce().finally(() => { inFlight = undefined })
    return inFlight
  }
}

/** Is Vera's bot open (hears every post) in this topic, by her access, decided as her gate decides it? */
export function veraOpen(access: VeraAccess, chat: { id: number | string; is_forum?: boolean }, threadId: number | undefined, senderId: string): boolean {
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
  readVera: () => Promise<VeraRead>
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
  let read: VeraRead
  try {
    read = await p.readVera()
  } catch (e) {
    read = { ok: false, why: String(e) }
  }
  if (!read.ok) return { responder: 'unknown', tagged: false, why: `Vera's access file could not be read: ${read.why}` }
  return { responder: veraOpen(read.access, p.chat!, p.message?.message_thread_id, String(p.from!.id)) ? RESPONDER_AGENT : 'none-ruled', tagged: false }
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
