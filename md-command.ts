/**
 * `/md <url>`: the page's text, posted where he asked.
 *
 * Grady's BRIEF-bridge-md-command-2026-11-29 (Monty, FLEET 1656 msg 4946: "I
 * want a command like /md <url> that shows the page").
 *
 * BEFORE THE GATE, like the huddle. Every bridge in the group sees the
 * command, so exactly one answers: the bridge whose agent is WHO_ANSWERER. It
 * puts a 👀 on his command, runs `extract-page-text-as-markdown -o <temp file>
 * <url>` (monty-ops shell/bin), bounded at MD_TIMEOUT_MS, and answers in the
 * command's thread as a reply to it. No session hop. Every other bridge drops
 * the command; it is never delivered as chat, so no agent answers it.
 *
 * AUTHORITY. Only a sender in this bridge's top-level `allowFrom` (today,
 * Monty), as for `/who`. From anyone else, and from a bot, every bridge drops
 * it and nothing runs.
 *
 * THE LINK. One word after the command, an `http` or `https` URL. Anything
 * else (no link, a second word, `file:`) gets the one usage line and runs
 * nothing.
 *
 * THE ANSWER. Text of at most MD_TEXT_MAX characters is posted as it is,
 * plain (no parse mode, so nothing in the page needs escaping), with link
 * previews off. Longer text goes as a document named from the page title,
 * with the title and the character count as its caption. A failure is one
 * line, never a stack trace. The temp file is removed after the send.
 *
 * THE BOUND kills the script's whole process group, so the `defuddle` it
 * runs does not outlive it.
 *
 * THE OPEN. Grady's BRIEF-md-opens-in-obsidian-2026-11-30 (Monty, FLEET 1656
 * msg 5245: "ideally you make it open in WIP _tmp folder when on mbp or
 * maxi"). A page that came back is also written as a real file into
 * WIP/_tmp on maxi, under the name the document gets, before the post, and
 * after the post it is opened with `open-markdown-file <file> --clicked
 * --quiet`, the binary, flags and bound of an omf: tap (omf-tap.ts): he asked
 * for this page now, so it comes to the front in the active tab. A "not in
 * this vault" answer (Obsidian has not indexed the new file yet) is asked
 * again inside that one bound (openStaged). Obsidian runs on maxi, and from
 * mbp he reaches it through maxi's shared screen, so one open on maxi covers
 * both.
 * The post is not replaced: on his phone the text or file in the topic is
 * still the answer.
 *   - From maxi the file is written locally; from any other host through
 *     maxi's mount, and open-markdown-file carries the open to maxi over ssh.
 *     It is a real file in a vault, so nothing is symlinked and nothing
 *     dangles once the temp dir is removed.
 *   - An existing entry of that name in _tmp that is a symlink (a staged view
 *     of another document) is never written through or replaced: the name
 *     takes -2, -3. A real file of that name is replaced, since _tmp is
 *     scratch and the same title is almost always the same page again.
 *   - A failed write, a nonzero exit or the bound never fails /md: the post
 *     has already gone, and one more line says the open failed and why, with
 *     no paths in it.
 *
 * One line per command in MD_LOG: the url's host, never the url, and whether
 * the page was opened (`opened`, with `open_error` when it was not).
 */

import { spawn } from 'child_process'
import { StringDecoder } from 'string_decoder'
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { homedir, hostname, tmpdir } from 'os'
import { dirname, join } from 'path'
import { WHO_ANSWERER, keepPiece, type CommandMessage, type KeptOutput, type OutputRunner } from './invite-excuse.ts'
import { OMF_BIN, OMF_TIMEOUT_MS, REASON_MAX, failureReason, stripPaths } from './omf-tap.ts'

export const MD_BIN = join(homedir(), '.local', 'bin', 'extract-page-text-as-markdown')
export const MD_TIMEOUT_MS = 60000
/** The most a page may be and still be posted as text; Telegram's own limit is 4096. */
export const MD_TEXT_MAX = 4000
export const MD_USAGE = 'Send /md followed by one web link. The page is posted here and opened in Obsidian on maxi.'
export const MD_LOG = process.env.TELEGRAM_MD_LOG ?? join(homedir(), '.claude', 'logs', 'bridge-md.jsonl')
const CAPTION_MAX = 1024
/** The host whose Obsidian open-markdown-file drives. */
export const MD_OPEN_HOST = 'maxi'
/** open-markdown-file's answer for a file Obsidian has not indexed yet (its NOT_INDEXED). */
export const MD_NOT_INDEXED = 'not in this vault'
export const MD_INDEX_POLL_MS = 500

/** WIP/_tmp on maxi, as `host` reaches it: local on maxi, maxi's mount anywhere else. TELEGRAM_MD_WIP_TMP over both, for drills. */
export function mdWipTmp(host: string = hostname().split('.')[0], env: Record<string, string | undefined> = process.env): string {
  return env.TELEGRAM_MD_WIP_TMP || (host === MD_OPEN_HOST ? join(homedir(), 'WIP', '_tmp') : `/Volumes/${MD_OPEN_HOST}/WIP/_tmp`)
}
const RC_TIMEOUT = 124
const RC_USAGE = 2

/** The link, when the word is an http or https URL; undefined for anything else. */
export function mdUrl(word: string): string | undefined {
  let u: URL
  try {
    u = new URL(word)
  } catch {
    return undefined
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
  return u.hostname ? word : undefined
}

/**
 * `/md <url>`, `/MD@MK_VeraBot <url>`: undefined when the text is not the
 * command, `{}` when it is the command without exactly one web link.
 */
export function parseMdCommand(text: string): { url?: string } | undefined {
  const m = /^\/md(?:@[A-Za-z0-9_]+)?(?=\s|$)([\s\S]*)$/i.exec(text.trim())
  if (!m) return undefined
  const words = m[1].split(/\s+/).filter(w => w.length > 0)
  const url = words.length === 1 ? mdUrl(words[0]) : undefined
  return url ? { url } : {}
}

export type MdMessage = CommandMessage & { message_id?: number }

export type MdPlan =
  /** Not an /md in a group: the ordinary gate decides. */
  | { kind: 'none' }
  /** An /md this bridge does nothing about: dropped, never delivered as chat. */
  | { kind: 'ignore' }
  /** His /md without one web link, on the answerer's bridge: the usage line, nothing run. */
  | { kind: 'usage'; chat_id: string; thread_id?: number; message_id?: number }
  | { kind: 'run'; url: string; chat_id: string; thread_id?: number; message_id?: number }

export type MdPlanDeps = {
  agent: string
  loadAccess: () => { allowFrom: string[] }
}

/** Synchronous, like planHuddle, so the post log records the decision with the inbound line. */
export function planMd(deps: MdPlanDeps, msg: MdMessage): MdPlan {
  if (msg.chat_type !== 'group' && msg.chat_type !== 'supergroup') return { kind: 'none' }
  if (msg.text == null) return { kind: 'none' }
  const cmd = parseMdCommand(msg.text)
  if (!cmd) return { kind: 'none' }
  const his = !!msg.from && !msg.from.is_bot && deps.loadAccess().allowFrom.includes(String(msg.from.id))
  if (!his || deps.agent !== WHO_ANSWERER) return { kind: 'ignore' }
  const at = { chat_id: msg.chat_id, thread_id: msg.message_thread_id, message_id: msg.message_id }
  if (!cmd.url) return { kind: 'usage', ...at }
  return { kind: 'run', url: cmd.url, ...at }
}

export type MdPosted = 'text' | 'file' | 'line' | 'usage'

export type MdDeps = {
  run: OutputRunner
  /** Plain text, link previews off, in the thread, replying to `reply_to`. */
  post: (chat_id: string, text: string, thread_id: number | undefined, reply_to: number | undefined) => Promise<void>
  /** The file at `path` as a document named `filename`, with `caption`, in the thread, replying to `reply_to`. */
  postFile: (chat_id: string, path: string, filename: string, caption: string, thread_id: number | undefined, reply_to: number | undefined) => Promise<void>
  /** 👀 on his command. */
  react: (chat_id: string, message_id: number) => Promise<void>
  /** One line per command (appendMdLog). */
  log?: (entry: Record<string, unknown>) => void
  /** A new empty directory for the script's output; removed after the send. */
  tempDir?: () => string
  now?: () => number
  stderr?: (line: string) => void
  bin?: string
  timeoutMs?: number
  /** Where the page is written to be opened: WIP/_tmp on maxi (mdWipTmp). */
  wipTmp?: string
  /** open-markdown-file (OMF_BIN), run through `run`. */
  omfBin?: string
  /** The open's bound, every attempt included (OMF_TIMEOUT_MS). */
  omfTimeoutMs?: number
  /** How long to wait before asking again for a page not yet indexed (MD_INDEX_POLL_MS). */
  indexPollMs?: number
}

/** The page's title: its `# ` first line, as the script writes it, else the link's host. */
export function mdTitle(text: string, url: string): string {
  const first = text.split('\n', 1)[0] ?? ''
  const m = /^#\s+(.+)$/.exec(first.trim())
  if (m) return m[1].trim()
  try { return new URL(url).hostname } catch { return 'page' }
}

/** A file name from the title: lowercase words joined by hyphens, at most 80 characters, then `.md`. */
export function mdFilename(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '')
  return `${slug || 'page'}.md`
}

/** The document's caption: the title and the character count, inside Telegram's caption limit. */
export function mdCaption(title: string, chars: number): string {
  const count = ` · ${chars.toLocaleString('en-US')} characters`
  const room = CAPTION_MAX - count.length
  return (title.length > room ? `${title.slice(0, room - 1)}…` : title) + count
}

function firstLine(s: string): string | undefined {
  return s.split('\n').map(l => l.trim()).find(l => l.length > 0)
}

/** The one line for a run that produced no page. */
export function mdFailure(rc: number, stderr: string, timeoutMs: number): string {
  if (rc === RC_TIMEOUT) return `Could not read that page: no answer in ${Math.round(timeoutMs / 1000)} seconds.`
  if (rc === RC_USAGE) return 'Could not read that page: the extractor refused the link (usage error).'
  const why = firstLine(stderr) ?? `the extractor exited ${rc}`
  return `Could not read that page: ${why.slice(0, 300)}`
}

/** Makes each hidden temp name unique within this process. */
let stageSeq = 0

/**
 * Write the page into `dir` as a real file named `filename`, or `-2`, `-3`
 * when that name is a symlink or anything but a regular file. Written to a
 * hidden temp file and renamed into place, so a reader never sees half a page
 * and a symlink is never written through. Returns the path. Throws when it
 * cannot write.
 */
export function writeMdPage(dir: string, filename: string, text: string): string {
  mkdirSync(dir, { recursive: true })
  const stem = filename.replace(/\.md$/, '')
  let path: string | undefined
  for (let i = 1; i <= 20 && !path; i++) {
    const p = join(dir, i === 1 ? filename : `${stem}-${i}.md`)
    try {
      if (lstatSync(p).isFile()) path = p
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') path = p
      else throw e
    }
  }
  if (!path) throw new Error(`no free name for ${filename}`)
  const tmp = join(dir, `.${filename}.${process.pid}.${++stageSeq}.tmp`)
  try {
    writeFileSync(tmp, text.endsWith('\n') ? text : `${text}\n`)
    renameSync(tmp, path)
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch {}
    throw e
  }
  return path
}

/** The one line for an open that did not happen; no paths in it. */
export function mdOpenFailure(why: string): string {
  return `Couldn't open the page in Obsidian: ${why}`
}

function hostOf(url: string): string | null {
  try { return new URL(url).hostname } catch { return null }
}

/**
 * Answer his /md. Resolves what was posted ('text', 'file', 'line' or
 * 'usage'), never rejects. A post Telegram refuses is said on stderr and in
 * the log line (`sent: false`).
 */
export async function runMd(deps: MdDeps, plan: Extract<MdPlan, { kind: 'usage' | 'run' }>): Promise<MdPosted> {
  const stderr = deps.stderr ?? ((l: string) => { process.stderr.write(l) })
  const now = deps.now ?? Date.now
  const started = now()
  const timeoutMs = deps.timeoutMs ?? MD_TIMEOUT_MS
  let sent = true
  const send = async (what: string, p: Promise<void>) => {
    try {
      await p
    } catch (err) {
      sent = false
      stderr(`telegram channel: /md ${what} failed: ${err}\n`)
    }
  }
  const log = (entry: Record<string, unknown>) => {
    try { deps.log?.({ ts: new Date(started).toISOString(), ...entry, sent, elapsed_ms: now() - started }) } catch {}
  }

  if (plan.kind === 'usage') {
    await send('usage line', deps.post(plan.chat_id, MD_USAGE, plan.thread_id, plan.message_id))
    log({ host: null, rc: null, chars: 0, posted: 'usage' })
    return 'usage'
  }

  // Seen, before the fetch: he knows it was taken while the page loads.
  const seen = plan.message_id != null
    ? (async () => deps.react(plan.chat_id, plan.message_id!))().catch(err => { stderr(`telegram channel: /md 👀 failed: ${err}\n`) })
    : Promise.resolve()

  let dir: string | undefined
  let posted: MdPosted = 'line'
  let rc: number | null = null
  let chars = 0
  let opened = false
  let openError: string | undefined
  try {
    dir = (deps.tempDir ?? (() => mkdtempSync(join(tmpdir(), 'bridge-md-'))))()
    const out = join(dir, 'page.md')
    const r = await deps.run([deps.bin ?? MD_BIN, '-o', out, plan.url], timeoutMs)
    rc = r.rc
    let text = ''
    if (r.rc === 0) {
      try { text = readFileSync(out, 'utf8').replace(/\s+$/, '') } catch {}
    }
    chars = text.length
    const title = mdTitle(text, plan.url)
    // Written before the post, so Obsidian's watcher has the post's time to
    // see the new file before the open asks for it.
    const staged = r.rc === 0 && chars > 0 ? stagePage(deps, text, mdFilename(title)) : undefined
    if (r.rc === 0 && chars > 0 && chars <= MD_TEXT_MAX) {
      posted = 'text'
      await send('text', deps.post(plan.chat_id, text, plan.thread_id, plan.message_id))
    } else if (r.rc === 0 && chars > MD_TEXT_MAX) {
      posted = 'file'
      await send('document', deps.postFile(plan.chat_id, out, mdFilename(title), mdCaption(title, chars), plan.thread_id, plan.message_id))
    }
    if (staged) {
      // The open is added to the post, never in place of it, and never fails it.
      openError = 'error' in staged ? staged.error : await openStaged(deps, staged.file)
      opened = openError == null
      if (openError != null) {
        stderr(`telegram channel: /md open failed: ${openError}\n`)
        await send('open failure line', deps.post(plan.chat_id, mdOpenFailure(openError), plan.thread_id, plan.message_id))
      }
    } else {
      if (r.rc !== 0) stderr(`telegram channel: /md extract failed: rc=${r.rc} ${r.stderr}\n`)
      const line = r.rc === 0 ? 'Could not read that page: no text came back.' : mdFailure(r.rc, r.stderr, timeoutMs)
      await send('failure line', deps.post(plan.chat_id, line, plan.thread_id, plan.message_id))
    }
  } catch (err) {
    // No temp dir, or a runner that threw: still one line, never a trace.
    stderr(`telegram channel: /md failed: ${err}\n`)
    await send('failure line', deps.post(plan.chat_id, 'Could not read that page: the bridge could not run the extractor.', plan.thread_id, plan.message_id))
  } finally {
    if (dir) {
      try { rmSync(dir, { recursive: true, force: true }) } catch (e) { stderr(`telegram channel: /md temp dir not removed: ${e}\n`) }
    }
  }
  await seen
  log({ host: hostOf(plan.url), rc, chars, posted, opened, ...(openError != null ? { open_error: openError } : {}) })
  return posted
}

/** The page written into WIP/_tmp, or why it could not be, paths removed. Never throws. */
function stagePage(deps: MdDeps, text: string, filename: string): { file: string } | { error: string } {
  try {
    return { file: writeMdPage(deps.wipTmp ?? mdWipTmp(), filename, text) }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return { error: `could not write it to WIP (${code ?? (stripPaths(String(e)).slice(0, REASON_MAX) || 'unknown error')})` }
  }
}

/**
 * Open the staged page in front. Resolves undefined when it opened, else the
 * reason, paths removed; never rejects.
 *
 * A file written a moment ago may not be in Obsidian's index yet, and
 * open-markdown-file polls the index only for a symlink it minted itself, not
 * for a new file already in a vault: it answers "not in this vault" at once.
 * Its own log on maxi shows a staged link indexed after 0.7 to 1.7 seconds,
 * and now and then after more than 5. So that one answer is asked again every
 * MD_INDEX_POLL_MS, and the whole open, every attempt included, is held to the
 * one bound an omf: tap gets. A refused attempt leaves his workspace as it was
 * (open-markdown-file checks the file before it touches a tab).
 */
async function openStaged(deps: MdDeps, file: string): Promise<string | undefined> {
  const now = deps.now ?? Date.now
  const boundMs = deps.omfTimeoutMs ?? OMF_TIMEOUT_MS
  const pollMs = deps.indexPollMs ?? MD_INDEX_POLL_MS
  const deadline = now() + boundMs
  const timedOut = `no answer in ${Math.round(boundMs / 1000)} seconds`
  for (;;) {
    const left = deadline - now()
    if (left <= 0) return timedOut
    let r: { rc: number; stderr: string }
    try {
      r = await deps.run([deps.omfBin ?? OMF_BIN, file, '--clicked', '--quiet'], left)
    } catch (e) {
      return `the opener could not run (${stripPaths(String(e)).slice(0, REASON_MAX)})`
    }
    if (r.rc === 0) return undefined
    if (r.rc === RC_TIMEOUT) return timedOut
    if (!r.stderr.includes(MD_NOT_INDEXED) || deadline - now() <= pollMs) return failureReason(r.rc, r.stderr)
    await new Promise(res => setTimeout(res, pollMs))
  }
}

/** Append one line to the /md log. Never throws. */
export function appendMdLog(entry: Record<string, unknown>, file: string = MD_LOG, stderr: (s: string) => void = s => { process.stderr.write(s) }): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(entry) + '\n')
  } catch (e) {
    stderr(`telegram channel: /md log write failed: ${e}\n`)
  }
}

/**
 * spawnOutput, but the child leads its own process group and the bound kills
 * the group: the script's `defuddle` dies with it rather than running on to
 * its own 90-second limit. Resolves, never rejects: 127 when it cannot start,
 * 124 when killed at the bound.
 */
export const spawnGroupOutput: OutputRunner = (argv, timeoutMs, maxStdout = 16384) =>
  new Promise(resolve => {
    const out: KeptOutput = { text: '', truncated: false }
    const decoder = new StringDecoder('utf8')
    let stderr = ''
    let done = false
    const finish = (rc: number) => { if (!done) { done = true; clearTimeout(timer); resolve({ rc, stdout: out.text, stderr, truncated: out.truncated }) } }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    } catch (e) {
      resolve({ rc: 127, stdout: '', stderr: String(e), truncated: false })
      return
    }
    const timer = setTimeout(() => {
      try {
        if (child.pid != null) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        try { child.kill('SIGKILL') } catch {}
      }
      finish(RC_TIMEOUT)
    }, timeoutMs)
    child.stdout?.on('data', d => keepPiece(out, decoder.write(d), maxStdout))
    child.stderr?.on('data', d => { if (stderr.length < 4096) stderr += String(d) })
    child.on('error', e => { stderr += String(e); finish(127) })
    child.on('close', code => { keepPiece(out, decoder.end(), maxStdout); finish(code ?? 1) })
  })
