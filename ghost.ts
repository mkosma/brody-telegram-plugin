/**
 * Monty's 👻, handed to Page by the bridge, at once.
 *
 * Brief: agents/Grady/design/BRIEF-ghost-reaction-reaches-page-2026-11-29.
 * Monty, FLEET Fleet setup (40) msg 5014: a ghost means he did not see, or
 * cannot find, the acknowledgement, response or reference to the message he
 * put it on. "I want this tag to be Page's responsibility. And I want it
 * routed and acted on very quickly because it means I'm waiting."
 *
 * The shape is handleThumbsDown's (alert-tap.ts): one bridge turns his 👻 in
 * the FLEET supergroup into ONE `dispatch send` to Page, with a `seen` set so
 * a reaction delivered twice is one hand-off, and a failed send is retried on
 * the next 👻. The dispatch is the one hand-off: the queue survives a down
 * session and has the queue-age alarm, and a turn does neither, so no session
 * is handed the reaction as a turn, Page's included.
 *
 * ONLY PAGE'S BRIDGE ACTS. Every admin bot in the group is sent every
 * reaction; without this one ghost would be seven dispatches. Every other
 * bridge has already logged the reaction to the one reaction log, as for any
 * other, and stops: it does not hand it to its session either, so no other
 * agent answers a ghost.
 *
 * THE MESSAGE IS FOUND IN THE POST LOG. The reaction update carries a chat and
 * a message id and nothing else, so `tail-fleet-posts --json` (every bot's
 * post log, maxi and mini) supplies the thread, the author and the text. A
 * message it does not hold still goes, saying so.
 *
 * ONE LINE PER GHOST in ~/.claude/logs/bridge-ghost.jsonl, added or removed,
 * with `ok` and `rc` for a dispatch. `hand-ghosts-to-page` (monty-ops, a
 * chronometer row on maxi) reads it: a ghost with no `ok` line here is one the
 * bridge missed, and the backstop sends it.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { DISPATCH_TIMEOUT_MS, TOPICS_FILE, type OutRunner, type Topics } from './alert-tap.ts'
import type { OutputRunner } from './invite-excuse.ts'
import { TAIL_FLEET_POSTS_BIN, parsePeerRecords, PEER_READ_TIMEOUT_MS } from './peer-posts.ts'

export const GHOST = '👻'
/** The one agent a ghost goes to, and the one bridge that sends it. */
export const GHOST_TO = 'Page'
export const GHOST_LOG = process.env.BRIDGE_GHOST_LOG ?? join(homedir(), '.claude', 'logs', 'bridge-ghost.jsonl')
export const GHOST_TEXT_MAX = 600
/** How far back the post log is read for the message: further than he is likely to scroll. */
export const GHOST_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000
/** Every bot's post log for the lookback fits under this; a larger read is cut and the message may be missed. */
export const GHOST_READ_MAX_CHARS = 64 * 1024 * 1024

export type GhostDeps = {
  /** dispatch send */
  run: OutRunner
  /** tail-fleet-posts --json */
  read: OutputRunner
  /** This bridge's agent, as the claude() wrapper verified it, or '<Agent>'. */
  agent: string
  /** Monty's user ids, from this bridge's own access config. Never written here. */
  allowFrom: () => string[]
  /** Page's topic record: its chat_id is the FLEET supergroup. */
  topics: () => Topics | undefined
  /** A topic's title, as learned from the messages this bridge received (topic-titles.ts). */
  title: (chat_id: string, thread_id: number) => string | undefined
  /** Page's own topics' names, from her topic record, for a topic nothing has named yet. */
  pageTopicNames?: () => Map<number, string>
  log: (entry: Record<string, unknown>) => void
  stderr: (s: string) => void
  /** chat/message keys already handed off, so a re-delivered reaction is not a second dispatch. */
  seen: Set<string>
  dispatch?: string
  tailBin?: string
  now?: () => Date
}

export type GhostReaction = { chat_id: string; message_id: number; emoji: string; action: string; user_id: string; ts: string }

/** A post log record, as tail-fleet-posts --json prints it. */
type Rec = {
  ts?: string; dir?: string; bot?: string; chat_id?: string | number; thread_id?: number | null; message_id?: number | null
  text?: string; edit?: boolean; from_user?: string | null; from_id?: string | null; from_is_bot?: boolean; type?: string
}

export type FoundPost = {
  found: boolean
  thread_id?: number
  /** 'his' | 'agent' | 'bot' | 'user' | 'unknown' */
  whose: 'his' | 'agent' | 'bot' | 'user' | 'unknown'
  /** The agent's name for an agent's message, the bot or user name otherwise. */
  author?: string
  bot?: string
  text?: string
  /** Why the post log said nothing, when it could not be read. */
  unreadable?: string
}

/** `MK_VeraBot` -> `Vera`; any other name is not a fleet agent's bot. */
export function agentOfBot(bot: string | undefined | null): string | undefined {
  const m = /^MK_([A-Za-z][A-Za-z0-9]*)Bot$/.exec(bot ?? '')
  return m ? m[1] : undefined
}

/** The message's thread, author and text, from the post log records for it. */
export function describePost(records: Rec[], chat_id: string, message_id: number, allowFrom: string[]): FoundPost {
  const mine = records.filter(r => r.type !== 'reaction' && String(r.chat_id) === chat_id && r.message_id === message_id)
  if (!mine.length) return { found: false, whose: 'unknown' }
  const original = mine.find(r => !r.edit) ?? mine[0]
  // An edit carries the text that stands now.
  const edits = mine.filter(r => r.edit).sort((a, b) => String(a.ts ?? '').localeCompare(String(b.ts ?? '')))
  const text = (edits.length ? edits[edits.length - 1] : original).text ?? ''
  const thread = mine.map(r => r.thread_id).find(t => typeof t === 'number') ?? undefined
  let whose: FoundPost['whose'] = 'unknown'
  let author: string | undefined
  let bot: string | undefined
  if (original.dir === 'out') {
    bot = original.bot
    author = agentOfBot(bot)
    whose = author ? 'agent' : 'bot'
    if (!author) author = bot
  } else if (original.from_is_bot) {
    bot = original.from_user ?? undefined
    author = agentOfBot(bot)
    whose = author ? 'agent' : 'bot'
    if (!author) author = bot
  } else if (original.from_id != null && allowFrom.includes(String(original.from_id))) {
    whose = 'his'
    author = 'Monty'
  } else {
    whose = 'user'
    author = original.from_user ?? (original.from_id != null ? String(original.from_id) : undefined)
  }
  return { found: true, thread_id: thread ?? undefined, whose, author, bot, text }
}

/** Page's own topics' names, by thread id. */
export function readPageTopicNames(file: string = TOPICS_FILE, read: (f: string) => string = f => readFileSync(f, 'utf8')): Map<number, string> {
  const out = new Map<number, string>()
  try {
    const d = JSON.parse(read(file))
    for (const v of Object.values(d.topics ?? {})) {
      const t = v as { thread_id?: unknown; name?: unknown }
      if (typeof t.thread_id === 'number' && typeof t.name === 'string' && t.name) out.set(t.thread_id, t.name)
    }
  } catch {}
  return out
}

/** `-1004286764447` -> `4286764447`, the form a t.me/c/ link takes. */
export function linkChat(chat_id: string): string {
  return chat_id.replace(/^-100/, '').replace(/^-/, '')
}

export function ghostLink(chat_id: string, thread_id: number | undefined, message_id: number): string {
  return thread_id != null
    ? `https://t.me/c/${linkChat(chat_id)}/${thread_id}/${message_id}`
    : `https://t.me/c/${linkChat(chat_id)}/${message_id}`
}

function clip(s: string, max: number): string {
  const chars = Array.from(s)
  return chars.length <= max ? s : `${chars.slice(0, max).join('')}…`
}

export function whoseLine(p: FoundPost): string {
  switch (p.whose) {
    case 'his': return 'HIS own message'
    case 'agent': return `an agent's message (${p.author}, @${p.bot})`
    case 'bot': return `a bot's message (@${p.bot}), not a fleet agent's`
    case 'user': return `another user's message (${p.author ?? 'unknown'})`
    default: return 'unknown: the message is not in the post log'
  }
}

/** The dispatch itself: subject and body. The backstop builds the same one. */
export function ghostDispatch(r: { chat_id: string; message_id: number; ts: string }, post: FoundPost, title: string, via: 'bridge' | 'backstop'): { subject: string; body: string } {
  const link = ghostLink(r.chat_id, post.thread_id, r.message_id)
  const meaning = post.whose === 'his'
    ? 'On his own message it means he got no answer, or cannot find it.'
    : 'On an agent\'s message it means a missing detail (a link) or a further response he is waiting on.'
  const body = [
    `Monty put a 👻 on a message: he did not see, or cannot find, the acknowledgement, response or reference he is waiting on. ${meaning} It is yours, Page, and he is waiting.`,
    '',
    `- topic: ${title}`,
    `- chat_id: ${r.chat_id}`,
    `- thread_id: ${post.thread_id ?? '(not in the post log)'}`,
    `- message_id: ${r.message_id}`,
    `- link: ${link}`,
    `- whose: ${whoseLine(post)}`,
    `- reacted at: ${r.ts}`,
    `- handed by: ${via}`,
    '',
    '## The message',
    '',
    post.found ? clip(post.text ?? '', GHOST_TEXT_MAX) : `(text not in the post log${post.unreadable ? `: ${post.unreadable}` : ''})`,
    '',
  ].join('\n')
  return { subject: `👻 from Monty: ${title} msg ${r.message_id}`, body }
}

export function topicTitle(deps: Pick<GhostDeps, 'title' | 'pageTopicNames'>, chat_id: string, thread_id: number | undefined): string {
  if (thread_id == null) return 'topic unknown'
  return deps.title(chat_id, thread_id) ?? deps.pageTopicNames?.().get(thread_id) ?? `topic ${thread_id}`
}

async function findPost(deps: GhostDeps, chat_id: string, message_id: number): Promise<FoundPost> {
  const since = new Date((deps.now ?? (() => new Date()))().getTime() - GHOST_LOOKBACK_MS).toISOString()
  let r: { rc: number; stdout: string; stderr: string; truncated?: boolean }
  try {
    r = await deps.read([deps.tailBin ?? TAIL_FLEET_POSTS_BIN, '--json', '--since', since], PEER_READ_TIMEOUT_MS, GHOST_READ_MAX_CHARS)
  } catch (e) {
    r = { rc: 127, stdout: '', stderr: String(e) }
  }
  const post = describePost(parsePeerRecords(r.stdout) as Rec[], chat_id, message_id, deps.allowFrom())
  if (!post.found && r.truncated) {
    // A log cut at the bound may hold the post past the cut: that is not "not found".
    post.unreadable = 'post log over the read bound'
    deps.stderr('ghost: post log read was over its bound; the post may be past the cut\n')
  } else if (!post.found && r.rc !== 0) {
    post.unreadable = `post log unreadable, rc=${r.rc}`
    deps.stderr(`ghost: post log unreadable (rc=${r.rc}): ${r.stderr.trim().split('\n').pop() ?? ''}\n`)
  }
  return post
}

/**
 * Returns true when the reaction is a ghost of his in the FLEET supergroup,
 * on every bridge, so the caller hands it to no session. Only Page's bridge
 * does anything more. Never rejects.
 */
export async function handleGhost(deps: GhostDeps, r: GhostReaction): Promise<boolean> {
  if (r.emoji !== GHOST) return false
  if (!deps.allowFrom().includes(r.user_id)) return false
  const topics = deps.topics()
  if (!topics?.chat_id || topics.chat_id !== r.chat_id) return false
  if (deps.agent !== GHOST_TO) return true

  const now = deps.now ?? (() => new Date())
  const write = (entry: Record<string, unknown>) => {
    try { deps.log(entry) } catch (e) { deps.stderr(`ghost: log write failed: ${e}\n`) }
  }
  if (r.action !== 'added') {
    write({ ts: now().toISOString(), kind: 'ghost', action: r.action, chat_id: r.chat_id, thread_id: null, message_id: r.message_id, author: null, dispatched: false, ok: false, rc: null, via: 'bridge', reacted_at: r.ts })
    return true
  }
  const seenKey = `${r.chat_id}/${r.message_id}`
  if (deps.seen.has(seenKey)) return true

  const post = await findPost(deps, r.chat_id, r.message_id)
  if (deps.seen.has(seenKey)) return true
  deps.seen.add(seenKey)

  const title = topicTitle(deps, r.chat_id, post.thread_id)
  const { subject, body } = ghostDispatch(r, post, title, 'bridge')
  const sent = await deps.run([
    deps.dispatch ?? 'dispatch', 'send',
    '--to', `agent:${GHOST_TO}`,
    '--from', GHOST_TO,
    '--tier', '1',
    '--subject', subject,
    '--body', '-',
  ], body, DISPATCH_TIMEOUT_MS).catch(e => ({ rc: 127, stdout: '', stderr: String(e) }))
  if (sent.rc !== 0) {
    deps.seen.delete(seenKey)
    deps.stderr(`ghost: dispatch to ${GHOST_TO} failed (rc=${sent.rc}): ${sent.stderr.trim().split('\n').pop() ?? ''}\n`)
  }
  write({
    ts: now().toISOString(), kind: 'ghost', action: 'added', chat_id: r.chat_id, thread_id: post.thread_id ?? null,
    message_id: r.message_id, author: post.whose === 'his' ? 'Monty' : (post.author ?? null), whose: post.whose,
    dispatched: true, ok: sent.rc === 0, rc: sent.rc, via: 'bridge', reacted_at: r.ts,
  })
  return true
}

/** Append one line to the ghost log. Local disk only; a failure throws to the caller, which reports and carries on. */
export function appendGhostLog(entry: Record<string, unknown>, file: string = GHOST_LOG): void {
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 })
}
