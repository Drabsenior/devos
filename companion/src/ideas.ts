// Notes (milestone 6; "ideas" in the code). The developer talks or types a note and keeps going: DevOS files it under a
// project and guesses its urgency (both marked as guessed until the developer changes them). Notes come back as push
// reminders paced by urgency (never at night, several due at once in one notification), and show where they stand:
// not built, building, built but not deployed, deployed, or dropped. Notes about no project go under "general".
// A project can be "notes only": a name and a line, no code on this Mac, so real projects can be tracked here
// without DevOS touching their repositories.
import { splitFiles } from './files.ts';
import { refsText, projectFolder, type Ref } from './context.ts';
import { randomBytes } from 'node:crypto';
import { db, now, getTask } from './db.ts';
import { emit, subscribe } from './events.ts';
import { listProjects, startTask } from './agent.ts';
import { dropPicks } from './claude.ts';
import { setAutoRun } from './autorun.ts';
import { notify } from './push.ts';
import { linkedFolder, repoDir, whyNoTasks } from './folders.ts';
import { SURE, basedOnText, createProject } from './newproject.ts';
import { nextStep, startNextSteps } from './nextstep.ts';
import { keyOf, settle, standing } from './checks.ts';

db.exec(`
  create table if not exists projects (name text primary key, description text not null, updated_at text not null);
  create table if not exists ideas (
    id text primary key, project text not null, title text not null, text text not null, transcript text,
    urgency text, status text not null, inbox_id text, task_id text,
    remind_at text, reminded_at text, reminders integer not null default 0, touched_at text,
    created_at text not null, updated_at text not null);
`);
const pcols = new Set((db.prepare('pragma table_info(projects)').all() as { name: string }[]).map(c => c.name));
if (!pcols.has('kind')) db.exec("alter table projects add column kind text not null default 'repo'");
const icols = new Set((db.prepare('pragma table_info(ideas)').all() as { name: string }[]).map(c => c.name));
// refs, refs_at: what the note refers to (refs.ts), and when that was found (null: look again).
for (const c of ['urgency_by', 'project_by', 'similar_to', 'chat_id', 'remind_by', 'kind', 'refs', 'refs_at']) if (!icols.has(c)) db.exec(`alter table ideas add column ${c} text`);
// The developer's own priority lists (asked 2026-12-22: "a priority list for my notes … things to do today and things in
// the planning phase … I mark things manually"): today, next or planning, in an order they drag; null = not sorted.
// merged_into: the plan this note was merged into (plans.ts); hidden, and back as it was on "unmerge".
for (const c of ['priority', 'priority_at', 'merged_into']) if (!icols.has(c)) db.exec(`alter table ideas add column ${c} text`);
if (!icols.has('based_on')) db.exec('alter table ideas add column based_on text');   // the project a new one takes after
if (!icols.has('priority_rank')) db.exec('alter table ideas add column priority_rank real');
// Due dates, as on threads (due.ts): found in the note (due_by 'ai', unconfirmed until due_ok = 'yes') or set by the
// developer ('you'). due_seen: looked for one; cleared when the note's words change, so it's looked at again.
// done_from: where a note stood when it was marked done, for Undo.
if (!icols.has('done_from')) db.exec('alter table ideas add column done_from text');
for (const c of ['due_at', 'due_text', 'due_by', 'due_ok', 'due_set_at', 'due_seen']) if (!icols.has(c)) db.exec(`alter table ideas add column ${c} text`);
// Why DevOS marked it done, when it found it in the code (donecheck.ts); cleared when its status changes.
if (!icols.has('done_why')) db.exec('alter table ideas add column done_why text');

/** A due date: YYYY-MM-DD, within a year back and two ahead; else null. */
export const dueDate = (d: unknown) => { const s = String(d ?? '').trim(); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = Date.parse(`${s}T12:00:00`); return Number.isFinite(ms) && Math.abs(ms - Date.now()) < 730 * 86_400_000 ? s : null; };
export const GENERAL = 'general';   // notes about no particular project
/** What a note is, as DevOS reads it (2026-12-14): shown on the note, and tasks and fixes wait under "Ready to start". */
export const KINDS = ['brainstorm', 'idea', 'plan', 'task', 'fix', 'question', 'reminder'];
/** A reminder (asked 2026-12-24: "a separate reminder place"): kept with the notes' reminding and dates, but it belongs to no
 *  project and shows on its own page, not among the notes or in what plans read. Chats and builds find it when they look
 *  (knowledge.ts, asked 2026-12-25). */
export const REMINDER = 'reminder';
export const PRIORITY = ['today', 'next', 'planning'] as const;
type Priority = typeof PRIORITY[number];
/** Marking a note for a list also sets how often it comes back: today daily, next every couple of days, planning weekly. */
const PRIORITY_URGENCY: Record<Priority, 'today' | 'week' | 'month'> = { today: 'today', next: 'week', planning: 'month' };

// ---- Projects: the code projects DevOS can run agents in, plus ideas-only ones. ----

export const ideaProjects = () => (db.prepare("select name from projects where kind = 'ideas' order by name").all() as { name: string }[]).map(r => r.name);
export const allProjects = () => [...new Set([...listProjects(), ...ideaProjects()])].sort();
export const hasCode = (name: string) => listProjects().includes(name);
export const projectName = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/** An ideas-only project (no folder, no git): just somewhere to file ideas. Returns its name. */
export function addIdeaProject(name: string, description = ''): string {
  const n = projectName(name);
  if (n.length < 2) throw new Error('project names are lowercase letters, digits and dashes');
  // A row can exist without being listed (e.g. a repo whose folder DevOS no longer runs in): file the note there, don't add it twice.
  if (allProjects().includes(n) || db.prepare('select 1 from projects where name = ?').get(n)) return n;
  db.prepare("insert into projects (name, description, updated_at, kind) values (?, ?, ?, 'ideas')").run(n, description.trim().slice(0, 300), now());
  emit(null, 'projects', { added: n });
  return n;
}

// ---- Ideas ----

export const URGENCY = ['today', 'week', 'month', 'someday'] as const;
/** done: finished with, by the Done button (cleanup.ts), whatever it was: a build tested and merged, or a thing that's over. */
export const STATUS = ['idea', 'building', 'built', 'deployed', 'done', 'dropped'] as const;
type Urgency = typeof URGENCY[number]; type Status = typeof STATUS[number];
const OPEN: string[] = ['idea', 'building', 'built'];
/** The Done list (asked 2026-12-29: built notes "gone" from the list, but still there to see or bring back). A note goes
 *  there once it's built, as soon as its build finishes, merged or not (their choice the same day: the phone labels those
 *  "Not merged"), or is marked deployed; it stays off the notes lists and stops reminding. back_at: the developer brought
 *  it back (it keeps its mark), until its status next changes or its build runs again. */
type Stands = { status: string; task_id?: string | null };
const isBuilt = (i: Stands) => i.status === 'built' || i.status === 'deployed' || i.status === 'done' || buildState({ status: i.status as Status, task_id: i.task_id ?? null }) === 'review';
export const inDone = (i: Stands & { kind?: string | null; back_at?: string | null }) => i.kind !== REMINDER && !i.back_at && isBuilt(i);
/** For queries that already take only open statuses: leaves out the notes in Done. */
export const NOT_IN_DONE = `not (back_at is null and (status = 'built' or (status = 'building'
  and exists (select 1 from tasks where tasks.id = ideas.task_id and tasks.status = 'done'))))`;
if (!icols.has('back_at')) db.exec('alter table ideas add column back_at text');
export type Idea = { id: string; project: string; title: string; text: string; transcript: string | null; urgency: Urgency | null; kind?: string | null;
  status: Status; inbox_id: string | null; task_id: string | null; remind_at: string | null; reminded_at: string | null;
  reminders: number; touched_at: string | null; created_at: string; updated_at: string;
  urgency_by: 'ai' | 'you' | null; project_by: 'ai' | 'you' | null; similar_to: string | null;
  chat_id: string | null;        // the note's conversation with Claude (chat.ts), if any
  remind_by: 'you' | null;      // 'you': the next reminder is a date and time the developer picked
  priority: Priority | null; priority_rank: number | null; priority_at: string | null; merged_into: string | null;
  due_at: string | null; due_text: string | null; due_by: string | null; due_ok: string | null; due_set_at: string | null; due_seen: string | null;
  refs?: string | null; refs_at?: string | null; done_why?: string | null; back_at?: string | null; done_from?: string | null };

// How soon an idea comes back, by urgency: the first reminder, then every so often until it's deployed or dropped.
const H = 3_600_000, D = 24 * H;
const FIRST: Record<Urgency, number> = { today: 2 * H, week: D, month: 4 * D, someday: 14 * D };
const EVERY: Record<Urgency, number> = { today: D, week: 2 * D, month: 7 * D, someday: 30 * D };
const [QUIET_FROM, QUIET_TO] = (process.env.DEVOS_QUIET ?? '22-8').split('-').map(Number);   // local hours, no reminders

/** Move a time out of the quiet hours to the next morning (8:30 by default). */
export function outOfQuiet(ms: number): number {
  const t = new Date(ms), h = t.getHours();
  if (h >= QUIET_FROM) { t.setDate(t.getDate() + 1); t.setHours(QUIET_TO, 30, 0, 0); }
  else if (h < QUIET_TO) t.setHours(QUIET_TO, 30, 0, 0);
  return t.getTime();
}
export const nextReminder = (u: Urgency, from: number, first: boolean) => outOfQuiet(from + (first ? FIRST : EVERY)[u]);

const getRow = (id: string) => db.prepare('select * from ideas where id = ?').get(id) as Idea | undefined;
/** What the phone gets: the row, plus whether it has come due since the developer last touched it. */
/** Where a note's build really is, from its task: running, ready to review (finished in its own copy, not merged yet),
 *  stopped (failed or interrupted: continue it or build again), or null (no build, or it's merged or set aside).
 *  2026-12-23: notes said "Building" for days after their builds had ended. */
export function buildState(i: Pick<Idea, 'status' | 'task_id'>): 'running' | 'review' | 'stopped' | null {
  if (i.status !== 'building' || !i.task_id) return null;
  const t = getTask(i.task_id);
  if (!t) return null;
  if (['queued', 'running', 'waiting_approval', 'waiting_you', 'paused_offline', 'paused', 'needs_you'].includes(t.status)) return 'running';
  if (t.status === 'done') return t.worktree ? 'review' : null;
  if (t.status === 'failed' || t.status === 'interrupted') return 'stopped';
  return null;
}

/** The notes a merged note was written from, however deep (a merged note can be merged again). */
export function partsOf(id: string): Idea[] {
  return (db.prepare('select * from ideas where merged_into = ? order by created_at').all(id) as Idea[]).flatMap(p => [p, ...partsOf(p.id)]);
}
/** The other projects with code whose notes were merged into this one: its build works in each of them too. */
export const alsoProjects = (i: Pick<Idea, 'id' | 'project'>) => [...new Set(partsOf(i.id).map(p => p.project))]
  .filter(p => p !== i.project && p !== GENERAL && (hasCode(p) || !!linkedFolder(p)));

export function view(i: Idea) {
  const replies = i.chat_id ? (db.prepare("select count(*) n from chat_messages where chat_id = ? and role = 'claude'").get(i.chat_id) as { n: number } | undefined)?.n ?? 0 : 0;
  const from = db.prepare('select id, project, title, text, created_at from ideas where merged_into = ? order by created_at').all(i.id) as { id: string; project: string; title: string; text: string; created_at: string }[];
  let refs: Ref[] | null = null; try { refs = i.refs ? JSON.parse(i.refs) : null; } catch {}
  const check = standing('note', i);   // what DevOS found out itself: already done, waiting for review, what's left (checks.ts)
  const done = inDone(i), build = buildState(i);
  return { ...i, refs, check, in_done: done, remind_at: done ? null : i.remind_at, build, next: done && build !== 'review' ? null : nextStep(i), start_hint: startHint(i), has_code: hasCode(i.project), can_read: hasCode(i.project) || !!linkedFolder(i.project), replies, merged_from: from.length ? from : null, also_projects: from.length ? alsoProjects(i) : [],
    due_sure: !!i.due_at && (i.due_by === 'you' || i.due_ok === 'yes'),
    // Not while its build runs: what that needs has its own card. It's due again once the build ends.
    due: !done && OPEN.includes(i.status) && build !== 'running' && check?.state !== 'review' && !!i.reminded_at && (!i.touched_at || i.touched_at <= i.reminded_at) };
}
export const listIdeas = () => (db.prepare('select * from ideas where merged_into is null order by created_at desc limit 1000').all() as Idea[]).map(view);
export const getIdea = (id: string) => { const i = getRow(id); return i ? view(i) : undefined; };

function save(id: string, f: Partial<Idea>, touch = true) {
  // Brought back from Done lasts until the note's status changes: built again, or marked deployed, it goes there again.
  if (f.status !== undefined && f.status !== getRow(id)?.status) f = { ...f, back_at: null };
  const k = Object.keys(f);
  db.prepare(`update ideas set ${[...k.map(x => `${x} = ?`), 'updated_at = ?', ...(touch ? ['touched_at = ?'] : [])].join(', ')} where id = ?`)
    .run(...k.map(x => (f as any)[x]), now(), ...(touch ? [now()] : []), id);
  const v = view(getRow(id)!); emit(null, 'idea', v); return v;
}
const checkUrgency = (u: unknown): Urgency => { if (!URGENCY.includes(u as Urgency)) throw new Error('urgency is today, week, month or someday'); return u as Urgency; };
const at = (ms: number) => new Date(ms).toISOString();
/** How long a note may be. Longer is refused, never cut: the phone then still has all of it. */
export const NOTE_MAX = 20_000;
const fits = (text: string) => { if (text.length > NOTE_MAX) throw new Error(`that makes the note too long (${NOTE_MAX.toLocaleString('en')} characters at most): put it in a new note`); return text; };
/** Its first words; only files: their names. */
const titleOf = (text: string) => { const f = splitFiles(text), l = (f.words || f.names.join(', ')).trim().split('\n')[0].replace(/^[-*]\s*/, ''); return l.length > 80 ? `${l.slice(0, 79)}…` : l; };

/** `by`: who chose the project and urgency: DevOS ('ai', shown as guessed) or the developer ('you'). */
export function createIdea(o: { project: string; text: string; title?: string; transcript?: string | null; urgency: unknown; inbox_id?: string;
  by?: { project: 'ai' | 'you'; urgency: 'ai' | 'you' }; similar_to?: string | null; kind?: string | null; due_at?: unknown }) {
  const urgency = checkUrgency(o.urgency);
  if (o.due_at && !dueDate(o.due_at)) throw new Error('a date as YYYY-MM-DD');
  const text = o.text.trim(); if (!text) throw new Error('empty note'); fits(text);
  const project = allProjects().includes(o.project) ? o.project
    : addIdeaProject(o.project, o.project === GENERAL ? 'Notes about no particular project' : '');
  const id = randomBytes(4).toString('hex'), t = now();
  const similar = o.similar_to && getRow(o.similar_to) ? o.similar_to : null;
  db.prepare(`insert into ideas (id, project, title, text, transcript, urgency, status, inbox_id, remind_at, touched_at, created_at, updated_at,
    urgency_by, project_by, similar_to, kind) values (?, ?, ?, ?, ?, ?, 'idea', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, project, (o.title?.trim() || titleOf(text)).slice(0, 120), text, o.transcript ?? null, urgency, o.inbox_id ?? null,
      at(nextReminder(urgency, Date.now(), true)), t, t, t, o.by?.urgency ?? 'you', o.by?.project ?? 'you', similar,
      KINDS.includes(o.kind as string) ? o.kind as string : null);
  if (o.due_at) return updateIdea(id, { due_at: o.due_at });
  const v = view(getRow(id)!); emit(null, 'idea', v); return v;
}

/** The same idea told again: add the new words to it and keep the more urgent of the two. */
/** Add words to a note (from its conversation): no change to urgency or reminders. */
export function addToIdea(id: string, text: string) {
  const i = getRow(id); if (!i) throw new Error('no such note');
  if (!text.trim()) throw new Error('nothing to add');
  // Still writing it (the first hour): just the next paragraph. Later: dated, so you can see what came when.
  const fresh = Date.now() - Date.parse(i.created_at) < 3_600_000;
  const day = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return save(id, { text: fits(`${i.text}\n\n${fresh ? '' : `(${day}) `}${text.trim()}`), due_seen: null, refs_at: null });
}
/** Link a note and its conversation. */
export const linkChat = (id: string, chatId: string) => save(id, { chat_id: chatId }, false);
/** Someone talked in the note's conversation: it counts as looking at it. */
export const touchIdea = (id: string) => save(id, {});

export function appendToIdea(id: string, text: string, urgency: unknown) {
  const i = getRow(id); if (!i) throw new Error('no such note');
  const u = checkUrgency(urgency);
  const keep = i.urgency && URGENCY.indexOf(i.urgency) <= URGENCY.indexOf(u) ? i.urgency : u;
  const day = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  // New words filed onto a note in Done would be out of sight: it comes back to the list with them.
  return save(id, { text: fits(`${i.text}\n\n(${day}) ${text.trim()}`), urgency: keep, due_seen: null, refs_at: null,
    ...(inDone(i) ? { back_at: now() } : {}), remind_at: OPEN.includes(i.status) ? at(nextReminder(keep, Date.now(), true)) : i.remind_at });
}

export function updateIdea(id: string, b: { urgency?: unknown; status?: unknown; project?: unknown; title?: unknown; text?: unknown; snooze_days?: unknown; keep_separate?: unknown; remind_at?: unknown; priority?: unknown; due_at?: unknown; kind?: unknown; in_done?: unknown }) {
  const i = getRow(id); if (!i) throw new Error('no such note');
  const f: Partial<Idea> = {};
  if (b.priority !== undefined) {
    const p = b.priority === null || b.priority === '' ? null : b.priority as Priority;
    if (p !== null && !PRIORITY.includes(p)) throw new Error('priority is today, next or planning');
    f.priority = p; f.priority_at = p ? now() : null;
    // To the bottom of its new list (their order stands; they drag it up).
    if (p !== i.priority) f.priority_rank = p ? ((db.prepare('select max(priority_rank) r from ideas where priority = ?').get(p) as { r: number | null }).r ?? 0) + 1 : null;
    if (p && b.urgency === undefined && !(b.remind_at !== undefined && b.remind_at !== null)) b.urgency = PRIORITY_URGENCY[p];
  }
  if (b.kind === REMINDER && i.kind !== REMINDER) {   // a note made a reminder: out of its project and its lists
    if (!allProjects().includes(GENERAL)) addIdeaProject(GENERAL, 'Notes about no particular project');
    Object.assign(f, { kind: REMINDER, project: GENERAL, priority: null, priority_at: null, priority_rank: null, similar_to: null });
  }
  if (b.keep_separate) f.similar_to = null;
  if (b.urgency !== undefined) { f.urgency = checkUrgency(b.urgency); f.urgency_by = 'you'; }
  if (b.status !== undefined) { if (!STATUS.includes(b.status as Status)) throw new Error('unknown status'); f.status = b.status as Status; f.done_why = null; }
  if (b.project !== undefined) {
    const p = String(b.project); f.project = allProjects().includes(p) ? p : addIdeaProject(p); f.project_by = 'you';
    if (f.project !== i.project) { f.refs = null; f.refs_at = null; (f as any).based_on = null; }   // its links are found again, in the new project
    // Its stopped build ran in the old project: "Build" would go on there. Let go of it, so the next one starts in the new project.
    const t = i.task_id && i.status === 'building' ? getTask(i.task_id) : undefined;
    if (t && t.project !== f.project && ['interrupted', 'failed'].includes(t.status)) { f.status = 'idea'; f.task_id = null; }
  }
  if (b.title !== undefined) { const t = String(b.title).trim(); if (!t) throw new Error('empty title'); f.title = t.slice(0, 120); }
  if (b.text !== undefined) { const t = String(b.text).trim(); if (!t) throw new Error('empty note'); f.text = fits(t); f.due_seen = null; f.refs_at = null; }
  if (b.due_at !== undefined) {   // their own date, or none ("no deadline"): it stands
    const d = b.due_at === null || b.due_at === '' ? null : dueDate(b.due_at);
    if (b.due_at && !d) throw new Error('a date as YYYY-MM-DD');
    Object.assign(f, { due_at: d, due_text: d ? (i.due_at === d ? i.due_text : '') : null, due_by: 'you', due_ok: d ? 'yes' : null, due_set_at: now() });
  }
  const status = f.status ?? i.status, urgency = f.urgency ?? i.urgency;
  const task_id = f.task_id !== undefined ? f.task_id : i.task_id;
  if (b.in_done !== undefined) {   // brought back from Done, or put there again
    if (!isBuilt({ status, task_id })) throw new Error('only a built note goes to Done');
    f.back_at = b.in_done === false ? now() : null;
  }
  const done = inDone({ status, task_id, kind: f.kind ?? i.kind, back_at: f.back_at !== undefined ? f.back_at : status === i.status ? i.back_at : null });
  if (!OPEN.includes(status) || done) { f.remind_at = null; f.remind_by = null; }      // in Done, or dropped: no more reminders
  else if (b.remind_at !== undefined && b.remind_at !== null) {                           // a date and time the developer picked
    const ms = Date.parse(String(b.remind_at));
    if (!Number.isFinite(ms)) throw new Error('not a date');
    if (ms < Date.now() - 60_000) throw new Error('pick a time in the future');
    if (ms > Date.now() + 2 * 365 * D) throw new Error('pick a date within two years');
    f.remind_at = at(ms); f.remind_by = 'you';
  }
  else if (b.snooze_days !== undefined) { f.remind_at = at(outOfQuiet(Date.now() + Math.max(1, Math.min(90, Number(b.snooze_days) || 1)) * D)); f.remind_by = null; }
  else if (urgency && (f.urgency || !OPEN.includes(i.status) || !i.remind_at || b.in_done === false)) { f.remind_at = at(nextReminder(urgency, Date.now(), true)); f.remind_by = null; }
  const v = save(id, f);
  if (f.project && f.project !== i.project && f.kind !== REMINDER) moved(i, f.project);
  return v;
}

/** The Done button: out of the lists, no more reminders. `taskId` keeps its build with it (discarding one unlinks it). */
export function finishIdea(id: string, taskId: string | null) {
  const i = getRow(id); if (!i) throw new Error('no such note');
  if (i.status === 'done') return view(i);
  return save(id, { status: 'done', done_from: i.status, task_id: taskId ?? i.task_id, back_at: null, remind_at: null, remind_by: null });
}
/** Undo: back to where it stood, reminding again. */
export function reopenIdea(id: string) {
  const i = getRow(id); if (!i) throw new Error('no such note');
  if (OPEN.includes(i.status)) return view(i);
  const from = OPEN.includes(i.done_from ?? '') ? i.done_from as Status : 'idea';
  return updateIdea(id, { status: from });
}

/** What follows a note to its new project: the notes merged into it, its chat (which then reads that project's
 *  CLAUDE.md, memory and code), its links, the plan suggestions it was in, and the memo sorter's record. */
function moved(i: Idea, to: string) {
  // The notes merged into it that were in its project; those merged from other projects stay theirs.
  for (const p of partsOf(i.id)) if (p.project === i.project)
    db.prepare("update ideas set project = ?, project_by = 'you', refs = null, refs_at = null where id = ?").run(to, p.id);
  db.prepare('update chats set project = ? where idea_id = ? or id = ?').run(to, i.id, i.chat_id ?? '');
  for (const m of db.prepare("select id, ids from plan_merges where status = 'suggested'").all() as { id: string; ids: string }[])
    if ((JSON.parse(m.ids) as string[]).includes(i.id)) db.prepare('delete from plan_merges where id = ?').run(m.id);   // the next look regroups it
  if (i.inbox_id) {   // the sorter's pick was wrong after all
    const s = db.prepare('select suggestion from inbox where id = ?').get(i.inbox_id) as { suggestion: string | null } | undefined;
    let guess: string | undefined; try { guess = s?.suggestion ? JSON.parse(s.suggestion).project : undefined; } catch { /* none */ }
    if (guess && guess !== to) db.prepare('update inbox set agreed = 0 where id = ?').run(i.inbox_id);
  }
  db.prepare("insert into project_moves (at, kind, item, title, from_project, to_project) values (?, 'note', ?, ?, ?, ?)").run(now(), i.id, i.title, i.project, to);
  void import('./refs.ts').then(m => m.refsSoon()).catch(() => {});
}

/** Their order within one list (the phone's drag): ids top to bottom. */
export function orderIdeas(priority: unknown, ids: unknown) {
  if (!PRIORITY.includes(priority as Priority)) throw new Error('priority is today, next or planning');
  if (!Array.isArray(ids)) throw new Error('ids top to bottom');
  ids.map(String).forEach((id, n) => { const i = getRow(id); if (i && i.priority === priority) save(id, { priority_rank: n + 1 }, false); });
  return { ok: true };
}

/** Two notes about the same thing: add this one's words to the other, keep the more urgent, and remove this one. */
export function mergeIdea(id: string, into: string) {
  const a = getRow(id), b = getRow(into); if (!a || !b) throw new Error('no such note'); if (id === into) throw new Error('same note');
  const merged = appendToIdea(into, a.text, a.urgency ?? b.urgency ?? 'month');
  db.prepare('delete from ideas where id = ?').run(id); dropPicks(`note:${id}`);
  db.prepare('update ideas set similar_to = null where similar_to = ?').run(id);
  emit(null, 'idea_removed', { id });
  return merged;
}

/** Delete a note for good (the phone's swipe, after asking): its conversation goes with it, and the memo or message it
 *  was filed from is hidden so it doesn't come back. A task already started from it stays. */
export function deleteIdea(id: string) {
  const i = getRow(id); if (!i) throw new Error('no such note');
  const chat = (i as any).chat_id as string | null;
  if (chat) { db.prepare('delete from chat_messages where chat_id = ?').run(chat); db.prepare('delete from chats where id = ?').run(chat); emit(null, 'chat_deleted', { id: chat }); }
  db.prepare("update inbox set status = 'dismissed', updated_at = ? where idea_id = ?").run(now(), id);
  db.prepare('delete from ideas where id = ?').run(id); dropPicks(`note:${id}`);
  db.prepare('update ideas set similar_to = null where similar_to = ?').run(id);
  emit(null, 'idea_removed', { id });
}

/** Where to start a note whose project DevOS only guessed: a new project it reads like, and whether the guess is unsure.
 *  Null once the developer chose the project, so they are asked once. */
function startHint(i: Idea): { new_name: string; based_on: string; unsure: boolean } | null {
  if (i.project_by !== 'ai' || !i.inbox_id) return null;
  try {
    const r = db.prepare('select suggestion from inbox where id = ?').get(i.inbox_id) as { suggestion: string | null } | undefined;
    const s = JSON.parse(r?.suggestion ?? 'null'); if (!s) return null;
    const name = s.new_name && !hasCode(s.new_name) ? String(s.new_name) : '';
    return { new_name: name, based_on: name ? s.based_on ?? '' : '', unsure: !!name || Number(s.confidence) < SURE };
  } catch { return null; }
}

/** The developer said where a note starts: in a project, or in a new one (made now), based on another. The note moves there. */
export function placeIdea(id: string, to: { project?: unknown; new_project?: unknown; based_on?: unknown }) {
  const i = getRow(id); if (!i) throw new Error('no such note');
  if (to.new_project) {
    const name = String(to.new_project), from = to.based_on ? String(to.based_on) : null;
    createProject(name, i.title, from);
    updateIdea(id, { project: name });
    return save(id, { based_on: from } as any);
  }
  return to.project ? updateIdea(id, { project: String(to.project) }) : view(i);
}

/** Start building an idea now (projects with code only): it becomes a task, and the idea shows "building". */
/** `auto`: queue it in the "run before usage resets" list (the developer's explicit choice; notes never run by themselves). */
export function ideaToTask(id: string, queue = false, auto = false, when: 'leftover' | 'reset' = 'leftover', extra = '') {
  const i = getRow(id); if (!i) throw new Error('no such note');
  if (!hasCode(i.project)) throw new Error(`${i.project} is notes only: DevOS has no code for it on this Mac`);
  const also = alsoProjects(i), closed = also.filter(p => !hasCode(p));
  if (closed.length) throw new Error(closed.map(whyNoTasks).join(' '));
  let t = startTask(i.project, notePrompt(id) + (extra.trim() ? `\n\nThe developer's instruction for this build: ${extra.trim()}` : ''), queue || auto, also, `build:note:${id}`);
  if (auto) t = setAutoRun(t.id, true, when);
  return { idea: save(id, { status: 'building', task_id: t.id }), task: t };
}

/** A note as a build gets it: its words, what was worked out in its chat, and what it refers to. */
export function notePrompt(id: string): string {
  const i = getRow(id); if (!i) throw new Error('no such note');
  let prompt = i.transcript && i.transcript !== i.text ? `${i.text}\n\n(From a voice memo. Exact words: "${i.transcript}")` : i.text;
  prompt += basedOnText((i as any).based_on);
  // Merged across projects: one task, and each project's part is made in that project.
  const also = alsoProjects(i);
  if (also.length) {
    const parts = partsOf(i.id);
    const from = (p: string) => parts.filter(n => n.project === p).map(n => `"${n.title}"`).join(', ');
    prompt += `\n\nThis note was merged from notes in several projects, and is one task across all of them. Make the changes each project needs:\n${[i.project, ...also]
      .map(p => { const dir = repoDir(p) ?? linkedFolder(p); return `- ${p}${dir ? ` (the developer's checkout: ${dir})` : ''}${from(p) ? `: from ${from(p)}` : ''}`; }).join('\n')}`;
  }
  // What was worked out in the note's chat goes with it: the task builds what was agreed, not only the first words.
  const msgs = db.prepare(`select m.role, m.text from chat_messages m join chats c on c.id = m.chat_id where c.idea_id = ? order by m.at desc limit 12`)
    .all(id) as { role: string; text: string }[];
  if (msgs.length) {
    const talk = msgs.reverse().map(m => `${m.role === 'you' ? 'Developer' : 'Assistant'}: ${m.text.trim()}`).join('\n\n');
    prompt += `\n\nThe developer talked this through on their phone first. The conversation (the developer's latest word wins):\n\n${talk.slice(-8000)}`;
  }
  let refs: Ref[] = []; try { refs = JSON.parse(i.refs ?? '[]'); } catch {}
  const related = refsText(refs, projectFolder(i.project));
  if (related) prompt += `\n\nWhat the note refers to (found by DevOS from its words; read these first):\n${related}`;
  return prompt;
}

let before: (keys: string[]) => Promise<unknown> = async () => {};
/** donecheck.ts: look in the code before these come back, so finished ones don't. */
export const setBeforeReminding = (f: typeof before) => { before = f; };

/** In a reminder: a build that has ended says what it waits for. */
function said(i: Idea): string {
  if (i.status === 'built') return ' (built, not deployed)';
  const b = buildState(i), n = b === 'review' ? nextStep(i) : null;
  return n?.ask ? ' (built, asks you something)' : n?.merge === 'nothing' ? ' (finished, nothing to merge)' : n ? ' (built, ready to review)' : b === 'stopped' ? ' (build stopped)' : '';
}

const ROUND = 5 * 60_000;   // how often reminders are looked at
let reminding: Promise<string[]> | null = null;
/** Send what has come due as one push, and schedule each idea's next reminder. Returns the ideas that came due.
 *  First DevOS looks whether they're already done. A time they picked themselves isn't kept waiting for that, so what
 *  comes due before the next round is looked at now, ahead of its time. */
export function checkReminders(nowMs = Date.now()): Promise<string[]> {
  return reminding ??= remind(nowMs).finally(() => { reminding = null; });
}
async function remind(nowMs: number) {
  const pick = () => (db.prepare(`select * from ideas where status in ('idea', 'building', 'built') and ${NOT_IN_DONE} and merged_into is null and remind_at is not null and remind_at <= ?
    order by case urgency when 'today' then 0 when 'week' then 1 when 'month' then 2 else 3 end, created_at`).all(at(nowMs)) as Idea[])
    .filter(i => buildState(i) !== 'running');   // it comes back when the build has ended, saying what's next
  const next = db.prepare("select id from ideas where status in ('idea', 'building', 'built') and merged_into is null and remind_at > ? and remind_at <= ?").all(at(nowMs), at(nowMs + ROUND + 60_000)) as { id: string }[];
  void settle(next.map(i => keyOf('note', i.id)), ROUND);
  let due = pick();
  if (!due.length) return [];
  if (!due.some(i => i.remind_by === 'you')) await settle(due.map(i => keyOf('note', i.id)), 4 * 60_000);
  await before(due.map(i => `note:${i.id}`));
  due = pick();
  if (!due.length) return [];
  for (const i of due) save(i.id, { reminded_at: at(nowMs), reminders: i.reminders + 1,
    remind_at: i.urgency ? at(nextReminder(i.urgency, nowMs, false)) : null, remind_by: null }, false);
  const line = (i: Idea) => `${i.project === GENERAL ? '' : `${i.project}: `}${i.title}${after(i)}`;
  const after = (i: Idea) => { const c = standing('note', i);
    return c?.state === 'review' ? ' (built, waiting for your review)' : c?.state === 'step' ? ` (code done; left: ${c.step})` : c?.state === 'partly' ? ` (left: ${c.left})` : said(i); };
  for (const [mine, one, many, screen] of [[true, 'Reminder', 'Reminders', 'reminders'], [false, 'A note to look at', 'Notes to look at', 'ideas']] as const) {
    const of = due.filter(i => (i.kind === REMINDER) === mine); if (!of.length) continue;
    const body = of.length === 1 ? line(of[0]) : `${of.length} ${mine ? 'reminders' : 'ideas'}: ${of.map(line).join('; ')}`;
    await notify(of.length === 1 ? one : many, body.slice(0, 230), { screen }, screen, true).catch(() => 0);
  }
  return due.map(i => i.id);
}

export function startIdeas() {
  // An idea's task merged, or finished in your own folder (nothing to merge): it's built (not deployed yet). Finished in
  // its own copy, it stays "building" until you merge it, and is in Done meanwhile; running again, stopped or set aside
  // (discarded), it's back on your notes.
  subscribe(e => {
    const d = e.data as any;
    if (e.kind !== 'task') return;
    // A follow-up on a build whose note was done ("it's still not fixed"): the note is open again.
    if (d?.status === 'running') for (const i of db.prepare("select id from ideas where task_id = ? and status = 'done'").all(d.id) as { id: string }[]) { reopenIdea(i.id); save(i.id, { status: 'building' }, false); }
    const i = db.prepare("select * from ideas where task_id = ? and status = 'building'").get(d.id) as Idea | undefined;
    if (!i) return;
    if (d.status === 'merged' || (d.status === 'done' && !d.worktree)) { save(i.id, { status: 'built' }, false); return; }
    if (d.status === 'done') { save(i.id, {}, false); return; }   // tells the phone: it's in Done now
    // Back on the list: it reminds again, later rather than for what came due while it was in Done.
    const again = i.urgency && (!i.remind_at || Date.parse(i.remind_at) <= Date.now())
      ? { remind_at: at(nextReminder(i.urgency, Date.now(), true)), remind_by: null } : {};
    if (d.status === 'discarded') save(i.id, { status: 'idea', task_id: null, ...again }, false);
    else save(i.id, { back_at: null, ...again }, false);
  });
  // A build started or ended, or can or can't be merged now: its note says so on the phone at once.
  startNextSteps(taskId => { for (const i of db.prepare('select * from ideas where task_id = ? and merged_into is null').all(taskId) as Idea[]) emit(null, 'idea', view(i)); });
  setTimeout(() => void checkReminders(), 30_000).unref();
  setInterval(() => void checkReminders(), ROUND).unref();
}
