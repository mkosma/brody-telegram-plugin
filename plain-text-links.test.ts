// The bridge refuses a markdown link sent as plain text (plain-text-links.ts).
// Brief: agents/Grady/design/BRIEF-bridge-refuses-a-markdown-link-sent-as-plain-text-2026-11-30.
// Drill: plain text with [a](https://x) refused and nothing sent; the same in
// markdownv2 sent; a link in a backtick span in plain text sent; a bare URL in
// plain text sent; edit_message refused the same way. Each test below has a
// revert in revert-proofs.py (ids PT*).
//
// Nothing here reaches Telegram or Monty. The unit tests call the rule; the
// end-to-end tests run the real server.ts as a subprocess under a temp HOME,
// with a local stub standing in for the Bot API.

import { test, expect, afterAll, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hasMarkdownLink, plainTextLinkProblem, PLAIN_TEXT_LINK_REFUSAL } from './plain-text-links.ts'
import { TAIL_FLEET_POSTS_BIN } from './peer-posts.ts'

setDefaultTimeout(30_000)

const GROUP = '-1004286764447'
const LINK = '[a](https://x)'

// --- the rule ------------------------------------------------------------------------

test('plain-text links: a markdown link in plain text is refused, with or without format "text"', () => {
  for (const text of [LINK, `92: fixed, see [1660 msg 4639](https://t.me/c/1/1660/4639)`, '[x](http://e.com', '[me](tg://user?id=1)', '[](HTTPS://X)']) {
    expect(plainTextLinkProblem('reply', { text })).toBe(PLAIN_TEXT_LINK_REFUSAL)
    expect(plainTextLinkProblem('reply', { text, format: 'text' })).toBe(PLAIN_TEXT_LINK_REFUSAL)
    expect(plainTextLinkProblem('edit_message', { text })).toBe(PLAIN_TEXT_LINK_REFUSAL)
  }
})

test('plain-text links: markdownv2 is not checked by this rule', () => {
  expect(plainTextLinkProblem('reply', { text: LINK, format: 'markdownv2' })).toBeUndefined()
  expect(plainTextLinkProblem('edit_message', { text: LINK, format: 'markdownv2' })).toBeUndefined()
})

test('plain-text links: a link in a code span or block, a bare URL, and brackets that are not a link all go out', () => {
  for (const text of [
    `run \`echo ${LINK}\` to see it`,
    '```\n' + LINK + '\n```',
    'see https://example.com/page',
    '[draft] (https://example.com) is up',
    '[a](ftp://x) and [b](/relative)',
    'checked [3 of 4] hosts',
  ]) {
    expect(hasMarkdownLink(text)).toBe(false)
    expect(plainTextLinkProblem('reply', { text })).toBeUndefined()
  }
  // An unclosed backtick is not a span: the link after it is still read.
  expect(hasMarkdownLink('a stray ` then ' + LINK)).toBe(true)
  // Code before the link does not hide it.
  expect(hasMarkdownLink('`ls` then ' + LINK)).toBe(true)
})

test('plain-text links: tools other than reply and edit_message are not read', () => {
  expect(plainTextLinkProblem('react', { text: LINK })).toBeUndefined()
  expect(plainTextLinkProblem('pin_message', { text: LINK })).toBeUndefined()
})

// --- end to end: the real server.ts against a stub Bot API ----------------------------

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const BOT = 'MK_TestyBot'
const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups) c() })

function startStub() {
  const calls: Array<{ method: string; body: Record<string, any> }> = []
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
          return reply(200, { ok: true, result: { id: 42, is_bot: true, first_name: 'Testy', username: BOT, can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false } })
        case 'getUpdates':
          await Bun.sleep(150)
          return reply(200, { ok: true, result: [] })
        case 'sendMessage':
          return reply(200, { ok: true, result: { message_id: nextMessageId++, date: 1, chat: { id: Number(body.chat_id), type: 'supergroup' }, text: body.text } })
      }
      return reply(200, { ok: true, result: true })
    },
  })
  cleanups.push(() => server.stop(true))
  return { url: `http://127.0.0.1:${server.port}`, of: (method: string) => calls.filter(c => c.method === method) }
}

async function until<T>(probe: () => T | undefined | false, ms = 10_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = probe()
    if (v) return v
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`)
    await Bun.sleep(25)
  }
}

async function startBridge(stub: ReturnType<typeof startStub>) {
  const home = mkdtempSync(join(tmpdir(), 'plain-links-e2e-'))
  const state = join(home, 'state')
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, 'access.json'), JSON.stringify({
    dmPolicy: 'allowlist', allowFrom: ['111'], pending: {},
    groups: { [GROUP]: { requireMention: true, allowFrom: [], threads: { '40': { requireMention: false } } } },
  }))
  const p = Bun.spawn(['bun', join(import.meta.dir, 'server.ts')], {
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      MAXI: join(home, 'maxi-home'),
      TELEGRAM_STATE_DIR: state,
      TELEGRAM_BOT_TOKEN: TOKEN,
      // These tests assert the poller. Run by an agent, the nearest `claude` above
      // has no channel, and the server would serve tools only (channel-role.ts).
      TELEGRAM_CHANNEL_ROLE: 'poll',
      TELEGRAM_API_ROOT: stub.url,
      TELEGRAM_TEE_DIR: join(home, 'tee'),
      TAIL_FLEET_POSTS_BIN,
      TAIL_FLEET_POSTS_HOST: 'maxi',
      TAIL_FLEET_POSTS_DIR: join(home, 'tee'),
      TAIL_FLEET_POSTS_READ_MINI: `${TAIL_FLEET_POSTS_BIN} --dump ${join(home, 'tee')}`,
      PAGE_TOPICS_FILE: join(home, 'no-topics.json'),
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
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'plain-links-test', version: '0' } } })
  await until(() => lines().find(m => m.id === 1), 20_000)
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  await until(() => err.includes(`polling as @${BOT}`), 20_000)
  const rpc = async (method: string, params: object) => {
    const mine = ++id
    send({ jsonrpc: '2.0', id: mine, method, params })
    return (await until(() => lines().find(m => m.id === mine))).result
  }
  return {
    tools: async () => (await rpc('tools/list', {})).tools as Array<{ name: string; inputSchema: { properties: Record<string, { description?: string }> } }>,
    call: async (name: string, args: object) => await rpc('tools/call', { name, arguments: args }) as { content: Array<{ text: string }>; isError?: boolean },
    kill: () => p.kill('SIGKILL'),
  }
}

test('end to end, plain-text links: reply refuses [a](https://x) in plain text and sends nothing; markdownv2, a code span and a bare URL are sent', async () => {
  const stub = startStub()
  const bridge = await startBridge(stub)
  for (const extra of [{}, { format: 'text' }]) {
    const refused = await bridge.call('reply', { chat_id: GROUP, message_thread_id: 40, text: `see ${LINK}`, ...extra })
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toBe(`reply failed: ${PLAIN_TEXT_LINK_REFUSAL}`)
  }
  expect(stub.of('sendMessage')).toEqual([])

  const v2 = await bridge.call('reply', { chat_id: GROUP, message_thread_id: 40, text: `see ${LINK}`, format: 'markdownv2' })
  expect(v2.isError).toBeFalsy()
  expect(stub.of('sendMessage').map(c => c.body.text)).toEqual([`see ${LINK}`])
  expect(stub.of('sendMessage')[0].body.parse_mode).toBe('MarkdownV2')

  const span = await bridge.call('reply', { chat_id: GROUP, message_thread_id: 40, text: `the syntax is \`${LINK}\`` })
  expect(span.isError).toBeFalsy()
  const bare = await bridge.call('reply', { chat_id: GROUP, message_thread_id: 40, text: 'see https://x' })
  expect(bare.isError).toBeFalsy()
  expect(stub.of('sendMessage').length).toBe(3)
  bridge.kill()
})

test('end to end, plain-text links: edit_message refuses [a](https://x) in plain text and edits nothing; markdownv2 is edited', async () => {
  const stub = startStub()
  const bridge = await startBridge(stub)
  const refused = await bridge.call('edit_message', { chat_id: GROUP, message_id: '5000', text: `fixed: ${LINK}` })
  expect(refused.isError).toBe(true)
  expect(refused.content[0].text).toBe(`edit_message failed: ${PLAIN_TEXT_LINK_REFUSAL}`)
  expect(stub.of('editMessageText')).toEqual([])
  const v2 = await bridge.call('edit_message', { chat_id: GROUP, message_id: '5000', text: `fixed: ${LINK}`, format: 'markdownv2' })
  expect(v2.isError).toBeFalsy()
  expect(stub.of('editMessageText').length).toBe(1)
  bridge.kill()
})

test('end to end, plain-text links: the format of reply and edit_message says a link in plain text is refused', async () => {
  const stub = startStub()
  const bridge = await startBridge(stub)
  const tools = await bridge.tools()
  for (const name of ['reply', 'edit_message']) {
    const format = tools.find(t => t.name === name)!.inputSchema.properties.format.description ?? ''
    expect(format).toContain('A link in a plain-text message is refused; use markdownv2.')
  }
  bridge.kill()
})
