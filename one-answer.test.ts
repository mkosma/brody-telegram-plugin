/**
 * One answer in another agent's topic (one-answer.ts), and the send path that
 * asks it (outbound.ts, runReply).
 *
 * Brief: agents/Grady/design/BRIEF-one-answer-in-another-agents-topic-2026-12-22.
 * Nothing here calls Telegram. The real server.ts is run over a stub Bot API in
 * post-notes.test.ts, "end to end, one answer".
 */

import { test, expect } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { askedIn, checkReply, firstPostLine, heldText, namesAgent, namesTopic, OwnPosts, ownTopic, recentPostsReader, signalReader, welcomeReader, type CheckDeps, type SignalRead, type WelcomeRead } from './one-answer.ts'
import { spawnOutput } from './invite-excuse.ts'
import { runReply, type NotePost, type ReplyDeps } from './outbound.ts'
import { OwnSent } from './own-sent.ts'
import { outEntry } from './post-log.ts'
import { RECENT_MS, replyNotes, type LogRecord } from './post-notes.ts'
import { ACCESS_TIMEOUT_MS, ownerOf, parseOwners, type OwnersRead } from './responder.ts'
import replay from './one-answer.replay.json'

const GROUP = '-1004286764447'
const MONTY = '111'
const NOW = Date.parse('2026-12-22T18:00:00Z')
const MIN = 60_000
const HOUR = 60 * MIN
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const ROSTER = ['Vera', 'Werner', 'Maya', 'Taiichi', 'Grady', 'Brody', 'Page']
const VERAS = 1660
const LINK = 'https://t.me/c/4286764447/1656/13001'

const OWNERS = parseOwners(JSON.stringify({ chat_id: GROUP, topics: {
  '1660': { name: 'Vera', owner: 'Vera' }, '1656': { name: 'Grady', owner: 'Grady' },
  '39': { name: 'Maya R&D', owner: 'Maya' }, '532': { name: 'Now Playing', owner: 'Maya' },
} }))

type Over = Partial<CheckDeps> & { log?: LogRecord[]; until?: number }
function deps(over: Over = {}): CheckDeps & { errs: string[]; holds: Array<Record<string, unknown>> } {
  const { log, until, ...rest } = over
  const errs: string[] = []
  const holds: Array<Record<string, unknown>> = []
  return {
    access: () => ({ allowFrom: [MONTY], groups: {} }),
    agent: 'Grady', bot: () => 'MK_GradyBot', roster: () => ROSTER,
    // 7000: one of this bot's messages in Vera's topic from days ago. 7001: one in its own.
    ownMessage: (_c, m) => m === 7000 || m === 7001,
    ownThread: (_c, m) => (m === 7000 ? VERAS : m === 7001 ? 1656 : undefined),
    readOwners: async () => OWNERS,
    recent: async () => log ?? [],
    welcome: async () => ({ ok: true, until }),
    signal: async () => ({ ok: true }),
    own: new OwnPosts(() => NOW),
    tee: e => { holds.push(e) },
    now: () => NOW,
    stderr: l => { errs.push(l) },
    errs, holds,
    ...rest,
  }
}

const post = (text = 'The full answer.', thread_id: number | undefined = VERAS, files?: number): NotePost => ({ chat_id: GROUP, thread_id, text, ...(files ? { files } : {}) })
const his = (message_id: number, text: string, at: number, o: Record<string, unknown> = {}): LogRecord =>
  ({ ts: ago(at), dir: 'in', chat_id: GROUP, thread_id: VERAS, message_id, reply_to: null, from_user: 'monty', from_id: MONTY, from_is_bot: false, text, ...o })
const bots = (agent: string, message_id: number, text: string, at: number, o: Record<string, unknown> = {}): LogRecord =>
  ({ ts: ago(at), dir: 'out', chat_id: GROUP, thread_id: VERAS, message_id, reply_to: null, text, edit: false, bot: `MK_${agent}Bot`, ...o })
const tap = (tap_on: number, at: number, o: Record<string, unknown> = {}): LogRecord =>
  ({ ts: ago(at), dir: 'in', type: 'tap', chat_id: GROUP, thread_id: VERAS, tap_on, data: 'yes', user_id: MONTY, handler: 'agent', bot: 'MK_GradyBot', ...o })
/** A reaction as a peer's bridge logs it: it names no topic. */
const reaction = (reaction_to: number, at: number, o: Record<string, unknown> = {}): LogRecord =>
  ({ ts: ago(at), dir: 'in', type: 'reaction', chat_id: GROUP, reaction_to, emoji: '👍', action: 'added', user_id: MONTY, reacted_at: ago(at), delivered: false, reason: 'not-ours', bot: 'MK_VeraBot', ...o })

const why = async (log: LogRecord[], over: Over = {}, p = post()) => (await checkReply(deps({ log, ...over }), p)).why

/** runReply over a stub API, with the check wired as server.ts wires it. */
function sender(d: CheckDeps, o: { fail?: () => boolean; tee?: ReplyDeps['tee']; slow?: boolean } = {}) {
  let next = 20_000
  const sent: string[] = []
  const reply = (text: string, args: Record<string, unknown> = {}) => runReply({
    api: {
      async sendMessage(_c: string, t: string) {
        if (o.slow) await Bun.sleep(30)
        if (o.fail?.()) throw new Error('Bad Gateway')
        sent.push(t)
        return { message_id: next++, text: t }
      },
      async sendPhoto() { return { message_id: next++ } },
      async sendDocument() { return { message_id: next++ } },
    },
    loadAccess: () => ({ textChunkLimit: 4000 }), assertAllowedChat: () => {}, assertSendable: () => {}, stopTyping: () => {}, tee: o.tee,
    check: p => checkReply(d, p),
    notes: (p, c) => replyNotes({ access: d.access, isForum: () => true, agent: d.agent, bot: d.bot, roster: d.roster, posts: async () => [], ownMessage: d.ownMessage }, p, c),
  }, { chat_id: GROUP, message_thread_id: VERAS, text, ...args }).then(r => r.content[0].text)
  return { sent, reply }
}

// --- the rules, in their order ----------------------------------------------------------

test('one answer, rule 1: a topic with no owner and this agent\'s own topic are open, and no log is read for them', async () => {
  let reads = 0
  const d = deps({ recent: async () => { reads++; return [] }, welcome: async () => { reads++; return { ok: true } } })
  expect(await checkReply(d, post('x', 40))).toEqual({ why: 'open', owner: undefined })
  expect(await checkReply(d, post('x', 1656))).toEqual({ why: 'open', owner: 'Grady' })
  expect((await checkReply(d, { chat_id: '-100999', thread_id: VERAS, text: 'x' })).why).toBe('open')
  expect((await checkReply(d, { chat_id: '8123456789', thread_id: undefined, text: 'x' })).why).toBe('open')
  expect(reads).toBe(0)
  // A bridge that does not know its agent cannot tell the owner from anyone else.
  expect((await checkReply({ ...d, agent: '<Agent>' }, post())).why).toBe('open')
  expect((await checkReply(d, post())).why).toBe('held')
})

test('one answer, rule 2: at most two lines with a link to another topic, for every agent alike, and no file', async () => {
  let reads = 0
  const d = deps({ recent: async () => { reads++; return [] } })
  expect(await checkReply(d, post(`Answered in my topic: ${LINK}`))).toEqual({ why: 'pointer', owner: 'Vera' })
  expect((await checkReply({ ...d, agent: 'Page', bot: () => 'MK_PageBot' }, post(`Due today.\n${LINK}`))).why).toBe('pointer')
  expect(reads).toBe(0)
  expect((await checkReply(d, post(`One.\nTwo.\n${LINK}`))).why).toBe('held')
  expect((await checkReply(d, post('See https://t.me/c/4286764447/1660/13001'))).why).toBe('held')
  expect((await checkReply(d, post(`The report: ${LINK}`, VERAS, 1))).why).toBe('held')
})

test('one answer, rule 3: Monty tagged it, named it, replied to it or called everyone, since its last full post, within 24 hours', async () => {
  expect(await why([his(900, '@MK_GradyBot look', 10 * MIN)])).toBe('asked')
  expect(await why([his(900, '@grady look', 10 * MIN)])).toBe('asked')
  expect(await why([his(900, 'Grady what do you think?', 10 * MIN)])).toBe('asked')
  expect(await why([his(900, 'go on', 10 * MIN, { reply_to: 7000 })])).toBe('asked')
  expect(await why([his(900, '@everyone say where you are', 10 * MIN)])).toBe('asked')
  // Not another agent's name, a reply to another's message, a plain post, a bot, another person, or another topic.
  expect(await why([his(900, '@MK_PageBot look', 10 * MIN)])).toBe('held')
  expect(await why([his(900, 'go on', 10 * MIN, { reply_to: 6999 })])).toBe('held')
  expect(await why([his(900, 'lovely', 10 * MIN)])).toBe('held')
  expect(await why([his(900, 'Grady look', 10 * MIN, { from_is_bot: true })])).toBe('held')
  expect(await why([his(900, 'Grady look', 10 * MIN, { from_id: '999' })])).toBe('held')
  expect(await why([his(900, 'Grady look', 10 * MIN, { thread_id: 1656 })])).toBe('held')
  // Within 24 hours.
  expect(await why([his(900, 'Grady look', 23 * HOUR)])).toBe('asked')
  expect(await why([his(900, 'Grady look', 25 * HOUR)])).toBe('held')
  // His ask stands while he goes on to talk to someone else: it is unanswered.
  expect(await why([his(900, 'Grady look', 2 * HOUR), his(901, 'thanks Vera', HOUR)])).toBe('asked')
  // One full post answers it. A new ask buys one more.
  const answered = [his(900, 'Grady look', 2 * HOUR), bots('Grady', 901, 'My answer.', HOUR)]
  expect(await why(answered)).toBe('held')
  expect(await why([...answered, his(902, 'thanks', 10 * MIN)])).toBe('held')
  expect(await why([...answered, his(902, 'and the other one?', 10 * MIN, { reply_to: 901 })])).toBe('asked')
})

test('one answer, rule 3: a tap on one of its messages here, or a reaction to one, since its last full post', async () => {
  const mine = bots('Grady', 901, 'Shall I?', HOUR)
  expect(await why([mine])).toBe('held')
  expect(await why([mine, tap(901, 10 * MIN)])).toBe('asked')
  expect(await why([mine, reaction(901, 10 * MIN)])).toBe('asked')
  // A message from days ago is known by what the bridge itself sent, with its topic.
  expect(await why([reaction(7000, 10 * MIN)])).toBe('asked')
  expect(await why([tap(7000, 10 * MIN)])).toBe('asked')
  // Not on another's message, by another person, in another topic, before the last post, or a reaction taken off.
  expect(await why([mine, tap(955, 10 * MIN)])).toBe('held')
  expect(await why([mine, reaction(955, 10 * MIN)])).toBe('held')
  expect(await why([mine, tap(901, 10 * MIN, { user_id: '999' })])).toBe('held')
  expect(await why([mine, reaction(901, 10 * MIN, { user_id: '999' })])).toBe('held')
  expect(await why([mine, reaction(7001, 10 * MIN)])).toBe('held')
  expect(await why([mine, reaction(901, 10 * MIN, { action: 'removed' })])).toBe('held')
  expect(await why([mine, tap(901, 50 * MIN), bots('Grady', 910, 'Done, in full.', 40 * MIN)])).toBe('held')
  expect(await why([mine, reaction(901, 50 * MIN), bots('Grady', 910, 'Done, in full.', 40 * MIN)])).toBe('held')
})

test("one answer, rule 4: the owner's agent named it since its last full post, within 24 hours, and that buys one post", async () => {
  expect(await why([bots('Vera', 910, '@MK_GradyBot is the bridge dropping these?', 10 * MIN)])).toBe('asked')
  expect(await why([bots('Vera', 910, 'Grady, is the bridge dropping these?', 10 * MIN)])).toBe('asked')
  expect(await why([bots('Vera', 910, 'Reconciled.', 10 * MIN)])).toBe('held')
  // Only the owner, only by name: another agent's tag and a bare reply are not it.
  expect(await why([bots('Page', 910, '@MK_GradyBot look', 10 * MIN)])).toBe('held')
  expect(await why([bots('Vera', 910, 'Go on.', 10 * MIN, { reply_to: 7000 })])).toBe('held')
  expect(await why([bots('Vera', 910, 'Grady, look', 25 * HOUR)])).toBe('held')
  // As the post now stands.
  expect(await why([bots('Vera', 910, 'Reconciled.', 20 * MIN), bots('Vera', 910, 'Reconciled. Grady, look', 10 * MIN, { edit: true })])).toBe('asked')
  // One post.
  expect(await why([bots('Vera', 910, 'Grady, look', 20 * MIN), bots('Grady', 911, 'My answer.', 10 * MIN)])).toBe('held')
})

test('one answer, rule 5: a welcome on record lets every post through while it lasts, with no line, and an expired one does not', async () => {
  const d = deps({ until: NOW + HOUR })
  for (let i = 0; i < 2; i++) {
    const c = await checkReply(d, post())
    expect([c.why, c.line]).toEqual(['welcome', undefined])
  }
  expect(await why([], { until: NOW - 1 })).toBe('held')
  expect(await why([], { until: undefined })).toBe('held')
  // Asked and welcomed: the line would say the next post cannot go here, and it can.
  const both = await checkReply(deps({ until: NOW + HOUR, log: [his(900, 'Grady look', MIN)] }), post())
  expect([both.why, both.line]).toEqual(['asked', undefined])
})

test("one answer: a short pointer, an edit and a line the bridge wrote are not this agent's full post", async () => {
  const asked = his(900, 'Grady look', HOUR)
  expect(await why([asked, bots('Grady', 901, `In my topic: ${LINK}`, 30 * MIN)])).toBe('asked')
  // A post from before the day the logs are read for, edited since his tap on it: the edit does not answer the tap.
  expect(await why([tap(880, 40 * MIN), bots('Grady', 880, 'An older post, edited.', 30 * MIN, { edit: true })])).toBe('asked')
  expect(await why([asked, bots('Grady', 901, "I'm at the usage limit until 3:00p.", 30 * MIN, { by_bridge: true })])).toBe('asked')
  expect(await why([asked, bots('Grady', 901, 'The answer.', 30 * MIN)])).toBe('held')
  // The mark is outEntry's, and only when it is given.
  const e = { chat_id: GROUP, message_id: 1, text: 'x', edit: false }
  expect(outEntry({ ...e, by_bridge: true }).by_bridge).toBe(true)
  expect('by_bridge' in outEntry(e)).toBe(false)
})

// --- rule 3, an order given in another topic ---------------------------------------------

/** His post in his music topic (532), sending somebody to Maya R&D (39). */
const sent39 = (text: string, at = 10 * MIN, o: Record<string, unknown> = {}) => his(900, text, at, { thread_id: 532, ...o })
const in39 = (log: LogRecord[], over: Over = {}) => why(log, over, post('The full answer.', 39))

test('one answer, sent from another topic: his post there that asks this agent and names this topic buys one post, with the same line', async () => {
  const c = await checkReply(deps({ log: [sent39('Grady, take it to the Maya R&D channel')] }), post('The full answer.', 39))
  expect([c.why, c.line]).toEqual(['asked', firstPostLine('Maya', { name: 'Grady', thread: '1656' })])
  // Named, tagged, replied to, or everyone, from a topic with no owner or from General.
  expect(await in39([sent39('@MK_GradyBot take this to maya r&d')])).toBe('asked')
  expect(await in39([sent39('take this to Maya R&D', 10 * MIN, { reply_to: 7001 })])).toBe('asked')
  expect(await in39([sent39('@everyone this goes in Maya R&D')])).toBe('asked')
  expect(await in39([sent39('Grady, use Maya R&D', 10 * MIN, { thread_id: 40 })])).toBe('asked')
  expect(await in39([sent39('Grady, use Maya R&D', 10 * MIN, { thread_id: null })])).toBe('asked')
  // It opens the topic it names and no other.
  expect(await why([sent39('Grady, use Maya R&D')])).toBe('held')
})

test('one answer, sent from another topic: a post that names the topic and not this agent does not count, nor one that is not his', async () => {
  expect(await in39([sent39('take it to the Maya R&D channel')])).toBe('held')
  expect(await in39([sent39('Werner, take it to the Maya R&D channel')])).toBe('held')
  expect(await in39([sent39('take it to the Maya R&D channel', 10 * MIN, { reply_to: 6999 })])).toBe('held')
  expect(await in39([sent39('Grady, use Maya R&D', 10 * MIN, { from_id: '999' })])).toBe('held')
  expect(await in39([sent39('Grady, use Maya R&D', 10 * MIN, { from_is_bot: true })])).toBe('held')
  expect(await in39([sent39('Grady, use Maya R&D', 10 * MIN, { chat_id: '-100999' })])).toBe('held')
})

test('one answer, sent from another topic: a post that names this agent and not the topic does not count', async () => {
  expect(await in39([sent39('Grady, look at this')])).toBe('held')
  expect(await in39([sent39('Grady, use the Now Playing channel')])).toBe('held')
  expect(await in39([sent39('Grady, ask Maya about R&D')])).toBe('held')
})

test('one answer, sent from another topic: the name in all capitals, or after a capitalized word, asks; lower case and part of a word do not', async () => {
  expect(await in39([sent39('TAKE THIS TO THE R&D CHANNEL GRADY?????')])).toBe('asked')
  expect(await in39([sent39('Loop Grady in on the Maya R&D channel')])).toBe('asked')
  for (const t of ['grady, use Maya R&D', 'Gradys use Maya R&D', 'UPGRADY use Maya R&D', 'x@Grady.com, Maya R&D']) expect([t, await in39([sent39(t)])]).toEqual([t, 'held'])
  expect(namesAgent('PAGE', 'Page')).toBe(true)
  // In the topic itself the bridge's own name rule still decides.
  expect(await in39([his(900, 'Patrick Grady wrote this', 10 * MIN, { thread_id: 39 })])).toBe('held')
})

test('one answer, sent from another topic: only since this agent\'s last full post in the topic, and within 24 hours', async () => {
  const order = sent39('Grady, use Maya R&D', HOUR)
  expect(await in39([order])).toBe('asked')
  expect(await in39([order, bots('Grady', 901, 'My answer.', 30 * MIN, { thread_id: 39 })])).toBe('held')
  // A full post in the topic he wrote in does not answer it.
  expect(await in39([order, bots('Grady', 901, 'On it.', 30 * MIN, { thread_id: 532 })])).toBe('asked')
  expect(await in39([sent39('Grady, use Maya R&D', 23 * HOUR)])).toBe('asked')
  expect(await in39([sent39('Grady, use Maya R&D', 25 * HOUR)])).toBe('held')
  // The post it buys is one post.
  const r = sender(deps({ log: [order] }))
  expect(await r.reply('My answer.', { message_thread_id: 39 })).toContain("your one post in Maya's topic")
  await expect(r.reply('More.', { message_thread_id: 39 })).rejects.toThrow('you have had your one answer here')
})

test('names a topic: a name of more than one word by itself, whole and in any case', () => {
  for (const t of ['take it to Maya R&D', 'MAYA R&D!', 'maya  r&d']) expect(namesTopic(t, 'Maya R&D', 'Maya')).toBe(true)
  expect(namesTopic('that is personal finance', 'Personal Finance', 'Vera')).toBe(true)
  expect(namesTopic('Now Playing, please', 'Now Playing', 'Maya')).toBe(true)
  for (const t of ['Maya R&Ds', 'xMaya R&D', 'Maya RandD', 'Maya']) expect(namesTopic(t, 'Maya R&D', 'Maya')).toBe(false)
})

test('names a topic: a one-word name never by itself, only with channel, topic or chat after it', () => {
  for (const [name, owner] of [['Today', 'Page'], ['Page', 'Page'], ['Attio', 'Brody'], ['Vera', 'Vera']]) {
    for (const t of [name, `do it ${name}, please`, `${name}'s list`, `the channel ${name}`, `${name} channels`, `${name}channel`]) expect(namesTopic(t, name, owner)).toBe(false)
    for (const t of [`the ${name} channel`, `${name} topic`, `in ${name.toLowerCase()} chat.`]) expect(namesTopic(t, name, owner)).toBe(true)
  }
})

test('names a topic: a possessive before the word', () => {
  for (const t of ["Vera's channel", 'Vera’s topic', "VERA'S CHAT"]) expect(namesTopic(t, 'Vera', 'Vera')).toBe(true)
})

test("names a topic: what is left of the name after its owner's, with the word after it and never without", () => {
  expect(namesTopic('the R&D channel', 'Maya R&D', 'Maya')).toBe(true)
  expect(namesTopic('TO THE R&D CHANNEL', 'Maya R&D', 'Maya')).toBe(true)
  expect(namesTopic('Fleet R&D topic', 'Maya R&D', 'Maya')).toBe(true)
  expect(namesTopic('more R&D please', 'Maya R&D', 'Maya')).toBe(false)
  expect(namesTopic('the Finance channel', 'Personal Finance', 'Vera')).toBe(false)
  expect(namesTopic('the  channel', 'Vera', 'Vera')).toBe(false)
})

test('one answer, sent from another topic: "Today" and "Page" alone open neither topic, and the word after opens it', async () => {
  const owners = parseOwners(JSON.stringify({ chat_id: GROUP, topics: { '9796': { name: 'Today', owner: 'Page' }, '503': { name: 'Page', owner: 'Page' } } }))
  const go = (text: string, thread: number) => why([sent39(text)], { readOwners: async () => owners }, post('The full answer.', thread))
  expect(await go('Grady, finish it Today', 9796)).toBe('held')
  expect(await go('Grady and Page, look', 503)).toBe('held')
  expect(await go('Grady, put it in the Today topic', 9796)).toBe('asked')
  expect(await go("Grady, put it in Page's channel", 503)).toBe('asked')
})

// --- a topic open to every agent -----------------------------------------------------------

const openRecord = (open_to_all: unknown) => parseOwners(JSON.stringify({ chat_id: GROUP, topics: {
  '1879': { name: 'Alerts resolution', owner: 'Grady', ...(open_to_all === undefined ? {} : { open_to_all }) }, '1660': { name: 'Vera', owner: 'Vera' },
} }))

test('one answer, open to all: the topic is treated as having no owner, with no log read, and another topic is held as before', async () => {
  let reads = 0
  const d = deps({ agent: 'Werner', bot: () => 'MK_WernerBot', readOwners: async () => openRecord(true), recent: async () => { reads++; return [] } })
  for (let i = 0; i < 2; i++) expect(await checkReply(d, post('I am blocked.', 1879))).toEqual({ why: 'open' })
  expect(reads).toBe(0)
  expect((await checkReply(d, post())).why).toBe('held')
  expect((await checkReply(d, { chat_id: '-100999', thread_id: 1879, text: 'x' })).why).toBe('open')
})

test('one answer, open to all: absent, or any value but true, is a topic with its owner', async () => {
  for (const v of [undefined, false, null, 'true', 1, {}, ['true']]) {
    const read = openRecord(v)
    expect(read.ok).toBe(true)
    expect([v, await why([], { agent: 'Werner', bot: () => 'MK_WernerBot', readOwners: async () => read }, post('x', 1879))]).toEqual([v, 'held'])
  }
})

test("one answer, open to all: the topic keeps its owner, who still answers an untagged post there", () => {
  const read = openRecord(true)
  if (!read.ok) throw new Error('owners')
  expect(ownerOf(read.record, GROUP, 1879)).toBe('Grady')
})

// --- rule 6, Werner in a breakdown --------------------------------------------------------

const SEC = 1_000
/**
 * The watch record as bring-werner-to-a-breakdown writes it, with the fields of
 * a watch read on maxi on 2026-12-23 that hold no text: `signals` is topic ->
 * how long ago its newest signal was.
 */
const watchFile = (signals: Record<string, number>): string => {
  const file = join(mkdtempSync(join(tmpdir(), 'watch-')), 'breakdown-watch.json')
  writeFileSync(file, JSON.stringify({ closed: [], handled: {}, offsets: { jsonl: null, ndjson: 0 }, watches: Object.fromEntries(Object.entries(signals).map(([thread, ms]) =>
    [`${GROUP}/${thread}`, { chat_id: GROUP, thread_id: Number(thread), id: 9600, messages: [9600, 9700], marked: ['MK_MayaBot'], signals: ['correction'], opened: ago(10 * 24 * HOUR), opening_sent: true, window_from: ago(ms), held: [], seen: [] }])) }))
  return file
}
const watched = (file: string) => signalReader({ run: spawnOutput, file })
const WERNER: Over = { agent: 'Werner', bot: () => 'MK_WernerBot', ownMessage: () => false, ownThread: () => undefined }
const NOW_PLAYING = 532
const there = (text = 'What is so for you?') => post(text, NOW_PLAYING)

test("one answer, rule 6: Werner's posts go through while the topic's newest breakdown signal is under 24 hours old, every one, with no line", async () => {
  const d = deps({ ...WERNER, signal: watched(watchFile({ [NOW_PLAYING]: 23 * HOUR })) })
  for (let i = 0; i < 2; i++) expect(await checkReply(d, there())).toEqual({ why: 'breakdown', owner: 'Maya' })
  expect([d.errs, d.holds]).toEqual([[], []])
  // Whatever becomes of the post logs and the welcome record.
  for (const over of [{ recent: async () => undefined }, { recent: async () => { throw new Error('logs broke') } }, { welcome: async (): Promise<WelcomeRead> => ({ ok: false, why: 'x' }) }] as Over[]) {
    const u = deps({ ...WERNER, signal: async () => ({ ok: true, at: NOW - HOUR }), ...over })
    expect([(await checkReply(u, there())).why, u.errs]).toEqual(['breakdown', []])
  }
})

test('one answer, rule 6: a watch still open whose newest signal is 24 hours old or more does not let Werner through', async () => {
  const d = deps({ ...WERNER, signal: watched(watchFile({ [NOW_PLAYING]: 25 * HOUR })) })
  expect((await checkReply(d, there())).why).toBe('held')
  expect((d.holds[0].failed as Record<string, string>)[6]).toBe('the newest breakdown signal is 24 hours old or more')
  expect(await why([], { ...WERNER, signal: async () => ({ ok: true, at: NOW - RECENT_MS }) }, there())).toBe('held')
})

test('one answer, rule 6: a watch on another topic does not let Werner through', async () => {
  const d = deps({ ...WERNER, signal: watched(watchFile({ 1660: MIN, 53: MIN, 5320: MIN })) })
  expect((await checkReply(d, there())).why).toBe('held')
  expect((d.holds[0].failed as Record<string, string>)[6]).toBe('no breakdown watch here')
  expect((await checkReply(d, post())).why).toBe('breakdown')
})

test('one answer, rule 6: any other agent is held with the same watch open, and the watch is not read for it', async () => {
  let reads = 0
  const read = watched(watchFile({ [NOW_PLAYING]: MIN }))
  const signal: CheckDeps['signal'] = (c, t) => { reads++; return read(c, t) }
  for (const agent of ROSTER.filter(a => a !== 'Werner' && a !== 'Maya')) {
    const d = deps({ agent, bot: () => `MK_${agent}Bot`, signal })
    expect([agent, (await checkReply(d, there())).why]).toEqual([agent, 'held'])
    expect(6 in (d.holds[0].failed as object)).toBe(false)
  }
  expect(reads).toBe(0)
  expect(await why([], { ...WERNER, signal }, there())).toBe('breakdown')
})

test("one answer, rule 6: Werner's own topic, one with no owner and a short pointer never read the watch", async () => {
  let reads = 0
  const owners = parseOwners(JSON.stringify({ chat_id: GROUP, topics: { '1658': { name: 'Werner', owner: 'Werner' }, '532': { name: 'Now Playing', owner: 'Maya' } } }))
  const d = deps({ ...WERNER, readOwners: async () => owners, signal: async () => { reads++; return { ok: true, at: NOW } } })
  expect((await checkReply(d, post('x', 1658))).why).toBe('open')
  expect((await checkReply(d, post('x', 40))).why).toBe('open')
  expect((await checkReply(d, there(`In my topic: ${LINK}`))).why).toBe('pointer')
  expect(reads).toBe(0)
  expect((await checkReply(d, there())).why).toBe('breakdown')
  expect(reads).toBe(1)
})

test('one answer, rule 6: a watch record that is missing, unreadable, late or throwing lets the reply go out with one line, once the other ways would hold it', async () => {
  const file = watchFile({ [NOW_PLAYING]: MIN })
  const bad = (text: string) => { const f = watchFile({}); writeFileSync(f, text); return watched(f) }
  const cases: Array<[CheckDeps['signal'], string]> = [
    [watched(`${file}.gone`), 'read exited 1'],
    [bad('not json'), 'JSON'],
    [bad('null'), 'it has no watches'],
    [bad(JSON.stringify({ watches: { [`${GROUP}/${NOW_PLAYING}`]: { window_from: 'soon' } } })), 'no signal time'],
    [signalReader({ run: async () => ({ rc: 0, stdout: '{', stderr: '', truncated: true }), file }), 'it is over 4 MB'],
    [signalReader({ run: async () => ({ rc: 124, stdout: '', stderr: '', truncated: false }), file }), 'timed out'],
    [() => new Promise<SignalRead>(() => {}), 'it was not read in 200ms'],
    [async () => { throw new Error('watch broke') }, 'watch broke'],
  ]
  await Promise.all(cases.map(async ([signal, said]) => {
    // Ways 3 and 5 are still asked, and say nothing on stderr.
    const asked = deps({ ...WERNER, signal, timeoutMs: 200, log: [his(900, '@MK_WernerBot look', MIN, { thread_id: NOW_PLAYING })] })
    expect([said, (await checkReply(asked, there())).why, asked.errs]).toEqual([said, 'asked', []])
    const welcomed = deps({ ...WERNER, signal, timeoutMs: 200, until: NOW + HOUR })
    expect([said, (await checkReply(welcomed, there())).why, welcomed.errs]).toEqual([said, 'welcome', []])
    const d = deps({ ...WERNER, signal, timeoutMs: 200 })
    expect((await sender(d).reply('The answer.', { message_thread_id: NOW_PLAYING })).split('\n')[0]).toBe('sent (id: 20000)')
    expect(d.errs.length).toBe(1)
    expect(d.errs[0]).toStartWith("telegram channel: the one-answer check could not tell, so the reply goes out: the breakdown watch's record could not be read: ")
    expect(d.errs[0]).toContain(said)
    expect(d.holds).toEqual([])
  }))
})

test("one answer, rule 6: a post in a breakdown spends nothing: an ask from before it still stands when the breakdown is over", async () => {
  const log: LogRecord[] = [his(900, '@MK_WernerBot look', HOUR, { thread_id: NOW_PLAYING })]
  let at: number | undefined = NOW - MIN
  const d = deps({ ...WERNER, recent: async () => log, signal: async () => ({ ok: true, at }) })
  // The log takes each line as the bridge writes it, with the test's clock.
  const r = sender(d, { tee: e => { log.push({ ...e, ts: ago(0), bot: 'MK_WernerBot' } as LogRecord) } })
  for (const t of ['One.', 'Two.']) expect((await r.reply(t, { message_thread_id: NOW_PLAYING })).includes('one post')).toBe(false)
  expect(log.slice(1).map(e => e.in_breakdown)).toEqual([true, true])
  at = undefined
  expect(await r.reply('Three.', { message_thread_id: NOW_PLAYING })).toContain("your one post in Maya's topic")
  expect('in_breakdown' in log[3]).toBe(false)
  await expect(r.reply('Four.', { message_thread_id: NOW_PLAYING })).rejects.toThrow('you have had your one answer here')
})

test('one answer, rule 6, the replay: a signal in topic 532, message 13241, seconds before: Werner goes through, and without the watch is held', async () => {
  // Read from the post logs, the signal log and the watch record on maxi, with only the gaps kept: the check is
  // made 5.437s after the signal. 12969, 14h39m46s before, names Werner in 532 and he had posted nothing there
  // since, so without the watch it still buys him one post; the next is held. 13241 itself names nobody.
  const signal = watched(watchFile({ [NOW_PLAYING]: 5.437 * SEC }))
  const marked = his(13241, 'x', 5.525 * SEC, { thread_id: NOW_PLAYING })
  const named = his(12969, '@MK_WernerBot x', 14 * HOUR + 39 * MIN + 46.279 * SEC, { thread_id: NOW_PLAYING })
  const two = async (over: Over) => { const d = deps({ ...WERNER, ...over }); return [(await checkReply(d, there())).why, (await checkReply(d, there())).why] }
  expect(await two({ log: [named, marked], signal })).toEqual(['breakdown', 'breakdown'])
  expect(await two({ log: [marked], signal })).toEqual(['breakdown', 'breakdown'])
  expect(await two({ log: [named, marked] })).toEqual(['asked', 'held'])
  expect(await two({ log: [marked] })).toEqual(['held', 'held'])
})

// --- held -------------------------------------------------------------------------------

test('one answer: a held reply sends nothing, and its error names the owner, the topic to post in, and the welcome', async () => {
  const d = deps({ log: [his(900, 'Grady look', HOUR), bots('Grady', 901, 'My answer.', 30 * MIN)] })
  const r = sender(d)
  await expect(r.reply('A second full answer.')).rejects.toThrow(
    "This is Vera's topic and you have had your one answer here, so nothing was sent. Post it in your own topic (Grady, message_thread_id 1656) and leave one line with the link here, or ask Vera to welcome you. Sending the same thing again will be held again.",
  )
  expect(r.sent).toEqual([])
  // An agent that has not posted there is not told that it has.
  expect((await checkReply(deps(), post())).held).toStartWith("This is Vera's topic and neither Monty nor Vera has asked you in here in the last 24 hours, so nothing was sent.")
})

test('one answer: the same text sent twice is held twice', async () => {
  const d = deps({ log: [his(900, 'Grady look', HOUR), bots('Grady', 901, 'My answer.', 30 * MIN)] })
  const r = sender(d)
  await expect(r.reply('Again.')).rejects.toThrow('Vera\'s topic')
  await expect(r.reply('Again.')).rejects.toThrow('Vera\'s topic')
  expect(r.sent).toEqual([])
  expect(d.holds.length).toBe(2)
})

test('one answer: every hold is one line in the post log: time, agent, topic, owner, what failed, and at most 80 characters', async () => {
  const d = deps({ log: [his(900, 'Grady look', HOUR), bots('Grady', 901, 'My answer.', 30 * MIN)], until: NOW - 1 })
  await checkReply(d, post(`${'👍'.repeat(100)}`))
  expect(d.holds).toEqual([{
    ts: ago(0), dir: 'held', type: 'hold', chat_id: GROUP, thread_id: VERAS, agent: 'Grady', owner: 'Vera',
    failed: {
      2: 'not two lines with a link to another topic',
      3: 'Monty asked: only before its last full post',
      4: 'Vera named it: not in 24 hours',
      5: 'the welcome is over',
    },
    text: '👍'.repeat(80),
  }])
  // A log that throws changes nothing.
  expect((await checkReply(deps({ tee: () => { throw new Error('disk full') } }), post())).why).toBe('held')
})

test('one answer: the topic to post in is the one with the agent\'s name, else the one it owns that begins with it', () => {
  if (!OWNERS.ok) throw new Error('owners')
  expect(ownTopic(OWNERS.record, 'Grady')).toEqual({ name: 'Grady', thread: '1656' })
  expect(ownTopic(OWNERS.record, 'Maya')).toEqual({ name: 'Maya R&D', thread: '39' })
  expect(ownTopic(OWNERS.record, 'Brody')).toBeUndefined()
  expect(heldText('Vera', undefined, true)).toContain('Post it in your own topic and leave one line')
})

// --- the one post, and the next --------------------------------------------------------

test("one answer: the one post carries one line, and it stands in place of the unheard note and the owner note", async () => {
  // This bot has no access to the topic, so without the line it would be told it cannot hear him there.
  const r = sender(deps({ log: [his(900, 'Grady look', HOUR)] }))
  expect(await r.reply('My answer.')).toBe("sent (id: 20000)\nThis is your one post in Vera's topic; the next goes in your own topic (Grady, message_thread_id 1656), so say so there with the link.")
  expect(r.sent).toEqual(['My answer.'])
})

test('one answer: two sends seconds apart, the first on his ask: the second is held though the log does not hold the first yet', async () => {
  const r = sender(deps({ log: [his(900, 'Grady look', HOUR)] }))
  expect(await r.reply('My answer.')).toStartWith('sent (id: 20000)')
  await expect(r.reply('And another thing.')).rejects.toThrow('you have had your one answer here')
  expect(r.sent).toEqual(['My answer.'])
})

test('one answer: two sends at once cannot both take the one post, and a post that never went out does not spend it', async () => {
  const slow = sender(deps({ log: [his(900, 'Grady look', HOUR)] }), { slow: true })
  const both = await Promise.allSettled([slow.reply('First.'), slow.reply('Second.')])
  expect(both.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
  expect(slow.sent).toEqual(['First.'])
  let failing = true
  const r = sender(deps({ log: [his(900, 'Grady look', HOUR)] }), { fail: () => failing })
  await expect(r.reply('My answer.')).rejects.toThrow('Bad Gateway')
  failing = false
  expect(await r.reply('My answer.')).toStartWith('sent (id: 20000)')
})

test('one answer: a reply in parts is one post, and his ask after it by message id is a new ask', async () => {
  const log = [his(900, 'Grady look', HOUR)]
  const d = deps({ recent: async () => log })
  const r = sender(d)
  expect(await r.reply('a'.repeat(9000))).toMatch(/^sent 3 parts \(ids: 20000, 20001, 20002\)\nThis is your one post/)
  await expect(r.reply('More.')).rejects.toThrow('one answer')
  log.push(his(20_001, 'Grady, one more?', 0))
  await expect(r.reply('More.')).rejects.toThrow('one answer')
  log.push(his(20_003, 'Grady, one more?', 0))
  expect(await r.reply('More.')).toStartWith('sent (id: 20003)')
})

test('one answer: a full post in one topic spends nothing in another', async () => {
  const d = deps({ log: [his(900, 'Grady look', HOUR), his(905, 'Grady look', HOUR, { thread_id: 39 })] })
  const r = sender(d)
  await r.reply('In Vera\'s.')
  expect(await r.reply('In Maya\'s.', { message_thread_id: 39 })).toContain("your one post in Maya's topic")
})

// --- when it cannot tell, the reply goes out -------------------------------------------

test('one answer: owners unreadable, logs unreadable, welcome unreadable, and a throw anywhere: each goes out with one line on stderr', async () => {
  const cases: Array<[Over, string]> = [
    [{ readOwners: async (): Promise<OwnersRead> => ({ ok: false, why: 'timed out' }) }, 'the topic owners record could not be read: timed out'],
    [{ recent: async () => undefined }, 'the post logs could not be read'],
    [{ welcome: async (): Promise<WelcomeRead> => ({ ok: false, why: 'no home at /x' }) }, "Vera's welcome record could not be read: no home at /x"],
    [{ bot: () => '' }, 'does not know its own username'],
    [{ readOwners: async () => { throw new Error('owners broke') } }, 'owners broke'],
    [{ recent: async () => { throw new Error('logs broke') } }, 'logs broke'],
    [{ welcome: async () => { throw new Error('welcome broke') } }, 'welcome broke'],
    [{ access: () => { throw new Error('access broke') } }, 'access broke'],
    [{ log: [his(900, 'x', MIN)], roster: () => { throw new Error('roster broke') } }, 'roster broke'],
  ]
  for (const [over, said] of cases) {
    const d = deps(over)
    const r = sender({ ...d, access: over.access ?? d.access })
    // The notes read the access too; that failure is theirs and is said by them.
    expect((await r.reply('The answer.')).split('\n')[0]).toBe('sent (id: 20000)')
    expect(r.sent).toEqual(['The answer.'])
    expect(d.errs.length).toBe(1)
    expect(d.errs[0]).toStartWith('telegram channel: the one-answer check could not tell, so the reply goes out: ')
    expect(d.errs[0]).toContain(said)
    expect(d.holds).toEqual([])
  }
})

test('one answer: a reader that hangs is not waited for past the bound, owners and logs together, and the reply goes out', async () => {
  const never = () => new Promise<never>(() => {})
  for (const over of [{ readOwners: never }, { recent: never }, { welcome: never }] as Over[]) {
    const d = deps({ ...over, timeoutMs: 120 })
    const started = Date.now()
    expect((await sender(d).reply('The answer.')).split('\n')[0]).toBe('sent (id: 20000)')
    expect(Date.now() - started).toBeLessThan(1000)
    expect(d.errs.length).toBe(1)
    expect(d.errs[0]).toContain('in 120ms')
  }
  // One bound for the whole check: a slow owners read leaves the logs only what is left of it.
  const slow = deps({ readOwners: async () => { await Bun.sleep(100); return OWNERS }, recent: async () => { await Bun.sleep(100); return [] }, timeoutMs: 150 })
  expect((await checkReply(slow, post())).why).toBe('unknown')
})

test('one answer: a check that throws holds nothing', async () => {
  const sent: string[] = []
  const real = process.stderr.write
  let err = ''
  process.stderr.write = ((s: string | Uint8Array) => { err += String(s); return true }) as typeof process.stderr.write
  try {
    await runReply({
      api: { async sendMessage(_c: string, t: string) { sent.push(t); return { message_id: 1, text: t } }, async sendPhoto() { return { message_id: 1 } }, async sendDocument() { return { message_id: 1 } } },
      loadAccess: () => ({}), assertAllowedChat: () => {}, assertSendable: () => {}, stopTyping: () => {},
      check: async () => { throw new Error('the check broke') },
    }, { chat_id: GROUP, text: 'The answer.' })
  } finally { process.stderr.write = real }
  expect(sent).toEqual(['The answer.'])
  expect(err).toBe('telegram channel: the one-answer check failed, so the reply goes out: Error: the check broke\n')
})

test('one answer: a full post that went out untold spends the one post like any other', async () => {
  let readable = false
  const d = deps({ recent: async () => (readable ? [his(900, 'Grady look', HOUR)] : undefined) })
  const r = sender(d)
  await r.reply('The answer.')
  readable = true
  await expect(r.reply('More.')).rejects.toThrow('one answer')
})

// --- the readers -----------------------------------------------------------------------

test("post reader: every topic's last 24 hours from the fleet's one reader, bounded, and never a partial list", async () => {
  const calls: Array<{ argv: string[]; timeoutMs: number }> = []
  const run = (rc: number, truncated = false) => async (argv: string[], timeoutMs: number) => {
    calls.push({ argv, timeoutMs })
    return { rc, stdout: `${JSON.stringify(his(900, 'x', MIN))}\n${JSON.stringify(reaction(5, MIN))}\n`, stderr: '', truncated }
  }
  expect((await recentPostsReader({ run: run(0), bin: '/x/tail-fleet-posts', now: () => NOW })())!.length).toBe(2)
  // No --thread: a reaction's line names no topic, and would be left out.
  expect(calls[0]).toEqual({ argv: ['/x/tail-fleet-posts', '--json', '--since', new Date(NOW - RECENT_MS).toISOString()], timeoutMs: ACCESS_TIMEOUT_MS })
  expect(await recentPostsReader({ run: run(3) })()).toBeUndefined()
  expect(await recentPostsReader({ run: run(124) })()).toBeUndefined()
  expect(await recentPostsReader({ run: run(0, true) })()).toBeUndefined()
})

test("welcome reader: the owner's own record, for this agent and this topic; no record is no welcome, and a home that is not there is unreadable", async () => {
  const home = mkdtempSync(join(tmpdir(), 'welcome-'))
  const read = (homes: Record<string, string | undefined> = { VERA_HOME: home }) => welcomeReader({ run: spawnOutput, homes })('Vera', VERAS, 'Grady')
  expect(await read()).toEqual({ ok: true })
  mkdirSync(join(home, 'state'))
  const write = (s: unknown) => writeFileSync(join(home, 'state', 'topic-welcomes.json'), typeof s === 'string' ? s : JSON.stringify(s))
  const w = (agent: string, topic: string, until: string) => ({ agent, topic, until })
  write({ welcomes: [w('Page', '1660', ago(-HOUR)), w('Grady', '519', ago(-HOUR))] })
  expect(await read()).toEqual({ ok: true })
  write({ welcomes: [w('Grady', '1660', ago(-HOUR)), w('Grady', '1660', ago(HOUR))] })
  expect(await read()).toEqual({ ok: true, until: NOW + HOUR })
  for (const bad of ['not json', { rows: [] }, 'null', { welcomes: [w('Grady', '1660', 'soon')] }]) {
    write(bad)
    expect((await read()).ok).toBe(false)
  }
  expect(await read({ VERA_HOME: join(home, 'gone') })).toEqual({ ok: false, why: `read exited 1: no home at ${join(home, 'gone')}` })
  expect(await read({})).toEqual({ ok: false, why: "Vera's home is not known here" })
  expect(await welcomeReader({ run: async () => ({ rc: 124, stdout: '', stderr: '', truncated: false }), homes: { VERA_HOME: home } })('Vera', VERAS, 'Grady')).toEqual({ ok: false, why: 'timed out' })
})

test('own-sent: a message keeps its topic, from the seed and from each line, and an edit that names none does not lose it', () => {
  const own = new OwnSent()
  const line = (message_id: number, thread_id: number | null, edit = false) => JSON.stringify({ ts: new Date().toISOString(), dir: 'out', chat_id: GROUP, message_id, thread_id, edit, bot: 'MK_GradyBot' })
  own.seed({ dir: '/x', bot: 'MK_GradyBot', stderr: () => {}, read: f => { if (f.endsWith('.1')) throw Object.assign(new Error('none'), { code: 'ENOENT' }); return [line(1, 1660), line(2, null)].join('\n') } })
  own.wrap(() => {})({ dir: 'out', chat_id: GROUP, message_id: 3, thread_id: 39 })
  own.wrap(() => {})({ dir: 'out', chat_id: GROUP, message_id: 3, thread_id: null, edit: true })
  expect([1, 2, 3, 4].map(id => own.threadOf(GROUP, id))).toEqual([1660, undefined, 39, undefined])
})

// --- the replay ------------------------------------------------------------------------

type Event = { id?: number; at: string; thread: number; by?: string; reply_to?: number; edit?: boolean; names?: string[]; topics?: number[]; sends?: string[]; everyone?: boolean; short?: boolean; replayed?: boolean; tap_on?: number; reaction_to?: number; action?: string; reacted_at?: string }

const NAMES = replay.names as Record<string, string>
const OWNED = replay.owners as Record<string, string>

/** A fixture event as the log line it came from, with its facts written back as the least text that has them. */
function lineOf(e: Event): LogRecord {
  if (e.tap_on !== undefined) return { ts: e.at, dir: 'in', type: 'tap', chat_id: GROUP, thread_id: e.thread, tap_on: e.tap_on, user_id: MONTY }
  if (e.reaction_to !== undefined) return { ts: e.at, dir: 'in', type: 'reaction', chat_id: GROUP, reaction_to: e.reaction_to, action: e.action, user_id: MONTY, reacted_at: e.reacted_at }
  // An agent he sends there and does not name by the bridge's own rule: "Xx Grady" reads as a full name to it.
  const sent = (e.sends ?? []).filter(n => !e.names?.includes(n)).map(n => `Xx ${n}`)
  // A topic by the name his post can have had without naming its owner too: "R&D channel".
  const topics = (e.topics ?? []).map(t => `${NAMES[t].startsWith(`${OWNED[t]} `) ? NAMES[t].slice(OWNED[t].length + 1) : NAMES[t]} channel`)
  const text = [e.everyone ? '@everyone' : '', ...(e.names ?? []).map(n => `@MK_${n}Bot`), ...sent, ...topics, e.short ? 'https://t.me/c/4286764447/1/2' : 'x'].filter(Boolean).join(' ')
  return {
    ts: e.at, dir: e.by === 'Monty' ? 'in' : 'out', chat_id: GROUP, thread_id: e.thread, message_id: e.id, reply_to: e.reply_to ?? null, edit: e.edit ?? false, text,
    ...(e.by === 'Monty' ? { from_id: MONTY, from_is_bot: false } : { bot: `MK_${e.by}Bot` }),
  }
}

test('one answer, the replay: five days of real posts into another agent\'s topic, each held or let through as the rules say', () => {
  const events = replay.events as Event[]
  const got: Record<string, number[]> = { open: [], pointer: [], asked: [], held: [] }
  for (const e of events) {
    if (!e.replayed || !e.by) continue
    // As the check would have read the logs just before this post went out.
    const now = Date.parse(e.at) - 1
    const records = events.filter(x => Date.parse(x.at) <= now).map(lineOf)
    const d = deps({ agent: e.by, bot: () => `MK_${e.by}Bot`, ownMessage: () => false, ownThread: () => undefined })
    const a = askedIn(d, post('x', e.thread), OWNED[e.thread], NAMES[e.thread], records, now)
    got[(replay.open_to_all as string[]).includes(String(e.thread)) ? 'open' : e.short ? 'pointer' : a.monty === 'since' || a.owner === 'since' ? 'asked' : 'held'].push(e.id!)
  }
  // Every member. In Maya R&D, 12972 (Werner) goes on 12969 and 12988 (Grady) on
  // 12981, his orders in Now Playing. 12472 is in Alerts resolution, open to all.
  expect(got).toEqual({
    open: [12472],
    pointer: [11952, 12496, 12658, 12815, 13067],
    asked: [12187, 12191, 12269, 12322, 12459, 12463, 12466, 12668, 12805, 12819, 12834, 12972, 12977, 12982, 12988],
    held: [12300, 12644, 12806, 12820, 12823, 12837, 12959, 12978, 12979, 13032],
  })
})

test('one answer, the replay fixture holds no text of anybody\'s', () => {
  const keys = new Set((replay.events as object[]).flatMap(e => Object.keys(e)))
  expect([...keys].sort()).toEqual(['action', 'at', 'by', 'edit', 'everyone', 'id', 'names', 'reacted_at', 'reaction_to', 'replayed', 'reply_to', 'sends', 'short', 'tap_on', 'thread', 'topics'].filter(k => keys.has(k)))
})
