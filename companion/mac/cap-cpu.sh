#!/bin/bash
# Claude Code hook (PreToolUse, Bash): limits how many workers test runners start.
# Installed as ~/.claude/hooks/cap-cpu.sh; the source is DevOS's companion/mac/cap-cpu.sh, tested by scripts/capacity-test.ts.
#
# Jest and Vitest read no environment variable for this and start one worker per core minus one (9 on a 10-core Mac),
# so --maxWorkers is added to the command, right after the jest/vitest word (at the end, `npx jest; echo done` would
# give it to echo).
#
# CAP is for the whole Mac, not per run: runs side by side in one command share it, and workers already running count.
# --shard is NOT a limit: each shard starts a full set of workers. This hook used to skip it, and on 2026-12-23 three
# shards side by side started 27 workers (28 GB) and the Mac went down.
set -uo pipefail

CAP="${CLAUDE_CPU_CAP:-4}"
input=$(cat)
cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty')
case "$cmd" in *jest*|*vitest*) ;; *) exit 0 ;; esac

# The caller chose a number, or one at a time: leave it.
printf '%s' "$cmd" | grep -Eq -- '--maxWorkers|--max-workers|--runInBand|--no-file-parallelism|(^|[[:space:]])-(i|w)([[:space:]=]|$)' && exit 0

busy=$(pgrep -f 'jest-worker/build/workers/|vitest/dist/workers|tinypool/dist/entry/process' | wc -l)
newcmd=$(CAP="$CAP" BUSY="${CLAUDE_CPU_BUSY:-$busy}" perl -0pe '
  BEGIN { $run = qr/((?:^|[;&|(\n]|\b(?:do|then|else)\b)\s*(?:\w+=\S*\s+)*(?:time\s+)?(?:(?:npx|bunx)\s+(?:-\S+\s+)*|(?:pnpm|yarn)\s+(?:exec\s+)?)?(?:[^\s;&|()]*\/)?(?:jest|vitest))(?=[\s;&|)]|$)(?!\s*=)/; }
  s/(<<-?\s*([\x27"]?)(\w+)\2[^\n]*\n.*?\n\s*\3(?=\n|$))/push @text, $1; "\0$#text\0"/gse;   # heredocs: files being written, not commands
  $n = () = /$run/g;
  # Side by side: a single "&" (not && , >& or &>). A loop shows one jest for all its shards: --shard=$i/3 is 3 of them.
  if (/(?<![&>])&(?![&>])/) { while (/--shard[= ]\S*?\/(\d+)/g) { $n = $1 if $1 > $n } } else { $n = 1 }
  $free = $ENV{CAP} - $ENV{BUSY}; $free = 1 if $free < 1;
  $w = int($free / ($n || 1)); $w = 1 if $w < 1;
  s/$run/$1 --maxWorkers=$w/g;
  s/\0(\d+)\0/$text[$1]/g;
' <<< "$cmd")
[ "$newcmd" = "$cmd" ] && exit 0

each=$(printf '%s' "$newcmd" | grep -oE -- '--maxWorkers=[0-9]+' | head -1 | cut -d= -f2)
printf '%s' "$input" | jq -c --arg c "$newcmd" --arg msg "CPU cap: $each test workers per run (at most $CAP on this Mac)" \
  '{systemMessage: $msg, hookSpecificOutput: {hookEventName: "PreToolUse", updatedInput: (.tool_input | .command = $c)}}'
