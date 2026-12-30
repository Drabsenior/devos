// How much this Mac can take (ADR 0020). Readings come from the kernel in one `sysctl` (about 3 ms). The one that
// matters most is the compressor's segments: macOS panicked on 2026-12-23 when they reached 100% of their limit.
// Tasks beyond what fits wait in line (agent.ts admits them); the memory guard (memguard.ts) uses the same readings.
import { execFileSync } from 'node:child_process';
import { cpus, loadavg, totalmem } from 'node:os';
import { db } from './db.ts';

db.exec('create table if not exists settings (key text primary key, value text not null)');

/** pressure: macOS's own word for it (1 normal, 2 warning, 4 critical). free_pct: memory macOS can still hand out.
 *  segments_pct: how full the memory compressor is; at 100% the Mac freezes, then restarts. null: not readable. */
export type Reading = { pressure: number | null; free_pct: number | null; segments_pct: number | null; load: number };
export type MemoryState = 'ok' | 'tight' | 'danger';

export const CORES = cpus().length, MEMORY_GB = Math.round(totalmem() / 2 ** 30);

function read(): Reading {
  const r: Reading = { pressure: null, free_pct: null, segments_pct: null, load: loadavg()[0] };
  try {
    const out = execFileSync('/usr/sbin/sysctl', ['kern.memorystatus_vm_pressure_level', 'kern.memorystatus_level', 'vm.compressor.segment.total', 'vm.compressor.segment.limit'],
      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    const n = (k: string) => { const m = out.match(new RegExp(`^${k.replaceAll('.', '\\.')}: (\\d+)$`, 'm')); return m ? Number(m[1]) : null; };
    r.pressure = n('kern.memorystatus_vm_pressure_level'); r.free_pct = n('kern.memorystatus_level');
    const total = n('vm.compressor.segment.total'), limit = n('vm.compressor.segment.limit');
    if (total !== null && limit) r.segments_pct = Math.round((total / limit) * 100);
  } catch {}
  return r;
}

let source: () => Reading = read;
let cached: { at: number; r: Reading } | null = null;
/** The Mac's state now (at most 2 s old). */
export function reading(): Reading {
  if (!cached || Date.now() - cached.at > 2000) cached = { at: Date.now(), r: source() };
  return cached.r;
}
/** Tests only: made-up readings. */
export function setReadings(f: (() => Reading) | null) { source = f ?? read; cached = null; }

/** tight: start nothing more, and test workers get paused. danger: close to the point where macOS goes down. */
export function memoryState(r: Reading): MemoryState {
  const seg = r.segments_pct ?? 0, free = r.free_pct ?? 100;
  if (seg >= 75 || (r.pressure === 4 && seg >= 60)) return 'danger';
  if (seg >= 45 || r.pressure === 4 || free <= 10) return 'tight';
  return 'ok';
}

/** Tasks at once on a Mac like this one: a build with its tests takes about 3 GB and 3 cores, and 8 GB stay for macOS
 *  and the developer's own apps. 16 GB and 10 cores: 2. */
export const autoMax = (memoryGb = MEMORY_GB, cores = CORES) => Math.min(6, Math.max(1, Math.min(Math.floor((memoryGb - 8) / 3), Math.floor(cores / 3))));

export const MAX_CHOICE = 8;
function chosen(): number | null {
  const v = (db.prepare("select value from settings where key = 'max_tasks'").get() as { value: string } | undefined)?.value;
  const n = Number(process.env.DEVOS_MAX_TASKS ?? v); return Number.isInteger(n) && n >= 1 && n <= MAX_CHOICE ? n : null;
}
export const maxTasks = () => chosen() ?? autoMax();
/** The developer's own number, or null to let the Mac decide. */
export function setMaxTasks(n: unknown) {
  if (n === null) { db.prepare("delete from settings where key = 'max_tasks'").run(); return; }
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_CHOICE) throw new Error(`tasks at once must be 1 to ${MAX_CHOICE}`);
  db.prepare("insert into settings (key, value) values ('max_tasks', ?) on conflict(key) do update set value = excluded.value").run(String(n));
}

/** Why another task can't start now, in words for the phone; null when it can. `active`: tasks working right now (one
 *  waiting for a tap uses next to nothing and doesn't count). With nothing running, only a memory shortage holds a
 *  task back: a busy Mac still gets one. */
export function noRoom(active: number, max = maxTasks(), r = reading(), cores = CORES): string | null {
  if (memoryState(r) !== 'ok') return "the Mac's memory is nearly full";
  if (active >= max) return `${active === 1 ? '1 task is' : `${active} tasks are`} already working, the most for this Mac`;
  if (active > 0 && r.pressure === 2 && (r.free_pct ?? 100) < 25) return "the Mac's memory is filling up";
  if (active > 0 && r.load > cores * 1.5) return "the Mac's processor is fully busy";
  return null;
}

export const activeTasks = () => (db.prepare("select count(*) n from tasks where status = 'running'").get() as { n: number }).n;
export const waitingTasks = () => (db.prepare("select count(*) n from tasks where status = 'queued' and run_request is not null").get() as { n: number }).n;

/** For the phone's Mac sheet. Only what changes rarely: this is compared to decide whether to send it again. */
export const capacityBrief = () => ({ memory: memoryState(reading()), active: activeTasks(), waiting: waitingTasks(),
  max: maxTasks(), auto_max: autoMax(), chosen: chosen(), choices: MAX_CHOICE, memory_gb: MEMORY_GB, cores: CORES });
