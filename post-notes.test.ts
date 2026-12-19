/**
 * The bridge tells an agent where it is posting (post-notes.ts, and notesFor
 * in outbound.ts).
 *
 * Brief: agents/Grady/design/BRIEF-the-bridge-tells-an-agent-where-it-is-posting-2026-12-19,
 * parts B, C and D. Nothing here calls Telegram: the unit tests hand the send
 * path a stub API, and the end-to-end tests run the real server.ts against a
 * stub Bot API, with a stub in place of tail-fleet-posts.
 */

import { test, expect, afterAll, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { runReply, notesFor, NOTES_TIMEOUT_MS, type ReplyDeps } from './outbound.ts'
import { replyNotes, hearsUntagged, UNHEARD_NOTE, type NoteDeps, type NotePost } from './post-notes.ts'
import { ACCESS_TIMEOUT_MS } from './responder.ts'
import type { GroupPolicy } from './group-gate.ts'

setDefaultTimeout(60_000)

const GROUP = '-1004286764447'
const DM = '8123456789'
const MONTY = '111'
const ME = 'Grady'

/** This bot's access: present (it hears every post) in the threads named, absent everywhere else. */
const groupsOpenIn = (...threads: string[]): Record<string, GroupPolicy> => ({
  [GROUP]: { requireMention: true, allowFrom: [], threads: Object.fromEntries(threads.map(t => [t, { requireMention: false }])) },
})

function noteDeps(over: Partial<NoteDeps> = {}): NoteDeps {
  return {
    access: () => ({ allowFrom: [MONTY], groups: groupsOpenIn('40') }),
    isForum: () => true,
    ...over,
  }
}

const post = (thread_id: number | undefined, text = 'Done.', chat_id = GROUP): NotePost => ({ chat_id, thread_id, text })

/** runReply over a stub API, with the notes wired as server.ts wires them. */
function replyWith(notes: ReplyDeps['notes']) {
  let next = 500
  const sent: Array<{ chat_id: string; text: string }> = []
  const deps: ReplyDeps = {
    api: {
      async sendMessage(chat_id: string, text: string) { sent.push({ chat_id, text }); return { message_id: next++, text } },
      async sendPhoto() { return { message_id: next++ } },
      async sendDocument() { return { message_id: next++ } },
    },
    loadAccess: () => ({ textChunkLimit: 10 }), assertAllowedChat: () => {}, assertSendable: () => {}, stopTyping: () => {},
    notes,
  }
  return {
    sent,
    reply: async (args: Record<string, unknown>) => (await runReply(deps, { chat_id: GROUP, text: 'Done.', ...args })).content[0].text,
  }
}

/** Collects what a block writes to stderr. */
async function stderrOf(run: () => Promise<unknown>): Promise<string> {
  const real = process.stderr.write
  let out = ''
  process.stderr.write = ((s: string | Uint8Array) => { out += String(s); return true }) as typeof process.stderr.write
  try { await run() } finally { process.stderr.write = real }
  return out
}

// --- the notes ride the result and never the post -------------------------------------

test('notes: the sent line stays the first line exactly, a note is a line after it, and the post is what the agent wrote', async () => {
  const r = replyWith(() => ['first note', 'second note'])
  expect(await r.reply({ message_thread_id: 41 })).toBe('sent (id: 500)\nfirst note\nsecond note')
  expect(r.sent).toEqual([{ chat_id: GROUP, text: 'Done.' }])
  // A reply in parts keeps its own first line.
  expect(await r.reply({ text: 'aaaaaaaaaabbbbbbbbbbccccc' })).toBe('sent 3 parts (ids: 501, 502, 503)\nfirst note\nsecond note')
  // No notes, and no notes wired: the plain line, as before.
  expect(await replyWith(() => []).reply({})).toBe('sent (id: 500)')
  expect(await replyWith(undefined).reply({})).toBe('sent (id: 500)')
})

test('notes: the notes are asked only after the whole reply has gone out', async () => {
  const order: string[] = []
  const r = replyWith(() => { order.push(`asked after ${r.sent.length} sent`); return [] })
  await r.reply({ text: 'aaaaaaaaaabbbbbbbbbb' })
  expect(order).toEqual(['asked after 2 sent'])
})

test('notes: never on a private chat', async () => {
  let asked = 0
  const r = replyWith(() => { asked++; return ['a note'] })
  expect(await r.reply({ chat_id: DM })).toBe('sent (id: 500)')
  expect(asked).toBe(0)
  expect(await replyNotes(noteDeps({ access: () => ({ allowFrom: [MONTY], groups: {} }) }), post(undefined, 'Done.', DM))).toEqual([])
})

test('notes: a failure in the notes leaves the plain sent result, and one line on stderr', async () => {
  for (const failing of [
    () => { throw new Error('boom') },
    async () => { throw new Error('boom') },
    () => 'not a list' as unknown as string[],
  ]) {
    const r = replyWith(failing)
    let text = ''
    const err = await stderrOf(async () => { text = await r.reply({}) })
    expect(text).toBe('sent (id: 500)')
    expect(r.sent.length).toBe(1)
    if (failing.toString().includes('boom')) expect(err.trim().split('\n')).toEqual([expect.stringContaining('the notes for a reply failed (post unaffected): Error: boom')])
  }
})

test('notes: a reply never waits on its notes past the bound of the reads behind them', async () => {
  expect(NOTES_TIMEOUT_MS).toBe(ACCESS_TIMEOUT_MS)
  const started = Date.now()
  let got: string[] = ['unset']
  const err = await stderrOf(async () => { got = await notesFor(() => new Promise<string[]>(() => {}), post(41), 150) })
  expect(got).toEqual([])
  expect(Date.now() - started).toBeLessThan(1500)
  expect(err).toContain('were not ready in 150ms (post unaffected)')
})

// --- part B: you can't hear him here ---------------------------------------------------

test('unheard: a reply into a topic where this bot hears only tagged posts says so, word for word', async () => {
  expect(await replyNotes(noteDeps(), post(41))).toEqual([
    "You don't hear untagged posts in this topic. His typed answer reaches you only as a reply to this message or with your name in it. If you need an answer, say so in the post, or take it to a topic you hear.",
  ])
  const r = replyWith(p => replyNotes(noteDeps(), p))
  expect(await r.reply({ message_thread_id: 41 })).toBe(`sent (id: 500)\n${UNHEARD_NOTE}`)
})

test('unheard: a reply into a topic this bot hears every post in adds nothing', async () => {
  expect(await replyNotes(noteDeps(), post(40))).toEqual([])
  const r = replyWith(p => replyNotes(noteDeps(), p))
  expect(await r.reply({ message_thread_id: 40 })).toBe('sent (id: 500)')
})

test('unheard: presence is decided as the gate decides it: the General topic, a group that is no forum, and a group allowFrom', async () => {
  // A forum's General topic has no thread id, and is present only by its own "general" entry.
  expect(hearsUntagged(noteDeps(), post(undefined))).toBe(false)
  expect(hearsUntagged(noteDeps({ access: () => ({ allowFrom: [MONTY], groups: groupsOpenIn('general') }) }), post(undefined))).toBe(true)
  // In a forum the group's own setting opens no topic; in a group that is no forum it is the setting.
  const groupOpen = () => ({ allowFrom: [MONTY], groups: { [GROUP]: { requireMention: false, allowFrom: [] } } })
  expect(hearsUntagged(noteDeps({ access: groupOpen, isForum: () => true }), post(41))).toBe(false)
  expect(hearsUntagged(noteDeps({ access: groupOpen, isForum: () => false }), post(41))).toBe(true)
  // A group that lets only someone else in does not hear him, open thread or not.
  const others = () => ({ allowFrom: [MONTY], groups: { [GROUP]: { requireMention: true, allowFrom: ['999'], threads: { '40': { requireMention: false } } } } })
  expect(hearsUntagged(noteDeps({ access: others }), post(40))).toBe(false)
  // A chat this bot has no entry for hears nothing.
  expect(hearsUntagged(noteDeps(), post(40, 'Done.', '-100999'))).toBe(false)
})

test('unheard: an access reader that throws leaves the plain sent result', async () => {
  const r = replyWith(p => replyNotes(noteDeps({ access: () => { throw new Error('access.json unreadable') } }), p))
  let text = ''
  const err = await stderrOf(async () => { text = await r.reply({ message_thread_id: 41 }) })
  expect(text).toBe('sent (id: 500)')
  expect(err).toContain('access.json unreadable')
  const f = replyWith(p => replyNotes(noteDeps({ isForum: () => { throw new Error('no forum record') } }), p))
  expect(await stderrOf(async () => { text = await f.reply({ message_thread_id: 41 }) })).toContain('no forum record')
  expect(text).toBe('sent (id: 500)')
})

// --- end to end: the real server.ts against a stub Bot API ----------------------------

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const BOT = `MK_${ME}Bot`
const ROSTER = ['Vera', 'Werner', 'Maya', 'Taiichi', 'Grady', 'Brody', 'Page']
const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups) c() })

function startStub() {
  const calls: Array<{ method: string; body: Record<string, any> }> = []
  const queue: object[] = []
  let updateId = 1000
  let nextMessageId = 5000
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(new URL(req.url).pathname)
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
      if (!m || m[1] !== TOKEN) return reply(404, { ok: false, error_code: 404, description: 'Not Found' })
      let body: Record<string, any> = {}
      try { body = await req.json() as Record<string, any> } catch {}
      if (m[2] !== 'getUpdates') calls.push({ method: m[2], body })
      switch (m[2]) {
        case 'getMe':
          return reply(200, { ok: true, result: { id: 42, is_bot: true, first_name: ME, username: BOT, can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false } })
        case 'getUpdates': {
          if (queue.length === 0) await Bun.sleep(100)
          return reply(200, { ok: true, result: queue.splice(0).map(u => ({ update_id: updateId++, ...u })) })
        }
        case 'sendMessage':
          return reply(200, { ok: true, result: { message_id: nextMessageId++, date: 1, chat: { id: Number(body.chat_id), type: 'supergroup' }, text: body.text } })
      }
      return reply(200, { ok: true, result: true })
    },
  })
  cleanups.push(() => server.stop(true))
  return {
    url: `http://127.0.0.1:${server.port}`, calls,
    of: (method: string) => calls.filter(c => c.method === method),
    push: (u: object) => { queue.push(u) },
  }
}

async function until<T>(probe: () => T | undefined | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = probe()
    if (v) return v
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`)
    await Bun.sleep(25)
  }
}

/**
 * Grady's bridge. `groups` is its access; `owners` is the topic owners record
 * (thread -> agent); the stub tail-fleet-posts prints `posts`, one record a
 * line, or runs `tailScript` instead.
 */
async function startBridge(stub: ReturnType<typeof startStub>, o: { groups: Record<string, GroupPolicy>; owners?: Record<string, string>; ownersText?: string; posts?: object[]; tailScript?: string }) {
  const home = mkdtempSync(join(tmpdir(), 'notes-e2e-'))
  const state = join(home, `telegram-${ME.toLowerCase()}`)
  mkdirSync(state)
  mkdirSync(join(home, 'bin'))
  writeFileSync(join(state, 'access.json'), JSON.stringify({ dmPolicy: 'allowlist', allowFrom: [MONTY], pending: {}, groups: o.groups }))
  const checkout = join(home, 'agents-checkout')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  const ownersFile = join(checkout, 'owners.json')
  writeFileSync(ownersFile, o.ownersText ?? JSON.stringify({ chat_id: GROUP, topics: Object.fromEntries(Object.entries(o.owners ?? {}).map(([t, a]) => [t, { name: `topic ${t}`, owner: a }])) }))
  const postsFile = join(home, 'posts.jsonl')
  writeFileSync(postsFile, (o.posts ?? []).map(p => JSON.stringify(p)).join('\n') + '\n')
  const script = (name: string, body: string) => { const p = join(home, 'bin', name); writeFileSync(p, `#!/bin/sh\n${body}\n`); chmodSync(p, 0o755); return p }
  const tail = script('tail-fleet-posts', o.tailScript ?? `echo "$*" >> "${home}/tail.calls"\ncat "${postsFile}"`)
  const p = Bun.spawn(['bun', join(import.meta.dir, 'server.ts')], {
    env: {
      PATH: `${join(home, 'bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      HOME: home,
      AGENT_CLASS: ME,
      TELEGRAM_STATE_DIR: state,
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_CHANNEL_ROLE: 'poll',
      TELEGRAM_API_ROOT: stub.url,
      TELEGRAM_TEE_DIR: join(home, 'tee'),
      TAIL_FLEET_POSTS_BIN: tail,
      PAGE_TOPICS_FILE: join(home, 'no-topics.json'),
      FLEET_HANDOFF_AGENTS: ROSTER.join(' '),
      RESPONDER_VERA_ACCESS: join(home, 'no-vera-access.json'),
      RESPONDER_OWNERS_FILE: ownersFile,
      RESPONDER_OWNERS_CHECKOUT: checkout,
      TELEGRAM_RESPONDER_LOG: join(home, 'bridge-responder.jsonl'),
    },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })
  cleanups.push(() => p.kill('SIGKILL'))
  let out = ''
  let err = ''
  const pump = async (stream: ReadableStream<Uint8Array>, add: (s: string) => void) => {
    const dec = new TextDecoder()
    for await (const chunk of stream) add(dec.decode(chunk, { stream: true }))
  }
  void pump(p.stdout, s => { out += s })
  void pump(p.stderr, s => { err += s })
  const lines = () => out.split('\n').filter(Boolean).map(l => JSON.parse(l))
  const send = (msg: object) => { p.stdin.write(JSON.stringify(msg) + '\n'); p.stdin.flush() }
  let id = 1
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'notes-test', version: '0' } } })
  await until(() => lines().find(m => m.id === 1))
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  await until(() => err.includes(`polling as @${BOT}`))
  return {
    home,
    stderr: () => err,
    events: () => lines().filter(m => m.method === 'notifications/claude/channel').map(m => m.params),
    reply: async (args: Record<string, unknown>) => {
      const mine = ++id
      send({ jsonrpc: '2.0', id: mine, method: 'tools/call', params: { name: 'reply', arguments: { chat_id: GROUP, text: 'Done.', ...args } } })
      return ((await until(() => lines().find(m => m.id === mine))).result as { content: Array<{ text: string }> }).content[0].text
    },
    kill: () => p.kill('SIGKILL'),
  }
}

const from = { id: Number(MONTY), is_bot: false, first_name: 'Monty', username: 'monty' }
const forum = { id: Number(GROUP), type: 'supergroup', title: 'Fleet', is_forum: true }

test('end to end, unheard: a reply into a topic this bot is absent from carries the note, one into a topic it is present in does not, and the post is unchanged', async () => {
  const stub = startStub()
  // The group setting is open: before the bridge knows the chat is a forum, that is what decides.
  const bridge = await startBridge(stub, { groups: { [GROUP]: { requireMention: false, allowFrom: [], threads: { '40': { requireMention: false } } } }, owners: { '40': ME, '41': ME } })
  expect(await bridge.reply({ message_thread_id: 41 })).toMatch(/^sent \(id: \d+\)$/)
  // A message from the chat says it is a forum, where only the thread entry is presence.
  stub.push({ message: { message_id: 6000, date: 1, chat: forum, from, message_thread_id: 40, is_topic_message: true, text: 'hello' } })
  await until(() => bridge.events().some(e => e.meta.message_id === '6000'))
  const absent = await bridge.reply({ message_thread_id: 41 })
  expect(absent).toMatch(/^sent \(id: \d+\)\n/)
  expect(absent.split('\n').slice(1)).toEqual([UNHEARD_NOTE])
  expect(await bridge.reply({ message_thread_id: 40 })).toMatch(/^sent \(id: \d+\)$/)
  // Nothing was added to any post.
  expect(stub.of('sendMessage').map(c => c.body.text)).toEqual(['Done.', 'Done.', 'Done.'])
  bridge.kill()
})
