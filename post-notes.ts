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
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import type { GroupPolicy } from './group-gate.ts'
import { isGroupChatId } from './post-log.ts'
import { botOpen } from './responder.ts'

/** A reply that went out whole: where, and the text the agent wrote. */
export type NotePost = { chat_id: string; thread_id: number | undefined; text: string }

export type NoteDeps = {
  /** This bot's own access, as its gate loads it: Monty's ids and the groups. */
  access: () => { allowFrom: string[]; groups: Record<string, GroupPolicy> }
  /** Is this chat a forum? The gate reads it from the chat of each message; an outbound call has only the id. */
  isForum: (chat_id: string) => boolean
}

export const UNHEARD_NOTE = "You don't hear untagged posts in this topic. His typed answer reaches you only as a reply to this message or with your name in it. If you need an answer, say so in the post, or take it to a topic you hear."

/** Does this bot hear an untagged post of Monty's in this topic, by its own access? */
export function hearsUntagged(deps: NoteDeps, post: NotePost): boolean {
  const access = deps.access()
  const chat = { id: post.chat_id, is_forum: deps.isForum(post.chat_id) }
  // Monty's ids are the top-level allowFrom; with none, the group's own allowFrom decides for nobody.
  const senders = access.allowFrom.length > 0 ? access.allowFrom : ['']
  return senders.some(id => botOpen({ groups: access.groups }, chat, post.thread_id, id))
}

/**
 * The notes for one reply, in order. A reader that throws is not caught here:
 * the caller (notesFor) then leaves the plain result, as the brief has it.
 */
export async function replyNotes(deps: NoteDeps, post: NotePost): Promise<string[]> {
  if (!isGroupChatId(post.chat_id)) return []
  const notes: string[] = []
  if (!hearsUntagged(deps, post)) notes.push(UNHEARD_NOTE)
  return notes
}
