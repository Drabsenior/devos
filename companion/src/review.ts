// Reviewing, merging and discarding a task's work (ADR 0005). The merge commit is built in git's object store
// (`merge-tree` + `commit-tree`), so no checkout is touched while it is made. The user's checkout of the base branch
// then only moves by a fast-forward, which git refuses if it would overwrite uncommitted changes.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { repoDir, SECRET, guardedTop } from './folders.ts';
import { db, getTask, updateTask, type Task } from './db.ts';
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
/** builds_on: builds it stands on that aren't merged yet, which go first. */
export type Changes = { task_id: string; branch: string; base: string; merge: 'nothing' | 'fast-forward' | 'clean' | 'conflict';
  conflicts: string[]; commits: number; files: FileChange[]; builds_on: { id: string; title: string }[] };

const MAX_FILE_LINES = 400, MAX_TOTAL_LINES = 3000;

// ---- Builds that stand on each other's work, and whether finished ones fit together (ADR 0025) ----

type Under = { id: string; commit: string };
const within = (repo: string, a: string, b: string) => run(repo, ['merge-base', '--is-ancestor', a, b]).ok;
const tipOf = (repo: string, ref: string) => git(repo, ['rev-parse', '--verify', `${ref}^{commit}`]).trim();
/** A build in the developer's words: its note's title, else the first line of what it was asked. */
const nameOf = (t: Task) => (db.prepare('select title from batch_notes where task_id = ? order by rowid desc limit 1').get(t.id) as { title: string } | undefined)?.title ?? subject(t);

/** Two commits as one tree, without touching a checkout; or the files both changed in ways git can't bring together. */
function tryMerge(repo: string, a: string, b: string): { tree: string } | { conflicts: string[] } {
  const r = run(repo, ['merge-tree', '--write-tree', '--name-only', a, b]);
  if (r.ok) return { tree: r.out.split('\n')[0].trim() };
  if (r.code === 1) return { conflicts: r.out.split('\n\n')[0].split('\n').slice(1).filter(Boolean) };
  throw new Error(`git merge-tree: ${r.err.slice(0, 300)}`);
}
/** One commit holding all of these, or null when they don't go together. */
function joined(repo: string, commits: string[]): string | null {
  let at = commits[0];
  for (const c of commits.slice(1)) {
    if (within(repo, c, at)) continue;
    if (within(repo, at, c)) { at = c; continue; }
    const m = tryMerge(repo, at, c); if (!('tree' in m)) return null;
    at = git(repo, ['commit-tree', m.tree, '-p', at, '-p', c, '-m', 'DevOS: finished notes together, to build on'], identityEnv(repo)).trim();
  }
  return at;
}

/** Where the build's own work starts: after what it was started on, or, once that is merged, where it left the base branch. */
function startOf(repo: string, t: Task, base: string): string {
  const mb = git(repo, ['merge-base', base, t.branch!]).trim();
  return t.base_commit && t.base_commit !== mb && within(repo, mb, t.base_commit) ? t.base_commit : mb;
}
/** The files a build changed itself. */
export function ownFiles(t: Task): string[] {
  const repo = repoOf(t); if (FINISHED.includes(t.status)) snapshot(t);
  return git(repo, ['diff', '--name-only', startOf(repo, t, baseOf(t)), t.branch!]).split('\n').filter(Boolean);
}
/** The builds it stands on whose work isn't in the base branch yet: merging it would bring that in unreviewed. */
function waitsOn(repo: string, t: Task): { id: string; title: string }[] {
  const base = baseOf(t);
  return (JSON.parse(t.builds_on ?? '[]') as Under[]).filter(u => run(repo, ['cat-file', '-e', u.commit]).ok && !within(repo, u.commit, base))
    .map(u => { const x = getTask(u.id); return { id: u.id, title: x ? nameOf(x) : 'a build that is gone' }; });
}
/** Open builds that stand on this one's unmerged work. */
const standOn = (t: Task) => (db.prepare(`select * from tasks where project = ? and status not in ('merged', 'discarded') and builds_on != '[]'`).all(t.project) as Task[])
  .filter(x => x.id !== t.id && waitsOn(repoOf(t), x).some(u => u.id === t.id));

/** Where a build that continues these finished ones starts: the base branch with their work in it. Null when that can't be made. */
export function startPoint(project: string, on: Task[]): { commit: string; builds_on: Under[] } | null {
  const repo = repoDir(project); if (!repo || !on.length) return null;
  const base = currentBranch(repo);
  for (const t of on) snapshot(t);
  const under = on.filter(t => baseOf(t) === base.branch).map(t => ({ id: t.id, commit: tipOf(repo, t.branch!) })).filter(u => !within(repo, u.commit, base.commit));
  const commit = under.length ? joined(repo, [base.commit, ...under.map(u => u.commit)]) : null;
  return commit ? { commit, builds_on: under } : null;
}

/** Whether a finished build still goes together with the base branch and these other finished ones (which already do with each
 *  other). Null when it does; else the ones it clashes with, and the files. */
export function clashOf(t: Task, others: Task[]): { with: Task[]; base: boolean; files: string[] } | null {
  const repo = repoOf(t), base = baseOf(t); snapshot(t);
  const tips = others.filter(o => baseOf(o) === base).map(o => { snapshot(o); return { o, tip: tipOf(repo, o.branch!) }; });
  const mine = tipOf(repo, t.branch!), main = tipOf(repo, base);
  const against = (c: string) => { const m = tryMerge(repo, c, mine); return 'tree' in m ? [] : m.conflicts; };
  const all = joined(repo, [main, ...tips.map(x => x.tip)]);
  const files = all ? against(all) : [];
  if (all && !files.length) return null;
  const withBase = against(main), clash = tips.map(x => ({ o: x.o, files: against(x.tip) })).filter(x => x.files.length);
  if (!all && !withBase.length && !clash.length) return null;   // the others don't go together, which isn't this one's doing
  // Only all of them at once clash with it, none by itself: it takes them all in.
  const them = clash.length || withBase.length ? clash.map(x => x.o) : tips.map(x => x.o);
  return { with: them, base: withBase.length > 0, files: [...new Set([...files, ...withBase, ...clash.flatMap(x => x.files)])] };
}

/** How a build's branch stood before others were brought in, to go back to. */
export type Before = { tip: string; base_commit: string | null; builds_on: string; files: string[]; onto: string };
/** Bring the base branch and these finished builds into a build's own copy, as a merge that isn't concluded: files both changed
 *  have git's conflict marks, for the build to settle. DevOS's next snapshot concludes it. */
export function bringIn(t: Task, others: Task[]): Before {
  const repo = repoOf(t); snapshot(t);
  const under = others.map(o => { snapshot(o); return { id: o.id, commit: tipOf(repo, o.branch!) }; });
  const before = { tip: tipOf(repo, t.branch!), base_commit: t.base_commit, builds_on: t.builds_on ?? '[]' };
  // What it was started on goes in too, so its own changes stay apart from theirs in the review.
  const onto = joined(repo, [...(t.base_commit ? [t.base_commit] : []), tipOf(repo, baseOf(t)), ...under.map(u => u.commit)]);
  if (!onto) throw new Error('the finished notes no longer go together');
  const r = run(t.worktree!, ['merge', '--no-commit', '--no-ff', '-q', onto], identityEnv(repo));
  const files = run(t.worktree!, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean);
  if (!r.ok && !files.length) { run(t.worktree!, ['merge', '--abort']); throw new Error(r.err.slice(0, 300) || 'git could not bring them together'); }
  const have = JSON.parse(before.builds_on) as Under[];
  updateTask(t.id, { base_commit: onto, builds_on: JSON.stringify([...have.filter(h => !under.some(u => u.id === h.id)), ...under]) });
  return { ...before, files, onto };
}
/** Whether the build settled it: the others are in its branch, and no conflict marks are left. */
export function broughtIn(t: Task, b: Before): boolean {
  const repo = repoOf(t); snapshot(t);
  if (!within(repo, b.onto, t.branch!)) return false;
  return !b.files.length || !run(repo, ['grep', '-qE', '^(<<<<<<< |>>>>>>> )', t.branch!, '--', ...b.files.map(f => `:(literal)${f}`)]).ok;
}
/** It didn't work out: the build's own work as it was before (what was tried stays in git's reflog). */
export function takeBack(t: Task, b: Before) {
  snapshot(t); git(t.worktree!, ['reset', '-q', '--hard', b.tip]);
  updateTask(t.id, { base_commit: b.base_commit, builds_on: b.builds_on });
}

export function changes(id: string): Changes {
  const t = need(id); const repo = repoOf(t); const base = baseOf(t); const branch = t.branch!;
  if (FINISHED.includes(t.status)) snapshot(t);
  const mb = startOf(repo, t, base);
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
      const r = tryMerge(repo, base, branch);
      if ('tree' in r) merge = 'clean'; else { merge = 'conflict'; conflicts = r.conflicts; }
    }
  }
  // Conflict marks a build left behind when it fitted its work to other work: not something to merge.
  const marked = [...patches].filter(([, p]) => /^\+<<<<<<< /m.test(p) && /^\+=======$/m.test(p) && /^\+>>>>>>> /m.test(p)).map(([f]) => f);
  if (marked.length) { merge = 'conflict'; conflicts = [...new Set([...conflicts, ...marked])]; }
  return { task_id: t.id, branch, base, merge, conflicts, commits, files, builds_on: waitsOn(repo, t) };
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
  if (c.merge === 'conflict') throw new Error(`conflicts with ${base} in ${c.conflicts.join(', ')}: ask the build to bring ${base} in and settle them, then merge`);
  if (c.builds_on.length) throw new Error(`it builds on ${c.builds_on.map(u => `"${u.title}"`).join(' and ')}: merge that first`);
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
  const on = standOn(t);   // its work is in theirs already, so throwing away only this branch wouldn't take it out
  if (on.length) throw new Error(`${on.map(x => `"${nameOf(x)}"`).join(' and ')} ${on.length === 1 ? 'was' : 'were'} built on top of it: discard ${on.length === 1 ? 'that' : 'those'} first, or tell ${on.length === 1 ? 'that build' : 'those builds'} to take this out`);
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
    let repo: string | null = null;
    try { repo = repoOf(t); } catch {
      if (t.worktree) { const r = run(t.worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir']); if (r.ok) repo = r.out.trim().replace(/\/\.git$/, ''); }
    }
    if (!repo) continue;
    const base = t.base_branch ?? currentBranch(repo).branch;
    if (!base) continue;
    const made = run(repo, ['rev-list', '--count', `${t.base_commit}..${t.branch}`]);
    const left = run(repo, ['rev-list', '--count', `${base}..${t.branch}`]);
    if (!made.ok || !left.ok || Number(made.out) === 0 || Number(left.out) !== 0) continue;
    const tip = run(repo, ['rev-parse', t.branch!]).out.trim();
    emit(t.id, 'merged', { base, commit: tip, kind: 'by hand', files: 0 });
    emit(t.id, 'task', updateTask(t.id, { status: 'merged', merged_commit: tip }));
    found.push(t.id);
  }
  return found;
}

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
