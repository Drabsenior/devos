// Finished work that still needs a step from the developer before they have it (asked 2026-12-28, ADR 0029): a build in any
// project whose changes aren't kept (merged) yet, and DevOS's own apps when their code is newer than what is installed
// (apps.ts). One list, on the phone and the Mac, each with the button that does the step; and a reminder that comes back,
// less and less often, until it's done or put off. Worked out from the tasks, git and the files: no model.
import { execFile } from 'node:child_process';
import { db, now, getTask, batchGoing, type Task } from './db.ts';
import { emit, subscribe } from './events.ts';
import { notify } from './push.ts';
import { repoDir } from './folders.ts';
import { installApp } from './phoneapps.ts';
import { isFlutter } from './phonerun.ts';
import { merge } from './review.ts';
import { fixingClash } from './nextstep.ts';
import { tellWaiting, type StillWaiting } from './manager.ts';
import { outOfQuiet } from './ideas.ts';
import { APPS, appView, devosProject, install, installing, isDevos, look, lookAtMacApp, merged, onArrived, onInstalled, serviceChanged, settled, startApps, type AppView } from './apps.ts';

// since: when it began to wait; told: how many reminders; next_at: the next one; later_until: put off by the developer.
db.exec(`create table if not exists waiting (key text primary key, since text not null, told integer not null default 0, next_at text not null, later_until text)`);
type Row = { key: string; since: string; told: number; next_at: string; later_until: string | null };
const rows = () => db.prepare('select * from waiting').all() as Row[];
const INSTALL = 'install';
const at = (ms: number) => new Date(ms).toISOString();

// ---- Builds to keep: can their branch be merged? ----

export type MergeState = { merge: 'ready' | 'conflict' | 'nothing'; base: string; conflicts: string[] };
const git = (cwd: string, args: string[]) => new Promise<{ code: number; out: string }>(done =>
  execFile('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 20_000, maxBuffer: 16 << 20 }, (e, out) => done({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: String(out) })));

const known = new Map<string, { tips: string; state: MergeState }>();   // by task: asked again only when a branch moved
/** Read-only. Null: git can't say (the project's folder, the copy or the branch is gone). */
async function mergeState(t: Task): Promise<MergeState | null> {
  const repo = repoDir(t.project); if (!repo || !t.branch || !t.worktree) return null;
  const base = t.base_branch ?? (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim();
  const both = await git(repo, ['rev-parse', `refs/heads/${base}`, `refs/heads/${t.branch}`]); if (both.code) return null;
  const was = known.get(t.id); if (was?.tips === both.out) return was.state;
  const ahead = await git(repo, ['rev-list', '--count', `${base}..${t.branch}`]); if (ahead.code) return null;
  let state: MergeState = { merge: 'nothing', base, conflicts: [] };
  if (Number(ahead.out) === 0) { if ((await git(t.worktree, ['status', '--porcelain'])).out.trim()) state.merge = 'ready'; }   // left uncommitted: merging commits it first
  else {
    const m = await git(repo, ['merge-tree', '--write-tree', '--name-only', base, t.branch]);
    if (m.code !== 0 && m.code !== 1) return null;
    state = m.code === 0 ? { merge: 'ready', base, conflicts: [] } : { merge: 'conflict', base, conflicts: m.out.split('\n\n')[0].split('\n').slice(1).filter(Boolean) };
  }
  known.set(t.id, { tips: both.out, state });
  return state;
}

export type Step = { key: string; task_id: string; project: string; title: string; at: string; devos: boolean; later: boolean; phone_app?: boolean; fixing?: boolean } & MergeState;
let steps: Omit<Step, 'later'>[] = [];
const title = (prompt: string) => { const l = (prompt.split('\n').map(x => x.replace(/^[\s\-*•#]+/, '').trim()).find(Boolean) ?? 'A build').replace(/\s+/g, ' '); return l.length > 110 ? `${l.slice(0, 109).trimEnd()}…` : l; };

/** One of their own Flutter apps, that the Mac can put on their phone. */
const phoneApp = (project: string) => { const r = repoDir(project); return !!r && !isDevos(project) && isFlutter(r); };

async function lookAtBuilds() {
  const out: typeof steps = [];
  for (const t of db.prepare("select * from tasks where done_at is null and status in ('done', 'running', 'waiting_approval', 'queued', 'paused_offline', 'paused') and worktree is not null and branch is not null order by updated_at desc").all() as Task[]) {
    const fixing = fixingClash(t);
    if (t.status !== 'done' && !fixing) continue;
    if (batchGoing(t.id)) continue;   // its batch reports once, when it ends; until then nothing in it is merged
    const s = await mergeState(t).catch(() => null);
    if (!s || (s.merge === 'nothing' && !fixing)) continue;
    out.push({ key: `task:${t.id}`, task_id: t.id, project: t.project, title: title(t.prompt), at: t.updated_at, devos: isDevos(t.project), ...(phoneApp(t.project) ? { phone_app: true } : {}), ...s, ...(fixing ? { fixing } : {}) });
  }
  steps = out.filter(s => { const t = getTask(s.task_id)!; return s.fixing ? fixingClash(t) : t.status === 'done'; });   // merged, continued or finished while git was being asked
  for (const id of [...known.keys()]) if (!out.some(s => s.task_id === id)) known.delete(id);
}

// ---- The list ----

let ready = false;   // the apps' code is settled: shown before it's built, never while someone is still changing it
const waitingApps = () => APPS.map(appView).filter((v): v is AppView => !!v && (v.state === 'old' ? ready : v.state !== 'current'));

const later = (r: Row | undefined, nowMs = Date.now()) => !!r?.later_until && Date.parse(r.later_until) > nowMs;
export function waitingView() {
  const by = new Map(rows().map(r => [r.key, r]));
  const project = devosProject(), apps = project ? waitingApps() : [];
  const list: Step[] = steps.map(s => ({ ...s, later: later(by.get(s.key)) }));
  const inst = project && (apps.length || serviceChanged()) ? { key: INSTALL, project, apps, building: installing(), service: serviceChanged(),
    since: by.get(INSTALL)?.since ?? null, later: later(by.get(INSTALL)) } : null;
  return { steps: list, install: inst, count: list.filter(s => !s.later && !s.fixing).length + (inst && apps.length && !inst.later ? 1 : 0) };
}

// ---- Reminders ----

const H = 3_600_000;
/** After it was told n times: 4 hours later, then daily, and weekly after a week. */
const again = (told: number) => (told <= 1 ? 4 * H : told < 8 ? 24 * H : 7 * 24 * H);
const APP_NAME = { mac: 'Mac app', phone: 'phone app' };
export const appNames = (l: { app: 'mac' | 'phone' }[]) => l.map(a => APP_NAME[a.app]).join(' and ');

function installLine(apps: AppView[]): string {
  const of = (...s: AppView['state'][]) => apps.filter(a => s.includes(a.state));
  const old = of('old'), failed = of('failed');
  return [old.length ? `DevOS has changes your ${appNames(old)} ${old.length === 1 ? "doesn't" : "don't"} have yet. Install them?` : '',
    failed.length ? `the new ${appNames(failed)} couldn't be built` : '',
    of('restart').length ? 'the new Mac app is ready: restart DevOS on the Mac' : '', of('ready').length ? `the new phone app is ready: open DevOS on your phone to install it${of('ready')[0].put ? ` (${of('ready')[0].put})` : ''}` : '',
  ].filter(Boolean).join('; ').replace(/^./, c => c.toUpperCase());
}

/** By name, so the notification says what it's about: '"Bigger buttons" (shop) and "New logo" (shop) are built but not merged.' */
function buildsLine(l: { title: string; project: string }[]): string {
  if (!l.length) return '';
  const name = (s: { title: string; project: string }) => `"${s.title.length > 48 ? `${s.title.slice(0, 47).trimEnd()}…` : s.title}" (${s.project})`;
  const names = l.slice(0, 2).map(name), more = l.length - names.length;
  return `${more ? `${names.join(', ')} and ${more} more` : names.join(' and ')} ${l.length === 1 ? 'is' : 'are'} built but not merged.`;
}

/** Keep the rows in step with what waits, then tell the developer about everything whose time has come, in one notification. */
export async function remind(nowMs = Date.now()): Promise<string | null> {
  const apps = devosProject() ? waitingApps().filter(a => a.state !== 'building') : [];
  const have = new Map(rows().map(r => [r.key, r]));
  const wait = new Map<string, string>(steps.filter(s => !s.fixing).map(s => [s.key, s.at]));
  if (apps.length) wait.set(INSTALL, at(nowMs)); else if (installing()) wait.set(INSTALL, have.get(INSTALL)?.since ?? at(nowMs));
  for (const k of have.keys()) if (!wait.has(k)) { db.prepare('delete from waiting where key = ?').run(k); have.delete(k); }
  // A finished build already sent "a task finished": reminded an hour on. Nothing has said yet that an app is behind.
  for (const [k, since] of wait) if (!have.has(k)) {
    const r: Row = { key: k, since, told: 0, next_at: at(k === INSTALL ? nowMs : Date.parse(since) + H), later_until: null };
    db.prepare('insert into waiting (key, since, told, next_at) values (?, ?, 0, ?)').run(k, since, r.next_at); have.set(k, r);
  }
  if (outOfQuiet(nowMs) !== nowMs) return null;
  const can = [...have.values()].filter(r => !later(r, nowMs) && (r.key !== INSTALL || apps.length));
  if (!can.some(r => Date.parse(r.next_at) <= nowMs)) return null;
  // The ones that would come within half a day come along, so they don't arrive one by one through the day.
  const due = can.filter(r => Date.parse(r.next_at) <= nowMs + (r.told ? 12 * H : 0));
  for (const r of due) db.prepare('update waiting set told = told + 1, next_at = ?, later_until = null where key = ?').run(at(nowMs + again(r.told + 1)), r.key);
  const builds = steps.filter(s => due.some(r => r.key === s.key));
  const install = due.some(r => r.key === INSTALL) ? installLine(apps) : '';
  const text = [install && !/[.?]$/.test(install) ? `${install}.` : install, buildsLine(builds)].filter(Boolean).join(' ');
  const per = new Map<string, StillWaiting>();
  const of = (p: string) => per.get(p) ?? per.set(p, { project: p, builds: [] }).get(p)!;
  for (const s of builds) of(s.project).builds.push({ title: s.title, clash: s.merge === 'conflict' });
  if (install) of(devosProject()!).install = install;
  try { tellWaiting([...per.values()]); } catch (e) { console.error(`[waiting] manager: ${(e as Error).message}`); }
  await notify('DevOS', text, { screen: 'waiting' }, 'waiting', 'loud').catch(e => console.error(`[waiting] push: ${(e as Error).message}`));
  return text;
}

// ---- What the developer taps ----

/** Keep a finished build: merge it, and for DevOS's own project build and install the apps it changed. Another Flutter app
 *  is built and put on the phone only when asked for (`andInstall` true): older apps' Keep doesn't say so. */
export async function keep(taskId: string, andInstall?: boolean) {
  const t = getTask(taskId); if (!t) throw new Error('unknown task');
  if (batchGoing(taskId)) throw new Error('its batch is still running: keep it when the batch has ended');
  await merge(taskId);
  steps = steps.filter(s => s.task_id !== taskId);
  let apps: string[] = [], not: string | null = null;
  if (isDevos(t.project)) { merged(); ready = true; if (andInstall !== false) apps = install(); }
  else if (andInstall && phoneApp(t.project)) not = await installMerged(t).then(() => null, e => (e as Error).message);
  void refresh();
  return { installing: apps, not_installed: not, ...waitingView() };
}

/** Build what is in the project's folder now, if that is what was merged into. */
async function installMerged(t: Task) {
  const repo = repoDir(t.project)!, on = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim();
  if (t.base_branch && on !== t.base_branch) throw new Error(`merged into ${t.base_branch}, but its folder is on ${on}: nothing was installed`);
  installApp({ project: t.project });
}

/** Not now: back tomorrow morning. */
export function putOff(key: string) {
  const d = new Date(Date.now() + 24 * H); d.setHours(9, 0, 0, 0);
  const r = db.prepare('update waiting set later_until = ?, next_at = ? where key = ?').run(at(d.getTime()), at(d.getTime()), key);
  if (!r.changes) throw new Error("that isn't waiting any more");
  emit(null, 'waiting', {});
  return waitingView();
}

// ---- Keeping it up to date ----

let last = '', running: Promise<void> | null = null, more = false;
/** Look at everything again; phones hear about it when something changed. */
export function refresh(): Promise<void> {
  if (running) { more = true; return running; }
  return running = (async () => {
    do {
      more = false;
      await lookAtBuilds(); look(); await lookAtMacApp(); ready = settled();
      await remind();
      const v = JSON.stringify(waitingView());
      if (v !== last) { last = v; emit(null, 'waiting', {}); }
    } while (more);
  })().catch(e => console.error(`[waiting] ${(e as Error).message}`)).finally(() => { running = null; });
}

const ARRIVED = 'Your phone has the new DevOS now.';
const tellArrived = () => void notify('DevOS', ARRIVED, { screen: 'waiting' }, 'waiting', 'quiet').catch(() => {});

export function startWaiting() {
  startApps(); onArrived(tellArrived);
  // Built: the phone's part is a tap on the phone, the Mac's a restart. Said at once, whatever the hour: they asked for it.
  onInstalled(apps => {
    const text = installLine(apps.filter(a => a.state !== 'current' && a.state !== 'old'));
    const there = apps.some(a => a.app === 'phone' && a.state === 'current');
    if (text) void notify('DevOS', there ? `${ARRIVED} ${text}` : text, { screen: 'waiting' }, 'waiting', 'loud').catch(() => {});
    else if (there) tellArrived();
    db.prepare('update waiting set told = 1, next_at = ?, later_until = null where key = ?').run(at(Date.now() + again(1)), INSTALL);
  });
  let soon: NodeJS.Timeout | undefined;
  const status = new Map<string, string>();
  subscribe(e => {
    const t = e.data as Task | null;
    if (e.kind === 'merged' && e.task_id && isDevos(getTask(e.task_id)?.project ?? '')) merged();   // from the changes page too
    else if (e.kind !== 'task' || !t?.id || status.get(t.id) === t.status) return;
    if (t?.id) status.set(t.id, t.status);
    clearTimeout(soon); soon = setTimeout(() => void refresh(), 2_000); soon.unref();   // once its last changes are committed
  });
  setTimeout(() => void refresh(), 15_000).unref();
  setInterval(() => void refresh(), 60_000).unref();
}
