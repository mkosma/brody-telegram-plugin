/**
 * A voice message arrives as words: Monty's voice message is downloaded,
 * converted with ffmpeg and transcribed on this machine with whisper.cpp's
 * `whisper-cli`, and the words are what the gate reads, what the session is
 * handed and what the post log keeps. Nothing leaves the machine.
 *
 * Brief: agents/Grady/design/
 * BRIEF-an-answer-while-we-are-at-the-limit-and-voice-as-words-2026-12-14,
 * part 2.
 *
 * WHY. A voice message reached the session as `(voice message)` and a file
 * id, and it reached the gate with no text at all. So in a topic a bot hears
 * only when it is mentioned, no voice message could ever mention it: on
 * 2026-12-14 Vera got no event for 2954 msg 10634, and on 12-20 two voice
 * posts in 532 reached the post log with no words.
 *
 * THE SAME ROUTING AS TYPED TEXT. The words are put where a caption is, on
 * the message itself, before the gate runs. Every reader of a mention (the
 * gate, the responder stamp, `addressed`) then reads a name he says as it
 * reads a name he types, by the same code. A caption is never a command.
 *
 * ALWAYS AN EVENT. Whatever fails (no model, a failed download, ffmpeg,
 * whisper, no words, over the bound), what is delivered today is delivered,
 * with the reason in a few words. voiceWords resolves and never rejects.
 *
 * THE TRANSCRIBER IS ROON-BRIDGE'S (src/surface/transcriber.ts, PRs 110 and
 * 111): the same model, `ggml-base.en.bin`, the same words-from-output rule,
 * and the same bound, which grows with the length of the recording.
 *
 * NEVER `-nt`. Without timestamps whisper drops whole stretches of longer
 * speech and says nothing (measured on mini 2026-12-18: 154 of 646 words
 * lost with it, 3 without). The times are asked for and taken off.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { existsSync, mkdtempSync, rmSync, statSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { FLEET_AGENTS } from './group-gate.ts'
import type { OutputRunner } from './invite-excuse.ts'

export const MODEL_NAME = 'ggml-base.en.bin'
/** The model's published SHA-256 (huggingface.co/ggerganov/whisper.cpp); `fetch-whisper-model` checks it. */
export const MODEL_SHA256 = 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002'

export const DOWNLOAD_TIMEOUT_MS = 30_000
export const FFMPEG_TIMEOUT_MS = 30_000

/** The converted WAV is 16 kHz, mono, 16 bit: 32,000 bytes for each second of sound. */
const WAV_BYTES_PER_SECOND = 32_000

/**
 * How long whisper may run on a WAV of this size: 60 seconds, plus 1 second
 * for each 8 seconds of sound past 4 minutes, and never more than 180.
 * roon-bridge's bound, unchanged.
 */
export function whisperTimeoutMs(wavBytes: number): number {
  const seconds = Math.max(0, wavBytes) / WAV_BYTES_PER_SECOND
  const extraMs = (Math.max(0, seconds - 240) / 8) * 1000
  return Math.min(180_000, Math.round(60_000 + extraMs))
}

/**
 * The words in whisper-cli's output. Each line opens with its own time,
 * "[00:00:24.000 --> 00:00:40.000]   ", and only that is taken off: a bracket
 * after it is whisper's note or his own words, and stays. roon-bridge's rule,
 * unchanged.
 */
export function wordsFromWhisper(stdout: string): string {
  return stdout
    .replace(/^[ \t]*\[\d{2,}:\d{2}:\d{2}\.\d{3} --> \d{2,}:\d{2}:\d{2}\.\d{3}\]/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Output that is only whisper's own notes, `[BLANK_AUDIO]` or `(silence)`, holds no words of his. */
function onlyNotes(words: string): boolean {
  return /^(?:\s*(?:\[[^\]]*\]|\([^)]*\)))*\s*$/.test(words)
}

/**
 * The model file: $WHISPER_MODEL, else ~/.local/share/whisper/, else where
 * roon-bridge keeps the same file (mini). The first that is there; when none
 * is, the first, so the reason names where it belongs.
 */
export function modelFile(env: Record<string, string | undefined> = process.env, home: string = homedir(), exists: (p: string) => boolean = existsSync): string {
  if (env.WHISPER_MODEL) return env.WHISPER_MODEL
  const places = [
    join(home, '.local', 'share', 'whisper', MODEL_NAME),
    join(home, '.agents', 'Maya', 'state', 'surface', 'models', MODEL_NAME),
  ]
  return places.find(exists) ?? places[0]
}

/**
 * Whisper writes a name said mid-sentence in lower case as often as not
 * ("what is slow and grady, is the build red"), and his name for an agent
 * counts only with its capital (group-gate.ts bareNamePattern). The capital
 * is whisper's choice, not his, so an agent's name heard as a whole word gets
 * it back. Not `page`: that is a word, and stays as whisper wrote it.
 */
const ORDINARY_WORDS = ['Page']
export function namesAsTyped(words: string): string {
  let out = words
  for (const name of FLEET_AGENTS) {
    if (ORDINARY_WORDS.includes(name)) continue
    out = out.replace(new RegExp(`(?<![\\w@])${name.toLowerCase()}(?![\\w])`, 'g'), name)
  }
  return out
}

/** His words, or why there are none, in a few words. */
export type Heard = { words: string } | { why: string }

export type VoiceDeps = {
  /** Fetch the voice file to `dest`. Rejects when it cannot. */
  download: (file_id: string, dest: string) => Promise<void>
  run: OutputRunner
  whisper?: string
  ffmpeg?: string
  model?: () => string
  exists?: (p: string) => boolean
  stderr?: (line: string) => void
  downloadTimeoutMs?: number
}

/** The names whisper is told to expect, so "Taiichi" is not written "Tai Chi". */
export const NAMES_PROMPT = `${FLEET_AGENTS.join(', ')}.`

/**
 * The words of one voice message. Resolves, never rejects: a failure is a
 * `why` of a few words, and its detail is one stderr line.
 */
export async function voiceWords(deps: VoiceDeps, voice: { file_id: string }): Promise<Heard> {
  const stderr = deps.stderr ?? ((l: string) => { process.stderr.write(l) })
  const fail = (why: string, detail?: unknown): Heard => {
    stderr(`telegram channel: voice message not transcribed: ${why}${detail !== undefined ? `: ${String(detail).trim().split('\n').pop()}` : ''}\n`)
    return { why }
  }
  let work: string | undefined
  try {
    const exists = deps.exists ?? existsSync
    const whisper = deps.whisper ?? process.env.WHISPER_BIN ?? '/opt/homebrew/bin/whisper-cli'
    const ffmpeg = deps.ffmpeg ?? process.env.FFMPEG_BIN ?? '/opt/homebrew/bin/ffmpeg'
    const model = (deps.model ?? modelFile)()
    if (!exists(whisper)) return fail('whisper-cli is not installed', whisper)
    if (!exists(ffmpeg)) return fail('ffmpeg is not installed', ffmpeg)
    if (!exists(model)) return fail('the whisper model is not installed', `${model} (run fetch-whisper-model)`)

    work = mkdtempSync(join(tmpdir(), 'bridge-voice-'))
    const audio = join(work, 'voice.oga')
    const wav = join(work, 'voice.wav')
    try {
      const limit = deps.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        deps.download(voice.file_id, audio),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no file after ${limit}ms`)), limit) }),
      ]).finally(() => clearTimeout(timer))
    } catch (e) {
      return fail('the download failed', e)
    }

    const conv = await deps.run([ffmpeg, '-nostdin', '-loglevel', 'error', '-y', '-i', audio, '-ar', '16000', '-ac', '1', wav], FFMPEG_TIMEOUT_MS, 4096)
    if (conv.rc !== 0) return fail('ffmpeg could not convert it', `exit ${conv.rc}: ${conv.stderr}`)

    // Never -nt: see the head of this file.
    const r = await deps.run([whisper, '-m', model, '-f', wav, '-np', '-l', 'en', '--prompt', NAMES_PROMPT], whisperTimeoutMs(statSync(wav).size), 1 << 18)
    if (r.rc === 124) return fail('it took too long')
    if (r.rc !== 0) return fail('whisper failed', `exit ${r.rc}: ${r.stderr}`)
    const words = namesAsTyped(wordsFromWhisper(r.stdout))
    if (onlyNotes(words)) return fail('no words were heard')
    return { words }
  } catch (e) {
    return fail('the transcriber failed', e)
  } finally {
    if (work) try { rmSync(work, { recursive: true, force: true }) } catch {}
  }
}

/**
 * What a voice message is delivered and logged as. With his words:
 * `(voice message, transcribed) ...`. Without: what was delivered before,
 * `(voice message)`, plus the reason when there is one. A caption he typed
 * comes first, as before.
 */
export function voiceText(caption: string | undefined, heard: Heard | undefined): string {
  const said = heard === undefined
    ? '(voice message)'
    : 'words' in heard ? `(voice message, transcribed) ${heard.words}` : `(voice message) not transcribed: ${heard.why}`
  if (caption == null) return said
  return heard === undefined ? caption : `${caption}\n${said}`
}

/**
 * What the gate reads for a voice message: his words, where a caption is,
 * after any caption he typed (so its entities keep their offsets). undefined
 * when there are no words: the message is left as it came.
 */
export function voiceCaption(caption: string | undefined, heard: Heard | undefined): string | undefined {
  if (!heard || !('words' in heard)) return undefined
  return caption == null ? heard.words : `${caption}\n${heard.words}`
}
