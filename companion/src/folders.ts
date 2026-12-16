// Real project folders (asked 2026-12-14: "Look in the code" may read a linked folder; asked 2026-12-16: tasks may
// work in one too). Linking makes a folder readable by the code chat, inside its fence (no secret files, git's read
// commands only). Only when the developer also turns on "Tasks can work here" do tasks run for it, each in its own git
// worktree on its own branch: the developer's checkout is touched only by a merge they tap, and nothing is ever pushed.
import { existsSync, realpathSync, statSync, type Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { PROJECTS_DIR } from './config.ts';

const HOME = realpathSync(homedir());
db.exec('create table if not exists projects (name text primary key, description text not null, updated_at text not null)');   // also made in ideas.ts; this may load first
const pcols = new Set((db.prepare('pragma table_info(projects)').all() as { name: string }[]).map(c => c.name));
if (!pcols.has('folder')) db.exec('alter table projects add column folder text');
if (!pcols.has('works')) db.exec('alter table projects add column works integer not null default 0');

/** Never offered or linked: system and secret places. */
const OFF = /^(Library|Applications|Pictures|Music|Movies|Public|\.Trash)$|^\./;
const short = (p: string) => p.startsWith(HOME) ? `~${p.slice(HOME.length)}` : p;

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

/** Link (or with null, unlink) a project to a folder on the Mac: a git repository inside the home folder. */
export function linkFolder(project: string, path: string | null, work = false) {
  if (!db.prepare('select 1 from projects where name = ?').get(project)) {
    db.prepare("insert into projects (name, description, updated_at, kind) values (?, '', ?, 'ideas')").run(project, now());
  }
  if (path == null || path === '') { db.prepare('update projects set folder = null, works = 0 where name = ?').run(project); emit(null, 'projects', {}); return null; }
  const abs = path.startsWith('~') ? join(HOME, path.slice(1)) : path;
  const top = abs.startsWith(HOME + sep) ? abs.slice(HOME.length + 1).split(sep)[0] : '';
  if (PROTECTED.test(top)) throw new Error(`macOS guards ~/${top}: DevOS doesn't read there. Move the project out of it to link it.`);   // before touching it
  let real: string; try { real = realpathSync(abs); } catch { throw new Error(`no folder at ${path}`); }
  if (!real.startsWith(HOME + sep)) throw new Error('only folders inside your home folder can be linked');
  const parts = real.slice(HOME.length + 1).split(sep);
  if (parts.some(part => OFF.test(part))) throw new Error('that folder can\'t be linked');
  if (PROTECTED.test(parts[0])) throw new Error(`macOS guards ~/${parts[0]}: DevOS doesn't read there. Move the project out of it to link it.`);
  if (!statSync(real).isDirectory() || !existsSync(join(real, '.git'))) throw new Error('pick a project folder (a git repository)');
  if (work && existsSync(join(PROJECTS_DIR, project, '.git'))) throw new Error(`${project} already has a sandbox copy that tasks work in`);
  db.prepare('update projects set folder = ?, works = ?, updated_at = ? where name = ?').run(real, work ? 1 : 0, now(), project);
  emit(null, 'projects', {});
  return short(real);
}

/** A project's linked folder, if it still exists. */
export function linkedFolder(project: string): string | null {
  const r = db.prepare('select folder from projects where name = ?').get(project) as { folder: string | null } | undefined;
  if (!r?.folder) return null;
  try { return realpathSync(r.folder); } catch { return null; }
}
export const linkedShort = (project: string) => { const f = linkedFolder(project); return f ? short(f) : null; };

/** Whether tasks may work in the project's linked folder. */
export const worksHere = (project: string) => !!(db.prepare('select works from projects where name = ?').get(project) as { works: number } | undefined)?.works;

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

/** A real project of the developer's (not a sandbox copy): tasks there are held to stricter rules. */
export const isReal = (project: string) => !existsSync(join(PROJECTS_DIR, project, '.git')) && worksHere(project) && !!linkedFolder(project);

/** Secret files: never read or changed by the code chat or by tasks. */
export const SECRET = /(^|\/)(\.env[^/]*|[^/]*\.env(\.[^/]*)?|.*\.(pem|key|p12|keystore|jks)|id_(rsa|ed25519)[^/]*|\.npmrc|\.netrc|credentials[^/]*|secrets?[^/]*|service-account[^/]*\.json|google-services\.json)$/i;
