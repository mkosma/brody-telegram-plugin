#!/bin/sh
# Records, for the Telegram bridge, whether the Claude session that runs this
# hook is in a turn, and which Telegram messages were put into the middle of
# one (mid-task-redelivery.ts).
#
#   turn-state.sh busy   on UserPromptSubmit
#   turn-state.sh idle   on Stop, StopFailure and Interrupt
#   turn-state.sh end    on SessionEnd
#
# It writes ~/.claude/channels/turn-state/<claude pid>.json:
#   {"state":"busy","turn":"<prompt_id>","mid":["<message_id>|<ts>", ...]}
# The file's mtime is the moment of the last change.
#
# WHY `mid`. "Busy when the message came" does not say the message landed in
# the middle of the turn. Seen on maxi, 2.1.358, 2026-12-31: one that comes
# while the last text is being written waits, and opens a turn of its own.
# UserPromptSubmit runs for both. For a message put into a running turn it
# carries the prompt_id of that turn; for one that opens a turn, a new one.
#
# It prints nothing, always exits 0, and so never blocks or changes a prompt.

case "$1" in
  busy|idle|end) ;;
  *) exit 0 ;;
esac
input=$(cat)

# The nearest ancestor that is the client: `claude`, or its versioned binary (channel-role.ts, isClaude).
pid=$PPID
claude=""
i=0
while [ "$i" -lt 8 ] && [ "${pid:-0}" -gt 1 ]; do
  case "$(ps -o comm= -p "$pid" 2>/dev/null)" in
    claude|*/claude|*/claude/versions/[0-9]*) claude=$pid; break ;;
  esac
  pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')
  i=$((i + 1))
done
[ -n "$claude" ] || exit 0

dir="$HOME/.claude/channels/turn-state"
file="$dir/$claude.json"
if [ "$1" = end ]; then
  rm -f "$file"
  exit 0
fi
mkdir -p "$dir" 2>/dev/null || exit 0
# Interrupt runs beside the next turn's UserPromptSubmit (seen the same day), so
# one at a time. A lock left by a killed hook is taken over after a second.
lock="$dir/.$claude.lock"
i=0
until mkdir "$lock" 2>/dev/null || [ "$i" -ge 20 ]; do sleep 0.05; i=$((i + 1)); done
trap 'rmdir "$lock" 2>/dev/null' EXIT
was=$(cat "$file" 2>/dev/null)
now=$(printf '%s' "$input" | jq -c --arg state "$1" --arg was "$was" '
  (($was | fromjson?) // {}) as $was
  | (.prompt_id // null) as $turn
  | if $state == "idle" then
      # The end of a turn that another has followed ends nothing.
      if $turn != null and $was.turn != null and $turn != $was.turn then empty
      else {state: "idle", turn: $was.turn, mid: ($was.mid // [])} end
    else
      # The tag the client wraps a channel message in, and nothing further in.
      ([(.prompt // "") | capture("^<channel source=\"telegram\"(?<a>[^>]*)>").a
          | (capture(" message_id=\"(?<v>[0-9]+)\"").v) + "|" + (capture(" ts=\"(?<v>[^\"]+)\"").v)]) as $came
      | {state: "busy", turn: $turn,
         mid: ((($was.mid // []) + (if $turn != null and $turn == $was.turn then $came else [] end))[-50:])}
    end' 2>/dev/null)
[ -n "$now" ] || exit 0
tmp="$dir/.$claude.$$.tmp"
printf '%s\n' "$now" > "$tmp" 2>/dev/null && mv "$tmp" "$file"
exit 0
