// Automatic runs (milestone 7, extended 2026-12-14). Two lists, both filled only by the developer:
// - "When the session resets" ('reset'): run as soon as the 5-hour session has room: right away if it has, otherwise
//   right after it resets. Tasks cut off by the session limit join it by themselves (a switch, on by default).
// - "Before usage resets" ('leftover'): use allowance that would otherwise go unused: by default in the last day before
//   the weekly window resets, and optionally in the last hour of each 5-hour window.
// Any unfinished task can go in (queued ones start; stopped or failed ones continue their own session), and so can an
// open note of a project with code (it becomes a task). One at a time, never while offline, and never when the plan is
// nearly used up.
// What may run: only tasks the developer put in the list themselves. A note never runs unless they moved it there.
// What an automatic run may not do: push, deploy or publish (the guard denies it; memory.ts), and its work waits for
// the developer to review and merge. The agent is told to say plainly what it didn't finish.
import { WORKTREES_DIR } from './config.ts';
import { db, inBatch, now, updateTask, type Task } from './db.ts';
import { emit, subscribe } from './events.ts';
import { notify } from './push.ts';
import { usageStatus } from './usage.ts';
import { status as macStatus } from './power.ts';
import { proposeRules, danger } from './memory.ts';
import { resume, startQueued } from './agent.ts';
import { activeTasks, noRoom, waitingTasks } from './capacity.ts';

db.exec('create table if not exists settings (key text primary key, value text not null)');

export type AutoSettings = { week: boolean; five_hour: boolean; after_limit: boolean };
const DEFAULTS: AutoSettings = { week: true, five_hour: false, after_limit: true };
const RESET_MAX = 80;   // "when the session resets": start while the 5-hour window is under this
export const CONTINUE = 'Continue the task from where you stopped and finish it. If something blocks you, say plainly what is left.';
const WEEK_LEAD_H = Number(process.env.DEVOS_AUTORUN_WEEK_HOURS ?? 24);    // the last day before the week resets
const FIVE_LEAD_MIN = Number(process.env.DEVOS_AUTORUN_5H_MINUTES ?? 60);  // the last hour of a 5-hour window
const WEEK_MAX = 90, FIVE_MAX = 80, FIVE_MAX_IN_WEEK_RUN = 85;             // percent used: above these, nothing starts

export function autoSettings(): AutoSettings {
  const r = db.prepare("select value from settings where key = 'autorun'").get() as { value: string } | undefined;
  return { ...DEFAULTS, ...(r ? JSON.parse(r.value) : {}) };
}

export function setAutoSettings(b: { week?: unknown; five_hour?: unknown; after_limit?: unknown }) {
  const s = autoSettings();
  if (typeof b.week === 'boolean') s.week = b.week;
  if (typeof b.five_hour === 'boolean') s.five_hour = b.five_hour;
  if (typeof (b as any).after_limit === 'boolean') s.after_limit = (b as any).after_limit;
  db.prepare("insert into settings (key, value) values ('autorun', ?) on conflict(key) do update set value = excluded.value").run(JSON.stringify(s));
  publish(); void tick();
  return autoStatus();
}

const getTask = (id: string) => db.prepare('select * from tasks where id = ?').get(id) as Task | undefined;
/** Not finished: may go in a list. Queued ones start; the others continue their session. */
export const UNFINISHED = ['queued', 'interrupted', 'failed', 'needs_you'];
const waiting = (when?: 'leftover' | 'reset') => (db.prepare(`select * from tasks where auto_run = 1 and run_request is null and status in (${UNFINISHED.map(() => '?').join(', ')})
  ${when ? 'and auto_when = ?' : ''} order by coalesce(auto_added_at, created_at)`).all(...UNFINISHED, ...(when ? [when] : [])) as Task[]);
const runningAuto = () => db.prepare("select * from tasks where auto_started_at is not null and status in ('running', 'waiting_approval', 'paused_offline')").get() as Task | undefined;

/** Put an unfinished task in a list, or take it out. The developer does this (from the phone); so does a task cut off
 *  by the session limit, when the developer left that switch on. */
export function setAutoRun(taskId: string, on: boolean, when: 'leftover' | 'reset' = 'leftover'): Task {
  const t = getTask(taskId); if (!t) throw new Error('unknown task');
  if (on && !UNFINISHED.includes(t.status)) throw new Error(`a ${t.status} task can't wait for an automatic run`);
  if (on && t.run_request) throw new Error('it already starts by itself, as soon as the Mac has room');
  if (on && t.folder) throw new Error('a Claude Code session continued from the phone only runs while you watch');
  if (on && t.status !== 'queued' && !t.session_id) throw new Error("this task has no session to continue: start it again instead");
  if (!['leftover', 'reset'].includes(when)) throw new Error('unknown list');
  db.prepare('update tasks set auto_run = ?, auto_when = ?, auto_added_at = ?, updated_at = ? where id = ?').run(on ? 1 : 0, when, on ? now() : null, now(), taskId);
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

/** "When the session resets": now, if the 5-hour session has room (or has reset since the last reading); otherwise when it resets. */
export function decideReset(nowMs = Date.now(), windows?: Win[]): Decision {
  const ws = windows ?? (usageStatus().windows.filter(Boolean) as Win[]);
  const five = ws.find(w => w.window === 'five_hour'), week = ws.find(w => w.window === 'seven_day');
  const no = (why: string, opens_at: string | null = null): Decision => ({ go: false, why, window: null, resets_at: null, opens_at });
  if (week && !week.stale && week.utilization !== null && week.utilization >= 97) return no(`The week is ${Math.round(week.utilization)}% used.`, week.resets_at);
  // A session nothing has used yet has no reset time: right after a reset, or after signing in to another Claude account.
  if (five && !five.resets_at && !five.stale && five.utilization !== null && five.utilization < RESET_MAX)
    return { go: true, why: `Your session has room (${Math.round(five.utilization)}% used).`, window: 'five_hour', resets_at: null, opens_at: null };
  if (!five || five.utilization === null || !five.resets_at) return no('No reading of your 5-hour session yet.');
  const resetSince = Date.parse(five.resets_at) <= nowMs;
  if (resetSince) return { go: true, why: 'Your session has reset.', window: 'five_hour', resets_at: five.resets_at, opens_at: null };
  if (five.stale) return no('No fresh reading of your session.', five.resets_at);
  if (five.utilization < RESET_MAX) return { go: true, why: `Your session has room (${Math.round(five.utilization)}% used).`, window: 'five_hour', resets_at: five.resets_at, opens_at: null };
  return no(`Your session is ${Math.round(five.utilization)}% used; it resets soon.`, five.resets_at);
}

/** The plan's window that is used up now, and when it resets; null when there is room, or no reading. A reading of a full
 *  window holds until that window resets, however old it is. */
export function usedUp(windows?: Win[]): { window: string; resets_at: string } | null {
  const ws = windows ?? (usageStatus().windows.filter(Boolean) as Win[]);
  const full = ws.filter(w => ['five_hour', 'seven_day'].includes(w.window) && w.utilization !== null && w.utilization >= 98 && !!w.resets_at) as (Win & { resets_at: string })[];
  return full.sort((a, b) => b.resets_at.localeCompare(a.resets_at))[0] ?? null;
}

export function autoStatus() {
  const running = runningAuto() ?? null;
  return { settings: autoSettings(), waiting: waiting(), running, decision: decide(), reset_decision: decideReset(),
    rules: 'Only tasks you put in this list run by themselves, one at a time. They never push, deploy or publish, and their work waits for you to review and merge.' };
}

let lastPublished = '';
function publish() {
  const s = autoStatus();
  const key = JSON.stringify([s.settings, s.waiting.map(t => [t.id, t.auto_when]), s.running?.id, s.decision.go, s.decision.why, s.decision.opens_at,
    s.reset_decision.go, s.reset_decision.why, s.reset_decision.opens_at]);
  if (key === lastPublished) return;
  lastPublished = key;
  emit(null, 'autorun', s);
}

const short = (s: string) => (s.length > 90 ? `${s.slice(0, 90)}…` : s).replace(/\s+/g, ' ');

/** Start (queued) or continue (stopped, failed) the oldest task in a list, with the permissions the developer's
 *  memory pre-approves (ADR 0008). */
function start(t: Task, d: Decision): Task {
  const rules = proposeRules(`${WORKTREES_DIR}/${t.project}-${t.id}`).allow.map(p => p.rule).filter(r => !danger(r));
  db.prepare('update tasks set auto_started_at = ?, auto_run = 0 where id = ?').run(now(), t.id);
  let task: Task;
  if (t.status === 'queued') task = startQueued(t.id, rules);
  else {
    db.prepare('update tasks set allowed_rules = ? where id = ?').run(JSON.stringify(rules), t.id);
    task = resume(t.id, CONTINUE, true);
  }
  emit(t.id, 'autorun_started', { window: d.window, resets_at: d.resets_at, why: d.why, list: t.auto_when });
  const verb = t.status === 'queued' ? 'started' : 'continued';
  const when = t.auto_when === 'reset' ? 'now that your session has room' : d.window === 'five_hour' ? 'before your 5-hour window resets' : 'before your weekly usage resets';
  void notify('DevOS', `${t.project}: ${verb} automatically ${when}: ${short(t.prompt)}`, { task_id: t.id }, t.id).catch(() => {});
  return task;
}

/** Did this task stop because the plan's limit was reached (not the network, not the task)? */
export const hitLimit = (text: string | null | undefined) =>
  !!text && /limit/i.test(text) && /(reach|hit|exceed|resets?\b|usage|rate)/i.test(text) && !/ENOTFOUND|ECONNRESET|network/i.test(text);

let ticking = false;
/** Check whether a run may start, and start one. Called every few minutes and when something relevant changes. */
export async function tick(nowMs = Date.now()): Promise<Task | null> {
  if (ticking) return null;
  ticking = true;
  try {
    if (runningAuto() || macStatus().online === false) return null;
    // "When the session resets" first: the developer is waiting for those.
    const r = waiting('reset')[0], l = waiting('leftover')[0];
    const dr = r ? decideReset(nowMs) : null, dl = l ? decide(nowMs) : null;
    const [next, d] = dr?.go ? [r, dr] : dl?.go ? [l, dl] : [null, null];
    if (!next || !d) return null;
    if (waitingTasks() || noRoom(activeTasks())) return null;   // your own tasks go first; looked at again in 5 minutes
    try { return start(next!, d); }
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

/** Builds you paused go on by themselves once the session they were paused in has reset (ADR 0047). A week that's used up
 *  holds them until it resets. */
export function resumePaused(nowMs = Date.now(), windows?: Win[]): string[] {
  const due = (db.prepare("select * from tasks where status = 'paused' and pause is not null").all() as Task[])
    .map(t => ({ t, mark: JSON.parse(t.pause!) as { at: string; until: string | null } }))
    .filter(d => !!d.mark.until && Date.parse(d.mark.until) <= nowMs);
  if (!due.length || macStatus().online === false) return [];
  const full = usedUp(windows), hold = (id: string, until: string | null, at: string) =>
    emit(id, 'task', updateTask(id, { pause: JSON.stringify({ at, until }) }));
  const went: string[] = [];
  for (const { t, mark } of due) {
    if (full && Date.parse(full.resets_at) > nowMs) { hold(t.id, full.resets_at, mark.at); continue; }
    try {
      resume(t.id, 'continue', true);
      went.push(t.id);
      void notify('DevOS', `${t.project}: your session has reset, so the build you paused goes on: ${short(t.prompt)}`, { task_id: t.id }, t.id).catch(() => {});
    } catch (e) {   // e.g. its folder is gone: it waits for a tap, and says why
      hold(t.id, null, mark.at);
      emit(t.id, 'error', { message: `couldn't continue by itself: ${(e as Error).message.slice(0, 300)}` });
    }
  }
  return went;
}

let resetTimer: NodeJS.Timeout | null = null;
/** Look again a little after the session resets, so a waiting task starts then, not up to 5 minutes later. */
function watchReset() {
  if (resetTimer) clearTimeout(resetTimer);
  const opens = waiting('reset').length ? decideReset().opens_at : null;
  if (!opens) return;
  const ms = Date.parse(opens) - Date.now() + 20_000;
  if (ms > 0 && ms < 24 * 3_600_000) resetTimer = setTimeout(() => void tick(), ms).unref();
}

export function startAutorun() {
  setTimeout(() => void tick(), 60_000).unref();
  setInterval(() => resumePaused(), 30_000).unref();
  setInterval(() => void tick(), 5 * 60_000).unref();
  subscribe(e => {
    const d = e.data as any;
    // A task cut off by the session limit: continue it when the session resets (if the developer left that on).
    // Claude Code says so with a rejected rate-limit event or terminal reason (limit_hit), or in its result text.
    const t = e.kind === 'limit_hit' && e.task_id ? getTask(e.task_id) : e.kind === 'task' && d?.status === 'failed' && hitLimit(d.result) ? d as Task : null;
    if (t && t.status === 'failed' && t.session_id && !t.auto_run && autoSettings().after_limit && !inBatch(t.id)) {   // a batch continues its own
      const d = t;
      try {
        setAutoRun(d.id, true, 'reset');
        emit(d.id, 'paused', { reason: 'usage_limit' });
        const at = decideReset().opens_at;
        const when = at ? new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : 'it resets';
        void notify('DevOS', `${d.project}: stopped by your session limit. It continues when the session resets${at ? ` at ${when}` : ''}.`, { task_id: d.id }, d.id).catch(() => {});
      } catch { /* not resumable: leave it for the developer */ }
    }
    // When an automatic run ends, or usage or a list changes, look again (the next one may start).
    if (e.kind === 'usage' || (e.kind === 'task' && d?.auto_started_at && !['running', 'waiting_approval', 'queued'].includes(d.status))) setTimeout(() => void tick(), 5_000).unref();
    if (e.kind === 'usage' || e.kind === 'autorun') watchReset();
  });
}
