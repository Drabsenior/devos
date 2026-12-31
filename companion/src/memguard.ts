// The memory guard (ADR 0041): keeps this Mac from running out of memory, whoever started the work: a terminal, Cursor,
// a Claude Code session or DevOS. On 2026-12-23 three `jest --shard` runs started 27 workers (28 GB on a 16 GB Mac),
// and macOS froze and restarted.
// It touches only test workers (Jest, Vitest, flutter test), which can be frozen and continued without harm:
// - tight: all but two are paused (SIGSTOP), so they stop taking memory while the two finish;
// - ok again: they continue, one at a time;
// - danger: the newest test run is ended, one per check. A test run can be started again; unsaved work in other apps can't.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { db } from './db.ts';
import { emit } from './events.ts';
import { memoryState, reading, type MemoryState } from './capacity.ts';
import { notify } from './push.ts';

const pexec = promisify(execFile);
const EVERY_MS = 3000, KEEP = 2, QUIET_MS = 10 * 60_000;

export type Proc = { pid: number; ppid: number; uid: number; mb: number; stopped: boolean; started: string; command: string };
/** Test workers, by the program they run, not by a word somewhere in a command line. */
const WORKER = /^\S*node\S*\s+(?:-\S+\s+)*\S*\/(?:jest-worker\/build\/workers\/\w+\.js|vitest\/dist\/(?:workers\/\w+|worker)\.js|tinypool\/dist\/entry\/process\.js)(?:\s|$)|^\S*\/flutter_tester(?:\s|$)/;
export const isWorker = (p: Pick<Proc, 'command'>) => WORKER.test(p.command);

export function parsePs(out: string): Proc[] {
  return out.split('\n').flatMap(l => {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/);
    return m ? [{ pid: +m[1], ppid: +m[2], uid: +m[3], mb: Math.round(+m[4] / 1024), stopped: m[5].startsWith('T'), started: m[6].replace(/\s+/g, ' '), command: m[7] }] : [];
  });
}
export async function processes(): Promise<Proc[]> {
  return parsePs((await pexec('/bin/ps', ['-Axww', '-o', 'pid=,ppid=,uid=,rss=,stat=,lstart=,command='], { maxBuffer: 32 << 20, timeout: 10_000, env: { LC_ALL: 'C' } })).stdout);
}

export type Plan = { pause: Proc[]; resume: Proc[]; end: { run: number; workers: Proc[] } | null };
/** What to do now. `ours`: the workers this guard paused; one the developer stopped (Ctrl-Z) is never continued. */
export function plan(state: MemoryState, workers: Proc[], ours: (p: Proc) => boolean): Plan {
  const oldest = (a: Proc, b: Proc) => Date.parse(a.started) - Date.parse(b.started) || a.pid - b.pid;
  const running = workers.filter(p => !p.stopped).sort(oldest), paused = workers.filter(p => p.stopped && ours(p)).sort(oldest);
  const none: Plan = { pause: [], resume: [], end: null };
  if (state === 'danger' && workers.length) {
    const run = [...workers].sort(oldest).at(-1)!.ppid;
    const theirs = workers.filter(p => p.ppid === run);
    return { pause: running.filter(p => p.ppid !== run).slice(KEEP), resume: [], end: { run, workers: theirs } };
  }
  if (state === 'tight') return running.length || !paused.length ? { ...none, pause: running.slice(KEEP) } : { ...none, resume: paused.slice(0, 1) };   // never all frozen: nothing would ever finish
  return { ...none, resume: state === 'ok' ? paused.slice(0, 1) : [] };
}

// The paused ones are kept on disk (with their start time, since pids are reused): if the companion restarts meanwhile,
// it continues them. Nothing may stay frozen because DevOS went away.
type Held = Record<string, string>;
let held: Held = {};
const save = () => db.prepare("insert into settings (key, value) values ('memguard_paused', ?) on conflict(key) do update set value = excluded.value").run(JSON.stringify(held));
const load = (): Held => { try { return JSON.parse((db.prepare("select value from settings where key = 'memguard_paused'").get() as { value: string }).value); } catch { return {}; } };
const ours = (p: Proc) => held[p.pid] === p.started;
const signal = (pid: number, s: NodeJS.Signals) => { try { process.kill(pid, s); return true; } catch { return false; } };

let saidAt = 0;
function say(text: string, loud: boolean) {
  console.log(`[memguard] ${text}`);
  if (Date.now() - saidAt < QUIET_MS && !loud) return;
  saidAt = Date.now();
  void notify('Your Mac', text, { screen: 'home' }, 'memguard', loud).catch(() => 0);
}

let checking = false, lastState: MemoryState = 'ok', warned = 0;
export async function check(only: (p: Proc) => boolean = () => true): Promise<Plan | null> {
  if (checking) return null;
  const state = memoryState(reading());
  if (state === 'ok' && !Object.keys(held).length) { lastState = state; return null; }   // the usual case: nothing to look at
  checking = true;
  try {
    const all = await processes(), workers = all.filter(p => p.uid === process.getuid!() && isWorker(p) && only(p));
    for (const pid of Object.keys(held)) if (!workers.some(p => p.pid === +pid && ours(p))) delete held[pid];   // gone since
    const p = plan(state, workers, ours);
    for (const w of p.pause) { held[w.pid] = w.started; }
    if (p.pause.length) save();   // before the signals: a crash in between leaves a harmless note, not a frozen process
    for (const w of p.pause) if (!signal(w.pid, 'SIGSTOP')) delete held[w.pid];
    for (const w of p.resume) { signal(w.pid, 'SIGCONT'); delete held[w.pid]; }
    if (p.end) {
      const parent = all.find(x => x.pid === p.end!.run);
      if (parent && parent.pid > 1 && /\b(jest|vitest|flutter|dart)/.test(parent.command)) signal(parent.pid, 'SIGTERM');   // the run itself, so it doesn't start new workers
      for (const w of p.end.workers) { signal(w.pid, 'SIGKILL'); delete held[w.pid]; }
      const gb = (p.end.workers.reduce((s, w) => s + w.mb, 0) / 1024).toFixed(1);
      say(`Almost out of memory: DevOS ended a test run (${p.end.workers.length} workers, ${gb} GB) to keep the Mac from crashing. Run it again with fewer workers.`, true);
    } else if (state === 'danger' && Date.now() - warned > QUIET_MS) {
      warned = Date.now();
      const top = [...all].sort((a, b) => b.mb - a.mb).slice(0, 3).map(x => `${x.command.split(/\s+-/)[0].split('/').pop()!.slice(0, 40)} ${(x.mb / 1024).toFixed(1)} GB`);
      say(`Almost out of memory, and no test run to stop. Close something at the Mac. Largest: ${top.join(', ')}.`, true);
    }
    if (p.pause.length) { emit(null, 'memguard', { paused: Object.keys(held).length }); say(`Low on memory: test runs are slowed down (${Object.keys(held).length} workers paused). They continue by themselves when there's room.`, false); }
    save();
    if (state !== lastState || p.resume.length) console.log(`[memguard] ${state}: ${JSON.stringify(reading())}, ${workers.length} test workers, ${Object.keys(held).length} paused`);
    lastState = state;
    return p;
  } catch (e) { console.error(`[memguard] ${(e as Error).message}`); return null; }
  finally { checking = false; }
}

/** Continue everything this guard paused. */
export async function release() {
  held = { ...load(), ...held };
  if (!Object.keys(held).length) return;
  for (const p of await processes()) if (ours(p)) signal(p.pid, 'SIGCONT');
  held = {}; save();
}

export function startMemguard() {
  void release().catch(e => console.error(`[memguard] ${(e as Error).message}`));   // paused before a restart
  setInterval(() => void check(), EVERY_MS).unref();
}
/** The companion is stopping: nothing stays frozen. */
export function stopMemguard() { for (const pid of Object.keys(held)) signal(+pid, 'SIGCONT'); held = {}; save(); }
