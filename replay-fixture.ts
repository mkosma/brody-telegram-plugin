#!/usr/bin/env bun
/**
 * Builds one-answer.replay.json, the real posts one-answer.test.ts replays,
 * from the post logs. Run once, by hand, on a host that can read them:
 *
 *   bun replay-fixture.ts <from ISO> <to ISO> > one-answer.replay.json
 *
 * IT HOLDS NO TEXT. For each post in a topic the owners record gives to an
 * agent: its id, time, topic, who posted it and what it replies to, and the
 * facts the check reads from the text, computed here by the check's own
 * functions: which agents it names, whether it calls everyone, and whether it
 * is short with a link to another topic, and which owned topics a post of his
 * names from another (`topics`), with the agents it then asks (`sends`). His taps and reactions carry the
 * message they are on. The day before <from> is read as context.
 *
 * THIS REPOSITORY IS PUBLIC, so it does not say when he was up or what he
 * was doing. Only what a replayed post turns on is kept: another agent's posts
 * in an owned topic, and, in the day before one, what names somebody or is on
 * one of those agents' messages. A post of his in another topic is kept when it
 * sends an agent to one of those topics. The times are moved together so that
 * the first is 2000-01-01T00:00Z: the check reads only how far apart they are.
 */
import { EVERYONE_RE } from './inbound-gate.ts'
import { spawnOutput } from './invite-excuse.ts'
import { TAIL_FLEET_POSTS_BIN } from './peer-posts.ts'
import { namesAgent, namesTopic } from './one-answer.ts'
import { pointsElsewhere, RECENT_MS, type LogRecord } from './post-notes.ts'
import { ownersPath, ownersReader, taggedAgents } from './responder.ts'
import { botAgent } from './tag-relay.ts'

const [from, to] = process.argv.slice(2)
const start = Date.parse(from ?? '')
const end = Date.parse(to ?? '')
if (!(start < end)) { console.error('usage: replay-fixture.ts <from ISO> <to ISO>'); process.exit(2) }

const owners = await ownersReader({ run: spawnOutput, ...ownersPath(), timeoutMs: 10_000 })()
if (!owners.ok) { console.error(owners.why); process.exit(1) }
const { chat_id } = owners.record
const read = await spawnOutput([TAIL_FLEET_POSTS_BIN, '--json', '--since', new Date(start - RECENT_MS).toISOString()], 30_000, 1 << 28)
if (read.rc !== 0 || read.truncated) { console.error(`the post logs could not be read: ${read.stderr}`); process.exit(1) }
const rows = read.stdout.split('\n').filter(Boolean).map(l => JSON.parse(l) as LogRecord)
  .filter(r => String(r.chat_id) === chat_id && Date.parse(String(r.ts)) <= end)

const ROSTER = ['Vera', 'Maya', 'Grady', 'Taiichi', 'Werner', 'Brody', 'Page']
const threadOf = new Map(rows.filter(r => typeof r.message_id === 'number').map(r => [r.message_id, r.thread_id]))
const botOf = new Map(rows.filter(r => r.dir === 'out').map(r => [r.message_id, botAgent(String(r.bot))]))
const owned = (thread: unknown) => typeof thread === 'number' && Object.hasOwn(owners.record.owners, String(thread))
const events = rows.flatMap(r => {
  const thread = r.type === 'reaction' ? threadOf.get(r.reaction_to) : r.thread_id
  const his = r.dir === 'in' && r.type !== 'tap' && r.type !== 'reaction' && r.from_is_bot !== true
  const topics = his ? Object.entries(owners.record.names ?? {}).filter(([t, n]) => t !== String(thread) && owned(Number(t)) && namesTopic(String(r.text ?? ''), n, owners.record.owners[t])).map(([t]) => Number(t)) : []
  if (!owned(thread) && topics.length === 0) return []
  if (r.type === 'tap') return [{ tap_on: r.tap_on, at: r.ts, thread }]
  if (r.type === 'reaction') return [{ reaction_to: r.reaction_to, action: r.action, at: r.ts, reacted_at: r.reacted_at, thread }]
  const by = r.dir === 'out' ? botAgent(String(r.bot)) : r.from_is_bot === true ? undefined : 'Monty'
  if (!by || typeof r.message_id !== 'number') return []
  const text = String(r.text ?? '')
  const entities = [...text.matchAll(/@[A-Za-z0-9_]+/g)].map(m => ({ type: 'mention', offset: m.index!, length: m[0].length }))
  const names = taggedAgents({ message: { text, entities }, roster: ROSTER, ownAgent: 'Grady', ownBot: 'MK_GradyBot' })
  const repliedTo = topics.length ? botOf.get(r.reply_to) : undefined
  const sends = topics.length ? ROSTER.filter(a => names.includes(a) || a === repliedTo || namesAgent(text, a)) : []
  return [{
    id: r.message_id, at: r.ts, thread: thread ?? 1, by,
    ...(r.reply_to != null ? { reply_to: r.reply_to } : {}),
    ...(r.edit === true ? { edit: true } : {}),
    ...(names.length ? { names } : {}),
    ...(topics.length ? { topics, sends } : {}),
    ...(by === 'Monty' && EVERYONE_RE.test(text) ? { everyone: true } : {}),
    ...(r.dir === 'out' && pointsElsewhere({ chat_id, thread_id: thread as number, text }) ? { short: true } : {}),
  }]
})
type Event = { id?: number; at: string; thread: number; by?: string; reply_to?: number; tap_on?: number; reaction_to?: number; names?: string[]; topics?: number[]; sends?: string[]; everyone?: boolean; edit?: boolean; reacted_at?: string }
const all = events as Event[]
const visits = all.filter(e => e.by && e.by !== 'Monty' && !e.edit && e.by !== owners.record.owners[String(e.thread)])
const visitIds = new Set(visits.map(e => e.id))
const replayed = visits.filter(e => Date.parse(e.at) >= start)
const dayBeforeOne = (at: string, thread: number) => replayed.some(p => p.thread === thread && Date.parse(at) <= Date.parse(p.at) && Date.parse(p.at) - Date.parse(at) <= RECENT_MS)
const kept = all.flatMap(e => {
  const { topics, sends, ...rest } = e
  const to = topics?.filter(t => dayBeforeOne(e.at, t)) ?? []
  return [to.length && (sends?.length || e.everyone) ? { ...rest, topics: to, sends } : rest]
}).filter(e => {
  if ('topics' in e) return true
  if (!dayBeforeOne(e.at, e.thread)) return false
  return visitIds.has(e.id) || !!e.names || !!e.everyone || [e.reply_to, e.tap_on, e.reaction_to].some(id => visitIds.has(id))
})
const replayedIds = new Set(replayed.map(e => e.id))
const shift = Date.parse(kept[0].at) - Date.parse('2000-01-01T00:00:00Z')
const moved = (iso: string) => new Date(Date.parse(iso) - shift).toISOString()
const out = kept.map(e => ({ ...e, at: moved(e.at), ...(e.reacted_at ? { reacted_at: moved(e.reacted_at) } : {}), ...(replayedIds.has(e.id) && !e.edit ? { replayed: true } : {}) }))
console.log(`{\n"owners": ${JSON.stringify(owners.record.owners)},\n"names": ${JSON.stringify(owners.record.names)},\n"open_to_all": ${JSON.stringify(owners.record.openToAll ?? [])},\n"events": [\n${out.map(e => JSON.stringify(e)).join(',\n')}\n]\n}`)
