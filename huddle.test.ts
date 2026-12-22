// The huddle (huddle.ts): Grady's DESIGN-huddle-2026-11-26. Each test below
// has a revert in revert-proofs.py (ids HD*).

import { test, expect } from 'bun:test'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { planHuddle, parseHuddleCommand, parseHuddleAnswer, runHuddleSection, runHuddleAnswer, chunkLines, unescapeMarkdown, messageLink, HUDDLE_BIN, HUDDLE_TIMEOUT_MS, HUDDLE_ANSWER_TIMEOUT_MS, HUDDLE_MAX_STDOUT, HUDDLE_ANSWER_RE, NOBODY_HERE, HuddlePosts, huddlePostsFile, repliedTo, HUDDLE_POSTS_MAX_AGE_MS, type HuddleDeps, type HuddleMessage } from './huddle.ts'
import { WHO_HEARS_BIN, WHO_TIMEOUT_MS, type OutputRunner } from './invite-excuse.ts'

const GROUP = '-1004286764447'
const DM = '8123456789'
const MONTY = 111
const THREAD = 40
const FLEET = ['Vera', 'Grady', 'Werner', 'Taiichi', 'Brody', 'Maya', 'Page']

type Post = { chat_id: string; text: string; thread_id?: number; markdown: boolean }

/** The id the rig's first post is sent under; each later post takes the next. */
const FIRST_POST_ID = 9000

function rig(agent: string, results: Record<string, { rc: number; stdout: string; stderr?: string }> = {}, refuseMarkdown = false) {
  const calls: Array<{ argv: string[]; timeoutMs: number; maxStdout?: number }> = []
  const posts: Post[] = []
  // This bridge's record of its huddle posts: a file in a temp dir, never the live one.
  const postsFile = huddlePostsFile(mkdtempSync(join(tmpdir(), 'huddle-test-')), 'MK_TestBot')
  const huddlePosts = new HuddlePosts({ file: () => postsFile, stderr: () => {} })
  const run: OutputRunner = async (argv, timeoutMs, maxStdout) => {
    calls.push({ argv, timeoutMs, ...(maxStdout != null ? { maxStdout } : {}) })
    const r = results[argv[0] === WHO_HEARS_BIN ? 'who' : 'huddle'] ?? { rc: 0, stdout: argv[0] === WHO_HEARS_BIN ? 'Vera, Grady\n' : '*Vera*\nnone\n' }
    return { rc: r.rc, stdout: r.stdout, stderr: r.stderr ?? '' }
  }
  const deps: HuddleDeps = {
    agent,
    run,
    post: async (chat_id, text, thread_id, markdown) => {
      if (markdown && refuseMarkdown) throw new Error("can't parse entities")
      posts.push({ chat_id, text, ...(thread_id != null ? { thread_id } : {}), markdown })
      return FIRST_POST_ID + posts.length - 1
    },
    posted: (chat_id, message_id) => huddlePosts.note(chat_id, message_id),
    stderr: () => {},
  }
  const planDeps = { agent, loadAccess: () => ({ allowFrom: [String(MONTY)] }), isHuddlePost: (chat_id: string, message_id: number) => huddlePosts.has(chat_id, message_id) }
  const msg = (text: string, over: Partial<HuddleMessage> = {}): HuddleMessage => ({ chat_id: GROUP, chat_type: 'supergroup', is_forum: true, from: { id: MONTY }, text, message_thread_id: THREAD, message_id: 3300, ...over })
  // The same composition server.ts uses: plan synchronously, then run.
  const send = async (text: string, over: Partial<HuddleMessage> = {}) => {
    const plan = planHuddle(planDeps, msg(text, over))
    if (plan.kind === 'section') await runHuddleSection(deps, plan)
    if (plan.kind === 'answer') await runHuddleAnswer(deps, plan)
    return plan.kind
  }
  return { deps, planDeps, msg, send, calls, posts, postsFile, huddlePosts }
}

test('huddle: each of the five commands from Monty makes the answerer run huddle once with the names, and every other bridge drops it', async () => {
  expect(HUDDLE_BIN.endsWith('/.local/bin/huddle')).toBe(true)
  for (const section of ['done', 'active', 'next', 'blockers', 'status']) {
    const kinds: Record<string, string> = {}
    const rigs = FLEET.map(agent => ({ agent, r: rig(agent) }))
    for (const { agent, r } of rigs) kinds[agent] = await r.send(`/${section} Vera, @grady`)
    expect(kinds).toEqual({ Vera: 'section', Grady: 'ignore', Werner: 'ignore', Taiichi: 'ignore', Brody: 'ignore', Maya: 'ignore', Page: 'ignore' })
    expect(rigs.flatMap(x => x.r.calls)).toEqual([{ argv: [HUDDLE_BIN, section, 'vera', 'grady'], timeoutMs: HUDDLE_TIMEOUT_MS, maxStdout: HUDDLE_MAX_STDOUT }])
    // One post, in the command's thread, as MarkdownV2.
    expect(rigs.flatMap(x => x.r.posts)).toEqual([{ chat_id: GROUP, text: '*Vera*\nnone', thread_id: THREAD, markdown: true }])
  }
  // Telegram's own form, any case, and the three words for everyone.
  expect(parseHuddleCommand('/Blockers@MK_VeraBot FLEET')).toEqual({ section: 'blockers', names: ['fleet'] })
  expect(parseHuddleCommand('/status everyone')).toEqual({ section: 'status', names: ['everyone'] })
  expect(parseHuddleCommand('/done all')).toEqual({ section: 'done', names: ['all'] })
  // Not a command mid-sentence, not a longer word, and not in a DM.
  const v = rig('Vera')
  expect(await v.send('what is /next')).toBe('none')
  expect(await v.send('/nextweek')).toBe('none')
  expect(await v.send('/blockers', { chat_id: DM, chat_type: 'private' })).toBe('none')
  expect(v.calls).toEqual([])
})

test('huddle: a command with no names asks who-hears for this topic, as /who does, and names those agents', async () => {
  const v = rig('Vera')
  expect(await v.send('/blockers')).toBe('section')
  expect(v.calls).toEqual([
    { argv: [WHO_HEARS_BIN, '40', '--chat', GROUP], timeoutMs: WHO_TIMEOUT_MS },
    { argv: [HUDDLE_BIN, 'blockers', 'Vera', 'Grady'], timeoutMs: HUDDLE_TIMEOUT_MS, maxStdout: HUDDLE_MAX_STDOUT },
  ])
  // General has the key "general"; a group that is not a forum passes --no-forum.
  const g = rig('Vera')
  await g.send('/status', { message_thread_id: undefined, is_forum: false })
  expect(g.calls[0].argv).toEqual([WHO_HEARS_BIN, 'general', '--chat', GROUP, '--no-forum'])
  // A topic nobody hears: one plain line, and huddle is not run.
  const n = rig('Vera', { who: { rc: 0, stdout: 'Nobody hears untagged posts here.\n' } })
  await n.send('/active')
  expect(n.calls.length).toBe(1)
  expect(n.posts).toEqual([{ chat_id: GROUP, text: NOBODY_HERE, thread_id: THREAD, markdown: false }])
})

test('huddle: a command from anyone but Monty runs nothing and is dropped', async () => {
  for (const from of [{ id: 222 }, { id: MONTY, is_bot: true }]) {
    for (const agent of FLEET) {
      const r = rig(agent)
      expect(await r.send('/blockers fleet', { from })).toBe('ignore')
      expect(r.calls).toEqual([])
      expect(r.posts).toEqual([])
    }
  }
})

test('huddle: a huddle that fails gets one plain failure line, and a refused MarkdownV2 post is sent again as plain text', async () => {
  const f = rig('Vera', { huddle: { rc: 2, stdout: '', stderr: 'huddle: not an agent: bob. The roster is Vera.\n' } })
  await f.send('/done bob')
  expect(f.posts).toEqual([{ chat_id: GROUP, text: '/done failed: huddle: not an agent: bob. The roster is Vera.', thread_id: THREAD, markdown: false }])
  const m = rig('Vera', { huddle: { rc: 0, stdout: '*Vera*\n[142](https://t.me/c/1/40/7) retire the old prompt\\. · since Nov 24 · no recommendation\n' } }, true)
  await m.send('/blockers vera')
  expect(m.posts).toEqual([{ chat_id: GROUP, text: 'Vera\n142 retire the old prompt. · since Nov 24 · no recommendation', thread_id: THREAD, markdown: false }])
  expect(unescapeMarkdown('_Done_\n• a\\-b \\(c\\)')).toBe('Done\n• a-b (c)')
})

test('huddle: a long answer is posted as whole lines in posts of at most 4096 characters', async () => {
  const lines = Array.from({ length: 120 }, (_, i) => `${i} ${'x'.repeat(98)}`)
  const chunks = chunkLines(lines.join('\n'))
  expect(chunks.length).toBeGreaterThan(1)
  expect(chunks.every(c => c.length <= 4096)).toBe(true)
  expect(chunks.join('\n').split('\n')).toEqual(lines)
  const v = rig('Vera', { huddle: { rc: 0, stdout: lines.join('\n') } })
  await v.send('/status fleet')
  expect(v.posts.length).toBe(chunks.length)
  expect(v.posts.every(p => p.markdown && p.thread_id === THREAD)).toBe(true)
})

test('huddle answer: each of the four forms from Monty runs huddle answer on the answerer alone, with his words, his message link and the agent', async () => {
  // His words go to huddle as he wrote them: the bridge maps nothing.
  const cases = ['142 yes Friday', '142 no', '  142  Not Now Dec 3', '142 TALK', '3 no more than that', '142 keep', '142. defer until Dec 3', '#142 needs discussion']
  for (const text of cases) {
    const kinds: Record<string, string> = {}
    const rigs = FLEET.map(agent => ({ agent, r: rig(agent, { huddle: { rc: 0, stdout: '142 = Vera: retire the old prompt, yes Friday\n' } }) }))
    for (const { agent, r } of rigs) kinds[agent] = await r.send(text)
    expect(kinds).toEqual({ Vera: 'answer', Grady: 'none', Werner: 'none', Taiichi: 'none', Brody: 'none', Maya: 'none', Page: 'none' })
    expect(rigs.flatMap(x => x.r.calls)).toEqual([{ argv: [HUDDLE_BIN, 'answer', '--lines', text, '--link', 'https://t.me/c/4286764447/40/3300', '--as', 'Vera'], timeoutMs: HUDDLE_ANSWER_TIMEOUT_MS }])
    expect(rigs.flatMap(x => x.r.posts)).toEqual([{ chat_id: GROUP, text: '142 = Vera: retire the old prompt, yes Friday', thread_id: THREAD, markdown: false }])
  }
  expect(messageLink(GROUP, undefined, 9)).toBe('https://t.me/c/4286764447/9')
  expect(messageLink('-55', 40, 9)).toBeUndefined()
})

test('huddle answer: ordinary chat runs nothing, and neither does the same line from anyone but Monty', async () => {
  const v = rig('Vera')
  for (const text of ['yes', 'yes 142', '142', 'item 142 yes', '/who', 'I have 3 no wait 4 ideas', 'see you at 5\nor at 6', '142nd street is fine']) {
    expect(parseHuddleAnswer(text)).toBeUndefined()
    expect(await v.send(text)).toBe('none')
  }
  for (const from of [{ id: 222 }, { id: MONTY, is_bot: true }, undefined]) {
    expect(await v.send('142 yes Friday', { from })).toBe('none')
  }
  expect(await v.send('142 yes', { chat_id: DM, chat_type: 'private' })).toBe('none')
  expect(v.calls).toEqual([])
  expect(v.posts).toEqual([])
  expect(HUDDLE_ANSWER_RE.source).toBe('^[ \\t]*#?\\d+[.):,]?[ \\t]+\\S')
})

test('huddle answer: a message of answers goes to huddle whole, its echo is posted whole, and a message huddle calls ordinary chat posts nothing', async () => {
  const message = 'Here are my answers\n12 keep, the short one\n14 no we have one\n15 defer until Dec 3\n16 hmm what is this'
  const echo = 'Recorded: 12 yes, 14 no, 15 not now Dec 3\nPassed to the owner as your note, nothing recorded: 16 (Grady)'
  const v = rig('Vera', { huddle: { rc: 0, stdout: echo + '\n' } })
  expect(await v.send(message)).toBe('answer')
  expect(v.calls).toEqual([{ argv: [HUDDLE_BIN, 'answer', '--lines', message, '--link', 'https://t.me/c/4286764447/40/3300', '--as', 'Vera'], timeoutMs: HUDDLE_ANSWER_TIMEOUT_MS }])
  expect(v.posts).toEqual([{ chat_id: GROUP, text: echo, thread_id: THREAD, markdown: false }])
  expect(HUDDLE_ANSWER_TIMEOUT_MS).toBe(300000)
  // A line that opens with a number is asked about; huddle says it is no answer, and nothing is posted.
  const chat = rig('Vera', { huddle: { rc: 5, stdout: '' } })
  const plan = planHuddle(chat.planDeps, chat.msg('2026 was a good year'))
  expect(plan.kind === 'answer' && await runHuddleAnswer(chat.deps, plan)).toBe('none')
  expect(chat.calls.length).toBe(1)
  expect(chat.posts).toEqual([])
})

test('huddle answer: what huddle refuses is posted as it said it, and a huddle that fails gets one failure line', async () => {
  const closed = rig('Vera', { huddle: { rc: 4, stdout: '142 is already closed (Vera: retire the old prompt). Nothing was recorded.\n' } })
  const plan = planHuddle(closed.planDeps, closed.msg('142 no'))
  expect(plan.kind === 'answer' && await runHuddleAnswer(closed.deps, plan)).toBe('refused')
  expect(closed.posts.map(p => p.text)).toEqual(['142 is already closed (Vera: retire the old prompt). Nothing was recorded.'])
  const dead = rig('Vera', { huddle: { rc: 75, stdout: '', stderr: 'huddle: CANONICAL STORE UNREACHABLE (maxi, from mini).\n' } })
  const plan2 = planHuddle(dead.planDeps, dead.msg('142 no'))
  expect(plan2.kind === 'answer' && await runHuddleAnswer(dead.deps, plan2)).toBe('failed')
  expect(dead.posts.map(p => p.text)).toEqual(['huddle answer failed: huddle: CANONICAL STORE UNREACHABLE (maxi, from mini).'])
})

test('huddle: the server plans it before the gate, drops a command, and lets an answer go on to the gate', () => {
  const src = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  const start = src.indexOf('async function handleInbound(')
  const body = src.slice(start, src.indexOf('\n}\n', start))
  const plan = body.indexOf('planHuddle(huddlePlanDeps, { ...commandMessage, message_id: ctx.message?.message_id, reply_to_message: ctx.message?.reply_to_message })')
  expect(plan).toBeGreaterThan(-1)
  expect(plan).toBeLessThan(body.indexOf('gate(ctx)'))
  const block = body.slice(plan, body.indexOf('gate(ctx)'))
  expect(block).toContain("if (huddle.kind === 'section' || huddle.kind === 'ignore') {\n    teeInbound(teeArgs, () => ({ action: 'drop' }))")
  expect(block).toContain("if (huddle.kind === 'section') void runHuddleSection(huddleDeps, huddle)\n    return\n  }")
  expect(block).toContain("  if (huddle.kind === 'answer') void runHuddleAnswer(huddleDeps, huddle)\n")
  expect(src).toContain("...(markdown ? { parse_mode: 'MarkdownV2' as const } : {}),")
  // Every post the huddle makes is recorded as a huddle post, and the plan asks that record.
  expect(src).toContain("  isHuddlePost: (chat_id, message_id) => huddlePosts.has(chat_id, message_id),\n")
  expect(src).toContain("  posted: (chat_id, message_id) => huddlePosts.note(chat_id, message_id),\n")
  expect(src).toContain("    safeTee(tee, outEntry({ chat_id, thread_id, message_id: sent.message_id, text, edit: false, by_bridge: true, rendered: sent.text, entities: sent.entities, link_preview_options: sent.link_preview_options }))\n    return sent.message_id\n  },\n}\n\n// Inbound context stamp")
  expect(src).toContain("const huddlePosts = new HuddlePosts({ file: () => (botUsername ? huddlePostsFile(TEE_DIR, botUsername) : undefined) })")
})

// --- BRIEF-bridge-mention-delivers-and-huddle-answer-scope-2026-11-28, part B ---
// `huddle answer` runs only on what can answer a huddle. Drills B1 and B2,
// each with a revert in revert-proofs.py (ids B*).

// FLEET 39 msg 4331: his numbered list, sent as a reply to a post of Maya's.
const TO_MAYA = '1. Yes please\n2. Not the whole queue\n3. Later\n4. Ok to send now playing via ntfy'
const MAYA_POST = { message_id: 4330, from: { username: 'MK_MayaBot' } }
const ROOT_39 = { message_id: 39, forum_topic_created: { name: 'Maya' }, from: { username: 'MK_MayaBot' } }

test("huddle B1: Monty's numbered reply to a message that is not a huddle post runs no huddle answer", async () => {
  const v = rig('Vera')
  // The same words standing alone would be asked about; as a reply to Maya they are hers.
  expect(parseHuddleAnswer(TO_MAYA)).toEqual({ text: TO_MAYA })
  expect(await v.send(TO_MAYA, { message_thread_id: 39, message_id: 4331, reply_to_message: MAYA_POST })).toBe('none')
  expect(await v.send('4 yes', { reply_to_message: MAYA_POST })).toBe('none')
  // A reply to his own earlier message, to a post of the answerer's that is no huddle post, and to one with no id.
  expect(await v.send('4 yes', { reply_to_message: { message_id: 3299, from: { username: 'monty' } } })).toBe('none')
  expect(await v.send('4 yes', { reply_to_message: { message_id: 3298, from: { username: 'MK_VeraBot' } } })).toBe('none')
  expect(await v.send('4 yes', { reply_to_message: { from: { username: 'MK_VeraBot' } } })).toBe('none')
  expect(v.calls).toEqual([])
  expect(v.posts).toEqual([])
  // No other bridge runs it either, and the message still goes on to the gate (the plan is 'none', never 'ignore').
  for (const agent of FLEET) expect(await rig(agent).send(TO_MAYA, { reply_to_message: MAYA_POST })).toBe('none')
})

test('huddle B2: a numbered message that replies to nobody still runs huddle answer, and so does a numbered reply to a recorded huddle post', async () => {
  const v = rig('Vera', { huddle: { rc: 0, stdout: 'Recorded: 4 yes\n' } })
  const ran = () => v.calls.filter(c => c.argv[1] === 'answer').length
  // Standing alone (FLEET 40 msg 3482), and in a topic, where every post carries the topic root as its reply_to.
  expect(await v.send(TO_MAYA)).toBe('answer')
  expect(await v.send(TO_MAYA, { message_thread_id: 39, reply_to_message: ROOT_39 })).toBe('answer')
  expect(await v.send(TO_MAYA, { message_thread_id: 39, reply_to_message: { message_id: 39 } })).toBe('answer')
  expect(ran()).toBe(3)
  expect(repliedTo(v.msg('x', { message_thread_id: 39, reply_to_message: ROOT_39 }))).toBeUndefined()
  expect(repliedTo(v.msg('x', { message_thread_id: 39, reply_to_message: MAYA_POST }))).toBe(4330)
  // The echo of each answer is itself a huddle post: his numbered reply to one runs.
  expect(await v.send('4 no', { reply_to_message: { message_id: FIRST_POST_ID, from: { username: 'MK_VeraBot' } } })).toBe('answer')
  // /blockers posts a section; his numbered reply to that post is an answer.
  const before = v.posts.length
  expect(await v.send('/blockers vera')).toBe('section')
  const section = FIRST_POST_ID + before
  expect(v.posts.length).toBe(before + 1)
  expect(v.huddlePosts.has(GROUP, section)).toBe(true)
  expect(await v.send('4 yes Friday', { reply_to_message: { message_id: section, from: { username: 'MK_VeraBot' } } })).toBe('answer')
  expect(ran()).toBe(5)
  // The same id in another chat is not that post, and the id after the last is nobody's.
  expect(v.huddlePosts.has('-1009', section)).toBe(false)
  expect(await v.send('4 yes', { reply_to_message: { message_id: FIRST_POST_ID + v.posts.length } })).toBe('none')
  // A failure line and the plain-text fallback are huddle posts as well.
  const plain = rig('Vera', {}, true)
  await plain.send('/done vera')
  expect(plain.posts.length).toBe(1)
  expect(plain.huddlePosts.has(GROUP, FIRST_POST_ID)).toBe(true)
})

test('huddle B2: the record of huddle posts survives a restart, forgets a post after 7 days, and is no post log', async () => {
  const v = rig('Vera')
  await v.send('/status vera')
  expect(v.postsFile.endsWith('MK_TestBot.huddle-posts.ndjson')).toBe(true)
  // tail-fleet-posts reads every *.jsonl beside it as a post log.
  expect(v.postsFile.endsWith('.jsonl')).toBe(false)
  const line = JSON.parse(readFileSync(v.postsFile, 'utf8').trim())
  expect([line.chat_id, line.message_id, typeof line.ts]).toEqual([GROUP, FIRST_POST_ID, 'string'])
  // A new bridge process reads the same file.
  const clock = { t: Date.now() }
  const again = new HuddlePosts({ file: () => v.postsFile, now: () => clock.t, stderr: () => {} })
  expect(again.has(GROUP, FIRST_POST_ID)).toBe(true)
  // Past the bound it is an ordinary message, in the same process and after the next restart.
  clock.t += HUDDLE_POSTS_MAX_AGE_MS + 60_000
  expect(again.has(GROUP, FIRST_POST_ID)).toBe(false)
  again.note(GROUP, 9500)
  const later = new HuddlePosts({ file: () => v.postsFile, now: () => clock.t, stderr: () => {} })
  expect([later.has(GROUP, FIRST_POST_ID), later.has(GROUP, 9500)]).toEqual([false, true])
  // That read pruned the file: the old line is gone and the new one stays.
  expect(readFileSync(v.postsFile, 'utf8').trim().split('\n').map(l => JSON.parse(l).message_id)).toEqual([9500])
  expect(HUDDLE_POSTS_MAX_AGE_MS).toBe(7 * 24 * 60 * 60 * 1000)
  // Before the bridge knows its bot there is no file: remembered for the process, nothing written.
  const early = new HuddlePosts({ file: () => undefined, stderr: () => {} })
  early.note(GROUP, 1)
  expect(early.has(GROUP, 1)).toBe(true)
  // A record that cannot be read knows no huddle posts, says so once, and never throws.
  const said: string[] = []
  const dir = mkdtempSync(join(tmpdir(), 'huddle-test-'))
  const broken = new HuddlePosts({ file: () => dir, stderr: l => { said.push(l) } })
  expect(broken.has(GROUP, FIRST_POST_ID)).toBe(false)
  broken.note(GROUP, 2)
  expect(said.length).toBe(1)
  // A line that is not JSON is skipped and pruned away.
  const junk = join(dir, 'junk.ndjson')
  writeFileSync(junk, 'not json\n' + JSON.stringify({ ts: new Date().toISOString(), chat_id: GROUP, message_id: 7 }) + '\n')
  expect(new HuddlePosts({ file: () => junk, stderr: () => {} }).has(GROUP, 7)).toBe(true)
  expect(readFileSync(junk, 'utf8').trim().split('\n').length).toBe(1)
  expect(existsSync(`${junk}.tmp`)).toBe(false)
})

// Grady's BRIEF-daily-blockers-list-2026-12-02, item 3: post-daily-blockers
// (monty-ops) posts the daily list through Page's bot and appends its id to
// the answerer's huddle-post file, in the line format `note` writes.
test("huddle daily: an id another process appended is a huddle post, an unchanged file is not read again, and his numbered reply to it runs huddle answer", async () => {
  const v = rig('Vera')
  const DAILY = 6100
  const line = (id: number) => JSON.stringify({ ts: new Date().toISOString(), chat_id: GROUP, message_id: id }) + '\n'
  // The bridge has read its file (here: no file yet) before the script posts.
  expect(v.huddlePosts.has(GROUP, DAILY)).toBe(false)
  expect(await v.send('4 yes', { reply_to_message: { message_id: DAILY, from: { username: 'MK_PageBot' } } })).toBe('none')
  expect(v.calls.length).toBe(0)
  appendFileSync(v.postsFile, line(DAILY))
  expect(v.huddlePosts.has(GROUP, DAILY)).toBe(true)
  // His reply by number to the daily post runs huddle answer, with his words.
  expect(await v.send('4 yes Friday', { reply_to_message: { message_id: DAILY, from: { username: 'MK_PageBot' } } })).toBe('answer')
  expect(v.calls.map(c => c.argv.slice(1, 4))).toEqual([['answer', '--lines', '4 yes Friday']])
  // Only the answerer's bridge runs it.
  const g = rig('Grady')
  appendFileSync(g.postsFile, line(DAILY))
  expect(await g.send('4 yes', { reply_to_message: { message_id: DAILY } })).toBe('none')
  // A file that has not changed is not read again: the same bytes count and
  // the same modification time, with another id inside, stay unread.
  // (A whole-second time, which utimes can set again exactly; the miss on an
  // unknown id makes the bridge read the file as it is now.)
  const when = new Date(Math.floor(Date.now() / 1000) * 1000 - 5000)
  utimesSync(v.postsFile, when, when)
  expect(v.huddlePosts.has(GROUP, 4999)).toBe(false)
  const before = statSync(v.postsFile)
  writeFileSync(v.postsFile, readFileSync(v.postsFile, 'utf8').replace(`"message_id":${DAILY}`, `"message_id":${DAILY + 1}`))
  utimesSync(v.postsFile, when, when)
  expect([statSync(v.postsFile).size, statSync(v.postsFile).mtimeMs]).toEqual([before.size, before.mtimeMs])
  expect(v.huddlePosts.has(GROUP, DAILY + 1)).toBe(false)
  // A changed file is: the next line appended is known, and what was known stays.
  appendFileSync(v.postsFile, line(DAILY + 2))
  expect([v.huddlePosts.has(GROUP, DAILY + 2), v.huddlePosts.has(GROUP, DAILY)]).toEqual([true, true])
  // That read pruned nothing: a line past the age bound, appended by the
  // other writer, is still in the file, and is no huddle post.
  const old = JSON.stringify({ ts: new Date(Date.now() - HUDDLE_POSTS_MAX_AGE_MS - 60_000).toISOString(), chat_id: GROUP, message_id: 5000 }) + '\n'
  appendFileSync(v.postsFile, old)
  expect(v.huddlePosts.has(GROUP, 5000)).toBe(false)
  expect(readFileSync(v.postsFile, 'utf8')).toContain('"message_id":5000')
  // The bridge's own note still lands beside the script's lines.
  v.huddlePosts.note(GROUP, 9700)
  expect(readFileSync(v.postsFile, 'utf8').trim().split('\n').map(l => JSON.parse(l).message_id)).toEqual([DAILY + 1, FIRST_POST_ID, DAILY + 2, 5000, 9700])
})
