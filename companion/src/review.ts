// Reviewing, merging and discarding a task's work (ADR 0005). The merge commit is built in git's object store
// (`merge-tree` + `commit-tree`), so no checkout is touched while it is made. The user's checkout of the base branch
// then only moves by a fast-forward, which git refuses if it would overwrite uncommitted changes.
import { execFileSync } from 'node:child_process';
import { repoDir } from './folders.ts';
import { getTask, updateTask, type Task } from './db.ts';
import { emit } from './events.ts';

type Run = { ok: boolean; out: string; err: string; code: number };
function run(cwd: string, args: string[], extraEnv: Record<string, string> = {}): Run {
  try {
    const out = execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20, env: { ...process.env, ...extraEnv } });
    return { ok: true, out, err: '', code: 0 };
  } catch (e: any) {
    return { ok: false, out: String(e.stdout ?? ''), err: String(e.stderr ?? e.message).trim(), code: e.status ?? -1 };
  }
}
function git(cwd: string, args: string[], extraEnv: Record<string, string> = {}): string {
  const r = run(cwd, args, extraEnv);
  if (!r.ok) throw new Error(`git ${args[0]}: ${r.err.slice(0, 400)}`);
  return r.out;
}

export const repoOf = (t: Task) => { const r = repoDir(t.project); if (!r) throw new Error(`${t.project} has no folder tasks work in any more`); return r; };

/** The project's own git identity if it has one, otherwise "DevOS". */
export function identityEnv(repo: string): Record<string, string> {
  const name = run(repo, ['config', 'user.name']).out.trim(), email = run(repo, ['config', 'user.email']).out.trim();
  const n = name || 'DevOS', e = email || 'devos@localhost';
  return { GIT_AUTHOR_NAME: n, GIT_AUTHOR_EMAIL: e, GIT_COMMITTER_NAME: n, GIT_COMMITTER_EMAIL: e };
}

/** The branch the user's checkout is on: tasks start from it and merge back into it. */
export function currentBranch(repo: string): { branch: string; commit: string } {
  const branch = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  if (branch === 'HEAD') throw new Error(`${repo} is on a detached HEAD: check out a branch first`);
  return { branch, commit: git(repo, ['rev-parse', 'HEAD']).trim() };
}

/** First line of the prompt, cut at a word boundary to fit a commit subject. */
const subject = (t: Task) => {
  const s = t.prompt.split('\n')[0].trim().replace(/\s+/g, ' ');
  return s.length <= 64 ? s : s.slice(0, 64).replace(/\s+\S*$/, '') + '…';
};

/** Commit whatever the agent left uncommitted to the task's own branch, so the diff is complete. Idempotent. */
export function snapshot(t: Task): boolean {
  if (!t.worktree) return false;
  if (!run(t.worktree, ['status', '--porcelain']).out.trim()) return false;
  git(t.worktree, ['add', '-A']);
  git(t.worktree, ['commit', '-q', '--no-verify', '-m', `devos: ${subject(t)}`, '-m', `Uncommitted work left by DevOS task ${t.id}.`], identityEnv(t.worktree));
  return true;
}

const baseOf = (t: Task) => (t.base_branch ?? currentBranch(repoOf(t)).branch);
const FINISHED = ['done', 'failed', 'interrupted'];

export type FileChange = { path: string; status: string; additions: number | null; deletions: number | null; patch: string; truncated_lines: number };
export type Changes = { task_id: string; branch: string; base: string; merge: 'nothing' | 'fast-forward' | 'clean' | 'conflict';
  conflicts: string[]; commits: number; files: FileChange[] };

const MAX_FILE_LINES = 400, MAX_TOTAL_LINES = 3000;

export function changes(id: string): Changes {
  const t = need(id); const repo = repoOf(t); const base = baseOf(t); const branch = t.branch!;
  if (FINISHED.includes(t.status)) snapshot(t);
  const mb = git(repo, ['merge-base', base, branch]).trim();
  const commits = Number(git(repo, ['rev-list', '--count', `${mb}..${branch}`]).trim());
  const statuses = new Map<string, string>(), stats = new Map<string, [number | null, number | null]>();
  for (const l of git(repo, ['diff', '--name-status', '-M', mb, branch]).split('\n').filter(Boolean)) {
    const [s, ...paths] = l.split('\t'); statuses.set(paths[paths.length - 1], s[0]);
  }
  for (const l of git(repo, ['diff', '--numstat', '-M', mb, branch]).split('\n').filter(Boolean)) {
    const [a, d, ...rest] = l.split('\t'); const p = rest.join('\t').replace(/^.*\{(.*) => (.*)\}.*$/, (_m, _a, b) => b).replace(/^.* => /, '');
    stats.set(p, [a === '-' ? null : Number(a), d === '-' ? null : Number(d)]);
  }
  const patches = new Map<string, string>();
  for (const chunk of git(repo, ['diff', '--no-color', '--no-ext-diff', '-M', mb, branch]).split(/^(?=diff --git )/m).filter(Boolean)) {
    const m = chunk.match(/^\+\+\+ b\/(.*)$/m) ?? chunk.match(/^diff --git a\/.* b\/(.*)$/m);
    if (m) patches.set(m[1], chunk);
  }
  let total = 0;
  const files: FileChange[] = [...statuses.entries()].map(([path, status]) => {
    const lines = (patches.get(path) ?? '').split('\n');
    const at = lines.findIndex(l => l.startsWith('@@'));
    let body = at < 0 ? [] : lines.slice(at);
    const room = Math.max(0, Math.min(MAX_FILE_LINES, MAX_TOTAL_LINES - total));
    const cut = Math.max(0, body.length - room); body = body.slice(0, room); total += body.length;
    const [additions, deletions] = stats.get(path) ?? [null, null];
    return { path, status, additions, deletions, patch: body.join('\n'), truncated_lines: cut };
  });
  let merge: Changes['merge'] = 'nothing'; let conflicts: string[] = [];
  if (commits > 0) {
    if (run(repo, ['merge-base', '--is-ancestor', base, branch]).ok) merge = 'fast-forward';
    else {
      const r = run(repo, ['merge-tree', '--write-tree', '--name-only', base, branch]);
      if (r.ok) merge = 'clean';
      else if (r.code === 1) { merge = 'conflict'; conflicts = r.out.split('\n\n')[0].split('\n').slice(1).filter(Boolean); }
      else throw new Error(`git merge-tree: ${r.err.slice(0, 300)}`);
    }
  }
  return { task_id: t.id, branch, base, merge, conflicts, commits, files };
}

let queue: Promise<unknown> = Promise.resolve();
/** Merges and discards run one at a time. */
const serial = <T>(f: () => T): Promise<T> => { const p = queue.then(f); queue = p.catch(() => {}); return p; };

export const merge = (id: string) => serial(() => {
  const t = need(id); const repo = repoOf(t); const base = baseOf(t); const branch = t.branch!;
  if (!FINISHED.includes(t.status)) throw new Error(`task is ${t.status}`);
  snapshot(t);
  const c = changes(id);
  if (c.merge === 'nothing') throw new Error('nothing to merge: discard this task instead');
  if (c.merge === 'conflict') throw new Error(`conflicts with ${base} in ${c.conflicts.join(', ')}: resolving them is not built yet`);
  const oldTip = git(repo, ['rev-parse', base]).trim();
  let target = git(repo, ['rev-parse', branch]).trim();
  if (c.merge === 'clean') {
    const tree = git(repo, ['merge-tree', '--write-tree', base, branch]).split('\n')[0].trim();
    target = git(repo, ['commit-tree', tree, '-p', oldTip, '-p', target, '-m', `Merge DevOS task ${t.id}: ${subject(t)}`], identityEnv(repo)).trim();
  }
  // Move the base branch: by fast-forward in the checkout that has it, or directly if no checkout has it.
  const holder = git(repo, ['worktree', 'list', '--porcelain']).split('\n\n')
    .find(b => b.split('\n').includes(`branch refs/heads/${base}`))?.match(/^worktree (.*)$/m)?.[1];
  if (holder) {
    const r = run(holder, ['merge', '--ff-only', '-q', target]);
    if (!r.ok) throw new Error(`couldn't update ${base} in ${holder}: ${/overwritten|local changes/i.test(r.err)
      ? 'it has uncommitted changes in files this merge touches. Commit or stash them on the Mac, then merge again.' : r.err.slice(0, 300)}`);
  } else git(repo, ['update-ref', `refs/heads/${base}`, target, oldTip]);
  cleanup(t);
  emit(t.id, 'merged', { base, commit: target, kind: c.merge, files: c.files.length });
  const done = updateTask(t.id, { status: 'merged', merged_commit: target });
  emit(t.id, 'task', done);
  return done;
});

export const discard = (id: string) => serial(() => {
  const t = need(id);
  if (![...FINISHED, 'queued'].includes(t.status)) throw new Error(`task is ${t.status}`);
  cleanup(t);
  emit(t.id, 'discarded', { branch: t.branch });
  const done = updateTask(t.id, { status: 'discarded' });
  emit(t.id, 'task', done);
  return done;
});

/** Remove the task's worktree and branch (its work is either merged or deliberately thrown away). */
function cleanup(t: Task) {
  const repo = repoOf(t);
  if (t.worktree) run(repo, ['worktree', 'remove', '--force', t.worktree]);
  if (t.branch) run(repo, ['branch', '-D', t.branch]);
}

function need(id: string): Task {
  const t = getTask(id);
  if (!t) throw new Error('unknown task');
  if (!t.branch) throw new Error('task has no branch');
  return t;
}
