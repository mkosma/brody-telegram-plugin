/**
 * The bridge refuses a markdown link sent as plain text.
 *
 * Brief: agents/Grady/design/BRIEF-bridge-refuses-a-markdown-link-sent-as-plain-text-2026-11-30,
 * behind Monty's FLEET 40 msg 5175 and Taiichi's finding
 * msg-20261130T071704Z-grady-da4633.
 *
 * WHAT WAS SO. A reply or edit with no format (or format "text") goes to
 * Telegram with no parse_mode, so `[label](https://...)` arrives as literal
 * brackets and a URL. Measured on maxi from tail-fleet-posts since 11-23: 8
 * posts did that (Vera 5, Maya 3), each a link he could not tap.
 *
 * THE RULE. reply and edit_message refuse a text whose format is plain but
 * which holds a markdown link, `[label](http://...)`, `[label](https://...)`
 * or `[label](tg://...)`, outside a code span or block. Nothing is sent, and
 * the tool's error is PLAIN_TEXT_LINK_REFUSAL. A text in markdownv2 is not
 * checked here: Telegram rejects bad V2 itself, and that error already
 * reaches the agent.
 *
 * WHERE IT RUNS. server.ts calls refusePlainTextLink first in its reply and
 * edit_message cases, so the check sits in front of the send path and outside
 * outbound.ts. It therefore loads at each bot's restart, not at deploy.
 */

export const PLAIN_TEXT_LINK_REFUSAL =
  'This shows him literal brackets and a URL; send it with format markdownv2 (escape the label and the rest of the text).'

/** The tools whose text this rule reads. */
export const PLAIN_TEXT_LINK_TOOLS = new Set(['reply', 'edit_message'])

// [label](scheme://  with a label on one line. Only the opening of the target
// is matched: an unclosed paren still shows him the brackets.
const MARKDOWN_LINK = /\[[^\[\]\n]*\]\((?:https?|tg):\/\//i

// A closed fenced block, then a closed inline span. An unclosed backtick is
// not a span, so a link after one is still read.
const FENCED = /```[\s\S]*?```/g
const INLINE = /`[^`\n]*`/g

/** The text with every closed code block and span removed. */
export function outsideCode(text: string): string {
  return text.replace(FENCED, ' ').replace(INLINE, ' ')
}

/** True when the text holds a markdown link outside code. */
export function hasMarkdownLink(text: string): boolean {
  return MARKDOWN_LINK.test(outsideCode(text))
}

/** The refusal for one tool call, or undefined when it may go out. */
export function plainTextLinkProblem(tool: string, args: Record<string, unknown>): string | undefined {
  if (!PLAIN_TEXT_LINK_TOOLS.has(tool)) return undefined
  if (args.format === 'markdownv2') return undefined
  if (typeof args.text !== 'string') return undefined
  return hasMarkdownLink(args.text) ? PLAIN_TEXT_LINK_REFUSAL : undefined
}

/** The hook server.ts calls: throws the refusal, so the tool fails before anything is sent. */
export function refusePlainTextLink(tool: string, args: Record<string, unknown>): void {
  const problem = plainTextLinkProblem(tool, args)
  if (problem) throw new Error(problem)
}
