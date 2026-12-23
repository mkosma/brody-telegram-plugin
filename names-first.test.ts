/**
 * The agent's name opens its post where more than one agent talks
 * (names-first.ts), and the send paths that put it there (outbound.ts,
 * runReply and runEditMessage).
 *
 * Brief: agents/Grady/design/BRIEF-names-first-and-pages-notes-2026-12-22, part 1.
 * Nothing here calls Telegram. The real server.ts is run over a stub Bot API in
 * post-notes.test.ts, "end to end, name".
 */

import { test, expect } from 'bun:test'
import { anotherAgentPosted, nameFor, OWN_TOPIC_MS, type NameDeps } from './names-first.ts'
import replay from './names-first.replay.json'
import { MAX_CHUNK_LIMIT, opensWithName, runEditMessage, runReply, type EditDeps, type NotePost, type ReplyDeps } from './outbound.ts'
import { RECENT_MS, type LogRecord } from './post-notes.ts'
import { ACCESS_TIMEOUT_MS, parseOwners } from './responder.ts'

const GROUP = '-1004286764447'
const DM = '8123456789'
const NOW = Date.parse('2026-12-23T18:00:00Z')
const MIN = 60_000
const HOUR = 60 * MIN
const OWN = 1656
const VERAS = 1660
const OPEN = 1879
const NOBODYS = 40

const OWNERS = parseOwners(JSON.stringify({ chat_id: GROUP, topics: {
  [OWN]: { name: 'Grady', owner: 'Grady' }, [VERAS]: { name: 'Vera', owner: 'Vera' }, [OPEN]: { name: 'Alerts resolution', owner: 'Grady', open_to_all: true },
} }))

const bots = (agent: string, thread_id: number | null, at: number, o: Record<string, unknown> = {}): LogRecord =>
  ({ ts: new Date(NOW - at).toISOString(), dir: 'out', chat_id: GROUP, thread_id, message_id: 900, reply_to: null, text: 'a post', edit: false, bot: `MK_${agent}Bot`, ...o })

type Over = Partial<NameDeps> & { log?: LogRecord[] }
function deps(over: Over = {}) {
  const { log, ...rest } = over
  const errs: string[] = []
  const reads: Array<[string, number | undefined]> = []
  return {
    agent: 'Grady', bot: () => 'MK_GradyBot',
    readOwners: async () => OWNERS,
    posts: async (c: string, t: number | undefined) => { reads.push([c, t]); return log ?? [] },
    now: () => NOW,
    stderr: (l: string) => { errs.push(l) },
    ...rest,
    errs, reads,
  }
}
const post = (thread_id: number | undefined = NOBODYS, chat_id = GROUP): NotePost => ({ chat_id, thread_id, text: 'Green.' })
const named = async (log: LogRecord[], thread_id: number | undefined = NOBODYS, over: Over = {}) => (await nameFor(deps({ log, ...over }), post(thread_id))) === 'Grady'

// --- does more than one agent talk here? -------------------------------------------------

test("name first: in another agent's topic always, with no log read", async () => {
  const d = deps()
  expect(await nameFor(d, post(VERAS))).toBe('Grady')
  expect(d.reads).toEqual([])
  // A topic open to all is still its owner's space, for anyone else.
  expect(await nameFor({ ...d, agent: 'Vera', bot: () => 'MK_VeraBot' }, post(OPEN))).toBe('Vera')
  expect(d.reads).toEqual([])
})

test('name first: in a topic with no owner when another agent posted there in the last 24 hours', async () => {
  expect(await named([])).toBe(false)
  expect(await named([bots('Vera', NOBODYS, 23 * HOUR)])).toBe(true)
  expect(await named([bots('Vera', NOBODYS, RECENT_MS + MIN)])).toBe(false)
  // General, which has no thread id.
  expect(await nameFor(deps({ log: [bots('Vera', null, HOUR)] }), { chat_id: GROUP, thread_id: undefined, text: 'x' })).toBe('Grady')
  // Another topic's post, and another group's, are not posts here.
  expect(await named([bots('Vera', 41, HOUR), bots('Vera', NOBODYS, HOUR, { chat_id: '-100999' })])).toBe(false)
})

test("name first: in the agent's own topic only when the last agent to post there, in the last hour, was another", async () => {
  for (const mine of [OWN, OPEN]) {
    expect(await named([], mine)).toBe(false)
    expect(await named([bots('Vera', mine, OWN_TOPIC_MS - MIN)], mine)).toBe(true)
    expect(await named([bots('Vera', mine, OWN_TOPIC_MS + MIN)], mine)).toBe(false)
    // The owner's own next post goes without it, and the next visit brings it back.
    const visited = [bots('Vera', mine, 9 * MIN), bots('Grady', mine, 8 * MIN)]
    expect(await named(visited, mine)).toBe(false)
    expect(await named([...visited, bots('Page', mine, 7 * MIN)], mine)).toBe(true)
    // What does not count as a post does not count as the last one either, whoever's it is.
    for (const o of [{ edit: true }, { by_bridge: true }]) {
      expect(await named([bots('Vera', mine, 9 * MIN), bots('Grady', mine, 8 * MIN, o)], mine)).toBe(true)
      expect(await named([...visited, bots('Page', mine, 7 * MIN, o)], mine)).toBe(false)
    }
    // His post between them changes nothing.
    expect(await named([bots('Vera', mine, 9 * MIN), bots('Vera', mine, 8 * MIN, { dir: 'in', from_id: '111' })], mine)).toBe(true)
  }
  // Only there: in a topic with no owner the agent's own last post does not take the name away.
  expect(await named([bots('Vera', NOBODYS, 9 * MIN), bots('Grady', NOBODYS, 8 * MIN)])).toBe(true)
})

test("name first: this bot's own posts, his, a tap, an edit and a line a bridge wrote are not another agent talking", () => {
  const talks = (e: LogRecord) => anotherAgentPosted([e], post(), 'MK_GradyBot', RECENT_MS, NOW)
  expect(talks(bots('Vera', NOBODYS, MIN))).toBe(true)
  expect(talks(bots('Grady', NOBODYS, MIN))).toBe(false)
  expect(talks(bots('grady', NOBODYS, MIN))).toBe(false)
  expect(talks(bots('Vera', NOBODYS, MIN, { edit: true }))).toBe(false)
  expect(talks(bots('Vera', NOBODYS, MIN, { by_bridge: true }))).toBe(false)
  expect(talks(bots('Vera', NOBODYS, MIN, { bot: 'some_other_bot' }))).toBe(false)
  // What Vera's bridge logged of his post, and his tap.
  expect(talks(bots('Vera', NOBODYS, MIN, { dir: 'in', from_id: '111' }))).toBe(false)
  expect(talks(bots('Vera', NOBODYS, MIN, { dir: 'in', type: 'tap', message_id: undefined, tap_on: 5 }))).toBe(false)
})

test('name first: never in a private chat, and never for a bridge that does not know its agent', async () => {
  const d = deps({ log: [bots('Vera', NOBODYS, MIN)] })
  expect(await nameFor(d, post(undefined, DM))).toBeUndefined()
  expect(d.reads).toEqual([])
  expect(await nameFor({ ...d, agent: '<Agent>' }, post(VERAS))).toBeUndefined()
  expect(d.errs).toEqual([])
})

test('name first: whatever cannot be read, the post goes out without the name, with one line on stderr', async () => {
  const cases: Array<[Over, string]> = [
    [{ readOwners: async () => ({ ok: false, why: 'timed out' }) }, 'the topic owners record could not be read: timed out'],
    [{ readOwners: async () => { throw new Error('owners broke') } }, 'owners broke'],
    [{ posts: async () => undefined }, 'the post logs could not be read'],
    [{ posts: async () => { throw new Error('reader broke') } }, 'reader broke'],
    [{ bot: () => '' }, 'does not know its own username'],
  ]
  for (const [over, why] of cases) {
    const d = deps({ log: [bots('Vera', NOBODYS, MIN)], ...over })
    expect(await nameFor(d, post())).toBeUndefined()
    expect(d.errs).toEqual([expect.stringContaining(why)])
  }
})

test("name first: a reader that hangs is not waited for past the one-answer check's bound", async () => {
  const hang = () => new Promise<never>(() => {})
  for (const over of [{ readOwners: hang }, { posts: hang }] as Over[]) {
    const d = deps({ ...over, timeoutMs: 40 })
    const started = Date.now()
    expect(await nameFor(d, post())).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1000)
    expect(d.errs[0]).toContain('not read in 40ms')
  }
  // With none given, the bound is the one the check has.
  const real = globalThis.setTimeout
  const waits: number[] = []
  globalThis.setTimeout = ((f: () => void, ms: number) => { waits.push(ms); return real(f, 0) }) as unknown as typeof setTimeout
  try { await nameFor(deps({ posts: hang }), post()) } finally { globalThis.setTimeout = real }
  expect(waits).toEqual([ACCESS_TIMEOUT_MS])
})

// --- does the text open with a name? -----------------------------------------------------

test('name first: a colon or "here" after a name opens with it, as he reads it, with the markup out', () => {
  for (const t of ['Grady: green', 'Grady here. Green.', '*Grady:* green', '*Grady*: green', '_Grady_ here', '__Grady:__ x', '`Grady`: x', '> Grady: x', '  \n"Grady: x', '✅ Grady: x', '[Grady](https://example.com/a_b): x', 'Sextus: no', '*Sextus:* no', 'Sextus (2 of 2):\n\nno', 'Vera: done', 'Page here.']) {
    expect([t, opensWithName(t, 'Grady')]).toEqual([t, true])
  }
  for (const t of ['The build is green. Grady', 'Gradys: x', 'grady: x', 'Now, Grady: x', '@Vera: look', '1. Grady: x', "Grady's read: green", 'Vera and Grady: x', 'Grady hereby agrees', '']) {
    expect([t, opensWithName(t, 'Grady')]).toEqual([t, false])
  }
})

test('name first: a name that is also a word opens nothing by itself', () => {
  expect(opensWithName('Page three is done', 'Page')).toBe(false)
  expect(opensWithName('*Page three* is done: read it', 'Page')).toBe(false)
  expect(opensWithName('Page here.', 'Page')).toBe(true)
  expect(opensWithName('Page here’s the plan', 'Page')).toBe(false)
})

test("name first: a comma after the agent's own name opens with it, and after another's calls that agent", () => {
  expect(opensWithName('Grady, one correction', 'Grady')).toBe(true)
  expect(opensWithName('Grady, one correction', 'Page')).toBe(false)
})

// --- the send path -----------------------------------------------------------------------

const L47 = 'https://t.me/c/4286764447/519/4700'
function sender(o: { name?: ReplyDeps['name'] | null; limit?: number; mode?: 'length' | 'newline'; check?: ReplyDeps['check']; standing?: EditDeps['standing'] } = {}) {
  let id = 500
  const sent: Array<{ text: string; other: Record<string, any> }> = []
  const log: Array<Record<string, any>> = []
  const asked: NotePost[] = []
  const links = async () => ({ '47': { link: L47, open: true } })
  const tee = (e: Record<string, unknown>) => { log.push(e) }
  const api = {
    async sendMessage(_c: string, text: string, other?: Record<string, unknown>) { sent.push({ text, other: other ?? {} }); return { message_id: id++, text } },
    async sendPhoto() { return { message_id: id++ } },
    async sendDocument() { return { message_id: id++ } },
    async editMessageText(_c: string, _m: number, text: string, other?: Record<string, unknown>) { sent.push({ text, other: other ?? {} }); return true as const },
  }
  const base = { api, assertAllowedChat: () => {}, tee, links }
  return {
    sent, log, asked, texts: () => sent.map(s => s.text),
    reply: (text: string, format?: string) => runReply({
      ...base, loadAccess: () => ({ textChunkLimit: o.limit, chunkMode: o.mode }), assertSendable: () => {}, stopTyping: () => {},
      ...(o.name === null ? {} : { name: o.name ?? (async p => { asked.push(p); return 'Grady' }) }), check: o.check,
    }, { chat_id: GROUP, message_thread_id: NOBODYS, text, ...(format ? { format } : {}) }).then(r => r.content[0].text),
    edit: (text: string, format?: string) => runEditMessage({ ...base, standing: o.standing }, { chat_id: GROUP, message_id: 900, text, ...(format ? { format } : {}) }),
  }
}

test('name first: the name goes at the head of the post and into the post log, once, and the result is unchanged', async () => {
  const s = sender()
  expect(await s.reply('Green.')).toBe('sent (id: 500)')
  expect(s.texts()).toEqual(['Grady: Green.'])
  expect(s.log.map(e => e.text)).toEqual(['Grady: Green.'])
  // What decides is asked about the agent's own text.
  expect(s.asked.map(p => p.text)).toEqual(['Green.'])
  // No name, and no hook: as before.
  for (const name of [async () => undefined, null]) {
    const t = sender({ name })
    await t.reply('Green.')
    expect(t.texts()).toEqual(['Green.'])
  }
})

test('name first: a post that opens with a name keeps its own, and nothing is read for it', async () => {
  const s = sender()
  for (const t of ['Grady: green', 'Grady here. Green.', 'Sextus: no']) await s.reply(t)
  await s.reply('*Grady:* green', 'markdownv2')
  expect(s.texts()).toEqual(['Grady: green', 'Grady here. Green.', 'Sextus: no', '*Grady:* green'])
  expect(s.asked).toEqual([])
  await s.reply('Grady, one correction')
  expect(s.texts().at(-1)).toBe('Grady, one correction')
})

test('name first: in MarkdownV2 a bold, a link, a code block or a quote as the first thing still renders', async () => {
  const s = sender()
  const LINK = '[the spec](https://example.com/a)'
  for (const t of ['*Green*, all of it\\.', `${LINK} is out\\.`, '```\ncode\n```', '>a quote\nand more', '**>a long quote||']) await s.reply(t, 'markdownv2')
  expect(s.texts()).toEqual(['Grady: *Green*, all of it\\.', `Grady: ${LINK} is out\\.`, 'Grady: ```\ncode\n```', 'Grady:\n>a quote\nand more', 'Grady:\n**>a long quote||'])
  expect(s.sent.every(m => m.other.parse_mode === 'MarkdownV2')).toBe(true)
})

test('name first: references are linked as they were, a line that opens with an item number too', async () => {
  const s = sender()
  await s.reply('47 is done, and agents#12')
  expect(s.sent[0].text).toBe('Grady: 47 is done, and agents#12')
  expect(s.sent[0].other.entities).toEqual([
    { type: 'text_link', offset: 7, length: 2, url: L47 },
    { type: 'text_link', offset: 23, length: 9, url: 'https://github.com/mkosma/agents/issues/12' },
  ])
  await s.reply('47 is done', 'markdownv2')
  expect(s.sent[1].text).toBe(`Grady: [47](${L47}) is done`)
})

test('name first: a post in several parts carries the name on the first part only, and no part is over the limit', async () => {
  const s = sender({ limit: 20 })
  const text = 'abcdefghij'.repeat(5)
  expect(await s.reply(text)).toStartWith('sent 3 parts')
  expect(s.texts()[0]).toStartWith('Grady: abc')
  expect(s.texts().slice(1).some(t => t.includes('Grady'))).toBe(false)
  expect(s.texts().every(t => t.length <= 20)).toBe(true)
  expect(s.texts().join('')).toBe(`Grady: ${text}`)
})

test('name first: a post at exactly the length limit loses nothing: plain text goes in two parts, MarkdownV2 goes whole without the name', async () => {
  const full = 'x'.repeat(MAX_CHUNK_LIMIT)
  const s = sender()
  await s.reply(full)
  expect(s.texts().map(t => t.length)).toEqual([MAX_CHUNK_LIMIT, 7])
  expect(s.texts().join('')).toBe(`Grady: ${full}`)
  // Cut at the limit, the bold that closes at the end would be cut in two and Telegram would refuse both.
  const bold = `*${'x'.repeat(MAX_CHUNK_LIMIT - 2)}*`
  const m = sender()
  await m.reply(bold, 'markdownv2')
  expect(m.texts()).toEqual([bold])
  // Room for the name: it has it.
  const fits = `*${'x'.repeat(MAX_CHUNK_LIMIT - 9)}*`
  await m.reply(fits, 'markdownv2')
  expect(m.texts()[1]).toBe(`Grady: ${fits}`)
})

test('name first: a held reply sends nothing, a hook that throws names nothing, and an empty text gains no name', async () => {
  const held = sender({ check: async () => ({ why: 'held', held: 'not here' }) })
  await expect(held.reply('Green.')).rejects.toThrow('not here')
  expect(held.sent).toEqual([])
  const broken = sender({ name: async () => { throw new Error('boom') } })
  await broken.reply('Green.')
  expect(broken.texts()).toEqual(['Green.'])
  const empty = sender()
  await empty.reply(' ')
  expect(empty.texts()).toEqual([' '])
})

test('name first: the name and the check are asked side by side, so a reply waits for the slower and not for both', async () => {
  const order: string[] = []
  const s = sender({
    check: async () => { order.push('check asked'); await Bun.sleep(5); order.push('check answered'); return { why: 'open' } },
    name: async () => { order.push('name asked'); return 'Grady' },
  })
  await s.reply('Green.')
  expect(order).toEqual(['check asked', 'name asked', 'check answered'])
})

test('name first: an edit keeps the name of a message that opens with it, and never adds one', async () => {
  const edit = async (stands: string | undefined, text: string, format?: string) => {
    const s = sender({ standing: () => (stands === undefined ? undefined : { agent: 'Grady', text: stands }) })
    await s.edit(text, format)
    expect(s.log.map(e => e.text)).toEqual([s.sent[0].text.replace(`[47](${L47})`, '47')])
    return s.sent[0].text
  }
  expect(await edit('Grady: green', 'Red.')).toBe('Grady: Red.')
  expect(await edit('Grady: green', '*Red*', 'markdownv2')).toBe('Grady: *Red*')
  expect(await edit('Grady: green', 'Grady: red')).toBe('Grady: red')
  expect(await edit('Grady: green', '47 is done', 'markdownv2')).toBe(`Grady: [47](${L47}) is done`)
  expect(await edit('Green.', 'Red.')).toBe('Red.')
  // A message the log does not hold, and one that carries Sextus's words.
  expect(await edit(undefined, 'Red.')).toBe('Red.')
  expect(await edit('Sextus: no', 'Red.')).toBe('Red.')
  // An edit cannot be split, so one the name would push past the limit goes without it.
  const full = 'x'.repeat(MAX_CHUNK_LIMIT)
  expect(await edit('Grady: green', full)).toBe(full)
  const broken = sender({ standing: () => { throw new Error('boom') } })
  await broken.edit('Red.')
  expect(broken.texts()).toEqual(['Red.'])
})

// --- the replay ----------------------------------------------------------------------------

/** The seven days' replies, each by itself: the ids of those that would have gained a name, by topic. */
async function gained(): Promise<Array<{ id: number; topic: string; by: string; own: boolean }>> {
  const owners = parseOwners(JSON.stringify({ chat_id: GROUP, topics: Object.fromEntries(Object.entries(replay.owners).map(([t, owner]) => [t, { owner }])) }))
  const out = []
  for (const [id, topic, by, opens, gap, since] of replay.replies as Array<[number, string, string, number, number | null, number]>) {
    if (opens) continue
    const thread_id = topic === 'general' ? undefined : Number(topic)
    const log = gap === null ? [] : [bots(by === 'Vera' ? 'Page' : 'Vera', thread_id ?? null, gap * MIN), ...(since ? [bots(by, thread_id ?? null, (gap * MIN) / 2)] : [])]
    const name = await nameFor(deps({ agent: by, bot: () => `MK_${by}Bot`, readOwners: async () => owners, log }), post(thread_id))
    if (name) out.push({ id, topic, by, own: (replay.owners as Record<string, string>)[topic] === by })
  }
  return out
}

test('name first, the replay: seven days of real replies, how many would have gained a name in each topic, and every one in its agent\'s own topic', async () => {
  const got = await gained()
  const byTopic: Record<string, number> = {}
  for (const g of got) byTopic[g.topic] = (byTopic[g.topic] ?? 0) + 1
  expect(byTopic).toEqual(replay.gained)
  expect(got.filter(g => g.own).map(g => g.id)).toEqual(replay.gained_in_own_topic)
})

test("name first, the replay fixture holds no text of anybody's", () => {
  for (const r of replay.replies) {
    expect(r.length).toBe(6)
    expect(typeof r[0] === 'number' && /^(\d+|general)$/.test(String(r[1])) && /^[A-Z][a-z]+$/.test(String(r[2])) && (r[3] === 0 || r[3] === 1) && (r[4] === null || Number.isInteger(r[4])) && (r[5] === 0 || r[5] === 1)).toBe(true)
  }
})
