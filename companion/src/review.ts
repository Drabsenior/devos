// Reviewing, merging and discarding a task's work (ADR 0005). The merge commit is built in git's object store
// (`merge-tree` + `commit-tree`), so no checkout is touched while it is made. The user's checkout of the base branch
// then only moves by a fast-forward, which git refuses if it would overwrite uncommitted changes.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { existsSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DATA } from './config.ts';
import { repoDir, SECRET, guardedTop } from './folders.ts';
import { db, getTask, updateTask, copiesOf, type Task, type Copy } from './db.ts';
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

/** What's uncommitted in a project's own folder (where a session in your folder works, on no branch of its own):
 *  files changed since the last commit with their diffs, new files with their lines, and commits not pushed yet.
 *  Secret files (.env, keys) are listed without their contents. Read-only. */
export function folderChanges(dir: string) {
  const top = guardedTop(dir);
  if (top) throw new Error(`This project is in ~/${top}, which macOS guards: DevOS doesn't read there.`);
  if (!run(dir, ['rev-parse', '--is-inside-work-tree']).ok) throw new Error('not a git repository');
  const head = run(dir, ['rev-parse', '--verify', '-q', 'HEAD']).ok;
  const branch = head ? run(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).out.trim() || null : null;   // none before the first commit
  const up = run(dir, ['rev-list', '--count', '@{u}..HEAD']);
  const statuses = new Map<string, string>(), stats = new Map<string, [number | null, number | null]>(), patches = new Map<string, string>();
  if (head) {
    for (const l of git(dir, ['diff', 'HEAD', '--name-status', '-M']).split('\n').filter(Boolean)) {
      const [s, ...paths] = l.split('\t'); statuses.set(paths[paths.length - 1], s[0]);
    }
    for (const l of git(dir, ['diff', 'HEAD', '--numstat', '-M']).split('\n').filter(Boolean)) {
      const [a, d, ...rest] = l.split('\t'); const p = rest.join('\t').replace(/^.*\{(.*) => (.*)\}.*$/, (_m, _a, b) => b).replace(/^.* => /, '');
      stats.set(p, [a === '-' ? null : Number(a), d === '-' ? null : Number(d)]);
    }
    for (const chunk of git(dir, ['diff', 'HEAD', '--no-color', '--no-ext-diff', '-M']).split(/^(?=diff --git )/m).filter(Boolean)) {
      const m = chunk.match(/^\+\+\+ b\/(.*)$/m) ?? chunk.match(/^diff --git a\/.* b\/(.*)$/m);
      if (m) patches.set(m[1], chunk);
    }
  }
  const fresh = git(dir, ['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean).slice(0, 200);
  let total = 0;
  const cut = (lines: string[]) => {
    const room = Math.max(0, Math.min(MAX_FILE_LINES, MAX_TOTAL_LINES - total));
    const over = Math.max(0, lines.length - room); const body = lines.slice(0, room); total += body.length;
    return { patch: body.join('\n'), truncated_lines: over };
  };
  const files: (FileChange & { secret?: boolean })[] = [];
  for (const [path, status] of statuses) {
    const [additions, deletions] = stats.get(path) ?? [null, null];
    if (SECRET.test(path)) { files.push({ path, status, additions, deletions, patch: '', truncated_lines: 0, secret: true }); continue; }
    const lines = (patches.get(path) ?? '').split('\n'); const at = lines.findIndex(l => l.startsWith('@@'));
    files.push({ path, status, additions, deletions, ...cut(at < 0 ? [] : lines.slice(at)) });
  }
  for (const path of fresh) {
    if (SECRET.test(path)) { files.push({ path, status: 'A', additions: null, deletions: 0, patch: '', truncated_lines: 0, secret: true }); continue; }
    let text = '';
    try { if (statSync(join(dir, path)).size <= 512 << 10) text = readFileSync(join(dir, path), 'utf8'); } catch { /* gone, or unreadable */ }
    if (text.includes('\0')) text = '';   // binary
    const lines = text ? text.replace(/\n$/, '').split('\n') : [];
    files.push({ path, status: 'A', additions: text ? lines.length : null, deletions: 0, ...cut(lines.length ? [`@@ -0,0 +1,${lines.length} @@`, ...lines.map(l => '+' + l)] : []) });
  }
  return { folder: dir, branch, unpushed: up.ok ? Number(up.out.trim()) : null, files };
}

export const repoOf = (t: { project: string }) => { const r = repoDir(t.project); if (!r) throw new Error(`${t.project} has no folder tasks work in any more`); return r; };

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

/** Commit whatever the agent left uncommitted to the task's own branch (in each of its copies), so the diff is complete. Idempotent. */
export function snapshot(t: Task): boolean {
  let made = false;
  for (const { worktree } of copiesOf(t)) {
    if (!worktree || !run(worktree, ['status', '--porcelain']).out.trim()) continue;
    git(worktree, ['add', '-A']);
    git(worktree, ['commit', '-q', '--no-verify', '-m', `devos: ${subject(t)}`, '-m', `Uncommitted work left by DevOS task ${t.id}.`], identityEnv(worktree));
    made = true;
  }
  return made;
}

/** A build's copy at one moment: the commit it was on, and a commit of everything in it then, uncommitted work included. */
export type Point = { head: string; snap: string; /** The last message the build had by then (its event). */ event?: number };

/** The task's copy as it is now, to go back to (ADR 0031). Its checkout and index aren't touched. */
export function checkpoint(t: Task, kind = 'checkpoint'): Point | null {
  const dir = t.worktree;
  if (!dir || !existsSync(dir)) return null;
  const index = `${DATA}point-${t.id}-${randomBytes(4).toString('hex')}.index`;
  const env = { GIT_INDEX_FILE: index, ...identityEnv(dir) };
  try {
    const head = git(dir, ['rev-parse', 'HEAD']).trim();
    git(dir, ['read-tree', 'HEAD'], env); git(dir, ['add', '-A'], env);
    const tree = git(dir, ['write-tree'], env).trim();
    const snap = git(dir, ['commit-tree', tree, '-p', head, '-m', `devos: task ${t.id} before a change of mind`], env).trim();
    git(dir, ['update-ref', `refs/devos/${kind}/${t.id}/${snap.slice(0, 12)}`, snap]);   // kept from git's cleaning
    const event = (db.prepare("select max(id) n from events where task_id = ? and kind = 'resumed'").get(t.id) as { n: number | null }).n ?? 0;
    return { head, snap, event };
  } catch { return null; } finally { rmSync(index, { force: true }); }
}

/** Put the task's copy back to that moment. What is there now is kept first, under refs/devos/replaced/<task>. Only ever a
 *  task's own copy: the developer's checkout is never reset. */
export function restore(t: Task, p: Point): boolean {
  const dir = t.worktree;
  if (!dir || !existsSync(dir) || !checkpoint(t, 'replaced')) return false;
  git(dir, ['reset', '-q', '--hard', p.snap]);
  git(dir, ['clean', '-fdq']);   // ignored files (.env, node_modules) stay
  git(dir, ['reset', '-q', p.head]);
  return true;
}

const baseOf = (c: Copy) => (c.base_branch ?? currentBranch(repoOf(c)).branch);
const FINISHED = ['done', 'failed', 'interrupted'];

export type FileChange = { path: string; status: string; additions: number | null; deletions: number | null; patch: string; truncated_lines: number };
type Kind = 'nothing' | 'fast-forward' | 'clean' | 'conflict';
export type Changes = { task_id: string; branch: string; base: string; merge: Kind; conflicts: string[]; commits: number; files: FileChange[];
  projects?: string[] };   // a build that spans several: theirs, in order; each file and conflict then starts with its project

const MAX_FILE_LINES = 400, MAX_TOTAL_LINES = 3000;

/** One copy's diff against where it started, and whether it merges. `shown`: diff lines already sent, over all copies. */
function changesIn(c: Copy, branch: string, shown: { total: number }) {
  const repo = repoOf(c); const base = baseOf(c);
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
  const files: FileChange[] = [...statuses.entries()].map(([path, status]) => {
    const lines = (patches.get(path) ?? '').split('\n');
    const at = lines.findIndex(l => l.startsWith('@@'));
    let body = at < 0 ? [] : lines.slice(at);
    const room = Math.max(0, Math.min(MAX_FILE_LINES, MAX_TOTAL_LINES - shown.total));
    const cut = Math.max(0, body.length - room); body = body.slice(0, room); shown.total += body.length;
    const [additions, deletions] = stats.get(path) ?? [null, null];
    return { path, status, additions, deletions, patch: body.join('\n'), truncated_lines: cut };
  });
  let merge: Kind = 'nothing'; let conflicts: string[] = [];
  if (commits > 0) {
    if (run(repo, ['merge-base', '--is-ancestor', base, branch]).ok) merge = 'fast-forward';
    else {
      const r = run(repo, ['merge-tree', '--write-tree', '--name-only', base, branch]);
      if (r.ok) merge = 'clean';
      else if (r.code === 1) { merge = 'conflict'; conflicts = r.out.split('\n\n')[0].split('\n').slice(1).filter(Boolean); }
      else throw new Error(`git merge-tree: ${r.err.slice(0, 300)}`);
    }
  }
  return { project: c.project, repo, base, merge, conflicts, commits, files };
}

function partsOf(t: Task) {
  if (FINISHED.includes(t.status)) snapshot(t);
  const shown = { total: 0 };
  return copiesOf(t).map(c => changesIn(c, t.branch!, shown));
}

export function changes(id: string): Changes {
  const t = need(id); const parts = partsOf(t);
  if (parts.length === 1) { const { base, merge, conflicts, commits, files } = parts[0]; return { task_id: t.id, branch: t.branch!, base, merge, conflicts, commits, files }; }
  // Several projects, shown and merged as one: a conflict in any stops all of them.
  const merge: Kind = parts.some(p => p.merge === 'conflict') ? 'conflict' : parts.every(p => p.merge === 'nothing') ? 'nothing'
    : parts.some(p => p.merge === 'clean') ? 'clean' : 'fast-forward';
  return { task_id: t.id, branch: t.branch!, base: [...new Set(parts.map(p => p.base))].join(' / '), merge,
    conflicts: parts.flatMap(p => p.conflicts.map(f => `${p.project}/${f}`)), commits: parts.reduce((n, p) => n + p.commits, 0),
    files: parts.flatMap(p => p.files.map(f => ({ ...f, path: `${p.project}/${f.path}` }))), projects: parts.map(p => p.project) };
}

let queue: Promise<unknown> = Promise.resolve();
/** Merges and discards run one at a time. */
const serial = <T>(f: () => T): Promise<T> => { const p = queue.then(f); queue = p.catch(() => {}); return p; };

const BLOCKED = 'it has uncommitted changes in files this merge touches. Commit or stash them on the Mac, then merge again.';

export const merge = (id: string) => serial(() => {
  const t = need(id); const branch = t.branch!;
  if (!FINISHED.includes(t.status)) throw new Error(`task is ${t.status}`);
  snapshot(t);
  const c = changes(id);
  if (c.merge === 'nothing') throw new Error('nothing to merge: discard this task instead');
  if (c.merge === 'conflict') throw new Error(`conflicts with ${c.base} in ${c.conflicts.join(', ')}: resolving them is not built yet`);
  // Every project's merge is made ready first, without touching a checkout, so one that can't go stops them all.
  const ready = partsOf(t).filter(p => p.commits > 0).map(p => {
    const { repo, base } = p;
    const oldTip = git(repo, ['rev-parse', base]).trim();
    let target = git(repo, ['rev-parse', branch]).trim();
    if (p.merge === 'clean') {
      const tree = git(repo, ['merge-tree', '--write-tree', base, branch]).split('\n')[0].trim();
      target = git(repo, ['commit-tree', tree, '-p', oldTip, '-p', target, '-m', `Merge DevOS task ${t.id}: ${subject(t)}`], identityEnv(repo)).trim();
    }
    const holder = git(repo, ['worktree', 'list', '--porcelain']).split('\n\n')
      .find(b => b.split('\n').includes(`branch refs/heads/${base}`))?.match(/^worktree (.*)$/m)?.[1];
    return { ...p, oldTip, target, holder };
  });
  const several = c.projects ? (p: { project: string }) => `${p.project}: ` : () => '';
  if (ready.length > 1) for (const p of ready) {   // what git would refuse, found before the first one moves
    if (!p.holder) continue;
    const dirty = new Set([...git(p.holder, ['diff', '--name-only', 'HEAD']).split('\n'), ...git(p.holder, ['ls-files', '--others', '--exclude-standard']).split('\n')].filter(Boolean));
    if (git(p.repo, ['diff', '--name-only', p.oldTip, p.target]).split('\n').some(f => dirty.has(f)))
      throw new Error(`${p.project}: couldn't update ${p.base} in ${p.holder}: ${BLOCKED} Nothing was merged.`);
  }
  // Move each base branch: by fast-forward in the checkout that has it, or directly if no checkout has it.
  const moved: string[] = [];
  for (const p of ready) {
    try {
      if (p.holder) {
        const r = run(p.holder, ['merge', '--ff-only', '-q', p.target]);
        if (!r.ok) throw new Error(`couldn't update ${p.base} in ${p.holder}: ${/overwritten|local changes/i.test(r.err) ? BLOCKED : r.err.slice(0, 300)}`);
      } else git(p.repo, ['update-ref', `refs/heads/${p.base}`, p.target, p.oldTip]);
    } catch (e) {
      throw new Error(`${several(p)}${(e as Error).message}${moved.length ? ` Already merged: ${moved.join(', ')}; merging again does the rest.` : ''}`);
    }
    moved.push(p.project);
  }
  cleanup(t);
  const { base, target } = ready[0];
  emit(t.id, 'merged', { base, commit: target, kind: c.merge, files: c.files.length });
  const done = updateTask(t.id, { status: 'merged', merged_commit: target });
  emit(t.id, 'task', done);
  return done;
});

/** Move a branch forward: by fast-forward in the checkout that has it, or directly if no checkout has it. */
function move(repo: string, base: string, target: string, oldTip: string) {
  const holder = git(repo, ['worktree', 'list', '--porcelain']).split('\n\n')
    .find(b => b.split('\n').includes(`branch refs/heads/${base}`))?.match(/^worktree (.*)$/m)?.[1];
  if (holder) {
    const r = run(holder, ['merge', '--ff-only', '-q', target]);
    if (!r.ok) throw new Error(`couldn't update ${base} in ${holder}: ${/overwritten|local changes/i.test(r.err)
      ? 'it has uncommitted changes in files this merge touches. Commit or stash them on the Mac, then merge again.' : r.err.slice(0, 300)}`);
  } else git(repo, ['update-ref', `refs/heads/${base}`, target, oldTip]);
}

/** Merge one of the developer's own branches, at the commit they saw, into the main branch. The branch stays. */
export const mergeBranch = (repo: string, branch: string, into: string, seen: string) => serial(() => {
  if (git(repo, ['rev-parse', `refs/heads/${branch}`]).trim() !== seen) throw new Error(`${branch} changed after the card was shown, so nothing was merged: call merge_build again`);
  const oldTip = git(repo, ['rev-parse', `refs/heads/${into}`]).trim();
  let target = seen;
  if (!run(repo, ['merge-base', '--is-ancestor', oldTip, seen]).ok) {
    const r = run(repo, ['merge-tree', '--write-tree', oldTip, seen]); if (!r.ok) throw new Error(`${branch} clashes with ${into} now`);
    target = git(repo, ['commit-tree', r.out.split('\n')[0].trim(), '-p', oldTip, '-p', seen, '-m', `Merge branch '${branch}' into ${into}`], identityEnv(repo)).trim();
  }
  move(repo, into, target, oldTip);
  return target;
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

/** A build given up for another choice: like Discard, but its branch's last commit stays under refs/devos/replaced. */
export const replaceCopy = (id: string) => serial(() => {
  const t = need(id);
  if (![...FINISHED, 'queued'].includes(t.status)) throw new Error(`task is ${t.status}`);
  if (t.worktree && existsSync(t.worktree)) {
    snapshot(t);
    const tip = git(t.worktree, ['rev-parse', 'HEAD']).trim();
    git(t.worktree, ['update-ref', `refs/devos/replaced/${t.id}/${tip.slice(0, 12)}`, tip]);
  }
  cleanup(t);
  emit(t.id, 'discarded', { branch: t.branch });
  const done = updateTask(t.id, { status: 'discarded' });
  emit(t.id, 'task', done);
  return done;
});

/** Builds merged outside DevOS (by hand at the Mac): every commit they made is in the base branch now. They are marked
 *  merged, so their note reads built instead of "Building" for days (2026-12-23: one did, for five). A build that made
 *  no commits isn't touched. Its copy and branch stay where they are; nothing is deleted. */
export function reconcileMerged(): string[] {
  const found: string[] = [];
  const rows = db.prepare("select * from tasks where status in ('done', 'failed', 'interrupted') and branch is not null and base_commit is not null").all() as Task[];
  for (const t of rows) {
    const states = copiesOf(t).map(c => {
      let repo: string | null = null;
      try { repo = repoOf(c); } catch {
        if (c.worktree) { const r = run(c.worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir']); if (r.ok) repo = r.out.trim().replace(/\/\.git$/, ''); }
      }
      if (!repo) return null;
      const base = c.base_branch ?? currentBranch(repo).branch;
      if (!base) return null;
      const made = run(repo, ['rev-list', '--count', `${c.base_commit}..${t.branch}`]);
      const left = run(repo, ['rev-list', '--count', `${base}..${t.branch}`]);
      return made.ok && left.ok ? { repo, base, made: Number(made.out), left: Number(left.out) } : null;
    });
    // Every project's commits are in, and at least one made some.
    const done = states.find(s => s && s.made > 0);
    if (!done || states.some(s => !s || s.left !== 0)) continue;
    const tip = run(done.repo, ['rev-parse', t.branch!]).out.trim();
    emit(t.id, 'merged', { base: done.base, commit: tip, kind: 'by hand', files: 0 });
    emit(t.id, 'task', updateTask(t.id, { status: 'merged', merged_commit: tip }));
    found.push(t.id);
  }
  return found;
}

/** Remove the task's worktree and branch (its work is either merged or deliberately thrown away). */
function cleanup(t: Task) {
  for (const c of copiesOf(t).map(c => ({ ...c, repo: repoOf(c) }))) {   // every folder found before anything is removed
    if (c.worktree) run(c.repo, ['worktree', 'remove', '--force', c.worktree]);
    if (t.branch) run(c.repo, ['branch', '-D', t.branch]);
    // The ways back to before a pick or an answer (ADR 0031) are of no use now. refs/devos/replaced stays.
    for (const ref of run(c.repo, ['for-each-ref', '--format=%(refname)', `refs/devos/checkpoint/${t.id}`]).out.split('\n').filter(Boolean)) run(c.repo, ['update-ref', '-d', ref]);
  }
}

function need(id: string): Task {
  const t = getTask(id);
  if (!t) throw new Error('unknown task');
  if (!t.branch) throw new Error('task has no branch');
  return t;
}
