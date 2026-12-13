// Automatic runs (milestone 7). Queued tasks the developer put in the "run before usage resets" list start by
// themselves when the plan has allowance that would otherwise go unused: by default in the last day before the weekly
// window resets, and optionally in the last hour of each 5-hour window. One at a time, never while offline, and never
// when the plan is nearly used up (the developer keeps room for their own work).
// What may run: only tasks the developer put in the list themselves. A note never runs unless they moved it there.
// What an automatic run may not do: push, deploy or publish (the guard denies it; memory.ts), and its work waits for
// the developer to review and merge. The agent is told to say plainly what it didn't finish.
import { WORKTREES_DIR } from './config.ts';
import { db, now, type Task } from './db.ts';
import { emit, subscribe } from './events.ts';
import { notify, pushConfigured } from './push.ts';
import { usageStatus } from './usage.ts';
import { status as macStatus } from './power.ts';
import { proposeRules, danger } from './memory.ts';
import { startQueued } from './agent.ts';

db.exec('create table if not exists settings (key text primary key, value text not null)');

export type AutoSettings = { week: boolean; five_hour: boolean };
const DEFAULTS: AutoSettings = { week: true, five_hour: false };
const WEEK_LEAD_H = Number(process.env.DEVOS_AUTORUN_WEEK_HOURS ?? 24);    // the last day before the week resets
const FIVE_LEAD_MIN = Number(process.env.DEVOS_AUTORUN_5H_MINUTES ?? 60);  // the last hour of a 5-hour window
const WEEK_MAX = 90, FIVE_MAX = 80, FIVE_MAX_IN_WEEK_RUN = 85;             // percent used: above these, nothing starts

export function autoSettings(): AutoSettings {
  const r = db.prepare("select value from settings where key = 'autorun'").get() as { value: string } | undefined;
  return { ...DEFAULTS, ...(r ? JSON.parse(r.value) : {}) };
}

export function setAutoSettings(b: { week?: unknown; five_hour?: unknown }) {
  const s = autoSettings();
  if (typeof b.week === 'boolean') s.week = b.week;
  if (typeof b.five_hour === 'boolean') s.five_hour = b.five_hour;
  db.prepare("insert into settings (key, value) values ('autorun', ?) on conflict(key) do update set value = excluded.value").run(JSON.stringify(s));
  publish(); void tick();
  return autoStatus();
}

const getTask = (id: string) => db.prepare('select * from tasks where id = ?').get(id) as Task | undefined;
const waiting = () => db.prepare("select * from tasks where status = 'queued' and auto_run = 1 order by created_at").all() as Task[];
const runningAuto = () => db.prepare("select * from tasks where auto_started_at is not null and status in ('running', 'waiting_approval', 'paused_offline')").get() as Task | undefined;

/** Put a queued task in the list, or take it out. Only the developer does this (from the phone). */
export function setAutoRun(taskId: string, on: boolean): Task {
  const t = getTask(taskId); if (!t) throw new Error('unknown task');
  if (t.status !== 'queued') throw new Error('only a queued task can wait for an automatic run');
  db.prepare('update tasks set auto_run = ?, updated_at = ? where id = ?').run(on ? 1 : 0, now(), taskId);
  const u = getTask(taskId)!;
  emit(taskId, 'task', u); publish(); void tick();
  return u;
}

type Win = { window: string; label: string; utilization: number | null; resets_at: string | null; stale: boolean };
export type Decision = { go: boolean; why: string; window: 'seven_day' | 'five_hour' | null; resets_at: string | null; opens_at: string | null };

/** May an automatic run start now? If not, why, and when the next chance opens. */
export function decide(nowMs = Date.now(), windows?: Win[]): Decision {
  const s = autoSettings();
  const no = (why: string, opens_at: string | null = null): Decision => ({ go: false, why, window: null, resets_at: null, opens_at });
  if (!s.week && !s.five_hour) return no('Automatic runs are off.');
  const ws = windows ?? (usageStatus().windows.filter(Boolean) as Win[]);
  const get = (n: string) => ws.find(w => w.window === n);
  const fresh = (w?: Win): w is Win & { utilization: number; resets_at: string } => !!w && !w.stale && w.utilization !== null && !!w.resets_at;
  const week = get('seven_day'), five = get('five_hour');
  const reasons: string[] = []; const opens: string[] = [];
  if (s.week) {
    if (!fresh(week)) reasons.push('there is no fresh reading of your weekly usage');
    else {
      const open = Date.parse(week.resets_at) - WEEK_LEAD_H * 3_600_000;
      if (nowMs < open) { reasons.push('the week is not about to reset'); opens.push(new Date(open).toISOString()); }
      else if (week.utilization >= WEEK_MAX) reasons.push(`the week is already ${Math.round(week.utilization)}% used`);
      else if (fresh(five) && five.utilization >= FIVE_MAX_IN_WEEK_RUN) reasons.push(`the 5-hour window is ${Math.round(five.utilization)}% used; waiting for it to reset`);
      else return { go: true, why: `The week resets soon with ${Math.round(100 - week.utilization)}% left.`, window: 'seven_day', resets_at: week.resets_at, opens_at: null };
    }
  }
  if (s.five_hour) {
    if (!fresh(five)) reasons.push('there is no fresh reading of your 5-hour usage');
    else {
      const open = Date.parse(five.resets_at) - FIVE_LEAD_MIN * 60_000;
      if (nowMs < open) { reasons.push('the 5-hour window is not about to reset'); opens.push(new Date(open).toISOString()); }
      else if (five.utilization >= FIVE_MAX) reasons.push(`the 5-hour window is already ${Math.round(five.utilization)}% used`);
      else if (fresh(week) && week.utilization >= WEEK_MAX) reasons.push(`the week is already ${Math.round(week.utilization)}% used`);
      else return { go: true, why: `The 5-hour window resets soon with ${Math.round(100 - five.utilization)}% left.`, window: 'five_hour', resets_at: five.resets_at, opens_at: null };
    }
  }
  return no(`Waiting: ${reasons.join('; ')}.`, opens.sort()[0] ?? null);
}

export function autoStatus() {
  const running = runningAuto() ?? null;
  return { settings: autoSettings(), waiting: waiting(), running, decision: decide(),
    rules: 'Only tasks you put in this list run by themselves, one at a time. They never push, deploy or publish, and their work waits for you to review and merge.' };
}

let lastPublished = '';
function publish() {
  const s = autoStatus();
  const key = JSON.stringify([s.settings, s.waiting.map(t => t.id), s.running?.id, s.decision.go, s.decision.why, s.decision.opens_at]);
  if (key === lastPublished) return;
  lastPublished = key;
  emit(null, 'autorun', s);
}

const short = (s: string) => (s.length > 90 ? `${s.slice(0, 90)}…` : s).replace(/\s+/g, ' ');

/** Start the oldest task in the list, with the permissions the developer's memory pre-approves (ADR 0008). */
function start(t: Task, d: Decision): Task {
  const rules = proposeRules(`${WORKTREES_DIR}/${t.project}-${t.id}`).allow.map(p => p.rule).filter(r => !danger(r));
  db.prepare('update tasks set auto_started_at = ? where id = ?').run(now(), t.id);
  const task = startQueued(t.id, rules);
  emit(t.id, 'autorun_started', { window: d.window, resets_at: d.resets_at, why: d.why });
  const when = d.window === 'five_hour' ? 'your 5-hour window resets' : 'your weekly usage resets';
  if (pushConfigured()) void notify('DevOS', `${t.project}: started automatically before ${when}: ${short(t.prompt)}`, { task_id: t.id }, t.id).catch(() => {});
  return task;
}

let ticking = false;
/** Check whether a run may start, and start one. Called every few minutes and when something relevant changes. */
export async function tick(nowMs = Date.now()): Promise<Task | null> {
  if (ticking) return null;
  ticking = true;
  try {
    const next = waiting()[0];
    if (!next || runningAuto() || macStatus().online === false) return null;
    const d = decide(nowMs);
    if (!d.go) return null;
    try { return start(next, d); }
    catch (e) {   // e.g. the project's folder is gone: take it out of the list so the next one can run
      db.prepare('update tasks set auto_run = 0 where id = ?').run(next.id);
      emit(next.id, 'error', { message: `couldn't start automatically: ${(e as Error).message.slice(0, 300)}` });
      return null;
    }
  } finally {
    ticking = false;
    publish();
  }
}

export function startAutorun() {
  setTimeout(() => void tick(), 60_000).unref();
  setInterval(() => void tick(), 5 * 60_000).unref();
  // When an automatic run ends, or usage changes, look again (the next one may start).
  subscribe(e => {
    const d = e.data as any;
    if (e.kind === 'usage' || (e.kind === 'task' && d?.auto_started_at && !['running', 'waiting_approval', 'queued'].includes(d.status))) setTimeout(() => void tick(), 5_000).unref();
  });
}
