// /md <url> (md-command.ts): Grady's BRIEF-bridge-md-command-2026-11-29. Each
// test below has a revert in revert-proofs.py (ids MD*). The script and the
// Bot API are stubbed: nothing here fetches a page or posts to Telegram.

import { test, expect } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { planMd, parseMdCommand, runMd, appendMdLog, mdFailure, mdFilename, mdCaption, mdTitle, spawnGroupOutput, MD_BIN, MD_TIMEOUT_MS, MD_TEXT_MAX, MD_USAGE, MD_LOG, type MdDeps, type MdMessage } from './md-command.ts'
import type { OutputRunner } from './invite-excuse.ts'

const GROUP = '-1004286764447'
const DM = '8123456789'
const MONTY = 111
const THREAD = 1656
const CMD_ID = 4950
const FLEET = ['Vera', 'Grady', 'Werner', 'Taiichi', 'Brody', 'Maya', 'Page']
const URL_ = 'https://example.com/a/story?x=1'

type Call = { what: string; [k: string]: unknown }
type Result = { rc: number; page?: string; stderr?: string }

function rig(agent: string, result: Result = { rc: 0, page: '# A Story\n\nexample.com\nhttps://example.com/a/story?x=1\n\nThe body.\n' }, runner?: OutputRunner) {
  const calls: Call[] = []
  const logs: Record<string, unknown>[] = []
  const dirs: string[] = []
  const base = mkdtempSync(join(tmpdir(), 'md-test-'))
  const run: OutputRunner = runner ?? (async (argv, timeoutMs) => {
    calls.push({ what: 'run', argv, timeoutMs })
    if (result.rc === 0 && result.page != null) writeFileSync(argv[2], result.page)
    return { rc: result.rc, stdout: '', stderr: result.stderr ?? '' }
  })
  const deps: MdDeps = {
    run,
    post: async (chat_id, text, thread_id, reply_to) => { calls.push({ what: 'post', chat_id, text, thread_id, reply_to }) },
    // What was in the file at the moment it was sent.
    postFile: async (chat_id, path, filename, caption, thread_id, reply_to) => { calls.push({ what: 'file', chat_id, body: readFileSync(path, 'utf8'), filename, caption, thread_id, reply_to }) },
    react: async (chat_id, message_id) => { calls.push({ what: 'react', chat_id, message_id }) },
    log: e => { logs.push(e) },
    tempDir: () => { const d = mkdtempSync(join(base, 'run-')); dirs.push(d); return d },
    stderr: () => {},
  }
  const planDeps = { agent, loadAccess: () => ({ allowFrom: [String(MONTY)] }) }
  const msg = (text: string, over: Partial<MdMessage> = {}): MdMessage => ({ chat_id: GROUP, chat_type: 'supergroup', is_forum: true, from: { id: MONTY }, text, message_thread_id: THREAD, message_id: CMD_ID, ...over })
  // The same composition server.ts uses: plan synchronously, then run.
  const send = async (text: string, over: Partial<MdMessage> = {}) => {
    const plan = planMd(planDeps, msg(text, over))
    if (plan.kind === 'run' || plan.kind === 'usage') await runMd(deps, plan)
    return plan.kind
  }
  const posts = () => calls.filter(c => c.what === 'post' || c.what === 'file')
  return { deps, planDeps, send, calls, logs, dirs, posts }
}

test('md: a short page from Monty posts as plain text on the answerer alone, as a reply to his command, after a 👀', async () => {
  expect(MD_BIN.endsWith('/.local/bin/extract-page-text-as-markdown')).toBe(true)
  const kinds: Record<string, string> = {}
  const rigs = FLEET.map(agent => ({ agent, r: rig(agent) }))
  for (const { agent, r } of rigs) kinds[agent] = await r.send(`/md ${URL_}`)
  expect(kinds).toEqual({ Vera: 'run', Grady: 'ignore', Werner: 'ignore', Taiichi: 'ignore', Brody: 'ignore', Maya: 'ignore', Page: 'ignore' })
  // Grady's bridge, and every other, runs nothing and posts nothing.
  for (const { agent, r } of rigs) if (agent !== 'Vera') expect(r.calls).toEqual([])
  const v = rigs[0].r
  expect(v.calls.map(c => c.what)).toEqual(['react', 'run', 'post'])
  expect(v.calls[0]).toEqual({ what: 'react', chat_id: GROUP, message_id: CMD_ID })
  const out = join(v.dirs[0], 'page.md')
  expect(v.calls[1]).toEqual({ what: 'run', argv: [MD_BIN, '-o', out, URL_], timeoutMs: MD_TIMEOUT_MS })
  expect(v.calls[2]).toEqual({ what: 'post', chat_id: GROUP, text: '# A Story\n\nexample.com\nhttps://example.com/a/story?x=1\n\nThe body.', thread_id: THREAD, reply_to: CMD_ID })
  // The temp file is gone, and one log line names the host, never the url.
  expect(existsSync(v.dirs[0])).toBe(false)
  expect(v.logs.length).toBe(1)
  const { ts, elapsed_ms, ...line } = v.logs[0]
  expect(typeof ts).toBe('string')
  expect(typeof elapsed_ms).toBe('number')
  expect(line).toEqual({ host: 'example.com', rc: 0, chars: 65, posted: 'text', sent: true })
  // Telegram's own form, any case.
  expect(parseMdCommand(`/MD@MK_VeraBot ${URL_}`)).toEqual({ url: URL_ })
  expect(MD_TIMEOUT_MS).toBe(60000)
})

test('md: a 6000-character page goes as a .md document named from its title, with the title and the character count as its caption', async () => {
  const page = ('# A Long Read: Part 1 (Café)\n\n' + 'word '.repeat(2000)).slice(0, 6000)
  const v = rig('Vera', { rc: 0, page })
  expect(await v.send(`/md ${URL_}`)).toBe('run')
  expect(v.calls.map(c => c.what)).toEqual(['react', 'run', 'file'])
  const body = page.replace(/\s+$/, '')
  expect(v.calls[2]).toEqual({ what: 'file', chat_id: GROUP, body: page, filename: 'a-long-read-part-1-cafe.md', caption: `A Long Read: Part 1 (Café) · ${body.length.toLocaleString('en-US')} characters`, thread_id: THREAD, reply_to: CMD_ID })
  expect(v.posts().filter(p => p.what === 'post')).toEqual([])
  // Removed after the send.
  expect(existsSync(v.dirs[0])).toBe(false)
  expect(v.logs[0]).toMatchObject({ posted: 'file', chars: body.length })
  // The bound is the text itself: 4000 characters is a message, 4001 a file.
  expect(MD_TEXT_MAX).toBe(4000)
  const at = rig('Vera', { rc: 0, page: 'x'.repeat(4000) })
  await at.send(`/md ${URL_}`)
  expect(at.posts().map(p => p.what)).toEqual(['post'])
  const over = rig('Vera', { rc: 0, page: 'x'.repeat(4001) })
  await over.send(`/md ${URL_}`)
  expect(over.posts().map(p => [p.what, p.filename])).toEqual([['file', 'example-com.md']])
  // Names and captions.
  expect(mdTitle('no heading', 'https://news.example.org/x')).toBe('news.example.org')
  expect(mdFilename('!!!')).toBe('page.md')
  expect(mdFilename('x'.repeat(200)).length).toBe(83)
  expect(mdCaption('t'.repeat(2000), 6000).length).toBeLessThanOrEqual(1024)
})

test('md: a page the script cannot read posts one line with its first stderr line, and exit 2 says so', async () => {
  const f = rig('Vera', { rc: 1, stderr: '\nError: Failed to fetch https://example.com: 403 Forbidden\n    at parse (/opt/homebrew/lib/defuddle/cli.js:10:3)\n' })
  await f.send(`/md ${URL_}`)
  expect(f.posts()).toEqual([{ what: 'post', chat_id: GROUP, text: 'Could not read that page: Error: Failed to fetch https://example.com: 403 Forbidden', thread_id: THREAD, reply_to: CMD_ID }])
  expect(f.logs[0]).toMatchObject({ rc: 1, chars: 0, posted: 'line' })
  expect(existsSync(f.dirs[0])).toBe(false)
  const u = rig('Vera', { rc: 2, stderr: 'usage: extract-page-text-as-markdown [--keep-links] [--keep-images] [-o FILE] <url>\n' })
  await u.send(`/md ${URL_}`)
  expect(u.posts().map(p => p.text)).toEqual(['Could not read that page: the extractor refused the link (usage error).'])
  // Exit 0 with nothing written is no page either.
  const e = rig('Vera', { rc: 0 })
  await e.send(`/md ${URL_}`)
  expect(e.posts().map(p => p.text)).toEqual(['Could not read that page: no text came back.'])
  expect(mdFailure(124, '', MD_TIMEOUT_MS)).toBe('Could not read that page: no answer in 60 seconds.')
})

test('md: a hung script is killed at the bound, its children with it, and posts the timeout line', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'md-hang-'))
  const pidFile = join(dir, 'child.pid')
  const bin = join(dir, 'extract-page-text-as-markdown')
  // A stand-in for the script and the defuddle it runs: a child that would outlive it.
  writeFileSync(bin, `#!/bin/sh\nsleep 30 &\necho $! > '${pidFile}'\nwait\n`)
  chmodSync(bin, 0o755)
  const v = rig('Vera', undefined, spawnGroupOutput)
  v.deps.bin = bin
  v.deps.timeoutMs = 2000
  const t0 = Date.now()
  expect(await v.send(`/md ${URL_}`)).toBe('run')
  expect(Date.now() - t0).toBeLessThan(5000)
  expect(v.posts()).toEqual([{ what: 'post', chat_id: GROUP, text: 'Could not read that page: no answer in 2 seconds.', thread_id: THREAD, reply_to: CMD_ID }])
  expect(v.logs[0]).toMatchObject({ rc: 124, posted: 'line' })
  const child = Number(readFileSync(pidFile, 'utf8').trim())
  let alive = true
  for (let i = 0; i < 20 && alive; i++) {
    try { process.kill(child, 0); await Bun.sleep(50) } catch { alive = false }
  }
  if (alive) { try { process.kill(child, 'SIGKILL') } catch {} }
  expect(alive).toBe(false)
}, 15000)

test('md: /md with no link, a file: link, or anything but one web link posts the usage line and runs nothing', async () => {
  for (const text of ['/md', '/md   ', '/md file:///etc/hosts', '/md https://a.example https://b.example', '/md ftp://example.com/x', '/md example.com', '/md javascript:alert(1)', '/md https://']) {
    const kinds: Record<string, string> = {}
    const rigs = FLEET.map(agent => ({ agent, r: rig(agent) }))
    for (const { agent, r } of rigs) kinds[agent] = await r.send(text)
    expect(kinds).toEqual({ Vera: 'usage', Grady: 'ignore', Werner: 'ignore', Taiichi: 'ignore', Brody: 'ignore', Maya: 'ignore', Page: 'ignore' })
    expect(rigs.flatMap(x => x.r.calls)).toEqual([{ what: 'post', chat_id: GROUP, text: MD_USAGE, thread_id: THREAD, reply_to: CMD_ID }])
  }
  expect(MD_USAGE).toBe('Send /md followed by one web link.')
  expect(parseMdCommand('/md http://example.com')).toEqual({ url: 'http://example.com' })
})

test('md: the same command from a bot or another user runs nothing on any bridge, and it is no command mid-sentence or in a DM', async () => {
  for (const from of [{ id: 222 }, { id: MONTY, is_bot: true }, undefined]) {
    for (const agent of FLEET) {
      const r = rig(agent)
      expect(await r.send(`/md ${URL_}`, { from })).toBe('ignore')
      expect(await r.send('/md file:///etc/hosts', { from })).toBe('ignore')
      expect(r.calls).toEqual([])
      expect(r.logs).toEqual([])
    }
  }
  const v = rig('Vera')
  expect(await v.send(`see /md ${URL_}`)).toBe('none')
  expect(await v.send(`/mdx ${URL_}`)).toBe('none')
  expect(await v.send(`/md ${URL_}`, { chat_id: DM, chat_type: 'private' })).toBe('none')
  expect(v.calls).toEqual([])
})

test('md: a post Telegram refuses is said in the log line, and the log is one JSON line per command beside the other bridge logs', async () => {
  const v = rig('Vera')
  v.deps.post = async () => { throw new Error('Bad Request: message thread not found') }
  v.deps.react = async () => { throw new Error('Bad Request: reactions are off') }
  expect(await v.send(`/md ${URL_}`)).toBe('run')
  expect(v.logs[0]).toMatchObject({ posted: 'text', sent: false })
  expect(MD_LOG.endsWith('/.claude/logs/bridge-md.jsonl') || !!process.env.TELEGRAM_MD_LOG).toBe(true)
  const file = join(mkdtempSync(join(tmpdir(), 'md-log-')), 'logs', 'bridge-md.jsonl')
  appendMdLog({ host: 'a.example', rc: 0 }, file)
  appendMdLog({ host: 'b.example', rc: 1 }, file)
  expect(readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l).host)).toEqual(['a.example', 'b.example'])
})

test('md: the server plans it before the gate, drops it, and posts plain text with previews off', () => {
  const src = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  const start = src.indexOf('async function handleInbound(')
  const body = src.slice(start, src.indexOf('\n}\n', start))
  const plan = body.indexOf('planMd(mdPlanDeps, { ...commandMessage, message_id: ctx.message?.message_id })')
  expect(plan).toBeGreaterThan(-1)
  expect(plan).toBeLessThan(body.indexOf('gate(ctx)'))
  const block = body.slice(plan, body.indexOf('gate(ctx)'))
  expect(block).toContain("if (md.kind !== 'none') {\n    teeInbound(teeArgs, () => ({ action: 'drop' }))")
  expect(block).toContain("if (md.kind === 'run' || md.kind === 'usage') void runMd(mdDeps, md)\n    return\n  }")
  const deps = src.slice(src.indexOf('const mdDeps: MdDeps = {'), src.indexOf("// The huddle's posts (huddle.ts)."))
  expect(deps).toContain('  run: spawnGroupOutput,\n')
  expect(deps).toContain('link_preview_options: { is_disabled: true },')
  expect(deps).not.toContain('parse_mode')
  expect(deps).toContain("[{ type: 'emoji', emoji: '👀' }]")
  expect(deps).toContain('new InputFile(path, filename)')
  // The agents are told it is the bridge's, not theirs.
  expect(src).toContain('/md <url> is served by the bridge itself')
})
