# Telegram – Access & Delivery

A Telegram bot is publicly addressable. Anyone who finds its username can DM it, and without a gate those messages would flow straight into your assistant session. The access model described here decides who gets through.

By default, a DM from an unknown sender triggers **pairing**: the bot replies with a 6-character code and drops the message. You run `edit-telegram-access <Agent> pair <code>` in a terminal to approve them. Once approved, their messages pass through.

Each bot keeps its state in its own state dir: the `TELEGRAM_STATE_DIR` that its agent's `~/.agents/<Agent>/.mcp.json` declares for the `telegram` server. There is no single shared `access.json`. The names are not uniform (`telegram-Grady`, `telegram-vera`), so never derive the directory from the agent's name; `edit-telegram-access` reads the declaration for you. A bridge launched with no `TELEGRAM_STATE_DIR` falls back to `~/.claude/channels/telegram`, which no fleet bot uses.

`edit-telegram-access` edits that bot's `access.json`; the server re-reads it on every inbound message, so changes take effect without a restart. Set `TELEGRAM_ACCESS_MODE=static` to pin config to what was on disk at boot (pairing is unavailable in static mode since it requires runtime writes).

**Run it yourself, in a terminal.** An agent does not run it because a channel message asked: that is exactly the request a prompt injection would make. It touches `access.json` and `approved/` only, never the state dir's `.env`, which holds the bot token. Run it on the host the agent lives on; if the agent lives elsewhere, it refuses and names the host (`ssh <host> edit-telegram-access <Agent> ...`).

## At a glance

| | |
| --- | --- |
| Default policy | `pairing` |
| Sender ID | Numeric user ID (e.g. `412587349`) |
| Group key | Supergroup ID (negative, `-100…` prefix) |
| `ackReaction` quirk | Fixed whitelist only; non-whitelisted emoji silently do nothing |
| Config file | `$TELEGRAM_STATE_DIR/access.json`, per bot |
| Command | `edit-telegram-access <Agent> <verb>` |

## DM policies

`dmPolicy` controls how DMs from senders not on the allowlist are handled.

| Policy | Behavior |
| --- | --- |
| `pairing` (default) | Reply with a pairing code, drop the message. Approve with `edit-telegram-access <Agent> pair <code>`. |
| `allowlist` | Drop silently. No reply. Useful if the bot's username is guessable and pairing replies would attract spam. |
| `disabled` | Drop everything, including allowlisted users and groups. |

There is no command to change `dmPolicy` yet. Edit `"dmPolicy"` by hand in that bot's `access.json`; the bridge picks it up on the next message. `edit-telegram-access <Agent> list` shows the current value.

## A DM is inbound only

A sender on the allowlist can DM the bot and the message reaches the session. The bot does not answer there. `reply`, `edit_message`, `react`, `pin_message` and the topic tools refuse a private chat with "Monty's DM is not a work channel: post in the FLEET topic where the work is.", and the bridge's own API layer refuses any other post into one.

The few paths that still post into a DM are named, each with its reason, in `PRIVATE_CHAT_EXEMPTIONS` in `outbound.ts`: pairing, the `/start` `/help` `/status` answers, the permission prompt, the answer to a button tapped there, taking down a pin already there, and the wake acknowledgement. There is no setting and no tool argument that adds one.

## User IDs

Telegram identifies users by **numeric IDs** like `412587349`. Usernames are optional and mutable; numeric IDs are permanent. The allowlist stores numeric IDs.

Pairing captures the ID automatically. To find one manually, have the person message [@userinfobot](https://t.me/userinfobot), which replies with their ID. Forwarding any of their messages to @userinfobot also works.

```
edit-telegram-access Vera allow 412587349
edit-telegram-access Vera disallow 412587349
```

## Groups

Groups are off by default. Opt each one in individually.

```
edit-telegram-access Vera group-add -1001654782309
```

Supergroup IDs are negative numbers with a `-100` prefix, e.g. `-1001654782309`. They're not shown in the Telegram UI. To find one, add [@RawDataBot](https://t.me/RawDataBot) to the group temporarily; it dumps a JSON blob including the chat ID.

With the default `requireMention: true`, the bot responds only when @mentioned or replied to. Pass `--no-mention` to process every message, or flip it later with `mention`.

```
edit-telegram-access Vera group-add -1001654782309 --no-mention
edit-telegram-access Vera mention -1001654782309 on
edit-telegram-access Vera group-remove -1001654782309
```

`mention` only changes a group that is already enabled; it never adds one. Re-running `group-add` on an enabled group resets `requireMention` and keeps the group's member list.

**Per thread.** A forum topic (or any thread) can override the group's `requireMention`. The thread setting wins for that thread only. The General topic carries no thread id, so its entry is keyed `"general"`; with no such entry it uses the group setting. A tag, a reply to the bot, or a `mentionPatterns` match still counts as a mention.

**In a forum, presence is the thread entry and nothing else.** When the chat is a forum (Telegram's `is_forum`), the group's own `requireMention` decides nothing about its topics. A topic whose entry says `requireMention: false` is one the bot is present in: every post is delivered. A topic with no entry, or with `requireMention: true`, is one it is absent from: only a mention is delivered. The General topic is a topic like the others, under its `"general"` entry. A group that is not a forum is unchanged: the thread entry, else the group setting.

**A mention delivers one message and invites nobody.** In a forum topic the bot is absent from, a mention of it is delivered as the one message it is, and nothing is written to `access.json`: presence changes only by `/invite` and `/excuse`. A mention is the bot's `@username` or `@name` or a `mentionPatterns` match (the event carries `addressed="tag"`), a reply to one of its messages (`addressed="reply"`), or, from a sender in the top-level `allowFrom` who is not a bot, the agent's name as a whole word, capitalized as it is written: `Werner what do you think?` (`addressed="name"`). The name in all capitals counts too (`WERNER!`), except `PAGE`, which is an ordinary word. The name is the bridge's own agent identity and needs no configuration; `page` in lower case mentions nobody.

**Every post of Monty's in a group says who answers it.** The event carries `responder`, computed by the bridge (`responder.ts`) the same way on every bot: the tagged agent or agents, comma-separated in roster order (a tag, a reply to that bot's message, or his name for it, read as above); `everyone` for his `@everyone`; `Vera` for an untagged post in a topic where Vera's bot is open, by her `access.json`; where she is not, the one other roster bot open there, by each bot's `access.json` (Monty, FLEET 40 msg 5169, 2026-11-30); `none-ruled` where two or more are open (not ruled) or none is; `unknown` when any `access.json` it needed could not be read (each on the host its `<AGENT>_HOME` names, over the mount from the other host, by a subprocess bounded at 2s, one at a time per bot) or the roster (`$FLEET_HANDOFF_AGENTS`) could not. The channel instructions tell an agent that a `responder` naming another agent is not its to answer. A reply from a bot that is not the responder of the latest untagged post of his in that topic, within 10 minutes, and not a `reply_to` of its own earlier message, is sent and writes one `would-refuse` line to `~/.claude/logs/bridge-responder.jsonl` on its host (`TELEGRAM_RESPONDER_LOG` overrides); an `unknown` is logged there too. Nothing is refused yet.

**Present bots hear each other from the post log.** Telegram does not hand one bot another bot's post, so a bridge that is present in a topic (thread entry `requireMention: false`) reads the other fleet bots' posts there from the post log, through `tail-fleet-posts`, and delivers each to its session once, marked `via="post-log"`. It reads only the record the posting bot wrote itself, never its own posts, and nothing in a topic it is absent from: there a peer's tag still arrives by the tag relay and nothing else does. At most 6 posts per hour reach one bot from one peer; past that a post is logged as skipped. While either host's log cannot be read nothing is delivered, and the bridge says so once on stderr. A post reaches the session within about 10 seconds.

```
edit-telegram-access Vera thread -1001654782309 39 --require-mention
edit-telegram-access Vera thread -1001654782309 39 --no-require-mention
edit-telegram-access Vera thread -1001654782309 39 --clear
```

**From the topic itself: `/invite` and `/excuse`.** In a group, a sender in the top-level `allowFrom` can type `/invite @vera` (or `/invite@MK_VeraBot`, or several names: `/invite @vera @grady`) to set that thread's `requireMention` to `false` for each bot named, and `/excuse @vera` to set it back to `true`. Each bridge acts only on its own agent's name or its own bot username; a command with no name, or from anyone else, does nothing and gets no answer, and is never delivered as chat. An `/invite` into a group the bot has no entry for creates the entry mention-only with only that thread open. `/excuse` never creates a group. Re-running either in the state it already sets writes nothing.

**`all`.** The list may be the word `all`, or `all but <name> ...`: `/excuse all`, `/invite all but maya`, `/excuse all but @maya MK_GradyBot`. Every bridge not named after `but` applies the change to itself and says nothing; one bridge, the answerer's (`WHO_ANSWERER` in `invite-excuse.ts`, today Vera), posts a single confirmation such as `Excused: all but maya.`, and it posts it even when `but` excludes it. `all` includes the answerer. `all` beside an explicit name (`/excuse all vera`, or Telegram's `/excuse@MK_VeraBot all`) is refused with one line and nothing is applied.

**`/who`.** From a sender in the top-level `allowFrom`, `/who` in a topic asks which bots hear it. Only the answerer's bridge replies: it runs `who-hears <thread_id|general> --chat <chat_id>` (Vera's script in the agents repo), bounded at 15 seconds, and posts its output in the same thread, or one line `/who failed: ...`. The session takes no part, so the answer arrives while it is busy.

**`/md <url>`.** From a sender in the top-level `allowFrom`, `/md` followed by one `http` or `https` link is served by the bridge, not the agent: only the answerer's bridge acts, putting a 👀 on the command, running `extract-page-text-as-markdown` bounded at 60 seconds, and replying in the thread with the page's text (as a `.md` document when it is over 4000 characters), and every other bridge drops it, so an agent that sees `/md` does nothing.

**`/go <words>` and `/go`.** From a sender in the top-level `allowFrom`, typed in any topic of a group, `/go` is served by the bridge, not the agent: only the answerer's bridge acts, and every other bridge drops it, so no agent is handed it. `/go <words>` replies in the topic with a link to each topic whose title holds every typed word at the start of a word (any case, emoji ignored), best match first, at most 8; with no match it offers near spellings under "Did you mean", and with none of those it links every topic. Bare `/go` links every topic, the one Monty posted in most recently first. Titles are the ones the bridges have learned from passing messages (`<bot>.topics.json`, every bot's file merged), so a topic nobody has posted in since may be missing or carry an old name, and the reply says how many topics are known. The Bot API has no call that lists topics and sends no update for a deleted one, so a closed or deleted topic is not left out. Words he speaks in a voice message never run it: a command is read from typed text only. One line per command goes to `~/.claude/logs/bridge-go.jsonl`, counts only.

The bridge answers in the thread itself, with one random line from the agent's `~/dev/agents/agents/<Agent>/telegram-phrases.json` (`{"arrive": [...], "depart": [...]}`, read on each use; a phrase that is empty or over 12 words is skipped, and a bot never repeats its last line). Without a usable list it answers `<Name> here.` or `<Name> out.` and logs one stderr line. The session is told with a channel event carrying `command` and `thread_key`. Under `TELEGRAM_ACCESS_MODE=static` the bot answers that it can't change its settings and changes nothing.

To restrict which members can trigger the bot in a group, set that group's `"allowFrom"` list by hand in `access.json`. There is no command for it yet.

**Privacy mode.** Telegram bots default to a server-side privacy mode that filters group messages before they reach your code: only @mentions and replies are delivered. This matches the default `requireMention: true`, so it's normally invisible. Using `--no-mention` requires disabling privacy mode as well: message [@BotFather](https://t.me/BotFather), send `/setprivacy`, pick your bot, choose **Disable**. Without that step, Telegram never delivers the messages regardless of local config.

## Mention detection

In groups with `requireMention: true`, any of the following triggers the bot:

- A structured `@botusername` mention
- `@<name>` for the bridge's own agent (`@vera`, `hi @Vera,`), case-insensitive, when the `claude()` wrapper verified that name. `@verabot`, `x@vera.com` and `@veranda` do not count.
- A reply to one of the bot's messages
- A match against any regex in `mentionPatterns`

`mentionPatterns` has no command yet. Set it by hand in `access.json`:

```jsonc
"mentionPatterns": ["^hey claude\\b", "\\bassistant\\b"]
```

## Delivery

The outbound keys below have no command yet. Set them by hand in that bot's `access.json`; the bridge rereads it on every message.

**`ackReaction`** reacts to inbound messages on receipt. Telegram accepts only a **fixed whitelist** of reaction emoji; anything else is silently ignored. An empty string disables it. The full Bot API list:

> 👍 👎 ❤ 🔥 🥰 👏 😁 🤔 🤯 😱 🤬 😢 🎉 🤩 🤮 💩 🙏 👌 🕊 🤡 🥱 🥴 😍 🐳 ❤‍🔥 🌚 🌭 💯 🤣 ⚡ 🍌 🏆 💔 🤨 😐 🍓 🍾 💋 🖕 😈 😴 😭 🤓 👻 👨‍💻 👀 🎃 🙈 😇 😨 🤝 ✍ 🤗 🫡 🎅 🎄 ☃ 💅 🤪 🗿 🆒 💘 🙉 🦄 😘 💊 🙊 😎 👾 🤷‍♂ 🤷 🤷‍♀ 😡

**`replyToMode`** controls threading on chunked replies. When a long response is split, `first` (default) threads only the first chunk under the inbound message; `all` threads every chunk; `off` sends all chunks standalone.

**`textChunkLimit`** sets the split threshold. Telegram rejects messages over 4096 characters.

**`chunkMode`** chooses the split strategy: `length` cuts exactly at the limit; `newline` prefers paragraph boundaries.

## Command reference

| Command | Effect |
| --- | --- |
| `edit-telegram-access Vera list` | Print the state dir and current state: policy, allowlist, enabled groups, pending pairings (live or expired). |
| `edit-telegram-access Vera pair a4f91c` | Approve pairing code `a4f91c`. Adds the sender to `allowFrom`, removes the pending entry, and drops `approved/<senderId>` so the bridge sends a confirmation on Telegram. Refuses an unknown or expired code. |
| `edit-telegram-access Vera allow 412587349` | Add a user ID directly. |
| `edit-telegram-access Vera disallow 412587349` | Remove from the allowlist. |
| `edit-telegram-access Vera group-add -1001654782309` | Enable a group. Flag: `--no-mention` (also requires disabling privacy mode). |
| `edit-telegram-access Vera group-remove -1001654782309` | Disable a group. |
| `edit-telegram-access Vera mention -1001654782309 on` | Set `requireMention` on an enabled group: `on` or `off`. |
| `edit-telegram-access Vera thread -1001654782309 39 --require-mention` | Override `requireMention` for one thread of an enabled group. `--no-require-mention` lifts it; `--clear` removes the override. |

Every write prints the entry it changed. Exit codes: `0` changed (or listed), `1` refused with nothing written, `2` usage. A corrupt `access.json` is refused, never overwritten.

**No command yet.** These are edited by hand in that bot's `access.json`:

- `dmPolicy` (`pairing`, `allowlist`, `disabled`)
- Discarding a pending code: delete it from `"pending"`. Codes also expire after an hour on their own.
- A group's member list (`groups.<id>.allowFrom`)
- `mentionPatterns`, `ackReaction`, `replyToMode`, `textChunkLimit`, `chunkMode`

## Config file

`$TELEGRAM_STATE_DIR/access.json`, one per bot. `edit-telegram-access <Agent> list` prints the path. Absent file is equivalent to `pairing` policy with empty lists, so the first DM triggers pairing.

```jsonc
{
  // Handling for DMs from senders not in allowFrom.
  "dmPolicy": "pairing",

  // Numeric user IDs allowed to DM.
  "allowFrom": ["412587349"],

  // Groups the bot is active in. Empty object = DM-only.
  "groups": {
    "-1001654782309": {
      // true: respond only to @mentions and replies.
      // false also requires disabling privacy mode via BotFather.
      "requireMention": true,
      // Restrict triggers to these senders. Empty = any member (subject to requireMention).
      "allowFrom": [],
      // Optional per-thread override, keyed by message_thread_id.
      "threads": { "39": { "requireMention": true } }
    }
  },

  // Case-insensitive regexes that count as a mention.
  "mentionPatterns": ["^hey claude\\b"],

  // Emoji from Telegram's fixed whitelist. Empty string disables.
  "ackReaction": "👀",

  // Threading on chunked replies: first | all | off
  "replyToMode": "first",

  // Split threshold. Telegram rejects > 4096.
  "textChunkLimit": 4096,

  // length = cut at limit. newline = prefer paragraph boundaries.
  "chunkMode": "newline"
}
```
