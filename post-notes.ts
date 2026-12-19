/**
 * What the bridge tells an agent about where it just posted: lines added to
 * the reply tool's result, after `sent (id: N)`.
 *
 * Brief: agents/Grady/design/BRIEF-the-bridge-tells-an-agent-where-it-is-posting-2026-12-19,
 * parts B, C and D. Monty's rules for the gate: FLEET 9648 msg 11743 and 39
 * msg 11705 (2026-12-17).
 *
 * A NOTE IS TEXT THE AGENT READS AND NOTHING ELSE. No post is refused,
 * changed, delayed or added to: the notes are asked for after the whole reply
 * has gone out (outbound.ts, notesFor), which waits a bounded time and falls
 * back to the plain result on any failure. Never for a private chat.
 *
 * YOU CAN'T HEAR HIM HERE (part B). Page led him through a setup in a topic
 * where her bot hears only tagged posts, and three of his answers went
 * unheard (FLEET 39 msg 11665). Whether this bot hears an untagged post in a
 * topic is its own access, decided by the function its gate uses (botOpen,
 * responder.ts, over requireMentionFor). There is no second rule here.
 *
 * THIS IS ANOTHER AGENT'S TOPIC (part C). His words, 39 msg 11705: "this is
 * your channel if other agents pipe up or try to do work here you should
 * politely ask them not to do it in your space and to take it to another
 * appropriate channel, unless you or I summoned them". Which topic is whose
 * is the fleet's record, agents/topics/owners.json, read by the responder's
 * own bounded reader (ownersReader, ownerOf). A reply into a topic the record
 * gives to another agent says whose it is, unless one of his three outs holds
 * (9648 msg 11743, rule 2; rule 3 makes the third the whole of Page's):
 *   - Monty's newest post in the topic within 24 hours tags this agent, names
 *     it or replies to it;
 *   - the owner's newest post there within 24 hours does;
 *   - the reply is at most two lines and carries a link to another topic.
 * A record that cannot be read adds no note, and one line on stderr.
 *
 * WHO POSTED IN THE TOPIC is read from the post logs by the one reader there
 * is, `tail-fleet-posts --json` (peer-posts.ts, "ONE READER"), bounded like
 * the owners read. A log line holds a post's text and the id it replies to,
 * and no entities, so a tag is read from the text by taggedAgents, the
 * responder's own test, and a reply counts when it replies to one of this
 * bot's own messages. When the posts cannot be read nothing shows that this
 * agent was asked in, so the note is given: it is worded for that ("Stay only
 * if ...").
 *
 * START WITH YOUR NAME (part D). His rule 4, 9648 msg 11743: "When agents post
 * in any channel that has multiple agents interacting it's great as a rule to
 * start those with their name". In a topic with no owner where another
 * agent's bot has posted in the last 24 hours, a reply that does not begin
 * with this agent's name is told so. A topic whose owner could not be read,
 * post logs that could not be read, and a bot that does not know its own
 * username yet add no note: nothing shows that several agents talk there.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import type { GateMessage, GroupPolicy } from './group-gate.ts'
import type { OutputRunner } from './invite-excuse.ts'
import { parsePeerRecords, PEER_READ_MAX_CHARS, TAIL_FLEET_POSTS_BIN } from './peer-posts.ts'
import { isGroupChatId } from './post-log.ts'
import { ACCESS_TIMEOUT_MS, botOpen, ownerOf, taggedAgents, type OwnersRead } from './responder.ts'
import { botAgent } from './tag-relay.ts'

/** A reply that went out whole: where, and the text the agent wrote. */
export type NotePost = { chat_id: string; thread_id: number | undefined; text: string }

export type NoteDeps = {
  /** This bot's own access, as its gate loads it: Monty's ids and the groups. */
  access: () => { allowFrom: string[]; groups: Record<string, GroupPolicy> }
  /** Is this chat a forum? The gate reads it from the chat of each message; an outbound call has only the id. */
  isForum: (chat_id: string) => boolean
  /** This bridge's agent, and its bot's username once known. */
  agent: string
  bot: () => string
  /** The topic owners record, read now (responder.ts, ownersReader). */
  readOwners: () => Promise<OwnersRead>
  /** The roster, or undefined when it could not be read. */
  roster: () => string[] | undefined
  /** The last 24 hours of post-log records for one topic, every bot's, or undefined when they could not be read. */
  posts: (chat_id: string, thread_id: number | undefined) => Promise<LogRecord[] | undefined>
  /** Is this message one of this bot's own sent messages (own-sent.ts)? */
  ownMessage: (chat_id: string, message_id: number) => boolean
  now?: () => number
  stderr?: (line: string) => void
}

/** One post-log record, as `tail-fleet-posts --json` prints it. */
export type LogRecord = Record<string, unknown>

/** How far back a post still counts as an invitation, and as another agent talking here. */
export const RECENT_MS = 24 * 60 * 60 * 1000

export const UNHEARD_NOTE = "You don't hear untagged posts in this topic. His typed answer reaches you only as a reply to this message or with your name in it. If you need an answer, say so in the post, or take it to a topic you hear."

/** Does this bot hear an untagged post of Monty's in this topic, by its own access? */
export function hearsUntagged(deps: NoteDeps, post: NotePost): boolean {
  const access = deps.access()
  const chat = { id: post.chat_id, is_forum: deps.isForum(post.chat_id) }
  // Monty's ids are the top-level allowFrom; with none, the group's own allowFrom decides for nobody.
  const senders = access.allowFrom.length > 0 ? access.allowFrom : ['']
  return senders.some(id => botOpen({ groups: access.groups }, chat, post.thread_id, id))
}

export const ownerNote = (owner: string): string =>
  `This is ${owner}'s topic. Stay only if Monty or ${owner} asked you in; otherwise one or two lines with a link, and take the rest to your own topic.`

export const nameNote = (agent: string): string => `Several agents talk here: start with your name ("${agent}: ...").`

/** Does this reply begin with the agent's name, as a whole word? Markup that opens a line (bold, a quote, a bracket) may stand before it. */
export function startsWithName(text: string, agent: string): boolean {
  return new RegExp(`^[\\s*_~\`>"'(\\[]*${agent}(?![A-Za-z0-9_])`).test(text)
}

/**
 * Reads one topic's last 24 hours from every bot's post log, by the fleet's
 * one reader, bounded as the owners read is. Undefined when the reader fails,
 * times out, or its output was cut: a partial list is not read as the whole.
 */
export function topicPostsReader(deps: { run: OutputRunner; bin?: string; timeoutMs?: number; now?: () => number }): NoteDeps['posts'] {
  return async (chat_id, thread_id) => {
    const since = new Date((deps.now ?? Date.now)() - RECENT_MS).toISOString()
    const argv = [deps.bin ?? TAIL_FLEET_POSTS_BIN, '--json', '--since', since, ...(thread_id != null ? ['--thread', String(thread_id)] : [])]
    const r = await deps.run(argv, deps.timeoutMs ?? ACCESS_TIMEOUT_MS, PEER_READ_MAX_CHARS)
    if (r.rc !== 0 || r.truncated) return undefined
    return (parsePeerRecords(r.stdout) as LogRecord[]).filter(e => inTopic(e, chat_id, thread_id))
  }
}

const inTopic = (e: LogRecord, chat_id: string, thread_id: number | undefined): boolean =>
  String(e.chat_id) === chat_id && (e.thread_id ?? undefined) === thread_id

/** A post, in or out: not a tap or a reaction row, which name no message of their own. */
const isPost = (e: LogRecord): e is LogRecord & { message_id: number } =>
  typeof e.message_id === 'number' && (e.type === undefined || e.type === 'message')

/** The newest post among `records`, as its latest line has it (an edit is the same post, later). */
function newest(records: LogRecord[]): LogRecord | undefined {
  let best: LogRecord | undefined
  for (const e of records) {
    if (!isPost(e)) continue
    const b = best as (LogRecord & { message_id: number }) | undefined
    if (!b || e.message_id > b.message_id || (e.message_id === b.message_id && String(e.ts ?? '') >= String(b.ts ?? ''))) best = e
  }
  return best
}

/** Does this logged post tag this agent, name it, or reply to one of its messages? Read as the responder reads a post. */
export function summons(deps: NoteDeps, post: NotePost, e: LogRecord | undefined): boolean {
  if (!e) return false
  const text = typeof e.text === 'string' ? e.text : ''
  // The log keeps no entities: an @username in the text is the mention it was.
  const entities = [...text.matchAll(/@[A-Za-z0-9_]+/g)].map(m => ({ type: 'mention', offset: m.index!, length: m[0].length }))
  const bot = deps.bot()
  const repliedTo = typeof e.reply_to === 'number' && deps.ownMessage(post.chat_id, e.reply_to) ? e.reply_to : undefined
  const message: GateMessage = {
    text,
    entities,
    message_thread_id: post.thread_id,
    ...(repliedTo !== undefined && bot ? { reply_to_message: { message_id: repliedTo, from: { username: bot } } } : {}),
  }
  return taggedAgents({ message, roster: deps.roster(), ownAgent: deps.agent, ownBot: bot }).includes(deps.agent)
}

/** A t.me/c link, as plain text or with MarkdownV2's escaped dot: the chat's bare id, then one or two numbers. */
const TOPIC_LINK = /t\\?\.me\/c\/(\d+)\/(\d+)(?:\/(\d+))?/g

/**
 * Is this reply at most two lines with a link to another topic? A link with a
 * topic and a message (t.me/c/<chat>/<topic>/<message>) names its topic. One
 * with a single number names a message and no topic, so it is no proof of
 * another topic. General is topic 1 in a link.
 */
export function pointsElsewhere(post: NotePost): boolean {
  if (post.text.split('\n').filter(l => l.trim()).length > 2) return false
  const here = String(post.thread_id ?? 1)
  const chat = post.chat_id.replace(/^-100/, '')
  for (const m of post.text.matchAll(TOPIC_LINK)) {
    if (m[3] === undefined) continue
    if (m[1] !== chat || m[2] !== here) return true
  }
  return false
}

/**
 * The notes for one reply, in order. A reader that throws is not caught here:
 * the caller (notesFor) then leaves the plain result, as the brief has it.
 */
export async function replyNotes(deps: NoteDeps, post: NotePost): Promise<string[]> {
  if (!isGroupChatId(post.chat_id)) return []
  const notes: string[] = []
  const stderr = deps.stderr ?? ((l: string) => { process.stderr.write(l) })
  const now = (deps.now ?? Date.now)()
  if (!hearsUntagged(deps, post)) notes.push(UNHEARD_NOTE)

  // Whose topic this is. An agent with no verified name cannot be told apart from the owner.
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(deps.agent)) return notes
  const owners = await deps.readOwners()
  if (!owners.ok) {
    stderr(`telegram channel: no note on whose topic a reply went to: the topic owners record could not be read: ${owners.why}\n`)
    return notes
  }
  const owner = ownerOf(owners.record, post.chat_id, post.thread_id)

  // The topic's last day, read at most once, and only when a note turns on it.
  let read: Promise<LogRecord[] | undefined> | undefined
  const recent = async (): Promise<LogRecord[] | undefined> => {
    read ??= deps.posts(post.chat_id, post.thread_id)
    const all = await read
    return all?.filter(e => inTopic(e, post.chat_id, post.thread_id) && now - Date.parse(String(e.ts)) <= RECENT_MS)
  }

  if (owner && owner !== deps.agent && !pointsElsewhere(post)) {
    const posts = await recent()
    if (!posts) stderr('telegram channel: the post logs could not be read, so nothing shows whether this agent was asked into the topic\n')
    const allow = deps.access().allowFrom
    const his = newest((posts ?? []).filter(e => e.dir === 'in' && e.from_is_bot !== true && typeof e.from_id === 'string' && allow.includes(e.from_id)))
    const theirs = newest((posts ?? []).filter(e => e.dir === 'out' && typeof e.bot === 'string' && botAgent(e.bot) === owner))
    if (!summons(deps, post, his) && !summons(deps, post, theirs)) notes.push(ownerNote(owner))
  }

  // A topic with no owner where another agent's bot has posted in the last day.
  if (!owner && !startsWithName(post.text, deps.agent)) {
    const mine = deps.bot().toLowerCase()
    const posts = mine ? await recent() : []
    if (!posts) stderr('telegram channel: the post logs could not be read, so nothing shows whether several agents talk in the topic\n')
    const another = (posts ?? []).some(e => e.dir === 'out' && isPost(e) && typeof e.bot === 'string' && botAgent(e.bot) !== undefined && e.bot.toLowerCase() !== mine)
    if (another) notes.push(nameNote(deps.agent))
  }
  return notes
}
