// The answer at the limit (limit-answer.ts). Brief:
// BRIEF-an-answer-while-we-are-at-the-limit-and-voice-as-words-2026-12-14, part 1.
//
// The transcript rows are shaped on real ones from this fleet's sessions: the
// weekly row is Vera's of 2026-09-10 ("You've hit your weekly limit · resets
// Sep 12 at 2am (America/Chicago)", quotaLimits.rateLimitType seven_day), the
// five-hour row is hers of 2026-12-14. Nothing here posts, spawns or reads a
// token: every dependency is a fake, and the clock is a number.

import { test, expect } from 'bun:test'
import { mkdtempSync, writeFileSync, utimesSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  answerAtLimit, limitRows, resetFromText, untilPhrase, limitMessage, transcriptDir, readTails, owesAnswer,
  LimitAnswers, TopicOuts, LIMIT_WATCH_MS, MOST_QUIET_MS, NO_RESET_QUIET_MS, type LimitDeps, type LimitPost,
} from './limit-answer.ts'

const ZONE = 'America/Chicago'
// Monday 2026-12-14, 6:05a in Chicago.
const T0 = Date.parse('2026-12-14T12:05:22.000Z')
const iso = (t: number) => new Date(t).toISOString()

function row(at: number, opts: { text?: string; resetsAt?: number; type?: string; quota?: boolean; error?: string } = {}): string {
  const quota = opts.quota === false ? {} : {
    quotaLimits: { status: 'rejected', ...(opts.resetsAt !== undefined ? { resetsAt: opts.resetsAt / 1000 } : {}), rateLimitType: opts.type ?? 'seven_day', overageStatus: 'rejected', isUsingOverage: false },
  }
  return JSON.stringify({
    type: 'assistant', timestamp: iso(at), isApiErrorMessage: true, error: opts.error ?? 'rate_limit', apiErrorStatus: 429,
    message: { role: 'assistant', content: [{ type: 'text', text: opts.text ?? "You've hit your weekly limit" }] },
    ...quota,
  })
}

// Saturday 2026-12-19 9:00a Chicago, and the same morning's 9:00a.
const SATURDAY_9A = Date.parse('2026-12-19T15:00:00.000Z')
const TODAY_9A = Date.parse('2026-12-14T15:00:00.000Z')
const WEEKLY = (at: number) => row(at, { text: "You've hit your weekly limit · resets Dec 19 at 9am (America/Chicago)", resetsAt: SATURDAY_9A })
const WEEKLY_NO_RESET = (at: number) => row(at, { text: "You've hit your weekly limit" })
const FIVE_HOUR = (at: number) => row(at, { text: "You've hit your 5-hour limit · resets 9am (America/Chicago)", resetsAt: TODAY_9A, type: 'five_hour' })

type Rig = {
  deps: LimitDeps
  clock: { t: number }
  posts: Array<{ chat_id: string; text: string; thread_id: number | undefined; reply_to: number }>
  queued: Array<{ subject: string; body: string }>
  transcript: { text: string }
  outs: TopicOuts
  errs: string[]
}

function rig(over: Partial<LimitDeps> = {}): Rig {
  const clock = { t: T0 }
  const posts: Rig['posts'] = []
  const queued: Rig['queued'] = []
  const transcript = { text: '' }
  const errs: string[] = []
  const outs = new TopicOuts(() => clock.t)
  const deps: LimitDeps = {
    agent: 'Vera',
    now: () => clock.t,
    sleep: async ms => { clock.t += ms },
    tails: () => [transcript.text],
    agentPosted: (c, th, at) => outs.since(c, th, at),
    said: new LimitAnswers(),
    zone: async () => ZONE,
    queue: async (subject, body) => { queued.push({ subject, body }); return { rc: 0, stderr: '' } },
    post: async (chat_id, text, thread_id, reply_to) => { posts.push({ chat_id, text, thread_id, reply_to }) },
    stderr: l => { errs.push(l) },
    ...over,
  }
  return { deps, clock, posts, queued, transcript, outs, errs }
}

const POST: LimitPost = { chat_id: '-1001', thread_id: 2954, message_id: 10635, ts: iso(T0), responder: 'Vera' }

// --- The weekly refusal, first: with and without a reset time -----------------

test('limit: a weekly refusal with a reset on another day is answered with the day, as a reply in the same topic', async () => {
  const r = rig()
  r.transcript.text = WEEKLY(T0 + 400) + '\n'
  expect(await answerAtLimit(r.deps, POST)).toBe('said')
  expect(r.posts).toEqual([{
    chat_id: '-1001', thread_id: 2954, reply_to: 10635,
    text: "I can't answer until Saturday at 9:00a: we've used up our shared Claude limit. I have your message and I'll answer it then.",
  }])
})

test('limit: a weekly refusal with no reset time leaves the time out', async () => {
  const r = rig()
  r.transcript.text = WEEKLY_NO_RESET(T0 + 400) + '\n'
  expect(await answerAtLimit(r.deps, POST)).toBe('said')
  expect(r.posts.map(p => p.text)).toEqual(["I can't answer until our shared Claude limit resets. I have your message and I'll answer it then."])
})

test('limit: a refusal that resets the same day is answered with the time alone, in his form', async () => {
  const r = rig()
  r.transcript.text = FIVE_HOUR(T0 + 400) + '\n'
  expect(await answerAtLimit(r.deps, POST)).toBe('said')
  expect(r.posts[0].text).toBe("I can't answer until 9:00a: we've used up our shared Claude limit. I have your message and I'll answer it then.")
})

// --- How it tells --------------------------------------------------------------

test('limit: the reset time is quotaLimits.resetsAt before the text, and the text when the row has no quotaLimits', () => {
  // The text says 2am; quotaLimits says Saturday 9:00a. quotaLimits wins.
  const both = limitRows(row(T0, { text: "You've hit your weekly limit · resets Dec 16 at 2am (America/Chicago)", resetsAt: SATURDAY_9A }))
  expect(both).toEqual([{ at: T0, resetsAt: SATURDAY_9A }])
  // The real weekly wording, with no quotaLimits on the row.
  const textOnly = limitRows(row(T0, { text: "You've hit your weekly limit · resets Dec 19 at 9am (America/Chicago)", quota: false }))
  expect(textOnly).toEqual([{ at: T0, resetsAt: SATURDAY_9A }])
  // A time with no day is the next such time after the row.
  expect(resetFromText("You've hit your session limit · resets 4:50am (America/Chicago)", T0)).toBe(Date.parse('2026-12-15T10:50:00.000Z'))
  expect(resetFromText("You've hit your 5-hour limit · resets 9am (America/Chicago)", T0)).toBe(TODAY_9A)
  // A day already past this year is next year's.
  expect(resetFromText("You've hit your weekly limit · resets Jan 2 at 2am (America/Chicago)", T0)).toBe(Date.parse('2027-01-02T08:00:00.000Z'))
  expect(resetFromText("You've hit your weekly limit", T0)).toBeUndefined()
  expect(resetFromText('resets 9am (Not/AZone)', T0)).toBeUndefined()
})

test('limit: only a usage-limit refusal counts: another 429, another error and a row of chat are no refusal', () => {
  const chat = JSON.stringify({ type: 'assistant', timestamp: iso(T0), message: { content: [{ type: 'text', text: 'He asked about "rate_limit" and I said You\'ve hit your weekly limit' }] } })
  const other429 = row(T0, { text: 'API Error: 429 too many requests', quota: false })
  const overloaded = row(T0, { text: "You've hit your weekly limit", error: 'overloaded' })
  expect(limitRows([chat, other429, overloaded, 'not json "rate_limit"', ''].join('\n'))).toEqual([])
})

test('limit: the day is said by how far off it is', () => {
  expect(untilPhrase(TODAY_9A, T0, ZONE)).toBe('9:00a')
  expect(untilPhrase(SATURDAY_9A, T0, ZONE)).toBe('Saturday at 9:00a')
  // Tomorrow 12:30a Chicago is another day, though under 24 hours off.
  expect(untilPhrase(Date.parse('2026-12-15T06:30:00.000Z'), T0, ZONE)).toBe('Tuesday at 12:30a')
  // A week out is the same weekday as today, so it carries its date.
  expect(untilPhrase(Date.parse('2026-12-21T21:15:00.000Z'), T0, ZONE)).toBe('Monday 12/21 at 3:15p')
  // No reset, or one not ahead of now: no time.
  expect(untilPhrase(undefined, T0, ZONE)).toBeUndefined()
  expect(untilPhrase(T0 - 1, T0, ZONE)).toBeUndefined()
})

test('limit: a reset time already past is left out of the answer', async () => {
  const r = rig()
  r.transcript.text = row(T0 + 400, { resetsAt: T0 - 60_000 }) + '\n'
  expect(await answerAtLimit(r.deps, POST)).toBe('said')
  expect(r.posts[0].text).toBe(limitMessage(undefined, true))
})

test('limit: a refusal that lands within the minute is seen, and the watch ends at the minute', async () => {
  const late = rig()
  const sleeps: number[] = []
  late.deps.sleep = async ms => {
    sleeps.push(ms)
    late.clock.t += ms
    if (late.clock.t - T0 >= 30_000 && !late.transcript.text) late.transcript.text = WEEKLY(late.clock.t - 100) + '\n'
  }
  expect(await answerAtLimit(late.deps, POST)).toBe('said')
  expect(late.clock.t - T0).toBe(30_000)

  const never = rig()
  expect(await answerAtLimit(never.deps, POST)).toBe('no-limit')
  expect(never.clock.t - T0).toBe(LIMIT_WATCH_MS)
  expect(never.posts).toEqual([])
  expect(never.queued).toEqual([])
})

// --- Never ---------------------------------------------------------------------

test('limit: a limit row older than his message proves nothing', async () => {
  const r = rig()
  r.transcript.text = WEEKLY(T0 - 1_000) + '\n'
  expect(await answerAtLimit(r.deps, POST)).toBe('no-limit')
  expect(r.posts).toEqual([])
})

test('limit: never when the agent did answer', async () => {
  const r = rig()
  r.transcript.text = WEEKLY(T0 + 400) + '\n'
  // The agent's reply reached the post log, in this topic, after the delivery.
  r.outs.wrap(() => {})({ dir: 'out', chat_id: '-1001', thread_id: 2954, message_id: 10636 })
  expect(await answerAtLimit(r.deps, POST)).toBe('answered')
  expect(r.posts).toEqual([])
  expect(r.queued).toEqual([])

  // A post of the agent's in another topic, or before the delivery, is no answer.
  const other = rig()
  other.transcript.text = WEEKLY(T0 + 400) + '\n'
  other.clock.t = T0 - 5_000
  other.outs.wrap(() => {})({ dir: 'out', chat_id: '-1001', thread_id: 2954, message_id: 10600 })
  other.clock.t = T0
  other.outs.wrap(() => {})({ dir: 'out', chat_id: '-1001', thread_id: 39, message_id: 10636 })
  other.outs.wrap(() => {})({ dir: 'in', chat_id: '-1001', thread_id: 2954, message_id: 10637 })
  expect(await answerAtLimit(other.deps, POST)).toBe('said')
})

test('limit: never for a message this bot does not owe an answer to', async () => {
  for (const responder of ['Brody', 'none-ruled', 'unknown', 'everyone', undefined]) {
    const r = rig({ agent: 'Grady' })
    r.transcript.text = WEEKLY(T0 + 400) + '\n'
    expect(await answerAtLimit(r.deps, { ...POST, responder })).toBe('not-owed')
    expect(r.posts).toEqual([])
    expect(r.queued).toEqual([])
  }
  // Tagged with another agent, each owes one. His @everyone is answered by one bot: Vera's.
  expect(owesAnswer('Vera,Grady', 'Grady')).toBe(true)
  expect(owesAnswer('everyone', 'Vera')).toBe(true)
  // A bridge that could not verify its agent's name owes nothing.
  expect(owesAnswer('Vera', '<Agent>')).toBe(false)
})

// --- Once per topic --------------------------------------------------------------

test('limit: five messages in a row in one topic get one answer, another topic gets its own, and after the reset it may answer again', async () => {
  const r = rig()
  for (let i = 0; i < 5; i++) {
    r.transcript.text += FIVE_HOUR(r.clock.t + 400) + '\n'
    await answerAtLimit(r.deps, { ...POST, message_id: 10635 + i })
    r.clock.t += 10_000
  }
  expect(r.posts.map(p => p.reply_to)).toEqual([10635])
  // Each of the five is in the agent's queue all the same.
  expect(r.queued.length).toBe(5)

  r.transcript.text += FIVE_HOUR(r.clock.t + 400) + '\n'
  expect(await answerAtLimit(r.deps, { ...POST, thread_id: 39, message_id: 10650 })).toBe('said')
  expect(r.posts.map(p => [p.thread_id, p.reply_to])).toEqual([[2954, 10635], [39, 10650]])

  // Past 9:00a, a new refusal in the first topic is a new limit.
  r.clock.t = TODAY_9A + 60_000
  r.transcript.text += WEEKLY(r.clock.t + 400) + '\n'
  expect(await answerAtLimit(r.deps, { ...POST, message_id: 10700 })).toBe('said')
  expect(r.posts.length).toBe(3)
})

test('limit: with no reset time one answer covers the topic for an hour', async () => {
  const r = rig()
  r.transcript.text = WEEKLY_NO_RESET(T0 + 400) + '\n'
  expect(await answerAtLimit(r.deps, POST)).toBe('said')
  r.clock.t = T0 + NO_RESET_QUIET_MS - 60_000
  r.transcript.text += WEEKLY_NO_RESET(r.clock.t + 400) + '\n'
  expect(await answerAtLimit(r.deps, { ...POST, message_id: 10640 })).toBe('already-said')
  r.clock.t = T0 + NO_RESET_QUIET_MS + 60_000
  r.transcript.text += WEEKLY_NO_RESET(r.clock.t + 400) + '\n'
  expect(await answerAtLimit(r.deps, { ...POST, message_id: 10641 })).toBe('said')
})

test('limit: a limit that lasts days is answered again after a few hours, not only once until the reset', async () => {
  const r = rig()
  r.transcript.text = WEEKLY(T0 + 400) + '\n'
  expect(await answerAtLimit(r.deps, POST)).toBe('said')
  r.clock.t = T0 + MOST_QUIET_MS - 60_000
  r.transcript.text += WEEKLY(r.clock.t + 400) + '\n'
  expect(await answerAtLimit(r.deps, { ...POST, message_id: 10640 })).toBe('already-said')
  r.clock.t = T0 + MOST_QUIET_MS + 60_000
  r.transcript.text += WEEKLY(r.clock.t + 400) + '\n'
  expect(await answerAtLimit(r.deps, { ...POST, message_id: 10641 })).toBe('said')
})

test('limit: an answer that did not go out covers nothing, so his next post gets one', async () => {
  const r = rig()
  const { post } = r.deps
  r.deps.post = async () => { throw new Error('Telegram refused it') }
  r.transcript.text = WEEKLY(T0 + 400) + '\n'
  expect(await answerAtLimit(r.deps, POST)).toBe('failed')
  r.deps.post = post
  r.clock.t = T0 + 120_000
  r.transcript.text += WEEKLY(r.clock.t + 400) + '\n'
  expect(await answerAtLimit(r.deps, { ...POST, message_id: 10640 })).toBe('said')
})

// --- Never claims more than it knows ----------------------------------------------

test('limit: the post is written to the agent\'s own queue before the word is given, with its topic, id and time', async () => {
  const order: string[] = []
  const r = rig()
  const { queue, post } = r.deps
  r.deps.queue = async (s, b) => { order.push('queue'); return queue(s, b) }
  r.deps.post = async (...a) => { order.push('post'); return post(...a) }
  r.transcript.text = WEEKLY(T0 + 400) + '\n'
  await answerAtLimit(r.deps, POST)
  expect(order).toEqual(['queue', 'post'])
  expect(r.queued[0].subject).toContain('10635')
  expect(r.queued[0].body).toContain('- chat_id: -1001')
  expect(r.queued[0].body).toContain('- thread_id: 2954')
  expect(r.queued[0].body).toContain('- message_id: 10635')
  expect(r.queued[0].body).toContain(`- posted: ${iso(T0)}`)
  expect(r.queued[0].body).toContain('Saturday at 9:00a')
})

test('limit: when the queue write fails the answer gives no word for the agent', async () => {
  for (const queue of [async () => ({ rc: 7, stderr: 'refused the sender identity' }), async () => { throw new Error('spawn failed') }] as Array<LimitDeps['queue']>) {
    const r = rig({ queue })
    r.transcript.text = WEEKLY(T0 + 400) + '\n'
    expect(await answerAtLimit(r.deps, POST)).toBe('said')
    expect(r.posts[0].text).toBe("I can't answer until Saturday at 9:00a: we've used up our shared Claude limit.")
    expect(r.errs.join('')).toContain("not written to Vera's queue")
  }
})

// --- Never in the way ---------------------------------------------------------------

test('limit: any failure inside it is logged and swallowed', async () => {
  const boom = () => { throw new Error('boom') }
  const cases: Array<Partial<LimitDeps>> = [
    { tails: boom },
    { agentPosted: boom },
    { zone: async () => boom() },
    { post: async () => boom() },
    { sleep: async () => boom() },
  ]
  for (const over of cases) {
    const r = rig(over)
    if (!over.sleep) r.transcript.text = WEEKLY(T0 + 400) + '\n'
    expect(await answerAtLimit(r.deps, POST)).toBe('failed')
    expect(r.errs.join('')).toContain('limit answer failed (delivery unaffected)')
  }
})

test('limit: the bridge does not wait for it, and posts through its own logged path', () => {
  const src = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  expect(src).toContain('void answerAtLimit(limitDeps, ')
  expect(src).not.toMatch(/await answerAtLimit\(/)
  // The watch starts after the event is handed to the session, never before.
  expect(src.indexOf('void answerAtLimit(limitDeps, ')).toBeGreaterThan(src.indexOf('failed to deliver inbound to Claude'))
  // Its post is on the post log, so the agent's own later answer and the next watch both see it.
  const deps = src.slice(src.indexOf('const limitDeps: LimitDeps = {'), src.indexOf('async function handleInbound('))
  expect(deps).toContain('safeTee(tee, outEntry(')
  expect(deps).toContain("'dispatch', 'send', '--to', `agent:${ACCESS_AGENT}`, '--from', ACCESS_AGENT")
  expect(src).toContain('const tee = topicOuts.wrap(')
})

// --- Whose transcript ------------------------------------------------------------------

test('limit: the transcripts read are this session\'s own, written since the delivery, and only their tails', () => {
  expect(transcriptDir({}, '/Users/monty/.agents/Vera', '/Users/monty')).toBe('/Users/monty/.claude/projects/-Users-monty--agents-Vera')
  expect(transcriptDir({ CLAUDE_PROJECT_DIR: '/Users/monty/.agents/Grady' }, '/elsewhere', '/Users/monty')).toBe('/Users/monty/.claude/projects/-Users-monty--agents-Grady')

  const dir = mkdtempSync(join(tmpdir(), 'limit-tails-'))
  const now = Date.now()
  writeFileSync(join(dir, 'live.jsonl'), 'x'.repeat(5000) + '\n' + WEEKLY(now) + '\n')
  writeFileSync(join(dir, 'old.jsonl'), WEEKLY(now) + '\n')
  utimesSync(join(dir, 'old.jsonl'), new Date(now - 3_600_000), new Date(now - 3_600_000))
  writeFileSync(join(dir, 'notes.txt'), WEEKLY(now) + '\n')
  const tails = readTails(dir, now - 60_000, 1024)
  expect(tails.length).toBe(1)
  // 1024 bytes of a file over 5000: the end of it, never the whole.
  expect(Buffer.byteLength(tails[0])).toBeLessThanOrEqual(1024 + 3)
  expect(tails[0].length).toBeGreaterThan(1000)
  expect(limitRows(tails[0]).length).toBe(1)
  // A directory that is not there throws, which answerAtLimit swallows.
  expect(() => readTails(join(dir, 'missing'), 0)).toThrow()
})

// --- End to end: the real bridge, a stub Telegram, a fake transcript and a fake dispatch ---

import { afterAll } from 'bun:test'
import { mkdirSync, appendFileSync, existsSync, chmodSync } from 'fs'

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const GROUP = '-1004286764447'
const MONTY = 6324582303
const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups) c() })

async function until<T>(probe: () => T | undefined | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = probe()
    if (v) return v
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`)
    await Bun.sleep(25)
  }
}

function startStub() {
  const updates: unknown[] = []
  const sent: Array<{ text: string; message_thread_id?: number; reply_parameters?: { message_id: number } }> = []
  let next = 1
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(new URL(req.url).pathname)
      const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
      if (!m || m[1] !== TOKEN) return new Response('{"ok":false,"error_code":404,"description":"Not Found"}', { status: 404 })
      switch (m[2]) {
        case 'getMe':
          return reply({ ok: true, result: { id: 42, is_bot: true, first_name: 'Vera', username: 'MK_VeraBot', can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false } })
        case 'getUpdates': {
          const batch = updates.splice(0)
          if (batch.length === 0) await Bun.sleep(100)
          return reply({ ok: true, result: batch })
        }
        case 'sendMessage': {
          const body = await req.json() as (typeof sent)[number]
          sent.push(body)
          return reply({ ok: true, result: { message_id: 20000 + sent.length, date: Math.floor(Date.now() / 1000), chat: { id: Number(GROUP), type: 'supergroup' }, text: body.text } })
        }
      }
      return reply({ ok: true, result: true })
    },
  })
  cleanups.push(() => server.stop(true))
  return {
    url: `http://127.0.0.1:${server.port}`,
    sent,
    post: (message_id: number, thread: number, text: string) => {
      updates.push({
        update_id: next++,
        message: {
          message_id, date: Math.floor(Date.now() / 1000), message_thread_id: thread, is_topic_message: true, text,
          chat: { id: Number(GROUP), type: 'supergroup', title: 'FLEET', is_forum: true }, from: { id: MONTY, is_bot: false, first_name: 'Monty' },
          reply_to_message: { message_id: thread, date: 1, chat: { id: Number(GROUP), type: 'supergroup' }, forum_topic_created: { name: 't', icon_color: 1 } },
        },
      })
    },
  }
}

/** Vera's bridge, present in topics 40, 41 and 42, in a home of its own: its transcripts and its `dispatch` are this test's. */
function startVera(apiRoot: string) {
  const home = mkdtempSync(join(tmpdir(), 'limit-e2e-'))
  const state = join(home, 'telegram-vera')
  const project = join(home, 'agent-home')
  for (const d of [state, project, join(home, 'bin'), join(home, 'tee')]) mkdirSync(d)
  const transcripts = transcriptDir({ CLAUDE_PROJECT_DIR: project }, '', home)
  mkdirSync(transcripts, { recursive: true })
  writeFileSync(join(state, 'access.json'), JSON.stringify({
    dmPolicy: 'allowlist', allowFrom: [String(MONTY)], pending: {},
    groups: { [GROUP]: { requireMention: false, allowFrom: [], threads: { '40': { requireMention: false }, '41': { requireMention: false }, '42': { requireMention: false } } } },
  }))
  const checkout = join(home, 'agents-checkout')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  writeFileSync(join(checkout, 'owners.json'), JSON.stringify({ chat_id: GROUP, topics: {} }))
  const queue = join(home, 'dispatched.txt')
  const scripts: Array<[string, string]> = [
    ['monty-reactions', 'cat > /dev/null'], ['fleet-andon', 'echo \'{"found":false}\''], ['tail-fleet-posts', 'exit 0'],
    ['resolve-monty-tz', 'echo America/Chicago'], ['promise-store', 'exit 0'],
    // The fake dispatch: what it was called with and handed, one item after another.
    ['dispatch', `{ echo "ARGS $*"; cat; echo END; } >> "${queue}"`],
  ]
  for (const [name, body] of scripts) {
    writeFileSync(join(home, 'bin', name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(home, 'bin', name), 0o755)
  }
  const p = Bun.spawn([process.execPath, join(import.meta.dir, 'server.ts')], {
    cwd: home,
    env: {
      PATH: `${join(home, 'bin')}:/usr/bin:/bin`,
      HOME: home,
      AGENT_CLASS: 'Vera',
      CLAUDE_PROJECT_DIR: project,
      TELEGRAM_STATE_DIR: state,
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_CHANNEL_ROLE: 'poll',
      TELEGRAM_API_ROOT: apiRoot,
      TELEGRAM_TEE_DIR: join(home, 'tee'),
      MONTY_REACTIONS_BIN: join(home, 'bin', 'monty-reactions'),
      ALERT_TAP_ANDON: join(home, 'bin', 'fleet-andon'),
      ALERT_TAP_LOG: join(home, 'alert-taps.jsonl'),
      PAGE_TOPICS_FILE: join(home, 'topics.json'),
      TAIL_FLEET_POSTS_BIN: join(home, 'bin', 'tail-fleet-posts'),
      FLEET_HANDOFF_AGENTS: 'Vera Werner Maya Taiichi Grady Brody Page',
      RESPONDER_OWNERS_FILE: join(checkout, 'owners.json'),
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
  const messages = () => out.split('\n').filter(Boolean).map(l => JSON.parse(l))
  const send = (msg: object) => { p.stdin.write(JSON.stringify(msg) + '\n'); p.stdin.flush() }
  let id = 10
  return {
    stderr: () => err,
    event: (mid: number) => until(() => messages().find(m => m.method === 'notifications/claude/channel' && m.params.meta?.message_id === String(mid))?.params),
    /** A refusal lands in the session's transcript, as the client writes one. */
    refused: (line: string) => appendFileSync(join(transcripts, 'session.jsonl'), line + '\n'),
    // Whole items only: one still being written has no END yet.
    dispatched: () => (existsSync(queue) ? readFileSync(queue, 'utf8').split('END\n').slice(0, -1) : []),
    reply: async (args: Record<string, unknown>) => {
      const rid = ++id
      send({ jsonrpc: '2.0', id: rid, method: 'tools/call', params: { name: 'reply', arguments: { chat_id: GROUP, ...args } } })
      return (await until(() => messages().find(m => m.id === rid))).result
    },
    start: async () => {
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'limit-test', version: '0' } } })
      await until(() => messages().find(m => m.id === 1))
      send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      await until(() => err.includes('polling as @'))
    },
    kill: () => p.kill('SIGKILL'),
  }
}

const SAID = /^I can't answer until \w+day at \d{1,2}:\d{2}[ap]: we've used up our shared Claude limit\. I have your message and I'll answer it then\.$/
/** A weekly refusal written now, resetting three days from now. */
const weeklyNow = () => row(Date.now(), { text: "You've hit your weekly limit", resetsAt: (Math.floor(Date.now() / 1000) + 3 * 86_400) * 1000 })

test('limit, end to end: 12-14 again. His post is delivered, the session is refused, and the bridge answers once in that topic and queues each post for the agent', async () => {
  const stub = startStub()
  const vera = startVera(stub.url)
  await vera.start()

  stub.post(10635, 40, 'Vera, are you there? Is anybody there?')
  expect((await vera.event(10635)).meta.responder).toBe('Vera')
  vera.refused(weeklyNow())
  await until(() => stub.sent.length === 1)
  expect(stub.sent[0].text).toMatch(SAID)
  expect(stub.sent[0].message_thread_id).toBe(40)
  expect(stub.sent[0].reply_parameters?.message_id).toBe(10635)
  const [item] = vera.dispatched()
  expect(item).toContain('ARGS send --to agent:Vera --from Vera --tier 2 --subject ')
  expect(item).toContain('- message_id: 10635')
  expect(item).toContain('- thread_id: 40')

  // His next post in the same topic: queued for her, and not answered again.
  stub.post(10636, 40, 'Hello?')
  await vera.event(10636)
  vera.refused(weeklyNow())
  await until(() => vera.dispatched().length === 2)
  expect(vera.dispatched()[1]).toContain('- message_id: 10636')
  await Bun.sleep(300)
  expect(stub.sent.length).toBe(1)
  vera.kill()
}, 40_000)

test('limit, end to end: where the agent answers, and where the only refusal is older than his post, the bridge says nothing', async () => {
  const stub = startStub()
  const vera = startVera(stub.url)
  await vera.start()

  // Topic 41: she answers, and a refusal comes after her answer.
  stub.post(10640, 41, 'Vera, what is open?')
  await vera.event(10640)
  expect((await vera.reply({ text: 'Two things, both with Page.', message_thread_id: 41, reply_to: '10640' })).isError).toBeFalsy()
  vera.refused(weeklyNow())

  // Topic 42: the only refusals on file are older than his post.
  stub.post(10650, 42, 'Vera, and the budget?')
  await vera.event(10650)
  vera.refused(row(Date.now() - 3_600_000, { text: "You've hit your weekly limit", resetsAt: Date.now() + 86_400_000 }))

  // Over two rounds of the watch.
  await Bun.sleep(5_000)
  expect(stub.sent.map(s => s.text)).toEqual(['Two things, both with Page.'])
  expect(vera.dispatched()).toEqual([])
  vera.kill()
}, 40_000)
