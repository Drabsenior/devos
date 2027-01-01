// Real project folders (asked 2026-12-14: "Look in the code" may read a linked folder; asked 2026-12-16: tasks may
// work in one too). Linking makes a folder readable by the code chat, inside its fence (no secret files, git's read
// commands only). Only when the developer also turns on "Tasks can work here" do tasks run for it, each in its own git
// worktree on its own branch: the developer's checkout is touched only by a merge they tap, and nothing is ever pushed.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, type Dirent } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { DATA, PROJECTS_DIR } from './config.ts';

const HOME = realpathSync(homedir());
db.exec('create table if not exists projects (name text primary key, description text not null, updated_at text not null)');   // also made in ideas.ts; this may load first
const pcols = new Set((db.prepare('pragma table_info(projects)').all() as { name: string }[]).map(c => c.name));
if (!pcols.has('folder')) db.exec('alter table projects add column folder text');
if (!pcols.has('works')) db.exec('alter table projects add column works integer not null default 0');

/** Never offered or linked: system and secret places. */
const OFF = /^(Library|Applications|Pictures|Music|Movies|Public|\.Trash)$|^\./;
const short = (p: string) => p === HOME || p.startsWith(HOME + sep) ? `~${p.slice(HOME.length)}` : p;

/** Git repositories in the home folder and the usual code folders (two levels), newest first. Names and paths only. */
// macOS asks the user before any program reads these (a privacy prompt), and the reading program waits until someone
// answers on the Mac's screen: found 2026-12-14, when a scan into ~/Desktop froze the companion. They're never scanned.
export const PROTECTED = /^(Desktop|Documents|Downloads)$/;
let cache: { at: number; list: { path: string; name: string }[] } | null = null;

/** Git repositories in the home folder (3 levels deep), newest first. Never blocks: it reads asynchronously, stops
 *  after 4 s with what it found, and keeps the list for 10 minutes. */
export async function findRepos(fresh = false): Promise<{ path: string; name: string }[]> {
  if (!fresh && cache && Date.now() - cache.at < 10 * 60_000) return cache.list;
  const out = new Map<string, number>();
  const sandboxes = [PROJECTS_DIR, join(HOME, 'devos-spike-sandbox')].filter(existsSync).map(p => realpathSync(p));
  const stopAt = Date.now() + 4000;
  const look = async (dir: string, depth: number): Promise<void> => {
    if (Date.now() > stopAt) return;
    let entries: Dirent[] = []; try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    if (dir !== HOME && entries.some(e => e.name === '.git')) {   // a repository: don't look inside it
      try { out.set(dir, (await stat(dir)).mtimeMs); } catch {}
      return;
    }
    if (depth === 0) return;
    await Promise.all(entries
      .filter(e => e.isDirectory() && !OFF.test(e.name) && e.name !== 'node_modules' && !(dir === HOME && PROTECTED.test(e.name)))
      .map(e => join(dir, e.name))
      .filter(p => !sandboxes.some(s => p === s || p.startsWith(s + sep)))   // the sandbox's own projects are already there
      .map(p => look(p, depth - 1)));
  };
  await look(HOME, 3);
  const list = [...out.entries()].sort((a, b) => b[1] - a[1]).slice(0, 150).map(([p]) => ({ path: short(p), name: p.split(sep).pop()! }));
  cache = { at: Date.now(), list };
  return list;
}

// A guarded folder (Desktop, Documents, Downloads) is opened only when the developer picks something in it (asked
// 2027-01-01: some of their projects live there). The first read is made by a process of its own: macOS shows its
// question on the Mac's screen and that process waits for the answer, while DevOS carries on.
const opened = new Set<string>();   // the guarded folders macOS has let DevOS read since it started
const asking = new Map<string, Promise<boolean>>();
const topOf = (p: string) => p.startsWith(HOME + sep) ? p.slice(HOME.length + 1).split(sep)[0] : '';
const guardedName = (top: string) => ['Desktop', 'Documents', 'Downloads'].find(n => n.toLowerCase() === top.toLowerCase()) ?? null;   // the Mac's disk ignores case

/** A folder under ~/Desktop, ~/Documents or ~/Downloads that macOS hasn't let DevOS read yet: nothing there is touched
 *  (no git, no shell). Returns the guarded folder's name, or null. */
export function guardedTop(dir: string): string | null {
  const name = guardedName(topOf(dir));
  return name && !opened.has(name) ? name : null;
}

/** Read a guarded folder once, in a process of its own. null: macOS is still waiting for an answer on the Mac. */
function ask(name: string, wait: number): Promise<boolean | null> {
  let answer = asking.get(name);
  if (!answer) {
    answer = new Promise<boolean>(done => {
      const child = spawn(process.execPath, ['-e', 'require("node:fs").readdirSync(process.argv[1])', join(HOME, name)], { stdio: 'ignore' });
      const end = (ok: boolean) => { asking.delete(name); if (ok) opened.add(name); done(ok); };
      child.on('exit', code => end(code === 0));
      child.on('error', () => end(false));
    });
    asking.set(name, answer);
  }
  return new Promise(done => { const t = setTimeout(() => done(null), wait); void answer.then(ok => { clearTimeout(t); done(ok); }); });
}

/** A folder the developer named ("~/Downloads/app", or a path pasted from Finder or a terminal), checked and made real. */
export async function reach(path: string): Promise<string> {
  const typed = path.trim().replace(/^(['"])(.*)\1$/, '$2').replace(/\\(?=[^\\])/g, '');
  const check = async (p: string) => {
    if (p !== HOME && !p.startsWith(HOME + sep)) throw new Error('only folders inside your home folder can be opened');
    if (p.slice(HOME.length + 1).split(sep).some(part => part && any(OFF, part))) throw new Error("that folder can't be opened: it's hidden, or the Mac keeps settings there");
    const name = guardedName(topOf(p));
    if (!name || opened.has(name)) return;
    const ok = await ask(name, 4000);
    if (ok === null) throw new Error(`Your Mac is asking on its screen whether "node" (DevOS) may open ${name}. Tap Allow there, then try again.`);
    if (!ok && existsSync(join(HOME, name))) throw new Error(`macOS didn't let DevOS open ${name}. On the Mac: System Settings → Privacy & Security → Files and Folders → node → turn on ${name}.`);
  };
  const abs = absPath(HOME, typed || '~');
  await check(abs);
  const real = await realpath(abs).catch(() => { throw new Error(`there's no folder at ${short(abs)}`); });
  await check(real);
  if (!(await stat(real)).isDirectory()) throw new Error("that's a file: pick the folder it's in");
  return real;
}

const linkedNames = () => new Map((db.prepare('select name, folder from projects where folder is not null').all() as { name: string; folder: string }[]).map(r => [r.folder, r.name]));

/** The folders inside one, for picking a project's ("" is the home folder). Names only. */
export async function browseFolders(path: string) {
  const dir = await reach(path);
  const names = linkedNames();
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => { throw new Error(`DevOS can't read ${short(dir)}`); });
  const folder = (p: string) => ({ path: short(p), git: !guardedTop(p) && existsSync(join(p, '.git')), project: names.get(p) ?? null });
  return {
    ...folder(dir),
    parent: dir === HOME ? null : short(dirname(dir)),
    // Your home folder, Downloads and the like hold projects; they aren't one.
    usable: dir !== HOME && !(guardedName(topOf(dir)) && dirname(dir) === HOME),
    folders: entries.filter(e => e.isDirectory() && !OFF.test(e.name) && e.name !== 'node_modules')
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
      .map(e => ({ name: e.name, ...folder(join(dir, e.name)) })),
  };
}

/** The project for a folder the developer picked: the one already linked to it, else one named after the folder (one
 *  known only from notes or sessions gets the folder; a name another folder has gets a number). */
export async function addFolder(path: string): Promise<{ project: string; folder: string; works: boolean }> {
  const real = await reach(path);
  if (real === HOME || (guardedName(topOf(real)) && dirname(real) === HOME)) throw new Error("pick a project's own folder");
  let name = linkedNames().get(real);
  if (!name) {
    let base = real.split(sep).pop()!.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36);
    if (base.length < 2 || base === 'general') base = `${base || 'folder'}-project`;
    const folderOf = db.prepare('select folder from projects where name = ?');
    name = base;
    for (let i = 2; (folderOf.get(name) as { folder: string | null } | undefined)?.folder; i++) name = `${base}-${i}`;
    linkFolder(name, real, existsSync(join(real, '.git')) && !existsSync(join(PROJECTS_DIR, name, '.git')));
  }
  return { project: name, folder: short(real), works: worksHere(name) };
}

export function linkFolder(project: string, path: string | null, work = false) {
  if (!db.prepare('select 1 from projects where name = ?').get(project)) {
    db.prepare("insert into projects (name, description, updated_at, kind) values (?, '', ?, 'ideas')").run(project, now());
  }
  if (path == null || path === '') { db.prepare('update projects set folder = null, works = 0 where name = ?').run(project); emit(null, 'projects', {}); return null; }
  const abs = path.startsWith('~') ? join(HOME, path.slice(1)) : path;
  const refuse = (top: string) => new Error(`macOS guards ~/${top}: pick the folder with "Folder on your Mac" to let DevOS open it.`);
  const closed = guardedTop(abs); if (closed) throw refuse(closed);   // before touching it
  let real: string; try { real = realpathSync(abs); } catch { throw new Error(`no folder at ${path}`); }
  if (!real.startsWith(HOME + sep)) throw new Error('only folders inside your home folder can be linked');
  const parts = real.slice(HOME.length + 1).split(sep);
  if (parts.some(part => OFF.test(part))) throw new Error('that folder can\'t be linked');
  const still = guardedTop(real); if (still) throw refuse(still);
  if (!statSync(real).isDirectory()) throw new Error('pick a project folder');
  // Without git a folder can still be read (2026-12-23: two of the developer's apps have none); a task needs its own branch.
  if (work && !existsSync(join(real, '.git'))) throw new Error(`${short(real)} isn't a git repository: Claude can read it, but tasks need git, for a branch of their own`);
  if (work && existsSync(join(PROJECTS_DIR, project, '.git'))) throw new Error(`${project} already has a sandbox copy that tasks work in`);
  db.prepare('update projects set folder = ?, works = ?, updated_at = ? where name = ?').run(real, work ? 1 : 0, now(), project);
  emit(null, 'projects', {});
  return short(real);
}

/** A project's linked folder, if it still exists. */
export function linkedFolder(project: string): string | null {
  const r = db.prepare('select folder from projects where name = ?').get(project) as { folder: string | null } | undefined;
  if (!r?.folder || guardedTop(r.folder)) return null;
  try { return realpathSync(r.folder); } catch { return null; }
}
/** Every other project's linked folder: what a code chat may read besides its own project. */
export function otherFolders(except: string | null): { name: string; folder: string }[] {
  return (db.prepare('select name from projects where folder is not null order by name').all() as { name: string }[])
    .filter(p => p.name !== except).map(p => ({ name: p.name, folder: linkedFolder(p.name) }))
    .filter((p): p is { name: string; folder: string } => !!p.folder);
}
export const linkedShort = (project: string) => { const f = linkedFolder(project); return f ? short(f) : null; };

/** Whether tasks may work in the project's linked folder. */
// "Don't ask" per project (asked 2026-12-17), like Claude Code's bypass permissions: tasks run commands and edit files
// without asking. Risky commands, secrets, and writes outside the task's own copy still ask; pushing, deploying and
// publishing are still refused. Off by default.
if (!new Set((db.prepare('pragma table_info(projects)').all() as { name: string }[]).map(c => c.name)).has('bypass')) db.exec('alter table projects add column bypass integer not null default 0');
// The developer wants it for every project (2026-12-18): "bypass_all" makes it the default, projects linked later
// included. A project's own switch still wins: 1 = on, 2 = turned off for that project, 0 = the default.
const bypassAll = () => (db.prepare("select value from settings where key = 'bypass_all'").get() as { value: string } | undefined)?.value === '1';
export const bypassOn = (project: string) => {
  const v = (db.prepare('select bypass from projects where name = ?').get(project) as { bypass: number } | undefined)?.bypass ?? 0;
  return v === 1 || (v === 0 && bypassAll());
};
export function setBypass(project: string, on: boolean) {
  const r = db.prepare('update projects set bypass = ? where name = ?').run(on ? 1 : 2, project);
  if (!r.changes) db.prepare("insert into projects (name, description, updated_at, kind, bypass) values (?, '', ?, 'repo', ?)").run(project, new Date().toISOString(), on ? 1 : 2);
}
export function setBypassAll(on: boolean) {
  db.exec('create table if not exists settings (key text primary key, value text not null)');
  db.prepare("insert into settings (key, value) values ('bypass_all', ?) on conflict(key) do update set value = excluded.value").run(on ? '1' : '0');
  db.prepare('update projects set bypass = 0').run();   // every project back to the default
}

// "Builds get your .env" per project (asked 2026-12-18): a copy of the project's .env files goes into each build's
// copy, so its scripts and tests connect like the developer's own runs. Claude still can't open them (the secrets
// guard), and they're kept out of the build's commits. Off by default.
if (!new Set((db.prepare('pragma table_info(projects)').all() as { name: string }[]).map(c => c.name)).has('env_files')) db.exec('alter table projects add column env_files integer not null default 0');
// The developer wants it for every project (2026-12-18): "env_all" makes it the default, projects linked later included.
// A project's own switch still wins: 1 = on, 2 = turned off for that project, 0 = the default.
const envAll = () => (db.prepare("select value from settings where key = 'env_all'").get() as { value: string } | undefined)?.value === '1';
export const envOn = (project: string) => {
  const v = (db.prepare('select env_files from projects where name = ?').get(project) as { env_files: number } | undefined)?.env_files ?? 0;
  return v === 1 || (v === 0 && envAll());
};
export function setEnvOn(project: string, on: boolean) { db.prepare('update projects set env_files = ? where name = ?').run(on ? 1 : 2, project); }
export function setEnvAll(on: boolean) {
  db.prepare("insert into settings (key, value) values ('env_all', ?) on conflict(key) do update set value = excluded.value").run(on ? '1' : '0');
  db.prepare('update projects set env_files = 0').run();   // every project back to the default
}

export const worksHere = (project: string) => !!(db.prepare('select works from projects where name = ?').get(project) as { works: number } | undefined)?.works;

/** Why tasks can't work in a project's linked folder, and what fixes it. The switch alone can't without git. */
export function whyNoTasks(project: string): string {
  const folder = linkedFolder(project);
  return folder && !existsSync(join(folder, '.git'))
    ? `Tasks can't work in ${project}: its folder isn't a git repository, and each task needs a branch of its own. Ask Claude in this project's chat to set up git, then turn on "Tasks can work here" on its page.`
    : `Tasks can't work in ${project} yet: turn on "Tasks can work here" on its page.`;
}

/** Projects whose real folder tasks may work in (linked, "Tasks can work here" on, folder still there). */
export function workingProjects(): string[] {
  return (db.prepare('select name from projects where works = 1 and folder is not null').all() as { name: string }[])
    .map(r => r.name).filter(n => !!linkedFolder(n));
}

/** The git repository tasks for this project start from: its sandbox copy, else its real folder if tasks may work there. */
export function repoDir(project: string): string | null {
  const sandbox = join(PROJECTS_DIR, project);
  if (existsSync(join(sandbox, '.git'))) return sandbox;
  return worksHere(project) ? linkedFolder(project) : null;
}

/** Where every project's code is, a line each ("- shop-api: ~/shop-api"): what Claude needs to look in another project
 *  without searching the home folder for it (43 s in a test on 2026-12-23, and such a search can walk into ~/Desktop). */
export function projectFolders(): string {
  const linked = (db.prepare('select name from projects where folder is not null').all() as { name: string }[]).map(r => r.name);
  const sandbox = existsSync(PROJECTS_DIR) ? readdirSync(PROJECTS_DIR).filter(n => !n.startsWith('.') && existsSync(join(PROJECTS_DIR, n, '.git'))) : [];
  return [...new Set([...sandbox, ...linked])].sort()
    .flatMap(n => { const dir = repoDir(n) ?? linkedFolder(n); return dir ? [`- ${n}: ${short(dir)}`] : []; }).join('\n');
}

/** A real project of the developer's (not a sandbox copy): tasks there are held to stricter rules. */
export const isReal = (project: string) => !existsSync(join(PROJECTS_DIR, project, '.git')) && worksHere(project) && !!linkedFolder(project);

/** Secret files: the assessments (which run by themselves) never read them; with "Don't ask" off, a task asks first. */
export const SECRET = /(^|\/)(\.env[^/]*|[^/]*\.env(\.[^/]*)?|.*\.(pem|key|p12|keystore|jks)|id_(rsa|ed25519)[^/]*|\.npmrc|\.netrc|credentials[^/]*|secrets?[^/]*|[^/]*(service-account|firebase-adminsdk)[^/]*\.json|google-services\.json)$/i;

const DEVOS_DATA = realpathSync(DATA), DEVOS_FILES = join(DEVOS_DATA, 'files') + sep;
/** A path as Claude writes it ("src/a.ts", "~/Code/app", "../api"), from a folder. */
export const absPath = (from: string, path: string) => resolve(from, path.replace(/^~(?=\/|$)/, HOME));
const any = (re: RegExp, s: string) => new RegExp(re.source, 'i').test(s);   // the Mac's disk ignores case: ~/library is ~/Library
/** Why an assessment (read-only, run by itself on text from the CRM) can't look at a path, or null when it can. It may
 *  look anywhere on the Mac, in every project, except secrets, the places in the home folder
 *  that hold logins and settings, and folders where macOS asks on the Mac's screen first. `search`: a search from there
 *  down, so not the whole home folder either (it would walk into those). */
export function closedToAssess(from: string, path: string, search = false): string | null {
  const why = (p: string): string | null => {
    if (SECRET.test(p)) return 'secrets (.env, keys) stay unread';
    if (p.startsWith(DEVOS_FILES)) return null;   // what the developer attached to their own notes (files.ts)
    if (p === DEVOS_DATA || p.startsWith(DEVOS_DATA + sep)) return "DevOS's own data (its token and keys) stays unread";
    if (/^\/(Volumes|System\/Volumes)(\/|$)/i.test(p)) return 'other disks are not read here';
    if (search && (p === '/' || (HOME + sep).startsWith(p + sep))) return "that's too wide to search: name a project's folder";
    if (!p.startsWith(HOME + sep)) return null;
    const top = p.slice(HOME.length + 1).split(sep)[0];
    // A project's own folder there, once picked and allowed, is looked at like any other.
    if (any(PROTECTED, top) && !(!guardedTop(p) && [...linkedNames().keys()].some(f => p === f || p.startsWith(f + sep)))) return `macOS asks on the Mac's screen before any program reads ~/${top}`;
    return any(OFF, top) ? `~/${top} is where the Mac keeps settings and logins` : null;
  };
  const abs = absPath(from, path);
  const no = why(abs); if (no) return no;   // before touching it: even resolving a path in ~/Desktop can wait on the Mac's screen
  try { return why(realpathSync.native(abs)); } catch { return null; }   // where links lead, in the disk's own spelling
}

/** Which repository a folder belongs to: a git worktree belongs to its main checkout; a clone to its origin
 *  (owner/name). Read from the .git files, without running git. */
function repoKey(dir: string): { key: string; main: string | null; origin: string | null } {
  let gitDir = join(dir, '.git'), main: string | null = null;
  try {
    if (statSync(gitDir).isFile()) {   // a worktree: "gitdir: <main>/.git/worktrees/<name>"
      const g = readFileSync(gitDir, 'utf8').match(/gitdir:\s*(.+)/)?.[1]?.trim();
      const m = g?.match(/^(.*)\/\.git\/worktrees\/[^/]+$/);
      if (m) { main = m[1]; gitDir = join(main, '.git'); }
    }
  } catch {}
  let origin: string | null = null;
  try {
    const url = readFileSync(join(gitDir, 'config'), 'utf8').match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/)?.[1];
    if (url) origin = url.replace(/\.git$/, '').replace(/^.*[:/]([^/]+\/[^/]+)$/, '$1').toLowerCase();
  } catch {}
  return { key: origin ?? main ?? dir, main, origin };
}
/** Toolchains that are git repositories but not projects. */
const TOOLS = new Set(['flutter/flutter']);

/** Link every project folder on the Mac at once, with "Tasks can work here" on (asked 2026-12-16: "give all my projects
 *  access"). Folders that are copies of the same repository (the same origin) become one project: the folder named like
 *  the repository, else the one changed most recently. Folders already linked, and names already used by another
 *  folder, are left alone. A project with a sandbox copy is linked read-only (its tasks use the sandbox). */
export async function linkAll(): Promise<{ project: string; folder: string; works: boolean }[]> {
  const repos = await findRepos(true);   // newest first
  const linked = new Set((db.prepare('select folder from projects where folder is not null').all() as { folder: string }[]).map(r => r.folder));
  const groups = new Map<string, { path: string; name: string; abs: string; worktree: boolean }[]>();
  for (const r of repos) {
    const abs = r.path.startsWith('~') ? join(HOME, r.path.slice(1)) : r.path;
    const k = repoKey(abs);
    if (k.origin && TOOLS.has(k.origin)) continue;
    groups.set(k.key, [...(groups.get(k.key) ?? []), { ...r, abs, worktree: !!k.main }]);
  }
  const out: { project: string; folder: string; works: boolean }[] = [];
  for (const [key, members] of groups) {
    if (members.some(m => linked.has(m.abs))) continue;
    const repoName = key.includes('/') && !key.startsWith('/') ? key.split('/')[1] : '';
    const mains = members.filter(m => !m.worktree);   // a main checkout, not one of its worktrees
    const pick = mains.find(m => m.name.toLowerCase() === repoName) ?? mains[0] ?? members.find(m => m.name.toLowerCase() === repoName) ?? members[0];
    const name = pick.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    if (!name) continue;
    const taken = db.prepare('select folder from projects where name = ?').get(name) as { folder: string | null } | undefined;
    if (taken?.folder) continue;
    const works = !existsSync(join(PROJECTS_DIR, name, '.git'));
    try { linkFolder(name, pick.path, works); out.push({ project: name, folder: pick.path, works }); } catch {}
  }
  return out;
}

// Projects already linked inside a guarded folder: asked for again as DevOS starts, so they're there from the first
// request. Nothing is read (and nothing asked) when there are none.
await Promise.all([...new Set([...linkedNames().keys()].map(f => guardedName(topOf(f))).filter((n): n is string => !!n))].map(n => ask(n, 1500)));
