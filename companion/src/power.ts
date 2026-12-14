// Keeping the Mac awake, away mode, and noticing sleep (ADR 0007).
// While agents work, or while away mode is on, the companion holds one `caffeinate -s -i -w <companion pid>`: the
// ADR's fallback for a native assertion. -s keeps a closed Mac running on power, -i covers battery; -w ends it if the
// companion dies. Sleep is noticed from gaps in a 5 s tick (spike 06), since Node gets no IOKit notifications.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { tailnetBrief } from './tailnet.ts';
import { emit } from './events.ts';
import { embeddedTailnet, missingTools } from './config.ts';

const missing = missingTools();

let child: ChildProcess | null = null;
let busy = false;
let away: { since: string; sawLocked: boolean } | null = null;
const sleeps: { from: number; to: number }[] = [];
let lastTick = Date.now();

function apply() {
  const want = busy || !!away;
  if (want && !child) {
    child = spawn('/usr/bin/caffeinate', ['-s', '-i', '-w', String(process.pid)], { stdio: 'ignore' });
    child.on('exit', () => { child = null; });
  } else if (!want && child) { child.kill(); child = null; }
}

/** Called whenever the set of working tasks changes. */
export function setBusy(b: boolean) { if (b !== busy) { busy = b; apply(); publish(); } }

export function setAway(on: boolean, why: string) {
  if (on === !!away) return;
  if (on && powerSource() !== 'ac') throw new Error('Away mode needs the charger: on battery, closing the lid stops the Mac.');
  away = on ? { since: new Date().toISOString(), sawLocked: false } : null;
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

export type MacStatus = { power: string; battery: number | null; keeping_awake: boolean; away: boolean; away_since: string | null;
  online: boolean | null; last_sleep: { from: string; to: string } | null; missing_tools: string[];
  tailnet: { state: string; host: string | null; dns: string | null } | null };
let online: boolean | null = null;
export function setOnline(o: boolean) { if (o !== online) { online = o; publish(); } }

export function status(): MacStatus {
  const s = sleeps[sleeps.length - 1];
  return { power: powerSource(), battery: batteryPercent(), keeping_awake: !!child, away: !!away, away_since: away?.since ?? null,
    online, last_sleep: s ? { from: new Date(s.from).toISOString(), to: new Date(s.to).toISOString() } : null, missing_tools: missing,
    tailnet: embeddedTailnet() ? tailnetBrief() : null };
}

let lastPublished = '';
/** Send the Mac's state to the phone when something the phone shows has changed. */
export function publish() {
  const s = status(); const key = JSON.stringify({ ...s, battery: s.battery === null ? null : Math.round(s.battery / 5) });
  if (key !== lastPublished) { lastPublished = key; emit(null, 'mac', s); }
}

export function startPowerMonitor() {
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
      if (away && powerSource() === 'battery') setAway(false, 'the charger was unplugged');
    }
    publish();
  }, 5000).unref();
}
