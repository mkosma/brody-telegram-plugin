/**
 * Button state: after Monty taps a button the bridge serves, the message's
 * keyboard shows what he chose.
 *
 * Monty, 2026-11-21 (Now Playing topic 532, Telegram msg 1855, relayed by
 * Maya). Design: Grady. A tap used to leave the keyboard exactly as it was,
 * so nothing in scrollback said which button had been pressed, or that any
 * had.
 *
 * A CHOICE IS FROZEN. The chosen button becomes "✓ <label>" and the others
 * are removed. A change of mind is a new message. The frozen button carries
 * FROZEN_DATA, so a second tap is answered with a toast and reaches no agent
 * and no command.
 *
 * A TAP THAT SHOWS OR OPENS SOMETHING IS MARKED, NOT FROZEN (SHOW_AND_KEEP).
 * An open button is not a choice between the buttons beside it: a message
 * citing three documents carries three, and an alert's "Show fix" sits beside
 * the Ignore and Snooze he has yet to pick. Removing the others there would
 * take away buttons he still needs. So that button gains the "✓ " and every
 * button stays, working. This narrows the design as written, which freezes
 * every tap; to freeze these too, empty SHOW_AND_KEEP.
 *
 * ROWS CAN BE SEPARATE QUESTIONS (BRIEF-bridge-separate-questions-on-one-
 * message-2026-11-30; Monty, FLEET 2313 msg 5161). The rule above assumed
 * every button on a message is one choice, so his tap on one question took
 * away the buttons of the question beside it. A sender that puts two or more
 * independent questions on one message says so with
 * `rows_are_separate_questions: true` on `reply`. The bridge then prefixes
 * every callback_data in that keyboard with SEPARATE_MARK, and a tap freezes
 * only the tapped button's row; every other row stays exactly as it was,
 * working. The mark is stripped before any handler or agent sees the data, so
 * the agent's callback_query carries the data it sent. Stateless by design:
 * the mark lives in the message Telegram holds, so it survives a bridge
 * restart with nothing to persist. Without the field, nothing changes.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

export const CHECK = '✓ '
/** callback_data of a frozen button. Not a prefix any handler serves. */
export const FROZEN_DATA = 'fz'
/** A frozen row of a separate-questions keyboard carries `fz:<row>`, so its toast names its own row. */
const FROZEN_ROW = /^fz:\d+$/

export function isFrozen(data: string): boolean {
  return data === FROZEN_DATA || FROZEN_ROW.test(data)
}

/** Prefixed to every callback_data of a separate-questions keyboard. Reserved: no sender may start one with it. */
export const SEPARATE_MARK = 'sq|'
/** Telegram's cap on callback_data, in bytes. */
export const CALLBACK_DATA_MAX = 64

/** A tapped button's data without the mark, and whether its keyboard's rows are separate questions. */
export function splitSeparate(raw: string): { data: string; separate: boolean } {
  return raw.startsWith(SEPARATE_MARK) ? { data: raw.slice(SEPARATE_MARK.length), separate: true } : { data: raw, separate: false }
}

/**
 * The keyboard a `reply` sends. Every callback_data is checked for the
 * reserved mark, and with `separate` each one is prefixed with it. Throws one
 * line, before anything is sent, for a callback_data that starts with the mark
 * or that the mark would push past CALLBACK_DATA_MAX bytes.
 */
export function outboundKeyboard<M extends Markup>(markup: M, separate: boolean): M {
  const rows = markup?.inline_keyboard
  if (!rows) return markup
  for (const b of rows.flat()) {
    const d = b?.callback_data
    if (typeof d !== 'string') continue
    if (d.startsWith(SEPARATE_MARK)) throw new Error(`button "${b.text}" refused: callback_data may not start with "${SEPARATE_MARK}", which the bridge reserves for rows_are_separate_questions.`)
    const bytes = Buffer.byteLength(SEPARATE_MARK + d, 'utf8')
    if (separate && bytes > CALLBACK_DATA_MAX) throw new Error(`button "${b.text}" refused: with rows_are_separate_questions its callback_data is ${bytes} bytes and Telegram's limit is ${CALLBACK_DATA_MAX}; shorten it to ${CALLBACK_DATA_MAX - SEPARATE_MARK.length} bytes.`)
  }
  if (!separate) return markup
  return { ...markup, inline_keyboard: rows.map(row => row.map(b => (typeof b?.callback_data === 'string' ? { ...b, callback_data: SEPARATE_MARK + b.callback_data } : b))) } as M
}

/** Taps that show or open something: omf: and open: documents, an alert's Show fix. */
export const SHOW_AND_KEEP: RegExp[] = [/^omf:/, /^open:/, /^al:fx:/]

export function showsOrOpens(data: string): boolean {
  return SHOW_AND_KEEP.some(re => re.test(data))
}

type Button = { text?: string; callback_data?: string; [k: string]: unknown }
export type Markup = { inline_keyboard?: Button[][] } | undefined

const marked = (text: string | undefined) => (text?.startsWith(CHECK) ? text : `${CHECK}${text ?? ''}`)

/**
 * The keyboard after a tap on the button carrying `data`, or undefined when
 * there is nothing to change: no keyboard, no such button, or a show button
 * already marked. Every other field of the button (its style) is kept. With
 * `separate`, a choice freezes only the tapped button's row, and every other
 * row is returned as it was.
 */
export function chosenKeyboard(markup: Markup, data: string, keepOthers: boolean, separate = false): { inline_keyboard: Button[][] } | undefined {
  const rows = markup?.inline_keyboard
  if (!rows) return undefined
  const tapped = rows.flat().find(b => b?.callback_data === data)
  if (!tapped) return undefined
  if (keepOthers) {
    if (tapped.text?.startsWith(CHECK)) return undefined
    return { inline_keyboard: rows.map(row => row.map(b => (b === tapped ? { ...b, text: marked(b.text) } : { ...b }))) }
  }
  if (separate) {
    return { inline_keyboard: rows.map((row, i) => (row.includes(tapped) ? [{ ...tapped, text: marked(tapped.text), callback_data: `${FROZEN_DATA}:${i}` }] : row)) }
  }
  return { inline_keyboard: [[{ ...tapped, text: marked(tapped.text), callback_data: FROZEN_DATA }]] }
}

export type MarkDeps = {
  /** editMessageReplyMarkup on the tapped message. */
  edit: (markup: { inline_keyboard: Button[][] }) => Promise<unknown>
  stderr: (s: string) => void
}

/**
 * Edit the tapped message's keyboard to show the tap. Never rejects. `raw` is
 * the callback_data as Telegram delivered it, mark and all.
 */
export async function markTapped(deps: MarkDeps, markup: Markup, raw: string): Promise<'frozen' | 'marked' | 'unchanged' | 'failed'> {
  const { data, separate } = splitSeparate(raw)
  const keep = showsOrOpens(data)
  const next = chosenKeyboard(markup, raw, keep, separate)
  if (!next) return 'unchanged'
  try {
    await deps.edit(next)
    return keep ? 'marked' : 'frozen'
  } catch (e) {
    deps.stderr(`button state: keyboard edit failed: ${e}\n`)
    return 'failed'
  }
}

/** The toast for a second tap on the frozen button carrying `data`. */
export function frozenToast(markup: Markup, data: string = FROZEN_DATA): string {
  const label = (markup?.inline_keyboard ?? []).flat().find(b => b?.callback_data === data)?.text
  const said = label ? `Already chosen: ${label.startsWith(CHECK) ? label.slice(CHECK.length) : label}` : 'Already chosen.'
  return said.length <= 200 ? said : `${Array.from(said).slice(0, 199).join('')}…`
}
