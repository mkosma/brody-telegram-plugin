/**
 * A post that asks Monty something says what happens without an answer.
 *
 * Brief: agents/Grady/design/BRIEF-a-question-says-what-happens-without-an-answer-2026-12-22,
 * parts 1 and 2 (B1 of PLAN-orders-get-done-2026-12-22).
 *
 * WHY. Work stopped for a yes nobody needed, and "blocked on Monty" stood on
 * rows that pointed at no question he could see. So an agent says, as it asks,
 * whether it goes on, and the bridge writes the line and opens the wait.
 *
 * A REPLY IN THE FLEET GROUP ASKS when it has a callback button (a copy button
 * is not one, nor is an Open button), or a question mark in its own words: not one in a link's
 * address, in code, or in quoted text, since quotes are mostly his words. A
 * post that tags another agent and has no button is for that agent.
 *
 * SUCH A REPLY TAKES `without_answer`:
 *   doing          "I'm doing <it> now. Tell me if you want it changed."
 *   stopped        "Stopped until you answer: <act>, because <why>." One, or a
 *                  list of at most STOPPED_MAX. It may stand beside `doing`.
 *   nothing_waits  true, alone. Logged, and not shown.
 * Without it, or with one that is not one of these, the reply is refused and
 * nothing is sent. `his_words` is checked by `promise-store check-his-words`,
 * the one reader of the post log and the commits that rule is written on.
 *
 * WHERE IT CANNOT TELL, THE POST GOES OUT, with one line on stderr. Only a
 * reply an agent makes is asked: not an edit, and not what a script or the
 * bridge itself sends.
 *
 * IT LOADS AT A RESTART. outbound.ts is read again at every deploy, so the
 * check is not in it: runReply asks `deps.question`, which only server.ts
 * hands it. A session whose reply tool does not yet declare `without_answer`
 * is never refused for leaving it out.
 *
 * `stopped` OPENS THE WAIT, after the post is out, through promise-store on any
 * host (it routes to maxi). A reply to an ask that has an open wait of this
 * agent's updates that wait. The row's id is made here from the post, so a try
 * that timed out and landed all the same is not opened twice. One the store did
 * not take is kept in a file and tried again for QUEUE_FOR_MS, and then goes to
 * the agent's own queue once. Page reads her list from the same store
 * (`promise-store list --type wait --given-to Monty`), so a row is on it as
 * soon as it is open.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import { splitSeparate } from './button-state.ts'
import type { OutputRunner } from './invite-excuse.ts'
import { safeTee, type Tee } from './post-log.ts'
import { botAgent, namesIn, tagsIn } from './tag-relay.ts'

export const FLEET_CHAT = '-1004286764447'
export const STOPPED_MAX = 3
export const BECAUSE_MAX = 2
/** The bound of each promise-store call: his_words before the post, the row after it. */
export const WORDS_TIMEOUT_MS = 5_000
export const STORE_TIMEOUT_MS = 10_000
export const QUEUE_SWEEP_MS = 5 * 60 * 1000
export const QUEUE_FOR_MS = 24 * 60 * 60 * 1000

/**
 * Each reason a question stops on him, and how it is said to him. promise-store (BECAUSE) keeps the same names.
 *
 * HIS TASTE IS NOT ONE (2027-01-02). Two questions stopped on it alone in two
 * days, and both could have gone on. Monty, of the first: "next time you should have gone with your
 * choice and built it then shown me the alternative" (FLEET 39 msg 14496), and
 * msg 14498. A choice of taste that can't be changed is "hard to undo".
 */
export const BECAUSE = {
  'money': "it's your money",
  'his name': 'it goes out in your name',
  'hard to undo': "it's hard to undo",
  'a fact or act only he has': 'only you can say it or do it',
  'a permission check': 'it needs your permission',
  'he asked to be asked': 'you asked me to ask',
} as const
export type Because = keyof typeof BECAUSE
/** What an agent is told where it picks a reason, and when it gives his taste as one. */
export const CHANGEABLE = 'A choice that can be changed later is not his to make first, his taste included: choose, give it as doing, and show him the alternative'

export type Stopped = { act: string; because: Because[]; his_words: string; also_waiting?: string; document?: string; recommendation?: string }
export type Choice = { nothing_waits?: true; doing?: string; stopped?: Stopped[] }

export const CHOICES = [
  'doing: "<what>", for work under way that can be undone. The post ends "I\'m doing <what> now. Tell me if you want it changed."',
  `stopped: {act, because, his_words}, with doing or alone. The post ends "Stopped until you answer: <act>, because <why>." because is one or two of: ${Object.keys(BECAUSE).join(', ')}. his_words is what he already said about it: a link to his message, a WIP or Memex commit, or "searched: <where>".`,
  'nothing_waits: true, alone, when nothing depends on his answer. Nothing is added.',
].join('\n')
const refusal = (why: string): string => `${why} Nothing was sent. Pass without_answer with one of these:\n${CHOICES}`
export const MISSING = refusal('This post asks Monty something and does not say what happens without an answer.')

// --- does it ask? ---------------------------------------------------------------------

type Markup = { inline_keyboard?: Array<Array<Record<string, unknown> | undefined> | undefined> }

/** A button he answers with: it sends a callback, and is not one that only opens a document. */
export const hasAnswerButton = (markup: unknown): boolean => {
  const rows = (markup as Markup | undefined)?.inline_keyboard
  return Array.isArray(rows) && rows.flat().some(b => b?.callback_data !== undefined && b.copy_text === undefined && !opensDocument(b.callback_data))
}
/** An Open button's data, under the mark of a keyboard whose rows are separate questions or not. */
const opensDocument = (data: unknown): boolean => /^(?:omf|open):/.test(splitSeparate(String(data)).data)

const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g
const LINK_TARGET = /\]\((?:\\.|[^)\\\n])*\)/g
const QUOTED_LINE = /^[ \t]*(?:\*\*)?>.*$/gm
// A single quote opens where no letter stands before it, and an apostrophe inside a word closes nothing.
const QUOTED = /"[^"\n]*"|“[^”]*”|‘(?:[^’\n]|(?<=\w)’(?=\w))*’|(?<!\w)'(?:[^'\n]|(?<=\w)'(?=\w))*'(?!\w)/g
const URL_TEXT = /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.|(?<![\w@.-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>]*/gi

/** The agent's own words: no code, no link address, no quoted text. */
export function ownWords(text: string, md: boolean): string {
  // MarkdownV2 escapes with a backslash, and an escaped mark opens nothing.
  const read = md ? text.replace(/\\([\s\S])/g, (_, c: string) => (/[?.\-"']/.test(c) ? c : '_')) : text
  return read
    .replace(CODE, ' ')
    .replace(LINK_TARGET, '] ')
    // The question mark that ends the sentence is not the address's.
    .replace(URL_TEXT, url => /[?!.,;:)\]]*$/.exec(url)![0])
    .replace(QUOTED_LINE, ' ')
    .replace(QUOTED, ' ')
}

/** Does this text tag a fleet agent other than its sender? As the relay reads a tag (tag-relay.ts). */
export function tagsAnother(text: string, agent: string, roster: string[]): boolean {
  const other = (name: string | undefined) => name !== undefined
    && name.toLowerCase() !== agent.toLowerCase()
    && roster.some(r => r.toLowerCase() === name.toLowerCase())
  return tagsIn(text).some(u => other(botAgent(u))) || namesIn(text).some(other)
}

export type Asked = { chat_id: string; text: string; md: boolean; reply_markup?: unknown }

export function asks(post: Asked, agent: string, roster: string[]): boolean {
  if (post.chat_id !== FLEET_CHAT) return false
  if (hasAnswerButton(post.reply_markup)) return true
  return ownWords(post.text, post.md).includes('?') && !tagsAnother(post.md ? post.text.replace(/\\/g, '') : post.text, agent, roster)
}

// --- what it says -----------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** One line of words, with no full stop of its own: the sentence around it has one. */
const words = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().replace(/[.;,]+$/, '') : '')
const STOPPED_KEYS = ['act', 'because', 'his_words', 'also_waiting', 'document', 'recommendation']

function readStopped(v: unknown): { ok: true; row: Stopped } | { ok: false; why: string } {
  if (!isRecord(v)) return { ok: false, why: 'stopped is not {act, because, his_words}.' }
  const unknown = Object.keys(v).find(k => !STOPPED_KEYS.includes(k))
  if (unknown) return { ok: false, why: `stopped has no "${unknown}".` }
  const act = words(v.act)
  if (!act) return { ok: false, why: 'stopped needs act: what is stopped until he answers.' }
  const given = (Array.isArray(v.because) ? v.because : typeof v.because === 'string' ? v.because.split(',') : []).map(words).filter(Boolean)
  const because = [...new Set(given.map(b => b.toLowerCase()))]
  const bad = because.find(b => !Object.hasOwn(BECAUSE, b))
  if (bad !== undefined) return { ok: false, why: `"${bad}" is not a reason a question stops on him.${bad === 'his taste' ? ` ${CHANGEABLE}.` : ''}` }
  if (because.length === 0 || because.length > BECAUSE_MAX) return { ok: false, why: `stopped needs because, one or ${BECAUSE_MAX} reasons.` }
  const his_words = typeof v.his_words === 'string' ? v.his_words.trim() : ''
  if (!his_words) return { ok: false, why: 'stopped needs his_words: what he already said about it, or "searched: <where>".' }
  const more: Partial<Stopped> = {}
  for (const k of ['also_waiting', 'document', 'recommendation'] as const) {
    if (v[k] === undefined) continue
    const said = k === 'document' ? String(v[k] ?? '').trim() : words(v[k])
    if (!said) return { ok: false, why: `${k} is empty.` }
    more[k] = said
  }
  return { ok: true, row: { act, because: because as Because[], his_words, ...more } }
}

export function readChoice(v: unknown): { ok: true; choice: Choice } | { ok: false; why: string } {
  let given = v
  // A client that was not told the argument is an object sends it as JSON text.
  if (typeof given === 'string') { try { given = JSON.parse(given) } catch {} }
  if (!isRecord(given)) return { ok: false, why: 'without_answer is not an object.' }
  const keys = Object.keys(given)
  const unknown = keys.find(k => !['nothing_waits', 'doing', 'stopped'].includes(k))
  if (unknown) return { ok: false, why: `without_answer has no choice "${unknown}".` }
  if (keys.length === 0) return { ok: false, why: 'without_answer is empty.' }
  if (given.nothing_waits !== undefined) {
    if (given.nothing_waits !== true) return { ok: false, why: 'nothing_waits is true or left out.' }
    if (keys.length > 1) return { ok: false, why: 'nothing_waits goes alone: something is going on, or something is stopped.' }
    return { ok: true, choice: { nothing_waits: true } }
  }
  const choice: Choice = {}
  if (given.doing !== undefined) {
    const doing = words(given.doing)
    if (!doing) return { ok: false, why: 'doing is empty.' }
    choice.doing = doing
  }
  if (given.stopped !== undefined) {
    const list = Array.isArray(given.stopped) ? given.stopped : [given.stopped]
    if (list.length === 0) return { ok: false, why: 'stopped is empty.' }
    if (list.length > STOPPED_MAX) return { ok: false, why: `stopped takes at most ${STOPPED_MAX}, and ${list.length} were given.` }
    choice.stopped = []
    for (const one of list) {
      const r = readStopped(one)
      if (!r.ok) return r
      choice.stopped.push(r.row)
    }
  }
  return { ok: true, choice }
}

const because = (s: Stopped): string => s.because.map(b => BECAUSE[b]).join(' and ')
const escapeMd = (text: string): string => text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&')

const DOING = "I'm doing "
const STOPPED = 'Stopped until you answer: '
/** What the post ends with, or undefined when nothing is shown. */
export function lineFor(choice: Choice, md: boolean): string | undefined {
  const lines = [
    ...(choice.doing ? [`${DOING}${choice.doing} now. Tell me if you want it changed.`] : []),
    ...(choice.stopped ?? []).map(s =>
      `${STOPPED}${s.act}, because ${because(s)}.${s.also_waiting ? ` Also waiting: ${s.also_waiting}.` : ''}`),
  ]
  if (lines.length === 0) return undefined
  return md ? escapeMd(lines.join('\n')) : lines.join('\n')
}

/** The text without the lines lineFor put at its end: what the agent wrote. A pin is judged and kept by that (pin.ts). */
export const withoutLine = (text: string): string =>
  text.replace(new RegExp(`\\n\\n(?:(?:${DOING}|${STOPPED})[^\\n]*(?:\\n|$))+$`), '')

// --- the wait ---------------------------------------------------------------------------

/** A post whose waits are to be recorded. The queue file holds these as they are. */
export type AskPost = { chat_id: string; thread_id?: number; message_id: number; reply_to?: number; at: string; text: string; stopped: Stopped[] }

export const postLink = (p: Pick<AskPost, 'chat_id' | 'thread_id'>, message_id: number): string =>
  `https://t.me/c/${p.chat_id.replace(/^-100/, '')}/${p.thread_id != null ? `${p.thread_id}/` : ''}${message_id}`

/**
 * The id of the i-th wait of a post, in promise-store's own form. Two bots that
 * post in one second have different message ids, so they get different numbers.
 */
export const waitId = (p: AskPost, i: number): string =>
  `${p.at.slice(0, 19).replace(/[-:]/g, '')}Z-W${10 + ((p.message_id * STOPPED_MAX + i) % 90)}`

type Row = { id: string; principal?: string; link?: string | null } & Record<string, unknown>
const messageOf = (link: unknown): string | undefined => /^https:\/\/t\.me\/c\/(\d+(?:\/\d+)?)\/(\d+)$/.exec(String(link ?? ''))?.[2]

export type Recorded = { ok: true; rows: Array<{ id: string; updated: boolean }> } | { ok: false; why: string }

/** Open, or bring up to date, the wait behind each thing a post says is stopped. Safe to run again. */
export async function recordWaits(deps: { run: OutputRunner; agent: string }, post: AskPost): Promise<Recorded> {
  const store = async (...argv: string[]) => {
    const r = await deps.run(['promise-store', ...argv], STORE_TIMEOUT_MS, 16 * 1024 * 1024)
    const why = r.rc === 124 ? `no answer in ${STORE_TIMEOUT_MS / 1000}s` : r.stderr.trim().split('\n')[0] || `exit ${r.rc}`
    return { ...r, why }
  }
  try {
    // An ask this post replies to may have its wait already.
    let open: Row[] = []
    if (post.reply_to !== undefined) {
      const r = await store('list', '--type', 'wait', '--given-to', 'Monty')
      if (r.rc !== 0 || r.truncated) return { ok: false, why: r.truncated ? 'the list of waits was cut' : r.why }
      const mine = r.stdout.split('\n').filter(l => l.trim()).map(l => JSON.parse(l) as Row).filter(w => w.principal === deps.agent)
      const here = mine.filter(w => messageOf(w.link) === String(post.message_id))
      open = [...here, ...mine.filter(w => messageOf(w.link) === String(post.reply_to))]
    }
    const rows: Array<{ id: string; updated: boolean }> = []
    const link = postLink(post, post.message_id)
    for (const [i, s] of post.stopped.entries()) {
      const id = waitId(post, i)
      const fields: Record<string, string> = {
        act: s.act, because: s.because.join(', '), his_words: s.his_words, summary: s.act,
        ...(s.also_waiting ? { also_waiting: s.also_waiting } : {}),
        ...(s.document ? { document: s.document } : {}),
      }
      const old = open.find(w => w.id === id) ?? open.find(w => w.act === s.act) ?? open[0]
      if (old) {
        open = open.filter(w => w !== old)
        // The link last: until it moves, a second try finds the row by the ask it was on.
        for (const [field, value] of Object.entries({ ...fields, link })) {
          if (old[field] === value) continue
          const r = await store('amend', '--id', old.id, '--field', field, '--value', value, '--why', `asked again in ${link}`, '--authored-by', deps.agent)
          if (r.rc !== 0) return { ok: false, why: r.why }
        }
        rows.push({ id: old.id, updated: true })
        continue
      }
      const r = await store(
        'open', '--type', 'wait', '--id', id, '--principal', deps.agent, '--authored-by', deps.agent, '--given-to', 'Monty',
        '--source', `the bridge, from the ask itself; telegram ${post.thread_id ?? 'General'} msg ${post.message_id}`,
        '--text', `WAIT on Monty: ${s.act}, because of ${s.because.join(' and ')}. The post that asks: ${post.text.replace(/\s+/g, ' ').trim().slice(0, 300)}`,
        '--link', link,
        ...Object.entries(fields).flatMap(([k, v]) => [`--${k.replace('_', '-')}`, v]),
        ...(s.recommendation ? ['--recommendation', s.recommendation] : []),
      )
      // The row is there from a try that timed out.
      if (r.rc !== 0 && !r.stderr.includes('UNIQUE constraint failed')) return { ok: false, why: r.why }
      rows.push({ id, updated: false })
    }
    return { ok: true, rows }
  } catch (err) {
    return { ok: false, why: err instanceof Error ? err.message : String(err) }
  }
}

export type AskQueue = { load: () => AskPost[]; save: (posts: AskPost[]) => void }

export function fileAskQueue(file: string): AskQueue {
  return {
    load: () => {
      try {
        const d: unknown = JSON.parse(readFileSync(file, 'utf8'))
        if (!Array.isArray(d)) throw new Error(`${file} is not a list`)
        return d as AskPost[]
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw e
      }
    },
    save: posts => {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(posts, null, 2) + '\n', { mode: 0o600 })
      renameSync(tmp, file)
    },
  }
}

export type QuestionDeps = {
  agent: string
  roster: () => string[] | undefined
  run: OutputRunner
  queue: AskQueue
  /** One item to this agent's own queue. */
  tell: (subject: string, body: string) => Promise<{ rc: number; stderr: string }>
  tee?: Tee
  now?: () => number
  stderr?: (line: string) => void
}

const say = (deps: QuestionDeps, line: string): void =>
  (deps.stderr ?? ((l: string) => { process.stderr.write(l) }))(`telegram channel: ${line}\n`)

let sweeping = false
/** Try again each post whose waits the store did not take. After a day the agent gets it, once. */
export async function sweepAskQueue(deps: QuestionDeps): Promise<void> {
  if (sweeping) return
  sweeping = true
  try {
    for (const post of deps.queue.load()) {
      const r = await recordWaits(deps, post)
      if (!r.ok) {
        if ((deps.now ?? Date.now)() - Date.parse(post.at) < QUEUE_FOR_MS) continue
        const link = postLink(post, post.message_id)
        const told = await deps.tell('A question to Monty has no wait row', [
          `Your post ${link} says work is stopped until he answers, and its wait could not be recorded for a day: ${r.why}`,
          '', 'Open it by hand with `promise-store open --type wait --given-to Monty`:', '',
          ...post.stopped.map(s => `- act: ${s.act}; because: ${s.because.join(', ')}; his words: ${s.his_words}`),
        ].join('\n')).catch(err => ({ rc: 1, stderr: String(err) }))
        if (told.rc !== 0) { say(deps, `the item about ${link} did not reach the queue: ${told.stderr}`); continue }
      }
      // Read again: a reply may have added one meanwhile.
      deps.queue.save(deps.queue.load().filter(p => p.message_id !== post.message_id))
    }
  } catch (err) {
    say(deps, `the waits still to be recorded could not be tried: ${err}`)
  } finally {
    sweeping = false
  }
}

/** What the check found. `held` refuses; `line` goes on the end; `sent` is told the ids, and gives the lines for the result. */
export type QuestionCheck = { held?: string; line?: string; sent?: (ids: number[]) => Promise<string[]> }

/** The check on one reply, before it is sent. Throws nothing of its own: where it cannot tell, the post goes out. */
export async function checkQuestion(deps: QuestionDeps, args: Record<string, unknown>): Promise<QuestionCheck> {
  try {
    const post = { chat_id: String(args.chat_id), text: String(args.text ?? ''), md: args.format === 'markdownv2', reply_markup: args.reply_markup }
    const given = args.without_answer
    if (given === undefined || given === null) {
      if (post.chat_id !== FLEET_CHAT) return {}
      const roster = deps.roster()
      if (!roster && !hasAnswerButton(post.reply_markup)) {
        if (ownWords(post.text, post.md).includes('?')) say(deps, 'the question check could not read the roster, so the post goes out')
        return {}
      }
      return asks(post, deps.agent, roster ?? []) ? { held: MISSING } : {}
    }
    const read = readChoice(given)
    if (!read.ok) return { held: refusal(read.why) }
    const { choice } = read
    const verdicts = await Promise.all((choice.stopped ?? []).map(async s => ({ s, r: await deps.run(['promise-store', 'check-his-words', s.his_words], WORDS_TIMEOUT_MS) })))
    for (const { s, r } of verdicts) {
      // 2 is a no. Anything else but 0 is a check that could not be made.
      if (r.rc === 2) return { held: refusal(`his_words was not taken: ${r.stderr.trim().split('\n')[0]}.`) }
      if (r.rc !== 0) say(deps, `his_words (${s.his_words}) could not be checked, so the post goes out: exit ${r.rc} ${r.stderr.trim().split('\n')[0] ?? ''}`)
    }
    return { line: lineFor(choice, post.md), sent: ids => afterSend(deps, args, choice, ids) }
  } catch (err) {
    say(deps, `the question check failed, so the post goes out: ${err}`)
    return {}
  }
}

async function afterSend(deps: QuestionDeps, args: Record<string, unknown>, choice: Choice, ids: number[]): Promise<string[]> {
  if (ids.length === 0) return []
  const thread_id = args.message_thread_id != null ? Number(args.message_thread_id) : undefined
  const at = new Date((deps.now ?? Date.now)()).toISOString()
  const chat_id = String(args.chat_id)
  safeTee(deps.tee, {
    ts: at, dir: 'ask', type: 'ask', chat_id, thread_id: thread_id ?? null, agent: deps.agent, sent_as: ids[0],
    choice: Object.keys(choice).join('+'), without_answer: choice, text: [...String(args.text ?? '')].slice(0, 80).join(''),
  })
  if (!choice.stopped) return []
  const post: AskPost = {
    chat_id, message_id: ids[0], at, text: String(args.text ?? ''), stopped: choice.stopped,
    ...(thread_id !== undefined ? { thread_id } : {}),
    ...(args.reply_to != null ? { reply_to: Number(args.reply_to) } : {}),
  }
  const r = await recordWaits(deps, post)
  if (r.ok) return r.rows.map(w => `${w.updated ? 'updated' : 'opened'} your wait ${w.id} on Monty, on Page's list`)
  try {
    deps.queue.save([...deps.queue.load(), post])
    return [`the wait on Monty is not recorded yet (${r.why}). The bridge tries again for a day.`]
  } catch (err) {
    say(deps, `a wait could not be queued: ${err}`)
    return [`the wait on Monty was not recorded (${r.why}) and could not be queued (${err}). Open it by hand.`]
  }
}
