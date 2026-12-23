/**
 * An edit keeps its buttons (keyboard-now.ts, and runEditMessage in outbound.ts).
 *
 * Brief: agents/Grady/design/BRIEF-the-bridge-tells-an-agent-where-it-is-posting-2026-12-19,
 * part A. Nothing here calls Telegram: the unit tests hand the send path a stub
 * API, and the end-to-end test runs the real server.ts against a stub Bot API.
 */

import { test, expect, afterAll, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { runReply, runEditMessage, buttonsRemovedNote, type EditDeps } from './outbound.ts'
import { makeTee, outEntry, type Tee } from './post-log.ts'
import { keyboardNow, SentKeyboards, MessageTurns, NO_ENTRY, LOG_UNREADABLE, LINE_UNREADABLE, NO_KEYBOARD_FIELD, COPY_NOT_KEPT } from './keyboard-now.ts'
import { chosenKeyboard, FROZEN_DATA } from './button-state.ts'
import { TAIL_FLEET_POSTS_BIN } from './peer-posts.ts'

setDefaultTimeout(60_000)

const GROUP = '-1004286764447'
const MONTY = '111'
const BOT = 'MK_TestyBot'
const KB = [[{ text: 'Yes', callback_data: 'x:yes', style: 'success' }, { text: 'No', callback_data: 'x:no', style: 'danger' }]]
const FROZEN = [[{ text: '✓ Yes', callback_data: FROZEN_DATA, style: 'success' }]]

/** A bridge's send path over a temp post log: reply, edit, and the tap's freeze as server.ts logs it. */
function rig(opts: { wireKeyboard?: boolean } = {}) {
  const dir = join(mkdtempSync(join(tmpdir(), 'kbnow-')), 'telegram-tee')
  const sent = new SentKeyboards()
  const tee: Tee = sent.wrap(makeTee({ dir, bot: () => BOT }))
  let next = 500
  const edits: Array<{ message_id: number; text: string; other?: Record<string, unknown> }> = []
  const kdeps = { dir, bot: () => BOT, sent }
  const editDeps: EditDeps = {
    api: { async editMessageText(_c, message_id, text, other) { edits.push({ message_id, text, other }); return { message_id, text } } },
    assertAllowedChat: () => {},
    tee,
    ...(opts.wireKeyboard === false ? {} : { keyboard: (c: string, m: number) => keyboardNow(kdeps, c, m) }),
  }
  const replyDeps = {
    api: {
      async sendMessage(_c: string, text: string) { return { message_id: next++, text } },
      async sendPhoto() { return { message_id: next++ } },
      async sendDocument() { return { message_id: next++ } },
    },
    loadAccess: () => ({}), assertAllowedChat: () => {}, assertSendable: () => {}, stopTyping: () => {}, tee,
  }
  return {
    dir, sent, tee, edits, kdeps, editDeps,
    file: join(dir, `${BOT}.jsonl`),
    reply: async (reply_markup?: object) => {
      const r = await runReply(replyDeps, { chat_id: GROUP, text: 'Pick one', message_thread_id: 40, ...(reply_markup ? { reply_markup } : {}) })
      return Number(/id: (\d+)/.exec(r.content[0].text)![1])
    },
    edit: async (message_id: number, extra: Record<string, unknown> = {}) =>
      (await runEditMessage(editDeps, { chat_id: GROUP, message_id: String(message_id), text: 'Pick one, please', ...extra })).content[0].text,
    /** What server.ts logs after his tap froze the keyboard (logGroupEdit). */
    freeze: (message_id: number, keyboard: object[][]) => tee(outEntry({ chat_id: GROUP, thread_id: 40, message_id, text: 'Pick one', edit: true, reply_markup: { inline_keyboard: keyboard } })),
  }
}

test('edit keeps buttons: an edit of a post with buttons sends its keyboard back, and logs it', async () => {
  const r = rig()
  const id = await r.reply({ inline_keyboard: KB })
  expect(await r.edit(id)).toBe(`edited (id: ${id})`)
  expect(r.edits[0].other).toEqual({ reply_markup: { inline_keyboard: KB } })
  // The edit's own line holds the keyboard, so the next edit keeps it too.
  expect(keyboardNow(r.kdeps, GROUP, id)).toEqual({ known: true, markup: { inline_keyboard: KB } })
  await r.edit(id)
  expect(r.edits[1].other).toEqual({ reply_markup: { inline_keyboard: KB } })
})

test('edit keeps buttons: an edit after his tap sends the frozen keyboard, never the live one', async () => {
  const r = rig()
  const id = await r.reply({ inline_keyboard: KB })
  const frozen = chosenKeyboard({ inline_keyboard: KB }, 'x:yes', false)!
  expect(frozen.inline_keyboard).toEqual(FROZEN)
  r.freeze(id, frozen.inline_keyboard)
  expect(await r.edit(id)).toBe(`edited (id: ${id})`)
  expect(r.edits[0].other).toEqual({ reply_markup: { inline_keyboard: FROZEN } })
  expect(JSON.stringify(r.edits[0].other)).not.toContain('x:no')
})

test('edit keeps buttons: an edit of an unknown message edits as before and says its buttons were removed', async () => {
  const r = rig()
  await r.reply({ inline_keyboard: KB })
  expect(await r.edit(77)).toBe('edited (id: 77)\nits buttons, if it had any, were removed: the post log has no entry for this message')
  expect(r.edits[0].other).toBeUndefined()
  // What Telegram was left with is what the log now says: no keyboard.
  expect(keyboardNow(r.kdeps, GROUP, 77)).toEqual({ known: true, markup: { inline_keyboard: [] } })
})

test('edit keeps buttons: a post with no buttons is edited with none and no note', async () => {
  const r = rig()
  const id = await r.reply()
  expect(await r.edit(id)).toBe(`edited (id: ${id})`)
  expect(r.edits[0].other).toBeUndefined()
})

test('edit keeps buttons: a reply_markup given with the edit replaces the keyboard, and an empty one removes it on purpose', async () => {
  const r = rig()
  const id = await r.reply({ inline_keyboard: KB })
  const next = [[{ text: 'Later', callback_data: 'x:later', style: 'primary' }]]
  expect(await r.edit(id, { reply_markup: { inline_keyboard: next } })).toBe(`edited (id: ${id})`)
  expect(r.edits[0].other).toEqual({ reply_markup: { inline_keyboard: next } })
  expect(await r.edit(id, { reply_markup: { inline_keyboard: [] } })).toBe(`edited (id: ${id})`)
  expect(r.edits[1].other).toEqual({ reply_markup: { inline_keyboard: [] } })
  // Removed on purpose is known: the edit after it sends none and says nothing.
  expect(await r.edit(id)).toBe(`edited (id: ${id})`)
  expect(r.edits[2].other).toBeUndefined()
})

test('edit keeps buttons: a copy button given with the edit is checked as reply checks it, and nothing is sent', async () => {
  const r = rig()
  const id = await r.reply({ inline_keyboard: KB })
  await expect(r.edit(id, { reply_markup: { inline_keyboard: [[{ text: 'Copy', copy_text: { text: 'a\nb' } }]] } })).rejects.toThrow('copy button "Copy" refused: it is more than one line')
  expect(r.edits).toEqual([])
})

test('edit keeps buttons: a copy button is put back from this process\'s memory, and its text never reaches the log', async () => {
  const r = rig()
  const COPY = 'bin/run-the-thing --flag-value-xyz'
  const kb = [[{ text: 'Copy it', copy_text: { text: COPY } }, { text: 'Done', callback_data: 'x:done' }]]
  const id = await r.reply({ inline_keyboard: kb })
  expect(await r.edit(id)).toBe(`edited (id: ${id})`)
  expect(r.edits[0].other).toEqual({ reply_markup: { inline_keyboard: kb } })
  expect(readFileSync(r.file, 'utf8')).not.toContain(COPY)
  // After a restart the memory is empty: the bridge cannot tell, sends none, and says so.
  const restarted = { ...r.kdeps, sent: new SentKeyboards() }
  expect(keyboardNow(restarted, GROUP, id)).toEqual({ known: false, why: COPY_NOT_KEPT })
  // Memory that no longer matches the log's newest line is not used: the log decides which keyboard it is.
  appendFileSync(r.file, JSON.stringify({ dir: 'out', chat_id: GROUP, message_id: id, edit: true, keyboard: [[{ text: 'Copy other', copy: true }]] }) + '\n')
  expect(keyboardNow(r.kdeps, GROUP, id)).toEqual({ known: false, why: COPY_NOT_KEPT })
})

test('edit keeps buttons: the bridge never guesses a keyboard', async () => {
  const r = rig()
  const id = await r.reply({ inline_keyboard: KB })
  // A line written by another program, with spaces as Python writes them, is read; the newest line wins.
  appendFileSync(r.file, `{"dir": "out", "chat_id": "${GROUP}", "message_id": ${id}, "edit": true, "keyboard": []}\n`)
  expect(keyboardNow(r.kdeps, GROUP, id)).toEqual({ known: true, markup: { inline_keyboard: [] } })
  // A newest line that names the message and does not parse: unknown, not the older keyboard.
  appendFileSync(r.file, `{"dir":"out","chat_id":"${GROUP}","message_id":${id},"keyboa\n`)
  expect(keyboardNow(r.kdeps, GROUP, id)).toEqual({ known: false, why: LINE_UNREADABLE })
  expect(await r.edit(id)).toBe(`edited (id: ${id})\n${buttonsRemovedNote(LINE_UNREADABLE)}`)
  // A line from before the log kept keyboards.
  appendFileSync(r.file, JSON.stringify({ dir: 'out', chat_id: GROUP, message_id: 9001, text: 'old' }) + '\n')
  expect(keyboardNow(r.kdeps, GROUP, 9001)).toEqual({ known: false, why: NO_KEYBOARD_FIELD })
  // 900 is not 9001, another chat's 9001 is not this one, and his own post or a tap is not an out line.
  expect(keyboardNow(r.kdeps, GROUP, 900)).toEqual({ known: false, why: NO_ENTRY })
  expect(keyboardNow(r.kdeps, '-100999', 9001)).toEqual({ known: false, why: NO_ENTRY })
  appendFileSync(r.file, JSON.stringify({ dir: 'in', chat_id: GROUP, message_id: 9100, text: 'his', keyboard: KB }) + '\n')
  expect(keyboardNow(r.kdeps, GROUP, 9100)).toEqual({ known: false, why: NO_ENTRY })
  // A log that cannot be read, and a bot that does not know its name yet.
  expect(keyboardNow({ ...r.kdeps, read: () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) } }, GROUP, id)).toEqual({ known: false, why: LOG_UNREADABLE })
  expect(keyboardNow({ ...r.kdeps, bot: () => '' }, GROUP, id)).toEqual({ known: false, why: LOG_UNREADABLE })
  // No log at all is no entry.
  expect(keyboardNow({ dir: join(r.dir, 'absent'), bot: () => BOT }, GROUP, id)).toEqual({ known: false, why: NO_ENTRY })
})

test('edit keeps buttons: the rotated log is read when the current one has no line for the message', async () => {
  const r = rig()
  const id = await r.reply({ inline_keyboard: KB })
  writeFileSync(`${r.file}.1`, readFileSync(r.file, 'utf8'))
  writeFileSync(r.file, '')
  expect(keyboardNow(r.kdeps, GROUP, id)).toEqual({ known: true, markup: { inline_keyboard: KB } })
  // And a newer line in the current file wins over the rotated one.
  r.freeze(id, FROZEN)
  expect(keyboardNow(r.kdeps, GROUP, id)).toEqual({ known: true, markup: { inline_keyboard: FROZEN } })
})

test('edit keeps buttons: a keyboard reader that throws still edits, with no keyboard, and says so', async () => {
  const r = rig()
  r.editDeps.keyboard = () => { throw new Error('boom') }
  expect(await r.edit(42)).toBe('edited (id: 42)\nits buttons, if it had any, were removed: the post log could not be read (boom)')
  expect(r.edits.length).toBe(1)
})

test('edit keeps buttons: a caller that wires no keyboard reader edits exactly as before', async () => {
  const r = rig({ wireKeyboard: false })
  const id = await r.reply({ inline_keyboard: KB })
  expect(await r.edit(id)).toBe(`edited (id: ${id})`)
  expect(r.edits[0].other).toBeUndefined()
})

test('message turns: changes to one message run one at a time in order, another message does not wait, and a failure or a hung change does not stop the next', async () => {
  const turns = new MessageTurns(50)
  const order: string[] = []
  let release!: () => void
  const held = new Promise<void>(res => { release = res })
  const a = turns.run(GROUP, 1, async () => { order.push('a starts'); await held; order.push('a ends') })
  const b = turns.run(GROUP, 1, async () => { order.push('b') })
  const other = turns.run(GROUP, 2, async () => { order.push('other message') })
  await other
  expect(order).toEqual(['a starts', 'other message'])
  release()
  await Promise.all([a, b])
  expect(order).toEqual(['a starts', 'other message', 'a ends', 'b'])
  // A change that throws rejects its own caller and the next still runs.
  const bad = turns.run(GROUP, 1, async () => { throw new Error('refused') })
  const after = turns.run(GROUP, 1, async () => 'ran')
  await expect(bad).rejects.toThrow('refused')
  expect(await after).toBe('ran')
  // A change that never ends holds the message for the bound and no longer.
  void turns.run(GROUP, 3, () => new Promise<void>(() => {}))
  expect(await turns.run(GROUP, 3, async () => 'not held for good')).toBe('not held for good')
})

// --- end to end: the real server.ts against a stub Bot API ----------------------------

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups) c() })

type StubCall = { method: string; body: Record<string, any> }
function startStub() {
  const calls: StubCall[] = []
  const queue: object[] = []
  let updateId = 1000
  let nextMessageId = 5000
  // Held edits: editMessageText answers only when released.
  const gate: { hold: boolean; release: Array<() => void> } = { hold: false, release: [] }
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
      const chat = { id: Number(body.chat_id), type: 'supergroup' }
      switch (m[2]) {
        case 'getMe':
          return reply(200, { ok: true, result: { id: 42, is_bot: true, first_name: 'Testy', username: BOT, can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false } })
        case 'getUpdates': {
          if (queue.length === 0) await Bun.sleep(100)
          return reply(200, { ok: true, result: queue.splice(0).map(u => ({ update_id: updateId++, ...u })) })
        }
        case 'sendMessage':
          return reply(200, { ok: true, result: { message_id: nextMessageId++, date: 1, chat, text: body.text } })
        case 'editMessageText':
          if (gate.hold) await new Promise<void>(res => { gate.release.push(res) })
          return reply(200, { ok: true, result: { message_id: body.message_id, date: 1, chat, text: body.text } })
        case 'editMessageReplyMarkup':
          return reply(200, { ok: true, result: { message_id: body.message_id, date: 1, chat, text: 'Pick one' } })
      }
      return reply(200, { ok: true, result: true })
    },
  })
  cleanups.push(() => server.stop(true))
  return {
    url: `http://127.0.0.1:${server.port}`, calls, gate,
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

async function startBridge(stub: ReturnType<typeof startStub>) {
  const home = mkdtempSync(join(tmpdir(), 'kbnow-e2e-'))
  mkdirSync(join(home, 'state'), { recursive: true })
  writeFileSync(join(home, 'state', 'access.json'), JSON.stringify({
    dmPolicy: 'allowlist', allowFrom: [MONTY], pending: {},
    groups: { [GROUP]: { requireMention: true, allowFrom: [], threads: { '40': { requireMention: false } } } },
  }))
  const p = Bun.spawn(['bun', join(import.meta.dir, 'server.ts')], {
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      TELEGRAM_STATE_DIR: join(home, 'state'),
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_CHANNEL_ROLE: 'poll',
      TELEGRAM_API_ROOT: stub.url,
      TELEGRAM_TEE_DIR: join(home, 'tee'),
      TAIL_FLEET_POSTS_BIN,
      TAIL_FLEET_POSTS_HOST: 'maxi',
      TAIL_FLEET_POSTS_DIR: join(home, 'tee'),
      TAIL_FLEET_POSTS_READ_MINI: `${TAIL_FLEET_POSTS_BIN} --dump ${join(home, 'tee')}`,
      PAGE_TOPICS_FILE: join(home, 'no-topics.json'),
      RESPONDER_OWNERS_FILE: join(home, 'owners.json'),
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
  const request = (method: string, params: object) => {
    const mine = ++id
    send({ jsonrpc: '2.0', id: mine, method, params })
    return until(() => lines().find(m => m.id === mine))
  }
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'kbnow-test', version: '0' } } })
  await until(() => lines().find(m => m.id === 1))
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  await until(() => err.includes(`polling as @${BOT}`))
  return {
    home,
    call: async (name: string, args: object) => (await request('tools/call', { name, arguments: args })).result as { content: Array<{ text: string }>; isError?: boolean },
    tools: async () => (await request('tools/list', {})).result.tools as Array<{ name: string; inputSchema: { properties: Record<string, any> } }>,
    log: () => readFileSync(join(home, 'tee', `${BOT}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l)),
    kill: () => p.kill('SIGKILL'),
  }
}

const from = { id: Number(MONTY), is_bot: false, first_name: 'Monty', username: 'monty' }
const chat = { id: Number(GROUP), type: 'supergroup', title: 'Fleet', is_forum: true }
const tap = (message_id: number, data: string, keyboard: object[][]) => ({
  callback_query: {
    id: `cq-${message_id}-${data}`, from, chat_instance: 'ci', data,
    message: { message_id, date: 1, chat, message_thread_id: 40, text: 'Pick one', reply_markup: { inline_keyboard: keyboard } },
  },
})

test('end to end, edit keeps buttons: an edit keeps the keyboard, an edit after his tap keeps the frozen one, and an unknown message says so', async () => {
  const stub = startStub()
  const bridge = await startBridge(stub)
  const sent = await bridge.call('reply', { chat_id: GROUP, text: 'Pick one', message_thread_id: 40, without_answer: { nothing_waits: true }, reply_markup: { inline_keyboard: KB } })
  const id = Number(/id: (\d+)/.exec(sent.content[0].text)![1])

  const first = await bridge.call('edit_message', { chat_id: GROUP, message_id: String(id), text: 'Pick one, please' })
  expect(first.content[0].text).toBe(`edited (id: ${id})`)
  expect(stub.of('editMessageText')[0].body.reply_markup).toEqual({ inline_keyboard: KB })

  // His tap freezes the keyboard, and the post log records it.
  stub.push(tap(id, 'x:yes', KB))
  await until(() => stub.of('editMessageReplyMarkup').length === 1)
  await until(() => JSON.stringify(bridge.log().at(-1)?.keyboard) === JSON.stringify(FROZEN))
  const second = await bridge.call('edit_message', { chat_id: GROUP, message_id: String(id), text: 'Chosen' })
  expect(second.content[0].text).toBe(`edited (id: ${id})`)
  expect(stub.of('editMessageText')[1].body.reply_markup).toEqual({ inline_keyboard: FROZEN })

  const unknown = await bridge.call('edit_message', { chat_id: GROUP, message_id: '77', text: 'Who knows' })
  expect(unknown.content[0].text).toBe('edited (id: 77)\nits buttons, if it had any, were removed: the post log has no entry for this message')
  expect(stub.of('editMessageText')[2].body.reply_markup).toBeUndefined()

  // An empty inline_keyboard removes the buttons on purpose.
  await bridge.call('edit_message', { chat_id: GROUP, message_id: String(id), text: 'Closed', reply_markup: { inline_keyboard: [] } })
  expect(stub.of('editMessageText')[3].body.reply_markup).toEqual({ inline_keyboard: [] })
  bridge.kill()
})

test('end to end, edit keeps buttons: a tap that lands while an edit is being sent is frozen after the edit, and stays frozen', async () => {
  const stub = startStub()
  const bridge = await startBridge(stub)
  const sent = await bridge.call('reply', { chat_id: GROUP, text: 'Pick one', message_thread_id: 40, without_answer: { nothing_waits: true }, reply_markup: { inline_keyboard: KB } })
  const id = Number(/id: (\d+)/.exec(sent.content[0].text)![1])

  // The edit is on its way to Telegram, carrying the live keyboard, when he taps.
  stub.gate.hold = true
  const editing = bridge.call('edit_message', { chat_id: GROUP, message_id: String(id), text: 'Pick one, please' })
  await until(() => stub.of('editMessageText').length === 1)
  stub.push(tap(id, 'x:yes', KB))
  await until(() => stub.of('answerCallbackQuery').length === 1)
  await Bun.sleep(300)
  // The freeze waits its turn: it is not sent while the edit is out.
  expect(stub.of('editMessageReplyMarkup')).toEqual([])
  stub.gate.hold = false
  for (const release of stub.gate.release.splice(0)) release()
  await editing
  await until(() => stub.of('editMessageReplyMarkup').length === 1)
  const order = stub.calls.filter(c => c.method.startsWith('editMessage')).map(c => c.method)
  expect(order).toEqual(['editMessageText', 'editMessageReplyMarkup'])
  expect(stub.of('editMessageReplyMarkup')[0].body.reply_markup).toEqual({ inline_keyboard: FROZEN })
  // The log's newest line is the frozen keyboard, so the next edit sends it frozen.
  await until(() => JSON.stringify(bridge.log().at(-1)?.keyboard) === JSON.stringify(FROZEN))
  await bridge.call('edit_message', { chat_id: GROUP, message_id: String(id), text: 'Chosen' })
  expect(stub.of('editMessageText')[1].body.reply_markup).toEqual({ inline_keyboard: FROZEN })
  bridge.kill()
})

test('end to end, edit keeps buttons: edit_message declares the keyboard reply declares, style and copy_text included', async () => {
  const stub = startStub()
  const bridge = await startBridge(stub)
  const tools = await bridge.tools()
  const reply = tools.find(t => t.name === 'reply')!.inputSchema.properties
  const edit = tools.find(t => t.name === 'edit_message')!.inputSchema.properties
  expect(edit.reply_markup.properties).toEqual(reply.reply_markup.properties)
  expect(Object.keys(edit.reply_markup.properties.inline_keyboard.items.items.properties)).toEqual(['text', 'callback_data', 'copy_text', 'style'])
  expect(edit.reply_markup.description).toContain('keeps the buttons it has now')
  expect(edit.rows_are_separate_questions).toEqual(reply.rows_are_separate_questions)
  // A reserved callback_data is refused on an edit as on a reply, before anything is sent.
  const refused = await bridge.call('edit_message', { chat_id: GROUP, message_id: '5', text: 'x', reply_markup: { inline_keyboard: [[{ text: 'A', callback_data: 'sq|a' }]] } })
  expect(refused.isError).toBe(true)
  expect(stub.of('editMessageText')).toEqual([])
  bridge.kill()
})
