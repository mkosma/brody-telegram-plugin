/**
 * The keyboard a message has now, so an edit of its text can send it back.
 *
 * Brief: agents/Grady/design/BRIEF-the-bridge-tells-an-agent-where-it-is-posting-2026-12-19,
 * part A.
 *
 * WHY. Telegram removes the keyboard of a message edited without a
 * reply_markup, and the Bot API cannot fetch a message. edit_message sent
 * none, so every edit of a post with buttons took its buttons away: Page's
 * Today list lost them twice on 2026-12-15.
 *
 * THE POST LOG IS THE RECORD. Every send and every edit this bridge makes of
 * a group post writes one out line with the keyboard the message was left
 * with (post-log.ts, `keyboard`), the freeze after his tap included
 * (server.ts, logGroupEdit). The newest out line for a message is its
 * keyboard now. A frozen keyboard is therefore sent back frozen: a tapped
 * button never comes back to life.
 *
 * NEVER A GUESS. No line for the message, a line that does not parse, a line
 * from before the log kept keyboards, or a log that cannot be read: the
 * answer is `known: false` with the reason, and the caller edits as it did
 * before and says the buttons were removed.
 *
 * A COPY BUTTON. The log never holds a copy button's text (post-log.ts), so
 * the log alone cannot put one back. SentKeyboards keeps, in memory only, the
 * whole keyboard of each post this process sent or edited. It is used only
 * when the log's newest line shows the same keyboard, so it supplies the
 * copied text and never decides which keyboard the message has. After a
 * restart it is empty, and such a post is `known: false`.
 *
 * ONE AT A TIME PER MESSAGE. MessageTurns runs the bridge's own changes to one
 * message in turn: an edit_message reads the keyboard, sends and logs before
 * a tap's freeze of the same message starts, or after it has logged. Without
 * it a tap that landed while an edit was being sent could be undone by it.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import { RAW_MARKUP, teeKeyboard, type Tee } from './post-log.ts'

type Button = Record<string, unknown>
export type KeyboardMarkup = { inline_keyboard: Button[][] }

/** The keyboard a message has now (no rows: it has none), or why the bridge cannot tell. */
export type KeyboardNow = { known: true; markup: KeyboardMarkup } | { known: false; why: string }

/** The reason the brief words: nothing in the log names this message. */
export const NO_ENTRY = 'the post log has no entry for this message'
export const LOG_UNREADABLE = 'the post log could not be read'
export const LINE_UNREADABLE = "the post log's newest line for this message could not be read"
export const NO_KEYBOARD_FIELD = "the post log's line for this message is from before the log kept keyboards"
export const COPY_NOT_KEPT = "it has a copy button, and the post log does not keep a copy button's text"

/** How many posts' whole keyboards are remembered. */
export const SENT_KEYBOARDS_MAX = 500

const key = (chat_id: string | number, message_id: number) => `${chat_id}/${message_id}`

/**
 * The whole keyboard, copy text included, of each post this process sent or
 * edited, by chat and message id. In memory only: the copied text is a
 * command for Monty and is never written anywhere.
 */
export class SentKeyboards {
  private boards = new Map<string, KeyboardMarkup>()
  constructor(private max: number = SENT_KEYBOARDS_MAX) {}

  note(chat_id: string | number, message_id: number, markup: unknown): void {
    const rows = (markup as { inline_keyboard?: unknown } | undefined)?.inline_keyboard
    const k = key(chat_id, message_id)
    this.boards.delete(k)
    if (!Array.isArray(rows) || rows.length === 0) return
    this.boards.set(k, { inline_keyboard: rows as Button[][] })
    while (this.boards.size > this.max) this.boards.delete(this.boards.keys().next().value as string)
  }

  get(chat_id: string | number, message_id: number): KeyboardMarkup | undefined {
    return this.boards.get(key(chat_id, message_id))
  }

  /** The same tee, noting the keyboard each out line was written for (post-log.ts, RAW_MARKUP). */
  wrap(tee: Tee): Tee {
    return entry => {
      if (entry.dir === 'out' && typeof entry.message_id === 'number' && entry.chat_id != null) {
        this.note(String(entry.chat_id), entry.message_id, (entry as Record<PropertyKey, unknown>)[RAW_MARKUP])
      }
      tee(entry)
    }
  }
}

export type KeyboardDeps = {
  /** The post log's directory and this bot's username: its file is <dir>/<bot>.jsonl. */
  dir: string
  bot: () => string
  sent?: SentKeyboards
  read?: (file: string) => string
}

type Found = { line: Record<string, unknown> } | { damaged: true } | undefined

/** The newest out line for this message in one file's text, reading from its end. */
function newestIn(text: string, chat_id: string, message_id: number): Found {
  // Cheap before the parse: only a line that names this message id is parsed.
  const names = new RegExp(`"message_id":\\s*${message_id}(?!\\d)`)
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]
    if (!names.test(l)) continue
    let e: Record<string, unknown>
    try {
      e = JSON.parse(l) as Record<string, unknown>
    } catch {
      // A line cut short that names this message: what it said is lost, and an older line is the wrong keyboard.
      return { damaged: true }
    }
    if (e === null || typeof e !== 'object') continue
    if (e.dir !== 'out' || e.message_id !== message_id || String(e.chat_id) !== chat_id) continue
    return { line: e }
  }
  return undefined
}

const hasCopy = (rows: Button[][]): boolean => rows.some(row => row.some(b => b?.copy === true))

/** The keyboard this message has now, by this bot's post log. Never throws. */
export function keyboardNow(deps: KeyboardDeps, chat_id: string, message_id: number): KeyboardNow {
  try {
    const bot = deps.bot()
    // Before polling starts the bridge does not know its own username, so it has no log to read.
    if (!bot) return { known: false, why: LOG_UNREADABLE }
    const read = deps.read ?? ((f: string) => readFileSync(f, 'utf8'))
    const file = join(deps.dir, `${bot}.jsonl`)
    let found: Found
    // The current file, then the rotated generation: the newest line is in the first that has one.
    for (const f of [file, `${file}.1`]) {
      let text: string
      try {
        text = read(f)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
        return { known: false, why: LOG_UNREADABLE }
      }
      found = newestIn(text, chat_id, message_id)
      if (found) break
    }
    if (!found) return { known: false, why: NO_ENTRY }
    if ('damaged' in found) return { known: false, why: LINE_UNREADABLE }
    const rows = found.line.keyboard
    if (!Array.isArray(rows) || rows.some(row => !Array.isArray(row))) return { known: false, why: NO_KEYBOARD_FIELD }
    const logged = rows as Button[][]
    if (!hasCopy(logged)) return { known: true, markup: { inline_keyboard: logged } }
    // The log shows a copy button without its text. This process's own record supplies it, when it is the same keyboard.
    const mine = deps.sent?.get(chat_id, message_id)
    if (mine && JSON.stringify(teeKeyboard(mine)) === JSON.stringify(logged)) return { known: true, markup: mine }
    return { known: false, why: COPY_NOT_KEPT }
  } catch {
    return { known: false, why: LOG_UNREADABLE }
  }
}

/** A turn waits at most this long for the one before it: a hung Telegram call must not hold a message for good. */
export const TURN_WAIT_MS = 15_000

/**
 * The bridge's changes to one message, one at a time, in the order they were
 * asked for. A change that fails, or one that outlasts `waitMs`, does not
 * stop the next.
 */
export class MessageTurns {
  private tails = new Map<string, Promise<void>>()
  constructor(private waitMs: number = TURN_WAIT_MS) {}

  run<T>(chat_id: string | number, message_id: number, change: () => Promise<T>): Promise<T> {
    const k = key(chat_id, message_id)
    const before = this.tails.get(k)
    const mine = (before ? this.bounded(before) : Promise.resolve()).then(change)
    const tail = mine.then(() => {}, () => {})
    this.tails.set(k, tail)
    void tail.then(() => { if (this.tails.get(k) === tail) this.tails.delete(k) })
    return mine
  }

  private bounded(before: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>(resolve => { timer = setTimeout(resolve, this.waitMs) })
    return Promise.race([before, late]).finally(() => clearTimeout(timer))
  }
}
