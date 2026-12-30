// What isn't in a project's main branch, and what merging several builds at once would do (asked 2026-12-30: "tell me what
// are the fixes I have built and are not merged … if I ask it to merge all of them, would it be able to do that?", ADR 0038).
// Asked of git each time, without a model: finished builds on their own branches, builds merged into the branch you work on
// but not in main yet, your other branches, and what's uncommitted. The merges are tried in git's object store, one on top
// of the other, so a card says beforehand which ones go in; no branch or checkout moves until they are really merged.
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { batchGoing, db, type Task } from './db.ts';
import { repoDir } from './folders.ts';
import { records, sameProject } from './knowledge.ts';
import { snapshot } from './review.ts';

const git = (cwd: string, args: string[]) => new Promise<{ code: number; out: string }>(done =>
  execFile('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 20_000, maxBuffer: 32 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
    (e, out) => done({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: String(out) })));
const lines = (s: string) => s.split('\n').filter(Boolean);
const TRY = ['-c', 'user.name=DevOS', '-c', 'user.email=devos@localhost'];
const short = (p: string) => p.replace(homedir(), '~');
const few = (l: string[], n = 4) => (l.length > n ? `${l.slice(0, n).join(', ')} and ${l.length - n} more` : l.join(', '));
export const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** ready: goes in now. clash: conflicts. open: touches files left uncommitted in the folder. stopped: didn't finish. busy: still going. */
export type State = 'ready' | 'clash' | 'open' | 'stopped' | 'busy';
export type Item = { task: Task; record: string; title: string; base: string; tip: string; state: State; why: string; files: number; additions: number; deletions: number;
  /** Ready, but it clashes with this branch, the one the developer works on: merging it makes that branch harder to merge later. */ against?: string };

const FINISHED = ['done', 'failed', 'interrupted'];

/** Each build's merge, tried on top of the ones before it. Builds that changed nothing are left out. `named`: they asked for
 *  exactly these, so one that stopped before finishing counts too. */
export async function plan(tasks: Task[], named = false): Promise<Item[]> {
  const of = new Map(records().filter(r => r.task).map(r => [r.task!, r])), out: Item[] = [];
  const working = new Map<string, string>();   // by project folder: the branch checked out there
  const bases = new Map<string, { tip: string; cur: string; open: Set<string>; holder: string | null }>();
  for (const t of [...tasks].sort((a, b) => a.updated_at.localeCompare(b.updated_at))) {
    const repo = repoDir(t.project); if (!repo || !t.branch) continue;
    const base = t.base_branch ?? (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim(), r = of.get(t.id);
    const item: Item = { task: t, record: r?.id ?? `build:${t.id}`, title: (r?.title ?? t.prompt.split('\n')[0]).replace(/\s+/g, ' ').trim().slice(0, 100), base, tip: '', state: 'busy', why: '', files: 0, additions: 0, deletions: 0 };
    const no = (state: State, why: string) => { out.push({ ...item, state, why }); };
    if (!FINISHED.includes(t.status)) { no('busy', 'its build is still going'); continue; }
    if (batchGoing(t.id)) { no('busy', 'its batch is still going'); continue; }
    // What its agent left uncommitted is part of it, as when it's merged from its page.
    if (t.worktree && (await git(t.worktree, ['status', '--porcelain'])).out.trim()) try { snapshot(t); } catch { /* its copy is gone: the branch as it is */ }
    const key = `${repo} ${base}`;
    if (!bases.has(key)) {
      const tip = (await git(repo, ['rev-parse', '--verify', '-q', `refs/heads/${base}`])).out.trim(); if (!tip) { no('clash', `the branch it was made from, ${base}, is gone`); continue; }
      const holder = (await git(repo, ['worktree', 'list', '--porcelain'])).out.split('\n\n').find(b => b.split('\n').includes(`branch refs/heads/${base}`))?.match(/^worktree (.*)$/m)?.[1] ?? null;
      const open = holder ? await openFiles(holder) : [];
      bases.set(key, { tip, cur: tip, open: new Set(open), holder });
    }
    const b = bases.get(key)!;
    item.tip = (await git(repo, ['rev-parse', '--verify', '-q', `refs/heads/${t.branch}`])).out.trim(); if (!item.tip) continue;   // its branch is gone
    if (Number((await git(repo, ['rev-list', '--count', `${b.tip}..${item.tip}`])).out) === 0) continue;   // it changed nothing, or is in there already
    if (t.status !== 'done' && !named) { no('stopped', 'it stopped before it finished'); continue; }
    const m = await git(repo, ['merge-tree', '--write-tree', '--name-only', b.cur, item.tip]);
    if (m.code !== 0) {
      const names = m.code === 1 ? lines(m.out.split('\n\n')[0]).slice(1) : [];
      const alone = b.cur !== b.tip && (await git(repo, ['merge-tree', '--write-tree', b.tip, item.tip])).code === 0;
      no('clash', !names.length ? "git couldn't try the merge" : alone ? `clashes with the ones merged before it, in ${few(names)}` : `clashes with ${base} in ${few(names)}`); continue;
    }
    const tree = m.out.split('\n')[0].trim(), stat = lines((await git(repo, ['diff', '--numstat', '--no-renames', b.cur, tree])).out).map(l => l.split('\t'));
    const held = stat.map(s => s.slice(2).join('\t')).filter(p => b.open.has(p));
    if (held.length) { no('open', `it changes files with uncommitted work in ${short(b.holder!)}: ${few(held)}`); continue; }
    item.files = stat.length; item.additions = stat.reduce((n, s) => n + (Number(s[0]) || 0), 0); item.deletions = stat.reduce((n, s) => n + (Number(s[1]) || 0), 0);
    const next = (await git(repo, [...TRY, 'commit-tree', tree, '-p', b.cur, '-p', item.tip, '-m', 'devos: a merge being tried'])).out.trim();
    if (!next) { no('clash', "git couldn't try the merge"); continue; }
    b.cur = next;
    if (!working.has(repo)) working.set(repo, (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim());
    const on = working.get(repo)!, against = on !== base && on !== 'HEAD' && (await git(repo, ['merge-tree', '--write-tree', on, item.tip])).code === 1;
    out.push({ ...item, state: 'ready', ...(against ? { against: on } : {}) });
  }
  return out;
}

/** Files with uncommitted changes, new ones too: a merge that touches one of them is refused by git. */
async function openFiles(dir: string): Promise<string[]> {
  const [a, b] = await Promise.all([git(dir, ['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', 'HEAD']), git(dir, ['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard'])]);
  return [...lines(a.out), ...lines(b.out)];
}

/** Builds of a project that ended, or are going, on a branch of their own that isn't merged or thrown away. */
export const unmergedBuilds = (project: string): Task[] =>
  (db.prepare("select * from tasks where done_at is null and branch is not null and worktree is not null and status not in ('merged', 'discarded', 'queued')").all() as Task[]).filter(t => sameProject(t.project, project));

/** The project's main branch: what its remote calls it, else main or master. */
export async function mainBranch(repo: string): Promise<string | null> {
  const has = async (b: string) => !!b && (await git(repo, ['rev-parse', '--verify', '-q', `refs/heads/${b}`])).code === 0;
  const remote = (await git(repo, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'])).out.trim().replace(/^origin\//, '');
  for (const b of [remote, 'main', 'master']) if (await has(b)) return b;
  return null;
}

export type BranchMerge = { repo: string; branch: string; into: string; tip: string; commits: number; files: number; additions: number; deletions: number; clash: string[]; open: string[]; uncommitted: number; subjects: string[] };
/** What merging one of the developer's own branches into main would do. Throws when there is nothing to merge. */
export async function branchMerge(project: string, branch: string): Promise<BranchMerge> {
  const repo = repoDir(project); if (!repo) throw new Error(`${project} has no folder DevOS works in`);
  const into = await mainBranch(repo); if (!into) throw new Error(`${project} has no main branch`);
  if (/^devos\//.test(branch)) throw new Error("that's a build's branch: merge it with its record");
  const tip = (await git(repo, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).out.trim(); if (!tip) throw new Error(`there is no branch "${branch}"`);
  if (branch === into) throw new Error(`${branch} is the main branch itself`);
  const commits = Number((await git(repo, ['rev-list', '--count', `${into}..${tip}`])).out); if (!commits) throw new Error(`everything on ${branch} is in ${into} already`);
  const m = await git(repo, ['merge-tree', '--write-tree', '--name-only', into, tip]), ok = m.code === 0;
  if (!ok && m.code !== 1) throw new Error("git couldn't try the merge");
  const stat = ok ? lines((await git(repo, ['diff', '--numstat', '--no-renames', into, m.out.split('\n')[0].trim()])).out).map(l => l.split('\t')) : [];
  const trees = (await git(repo, ['worktree', 'list', '--porcelain'])).out.split('\n\n');
  const at = (b: string) => trees.find(w => w.split('\n').includes(`branch refs/heads/${b}`))?.match(/^worktree (.*)$/m)?.[1];
  const target = at(into), own = at(branch), held = new Set(target ? await openFiles(target) : []);
  return { repo, branch, into, tip, commits, files: stat.length, additions: stat.reduce((n, s) => n + (Number(s[0]) || 0), 0), deletions: stat.reduce((n, s) => n + (Number(s[1]) || 0), 0),
    clash: ok ? [] : lines(m.out.split('\n\n')[0]).slice(1), open: stat.map(s => s.slice(2).join('\t')).filter(p => held.has(p)), uncommitted: own ? (await openFiles(own)).length : 0,
    subjects: lines((await git(repo, ['log', '--first-parent', '-n', '12', '--format=%s', `${into}..${tip}`])).out).map(s => s.slice(0, 100)) };
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** Everything in a project that isn't in its main branch, in words for the manager. */
export async function notMerged(project: string): Promise<string> {
  const repo = repoDir(project); if (!repo) throw new Error(`${project} has no folder DevOS works in, so git can't be asked`);
  const [items, main, on] = [await plan(unmergedBuilds(project)), await mainBranch(repo), (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim()];
  const row = (i: Item) => `- [${i.record}] ${i.title} (${i.state === 'ready' ? `into ${i.base}, ${count(i.files, 'file')}${i.against ? `, but it clashes with ${i.against}, the branch they work on, which would then clash with ${i.base}` : ''}` : i.why}; ${day(i.task.updated_at)}; branch ${i.task.branch})`;
  const part = (name: string, l: Item[]) => (l.length ? `${name}, ${l.length}:\n${l.map(row).join('\n')}` : '');
  const by = (...s: State[]) => items.filter(i => s.includes(i.state)), done = by('ready', 'clash', 'open').length;
  const said = [`Read from git just now. Main branch: ${main ?? 'none found'}. Their folder ${short(repo)} is on ${on === 'HEAD' ? 'no branch' : on}.`,
    done ? `FINISHED BUILDS NOT MERGED: ${done}` : 'No finished build waits to be merged.',
    part('Can be merged now, together, in this order', by('ready')), part("Clash, so they can't merge as they are", by('clash')),
    part('Held up by uncommitted work', by('open')), part('Stopped before finishing, with work on their branch', by('stopped')), part('Still being built', by('busy'))];
  if (main) {
    const own = lines((await git(repo, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', '--no-merged', main, 'refs/heads'])).out).filter(b => !b.startsWith('devos/'));
    const merged = db.prepare("select * from tasks where status = 'merged' and merged_commit is not null").all() as Task[], of = new Map(records().filter(r => r.task).map(r => [r.task!, r.title]));
    for (const b of own.slice(0, 6)) {
      const m = await branchMerge(project, b).catch(() => null); if (!m) continue;
      const has = new Set(lines((await git(repo, ['rev-list', `${main}..${b}`])).out));
      const builds = merged.filter(t => sameProject(t.project, project) && has.has(t.merged_commit!)).map(t => `  - ${(of.get(t.id) ?? t.prompt.split('\n')[0]).slice(0, 100)}`);
      said.push(`BRANCH ${b}${b === on ? ' (the one they work on)' : ''}: ${count(m.commits, 'commit')} not in ${main}; ${m.clash.length ? `clashes with ${main} in ${few(m.clash)}` : `can be merged into ${main}`}.${
        builds.length ? `\n  Builds merged into it, so built but not in ${main} yet, ${builds.length}:\n${builds.slice(0, 30).join('\n')}${builds.length > 30 ? `\n  - and ${builds.length - 30} more` : ''}` : `\n  Latest: ${m.subjects.slice(0, 5).join(' | ')}`}`);
    }
    if (own.length > 6) said.push(`And ${own.length - 6} more branches of theirs not in ${main}: ${few(own.slice(6), 12)}`);
    if (!own.length) said.push(`None of their own branches has anything that isn't in ${main}.`);
  }
  const open = await openFiles(repo); said.push(open.length ? `Uncommitted in their folder: ${few(open, 10)} (${count(open.length, 'file')}). Not part of any merge until it's committed.` : 'Nothing is uncommitted in their folder.');
  return said.filter(Boolean).join('\n\n');
}
