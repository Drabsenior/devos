// Keeping the Mac awake, away mode, and noticing sleep (ADR 0007).
// While agents work, or while away mode is on, the companion holds one `caffeinate -s -i -w <companion pid>`: the
// ADR's fallback for a native assertion. -s keeps a closed Mac running on power, -i covers battery; -w ends it if the
// companion dies. Sleep is noticed from gaps in a 5 s tick (spike 06), since Node gets no IOKit notifications.
import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { notify } from './push.ts';
import { tailnetBrief } from './tailnet.ts';
import { emit } from './events.ts';
import { db } from './db.ts';
import { canReachApi } from './net.ts';
import { embeddedTailnet, missingTools } from './config.ts';
import { capacityBrief } from './capacity.ts';

const missing = missingTools();

let child: ChildProcess | null = null;
let busy = false, batch = false;
let away: { since: string; sawLocked: boolean; warned: boolean; source: string } | null = null;
/** Away mode on battery (asked 2026-12-16): it keeps working with the lid open, warns at WARN_AT and ends at STOP_AT.
 *  With the lid closed on battery macOS sleeps whatever DevOS asks, so that's said, not attempted. */
export const STOP_AT = Number(process.env.DEVOS_AWAY_STOP_AT ?? 20), WARN_AT = Number(process.env.DEVOS_AWAY_WARN_AT ?? 30);
const sleeps: { from: number; to: number }[] = [];
let lastTick = Date.now();

function apply() {
  const want = busy || batch || !!away;
  if (want && !child) {
    child = spawn('/usr/bin/caffeinate', ['-s', '-i', '-w', String(process.pid)], { stdio: 'ignore' });
    child.on('exit', () => { child = null; });
  } else if (!want && child) { child.kill(); child = null; }
}

/** Called whenever the set of working tasks changes. */
export function setBusy(b: boolean) { if (b !== busy) { busy = b; apply(); publish(); } }

/** A batch of notes is running (batch.ts): awake for all of it, also between builds, while it waits for a usage reset, and until
 *  the Mac shuts down after it. */
export function setBatch(b: boolean) { if (b !== batch) { batch = b; apply(); publish(); } }

export function setAway(on: boolean, why: string) {
  if (on === !!away) return;
  const src = powerSource(), pct = batteryPercent();
  if (on && src === 'battery' && pct !== null && pct <= STOP_AT) throw new Error(`The battery is at ${pct}%. Away mode on battery needs more than ${STOP_AT}%: plug in the charger.`);
  away = on ? { since: new Date().toISOString(), sawLocked: false, warned: false, source: src } : null;
  // Kept on disk: a restart or a crash of the companion (launchd starts it again) must not end Away mode (2026-12-17).
  if (away) db.prepare("insert into settings (key, value) values ('away', ?) on conflict(key) do update set value = excluded.value").run(away.since);
  else db.prepare("delete from settings where key = 'away'").run();
  apply();
  emit(null, 'away', { on, why });
  publish();
}

export function powerSource(): 'ac' | 'battery' | 'unknown' {
  try {
    const first = execFileSync('/usr/bin/pmset', ['-g', 'batt'], { encoding: 'utf8' }).split('\n')[0];
    return /AC Power/.test(first) ? 'ac' : /Battery Power/.test(first) ? 'battery' : 'unknown';
  } catch { return 'unknown'; }
}

function batteryPercent(): number | null {
  try { const m = execFileSync('/usr/bin/pmset', ['-g', 'batt'], { encoding: 'utf8' }).match(/(\d+)%/); return m ? Number(m[1]) : null; }
  catch { return null; }
}

function screenLocked(): boolean {
  try { return /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(execFileSync('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-a'], { encoding: 'utf8' })); }
  catch { return false; }
}

/** Milliseconds the Mac spent asleep after `since` (epoch ms): never counted as an agent being stuck (ADR 0009). */
export function asleepMsSince(since: number): number {
  return sleeps.reduce((s, p) => s + Math.max(0, p.to - Math.max(p.from, since)), 0);
}

export type MacStatus = { power: string; battery: number | null; keeping_awake: boolean; away: boolean; away_since: string | null; away_stop_at: number;
  online: boolean | null; last_sleep: { from: string; to: string } | null; missing_tools: string[];
  tailnet: { state: string; host: string | null; dns: string | null } | null; capacity: ReturnType<typeof capacityBrief>;
  /** It answers "received" for what the phone keeps until then (receipts.ts): the phone sends nothing typed without it. */
  receipts: true;
  /** It takes files attached to a message (files.ts). */
  files: true };
let online: boolean | null = null;
/** null: not checked yet. */
export const isOnline = () => online;
export function setOnline(o: boolean) { if (o !== online) { online = o; publish(); } }

export function status(): MacStatus {
  const s = sleeps[sleeps.length - 1];
  return { power: powerSource(), battery: batteryPercent(), keeping_awake: !!child, away: !!away, away_since: away?.since ?? null, away_stop_at: STOP_AT,
    online, last_sleep: s ? { from: new Date(s.from).toISOString(), to: new Date(s.to).toISOString() } : null, missing_tools: missing,
    tailnet: embeddedTailnet() ? tailnetBrief() : null, capacity: capacityBrief(), receipts: true, files: true };
}

let lastPublished = '';
/** Send the Mac's state to the phone when something the phone shows has changed. */
export function publish() {
  const s = status(); const key = JSON.stringify({ ...s, battery: s.battery === null ? null : Math.round(s.battery / 5) });
  if (key !== lastPublished) { lastPublished = key; emit(null, 'mac', s); }
}

const push = (text: string) => { void notify('DevOS', text, { screen: 'home' }, 'power', true).catch(() => 0); };

/** While away: the charger coming and going, and the battery running down. */
function onBattery() {
  if (!away) return;
  const src = powerSource(), pct = batteryPercent();
  if (src !== away.source) {
    if (src === 'battery') push(lidClosed() ? 'The charger was unplugged and the lid is closed: the Mac will sleep and DevOS goes offline.'
      : `On battery now (${pct ?? '?'}%). Away mode keeps working while the lid stays open, until ${STOP_AT}%.`);
    away.source = src; away.warned = false; emit(null, 'away', { on: true, why: src === 'battery' ? 'on battery' : 'on the charger' });
  }
  if (src !== 'battery' || pct === null) return;
  if (pct <= STOP_AT) { setAway(false, `the battery reached ${pct}%`); push(`Battery at ${pct}%: Away mode ended so the Mac can sleep. Plug in the charger to keep working.`); }
  else if (pct <= WARN_AT && !away.warned) { away.warned = true; push(`Battery at ${pct}%: Away mode ends at ${STOP_AT}%. Plug in the charger to keep working.`); }
}

/** Whether the lid is closed (clamshell). */
export function lidClosed(): boolean {
  try { return /"AppleClamshellState" = Yes/.test(execFileSync('/usr/sbin/ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '1'], { encoding: 'utf8' })); }
  catch { return false; }
}

/** Tests only: nothing sleeps or shuts down. What would have is written to this file; with `<file>.no` there, macOS doesn't allow it. */
const STAND_IN = process.env.DEVOS_POWER_STANDIN;

/** Put the Mac to sleep, or shut it down, from the phone (asked 2026-12-16). After either the phone can't reach it until
 *  someone wakes or starts it at the Mac. Answers first, then acts a few seconds later so the reply reaches the phone. */
export async function powerAction(what: 'sleep' | 'shutdown'): Promise<{ ok: true; in_s: number }> {
  if (what === 'shutdown') await canShutDown();
  if (away) setAway(false, what === 'sleep' ? 'the Mac was put to sleep from the phone' : 'the Mac was shut down from the phone');
  emit(null, 'mac_power', { what });
  setTimeout(() => {
    if (STAND_IN) appendFileSync(STAND_IN, `${what}\n`);
    else if (what === 'sleep') execFile('/usr/bin/pmset', ['sleepnow'], () => {});
    else execFile('/usr/bin/osascript', ['-e', 'tell application "System Events" to shut down'], { timeout: 30_000 }, () => {});
  }, 3000).unref();
  return { ok: true, in_s: 3 };
}

/** Shutting down goes through System Events, which macOS lets DevOS control only once allowed at the Mac (asked once). */
export function canShutDown(): Promise<void> {
  if (STAND_IN) return existsSync(`${STAND_IN}.no`) ? Promise.reject(new Error("macOS hasn't allowed DevOS to shut the Mac down yet.")) : Promise.resolve();
  return new Promise((res, rej) => execFile('/usr/bin/osascript', ['-e', 'tell application "System Events" to get name'], { timeout: 8000 }, e =>
    e ? rej(new Error('macOS hasn\'t allowed DevOS to shut the Mac down yet. At the Mac, allow it once when asked (System Settings → Privacy & Security → Automation), then try again.'))
      : res()));
}

export function startPowerMonitor() {
  const saved = (db.prepare("select value from settings where key = 'away'").get() as { value: string } | undefined)?.value;
  if (saved) {
    try { setAway(true, 'kept on after the companion restarted'); if (away) away.since = saved; }
    catch (e) { db.prepare("delete from settings where key = 'away'").run(); push(`Away mode ended after a restart: ${(e as Error).message}`); }
  }
  // Is the internet there? Checked every minute, not only when a task fails: the phone shows it (2026-12-17: a check
  // at start-up on a slow hotspot said "no internet" for hours).
  setInterval(() => void canReachApi().then(setOnline), 60_000).unref();
  setInterval(() => {
    const now = Date.now();
    if (now - lastTick > 30_000) {   // the process didn't run for 30+ s: the Mac was asleep
      sleeps.push({ from: lastTick, to: now }); if (sleeps.length > 50) sleeps.shift();
      emit(null, 'mac_slept', { from: new Date(lastTick).toISOString(), to: new Date(now).toISOString() });
    }
    lastTick = now;
    if (away) {                       // away mode ends when the user comes back: the first unlock after a lock
      const locked = screenLocked();
      if (locked) away.sawLocked = true;
      else if (away.sawLocked) setAway(false, 'you came back');
      if (away) onBattery();
    }
    publish();
  }, 5000).unref();
}
