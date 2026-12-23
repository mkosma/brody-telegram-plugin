#!/usr/bin/env bun
/**
 * The gate's own test for a pointer, for a caller that is not a bridge.
 *
 * Brief: agents/Grady/design/BRIEF-names-first-and-pages-notes-2026-12-22, part 2.
 *
 * `tail-fleet-posts --page-notes` (monty-ops) lists the posts that rule 2 of
 * one-answer.ts passes. It is Python in another repository, so it runs this
 * rather than hold a second copy of the rule that could drift from the first.
 *
 * In: one post a line, JSON: {"chat_id": "...", "thread_id": 40 | null, "text": "...", "files": 0}.
 * Out: one line for each, in order: {"pointer": true, "targets": [{"chat", "thread", "message"}]}.
 * A line that is no post stops it with exit 1, so a caller never pairs the
 * answers with the wrong posts.
 */
import type { NotePost } from './outbound.ts'
import { isPointer, targetsElsewhere } from './post-notes.ts'

for (const line of (await Bun.stdin.text()).split('\n').filter(Boolean)) {
  const p = JSON.parse(line) as { chat_id?: unknown; thread_id?: number | null; text?: unknown; files?: number }
  if (typeof p.chat_id !== 'string' || typeof p.text !== 'string') { console.error('points-elsewhere: a line has no chat_id or no text'); process.exit(1) }
  const post: NotePost = { chat_id: p.chat_id, thread_id: p.thread_id ?? undefined, text: p.text, files: p.files }
  console.log(JSON.stringify({ pointer: isPointer(post), targets: targetsElsewhere(post) }))
}
