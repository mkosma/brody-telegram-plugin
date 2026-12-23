/**
 * The agent's name opens its post where more than one agent talks.
 *
 * Brief: agents/Grady/design/BRIEF-names-first-and-pages-notes-2026-12-22, part 1.
 * Monty's rule: FLEET 9648 msg 11743 (2026-12-17), rule 4. It replaces the note
 * that told an agent to do this itself, after its post was already out.
 *
 * THIS FILE ANSWERS ONE QUESTION: does more than one agent talk in this topic?
 * It does when any one of these holds:
 *   1. the owners record gives the topic to another agent. No log is read;
 *   2. the topic has no owner, and another agent's bot posted there in the last
 *      24 hours;
 *   3. the topic is this agent's own, and the last agent's bot to post there, in
 *      the last hour, was another's. The name marks a change of speaker, so the
 *      owner's next post goes without it, and an agent alone with him is not
 *      labeled.
 * A topic open to all has its owner here, unlike in one-answer.ts: the owner is
 * whose space it is, and the question is not who may post.
 *
 * A POST THAT COUNTS is one an agent wrote: not an edit, and not a line its
 * bridge wrote itself (`by_bridge`), such as the answer to his /go.
 *
 * WHAT IS DONE WITH THE NAME is in outbound.ts (withName), before the text is
 * split: a post that already opens with a name is not asked about here at all.
 *
 * WHEN IT CANNOT TELL, THE POST GOES OUT WITHOUT THE NAME, with one line on
 * stderr. It has the one-answer check's bound, and the two run side by side, so
 * a reply waits for the slower of them and not for both.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import type { NotePost } from './outbound.ts'
import { isGroupChatId } from './post-log.ts'
import { inTopic, isPost, RECENT_MS, type LogRecord } from './post-notes.ts'
import { ACCESS_TIMEOUT_MS, ownerOf, type OwnersRead } from './responder.ts'
import { botAgent } from './tag-relay.ts'

/** How far back another agent's post still counts in this agent's own topic, when no post of its own came after it. */
export const OWN_TOPIC_MS = 60 * 60 * 1000

export type NameDeps = {
  /** This bridge's agent, and its bot's username once known. */
  agent: string
  bot: () => string
  /** The topic owners record, read now (responder.ts, ownersReader). */
  readOwners: () => Promise<OwnersRead>
  /** The last 24 hours of one topic, every bot's, or undefined when they could not be read whole (post-notes.ts, topicPostsReader). */
  posts: (chat_id: string, thread_id: number | undefined) => Promise<LogRecord[] | undefined>
  timeoutMs?: number
  now?: () => number
  stderr?: (line: string) => void
}

/** For each post an agent wrote in the topic within `ms`, in the log's order, oldest first: was it another agent than this bot's? */
function byAnother(posts: LogRecord[], post: NotePost, bot: string, ms: number, now: number): boolean[] {
  return posts.filter(e => e.dir === 'out' && isPost(e) && e.edit !== true && e.by_bridge !== true
    && inTopic(e, post.chat_id, post.thread_id) && now - Date.parse(String(e.ts)) <= ms
    && typeof e.bot === 'string' && botAgent(e.bot) !== undefined)
    .map(e => String(e.bot).toLowerCase() !== bot.toLowerCase())
}

/** Did another agent than this bot's write a post in the topic within `ms`? */
export const anotherAgentPosted = (...a: Parameters<typeof byAnother>): boolean => byAnother(...a).includes(true)

/** Was the last agent to write a post in the topic, within `ms`, another than this bot's? */
export const anotherAgentPostedLast = (...a: Parameters<typeof byAnother>): boolean => byAnother(...a).at(-1) === true

/** The name this reply opens with, or undefined for none. Never throws, and never takes longer than its bound. */
export async function nameFor(deps: NameDeps, post: NotePost): Promise<string | undefined> {
  const { chat_id, thread_id } = post
  if (!isGroupChatId(chat_id) || !/^[A-Za-z][A-Za-z0-9]*$/.test(deps.agent)) return undefined
  const bound = deps.timeoutMs ?? ACCESS_TIMEOUT_MS
  const unnamed = (why: string): undefined => {
    const stderr = deps.stderr ?? ((l: string) => { process.stderr.write(l) })
    stderr(`telegram channel: nothing shows whether several agents talk in the topic, so the post goes out without the name: ${why}\n`)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), bound) })
    const owners = await Promise.race([deps.readOwners(), late])
    if (owners === 'late') return unnamed(`the topic owners record was not read in ${bound}ms`)
    if (!owners.ok) return unnamed(`the topic owners record could not be read: ${owners.why}`)
    const owner = ownerOf(owners.record, chat_id, thread_id)
    if (owner && owner !== deps.agent) return deps.agent
    const bot = deps.bot()
    if (!bot) return unnamed('this bot does not know its own username yet')
    const posts = await Promise.race([deps.posts(chat_id, thread_id), late])
    if (posts === 'late') return unnamed(`the post logs were not read in ${bound}ms`)
    if (!posts) return unnamed('the post logs could not be read')
    const now = (deps.now ?? Date.now)()
    const several = owner ? anotherAgentPostedLast(posts, post, bot, OWN_TOPIC_MS, now) : anotherAgentPosted(posts, post, bot, RECENT_MS, now)
    return several ? deps.agent : undefined
  } catch (err) {
    return unnamed(String(err))
  } finally {
    clearTimeout(timer)
  }
}
