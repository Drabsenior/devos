// Reviewing, merging and discarding a task's work (ADR 0005). The merge commit is built in git's object store
// (`merge-tree` + `commit-tree`), so no checkout is touched while it is made. The user's checkout of the base branch
// then only moves by a fast-forward, which git refuses if it would overwrite uncommitted changes.
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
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
export const FINISHED = ['done', 'failed', 'interrupted'];

export type FileChange = { path: string; status: string; additions: number | null; deletions: number | null; patch: string; truncated_lines: number };
/** builds_on: builds it stands on that aren't merged yet, which go first. */
export type Changes = { task_id: string; branch: string; base: string; merge: 'nothing' | 'fast-forward' | 'clean' | 'conflict';
  conflicts: string[]; commits: number; files: FileChange[]; builds_on: { id: string; title: string }[];
  projects?: string[];   // a build that spans several: theirs, in order; each file and conflict then starts with its project
  comments_sent: string | null;   // when you last sent line comments, if what changed since then can be shown
  since_comments: boolean };      // `files` holds only those changes
type Kind = Changes['merge'];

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
function startOf(repo: string, t: { base_commit: string | null; branch: string | null }, base: string): string {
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

/** The files that differ between two commits, with their diffs (cut off when very long), and those with conflict marks
 *  added. `shown`: diff lines already sent, over all copies. */
function diffFiles(repo: string, from: string, to: string, shown: { total: number }) {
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
  const files: FileChange[] = [...statuses.entries()].map(([path, status]) => {
    const lines = (patches.get(path) ?? '').split('\n');
    const at = lines.findIndex(l => l.startsWith('@@'));
    let body = at < 0 ? [] : lines.slice(at);
    const room = Math.max(0, Math.min(MAX_FILE_LINES, MAX_TOTAL_LINES - shown.total));
    const cut = Math.max(0, body.length - room); body = body.slice(0, room); shown.total += body.length;
    const [additions, deletions] = stats.get(path) ?? [null, null];
    return { path, status, additions, deletions, patch: body.join('\n'), truncated_lines: cut };
  });
  const marked = [...patches].filter(([, p]) => /^\+<<<<<<< /m.test(p) && /^\+=======$/m.test(p) && /^\+>>>>>>> /m.test(p)).map(([f]) => f);
  return { files, marked };
}

/** One copy's diff against where it started, and whether it merges. `since`: show only what changed after that commit. */
function changesIn(c: Copy, branch: string, shown: { total: number }, since: string | null) {
  const repo = repoOf(c); const base = baseOf(c);
  // Cleaned up with its copy, because everything in it was in the base already (cleanup.ts).
  if (!run(repo, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`]).ok) return { project: c.project, repo, base, merge: 'nothing' as Kind, conflicts: [] as string[], commits: 0, files: [] as FileChange[] };
  const mb = startOf(repo, { base_commit: c.base_commit, branch }, base);
  const commits = Number(git(repo, ['rev-list', '--count', `${mb}..${branch}`]).trim());
  const all = diffFiles(repo, mb, branch, since ? { total: 0 } : shown);
  const files = since ? diffFiles(repo, since, branch, shown).files : all.files;
  let merge: Kind = 'nothing'; let conflicts: string[] = [];
  if (commits > 0) {
    if (run(repo, ['merge-base', '--is-ancestor', base, branch]).ok) merge = 'fast-forward';
    else {
      const r = tryMerge(repo, base, branch);
      if ('tree' in r) merge = 'clean'; else { merge = 'conflict'; conflicts = r.conflicts; }
    }
  }
  // Conflict marks a build left behind when it fitted its work to other work: not something to merge.
  if (all.marked.length) { merge = 'conflict'; conflicts = [...new Set([...conflicts, ...all.marked])]; }
  return { project: c.project, repo, base, merge, conflicts, commits, files };
}

type View = 'all' | 'comments' | 'auto';

function partsOf(t: Task, view: View = 'all') {
  if (FINISHED.includes(t.status)) snapshot(t);
  const copies = copiesOf(t), shown = { total: 0 };
  // After line comments, a build in one project can also show only what changed since them.
  const has = (ref: string) => run(repoOf(t), ['cat-file', '-e', `${ref}^{commit}`]).ok;
  const marked = copies.length === 1 && t.commented_commit && has(t.commented_commit) && has(t.branch!) ? t.commented_commit : null;
  const since = marked && (view === 'comments' || (view === 'auto' && !run(repoOf(t), ['diff', '--quiet', marked, t.branch!]).ok)) ? marked : null;
  return Object.assign(copies.map(c => changesIn(c, t.branch!, shown, since)), { comments_sent: marked ? t.commented_at ?? null : null, since_comments: !!since });
}

/** What a build changed. `view`: everything ('all'), only what changed since your line comments ('comments'), or
 *  the latter when there is something there and everything otherwise ('auto'). Merging always takes everything. */
export function changes(id: string, view: View = 'all'): Changes {
  const t = need(id); const parts = partsOf(t, view);
  const builds_on = waitsOn(parts[0].repo, t);
  const { comments_sent, since_comments } = parts;
  if (parts.length === 1) { const { base, merge, conflicts, commits, files } = parts[0]; return { task_id: t.id, branch: t.branch!, base, merge, conflicts, commits, files, builds_on, comments_sent, since_comments }; }
  // Several projects, shown and merged as one: a conflict in any stops all of them.
  const merge: Kind = parts.some(p => p.merge === 'conflict') ? 'conflict' : parts.every(p => p.merge === 'nothing') ? 'nothing'
    : parts.some(p => p.merge === 'clean') ? 'clean' : 'fast-forward';
  return { task_id: t.id, branch: t.branch!, base: [...new Set(parts.map(p => p.base))].join(' / '), merge,
    conflicts: parts.flatMap(p => p.conflicts.map(f => `${p.project}/${f}`)), commits: parts.reduce((n, p) => n + p.commits, 0),
    files: parts.flatMap(p => p.files.map(f => ({ ...f, path: `${p.project}/${f.path}` }))), projects: parts.map(p => p.project), builds_on,
    comments_sent, since_comments };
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

const COMMENTABLE = ['done', 'failed', 'interrupted', 'needs_you', 'waiting_you', 'paused'];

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
const serial = <T>(f: () => T | Promise<T>): Promise<T> => { const p = queue.then(f); queue = p.catch(() => {}); return p; };

const BLOCKED = 'it has uncommitted changes in files this merge touches. Commit or stash them on the Mac, then merge again.';

export const merge = (id: string) => serial(() => {
  const t = need(id); const branch = t.branch!;
  if (!FINISHED.includes(t.status)) throw new Error(`task is ${t.status}`);
  snapshot(t);
  const c = changes(id);
  if (c.merge === 'nothing') throw new Error('nothing to merge: discard this task instead');
  if (c.merge === 'conflict') throw new Error(`conflicts with ${c.base} in ${c.conflicts.join(', ')}: ${c.projects ? 'settle them on the Mac, or discard' : `ask the build to bring ${c.base} in and settle them, then merge`}`);
  if (c.builds_on.length) throw new Error(`it builds on ${c.builds_on.map(u => `"${u.title}"`).join(' and ')}: merge that first`);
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
  const on = standOn(t);   // its work is in theirs already, so throwing away only this branch wouldn't take it out
  if (on.length) throw new Error(`${on.map(x => `"${nameOf(x)}"`).join(' and ')} ${on.length === 1 ? 'was' : 'were'} built on top of it: discard ${on.length === 1 ? 'that' : 'those'} first, or tell ${on.length === 1 ? 'that build' : 'those builds'} to take this out`);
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
 *  no commits isn't touched. Its copy and branch go with the next cleanup (cleanup.ts). */
export function reconcileMerged(): string[] {
  const found: string[] = [];
  const rows = db.prepare("select * from tasks where status in ('done', 'failed', 'interrupted') and branch is not null and base_commit is not null").all() as Task[];
  for (const t of rows) {
    const states = copiesOf(t).map(c => {
      const repo = repoFor(c);
      if (!repo) return null;
      const base = c.base_branch ?? currentBranch(repo).branch;
      if (!base) return null;
      // A branch a cleanup removed had nothing of its own in it (cleanup.ts).
      if (!run(repo, ['rev-parse', '-q', '--verify', `refs/heads/${t.branch}`]).ok) return { repo, base, made: 0, left: 0 };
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

/** The repository a task's branch is in, also when its project isn't linked any more (then through its copy). */
export function repoFor(t: { project: string; worktree: string | null }): string | null {
  try { return repoOf(t); } catch {
    const r = t.worktree && existsSync(t.worktree) ? run(t.worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir']) : null;
    return r?.ok ? r.out.trim().replace(/\/\.git$/, '') : null;
  }
}

const removing = new Set<string>();
/** Its copy is being removed right now: a follow-up has to wait a moment. */
export const beingRemoved = (id: string) => removing.has(id);

/** Remove a finished task's copies (cleanup.ts decided they can go), in the background: a copy can hold gigabytes. A
 *  branch goes only when all of it is in the base branch, or the task was discarded. False if any copy stayed. */
export const removeCopy = (id: string): Promise<boolean> => serial(async () => {
  const t = getTask(id);
  if (!t || ![...FINISHED, 'merged', 'discarded'].includes(t.status)) return false;   // it may have been resumed meanwhile
  const here = copiesOf(t).filter(c => c.worktree && existsSync(c.worktree)).map(c => ({ ...c, repo: repoFor(c) }));
  if (!here.length || here.some(c => !c.repo)) return false;
  removing.add(id);
  try {
    // Without --force, git itself refuses when something changed since it was looked at.
    for (const c of here) await promisify(execFile)('git', ['-C', c.repo!, 'worktree', 'remove', ...(t.status === 'discarded' ? ['--force'] : []), c.worktree!]);
  } catch (e) { console.error(`[cleanup] ${t.id}: ${String((e as any).stderr ?? e).trim().slice(0, 300)}`); return false; }
  finally { removing.delete(id); }
  for (const c of copiesOf(t)) {
    const repo = repoFor(c); if (!repo) continue;
    const left = c.base_branch ? run(repo, ['rev-list', '--count', `refs/heads/${c.base_branch}..refs/heads/${t.branch}`]) : null;
    if (t.status === 'discarded' || (left?.ok && left.out.trim() === '0')) run(repo, ['branch', '-D', t.branch!]);
  }
  return true;
});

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
