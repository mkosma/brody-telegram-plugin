# Telegram (brody fork)

Connect a Telegram bot to your Claude Code with an MCP server.

The MCP server logs into Telegram as a bot and provides tools to Claude to reply, react, or edit messages. When you message the bot, the server forwards the message to your Claude Code session.

> This is a fork of the official `claude-plugins-official` Telegram plugin. It adds forum-topic support (`create_forum_topic` + `message_thread_id`), inline keyboard buttons, expanded `callback_query` surfacing, an `open:` callback handler that opens vault notes, and a `download_attachment` tool. See the fork rationale and load-mechanism decision in `monty-ops/telegram/telegram-plugin-fork-plan.md`. The exact plugin/channel name used to launch depends on how this fork is installed (see step 4).

## Prerequisites

- [Bun](https://bun.sh) — the MCP server runs on Bun. Install with `curl -fsSL https://bun.sh/install | bash`.

## Quick Setup
> Default pairing flow for a single-user DM bot. See [ACCESS.md](./ACCESS.md) for groups and multi-user setups.

**1. Create a bot with BotFather.**

Open a chat with [@BotFather](https://t.me/BotFather) on Telegram and send `/newbot`. BotFather asks for two things:

- **Name** — the display name shown in chat headers (anything, can contain spaces)
- **Username** — a unique handle ending in `bot` (e.g. `my_assistant_bot`). This becomes your bot's link: `t.me/my_assistant_bot`.

BotFather replies with a token that looks like `123456789:AAHfiqksKZ8...` — that's the whole token, copy it including the leading number and colon.

**2. Install the plugin.**

These are Claude Code commands - run `claude` to start a session first.

Install the upstream plugin (the fork shadows it locally; the marketplace copy is left untouched):
```
/plugin install telegram@claude-plugins-official
/reload-plugins
```

To run this fork instead of the marketplace copy, point Claude Code at this directory rather than re-installing. The two supported mechanisms (a `~/.claude/settings.json` plugin-path override, or a launch-command override) are described in `monty-ops/telegram/telegram-plugin-fork-plan.md`. Keep the bot token out of this repo: it lives in `~/.claude/channels/telegram/.env`.

**3. Give the server the token.**

```
/telegram:configure 123456789:AAHfiqksKZ8...
```

Writes `TELEGRAM_BOT_TOKEN=...` to `~/.claude/channels/telegram/.env`. You can also write that file by hand, or set the variable in your shell environment — shell takes precedence.

> To run multiple bots on one machine (different tokens, separate allowlists), point `TELEGRAM_STATE_DIR` at a different directory per instance.

**4. Relaunch with the channel flag.**

The server won't connect without this. A plain `claude` session gets the bot's outbound tools but NOT the inbound notification-to-turn listener: messages are silently dropped. You must relaunch with `--channels`. Exit your session and start a new one:

```sh
claude --channels plugin:telegram@claude-plugins-official
```

That command loads the marketplace copy. To launch this fork, substitute the plugin/channel name the fork is installed under per step 2 (for the dev `.mcp.json` path the form is `--dangerously-load-development-channels server:telegram`, which the auto-mode classifier blocks without explicit authorization). The fleet's working launcher uses `claude --channels plugin:telegram@claude-plugins-official` in tmux (see `monty-ops/sre/watchdog.sh`).

**5. Pair.**

With Claude Code running from the previous step, DM your bot on Telegram — it replies with a 6-character pairing code. If the bot doesn't respond, make sure your session is running with `--channels`. In a terminal:

```
edit-telegram-access <Agent> pair <code>
```

Your next DM reaches the assistant.

> Unlike Discord, there's no server invite step — Telegram bots accept DMs immediately. Pairing handles the user-ID lookup so you never touch numeric IDs.

**6. Lock it down.**

Pairing is for capturing IDs. Once you're in, switch to `allowlist` so strangers don't get pairing-code replies. Set `dmPolicy` to `allowlist` in the bot's `access.json` (`edit-telegram-access` has no policy verb yet).

## Access control

See **[ACCESS.md](./ACCESS.md)** for DM policies, groups, mention detection, delivery config, skill commands, and the `access.json` schema.

Quick reference: IDs are **numeric user IDs** (get yours from [@userinfobot](https://t.me/userinfobot)). Default policy is `pairing`. `ackReaction` only accepts Telegram's fixed emoji whitelist.

## Tools exposed to the assistant

| Tool | Purpose |
| --- | --- |
| `reply` | Send to a chat. Takes `chat_id` + `text`, optionally `reply_to` (message ID) for native threading and `files` (absolute paths) for attachments. Images (`.jpg`/`.png`/`.gif`/`.webp`) send as photos with inline preview; other types send as documents. Max 50MB each. Auto-chunks text; files send as separate messages after the text. Returns the sent message ID(s). |
| `react` | Add an emoji reaction to a message by ID. **Only Telegram's fixed whitelist** is accepted (👍 👎 ❤ 🔥 👀 etc). |
| `edit_message` | Edit a message the bot previously sent. Useful for "working…" to result progress updates. Only works on the bot's own messages. The message keeps the buttons it has, a tapped one still marked; pass `reply_markup` to replace them, or an empty `inline_keyboard` to remove them. |
| `download_attachment` | (fork addition) Fetch a file by `file_id` from an inbound message and return its local path so the assistant can `Read` it. |
| `create_forum_topic` | (fork addition) Create a forum topic in a supergroup (Bot API 9.4) and return its `message_thread_id`, so replies can be threaded into topics. |
| `pin_message` | (fork addition) Pin the bot's own one-line question in its chat or topic. Refused for any other message, and for a second pin in the same topic. In a group it needs the admin right `can_pin_messages` and says so when it is missing. The bridge unpins it when the allowlisted user replies to it, taps one of its buttons or puts a 👍 on it; after 24 hours unanswered it is filed with `interrupt add --tier blocker`. `list: true` pins the day's list in the Today topic instead, for that topic's owner only (Page's `topics.json`): it replaces the last list, no answer releases it, and it is never filed. |
| `unpin_message` | (fork addition) Unpin a message this bot pinned. |
| `list_pins` | (fork addition) List the pins this bot holds, from `pins.json` in its state dir. |

Replies can also carry inline keyboard buttons (`reply_markup` with an `inline_keyboard` array); button taps arrive as `callback_query` events. The fork handles `open:<vault>:<path>` callbacks to open vault notes.

A button may carry `copy_text: {"text": "..."}` in place of `callback_data` (Bot API 7.11): a tap copies the text and sends no callback. The text is one line of at most 256 characters, or the reply is refused.

After a tap the bridge edits the message's keyboard: the chosen button becomes "✓ label" and the others are removed. A button that opens or shows something (`omf:`, `open:`, an alert's Show fix) is marked and the others stay. A `reply` that passes `rows_are_separate_questions: true` makes each keyboard row its own question: a tap freezes only its row and the other rows keep working. The bridge marks that keyboard's callback_data with the reserved prefix `sq|` at send and strips it at tap, so the agent receives the data it sent; a callback_data the prefix would push past 64 bytes, or one that already starts with `sq|`, refuses the reply. `pin-right-check.ts <Agent>` reports whether that agent's bot holds `can_pin_messages` in each of its groups.

An edit keeps the buttons. Telegram removes the keyboard of a message edited without one, so `edit_message` sends back the keyboard the message has now: the one in the newest line of this bot's post log for that message, which is the frozen one after a tap (`keyboard-now.ts`). When the log cannot say (no line for the message, a line that does not parse, or a copy button sent before the last restart, whose text the log never holds), the edit sends none, as it did before, and its result adds `its buttons, if it had any, were removed: <why>`. The bridge's own changes to one message run one at a time, so a tap that lands while an edit is being sent is frozen after the edit and not undone by it. A program outside the bridge that changes a keyboard with the bot's token and writes no post-log line leaves the log stale.

**An answer that lands mid-task arrives again** (`mid-task-redelivery.ts`, off by default). Monty's tap on this bot's button, or his typed reply to a post of this bot's that asked him something, is handed to the session once more when it next goes idle, if the client had put it into the middle of a turn and the agent has not answered it since. The copy carries `second_copy`, `first_came`, and `answers_message_id`. It is on only while `mid-task-redelivery.json` in the bot's state dir says `{"enabled": true}`, read each time. `mid-task-redelivery.log` there has one line for each such answer, switched on or off. The bridge learns what landed mid-turn from `hooks/turn-state.sh`, wired in the agent's settings file as `turn-state.sh busy` on `UserPromptSubmit`, `turn-state.sh idle` on `Stop`, `StopFailure`, and `Interrupt`, and `turn-state.sh end` on `SessionEnd`; without the hook it hands nothing over and logs that it cannot tell.

**One answer in another agent's topic** (`one-answer.ts`). Before a `reply` is sent into a topic that the owners record (`agents/topics/owners.json` in the agents repo) gives to another agent, the bridge checks it, and it can hold it: nothing is sent, and the tool returns an error that names the owner, the agent's own topic and the welcome. A topic with no owner on record is open to everyone. The reply goes through when any one of these holds:

1. the topic has no owner, this agent owns it, or its row in the owners record has `"open_to_all": true` (the check then treats it as having no owner; the responder still reads its owner);
2. it is at most two lines with a link to another topic (`https://t.me/c/<chat>/<topic>/<message>`), and carries no file;
3. since this agent's last full post there, and within 24 hours, Monty tagged it, named it, called `@everyone`, replied to one of its messages, tapped a button on one, or reacted to one; or, in any topic of the group, asked it in a post that names this topic (below);
4. since that post, and within 24 hours, the owner's agent named it there;
5. the owner has welcomed it there: `welcome-agent-to-topic` in monty-ops, for at most 168 hours;
6. it is Werner, a breakdown watch is open on that topic, and the watch's newest signal is under 24 hours old (`breakdown-watch.json` beside the post logs, written only by `bring-werner-to-a-breakdown` in monty-ops). Any number of posts go through, and none of them spends an ask.

A post in another topic names this one by its full name, when that is more than one word ("Maya R&D"), or by its name, or what is left of it after its owner's ("R&D"), followed by `channel`, `topic` or `chat` ("Vera's channel"), in any case. A one-word name alone never does. Such a post asks the agent by a tag, a reply, `@everyone`, or its name in its own case or all capitals; the name counts there even beside another capitalized word.

A full post is one rule 2 would not have passed, in however many parts; an edit is none, and neither is a line the bridge wrote itself (`by_bridge` in the post log) or a post rule 6 let through (`in_breakdown`). There is no override, and sending a held reply again is held again. The post that rule 3 or 4 lets through carries one line, that it is the one post and where the next goes. When the check cannot tell (a record or the post logs unreadable, cut, or not read within two seconds, or anything throwing), the reply goes out and one line goes to stderr. A reply into another agent's topic waits for one read of both hosts' post logs; for one into a topic with no owner this check reads none. `tail-fleet-posts --holds` lists what was held, on both hosts.

**Work has one home** (`work-home.ts`). After that check, and before an `edit_message`, the bridge reads the register of open work (`agents/topics/work-homes.json` in the agents repo, one row per piece of work, written only by `record-work-home` in monty-ops). A post is held when, for one open row, it is outside the work's own topic, has both words of one of the row's pairs, has no link to the topic or the home message, and carries at least four signs of detail: each numbered or bulleted line, each dollar amount, and each "missing", "still needs", "statements" or "balance" is one. The error names the work, its owner and the home link, or says who writes the home message first.

It is held once. The agent's next post in that topic about that work, within 30 minutes, goes through whatever its text. An edit of a home message is never held. With no open row the check does nothing, and when it cannot tell (the register unreadable or slow, or anything throwing) the post goes out with one line on stderr. The two checks share one two-second bound. Only the agent's own `reply` and `edit_message` are checked, so a P0 alert, which `notify-monty.sh` sends straight to Telegram, never is. `tail-fleet-posts --holds` says which check held a post and whether the agent then sent it again.

**A post that asks him says what happens without an answer** (`question-line.ts`). Before those checks, a `reply` in the FLEET group that has a callback button other than an Open button (`omf:`, `open:`), or a question mark in the agent's own words (not in a link's address, code, or quoted text), needs `without_answer`: `nothing_waits` alone, or `doing`, or `stopped`, or `doing` and `stopped` together. A post that tags another agent and has no button is not asked. Without it, or with one that is not one of these, nothing is sent and the error gives the three choices. `doing` and `stopped` add their line at the end of the post, which `pin_message` leaves out when it reads the question; `nothing_waits` is only logged. `stopped` also opens a wait on Monty in `promise-store`, or updates the open one on the ask the post replies to, and the result names the row. A row the store did not take is kept in `waits-to-record.json` in the state folder and tried again for a day, then sent to the agent's queue once. Each post that carries `without_answer` is one line of type `ask` in the post log. Where the check cannot tell, the post goes out. `guard-no-paths-to-monty` and `guard-no-utc-to-monty` in monty-ops read the three strings he is shown: `doing`, and `act` and `also_waiting` of each `stopped`.

**The agent's name first** (`names-first.ts`). Where more than one agent talks, the bridge puts `<Name>: ` at the head of a `reply`: in a topic the owners record gives to another agent; in a topic with no owner where another agent's bot posted in the last 24 hours; and in the agent's own topic when the last agent's bot to post there, within the last hour, was another's, so its next post goes without the name. An edit, and a line a bridge wrote itself, are not such a post. A reply that already opens with a name keeps its own: `Grady:`, `Grady here`, `*Grady:*` and `Sextus:` do, and "Page three is done" does not.

The name goes in before the text is split and its references linked, so a reply in parts has it on the first part only, and the post log, the tag relay and the pin record hold it. A MarkdownV2 reply that fills one message to the limit goes out without it, because cutting it could cut its markup. An `edit_message` keeps the name of a message that opens with this agent's, by the post log, and never adds one. The bridge finds out beside the two checks above, within the same two seconds; for a topic with no owner and for the agent's own, that is one read of both hosts' post logs before the send. When it cannot tell, the reply goes out without the name and one line goes to stderr. Only the agent's own `reply` and `edit_message` are named: what the bridge or a script sends never is.

`points-elsewhere.ts` answers rule 2 above for a caller outside the bridge: `tail-fleet-posts --page-notes` in monty-ops asks it.


The result of `reply` tells the agent where it posted (`post-notes.ts`). `sent (id: N)` stays the first line, exactly as it was, and each note is a line after it. A note is text in the tool's result and nothing else: no note refuses, changes, delays or adds to a post, the notes are asked for after the whole reply has gone out, the result waits on them for two seconds at most, and any failure in them leaves the plain result. There are none on a private chat.

- In a topic where this bot hears only tagged posts, the note says his typed answer will reach the agent only as a reply to that message or with its name in it. Presence is this bot's own access, decided by the function its gate uses. The line on an agent's one post in another agent's topic stands in its place.
- On a reply into another agent's topic that went out because the check could not tell, the note names the owner.

Inbound messages trigger a typing indicator automatically - Telegram shows
"botname is typing…" while the assistant works on a response.

## What a deploy changes without a restart

The server does not import `outbound.ts` at launch. It loads it through `outbound-loader.ts`, which compares the file's mtime and size before each tool call and imports the file again when either changed. When nothing changed the cost is that one stat.

**Live at the next tool call after the file changes on that host, with no restart:** everything in `outbound.ts`.

- The private-chat gate: the refusal, its wording and the table of named exemptions.
- Reference links: which references become links, the short repo names, and where nothing is linked.
- The send path of `reply`, `react` and `edit_message`: the format, the chunks, the copy-button check, the agent's name at the head, the refusal of a post a check held, and what goes to the post log and the tag relay. The checks themselves, and whether a reply gets the name, are in `question-line.ts`, `one-answer.ts`, `work-home.ts`, and `names-first.ts` and need a restart.

`pin_message`, `unpin_message` and the forum-topic tools are not in that file, and the gate they call is, so a change to the gate is live for them too.

**A bad deploy cannot silence a bot.** A version that does not import, or lacks a function the server calls (`OUTBOUND_EXPORTS`), is not taken. The bridge keeps sending with the last version that loaded and raises one `fleet-andon --severity P2 --owner Grady --key bridge-reload:<host>`, once and not once per call. The first good version to load resolves it. A bridge launched on a file that does not load still listens; its posting tools fail with the reason until a good file lands.

**Still needs a restart, by construction:**

- A new or renamed tool, or a changed tool description or schema (the tool list is in `server.ts`).
- The MCP instructions text.
- The inbound loop: the poll, the gates, the handlers, the commands, the taps and the reactions.
- A call site in `server.ts` that takes a new exemption. The row in the table is live; the call that names it is not.
- Every file other than `outbound.ts`, including the ones it imports (`post-log.ts`, `tag-relay.ts`) and the loader itself.
- The channel flag and every context file (`CLAUDE.md`, `FLEET.md`, the charters), which a session reads at launch.

Between tool calls a session keeps the version it last loaded: the bridge's own posts (a tap answer, a pairing reply) are checked by that version, and take the new one after the session's next tool call.

## At the usage limit

When the assistant's session is refused by the shared Claude usage limit after a post of Monty's that it owes the answer to, the bridge answers for it, once per topic until the reset, and writes the post to the agent's own queue with `dispatch send`. See `limit-answer.ts`.

## Photos

Inbound photos are downloaded to `~/.claude/channels/telegram/inbox/` and the
local path is included in the `<channel>` notification so the assistant can
`Read` it. Telegram compresses photos — if you need the original file, send it
as a document instead (long-press → Send as File).

## Voice messages

Monty's voice message reaches the assistant as words: `(voice message, transcribed) ...`, with the file id as before. The bridge downloads it, converts it with `ffmpeg` and transcribes it on this machine with whisper.cpp's `whisper-cli`; nothing leaves the machine. His words are read by the gate as typed text is, so a name he says counts as a name he types. If it can't be transcribed, the message arrives as `(voice message) not transcribed: <reason>`.

It needs `ffmpeg`, `whisper-cli` (both Homebrew) and the `ggml-base.en.bin` model, once per host: run `./fetch-whisper-model`, which puts it in `~/.local/share/whisper/` and checks its published SHA-256. `WHISPER_MODEL` names another file. See `voice-words.ts`.

## No history or search

Telegram's Bot API exposes **neither** message history nor search. The bot
only sees messages as they arrive - no `fetch_messages` tool exists. If the
assistant needs earlier context, it will ask you to paste or summarize.

Photos are still downloaded eagerly on arrival (there is no way to fetch a
historical message later). The fork's `download_attachment` tool fetches
non-photo attachments by `file_id` from the inbound message as it arrives.
