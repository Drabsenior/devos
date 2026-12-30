// Subscription usage (milestone 4, ADR 0004): the 5-hour and weekly windows from the freshest source, each with
// its age, plus what DevOS itself spent. Every number is a reading or an estimate, labelled as such.
// Sources, checked 2026-12-13 (Claude Code 2.1.346, SDK 0.3.337):
//   live  `rate_limit_event` at the start of every task run: `unifiedWindows` {five_hour, seven_day} as 0-1, resetsAt in epoch s
//   poll  the SDK's experimental usage call in a session with no turn: about 0.6 s, no model call, one decimal, ~8 windows
// The usage call fails once a one-shot query has finished, so there is no "after the task" reading.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { existsSync } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE_BIN, PROJECTS_DIR, agentEnv } from './config.ts';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { accountDir, accountsView, activeAccount, checkLogins, login, type AccountId } from './accounts.ts';
import { notify } from './push.ts';

db.exec(`
  create table if not exists usage_readings (id integer primary key autoincrement, at text not null, source text not null,
    window text not null, utilization real not null, resets_at text);
  create table if not exists usage_alerts (window text not null, resets_at text not null, threshold integer not null,
    at text not null, primary key (window, resets_at, threshold));
  create table if not exists usage_notices (window text not null, resets_at text not null, kind text not null,
    at text not null, primary key (window, resets_at, kind));
  create table if not exists settings (key text primary key, value text not null);
`);
const tcols = new Set((db.prepare('pragma table_info(tasks)').all() as any[]).map(c => c.name));
if (!tcols.has('tokens')) db.exec('alter table tasks add column tokens text');   // {model: {in, out, cache_read, cache_write}}, each run's own part summed

// Whose reading it is: 'main' or 'second' (accounts.ts), or the id of an account no longer signed in there.
if (!(db.prepare('pragma table_info(usage_readings)').all() as any[]).some(c => c.name === 'account'))
  db.exec("alter table usage_readings add column account text not null default 'main'");

const POLL_MS = Number(process.env.DEVOS_USAGE_POLL_MS ?? 10 * 60_000);
const STALE_MS = 15 * 60_000;
const THRESHOLDS = (process.env.DEVOS_USAGE_WARN ?? '70,90').split(',').map(Number).filter(n => n > 0 && n <= 100);
const LABEL: Record<string, string> = { five_hour: '5-hour window', seven_day: 'This week', seven_day_opus: 'This week, Opus', seven_day_sonnet: 'This week, Sonnet' };

type Reading = { at: string; source: string; window: string; utilization: number; resets_at: string | null };

function record(source: 'task' | 'poll', window: string, utilization: number, resets_at: string | null, account: AccountId) {
  if (!Number.isFinite(utilization)) return;
  db.prepare('insert into usage_readings (at, source, window, utilization, resets_at, account) values (?, ?, ?, ?, ?, ?)')
    .run(now(), source, window, Math.round(utilization * 10) / 10, resets_at, account);
}

/** A task's `rate_limit_event`. `unifiedWindows` isn't in the SDK's types; fall back to the typed single window. */
export function onRateLimitEvent(info: any, account: AccountId = activeAccount()) {
  const uw = info?.unifiedWindows as Record<string, { utilization?: number; resetsAt?: number }> | undefined;
  const iso = (s?: number) => (s ? new Date(s * 1000).toISOString() : null);
  if (uw) for (const [w, v] of Object.entries(uw)) { if (typeof v?.utilization === 'number') record('task', w, v.utilization * 100, iso(v.resetsAt), account); }
  else if (info?.rateLimitType && typeof info.utilization === 'number') record('task', info.rateLimitType, info.utilization * (info.utilization <= 1 ? 100 : 1), iso(info.resetsAt), account);
  // Refused: that window is used up, whatever the last reading said (so nothing restarts into the same wall).
  if (info?.status === 'rejected' && info.rateLimitType && !(uw && typeof uw[info.rateLimitType]?.utilization === 'number') && typeof info.utilization !== 'number')
    record('task', info.rateLimitType, 100, iso(info.resetsAt), account);
  publish();
}

type Tokens = { in: number; out: number; cache_read: number; cache_write: number };
export type Totals = { usd: number; models: Record<string, Tokens> };

/** The `modelUsage` and `total_cost_usd` of a result, or of the `cost-state` line Claude Code keeps in the session's log. */
export function totalsOf(modelUsage: Record<string, any> | undefined, usd: number | undefined): Totals {
  const models: Totals['models'] = {};
  for (const [m, u] of Object.entries(modelUsage ?? {})) models[m] = { in: u.inputTokens ?? 0, out: u.outputTokens ?? 0,
    cache_read: u.cacheReadInputTokens ?? 0, cache_write: u.cacheCreationInputTokens ?? 0 };
  return { usd: usd ?? 0, models };
}

const FIELDS = ['in', 'out', 'cache_read', 'cache_write'] as const;
/** What `total` adds to `before`. A resumed session goes on counting from where it was (seen 2026-12-30 with Claude Code
 *  2.1.358: a build's follow-ups were counted again with everything before them, 3.6 times too much in a week). A total
 *  that is below the one before can't include it: that run counted only itself, as earlier versions did. */
export function since(total: Totals, before: Totals | null): Totals {
  if (!before) return total;
  const less = total.usd < before.usd - 1e-9 || Object.entries(before.models).some(([m, b]) => FIELDS.some(f => (total.models[m]?.[f] ?? 0) < b[f]));
  if (less) return total;
  const models: Totals['models'] = {};
  for (const [m, t] of Object.entries(total.models)) {
    const b = before.models[m], d = Object.fromEntries(FIELDS.map(f => [f, t[f] - (b?.[f] ?? 0)])) as Tokens;
    if (FIELDS.some(f => d[f])) models[m] = d;
  }
  return { usd: total.usd - before.usd, models };
}

const LOGS = process.env.DEVOS_CLAUDE_PROJECTS ?? `${homedir()}/.claude/projects`;
/** Where a session's own count stands: the last `cost-state` in its log, which is what Claude Code goes on from when it's
 *  resumed or forked. `until`: as it stood at that time. Null when it has none. */
export async function sessionTotals(sessionId: string, until?: string): Promise<Totals | null> {
  let path: string | null = null;
  for (const d of await readdir(LOGS).catch(() => [] as string[])) if (existsSync(join(LOGS, d, `${sessionId}.jsonl`))) { path = join(LOGS, d, `${sessionId}.jsonl`); break; }
  if (!path) return null;
  let found: Totals | null = null;
  const file = await open(path);
  try {
    for await (const line of file.readLines()) {
      if (until) { const at = /"timestamp":"(\d{4}-[^"]+)"/.exec(line)?.[1]; if (at && at > until) break; }
      if (!line.startsWith('{"type":"cost-state"')) continue;
      try { const j = JSON.parse(line); found = totalsOf(j.modelUsage, j.totalCostUSD); } catch {}
    }
  } finally { await file.close(); }
  return found;
}

/** Add what one run used to the task's totals: only its own part (`since`), not the whole session's. */
export function addTaskTokens(taskId: string, used: Totals['models']) {
  if (!Object.keys(used).length) return;
  const row = db.prepare('select tokens from tasks where id = ?').get(taskId) as { tokens: string | null } | undefined;
  const t: Totals['models'] = row?.tokens ? JSON.parse(row.tokens) : {};
  for (const [model, u] of Object.entries(used)) {
    const c = (t[model] ??= { in: 0, out: 0, cache_read: 0, cache_write: 0 });
    for (const f of FIELDS) c[f] += u[f];
  }
  db.prepare('update tasks set tokens = ? where id = ?').run(JSON.stringify(t), taskId);
}

/** Once, for the builds counted too high before 2026-12-30: their totals again, from the session's own count, less what a
 *  session continued from the Mac had already used. The old figures stay in `counted_before`. Never raises a total, and
 *  leaves alone what it can't tell (no log any more, or running now: that one is tried again at the next start). */
export async function recountTasks(): Promise<number> {
  if (db.prepare("select 1 from settings where key = 'usage_recounted'").get()) return 0;
  if (!(db.prepare('pragma table_info(tasks)').all() as any[]).some(c => c.name === 'counted_before')) db.exec('alter table tasks add column counted_before text');
  let fixed = 0, left = false;
  const rows = db.prepare(`select id, session_id, created_at from tasks where session_id is not null and cost_usd > 0 and counted_before is null
    and id not in (select task_id from events where kind = 'resumed' and json_extract(data, '$.fresh') = 1)`).all() as { id: string; session_id: string; created_at: string }[];
  for (const r of rows) {
    const total = await sessionTotals(r.session_id);
    if (!total) continue;
    const from = db.prepare("select json_extract(data, '$.session') s from events where task_id = ? and kind = 'continued'").get(r.id) as { s: string } | undefined;
    const own = since(total, from ? await sessionTotals(from.s, r.created_at) : null);
    const t = db.prepare('select status, session_id, cost_usd, tokens from tasks where id = ?').get(r.id) as { status: string; session_id: string; cost_usd: number; tokens: string | null } | undefined;
    if (!t) continue;
    if (['running', 'waiting_approval'].includes(t.status) || t.session_id !== r.session_id) { left = true; continue; }
    if (own.usd >= t.cost_usd - 0.005) continue;
    db.prepare('update tasks set counted_before = ?, cost_usd = ?, tokens = ? where id = ?')
      .run(JSON.stringify({ cost_usd: t.cost_usd, tokens: t.tokens }), own.usd, JSON.stringify(own.models), r.id);
    fixed++;
  }
  if (!left) db.prepare("insert or replace into settings (key, value) values ('usage_recounted', ?)").run(now());
  if (fixed) { console.log(`[usage] ${fixed} builds were counted more than once: corrected`); publish(); }
  return fixed;
}

/** All of a task's tokens, from its `tokens` column: in, out and cache, every model. */
function totalTokens(json: string | null): number {
  const t = json ? JSON.parse(json) as Record<string, Record<string, number>> : {};
  return Object.values(t).reduce((n, m) => n + Object.values(m).reduce((a, b) => a + b, 0), 0);
}

let polling: Promise<void> | null = null; let lastPoll = 0; const pollErrors: Partial<Record<AccountId, string>> = {};
/** Read the usage of each signed-in account. */
export function poll(): Promise<void> {
  if (polling) return polling;
  lastPoll = Date.now();
  polling = (async () => {
    try {
      await followLogins();
      await Promise.all([pollAccount('main'), ...(login('second').signed_in ? [pollAccount('second')] : [])]);
    } finally { polling = null; publish(); }
  })();
  return polling;
}

/** A folder signed in as somebody else now (/login in the terminal): the earlier account's readings are put away under
 *  its id, and come back if it does. True when that happened. */
async function followLogins(): Promise<boolean> {
  const changed = await checkLogins();
  for (const c of changed) {
    db.prepare('update usage_readings set account = ? where account = ?').run(c.from, c.id);
    db.prepare('update usage_readings set account = ? where account = ?').run(c.id, c.to);
  }
  return changed.length > 0;
}

/** Read the usage API from a session that never takes a turn (no model call). */
async function pollAccount(account: AccountId) {
  let release: () => void = () => {};
  const input = (async function* () { await new Promise<void>(r => (release = r)); })();
  const q = query({ prompt: input as any, options: { cwd: PROJECTS_DIR, pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'haiku', settingSources: [], tools: [], env: agentEnv(accountDir(account)) } as any });
  try {
    const u: any = await Promise.race([q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), 30_000))]);
    if (!u?.rate_limits_available || !u.rate_limits) throw new Error('this account has no plan usage to read');
    for (const [w, v] of Object.entries(u.rate_limits as Record<string, any>)) {
      const pct = v?.utilization_precise ?? v?.utilization;
      if (typeof pct === 'number') record('poll', w, pct, v.resets_at ?? null, account);
    }
    delete pollErrors[account];
  } catch (e) { pollErrors[account] = (e as Error).message.slice(0, 200); }
  finally { release(); q.close(); }
}

/** On request from the phone, at most once a minute. */
export function pollSoon() { if (Date.now() - lastPoll > 60_000) void poll(); }

/**
 * The current value of a window: the newest reading, except that a poll older than a task reading in the same window
 * can't lower it (spike 03: the polled figure lagged real use by 30+ minutes, task readings didn't). A window whose
 * reset time has passed has no current value until something reads it again.
 */
function windowNow(w: string, account: AccountId = activeAccount()) {
  const rows = db.prepare('select at, source, window, utilization, resets_at from usage_readings where window = ? and account = ? order by id desc limit 20').all(w, account) as Reading[];
  if (!rows.length) return null;
  let best = rows[0];
  const task = rows.find(r => r.source === 'task');
  let poll_lagging = false;
  if (best.source === 'poll' && task && task.resets_at === best.resets_at && task.utilization > best.utilization + 0.5) { best = task; poll_lagging = true; }
  const reset = !!best.resets_at && Date.parse(best.resets_at) < Date.now();
  const age_s = Math.round((Date.now() - Date.parse(best.at)) / 1000);
  return { window: w, label: LABEL[w] ?? w.replace(/_/g, ' '), utilization: reset ? null : best.utilization, resets_at: best.resets_at,
    as_of: best.at, age_s, stale: reset || age_s * 1000 > STALE_MS, reset_since: reset ? best.resets_at : null,
    source: best.source === 'task' ? 'reported with a task' : 'Anthropic usage check', poll_lagging };
}

function spent(sinceIso: string) {
  const t = db.prepare('select count(*) n, coalesce(sum(cost_usd), 0) usd from tasks where updated_at >= ?').get(sinceIso) as { n: number; usd: number };
  const hasInbox = !!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'inbox'").get();   // made by inbox.ts
  const i = (hasInbox ? db.prepare('select count(*) n, coalesce(sum(cost_usd), 0) usd from inbox where created_at >= ?').get(sinceIso) : { n: 0, usd: 0 }) as { n: number; usd: number };
  const rows = db.prepare('select tokens from tasks where updated_at >= ?').all(sinceIso) as { tokens: string | null }[];
  return { tasks: t.n, tasks_tokens: rows.reduce((n, r) => n + totalTokens(r.tokens), 0), tasks_usd_estimate: t.usd, thoughts: i.n, router_usd_estimate: i.usd };
}

export function usageStatus() {
  const windows = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'].map(w => windowNow(w)).filter(Boolean);
  const accounts = accountsView().map(a => ({ ...a, windows: ['five_hour', 'seven_day'].map(w => windowNow(w, a.id)).filter(Boolean), error: pollErrors[a.id] ?? null }));
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const top = (db.prepare("select id, project, prompt, status, cost_usd, tokens, updated_at from tasks where updated_at >= ? and tokens is not null")
    .all(new Date(Date.now() - 7 * 86_400_000).toISOString()) as any[]).sort((a, b) => totalTokens(b.tokens) - totalTokens(a.tokens)).slice(0, 8)
    .map(r => ({ ...r, tokens: JSON.parse(r.tokens) }));
  return { windows, accounts, poll_error: pollErrors[activeAccount()] ?? null, notify: notifySettings(), today: spent(midnight.toISOString()), week: spent(new Date(Date.now() - 7 * 86_400_000).toISOString()), top_tasks: top,
    note: 'Percentages are your whole Claude plan (this Mac, your other devices and claude.ai), not just DevOS. Tokens include the context Claude re-reads from its cache, which is usually most of them.' };
}

// ---- Notifications about the windows themselves (asked 2026-12-14): a session or week about to reset, the limit
// reached, and the reset. Each at most once per window; each can be switched off on the phone. "Session" is the
// 5-hour window, as claude.ai calls it.
export type NotifySettings = { percent: boolean; soon: boolean; limit: boolean; reset: boolean };
const NOTIFY_DEFAULTS: NotifySettings = { percent: true, soon: true, limit: true, reset: true };
const SOON_MS: Record<string, number> = { five_hour: Number(process.env.DEVOS_SESSION_SOON_MIN ?? 30) * 60_000, seven_day: 24 * 3_600_000 };
const NAME: Record<string, string> = { five_hour: 'session', seven_day: 'week' };

export function notifySettings(): NotifySettings {
  const r = db.prepare("select value from settings where key = 'usage_notify'").get() as { value: string } | undefined;
  return { ...NOTIFY_DEFAULTS, ...(r ? JSON.parse(r.value) : {}) };
}
export function setNotifySettings(b: Record<string, unknown>) {
  const s = notifySettings();
  for (const k of Object.keys(NOTIFY_DEFAULTS) as (keyof NotifySettings)[]) if (typeof b[k] === 'boolean') s[k] = b[k] as boolean;
  db.prepare("insert into settings (key, value) values ('usage_notify', ?) on conflict(key) do update set value = excluded.value").run(JSON.stringify(s));
  return usageStatus();
}

const clock = (iso: string) => { const t = new Date(iso); return `${t.getHours() % 12 || 12}:${String(t.getMinutes()).padStart(2, '0')} ${t.getHours() < 12 ? 'AM' : 'PM'}`; };
const inWords = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m >= 120 ? `${Math.round(m / 60)} h` : `${m} min`; };

/** The latest reading of a window, before any reset hides its number. */
const lastReading = (w: string) => db.prepare('select * from usage_readings where window = ? and account = ? order by id desc limit 1').get(w, activeAccount()) as Reading | undefined;
/** Notices are said once per window, and each account has its own windows. */
const own = (w: string) => (activeAccount() === 'main' ? w : `${activeAccount()}:${w}`);

function once(window: string, resets_at: string, kind: string) {
  return db.prepare('insert or ignore into usage_notices (window, resets_at, kind, at) values (?, ?, ?, ?)').run(own(window), resets_at, kind, now()).changes > 0;
}

/** What to say now, if anything: called every minute and after every reading. Returns the notices sent. */
export function windowNotices(nowMs = Date.now(), send = (title: string, body: string, window: string) =>
  void notify(title, body, { screen: 'usage' }, `usage-${window}`).catch(() => {})): string[] {
  const s = notifySettings(); const sent: string[] = [];
  for (const w of ['five_hour', 'seven_day']) {
    const r = lastReading(w); if (!r?.resets_at) continue;
    const reset = Date.parse(r.resets_at), left = reset - nowMs, name = NAME[w];
    const say = (kind: string, title: string, body: string) => { if (once(w, r.resets_at!, kind)) { send(title, body, w); sent.push(`${w}:${kind}`); } };
    if (left > 0) {
      if (s.limit && r.utilization >= 99.5)
        say('limit', `Claude ${name} limit reached`, `Your ${name === 'week' ? 'weekly limit' : '5-hour session'} is used up. It resets at ${clock(r.resets_at)} (in ${inWords(left)}).`);
      else if (s.soon && left <= SOON_MS[w] && r.utilization > 0 && r.utilization < 99.5)
        say('soon', `Claude ${name} ends in ${inWords(left)}`, w === 'seven_day'
          ? `Your week resets at ${clock(r.resets_at)} with ${Math.round(100 - r.utilization)}% unused. Queued work in Automatic runs can use it.`
          : `Your 5-hour session resets at ${clock(r.resets_at)} with ${Math.round(100 - r.utilization)}% unused.`);
    } else if (s.reset && -left < 6 * 3_600_000 && (w === 'seven_day' || r.utilization >= 50)) {
      // A fresh window. For the session, only worth a push when the old one was at least half used.
      say('reset', `Claude ${name} reset`, w === 'seven_day' ? 'A new week of Claude usage has started.' : 'A fresh 5-hour session is available.');
    }
  }
  return sent;
}

/** Push a warning once per window per threshold (ADR 0004 decision 5: overage is off, so warn early). */
function warn(s: ReturnType<typeof usageStatus>) {
  if (!notifySettings().percent) return;
  for (const w of s.windows) {
    if (!w || w.utilization === null || !w.resets_at || !['five_hour', 'seven_day'].includes(w.window)) continue;
    for (const th of THRESHOLDS) {
      if (w.utilization < th) continue;
      const r = db.prepare('insert or ignore into usage_alerts (window, resets_at, threshold, at) values (?, ?, ?, ?)').run(own(w.window), w.resets_at, th, now());
      if (!r.changes) continue;
      const mins = Math.max(0, Math.round((Date.parse(w.resets_at) - Date.now()) / 60_000));
      const left = mins >= 120 ? `${Math.round(mins / 60)} h` : `${mins} min`;
      void notify('DevOS', `Claude usage: ${w.label} at ${Math.round(w.utilization)}%, resets in ${left}`, { screen: 'usage' }, `usage-${w.window}`).catch(() => {});
    }
  }
}

let lastPublished = '';
function publish() {
  const s = usageStatus();
  const key = JSON.stringify(s.windows.map(w => [w!.window, w!.utilization, w!.resets_at, w!.as_of])) + s.poll_error + JSON.stringify(s.accounts.map(a => [a.active, a.signed_in, a.email, a.running, a.windows.map(w => [w!.utilization, w!.as_of])]));
  if (key === lastPublished) return;
  lastPublished = key;
  emit(null, 'usage', s);
  warn(s);
}

export function startUsage() {
  void recountTasks().catch(e => console.log(`[usage] recount failed: ${(e as Error).message}`));
  void poll();
  setInterval(() => void poll(), POLL_MS).unref();
  setInterval(() => { publish(); windowNotices(); }, 60_000).unref();   // ages and resets move even when no reading arrives
  setInterval(() => void followLogins().then(changed => { if (changed) void poll(); }), 60_000).unref();   // a /login in the terminal
}
