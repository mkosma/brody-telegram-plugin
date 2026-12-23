#!/usr/bin/env bun
/**
 * Builds work-home.replay.json, the real posts work-home.test.ts replays, from
 * the post logs. Run once, by hand, on a host that can read them:
 *
 *   bun work-home-fixture.ts <from ISO> <to ISO> <row.json> > work-home.replay.json
 *
 * <row.json> is one register row, as record-work-home writes it. KEEP IT OUT OF
 * THIS REPOSITORY, WHICH IS PUBLIC: its names and words are the real job's.
 *
 * IT HOLDS NO TEXT and not the row's words. For each post or edit a fleet bot
 * made that has one of the row's pairs: its id, time, topic, who posted it, and
 * the facts the check reads, computed here by the check's own functions: how
 * many signs of detail it carries and whether it links to the work. The times
 * are moved together so that the first is 2000-01-01T00:00Z.
 *
 * The post logs' reader keeps only the newest edit of a message, so an earlier
 * edit is not here.
 */
import { spawnOutput } from './invite-excuse.ts'
import { TAIL_FLEET_POSTS_BIN } from './peer-posts.ts'
import { isPost, type LogRecord } from './post-notes.ts'
import { botAgent } from './tag-relay.ts'
import { hasPair, linksToWork, signsOfDetail, type Work } from './work-home.ts'

const [from, to, file] = process.argv.slice(2)
const start = Date.parse(from ?? '')
const end = Date.parse(to ?? '')
if (!(start < end) || !file) { console.error('usage: work-home-fixture.ts <from ISO> <to ISO> <row.json>'); process.exit(2) }
const row = await Bun.file(file).json() as Work

const read = await spawnOutput([TAIL_FLEET_POSTS_BIN, '--json', '--since', new Date(start).toISOString()], 30_000, 1 << 28)
if (read.rc !== 0 || read.truncated) { console.error(`the post logs could not be read: ${read.stderr}`); process.exit(1) }
const events = read.stdout.split('\n').filter(Boolean).map(l => JSON.parse(l) as LogRecord)
  .filter(isPost)
  .filter(r => r.dir === 'out' && Date.parse(String(r.ts)) <= end && hasPair(String(r.text ?? ''), row.pairs))
const shift = Date.parse(String(events[0].ts)) - Date.parse('2000-01-01T00:00:00Z')
const out = events.map(r => ({
  id: r.message_id, at: new Date(Date.parse(String(r.ts)) - shift).toISOString(), thread: r.thread_id ?? null, by: botAgent(String(r.bot)),
  ...(r.edit === true ? { edit: true } : {}),
  signs: signsOfDetail(String(r.text ?? '')),
  ...(linksToWork(String(r.text ?? ''), String(r.chat_id), row) ? { link: true } : {}),
}))
console.log(`{\n"topic": ${JSON.stringify(row.topic)},\n"events": [\n${out.map(e => JSON.stringify(e)).join(',\n')}\n]\n}`)
