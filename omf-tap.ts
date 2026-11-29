/**
 * The server-side open of an `omf:<id>` button tap, and the one reply that
 * says so when the open fails.
 *
 * WHY THE REPLY. The tap is toasted ("Opening x") before open-markdown-file
 * runs, so a failed open used to reach only this process's stderr: Monty
 * tapped, saw the toast, and nothing opened, with no explanation. Now a
 * nonzero exit or a timeout posts one short line into the tapped message's
 * chat and thread. Success posts nothing. The open is never retried, and the
 * reply is sent after the open has finished, so it cannot delay it.
 *
 * NO PATHS. The reason is the first line of the script's stderr with every
 * absolute path removed, because a message to Monty carries no file paths.
 *
 * WHERE THE STORE IS. open-button pins the id store to maxi, and bridges run
 * on maxi and on mini (Maya's). So the store is read the way open-button
 * writes it: the local path on maxi, maxi's mount on any other host, and
 * OPEN_BUTTONS_STORE over both for drills. Until 2026-11-29 the path was
 * hard-coded local, so every tap on Maya's bot found no file and said "That
 * link has expired" (Monty, FLEET 39 msg 4672: "Your buttons do nothing").
 *
 * UNREADABLE IS NOT EXPIRED. A store that cannot be read toasts that it
 * cannot be reached and raises one P1 through fleet-andon, resolved on the
 * next good read. Only an id missing from a readable store has expired.
 *
 * THE TARGET IS IN MAXI'S TERMS, because open-button stores it that way. On
 * any other host it is rewritten to that host's name for the same bytes
 * before open-markdown-file gets it, which then crosses to maxi over ssh.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { readFileSync } from 'fs'
import type { Runner } from './tag-relay.ts'

/** The host open-button pins the store to. */
export const STORE_HOST = 'maxi'
export const CANONICAL_STORE = '/Users/monty/.agents/_store/open-buttons.json'
export const AWAY_STORE = `/Volumes/${STORE_HOST}/.agents/_store/open-buttons.json`
export const EXPIRED_TOAST = 'That link has expired.'
export const STORE_UNREADABLE_TOAST = `Can't reach the button list on ${STORE_HOST}`
export const STORE_ALERT_FALLBACK_OWNER = 'Grady'
export const storeAlertKey = (host: string) => `omf-store-unreadable@${host}`

const HOME = '/Users/monty/'

/** The store as open-button resolves it (its _default_store), from this host. */
export function storePath(host: string, env: Record<string, string | undefined> = process.env): string {
  return env.OPEN_BUTTONS_STORE || (host === STORE_HOST ? CANONICAL_STORE : AWAY_STORE)
}

/**
 * A stored target, which is a path as maxi sees it, as `host` addresses the
 * same bytes: maxi's home is its mount, and this host's own mount (which no
 * host has of itself) is its home. A third host's mount reads the same.
 */
export function targetOnThisHost(target: string, host: string): string {
  if (host === STORE_HOST) return target
  const own = `/Volumes/${host}/`
  if (target.startsWith(own)) return HOME + target.slice(own.length)
  if (target.startsWith(HOME)) return `/Volumes/${STORE_HOST}/` + target.slice(HOME.length)
  return target
}

export type StoreLookup =
  | { kind: 'found'; target: string }
  | { kind: 'expired' }
  | { kind: 'unreadable'; why: string }

const readText = (path: string): string => readFileSync(path, 'utf8')

/** One id looked up in the store. A file that is missing or is not a JSON object is unreadable, never expired. */
export function lookupButton(path: string, id: string, read: (path: string) => string = readText): StoreLookup {
  let store: unknown
  try {
    store = JSON.parse(read(path))
  } catch (e) {
    return { kind: 'unreadable', why: e instanceof Error ? e.message : String(e) }
  }
  if (store === null || typeof store !== 'object' || Array.isArray(store)) {
    return { kind: 'unreadable', why: 'it is not a JSON object' }
  }
  const target = (store as Record<string, unknown>)[id]
  return typeof target === 'string' && target ? { kind: 'found', target } : { kind: 'expired' }
}

export type StoreAlarmDeps = {
  /** Runs fleet-andon with these arguments. Never awaited, never fails a tap. */
  andon: (argv: string[]) => void
  host: string
  /** Whose queue the P1 goes to: the agent whose bridge this is. */
  owner: string
  path: string
}

/**
 * Raises once when the store goes unreadable and resolves on the next good
 * read. The first good read of a process resolves too, because the latch
 * outlives the process that raised it; resolving an unlatched key is a no-op.
 */
export function storeAlarm(deps: StoreAlarmDeps) {
  const key = storeAlertKey(deps.host)
  let state: 'unknown' | 'good' | 'bad' = 'unknown'
  return {
    saw(lookup: StoreLookup): void {
      if (lookup.kind !== 'unreadable') {
        if (state !== 'good') deps.andon(['--key', key, '--resolve', '--owner', deps.owner])
        state = 'good'
        return
      }
      if (state === 'bad') return
      state = 'bad'
      deps.andon([
        '--severity', 'P1', '--owner', deps.owner, '--key', key,
        '--title', `bridge: the open-button store is unreadable from ${deps.host}`,
        '--message', `${deps.owner}'s bridge on ${deps.host} could not read ${deps.path}, so a tap on a document button there opens nothing and says "${STORE_UNREADABLE_TOAST}". ${lookup.why}`,
      ])
    },
  }
}

export type TapLookupDeps = {
  host: string
  path: string
  alarm: { saw: (lookup: StoreLookup) => void }
  stderr: (s: string) => void
  read?: (path: string) => string
}

/** What a tapped id answers with: the toast, and the target to open when there is one. */
export function resolveTap(deps: TapLookupDeps, id: string): { toast: string; target?: string } {
  const found = lookupButton(deps.path, id, deps.read)
  deps.alarm.saw(found)
  if (found.kind === 'unreadable') {
    deps.stderr(`omf store unreadable: ${deps.path}: ${found.why}\n`)
    return { toast: STORE_UNREADABLE_TOAST }
  }
  // Say so rather than spinning. A button whose id has been swept is a real
  // state and the tap must not look like a silent failure.
  if (found.kind === 'expired') return { toast: EXPIRED_TOAST }
  const target = targetOnThisHost(found.target, deps.host)
  return { toast: `Opening ${target.split('/').pop()}`, target }
}

export const OMF_BIN = '/Users/monty/.local/bin/open-markdown-file'
export const OMF_TIMEOUT_MS = 15000
export const REASON_MAX = 120

/** spawnRunner's exit code for a process it killed at the timeout. */
const RC_TIMEOUT = 124

type Button = { text?: string; callback_data?: string }
type ReplyMarkup = { inline_keyboard?: Button[][] } | undefined

/** The tapped button's own text, found by its callback data. */
export function tappedLabel(data: string, replyMarkup: ReplyMarkup): string | undefined {
  return (replyMarkup?.inline_keyboard ?? []).flat().find(b => b?.callback_data === data)?.text || undefined
}

/**
 * Remove absolute paths: a quoted one whole, spaces and all, and an unquoted
 * one up to the next space, quote or closing `)`, `]`, `,`, `;`. `~/x`
 * counts. `and/or` and a vault-relative `WIP:Vera/x.md` do not start a
 * path.
 */
export function stripPaths(s: string): string {
  return s
    .replace(/'~?\/[^']*'|"~?\/[^"]*"|`~?\/[^`]*`|(?<![\w.~-])~?\/[^\s'"`)\],;]*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function cut(s: string, max: number): string {
  if (s.length <= max) return s
  let out = ''
  for (const ch of Array.from(s)) {
    if (out.length + ch.length > max - 1) break
    out += ch
  }
  return `${out}…`
}

export function failureReason(rc: number, stderr: string): string {
  if (rc === RC_TIMEOUT) return `timed out after ${OMF_TIMEOUT_MS / 1000}s`
  const first = stderr.split('\n').map(l => l.trim()).find(l => l.length > 0) ?? ''
  return cut(stripPaths(first), REASON_MAX) || `exited ${rc}`
}

export type OmfTapDeps = {
  run: Runner
  send: (chat_id: string, text: string, thread_id: number | undefined) => Promise<unknown>
  stderr: (s: string) => void
}

export type OmfTap = {
  target: string
  label: string | undefined
  /** Absent when the tapped message cannot be found; then nothing is posted. */
  chat_id: string | undefined
  thread_id: number | undefined
}

/** Run the open; on failure post one reply. Resolves 'opened' or 'failed', never rejects. */
export async function openTapped(deps: OmfTapDeps, tap: OmfTap): Promise<'opened' | 'failed'> {
  const r = await deps.run([OMF_BIN, tap.target, '--clicked', '--quiet'], undefined, OMF_TIMEOUT_MS)
  if (r.rc === 0) return 'opened'
  deps.stderr(`omf open failed: rc=${r.rc} ${r.stderr}\n`)
  if (tap.chat_id == null) return 'failed'
  const text = `Couldn't open ${tap.label ?? 'that document'}: ${failureReason(r.rc, r.stderr)}`
  try {
    await deps.send(tap.chat_id, text, tap.thread_id)
  } catch (e) {
    deps.stderr(`omf failure reply not sent: ${e}\n`)
  }
  return 'failed'
}
