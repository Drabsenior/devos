# ADR 0008: Pre-approve tasks from the user-wide permission memory, behind a guard hook

## Status
Accepted (2026-12-11)

## Context
Spike 06b (`spikes/06b-preapproval/FINDINGS.md`) tested the per-task part of the "before you leave" check (ADR 0006 decision 8). It used Agent SDK 0.3.337, CLI 2.1.345 and Haiku, in `default` mode with no personal settings loaded.
- **The memory works for familiar work.** A user-wide memory of past requests (Claude Code's suggested rules plus the user's answers) covered 12 of 14 permission requests (86%). Two of three tasks ran with zero approvals, one of them in a project the memory had never seen.
- **The planning pass didn't pay off.** A read-only planning pass covered 9 of 14 and added nothing beyond the memory, at about 1.3× the cost of the task. Its exact commands broke on small variations (`git commit -q -m` vs `git commit -m`).
- **The rules are broader than they look.** Claude Code 2.1.345 suggests wildcard rules (`Bash(git commit *)`, `Bash(git config *)`). `Bash(git commit -m *)` let `git commit -m "x" --amend` run without asking.
- **A guard closes that gap.** A `PreToolUse` hook answering `permissionDecision: 'ask'` forced an approval even when an allow rule matched, and its reason reached `canUseTool` as `decisionReason`.
- **What still asks:** new kinds of work (a new dependency, a deletion), and long chained commands with one unplanned part. A remembered "no" didn't carry over to a different command with the same effect (`rm` vs `git rm`).

## Decision
1. **One permission memory per user** (the first part of the user-wide memory, the "overall brain"). Every permission request and its answer is stored: phone answers, "before you leave" approvals and misses. Each entry keeps the time, project (as context), task, tool, full input, Claude Code's suggested rules and the answer.
2. **The pre-approval list for a task is built from the memory:**
   - the suggested rules whose latest answer was allow;
   - `Edit(//<task worktree>/**)` if the user has allowed edits before;
   - reads of other projects are not carried over.
   Commands Claude Code offered no rule for (heredocs, odd chains) are never pre-approved. Rules last denied are never pre-approved and are shown as "you said no on <date>".
3. **The list is passed as `allowedTools` for that session only.** It never goes into the user's settings files.
4. **A guard hook always runs.** DevOS registers a `PreToolUse` hook that answers `ask` for a fixed danger list, whatever the allow rules say: `--amend`, `push`, `reset --hard`, `rebase`, `branch -D`, `config --global`, `rm -rf`, `npm publish`, `sudo`, and piping a download into a shell. The phone card shows the hook's reason.
5. **No planning pass by default.** For a task with nothing similar in the memory, DevOS may run one, only to show the new actions in the "before you leave" list ("installs package `ms`", "deletes docs/USAGE.md") for an explicit yes or no. A yes adds the exact rule to that task's list.
6. **Everything not covered goes to the phone queue** (ADR 0002), and the answer is remembered.

## Alternatives considered
- **Plan-only pre-approval:** less coverage (64%), costs about a task's worth, and breaks on small command variations.
- **Saving Claude Code's suggestions into settings ("always allow")** as the memory: persistent, broad wildcards (amend, `git config --global`), and no record of denials.
- **Narrow exact rules only, no guard:** safe but low coverage, because agents vary flags and messages constantly.
- **Bypass mode while away:** no approvals at all, but no protection either. It stays a per-session user choice (ADR 0002), not the way pre-approval works.

## Consequences
+ Familiar work runs while you're away without interruptions, across projects, and gets better as answers accumulate.
+ Dangerous variants always reach a person, even under broad rules.
− New kinds of work still interrupt; the first time something happens, you get asked.
− The guard list has to be maintained, and pattern matching can be dodged (`bash -c`, scripts). It's a safety net, not a sandbox.
? Revisit when the guard's coverage of `bash -c` and scripts has been tested, when personal settings are loaded (ADR 0002), or if the memory list grows too long to review.
