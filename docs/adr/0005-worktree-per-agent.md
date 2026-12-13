# ADR 0005: One worktree and branch per agent task; merges go through a merge worktree

## Status
Accepted (2026-12-13)

## Context
Spike 04 (`spikes/04-parallel-worktrees/FINDINGS.md`) ran agents in separate git worktrees of the same repo, with SDK 0.3.337, CLI 2.1.337 and Haiku.
- **Two agents at the same time didn't interfere.** The main checkout was untouched, each branch held only its own commit, and tests passed in each worktree.
- **No slowdown** with two agents (12.6 s wall for both, against 12.2 s for one), and the rate-limit status stayed `allowed`. Their usage adds up on the account.
- **Two tasks touching the same function conflicted at merge time** (2 files, 3 hunks; the markers split a shared `}`). A third agent resolved it correctly, but it did that **in the main checkout**, **rewrote whole files**, and **amended its commit**, which the broad rule `Bash(git commit *)` allowed.
- **Ignored folders such as `node_modules` aren't shared between worktrees.**
- **Agents add a `Co-Authored-By: Claude …` trailer** to commits by default.

## Decision
1. **Each agent task gets its own worktree and branch,** created by DevOS from the chosen base branch in a DevOS folder outside the repo (for example `~/.devos/worktrees/<repo>/<task>`). The branch is named `devos/<task-slug>`. The worktree path and branch are stored in the session record (ADR 0003).
2. **The user's main checkout is never an agent's `cwd`** unless the user picks it explicitly ("work directly in my checkout").
3. **Setup:** after creating a worktree, DevOS runs the project's dependency install (detected from lockfiles) and shows it as a step with its time.
4. **Merging is a separate step the user approves:**
   - DevOS merges finished branches into the base one at a time.
   - A fast-forward or a clean merge is shown for approval.
   - On conflict, DevOS starts a **merge agent in its own merge worktree**, which resolves the conflict and runs the tests. The phone shows the diff and test result, and `main` moves only after approval.
5. **Overlapping tasks:** before starting parallel tasks, DevOS (via the router, spike 11) warns when two tasks are likely to touch the same files and offers to run them one after another.
6. **Narrow git permissions for agents:** allow `git add`, `git commit -m …` and `node --test`-style test commands. `--amend`, `push`, `reset --hard`, `rebase`, branch deletion and anything else touching history always go to the approval queue (ADR 0002).
7. **Cleanup:** when a task's branch is merged or discarded, DevOS removes the worktree and branch (`git worktree remove`, `git branch -D`) after asking.

## Alternatives considered
- **Agents in the main checkout, one at a time:** no isolation, the user's own edits get mixed in, and nothing runs in parallel.
- **Full clones instead of worktrees:** isolated, but more disk and slower to create. Worktrees share one `.git` and branches are visible immediately.
- **Let the merge agent work in the main checkout** (as the spike did): it worked, but it changes the user's checkout before approval, and whole-file rewrites can drop unrelated changes in big files.
- **Claude Code's own `EnterWorktree` / worktree hooks:** possible, not tested yet. Revisit if they cover setup and cleanup for us.

## Consequences
+ Agents can run in parallel safely; the user's checkout stays theirs.
+ Conflicts become a reviewable step instead of a surprise.
− Disk and time per worktree, mainly the dependency install. Large projects may need a shared package store.
− More branches and folders to manage; cleanup must be reliable or worktrees pile up.
? Revisit at higher parallelism (5+ agents), once real use shows slowdowns or rate-limit statuses, and when `EnterWorktree` has been evaluated.
