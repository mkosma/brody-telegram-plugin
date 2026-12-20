/**
 * Forum topic titles, learned from the messages the bridge receives.
 *
 * WHY. The Bot API has no call that names a forum topic, and a reaction
 * update carries no thread at all, so a hand-off that names the topic he
 * reacted in (ghost.ts) needs the titles from somewhere. Every message in a
 * topic that is not a reply to another message arrives with the topic's root,
 * the forum_topic_created service message, as its reply_to_message, and that
 * root carries the name. A rename arrives as forum_topic_edited.
 *
 * ONE FILE PER BOT, as the post log is: ~/.agents/telegram-tee/<bot>.topics.json,
 * written by this bridge only, so two bridges never write the same file.
 * Reading merges every bot's file in the directory, the latest sighting of a
 * topic winning. `hand-ghosts-to-page` (monty-ops) reads the same files.
 * A write that fails is one stderr line and nothing else.
 *
 * Kept out of server.ts because importing server.ts starts the bot.
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'

export const TOPICS_SUFFIX = '.topics.json'

type TopicMessage = {
  message_thread_id?: number
  forum_topic_created?: { name?: string }
  forum_topic_edited?: { name?: string }
  reply_to_message?: { message_id?: number; forum_topic_created?: { name?: string } }
}

/** The topic this message names, if it names one: its root, a rename, or the topic's creation. */
export function topicTitleFrom(msg: TopicMessage | undefined): { thread_id: number; name: string } | undefined {
  if (!msg) return undefined
  const thread = msg.message_thread_id
  if (msg.forum_topic_created?.name) {
    // The creation message is the topic's root: its own id is the thread id,
    // and the Bot API sets message_thread_id on it too.
    if (typeof thread === 'number') return { thread_id: thread, name: msg.forum_topic_created.name }
    return undefined
  }
  if (typeof thread !== 'number') return undefined
  if (msg.forum_topic_edited?.name) return { thread_id: thread, name: msg.forum_topic_edited.name }
  const root = msg.reply_to_message
  if (root?.forum_topic_created?.name && root.message_id === thread) return { thread_id: thread, name: root.forum_topic_created.name }
  return undefined
}

type Entry = { name: string; at: string }

export function titleKey(chat_id: string | number, thread_id: number): string {
  return `${chat_id}:${thread_id}`
}

/** Every bot's titles file in `dir`, merged, the latest sighting winning. */
export function readTitles(dir: string): Map<string, Entry> {
  const out = new Map<string, Entry>()
  let files: string[] = []
  try { files = readdirSync(dir).filter(f => f.endsWith(TOPICS_SUFFIX)) } catch { return out }
  for (const f of files) {
    try {
      const d = JSON.parse(readFileSync(join(dir, f), 'utf8'))
      for (const [k, v] of Object.entries(d?.titles ?? {})) {
        const e = v as Partial<Entry>
        if (typeof e?.name !== 'string' || !e.name) continue
        const old = out.get(k)
        if (!old || String(e.at ?? '') > old.at) out.set(k, { name: e.name, at: String(e.at ?? '') })
      }
    } catch {}
  }
  return out
}

export class TopicTitles {
  private all: Map<string, Entry>
  private mine = new Map<string, Entry>()
  private adopted = false

  constructor(private opts: { dir: string; bot: () => string; stderr?: (s: string) => void; now?: () => Date }) {
    this.all = readTitles(opts.dir)
  }

  /**
   * This bot's own file is the base of what it writes, so a restart keeps
   * what it learned. Read on the first sighting, since the bridge does not
   * know its own username until polling starts.
   */
  private adoptOwn(bot: string): void {
    this.adopted = true
    try {
      const d = JSON.parse(readFileSync(join(this.opts.dir, `${bot}${TOPICS_SUFFIX}`), 'utf8'))
      for (const [k, v] of Object.entries(d?.titles ?? {})) {
        const e = v as Partial<Entry>
        if (typeof e?.name === 'string' && e.name) this.mine.set(k, { name: e.name, at: String(e.at ?? '') })
      }
    } catch {}
  }

  get(chat_id: string | number, thread_id: number): string | undefined {
    return this.all.get(titleKey(chat_id, thread_id))?.name
  }

  /** Is any topic of this chat known? Only a forum has topics, so a chat with one is a forum. */
  knowsChat(chat_id: string | number): boolean {
    const prefix = `${chat_id}:`
    for (const k of this.all.keys()) if (k.startsWith(prefix)) return true
    return false
  }

  /** Record a sighting. Writes this bot's file only when the name is new or changed. */
  learn(chat_id: string | number, thread_id: number, name: string): void {
    const k = titleKey(chat_id, thread_id)
    const at = (this.opts.now ?? (() => new Date()))().toISOString()
    const bot = this.opts.bot()
    if (bot && !this.adopted) this.adoptOwn(bot)
    const known = this.mine.get(k)
    this.all.set(k, { name, at })
    if (known?.name === name) return
    this.mine.set(k, { name, at })
    if (!bot) return
    try {
      mkdirSync(this.opts.dir, { recursive: true, mode: 0o700 })
      const file = join(this.opts.dir, `${bot}${TOPICS_SUFFIX}`)
      const tmp = `${file}.tmp.${process.pid}`
      writeFileSync(tmp, JSON.stringify({ titles: Object.fromEntries(this.mine) }, null, 1) + '\n', { mode: 0o600 })
      renameSync(tmp, file)
    } catch (e) {
      ;(this.opts.stderr ?? (s => { process.stderr.write(s) }))(`telegram channel: topic title write failed: ${e}\n`)
    }
  }

  /**
   * The topics a chat has a name for, read now: every bot's file on disk, with
   * this bridge's own sightings merged in, the newer name winning.
   */
  threads(chat_id: string | number): Array<{ thread_id: number; name: string }> {
    const fresh = readTitles(this.opts.dir)
    for (const [k, v] of this.all) {
      const o = fresh.get(k)
      if (!o || v.at > o.at) fresh.set(k, v)
    }
    const prefix = `${chat_id}:`
    const out: Array<{ thread_id: number; name: string }> = []
    for (const [k, v] of fresh) {
      if (!k.startsWith(prefix)) continue
      const thread_id = Number(k.slice(prefix.length))
      if (Number.isInteger(thread_id)) out.push({ thread_id, name: v.name })
    }
    return out
  }

  /** Learn from one inbound message, if it names its topic. */
  see(chat_id: string | number, msg: TopicMessage | undefined): void {
    const t = topicTitleFrom(msg)
    if (t) this.learn(chat_id, t.thread_id, t.name)
  }
}
