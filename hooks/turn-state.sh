#!/bin/sh
# Records whether the Claude session that runs this hook is in a turn.
#
# Wire it in a settings file as two hooks: `turn-state.sh busy` on
# UserPromptSubmit and `turn-state.sh idle` on Stop. It writes
# ~/.claude/channels/turn-state/<claude pid>.json, which the Telegram bridge
# reads (mid-task-redelivery.ts). The bridge's mtime for the file is the
# moment of the last transition, so this script writes no clock.
#
# It always exits 0: a hook that fails must never block a turn.

state="$1"
case "$state" in
  busy|idle) ;;
  *) exit 0 ;;
esac

# Walk up from this script to the nearest ancestor whose executable is `claude`.
pid=$$
claude=""
i=0
while [ "$i" -lt 32 ] && [ "$pid" -gt 1 ] 2>/dev/null; do
  info=$(ps -o ppid= -o comm= -p "$pid" 2>/dev/null) || break
  ppid=$(printf '%s\n' "$info" | awk '{print $1}')
  comm=$(printf '%s\n' "$info" | awk '{$1=""; sub(/^ /, ""); print}')
  if [ "$(basename "$comm")" = "claude" ]; then
    claude=$pid
    break
  fi
  [ -n "$ppid" ] || break
  pid=$ppid
  i=$((i + 1))
done
[ -n "$claude" ] || exit 0

dir="$HOME/.claude/channels/turn-state"
mkdir -p "$dir" || exit 0
tmp="$dir/.$claude.$$.tmp"
printf '{"state":"%s"}\n' "$state" > "$tmp" && mv "$tmp" "$dir/$claude.json"
exit 0
