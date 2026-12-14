// /go <words> and bare /go (go-command.ts): Grady's BRIEF-go-finds-a-topic-2026-12-14.
// Titles are invented. Nothing here posts to Telegram or reads the real post log:
// the send, the title store and the post log are stubbed or temp directories.

import { test, expect } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'fs'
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
  expect(r.sent[0].text).toContain(`${GO_MAX} topics match`)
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
  // A word the query only sits inside of is not a match: "ampa" is inside "Alpha", not at its start.
  const g = rig()
  await g.send('/go ampa')
  expect(g.sent[0].text).toContain('No topic matches')
})

test('go: no match says so, and links the whole list; near spellings are labeled "Did you mean" and not matches', async () => {
  const r = rig()
  await r.send('/go lanch')
  const text = r.sent.map(s => s.text).join('\n')
  expect(text).toContain('No topic matches "lanch".')
  expect(text).toContain('Did you mean:')
  const did = text.slice(text.indexOf('Did you mean:'), text.indexOf('Every topic:'))
  expect(did).toContain('Launch')
  expect(text).not.toContain('topic matches')
  // The whole list follows, every topic linked.
  expect(linksOf(r.sent).length).toBeGreaterThan(TOPICS.length)
})

test('go: a nothing-at-all query says so and links the whole list', async () => {
  const r = rig()
  await r.send('/go zzqqxx')
  expect(r.sent[0].text).toContain('No topic matches "zzqqxx".')
  expect(r.sent[0].text).not.toContain('Did you mean')
  expect(linksOf(r.sent).map(l => l.text)).toEqual(TOPICS.map(t => t.name))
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
