// Run on phone (ADR 0017, asked 2026-12-19): `flutter run` from the Mac onto the developer's phone, anywhere the phone
// has Wi-Fi. The Mac's adb reaches the phone's wireless debugging at its Tailscale address through a link from DevOS's
// own Tailscale machine (tailnet.ts: listens on 127.0.0.1 only, dials only tailnet addresses); adb's pairing still
// decides who may connect. Flutter runs in machine mode, so the phone gets the state, the log, and Hot reload / Hot
// restart / Stop. When the link drops, flutter run ends but the app keeps running: DevOS re-links and re-attaches.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { existsSync, readFileSync, readdirSync, writeFileSync, rmSync, watch, type FSWatcher } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DATA } from './config.ts';
import { db, getTask } from './db.ts';
import { PROTECTED } from './folders.ts';
import { dialOut } from './tailnet.ts';

const run = promisify(execFile);
const HOME = homedir();
const inProtected = (dir: string) => dir.startsWith(HOME + '/') && PROTECTED.test(dir.slice(HOME.length + 1).split('/')[0]);
const short = (p: string) => p.replace(HOME, '~');

const find = (name: string, dirs: string[]) => [...(process.env.PATH ?? '').split(':'), ...dirs].filter(Boolean).map(d => join(d, name)).find(p => existsSync(p)) ?? null;
const SDK = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, `${HOME}/Library/Android/sdk`].find(d => d && existsSync(d)) ?? null;
export const ADB = process.env.DEVOS_ADB ? process.env.DEVOS_ADB : SDK && existsSync(`${SDK}/platform-tools/adb`) ? `${SDK}/platform-tools/adb` : find('adb', []) ?? 'adb';
// The companion's PATH (a LaunchAgent) has none of the shell's additions: look where Flutter is usually installed.
export const FLUTTER = () => find('flutter', [`${HOME}/Development/flutter/bin`, `${HOME}/development/flutter/bin`, `${HOME}/flutter/bin`,
  `${HOME}/fvm/default/bin`, '/opt/homebrew/bin', '/usr/local/bin']);

// ---- The link: the Mac's adb → the phone's wireless debugging, over the tailnet. ----
const LINK_PORT = Number(process.env.DEVOS_ADB_LINK_PORT ?? 8796);
/** Tests: a device adb has already (an emulator), so there is nothing to link. */
const DIRECT = process.env.DEVOS_ADB_SERIAL ?? null;
export const SERIAL = DIRECT ?? `127.0.0.1:${LINK_PORT}`;   // stays the same across re-links: Flutter's device id too
const LINK_FILE = `${DATA}phone-link.json`;
type Link = { host: string | null; port: number | null; state: 'none' | 'linking' | 'linked' | 'down'; error: string | null; at: string | null };
let link: Link = { host: null, port: null, state: 'none', error: null, at: null };
try { const l = JSON.parse(readFileSync(LINK_FILE, 'utf8')); link = { ...link, host: l.host, port: l.port }; } catch {}
export const phoneLink = () => link;

/** Where the phone says it is, when it connects (its port is another one each time wireless debugging is turned on). Null:
 *  it's off. Only remembered here: linking is for when there's something to do. Returns whether that is news. */
export function phoneIsAt(host: unknown, port: unknown): boolean {
  if (port == null) { off = true; return false; }
  if (!goodAddress(host, port)) throw new Error(BAD_ADDRESS);
  const news = off || link.host !== host || link.port !== port;
  off = false;
  if (link.host !== host || link.port !== port) keepAddress(host as string, port as number);
  return news;
}
let off = false;
export const debuggingOff = () => off;
const BAD_ADDRESS = "bad address: the phone's Tailscale address (100.x.y.z) and its wireless-debugging port";
const goodAddress = (host: unknown, port: unknown) => /^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(host)) && Number.isInteger(port) && Number(port) > 0 && Number(port) < 65536;
function keepAddress(host: string, port: number) {
  link.host = host; link.port = port;
  writeFileSync(LINK_FILE, JSON.stringify({ host, port }) + '\n', { mode: 0o600 });
}

/** adb sees the phone, linked again first when it doesn't. Null, or why not. */
export async function reachPhone(): Promise<string | null> {
  await linking;
  if (await adbState() === 'device') return null;
  if (DIRECT) return `adb doesn't see ${DIRECT}`;
  if (!link.host) return 'this Mac has never reached your phone over wireless debugging';
  try { await linkPhone(); } catch (e) { return (e as Error).message; }
  return link.state === 'linked' ? null : off ? 'it is off on your phone' : link.error ?? 'not linked';
}

/** A phone adb reaches: yours, or the one of somebody you help (guest.ts sets that one while it's linked). */
export type Device = { serial: string; name: string; reach: () => Promise<string | null>; off: () => boolean };
export const MINE: Device = { serial: SERIAL, name: 'your phone', reach: reachPhone, off: debuggingOff };
let theirs: Device | null = null;
export const setGuestDevice = (d: Device | null) => { theirs = d; };
export function device(guest = false): Device {
  if (guest && !theirs) throw new Error("no one else's phone is connected");
  return guest ? theirs! : MINE;
}

async function adbState(serial = SERIAL): Promise<string> {
  try { return (await run(ADB, ['-s', serial, 'get-state'], { timeout: 8000 })).stdout.trim(); } catch { return 'gone'; }
}

/** Link (or re-link) to the phone. host: its Tailscale address; port: its wireless-debugging port. Both come from
 *  the phone; without them, the last ones it sent. */
export async function linkPhone(host?: string, port?: number): Promise<Link> {
  if (host != null || port != null) {
    if (!goodAddress(host, port)) throw new Error(BAD_ADDRESS);
    keepAddress(host!, port!); off = false;
  }
  // One at a time: Run on phone, a run that reconnects and an install may all ask, and each starts by disconnecting adb.
  const p = linking.then(linkNow); linking = p.catch(() => {});
  return p;
}
let linking: Promise<unknown> = Promise.resolve(), linkedTo = '';
const answers = () => run(ADB, ['-s', SERIAL, 'shell', 'echo here'], { timeout: 5000 }).then(r => /here/.test(r.stdout), () => false);
async function linkNow(): Promise<Link> {
  if (!link.host || !link.port) throw new Error('no phone to link to yet: open Run on phone on the phone');
  const to = `${link.host}:${link.port}`;
  // Linked there already, and it answers: linking again would cut off what is using it.
  if (link.state === 'linked' && linkedTo === to && await answers()) return link;
  link.state = 'linking'; link.error = null;
  try {
    await dialOut('adb', to, LINK_PORT);
    await run(ADB, ['disconnect', SERIAL]).catch(() => {});   // a stale transport from the last link
    const { stdout } = await run(ADB, ['connect', SERIAL], { timeout: 30_000 });
    if (!/connected to/.test(stdout)) throw new Error(stdout.trim() || 'adb did not connect');
    const st = await waitState(['device', 'unauthorized'], 10_000);
    if (st === 'unauthorized') throw new Error('the phone has not allowed this Mac: pair it once in Wireless debugging (adb pair)');
    if (st !== 'device') throw new Error(`adb sees the phone as ${st}: is Wireless debugging on, and its port ${link.port}?`);
    link.state = 'linked'; link.at = new Date().toISOString(); linkedTo = to;
  } catch (e) {
    link.state = 'down';
    const m = (e as Error).message;
    link.error = /cannot connect|Connection refused|failed to connect|timed out|no answer/i.test(m)
      ? `can't reach the phone's wireless debugging at port ${link.port}: is it on? (its port changes each time it's turned on)` : m;
  }
  return link;
}
async function waitState(want: string[], ms: number) {
  const end = Date.now() + ms; let st = '';
  while (Date.now() < end) { st = await adbState(); if (want.includes(st)) return st; await sleep(700); }
  return st;
}
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ---- Flutter projects. ----
export function isFlutter(dir: string) {
  try { return /\n\s*flutter:\s*\n\s*sdk:\s*flutter/.test(readFileSync(join(dir, 'pubspec.yaml'), 'utf8')) && existsSync(join(dir, 'android')); } catch { return false; }
}
export function packageOf(dir: string): string | null {
  for (const f of ['android/app/build.gradle.kts', 'android/app/build.gradle']) {
    try { const m = readFileSync(join(dir, f), 'utf8').match(/applicationId\s*=?\s*["']([\w.]+)["']/); if (m) return m[1]; } catch {}
  }
  return null;
}
/** Flutter apps (with an Android part): linked projects first, then apps found in the home folder and ~/Code that no
 *  project links (2026-12-19: the developer's apps had projects without folders). Desktop, Documents, Downloads,
 *  Library and hidden folders are never looked into: macOS would stop the companion with a privacy prompt. */
type FlutterApp = { project: string; folder: string; path: string; package: string | null; linked: boolean };
export function flutterProjects(): FlutterApp[] {
  const rows = db.prepare('select name, folder from projects where folder is not null order by name').all() as { name: string; folder: string }[];
  const linked = rows.filter(r => !inProtected(r.folder) && existsSync(r.folder) && isFlutter(r.folder))
    .map(r => ({ project: r.name, folder: short(r.folder), path: r.folder, package: packageOf(r.folder), linked: true }));
  const seen = new Set(linked.map(a => a.path));
  const found: FlutterApp[] = [];
  for (const base of [HOME, `${HOME}/Code`]) {
    let names: string[] = []; try { names = readdirSync(base); } catch {}
    for (const n of names.sort()) {
      if (n.startsWith('.') || PROTECTED.test(n) || /^(Library|Applications|Movies|Music|Pictures|Public)$/.test(n)) continue;
      const d = `${base}/${n}`;
      if (!seen.has(d) && isFlutter(d)) { seen.add(d); found.push({ project: n, folder: short(d), path: d, package: packageOf(d), linked: false }); }
    }
  }
  return [...linked, ...found];
}

// ---- The run. One at a time: there's one phone. ----
type Line = { n: number; at: string; kind: 'app' | 'tool' | 'error'; text: string };
type State = 'starting' | 'building' | 'installing' | 'running' | 'reloading' | 'reconnecting' | 'stopped' | 'failed';
type Run = { id: string; project: string | null; task_id: string | null; folder: string; package: string | null;
  guest?: string | null;   // on somebody else's phone: whose
  state: State; message: string | null; mode: 'run' | 'attach'; started_at: string; ready_at: string | null;
  reload_on_save: boolean; last_reload: { full: boolean; ok: boolean; ms: number; message: string; at: string } | null };
let cur: Run | null = null;
let proc: ChildProcess | null = null, appId = '', stopRequested = false, watcher: FSWatcher | null = null;
const log: Line[] = []; let lineNo = 0;
const waits = new Map<number, (m: any) => void>(); let rid = 0;
let attachWait: ((ok: boolean) => void) | null = null;   // reattach() waiting for flutter attach to find the app

export const phoneRun = () => cur && { ...cur, log_next: lineNo + 1 };
export function runLog(since = 0) { return { lines: log.filter(l => l.n >= since), next: lineNo + 1 }; }
function add(kind: Line['kind'], text: string) {
  for (const t of text.replace(/\s+$/, '').split('\n')) {
    log.push({ n: ++lineNo, at: new Date().toISOString(), kind, text: t.slice(0, 2000) });
  }
  if (log.length > 800) log.splice(0, log.length - 800);
}
const RUN_FILE = `${DATA}phone-run.json`;
function set(state: State, message: string | null = null) {
  if (!cur) return;
  cur.state = state; cur.message = message;
  // Kept while it runs, so a companion restart re-attaches instead of losing the app (restoreRun).
  try {
    if (state === 'stopped' || state === 'failed') rmSync(RUN_FILE, { force: true });
    else { const { id, project, task_id, folder, package: pkg, guest, reload_on_save, started_at } = cur;
      writeFileSync(RUN_FILE, JSON.stringify({ id, project, task_id, folder, package: pkg, guest, reload_on_save, started_at }) + '\n', { mode: 0o600 }); }
  } catch {}
}

/** The folder a request from the phone means: a project's, a task's copy of it (its change, before merging), or an app no
 *  project links. */
export function flutterFolder(o: { project?: string; task_id?: string; folder?: string }): { folder: string; project: string | null; task_id: string | null } {
  let folder: string | null, project: string | null = o.project ?? null, task_id: string | null = null;
  if (o.folder) {   // an app no project links: only one Run on phone found itself (never any path the phone sends)
    const a = flutterProjects().find(x => !x.linked && x.path === o.folder);
    if (!a) throw new Error('not one of the Flutter apps DevOS found');
    folder = a.path; project = a.project;
  } else if (o.task_id) {
    const t = getTask(o.task_id); if (!t) throw new Error('unknown task');
    folder = t.worktree ?? t.folder; project = t.project; task_id = t.worktree ? o.task_id : null;
  } else {
    folder = (db.prepare('select folder from projects where name = ?').get(project) as { folder: string | null } | undefined)?.folder ?? null;
  }
  if (!folder || !existsSync(folder)) throw new Error(o.task_id ? "the task's copy of the project is gone" : 'that project has no folder on the Mac');
  if (inProtected(folder)) throw new Error(`${short(folder)} is inside a folder macOS guards (Desktop, Documents, Downloads): DevOS stays out of it`);
  if (!isFlutter(folder)) throw new Error(`${short(folder)} isn't a Flutter app with an Android part`);
  return { folder, project, task_id };
}

/** Start the app on the phone: a project's folder, or a task's copy of it. */
export async function startRun(o: { project?: string; task_id?: string; folder?: string; guest?: boolean }) {
  const { folder, project, task_id } = flutterFolder(o), on = device(o.guest);
  const pkg = packageOf(folder);
  // flutter run replaces an app signed differently by uninstalling it: here, the DevOS app you're using.
  if (pkg === 'dev.devos.devos_phone') throw new Error("that's DevOS's own phone app: running it from DevOS would replace the app you're using");
  if (!FLUTTER()) throw new Error("Flutter isn't installed where DevOS can find it");
  await stopRun();
  if (o.guest) { const no = await on.reach(); if (no) throw new Error(no); }
  else if (link.state !== 'linked' || await adbState() !== 'device') { await linkPhone(); if (link.state !== 'linked') throw new Error(link.error ?? 'not linked'); }
  log.length = 0;
  cur = { id: Math.random().toString(16).slice(2, 10), project, task_id, folder, package: pkg, guest: o.guest ? on.name : null, state: 'starting', message: null, mode: 'run',
    started_at: new Date().toISOString(), ready_at: null, reload_on_save: cur?.reload_on_save ?? true, last_reload: null };
  add('tool', `$ flutter run -d ${on.serial}  (in ${short(folder)}${task_id ? ", the task's copy" : ''}${o.guest ? `, on ${on.name}` : ''})`);
  launch('run');
  watchFiles();
  return phoneRun()!;
}

function launch(mode: 'run' | 'attach') {
  if (!cur) return;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v != null && !/^(DEVOS_|CLAUDE|ANTHROPIC)/.test(k)) env[k] = v;
  const fl = FLUTTER()!;
  env.PATH = [...new Set([dirname(fl), dirname(process.execPath), SDK ? `${SDK}/platform-tools` : '', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].filter(Boolean).join(':') + `:${env.PATH ?? ''}`;
  if (SDK) env.ANDROID_HOME ??= SDK;
  cur.mode = mode; stopRequested = false; appId = '';
  const p = spawn(fl, [mode, '--machine', '-d', runsOn()?.serial ?? SERIAL], { cwd: cur.folder, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  proc = p;
  createInterface({ input: p.stdout! }).on('line', line => { if (proc === p) onLine(line); });
  createInterface({ input: p.stderr! }).on('line', l => { if (proc === p && l.trim() && !/retrieving device properties|adb: device .* not found|^$/.test(l)) add('error', l); });
  p.on('error', e => { if (proc === p) { add('error', e.message); set('failed', e.message); } });
  p.on('exit', code => { if (proc === p) { proc = null; void ended(code); } });
}

function onLine(line: string) {
  if (!line.startsWith('[{')) {
    // The app's logcat lines: its own prints (tag flutter), and errors of any tag (a crash is E/AndroidRuntime). The
    // rest (graphics, input, window manager) is Android's chatter (2026-12-19: dozens of lines per start).
    const m = line.match(/^([VDIWEF])\/([^(]+?)\s*\(\s*\d+\):\s?(.*)$/);
    if (m) { if (m[2] === 'flutter') add(m[1] === 'E' || m[1] === 'F' ? 'error' : 'app', m[3]); else if (m[1] === 'E' || m[1] === 'F') add('error', `${m[2]}: ${m[3]}`); return; }
    if (line.trim()) add('tool', line);
    return;
  }
  let msgs: any[]; try { msgs = JSON.parse(line); } catch { add('tool', line); return; }
  for (const m of msgs) {
    if (m.id != null) { waits.get(m.id)?.(m); waits.delete(m.id); continue; }
    const p = m.params ?? {};
    switch (m.event) {
      case 'app.start': appId = p.appId; break;
      case 'app.progress':
        if (p.message) {
          add('tool', p.message);
          if (cur?.state !== 'running' && cur?.state !== 'reloading') {
            if (/Gradle|Building|assemble/i.test(p.message)) set('building');
            else if (/Installing/i.test(p.message)) set('installing');
          }
        }
        break;
      case 'app.started':
        if (cur) { set('running'); cur.ready_at = new Date().toISOString(); }
        attachWait?.(true); attachWait = null;
        break;
      case 'app.log': add(p.error ? 'error' : 'app', String(p.log ?? '')); break;
      case 'daemon.logMessage': if (p.level !== 'status' || /error|fail/i.test(p.message)) add(p.level === 'error' ? 'error' : 'tool', String(p.message ?? '')); break;
      case 'app.stop': if (p.error) add('error', String(p.error)); break;
    }
  }
}

/** flutter ended. Stopped from here: done. While building: failed. Otherwise the phone went away (or the app was
 *  closed): re-link, and re-attach if the app still runs. */
async function ended(code: number | null) {
  if (!cur) return;
  const w = attachWait; attachWait = null;
  if (stopRequested) { w?.(false); set('stopped', 'Stopped'); return; }
  if (w) { w(false); return; }   // an attach that didn't take: reattach() tries again
  if (cur.state !== 'running' && cur.state !== 'reloading' && cur.state !== 'reconnecting') {
    const errs = log.filter(l => l.kind === 'error').slice(-1)[0]?.text;
    set('failed', `flutter ${cur.mode} ended (${code})${errs ? `: ${errs.slice(0, 200)}` : ''}`); return;
  }
  set('reconnecting', 'The connection to the phone dropped: reconnecting');
  add('tool', `DevOS: flutter ${cur.mode} ended (${code}); reconnecting to the phone`);
  await reattach();
}

/** The phone the run is on. Null: somebody else's, and that session is over. */
const runsOn = () => { try { return device(!!cur?.guest); } catch { return null; } };

/** Link again and attach to the app still running on the phone (no build, no install). */
async function reattach() {
  if (!cur) return;
  const runId = cur.id;
  for (let i = 0; i < 24 && cur?.id === runId && !stopRequested; i++) {
    const on = runsOn(); if (!on) { set('stopped', `${cur.guest} isn't connected any more`); return; }
    if (await adbState(on.serial) !== 'device') await (cur.guest ? on.reach() : linkPhone());
    if (await adbState(on.serial) === 'device') {
      const alive = cur.package ? (await run(ADB, ['-s', on.serial, 'shell', 'pidof', cur.package]).then(r => r.stdout.trim(), () => '')) : 'unknown';
      if (!alive) { set('stopped', 'The app was closed on the phone'); add('tool', 'DevOS: the app is no longer running on the phone'); return; }
      if (cur?.id !== runId || cur.state !== 'reconnecting') return;   // stopped meanwhile
      add('tool', 'DevOS: linked again; re-attaching to the running app (no reinstall)');
      const ok = await new Promise<boolean>(res => {
        attachWait = res; launch('attach');
        setTimeout(() => { if (attachWait === res) { attachWait = null; res(false); } }, 90_000);
      });
      if (ok) return;
      abandon();
    }
    await sleep(5000);
  }
  if (cur?.id === runId && cur.state === 'reconnecting') set('failed', link.error ?? "Couldn't reach the phone again: is Wireless debugging still on? Open Run on phone on the phone to relink.");
}

function call(method: string, params: any, ms = 60_000): Promise<any> {
  return new Promise((res, rej) => {
    if (!proc?.stdin?.writable) return rej(new Error('nothing is running'));
    const id = ++rid; const t = setTimeout(() => { waits.delete(id); rej(new Error(`${method}: no answer in ${ms / 1000} s`)); }, ms);
    waits.set(id, m => { clearTimeout(t); m.error ? rej(new Error(String(m.error?.message ?? m.error))) : res(m.result); });
    proc.stdin.write(JSON.stringify([{ id, method, params }]) + '\n');
  });
}

let reloading = false;
/** Hot reload (keeps the app's state) or hot restart (full: starts it over). */
export async function reload(full = false) {
  if (!cur || (cur.state !== 'running' && cur.state !== 'reloading') || !appId) throw new Error('the app is not running');
  if (reloading) throw new Error('a reload is already running');
  reloading = true; set('reloading'); const s = Date.now();
  try {
    const r = await call('app.restart', { appId, fullRestart: full, pause: false, reason: 'manual' }, full ? 120_000 : 60_000);
    const ok = (r?.code ?? 0) === 0;
    cur.last_reload = { full, ok, ms: Date.now() - s, message: String(r?.message ?? '') || (full ? 'Restarted' : 'Reloaded'), at: new Date().toISOString() };
    add(ok ? 'tool' : 'error', `${full ? 'Hot restart' : 'Hot reload'}: ${cur.last_reload.message} (${(cur.last_reload.ms / 1000).toFixed(1)} s)`);
    return cur.last_reload;
  } catch (e) {
    cur.last_reload = { full, ok: false, ms: Date.now() - s, message: (e as Error).message, at: new Date().toISOString() };
    add('error', `${full ? 'Hot restart' : 'Hot reload'} failed: ${(e as Error).message}`);
    return cur.last_reload;
  } finally { reloading = false; if (cur?.state === 'reloading') set('running'); }
}

/** Reload on save, as the IDE does: Dart files under lib/ (Claude's edits too), half a second after the last change. */
function watchFiles() {
  watcher?.close(); watcher = null;
  if (!cur) return;
  let t: NodeJS.Timeout | null = null; const runId = cur.id;
  try {
    watcher = watch(join(cur.folder, 'lib'), { recursive: true }, (_e, f) => {
      if (!f || !String(f).endsWith('.dart') || !cur?.reload_on_save || cur.id !== runId) return;
      if (t) clearTimeout(t);
      t = setTimeout(() => { if (cur?.state === 'running') { add('tool', `DevOS: ${f} changed: hot reload`); void reload(false); } }, 600);
    });
  } catch {}
}
export function setReloadOnSave(on: boolean) { if (cur) cur.reload_on_save = on; return phoneRun(); }

/** Let go of flutter without it counting as an end (no reconnect, no "stopped"). */
function abandon() {
  const p = proc; proc = null;
  if (p?.pid) { try { process.kill(-p.pid, 'SIGTERM'); } catch {} setTimeout(() => { try { process.kill(-p.pid!, 'SIGKILL'); } catch {} }, 4000); }
}
function killGroup() {
  const p = proc; if (!p?.pid) return;
  try { process.kill(-p.pid, 'SIGTERM'); } catch {}
  setTimeout(() => { try { process.kill(-p.pid!, 'SIGKILL'); } catch {} }, 4000);
}
/** Stop: ends the app on the phone and flutter on the Mac. */
export async function stopRun() {
  watcher?.close(); watcher = null;
  if (!cur || !proc) { if (cur && !['stopped', 'failed'].includes(cur.state)) { stopRequested = true; set('stopped', 'Stopped'); } return; }
  stopRequested = true;
  if (appId) await call(cur.mode === 'run' ? 'app.stop' : 'app.detach', { appId }, 15_000).catch(() => {});
  if (cur.mode === 'attach' && cur.package) await run(ADB, ['-s', runsOn()?.serial ?? SERIAL, 'shell', 'am', 'force-stop', cur.package]).catch(() => {});
  await sleep(500); killGroup(); set('stopped', 'Stopped');
}

/** The companion started: a run that was going when it stopped is picked up again (the app kept running). */
export function restoreRun() {
  let saved: any; try { saved = JSON.parse(readFileSync(RUN_FILE, 'utf8')); } catch { return; }
  if (!saved?.folder || !existsSync(saved.folder)) { rmSync(RUN_FILE, { force: true }); return; }
  cur = { ...saved, state: 'reconnecting', message: 'DevOS restarted: re-attaching to the app', mode: 'attach', ready_at: null, last_reload: null };
  add('tool', 'DevOS: the companion restarted; re-attaching to the app on the phone');
  watchFiles();
  setTimeout(() => void reattach(), 5000);   // the Tailscale helper starts first
}

/** The companion is stopping: flutter goes with it (the app stays on the phone). */
export function killRun() { watcher?.close(); abandon(); }   // the saved run stays, for restoreRun

/** The run's recent log, for Claude: the task's own run sends it as a follow-up. */
export function logForClaude(lines = 80) {
  return log.slice(-lines).map(l => `${l.kind === 'error' ? '! ' : ''}${l.text}`).join('\n');
}
