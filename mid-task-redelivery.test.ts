// BRIEF-a-mid-task-yes-arrives-again-2026-12-14: his answer that landed in the
// middle of a turn arrives again, once, when the session is free.
//
// The hook's input is as Claude Code 2.1.358 sent it on maxi on 2026-12-31, in a
// scratch session: UserPromptSubmit runs for a channel message put into a running
// turn with that turn's prompt_id, and for one that opens a turn with a new one.

import { afterAll, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  LOG_FILE, MidTaskRedelivery, SETTLED_KEEP, STATE_FILE, SWITCH_FILE, WAIT_MAX_MS,
  asked, localClock, readTurn, replyAnswer, secondCopy, switchedOn, tapAnswer, type Answer, type ChannelEvent,
} from './mid-task-redelivery.ts'

const GROUP = '-1004286764447'
const MONTY = 6324582303
const BOT = 42
const SESSION = 4242
const FIVE_09 = new Date(2026, 11, 14, 17, 9, 0).getTime()
const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups.reverse()) c() })

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'mid-task-'))
  cleanups.push(() => rmSync(d, { recursive: true, force: true }))
  return d
}

// --- one bridge, its session's record, and a clock ------------------------------------

function world(sw: string | undefined = '{"enabled": true}') {
  const root = tmp()
  const state = join(root, 'state')
  const turns = join(root, 'turns')
  mkdirSync(state)
  mkdirSync(turns)
  if (sw !== undefined) writeFileSync(join(state, SWITCH_FILE), sw)
  const w = {
    state, turns, clock: FIVE_09, got: [] as ChannelEvent[], said: '',
    bridge: (session: number | undefined = SESSION) => new MidTaskRedelivery({
      stateDir: state, turnDir: turns, session, now: () => w.clock,
      deliver: async e => { w.got.push(e) }, stderr: s => { w.said += s },
    }),
    /** What the hook leaves, `after` ms on. */
    turn: (what: 'busy' | 'idle', mid: Answer[] = [], after = 1000) => {
      w.clock += after
      const f = join(turns, `${SESSION}.json`)
      writeFileSync(f, JSON.stringify({ state: what, turn: 'p', mid: mid.map(a => `${a.event.meta.message_id}|${a.event.meta.ts}`) }))
      utimesSync(f, w.clock / 1000, w.clock / 1000)
      w.clock += 1000
    },
    log: () => { try { return readFileSync(join(state, LOG_FILE), 'utf8').trim().split('\n') } catch { return [] } },
  }
  return w
}
const tap = (id: string, on: number, data = 'delete:a'): Answer => ({
  key: `tap:${id}`, chat_id: GROUP, answers: String(on),
  event: { content: `[button tapped: ${data}]`, meta: { type: 'callback_query', chat_id: GROUP, callback_data: data, message_id: String(on), user_id: String(MONTY), ts: `2026-12-14T23:09:00.${id.padStart(3, '0')}Z` } },
})
const typed = (id: number, on: number): Answer => ({
  key: `reply:${GROUP}:${id}`, chat_id: GROUP, message_id: String(id), answers: String(on),
  event: { content: 'yes', meta: { chat_id: GROUP, message_id: String(id), user_id: String(MONTY), ts: '2026-12-14T23:09:00.000Z', reply_to: String(on) } },
})

test('mid-task: two taps 11 seconds apart on two questions are each handed over once more, one for each idle', () => {
  const w = world()
  const b = w.bridge()
  const [one, two] = [tap('1', 501), tap('2', 502, 'delete:b')]
  w.turn('busy')
  b.came(one)
  w.clock += 11_000
  b.came(two)
  w.turn('busy', [one, two])
  b.poll()
  expect(w.got).toEqual([])
  w.turn('idle', [one, two])
  b.poll()
  b.poll()
  // The first copy opens a turn, so the second waits for that turn to end.
  expect(w.got.map(e => e.meta.answers_message_id)).toEqual(['501'])
  w.turn('busy', [one, two])
  b.poll()
  expect(w.got.length).toBe(1)
  w.turn('idle', [one, two])
  b.poll()
  expect(w.got.map(e => e.meta.answers_message_id)).toEqual(['501', '502'])
  for (let i = 0; i < 3; i++) { w.turn('busy', [one, two]); w.turn('idle', [one, two]); b.poll() }
  expect(w.got.length).toBe(2)
  expect(w.got[0]).toEqual({
    content: 'You were working when this came at 5:09p. If you have already acted on it, do nothing.\n\n[button tapped: delete:a]',
    meta: { ...one.event.meta, second_copy: 'true', first_came: '5:09p', answers_message_id: '501' },
  })
  expect(w.log().map(l => l.replace(/^\S+ /, ''))).toEqual([
    'message=501 tap answers=501 arrived=working again=yes why="the session went idle"',
    'message=502 tap answers=502 arrived=working again=yes why="the session went idle"',
  ])
})

test('mid-task: an answer that opened a turn of its own is not handed over again, whether the session was idle or writing its last text', () => {
  for (const at of ['idle', 'busy'] as const) {
    const w = world()
    const b = w.bridge()
    const a = tap('1', 501)
    w.turn(at)
    b.came(a)
    w.turn('busy')
    b.poll()
    w.turn('idle')
    b.poll()
    expect(w.got).toEqual([])
    expect(w.log().map(l => l.replace(/^\S+ /, ''))).toEqual(['message=501 tap answers=501 arrived=idle again=no why="it opened a turn of its own"'])
  }
})

test('mid-task: a "busy" nobody cleared hands nothing over, and the wait ends after 12 hours', () => {
  const w = world()
  const b = w.bridge()
  const [mid, lone] = [tap('1', 501), tap('2', 502)]
  w.turn('busy')
  b.came(mid)
  b.came(lone)
  w.turn('busy', [mid])
  for (let i = 0; i < 5; i++) { w.clock += 60 * 60 * 1000; b.poll() }
  expect(w.got).toEqual([])
  expect(w.log()).toEqual([])
  w.clock += WAIT_MAX_MS
  b.poll()
  expect(w.log().map(l => l.replace(/^\S+ /, ''))).toEqual([
    'message=501 tap answers=501 arrived=working again=no why="the session was not seen to go idle in 12 hours"',
    'message=502 tap answers=502 arrived=unknown again=no why="the session was not seen to go idle in 12 hours"',
  ])
  w.turn('idle', [mid])
  b.poll()
  expect(w.got).toEqual([])
})

test('mid-task: with no turn record, or no claude above it, the bridge does nothing and says it cannot tell', () => {
  const w = world()
  w.bridge().came(tap('1', 501))
  w.turn('busy')
  writeFileSync(join(w.turns, `${SESSION}.json`), '{"state":"bu')
  w.bridge().came(tap('2', 502))
  w.turn('busy')
  // A bridge that found no `claude` above it.
  new MidTaskRedelivery({ stateDir: w.state, turnDir: w.turns, session: undefined, deliver: async e => { w.got.push(e) } }).came(tap('3', 503))
  expect(w.log().map(l => l.replace(/^\S+ /, ''))).toEqual([
    'message=501 tap answers=501 arrived=unknown again=no why="cannot tell: the session has no turn record"',
    'message=502 tap answers=502 arrived=unknown again=no why="cannot tell: the session has no turn record"',
    'message=503 tap answers=503 arrived=unknown again=no why="cannot tell: no claude session found above this bridge"',
  ])
  const later = w.bridge()
  w.turn('idle', [tap('1', 501), tap('2', 502), tap('3', 503)])
  later.poll()
  expect(w.got).toEqual([])
})

test('mid-task: one the agent has answered since, by a reply to it or an edit of the question, is not handed over again', () => {
  const cases: Array<[string, Answer, { chat_id?: string; reply_to?: string; edited?: string; early?: true }, boolean]> = [
    ['a reply to the tapped question', tap('1', 501), { reply_to: '501' }, true],
    ['a reply to his reply', typed(777, 501), { reply_to: '777' }, true],
    ['an edit of the question', tap('1', 501), { edited: '501' }, true],
    ['a post that replies to nothing', tap('1', 501), {}, false],
    ['a reply to another message', tap('1', 501), { reply_to: '999' }, false],
    ['an edit of another message', tap('1', 501), { edited: '999' }, false],
    ['the same number in another chat', tap('1', 501), { chat_id: '-1009', reply_to: '501' }, false],
    ['a reply begun before the answer came', tap('1', 501), { reply_to: '501', early: true }, false],
  ]
  for (const [what, a, sent, dealt] of cases) {
    const w = world()
    const b = w.bridge()
    w.turn('busy')
    b.came(a)
    const { early, ...p } = sent
    b.sent({ chat_id: GROUP, began: w.clock + (early ? -1 : 1), ...p })
    // The bridge restarts: what it knows is on disk.
    const next = w.bridge()
    w.turn('idle', [a])
    next.poll()
    expect(`${what}: ${w.got.length}`).toBe(`${what}: ${dealt ? 0 : 1}`)
    if (dealt) expect(w.log()[0]).toContain('arrived=working again=no why="the agent has answered it"')
  }
})

test('mid-task: a bridge restarted before the second copy sends it once in all, and one restarted after sends none', () => {
  const w = world()
  const a = tap('1', 501)
  w.turn('busy')
  w.bridge().came(a)
  const second = w.bridge()
  w.turn('idle', [a])
  second.poll()
  expect(w.got.length).toBe(1)
  const third = w.bridge()
  third.came(a)
  for (let i = 0; i < 2; i++) { w.turn('busy', [a]); w.turn('idle', [a]); third.poll() }
  expect(w.got.length).toBe(1)
})

test('mid-task: the copy is on record as sent before it goes, and is not sent when that cannot be recorded', () => {
  const w = world()
  const a = tap('1', 501)
  let onDisk: unknown
  const b = new MidTaskRedelivery({
    stateDir: w.state, turnDir: w.turns, session: SESSION, now: () => w.clock, stderr: () => {},
    deliver: async e => { w.got.push(e); onDisk = JSON.parse(readFileSync(join(w.state, STATE_FILE), 'utf8'))[0].delivered },
  })
  w.turn('busy')
  b.came(a)
  w.turn('idle', [a])
  b.poll()
  expect(onDisk).toBe(true)

  const x = world()
  const c = x.bridge()
  x.turn('busy')
  c.came(a)
  x.turn('busy', [a])
  c.poll()
  x.turn('idle', [a])
  mkdirSync(join(x.state, `${STATE_FILE}.tmp`))
  c.poll()
  expect(x.got).toEqual([])
  expect(x.log()[0]).toContain('again=no why="its record could not be saved"')
})

test("mid-task: another session's answer is never handed to this one", () => {
  const w = world()
  const a = tap('1', 501)
  w.turn('busy')
  w.bridge(9999)
  writeFileSync(join(w.turns, '9999.json'), '{"state":"busy","turn":"p","mid":[]}')
  w.bridge(9999).came(a)
  const mine = w.bridge()
  w.turn('idle', [a])
  mine.poll()
  expect(w.got).toEqual([])
  expect(w.log()[0]).toContain('again=no why="its session ended first"')
})

test('mid-task: the switch missing, broken, or off hands nothing over, and the log says what it would have done', () => {
  for (const sw of [undefined, '{bad', '', '{"enabled": false}', '{"enabled": "true"}', '{}', 'null', '[]']) {
    const w = world(sw === undefined ? '' : sw)
    if (sw === undefined) rmSync(join(w.state, SWITCH_FILE))
    expect(switchedOn(w.state)).toBe(false)
    const b = w.bridge()
    const a = typed(777, 501)
    w.turn('busy')
    b.came(a)
    w.turn('idle', [a])
    b.poll()
    // Turned on later, it does not reach back.
    writeFileSync(join(w.state, SWITCH_FILE), '{"enabled": true}')
    w.turn('idle', [a])
    b.poll()
    expect(w.got).toEqual([])
    expect(w.log().map(l => l.replace(/^\S+ /, ''))).toEqual(['message=777 reply answers=501 arrived=working again=no why="the switch is off; it would have been"'])
  }
})

test('mid-task: the record keeps what waits and the last settled ones', () => {
  const w = world()
  const b = w.bridge()
  w.turn('busy')
  for (let i = 0; i < SETTLED_KEEP + 5; i++) b.came(tap(String(i), 1000 + i))
  w.turn('idle')
  b.poll()
  b.came(tap('w', 9000))
  const kept = JSON.parse(readFileSync(join(w.state, STATE_FILE), 'utf8')) as Array<{ key: string }>
  expect(kept.length).toBe(SETTLED_KEEP + 1)
  expect(kept.at(-1)!.key).toBe('tap:w')
  expect(statSync(join(w.state, STATE_FILE)).mode & 0o777).toBe(0o600)
})

// --- whose message, and which ----------------------------------------------------------

const from = { id: MONTY, is_bot: false }
const bot = { id: BOT, is_bot: true }
const event = { content: 'yes', meta: {} }
const who = { chat_id: GROUP, botId: BOT, allowFrom: [String(MONTY)], agent: 'Vera', roster: ['Vera', 'Page'], event }

test("mid-task: only his own tap on this bot's button and his own typed reply to this bot's question count", () => {
  const q = { message_id: 501, from: bot, text: 'Shall I delete it?' }
  const reply = (over: object = {}) => replyAnswer({ message_id: 777, from, text: 'yes', reply_to_message: q, ...over } as never, who)
  expect(reply()).toEqual({ key: `reply:${GROUP}:777`, chat_id: GROUP, message_id: '777', answers: '501', event })
  expect(reply({ from: { id: 555, is_bot: false } })).toBeUndefined()
  expect(reply({ from: { id: MONTY, is_bot: true } })).toBeUndefined()
  expect(reply({ from: undefined })).toBeUndefined()
  expect(reply({ text: undefined, caption: 'yes' })).toBeUndefined()
  expect(reply({ reply_to_message: undefined })).toBeUndefined()
  expect(reply({ reply_to_message: { ...q, from: { id: 43, is_bot: true } } })).toBeUndefined()
  expect(reply({ reply_to_message: { ...q, from } })).toBeUndefined()
  expect(reply({ reply_to_message: { ...q, text: 'Deleted.' } })).toBeUndefined()

  const tapped = (over: object = {}) => tapAnswer({ id: 'cb', from, message: { message_id: 501, from: bot }, ...over } as never, who)
  expect(tapped()).toEqual({ key: 'tap:cb', chat_id: GROUP, answers: '501', event })
  expect(tapped({ from: { id: 555 } })).toBeUndefined()
  expect(tapped({ from: { id: MONTY, is_bot: true } })).toBeUndefined()
  expect(tapped({ message: { message_id: 501, from: { id: 43, is_bot: true } } })).toBeUndefined()
  expect(tapped({ message: undefined })).toBeUndefined()
})

test("mid-task: a post asked him something by the bridge's own test, read as Telegram hands it back", () => {
  const is = (text: string, over: object = {}) => asked({ message_id: 1, text, ...over }, GROUP, 'Vera', ['Vera', 'Page'])
  expect(is('Shall I? It is quick.')).toBe(true)
  expect(is('Done.')).toBe(false)
  const keys = (b: object) => ({ reply_markup: { inline_keyboard: [[b]] } })
  expect(is('Pick one', keys({ text: 'A', callback_data: 'a' }))).toBe(true)
  expect(is('The spec', keys({ text: 'Open', callback_data: 'omf:abcdef' }))).toBe(false)
  expect(is('Run this', keys({ text: 'Copy', copy_text: { text: 'ls' } }))).toBe(false)
  // Another agent's question, and one in his own quoted words.
  expect(is('@MK_PageBot can you take it?')).toBe(false)
  expect(is('You said "is it done?" and it is.')).toBe(false)
  // Code and a quote are entities by now.
  expect(is('It greps for a? in the log', { entities: [{ type: 'code', offset: 13, length: 2 }] })).toBe(false)
  expect(is('is it done?\nIt is.', { entities: [{ type: 'blockquote', offset: 0, length: 11 }] })).toBe(false)
  expect(asked({ message_id: 1, caption: 'This one?' }, GROUP, 'Vera', [])).toBe(true)
  // The line the bridge itself adds to a post that asks.
  expect(is("Tell me which one.\n\nStopped until you answer: the delete, because it's hard to undo.")).toBe(true)
})

test('mid-task: the time is hour, minute, then a or p', () => {
  const at = (h: number, m: number) => localClock(new Date(2026, 11, 14, h, m).getTime())
  expect([at(17, 9), at(9, 30), at(0, 5), at(12, 0), at(23, 59)]).toEqual(['5:09p', '9:30a', '12:05a', '12:00p', '11:59p'])
  expect(secondCopy({ ...typed(777, 501), came: FIVE_09 }).content).toBe('You were working when this came at 5:09p. If you have already acted on it, do nothing.\n\nyes')
})

// --- the hook ---------------------------------------------------------------------------

const HOOK = join(import.meta.dir, 'hooks', 'turn-state.sh')
/** The client's own words for a channel message, as its hook was handed them. */
const submit = (turn: string, e?: ChannelEvent) => JSON.stringify({
  session_id: 's', prompt_id: turn, hook_event_name: 'UserPromptSubmit',
  prompt: e ? `<channel source="telegram" ${Object.entries(e.meta).map(([k, v]) => `${k}="${v}"`).join(' ')}>\n${e.content}\n</channel>` : 'typed in the terminal',
})

/** A shell that the process table calls `claude`, which runs each line it is sent. */
function claude(home: string, argv: string[] = [], extra: Record<string, string> = {}) {
  const bin = join(home, 'claude')
  if (!existsSync(bin)) symlinkSync('/bin/bash', bin)
  const orders = join(home, 'orders')
  Bun.spawnSync(['mkfifo', orders])
  const p = Bun.spawn([bin, '-c', 'exec 3<&0 4<>"$ORDERS"; while read -r line <&4; do eval "$line"; done', ...argv], {
    cwd: home, env: { PATH: `${join(home, 'bin')}:${process.env.PATH}`, HOME: home, ORDERS: orders, ...extra }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })
  cleanups.push(() => { Bun.spawnSync(['pkill', '-9', '-P', String(p.pid)]); p.kill('SIGKILL') })
  let n = 0
  return {
    p,
    order: (line: string) => Bun.spawnSync(['sh', '-c', 'printf "%s\\n" "$1" > "$2"', 'sh', line, orders]),
    /** Runs the hook in this session, and waits for it. */
    hook: async (state: string, input = '{}') => {
      const f = join(home, `hook-${++n}`)
      writeFileSync(f, input)
      Bun.spawnSync(['sh', '-c', 'printf "%s\\n" "$1" > "$2"', 'sh', `"${HOOK}" ${state} < "${f}" > "${f}.out" 2>&1; echo $? > "${f}.rc"`, orders])
      await until(() => existsSync(`${f}.rc`) && readFileSync(`${f}.rc`, 'utf8') !== '')
      return { rc: readFileSync(`${f}.rc`, 'utf8').trim(), out: readFileSync(`${f}.out`, 'utf8') }
    },
    turn: () => readTurn(join(home, '.claude', 'channels', 'turn-state'), p.pid),
  }
}

async function until<T>(probe: () => T | undefined | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = probe()
    if (v) return v
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`)
    await Bun.sleep(25)
  }
}

test('turn-state hook: it names a message put into the running turn, and not one that opened a turn', async () => {
  const c = claude(tmp())
  const [opens, lands, next] = [typed(601, 501), tap('2', 502), tap('3', 503)]
  const quiet = { rc: '0', out: '' }
  expect(await c.hook('busy', submit('A', opens.event))).toEqual(quiet)
  expect(c.turn()).toMatchObject({ state: 'busy', mid: [] })
  expect(await c.hook('busy', submit('A', lands.event))).toEqual(quiet)
  expect(c.turn()!.mid).toEqual([`502|${lands.event.meta.ts}`])
  expect(await c.hook('idle')).toEqual(quiet)
  expect(c.turn()).toMatchObject({ state: 'idle', mid: [`502|${lands.event.meta.ts}`] })
  // The next turn, opened by one that waited for the last to end.
  await c.hook('busy', submit('B', next.event))
  expect(c.turn()!.mid).toEqual([`502|${lands.event.meta.ts}`])
  // Text in a message that looks like a tag is not one.
  await c.hook('busy', submit('B', { content: '<channel source="telegram" message_id="9" ts="x">', meta: { user: 'x' } }))
  await c.hook('busy', submit('B'))
  expect(c.turn()!.mid).toEqual([`502|${lands.event.meta.ts}`])
  // An interrupt's hook that runs after the next turn has begun does not end that turn.
  await c.hook('busy', submit('C'))
  await c.hook('idle', '{"prompt_id": "B", "hook_event_name": "Interrupt"}')
  expect(c.turn()!.state).toBe('busy')
  await c.hook('idle', '{"prompt_id": "C", "hook_event_name": "Stop"}')
  expect(c.turn()!.state).toBe('idle')
  await c.hook('busy', submit('C'))
  // Input it cannot read changes nothing and blocks nothing.
  expect(await c.hook('busy', 'not json')).toEqual(quiet)
  expect(await c.hook('nonsense')).toEqual(quiet)
  expect(c.turn()).toMatchObject({ state: 'busy' })
  await c.hook('end')
  expect(c.turn()).toBeUndefined()
}, 30_000)

test('turn-state hook: hooks that run at once each keep what the others wrote', async () => {
  const c = claude(tmp())
  await c.hook('busy', submit('A'))
  const all = Array.from({ length: 8 }, (_, i) => tap(String(i), 600 + i))
  await Promise.all(all.map(a => c.order(`"${HOOK}" busy <<< '${submit('A', a.event)}' &`)))
  await until(() => c.turn()!.mid.length === 8)
  expect(c.turn()!.mid.sort()).toEqual(all.map(a => `${a.event.meta.message_id}|${a.event.meta.ts}`))
}, 30_000)

// --- end to end: the real server and the real hook under one `claude`, and a stub Telegram -------

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const CHAT = { id: Number(GROUP), type: 'supergroup', title: 'FLEET', is_forum: true }

function stubTelegram() {
  const updates: unknown[] = []
  let next = 1
  let sent = 20000
  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    async fetch(req) {
      const reply = (result: unknown) => Response.json({ ok: true, result })
      const body = await req.json().catch(() => ({})) as { text?: string }
      switch (new URL(req.url).pathname.split('/').pop()) {
        case 'getMe': return reply({ id: BOT, is_bot: true, first_name: 'Vera', username: 'MK_VeraBot', can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false })
        case 'getUpdates': {
          const batch = updates.splice(0)
          if (batch.length === 0) await Bun.sleep(50)
          return reply(batch)
        }
        case 'sendMessage': return reply({ message_id: ++sent, date: 1, chat: CHAT, text: body.text })
      }
      return reply(true)
    },
  })
  cleanups.push(() => server.stop(true))
  const him = { id: MONTY, is_bot: false, first_name: 'Monty' }
  const question = (message_id: number, author = BOT) => ({ message_id, date: 1, message_thread_id: 40, chat: CHAT, from: { id: author, is_bot: true, first_name: 'V', username: author === BOT ? 'MK_VeraBot' : 'MK_PageBot' }, text: 'Shall I delete it?', reply_markup: { inline_keyboard: [[{ text: 'Yes', callback_data: 'delete:a' }]] } })
  return {
    url: `http://127.0.0.1:${server.port}`,
    tap: (id: string, on: number, user = him) => updates.push({ update_id: next++, callback_query: { id, from: user, chat_instance: 'x', data: 'delete:a', message: question(on) } }),
    reply: (message_id: number, on: number, user = him, author = BOT) => updates.push({ update_id: next++, message: { message_id, date: 1798700000, message_thread_id: 40, is_topic_message: true, chat: CHAT, from: user, text: 'yes', reply_to_message: question(on, author) } }),
    post: (message_id: number, text: string) => updates.push({ update_id: next++, message: { message_id, date: 1798700000, message_thread_id: 40, is_topic_message: true, chat: CHAT, from: him, text } }),
  }
}

function session(api: string, sw: string | undefined, server = join(import.meta.dir, 'server.ts')) {
  const home = tmp()
  const state = join(home, 'telegram-vera')
  for (const d of [state, join(home, 'bin'), join(home, 'tee')]) mkdirSync(d)
  writeFileSync(join(state, 'access.json'), JSON.stringify({ dmPolicy: 'allowlist', allowFrom: [String(MONTY)], pending: {}, groups: { [GROUP]: { requireMention: false, allowFrom: [], threads: { '40': { requireMention: false } } } } }))
  if (sw !== undefined) writeFileSync(join(state, SWITCH_FILE), sw)
  for (const name of ['monty-reactions', 'fleet-andon', 'tail-fleet-posts', 'promise-store', 'dispatch']) writeFileSync(join(home, 'bin', name), '#!/bin/sh\nexit 0\n')
  writeFileSync(join(home, 'bin', 'resolve-monty-tz'), '#!/bin/sh\necho America/Chicago\n')
  for (const name of ['monty-reactions', 'fleet-andon', 'tail-fleet-posts', 'promise-store', 'dispatch', 'resolve-monty-tz']) chmodSync(join(home, 'bin', name), 0o755)
  // `new Date()` stands still, so two servers' events can be compared byte for byte. Date.now() runs.
  writeFileSync(join(home, 'still.ts'), 'const D = Date; globalThis.Date = new Proxy(D, { construct: (_, a) => a.length ? new D(...a as [number]) : new D(1798700000123) })\n')
  const c = claude(home, ['--dangerously-load-development-channels', 'server:telegram'], {
    AGENT_CLASS: 'Vera', CLAUDE_PROJECT_DIR: home, TELEGRAM_STATE_DIR: state, TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_API_ROOT: api, TELEGRAM_TEE_DIR: join(home, 'tee'),
    MONTY_REACTIONS_BIN: join(home, 'bin', 'monty-reactions'), ALERT_TAP_ANDON: join(home, 'bin', 'fleet-andon'), ALERT_TAP_LOG: join(home, 'taps.jsonl'),
    PAGE_TOPICS_FILE: join(home, 'topics.json'), TAIL_FLEET_POSTS_BIN: join(home, 'bin', 'tail-fleet-posts'), FLEET_HANDOFF_AGENTS: 'Vera Page',
    RESPONDER_OWNERS_FILE: join(home, 'owners.json'), RESPONDER_OWNERS_CHECKOUT: home, TELEGRAM_RESPONDER_LOG: join(home, 'responder.jsonl'),
  })
  let out = ''
  let err = ''
  const pump = async (stream: ReadableStream<Uint8Array>, add: (s: string) => void) => {
    const dec = new TextDecoder()
    for await (const chunk of stream) add(dec.decode(chunk, { stream: true }))
  }
  void pump(c.p.stdout, s => { out += s })
  void pump(c.p.stderr, s => { err += s })
  const send = (msg: object) => { c.p.stdin.write(JSON.stringify(msg) + '\n'); c.p.stdin.flush() }
  const lines = () => out.split('\n').filter(Boolean)
  const events = () => lines().filter(l => l.includes('"notifications/claude/channel"')).map(l => JSON.parse(l).params as ChannelEvent)
  let id = 0
  let started = 0
  return {
    ...c, state, events,
    raw: () => lines().filter(l => l.includes('"method":"notifications/')).join('\n'),
    log: () => { try { return readFileSync(join(state, LOG_FILE), 'utf8').trim().split('\n') } catch { return [] } },
    /** Start the bridge; a second call kills the first, as a reconnect does. */
    bridge: async () => {
      if (started++) c.order('kill -9 $bridge; wait $bridge 2>/dev/null')
      c.order(`"${process.execPath}" --preload "${join(home, 'still.ts')}" "${server}" <&3 & bridge=$!`)
      const mine = ++id
      send({ jsonrpc: '2.0', id: mine, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'mid-task-test', version: '0' } } })
      await until(() => lines().some(l => JSON.parse(l).id === mine))
      send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      await until(() => err.split('telegram channel: polling as').length > started)
    },
    call: async (name: string, args: object) => {
      const mine = ++id
      send({ jsonrpc: '2.0', id: mine, method: 'tools/call', params: { name, arguments: args } })
      return JSON.parse(await until(() => lines().find(l => JSON.parse(l).id === mine))).result as { isError?: boolean; content: Array<{ text: string }> }
    },
    event: (n: number) => until(() => events()[n]),
  }
}

test('mid-task, end to end: a tap and a reply that land mid-turn come again once each, across a bridge restart; an answered one and the others do not', async () => {
  const tg = stubTelegram()
  const s = session(tg.url, '{"enabled": true}')
  await s.hook('busy', submit('A'))
  await s.bridge()
  tg.tap('cb1', 501)
  const one = await s.event(0)
  tg.reply(777, 502)
  const two = await s.event(1)
  tg.tap('cb3', 503)
  const three = await s.event(2)
  // Never these: an ordinary post, a reply to a peer bot's question, another user's tap and reply.
  tg.post(778, 'and another thing?')
  const post = await s.event(3)
  tg.reply(779, 504, undefined, 43)
  tg.tap('cb9', 505, { id: 555, is_bot: false, first_name: 'X' })
  tg.reply(780, 505, { id: 555, is_bot: false, first_name: 'X' })
  for (const e of [one, two, three, post]) await s.hook('busy', submit('A', e))
  expect((await s.call('reply', { chat_id: GROUP, message_thread_id: 40, text: 'Deleted.', reply_to: '503' })).isError).toBeFalsy()
  await s.bridge()
  expect(s.events().filter(e => e.meta.second_copy)).toEqual([])
  await s.hook('idle')
  const again = await until(() => s.events().find(e => e.meta.second_copy))
  expect(again.content).toMatch(/^You were working when this came at \d{1,2}:\d\d[ap]\. If you have already acted on it, do nothing\.\n\n\[button tapped: delete:a\]$/)
  expect(again.meta).toMatchObject({ ...one.meta, second_copy: 'true', answers_message_id: '501' })
  // The copy opens a turn; the other waits for its end.
  await s.hook('busy', submit('B', again))
  await Bun.sleep(2500)
  expect(s.events().filter(e => e.meta.second_copy).length).toBe(1)
  await s.hook('idle')
  const last = await until(() => s.events().filter(e => e.meta.second_copy)[1])
  expect(last.meta).toMatchObject({ ...two.meta, second_copy: 'true', answers_message_id: '502' })
  await s.hook('busy', submit('C', last))
  await s.bridge()
  await s.hook('idle')
  await Bun.sleep(2500)
  expect(s.events().filter(e => e.meta.second_copy).length).toBe(2)
  expect(s.log().map(l => l.replace(/^\S+ /, '')).sort()).toEqual([
    'message=501 tap answers=501 arrived=working again=yes why="the session went idle"',
    'message=503 tap answers=503 arrived=working again=no why="the agent has answered it"',
    'message=777 reply answers=502 arrived=working again=yes why="the session went idle"',
  ])
}, 60_000)

/** The same hour, against one server: every event it hands the session, as bytes. */
async function sameHour(sw: string | undefined, server?: string): Promise<{ raw: string; log: string[] }> {
  const tg = stubTelegram()
  const s = session(tg.url, sw, server)
  await s.hook('busy', submit('A'))
  await s.bridge()
  tg.tap('cb1', 501)
  await s.event(0)
  tg.reply(777, 502)
  await s.event(1)
  tg.post(778, 'and another thing?')
  await s.event(2)
  for (const e of s.events()) await s.hook('busy', submit('A', e))
  await s.call('reply', { chat_id: GROUP, message_thread_id: 40, text: 'Deleted.', reply_to: '502' })
  await s.hook('idle')
  await Bun.sleep(2600)
  tg.reply(779, 503)
  await s.event(3)
  return { raw: s.raw(), log: s.log() }
}

test('mid-task, end to end: with the switch off nothing comes again, and the log counts what would have', async () => {
  const [missing, off, broken] = await Promise.all([undefined, '{"enabled": false}', '{bad'].map(sw => sameHour(sw)))
  expect(missing.raw.split('\n').length).toBe(4)
  expect(missing.raw).not.toContain('second_copy')
  expect(off.raw).toBe(missing.raw)
  expect(broken.raw).toBe(missing.raw)
  for (const r of [missing, off, broken]) {
    expect(r.log.map(l => l.replace(/^\S+ /, ''))).toEqual([
      'message=501 tap answers=501 arrived=working again=no why="the switch is off; it would have been"',
      'message=777 reply answers=502 arrived=working again=no why="the agent has answered it"',
    ])
  }
}, 60_000)

// MID_TASK_LIVE_SERVER names the server.ts of a checkout without this feature.
test.skipIf(!process.env.MID_TASK_LIVE_SERVER)('mid-task, against another checkout: with the switch off, what the session is handed is the same bytes', async () => {
  const [here, live] = await Promise.all([sameHour(undefined), sameHour(undefined, process.env.MID_TASK_LIVE_SERVER)])
  expect(live.log).toEqual([])
  expect(here.log.length).toBe(2)
  expect(here.raw).toBe(live.raw)
  console.log(`${here.raw.split('\n').length} events, ${Buffer.byteLength(here.raw)} bytes, the same from both`)
}, 60_000)
