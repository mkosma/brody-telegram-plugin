/**
 * The pure half of the bridge's inbound decisions: what gate() decides, what
 * text a message is logged under, which updates are polled, and how the
 * channel .env is read. Kept out of server.ts because importing server.ts
 * starts the bot, and shared with wake-check.ts, which must decide exactly as
 * the bridge would without being the bridge
 * (SPEC-on-call-agents-wake-and-sleep-2026-11-09, "The wake check").
 *
 * Nothing here writes anything. gate()'s side effects (pruning expired
 * pairings, issuing a pairing code) stay in server.ts.
 */

import { groupDecision, mentionReason, requireMentionFor, type GateMessage, type GroupPolicy, type MentionReason } from './group-gate.ts'

/** The update kinds the bridge polls for. Passed to getUpdates by bot.start() and by the wake check. */
export const ALLOWED_UPDATES = [
  'message',
  'callback_query',
  'message_reaction',
  'message_reaction_count',
] as const

export type GateAccess = {
  dmPolicy: 'pairing' | 'allowlist' | 'disabled'
  allowFrom: string[]
  groups: Record<string, GroupPolicy>
  mentionPatterns?: string[]
}

export type InboundDecision = 'deliver' | 'drop' | 'pair'

/**
 * Monty: a sender who is not a bot and is in the bridge's top-level
 * `allowFrom`. The authority /invite and the context stamp use; no id is
 * written anywhere.
 */
export function fromMonty(allowFrom: string[], from: { id: number; is_bot?: boolean } | undefined): boolean {
  if (!from || from.is_bot) return false
  return allowFrom.includes(String(from.id))
}

/**
 * gate()'s decision, without its side effects. 'pair' means a DM from a
 * stranger under dmPolicy "pairing": gate() then issues or re-sends a code, or
 * drops it when the pending cap is reached. Nothing is delivered to the
 * session either way.
 */
export function inboundDecision(
  access: GateAccess,
  p: {
    from?: { id: number; is_bot?: boolean }
    chat?: { id: number | string; type?: string; is_forum?: boolean }
    message?: GateMessage
  },
  botUsername: string,
  agent: string,
): InboundDecision {
  if (access.dmPolicy === 'disabled') return 'drop'

  const from = p.from
  if (!from) return 'drop'
  const senderId = String(from.id)
  const chatType = p.chat?.type

  if (chatType === 'private') {
    if (access.allowFrom.includes(senderId)) return 'deliver'
    if (access.dmPolicy === 'allowlist') return 'drop'
    return 'pair'
  }

  if (chatType === 'group' || chatType === 'supergroup') {
    // requireMention can be set per thread (groups[id].threads[thread_id]),
    // and in a forum the thread entry alone decides; see group-gate.ts.
    // access.json is re-read on every message. Monty's own word for the bot
    // (its agent name) is a mention; nobody else's is.
    const policy = access.groups[String(p.chat!.id)]
    return groupDecision(policy, senderId, p.message, botUsername, access.mentionPatterns, agent, p.chat!.is_forum === true, fromMonty(access.allowFrom, from))
  }

  return 'drop'
}

/**
 * Why a group message the gate delivers was delivered, when the only reason
 * is a mention: the `addressed` attribute of its channel event. undefined for
 * a DM, for a post where the bot hears everything (it needed no mention), and
 * for a message that is no mention. It reads the mention as the gate does, by
 * the same code, and writes nothing: a mention changes no presence.
 */
export function addressedBy(
  access: Pick<GateAccess, 'allowFrom' | 'groups' | 'mentionPatterns'>,
  p: {
    from?: { id: number; is_bot?: boolean }
    chat?: { id: number | string; type?: string; is_forum?: boolean }
    message?: GateMessage
  },
  botUsername: string,
  agent: string,
): MentionReason | undefined {
  if (p.chat?.type !== 'group' && p.chat?.type !== 'supergroup') return undefined
  const policy = access.groups[String(p.chat.id)]
  if (!policy) return undefined
  if (!requireMentionFor(policy, p.message?.message_thread_id, p.chat.is_forum === true)) return undefined
  return mentionReason(p.message, botUsername, access.mentionPatterns, agent, fromMonty(access.allowFrom, p.from))
}

/** `@everyone` as a whole word, in any case: `hi @Everyone,` is one; `x@everyone.com` and `@everyone2` are not. */
export const EVERYONE_RE = /(^|[^\w@])@everyone(?![\w])/i

/**
 * SPEC-bridge-presence-by-invite-2026-11-19, amendment D: is this post
 * Monty's `@everyone` in a topic this bot is present in? Then it is a tag to
 * this bot, and the bridge delivers it with tagged="everyone". Present is the
 * gate's own test. In an absent topic `@everyone` is nothing: it is no
 * mention (group-gate.ts never reads it), so it is not delivered. From anyone
 * but Monty it is plain text.
 */
export function everyoneTagged(
  access: Pick<GateAccess, 'allowFrom' | 'groups'>,
  p: {
    from?: { id: number; is_bot?: boolean }
    chat?: { id: number | string; type?: string; is_forum?: boolean }
    message?: GateMessage
  },
): boolean {
  if (p.chat?.type !== 'group' && p.chat?.type !== 'supergroup') return false
  if (!fromMonty(access.allowFrom, p.from)) return false
  const policy = access.groups[String(p.chat.id)]
  if (!policy) return false
  if (requireMentionFor(policy, p.message?.message_thread_id, p.chat.is_forum === true)) return false
  return EVERYONE_RE.test(p.message?.text ?? p.message?.caption ?? '')
}

// Filenames and titles are uploader-controlled. They land inside the <channel>
// notification, where delimiter chars would let the uploader break out of the
// tag or forge a second meta entry.
export function safeName(s: string | undefined): string | undefined {
  return s?.replace(/[<>\[\]\r\n;]/g, '_')
}

export type InboundMedia = {
  text?: string
  caption?: string
  photo?: unknown[]
  document?: { file_name?: string }
  voice?: unknown
  audio?: { file_name?: string; title?: string }
  video?: unknown
  video_note?: unknown
  sticker?: { emoji?: string }
}

/**
 * The text a message reaches handleInbound with, which is the text the post
 * log records. undefined for a message kind the bridge has no handler for:
 * the bridge neither delivers nor logs one of those.
 */
export function inboundText(m: InboundMedia): string | undefined {
  if (m.text != null) return m.text
  if (m.photo) return m.caption ?? '(photo)'
  if (m.document) return m.caption ?? `(document: ${safeName(m.document.file_name) ?? 'file'})`
  if (m.voice) return m.caption ?? '(voice message)'
  if (m.audio) return m.caption ?? `(audio: ${safeName(m.audio.title) ?? safeName(m.audio.file_name) ?? 'audio'})`
  if (m.video) return m.caption ?? '(video)'
  if (m.video_note) return '(video note)'
  if (m.sticker) return `(sticker${m.sticker.emoji ? ` ${m.sticker.emoji}` : ''})`
  return undefined
}

/**
 * The channel .env, as KEY=VALUE lines. The first occurrence of a key wins,
 * which is what server.ts's "real env wins" loop has always done.
 */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const m = line.match(/^(\w+)=(.*)$/)
    if (m && !(m[1] in out)) out[m[1]] = m[2]
  }
  return out
}
