// Somebody else's phone (ADR 0048, asked by voice: "I want to wireless debug other people's phone … from wherever they
// are and I can connect with my Mac and debug the problem"). They get a small app (helperapp.ts) and no account: it joins
// the developer's tailnet with a one-time key and passes this Mac's adb on to their phone's wireless debugging. From then
// on it's a phone like the developer's own: its screen, its log, apps put on it, and Claude with full control of it.
// One at a time. It ends when either side says so; ending it from here also turns wireless debugging off on their phone.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { DATA } from './config.ts';
import { now } from './db.ts';
import { emit } from './events.ts';
import { appOf, checkKey, dropApp, makeApp } from './helperapp.ts';
import { diff, parseFacts, parseCrashes, problems, FACTS, type Crash, type Facts } from './guestfacts.ts';
import { ADB, phoneRun, setGuestDevice, sleep, stopRun } from './phonerun.ts';
import { notify } from './push.ts';
import { dialOut, onGuests, tailnet, tailnetGuests, undial } from './tailnet.ts';

const run = promisify(execFile);
const LINK_PORT = Number(process.env.DEVOS_GUEST_LINK_PORT ?? 8797);
export const GUEST_SERIAL = `127.0.0.1:${LINK_PORT}`;
const TICK_MS = Number(process.env.DEVOS_GUEST_TICK_MS ?? 4000);
const GONE_MS = Number(process.env.DEVOS_GUEST_GONE_MS ?? 45_000);   // off the tailnet this long: they stopped it
const FILE = `${DATA}guest.json`;

/** making: the app. waiting: they have it, or are about to. here: their phone has joined. linked: adb works on it.
 *  ended / failed: over. */
export type GuestState = 'making' | 'waiting' | 'here' | 'linked' | 'ended' | 'failed';
type Guest = { id: string; name: string; state: GuestState; message: string | null; made_at: string; ended_at: string | null; size: number | null;
  ip: string | null; online: boolean;        // on the tailnet
  about: { brand?: string; model?: string; android?: string } | null;
  debugging: boolean; pairing: boolean;      // wireless debugging is on; a pairing box is open
  paired: boolean;                           // this Mac was let in once
  error: string | null;                      // why adb isn't on it, while they are here
  before: Snapshot | null; check: Check | null };
let g: Guest | null = null;
try { g = JSON.parse(readFileSync(FILE, 'utf8')); } catch {}

function save() { writeFileSync(FILE, JSON.stringify(g) + '\n', { mode: 0o600 }); }
function set(p: Partial<Guest>) {
  if (!g) return;
  const was = JSON.stringify(g); Object.assign(g, p);
  if (JSON.stringify(g) !== was) { save(); emit(null, 'guest', {}); }
}
const going = () => !!g && !['ended', 'failed'].includes(g.state);
const HOST = (id: string) => `devos-guest-${id}`;

/** What the page shows. `rules`: whether Tailscale's access rules keep such phones away from the developer's devices. */
export function guestView() {
  const t = tailnetGuests();
  const { before: _, ...rest } = g ?? {} as Guest;
  return { guest: g ? { ...rest, serial: GUEST_SERIAL, app: existsSync(appOf(g.id)) } : null, rules: !t ? null : t.open ? 'open' : 'closed', tailscale: tailnet().state === 'Running' };
}

// ---- Starting: the app with the invitation ----

export function makeGuest(name: unknown, key: unknown) {
  const who = String(name ?? '').trim().slice(0, 40) || 'Their phone', k = checkKey(key);
  if (going()) throw new Error(`${g!.name} has a session already: end that one first`);
  const mac = tailnet().host;
  if (tailnet().state !== 'Running' || !mac) throw new Error("DevOS's own Tailscale isn't connected on this Mac, and their phone reaches it through that");
  g = { id: randomBytes(4).toString('hex'), name: who, state: 'making', message: null, made_at: now(), ended_at: null, size: null, ip: null, online: false, about: null,
    debugging: false, pairing: false, paired: false, error: null, before: null, check: null };
  save(); emit(null, 'guest', {});
  const me = g, control = process.env.DEVOS_GUEST_CONTROL;   // tests: not Tailscale's own servers
  void makeApp({ id: me.id, key: k, host: HOST(me.id), mac, ...(control ? { control } : {}) }, message => { if (g === me) set({ message }); }).then(
    size => { if (g === me && going()) set({ state: 'waiting', message: null, size }); else dropApp(me.id); },
    e => { if (g === me) set({ state: 'failed', message: (e as Error).message, ended_at: now() }); });
  return guestView();
}

/** The app, for the phone to send on. */
export function guestApp() {
  if (!g || !existsSync(appOf(g.id))) throw new Error("that app isn't there any more: make a new one");
  return { path: appOf(g.id), name: 'Phone-help.apk' };
}
export async function showGuestApp() { await run('open', ['-R', guestApp().path]); }

// ---- While they are here ----

const adb = (args: string[], timeout = 20_000) => run(ADB, ['-s', GUEST_SERIAL, ...args], { timeout, maxBuffer: 32 << 20 });
/** A command on their phone. Throws in words when the phone isn't there. */
async function sh(cmd: string, timeout = 20_000): Promise<string> {
  if (g?.state !== 'linked') throw new Error(`${g?.name ?? 'the phone'} isn't connected`);
  try { return (await adb(['shell', cmd], timeout)).stdout; }
  catch (e) {
    const x = e as { stdout?: string; stderr?: string; killed?: boolean };
    if (x.killed || /device .*(not found|offline|unauthorized)|error: closed|protocol fault/i.test(x.stderr ?? '')) { void look(); throw new Error(`${g?.name ?? 'the phone'} stopped answering: DevOS is connecting to it again`); }
    return x.stdout ?? '';   // the command itself failed: what it said
  }
}
const answers = () => adb(['shell', 'echo here'], 6000).then(r => /here/.test(r.stdout), () => false);

let statePort: string | null = null;
/** What the helper app on their phone says, over its own small connection. */
async function ask(path = '/', method = 'GET'): Promise<any> {
  statePort ??= await dialOut('guest-state', `${g!.ip}:5557`);
  const r = await fetch(`http://${statePort}${path}`, { method, signal: AbortSignal.timeout(8000) });
  return method === 'GET' ? r.json() : null;
}

/** adb on their phone through the link. Null, or why not. */
async function connect(): Promise<string | null> {
  try {
    await dialOut('guest', `${g!.ip}:5555`, LINK_PORT);
    await run(ADB, ['disconnect', GUEST_SERIAL]).catch(() => {});   // what is left of the last connection
    const { stdout } = await run(ADB, ['connect', GUEST_SERIAL], { timeout: 30_000 }).catch(e => ({ stdout: String((e as { stdout?: string }).stdout ?? '') }));
    if (/failed to authenticate/i.test(stdout)) { set({ paired: false }); return 'code'; }
    if (!/connected to/.test(stdout)) return 'their phone did not answer';
    for (let i = 0; i < 8; i++) { if (await answers()) return null; await sleep(500); }
    return 'their phone did not answer';
  } catch (e) { return (e as Error).message; }
}

let busy: Promise<void> | null = null, goneSince = 0;
/** One look at how it stands, and what follows from it. One at a time. */
function look(): Promise<void> { return busy ??= lookNow().catch(e => { console.log(`[guest] ${(e as Error).message}`); }).finally(() => { busy = null; }); }
async function lookNow() {
  const me = g; if (!me || !going() || me.state === 'making') return;
  const t = tailnetGuests(), them = t?.devices.find(d => d.host === HOST(me.id));
  if (!them) {
    if (!me.ip || !t) return;   // not there yet, or this Mac's own Tailscale is starting
    goneSince ||= Date.now();
    if (Date.now() - goneSince > GONE_MS) return over('They stopped it, or their phone was offline too long.');
    return set({ online: false });
  }
  goneSince = 0;
  if (them.ip !== me.ip) { statePort = null; set({ ip: them.ip }); }
  if (me.state === 'waiting') {
    dropApp(me.id);   // its key is used
    set({ state: 'here', online: true });
    void notify('DevOS', `${me.name} is here. Next: the pairing code.`, { screen: 'guest' }, 'guest', 'done').catch(() => {});
  }
  let s: { adb: boolean; pair: boolean; about: Guest['about'] } | null = null;
  try { s = await ask(); } catch { statePort = null; }
  if (g !== me || !going()) return;
  if (!s) return set({ online: false });   // its internet dropped: it comes back by itself
  set({ online: true, debugging: s.adb, pairing: s.pair, about: s.about ?? me.about });
  if (!s.adb) { if (me.state === 'linked') unlink(); return set({ error: null }); }
  if (me.state === 'linked' && await answers()) return;
  if (!me.paired && me.error === 'code') return;   // only a code helps
  const no = await connect();
  if (g !== me || !going()) return;
  if (no) { if (me.state === 'linked') unlink(); return set({ error: no }); }
  await linked();
}

function unlink() { setGuestDevice(null); set({ state: 'here' }); }
async function linked() {
  const me = g!, first = !me.before;
  set({ state: 'linked', paired: true, error: null });
  setGuestDevice({ serial: GUEST_SERIAL, name: me.name, off: () => !!g && !g.debugging, reach: async () => {
    if (g !== me || !going()) return `the session with ${me.name} is over`;
    if (await answers()) return null;
    await look(); return g.state === 'linked' ? null : `${me.name} isn't reachable`;
  } });
  if (!first) return;
  const before = await snapshot().catch(() => null);   // as it was, for what changed in the end
  if (g === me) set({ before });
  void notify('DevOS', `${me.name} is connected.`, { screen: 'guest' }, 'guest', 'quiet').catch(() => {});
}

/** The six numbers of "Pair device with pairing code", as they read them out. */
export async function pairGuest(code: unknown) {
  const c = String(code ?? '').replace(/\D/g, '');
  if (c.length !== 6) throw new Error('the code has 6 numbers');
  if (!g?.ip || !going()) throw new Error("their phone isn't here yet");
  if (!g.pairing) { await look(); if (!g.pairing) throw new Error('no pairing box is open on their phone: ask them to tap “Pair device with pairing code” and leave it open'); }
  const at = await dialOut('guest-pair', `${g.ip}:5556`);
  try {
    const { stdout } = await run(ADB, ['pair', at, c], { timeout: 30_000 }).catch(e => ({ stdout: `${(e as any).stdout ?? ''}${(e as any).stderr ?? ''}` }));
    if (!/Successfully paired/i.test(stdout)) throw new Error("that code didn't work. The box shows new numbers each time it opens: ask them to read what it shows now");
  } finally { undial('guest-pair'); }
  set({ paired: true, error: null });
  await busy; await look();
  return guestView();
}

// ---- Using it ----

/** Its screen now, as a PNG. */
export async function guestScreen(): Promise<Buffer> {
  if (g?.state !== 'linked') throw new Error(`${g?.name ?? 'the phone'} isn't connected`);
  const { stdout } = await run(ADB, ['-s', GUEST_SERIAL, 'exec-out', 'screencap', '-p'], { timeout: 30_000, maxBuffer: 64 << 20, encoding: 'buffer' });
  const at = stdout.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]));   // some phones print a warning first
  if (at < 0) throw new Error("their phone didn't send a picture of its screen");
  return at ? stdout.subarray(at) : stdout;
}

const KEYS = { back: 'KEYCODE_BACK', home: 'KEYCODE_HOME', recent: 'KEYCODE_APP_SWITCH', wake: 'KEYCODE_WAKEUP', enter: 'KEYCODE_ENTER', delete: 'KEYCODE_DEL' } as const;
const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** A tap, a swipe (from, to, how long), a key, or words into the field that has the cursor. */
export async function touchGuest(b: { x?: unknown; y?: unknown; x2?: unknown; y2?: unknown; ms?: unknown; key?: unknown; text?: unknown }) {
  const n = (v: unknown) => { const r = Math.round(Number(v)); if (!Number.isFinite(r) || r < 0 || r > 20_000) throw new Error('where on the screen?'); return r; };
  if (b.key !== undefined) { const k = KEYS[b.key as keyof typeof KEYS]; if (!k) throw new Error('no such key'); await sh(`input keyevent ${k}`); }
  else if (b.text !== undefined) {
    const t = String(b.text).slice(0, 2000); if (!t) return;
    // Android's `input text` knows only the keys of a plain keyboard.
    if (/[^\x20-\x7e]/.test(t)) throw new Error('only plain letters, numbers and signs can be typed this way');
    await sh(`input text ${quoted(t.replace(/ /g, '%s'))}`);
  } else if (b.x2 !== undefined) await sh(`input swipe ${n(b.x)} ${n(b.y)} ${n(b.x2)} ${n(b.y2)} ${Math.min(3000, Math.max(50, n(b.ms ?? 250)))}`);
  else await sh(`input tap ${n(b.x)} ${n(b.y)}`);
}

const PKG = /^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)+$/;
const pkgOf = (p: unknown) => { if (!PKG.test(String(p ?? ''))) throw new Error('which app?'); return String(p); };
/** Their own apps that can be opened. */
export async function guestApps(): Promise<{ package: string; version: string }[]> {
  const out = await sh('pm list packages -3 --show-versioncode; echo =; cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER');
  const [all = '', open = ''] = out.split(/^=$/m), can = new Set([...open.matchAll(/^\s*([\w.]+)\/\S+/gm)].map(m => m[1]));
  return [...all.matchAll(/^package:(\S+)(?: versionCode:(\d+))?/gm)].map(m => ({ package: m[1], version: m[2] ?? '' })).filter(a => can.has(a.package) && a.package !== 'dev.devos.helper').sort((a, b) => a.package.localeCompare(b.package));
}
const open = (p: string) => sh(`monkey -p ${p} -c android.intent.category.LAUNCHER 1 2>&1`);
export async function guestAppDo(pkg: unknown, what: unknown) {
  const p = pkgOf(pkg);
  if (what === 'open') { if (/No activities found/i.test(await open(p))) throw new Error('that app has nothing to open'); }
  else if (what === 'close') await sh(`am force-stop ${p}`);
  else throw new Error('open or close');
}

/** What went wrong lately, from the phone's log: errors of everything, or what one app said. */
export async function guestLog(pkg?: string | null): Promise<string[]> {
  const p = pkg ? pkgOf(pkg) : null;
  const out = p ? await sh(`P=$(pidof ${p}); logcat -d -b main,system,crash -v time -t 6000 | grep -F -e ${p} \${P:+-e "($P)"} -e "( $P)" | tail -300`, 40_000) : await sh(`logcat -d -b main,system,crash -v time -t 300 '*:E'`, 40_000);
  return out.split('\n').map(l => l.trimEnd()).filter(l => l && !l.startsWith('--------- '));
}

type Snapshot = { facts: Facts; crashes: Crash[]; apps: Record<string, string>; settings: Record<string, string> };
async function snapshot(): Promise<Snapshot> {
  const out = await sh(`${FACTS}; echo "=#exits"; dumpsys activity exit-info 2>/dev/null | grep -E 'timestamp=|process=|description='; echo "=#apps"; pm list packages --show-versioncode; for t in system secure global; do echo "=#set $t"; settings list $t; done`, 60_000);
  const part = (n: string) => out.split(/^=#/m).find(p => p.startsWith(`${n}\n`))?.slice(n.length + 1) ?? '';
  return { facts: parseFacts(out.split(/^=#exits$/m)[0]), crashes: parseCrashes(part('exits')),
    apps: Object.fromEntries([...part('apps').matchAll(/^package:(\S+)(?: versionCode:(\d+))?/gm)].map(m => [m[1], m[2] ?? ''])),
    settings: Object.fromEntries(['system', 'secure', 'global'].flatMap(t => [...part(`set ${t}`).matchAll(/^([^=\n]+)=(.*)$/gm)].map(m => [`${t} ${m[1]}`, m[2]]))) };
}

/** How the phone is: facts, and what looks wrong with it. */
export async function guestHealth() {
  const s = await snapshot();
  return { facts: s.facts, problems: problems(s.facts, s.crashes), crashes: s.crashes.slice(0, 20) };
}

export type Check = { at: string; app: string | null; items: { ok: boolean; what: string }[]; changed: string[] };
/** "Does it still work?": the phone itself, nothing new crashing, one app opened and watched, and what is different from
 *  when the session began. */
export async function checkGuest(pkg?: unknown): Promise<Check> {
  const p = pkg ? pkgOf(pkg) : null, me = g;
  const items: Check['items'] = [], started = await sh('date "+%Y-%m-%d %H:%M:%S"');
  if (p) {
    await sh(`am force-stop ${p}`); const none = /No activities found/i.test(await open(p));
    await sleep(Number(process.env.DEVOS_GUEST_WATCH_MS ?? 6000));
    const up = !none && !!(await sh(`pidof ${p}`)).trim(), front = /ResumedActivity[^\n]*/.exec(await sh('dumpsys activity activities | grep ResumedActivity'))?.[0] ?? '';
    items.push({ ok: up && front.includes(` ${p}/`), what: none ? `${p} isn't on the phone, or has nothing to open` : !up ? `${p} closed again right after it opened` : front.includes(` ${p}/`) ? `${p} opens and stays open` : `${p} runs, but isn't on the screen` });
  }
  const s = await snapshot(), since = me?.before?.facts.time ?? started.trim(), fresh = s.crashes.filter(c => c.at >= since);
  items.push({ ok: s.facts.internet, what: s.facts.internet ? 'It has internet' : 'It has no internet' });
  const bad = problems(s.facts, []).filter(x => !/internet/.test(x));
  items.push(...bad.map(what => ({ ok: false, what })));
  if (!bad.length) items.push({ ok: true, what: 'Space, memory and battery are fine' });
  items.push(fresh.length ? { ok: false, what: `Crashed since you connected: ${[...new Set(fresh.map(c => c.app))].join(', ')}` } : { ok: true, what: 'Nothing has crashed since you connected' });
  const check: Check = { at: now(), app: p, items, changed: me?.before ? diff(me.before, s) : [] };
  if (g === me) set({ check });
  return check;
}

// ---- Claude ----

/** For every chat and build while a phone is connected: which one it is, how to use it, and what to mind. */
export function guestRule(): string {
  if (g?.state !== 'linked') return '';
  const a = g.about, on = `adb -s ${GUEST_SERIAL}`;
  return `Somebody else's phone is connected to this Mac now, through DevOS: "${g.name}"${a?.model ? ` (${[a.brand, a.model].filter(Boolean).join(' ')}, Android ${a.android})` : ''}. The developer is helping its owner. When they
speak of that phone, use it: \`${on} …\` (${ADB}). Always name that serial: other phones may be connected.
- You have full control of it, as the developer decided: read its log, settings and state, take screenshots (exec-out
  screencap -p), tap, type, open and close apps, install apps and change settings.
- It is a person's own phone, in use. Look only at what the problem needs, not at their messages, photos or accounts.
  Deleting their data or an app (uninstall, pm clear), a reset, a restart, or anything sent, paid or posted in their name
  needs the developer's go-ahead in this conversation first. What you change for a test, put back.
- Don't turn off Wireless debugging or Wi-Fi and don't close dev.devos.helper: that cuts the connection, and only the
  owner can bring it back.
- When you have fixed something, check on the phone that it works, and say what you changed on it.`;
}

/** The question for Claude, from the phone's page. */
export function askAboutGuest(text: unknown): string {
  const t = String(text ?? '').trim(); if (!t) throw new Error('say what to look at');
  if (g?.state !== 'linked') throw new Error(`${g?.name ?? 'the phone'} isn't connected`);
  return `About "${g.name}", the phone that is connected now:\n${t}`;
}

// ---- The end ----

function over(message: string | null) {
  if (!g) return;
  const id = g.id;
  setGuestDevice(null); statePort = null; goneSince = 0;
  for (const l of ['guest', 'guest-state', 'guest-pair']) undial(l);
  void run(ADB, ['disconnect', GUEST_SERIAL]).catch(() => {});
  dropApp(id);
  set({ state: 'ended', message, ended_at: now(), online: false, debugging: false, pairing: false, error: null, before: null });
}

/** End it from here. Turns wireless debugging off on their phone, and the helper app leaves the tailnet. */
export async function endGuest() {
  if (!g || !going()) return guestView();
  const me = g, wasLinked = me.state === 'linked', joined = !!me.ip;
  if (phoneRun()?.guest) await stopRun().catch(() => {});
  let off = false, left = !joined;
  if (wasLinked) off = await adb(['shell', 'settings put global adb_wifi_enabled 0'], 8000).then(() => true, e => /closed|offline|not found/i.test(String((e as { stderr?: string }).stderr)));
  if (joined) left = await ask('/end', 'POST').then(() => true, () => false);
  if (g !== me) return guestView();
  over(left ? (wasLinked && !off ? 'Ask them to turn Wireless debugging off: DevOS could not.' : null)
    : `${me.name} couldn't be reached to end it there: ask them to tap Stop in the app and to turn Wireless debugging off. This Mac no longer connects to it.`);
  return guestView();
}

export function startGuest() {
  if (g?.state === 'making') set({ state: 'failed', message: 'DevOS restarted while making the app: make it again', ended_at: now() });
  if (g?.state === 'linked') set({ state: 'here' });   // linked again as soon as this Mac's Tailscale is up
  if (!going()) dropApp();
  onGuests(() => { emit(null, 'guest', {}); void look(); });
  setInterval(() => void look(), TICK_MS).unref();
}
