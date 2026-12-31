// DevOS's own apps, the phone's and the Mac's: which version each one runs, whether the code has changed since, and
// building and installing the new one (asked 2026-12-28: "it's been a while, that task just finished, but I haven't seen
// the UI updated", ADR 0029). A version is a fingerprint of the app's source files as they are on disk, compiled into the
// app (DEVOS_BUILD), which tells it to the Mac when it connects. So it also covers work nobody committed yet, and
// committing it later doesn't make the app look old again.
// The Mac app is built in place, where the developer opens it from. The phone's is put on it by the Mac itself, over
// wireless debugging (phoneput.ts, asked 2026-12-31); when that can't, the phone fetches it from here and Android asks.
// The companion itself isn't restarted from here (that ends whatever runs): it's only said when its code has changed.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DATA, PORT, macEnv, token } from './config.ts';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { repoDir, workingProjects } from './folders.ts';
import { liveSessions } from './live.ts';
import { FLUTTER, phoneIsAt } from './phonerun.ts';
import { putOnPhone } from './phoneput.ts';

export type App = 'mac' | 'phone';
export const APPS: App[] = ['mac', 'phone'];
const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
/** DevOS's own code: the checkout this companion runs from. */
export const ROOT = real(process.env.DEVOS_SELF ?? new URL('../../', import.meta.url).pathname);
export const isDevos = (project: string) => { const r = repoDir(project); return !!r && real(r) === ROOT; };
export const devosProject = () => workingProjects().find(isDevos) ?? null;

export const DIR = `${DATA}apps/`;
export const PHONE_APP = 'dev.devos.devos_phone';
export const APK = `${DIR}devos-phone.apk`;
const BUNDLE = join(ROOT, 'phone/build/macos/Build/Products/Release/DevOS.app');
const BEFORE = `${DIR}DevOS.app.before`;   // the Mac app as it was, while the new one is built over it

// ---- Fingerprints ----

const PARTS: Record<App | 'service', string[]> = {
  mac: ['phone/lib', 'phone/pubspec.yaml', 'phone/macos'],
  phone: ['phone/lib', 'phone/pubspec.yaml', 'phone/android'],
  service: ['companion/src', 'companion/package.json', 'companion/tailnet'],
};
/** Written by the build itself: counting them would make a fresh build look old. */
const GENERATED = /(^|\/)(Podfile(\.lock)?|project\.pbxproj|GeneratedPluginRegistrant\.\w+)$/;

/** What this part of DevOS is made of right now, uncommitted changes included. Null: not a DevOS checkout. */
export function fingerprint(part: App | 'service', root = ROOT): string | null {
  try {
    const files = execFileSync('git', ['-C', root, 'ls-files', '-z', '-co', '--exclude-standard', '--', ...PARTS[part]],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, maxBuffer: 16 << 20 }).split('\0').filter(f => f && !GENERATED.test(f));
    const h = createHash('sha256'); let n = 0;
    for (const f of [...new Set(files)].sort()) {
      let body: Buffer; try { body = readFileSync(join(root, f)); } catch { continue; }   // deleted, not committed yet
      h.update(`${f}\0${body.length}\0`).update(body); n++;
    }
    return n ? h.digest('hex').slice(0, 16) : null;
  } catch { return null; }
}

// ---- What runs where ----

type Seen = { build: string; at: string; abi?: string };
type Made = { build: string; at: string; size?: number; sha256?: string };
type Saved = { seen: Partial<Record<App, Seen>>; have: Partial<Record<App, string>>; made: Partial<Record<App, Made>>; failed: Partial<Record<App, { build: string; error: string }>> };
const FILE = `${DATA}apps.json`;
const saved: Saved = { seen: {}, have: {}, made: {}, failed: {} };
try { Object.assign(saved, JSON.parse(readFileSync(FILE, 'utf8'))); } catch {}
function save() { writeFileSync(`${FILE}.new`, JSON.stringify(saved) + '\n', { mode: 0o600 }); renameSync(`${FILE}.new`, FILE); }

/** current: nothing to do. old: the code has changed since. building. ready: the phone can fetch it. restart: the Mac app
 *  is new on disk, but the one that's open isn't. failed: the last try at this version. `put`: why the Mac couldn't put a ready one on the phone. */
export type AppState = 'current' | 'old' | 'building' | 'ready' | 'restart' | 'failed';
export type AppView = { app: App; state: AppState; unknown: boolean; error: string | null; size: number | null; put: string | null };
/** putting: it's built, and going onto the phone. */
let building: { app: App; line: string; since: string; putting?: boolean } | null = null, line: App[] = [];
export const installing = () => building;

const started = fingerprint('service');   // what this companion runs
const prints: Partial<Record<App | 'service', { fp: string | null; at: number }>> = {};
/** Look at the code again. Returns whether a part differs from the last look. */
export function look(): boolean {
  let moved = false;
  for (const p of ['mac', 'phone', 'service'] as const) {
    const fp = fingerprint(p);
    if (prints[p]?.fp !== fp) { prints[p] = { fp, at: Date.now() }; moved = true; }
  }
  return moved;
}

let macOpen = false;
const pgrep = () => new Promise<boolean>(r => execFile('pgrep', ['-f', `^${BUNDLE.replace(/[^\w/-]/g, '\\$&')}/Contents/MacOS/DevOS`], e => r(!e)));
/** Whether the Mac app is open: with it closed, a new one on disk needs nothing more. */
export async function lookAtMacApp() { const was = macOpen; macOpen = await pgrep(); return was !== macOpen; }

export function appView(app: App): AppView | null {
  const fp = prints[app]?.fp; if (!fp) return null;
  const seen = saved.seen[app], runs = seen?.build || saved.have[app], made = saved.made[app]?.build === fp ? saved.made[app]! : null;
  const failed = saved.failed[app]?.build === fp ? saved.failed[app]!.error : null;
  const state: AppState = building?.app === app || line.includes(app) ? 'building' : runs === fp ? 'current'
    : made && app === 'phone' && existsSync(APK) ? 'ready' : made && app === 'mac' && existsSync(BUNDLE) ? (macOpen ? 'restart' : 'current') : failed ? 'failed' : 'old';
  // It connected but was built without its version (by hand): it may well be up to date.
  return { app, state, unknown: state === 'old' && !!seen && !seen.build && !saved.have[app], error: state === 'failed' ? failed : null, size: state === 'ready' ? made?.size ?? null : null,
    put: state === 'ready' && notPut?.build === fp ? notPut.why : null };
}
export const serviceChanged = () => !!started && !!prints.service?.fp && prints.service.fp !== started;

/** Still being worked on: a task or a Claude Code session in the folder, or files changed in the last few minutes. */
const SETTLE_MS = Number(process.env.DEVOS_SETTLE_MS ?? 5 * 60_000);
let mergedAt = 0;
export const merged = () => { look(); mergedAt = Date.now(); };   // a merge is a finished change
export function settled(nowMs = Date.now()): boolean {
  const project = devosProject(); if (!project) return false;
  if (db.prepare("select 1 from tasks where project = ? and folder is not null and worktree is null and status in ('running', 'waiting_approval', 'waiting_you')").get(project)) return false;
  if (liveSessions().some(s => s.project === project && ['working', 'running_tool'].includes(s.status))) return false;
  return APPS.every(a => { const at = prints[a]?.at ?? 0; return at <= mergedAt || nowMs - at >= SETTLE_MS; });
}

/** An app says what it was built from, when it connects. */
export function report(app: unknown, build: unknown, abi?: unknown) {
  if (app !== 'mac' && app !== 'phone') throw new Error('app is mac or phone');
  const b = /^[0-9a-f]{16}$/.test(String(build)) ? String(build) : '';
  if (b) delete saved.have[app];
  saved.seen[app] = { build: b, at: now(), ...(typeof abi === 'string' && ABI[abi] ? { abi } : {}) };
  if (app === 'mac') macOpen = true;
  save(); emit(null, 'waiting', {});
}
/** "It's up to date already": for an app built by hand, without its version. */
export function have(app: unknown) {
  if (app !== 'mac' && app !== 'phone') throw new Error('app is mac or phone');
  const fp = fingerprint(app); if (!fp) throw new Error("DevOS's own code isn't here");
  saved.have[app] = fp; if (saved.seen[app]) saved.seen[app]!.build = '';
  save(); look(); emit(null, 'waiting', {});
}

// ---- Building ----

const ABI: Record<string, string> = { android_arm64: 'android-arm64', android_arm: 'android-arm', android_x64: 'android-x64' };
/** Where the Mac app finds the companion the first time it opens. Never in the phone's update: it is paired already, and
 *  Play Protect may offer to send the app to Google for a scan, the token with it. */
const pairing = (app: App) => (app === 'mac' ? { DEVOS_PAIR: `devos://pair?host=127.0.0.1&port=${PORT}&token=${token()}` } : {});
const secs = Number(process.env.DEVOS_APP_BUILD_S ?? 40 * 60);

/** What went wrong, from the build's output: its first line that says so, not Gradle's advice after it. */
export function buildError(out: string): string {
  const lines = out.split('\n').map(l => l.trim()).filter(Boolean);
  const said = lines.find(l => /\.(dart|kt|swift):\d+.*error|^(e|error): |error:/i.test(l)) ?? lines.find(l => /\b(failed|exception|cannot|could not|couldn't)\b/i.test(l)) ?? lines.at(-1);
  return (said ?? 'the build ended without saying why').slice(0, 300);
}

/** The processor of the phone DevOS runs on, as Flutter names it. */
export const phoneAbi = () => ABI[saved.seen.phone?.abi ?? ''] ?? null;

function flutter(app: App, fp: string): Promise<void> {
  // In a file only this user can read, not on the command line, where every program can see the token.
  const defines = `${DIR}defines.json`; writeFileSync(defines, JSON.stringify({ DEVOS_BUILD: fp, ...pairing(app) }), { mode: 0o600 });
  const args = app === 'mac' ? ['build', 'macos', '--release'] : ['build', 'apk', '--release', `--target-platform=${phoneAbi() ?? 'android-arm64'}`];
  let shown = 0;
  return flutterBuild(join(ROOT, 'phone'), [...args, `--dart-define-from-file=${defines}`], `${DIR}${app}.log`, last => {
    if (building) { building.line = last; if (Date.now() - shown > 3000) { shown = Date.now(); emit(null, 'waiting', {}); } }
  }).finally(() => rmSync(defines, { force: true }));
}

/** Run `flutter build …` in a folder. `line`: the last thing it said. Fails with what went wrong, in one line. */
export function flutterBuild(cwd: string, args: string[], log: string, line: (last: string) => void): Promise<void> {
  const bin = process.env.DEVOS_FLUTTER ?? FLUTTER(); if (!bin) return Promise.reject(new Error("Flutter isn't installed where DevOS can find it"));
  const env = Object.fromEntries(Object.entries(macEnv()).filter(([k]) => !k.startsWith('DEVOS_')));
  env.PATH = `${dirname(bin)}:${env.PATH ?? ''}`; env.LANG ??= 'en_US.UTF-8';   // CocoaPods stops without a UTF-8 one, and a LaunchAgent has none
  return new Promise((done, fail) => {
    const p = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const read = (b: Buffer) => {
      out = (out + b.toString()).slice(-400_000);
      const last = b.toString().split(/[\r\n]+/).map(l => l.trim()).filter(Boolean).at(-1);
      if (last) line(last.slice(0, 160));
    };
    p.stdout.on('data', read); p.stderr.on('data', read);
    const timer = setTimeout(() => { out += `\nerror: it didn't finish in ${Math.round(secs / 60)} minutes`; p.kill('SIGTERM'); }, secs * 1000);
    p.on('error', e => { clearTimeout(timer); fail(e); });
    p.on('close', code => { clearTimeout(timer); writeFileSync(log, out, { mode: 0o600 }); code === 0 ? done() : fail(new Error(buildError(out))); });
  });
}

const clone = (from: string, to: string) => { rmSync(to, { recursive: true, force: true }); execFileSync('cp', ['-Rc', from, to]); };   // APFS: no copying, no extra space
/** A build that failed or was cut off mustn't leave the developer without a Mac app that opens. */
function putBack() { if (existsSync(BEFORE)) { clone(BEFORE, BUNDLE); rmSync(BEFORE, { recursive: true, force: true }); } }

async function build(app: App) {
  const fp = fingerprint(app); if (!fp) throw new Error("DevOS's own code isn't here");
  delete saved.failed[app];
  try {
    if (app === 'mac') {
      if (existsSync(BUNDLE)) clone(BUNDLE, BEFORE);
      await flutter(app, fp);
      if (!existsSync(join(BUNDLE, 'Contents/MacOS/DevOS'))) throw new Error('the build made no DevOS.app');
      rmSync(BEFORE, { recursive: true, force: true });
      saved.made.mac = { build: fp, at: now() };
    } else {
      await flutter(app, fp);
      const made = join(ROOT, 'phone/build/app/outputs/flutter-apk/app-release.apk');
      if (!existsSync(made)) throw new Error('the build made no app file');
      copyFileSync(made, `${APK}.new`); renameSync(`${APK}.new`, APK);   // a later build in the folder must not change what the phone is fetching
      const h = createHash('sha256'); for await (const c of createReadStream(APK)) h.update(c as Buffer);
      saved.made.phone = { build: fp, at: now(), size: statSync(APK).size, sha256: h.digest('hex') };
    }
  } catch (e) {
    if (app === 'mac') putBack();
    saved.failed[app] = { build: fp, error: (e as Error).message };
    throw e;
  } finally { save(); }
}

// ---- Putting it on the phone ----

let notPut: { build: string; why: string; at: number; again: boolean } | null = null;   // again: another try could work
let fetched: { build: string; at: number } | null = null;   // the phone is getting it itself, and Android may be asking about it
const FETCH_MS = 10 * 60_000;

/** The new phone app, onto the phone. Returns whether it's there. */
async function putPhone(asked = false): Promise<boolean> {
  const m = saved.made.phone; if (appView('phone')?.state !== 'ready' || !m) return false;
  if (!asked && fetched?.build === m.build && Date.now() - fetched.at < FETCH_MS) return false;
  let shown = 0;
  building = { app: 'phone', line: 'Reaching your phone', since: now(), putting: true }; emit(null, 'waiting', {});
  const r = await putOnPhone({ path: APK, size: m.size!, sha256: m.sha256! }, PHONE_APP, line => {
    if (building?.putting) building.line = line;
    if (Date.now() - shown > 1000) { shown = Date.now(); emit(null, 'waiting', {}); }
  });
  building = null;
  notPut = r.ok ? null : { build: m.build, why: r.why, at: Date.now(), again: r.download };
  if (r.ok) { delete saved.have.phone; saved.seen.phone = { ...saved.seen.phone, build: m.build, at: now() }; save(); }
  emit(null, 'waiting', {});
  return r.ok;
}

let arrived: () => void = () => {};
/** Called when the phone got its app later than right after the build: it couldn't be reached then. */
export const onArrived = (f: typeof arrived) => { arrived = f; };
/** The phone connected, and says where its wireless debugging is (null: off). An app that waits for it goes over now. */
export function phoneHere(host: unknown, port: unknown) {
  const news = phoneIsAt(host, port);
  if (port == null || building || appView('phone')?.state !== 'ready') return;
  if (notPut?.build === saved.made.phone?.build && !(notPut!.again && (news || Date.now() - notPut!.at > FETCH_MS))) return;
  void putLater();
}
const putLater = (asked = false) => putPhone(asked).then(ok => { if (ok) arrived(); afterwards(); });
/** "Try again": wireless debugging is on now, say. Returns at once. */
export function putAgain() {
  if (building) return;
  if (appView('phone')?.state !== 'ready') throw new Error('no new phone app is waiting');
  void putLater(true);
}
/** Asked for while the phone was being installed on: now. */
function afterwards() { if (again) { again = false; try { install(); } catch (e) { console.error(`[apps] ${(e as Error).message}`); } } }

let ended: (views: AppView[]) => void = () => {};
/** Called when every app asked for has been built and is on the phone, or has failed. */
export const onInstalled = (f: typeof ended) => { ended = f; };

let again = false;
/** Build what isn't up to date, one after the other. Returns at once: 'waiting' events say how it goes. */
export function install(): App[] {
  if (!devosProject()) throw new Error('DevOS only installs itself, and its own project has no folder tasks can work in');
  look();
  if (building) { again = true; return [building.app, ...line]; }   // what was kept meanwhile goes in right after
  const todo = APPS.filter(a => ['old', 'failed'].includes(appView(a)?.state ?? ''));
  if (!todo.length) return [];
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  line = [...todo];
  const next = async () => {
    for (let app = line.shift(); app; app = line.shift()) {
      building = { app, line: 'Starting', since: now() }; emit(null, 'waiting', {});
      await build(app).catch(e => console.error(`[apps] ${app}: ${(e as Error).message}`));
    }
    await lookAtMacApp(); building = null; look();
    if (todo.includes('phone') && !again) await putPhone();
    if (again) { again = false; if (install().length) return; }
    ended(todo.map(appView).filter((v): v is AppView => !!v));
    emit(null, 'waiting', {});
  };
  void next().catch(e => { building = null; line = []; console.error(`[apps] ${(e as Error).message}`); emit(null, 'waiting', {}); });
  return todo;
}

export const apk = () => { const m = saved.made.phone; if (!m || !existsSync(APK)) throw new Error('no phone app has been built yet'); fetched = { build: m.build, at: Date.now() }; return { path: APK, size: m.size!, sha256: m.sha256!, build: m.build }; };

/** The Mac app is about to quit: open the new one once it has. */
export function reopenMac(pid: unknown): void {
  const p = Number(pid); if (!Number.isInteger(p) || p < 2) throw new Error('pid needed');
  if (!existsSync(BUNDLE)) throw new Error("the new Mac app isn't there: build it again");
  const until = Date.now() + 60_000;
  const t = setInterval(() => {
    try { process.kill(p, 0); if (Date.now() > until) clearInterval(t); return; } catch {}   // still open
    clearInterval(t); macOpen = false;
    execFile('open', [BUNDLE], e => { if (e) console.error(`[apps] open: ${e.message}`); });
  }, 300);
}

export function startApps() { try { putBack(); } catch (e) { console.error(`[apps] ${(e as Error).message}`); } look(); void lookAtMacApp(); }
