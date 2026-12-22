/**
 * The group branch of the inbound gate, and the mention test it uses. Kept out
 * of server.ts because importing server.ts starts the bot.
 *
 * Spec item 2 (SPEC-bridge-tee-topic-gate-tag-relay-2026-11-09): a group can
 * set requireMention per thread. A thread entry overrides the group's setting
 * for that thread only. A message in a forum's General topic carries no
 * message_thread_id; it takes the "general" thread entry when there is one
 * (SPEC-bridge-names-invite-excuse-2026-11-09 item 2), else the group setting.
 *
 * SPEC-bridge-names-invite-excuse-2026-11-09, item 1: `@<name>` for this
 * bridge's agent counts as a mention with no configuration.
 *
 * SPEC-bridge-presence-by-invite-2026-11-19, item 1: in a forum (a chat whose
 * `is_forum` is true) presence is the thread entry and nothing else. A thread
 * with `requireMention:false` is present and hears every post. A thread with
 * no entry, or with `requireMention:true`, is absent and hears only a
 * mention, whatever the group's own setting says. A group that is not a forum
 * has no topics to be invited to, and decides as before.
 *
 * BRIEF-bridge-mention-delivers-and-huddle-answer-scope-2026-11-28, part A
 * (Monty's yes, FLEET 39 msg 4351): a mention delivers the one message that
 * carries it and changes no presence. There are three kinds, and
 * mentionReason says which: a "tag" (the bot's @username, `@<name>`, or a
 * mentionPatterns match), a "reply" to one of the bot's own messages, and a
 * "name": Monty's own word for the bot, its agent name as a whole word,
 * capitalized as it is written. "Werner what do you think?" is one; "this
 * page is wrong" is not one for Page. Only the caller knows who is speaking,
 * so the name counts only where it says so (`byName`).
 */

export type ThreadPolicy = { requireMention?: boolean }

export type GroupPolicy = {
  requireMention: boolean
  allowFrom: string[]
  /** Keyed by message_thread_id as a string, or "general" for the General topic. */
  threads?: Record<string, ThreadPolicy>
}

type Entity = { type: string; offset: number; length: number; user?: { is_bot?: boolean; username?: string } }

export type GateMessage = {
  text?: string
  caption?: string
  entities?: Entity[]
  caption_entities?: Entity[]
  message_thread_id?: number
  reply_to_message?: { message_id?: number; forum_topic_created?: unknown; from?: { username?: string } }
}

/**
 * The key a thread's entry is stored under: its message_thread_id, or
 * "general" for a post with none (a forum's General topic). Without the
 * "general" key an /invite there could only be written to the group setting,
 * which would open every topic.
 */
export function threadKey(threadId: number | undefined): string {
  return threadId != null ? String(threadId) : 'general'
}

export function requireMentionFor(policy: GroupPolicy, threadId: number | undefined, isForum = false): boolean {
  const thread = policy.threads?.[threadKey(threadId)]
  if (isForum) return thread?.requireMention !== false
  return thread?.requireMention ?? policy.requireMention ?? true
}

/**
 * The built-in mention for this bridge's agent: `@vera`, `@Vera,` and
 * `hi @vera` match; `@verabot`, `x@vera.com` and `@veranda` do not. An
 * unverified name ('<Agent>', or none) has no pattern, so it can never match.
 */
export function nameMentionPattern(agent: string | undefined): RegExp | undefined {
  if (!agent || !/^[A-Za-z][A-Za-z0-9]*$/.test(agent)) return undefined
  return new RegExp(`(^|[^\\w@])@${agent}(?![\\w])`, 'i')
}

/**
 * In a forum every plain post in a topic carries reply_to_message = the topic
 * root (the forum_topic_created service message, whose message_id is the
 * topic's message_thread_id). That is the client filing the post, not the
 * sender replying to anyone, so it is no mention: in a topic this bot created
 * the root is the bot's own message, and counting it would make every post
 * there a mention and no /excuse could stick.
 */
export function repliesToTopicRoot(message: GateMessage | undefined): boolean {
  const reply = message?.reply_to_message
  if (!reply) return false
  if (reply.forum_topic_created != null) return true
  return reply.message_id != null && reply.message_id === message?.message_thread_id
}

/**
 * A capitalized word directly before the name is the first word of a sentence
 * as often as it is a first name: "OK Grady" and "Yes Page" are his words to
 * Grady and Page, and so are a greeting ("Morning Grady") and an
 * acknowledgment ("Great Page thanks"). These are the sentence words, and
 * after one of them the name still counts. So are the verbs that open an order:
 * "Get Taiichi and Werner on this" (Grady's ruling, 2026-12-22).
 */
export const SENTENCE_WORDS = ['Ok', 'OK', 'Okay', 'Yes', 'No', 'Hey', 'Hi', 'Thanks', 'Thank', 'So', 'And', 'But', 'Also', 'Please', 'Now', 'Then', 'Well', 'Sure', 'Right', 'Morning', 'Evening', 'Afternoon', 'Night', 'Good', 'Great', 'Perfect', 'Agreed', 'Dear', 'Cool', 'Nice', 'Done', 'Get', 'Have', 'Tell', 'Ask', 'Bring', 'Let', 'Give', 'Make', 'Send']

/**
 * The fleet's agents, from the roster in FLEET.md (monty-ops ai/FLEET.md,
 * operating rule 1). Another agent's name beside this one is a second agent
 * addressed, never half of a person's name: "Vera Grady Page please weigh
 * in" mentions all three. A constant, not $FLEET_HANDOFF_AGENTS: the name
 * rule must read the same on every bridge, whatever its environment holds.
 */
export const FLEET_AGENTS = ['Vera', 'Werner', 'Maya', 'Taiichi', 'Grady', 'Brody', 'Page']

/** An all-caps word of two or more letters (FYI, OK, PR, OMG) is no part of a person's name. */
const ALL_CAPS = '[A-Z]{2,}'

/**
 * His name for this bridge's agent, as a whole word and in the name's own
 * case: `Werner what do you think?`, `ask Page.` and `Werner's point` match
 * for Werner and Page; `page`, `this page`, `Pages` and `x@Page.com` do not.
 * `@Werner` is a tag, not this. No pattern for an unverified name, nor for
 * one that does not open with a capital: a name written all in lower case
 * would be an ordinary word.
 *
 * BRIEF-bridge-a-name-in-a-full-name-is-no-mention-2026-12-05: the name
 * inside a person's full name is no mention. `Patrick Page`, `Grady Booch`
 * and `a Vera Wang dress` do not match: a capitalized word one space before
 * the name (unless it is one of SENTENCE_WORDS), or one space after it, makes
 * it a full name. A comma, a colon or the end of a sentence after the name
 * ends the name, so `Maya, Angelou is...` and `Page. What's open?` match.
 *
 * Grady's ruling on the same brief (a missed mention costs more than a
 * misrouted one): the word after the name is no last name when it is `I`, an
 * all-caps word or another agent's name (`Werner I need your read`, `Grady
 * FYI the build is red`), and the word before it is no first name when it is
 * an all-caps word or another agent's name (`OMG Page what is open`).
 *
 * His name for an agent in ALL CAPITALS is a mention too, whatever stands
 * beside it (`FUCK VERA why`): he is shouting, not naming a person. Not for
 * Page, whose name in capitals is an ordinary word (`PAGE.md`). Grady's ruling,
 * 2026-12-22, on the same principle.
 */
export function bareNamePattern(agent: string | undefined): RegExp | undefined {
  if (!agent || !/^[A-Z][A-Za-z0-9]*$/.test(agent)) return undefined
  const notFirstNames = [...SENTENCE_WORDS, ALL_CAPS, ...FLEET_AGENTS]
  const notLastNames = ['I', ALL_CAPS, ...FLEET_AGENTS]
  const notSentenceWord = `(?!(?:${notFirstNames.join('|')}) )`
  const notAfterFirstName = `(?<!(?<![\\w@])${notSentenceWord}[A-Z]\\w* )`
  const notBeforeLastName = `(?! (?!(?:${notLastNames.join('|')})(?!\\w))[A-Z])`
  const shouted = agent === 'Page' ? '' : `|${agent.toUpperCase()}(?!\\w)`
  return new RegExp(`(^|[^\\w@])(?:${notAfterFirstName}${agent}(?![\\w])${notBeforeLastName}${shouted})`)
}

/** Why a message is a mention of this bot: the `addressed` an agent is told. */
export type MentionReason = 'tag' | 'name' | 'reply'

/**
 * Which kind of mention this message is, or undefined when it is none. A tag
 * outranks a reply, and a reply outranks a name. `byName`: the sender is one
 * whose bare word for the bot counts (Monty, never a bot).
 */
export function mentionReason(
  message: GateMessage | undefined,
  botUsername: string,
  extraPatterns?: string[],
  agent?: string,
  byName = false,
): MentionReason | undefined {
  const entities = message?.entities ?? message?.caption_entities ?? []
  const text = message?.text ?? message?.caption ?? ''
  for (const e of entities) {
    if (e.type === 'mention') {
      const mentioned = text.slice(e.offset, e.offset + e.length)
      if (mentioned.toLowerCase() === `@${botUsername}`.toLowerCase()) return 'tag'
    }
    if (e.type === 'text_mention' && e.user?.is_bot && e.user.username === botUsername) {
      return 'tag'
    }
  }

  if (nameMentionPattern(agent)?.test(text)) return 'tag'

  for (const pat of extraPatterns ?? []) {
    try {
      if (new RegExp(pat, 'i').test(text)) return 'tag'
    } catch {
      // Invalid user-supplied regex: skip it.
    }
  }

  // Reply to one of our messages counts as an implicit mention.
  if (!repliesToTopicRoot(message) && message?.reply_to_message?.from?.username === botUsername) return 'reply'

  if (byName && bareNamePattern(agent)?.test(text)) return 'name'

  return undefined
}

export function isMentioned(
  message: GateMessage | undefined,
  botUsername: string,
  extraPatterns?: string[],
  agent?: string,
  byName = false,
): boolean {
  return mentionReason(message, botUsername, extraPatterns, agent, byName) !== undefined
}

export function groupDecision(
  policy: GroupPolicy | undefined,
  senderId: string,
  message: GateMessage | undefined,
  botUsername: string,
  mentionPatterns?: string[],
  agent?: string,
  isForum = false,
  byName = false,
): 'deliver' | 'drop' {
  if (!policy) return 'drop'
  const groupAllowFrom = policy.allowFrom ?? []
  if (groupAllowFrom.length > 0 && !groupAllowFrom.includes(senderId)) return 'drop'
  const requireMention = requireMentionFor(policy, message?.message_thread_id, isForum)
  if (requireMention && !isMentioned(message, botUsername, mentionPatterns, agent, byName)) return 'drop'
  return 'deliver'
}
