/**
 * The post log (the tee): one JSON line per group post this bridge sends or
 * receives, appended to a file of its own, ~/.agents/telegram-tee/<bot>.jsonl.
 * `tail-fleet-posts` (monty-ops) merges every bot's file into one timeline.
 *
 * NOT ONLY POSTS. A reaction that was not handed to the session is one line
 * (own-sent.ts, type "reaction"), a button tap in a group is one line
 * (tap-log.ts, type "tap"), and a reply that was held and never sent is one
 * line (one-answer.ts and work-home.ts, dir "held", type "hold"), which names no message.
 * What a post said would happen without an answer is one line (question-line.ts,
 * type "ask"), which names its post in `sent_as`. The first two name the message in a field other than
 * `message_id` and the user in one other than `from_id`, so a reader that
 * takes a post of his by those two fields passes them over.
 *
 * Spec: agents/Grady/design/SPEC-bridge-tee-topic-gate-tag-relay-2026-11-09,
 * item 1.
 *
 * WHY ONE FILE PER BOT. Two bridges never append to the same file, so there is
 * no interleaving question and rotation can never race another writer.
 *
 * WHY IT CANNOT FAIL A SEND. Every write is local disk, inside try/catch, and a
 * failure costs one stderr line. No bridge writes to another host's disk: the
 * reply path must not gain an NFS dependency it did not have.
 *
 * GROUPS ONLY. A DM to an agent stays between Monty and that agent, so a DM is
 * never written here, in either direction.
 */

import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export const TEE_MAX_BYTES = 10 * 1024 * 1024

export const TEE_DIR = process.env.TELEGRAM_TEE_DIR ?? join(homedir(), '.agents', 'telegram-tee')

export type TeeFs = {
  mkdirSync: typeof mkdirSync
  chmodSync: typeof chmodSync
  statSync: typeof statSync
  renameSync: typeof renameSync
  appendFileSync: typeof appendFileSync
}

const realFs: TeeFs = { mkdirSync, chmodSync, statSync, renameSync, appendFileSync }

export type Tee = (entry: Record<string, unknown>) => void

/**
 * Telegram chat ids: a user (so a DM) is positive, a group or supergroup is
 * negative. The outbound tools are handed only a chat_id, so this is how the
 * reply path tells a group from a DM without an extra API call.
 */
export function isGroupChatId(chat_id: string | number): boolean {
  return /^-\d+$/.test(String(chat_id))
}

export function isGroupChatType(type: string | undefined): boolean {
  return type === 'group' || type === 'supergroup'
}

export function makeTee(opts: {
  dir: string
  bot: () => string
  fs?: TeeFs
  maxBytes?: number
  stderr?: (line: string) => void
}): Tee {
  const fs = opts.fs ?? realFs
  const max = opts.maxBytes ?? TEE_MAX_BYTES
  const stderr = opts.stderr ?? ((l: string) => { process.stderr.write(l) })
  return entry => {
    try {
      const bot = opts.bot()
      // Before polling starts the bridge does not know its own username, so it
      // has no file to name. Say so rather than invent one.
      if (!bot) throw new Error('bot username not known yet')
      fs.mkdirSync(opts.dir, { recursive: true, mode: 0o700 })
      fs.chmodSync(opts.dir, 0o700)
      const file = join(opts.dir, `${bot}.jsonl`)
      try {
        // One generation, as chronometer does: the old .1 is replaced.
        if (fs.statSync(file).size >= max) fs.renameSync(file, `${file}.1`)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      }
      fs.appendFileSync(file, JSON.stringify({ ...entry, bot }) + '\n', { mode: 0o600 })
    } catch (err) {
      stderr(`telegram channel: post log write failed (send unaffected): ${err}\n`)
    }
  }
}

/** Never let a tee throw into its caller, whatever tee it was handed. */
export function safeTee(tee: Tee | undefined, entry: Record<string, unknown>): void {
  if (!tee) return
  try { tee(entry) } catch {}
}

/**
 * One button as the log keeps it. `data` is the callback_data Telegram was
 * sent, or "copy" for a copy_text button. The copied text is never written:
 * it is a command for Monty, and it stays out of the record.
 */
export type TeeButton = { row: number; text: string; data: string | null }

/**
 * The buttons of an outbound message's reply_markup, one entry per button in
 * row order (`row` is the 0-based index of its row). No markup, or a markup
 * with no buttons, is undefined: the caller writes no `buttons` key then.
 */
export function teeButtons(markup: unknown): TeeButton[] | undefined {
  const rows = (markup as { inline_keyboard?: unknown } | undefined)?.inline_keyboard
  if (!Array.isArray(rows)) return undefined
  const out: TeeButton[] = []
  rows.forEach((row, r) => {
    if (!Array.isArray(row)) return
    for (const b of row as Array<Record<string, unknown> | undefined>) {
      if (!b) continue
      const data = b.copy_text !== undefined
        ? 'copy'
        : typeof b.callback_data === 'string' ? b.callback_data : null
      out.push({ row: r, text: String(b.text ?? ''), data })
    }
  })
  return out.length ? out : undefined
}

/**
 * One button as the whole keyboard keeps it: every field Telegram was sent
 * (style, url, callback_data, ...), except a copy_text payload, which is
 * replaced by `copy: true`. The copied text is a command for Monty and never
 * enters the record, so a copy button can be seen but not put back.
 */
export type TeeKeyButton = Record<string, unknown>

/**
 * The keyboard of an outbound message's reply_markup as the log keeps it, one
 * array per row. No markup, or one with no rows, is []: the message has no
 * keyboard, which is also what Telegram leaves after an edit with none.
 */
export function teeKeyboard(markup: unknown): TeeKeyButton[][] {
  const rows = (markup as { inline_keyboard?: unknown } | undefined)?.inline_keyboard
  if (!Array.isArray(rows)) return []
  return rows.map(row => (Array.isArray(row)
    ? (row as Array<Record<string, unknown> | undefined>).flatMap(b => {
      if (!b) return []
      if (b.copy_text === undefined) return [{ ...b }]
      const { copy_text: _payload, ...rest } = b
      return [{ ...rest, copy: true }]
    })
    : []))
}

/**
 * The reply_markup an out line was written for, whole, on the entry under a
 * symbol key. JSON cannot carry a symbol, so it never reaches the file: it is
 * there for keyboard-now.ts, which remembers a copy button's text in memory
 * so an edit can send the keyboard back. Symbol.for, so a reloaded outbound.ts
 * and the server read the same key.
 */
export const RAW_MARKUP = Symbol.for('post-log-raw-markup')

/**
 * One line for an outbound message, out or edit. `rendered` and `entities` are
 * Telegram's own text and entities for the message, from its answer to the
 * send or the edit: the only copy that can be put back exactly. Without
 * `rendered` the line carries no entities either, because nothing says what
 * the message holds; a reader must not assume it has none. Entities are []
 * when Telegram sent none.
 */
export function outEntry(p: {
  chat_id: string
  thread_id?: number
  message_id: number
  reply_to?: number
  text: string
  edit: boolean
  /** The reply_markup the message was sent (or edited) with, if any. */
  reply_markup?: unknown
  /** Telegram's text of the message, as its answer gave it. */
  rendered?: string
  /** Telegram's entities for `rendered`; [] when there are none. */
  entities?: unknown[]
  /** Telegram's link_preview_options for the message, when its answer gives them: set only when the preview was changed. */
  link_preview_options?: unknown
  /** The bridge wrote this post itself (a command's answer, a failure line): it is not the agent's (one-answer.ts). */
  by_bridge?: true
  /** Werner's post in a breakdown: it spends no answer in the topic (one-answer.ts, rule 6). */
  in_breakdown?: true
}): Record<string, unknown> {
  const buttons = teeButtons(p.reply_markup)
  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    dir: 'out',
    chat_id: p.chat_id,
    thread_id: p.thread_id ?? null,
    message_id: p.message_id,
    reply_to: p.reply_to ?? null,
    text: p.text,
    edit: p.edit,
    ...(p.by_bridge ? { by_bridge: true } : {}),
    ...(p.in_breakdown ? { in_breakdown: true } : {}),
    ...(buttons ? { buttons } : {}),
    keyboard: teeKeyboard(p.reply_markup),
    ...(p.rendered !== undefined ? { rendered: p.rendered, entities: p.entities ?? [] } : {}),
    ...(p.rendered !== undefined && p.link_preview_options !== undefined ? { link_preview_options: p.link_preview_options } : {}),
  }
  // Not enumerable: a copy of the entry, and anything that compares or prints it, never sees it.
  Object.defineProperty(entry, RAW_MARKUP, { value: p.reply_markup, enumerable: false })
  return entry
}

type InboundMessage = {
  message_id?: number
  message_thread_id?: number
  reply_to_message?: { message_id?: number }
}
type InboundChat = { id: number | string; type?: string }
type InboundFrom = { id: number; username?: string; first_name?: string; is_bot?: boolean }

/**
 * Run the inbound gate and log the message whatever the gate decides. The log
 * line is written even when `decide` throws, so a message the gate drops, or
 * chokes on, is still on the record with delivered:false.
 */
export function teeInbound<R extends { action: string }>(
  p: {
    message: InboundMessage | undefined
    chat: InboundChat | undefined
    from: InboundFrom | undefined
    text: string
    tee: Tee | undefined
  },
  decide: () => R,
): R {
  let result: R | undefined
  try {
    result = decide()
    return result
  } finally {
    if (p.chat && isGroupChatType(p.chat.type)) {
      safeTee(p.tee, {
        ts: new Date().toISOString(),
        dir: 'in',
        chat_id: String(p.chat.id),
        thread_id: p.message?.message_thread_id ?? null,
        message_id: p.message?.message_id ?? null,
        reply_to: p.message?.reply_to_message?.message_id ?? null,
        from_user: p.from?.username ?? p.from?.first_name ?? null,
        from_id: p.from != null ? String(p.from.id) : null,
        from_is_bot: p.from?.is_bot ?? false,
        text: p.text,
        delivered: result?.action === 'deliver',
      })
    }
  }
}
