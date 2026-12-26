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
export type Changes = { task_id: string; branch: string; base: string; merge: 'nothing' | 'fast-forward' | 'clean' | 'conflict';
  conflicts: string[]; commits: number; files: FileChange[];
  comments_sent: string | null;   // when you last sent line comments, if what changed since then can be shown
  since_comments: boolean };      // `files` holds only those changes

const MAX_FILE_LINES = 400, MAX_TOTAL_LINES = 3000;

/** The files that differ between two commits, with their diffs (cut off when very long). */
function diffFiles(repo: string, from: string, to: string): FileChange[] {
  const statuses = new Map<string, string>(), stats = new Map<string, [number | null, number | null]>();
  for (const l of git(repo, ['diff', '--name-status', '-M', from, to]).split('\n').filter(Boolean)) {
    const [s, ...paths] = l.split('\t'); statuses.set(paths[paths.length - 1], s[0]);
  }
  for (const l of git(repo, ['diff', '--numstat', '-M', from, to]).split('\n').filter(Boolean)) {
    const [a, d, ...rest] = l.split('\t'); const p = rest.join('\t').replace(/^.*\{(.*) => (.*)\}.*$/, (_m, _a, b) => b).replace(/^.* => /, '');
    stats.set(p, [a === '-' ? null : Number(a), d === '-' ? null : Number(d)]);
  }
  const patches = new Map<string, string>();
  for (const chunk of git(repo, ['diff', '--no-color', '--no-ext-diff', '-M', from, to]).split(/^(?=diff --git )/m).filter(Boolean)) {
    const m = chunk.match(/^\+\+\+ b\/(.*)$/m) ?? chunk.match(/^diff --git a\/.* b\/(.*)$/m);
    if (m) patches.set(m[1], chunk);
  }
  let total = 0;
  return [...statuses.entries()].map(([path, status]) => {
    const lines = (patches.get(path) ?? '').split('\n');
    const at = lines.findIndex(l => l.startsWith('@@'));
    let body = at < 0 ? [] : lines.slice(at);
    const room = Math.max(0, Math.min(MAX_FILE_LINES, MAX_TOTAL_LINES - total));
    const cut = Math.max(0, body.length - room); body = body.slice(0, room); total += body.length;
    const [additions, deletions] = stats.get(path) ?? [null, null];
    return { path, status, additions, deletions, patch: body.join('\n'), truncated_lines: cut };
  });
}

/** What a build changed. `view`: everything ('all'), only what changed since your line comments ('comments'), or
 *  the latter when there is something there and everything otherwise ('auto'). Merging always takes everything. */
export function changes(id: string, view: 'all' | 'comments' | 'auto' = 'all'): Changes {
  const t = need(id); const repo = repoOf(t); const base = baseOf(t); const branch = t.branch!;
  if (FINISHED.includes(t.status)) snapshot(t);
  const mb = git(repo, ['merge-base', base, branch]).trim();
  const commits = Number(git(repo, ['rev-list', '--count', `${mb}..${branch}`]).trim());
  const marked = t.commented_commit && run(repo, ['cat-file', '-e', `${t.commented_commit}^{commit}`]).ok ? t.commented_commit : null;
  const since = !!marked && (view === 'comments' || (view === 'auto' && !run(repo, ['diff', '--quiet', marked, branch]).ok));
  const files = diffFiles(repo, since ? marked! : mb, branch);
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
  return { task_id: t.id, branch, base, merge, conflicts, commits, files, comments_sent: marked ? t.commented_at ?? null : null, since_comments: since };
}

// ---- Line comments on a build's diff (asked 2026-12-26): written on the phone, sent together to the same build. ----
export type LineComment = { path: string; line: number | null; side: 'new' | 'old'; code: string; text: string };

/** The comments as one follow-up. Each quotes its line, so the build finds it when line numbers have moved. */
export function commentsMessage(raw: unknown): { message: string; comments: LineComment[] } {
  const comments: LineComment[] = (Array.isArray(raw) ? raw : []).map((c: any) => ({
    path: String(c?.path ?? '').trim(), line: Number.isInteger(c?.line) && c.line > 0 ? Number(c.line) : null,
    side: c?.side === 'old' ? 'old' as const : 'new' as const,
    code: String(c?.code ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300), text: String(c?.text ?? '').trim().slice(0, 4000),
  })).filter(c => c.path && c.text);
  if (!comments.length) throw new Error('no comments to send');
  if (comments.length > 100) throw new Error('too many comments at once: send them in two goes');
  const one = comments.length === 1;
  const items = comments.map((c, i) => {
    const at = c.side === 'old' ? `a line you removed${c.line ? ` (it was line ${c.line})` : ''}` : c.line ? `line ${c.line}` : 'a line';
    return `${i + 1}. ${c.path}, ${at}:\n   > ${c.code.trim() || '(empty line)'}\n   ${c.text.replace(/\n/g, '\n   ')}`;
  });
  return { comments, message: `I reviewed your changes and left ${one ? 'a comment on a line' : `${comments.length} comments on lines`} of the diff. `
    + `Deal with ${one ? 'it' : 'each of them'}. Each quotes its line: go by that if the numbers have moved.\n\n${items.join('\n\n')}` };
}

const COMMENTABLE = ['done', 'failed', 'interrupted', 'needs_you', 'waiting_you'];

/** The commit your comments are about, taken before the build works on them. */
export function commentPoint(id: string): string {
  const t = need(id);
  if (t.status === 'merged') throw new Error("it's merged already: say what's still wrong in the follow-up box");
  if (!COMMENTABLE.includes(t.status)) throw new Error(`the build is ${t.status === 'running' || t.status === 'waiting_approval' ? 'still working' : t.status}: send your comments when it finishes`);
  snapshot(t);
  return git(repoOf(t), ['rev-parse', t.branch!]).trim();
}

export const markCommented = (id: string, commit: string) => { updateTask(id, { commented_commit: commit, commented_at: new Date().toISOString() }); };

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
