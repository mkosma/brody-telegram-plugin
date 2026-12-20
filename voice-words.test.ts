// A voice message arrives as words (voice-words.ts). Brief:
// BRIEF-an-answer-while-we-are-at-the-limit-and-voice-as-words-2026-12-14, part 2.
//
// Three kinds of case. Fakes: voiceWords with a fake download and a fake
// runner. Real: a voice file recorded here with `say`, converted by the real
// ffmpeg and transcribed by the real whisper-cli. End to end: the real
// server.ts as a subprocess, with a local stub for the Telegram API that also
// serves the voice file. Nothing posts to Telegram or reads a token: the
// token is a fixture, and the only host called is 127.0.0.1.
//
// The real and end-to-end cases need `say`, ffmpeg, whisper-cli and the model
// (`./fetch-whisper-model`). Where one is missing they are skipped, by name.

import { test, expect, afterAll, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { voiceWords, voiceText, voiceCaption, namesAsTyped, wordsFromWhisper, whisperTimeoutMs, modelFile, MODEL_NAME, MODEL_SHA256, NAMES_PROMPT, type VoiceDeps, type Heard } from './voice-words.ts'
import { groupDecision, mentionReason, type GroupPolicy } from './group-gate.ts'
import { taggedAgents } from './responder.ts'
import { spawnOutput } from './invite-excuse.ts'

setDefaultTimeout(60_000)

const cleanups: Array<() => void> = []
afterAll(() => { for (const c of cleanups) c() })

// --- Fakes ---------------------------------------------------------------------

type Ran = { argv: string[]; timeoutMs: number }

/** A fake ffmpeg that writes a WAV of `wavBytes`, and a fake whisper that prints `stdout`. */
function fakes(opts: { wavBytes?: number; stdout?: string; ffmpegRc?: number; whisperRc?: number; over?: Partial<VoiceDeps> } = {}) {
  const ran: Ran[] = []
  const errs: string[] = []
  const deps: VoiceDeps = {
    download: async (_id, dest) => { writeFileSync(dest, 'opus') },
    run: async (argv, timeoutMs) => {
      ran.push({ argv, timeoutMs })
      if (argv[0] === 'ffmpeg') {
        if ((opts.ffmpegRc ?? 0) === 0) writeFileSync(argv[argv.length - 1], Buffer.alloc(opts.wavBytes ?? 96_000))
        return { rc: opts.ffmpegRc ?? 0, stdout: '', stderr: 'ffmpeg: bad input', truncated: false }
      }
      return { rc: opts.whisperRc ?? 0, stdout: opts.stdout ?? '\n[00:00:00.000 --> 00:00:02.780]   Vera, are you there? Is anybody there?\n', stderr: 'whisper: failed', truncated: false }
    },
    whisper: 'whisper-cli', ffmpeg: 'ffmpeg', model: () => '/models/ggml-base.en.bin',
    exists: () => true,
    stderr: l => { errs.push(l) },
    ...opts.over,
  }
  return { deps, ran, errs }
}

const VOICE = { file_id: 'VOICEFILE' }

test('voice: his words come back, and whisper is asked for the times, never -nt', async () => {
  const f = fakes()
  expect(await voiceWords(f.deps, VOICE)).toEqual({ words: 'Vera, are you there? Is anybody there?' })
  const whisper = f.ran[1].argv
  expect(whisper.slice(0, 3)).toEqual(['whisper-cli', '-m', '/models/ggml-base.en.bin'])
  expect(whisper).not.toContain('-nt')
  expect(whisper).not.toContain('--no-timestamps')
  // The agents' names, so a name he says is written as it is typed.
  expect(whisper.slice(-2)).toEqual(['--prompt', NAMES_PROMPT])
  expect(NAMES_PROMPT).toContain('Taiichi')
  // 16 kHz mono, as whisper.cpp needs.
  expect(f.ran[0].argv.slice(-5, -1)).toEqual(['-ar', '16000', '-ac', '1'])
})

test('voice: the times are taken off the words, and a bracket of his own stays', () => {
  expect(wordsFromWhisper('\n[00:00:00.000 --> 00:00:04.000]   First line,\n[00:00:04.000 --> 00:00:09.500]   and [the] second.\n')).toBe('First line, and [the] second.')
  expect(wordsFromWhisper('[100:00:00.000 --> 100:00:04.000] late')).toBe('late')
  expect(wordsFromWhisper('   \n')).toBe('')
})

test('voice: an agent\'s name heard in lower case gets its capital back, and an ordinary word does not', async () => {
  expect(namesAsTyped('what is slow and grady, is the build red? ask vera and taiichi.')).toBe('what is slow and Grady, is the build red? ask Vera and Taiichi.')
  // `page` is a word; a longer word and an address are not the name.
  expect(namesAsTyped('this page is wrong, veranda, x@grady.com, @grady')).toBe('this page is wrong, veranda, x@grady.com, @grady')
  const f = fakes({ stdout: '[00:00:00.000 --> 00:00:03.000]   what is slow and grady, is the build red?\n' })
  expect(await voiceWords(f.deps, VOICE)).toEqual({ words: 'what is slow and Grady, is the build red?' })
})

test('voice: the bound on whisper grows with the length of the recording', async () => {
  const SECOND = 32_000
  expect(whisperTimeoutMs(0)).toBe(60_000)
  expect(whisperTimeoutMs(240 * SECOND)).toBe(60_000)
  expect(whisperTimeoutMs(600 * SECOND)).toBe(105_000)
  expect(whisperTimeoutMs(3600 * SECOND)).toBe(180_000)
  // And it is the bound whisper is run under: ten minutes of sound.
  const f = fakes({ wavBytes: 600 * SECOND })
  await voiceWords(f.deps, VOICE)
  expect(f.ran[1].timeoutMs).toBe(105_000)
})

test('voice: the model is the one roon-bridge uses, outside the repository, and the fetch script checks its published hash', () => {
  const home = '/Users/monty'
  const local = `${home}/.local/share/whisper/${MODEL_NAME}`
  const roon = `${home}/.agents/Maya/state/surface/models/${MODEL_NAME}`
  expect(MODEL_NAME).toBe('ggml-base.en.bin')
  expect(modelFile({ WHISPER_MODEL: '/x/m.bin' }, home, () => true)).toBe('/x/m.bin')
  expect(modelFile({}, home, () => true)).toBe(local)
  expect(modelFile({}, home, p => p === roon)).toBe(roon)
  // Nowhere: the place it belongs, for the reason.
  expect(modelFile({}, home, () => false)).toBe(local)
  const script = readFileSync(join(import.meta.dir, 'fetch-whisper-model'), 'utf8')
  expect(script).toContain(`${MODEL_SHA256}  `)
  expect(script).toContain('shasum -a 256 -c')
  expect(script).toContain(`.local/share/whisper`)
  expect(script).toContain(MODEL_NAME)
})

test('voice: every failure is a reason in a few words, and never a rejection', async () => {
  const cases: Array<[string, ReturnType<typeof fakes>]> = [
    ['the whisper model is not installed', fakes({ over: { exists: p => !p.endsWith('.bin') } })],
    ['whisper-cli is not installed', fakes({ over: { exists: p => p !== 'whisper-cli' } })],
    ['ffmpeg is not installed', fakes({ over: { exists: p => p !== 'ffmpeg' } })],
    ['the download failed', fakes({ over: { download: async () => { throw new Error('HTTP 404') } } })],
    ['the download failed', fakes({ over: { download: () => new Promise(() => {}), downloadTimeoutMs: 20 } })],
    ['ffmpeg could not convert it', fakes({ ffmpegRc: 1 })],
    ['it took too long', fakes({ whisperRc: 124 })],
    ['whisper failed', fakes({ whisperRc: 3 })],
    ['no words were heard', fakes({ stdout: '\n' })],
    ['no words were heard', fakes({ stdout: '[00:00:00.000 --> 00:00:09.000]   [BLANK_AUDIO]\n' })],
    ['the transcriber failed', fakes({ over: { run: async () => { throw new Error('spawn EAGAIN') } } })],
  ]
  for (const [why, f] of cases) {
    expect(await voiceWords(f.deps, VOICE)).toEqual({ why })
    expect(f.errs.join('')).toContain(`voice message not transcribed: ${why}`)
  }
})

test('voice: the event carries the words, marked as a transcript; a failure delivers what was delivered before, plus the reason', () => {
  expect(voiceText(undefined, { words: 'Vera, are you there?' })).toBe('(voice message, transcribed) Vera, are you there?')
  expect(voiceText(undefined, { why: 'it took too long' })).toBe('(voice message) not transcribed: it took too long')
  // Not Monty's: untouched, as before.
  expect(voiceText(undefined, undefined)).toBe('(voice message)')
  expect(voiceText('typed', undefined)).toBe('typed')
  // A caption he typed comes first.
  expect(voiceText('typed', { words: 'said' })).toBe('typed\n(voice message, transcribed) said')
  expect(voiceText('typed', { why: 'whisper failed' })).toBe('typed\n(voice message) not transcribed: whisper failed')
})

// --- The same routing as typed text ------------------------------------------------

// Vera in topic 2954 on 2026-12-14: she hears it only when she is mentioned.
const ABSENT: GroupPolicy = { requireMention: true, allowFrom: [], threads: { '2954': { requireMention: true } } }
const gateFor = (agent: string, caption: string | undefined, byName = true) =>
  groupDecision(ABSENT, '6324582303', { caption, message_thread_id: 2954 }, `MK_${agent}Bot`, undefined, agent, true, byName)

test('voice: a name he says counts as the name he types, for the gate, the reason and the responder', () => {
  const heard: Heard = { words: 'Vera, are you there? Is anybody there?' }
  const caption = voiceCaption(undefined, heard)
  expect(caption).toBe('Vera, are you there? Is anybody there?')
  expect(gateFor('Vera', caption)).toBe('deliver')
  expect(gateFor('Grady', caption)).toBe('drop')
  expect(mentionReason({ caption }, 'MK_VeraBot', undefined, 'Vera', true)).toBe('name')
  expect(taggedAgents({ message: { caption }, roster: ['Vera', 'Grady', 'Brody'], ownAgent: 'Grady', ownBot: 'MK_GradyBot' })).toEqual(['Vera'])
  // As typed text: a name counts only from him.
  expect(gateFor('Vera', caption, false)).toBe('drop')

  // 2954 msg 10634: with no words the gate has nothing to read, and Vera gets no event.
  expect(voiceCaption(undefined, { why: 'it took too long' })).toBeUndefined()
  expect(voiceCaption(undefined, undefined)).toBeUndefined()
  expect(gateFor('Vera', undefined)).toBe('drop')

  // A caption he typed keeps its place, so its entities keep their offsets.
  expect(voiceCaption('@MK_VeraBot listen', { words: 'the build is red' })).toBe('@MK_VeraBot listen\nthe build is red')
})

test('voice: the bridge transcribes his voice before the gate, never waits on it, and still hands on a message it could not hear', () => {
  const src = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8')
  const handler = src.slice(src.indexOf('async function voiceInbound('), src.indexOf("bot.on('message:audio'"))
  // His only: nobody else's voice costs a transcription.
  expect(handler).toContain('const heard = fromMonty(loadAccess().allowFrom, ctx.from) ? await voiceWords(voiceDeps, voice) : undefined')
  // The words are on the message before handleInbound runs the gate.
  expect(handler).toContain('if (caption !== undefined) ctx.message.caption = caption')
  expect(handler.indexOf('ctx.message.caption = caption')).toBeLessThan(handler.indexOf('await handleInbound(ctx, heard ? voiceText(typed, heard) : plain'))
  // The file id goes on as before.
  expect(handler).toContain("kind: 'voice',\n    file_id: voice.file_id,")
  // Updates are handled in turn: a long recording must not hold the next message.
  expect(handler).toContain('void voiceInbound(ctx).catch(')
  expect(handler).not.toMatch(/await voiceInbound\(/)
})

// --- Real: a voice file made with `say` ------------------------------------------------

const SAY = '/usr/bin/say'
const FFMPEG = '/opt/homebrew/bin/ffmpeg'
const WHISPER = '/opt/homebrew/bin/whisper-cli'
const MODEL = modelFile()
const missing = [SAY, FFMPEG, WHISPER, MODEL].filter(p => !existsSync(p))
if (missing.length) console.warn(`voice-words.test.ts: SKIPPING the real and end-to-end cases, missing: ${missing.join(', ')}`)
const real = test.skipIf(missing.length > 0)

/** Record `words` with `say`, as Telegram sends a voice message: Opus in Ogg. */
function record(words: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'voice-say-'))
  const run = (argv: string[]) => {
    const r = Bun.spawnSync(argv, { stdout: 'ignore', stderr: 'pipe' })
    if (r.exitCode !== 0) throw new Error(`${argv[0]} exited ${r.exitCode}: ${r.stderr.toString()}`)
  }
  run([SAY, '-o', join(dir, 'v.aiff'), words])
  run([FFMPEG, '-nostdin', '-loglevel', 'error', '-y', '-i', join(dir, 'v.aiff'), '-c:a', 'libopus', '-b:a', '24k', join(dir, 'v.oga')])
  return join(dir, 'v.oga')
}
/** Three seconds of silence, in the same container. */
function silence(): string {
  const dir = mkdtempSync(join(tmpdir(), 'voice-silence-'))
  Bun.spawnSync([FFMPEG, '-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '3', '-c:a', 'libopus', join(dir, 's.oga')])
  return join(dir, 's.oga')
}
const realDeps = (file: string, over: Partial<VoiceDeps> = {}): VoiceDeps => ({
  download: async (_id, dest) => { copyFileSync(file, dest) },
  run: spawnOutput,
  stderr: () => {},
  ...over,
})

real('voice, real: a recording made with `say` is transcribed on this machine, names spelled as they are typed', async () => {
  const heard = await voiceWords(realDeps(record('Vera, are you there? Is anybody there?')), VOICE)
  expect(heard).toEqual({ words: 'Vera, are you there? Is anybody there?' })
  const two = await voiceWords(realDeps(record('Taiichi, what is slow, and Grady, is the build red?')), VOICE) as { words: string }
  expect(two.words).toMatch(/\bTaiichi\b/)
  expect(two.words).toMatch(/\bGrady\b/)
})

real('voice, real: silence, a file that is no audio, and a run over its bound are each a reason, with nothing left behind', async () => {
  expect(await voiceWords(realDeps(silence()), VOICE)).toEqual({ why: 'no words were heard' })
  const junk = join(mkdtempSync(join(tmpdir(), 'voice-junk-')), 'junk.oga')
  writeFileSync(junk, 'this is not audio')
  expect(await voiceWords(realDeps(junk), VOICE)).toEqual({ why: 'ffmpeg could not convert it' })
  // The real whisper, given 1 ms where it is given its bound: killed, and said so.
  const file = record('Vera, are you there?')
  const hurried: VoiceDeps['run'] = (argv, ms, max) => spawnOutput(argv, argv[0] === WHISPER ? 1 : ms, max)
  expect(await voiceWords(realDeps(file, { run: hurried }), VOICE)).toEqual({ why: 'it took too long' })
})

// --- End to end: the real bridge, a stub Telegram, the real transcriber -------------------

const TOKEN = '123456:TEST-ONLY-fixture-token-never-live'
const GROUP = '-1004286764447'
const MONTY = 6324582303

async function until<T>(probe: () => T | undefined | false, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = probe()
    if (v) return v
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms`)
    await Bun.sleep(25)
  }
}

function startStub(bot: string, voiceFile: string) {
  const updates: unknown[] = []
  let next = 1
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === `/file/bot${TOKEN}/voice/file_1.oga`) return new Response(readFileSync(voiceFile))
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(path)
      const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
      if (!m || m[1] !== TOKEN) return new Response('{"ok":false,"error_code":404,"description":"Not Found"}', { status: 404 })
      switch (m[2]) {
        case 'getMe':
          return reply({ ok: true, result: { id: 42, is_bot: true, first_name: 'Testy', username: bot, can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false } })
        case 'getUpdates': {
          const batch = updates.splice(0)
          if (batch.length === 0) await Bun.sleep(100)
          return reply({ ok: true, result: batch })
        }
        case 'getFile':
          return reply({ ok: true, result: { file_id: 'VOICEFILE', file_unique_id: 'u1', file_path: 'voice/file_1.oga' } })
      }
      return reply({ ok: true, result: true })
    },
  })
  cleanups.push(() => server.stop(true))
  const message = (message_id: number, thread: number, body: Record<string, unknown>, from: Record<string, unknown> = { id: MONTY, is_bot: false, first_name: 'Monty' }) => {
    updates.push({
      update_id: next++,
      message: {
        message_id, date: Math.floor(Date.now() / 1000), message_thread_id: thread, is_topic_message: true,
        chat: { id: Number(GROUP), type: 'supergroup', title: 'FLEET', is_forum: true }, from,
        reply_to_message: { message_id: thread, date: 1, chat: { id: Number(GROUP), type: 'supergroup' }, forum_topic_created: { name: 't', icon_color: 1 } },
        ...body,
      },
    })
  }
  return {
    url: `http://127.0.0.1:${server.port}`,
    voice: (message_id: number, thread: number, from?: Record<string, unknown>) => message(message_id, thread, { voice: { file_id: 'VOICEFILE', file_unique_id: 'u1', duration: 3, mime_type: 'audio/ogg', file_size: 7714 } }, from),
    text: (message_id: number, thread: number, text: string) => message(message_id, thread, { text }),
  }
}

/** Vera's bridge: present in topic 40, and in 2954 heard only on a mention, as on 2026-12-14. */
function startVera(apiRoot: string, model: string) {
  const home = mkdtempSync(join(tmpdir(), 'voice-e2e-'))
  const state = join(home, 'telegram-vera')
  mkdirSync(state)
  mkdirSync(join(home, 'bin'))
  mkdirSync(join(home, 'tee'))
  writeFileSync(join(state, 'access.json'), JSON.stringify({
    dmPolicy: 'allowlist', allowFrom: [String(MONTY)], pending: {},
    groups: { [GROUP]: { requireMention: false, allowFrom: [], threads: { '40': { requireMention: false }, '2954': { requireMention: true } } } },
  }))
  const checkout = join(home, 'agents-checkout')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  writeFileSync(join(checkout, 'owners.json'), JSON.stringify({ chat_id: GROUP, topics: {} }))
  for (const [name, body] of [['monty-reactions', 'cat > /dev/null'], ['fleet-andon', 'echo \'{"found":false}\''], ['dispatch', 'cat > /dev/null'], ['tail-fleet-posts', 'exit 0'], ['resolve-monty-tz', 'echo America/Chicago'], ['promise-store', 'exit 0']]) {
    writeFileSync(join(home, 'bin', name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(home, 'bin', name), 0o755)
  }
  const p = Bun.spawn([process.execPath, join(import.meta.dir, 'server.ts')], {
    cwd: home,
    env: {
      PATH: `${join(home, 'bin')}:/usr/bin:/bin`,
      HOME: home,
      AGENT_CLASS: 'Vera',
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
      WHISPER_MODEL: model,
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
  const events = () => messages().filter(m => m.method === 'notifications/claude/channel').map(m => m.params)
  const teeFile = join(home, 'tee', 'MK_VeraBot.jsonl')
  const tee = () => (existsSync(teeFile) ? readFileSync(teeFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [])
  return {
    stderr: () => err,
    events,
    event: (mid: number) => until(() => events().find(e => e.meta?.message_id === String(mid))),
    logged: (mid: number) => until(() => tee().find(l => l.dir === 'in' && l.message_id === mid)),
    start: async () => {
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'voice-test', version: '0' } } })
      await until(() => messages().find(m => m.id === 1))
      send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      await until(() => err.includes('polling as @'))
    },
    kill: () => p.kill('SIGKILL'),
  }
}

real('voice, end to end: 2954 msg 10634 again. In a topic Vera hears only when mentioned, his voice message saying her name reaches her as words', async () => {
  const stub = startStub('MK_VeraBot', record('Vera, are you there? Is anybody there?'))
  const vera = startVera(stub.url, MODEL)
  await vera.start()
  stub.voice(10634, 2954)
  const event = await vera.event(10634)
  expect(event.content).toBe('(voice message, transcribed) Vera, are you there? Is anybody there?')
  expect(event.meta.addressed).toBe('name')
  expect(event.meta.responder).toBe('Vera')
  expect(event.meta.attachment_kind).toBe('voice')
  expect(event.meta.attachment_file_id).toBe('VOICEFILE')
  // The post log gets the same text.
  const line = await vera.logged(10634)
  expect(line.text).toBe(event.content)
  expect(line.delivered).toBe(true)
  vera.kill()
})

real('voice, end to end: a voice message that names another agent is no event for Vera there, and its words are on the post log', async () => {
  const stub = startStub('MK_VeraBot', record('Grady, is the build red?'))
  const vera = startVera(stub.url, MODEL)
  await vera.start()
  stub.voice(10640, 2954)
  const line = await vera.logged(10640)
  expect(line.text).toMatch(/^\(voice message, transcribed\) Grady, is the build red\??$/)
  expect(line.delivered).toBe(false)
  // A typed post after it arrives; the voice message never does.
  stub.text(10641, 2954, 'Vera did you hear that')
  await vera.event(10641)
  expect(vera.events().map(e => e.meta.message_id)).toEqual(['10641'])
  vera.kill()
})

real('voice, end to end: with no model the voice message still reaches the agent, as before, with the reason; and a voice message that is not his is left as it was', async () => {
  const stub = startStub('MK_VeraBot', record('Vera, are you there?'))
  const vera = startVera(stub.url, '/nowhere/ggml-base.en.bin')
  await vera.start()
  stub.voice(10650, 40)
  const event = await vera.event(10650)
  expect(event.content).toBe('(voice message) not transcribed: the whisper model is not installed')
  expect(event.meta.attachment_file_id).toBe('VOICEFILE')
  expect((await vera.logged(10650)).delivered).toBe(true)
  // Somebody else's voice message is not transcribed at all: delivered as it always was.
  stub.voice(10651, 40, { id: 777, is_bot: false, first_name: 'Guest' })
  expect((await vera.event(10651)).content).toBe('(voice message)')
  vera.kill()
})
