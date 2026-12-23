import { test, expect, afterAll } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import {
  responderFor, taggedAgents, botOpen, veraAccessPath, veraAccessReader, wouldRefuse, namesAgents,
  appendResponderLog, TopicPosts, WOULD_REFUSE_WINDOW_MS, accessPath, accessReaders,
  ownersReader, ownersPath, parseOwners, ownerOf, NO_OWNERS,
  type VeraAccess, type VeraRead, type BotAccess, type AccessRead, type OwnersRead,
} from './responder.ts'
import { spawnOutput } from './invite-excuse.ts'

// BRIEF-bridge-stamps-the-responder-2026-11-29, with Amendment 1 (log-only),
// BRIEF-responder-stamp-the-one-open-bot-2026-11-30, and
// BRIEF-topic-owners-record-for-the-responder-stamp-2026-11-30.

const GROUP = '-1004286764447'
const MONTY = 111
const ROSTER = ['Vera', 'Maya', 'Grady', 'Taiichi', 'Werner', 'Brody', 'Page']
const FORUM = { id: Number(GROUP), type: 'supergroup', is_forum: true }
const monty = { id: MONTY, is_bot: false }

// Vera open in 40 and 43, excused in 41, absent (no entry) in 42. The test bridges are present in 40 and 41 only.
const VERA: VeraAccess = { groups: { [GROUP]: { requireMention: false, allowFrom: [], threads: { '40': { requireMention: false }, '41': { requireMention: true }, '43': { requireMention: false } } } } }
const veraOk = async (): Promise<VeraRead> => ({ ok: true, access: VERA })
const veraBad = async (): Promise<VeraRead> => ({ ok: false, why: 'timed out' })

/** An access whose bot is open in these threads of GROUP and in no other. */
const openIn = (...threads: string[]): BotAccess => ({
  groups: { [GROUP]: { requireMention: false, allowFrom: [], threads: Object.fromEntries(threads.map(t => [t, { requireMention: false }])) } },
})
/** The other roster bots' access, every one closed everywhere unless `open` says otherwise. */
const others = (open: Record<string, BotAccess | 'unreadable'> = {}) => async (agent: string): Promise<AccessRead> => {
  const a = open[agent]
  if (a === 'unreadable') return { ok: false, why: 'timed out' }
  return { ok: true, access: a ?? { groups: {} } }
}

/** No topic has an owner: the record as it reads before any row. */
const noOwners = async (): Promise<OwnersRead> => ({ ok: true, record: NO_OWNERS })
/** A record giving these threads of GROUP to these agents. */
const ownedBy = (rows: Record<string, string>) => async (): Promise<OwnersRead> => ({ ok: true, record: { chat_id: GROUP, owners: rows } })

const mention = (text: string, name: string) => {
  const at = text.indexOf(`@${name}`)
  return [{ type: 'mention', offset: at, length: name.length + 1 }]
}

function input(agent: string, message: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    from: monty, chat: FORUM, message: message as never, allowFrom: [String(MONTY)],
    roster: ROSTER, ownAgent: agent, ownBot: `MK_${agent}Bot`, readVera: veraOk, readAccess: others(), readOwners: noOwners, ...extra,
  }
}

// --- the responder attribute ----------------------------------------------------

test('responder: an untagged post in a topic where Vera is open is Vera on Vera\'s bridge and on Grady\'s', async () => {
  const msg = { message_id: 4867, message_thread_id: 40, text: 'xcode has run' }
  expect(await responderFor(input('Vera', msg))).toEqual({ responder: 'Vera', tagged: false })
  expect(await responderFor(input('Grady', msg))).toEqual({ responder: 'Vera', tagged: false })
  expect(await responderFor(input('Page', msg))).toEqual({ responder: 'Vera', tagged: false })
})

test('responder: a post tagging @MK_GradyBot is Grady on every bridge', async () => {
  const text = '@MK_GradyBot is the build done?'
  const msg = { message_id: 4827, message_thread_id: 40, text, entities: mention(text, 'MK_GradyBot') }
  for (const a of ['Vera', 'Grady', 'Page']) expect(await responderFor(input(a, msg))).toEqual({ responder: 'Grady', tagged: true })
})

test('responder: @grady, his bare name and a reply to Grady\'s message are each Grady', async () => {
  for (const msg of [
    { message_id: 1, message_thread_id: 40, text: 'hey @grady look' },
    { message_id: 2, message_thread_id: 40, text: 'Grady what do you think?' },
    { message_id: 3, message_thread_id: 40, text: 'ok', reply_to_message: { message_id: 900, from: { username: 'MK_GradyBot' } } },
  ]) expect((await responderFor(input('Vera', msg)))?.responder).toBe('Grady')
})

test('responder: two tagged agents are both named, in roster order', async () => {
  const msg = { message_id: 5, message_thread_id: 40, text: '@werner and @grady, settle it' }
  expect(await responderFor(input('Page', msg))).toEqual({ responder: 'Grady,Werner', tagged: true })
})

test('responder: his @everyone is everyone', async () => {
  const msg = { message_id: 6, message_thread_id: 40, text: 'hi @everyone' }
  expect(await responderFor(input('Grady', msg))).toEqual({ responder: 'everyone', tagged: true })
})

// --- where Vera is excused: the one open bot (40 msg 5169) -------------------------

test('responder: an untagged post in an excused topic with exactly one bot open is that agent, on every bridge', async () => {
  const msg = { message_id: 20, message_thread_id: 41, text: 'anyone?' }
  const readAccess = others({ Brody: openIn('41') })
  for (const a of ['Vera', 'Grady', 'Brody', 'Page']) expect(await responderFor(input(a, msg, { readAccess }))).toEqual({ responder: 'Brody', tagged: false })
  // A topic Vera has no entry for, and General, the same way.
  expect((await responderFor(input('Grady', { message_id: 21, message_thread_id: 42, text: 'x' }, { readAccess: others({ Maya: openIn('42') }) })))?.responder).toBe('Maya')
  expect((await responderFor(input('Grady', { message_id: 22, text: 'x' }, { readAccess: others({ Werner: openIn('general') }) })))?.responder).toBe('Werner')
})

test('responder: an excused topic with two bots open is none-ruled (not ruled)', async () => {
  const r = await responderFor(input('Grady', { message_id: 23, message_thread_id: 41, text: 'x' }, { readAccess: others({ Brody: openIn('41'), Maya: openIn('41') }) }))
  expect(r).toEqual({ responder: 'none-ruled', tagged: false })
})

test('responder: an excused topic with no bot open is none-ruled', async () => {
  // Brody open elsewhere, and excused here by a thread entry, is not open here.
  const brody: BotAccess = { groups: { [GROUP]: { requireMention: false, allowFrom: [], threads: { '40': { requireMention: false }, '41': { requireMention: true } } } } }
  const r = await responderFor(input('Grady', { message_id: 24, message_thread_id: 41, text: 'x' }, { readAccess: others({ Brody: brody }) }))
  expect(r).toEqual({ responder: 'none-ruled', tagged: false })
})

test('responder: one bot\'s access unreadable is unknown, never a guess, and names that bot', async () => {
  const msg = { message_id: 25, message_thread_id: 41, text: 'x' }
  // Even with exactly one other bot readably open.
  const r = await responderFor(input('Grady', msg, { readAccess: others({ Brody: openIn('41'), Maya: 'unreadable' }) }))
  expect(r?.responder).toBe('unknown')
  expect(r?.why).toContain("Maya's access file could not be read: timed out")
  const thrown = await responderFor(input('Grady', msg, { readAccess: async (a: string) => { if (a === 'Page') throw new Error('boom'); return others()(a) } }))
  expect(thrown?.responder).toBe('unknown')
  expect(thrown?.why).toContain('Page')
})

test('responder: Vera open still stamps Vera and reads no other bot\'s file', async () => {
  const asked: string[] = []
  const readAccess = async (a: string) => { asked.push(a); return others({ Brody: openIn('40') })(a) }
  expect(await responderFor(input('Grady', { message_id: 26, message_thread_id: 40, text: 'x' }, { readAccess }))).toEqual({ responder: 'Vera', tagged: false })
  expect(asked).toEqual([])
  // Where she is excused, every other roster bot's file is read, and not hers again.
  await responderFor(input('Grady', { message_id: 27, message_thread_id: 41, text: 'x' }, { readAccess }))
  expect(asked.sort()).toEqual(ROSTER.filter(a => a !== 'Vera').sort())
})

test('responder: a hung read of one bot\'s file is bounded, and is unknown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-'))
  const env: Record<string, string> = {}
  for (const a of ROSTER) {
    const f = join(dir, `${a}.json`)
    writeFileSync(f, JSON.stringify({ groups: a === 'Brody' ? openIn('41').groups : {} }))
    env[`RESPONDER_${a.toUpperCase()}_ACCESS`] = f
  }
  // A FIFO with no writer: cat on it blocks, as a hung NFS read does.
  const fifo = join(dir, 'hung.fifo')
  expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0)
  env.RESPONDER_MAYA_ACCESS = fifo
  const readAccess = accessReaders({ run: spawnOutput, host: 'maxi', env, timeoutMs: 200 })
  const started = Date.now()
  const r = await responderFor(input('Grady', { message_id: 28, message_thread_id: 41, text: 'x' }, { readAccess }))
  expect(Date.now() - started).toBeLessThan(1500)
  expect(r?.responder).toBe('unknown')
  expect(r?.why).toContain("Maya's access file could not be read: timed out")
  // The same files with Maya's readable: the one open bot.
  writeFileSync(join(dir, 'maya-ok.json'), JSON.stringify({ groups: {} }))
  const ok = accessReaders({ run: spawnOutput, host: 'maxi', env: { ...env, RESPONDER_MAYA_ACCESS: join(dir, 'maya-ok.json') }, timeoutMs: 2000 })
  expect((await responderFor(input('Grady', { message_id: 29, message_thread_id: 41, text: 'x' }, { readAccess: ok })))?.responder).toBe('Brody')
})

test('accessReaders: one read out per bot, each at its own path; a second post while it is out shares it', async () => {
  const spawned: string[] = []
  const releases: Array<() => void> = []
  const run = (argv: string[]) => {
    spawned.push(argv[1])
    return new Promise<{ rc: number; stdout: string; stderr: string }>(resolve => { releases.push(() => resolve({ rc: 0, stdout: '{"groups":{}}', stderr: '' })) })
  }
  const read = accessReaders({ run, host: 'maxi', env: { MAXI: '/Users/monty', MAYA_HOME: '/Volumes/mini/.agents/Maya' } })
  const a = [read('Brody'), read('Maya'), read('Brody'), read('Maya')]
  expect(spawned).toEqual(['/Users/monty/.claude/channels/telegram-brody/access.json', '/Volumes/mini/.claude/channels/telegram-maya/access.json'])
  for (const r of releases) r()
  for (const r of await Promise.all(a)) expect(r).toEqual({ ok: true, access: { groups: {} } })
})

test('access path: the host <AGENT>_HOME names, $MAXI without one, and the override over both', () => {
  // On maxi: Maya's file is on mini, over the mount; Brody's is local.
  const maxiEnv = { MAXI: '/Users/monty', MINI: '/Volumes/mini', MAYA_HOME: '/Volumes/mini/.agents/Maya', BRODY_HOME: '/Users/monty/.agents/Brody' }
  expect(accessPath('Maya', 'maxi', maxiEnv)).toBe('/Volumes/mini/.claude/channels/telegram-maya/access.json')
  expect(accessPath('Brody', 'maxi', maxiEnv)).toBe('/Users/monty/.claude/channels/telegram-brody/access.json')
  // On mini: Maya's is local, Brody's over the mount.
  const miniEnv = { MAXI: '/Volumes/maxi', MINI: '/Users/monty', MAYA_HOME: '/Users/monty/.agents/Maya', BRODY_HOME: '/Volumes/maxi/.agents/Brody' }
  expect(accessPath('Maya', 'mini', miniEnv)).toBe('/Users/monty/.claude/channels/telegram-maya/access.json')
  expect(accessPath('Brody', 'mini', miniEnv)).toBe('/Volumes/maxi/.claude/channels/telegram-brody/access.json')
  // No home: $MAXI's tree. The override over both.
  expect(accessPath('Page', 'mini', { MAXI: '/Volumes/maxi' })).toBe('/Volumes/maxi/.claude/channels/telegram-page/access.json')
  expect(accessPath('Brody', 'maxi', { ...maxiEnv, RESPONDER_BRODY_ACCESS: '/x/b.json' })).toBe('/x/b.json')
  // Vera's is the same rule.
  expect(veraAccessPath('mini', { MAXI: '/Volumes/maxi', VERA_HOME: '/Volumes/maxi/.agents/Vera' })).toBe('/Volumes/maxi/.claude/channels/telegram-vera/access.json')
})

test('would-refuse: a single-agent responder is treated as Vera is: another bot\'s reply is a line, its own is none', () => {
  expect(wouldRefuse(postsWith('Brody', false, NOW - 25_000, 41), reply('Grady', { thread: 41 }))?.responder).toBe('Brody')
  expect(wouldRefuse(postsWith('Brody', false, NOW - 25_000, 41), reply('Brody', { thread: 41 }))).toBeUndefined()
})

test('responder: an untagged post in an excused topic, or one Vera has no entry for, is none-ruled', async () => {
  expect((await responderFor(input('Grady', { message_id: 7, message_thread_id: 41, text: 'hm' })))?.responder).toBe('none-ruled')
  expect((await responderFor(input('Grady', { message_id: 8, message_thread_id: 42, text: 'hm' })))?.responder).toBe('none-ruled')
  expect((await responderFor(input('Grady', { message_id: 9, text: 'general' })))?.responder).toBe('none-ruled')
})

test('responder: Vera\'s access unreadable is unknown, never Vera, and says why', async () => {
  const r = await responderFor(input('Grady', { message_id: 10, message_thread_id: 40, text: 'xcode has run' }, { readVera: veraBad }))
  expect(r?.responder).toBe('unknown')
  expect(r?.why).toContain('timed out')
  const thrown = await responderFor(input('Grady', { message_id: 10, message_thread_id: 40, text: 'x' }, { readVera: async () => { throw new Error('boom') } }))
  expect(thrown?.responder).toBe('unknown')
})

test('responder: no roster and no tag found is unknown; a tag of this bot is still found', async () => {
  expect((await responderFor(input('Grady', { message_id: 11, message_thread_id: 40, text: 'x' }, { roster: undefined })))?.responder).toBe('unknown')
  expect((await responderFor(input('Grady', { message_id: 12, message_thread_id: 40, text: 'hey @grady' }, { roster: undefined })))?.responder).toBe('Grady')
})

test('responder: a post that is not Monty\'s, or not in a group, carries none', async () => {
  expect(await responderFor(input('Grady', { message_id: 13, message_thread_id: 40, text: 'x' }, { from: { id: 222, is_bot: true } }))).toBeUndefined()
  expect(await responderFor(input('Grady', { message_id: 14, text: 'x' }, { chat: { id: MONTY, type: 'private' } }))).toBeUndefined()
})

test('responder: Vera\'s access is read only for a post that tags nobody', async () => {
  let reads = 0
  const readVera = async () => { reads++; return veraOk() }
  await responderFor(input('Grady', { message_id: 15, message_thread_id: 40, text: 'hey @grady' }, { readVera }))
  expect(reads).toBe(0)
  await responderFor(input('Grady', { message_id: 16, message_thread_id: 40, text: 'x' }, { readVera }))
  expect(reads).toBe(1)
})

test('taggedAgents: "this page" is no name, and @MK_MayaBot off the roster is still found', () => {
  expect(taggedAgents({ message: { text: 'this page is wrong' }, roster: ROSTER, ownAgent: 'Grady', ownBot: 'MK_GradyBot' })).toEqual([])
  const text = 'ask @MK_MayaBot'
  expect(taggedAgents({ message: { text, entities: mention(text, 'MK_MayaBot') as never }, roster: undefined, ownAgent: 'Grady', ownBot: 'MK_GradyBot' })).toEqual(['Maya'])
})

test('botOpen: decided as the bot\'s gate decides, by thread entry in a forum', () => {
  expect(botOpen(VERA, FORUM, 40, String(MONTY))).toBe(true)
  expect(botOpen(VERA, FORUM, 41, String(MONTY))).toBe(false)
  expect(botOpen(VERA, FORUM, 42, String(MONTY))).toBe(false)
  expect(botOpen(VERA, { id: '-100999', is_forum: true }, 40, String(MONTY))).toBe(false)
  const flat: VeraAccess = { groups: { '-1003631415016': { requireMention: false, allowFrom: [] } } }
  expect(botOpen(flat, { id: -1003631415016, is_forum: false }, undefined, String(MONTY))).toBe(true)
  const gated: VeraAccess = { groups: { [GROUP]: { requireMention: false, allowFrom: ['999'], threads: { '40': { requireMention: false } } } } }
  expect(botOpen(gated, FORUM, 40, String(MONTY))).toBe(false)
})

// --- an agent's own topic: the owners record (FLEET.md rule 2, 1088 msg 5214) -------

test('owner: an owned topic with the owner and Vera open is the owner, on every bridge', async () => {
  // Vera is open in 40 (VERA); 40 is given to Brody, whose bot is open there too.
  const msg = { message_id: 30, message_thread_id: 40, text: 'add Julian to the list' }
  const extra = { readOwners: ownedBy({ '40': 'Brody' }), readAccess: others({ Brody: openIn('40') }) }
  for (const a of ['Vera', 'Brody', 'Grady', 'Page']) expect(await responderFor(input(a, msg, extra))).toEqual({ responder: 'Brody', tagged: false })
})

test('owner: an owned topic with four bots open is the owner (the 1087 shape)', async () => {
  // Vera, Brody, Werner and Taiichi all open in 43; Brody owns it.
  const readAccess = others({ Brody: openIn('43'), Werner: openIn('43'), Taiichi: openIn('43') })
  const r = await responderFor(input('Werner', { message_id: 31, message_thread_id: 43, text: 'x' }, { readOwners: ownedBy({ '43': 'Brody' }), readAccess }))
  expect(r).toEqual({ responder: 'Brody', tagged: false })
})

test('owner: the owner not open there falls through to Vera, and where she is excused to the one open bot', async () => {
  // Brody owns 40 but is closed there: he never receives it, so Vera.
  expect(await responderFor(input('Grady', { message_id: 32, message_thread_id: 40, text: 'x' }, { readOwners: ownedBy({ '40': 'Brody' }) })))
    .toEqual({ responder: 'Vera', tagged: false })
  // Brody owns 41 (Vera excused) but is closed there; Maya is the one open bot.
  expect(await responderFor(input('Grady', { message_id: 33, message_thread_id: 41, text: 'x' }, { readOwners: ownedBy({ '41': 'Brody' }), readAccess: others({ Maya: openIn('41') }) })))
    .toEqual({ responder: 'Maya', tagged: false })
})

test('owner: a tag still wins in an owned topic; an owned topic of another chat, or General, has no owner', async () => {
  const text = '@MK_GradyBot your view?'
  const extra = { readOwners: ownedBy({ '40': 'Brody' }), readAccess: others({ Brody: openIn('40') }) }
  expect(await responderFor(input('Brody', { message_id: 34, message_thread_id: 40, text, entities: mention(text, 'MK_GradyBot') }, extra))).toEqual({ responder: 'Grady', tagged: true })
  const otherChat = { id: -100999, type: 'supergroup', is_forum: true }
  const vOther: VeraAccess = { groups: { '-100999': { requireMention: false, allowFrom: [], threads: { '40': { requireMention: false } } } } }
  expect((await responderFor(input('Grady', { message_id: 35, message_thread_id: 40, text: 'x' }, { ...extra, chat: otherChat, readVera: async () => ({ ok: true, access: vOther }) })))?.responder).toBe('Vera')
  expect(ownerOf({ chat_id: GROUP, owners: { '40': 'Brody' } }, Number(GROUP), undefined)).toBeUndefined()
  expect(ownerOf({ chat_id: GROUP, owners: { general: 'Page' } }, GROUP, undefined)).toBe('Page')
})

test('owner: an unowned topic behaves as before the record: Vera where open, the one open bot where not, and reads only the record and Vera first', async () => {
  const asked: string[] = []
  const readAccess = async (a: string) => { asked.push(a); return others({ Brody: openIn('40', '41') })(a) }
  const readOwners = ownedBy({ '1088': 'Brody' })
  expect(await responderFor(input('Grady', { message_id: 36, message_thread_id: 40, text: 'x' }, { readOwners, readAccess }))).toEqual({ responder: 'Vera', tagged: false })
  expect(asked).toEqual([])
  expect((await responderFor(input('Grady', { message_id: 37, message_thread_id: 41, text: 'x' }, { readOwners, readAccess })))?.responder).toBe('Brody')
  expect((await responderFor(input('Grady', { message_id: 38, message_thread_id: 42, text: 'x' }, { readOwners })))?.responder).toBe('none-ruled')
})

test('owner: the record unreadable is unknown, never a guess and never "no owners", and says why', async () => {
  for (const readOwners of [
    async (): Promise<OwnersRead> => ({ ok: false, why: 'timed out' }),
    async (): Promise<OwnersRead> => { throw new Error('boom') },
  ]) {
    const r = await responderFor(input('Grady', { message_id: 39, message_thread_id: 40, text: 'x' }, { readOwners }))
    expect(r?.responder).toBe('unknown')
    expect(r?.why).toContain('the topic owners record could not be read')
  }
  // An owner off the roster, and the owner's own access unreadable, are unknown too.
  const offRoster = await responderFor(input('Grady', { message_id: 40, message_thread_id: 40, text: 'x' }, { readOwners: ownedBy({ '40': 'Brodie' }) }))
  expect(offRoster?.responder).toBe('unknown')
  expect(offRoster?.why).toContain('Brodie, who is not on the roster')
  const ownerBad = await responderFor(input('Grady', { message_id: 41, message_thread_id: 40, text: 'x' }, { readOwners: ownedBy({ '40': 'Brody' }), readAccess: others({ Brody: 'unreadable' }) }))
  expect(ownerBad?.responder).toBe('unknown')
  expect(ownerBad?.why).toContain("Brody's access file could not be read")
  // A post that tags somebody never reads the record.
  let reads = 0
  await responderFor(input('Grady', { message_id: 42, message_thread_id: 40, text: 'hey @grady' }, { readOwners: async () => { reads++; return noOwners() } }))
  expect(reads).toBe(0)
})

test('owners record: parsed for chat and owners; a file not in the record\'s shape is unreadable', () => {
  expect(parseOwners(JSON.stringify({ chat_id: GROUP, topics: { '503': { name: 'Page', owner: 'Page' }, '40': { name: 'Fleet setup' } } })))
    .toEqual({ ok: true, record: { chat_id: GROUP, owners: { '503': 'Page' }, names: { '503': 'Page', '40': 'Fleet setup' } } })
  for (const bad of ['{not json', '[]', '{"topics":{}}', JSON.stringify({ chat_id: GROUP, topics: [] }), JSON.stringify({ chat_id: GROUP, topics: { '1': { owner: 7 } } })]) expect(parseOwners(bad).ok).toBe(false)
})

test('owners record: the checkout\'s file by default, the override over it', () => {
  expect(ownersPath({}, '/Users/monty')).toEqual({ file: '/Users/monty/dev/agents/agents/topics/owners.json', checkout: '/Users/monty/dev/agents' })
  expect(ownersPath({ RESPONDER_OWNERS_FILE: '/x/o.json' }, '/Users/monty')).toEqual({ file: '/x/o.json', checkout: '/x' })
  expect(ownersPath({ RESPONDER_OWNERS_FILE: '/x/o.json', RESPONDER_OWNERS_CHECKOUT: '/y' }, '/Users/monty')).toEqual({ file: '/x/o.json', checkout: '/y' })
})

test('owners record: absent from a present checkout is no owners; a missing checkout or a bad file is unreadable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-owners-'))
  const checkout = join(dir, 'agents-repo')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  const file = join(checkout, 'agents', 'topics', 'owners.json')
  expect(await ownersReader({ run: spawnOutput, file, checkout })()).toEqual({ ok: true, record: NO_OWNERS })
  const gone = await ownersReader({ run: spawnOutput, file: join(dir, 'nope', 'owners.json'), checkout: join(dir, 'nope') })()
  expect(gone.ok).toBe(false)
  if (!gone.ok) expect(gone.why).toContain('no checkout at')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '{not json')
  expect((await ownersReader({ run: spawnOutput, file, checkout })()).ok).toBe(false)
  writeFileSync(file, JSON.stringify({ chat_id: GROUP, topics: { '1088': { owner: 'Brody' } } }))
  expect(await ownersReader({ run: spawnOutput, file, checkout })()).toEqual({ ok: true, record: { chat_id: GROUP, owners: { '1088': 'Brody' }, names: {} } })
  // Unreadable by permission is a failed read, not absent.
  chmodSync(file, 0o000)
  expect((await ownersReader({ run: spawnOutput, file, checkout })()).ok).toBe(false)
  chmodSync(file, 0o644)
})

test('owners record: a hung read is bounded and is unknown; a second read while it is out shares it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-owners-'))
  mkdirSync(join(dir, '.git'))
  const fifo = join(dir, 'owners.json')
  expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0)
  const readOwners = ownersReader({ run: spawnOutput, file: fifo, checkout: dir, timeoutMs: 200 })
  const started = Date.now()
  const [r, again] = await Promise.all([
    responderFor(input('Grady', { message_id: 43, message_thread_id: 40, text: 'x' }, { readOwners })),
    responderFor(input('Brody', { message_id: 43, message_thread_id: 40, text: 'x' }, { readOwners })),
  ])
  expect(Date.now() - started).toBeLessThan(1500)
  expect(r).toEqual({ responder: 'unknown', tagged: false, why: 'the topic owners record could not be read: timed out' })
  expect(again).toEqual(r)
  let spawned = 0
  const run = () => { spawned++; return new Promise<{ rc: number; stdout: string; stderr: string }>(() => {}) }
  const shared = ownersReader({ run, file: '/x', checkout: '/y' })
  void shared(); void shared()
  expect(spawned).toBe(1)
})

// --- reading Vera's access file ---------------------------------------------------

test('vera access path: $MAXI\'s tree, local on maxi, the mount on mini, and the override over both', () => {
  expect(veraAccessPath('mini', { MAXI: '/Volumes/maxi' })).toBe('/Volumes/maxi/.claude/channels/telegram-vera/access.json')
  expect(veraAccessPath('maxi', { MAXI: '/Users/monty' })).toBe('/Users/monty/.claude/channels/telegram-vera/access.json')
  expect(veraAccessPath('mini', {})).toBe('/Volumes/maxi/.claude/channels/telegram-vera/access.json')
  expect(veraAccessPath('mini', { MAXI: '/Volumes/maxi', RESPONDER_VERA_ACCESS: '/x/a.json' })).toBe('/x/a.json')
})

test('vera access: read by a subprocess, groups only; missing or not JSON is unreadable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-'))
  const file = join(dir, 'access.json')
  writeFileSync(file, JSON.stringify({ dmPolicy: 'allowlist', groups: VERA.groups }))
  expect(await veraAccessReader({ run: spawnOutput, path: file })()).toEqual({ ok: true, access: VERA })
  const missing = await veraAccessReader({ run: spawnOutput, path: join(dir, 'nope.json') })()
  expect(missing.ok).toBe(false)
  writeFileSync(join(dir, 'bad.json'), '{not json')
  expect((await veraAccessReader({ run: spawnOutput, path: join(dir, 'bad.json') })()).ok).toBe(false)
})

test('vera access: a hung read is abandoned at the bound, and a second read while it is out shares it and spawns nothing', async () => {
  let spawned = 0
  let release: () => void = () => {}
  const run = (argv: string[], timeoutMs: number) => {
    spawned++
    expect(argv).toEqual(['/bin/cat', '/hung/access.json'])
    expect(timeoutMs).toBe(50)
    return new Promise<{ rc: number; stdout: string; stderr: string }>(resolve => { release = () => resolve({ rc: 124, stdout: '', stderr: '' }) })
  }
  const read = veraAccessReader({ run, path: '/hung/access.json', timeoutMs: 50 })
  const first = read()
  const second = read()
  expect(spawned).toBe(1)
  release()
  expect(await first).toEqual({ ok: false, why: 'timed out' })
  expect(await second).toEqual({ ok: false, why: 'timed out' })
  // Once it is back, the next read is a new one.
  void read()
  expect(spawned).toBe(2)
})

test('vera access: the real runner kills a read that outlives its bound', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-'))
  const slow = join(dir, 'slow')
  writeFileSync(slow, '#!/bin/sh\nsleep 5\n')
  chmodSync(slow, 0o755)
  const started = Date.now()
  const r = await spawnOutput([slow], 200)
  expect(r.rc).toBe(124)
  expect(Date.now() - started).toBeLessThan(2000)
})

// --- the reply check, log-only (Amendment 1) --------------------------------------

const NOW = 1_800_000_000_000
function postsWith(responder: string, tagged = false, at = NOW - 25_000, thread: number | 'general' = 40) {
  const posts = new TopicPosts()
  posts.note(GROUP, thread === 'general' ? undefined : thread, { message_id: 4867, at, responder, tagged })
  return posts
}
const reply = (agent: string, extra: Record<string, unknown> = {}) => ({
  agent, bot: `MK_${agent}Bot`, chat_id: GROUP, thread: 40 as number | undefined, reply_to: undefined as number | undefined,
  text: 'Yes, the build is green.', now: NOW, ownMessage: () => false, ...extra,
})

test('would-refuse: a non-responder\'s answer to an untagged post is one line naming bot, topic, message, responder and text', () => {
  const line = wouldRefuse(postsWith('Vera'), reply('Grady', { text: 'x'.repeat(200) }))
  expect(line).toEqual({
    ts: new Date(NOW).toISOString(), kind: 'would-refuse', bot: 'MK_GradyBot', agent: 'Grady', chat_id: GROUP,
    thread: '40', message_id: 4867, responder: 'Vera', text: 'x'.repeat(80),
  })
})

test('would-refuse: a non-responder\'s unrelated post in the same topic is a line too (the bridge cannot tell the two apart)', () => {
  const line = wouldRefuse(postsWith('Vera'), reply('Maya', { text: 'Resolved my alert: the Roon core is back.' }))
  expect(line?.kind).toBe('would-refuse')
  expect(line?.bot).toBe('MK_MayaBot')
})

test('would-refuse: the responder\'s own reply is no line', () => {
  expect(wouldRefuse(postsWith('Vera'), reply('Vera'))).toBeUndefined()
})

test('would-refuse: a tagged post is no line for anyone', () => {
  expect(wouldRefuse(postsWith('Grady', true), reply('Grady'))).toBeUndefined()
  expect(wouldRefuse(postsWith('Grady', true), reply('Werner'))).toBeUndefined()
})

test('would-refuse: none-ruled, unknown and everyone are no line', () => {
  for (const r of ['none-ruled', 'unknown', 'everyone']) expect(wouldRefuse(postsWith(r), reply('Grady'))).toBeUndefined()
  expect(namesAgents('Grady,Werner')).toEqual(['Grady', 'Werner'])
})

test('would-refuse: another topic, past ten minutes, or a reply_to of the bot\'s own message is no line', () => {
  expect(wouldRefuse(postsWith('Vera'), reply('Grady', { thread: 39 }))).toBeUndefined()
  expect(wouldRefuse(postsWith('Vera', false, NOW - WOULD_REFUSE_WINDOW_MS - 1), reply('Grady'))).toBeUndefined()
  expect(wouldRefuse(postsWith('Vera'), reply('Grady', { reply_to: 900, ownMessage: (_c: string, m: number) => m === 900 }))).toBeUndefined()
  // A reply_to of his post is still a line: only the bot's own earlier message exempts.
  expect(wouldRefuse(postsWith('Vera'), reply('Grady', { reply_to: 4867 }))?.reply_to).toBe(4867)
})

test('would-refuse: the latest post of his in the topic decides; a later tagged one ends the window', () => {
  const posts = postsWith('Vera')
  posts.note(GROUP, 40, { message_id: 4870, at: NOW - 5_000, responder: 'Grady', tagged: true })
  expect(wouldRefuse(posts, reply('Grady'))).toBeUndefined()
  posts.note(GROUP, 40, { message_id: 4869, at: NOW - 6_000, responder: 'Vera', tagged: false })
  expect(posts.get(GROUP, 40)?.message_id).toBe(4870)
})

test('would-refuse: General is its own topic', () => {
  expect(wouldRefuse(postsWith('Vera', false, NOW - 1000, 'general'), reply('Grady', { thread: undefined }))?.thread).toBe('general')
})

test('responder log: one JSON line per entry; a failed write is one stderr line and never throws', () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-'))
  const file = join(dir, 'logs', 'bridge-responder.jsonl')
  appendResponderLog({ kind: 'would-refuse', n: 1 }, file)
  appendResponderLog({ kind: 'unknown', n: 2 }, file)
  expect(readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l).n)).toEqual([1, 2])
  const errs: string[] = []
  mkdirSync(join(dir, 'isdir.jsonl'))
  appendResponderLog({ n: 3 }, join(dir, 'isdir.jsonl'), s => errs.push(s))
  expect(errs.length).toBe(1)
})

test('responder log: never a .jsonl in the post log dir, which tail-fleet-posts reads as posts', () => {
  const src = readFileSync(join(import.meta.dir, 'responder.ts'), 'utf8')
  expect(src).toContain("join(homedir(), '.claude', 'logs', 'bridge-responder.jsonl')")
  expect(src).not.toContain('TEE_DIR')
})

// --- the server wiring ---------------------------------------------------------------

const serverSrc = () => readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')

test('server: the channel instructions name the topic\'s owner as the responder of an untagged post there', () => {
  expect(serverSrc()).toContain("the topic\\'s owner for an untagged post in a topic the fleet\\'s owners record gives to an agent whose bot is open there")
})

test('server: the channel instructions tell an agent not to answer another agent\'s post', () => {
  expect(serverSrc()).toContain('When responder names another agent, react 👀 and do not reply; send anything you know to that agent with `dispatch send`.')
})

// --- end to end: two bridges, a stub Bot API, nothing sent to Telegram ---------------

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups) c() })

async function until<T>(probe: () => T | undefined | false, ms = 10_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = probe()
    if (v) return v
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`)
    await Bun.sleep(25)
  }
}

function startStub(bot: string) {
  const queue: object[] = []
  const sent: Array<{ text: string; thread?: unknown }> = []
  let update_id = 1000
  let message_id = 8000
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(new URL(req.url).pathname)
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
      if (!m || m[1] !== TOKEN) return reply(404, { ok: false, error_code: 404, description: 'Not Found' })
      switch (m[2]) {
        case 'getMe':
          return reply(200, { ok: true, result: { id: 42, is_bot: true, first_name: bot, username: bot, can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false } })
        case 'getUpdates':
          if (!queue.length) await Bun.sleep(100)
          return reply(200, { ok: true, result: queue.splice(0) })
        case 'sendMessage': {
          const body = await req.json() as { text: string; message_thread_id?: unknown }
          sent.push({ text: body.text, thread: body.message_thread_id })
          return reply(200, { ok: true, result: { message_id: ++message_id, date: 0, chat: FORUM, text: body.text } })
        }
      }
      return reply(200, { ok: true, result: true })
    },
  })
  cleanups.push(() => server.stop(true))
  return {
    url: `http://127.0.0.1:${server.port}`,
    sent,
    post: (mid: number, thread: number, text: string, entities?: object[]) => {
      queue.push({ update_id: ++update_id, message: {
        message_id: mid, date: Math.floor(Date.now() / 1000), chat: FORUM, message_thread_id: thread, is_topic_message: true,
        from: { id: MONTY, is_bot: false, first_name: 'Monty', username: 'Monty' }, text, ...(entities ? { entities } : {}),
      } })
    },
  }
}

const script = (file: string, body: string) => { writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755) }

/**
 * One bridge as `agent`, present in the threads `open[agent]` names (40 and
 * 41 by default). Every other roster bot's access file is written in this
 * home from `open` (closed everywhere when it names none), and this bridge's
 * own is its state file, so two bridges given one `open` see one set of
 * files. Vera's is VERA, unless `veraAccess` says otherwise. The topic owners
 * record gives GROUP's threads to the agents `owners` names (none by default),
 * in a checkout of its own in this home.
 */
function startBridge(agent: string, apiRoot: string, veraAccess?: (home: string) => string, open: Record<string, string[]> = {}, owners: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'responder-e2e-'))
  const state = join(home, `telegram-${agent.toLowerCase()}`)
  mkdirSync(state)
  mkdirSync(join(home, 'bin'))
  mkdirSync(join(home, 'tee'))
  writeFileSync(join(state, 'access.json'), JSON.stringify({
    dmPolicy: 'allowlist', allowFrom: [String(MONTY)], pending: {},
    groups: openIn(...(open[agent] ?? ['40', '41'])).groups,
  }))
  const veraFile = join(home, 'vera-access.json')
  writeFileSync(veraFile, JSON.stringify({ dmPolicy: 'allowlist', allowFrom: [String(MONTY)], groups: VERA.groups }))
  const peerAccess: Record<string, string> = {}
  for (const a of ROSTER) {
    if (a === 'Vera') continue
    const f = a === agent ? join(state, 'access.json') : join(home, `${a.toLowerCase()}-access.json`)
    if (a !== agent) writeFileSync(f, JSON.stringify({ dmPolicy: 'allowlist', allowFrom: [String(MONTY)], groups: open[a] ? openIn(...open[a]).groups : {} }))
    peerAccess[`RESPONDER_${a.toUpperCase()}_ACCESS`] = f
  }
  const checkout = join(home, 'agents-checkout')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  const ownersFile = join(checkout, 'owners.json')
  writeFileSync(ownersFile, JSON.stringify({ chat_id: GROUP, topics: Object.fromEntries(Object.entries(owners).map(([t, o]) => [t, { name: `topic ${t}`, owner: o }])) }))
  script(join(home, 'bin', 'monty-reactions'), 'cat > /dev/null')
  script(join(home, 'bin', 'fleet-andon'), 'echo \'{"found":false}\'')
  script(join(home, 'bin', 'dispatch'), 'cat > /dev/null')
  script(join(home, 'bin', 'tail-fleet-posts'), 'exit 0')
  const log = join(home, 'bridge-responder.jsonl')
  const p = Bun.spawn(['bun', join(import.meta.dir, 'server.ts')], {
    env: {
      PATH: `${join(home, 'bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      HOME: home,
      AGENT_CLASS: agent,
      TELEGRAM_STATE_DIR: state,
      TELEGRAM_BOT_TOKEN: TOKEN,
      // These tests assert the poller. Run by an agent, the nearest `claude` above
      // has no channel, and the server would serve tools only (channel-role.ts).
      TELEGRAM_CHANNEL_ROLE: 'poll',
      TELEGRAM_API_ROOT: apiRoot,
      TELEGRAM_TEE_DIR: join(home, 'tee'),
      MONTY_REACTIONS_BIN: join(home, 'bin', 'monty-reactions'),
      ALERT_TAP_ANDON: join(home, 'bin', 'fleet-andon'),
      ALERT_TAP_LOG: join(home, 'alert-taps.jsonl'),
      PAGE_TOPICS_FILE: join(home, 'topics.json'),
      TAIL_FLEET_POSTS_BIN: join(home, 'bin', 'tail-fleet-posts'),
      FLEET_HANDOFF_AGENTS: ROSTER.join(' '),
      ...peerAccess,
      RESPONDER_VERA_ACCESS: veraAccess ? veraAccess(home) : veraFile,
      RESPONDER_OWNERS_FILE: ownersFile,
      RESPONDER_OWNERS_CHECKOUT: checkout,
      TELEGRAM_RESPONDER_LOG: log,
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
    event: (mid: number) => until(() => messages().find(m => m.method === 'notifications/claude/channel' && m.params.meta?.message_id === String(mid))?.params.meta),
    reply: async (args: Record<string, unknown>) => {
      const rid = ++id
      send({ jsonrpc: '2.0', id: rid, method: 'tools/call', params: { name: 'reply', arguments: { chat_id: GROUP, ...args } } })
      return (await until(() => messages().find(m => m.id === rid))).result
    },
    log: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []),
    start: async () => {
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'responder-test', version: '0' } } })
      await until(() => messages().find(m => m.id === 1))
      send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      await until(() => err.includes('polling as @'))
    },
    kill: () => p.kill('SIGKILL'),
  }
}

test('end to end: untagged in an open-Vera topic is responder="Vera" on both bridges; Grady\'s answer and unrelated post are would-refuse lines that still send; Vera\'s logs nothing', async () => {
  const gStub = startStub('MK_GradyBot')
  const vStub = startStub('MK_VeraBot')
  const grady = startBridge('Grady', gStub.url)
  const vera = startBridge('Vera', vStub.url)
  await Promise.all([grady.start(), vera.start()])

  gStub.post(4867, 40, 'xcode has run')
  vStub.post(4867, 40, 'xcode has run')
  expect((await grady.event(4867)).responder).toBe('Vera')
  expect((await vera.event(4867)).responder).toBe('Vera')

  // Grady answers him: logged, and sent.
  const answer = await grady.reply({ text: 'Good, the build is green.', message_thread_id: 40, reply_to: '4867' })
  expect(answer.isError).toBeFalsy()
  // Grady posts something unrelated in the same topic: logged, and sent.
  const unrelated = await grady.reply({ text: 'Closing my own alert: the converge row is back.', message_thread_id: 40 })
  expect(unrelated.isError).toBeFalsy()
  expect(gStub.sent.map(s => s.text)).toEqual(['Good, the build is green.', 'Closing my own alert: the converge row is back.'])
  expect(grady.log().map(l => [l.kind, l.bot, l.thread, l.message_id, l.responder, l.text])).toEqual([
    ['would-refuse', 'MK_GradyBot', '40', 4867, 'Vera', 'Good, the build is green.'],
    ['would-refuse', 'MK_GradyBot', '40', 4867, 'Vera', 'Closing my own alert: the converge row is back.'],
  ])

  // Vera answers: sent, no line.
  expect((await vera.reply({ text: 'Noted.', message_thread_id: 40 })).isError).toBeFalsy()
  expect(vStub.sent.map(s => s.text)).toEqual(['Noted.'])
  expect(vera.log()).toEqual([])
  grady.kill(); vera.kill()
}, 30_000)

test('end to end: a post tagging @MK_GradyBot is responder="Grady", and Grady\'s reply logs nothing', async () => {
  const stub = startStub('MK_GradyBot')
  const grady = startBridge('Grady', stub.url)
  await grady.start()
  const text = '@MK_GradyBot is it merged?'
  stub.post(4827, 40, text, mention(text, 'MK_GradyBot'))
  expect((await grady.event(4827)).responder).toBe('Grady')
  expect((await grady.reply({ text: 'Merged.', message_thread_id: 40 })).isError).toBeFalsy()
  expect(stub.sent.map(s => s.text)).toEqual(['Merged.'])
  expect(grady.log()).toEqual([])
  grady.kill()
}, 30_000)

test('end to end: one post where Vera is excused and only Werner is open is responder="Werner" on Werner\'s bridge and on Grady\'s, where the gate drops it', async () => {
  // Grady open in 40 and 44, Werner in 41 only; Vera excused from 41, absent from 44.
  const open = { Grady: ['40', '44'], Werner: ['41'] }
  const gStub = startStub('MK_GradyBot')
  const wStub = startStub('MK_WernerBot')
  const grady = startBridge('Grady', gStub.url, undefined, open)
  const werner = startBridge('Werner', wStub.url, undefined, open)
  await Promise.all([grady.start(), werner.start()])

  gStub.post(5101, 41, 'anyone?')
  wStub.post(5101, 41, 'anyone?')
  expect((await werner.event(5101)).responder).toBe('Werner')
  // Grady's gate drops 5101. An untagged post after it, decided by the same
  // reads (Grady is the one open in 44), is the marker that 5101 was noted.
  gStub.post(5102, 44, 'and here?')
  expect((await grady.event(5102)).responder).toBe('Grady')

  // Grady answers in 41: a would-refuse line naming Werner, and sent. Werner's own answer: no line.
  expect((await grady.reply({ text: 'Here.', message_thread_id: 41 })).isError).toBeFalsy()
  expect((await werner.reply({ text: 'On it.', message_thread_id: 41 })).isError).toBeFalsy()
  expect(gStub.sent.map(s => s.text)).toEqual(['Here.'])
  expect(wStub.sent.map(s => s.text)).toEqual(['On it.'])
  expect(grady.log().map(l => [l.kind, l.thread, l.message_id, l.responder])).toEqual([['would-refuse', '41', 5101, 'Werner']])
  expect(werner.log()).toEqual([])
  grady.kill(); werner.kill()
}, 30_000)

test('end to end: an untagged post where Vera is excused and two bots are open is responder="none-ruled", and nothing is logged', async () => {
  const stub = startStub('MK_GradyBot')
  const grady = startBridge('Grady', stub.url, undefined, { Brody: ['41'] })
  await grady.start()
  stub.post(5001, 41, 'anyone?')
  expect((await grady.event(5001)).responder).toBe('none-ruled')
  expect((await grady.reply({ text: 'Here.', message_thread_id: 41 })).isError).toBeFalsy()
  expect(stub.sent.map(s => s.text)).toEqual(['Here.'])
  expect(grady.log()).toEqual([])
  grady.kill()
}, 30_000)

test('end to end: Vera\'s access file unreadable is responder="unknown", logged as unknown, and the reply logs no would-refuse', async () => {
  const stub = startStub('MK_GradyBot')
  const grady = startBridge('Grady', stub.url, home => join(home, 'no-such-dir', 'access.json'))
  await grady.start()
  stub.post(5002, 40, 'xcode has run')
  expect((await grady.event(5002)).responder).toBe('unknown')
  expect((await grady.reply({ text: 'Good.', message_thread_id: 40 })).isError).toBeFalsy()
  expect(stub.sent.map(s => s.text)).toEqual(['Good.'])
  expect(grady.log().map(l => [l.kind, l.message_id])).toEqual([['unknown', 5002]])
  expect(grady.stderr()).toContain('responder unknown for message 5002')
  grady.kill()
}, 30_000)

test('end to end: a post the gate drops still sets its topic\'s responder: Grady absent from 43, Vera open, Grady\'s reply there is a would-refuse line, sent', async () => {
  const stub = startStub('MK_GradyBot')
  const grady = startBridge('Grady', stub.url)
  await grady.start()
  stub.post(5003, 43, 'xcode has run')
  // An untagged post after it is the marker that 5003 was handled: its read
  // of Vera's access shares or follows 5003's, so 5003 is noted first.
  stub.post(5004, 40, 'one more')
  expect((await grady.event(5004)).responder).toBe('Vera')
  expect((await grady.reply({ text: 'Good.', message_thread_id: 43 })).isError).toBeFalsy()
  expect(stub.sent.map(s => s.text)).toEqual(['Good.'])
  expect(grady.log().map(l => [l.kind, l.thread, l.message_id, l.responder])).toEqual([['would-refuse', '43', 5003, 'Vera']])
  grady.kill()
}, 30_000)

test('end to end: one untagged post in Brody\'s own topic with Vera, Brody, Werner and Taiichi open is responder="Brody" on Brody\'s bridge and on Werner\'s; Werner\'s answer is a would-refuse line naming Brody, sent', async () => {
  // Vera is open in 43 (VERA); the record gives 43 to Brody.
  const open = { Brody: ['43'], Werner: ['43'], Taiichi: ['43'] }
  const owners = { '43': 'Brody' }
  const bStub = startStub('MK_BrodyBot')
  const wStub = startStub('MK_WernerBot')
  const brody = startBridge('Brody', bStub.url, undefined, open, owners)
  const werner = startBridge('Werner', wStub.url, undefined, open, owners)
  await Promise.all([brody.start(), werner.start()])

  bStub.post(5214, 43, 'add Julian as a potential client')
  wStub.post(5214, 43, 'add Julian as a potential client')
  expect((await brody.event(5214)).responder).toBe('Brody')
  expect((await werner.event(5214)).responder).toBe('Brody')

  expect((await werner.reply({ text: 'Noted.', message_thread_id: 43 })).isError).toBeFalsy()
  expect((await brody.reply({ text: 'Added.', message_thread_id: 43 })).isError).toBeFalsy()
  // The topic is Brody's, so Werner's post opens with his name (names-first.ts).
  expect(wStub.sent.map(s => s.text)).toEqual(['Werner: Noted.'])
  expect(bStub.sent.map(s => s.text)).toEqual(['Added.'])
  expect(werner.log().map(l => [l.kind, l.thread, l.message_id, l.responder])).toEqual([['would-refuse', '43', 5214, 'Brody']])
  expect(brody.log()).toEqual([])
  brody.kill(); werner.kill()
}, 30_000)
