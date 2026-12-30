// Subscription usage (milestone 4, ADR 0004): the 5-hour and weekly windows from the freshest source, each with
// its age, plus what DevOS itself spent. Every number is a reading or an estimate, labelled as such.
// Sources, checked 2026-12-13 (Claude Code 2.1.346, SDK 0.3.337):
//   live  `rate_limit_event` at the start of every task run: `unifiedWindows` {five_hour, seven_day} as 0-1, resetsAt in epoch s
//   poll  the SDK's experimental usage call in a session with no turn: about 0.6 s, no model call, one decimal, ~8 windows
// The usage call fails once a one-shot query has finished, so there is no "after the task" reading.
import { query } from '@anthropic-ai/claude-agent-sdk';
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
if (!tcols.has('tokens')) db.exec('alter table tasks add column tokens text');   // {model: {in, out, cache_read, cache_write}}, summed over runs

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

/** Add one run's `modelUsage` to the task's totals. A resumed run reports only its own tokens (checked), so summing is right. */
export function addTaskTokens(taskId: string, modelUsage: Record<string, any> | undefined) {
  if (!modelUsage) return;
  const row = db.prepare('select tokens from tasks where id = ?').get(taskId) as { tokens: string | null } | undefined;
  const t: Record<string, { in: number; out: number; cache_read: number; cache_write: number }> = row?.tokens ? JSON.parse(row.tokens) : {};
  for (const [model, u] of Object.entries(modelUsage)) {
    const c = (t[model] ??= { in: 0, out: 0, cache_read: 0, cache_write: 0 });
    c.in += u.inputTokens ?? 0; c.out += u.outputTokens ?? 0; c.cache_read += u.cacheReadInputTokens ?? 0; c.cache_write += u.cacheCreationInputTokens ?? 0;
  }
  db.prepare('update tasks set tokens = ? where id = ?').run(JSON.stringify(t), taskId);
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
  void poll();
  setInterval(() => void poll(), POLL_MS).unref();
  setInterval(() => { publish(); windowNotices(); }, 60_000).unref();   // ages and resets move even when no reading arrives
  setInterval(() => void followLogins().then(changed => { if (changed) void poll(); }), 60_000).unref();   // a /login in the terminal
}
