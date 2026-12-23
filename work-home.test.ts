/**
 * Work has one home (work-home.ts), and the send paths that ask it (outbound.ts,
 * runReply and runEditMessage).
 *
 * Brief: agents/Grady/design/BRIEF-work-has-one-home-2026-12-22.
 * Nothing here calls Telegram. The real server.ts is run over a stub Bot API in
 * post-notes.test.ts, "end to end, work home".
 */

import { test, expect } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { spawnOutput } from './invite-excuse.ts'
import type { ReplyCheck } from './one-answer.ts'
import { runEditMessage, runReply, type EditPost, type NotePost } from './outbound.ts'
import { ACCESS_TIMEOUT_MS } from './responder.ts'
import { checkWorkHome, HELD_ONCE_MS, HeldWork, parseWorkHomes, signsOfDetail, workHomesPath, workHomesReader, type Work, type WorkDeps, type WorkRead } from './work-home.ts'
import replay from './work-home.replay.json'

const GROUP = '-1004286764447'
const NOW = Date.parse('2026-12-22T18:00:00Z')
const MIN = 60_000
const HOME_LINK = 'https://t.me/c/4286764447/519/12020'

const ALDEN: Work = { slug: 'alden', name: 'The Alden papers', topic: '519', topic_name: 'Personal Finance', owner: 'Vera', home: 12020, pairs: [['Alden', 'papers'], ['Alden', 'forms']] }
const BOAT: Work = { slug: 'boat', name: 'The boat sale', topic: '1088', topic_name: 'Attio', owner: 'Brody', pairs: [['boat', 'survey']] }
/** Four signs, and a pair of ALDEN's. */
const DETAILS = 'Alden asked for the papers:\n1. one\n2. two\n3. three\n4. four'

type Over = Partial<WorkDeps> & { work?: Work[]; clock?: { now: number } }
function deps(over: Over = {}) {
  const { work, clock = { now: NOW }, ...rest } = over
  const errs: string[] = []
  const lines: Array<Record<string, unknown>> = []
  return {
    agent: 'Page',
    readWork: async (): Promise<WorkRead> => ({ ok: true, chat_id: GROUP, work: work ?? [ALDEN, BOAT] }),
    // 700 is this bot's message in Today, 701 one in Personal Finance, 702 one in General.
    ownMessage: (_c: string, m: number) => [700, 701, 702].includes(m),
    ownThread: (_c: string, m: number) => (m === 700 ? 9796 : m === 701 ? 519 : undefined),
    held: new HeldWork(),
    tee: (e: Record<string, unknown>) => { lines.push(e) },
    now: () => clock.now,
    stderr: (l: string) => { errs.push(l) },
    ...rest,
    errs, lines, clock,
  }
}
const post = (text = DETAILS, thread_id: number | undefined = 9796): NotePost => ({ chat_id: GROUP, thread_id, text })
const edit = (message_id: number, text = DETAILS): EditPost => ({ chat_id: GROUP, message_id, text })
const holds = async (p: NotePost | EditPost, over: Over = {}) => (await checkWorkHome(deps(over), p)).held !== undefined

/** The two send paths over a stub API, with the check wired as server.ts wires it. */
function sender(d: WorkDeps, o: { fail?: () => boolean; gate?: () => Promise<ReplyCheck> } = {}) {
  let next = 20_000
  const sent: string[] = []
  const api = {
    async sendMessage(_c: string, t: string) { if (o.fail?.()) throw new Error('Bad Gateway'); sent.push(t); return { message_id: next++, text: t } },
    async sendPhoto() { return { message_id: next++ } },
    async sendDocument() { return { message_id: next++ } },
    async editMessageText(_c: string, _m: number, t: string) { if (o.fail?.()) throw new Error('Bad Gateway'); sent.push(`edit: ${t}`); return true as const },
  }
  return {
    sent,
    reply: (text = DETAILS, thread = 9796) => runReply({
      api, loadAccess: () => ({}), assertAllowedChat: () => {}, assertSendable: () => {}, stopTyping: () => {},
      check: p => checkWorkHome(d, p, o.gate),
    }, { chat_id: GROUP, message_thread_id: thread, text }).then(r => r.content[0].text),
    edit: (message_id: number, text = DETAILS) => runEditMessage({ api, assertAllowedChat: () => {}, check: p => checkWorkHome(d, p) }, { chat_id: GROUP, message_id, text }).then(r => r.content[0].text),
  }
}

// --- the four conditions -----------------------------------------------------------------

test("work home, condition 1: a post in the work's own topic is never held, and one anywhere else is", async () => {
  expect(await holds(post(DETAILS, 519))).toBe(false)
  for (const t of [9796, 40, undefined]) expect(await holds({ chat_id: GROUP, thread_id: t, text: DETAILS })).toBe(true)
  // Another group, and a private chat, have no work on record.
  expect(await holds({ ...post(), chat_id: '-100999' })).toBe(false)
  expect(await holds({ ...post(), chat_id: '8123456789' })).toBe(false)
})

test('work home, condition 2: both words of one pair, whole and in any case; one name, one number, or words of two pairs hold nothing', async () => {
  const four = '\n1. one\n2. two\n3. three\n4. four'
  expect(await holds(post(`ALDEN's papers${four}`))).toBe(true)
  expect(await holds(post(`*Alden* wants _forms_${four}`))).toBe(true)
  for (const t of ['Alden', 'papers', '1517', 'Aldens papers', 'Alden newspapers', 'papers and forms', 'Alden survey']) expect([t, await holds(post(t + four))]).toEqual([t, false])
})

test('work home, condition 3: a link to the topic, to a message in it, or to the home message lets it through, plain or MarkdownV2', async () => {
  for (const l of [HOME_LINK, 'https://t.me/c/4286764447/519/7', 'https://t.me/c/4286764447/519', 'https://t.me/c/4286764447/12020', '[here](https://t.me/c/4286764447/519/12020)', 'https://t\\.me/c/4286764447/519/12020']) {
    expect([l, await holds(post(`${DETAILS}\n${l}`))]).toEqual([l, false])
  }
  for (const l of ['https://t.me/c/4286764447/9796/12020', 'https://t.me/c/999/519/12020', 'https://t.me/c/4286764447/5190', 'https://example.com/519/12020']) {
    expect([l, await holds(post(`${DETAILS}\n${l}`))]).toEqual([l, true])
  }
})

test('work home, condition 4: at least four signs of detail; three hold nothing', async () => {
  expect(await holds(post('Alden, papers:\n1. one\n2. two\n3. three'))).toBe(false)
  expect(await holds(post('Alden, papers:\n1. one\n2. two\n3. three\nFour is $5.'))).toBe(true)
})

test('work home: each numbered or bulleted line, dollar amount and sign word is one sign, each time it stands', () => {
  for (const [text, n] of [
    ['1. a\n2) b\n- c\n* d\n• e', 5], ['1\\. a\n*2\\.* b\n  - c\n> 3. d', 4], ['$5, $1,066.67 and \\$ 7', 3], ['5 dollars, 3.5, 12-22 and - this', 0],
    ['Missing: the statements. The statements still needs a balance.', 5], ['a statement, balances, mission, needs', 0], ['*bold* line\n--\n1.5 x', 0],
  ] as Array<[string, number]>) expect([text, signsOfDetail(text)]).toEqual([text, n])
})

// --- the error --------------------------------------------------------------------------

test('work home: a held post sends nothing, and the error names the work, its owner and the home link, and says that sending again goes through', async () => {
  const s = sender(deps())
  await expect(s.reply()).rejects.toThrow([
    'This gives the details of work that has its home in another topic, so nothing was sent.',
    `The Alden papers (Vera's): ${HOME_LINK}`,
    'Leave one line with the link here instead. If the details do belong here, send it again within 30 minutes and it goes through.',
  ].join('\n'))
  expect(s.sent).toEqual([])
})

test('work home: with no home message yet the error says who writes it first, and where', async () => {
  const c = await checkWorkHome(deps({ work: [{ ...ALDEN, home: undefined }] }), post())
  expect(c.held).toContain('no home message yet: Vera writes it first in Personal Finance')
})

// --- held once ---------------------------------------------------------------------------

test('work home, held once: the next post in the same topic about the same work goes through, whatever its text, and the one after is held once again', async () => {
  const s = sender(deps())
  await expect(s.reply()).rejects.toThrow('nothing was sent')
  expect(await s.reply(`Another text. ${DETAILS}`)).toBe('sent (id: 20000)')
  await expect(s.reply()).rejects.toThrow('nothing was sent')
  expect(await s.reply()).toBe('sent (id: 20001)')
})

test('work home, held once: for thirty minutes, in that topic, and for that work', async () => {
  const d = deps({ work: [ALDEN, { ...BOAT, pairs: [['boat', 'survey']] }] })
  const held = async (p: NotePost) => (await checkWorkHome(d, p)).held !== undefined
  expect(await held(post())).toBe(true)
  expect(await held(post(DETAILS, 40))).toBe(true)
  expect(await held(post(DETAILS.replace('Alden asked for the papers', 'The boat survey')))).toBe(true)
  d.clock.now += HELD_ONCE_MS
  expect(await held(post())).toBe(false)
  d.clock.now += 1
  // Past it: held afresh, and the next goes through again.
  expect(await held(post(DETAILS, 40))).toBe(true)
  expect(await held(post(DETAILS, 40))).toBe(false)
})

test('work home, held once: a post about two works is held once for both, and the hold on either lets it through', async () => {
  const both = `${DETAILS}\nAnd the boat survey.`
  const d = deps()
  const c = await checkWorkHome(d, post(both))
  expect(c.held).toContain('The Alden papers')
  expect(c.held).toContain('The boat sale')
  expect((await checkWorkHome(d, post(both))).held).toBeUndefined()
  const one = deps()
  expect((await checkWorkHome(one, post())).held).toBeDefined()
  expect((await checkWorkHome(one, post(both))).held).toBeUndefined()
})

test('work home, held once: a send Telegram refused does not spend it, so a held post cannot get stuck', async () => {
  let failing = true
  const d = deps()
  const s = sender(d, { fail: () => failing })
  await expect(s.reply()).rejects.toThrow('nothing was sent')
  await expect(s.reply()).rejects.toThrow('Bad Gateway')
  await expect(s.edit(700)).rejects.toThrow('Bad Gateway')
  failing = false
  expect(await s.reply()).toBe('sent (id: 20000)')
})

test('work home: every hold is one line in the post log, and what goes through after it adds one that names the hold', async () => {
  const d = deps()
  const s = sender(d)
  await expect(s.reply()).rejects.toThrow()
  const ts = new Date(NOW).toISOString()
  const line = { dir: 'held', type: 'hold', check: 'work-home', chat_id: GROUP, thread_id: 9796, agent: 'Page' }
  expect(d.lines).toEqual([{ ts, ...line, owner: 'Vera', work: ['alden'], text: DETAILS.slice(0, 80) }])
  d.clock.now += MIN
  await s.reply()
  expect(d.lines.slice(1)).toEqual([{ ts: new Date(NOW + MIN).toISOString(), ...line, again_of: ts, sent_as: 20000 }])
  // One line and the link after a hold is not the post sent again.
  await expect(s.reply(DETAILS, 40)).rejects.toThrow()
  await s.reply(`Alden's papers: ${HOME_LINK}`, 40)
  expect(d.lines.length).toBe(3)
})

// --- edits ------------------------------------------------------------------------------

test('work home, an edit: held once like a reply, in the topic its message is in, and not in the work\'s own', async () => {
  const d = deps()
  const s = sender(d)
  await expect(s.edit(700)).rejects.toThrow("The Alden papers (Vera's)")
  expect(s.sent).toEqual([])
  expect([d.lines[0].thread_id, d.lines[0].edit_of]).toEqual([9796, 700])
  expect(await s.edit(700)).toBe('edited (id: 700)')
  expect(d.lines[1].sent_as).toBe(700)
  expect(await holds(edit(701))).toBe(false)
  expect(await holds(edit(702))).toBe(true)
})

test('work home, an edit of a home message is never held, wherever it is and whatever other work it names', async () => {
  const d = deps({ work: [{ ...ALDEN, home: 700 }, BOAT] })
  expect(await checkWorkHome(d, edit(700, `${DETAILS}\nThe boat survey.`))).toEqual({ why: 'open' })
  // Its topic is not needed for that: an old message is not known by the bridge.
  expect(await checkWorkHome(d, edit(12020))).toEqual({ why: 'open' })
  const old = deps()
  expect(await checkWorkHome(old, edit(12020))).toEqual({ why: 'open' })
  expect(old.errs).toEqual([])
})

test('work home, an edit of a message whose topic is not known goes out, with one line on stderr only when it would be asked about', async () => {
  const d = deps()
  expect(await checkWorkHome(d, edit(650, 'Done.'))).toEqual({ why: 'open' })
  expect(d.errs).toEqual([])
  expect(await checkWorkHome(d, edit(650))).toEqual({ why: 'open' })
  expect(d.errs).toEqual(['telegram channel: the work-home check could not tell, so the post goes out: the topic of message 650 is not known here\n'])
})

test('work home, an edit: a check that throws holds nothing', async () => {
  const real = process.stderr.write
  let err = ''
  process.stderr.write = ((s: string | Uint8Array) => { err += String(s); return true }) as typeof process.stderr.write
  try {
    const r = await runEditMessage({ api: { async editMessageText() { return true } }, assertAllowedChat: () => {}, check: async () => { throw new Error('it broke') } }, { chat_id: GROUP, message_id: 700, text: DETAILS })
    expect(r.content[0].text).toBe('edited (id: 700)')
  } finally { process.stderr.write = real }
  expect(err).toBe('telegram channel: the work-home check failed, so the edit goes out: Error: it broke\n')
})

// --- after the one-answer check ----------------------------------------------------------

test("work home: where the one-answer check holds too, there is one error, the gate's, and this check's hold is not begun", async () => {
  const d = deps()
  const s = sender(d, { gate: async () => ({ why: 'held', held: "This is Vera's topic." }) })
  await expect(s.reply()).rejects.toThrow(/^This is Vera's topic\.$/)
  expect(d.lines).toEqual([])
  // The gate lets the next one go: only now is it asked about here.
  await expect(sender(d).reply()).rejects.toThrow('nothing was sent')
})

test("work home: a reply the gate let through and this check held does not spend the agent's one answer, and one let through keeps all the gate found", async () => {
  const told: number[][] = []
  const gate = async (): Promise<ReplyCheck> => ({ why: 'asked', owner: 'Maya', line: 'one post', done: ids => { told.push(ids) } })
  const d = deps()
  const s = sender(d, { gate })
  await expect(s.reply()).rejects.toThrow('nothing was sent')
  expect(told).toEqual([[]])
  await s.reply()
  expect(told).toEqual([[], [20000]])
  const c = await checkWorkHome(deps(), post('Done.'), gate)
  expect([c.why, c.owner, c.line]).toEqual(['asked', 'Maya', 'one post'])
})

test('work home: the gate and this check have one bound between them, and what the gate takes is not added', async () => {
  // The gate gives up at the bound: the register, read meanwhile, still answers.
  const slowGate = async (): Promise<ReplyCheck> => { await Bun.sleep(140); return { why: 'unknown' } }
  expect((await checkWorkHome(deps({ timeoutMs: 120 }), post(), slowGate)).held).toBeDefined()
  const d = deps({ timeoutMs: 120, readWork: () => new Promise<never>(() => {}) })
  const started = Date.now()
  expect(await checkWorkHome(d, post(), slowGate)).toEqual({ why: 'unknown' })
  expect(Date.now() - started).toBeLessThan(230)
})

// --- when it cannot tell ------------------------------------------------------------------

test('work home: a register unreadable, slow or throwing, and anything else that throws: the post goes out with one line on stderr', async () => {
  const cases: Array<[Over, string]> = [
    [{ readWork: async () => ({ ok: false, why: 'timed out' }) }, 'could not be read: timed out'],
    [{ readWork: () => new Promise<never>(() => {}), timeoutMs: 60 }, 'was not read in 60ms'],
    [{ readWork: async () => { throw new Error('reader broke') } }, 'reader broke'],
    [{ readWork: () => { throw new Error('reader broke at once') } }, 'reader broke at once'],
    [{ now: () => { throw new Error('clock broke') } }, 'clock broke'],
  ]
  for (const [over, said] of cases) {
    const d = deps(over)
    const s = sender(d)
    expect(await s.reply()).toBe('sent (id: 20000)')
    expect(d.errs.length).toBe(1)
    expect(d.errs[0]).toStartWith('telegram channel: the work-home check could not tell, so the post goes out: ')
    expect(d.errs[0]).toContain(said)
    expect(d.lines).toEqual([])
  }
  // A post log that throws changes nothing: held, then sent.
  const d = deps({ tee: () => { throw new Error('disk full') } })
  await expect(sender(d).reply()).rejects.toThrow('nothing was sent')
  expect(await sender(d).reply()).toBe('sent (id: 20000)')
})

test('work home: an empty register does nothing', async () => {
  const d = deps({ work: [] })
  expect(await checkWorkHome(d, post())).toEqual({ why: 'open' })
  expect(await checkWorkHome(d, edit(650))).toEqual({ why: 'open' })
  expect([d.errs, d.lines]).toEqual([[], []])
})

// --- the register -------------------------------------------------------------------------

const row = (o: Record<string, unknown> = {}) => ({ ...ALDEN, opened: '2026-12-22T18:00:00Z', ...o })
const register = (...work: unknown[]) => JSON.stringify({ chat_id: GROUP, topics: ['519', '1088'], work })

test('work homes register: open rows are read, ended ones are not, and a bad row makes it unreadable, never empty', () => {
  expect(parseWorkHomes(register(row(), row({ slug: 'old', ended: '2026-12-22T18:00:00Z' })))).toEqual({ ok: true, chat_id: GROUP, work: [ALDEN] })
  expect(parseWorkHomes(register(row({ home: null })))).toEqual({ ok: true, chat_id: GROUP, work: [{ ...ALDEN, home: undefined }].map(({ home: _, ...w }) => w) })
  for (const bad of ['not json', 'null', '{}', JSON.stringify({ chat_id: GROUP }), register(null), register(row({ owner: '' })), register(row({ topic: 519 })), register(row({ home: '12020' })), register(row({ pairs: 'Alden' }))]) {
    expect([bad, parseWorkHomes(bad).ok]).toEqual([bad, false])
  }
})

test('work homes register: a pair is two different words, never one word and never a number alone', () => {
  for (const p of [['Alden'], ['1517'], ['Alden', ''], ['Alden', '1517'], ['Alden', 'alden'], ['Alden', 'Alden Fund'], ['Alden', 'papers', 'x'], 'Alden papers']) {
    expect([p, parseWorkHomes(register(row({ pairs: [p] }))).ok]).toEqual([p, false])
  }
  expect(parseWorkHomes(register(row({ pairs: [['1517 Fund', 'papers']] }))).ok).toBe(true)
})

test('work homes register: it is beside the owners record, read as that is, bounded; absent from a checkout is no work, and no checkout is unreadable', async () => {
  expect(workHomesPath({}, '/h')).toEqual({ file: '/h/dev/agents/agents/topics/work-homes.json', checkout: '/h/dev/agents' })
  expect(workHomesPath({ RESPONDER_OWNERS_FILE: '/x/owners.json' }).file).toBe('/x/work-homes.json')
  const checkout = mkdtempSync(join(tmpdir(), 'work-homes-'))
  const file = join(checkout, 'work-homes.json')
  const read = () => workHomesReader({ run: spawnOutput, file, checkout })()
  expect((await read()).ok).toBe(false)
  mkdirSync(join(checkout, '.git'))
  expect(await read()).toEqual({ ok: true, chat_id: '', work: [] })
  writeFileSync(file, register(row()))
  expect(await read()).toEqual({ ok: true, chat_id: GROUP, work: [ALDEN] })
  let bound = 0
  await workHomesReader({ run: async (_a, ms) => { bound = ms; return { rc: 124, stdout: '', stderr: '', truncated: false } }, file, checkout })()
  expect(bound).toBe(ACCESS_TIMEOUT_MS)
})

// --- what does not come here ---------------------------------------------------------------

test('work home: only the reply and edit_message tools ask it, so nothing the bridge or a script sends, a P0 alert included, can be held', async () => {
  const src = await Bun.file(join(import.meta.dir, 'server.ts')).text()
  expect(src.match(/checkWorkHome\(/g)?.length).toBe(2)
  const tool = (name: string) => src.slice(src.indexOf(`      case '${name}': {`)).split("\n      case '")[0]
  expect(tool('reply')).toContain('checkWorkHome(workDeps, p, () => checkReply(checkDeps, p))')
  expect(tool('edit_message')).toContain('checkWorkHome(workDeps, p)')
})

// --- the replay ----------------------------------------------------------------------------

type Event = { id: number; at: string; thread: number | null; by: string; edit?: boolean; signs: number; link?: boolean }
const label = (e: Event) => `${e.id}${e.edit ? ' edit' : ''}`

/** A fixture event as the least text with its facts, asked of the real check. */
function asked(e: Event, d: ReturnType<typeof deps>) {
  const text = ['Alden papers', ...Array.from({ length: e.signs }, () => '- x'), ...(e.link ? [HOME_LINK] : [])].join('\n')
  const thread_id = e.thread ?? undefined
  return checkWorkHome({ ...d, agent: e.by, ownMessage: () => true, ownThread: () => thread_id }, e.edit ? { chat_id: GROUP, message_id: e.id, text } : { chat_id: GROUP, thread_id, text })
}

test('work home, the replay: eight days of real posts that name one job, each by itself, and every one it holds', async () => {
  expect(replay.topic).toBe(ALDEN.topic)
  const held: string[] = []
  for (const e of replay.events as Event[]) if ((await asked(e, deps({ work: [ALDEN] }))).held !== undefined) held.push(label(e))
  // The four versions he was given: 11620 and 11972 in Today, 12010 and 12016 in Workability.
  for (const id of ['11620', '11972', '12010', '12016']) expect(held).toContain(id)
  expect(held).toEqual(['10625 edit', '10626 edit', '11620', '11972', '12008', '12009', '12010', '12015', '12008 edit', '12016', '12026', '12037', '12084', '12960', '12960 edit'])
})

test('work home, the replay in order: with each hold spent by the next post, what is stopped when nobody changes what they send', async () => {
  const bridges = new Map<string, ReturnType<typeof deps>>()
  const held: string[] = []
  for (const e of replay.events as Event[]) {
    const d = bridges.get(e.by) ?? deps({ work: [ALDEN] })
    bridges.set(e.by, d)
    d.clock.now = Date.parse(e.at)
    if ((await asked(e, d)).held !== undefined) held.push(label(e))
  }
  expect(held).toEqual(['10625 edit', '11620', '11972', '12008', '12010', '12008 edit', '12016', '12026', '12084', '12960', '12960 edit'])
})

test("work home, the replay fixture holds no text of anybody's", () => {
  const keys = new Set((replay.events as object[]).flatMap(e => Object.keys(e)))
  expect([...keys].sort()).toEqual(['at', 'by', 'edit', 'id', 'link', 'signs', 'thread'])
})
