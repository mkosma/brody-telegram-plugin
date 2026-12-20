// /go <words> and bare /go (go-command.ts): Grady's BRIEF-go-finds-a-topic-2026-12-14.
// Titles are invented. Nothing here posts to Telegram or reads the real post log:
// the send, the title store and the post log are stubbed or temp directories.
// The end-to-end cases at the foot run the real server.ts as a subprocess
// against a stub Telegram on 127.0.0.1, with a fixture token, a fake ffmpeg and
// a fake whisper-cli that "hears" whatever the case says he said.

import { test, expect, afterAll, setDefaultTimeout } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  parseGo, planGo, goWords, findGo, listGo, renderGo, runGo, topicUrl, lastMontyPosts, menuWithGo, registerGoMenu,
  goAnswers, GO_MAX, GO_CHUNK, GO_COMMAND, type GoDeps, type GoTopic, type Piece,
} from './go-command.ts'
import { TopicTitles } from './topic-titles.ts'

const GROUP = '-1004286764447'
const MONTY = 111
const THREAD = 9001
const CMD_ID = 7777

const TOPICS: GoTopic[] = [
  { thread_id: 101, name: 'Alpha Launch' },
  { thread_id: 102, name: 'Alpine Hikes' },
  { thread_id: 103, name: 'Beta Notes' },
  { thread_id: 104, name: '🚀 Rocket Plans' },
  { thread_id: 105, name: 'Ops [prod] *urgent* _x_' },
  { thread_id: 106, name: 'Gamma' },
  { thread_id: 107, name: 'Launch Review' },
  { thread_id: 108, name: 'Launchpad' },
  { thread_id: 109, name: 'Launch Day Checklist' },
  { thread_id: 110, name: 'Launch Retro' },
  { thread_id: 111, name: 'Launch Sync' },
]

function linesOf(pieces: Piece[]): string[] {
  return pieces.flatMap(p => p.text.split('\n'))
}

/** Each linked title as Telegram would show it: the text under its entity, and its url. */
function linksOf(pieces: Piece[]): Array<{ text: string; url: string }> {
  return pieces.flatMap(p => p.entities.map(e => ({ text: p.text.slice(e.offset, e.offset + e.length), url: e.url })))
}

function rig(opts: { topics?: GoTopic[]; recency?: Map<number, number>; agent?: string; sendFail?: boolean } = {}) {
  const sent: Array<{ text: string; entities: Piece['entities']; thread_id?: number; reply_to?: number }> = []
  const logs: Record<string, unknown>[] = []
  const deps: GoDeps = {
    topics: () => opts.topics ?? TOPICS,
    lastPosted: () => opts.recency ?? new Map(),
    send: async (_c, text, entities, thread_id, reply_to) => {
      if (opts.sendFail) throw new Error('telegram refused')
      sent.push({ text, entities, thread_id, reply_to })
    },
    log: e => logs.push(e),
    stderr: () => {},
  }
  const planDeps = { agent: opts.agent ?? 'Vera', loadAccess: () => ({ allowFrom: [String(MONTY)] }) }
  const msg = (text: string, over: Record<string, unknown> = {}) => ({
    chat_id: GROUP, chat_type: 'supergroup', from: { id: MONTY }, text, message_thread_id: THREAD, message_id: CMD_ID, ...over,
  })
  const send = async (text: string, over: Record<string, unknown> = {}) => {
    const plan = planGo(planDeps, msg(text, over))
    if (plan.kind === 'run') await runGo(deps, plan)
    return plan.kind
  }
  return { send, sent, logs }
}

test('go: a single match is one link, in the thread, as a reply to the command', async () => {
  const r = rig()
  expect(await r.send('/go gamma')).toBe('run')
  expect(r.sent.length).toBe(1)
  expect(linksOf(r.sent.map(s => ({ text: s.text, entities: s.entities }))).map(l => l.text)).toEqual(['Gamma'])
  expect(r.sent[0].thread_id).toBe(THREAD)
  expect(r.sent[0].reply_to).toBe(CMD_ID)
  expect(r.sent[0].text).toContain('1 topic matches')
})

test('go: several matches are linked best first, shorter titles and then the name first', async () => {
  const r = rig()
  await r.send('/go launch')
  const links = linksOf(r.sent)
  // "Launchpad" has one word, the rest with the query first come by length, then name; "Alpha Launch" has the query second.
  expect(links.map(l => l.text)).toEqual(['Launchpad', 'Launch Retro', 'Launch Review', 'Launch Sync', 'Launch Day Checklist', 'Alpha Launch'])
  expect(r.sent[0].text).toContain('6 topics match')
})

test('go: at most GO_MAX matches are linked, the rest are counted out', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ thread_id: 300 + i, name: `Team ${i}` }))
  const r = rig({ topics: many })
  await r.send('/go team')
  expect(linksOf(r.sent).length).toBe(GO_MAX)
  expect(r.sent[0].text).toContain(`12 topics match "team", the best ${GO_MAX}:`)
})

test('go: a match is every typed word at the start of a word, any case, emoji ignored', async () => {
  const r = rig()
  await r.send('/go LAUNCH RETRO')
  expect(linksOf(r.sent).map(l => l.text)).toEqual(['Launch Retro'])
  const e = rig()
  await e.send('/go rocket')
  expect(linksOf(e.sent).map(l => l.text)).toEqual(['🚀 Rocket Plans'])
  const f = rig()
  await f.send('/go 🚀 plans')
  expect(linksOf(f.sent).map(l => l.text)).toEqual(['🚀 Rocket Plans'])
  // An emoji set against a word, with no space, is still no part of it.
  const h = rig({ topics: [{ thread_id: 1, name: '🚀Rocket🛰️Plans' }] })
  await h.send('/go plans')
  expect(linksOf(h.sent).map(l => l.text)).toEqual(['🚀Rocket🛰️Plans'])
  expect(h.sent[0].text).toContain('1 topic matches "plans":')
  // A word the query only sits inside of is not a match: "unch" is inside "Launch", not at its start.
  const g = rig()
  await g.send('/go unch')
  expect(g.sent[0].text).toContain('No topic matches')
})

test('go: a near spelling is labeled "Did you mean", is not a match, and comes without the whole list', async () => {
  const r = rig()
  await r.send('/go lanch')
  const text = r.sent.map(s => s.text).join('\n')
  expect(text).toContain('No topic matches "lanch".')
  expect(text).toContain('Did you mean:')
  expect(text).not.toMatch(/\d+ topics? match/)
  expect(text).not.toContain('Every topic:')
  // At most GO_NEAR_MAX. "Launchpad" is not near: "lanch" is two edits from its start.
  expect(linksOf(r.sent).map(l => l.text)).toEqual(['Alpha Launch', 'Launch Retro', 'Launch Review'])
  expect(text.indexOf('Did you mean:')).toBeLessThan(text.indexOf('Alpha Launch'))
})

test('go: a nothing-at-all query says so and links the whole list', async () => {
  const r = rig()
  await r.send('/go zzqqxx')
  expect(r.sent[0].text).toContain('No topic matches "zzqqxx".')
  expect(r.sent[0].text).not.toContain('Did you mean')
  expect(r.sent[0].text).toContain('Every topic:')
  // By name, emoji ignored: the rocket sorts under R.
  expect(linksOf(r.sent).map(l => l.text)).toEqual(['Alpha Launch', 'Alpine Hikes', 'Beta Notes', 'Gamma', 'Launch Day Checklist', 'Launch Retro', 'Launch Review', 'Launch Sync', 'Launchpad', 'Ops [prod] *urgent* _x_', '🚀 Rocket Plans'])
})

test('go: an emoji title links with its emoji, and the link text is the title as written', async () => {
  const r = rig({ topics: [{ thread_id: 104, name: '🚀 Rocket Plans' }] })
  await r.send('/go plans')
  expect(linksOf(r.sent)).toEqual([{ text: '🚀 Rocket Plans', url: 'https://t.me/c/4286764447/104' }])
})

test('go: brackets, asterisks, and underscores in a title still give a working link', async () => {
  const r = rig({ topics: [{ thread_id: 105, name: 'Ops [prod] *urgent* _x_ (v2)' }] })
  await r.send('/go ops')
  expect(linksOf(r.sent)).toEqual([{ text: 'Ops [prod] *urgent* _x_ (v2)', url: 'https://t.me/c/4286764447/105' }])
})

test('go: a renamed topic is listed under its newest name, the old one gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'go-titles-'))
  const old = new TopicTitles({ dir, bot: () => 'MK_VeraBot', now: () => new Date('2026-12-01T10:00:00Z') })
  old.learn(GROUP, 201, 'Old Topic Name')
  // Grady's bridge saw the rename later.
  writeFileSync(join(dir, 'MK_GradyBot.topics.json'), JSON.stringify({
    titles: { [`${GROUP}:201`]: { name: 'New Topic Name', at: '2026-12-10T10:00:00.000Z' } },
  }))
  const threads = old.threads(GROUP)
  expect(threads).toEqual([{ thread_id: 201, name: 'New Topic Name' }])
  const r = rig({ topics: threads })
  await r.send('/go new topic')
  expect(linksOf(r.sent).map(l => l.text)).toEqual(['New Topic Name'])
  const none = rig({ topics: threads })
  await none.send('/go old')
  expect(none.sent[0].text).toContain('No topic matches "old".')
  expect(linksOf(none.sent).map(l => l.text)).toEqual(['New Topic Name'])
})

test('go: a message from someone else, or a bot, is dropped and nothing is posted', async () => {
  const r = rig()
  expect(await r.send('/go gamma', { from: { id: 999 } })).toBe('ignore')
  expect(await r.send('/go gamma', { from: { id: MONTY, is_bot: true } })).toBe('ignore')
  expect(r.sent.length).toBe(0)
})

test('go: a second bridge stays silent: only the answering agent runs it', async () => {
  for (const agent of ['Grady', 'Werner', 'Page', 'Brody']) {
    const r = rig({ agent })
    expect(await r.send('/go gamma')).toBe('ignore')
    expect(r.sent.length).toBe(0)
  }
  expect(goAnswers('Vera')).toBe(true)
  expect(goAnswers('Grady')).toBe(false)
})

test('go: a DM, and a line that is not the command, are not /go at all', async () => {
  const r = rig()
  expect(planGo({ agent: 'Vera', loadAccess: () => ({ allowFrom: [String(MONTY)] }) }, { chat_id: '123', chat_type: 'private', from: { id: MONTY }, text: '/go gamma' })).toEqual({ kind: 'none' })
  expect(await r.send('go gamma')).toBe('none')
  expect(await r.send('/gopher')).toBe('none')
})

test('go: the bare command lists every topic, one per line, Monty\'s latest post first, the rest by name', async () => {
  const recency = new Map<number, number>([[103, 2000], [110, 3000], [101, 1000]])
  const r = rig({ recency })
  await r.send('/go')
  const links = linksOf(r.sent)
  expect(links.map(l => l.text).slice(0, 3)).toEqual(['Launch Retro', 'Beta Notes', 'Alpha Launch'])
  expect(links.length).toBe(TOPICS.length)
  expect(new Set(links.map(l => l.text))).toEqual(new Set(TOPICS.map(t => t.name)))
  expect(r.sent[0].text).toContain('Every topic, most recent Monty post first')
})

test('go: the reply says how many topics it knows', async () => {
  const r = rig()
  await r.send('/go gamma')
  expect(r.sent[0].text).toContain(`This bridge knows ${TOPICS.length} topics in this group.`)
  const one = rig({ topics: [{ thread_id: 1, name: 'Solo' }] })
  await one.send('/go')
  expect(one.sent[0].text).toContain('knows 1 topic in this group.')
})

test('go: a group with no known topics says so, and posts no link', async () => {
  const r = rig({ topics: [] })
  await r.send('/go')
  expect(r.sent[0].text).toContain('No topic is known in this group yet.')
  expect(linksOf(r.sent)).toEqual([])
})

test('go: a long list is split into messages of at most GO_CHUNK characters, every line linked', () => {
  const lines = Array.from({ length: 300 }, (_, i) => ({ title: `Topic number ${i} with a fairly long name`, url: `https://t.me/c/1/${i + 1}` }))
  const pieces = renderGo('Head', lines, 'Foot')
  expect(pieces.length).toBeGreaterThan(1)
  for (const p of pieces) expect(p.text.length).toBeLessThanOrEqual(GO_CHUNK)
  const links = linksOf(pieces)
  expect(links.length).toBe(300)
  expect(links[299]).toEqual({ text: 'Topic number 299 with a fairly long name', url: 'https://t.me/c/1/300' })
})

test('go: a failed send is one stderr line, the log holds counts only', async () => {
  const errs: string[] = []
  const logs: Record<string, unknown>[] = []
  const deps: GoDeps = {
    topics: () => TOPICS,
    lastPosted: () => new Map(),
    send: async () => { throw new Error('boom') },
    log: e => logs.push(e),
    stderr: s => errs.push(s),
  }
  const plan = planGo({ agent: 'Vera', loadAccess: () => ({ allowFrom: [String(MONTY)] }) }, { chat_id: GROUP, chat_type: 'supergroup', from: { id: MONTY }, text: '/go gamma', message_id: CMD_ID })
  if (plan.kind !== 'run') throw new Error('expected a run')
  const res = await runGo(deps, plan)
  expect(res.sent).toBe(false)
  expect(errs.length).toBe(1)
  expect(logs[0]).toMatchObject({ command: 'go', matches: 1, known: TOPICS.length })
  expect(JSON.stringify(logs[0])).not.toContain('Gamma')
})

test('go: word parsing and the match and near rules', () => {
  expect(parseGo('/go')).toEqual({ words: [], typed: '' })
  expect(parseGo('/GO@MK_VeraBot  Alpha  Launch')).toEqual({ words: ['Alpha', 'Launch'], typed: 'Alpha  Launch' })
  expect(parseGo('/going')).toBeUndefined()
  expect(goWords('🚀 Rocket-Plans, v2!')).toEqual(['rocket', 'plans', 'v2'])
  expect(findGo(['zzz'], TOPICS, new Map()).matches).toEqual([])
  expect(findGo(['gamma'], TOPICS, new Map()).matches).toEqual([{ thread_id: 106, name: 'Gamma' }])
})

test('go: the list order is Monty recency first, then name', () => {
  const recency = new Map<number, number>([[104, 5], [102, 9]])
  const order = listGo([{ thread_id: 1, name: 'Zed' }, { thread_id: 2, name: 'Amy' }, { thread_id: 104, name: 'Rocket' }, { thread_id: 102, name: 'Alpine' }], recency)
  expect(order.map(t => t.name)).toEqual(['Alpine', 'Rocket', 'Amy', 'Zed'])
})

test('go: a topic link is t.me/c/<id without -100>/<thread>, and only for a supergroup', () => {
  expect(topicUrl('-1004286764447', 1656)).toBe('https://t.me/c/4286764447/1656')
  expect(topicUrl('123', 5)).toBeUndefined()
})

test('go: the post log counts only Monty\'s inbound posts in the chat, never a bot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'go-log-'))
  writeFileSync(join(dir, 'MK_VeraBot.jsonl'), [
    { dir: 'in', chat_id: GROUP, thread_id: 101, from_id: String(MONTY), from_is_bot: false, ts: '2026-12-13T10:00:00.000Z' },
    { dir: 'in', chat_id: GROUP, thread_id: 102, from_id: '555', from_is_bot: false, ts: '2026-12-13T11:00:00.000Z' },
    { dir: 'in', chat_id: GROUP, thread_id: 103, from_id: String(MONTY), from_is_bot: true, ts: '2026-12-13T12:00:00.000Z' },
    { dir: 'out', chat_id: GROUP, thread_id: 104, from_id: String(MONTY), ts: '2026-12-13T13:00:00.000Z' },
  ].map(l => JSON.stringify(l)).join('\n') + '\n')
  const m = lastMontyPosts(dir, [String(MONTY)], GROUP)
  expect([...m.keys()]).toEqual([101])
})

test('go: the menu gains /go and keeps every entry it had', async () => {
  expect(menuWithGo([{ command: 'start', description: 'a' }])).toEqual([{ command: 'start', description: 'a' }, GO_COMMAND])
  expect(menuWithGo([GO_COMMAND, { command: 'start', description: 'a' }])).toEqual([GO_COMMAND, { command: 'start', description: 'a' }])
  let set: unknown
  let scope: unknown
  await registerGoMenu({
    getMyCommands: async o => (o?.scope ? [] : [{ command: 'help', description: 'h' }]),
    setMyCommands: async (c, o) => { set = c; scope = o },
  })
  // Nothing set for groups: the default list is copied, so the menu shows it and /go.
  expect(set).toEqual([{ command: 'help', description: 'h' }, GO_COMMAND])
  expect(scope).toEqual({ scope: { type: 'all_group_chats' } })
})

test('go: the menu keeps a group list that is already set', async () => {
  let set: unknown
  await registerGoMenu({
    getMyCommands: async o => (o?.scope ? [{ command: 'who', description: 'w' }] : [{ command: 'help', description: 'h' }]),
    setMyCommands: async c => { set = c },
  })
  expect(set).toEqual([{ command: 'who', description: 'w' }, GO_COMMAND])
})

// --- End to end: the real bridge, a stub Telegram, a fake transcriber ---------------------

setDefaultTimeout(60_000)
const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups) c() })

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const NAMES: Record<number, string> = { 101: 'Gamma Rays', 102: 'Beta Notes' }

async function until<T>(probe: () => T | undefined | false, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = probe()
    if (v) return v
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`)
    await Bun.sleep(25)
  }
}

/** A Telegram that hands out the updates it is given and keeps every call made to it. */
function startStub(bot: string) {
  const updates: unknown[] = []
  const calls: Array<{ method: string; body: Record<string, any> }> = []
  let next = 1
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path.startsWith(`/file/bot${TOKEN}/`)) return new Response('not audio: the fake ffmpeg does not read it')
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(path)
      const reply = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { headers: { 'content-type': 'application/json' } })
      if (!m || m[1] !== TOKEN) return new Response('{"ok":false,"error_code":404,"description":"Not Found"}', { status: 404 })
      const body = await req.json().catch(() => ({})) as Record<string, any>
      if (m[2] !== 'getUpdates') calls.push({ method: m[2], body })
      switch (m[2]) {
        case 'getMe':
          return reply({ id: 42, is_bot: true, first_name: 'Testy', username: bot, can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false })
        case 'getUpdates': {
          const batch = updates.splice(0)
          if (batch.length === 0) await Bun.sleep(100)
          return reply(batch)
        }
        case 'getFile':
          return reply({ file_id: 'VOICEFILE', file_unique_id: 'u1', file_path: 'voice/file_1.oga' })
        case 'getMyCommands':
          // Nothing set for groups; the default list holds one command.
          return reply(body.scope ? [] : [{ command: 'help', description: 'What this bot can do' }])
        case 'sendMessage':
          return reply({ message_id: 9000 + calls.length, date: 1, chat: { id: Number(GROUP), type: 'supergroup' }, text: body.text, entities: body.entities })
      }
      return reply(true)
    },
  })
  cleanups.push(() => server.stop(true))
  const message = (message_id: number, thread: number, body: Record<string, unknown>) => {
    updates.push({
      update_id: next++,
      message: {
        message_id, date: Math.floor(Date.now() / 1000), message_thread_id: thread, is_topic_message: true,
        chat: { id: Number(GROUP), type: 'supergroup', title: 'FLEET', is_forum: true }, from: { id: MONTY, is_bot: false, first_name: 'Monty' },
        reply_to_message: { message_id: thread, date: 1, chat: { id: Number(GROUP), type: 'supergroup' }, forum_topic_created: { name: NAMES[thread], icon_color: 1 } },
        ...body,
      },
    })
  }
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    sends: () => calls.filter(c => c.method === 'sendMessage'),
    voice: (message_id: number, thread: number) => message(message_id, thread, { voice: { file_id: 'VOICEFILE', file_unique_id: 'u1', duration: 3, mime_type: 'audio/ogg', file_size: 7714 } }),
    text: (message_id: number, thread: number, text: string) => message(message_id, thread, { text }),
  }
}

/** One agent's bridge, open in topics 101 and 102. `heard` is what the fake whisper-cli prints. */
function startBridge(agent: string, apiRoot: string, tee: string, heard: string) {
  const home = mkdtempSync(join(tmpdir(), 'go-e2e-'))
  const state = join(home, `telegram-${agent.toLowerCase()}`)
  mkdirSync(state)
  mkdirSync(join(home, 'bin'))
  writeFileSync(join(state, 'access.json'), JSON.stringify({
    dmPolicy: 'allowlist', allowFrom: [String(MONTY)], pending: {},
    groups: { [GROUP]: { requireMention: false, allowFrom: [], threads: { '101': { requireMention: false }, '102': { requireMention: false } } } },
  }))
  const checkout = join(home, 'agents-checkout')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  writeFileSync(join(checkout, 'owners.json'), JSON.stringify({ chat_id: GROUP, topics: {} }))
  writeFileSync(join(home, 'model.bin'), 'a fake model')
  for (const [name, body] of [
    ['monty-reactions', 'cat > /dev/null'], ['fleet-andon', 'echo \'{"found":false}\''], ['dispatch', 'cat > /dev/null'], ['tail-fleet-posts', 'exit 0'],
    ['resolve-monty-tz', 'echo America/Chicago'], ['promise-store', 'exit 0'],
    // The fake ffmpeg writes the file named last; the fake whisper-cli prints one timed line.
    ['ffmpeg', 'for last; do :; done\nprintf wav > "$last"'],
    ['whisper-cli', `printf '[00:00:00.000 --> 00:00:02.000]   %s\\n' '${heard}'`],
  ]) {
    writeFileSync(join(home, 'bin', name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(home, 'bin', name), 0o755)
  }
  const p = Bun.spawn([process.execPath, join(import.meta.dir, 'server.ts')], {
    cwd: home,
    env: {
      PATH: `${join(home, 'bin')}:/usr/bin:/bin`,
      HOME: home,
      AGENT_CLASS: agent,
      TELEGRAM_STATE_DIR: state,
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_CHANNEL_ROLE: 'poll',
      TELEGRAM_API_ROOT: apiRoot,
      TELEGRAM_TEE_DIR: tee,
      TELEGRAM_GO_LOG: join(home, 'bridge-go.jsonl'),
      MONTY_REACTIONS_BIN: join(home, 'bin', 'monty-reactions'),
      ALERT_TAP_ANDON: join(home, 'bin', 'fleet-andon'),
      ALERT_TAP_LOG: join(home, 'alert-taps.jsonl'),
      PAGE_TOPICS_FILE: join(home, 'topics.json'),
      TAIL_FLEET_POSTS_BIN: join(home, 'bin', 'tail-fleet-posts'),
      FLEET_HANDOFF_AGENTS: 'Vera Werner Maya Taiichi Grady Brody Page',
      RESPONDER_OWNERS_FILE: join(checkout, 'owners.json'),
      RESPONDER_OWNERS_CHECKOUT: checkout,
      TELEGRAM_RESPONDER_LOG: join(home, 'bridge-responder.jsonl'),
      WHISPER_BIN: join(home, 'bin', 'whisper-cli'),
      FFMPEG_BIN: join(home, 'bin', 'ffmpeg'),
      WHISPER_MODEL: join(home, 'model.bin'),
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
  if (process.env.GO_E2E_DEBUG) cleanups.push(() => console.warn(`${agent} stderr:\n${err}\nstdout:\n${out.split("\n").slice(1).join("\n").slice(0, 6000)}`))
  const messages = () => out.split('\n').filter(Boolean).map(l => JSON.parse(l))
  const send = (msg: object) => { p.stdin.write(JSON.stringify(msg) + '\n'); p.stdin.flush() }
  const events = () => messages().filter(m => m.method === 'notifications/claude/channel').map(m => m.params)
  const teeLines = (bot: string) => {
    const f = join(tee, `${bot}.jsonl`)
    return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
  }
  return {
    events,
    event: (mid: number) => until(() => events().find(e => e.meta?.message_id === String(mid))),
    logged: (bot: string, mid: number) => until(() => teeLines(bot).find(l => l.dir === 'in' && l.message_id === mid)),
    goLog: () => (existsSync(join(home, 'bridge-go.jsonl')) ? readFileSync(join(home, 'bridge-go.jsonl'), 'utf8') : ''),
    start: async () => {
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'go-test', version: '0' } } })
      await until(() => messages().find(m => m.id === 1))
      send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      await until(() => err.includes('polling as @'))
    },
  }
}

test('go, end to end: his typed /go is one linked reply from Vera\'s bridge and no event for her; Grady\'s bridge, sent the same, posts nothing', async () => {
  const tee = mkdtempSync(join(tmpdir(), 'go-e2e-tee-'))
  const veraStub = startStub('MK_VeraBot')
  const gradyStub = startStub('MK_GradyBot')
  const vera = startBridge('Vera', veraStub.url, tee, 'nothing is said in this case')
  const grady = startBridge('Grady', gradyStub.url, tee, 'nothing is said in this case')
  await Promise.all([vera.start(), grady.start()])
  // Each bridge learns a title from a message that passes: Vera's one, Grady's the other.
  veraStub.text(1, 101, 'first')
  gradyStub.text(2, 102, 'second')
  await Promise.all([vera.event(1), grady.event(2)])

  veraStub.text(3, 102, '/go gamma')
  gradyStub.text(3, 102, '/go gamma')
  const [sent] = await until(() => veraStub.sends().length > 0 && veraStub.sends())
  expect(sent.body.text).toContain('1 topic matches "gamma":\n• Gamma Rays\n')
  // Both bots' title files were read: Grady's bridge learned Beta Notes, and it is counted.
  expect(sent.body.text).toContain('This bridge knows 2 topics in this group.')
  expect(sent.body.entities).toEqual([{ type: 'text_link', offset: sent.body.text.indexOf('Gamma Rays'), length: 'Gamma Rays'.length, url: 'https://t.me/c/4286764447/101' }])
  expect(sent.body.message_thread_id).toBe(102)
  expect(sent.body.reply_parameters.message_id).toBe(3)
  expect(sent.body.link_preview_options).toEqual({ is_disabled: true })
  expect(sent.body.parse_mode).toBeUndefined()

  // A post after it arrives on each bridge; the command never did, on either.
  veraStub.text(4, 102, 'after')
  gradyStub.text(4, 102, 'after')
  await Promise.all([vera.event(4), grady.event(4)])
  expect(vera.events().map(e => e.meta.message_id)).toEqual(['1', '4'])
  expect(grady.events().map(e => e.meta.message_id)).toEqual(['2', '4'])
  expect((await vera.logged('MK_VeraBot', 3)).delivered).toBe(false)
  expect((await grady.logged('MK_GradyBot', 3)).delivered).toBe(false)
  expect(veraStub.sends().length).toBe(1)
  expect(gradyStub.sends().length).toBe(0)
  // The log line holds counts, never his words or a title.
  expect(JSON.parse(vera.goLog().trim())).toMatchObject({ command: 'go', kind: 'matches', matches: 1, known: 2, sent: true, agent: 'Vera' })
  expect(vera.goLog()).not.toContain('gamma')
  expect(grady.goLog()).toBe('')
})

test('go, end to end: /go is added to the group menu of the answering bot alone, with what the menu showed kept', async () => {
  const tee = mkdtempSync(join(tmpdir(), 'go-e2e-tee-'))
  const veraStub = startStub('MK_VeraBot')
  const gradyStub = startStub('MK_GradyBot')
  const vera = startBridge('Vera', veraStub.url, tee, 'nothing')
  const grady = startBridge('Grady', gradyStub.url, tee, 'nothing')
  await Promise.all([vera.start(), grady.start()])
  const groupMenu = (stub: typeof veraStub) => stub.calls.filter(c => c.method === 'setMyCommands' && c.body.scope?.type === 'all_group_chats')
  const set = await until(() => groupMenu(veraStub)[0])
  expect(set.body.commands).toEqual([{ command: 'help', description: 'What this bot can do' }, GO_COMMAND])
  // Grady's bridge is polling and has set its private menu; it never touches a group menu.
  await until(() => gradyStub.calls.find(c => c.method === 'setMyCommands'))
  gradyStub.text(1, 101, 'hello')
  await grady.event(1)
  expect(groupMenu(gradyStub)).toEqual([])
  expect(gradyStub.calls.filter(c => c.method === 'getMyCommands')).toEqual([])
})

test('go, end to end: a voice message whose words are "/go gamma" never runs the command, and reaches the agent as his words', async () => {
  const tee = mkdtempSync(join(tmpdir(), 'go-e2e-tee-'))
  const stub = startStub('MK_VeraBot')
  const vera = startBridge('Vera', stub.url, tee, '/go gamma')
  await vera.start()
  stub.text(1, 101, 'first')
  await vera.event(1)
  // The worst case: the transcriber writes the command itself, slash and all.
  stub.voice(2, 101)
  const event = await vera.event(2)
  expect(event.content).toBe('(voice message, transcribed) /go gamma')
  expect((await vera.logged('MK_VeraBot', 2)).delivered).toBe(true)
  // The same words typed do run it, so the silence above is the voice rule and not a dead command.
  stub.text(3, 101, '/go gamma')
  await until(() => stub.sends().length > 0)
  stub.text(4, 101, 'after')
  await vera.event(4)
  expect(stub.sends().length).toBe(1)
  expect(stub.sends()[0].body.reply_parameters.message_id).toBe(3)
  expect(vera.events().map(e => e.meta.message_id)).toEqual(['1', '2', '4'])
})

test('go: words that sit where a caption is are never the command, whatever they say', () => {
  const deps = { agent: 'Vera', loadAccess: () => ({ allowFrom: [String(MONTY)] }) }
  // A voice message as the bridge hands it on: no text, his words in the caption.
  for (const caption of ['/go gamma', 'go gamma', '/go', 'go']) {
    expect(planGo(deps, { chat_id: GROUP, chat_type: 'supergroup', from: { id: MONTY }, caption, message_thread_id: THREAD, message_id: CMD_ID } as never)).toEqual({ kind: 'none' })
  }
  // And the typed word without its slash is chat.
  expect(planGo(deps, { chat_id: GROUP, chat_type: 'supergroup', from: { id: MONTY }, text: 'go', message_id: CMD_ID })).toEqual({ kind: 'none' })
})
