// Due and overdue (asked 2026-12-22: "does the system know what things are due that have not been done?", then yes to
// building it). One list across threads, notes and CRM activities. Threads get their date from the session reader (a
// deadline named in a turn, worked out from that turn's date); threads read before that, and notes, get theirs from a
// small Haiku pass here. A date found this way is unconfirmed: the phone asks "Right? / No deadline / Change date"
// (the developer would rather be asked than have it assumed). Their own date, or "no deadline", stands. CRM deadlines
// come from the CRM and are changed there. A push the morning before and the morning of; the brief lists what's late.
// Nothing is listed or pushed before DevOS looked whether it's already done (asked 2026-12-27, checks.ts, checker.ts).
import { query } from '@anthropic-ai/claude-agent-sdk';
import { CLAUDE_BIN, PROJECTS_DIR, agentEnv } from './config.ts';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { notify } from './push.ts';
import { GENERAL, NOT_IN_DONE, dueDate, outOfQuiet, getIdea } from './ideas.ts';
import { held, keyOf, settle, standing, type Standing } from './checks.ts';

db.exec('create table if not exists due_pushes (key text primary key, at text not null)');
// What DevOS found when it looked in the code for something due (donecheck.ts, ADR 0032): what it read (words, at which
// commit of main), the verdict, and, when it marked the item done, why and what it was before.
db.exec(`create table if not exists done_checks (source text not null, id text not null, words text, sha text, project text, verdict text,
  why text, commit_ref text, at text not null, marked_at text, marked_words text, was text, about text, about_words text, primary key (source, id))`);

const DAY = 86_400_000;
const localDay = (ms = Date.now()) => new Date(ms).toLocaleDateString('en-CA');
/** Days from today to a date: 0 today, 1 tomorrow, negative when late. */
export const daysTo = (d: string, nowMs = Date.now()) => Math.round((Date.parse(`${d}T12:00:00`) - Date.parse(`${localDay(nowMs)}T12:00:00`)) / DAY);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** "Tue 2026-12-15": the weekday given, so "by Friday" isn't left to the model's calendar arithmetic. */
export const withDay = (iso: string) => { const d = new Date(Date.parse(iso)); return `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${d.toLocaleDateString('en-CA')}`; };
const hasTable = (t: string) => !!db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(t);

export type DueItem = { kind?: 'reminder'; source: 'thread' | 'note' | 'activity'; id: string; project: string; title: string; what: string; due: string; days: number;
  sure: boolean; by: 'you' | 'found' | 'crm'; check: Standing | null; held: boolean };

/** Everything not done that has a date, soonest (or latest) first. */
export function dueItems(nowMs = Date.now()): DueItem[] {
  const out: DueItem[] = [];
  const look = (source: DueItem['source'], r: any) => ({ check: standing(source, r), held: held(source, r) });
  const mine = (r: any, source: 'thread' | 'note') => out.push({ source, id: r.id, project: r.project, title: r.title, what: r.due_text ?? '', due: r.due_at,
    days: daysTo(r.due_at, nowMs), ...(r.kind === 'reminder' ? { kind: 'reminder' as const } : {}), sure: r.due_by === 'you' || r.due_ok === 'yes', by: r.due_by === 'you' ? 'you' : 'found', ...look(source, r) });
  if (hasTable('threads')) for (const r of db.prepare("select * from threads where status in ('open', 'later') and due_at is not null").all()) mine(r, 'thread');
  for (const r of db.prepare(`select * from ideas where status in ('idea', 'building', 'built') and ${NOT_IN_DONE} and merged_into is null and due_at is not null`).all()) mine(r, 'note');
  if (hasTable('activities'))
    for (const a of db.prepare("select * from activities where status != 'done' and coalesce(deadline, '') != ''").all() as any[]) {
      const ms = Date.parse(a.deadline); if (!Number.isFinite(ms)) continue;
      const due = /^\d{4}-\d{2}-\d{2}$/.test(a.deadline) ? a.deadline : localDay(ms);
      out.push({ source: 'activity', id: a.id, project: a.project, title: a.title, what: '', due, days: daysTo(due, nowMs), sure: true, by: 'crm', ...look('activity', a) });
    }
  return out.sort((x, y) => x.due.localeCompare(y.due) || x.source.localeCompare(y.source));
}

/** What DevOS marked done in the last two weeks because it found it in the code, newest first, with why. */
export function doneByCheck(nowMs = Date.now()) {
  const tables = { note: ['ideas', 'deployed'], thread: ['threads', 'done'], activity: ['activities', 'done'] } as const;
  return (db.prepare('select source, id, marked_at from done_checks where marked_at > ? order by marked_at desc limit 40')
    .all(new Date(nowMs - 14 * DAY).toISOString()) as { source: keyof typeof tables; id: string; marked_at: string }[]).flatMap(m => {
    const [table, status] = tables[m.source];
    const r = hasTable(table) ? db.prepare(`select * from ${table} where id = ?`).get(m.id) as any : undefined;
    // Reopened since (their "not done", or the work moved on): no longer one of these.
    if (!r?.done_why || r.status !== status) return [];
    return [{ source: m.source, id: m.id, ...(r.kind === 'reminder' ? { kind: 'reminder' as const } : {}), project: r.project as string, title: r.title as string,
      why: `${r.done_why}${m.source === 'activity' && r.crm_open ? ' Still open in the client system.' : ''}`, at: m.marked_at }];
  });
}

/** items: still to do. review: built, waiting for them to merge. checking: not listed yet, DevOS is looking first (an hour at most). */
export function dueView(nowMs = Date.now()) {
  const all = dueItems(nowMs), shown = all.filter(i => !i.held), items = shown.filter(i => i.check?.state !== 'review');
  return { items, review: shown.filter(i => i.check?.state === 'review'), checking: all.length - shown.length, today: localDay(nowMs), checked: doneByCheck(nowMs), counts: { late: items.filter(i => i.days < 0).length, today: items.filter(i => i.days === 0).length,
    week: items.filter(i => i.days > 0 && i.days <= 7).length, unsure: items.filter(i => !i.sure).length } };
}

/** For the morning brief: what's late or due within a week (the CRM's late ones as a count: they have their own page). */
export function dueLines(nowMs = Date.now()) {
  const items = dueItems(nowMs).filter(i => i.days <= 7 && !i.held);
  const crmLate = items.filter(i => i.source === 'activity' && i.days < 0).length;
  const when = (d: number) => (d < 0 ? `${-d} day${d === -1 ? '' : 's'} late` : d === 0 ? 'due today' : d === 1 ? 'due tomorrow' : `due in ${d} days`);
  return [
    ...items.filter(i => !(i.source === 'activity' && i.days < 0)).map(i => `- ${when(i.days)} · ${i.source} [${i.id}] ${i.project === GENERAL ? 'personal/other' : i.project} · ${i.what || i.title}${i.what ? ` (${i.title})` : ''} (${i.due}${i.sure ? '' : ', date found in their words, not confirmed'})${i.check?.line ? ` [DevOS checked the code: ${i.check.line}]` : ''}`),
    ...(crmLate ? [`- CRM activities past their deadline: ${crmLate} (they have their own page)`] : []),
  ];
}

/** Their word on a date: yes (it's right), no / clear (no deadline), or date (their own). CRM dates are the CRM's. */
export function answerDue(source: string, id: string, answer: string, date?: unknown) {
  if (source === 'activity') throw new Error("an activity's deadline comes from the CRM: change it there");
  const table = source === 'thread' ? 'threads' : source === 'note' ? 'ideas' : null;
  if (!table) throw new Error('source is thread or note');
  const r = db.prepare(`select * from ${table} where id = ?`).get(id) as any; if (!r) throw new Error('not found');
  if (answer === 'yes') {
    if (!r.due_at) throw new Error('no date to confirm');
    db.prepare(`update ${table} set due_ok = 'yes' where id = ?`).run(id);
  } else if (answer === 'no' || answer === 'clear') {
    db.prepare(`update ${table} set due_at = null, due_text = null, due_by = 'you', due_ok = null, due_set_at = ? where id = ?`).run(now(), id);
  } else if (answer === 'date') {
    const d = dueDate(date); if (!d) throw new Error('a date as YYYY-MM-DD');
    db.prepare(`update ${table} set due_at = ?, due_by = 'you', due_ok = 'yes', due_set_at = ? where id = ?`).run(d, now(), id);
  } else throw new Error('answer yes, no or date');
  if (table === 'threads') emit(null, 'threads', { id }); else emit(null, 'idea', getIdea(id));
  emit(null, 'due', { id });
  return dueView();
}

// ---- Finding dates in what's already there ----

const FIND = `For each item below (a developer's unfinished piece of work, or a note they made), find the date by which it
must be done, if one is named in it: a deadline, a closing date, "by Friday", "before the 15th", "the 4th of January".
Give it as YYYY-MM-DD, working out relative words from the date in brackets (when it was written or last worked on),
and what's due then in at most 8 words. Words like urgent, asap, today or soon are not deadlines. Leave out items with no
named date: most have none. Never invent a date.`;
const findSchema = { type: 'object', additionalProperties: false, required: ['dues'], properties: { dues: { type: 'array', items: {
  type: 'object', additionalProperties: false, required: ['id', 'due', 'what'], properties: { id: { type: 'string' }, due: { type: 'string' }, what: { type: 'string' } } } } } };

async function haiku(prompt: string): Promise<any> {
  let res: any = null;
  for await (const m of query({ prompt, options: { cwd: PROJECTS_DIR, pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'haiku', systemPrompt: FIND,
    tools: [], settingSources: [], persistSession: false, maxTurns: 2, env: agentEnv(), outputFormat: { type: 'json_schema', schema: findSchema } } as any }))
    if (m.type === 'result') res = m;
  if (!res?.structured_output) throw new Error(String(res?.result ?? 'no answer').slice(0, 200));
  return res.structured_output;
}

/** Look for dates in threads read before the reader looked for them, and in notes new or changed: 40 to a Haiku call. */
export async function fillDues(batches = 2) {
  let looked = 0, found = 0;
  const kinds = [
    { table: 'threads', by: 'reader', rows: () => db.prepare("select * from threads where due_seen is null and status in ('open', 'later') order by last_at desc limit 40").all() as any[],
      line: (r: any) => `[${r.id}] (last worked on ${withDay(r.last_at)}) ${r.project} · ${r.title} — done: ${clip(r.done_text || '-', 200)} — left: ${clip(r.left_text || '-', 300)} — next: ${clip(r.next_step || '-', 120)}` },
    { table: 'ideas', by: 'ai', rows: () => db.prepare(`select * from ideas where due_seen is null and status in ('idea', 'building', 'built') and ${NOT_IN_DONE} and merged_into is null order by created_at desc limit 40`).all() as any[],
      line: (r: any) => `[${r.id}] (written ${withDay(r.created_at)}) ${r.project} · ${r.title} — ${clip(String(r.text).replace(/\s+/g, ' '), 700)}` },
  ];
  for (const k of kinds) for (let b = 0; b < batches; b++) {
    const rows = k.rows(); if (!rows.length) break;
    const out = await haiku(rows.map(k.line).join('\n'));
    const ids = new Set(rows.map(r => r.id));
    for (const d of (out.dues ?? []) as { id: string; due: string; what: string }[]) {
      const due = dueDate(d.due); if (!due || !ids.has(d.id)) continue;
      // Their own date (or their "no deadline") stands.
      const r = db.prepare(`update ${k.table} set due_at = ?, due_text = ?, due_by = ?, due_ok = null where id = ? and coalesce(due_by, '') != 'you' and coalesce(due_at, '') != ?`)
        .run(due, clip(String(d.what ?? ''), 120), k.by, d.id, due);
      found += Number(r.changes);
    }
    const at = now();
    for (const r of rows) db.prepare(`update ${k.table} set due_seen = ? where id = ?`).run(at, r.id);
    looked += rows.length;
  }
  if (found) { emit(null, 'due', { found }); emit(null, 'threads', { due: found }); }
  return { looked, found };
}

// ---- Pushes: the morning before, and the morning of ----

let before: (keys: string[]) => Promise<unknown> = async () => {};
/** donecheck.ts: look in the code before these are announced as due, so finished ones aren't. */
export const setBeforeDue = (f: typeof before) => { before = f; };

let ticking: Promise<number> | null = null;
/** Once per item and day: "Due today" / "Due tomorrow", together in one push, outside quiet hours. */
export function dueTick(nowMs = Date.now()): Promise<number> {
  return ticking ??= announceDue(nowMs).finally(() => { ticking = null; });
}
async function announceDue(nowMs: number) {
  if (outOfQuiet(nowMs) !== nowMs) return 0;
  const key = (i: DueItem) => `${i.source}:${i.id}:${i.due}:${i.days === 0 ? 'today' : 'tomorrow'}`;
  const pick = () => dueItems(nowMs).filter(i => (i.days === 0 || i.days === 1) && !db.prepare('select 1 from due_pushes where key = ?').get(key(i)));
  let fresh = pick();
  if (!fresh.length) return 0;
  await settle(fresh.map(i => keyOf(i.source, i.id)), 5 * 60_000);
  await before(fresh.map(i => `${i.source}:${i.id}`));
  fresh = pick();
  if (!fresh.length) return 0;
  for (const i of fresh) db.prepare('insert or ignore into due_pushes (key, at) values (?, ?)').run(key(i), now());
  const line = (i: DueItem) => `${i.project === GENERAL ? '' : `${i.project}: `}${i.what || i.title}${i.sure ? '' : ' (date not confirmed)'}${i.check?.state === 'review' ? ' (built, waiting for your review)' : i.check?.state === 'step' ? ` (code done; left: ${i.check.step})` : i.check?.state === 'partly' ? ` (left: ${i.check.left})` : ''}`;
  const today = fresh.filter(i => i.days === 0), tomorrow = fresh.filter(i => i.days === 1);
  const title = today.length ? `Due today${tomorrow.length ? ' and tomorrow' : ''}` : 'Due tomorrow';
  const body = [today.length ? `Today: ${today.map(line).join('; ')}` : '', tomorrow.length ? `Tomorrow: ${tomorrow.map(line).join('; ')}` : ''].filter(Boolean).join(' · ');
  await notify(title, body.slice(0, 230), { screen: 'due' }, 'due', true).catch(() => 0);
  return fresh.length;
}

export function startDue() {
  const run = (batches: number) => void fillDues(batches).then(() => dueTick()).catch(e => console.error(`[due] ${(e as Error).message}`));
  setTimeout(() => run(8), 120_000).unref();
  setInterval(() => run(2), 10 * 60_000).unref();
}
