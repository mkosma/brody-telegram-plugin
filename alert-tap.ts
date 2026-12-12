/**
 * Alert buttons and the thumbs-down hand-off, served by the bridge itself.
 *
 * Spec: agents/Grady/design/SPEC-alerts-through-page-2026-11-20 (build step 3
 * and its amendment, the aged-wait buttons).
 *
 * WHY SERVER-SIDE. Same reason as the omf: tap. A tap handed to the agent
 * waits for that agent's next turn, and an alert must be answerable when
 * Page's session is asleep, busy or down. So the bridge runs one command per
 * tap and acts on what it prints.
 *
 * THE BRIDGE HOLDS NO ALERT STATE. The latch lives with fleet-andon on the
 * host that raised the alert; the wait lives with the aged-wait sender. Each
 * answers `--tap <verb> --id <id>` with ONE JSON object, and this file does
 * only what that object says:
 *
 *   { ok, toast, key, button,
 *     reply?: string,                       // posted under the tapped message
 *     talk?:  { owner: string, text: string } }  // "Talk to <owner>"
 *
 * Callback data, 64 bytes at most:
 *   al:<verb>:<host>:<id>   an alert      verb: dg tk ig s1 s4 s9 fx ga
 *                           dg is Downgrade to P2, the one choice on a P0 post
 *                           since 2026-11-23; ig, s1, s4, s9 and fx stay served
 *                           for posts sent before then and for alerts below P0
 *                           ga is Got it on a P0 post (2026-12-07): the same
 *                           ack the phone's Got it writes, so its pushes stop.
 *                           The post keeps its line, gains "Acknowledged <h:mma>"
 *                           and loses only this button (markAcknowledged)
 *   aw:<verb>:<id>          an aged wait  verb: dn sm nn tk
 * "Open doc" is not here: it is an ordinary omf: button.
 *
 * A TALK TAP ON AN ALERT LEAVES A LINK WHERE HE TAPPED (Grady's
 * BRIEF-below-p0-alert-one-link-no-buttons-2026-12-02, part C). The talk post
 * goes to Alerts resolution, a topic he is not looking at when he taps, so
 * the tap looked like it did nothing (Monty, FLEET 1671 msg 5988). After that
 * post the bridge replies to the alert, in the topic where he tapped:
 * "<Owner> is on this in Alerts resolution", the last two words a link to the
 * post just made. When the talk post itself went under the alert there is
 * nothing to point at and no line is posted; when it failed, the line says
 * so. A repeated tap on the same alert within 10 minutes posts no second
 * line. See postTalkLine.
 *
 * EVERY TAP IS LOGGED with the alert key and the button, one JSON line, and so
 * is every reaction from him on an alert (`button: "reaction:<emoji>"`). A
 * wait counts as having reached Monty only when he taps one of its buttons
 * (Taiichi's measure), and this log is what that reading counts.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { spawn } from 'child_process'
import { appendFileSync, mkdirSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'

export const FLEET_ANDON_BIN = process.env.ALERT_TAP_ANDON ?? join(homedir(), '.local', 'bin', 'fleet-andon')
export const AGED_WAIT_BIN = process.env.ALERT_TAP_AGED_WAIT ?? join(homedir(), '.local', 'bin', 'post-aged-waits-on-monty')
export const TAP_LOG = process.env.ALERT_TAP_LOG ?? join(homedir(), '.claude', 'logs', 'alert-taps.jsonl')
export const TOPICS_FILE = process.env.PAGE_TOPICS_FILE ?? join(homedir(), 'dev', 'agents', 'agents', 'Page', 'topics.json')
export const TAP_TIMEOUT_MS = 12_000
export const LOOKUP_TIMEOUT_MS = 20_000
export const DISPATCH_TIMEOUT_MS = 20_000
export const TOAST_MAX = 200
/** The agent a thumbs-down goes to. */
export const THUMBS_DOWN_TO = 'Grady'
export const ALERT_TOPICS = ['p0_alerts', 'fleet_notifications'] as const
/** A second Talk tap on one alert inside this window posts no second line under it. */
export const TALK_LINE_QUIET_MS = 10 * 60_000

/** Like tag-relay's Runner, with stdout: the command's answer is on it. */
export type OutRunner = (argv: string[], stdin: string | undefined, timeoutMs: number) => Promise<{ rc: number; stdout: string; stderr: string }>

export type AlertTap =
  | { kind: 'al'; verb: string; host: string; id: string }
  | { kind: 'aw'; verb: string; id: string }

const AL_VERBS = new Set(['dg', 'ig', 's1', 's4', 's9', 'fx', 'tk', 'ga'])
const AW_VERBS = new Set(['dn', 'sm', 'nn', 'tk'])

/** Parse callback data. Anything that is not exactly one of the two forms is not ours. */
export function parseAlertTap(data: string): AlertTap | undefined {
  const al = /^al:([a-z0-9]{2}):([A-Za-z0-9-]{1,20}):([0-9a-f]{6,16})$/.exec(data)
  if (al && AL_VERBS.has(al[1])) return { kind: 'al', verb: al[1], host: al[2], id: al[3] }
  const aw = /^aw:([a-z]{2}):([0-9a-f]{6,16})$/.exec(data)
  if (aw && AW_VERBS.has(aw[1])) return { kind: 'aw', verb: aw[1], id: aw[2] }
  return undefined
}

export function tapArgv(tap: AlertTap): string[] {
  return tap.kind === 'al'
    ? [FLEET_ANDON_BIN, '--tap', tap.verb, '--id', tap.id, '--tap-host', tap.host]
    : [AGED_WAIT_BIN, '--tap', tap.verb, '--id', tap.id]
}

export type TapAnswer = {
  ok?: boolean
  toast?: string
  key?: string
  button?: string
  reply?: string
  talk?: { owner?: string; text?: string }
  /** Got it: the line the post gains ("Acknowledged 7:02p"). */
  acknowledged?: string
}

/** The command's last JSON line, or undefined when it printed none. */
export function parseAnswer(stdout: string): TapAnswer | undefined {
  const lines = stdout.split('\n').map(l => l.trim()).filter(l => l.startsWith('{'))
  for (const l of lines.reverse()) {
    try {
      const o = JSON.parse(l)
      if (o && typeof o === 'object') return o as TapAnswer
    } catch {}
  }
  return undefined
}

export type Topics = { chat_id?: string; owner?: string; threads: Record<string, number | undefined> }

/** Page's topic record. The ids are read here on every use and written nowhere in this repo. */
export function readTopics(file: string = TOPICS_FILE, read: (f: string) => string = f => readFileSync(f, 'utf8')): Topics | undefined {
  try {
    const d = JSON.parse(read(file))
    const threads: Record<string, number | undefined> = {}
    for (const [k, v] of Object.entries(d.topics ?? {})) {
      const id = (v as { thread_id?: unknown })?.thread_id
      threads[k] = typeof id === 'number' && id > 0 ? id : undefined
    }
    return { chat_id: d.chat_id != null ? String(d.chat_id) : undefined, owner: typeof d.owner === 'string' ? d.owner : undefined, threads }
  } catch {
    return undefined
  }
}

export type Sent = { message_id: number }

/** `link`: the text ENDS in `link.text`, and those words are a link to `link.url`. */
export type SendOpts = { thread_id?: number; reply_to?: number; link?: { text: string; url: string } }
/** What was last said under one alert after a Talk tap, and when. */
export type TalkLineMemo = Map<string, { at: number; said: 'on-it' | 'failed' }>
/** One bridge process, one memo: a restart forgets it, which costs one extra line at most. */
const TALK_LINES: TalkLineMemo = new Map()

export type AlertTapDeps = {
  run: OutRunner
  /** Post into a chat; thread, reply target and a trailing link are optional. */
  send: (chat_id: string, text: string, opts: SendOpts) => Promise<Sent>
  /** The lines already left under alerts by Talk taps. Defaults to this process's own. */
  talkLines?: TalkLineMemo
  topics: () => Topics | undefined
  /** The tag relay: delivers a post that tags another agent's bot to that agent. */
  relay?: (req: { chat_id: string; thread_id?: number; posts: Array<{ message_id: number; text: string }> }) => unknown
  log: (entry: Record<string, unknown>) => void
  stderr: (s: string) => void
  now?: () => Date
}

export type TappedMessage = { chat_id?: string; thread_id?: number; message_id?: number; user_id: string }

function clip(s: string, max: number): string {
  if (s.length <= max) return s
  let out = ''
  for (const ch of Array.from(s)) {
    if (out.length + ch.length > max - 1) break
    out += ch
  }
  return `${out}…`
}

/**
 * Serve one tap. Returns the toast for answerCallbackQuery and whether the
 * command said the tap took; never rejects.
 * The toast is returned BEFORE any follow-up post is awaited by the caller:
 * `after` is the follow-up work (the fix reply, the talk post), which the
 * caller runs without making him wait on it.
 */
export async function serveAlertTap(deps: AlertTapDeps, tap: AlertTap, msg: TappedMessage): Promise<{ toast: string; ok: boolean; after: Promise<void>; acknowledged?: string }> {
  const now = deps.now ?? (() => new Date())
  const argv = tapArgv(tap)
  let r: { rc: number; stdout: string; stderr: string }
  try {
    r = await deps.run(argv, undefined, TAP_TIMEOUT_MS)
  } catch (e) {
    r = { rc: 127, stdout: '', stderr: String(e) }
  }
  const answer = parseAnswer(r.stdout)
  const entry: Record<string, unknown> = {
    ts: now().toISOString(),
    kind: tap.kind,
    key: answer?.key ?? null,
    button: answer?.button ?? tap.verb,
    id: tap.id,
    host: tap.kind === 'al' ? tap.host : null,
    ok: answer?.ok === true,
    rc: r.rc,
    chat_id: msg.chat_id ?? null,
    thread_id: msg.thread_id ?? null,
    message_id: msg.message_id ?? null,
    user_id: msg.user_id,
  }
  try { deps.log(entry) } catch (e) { deps.stderr(`alert tap: log write failed: ${e}\n`) }

  if (!answer) {
    deps.stderr(`alert tap: ${argv.join(' ')} gave no answer: rc=${r.rc} ${r.stderr}\n`)
    const why = r.rc === 124 ? 'timed out' : `exit ${r.rc}`
    return { toast: clip(`⚠ That didn't work (${why}).`, TOAST_MAX), ok: false, after: Promise.resolve() }
  }
  const toast = clip(answer.toast || (answer.ok ? 'Done.' : "⚠ That didn't work."), TOAST_MAX)
  const after = (async () => {
    try {
      if (answer.reply && msg.chat_id) {
        await deps.send(msg.chat_id, answer.reply, { thread_id: msg.thread_id, reply_to: msg.message_id })
      }
      if (answer.talk?.owner && msg.chat_id) {
        const talked = await postTalkAt(deps, { owner: answer.talk.owner, text: answer.talk.text ?? '' }, msg)
        // An alert's Talk tap leaves a line where he tapped. An aged wait is
        // not an alert and keeps what it did before.
        if (tap.kind === 'al') await postTalkLine(deps, answer.talk.owner, talked, msg, now())
      }
    } catch (e) {
      deps.stderr(`alert tap: follow-up post failed: ${e}\n`)
    }
  })()
  // ok: the command said the tap took. The caller marks the button only then.
  // acknowledged: a Got it's line for the post, which markAcknowledged writes.
  return { toast, ok: answer.ok === true, after, acknowledged: answer.ok === true ? answer.acknowledged : undefined }
}

export type AckDeps = {
  /** editMessageText on the tapped message, with the keyboard that is left and the entities the text keeps. */
  edit: (text: string, markup: { inline_keyboard: Array<Array<{ text?: string; callback_data?: string; [k: string]: unknown }>> }, entities?: unknown[]) => Promise<unknown>
  stderr: (s: string) => void
}

/**
 * Got it on a P0 post: the tapped button leaves the keyboard, every other
 * button stays as it was, and the post gains its line under the alert's text.
 * Nothing else changes: this is not the freeze of button-state.ts, which would
 * take away Talk and Downgrade. Never rejects.
 *
 * `raw` is the callback data as Telegram delivered it. `text` is the post's
 * text as it stands, and `entities` the formatting it carries (bold, links):
 * the edit sends them back with the text, because an edit without them drops
 * them. The line is added at the end, so no entity moves. Returns 'unchanged'
 * when there is no such button, no text, or the line is already there (a
 * second tap after a repeat edit).
 */
export async function markAcknowledged(
  deps: AckDeps,
  markup: { inline_keyboard?: Array<Array<{ text?: string; callback_data?: string; [k: string]: unknown }>> } | undefined,
  raw: string,
  text: string | undefined,
  line: string | undefined,
  entities?: unknown[],
): Promise<'acknowledged' | 'failed' | 'unchanged'> {
  const rows = markup?.inline_keyboard
  if (!rows || text === undefined || !line) return 'unchanged'
  if (!rows.flat().some(b => b?.callback_data === raw)) return 'unchanged'
  if (text.split('\n').includes(line)) return 'unchanged'
  const kept = rows.map(row => row.filter(b => b?.callback_data !== raw)).filter(row => row.length > 0)
  try {
    await deps.edit(`${text}\n${line}`, { inline_keyboard: kept }, entities?.length ? entities : undefined)
    return 'acknowledged'
  } catch (e) {
    deps.stderr(`got it: post edit failed: ${e}\n`)
    return 'failed'
  }
}

/** `Vera` -> `MK_VeraBot`, the form the tag relay recognizes. */
export function ownerBot(owner: string): string | undefined {
  return /^[A-Za-z][A-Za-z0-9]*$/.test(owner) ? `MK_${owner}Bot` : undefined
}

/**
 * "Talk to <owner>": post the alert in Page's Alerts resolution topic, tagging
 * the owner, and relay the tag so the owner is told. The owner runs the
 * conversation there; Page does not answer for it.
 *
 * NO TOPIC YET, OR THE POST REFUSED: the same line is posted as a reply under
 * the alert itself. The tap never ends in silence for want of a topic.
 */
export async function postTalk(deps: AlertTapDeps, talk: { owner: string; text: string }, msg: TappedMessage): Promise<'resolution' | 'under-alert' | 'failed'> {
  return (await postTalkAt(deps, talk, msg)).where
}

/** Where a talk post went, and the post itself when it went to Alerts resolution. */
export type Talked = { where: 'resolution' | 'under-alert' | 'failed'; post?: { chat_id: string; thread_id: number; message_id: number } }

/** postTalk, and where its post is: what postTalkLine links. */
export async function postTalkAt(deps: AlertTapDeps, talk: { owner: string; text: string }, msg: TappedMessage): Promise<Talked> {
  const bot = ownerBot(talk.owner)
  const text = `${bot ? `@${bot}` : talk.owner} Monty wants to talk about this alert: ${talk.text}`
  const topics = deps.topics()
  const thread = topics?.threads['alerts_resolution']
  if (topics?.chat_id && thread != null) {
    try {
      const sent = await deps.send(topics.chat_id, text, { thread_id: thread })
      deps.relay?.({ chat_id: topics.chat_id, thread_id: thread, posts: [{ message_id: sent.message_id, text }] })
      return { where: 'resolution', post: { chat_id: topics.chat_id, thread_id: thread, message_id: sent.message_id } }
    } catch (e) {
      deps.stderr(`alert tap: the post into Alerts resolution was refused, replying under the alert instead: ${e}\n`)
    }
  } else {
    deps.stderr('alert tap: no Alerts resolution topic in Page\'s topic record; replying under the alert instead\n')
  }
  if (!msg.chat_id) return { where: 'failed' }
  try {
    const sent = await deps.send(msg.chat_id, text, { thread_id: msg.thread_id, reply_to: msg.message_id })
    deps.relay?.({ chat_id: msg.chat_id, thread_id: msg.thread_id, posts: [{ message_id: sent.message_id, text }] })
    return { where: 'under-alert' }
  } catch (e) {
    deps.stderr(`alert tap: talk post not sent: ${e}\n`)
    return { where: 'failed' }
  }
}

/**
 * The Telegram entity that makes the trailing words of `text` a link, for the
 * sender to pass as `entities`. Offsets are UTF-16 code units, which is what
 * a JS string's length counts. Nothing when the text does not end in the
 * link's words: a link is never put on words the caller did not name.
 */
export function linkEntities(text: string, link?: { text: string; url: string }): Array<{ type: 'text_link'; offset: number; length: number; url: string }> | undefined {
  if (!link || !link.text || !link.url || !text.endsWith(link.text)) return undefined
  return [{ type: 'text_link', offset: text.length - link.text.length, length: link.text.length, url: link.url }]
}

/** The t.me link of a post in a supergroup topic, or undefined for a chat that has none (a DM). */
export function postLink(post: { chat_id: string; thread_id?: number; message_id: number }): string | undefined {
  const m = /^-100(\d+)$/.exec(post.chat_id)
  if (!m) return undefined
  return `https://t.me/c/${m[1]}/${post.thread_id != null ? `${post.thread_id}/` : ''}${post.message_id}`
}

/**
 * After a Talk tap on an alert: one line in the topic where he tapped, as a
 * reply to the alert, so the tap visibly did something there.
 *
 *   resolution   "<Owner> is on this in Alerts resolution", the last two words
 *                linked to the talk post just made
 *   under-alert  nothing: the talk post is already under the alert
 *   failed       "<Owner> wasn't told: the post in Alerts resolution failed"
 *
 * A REPEATED TAP WITHIN 10 MINUTES POSTS NO SECOND LINE. The talk post is
 * still made each time; only this line is held, and only while it would say
 * the same thing again: a tap that fails after one that worked, or works
 * after one that failed, is news and is said. The memo is written only once
 * a line has gone out, so a line that could not be posted is tried again on
 * the next tap.
 *
 * Returns what it did, and never throws: a line that cannot be posted is
 * reported on stderr and the tap's answer stands.
 */
export async function postTalkLine(deps: AlertTapDeps, owner: string, talked: Talked, msg: TappedMessage, at: Date): Promise<'posted' | 'held' | 'none' | 'failed'> {
  if (talked.where === 'under-alert' || !msg.chat_id || msg.message_id == null) return 'none'
  const said = talked.where === 'resolution' ? 'on-it' : 'failed'
  const memo = deps.talkLines ?? TALK_LINES
  const t = at.getTime()
  for (const [k, v] of memo) if (t - v.at >= TALK_LINE_QUIET_MS) memo.delete(k)
  const key = `${msg.chat_id}/${msg.message_id}`
  const last = memo.get(key)
  if (last && last.said === said && t - last.at < TALK_LINE_QUIET_MS) return 'held'
  const url = talked.post ? postLink(talked.post) : undefined
  const text = said === 'on-it'
    ? `${owner} is on this in Alerts resolution`
    : `${owner} wasn't told: the post in Alerts resolution failed`
  try {
    await deps.send(msg.chat_id, text, {
      thread_id: msg.thread_id,
      reply_to: msg.message_id,
      ...(said === 'on-it' && url ? { link: { text: 'Alerts resolution', url } } : {}),
    })
  } catch (e) {
    deps.stderr(`alert tap: the line under the alert was not posted: ${e}\n`)
    return 'failed'
  }
  memo.set(key, { at: t, said })
  return 'posted'
}

// --- thumbs-down ---------------------------------------------------------------

export type ThumbsDownDeps = {
  run: OutRunner
  topics: () => Topics | undefined
  /** This bridge's agent, as the claude() wrapper verified it, or '<Agent>'. */
  agent: string
  log: (entry: Record<string, unknown>) => void
  stderr: (s: string) => void
  /** Message ids already handed off, so a re-added reaction is not a second dispatch. */
  seen: Set<string>
  dispatch?: string
  now?: () => Date
}

export type MessageInfo = { found?: boolean; key?: string; text?: string; topic?: string; host?: string; legacy_caller?: boolean }

/**
 * A 👎 from Monty on a message in one of the two alert topics becomes ONE
 * `dispatch send` to Grady carrying the alert's key, text and topic. Returns
 * true when the reaction was an alert thumbs-down (handed off, or already
 * handed off), so the caller does not also surface it to the agent: Page's
 * charter says a thumbs-down is Grady's, and two hand-offs would be two.
 *
 * ONLY THE TOPICS' OWNER DOES THIS. Every bot in the group is sent every
 * reaction, so without this check one thumbs-down would be seven dispatches.
 *
 * The reaction update carries a chat and a message id and nothing else, so
 * `fleet-andon --message-info` turns the pair back into the alert. A message
 * it does not know, or one outside the two alert topics, is not ours.
 */
export async function handleThumbsDown(
  deps: ThumbsDownDeps,
  r: { chat_id: string; message_id: number; emoji: string; action: string; user_id: string },
): Promise<boolean> {
  if (r.emoji !== '👎' || r.action !== 'added') return false
  const topics = deps.topics()
  if (!topics?.chat_id || topics.chat_id !== r.chat_id) return false
  if (!topics.owner || topics.owner !== deps.agent) return false
  const seenKey = `${r.chat_id}/${r.message_id}`
  if (deps.seen.has(seenKey)) return true

  let info: MessageInfo | undefined
  try {
    const looked = await deps.run([FLEET_ANDON_BIN, '--message-info', '--chat', r.chat_id, '--message-id', String(r.message_id)], undefined, LOOKUP_TIMEOUT_MS)
    info = parseAnswer(looked.stdout) as MessageInfo | undefined
  } catch (e) {
    deps.stderr(`thumbs-down: lookup failed: ${e}\n`)
  }
  if (!info?.found || !(ALERT_TOPICS as readonly string[]).includes(info.topic ?? '')) return false
  if (deps.seen.has(seenKey)) return true
  deps.seen.add(seenKey)

  const now = deps.now ?? (() => new Date())
  const key = info.key || '(none: sent straight through notify-monty, no fleet-andon key)'
  const body = [
    'Monty put a thumbs-down on an alert.',
    '',
    `- key: ${key}`,
    `- topic: ${info.topic}`,
    `- raised on: ${info.host ?? '(unknown host)'}`,
    `- chat_id: ${r.chat_id}`,
    `- message_id: ${r.message_id}`,
    `- caller states a consequence: ${info.legacy_caller ? 'NO (its title was used as the line)' : 'yes'}`,
    '',
    '## The alert as he saw it',
    '',
    info.text ?? '',
    '',
  ].join('\n')
  const sent = await deps.run([
    deps.dispatch ?? 'dispatch', 'send',
    '--to', `agent:${THUMBS_DOWN_TO}`,
    '--from', deps.agent,
    '--tier', '2',
    '--subject', `Thumbs-down on an alert: ${clip(key, 80)}`,
    '--body', '-',
  ], body, DISPATCH_TIMEOUT_MS).catch(e => ({ rc: 127, stdout: '', stderr: String(e) }))
  if (sent.rc !== 0) {
    deps.seen.delete(seenKey)
    deps.stderr(`thumbs-down: dispatch to ${THUMBS_DOWN_TO} failed (rc=${sent.rc}): ${sent.stderr.trim().split('\n').pop() ?? ''}\n`)
  }
  try {
    deps.log({
      ts: now().toISOString(), kind: 'thumbs-down', key: info.key ?? null, button: 'thumbs-down',
      topic: info.topic, host: info.host ?? null, ok: sent.rc === 0, rc: sent.rc,
      chat_id: r.chat_id, message_id: r.message_id, user_id: r.user_id,
    })
  } catch (e) { deps.stderr(`thumbs-down: log write failed: ${e}\n`) }
  return true
}

// --- every reaction on an alert, logged ------------------------------------------

export type ReactionLogDeps = {
  run: OutRunner
  topics: () => Topics | undefined
  /** This bridge's agent, as the claude() wrapper verified it, or '<Agent>'. */
  agent: string
  /** Monty's user ids, from this bridge's own access config. Never written here. */
  allowFrom: () => string[]
  log: (entry: Record<string, unknown>) => void
  stderr: (s: string) => void
  now?: () => Date
}

/**
 * Every reaction from Monty on a message in one of the two alert topics is
 * ONE line in the tap log, in the shape a tap writes, with
 * `button: "reaction:<emoji>"` and the alert's key. Added and removed both,
 * told apart by `action`.
 *
 * WHY. His thumbs-up on an alert is an acknowledgement of it, and until this
 * the bridge wrote a reaction to no log: `escalate-unanswered-blocks` could
 * read a tap and a reply and not a 👍, so an alert he had plainly seen was
 * bypassed anyway. Grady's brief of 2026-11-23, class 2 batch 2, item 2.
 *
 * It logs and does nothing else. A 👎 is still handed to Grady by
 * handleThumbsDown, which keeps its own line; the session still gets the
 * reaction. Returns true when a line was written.
 *
 * ONLY THE TOPICS' OWNER LOGS, for the reason only it hands off a
 * thumbs-down: every bot in the group is sent every reaction, and one
 * reaction must be one line.
 */
export async function logAlertReaction(
  deps: ReactionLogDeps,
  r: { chat_id: string; message_id: number; emoji: string; action: string; user_id: string },
): Promise<boolean> {
  if (!deps.allowFrom().includes(r.user_id)) return false
  const topics = deps.topics()
  if (!topics?.chat_id || topics.chat_id !== r.chat_id) return false
  if (!topics.owner || topics.owner !== deps.agent) return false

  let info: MessageInfo | undefined
  try {
    const looked = await deps.run([FLEET_ANDON_BIN, '--message-info', '--chat', r.chat_id, '--message-id', String(r.message_id)], undefined, LOOKUP_TIMEOUT_MS)
    info = parseAnswer(looked.stdout) as MessageInfo | undefined
  } catch (e) {
    deps.stderr(`alert reaction: lookup failed: ${e}\n`)
  }
  if (!info?.found || !(ALERT_TOPICS as readonly string[]).includes(info.topic ?? '')) return false

  const now = deps.now ?? (() => new Date())
  try {
    deps.log({
      ts: now().toISOString(), kind: 'reaction', key: info.key || null, button: `reaction:${r.emoji}`,
      action: r.action, topic: info.topic, host: info.host ?? null, ok: true, rc: 0,
      chat_id: r.chat_id, thread_id: topics.threads[info.topic ?? ''] ?? null, message_id: r.message_id, user_id: r.user_id,
    })
  } catch (e) {
    deps.stderr(`alert reaction: log write failed: ${e}\n`)
    return false
  }
  return true
}

// --- the real runner and log ------------------------------------------------------

export const spawnOutRunner: OutRunner = (argv, stdin, timeoutMs) =>
  new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (rc: number) => { if (!done) { done = true; clearTimeout(timer); resolve({ rc, stdout, stderr }) } }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      resolve({ rc: 127, stdout: '', stderr: String(e) })
      return
    }
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(124) }, timeoutMs)
    child.stdout?.on('data', d => { if (stdout.length < 16384) stdout += String(d) })
    child.stderr?.on('data', d => { if (stderr.length < 4096) stderr += String(d) })
    child.on('error', e => { stderr += String(e); finish(127) })
    child.on('close', code => finish(code ?? 1))
    child.stdin?.on('error', () => {})
    child.stdin?.end(stdin ?? '')
  })

/** Append one line to the tap log. Local disk only; a failure throws to the caller, which reports and carries on. */
export function appendTapLog(entry: Record<string, unknown>, file: string = TAP_LOG): void {
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 })
}
