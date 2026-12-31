// What DevOS found out by itself about each open item (asked 2026-12-27: "it keeps showing tasks I already finished …
// just check on the code and make sure whether it's done or not", ADR 0027). An item is a thread, a note (a reminder is
// one) or a client activity. checker.ts looks in the code and git and writes a row here; the lists, the pushes and the
// brief read it, and never wait for a model. This file only keeps and words the findings.
import { createHash } from 'node:crypto';
import { db, getTask, now, type Task } from './db.ts';
import { emit } from './events.ts';
import { changedNothing } from './knowledge.ts';

// words, build: what was checked (a hash of the item's words; where its build stood). git: the project's state then.
// code: 1 when code or git can show whether it's done, 0 when not, null: not sorted yet. look: a look in the code is due.
db.exec(`create table if not exists checks (key text primary key, words text not null, build text not null default '', git text, git_at text,
  outcome text not null, says text not null default '', left_text text not null default '', step text not null default '', step_kind text,
  ask text not null default '', ways text not null default '[]', way integer, evidence text not null default '[]', branch text, project text,
  code integer, look integer not null default 0, fails integer not null default 0, queued_at text, checked_at text, ask_after text,
  closed_at text, closed_from text, undone_at text)`);
db.exec('create table if not exists check_runs (id integer primary key autoincrement, at text not null, kind text not null, model text not null, items integer not null, cost_usd real)');

export const KINDS = ['thread', 'note', 'activity'] as const;
export type Kind = typeof KINDS[number];
/** waiting: not looked at yet. done: finished, so closed. review: built on a branch, not merged. partly: `left_text` is
 *  missing. step: the code is there, `step` is the developer's to do. open: not in the code. not_code: code can't show it.
 *  unsure: looked, and can't tell. */
export type Outcome = 'waiting' | 'done' | 'review' | 'partly' | 'step' | 'open' | 'not_code' | 'unsure';
/** A way to test it by hand. by 'claude': DevOS can start it as a build. */
export type Way = { label: string; by: 'you' | 'claude'; how: string };
export type Check = { key: string; words: string; build: string; git: string | null; git_at: string | null; outcome: Outcome; says: string; left_text: string;
  step: string; step_kind: 'test' | 'deploy' | 'other' | null; ask: string; ways: string; way: number | null; evidence: string; branch: string | null; project: string | null;
  code: number | null; look: number; fails: number; queued_at: string | null; checked_at: string | null; ask_after: string | null;
  closed_at: string | null; closed_from: string | null; undone_at: string | null };

export const keyOf = (kind: Kind, id: string) => `${kind}:${id}`;
export const splitKey = (key: string): [Kind, string] => { const k = key.indexOf(':'); return [key.slice(0, k) as Kind, key.slice(k + 1)]; };
const TABLE: Record<Kind, string> = { thread: 'threads', note: 'ideas', activity: 'activities' };
const hasTable = (t: string) => !!db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(t);
export const itemRow = (kind: Kind, id: string) => hasTable(TABLE[kind]) ? db.prepare(`select * from ${TABLE[kind]} where id = ?`).get(id) as any : undefined;

const parse = (s: unknown) => { try { return JSON.parse(String(s ?? 'null')); } catch { return null; } };
export const wordsOf = (kind: Kind, r: any) => createHash('sha1').update(JSON.stringify(kind === 'thread' ? [r.title, r.done_text, r.left_text, r.next_step]
  : kind === 'note' ? [r.title, r.text] : [r.title, r.description, r.notes])).digest('hex').slice(0, 16);
/** What else says it moved: where its build stands, and what an assessment said. */
export const buildOf = (r: any) => [r.task_id ? getTask(r.task_id)?.status ?? '' : '', parse(r.assessment)?.built ?? ''].join('/');

export const getCheck = (key: string) => db.prepare('select * from checks where key = ?').get(key) as Check | undefined;
export function saveCheck(key: string, f: Partial<Check>) {
  const k = Object.keys(f);
  db.prepare(`update checks set ${k.map(x => `${x} = ?`).join(', ')} where key = ?`).run(...k.map(x => (f as any)[x]), key);
}

// ---- Where an open item stands, for the lists ----

const WORKING = ['queued', 'running', 'waiting_approval', 'waiting_you', 'paused_offline', 'paused', 'needs_you'];
const isOpen = (kind: Kind, r: any) => kind === 'thread' ? ['open', 'later'].includes(r.status) : kind === 'note' ? ['idea', 'building', 'built'].includes(r.status) : r.status !== 'done';
/** Its build finished on its own branch and isn't merged. Read from the build itself, so it's never out of date. */
export const toReview = (t: Task | undefined) => !!t?.worktree && t.status === 'done' && !changedNothing(t);

/** line: a few words for a row. says: what was found. closed: DevOS closed it (Undo puts it back). */
export type Standing = { key: string; state: Outcome | 'building'; line: string; says: string; left: string; step: string; step_kind: Check['step_kind']; ask: string | null;
  ways: Way[]; way: number | null; evidence: string[]; branch: string | null; task_id: string | null; at: string | null; closed: boolean };

/** Null: nothing to say (never checked, or its words changed since). */
export function standing(kind: Kind, r: any): Standing | null {
  const key = keyOf(kind, r.id), c = getCheck(key), t = r.task_id ? getTask(r.task_id) : undefined;
  const base = { key, says: '', left: '', step: '', step_kind: null, ask: null, ways: [], way: null, evidence: [], branch: null, task_id: t?.id ?? null, at: null, closed: false };
  if (isOpen(kind, r)) {
    if (t && WORKING.includes(t.status)) return { ...base, state: 'building', line: 'Being built' };
    if (toReview(t)) return { ...base, state: 'review', line: 'Built, waiting for your review', says: `Built on its own branch (${t!.branch}), not merged yet.`, branch: t!.branch, at: t!.updated_at };
  } else if (!c?.closed_at) return null;
  if (!c || c.words !== wordsOf(kind, r)) return null;
  const line: Record<Outcome, string> = { waiting: 'Checking the code first', done: 'Already done: closed by DevOS', review: 'Built, waiting for your review', partly: `Partly done. Left: ${c.left_text}`,
    step: `Code done. Left for you: ${c.step}`, open: '', not_code: '', unsure: '' };
  return { ...base, state: c.outcome, line: line[c.outcome], says: c.says, left: c.left_text, step: c.step, step_kind: c.step_kind, ask: askNow(c) ? c.ask : null, ways: parse(c.ways) ?? [], way: c.way,
    evidence: parse(c.evidence) ?? [], branch: c.branch, at: c.checked_at, closed: !!c.closed_at };
}
export const askNow = (c: Check | undefined) => c?.outcome === 'step' && !!c.ask && (!c.ask_after || c.ask_after <= now());

// ---- Holding back what hasn't been checked ----

let checker: ((keys: string[], ms: number) => Promise<void>) | null = null;
/** checker.ts says it runs. Without it (tests, checks turned off) nothing is held back and nothing waits. */
export const setChecker = (f: typeof checker) => { checker = f; };
/** Before a push or the brief: have these checked first, `ms` at most. Never for a screen. */
export const settle = async (keys: string[], ms: number) => { if (checker && keys.length) await checker(keys, ms).catch(e => console.error(`[check] ${(e as Error).message}`)); };

const waitedLess = (kind: Kind, r: any, ms: number) => {
  if (!checker || standing(kind, r)?.state !== 'waiting') return false;
  const at = getCheck(keyOf(kind, r.id))!.queued_at; return !!at && Date.now() - Date.parse(at) < ms;
};
/** Not shown as due yet: its first check is on its way. An hour at most, so nothing due stays hidden when checks can't run. */
export const held = (kind: Kind, r: any) => waitedLess(kind, r, 3_600_000);
/** A question about whether code is finished: DevOS looks instead of asking. */
const ABOUT_CODE = /\b(un)?commit(ted|s)?\b|\bmerged?\b|\bimplement(ed|ing)?\b|\brefactor(ed|ing)?\b|\b(finish(ed)?|complete[d]?|done with|write|written|wr[io]te)\b[^?]*\b(code|coding|feature|fix|refactor)\b/i;
/** The session reader's question about a thread, unless the code can answer it (now, or once it's been looked at). */
export const askable = (r: any): boolean => !ABOUT_CODE.test(String(r.ask ?? '')) && !waitedLess('thread', r, 3 * 86_400_000) && !toReview(r.task_id ? getTask(r.task_id) : undefined);

export const changed = (key: string) => { emit(null, 'checks', { key }); emit(null, 'due', { key }); };
