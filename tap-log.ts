/**
 * One line in the bot's post log for each button tap in a group, written when
 * the tap arrives, before any handler runs.
 *
 * Spec: agents/Grady/design/BRIEF-bridge-logs-button-taps-2026-12-12.md.
 *
 * WHY. A tap that answers a question reached only the live session it was
 * handed to. The post logs held messages and reactions and no tap, so an
 * agent that read the log for Monty's answer found a tapped question
 * unanswered and asked again, and a tap whose hand-off failed left no record.
 *
 * THE SHAPE. The row follows the `reaction` line (own-sent.ts): the tapped
 * message is `tap_on` and the tapper is `user_id`, never `message_id` and
 * `from_id`. Every reader of the log that looks for a post of his keys on
 * those two fields, so a tap row is passed over by construction. Do not add
 * either field.
 *
 * GROUPS ONLY, as the rest of the log. A frozen button is not written: its
 * choice was made already and nobody is handed it. A tap by someone not on
 * the allowlist is written with handler "refused".
 *
 * The routing regexes live here, not in server.ts, so the handler a row names
 * and the handler the server runs are read from one place.
 */

import { isFrozen, splitSeparate, type Markup } from './button-state.ts'
import { parseAlertTap } from './alert-tap.ts'
import { isGroupChatType } from './post-log.ts'

/** A permission prompt's button: perm:<allow|deny|more>:<request id>. */
export const PERM_RE = /^perm:(allow|deny|more):([a-km-z]{5})$/
/** An open-document button by short id (omf-tap.ts). */
export const OMF_RE = /^omf:([0-9a-f]{6,16})$/
/** An open-document button by vault and path, the older form. */
export const OPEN_RE = /^open:([^:]+):(.+)$/

/** Which path takes a tap. `refused` is written by tapEntry for a tapper not on the allowlist. */
export type TapHandler = 'alert' | 'permission' | 'open' | 'agent' | 'refused'

/** The path a tap takes on an allowlisted user's tap, in the order the server tries them. */
export function tapKind(data: string): Exclude<TapHandler, 'refused'> {
  if (parseAlertTap(data)) return 'alert'
  if (PERM_RE.test(data)) return 'permission'
  if (OMF_RE.test(data) || OPEN_RE.test(data)) return 'open'
  return 'agent'
}

/** The text of the button whose callback_data is `raw`, or null when there is none. */
export function tapLabel(raw: string, markup: Markup): string | null {
  return (markup?.inline_keyboard ?? []).flat().find(b => b?.callback_data === raw)?.text || null
}

export type TapInput = {
  /** callback_data as Telegram delivered it, separate-questions mark included. */
  raw: string
  /** The tapped message's chat, as Telegram names it. */
  chat_type: string | undefined
  chat_id: string
  thread_id: number | null
  /** The tapped message's id; null when Telegram gave none. */
  tap_on: number | null
  user_id: string
  label: string | null
  /** The tapper is on the allowlist. */
  allowed: boolean
}

/**
 * The post-log line for a tap, or undefined when it writes none: a private
 * chat, and a frozen button. Pure: the caller hands it the clock's value and
 * the tee.
 */
export function tapEntry(p: TapInput, now: Date = new Date()): Record<string, unknown> | undefined {
  if (!isGroupChatType(p.chat_type)) return undefined
  const { data } = splitSeparate(p.raw)
  if (isFrozen(data)) return undefined
  return {
    ts: now.toISOString(),
    dir: 'in',
    type: 'tap',
    chat_id: p.chat_id,
    thread_id: p.thread_id,
    tap_on: p.tap_on,
    data,
    label: p.label,
    user_id: p.user_id,
    handler: p.allowed ? tapKind(data) : 'refused',
  }
}
