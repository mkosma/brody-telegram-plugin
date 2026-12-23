/**
 * Work has one home, and a post that repeats it elsewhere is held once.
 *
 * Brief: agents/Grady/design/BRIEF-work-has-one-home-2026-12-22.
 * Monty's order: FLEET 9648 msg 12023 (2026-12-18). What the seven agents
 * agreed: 9648 msgs 12031 and 12034.
 *
 * WHY. Three agents each wrote their own version of what was left to do on one
 * job, in two topics, and he got four different answers. The job's own topic
 * had nothing current to link to.
 *
 * THE REGISTER is agents/topics/work-homes.json, beside owners.json and read as
 * that is (responder.ts, recordReader). One row per piece of work: its topic,
 * its owner, its home message once there is one, and its word pairs. Only
 * `record-work-home` (monty-ops) writes it, run by the row's owner. With no
 * open row this check does nothing.
 *
 * A POST IS HELD when all of these are true of one open row:
 *   1. it is not in the work's own topic;
 *   2. it has both words of one of the row's pairs;
 *   3. it has no link to the work's topic or home message;
 *   4. it carries at least SIGNS_MIN signs of detail (signsOfDetail).
 * It covers a reply and an edit. An edit of a home message is never held.
 *
 * HELD ONCE. The next post by this agent in the same topic about the same work,
 * within HELD_ONCE_MS, goes through whatever its text: a detail Monty asked for,
 * the exact words of something going out in his name, a correction and a
 * restoration all look like a repeat, and the code does not guess. The hold is
 * spent by the post that goes out, so one Telegram refused does not spend it.
 * It is in memory: after a restart the post can be held once more, never twice.
 *
 * AFTER THE ONE-ANSWER CHECK (one-answer.ts), so an agent is told one thing at
 * a time: a reply that check holds is never asked about here. A reply it let
 * through and this one holds was not sent, so it does not spend the one answer.
 * The two have one bound between them, and no log is read here.
 *
 * WHEN IT CANNOT TELL, THE POST GOES OUT, with one line on stderr.
 *
 * NOT FOR WHAT THE BRIDGE OR A SCRIPT SENDS. Only the agent's own reply and
 * edit_message ask. A P0 alert is sent by notify-monty.sh in monty-ops,
 * straight to Telegram, and never comes here.
 *
 * EVERY HOLD is one line in this bot's post log, dir "held", type "hold", check
 * "work-home". The post that then goes through adds a line that names the hold
 * in `again_of`; `tail-fleet-posts --holds` folds it into the hold's own line.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { dirname, join } from 'path'
import { threadKey } from './group-gate.ts'
import type { OutputRunner } from './invite-excuse.ts'
import { escaped, type CheckDeps, type ReplyCheck } from './one-answer.ts'
import type { EditPost, NotePost } from './outbound.ts'
import { topicKey } from './peer-posts.ts'
import { isGroupChatId, safeTee, type Tee } from './post-log.ts'
import { TOPIC_LINK } from './post-notes.ts'
import { ACCESS_TIMEOUT_MS, ownersPath, recordReader } from './responder.ts'

export const SIGNS_MIN = 4
export const HELD_ONCE_MS = 30 * 60 * 1000

/** One open piece of work. `topic` is a thread key, `home` a message id in it. */
export type Work = { slug: string; name: string; topic: string; topic_name: string; owner: string; home?: number; pairs: Array<[string, string]> }
export type WorkRead = { ok: true; chat_id: string; work: Work[] } | { ok: false; why: string }

/** The register, beside the owners record, as this host addresses it. */
export function workHomesPath(env: Record<string, string | undefined> = process.env, home?: string): { file: string; checkout: string } {
  const { file, checkout } = ownersPath(env, home)
  return { file: join(dirname(file), 'work-homes.json'), checkout }
}

/** Two different words, each with a letter in it: never one word, and never a number alone. */
const isPair = (p: unknown): p is [string, string] => {
  if (!Array.isArray(p) || p.length !== 2 || !p.every(w => typeof w === 'string' && /\p{L}/u.test(w))) return false
  const [a, b] = p.map(w => w.trim().toLowerCase())
  return !a.includes(b) && !b.includes(a)
}

/** The register's open rows. One that is not its shape is a failed read, never "no work". */
export function parseWorkHomes(text: string): WorkRead {
  let d: { chat_id?: unknown; work?: unknown } | null
  try {
    d = JSON.parse(text)
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) }
  }
  if (typeof d?.chat_id !== 'string' || !d.chat_id) return { ok: false, why: 'it has no chat_id' }
  if (!Array.isArray(d.work)) return { ok: false, why: 'it has no work list' }
  const work: Work[] = []
  for (const row of d.work as Array<Record<string, unknown> | null>) {
    if (row?.ended) continue
    const { slug, name, topic, topic_name, owner, home, pairs } = row ?? {}
    if (![slug, name, topic, topic_name, owner].every(v => typeof v === 'string' && v)) return { ok: false, why: `a row lacks a slug, name, topic or owner: ${String(slug)}` }
    if (home != null && !Number.isInteger(home)) return { ok: false, why: `${slug}'s home is not a message id` }
    if (!Array.isArray(pairs) || !pairs.every(isPair)) return { ok: false, why: `${slug} has a pair that is not two different words` }
    work.push({ slug, name, topic, topic_name, owner, pairs, ...(home != null ? { home } : {}) } as Work)
  }
  return { ok: true, chat_id: d.chat_id, work }
}

/** Reads the register as the owners record is read. No file is no work. */
export function workHomesReader(deps: { run: OutputRunner; file: string; checkout: string; timeoutMs?: number }): () => Promise<WorkRead> {
  return recordReader(deps, { what: 'work homes', absent: { ok: true as const, chat_id: '', work: [] as Work[] }, parse: parseWorkHomes })
}

/** The text as it reads: MarkdownV2 puts a backslash before each of these. */
const plain = (text: string): string => text.replace(/\\([_*[\]()~`>#+\-=|{}.!\\])/g, '$1')

/** Every place these words stand whole, in any case. An underscore is markup, not a letter. */
const found = (text: string, words: string): number =>
  [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escaped(words)}(?![\\p{L}\\p{N}])`, 'giu'))].length

/** The words that say a post carries the details of a job. Grady's four, from the brief. */
const SIGN_WORDS = ['missing', 'still needs', 'statements', 'balance']

/** How many signs of detail: each numbered or bulleted line, each dollar amount, and each of SIGN_WORDS each time it stands. */
export function signsOfDetail(text: string): number {
  const t = plain(text)
  const lines = t.match(/^[ \t>*_~]*(?:\d+[.)]|[-*•])[*_]*\s/gm)?.length ?? 0
  const amounts = t.match(/\$\s?\d/g)?.length ?? 0
  return lines + amounts + SIGN_WORDS.reduce((n, w) => n + found(t, w), 0)
}

export const hasPair = (text: string, pairs: Work['pairs']): boolean =>
  pairs.some(pair => pair.every(w => found(plain(text), w) > 0))

/** Does the text link to the work's topic, to any message in it, or to its home message by number alone? */
export function linksToWork(text: string, chat_id: string, work: Work): boolean {
  const chat = chat_id.replace(/^-100/, '')
  return [...text.matchAll(TOPIC_LINK)].some(m =>
    m[1] === chat && (m[2] === work.topic || (m[3] === undefined && m[2] === String(work.home))))
}

type Hold = { ts: string; at: number }

/** The holds still to be spent, by topic and work. One bridge is one agent. */
export class HeldWork {
  private holds = new Map<string, Hold>()
  private key = (chat_id: string, thread_id: number | undefined, slug: string) => `${topicKey(chat_id, thread_id)}:${slug}`

  hold(chat_id: string, thread_id: number | undefined, work: Work[], hold: Hold): void {
    for (const w of work) this.holds.set(this.key(chat_id, thread_id, w.slug), hold)
  }

  /** Take the standing holds on any of this work, so one post spends them. */
  spend(chat_id: string, thread_id: number | undefined, work: Work[], now: number): Hold[] {
    const spent = new Set<Hold>()
    for (const w of work) {
      const key = this.key(chat_id, thread_id, w.slug)
      const h = this.holds.get(key)
      if (h && now - h.at <= HELD_ONCE_MS) spent.add(h)
      this.holds.delete(key)
    }
    return [...spent]
  }
}

export type WorkDeps = Pick<CheckDeps, 'agent' | 'ownMessage' | 'ownThread' | 'tee' | 'timeoutMs' | 'now' | 'stderr'> & {
  /** The register, read now. */
  readWork: () => Promise<WorkRead>
  held: HeldWork
}

const homeLine = (chat_id: string, w: Work): string => w.home === undefined
  ? `${w.name} (${w.owner}'s): no home message yet: ${w.owner} writes it first in ${w.topic_name}.`
  : `${w.name} (${w.owner}'s): https://t.me/c/${chat_id.replace(/^-100/, '')}/${w.topic}/${w.home}`

export const workHeldText = (chat_id: string, work: Work[]): string => [
  'This gives the details of work that has its home in another topic, so nothing was sent.',
  ...work.map(w => homeLine(chat_id, w)),
  'Leave one line with the link here instead. If the details do belong here, send it again within 30 minutes and it goes through.',
].join('\n')

/**
 * The check on one reply or edit, before it is sent. `gate` is the one-answer
 * check, asked first; an edit has none. Never throws of its own, and never
 * takes longer than the bound the two share.
 */
export async function checkWorkHome(deps: WorkDeps, post: NotePost | EditPost, gate?: () => Promise<ReplyCheck>): Promise<ReplyCheck> {
  const bound = deps.timeoutMs ?? ACCESS_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), bound) })
  // Read while the gate decides, so what the gate takes is not added to it.
  const reading = isGroupChatId(post.chat_id)
    ? Promise.resolve().then(deps.readWork).catch((err): WorkRead => ({ ok: false, why: String(err) }))
    : undefined
  try {
    const let_go: ReplyCheck = gate ? await gate() : { why: 'open' }
    if (let_go.held !== undefined || !reading) return let_go
    try {
      return decide(deps, post, let_go, await Promise.race([reading, late]), bound)
    } catch (err) {
      return unknown(deps, let_go, String(err))
    }
  } finally {
    clearTimeout(timer)
  }
}

function unknown(deps: WorkDeps, let_go: ReplyCheck, why: string): ReplyCheck {
  const stderr = deps.stderr ?? ((l: string) => { process.stderr.write(l) })
  stderr(`telegram channel: the work-home check could not tell, so the post goes out: ${why}\n`)
  return let_go
}

/** What the register says of this post. Nothing here waits, so two posts checked at once cannot both spend one hold. */
function decide(deps: WorkDeps, post: NotePost | EditPost, let_go: ReplyCheck, read: WorkRead | 'late', bound: number): ReplyCheck {
  if (read === 'late') return unknown(deps, let_go, `the work homes register was not read in ${bound}ms`)
  if (!read.ok) return unknown(deps, let_go, `the work homes register could not be read: ${read.why}`)
  const chat_id = String(post.chat_id)
  const edits = 'message_id' in post ? post.message_id : undefined
  if (chat_id !== read.chat_id || (edits !== undefined && read.work.some(w => w.home === edits))) return let_go
  if (signsOfDetail(post.text) < SIGNS_MIN) return let_go
  const told = read.work.filter(w => hasPair(post.text, w.pairs) && !linksToWork(post.text, chat_id, w))
  if (told.length === 0) return let_go
  if (edits !== undefined && !deps.ownMessage(chat_id, edits)) return unknown(deps, let_go, `the topic of message ${edits} is not known here`)
  const thread_id = 'message_id' in post ? deps.ownThread(chat_id, post.message_id) : post.thread_id
  const work = told.filter(w => w.topic !== threadKey(thread_id))
  if (work.length === 0) return let_go

  const now = (deps.now ?? Date.now)()
  const line = { dir: 'held', type: 'hold', check: 'work-home', chat_id, thread_id: thread_id ?? null, agent: deps.agent }
  const spent = deps.held.spend(chat_id, thread_id, work, now)
  if (spent.length > 0) {
    return {
      ...let_go,
      done: ids => {
        let_go.done?.(ids)
        for (const h of spent) {
          if (ids.length === 0) deps.held.hold(chat_id, thread_id, work, h)
          else safeTee(deps.tee, { ts: new Date((deps.now ?? Date.now)()).toISOString(), ...line, again_of: h.ts, sent_as: ids[0] })
        }
      },
    }
  }
  // Not sent, so it does not spend the agent's one answer in the topic.
  let_go.done?.([])
  const ts = new Date(now).toISOString()
  deps.held.hold(chat_id, thread_id, work, { ts, at: now })
  safeTee(deps.tee, {
    ts, ...line, owner: work[0].owner, work: work.map(w => w.slug),
    ...(edits !== undefined ? { edit_of: edits } : {}),
    text: [...post.text].slice(0, 80).join(''),
  })
  return { why: 'held', owner: let_go.owner, held: workHeldText(chat_id, work) }
}
