/**
 * Werner's bridge starts the breakdown watch at once (BRIEF-breakdown-signal-hears-exclamation-marks-2026-12-12,
 * third build, item 2). A breakdown signal on Monty's post, or any post in a topic with an open watch,
 * runs bring-werner-to-a-breakdown (monty-ops shell/bin), detached, so a slow or failing run never holds
 * up or drops the post. The Chronometer row (bring-werner-to-a-breakdown-maxi, every 120s) stays the
 * backstop: it is the run that picks up a signal this throttle let pass, and the one that sends an opening
 * item once its 3 minutes are up.
 *
 * NO TIMERS. The brief asks for one more run after a burst, and for a run at 3 minutes. Both would be
 * in-process timers scheduling a future run, which the fleet's rules forbid (a scheduled run is a
 * Chronometer row). So a post inside the 10 seconds after a run starts nothing, and the backstop covers it.
 *
 * The script's own lock makes overlapping runs safe. Its opening item, its watches and its state are its
 * own; this module reads the state file only to see whether a topic has an open watch.
 */

import { spawn } from 'child_process'
import { readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { isGroupChatId, TEE_DIR, type Tee } from './post-log.ts'

/** The agent whose bridge runs the watch. */
export const WATCH_AGENT = 'Werner'

/** The script's state file, beside the post log: its open watches are keyed "<chat_id>/<thread_id>". */
export const WATCH_FILE = join(TEE_DIR, 'breakdown-watch.json')

/** The script, as installed on maxi (monty-ops shell/bin, linked into ~/.local/bin). */
export const WATCH_BIN = process.env.BRING_WERNER_BIN ?? join(homedir(), '.local', 'bin', 'bring-werner-to-a-breakdown')

/** At most one run start in this many milliseconds. */
export const MIN_RUN_GAP_MS = 10_000

/** The script's key for a topic's watch: "<chat_id>/<thread_id>", with "None" for a group with no topic. */
export const watchKey = (chat_id: string, thread_id: number | null | undefined): string => `${chat_id}/${thread_id ?? 'None'}`

/** Is a topic watched? */
export function watchOpenIn(file: string, chat_id: string, thread_id: number | null): boolean {
  let state: unknown
  try {
    state = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return false
  }
  const watches = (state as { watches?: unknown } | null)?.watches
  if (!watches || typeof watches !== 'object') return false
  return Object.prototype.hasOwnProperty.call(watches, watchKey(chat_id, thread_id))
}

/** Start one run of the script, detached and unreferenced: the bridge does not wait for it. */
export function startWatchRun(bin: string, stderr: (line: string) => void): void {
  try {
    const child = spawn(bin, [], { detached: true, stdio: 'ignore' })
    child.on('error', err => stderr(`telegram channel: breakdown watch run did not start (post unaffected): ${err}\n`))
    child.unref()
  } catch (err) {
    stderr(`telegram channel: breakdown watch run did not start (post unaffected): ${err}\n`)
  }
}

export type KickDeps = {
  /** The clock, in ms. */
  now: () => number
  /** Does this topic have an open watch? */
  watchOpen: (chat_id: string, thread_id: number | null) => boolean
  /** Start one run. Detached in production. */
  start: () => void
  /** The minimum gap between run starts (MIN_RUN_GAP_MS unless a test says otherwise). */
  minGapMs?: number
}

export type BreakdownKick = {
  /** A Monty post fired the signal, and its line is written. */
  signal: () => void
  /** A group post was logged in this topic. Starts a run only when the topic has an open watch. */
  post: (chat_id: string, thread_id: number | null) => void
}

/** The throttle: at most one run start per gap. A kick inside the gap starts nothing. */
export function createBreakdownKick(d: KickDeps): BreakdownKick {
  const gap = d.minGapMs ?? MIN_RUN_GAP_MS
  let last = Number.NEGATIVE_INFINITY
  const run = (): void => {
    const t = d.now()
    if (t - last < gap) return
    last = t
    try {
      d.start()
    } catch {
      // A run that cannot start costs nothing here: the backstop runs the script on its next tick.
    }
  }
  return {
    signal: run,
    post: (chat_id, thread_id) => {
      if (d.watchOpen(chat_id, thread_id)) run()
    },
  }
}

/**
 * The tee, with a kick on each group post line. Reactions and taps carry a `type` and are not posts.
 * With no kick the tee is returned as it was, so only Werner's bridge pays for the watch read.
 */
export function kickingTee(inner: Tee, kick: BreakdownKick | undefined): Tee {
  if (!kick) return inner
  return entry => {
    inner(entry)
    if ('type' in entry || typeof entry.chat_id !== 'string' || !isGroupChatId(entry.chat_id)) return
    try {
      kick.post(entry.chat_id, (entry.thread_id as number | null | undefined) ?? null)
    } catch {
      // A failed kick never costs the post its line or its send.
    }
  }
}
