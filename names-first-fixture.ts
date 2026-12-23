#!/usr/bin/env bun
/**
 * Builds names-first.replay.json, the real replies names-first.test.ts replays,
 * from the post logs. Run once, by hand, on a host that can read them:
 *
 *   bun names-first-fixture.ts <from ISO> <to ISO> > names-first.replay.json
 *
 * IT HOLDS NO TEXT AND NO TIME: this repository is public. For each reply an
 * agent sent, one row of six facts: its message id, its topic, who sent it,
 * whether it opens with a name (opensWithName), the minutes, rounded up, since
 * another agent last posted in that topic, or null for none in the 24 hours
 * before, and whether its own agent has posted there since. A reply in parts, or with files, is one row, by its first message.
 *
 * `gained` and `gained_in_own_topic` are what the rule makes of those rows. The
 * test recomputes both from the rows with the bridge's own function, so they
 * are the answer as it was when this was run, and a change to the rule shows.
 */
import { spawnOutput } from './invite-excuse.ts'
import { anotherAgentPosted, anotherAgentPostedLast, OWN_TOPIC_MS } from './names-first.ts'
import { opensWithName } from './outbound.ts'
import { TAIL_FLEET_POSTS_BIN } from './peer-posts.ts'
import { inTopic, isPost, RECENT_MS, type LogRecord } from './post-notes.ts'
import { ownersPath, ownersReader } from './responder.ts'
import { botAgent } from './tag-relay.ts'

const [from, to] = process.argv.slice(2)
const start = Date.parse(from ?? '')
const end = Date.parse(to ?? '')
if (!(start < end)) { console.error('usage: names-first-fixture.ts <from ISO> <to ISO>'); process.exit(2) }

const read = await ownersReader({ run: spawnOutput, ...ownersPath(), timeoutMs: 10_000 })()
if (!read.ok) { console.error(read.why); process.exit(1) }
const { chat_id, owners } = read.record
const logs = await spawnOutput([TAIL_FLEET_POSTS_BIN, '--json', '--since', new Date(start - RECENT_MS).toISOString()], 30_000, 1 << 28)
if (logs.rc !== 0 || logs.truncated) { console.error(`the post logs could not be read: ${logs.stderr}`); process.exit(1) }
const at = (r: LogRecord) => Date.parse(String(r.ts))
const posts = logs.stdout.split('\n').filter(Boolean).map(l => JSON.parse(l) as LogRecord)
  .filter(r => r.dir === 'out' && isPost(r) && r.edit !== true && r.by_bridge !== true && String(r.chat_id) === chat_id && at(r) <= end)

/** The lines of one reply are written together, within a few milliseconds. */
const SAME_REPLY_MS = 50
const firstOfReply = (r: LogRecord, i: number) => !posts.slice(0, i).some(p => p.bot === r.bot && p.thread_id === r.thread_id && at(r) - at(p) <= SAME_REPLY_MS)

const replies: Array<[number, string, string, 0 | 1, number | null, 0 | 1]> = []
const gained: Record<string, number> = {}
const own: number[] = []
posts.forEach((r, i) => {
  const by = botAgent(String(r.bot))
  if (at(r) < start || !by || !firstOfReply(r, i)) return
  const thread_id = (r.thread_id ?? undefined) as number | undefined
  const topic = thread_id === undefined ? 'general' : String(thread_id)
  const post = { chat_id, thread_id, text: String(r.text ?? '') }
  const opens = opensWithName(post.text, by)
  const others = posts.slice(0, i).filter(p => inTopic(p, chat_id, thread_id) && anotherAgentPosted([p], post, String(r.bot), RECENT_MS, at(r)))
  const gap = others.length > 0 ? Math.ceil((at(r) - at(others.at(-1)!)) / 60_000) : null
  const since = gap !== null && !anotherAgentPostedLast(posts.slice(0, i), post, String(r.bot), RECENT_MS, at(r))
  replies.push([r.message_id as number, topic, by, opens ? 1 : 0, gap, since ? 1 : 0])
  const mine = owners[topic] === by
  const several = owners[topic] !== undefined && !mine ? true : gap !== null && gap * 60_000 <= (mine ? OWN_TOPIC_MS : RECENT_MS) && !(mine && since)
  if (opens || !several) return
  gained[topic] = (gained[topic] ?? 0) + 1
  if (mine) own.push(r.message_id as number)
})
console.log(`{\n"owners": ${JSON.stringify(owners)},\n"gained": ${JSON.stringify(gained)},\n"gained_in_own_topic": ${JSON.stringify(own)},\n"replies": [\n${replies.map(r => JSON.stringify(r)).join(',\n')}\n]\n}`)
