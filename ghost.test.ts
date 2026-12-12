// Monty's 👻 handed to Page (ghost.ts) and the topic titles it names
// (topic-titles.ts): Grady's BRIEF-ghost-reaction-reaches-page-2026-11-29.
// Each drill below has a revert in revert-proofs.py (ids GH*). dispatch and
// the post log are stubbed: nothing here reaches Telegram or a queue.

import { test, expect } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { handleGhost, describePost, ghostLink, agentOfBot, readPageTopicNames, appendGhostLog, GHOST_LOG, GHOST_TEXT_MAX, type GhostDeps, type GhostReaction } from './ghost.ts'
import { TopicTitles, topicTitleFrom, readTitles } from './topic-titles.ts'
import type { Topics } from './alert-tap.ts'

const GROUP = '-1004286764447'
const OTHER_GROUP = '-1009999999999'
const MONTY = '111'
const STRANGER = '222'
const FLEET = ['Vera', 'Grady', 'Werner', 'Taiichi', 'Brody', 'Maya', 'Page']
const TS = '2026-11-29T21:12:03.000Z'

// The post log as tail-fleet-posts --json prints it: Vera's post 5018 in
// Alerts resolution (1879), edited once; his own post 5014 in Fleet setup (40).
const VERA_TEXT = 'The API keys page is under Users and Access.'
const RECORDS = [
  { ts: '2026-11-29T21:10:00.000Z', dir: 'out', chat_id: GROUP, thread_id: 1879, message_id: 5018, reply_to: null, text: 'first draft', edit: false, bot: 'MK_VeraBot' },
  { ts: '2026-11-29T21:11:00.000Z', dir: 'out', chat_id: GROUP, thread_id: 1879, message_id: 5018, reply_to: null, text: VERA_TEXT, edit: true, bot: 'MK_VeraBot' },
  { ts: '2026-11-29T21:00:00.000Z', dir: 'in', chat_id: GROUP, thread_id: 40, message_id: 5014, reply_to: null, from_user: 'Monty', from_id: MONTY, from_is_bot: false, text: 'I added a new reaction emoji', delivered: true, bot: 'MK_PageBot' },
  { ts: '2026-11-29T21:05:00.000Z', dir: 'in', type: 'reaction', chat_id: GROUP, reaction_to: 5018, emoji: '🔥', action: 'added', user_id: MONTY, delivered: false, reason: 'not-ours', bot: 'MK_PageBot' },
]

type Call = { argv: string[]; stdin?: string }

function rig(agent: string, opts: { sendRc?: number[]; readRc?: number; readTruncated?: boolean; records?: object[]; titles?: Record<string, string> } = {}) {
  const sends: Call[] = []
  const reads: Call[] = []
  const logs: Record<string, unknown>[] = []
  const errs: string[] = []
  const rcs = [...(opts.sendRc ?? [])]
  const topics: Topics = { chat_id: GROUP, owner: 'Page', threads: { alerts_resolution: 1879 } }
  const deps: GhostDeps = {
    run: async (argv, stdin) => { sends.push({ argv, stdin }); return { rc: rcs.length ? rcs.shift()! : 0, stdout: '', stderr: 'refused' } },
    read: async argv => { reads.push({ argv }); return { rc: opts.readRc ?? 0, stdout: (opts.records ?? RECORDS).map(r => JSON.stringify(r)).join('\n') + '\n', stderr: 'mini: UNREADABLE', truncated: opts.readTruncated ?? false } },
    agent,
    allowFrom: () => [MONTY],
    topics: () => topics,
    title: (chat, thread) => (opts.titles ?? { [`${GROUP}:1879`]: 'Alerts resolution', [`${GROUP}:40`]: 'Fleet setup' })[`${chat}:${thread}`],
    pageTopicNames: () => new Map(),
    log: e => { logs.push(e) },
    stderr: s => { errs.push(s) },
    seen: new Set(),
    dispatch: 'dispatch',
    tailBin: 'tail-fleet-posts',
    now: () => new Date('2026-11-29T21:12:05.000Z'),
  }
  const ghost = (over: Partial<GhostReaction> = {}) => handleGhost(deps, { chat_id: GROUP, message_id: 5018, emoji: '👻', action: 'added', user_id: MONTY, ts: TS, ...over })
  return { deps, ghost, sends, reads, logs, errs }
}

const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1]

test('ghost: a post log read cut at its bound says the post may be past the cut, not that it is not found', async () => {
  const r = rig('Page', { readTruncated: true, records: [] })
  await r.ghost()
  expect(r.errs.some(e => e.includes('post log read was over its bound'))).toBe(true)
  expect(r.errs.some(e => e.includes('post log unreadable'))).toBe(false)
})

test('ghost: a 👻 on a Vera-bot message reaches Page\'s bridge alone and makes one dispatch to Page with the link, whose it is and the text', async () => {
  const rigs = FLEET.map(agent => ({ agent, r: rig(agent) }))
  const handled: Record<string, boolean> = {}
  for (const { agent, r } of rigs) handled[agent] = await r.ghost()
  // Every bridge takes it from its session; only Page's sends.
  expect(Object.values(handled).every(Boolean)).toBe(true)
  const sends = rigs.flatMap(({ agent, r }) => r.sends.map(s => ({ agent, ...s })))
  expect(sends.length).toBe(1)
  const [s] = sends
  expect(s.agent).toBe('Page')
  expect(s.argv.slice(0, 2)).toEqual(['dispatch', 'send'])
  expect(flag(s.argv, '--to')).toBe('agent:Page')
  expect(flag(s.argv, '--from')).toBe('Page')
  expect(flag(s.argv, '--tier')).toBe('1')
  expect(flag(s.argv, '--body')).toBe('-')
  expect(flag(s.argv, '--subject')).toBe('👻 from Monty: Alerts resolution msg 5018')
  expect(s.stdin).toContain('- link: https://t.me/c/4286764447/1879/5018')
  expect(s.stdin).toContain("- whose: an agent's message (Vera, @MK_VeraBot)")
  expect(s.stdin).toContain(`- chat_id: ${GROUP}`)
  expect(s.stdin).toContain('- thread_id: 1879')
  expect(s.stdin).toContain('- message_id: 5018')
  expect(s.stdin).toContain('- topic: Alerts resolution')
  expect(s.stdin).toContain(`- reacted at: ${TS}`)
  expect(s.stdin).toContain('- handed by: bridge')
  // The text that stands now: the edit, not the first draft.
  expect(s.stdin).toContain(VERA_TEXT)
  expect(s.stdin).not.toContain('first draft')
  // Only Page's bridge read the post log.
  expect(rigs.filter(({ r }) => r.reads.length).map(({ agent }) => agent)).toEqual(['Page'])
})

test('ghost: the same reaction on Grady\'s bridge makes no dispatch, reads nothing, logs nothing and is no session turn', async () => {
  const r = rig('Grady')
  expect(await r.ghost()).toBe(true)
  expect(await r.ghost({ action: 'removed' })).toBe(true)
  expect(r.sends).toEqual([])
  expect(r.reads).toEqual([])
  expect(r.logs).toEqual([])
})

test('ghost: a 👻 on his own message says it is his', async () => {
  const r = rig('Page')
  await r.ghost({ message_id: 5014 })
  expect(r.sends.length).toBe(1)
  expect(r.sends[0].stdin).toContain('- whose: HIS own message')
  expect(r.sends[0].stdin).toContain('On his own message it means he got no answer')
  expect(flag(r.sends[0].argv, '--subject')).toBe('👻 from Monty: Fleet setup msg 5014')
  expect(r.sends[0].stdin).toContain('- link: https://t.me/c/4286764447/40/5014')
  expect(r.logs.map(l => [l.author, l.whose])).toEqual([['Monty', 'his']])
})

test('ghost: the same reaction delivered twice makes one dispatch', async () => {
  const r = rig('Page')
  expect(await r.ghost()).toBe(true)
  expect(await r.ghost()).toBe(true)
  expect(r.sends.length).toBe(1)
  // Two at once, as two updates handled concurrently would be.
  const r2 = rig('Page')
  await Promise.all([r2.ghost(), r2.ghost()])
  expect(r2.sends.length).toBe(1)
})

test('ghost: a 👻 from another user, a 👍 from him, or a 👻 outside the FLEET supergroup makes none and is left to the usual path', async () => {
  const r = rig('Page')
  expect(await r.ghost({ user_id: STRANGER })).toBe(false)
  expect(await r.ghost({ emoji: '👍' })).toBe(false)
  expect(await r.ghost({ chat_id: OTHER_GROUP })).toBe(false)
  expect(r.sends).toEqual([])
  expect(r.reads).toEqual([])
  expect(r.logs).toEqual([])
})

test('ghost: a message missing from the post log still dispatches, saying so', async () => {
  const r = rig('Page')
  await r.ghost({ message_id: 4242 })
  expect(r.sends.length).toBe(1)
  expect(r.sends[0].stdin).toContain('(text not in the post log)')
  expect(r.sends[0].stdin).toContain('- whose: unknown: the message is not in the post log')
  expect(r.sends[0].stdin).toContain('- link: https://t.me/c/4286764447/4242')
  expect(flag(r.sends[0].argv, '--subject')).toBe('👻 from Monty: topic unknown msg 4242')
  // A post log that cannot be read says that too, and still sends.
  const u = rig('Page', { readRc: 3, records: [] })
  await u.ghost()
  expect(u.sends.length).toBe(1)
  expect(u.sends[0].stdin).toContain('(text not in the post log: post log unreadable, rc=3)')
})

test('ghost: a failed send is logged not ok and retried on the next 👻', async () => {
  const r = rig('Page', { sendRc: [1, 0] })
  await r.ghost()
  await r.ghost()
  await r.ghost()
  expect(r.sends.length).toBe(2)
  expect(r.logs.map(l => [l.ok, l.rc])).toEqual([[false, 1], [true, 0]])
  expect(r.errs.join('')).toContain('ghost: dispatch to Page failed (rc=1)')
})

test('ghost: a 👻 removed is one log line and no dispatch', async () => {
  const r = rig('Page')
  expect(await r.ghost({ action: 'removed' })).toBe(true)
  expect(r.sends).toEqual([])
  expect(r.logs).toEqual([{
    ts: '2026-11-29T21:12:05.000Z', kind: 'ghost', action: 'removed', chat_id: GROUP, thread_id: null, message_id: 5018,
    author: null, dispatched: false, ok: false, rc: null, via: 'bridge', reacted_at: TS,
  }])
})

test('ghost: one log line per ghost, with its chat, thread, message, author, ok and rc', async () => {
  const r = rig('Page')
  await r.ghost()
  expect(r.logs).toEqual([{
    ts: '2026-11-29T21:12:05.000Z', kind: 'ghost', action: 'added', chat_id: GROUP, thread_id: 1879, message_id: 5018,
    author: 'Vera', whose: 'agent', dispatched: true, ok: true, rc: 0, via: 'bridge', reacted_at: TS,
  }])
  expect(GHOST_LOG.endsWith('/.claude/logs/bridge-ghost.jsonl')).toBe(true)
  const f = join(mkdtempSync(join(tmpdir(), 'ghost-log-')), 'sub', 'g.jsonl')
  appendGhostLog({ a: 1 }, f)
  appendGhostLog({ a: 2 }, f)
  expect(readFileSync(f, 'utf8')).toBe('{"a":1}\n{"a":2}\n')
})

test('ghost: the text is clipped at 600 characters; a topic nothing named falls back to Page\'s record, then to its number', async () => {
  const long = 'x'.repeat(GHOST_TEXT_MAX + 50)
  const r = rig('Page', { titles: {}, records: [{ ts: TS, dir: 'out', chat_id: GROUP, thread_id: 77, message_id: 9, text: long, edit: false, bot: 'MK_MayaBot' }] })
  await r.ghost({ message_id: 9 })
  expect(r.sends[0].stdin).toContain(`${'x'.repeat(GHOST_TEXT_MAX)}…`)
  expect(r.sends[0].stdin).not.toContain('x'.repeat(GHOST_TEXT_MAX + 1))
  expect(flag(r.sends[0].argv, '--subject')).toBe('👻 from Monty: topic 77 msg 9')
  const p = rig('Page', { titles: {} })
  p.deps.pageTopicNames = () => new Map([[1879, 'Alerts resolution (Page)']])
  await p.ghost()
  expect(flag(p.sends[0].argv, '--subject')).toBe('👻 from Monty: Alerts resolution (Page) msg 5018')
})

test('ghost: describePost tells his, an agent\'s, another bot\'s and another user\'s message apart', () => {
  const base = { chat_id: GROUP, thread_id: 1, ts: TS, text: 't' }
  expect(describePost([{ ...base, message_id: 1, dir: 'out', bot: 'MK_GradyBot' }], GROUP, 1, [MONTY])).toMatchObject({ whose: 'agent', author: 'Grady' })
  expect(describePost([{ ...base, message_id: 1, dir: 'out', bot: 'EmmaBrodybot' }], GROUP, 1, [MONTY])).toMatchObject({ whose: 'bot', author: 'EmmaBrodybot' })
  expect(describePost([{ ...base, message_id: 1, dir: 'in', from_id: MONTY, from_is_bot: false }], GROUP, 1, [MONTY])).toMatchObject({ whose: 'his', author: 'Monty' })
  expect(describePost([{ ...base, message_id: 1, dir: 'in', from_id: STRANGER, from_user: 'someone', from_is_bot: false }], GROUP, 1, [MONTY])).toMatchObject({ whose: 'user', author: 'someone' })
  expect(describePost([{ ...base, message_id: 1, dir: 'in', from_user: 'MK_WernerBot', from_is_bot: true }], GROUP, 1, [MONTY])).toMatchObject({ whose: 'agent', author: 'Werner' })
  // Same message id in another chat is not this message.
  expect(describePost([{ ...base, chat_id: OTHER_GROUP, message_id: 1, dir: 'out', bot: 'MK_GradyBot' }], GROUP, 1, [MONTY]).found).toBe(false)
  expect(agentOfBot('MK_VeraBot')).toBe('Vera')
  expect(agentOfBot('EmmaBrodybot')).toBeUndefined()
  expect(ghostLink(GROUP, undefined, 5)).toBe('https://t.me/c/4286764447/5')
})

test('ghost: the server hands his 👻 to handleGhost before the ours check, and the channel instructions say it is Page\'s', () => {
  const src = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  const start = src.indexOf("bot.on('message_reaction'")
  const body = src.slice(start, src.indexOf("bot.on('message:text'"))
  const ghost = body.indexOf('if (await handleGhost(ghostDeps, {')
  expect(ghost).toBeGreaterThan(body.indexOf('if (await handleThumbsDown('))
  expect(ghost).toBeLessThan(body.indexOf('if (!ours) {'))
  expect(body.slice(ghost, body.indexOf('if (!ours) {'))).toContain('})) continue')
  expect(src).toContain("A 👻 from Monty means he did not see, or cannot find, the answer or reference he is waiting on. It is Page\\'s, handed to her by the bridge as a dispatch, and no session is given it as a reaction event. Any other agent who sees one does nothing about it.")
  expect(src).toContain('const topicTitles = new TopicTitles({ dir: TEE_DIR, bot: () => botUsername })')
  expect(src).toContain("bot.on(['message:forum_topic_created', 'message:forum_topic_edited'], ctx => {")
  expect(src).toContain('if (ctx.chat && isGroupChatType(ctx.chat.type)) topicTitles.see(String(ctx.chat.id), ctx.message)')
})

// --- topic titles -------------------------------------------------------------------

test('topic titles: a message names its topic through its root, a rename or the creation; a reply to another message names nothing', () => {
  expect(topicTitleFrom({ message_thread_id: 40, reply_to_message: { message_id: 40, forum_topic_created: { name: 'Fleet setup' } } })).toEqual({ thread_id: 40, name: 'Fleet setup' })
  expect(topicTitleFrom({ message_thread_id: 40, forum_topic_edited: { name: 'Fleet ops' } })).toEqual({ thread_id: 40, name: 'Fleet ops' })
  expect(topicTitleFrom({ message_thread_id: 41, forum_topic_created: { name: 'New' } })).toEqual({ thread_id: 41, name: 'New' })
  expect(topicTitleFrom({ message_thread_id: 40, reply_to_message: { message_id: 4999 } })).toBeUndefined()
  expect(topicTitleFrom({ reply_to_message: { message_id: 40, forum_topic_created: { name: 'x' } } })).toBeUndefined()
  expect(topicTitleFrom(undefined)).toBeUndefined()
})

test('topic titles: each bot writes its own file, and a reader merges every bot\'s, the latest sighting winning', () => {
  const dir = mkdtempSync(join(tmpdir(), 'titles-'))
  writeFileSync(join(dir, 'MK_VeraBot.topics.json'), JSON.stringify({ titles: { [`${GROUP}:40`]: { name: 'Fleet setup (old)', at: '2026-11-01T00:00:00.000Z' }, [`${GROUP}:39`]: { name: 'Maya R&D', at: '2026-11-01T00:00:00.000Z' } } }))
  let bot = ''
  const t = new TopicTitles({ dir, bot: () => bot, now: () => new Date('2026-11-29T00:00:00.000Z') })
  expect(t.get(GROUP, 40)).toBe('Fleet setup (old)')
  // Before the bot knows its name it learns in memory and writes nothing.
  t.learn(GROUP, 40, 'Fleet setup')
  expect(t.get(GROUP, 40)).toBe('Fleet setup')
  bot = 'MK_PageBot'
  t.see(GROUP, { message_thread_id: 1879, reply_to_message: { message_id: 1879, forum_topic_created: { name: 'Alerts resolution' } } })
  const own = JSON.parse(readFileSync(join(dir, 'MK_PageBot.topics.json'), 'utf8'))
  expect(Object.keys(own.titles).sort()).toEqual([`${GROUP}:1879`, `${GROUP}:40`])
  // Vera's file is untouched: one writer per file.
  expect(JSON.parse(readFileSync(join(dir, 'MK_VeraBot.topics.json'), 'utf8')).titles[`${GROUP}:40`].name).toBe('Fleet setup (old)')
  const merged = readTitles(dir)
  expect(merged.get(`${GROUP}:40`)?.name).toBe('Fleet setup')
  expect(merged.get(`${GROUP}:39`)?.name).toBe('Maya R&D')
  expect(merged.get(`${GROUP}:1879`)?.name).toBe('Alerts resolution')
  // A restart keeps what this bot learned.
  const again = new TopicTitles({ dir, bot: () => 'MK_PageBot' })
  again.learn(GROUP, 503, 'Page')
  expect(Object.keys(JSON.parse(readFileSync(join(dir, 'MK_PageBot.topics.json'), 'utf8')).titles).sort()).toEqual([`${GROUP}:1879`, `${GROUP}:40`, `${GROUP}:503`])
})

test('topic titles: Page\'s topic record supplies her topics\' names', () => {
  const names = readPageTopicNames('x', () => JSON.stringify({ topics: { page: { thread_id: 503, name: 'Page' }, p0_alerts: { thread_id: 1670, name: 'P0 alerts' }, bad: { name: 'no id' } } }))
  expect([...names]).toEqual([[503, 'Page'], [1670, 'P0 alerts']])
  expect(readPageTopicNames('x', () => { throw new Error('gone') }).size).toBe(0)
})
