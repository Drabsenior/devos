// How long a batch of notes will take, and whether it ends before the usage limit (asked 2026-12-29, ADR 0023 decision 13).
// Both come from what earlier builds on this Mac did: how many minutes one works, and how much of the plan's 5-hour session
// and week goes by per minute of building. An estimate, shown as one: a single note can take 3 minutes or 50.
import { maxTasks } from './capacity.ts';
import { db } from './db.ts';
import { usageStatus } from './usage.ts';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** Two events of a working build further apart than this: it waited for something (a tap, the Mac asleep), it didn't work. */
const GAP = 15 * MIN;
/** With no earlier builds to go by: about what a note took in the first batches (26 builds, 17 minutes on average). */
const GUESS_MIN = 15;
const FULL = 98;                 // as usedUp (autorun.ts): from here a window counts as used up
const SHORT_WAIT = 10 * MIN;     // not worth a word: the session resets about when it is used up
const LONG_WAIT = 6 * HOUR;      // as batch.ts: a wait beyond this is the weekly limit, and a batch doesn't wait for it

type Past = { project: string; batch: boolean; minutes: number; ended: boolean };
let cached: { at: number; builds: Map<string, Past>; spans: [number, number][] } | null = null;
/** Every build of the last 30 days: the minutes it worked until it first finished, and when builds were working. */
function past() {
  if (cached && Date.now() - cached.at < MIN) return cached;
  const about = new Map((db.prepare('select t.id, t.project, exists (select 1 from batch_notes n where n.task_id = t.id) b from tasks t').all() as { id: string; project: string; b: number }[]).map(t => [t.id, t]));
  const rows = db.prepare(`select task_id, kind, at, case when kind in ('task', 'result') then json_extract(data, '$.status') end s from events
    where task_id is not null and at > ? order by id`).all(new Date(Date.now() - 30 * DAY).toISOString()) as { task_id: string; kind: string; at: string; s: string | null }[];
  const builds = new Map<string, Past>(), last = new Map<string, { at: number; on: boolean }>(), spans: [number, number][] = [];
  for (const r of rows) {
    const t = about.get(r.task_id); if (!t) continue;
    const at = Date.parse(r.at), was = last.get(r.task_id);
    const b = builds.get(r.task_id) ?? { project: t.project, batch: !!t.b, minutes: 0, ended: false }; builds.set(r.task_id, b);
    if (was?.on && at - was.at < GAP) { spans.push([was.at, at]); if (!b.ended) b.minutes += (at - was.at) / MIN; }
    if (r.kind === 'result' && r.s === 'done') b.ended = true;
    last.set(r.task_id, { at, on: r.kind === 'task' ? r.s === 'running' : was?.on ?? false });
  }
  return cached = { at: Date.now(), builds, spans };
}
/** Tests only: look at the builds again now. */
export const forgetPast = () => { cached = null; };

/** What a note of this project takes, in minutes: the average of its own batch builds, else of all batch builds, else of all builds. */
export function typicalMinutes(project: string): { minutes: number; known: boolean } {
  const done = [...past().builds.values()].filter(b => b.ended);
  for (const some of [done.filter(b => b.batch && b.project === project), done.filter(b => b.batch), done])
    if (some.length >= 3) return { minutes: Math.max(1, some.reduce((s, b) => s + b.minutes, 0) / some.length), known: true };
  return { minutes: GUESS_MIN, known: false };
}

type Rate = { five: number; week: number };
/** Percent of the 5-hour session and of the week that one minute of one build uses; null with under an hour of builds to go by. */
export function usageRate(): Rate | null {
  const spans = past().spans;
  const rate = (window: string): number | null => {
    const r = (db.prepare('select at, utilization u, resets_at from usage_readings where window = ? and at > ? order by id').all(window, new Date(Date.now() - 14 * DAY).toISOString()) as { at: string; u: number; resets_at: string | null }[])
      .map(x => ({ at: Date.parse(x.at), u: x.u, w: (x.resets_at ?? '').slice(0, 16) }));
    let used = 0, built = 0, from = 0;
    const s = [...spans].sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < r.length; i++) {
      const a = r[i - 1], b = r[i], ms = b.at - a.at;
      if (ms <= 0 || ms > 30 * MIN || a.w !== b.w) continue;
      while (from < s.length && s[from][1] < a.at - GAP) from++;   // no span is longer than GAP
      let work = 0;
      for (let k = from; k < s.length && s[k][0] < b.at; k++) work += Math.max(0, Math.min(b.at, s[k][1]) - Math.max(a.at, s[k][0]));
      if (work > ms / 2) { used += Math.max(0, b.u - a.u); built += work / MIN; }
    }
    return built >= 60 ? used / built : null;
  };
  const five = rate('five_hour'), week = rate('seven_day');
  return five === null || week === null ? null : { five, week };
}

type Window = { used: number; resets: number | null };
export type Plan = { minutes: number; ends: number; pauses: { from: number; to: number }[]; week_at: number | null; left_out: number; peak: number };
/** Play the batch forward minute by minute: `left` minutes per note, some at a time; a used-up session is waited out, and at the
 *  weekly limit it ends (batch.ts). */
export function play(left: number[], atOnce: number, start: number, five: Window, week: Window, rate: Rate | null): Plan {
  const todo = left.map(m => Math.max(1, Math.round(m))), pauses: Plan['pauses'] = [];
  const f = { ...five }, w = { ...week }; let t = start, peak = 0;   // peak: the fullest its session gets
  const roll = () => {
    if (f.resets !== null && t >= f.resets) { f.used = 0; f.resets = null; }
    if (w.resets !== null && t >= w.resets) { w.used = 0; w.resets = null; }
  };
  const plan = (week_at: number | null): Plan => ({ minutes: Math.round((t - start) / MIN), ends: t, pauses, week_at, left_out: todo.filter(m => m > 0).length, peak });
  while (todo.some(m => m > 0) && t - start < 14 * DAY) {
    roll();
    const wait = rate && Math.max(w.used >= FULL ? w.resets ?? 0 : 0, f.used >= FULL ? f.resets ?? 0 : 0);
    if (wait) {
      if (wait - t > LONG_WAIT) return plan(t);
      pauses.push({ from: t, to: wait }); t = wait; continue;
    }
    let working = 0;
    for (let i = 0; i < todo.length && working < atOnce; i++) if (todo[i] > 0) { todo[i]--; working++; }
    if (rate) { f.used += rate.five * working; peak = Math.max(peak, f.used); w.used += rate.week * working; f.resets ??= t + 5 * HOUR; w.resets ??= t + 7 * DAY; }   // a window begins with its first use
    t += MIN;
  }
  return plan(null);
}

export type Estimate = { minutes: number; finish_at: string; guess: boolean; limit: 'fits' | 'session' | 'week' | 'unknown';
  session_pct: number | null; pause_at: string | null; goes_on_at: string | null; left_out: number };
/** For the phone. `notes`: those still to be built, in order, with the build of one that has begun. `start`: when it (next) builds. */
export function estimate(notes: { project: string; task_id: string | null }[], atOnce: number, start = Date.now()): Estimate | null {
  if (!notes.length) return null;
  const typical = notes.map(n => typicalMinutes(n.project)), { builds } = past();
  // One that works already: what is left of a typical one, and never "nearly done", because the long ones take much longer.
  const left = notes.map((n, i) => Math.max(typical[i].minutes * 0.3, typical[i].minutes - (n.task_id ? builds.get(n.task_id)?.minutes ?? 0 : 0)));
  const window = (name: string): Window | null => { const w = usageStatus().windows.find(x => x!.window === name);
    return !w ? null : w.utilization === null || !w.resets_at ? { used: 0, resets: null } : { used: w.utilization, resets: Date.parse(w.resets_at) }; };
  const five = window('five_hour'), week = window('seven_day'), rate = five && week ? usageRate() : null;
  const p = play(left, Math.max(1, Math.min(atOnce, maxTasks())), start, five ?? { used: 0, resets: null }, week ?? { used: 0, resets: null }, rate);
  const pause = p.pauses.find(x => x.to - x.from >= SHORT_WAIT);
  const five5 = (ms: number) => new Date(Math.ceil(ms / (5 * MIN)) * 5 * MIN).toISOString();   // to 5 minutes: it isn't more exact than that
  const minutes = Math.max(5, Math.ceil((p.ends - Date.now()) / (5 * MIN)) * 5);
  return { minutes: start > Date.now() ? Math.max(5, Math.ceil(p.minutes / 5) * 5) : minutes, finish_at: five5(p.ends), guess: typical.some(x => !x.known),
    limit: !rate ? 'unknown' : p.week_at !== null ? 'week' : pause ? 'session' : 'fits',
    session_pct: rate && p.week_at === null && !pause ? Math.min(95, Math.round(p.peak / 5) * 5) : null,
    pause_at: p.week_at !== null ? five5(p.week_at) : pause ? five5(pause.from) : null, goes_on_at: pause && p.week_at === null ? new Date(pause.to).toISOString() : null, left_out: p.left_out };
}
