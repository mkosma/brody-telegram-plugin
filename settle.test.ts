// The settle sweep (settle.ts): a settled ask is crossed out, wherever it was
// posted. A planted post log, a fake store reader and a fake editor. No test
// sends anything, and none touches Monty's group.

import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  sweepSettled, parseLink, fleetTime, lineSpans, linkRanges, rebuild, restoreMarkup, indexPosts,
  fileSettleStore, readPostLogLines, settleWord,
  type SettleDeps, type SettleState, type WaitRow, type WaitRead, type Ent,
} from './settle.ts'

const CHAT = '-1004286764447'
const BOT = 'Vera'
const ASK = 9787
const OTHER_ASK = 9790
const ASK_LINK = 'https://t.me/c/4286764447/9647/9787'
const OTHER_LINK = 'https://t.me/c/4286764447/9647/9790'
const CURSOR = '2026-12-12T12:00:00.000Z'
const DISPOSED = '2026-12-12T23:05:00Z' // 5:05p in Chicago: December is standard time
const SUFFIX = ' ✓ Answered 5:05p'

type Line = Record<string, unknown>

/** One out line of this bot's log. Only a line with `rendered` carries Telegram's text and entities, as post-log.ts writes it. */
function out(message_id: number, o: { ts?: string; rendered?: string; entities?: Ent[]; keyboard?: unknown[]; edit?: boolean; settled_by?: string; chat_id?: string } = {}): Line {
  return {
    ts: o.ts ?? '2026-12-12T20:00:00.000Z',
    dir: 'out',
    chat_id: o.chat_id ?? CHAT,
    thread_id: 9647,
    message_id,
    reply_to: null,
    text: o.rendered ?? '',
    edit: o.edit ?? false,
    keyboard: o.keyboard ?? [],
    bot: BOT,
    ...(o.rendered !== undefined ? { rendered: o.rendered, entities: o.entities ?? [] } : {}),
    ...(o.settled_by ? { settled_by: o.settled_by } : {}),
  }
}

/** The asking post: a question with a Yes and a No. */
const askingPost = (o: { keyboard?: unknown[]; rendered?: string; ts?: string } = {}) => out(ASK, {
  rendered: o.rendered ?? 'Should we ship the deck?',
  keyboard: o.keyboard ?? [[{ text: 'Yes', callback_data: 'ask:yes', style: 'success' }, { text: 'No', callback_data: 'ask:no' }]],
  ts: o.ts,
})

function wait(id: string, o: Partial<WaitRow> = {}): WaitRow {
  return {
    id, type: 'wait', given_to: 'Monty', given_at: '2026-12-12T18:00:00Z',
    disposition: null, disposed_at: null, link: ASK_LINK, yes_link: null, _table: 'records', ...o,
  }
}
const closed = (id: string, disposition: 'kept' | 'declined' | 'deferred' | 'broken', o: Partial<WaitRow> = {}) =>
  wait(id, { disposition, disposed_at: DISPOSED, ...o })

type RigOpts = {
  waits?: WaitRow[]
  lines?: Line[]
  cursor?: string | null
  read?: () => Promise<WaitRead>
  edit?: SettleDeps['edit']
  readLines?: () => Line[] | undefined
  unparsed?: number
  damaged?: Array<{ chat_id: string; message_id: number }>
  save?: (s: SettleState) => void
  lists?: Array<{ chat_id: string; message_id: number }>
}

type Rig = {
  deps: SettleDeps
  state: { value: SettleState | undefined }
  edits: Array<{ chat_id: string; message_id: number; text: string; other: Record<string, unknown> }>
  logged: Line[]
  teed: Line[]
  stderr: string[]
}

function rig(o: RigOpts = {}): Rig {
  const planted = o.lines ?? []
  const state: { value: SettleState | undefined } = { value: o.cursor === null ? undefined : { cursor: o.cursor ?? CURSOR, done: [] } }
  const edits: Rig['edits'] = []
  const logged: Line[] = []
  const teed: Line[] = []
  const stderr: string[] = []
  const deps: SettleDeps = {
    bot: () => BOT,
    readWaits: o.read ?? (async () => ({ ok: true, rows: o.waits ?? [] })),
    readPostLines: () => {
      const l = o.readLines ? o.readLines() : [...planted, ...teed]
      return l === undefined ? undefined : { lines: l, unparsed: o.unparsed ?? 0, damaged: o.damaged ?? [] }
    },
    edit: o.edit ?? (async (chat_id, message_id, text, other) => {
      edits.push({ chat_id, message_id, text, other })
      // Telegram answers an edit with the message as it now stands, its preview included once it is changed.
      return { message_id, text, entities: (other.entities as Ent[]) ?? [], ...(other.link_preview_options ? { link_preview_options: other.link_preview_options } : {}) }
    }),
    zone: async () => 'America/Chicago',
    lists: () => o.lists ?? [],
    store: {
      load: () => state.value,
      save: s => { if (o.save) o.save(s); state.value = s },
    },
    tee: e => { teed.push(e as Line) },
    log: l => { logged.push(l) },
    stderr: s => { stderr.push(s) },
    now: () => new Date('2026-12-12T23:30:00Z'),
  }
  return { deps, state, edits, logged, teed, stderr }
}

// --- pure helpers -------------------------------------------------------------------

test('a t.me link names one message in one chat, with or without a topic', () => {
  expect(parseLink(ASK_LINK)).toEqual({ chat_id: CHAT, thread_id: 9647, message_id: 9787 })
  expect(parseLink('https://t.me/c/4286764447/9787')).toEqual({ chat_id: CHAT, thread_id: null, message_id: 9787 })
  expect(parseLink('https://example.com/x')).toBeUndefined()
  expect(parseLink(null)).toBeUndefined()
})

test('the time is his local time in the fleet form, and an invalid zone falls back to Chicago', () => {
  expect(fleetTime('2026-12-12T23:05:00Z', 'America/Chicago')).toBe('5:05p')
  expect(fleetTime('2026-07-04T18:30:00Z', 'America/Chicago')).toBe('1:30p') // daylight time
  expect(fleetTime('2026-12-13T00:07:00Z', 'America/Chicago')).toBe('6:07p')
  expect(fleetTime('2026-12-12T06:00:00Z', 'America/Chicago')).toBe('12:00a')
  expect(fleetTime('2026-12-12T23:05:00Z', 'Not/AZone')).toBe('5:05p')
})

test('kept leaves Answered, declined leaves Withdrawn, and deferred or broken leave nothing', () => {
  expect(settleWord('kept', '5:05p')).toBe('✓ Answered 5:05p')
  expect(settleWord('declined', '5:05p')).toBe('✓ Withdrawn 5:05p')
  expect(settleWord('deferred', '5:05p')).toBeUndefined()
  expect(settleWord('broken', '5:05p')).toBeUndefined()
})

test('a link is found as plain text and as a text_link entity, and never as the start of a longer number', () => {
  const text = `x ${ASK_LINK}\n${OTHER_LINK}!`
  expect(linkRanges(text, [], ASK_LINK)).toEqual([{ start: 2, end: 2 + ASK_LINK.length }])
  expect(linkRanges('x', [{ type: 'text_link', offset: 0, length: 1, url: ASK_LINK }], ASK_LINK)).toEqual([{ start: 0, end: 1 }])
  expect(linkRanges('https://t.me/c/4286764447/9647/97870', [], ASK_LINK)).toEqual([])
})

test('rebuild moves each entity to match what was put in, and keeps an insert out of a strike', () => {
  const ents: Ent[] = [{ type: 'bold', offset: 0, length: 4 }, { type: 'text_link', offset: 10, length: 4, url: 'u' }]
  const r = rebuild('bold line\nlink', ents, [{ at: 0, text: 'Hi\n' }], [])
  expect(r.text).toBe('Hi\nbold line\nlink')
  expect(r.entities).toEqual([
    { type: 'bold', offset: 3, length: 4 },
    { type: 'text_link', offset: 13, length: 4, url: 'u' },
  ])
  const s = rebuild('one\ntwo', [], [{ at: 3, text: ' done' }], [{ start: 0, end: 3 }])
  expect(s.text).toBe('one done\ntwo')
  expect(s.entities).toEqual([{ type: 'strikethrough', offset: 0, length: 3 }])
})

test('lineSpans cuts a text on its newlines and keeps the empty lines', () => {
  expect(lineSpans('a\n\nbc')).toEqual([{ start: 0, end: 1 }, { start: 2, end: 2 }, { start: 3, end: 5 }])
})

test('restoreMarkup puts a keyboard back with every field but the copy mark', () => {
  const k = [[{ text: 'Open', url: 'https://x', style: 'primary' }, { text: 'Run', copy: true }]]
  expect(restoreMarkup(k)).toEqual({ inline_keyboard: [[{ text: 'Open', url: 'https://x', style: 'primary' }, { text: 'Run' }]] })
})

test('indexPosts keeps each post\'s latest line and first send time, and only group posts', () => {
  const posts = indexPosts([
    out(1, { rendered: 'a', ts: '2026-12-12T20:00:00.000Z' }),
    out(1, { rendered: 'b', ts: '2026-12-12T21:00:00.000Z', edit: true }),
    out(2, { rendered: 'dm', chat_id: '4286764447' }),
    { ...out(3, { rendered: 'in' }), dir: 'in' },
  ])
  expect([...posts.keys()]).toEqual([`${CHAT}/1`])
  const p = posts.get(`${CHAT}/1`)!
  expect(p.latest.rendered).toBe('b')
})

// --- the sweep ------------------------------------------------------------------------

test('the first run starts at now and touches no old post', async () => {
  const r = rig({ cursor: null, waits: [closed('W1', 'kept')], lines: [askingPost()] })
  expect((await sweepSettled(r.deps)).status).toBe('first-run')
  expect(r.edits).toEqual([])
  expect(r.state.value).toEqual({ cursor: '2026-12-12T23:30:00.000Z', done: [] })
})

test('a kept ask: the asking post keeps its text, gains the line at the top, and loses its untapped buttons', async () => {
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost()] })
  expect((await sweepSettled(r.deps)).status).toBe('done')
  expect(r.edits).toEqual([{
    chat_id: CHAT, message_id: ASK,
    text: '✓ Answered 5:05p\nShould we ship the deck?',
    other: { entities: [], reply_markup: { inline_keyboard: [] } },
  }])
  expect(r.state.value).toEqual({ cursor: '2026-12-12T23:05:00.000Z', done: ['W1'] })
  expect(r.logged[0]).toMatchObject({ wait: 'W1', status: 'done', edited: [{ message_id: ASK, role: 'ask' }] })
})

test('a declined ask leaves Withdrawn on the asking post', async () => {
  const r = rig({ waits: [closed('W1', 'declined')], lines: [askingPost()] })
  await sweepSettled(r.deps)
  expect(r.edits[0].text).toBe('✓ Withdrawn 5:05p\nShould we ship the deck?')
})

test('a deferred or broken wait does nothing, and the cursor passes it', async () => {
  for (const d of ['deferred', 'broken'] as const) {
    const r = rig({ waits: [closed('W1', d)], lines: [askingPost()] })
    await sweepSettled(r.deps)
    expect(r.edits).toEqual([])
    expect(r.state.value?.done).toEqual(['W1'])
  }
})

test('a wait re-opened after a not-now is handled when it is closed again', async () => {
  const lines = [askingPost()]
  const first = rig({ waits: [closed('W1', 'deferred')], lines })
  await sweepSettled(first.deps)
  expect(first.edits).toEqual([])
  const again = rig({ waits: [closed('W1', 'kept', { disposed_at: '2026-12-12T23:40:00Z' })], lines })
  again.state.value = first.state.value
  await sweepSettled(again.deps)
  expect(again.edits).toHaveLength(1)
  expect(again.edits[0].text).toBe('✓ Answered 5:40p\nShould we ship the deck?')
})

test('a post a tap already marked is left alone', async () => {
  const marked = askingPost({ keyboard: [[{ text: '✓ Yes', callback_data: 'fz:0', style: 'success' }]] })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [marked] })
  await sweepSettled(r.deps)
  expect(r.edits).toEqual([])
  expect(r.logged[0].left).toEqual([{ message_id: ASK, role: 'ask', why: 'already marked by a tap' }])
})

test('a post with separate questions is left alone: add nothing, remove nothing', async () => {
  const separate = askingPost({ keyboard: [[{ text: 'Yes', callback_data: 'sq|ask:yes' }]] })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [separate] })
  await sweepSettled(r.deps)
  expect(r.edits).toEqual([])
  expect(r.logged[0].left).toEqual([{ message_id: ASK, role: 'ask', why: 'separate questions: rows_are_separate_questions' }])
})

test('a post another open wait names is left alone until that wait closes too', async () => {
  const r = rig({ waits: [closed('W1', 'kept'), wait('W2', { link: null, yes_link: ASK_LINK })], lines: [askingPost()] })
  await sweepSettled(r.deps)
  expect(r.edits).toEqual([])
  expect(r.logged[0].left).toEqual([{ message_id: ASK, role: 'ask', why: 'another open wait names this post' }])
})

test('a pointing post keeps its bold and its link, and only the line carrying the ask is struck', async () => {
  const rendered = `Done with it\nSee ${ASK_LINK}\nKeep this`
  const keepAt = rendered.indexOf('Keep')
  const point = out(9800, {
    ts: '2026-12-12T20:30:00.000Z', rendered,
    entities: [{ type: 'bold', offset: 0, length: 4 }, { type: 'text_link', offset: keepAt, length: 4, url: 'https://example.com' }],
  })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost(), point] })
  await sweepSettled(r.deps)
  const e = r.edits.find(x => x.message_id === 9800)!
  const line2End = `Done with it\nSee ${ASK_LINK}`.length
  expect(e.text).toBe(`Done with it\nSee ${ASK_LINK}${SUFFIX}\nKeep this`)
  expect(e.other.entities).toEqual([
    { type: 'bold', offset: 0, length: 4 },
    { type: 'text_link', offset: keepAt + SUFFIX.length, length: 4, url: 'https://example.com' },
    { type: 'strikethrough', offset: 13, length: line2End - 13 },
  ])
  // The post had no keyboard, and none is given back.
  expect(e.other.reply_markup).toEqual({ inline_keyboard: [] })
})

test('a pointing post with its own question keeps its Yes and No, style included, when the only ask it links to is settled', async () => {
  const yesNo = [[{ text: 'Yes', callback_data: 'ask:yes', style: 'success' }, { text: 'No', callback_data: 'ask:no' }]]
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Related to ${ASK_LINK}\nMay I do the second? Yes / No`, keyboard: yesNo })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost(), point] })
  await sweepSettled(r.deps)
  const e = r.edits.find(x => x.message_id === 9800)!
  expect(e.text).toBe(`Related to ${ASK_LINK}${SUFFIX}\nMay I do the second? Yes / No`)
  expect(e.other.reply_markup).toEqual({ inline_keyboard: yesNo })
})

test('two asks on one pointing post, one settled: the settled line is struck, and the buttons stay', async () => {
  const point = out(9800, {
    ts: '2026-12-12T20:30:00.000Z',
    rendered: `First ${ASK_LINK}\nSecond ${OTHER_LINK}`,
    keyboard: [[{ text: 'Open', callback_data: 'omf:abc', style: 'primary' }]],
  })
  const otherPost = out(OTHER_ASK, { rendered: 'The second question?', keyboard: [[{ text: 'Yes', callback_data: 'ask:yes' }]] })
  const waits = [closed('W1', 'kept'), wait('W2', { link: OTHER_LINK })]
  const r = rig({ waits, lines: [askingPost(), otherPost, point] })
  await sweepSettled(r.deps)
  const first = r.edits.find(e => e.message_id === 9800)!
  expect(first.text).toBe(`First ${ASK_LINK}${SUFFIX}\nSecond ${OTHER_LINK}`)
  expect(first.other.reply_markup).toEqual({ inline_keyboard: [[{ text: 'Open', callback_data: 'omf:abc', style: 'primary' }]] })
  // W2 is then closed; the sweep reads the teed line, and strikes the second line. The buttons are given back as they were.
  const later = rig({ waits: [closed('W1', 'kept'), closed('W2', 'declined', { disposed_at: '2026-12-12T23:10:00Z', link: OTHER_LINK })], lines: [askingPost(), otherPost, point] })
  later.state.value = { cursor: '2026-12-12T23:05:00.000Z', done: ['W1'] }
  // The first sweep's edit to the pointing post, as the bridge would have logged it.
  later.teed.push(...r.teed)
  await sweepSettled(later.deps)
  const second = later.edits.find(e => e.message_id === 9800)!
  expect(second.text).toBe(`First ${ASK_LINK}${SUFFIX}\nSecond ${OTHER_LINK} ✓ Withdrawn 5:10p`)
  expect(second.other.reply_markup).toEqual({ inline_keyboard: [[{ text: 'Open', callback_data: 'omf:abc', style: 'primary' }]] })
})

test('a pointing post with a copy button is left alone and counted, whether or not the ask it points to is open', async () => {
  const copyKeyboard = [[{ text: 'Run', copy: true }]]
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Ask ${ASK_LINK}\nand ${OTHER_LINK}`, keyboard: copyKeyboard })
  const open = rig({ waits: [closed('W1', 'kept'), wait('W2', { link: OTHER_LINK })], lines: [askingPost(), point] })
  await sweepSettled(open.deps)
  expect(open.edits.find(e => e.message_id === 9800)).toBeUndefined()
  expect(open.logged[0].left).toContainEqual({ message_id: 9800, role: 'pointing', why: 'a copy button: its keyboard could not be put back' })

  const settledAll = rig({ waits: [closed('W1', 'kept'), closed('W2', 'kept', { disposed_at: '2026-12-12T23:04:00Z' })], lines: [askingPost(), point] })
  await sweepSettled(settledAll.deps)
  expect(settledAll.edits.find(e => e.message_id === 9800)).toBeUndefined()
  expect(settledAll.logged[0].left).toContainEqual({ message_id: 9800, role: 'pointing', why: 'a copy button: its keyboard could not be put back' })
})

test('a pointing post with its own Yes and No and a copy button is left alone when the only ask it links to is settled', async () => {
  const keyboard = [[{ text: 'Yes', callback_data: 'ask:yes' }, { text: 'Run', copy: true }]]
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Related to ${ASK_LINK}\nRun it?`, keyboard })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost(), point] })
  await sweepSettled(r.deps)
  expect(r.edits.find(e => e.message_id === 9800)).toBeUndefined()
  expect(r.logged[0].left).toContainEqual({ message_id: 9800, role: 'pointing', why: 'a copy button: its keyboard could not be put back' })
})

test('a closed wait that touches no post of this bot\'s asks no zone; one that writes a post asks it once', async () => {
  let zoneCalls = 0
  const zone = async () => { zoneCalls++; return 'America/Chicago' }
  const quiet = rig({ waits: [closed('W1', 'kept', { link: 'https://t.me/c/4286764447/1/1' })], lines: [askingPost(), out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: 'Nothing here', keyboard: [] })] })
  quiet.deps.zone = zone
  await sweepSettled(quiet.deps)
  expect(zoneCalls).toBe(0)
  expect(quiet.edits).toEqual([])
  expect(quiet.logged[0]).toMatchObject({ status: 'done', edited: [] })

  zoneCalls = 0
  const writing = rig({ waits: [closed('W1', 'kept')], lines: [askingPost(), out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `See ${ASK_LINK}`, keyboard: [] })] })
  writing.deps.zone = zone
  await sweepSettled(writing.deps)
  expect(zoneCalls).toBe(1)
  expect(writing.edits.map(e => e.message_id)).toEqual([ASK, 9800])
})

test('an agent who edited a post after the answer has the last word: the sweep does not touch it', async () => {
  const agent = out(ASK, { ts: '2026-12-12T23:20:00.000Z', rendered: 'Should we ship the deck? (edited)', keyboard: [] })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [agent] })
  await sweepSettled(r.deps)
  expect(r.edits).toEqual([])
  expect(r.logged[0].left).toEqual([{ message_id: ASK, role: 'ask', why: 'an agent edited it after the answer: its text wins' }])
})

test('a line the log holds without Telegram\'s text is left alone and counted, for an ask or a pointing post', async () => {
  const bare = { ...out(ASK), rendered: undefined } as Line
  delete bare.rendered
  delete bare.entities
  const pointing = { ...out(9800, { ts: '2026-12-12T20:30:00.000Z' }), text: `see ${ASK_LINK}` }
  const r = rig({ waits: [closed('W1', 'kept')], lines: [bare, pointing] })
  await sweepSettled(r.deps)
  expect(r.edits).toEqual([])
  expect(r.logged[0].left).toEqual([
    { message_id: ASK, role: 'ask', why: 'logged without Telegram\'s text, so it cannot be edited from the log' },
    { message_id: 9800, role: 'pointing', why: 'logged without Telegram\'s text' },
  ])
})

test('a DM is never a post in the log, so it is never edited', async () => {
  const dm = out(ASK, { rendered: 'Should we ship the deck?', chat_id: '4286764447' })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [dm] })
  await sweepSettled(r.deps)
  expect(r.edits).toEqual([])
  expect(r.logged[0].left).toEqual([])
  expect(r.logged[0].why).toBe('no post of this bot is named by the link or the yes_link')
})

test('the edit is logged as the post now stands, from Telegram\'s answer, and marked as the sweep\'s', async () => {
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost()] })
  await sweepSettled(r.deps)
  expect(r.teed).toHaveLength(1)
  expect(r.teed[0]).toMatchObject({ dir: 'out', edit: true, message_id: ASK, rendered: '✓ Answered 5:05p\nShould we ship the deck?', settled_by: 'W1', keyboard: [] })
})

test('a row that is never twice: after an edit, the next sweep reads the line and edits nothing', async () => {
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost()] })
  await sweepSettled(r.deps)
  expect(r.edits).toHaveLength(1)
  // A restart before the cursor was saved: the same row is read again, with the bridge's own edit in the log.
  r.state.value = { cursor: CURSOR, done: [] }
  const again = await sweepSettled(r.deps)
  expect(again.status).toBe('done')
  expect(r.edits).toHaveLength(1)
  expect(r.logged.at(-1)?.already).toEqual([{ message_id: ASK, role: 'ask' }])
})

test('a restart between the edit and the cursor save edits nothing twice', async () => {
  let fail = true
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost()], save: () => { if (fail) { fail = false; throw new Error('disk full') } } })
  await expect(sweepSettled(r.deps)).rejects.toThrow('disk full')
  expect(r.edits).toHaveLength(1)
  // The next sweep: the cursor never moved, so the row comes round again, and its line is already there.
  const next = await sweepSettled(r.deps)
  expect(next.status).toBe('done')
  expect(r.edits).toHaveLength(1)
})

test('an unreadable store is skipped, nothing moves, and the next sweep tries again', async () => {
  const r = rig({ read: async () => ({ ok: false, detail: 'promise-store rc 75' }), lines: [askingPost()] })
  const before = r.state.value
  expect((await sweepSettled(r.deps)).status).toBe('unread')
  expect(r.edits).toEqual([])
  expect(r.state.value).toBe(before)
})

test('an unreadable post log stops the row, and the cursor stays where it was', async () => {
  const r = rig({ waits: [closed('W1', 'kept')], readLines: () => undefined })
  expect((await sweepSettled(r.deps)).status).toBe('retry')
  expect(r.edits).toEqual([])
  expect(r.state.value?.cursor).toBe(CURSOR)
})

test('"message is not modified" and "message to edit not found" are ends: the row is done, not retried', async () => {
  for (const description of ['Bad Request: message is not modified: specified new message content', 'Bad Request: message to edit not found']) {
    const r = rig({
      waits: [closed('W1', 'kept')], lines: [askingPost()],
      edit: async () => { throw Object.assign(new Error(description), { description }) },
    })
    expect((await sweepSettled(r.deps)).status).toBe('done')
    expect(r.state.value?.done).toEqual(['W1'])
  }
})

test('another Telegram error is tried again: the row stays, and so does the cursor', async () => {
  let fail = true
  const r = rig({
    waits: [closed('W1', 'kept')], lines: [askingPost()],
    edit: async (chat_id, message_id, text, other) => {
      if (fail) { fail = false; throw Object.assign(new Error('Too Many Requests'), { description: 'Too Many Requests: retry after 30', error_code: 429 }) }
      return { message_id, text, entities: (other.entities as Ent[]) ?? [] }
    },
  })
  expect((await sweepSettled(r.deps)).status).toBe('retry')
  expect(r.state.value?.cursor).toBe(CURSOR)
  expect((await sweepSettled(r.deps)).status).toBe('done')
  expect(r.state.value?.done).toEqual(['W1'])
})

test('rows are handled oldest first, and a row that must be tried again holds the rows after it', async () => {
  const otherAsk = out(OTHER_ASK, { rendered: 'Second question?', keyboard: [[{ text: 'Yes', callback_data: 'ask:yes' }]] })
  const waits = [closed('W1', 'kept'), closed('W2', 'kept', { link: OTHER_LINK, disposed_at: '2026-12-12T23:10:00Z' })]
  const r = rig({
    waits, lines: [askingPost(), otherAsk],
    edit: async (chat_id, message_id) => {
      if (message_id === ASK) throw refused('Internal Server Error', 500)
      return { message_id, text: '', entities: [] }
    },
  })
  expect((await sweepSettled(r.deps)).status).toBe('retry')
  expect(r.state.value?.cursor).toBe(CURSOR)
  expect(r.logged.map(l => l.wait)).toEqual(['W1'])
})

test('one line to the log per row: the wait, the posts edited, and what was left alone', async () => {
  const r = rig({ waits: [closed('W1', 'kept'), closed('W2', 'deferred', { disposed_at: '2026-12-12T23:06:00Z', link: OTHER_LINK })], lines: [askingPost(), out(OTHER_ASK, { rendered: 'x' })] })
  await sweepSettled(r.deps)
  expect(r.logged.map(l => l.wait)).toEqual(['W1', 'W2'])
  expect(r.logged[1]).toMatchObject({ disposition: 'deferred', status: 'done' })
})

// --- the two readers --------------------------------------------------------------------

test('the state file: absent is the first run, a saved state reads back, and an unreadable one throws', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settle-state-'))
  try {
    const store = fileSettleStore(join(dir, 'settled.json'))
    expect(store.load()).toBeUndefined()
    store.save({ cursor: CURSOR, done: ['W1'] })
    expect(store.load()).toEqual({ cursor: CURSOR, done: ['W1'] })
    writeFileSync(join(dir, 'settled.json'), '{not json')
    expect(() => store.load()).toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the post log is read rotated generation first; a line that does not parse is skipped, counted, and its post set aside', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settle-log-'))
  try {
    writeFileSync(join(dir, `${BOT}.jsonl.1`), JSON.stringify(out(1, { rendered: 'old' })) + '\n')
    writeFileSync(join(dir, `${BOT}.jsonl`), JSON.stringify(out(2, { rendered: 'new' })) + '\n')
    const read = readPostLogLines(dir, BOT)!
    expect(read.lines.map(l => l.rendered)).toEqual(['old', 'new'])
    expect(read).toMatchObject({ unparsed: 0, damaged: [] })
    // A line cut short, after its ids: skipped, counted, and its post (message 3) set aside.
    writeFileSync(join(dir, `${BOT}.jsonl`), JSON.stringify(out(2, { rendered: 'new' })) + '\n' + `{"ts":"x","dir":"out","chat_id":"${CHAT}","message_id":3,"rend`)
    const cut = readPostLogLines(dir, BOT)!
    expect(cut.lines.map(l => l.message_id)).toEqual([1, 2])
    expect(cut).toMatchObject({ unparsed: 1, damaged: [{ chat_id: CHAT, message_id: 3 }] })
    expect(readPostLogLines(join(dir, 'absent'), BOT)).toEqual({ lines: [], unparsed: 0, damaged: [] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- the production readers, and the wiring ----------------------------------------------

test('an edit is built from the logged Telegram text, never from the markdown the agent wrote', async () => {
  const asking = { ...askingPost(), text: '*Should* we ship the deck?' }
  const r = rig({ waits: [closed('W1', 'kept')], lines: [asking] })
  await sweepSettled(r.deps)
  expect(r.edits[0].text).toBe('✓ Answered 5:05p\nShould we ship the deck?')
})

test('the waits reader: rows on success, and nothing at all when promise-store fails, is cut, or prints a bad line', async () => {
  const { readWaitsOnMonty } = await import('./settle.ts')
  const row = JSON.stringify(closed('W1', 'kept'))
  const ok = await readWaitsOnMonty(async () => ({ rc: 0, stdout: `${row}\n${row}\n`, stderr: '', truncated: false }))
  expect(ok).toMatchObject({ ok: true })
  expect(ok.ok && ok.rows.map(r => r.id)).toEqual(['W1', 'W1'])
  expect(await readWaitsOnMonty(async () => ({ rc: 75, stdout: '', stderr: 'CANONICAL STORE UNREACHABLE\n', truncated: false }))).toMatchObject({ ok: false })
  expect(await readWaitsOnMonty(async () => ({ rc: 0, stdout: row, stderr: '', truncated: true }))).toMatchObject({ ok: false })
  expect(await readWaitsOnMonty(async () => ({ rc: 0, stdout: `${row}\n{partial`, stderr: '', truncated: false }))).toMatchObject({ ok: false })
  expect(await readWaitsOnMonty(async () => { throw new Error('spawn failed') })).toMatchObject({ ok: false })
})

test('the zone is resolve-monty-tz\'s answer, and Chicago when it fails or names no zone', async () => {
  const { resolveZone } = await import('./settle.ts')
  const run = (rc: number, stdout: string) => async () => ({ rc, stdout, stderr: '', truncated: false })
  expect(await resolveZone(run(0, 'Europe/Paris\n'))).toBe('Europe/Paris')
  expect(await resolveZone(run(1, 'Europe/Paris\n'))).toBe('America/Chicago')
  expect(await resolveZone(run(0, 'Not/AZone\n'))).toBe('America/Chicago')
  expect(await resolveZone(async () => { throw new Error('gone') })).toBe('America/Chicago')
})

test('the sweep is wired in the bridge beside the pin sweep, one pass at a time, and the pin interval is unchanged', async () => {
  const src = await Bun.file(join(import.meta.dir, 'server.ts')).text()
  expect(src).toContain('setInterval(settleSweep, SETTLE_SWEEP_MS).unref()')
  expect(src).toContain('if (settling) return')
  expect(src.indexOf('settleSweep()')).toBeGreaterThan(src.indexOf('setInterval(pinSweep, PIN_SWEEP_MS)'))
  const pin = await import('./pin.ts')
  expect(pin.PIN_SWEEP_MS).toBe(10 * 60 * 1000)
  const settle = await import('./settle.ts')
  expect(settle.SETTLE_SWEEP_MS).toBe(2 * 60 * 1000)
})

// --- two spellings of one message --------------------------------------------------------

test('a link with the topic and a link without it name one message, with or without a ? or # tail', () => {
  const short = 'https://t.me/c/4286764447/9787'
  const long = 'https://t.me/c/4286764447/9647/9787'
  expect(parseLink(`${short}?single`)).toEqual({ chat_id: CHAT, thread_id: null, message_id: 9787 })
  expect(parseLink(`${long}#msg`)).toEqual({ chat_id: CHAT, thread_id: 9647, message_id: 9787 })
  const text = `a ${short} b ${long}?x=1 c ${ASK_LINK}#y`
  expect(linkRanges(text, [], short)).toHaveLength(3)
  expect(linkRanges(text, [], ASK_LINK)).toHaveLength(3)
  expect(linkRanges(text, [], OTHER_LINK)).toEqual([])
  expect(linkRanges('x', [{ type: 'text_link', offset: 0, length: 1, url: short }], ASK_LINK)).toEqual([{ start: 0, end: 1 }])
})

test('a wait named by the short spelling settles the post that carries the long one, and both are edited', async () => {
  const short = 'https://t.me/c/4286764447/9787'
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Pending ${ASK_LINK}\nKeep` })
  const r = rig({ waits: [closed('W1', 'kept', { link: short })], lines: [askingPost(), point] })
  await sweepSettled(r.deps)
  expect(r.edits.map(e => e.message_id).sort()).toEqual([ASK, 9800])
  expect(r.edits.find(e => e.message_id === 9800)!.text).toBe(`Pending ${ASK_LINK}${SUFFIX}\nKeep`)
})

// --- a pointing post whatever bot sent the ask ----------------------------------------

test('a pointing post of this bot is struck when the ask is another bot\'s: the asking post is not in this log', async () => {
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Pending ${ASK_LINK}\nKeep` })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [point] })
  expect((await sweepSettled(r.deps)).status).toBe('done')
  expect(r.edits).toHaveLength(1)
  expect(r.edits[0]).toMatchObject({ message_id: 9800, text: `Pending ${ASK_LINK}${SUFFIX}\nKeep` })
  expect(r.logged[0]).toMatchObject({ status: 'done', edited: [{ message_id: 9800, role: 'pointing' }] })
  expect(r.logged[0].why).toBe('no post of this bot is named by the link or the yes_link')
})

test('a post sent before the ask it names is not touched: a pointing post is one sent after its ask', async () => {
  const earlier = out(9700, { ts: '2026-12-12T20:30:00.000Z', rendered: `Early ${ASK_LINK}` })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost(), earlier] })
  await sweepSettled(r.deps)
  expect(r.edits.map(e => e.message_id)).toEqual([ASK])
})

test('a wait opened after its pointing post was sent still strikes the post, which is ordered by message id', async () => {
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Pending ${ASK_LINK}` })
  const r = rig({ waits: [closed('W1', 'kept', { given_at: '2026-12-12T21:00:00Z' })], lines: [askingPost(), point] })
  await sweepSettled(r.deps)
  expect(r.edits.find(e => e.message_id === 9800)?.text).toBe(`Pending ${ASK_LINK}${SUFFIX}`)
})

// --- the day's list is not an ask ------------------------------------------------------

test('the day\'s list named by a wait\'s yes_link takes no stamp: one of its lines settled, not the list', async () => {
  const list = out(9800, { rendered: 'Saturday, deadlines first:\n\n1. Cancel three subscriptions.\n2. AEB: the new deck.' })
  const w = closed('W1', 'kept', { link: 'https://mail.google.com/mail/#all/1a28', yes_link: 'https://t.me/c/4286764447/9647/9800' })
  const r = rig({ waits: [w], lines: [list], lists: [{ chat_id: CHAT, message_id: 9800 }] })
  expect((await sweepSettled(r.deps)).status).toBe('done')
  expect(r.edits).toHaveLength(0)
  expect(r.logged[0].left).toEqual([{ message_id: 9800, role: 'ask', why: "the day's list: only a line of it settled" }])
  // The same post, not pinned as the list, is an ask like any other.
  const plain = rig({ waits: [w], lines: [list] })
  await sweepSettled(plain.deps)
  expect(plain.edits[0].text.startsWith('✓ Answered 5:05p\n')).toBe(true)
})

test('the day\'s list is edited all day, so a line linking to an ask sent after the list is struck, and no other line', async () => {
  const list = out(9700, { rendered: `Saturday:\n1. Cancel ${OTHER_LINK}\n2. Deck ${ASK_LINK}` })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [list], lists: [{ chat_id: CHAT, message_id: 9700 }] })
  await sweepSettled(r.deps)
  expect(r.edits.map(e => e.text)).toEqual([`Saturday:\n1. Cancel ${OTHER_LINK}\n2. Deck ${ASK_LINK}${SUFFIX}`])
})

// --- a not-now is closed, not open ----------------------------------------------------

test('a not-now, reopened by huddle with the same link, and then kept: the deferred row does not hold the ask open', async () => {
  const deferred = closed('W1', 'deferred', { disposed_at: '2026-12-12T23:02:00Z' })
  const reopened = closed('W2', 'kept', { link: ASK_LINK, given_at: '2026-12-12T23:03:00Z', disposed_at: '2026-12-12T23:05:00Z' })
  const r = rig({ waits: [deferred, reopened], lines: [askingPost()] })
  await sweepSettled(r.deps)
  expect(r.logged.map(l => l.wait)).toEqual(['W1', 'W2'])
  expect(r.edits.map(e => e.message_id)).toEqual([ASK])
  expect(r.edits[0].text).toBe('✓ Answered 5:05p\nShould we ship the deck?')
})

test('a deferred row beside the kept row for the same ask leaves a pointing post\'s buttons as they were', async () => {
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Pending ${ASK_LINK}`, keyboard: [[{ text: 'Open', callback_data: 'omf:abc' }]] })
  const r = rig({
    waits: [closed('W1', 'deferred', { disposed_at: '2026-12-12T23:02:00Z' }), closed('W2', 'kept', { disposed_at: '2026-12-12T23:05:00Z' })],
    lines: [askingPost(), point],
  })
  await sweepSettled(r.deps)
  expect(r.edits.find(e => e.message_id === 9800)!.other.reply_markup).toEqual({ inline_keyboard: [[{ text: 'Open', callback_data: 'omf:abc' }]] })
})

// --- an edit that cannot pass is an end for its post, and a retry is bounded ------------

const refused = (description: string, error_code: number) => Object.assign(new Error(description), { description, error_code })

test('a refusal that will not pass ends its post, logged with the reason, and the row goes on to the next post', async () => {
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Pending ${ASK_LINK}` })
  const r = rig({
    waits: [closed('W1', 'kept')], lines: [askingPost(), point],
    edit: async (chat_id, message_id, text, other) => {
      if (message_id === ASK) throw refused("Bad Request: message can't be edited", 400)
      r.edits.push({ chat_id, message_id, text, other })
      return { message_id, text, entities: (other.entities as Ent[]) ?? [] }
    },
  })
  expect((await sweepSettled(r.deps)).status).toBe('done')
  expect(r.state.value?.cursor).toBe('2026-12-12T23:05:00.000Z')
  expect(r.edits.map(e => e.message_id)).toEqual([9800])
  expect(r.logged[0].left).toEqual([{ message_id: ASK, role: 'ask', why: "Telegram refused the edit: Bad Request: message can't be edited" }])
})

test('a lost right (403) ends its post, and a 429 or a 5xx holds the row', async () => {
  const lost = rig({
    waits: [closed('W1', 'kept')], lines: [askingPost()],
    edit: async () => { throw refused('Forbidden: bot was kicked from the group chat', 403) },
  })
  expect((await sweepSettled(lost.deps)).status).toBe('done')
  expect(lost.logged[0].left).toEqual([{ message_id: ASK, role: 'ask', why: 'Telegram refused the edit: Forbidden: bot was kicked from the group chat' }])
  for (const code of [429, 500, 502]) {
    const held = rig({ waits: [closed('W1', 'kept')], lines: [askingPost()], edit: async () => { throw refused('Telegram is down', code) } })
    expect((await sweepSettled(held.deps)).status).toBe('retry')
    expect(held.state.value?.cursor).toBe(CURSOR)
  }
})

test('a row that keeps failing is given up after 10 tries, its state is kept between them, and the cursor moves on', async () => {
  const r = rig({
    waits: [closed('W1', 'kept')], lines: [askingPost()],
    edit: async () => { throw refused('Internal Server Error', 500) },
  })
  for (let i = 1; i < 10; i++) {
    expect((await sweepSettled(r.deps)).status).toBe('retry')
    expect(r.state.value?.tries).toEqual({ wait: 'W1', n: i })
    expect(r.state.value?.cursor).toBe(CURSOR)
  }
  expect((await sweepSettled(r.deps)).status).toBe('done')
  expect(r.state.value).toEqual({ cursor: '2026-12-12T23:05:00.000Z', done: ['W1'] })
  expect(r.logged.at(-1)).toMatchObject({ wait: 'W1', status: 'given-up', tries: 10 })
})

test('an edit that would pass 4,096 characters is not tried, and the post is counted', async () => {
  const long = 'x'.repeat(4090)
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost({ rendered: long })] })
  expect((await sweepSettled(r.deps)).status).toBe('done')
  expect(r.edits).toEqual([])
  expect(r.logged[0].left).toEqual([{ message_id: ASK, role: 'ask', why: "the edit would be 4107 characters, past Telegram's 4096" }])
})

test('the tries are kept in the state file, and an unreadable state fails the read rather than resetting the count', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settle-tries-'))
  try {
    const store = fileSettleStore(join(dir, 'settled.json'))
    store.save({ cursor: CURSOR, done: [], tries: { wait: 'W1', n: 4 } })
    expect(store.load()).toEqual({ cursor: CURSOR, done: [], tries: { wait: 'W1', n: 4 } })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- a line that does not parse ---------------------------------------------------------

test('a line that does not parse does not stop the sweep: the other posts are edited, and the count is logged', async () => {
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost()], unparsed: 1 })
  expect((await sweepSettled(r.deps)).status).toBe('done')
  expect(r.edits.map(e => e.message_id)).toEqual([ASK])
  expect(r.logged[0]).toMatchObject({ status: 'done', unparsed: 1 })
})

test('a post whose line did not parse is left alone and counted, so an agent\'s later text is never overwritten from an older copy', async () => {
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Pending ${ASK_LINK}` })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost(), point], damaged: [{ chat_id: CHAT, message_id: ASK }, { chat_id: CHAT, message_id: 9800 }] })
  expect((await sweepSettled(r.deps)).status).toBe('done')
  expect(r.edits).toEqual([])
  expect(r.logged[0].left).toEqual([
    { message_id: ASK, role: 'ask', why: 'a line of its log did not parse: left alone' },
    { message_id: 9800, role: 'pointing', why: 'a line of its log did not parse: left alone' },
  ])
  expect(r.state.value?.cursor).toBe('2026-12-12T23:05:00.000Z')
})

// --- the preview an edit gives back ---------------------------------------------------

test('an edit gives back the preview the post has, and the log keeps the one Telegram answers with', async () => {
  const off = { is_disabled: true }
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Pending ${ASK_LINK}` })
  ;(point as Line).link_preview_options = off
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost(), point] })
  await sweepSettled(r.deps)
  expect(r.edits.find(e => e.message_id === 9800)!.other.link_preview_options).toEqual(off)
  expect(r.edits.find(e => e.message_id === ASK)!.other.link_preview_options).toBeUndefined()
  expect(r.teed.find(t => t.message_id === 9800)).toMatchObject({ link_preview_options: off })
})

test('no Telegram answer holds the row; a refusal Telegram described, with no code, ends its post', async () => {
  const network = rig({ waits: [closed('W1', 'kept')], lines: [askingPost()], edit: async () => { throw new TypeError('fetch failed') } })
  expect((await sweepSettled(network.deps)).status).toBe('retry')
  const described = rig({ waits: [closed('W1', 'kept')], lines: [askingPost()], edit: async () => { throw Object.assign(new Error('Forbidden'), { description: 'Forbidden: bot is blocked' }) } })
  expect((await sweepSettled(described.deps)).status).toBe('done')
  expect(described.logged[0].left).toEqual([{ message_id: ASK, role: 'ask', why: 'Telegram refused the edit: Forbidden: bot is blocked' }])
})

// --- the four rules of the vet of 4ddbdc5 ----------------------------------------------

test('rule 1: a pointing post is left alone while another open wait names the message it points to; the last of those waits to close marks it', async () => {
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Pending ${ASK_LINK}\nKeep` })
  const first = rig({ waits: [closed('W1', 'kept'), wait('W2')], lines: [askingPost(), point] })
  await sweepSettled(first.deps)
  expect(first.edits.find(e => e.message_id === 9800)).toBeUndefined()
  expect(first.logged[0].left).toContainEqual({ message_id: 9800, role: 'pointing', why: 'another open wait names the message it points to' })

  const last = rig({
    waits: [closed('W1', 'kept'), closed('W2', 'kept', { disposed_at: '2026-12-12T23:10:00Z' })],
    lines: [askingPost(), point],
  })
  last.state.value = { cursor: '2026-12-12T23:05:00.000Z', done: ['W1'] }
  await sweepSettled(last.deps)
  expect(last.edits.find(e => e.message_id === 9800)!.text).toBe(`Pending ${ASK_LINK} ✓ Answered 5:10p\nKeep`)
})

test('rule 2: a line with another link is not struck whole; the settled link\'s words are struck, and the words follow them', async () => {
  const head = `TestFlight check ${OTHER_LINK} and `
  const rendered = `${head}Spotify login, then more\nKeep`
  const at = head.length
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered, entities: [{ type: 'text_link', offset: at, length: 13, url: ASK_LINK }] })
  const r = rig({ waits: [closed('W1', 'declined', { disposed_at: '2026-12-12T20:35:00Z' })], lines: [askingPost(), point] })
  await sweepSettled(r.deps)
  const e = r.edits.find(x => x.message_id === 9800)!
  expect(e.text).toBe(`${head}Spotify login ✓ Withdrawn 2:35p, then more\nKeep`)
  expect(e.other.entities).toEqual([
    { type: 'text_link', offset: at, length: 13, url: ASK_LINK },
    { type: 'strikethrough', offset: at, length: 13 },
  ])
  expect(r.logged[0].edited).toContainEqual({ message_id: 9800, role: 'pointing', whole: 0, words: 1 })
})

test('rule 2: a line over 300 characters is not struck whole, even with its one link: the link\'s words are', async () => {
  const pad = 'x '.repeat(150).trimEnd()
  const rendered = `${pad} ${ASK_LINK}`
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost(), point] })
  await sweepSettled(r.deps)
  const e = r.edits.find(x => x.message_id === 9800)!
  expect(e.text).toBe(`${pad} ${ASK_LINK}${SUFFIX}`)
  expect(e.other.entities).toEqual([{ type: 'strikethrough', offset: pad.length + 1, length: ASK_LINK.length }])
  expect(r.logged[0].edited).toContainEqual({ message_id: 9800, role: 'pointing', whole: 0, words: 1 })
})

test('rule 4: a link whose words already lie in a strikethrough is done, whatever time is written after it', async () => {
  const rendered = `Old ${ASK_LINK} ✓ Answered 9:00a\nKeep`
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered, entities: [{ type: 'strikethrough', offset: 0, length: 4 + ASK_LINK.length }] })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost(), point] })
  await sweepSettled(r.deps)
  expect(r.edits.find(e => e.message_id === 9800)).toBeUndefined()
  expect(r.logged[0].already).toContainEqual({ message_id: 9800, role: 'pointing' })
})

test('rule 4: two waits on one message closing in one sweep strike the line once, and the post is never written twice', async () => {
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Pending ${ASK_LINK}\nKeep` })
  const r = rig({
    waits: [closed('W1', 'kept', { disposed_at: '2026-12-12T23:05:00Z' }), closed('W2', 'declined', { disposed_at: '2026-12-12T23:10:00Z' })],
    lines: [askingPost(), point],
  })
  await sweepSettled(r.deps)
  expect(r.edits.filter(e => e.message_id === 9800).map(e => e.text)).toEqual([`Pending ${ASK_LINK}${SUFFIX}\nKeep`])
  expect(r.edits.filter(e => e.message_id === ASK)).toHaveLength(1)
})

test('two links to one settled ask on one line leave the post alone and counted: the words for that line are not guessed', async () => {
  const point = out(9800, { ts: '2026-12-12T20:30:00.000Z', rendered: `Pending ${ASK_LINK} and ${ASK_LINK}\nKeep` })
  const r = rig({ waits: [closed('W1', 'kept')], lines: [askingPost(), point] })
  await sweepSettled(r.deps)
  expect(r.edits.find(e => e.message_id === 9800)).toBeUndefined()
  expect(r.logged[0].left).toContainEqual({ message_id: 9800, role: 'pointing', why: 'two links to the settled ask on one line: left alone' })
})
