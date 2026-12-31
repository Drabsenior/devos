// Done and cleanup (asked 2026-12-24: "a straightforward Done button … so it can be removed from the notes", and
// "automated cleanup"; ADR 0044).
// Done, on a note or a build: both leave the lists, reminders stop, their notifications go, and the build's copy of the
// project is removed. Work that isn't merged is never dropped by a Done: it asks first (merge, keep the branch, throw away).
// The sweep, every few hours and after each Done, removes what is left over by itself:
//  - copies of builds that are merged, discarded or done;
//  - copies of finished builds nobody touched for COPY_DAYS (their branch keeps the work; a follow-up, terminal or
//    preview brings the copy back);
//  - finished tasks with nothing to merge, untouched for TASK_DAYS, move under Finished;
//  - old "current state" events (usage, prompts…), of which only the latest matters.
// It never removes a copy with uncommitted changes, with commits on no branch, or with a program running in it, never
// deletes a branch whose work isn't merged, and never touches a folder no DevOS task made (it's only listed).
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { promisify } from 'node:util';
import { WORKTREES_DIR } from './config.ts';
import { copiesOf, db, getTask, now, updateTask, type Task } from './db.ts';
import { emit } from './events.ts';
import { finishIdea, getIdea, reopenIdea } from './ideas.ts';
import { markDone as activityDone } from './ingest.ts';
import { skipNeeds } from './needs.ts';
import { stopDevOf } from './preview.ts';
import { removeNotice } from './push.ts';
import { changes, discard, FINISHED, merge, removeCopy, repoFor, snapshot, type Changes } from './review.ts';

const pexec = promisify(execFile);
const DAY = 86_400_000;
const COPY_DAYS = Number(process.env.DEVOS_CLEANUP_COPY_DAYS ?? 3), TASK_DAYS = Number(process.env.DEVOS_CLEANUP_TASK_DAYS ?? 7);
const EVENT_DAYS = 7;
/** Events that each hold the whole current state: once a newer one exists, an old one tells the phone nothing. */
const STATE_EVENTS = ['usage', 'prompts', 'autorun', 'mac', 'sources', 'threads', 'plans', 'due'];
const CLOSED = ['merged', 'discarded'];

// ---- Done ----

export type How = 'merge' | 'keep' | 'discard';
export type Ask = { task_id: string; branch: string; base: string; merge: Changes['merge']; conflicts: string[]; commits: number; files: number };
type Which = { idea?: string; task?: string };

function pair(w: Which): { ideas: string[]; task: Task | undefined } {
  if (w.idea) {
    const i = getIdea(w.idea); if (!i) throw new Error('no such note');
    return { ideas: [i.id], task: i.task_id ? getTask(i.task_id) : undefined };
  }
  const task = getTask(w.task ?? ''); if (!task) throw new Error('unknown task');
  return { ideas: (db.prepare("select id from ideas where task_id = ? and status not in ('done', 'deployed', 'dropped')").all(task.id) as { id: string }[]).map(r => r.id), task };
}

const setTaskDone = (id: string, at: string | null, by: 'you' | 'cleanup' = 'you') => {   // not updateTask: its place in the lists' order stays
  db.prepare('update tasks set done_at = ?, done_by = ?, auto_run = case when ? is null then auto_run else 0 end where id = ?').run(at, at ? by : null, at, id);
  const t = getTask(id)!;
  emit(null, 'task_updated', t);   // not a 'task' event: that says a run ended, and the phone would ring again
  return t;
};

/** Mark a note or a build done. With unmerged work and no `how`, nothing happens and the answer says what to ask. */
export async function done(w: Which, how?: How): Promise<{ ask: Ask } | { task: Task | null; ideas: unknown[] }> {
  if (how && !['merge', 'keep', 'discard'].includes(how)) throw new Error('how is merge, keep or discard');
  const { ideas, task: t } = pair(w);
  if (t && ['running', 'waiting_approval'].includes(t.status)) throw new Error("Its build is still working. Stop it first, or wait until it's finished.");
  // Waiting for room with a message for a finished build (ADR 0041): that isn't a build that never started.
  if (t?.run_request && /"kind":"(resume|fresh)"/.test(t.run_request)) throw new Error("A message is waiting to be sent to it: take that back first (Don't send), then mark it done.");
  if (t?.status === 'queued') await discard(t.id);   // never started: there's no work in it
  else if (t && !CLOSED.includes(t.status)) {
    if (t.branch && t.worktree) {
      snapshot(t);
      const c = changes(t.id);
      if (c.merge !== 'nothing' && !how) return { ask: { task_id: t.id, branch: c.branch, base: c.base, merge: c.merge, conflicts: c.conflicts, commits: c.commits, files: c.files.length } };
      // Waiting for you, or paused: it's over now, so nothing resumes it.
      if (!FINISHED.includes(t.status)) emit(t.id, 'task', updateTask(t.id, { status: 'interrupted', next_message: null, pause: null }));
      if (c.merge !== 'nothing' && how === 'merge') await merge(t.id);
      if (c.merge !== 'nothing' && how === 'discard') await discard(t.id);
    } else if (!FINISHED.includes(t.status)) emit(t.id, 'task', updateTask(t.id, { status: 'interrupted', next_message: null, pause: null }));
  }
  let task: Task | null = null;
  if (t) {
    skipNeeds(t.id);
    stopDevOf(t.id);
    task = setTaskDone(t.id, now());
    if (task.status !== 'discarded') {
      const a = db.prepare("select id from activities where task_id = ? and status != 'done'").get(t.id) as { id: string } | undefined;
      if (a) activityDone(a.id);
    }
    for (const n of db.prepare("select id from notices where json_extract(data, '$.task_id') = ?").all(t.id) as { id: number }[]) removeNotice(n.id);
    setTimeout(() => void sweep(t.id).catch(e => console.error('[cleanup]', e)), 3000).unref();   // its dev server has stopped by then
  }
  return { task, ideas: ideas.map(id => finishIdea(id, t?.id ?? null)) };
}

/** Undo: the note and the build are back in the lists. What was merged stays merged. */
export function undone(w: Which): { task: Task | null; ideas: unknown[] } {
  const t = w.idea ? (i => i?.task_id ? getTask(i.task_id) : undefined)(getIdea(w.idea)) : getTask(w.task ?? '');
  const ideas = w.idea ? [w.idea] : (db.prepare("select id from ideas where task_id = ? and status = 'done'").all(t?.id ?? '') as { id: string }[]).map(r => r.id);
  if (!t && !ideas.length) throw new Error('nothing to put back');
  return { task: t ? setTaskDone(t.id, null) : null, ideas: ideas.map(id => reopenIdea(id)) };
}

// ---- The sweep ----

export type Item = { task_id: string | null; project: string; folder: string | null; what: 'remove' | 'put_away' | 'keep'; why: string };

const sh = async (cwd: string, ...a: string[]) => pexec('git', ['-C', cwd, ...a], { maxBuffer: 32 << 20 }).then(r => ({ ok: true, out: r.stdout.trim() }), () => ({ ok: false, out: '' }));
const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };

/** The folders programs run in now (terminals, dev servers, editors' shells): a copy one of them is in stays. Null when
 *  that can't be told: then no copy is removed. */
async function busyFolders(): Promise<string[] | null> {
  const out = await pexec('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fcn', '-u', String(process.getuid?.() ?? '')], { maxBuffer: 16 << 20, timeout: 30_000 })
    .then(r => r.stdout, e => String(e.stdout ?? ''));   // it exits 1 when some process couldn't be read
  const dirs: string[] = []; let cmd = '';
  // adb's background server keeps the folder it was first started from (2026-12-24: a merged build's, for 20 hours). It uses nothing in it.
  for (const l of out.split('\n')) { if (l[0] === 'c') cmd = l.slice(1); else if (l[0] === 'n' && cmd !== 'adb') dirs.push(l.slice(1)); }
  return dirs.length ? dirs : null;
}

/** The copies of a task that are on the Mac now (a build across several projects has one in each). */
const copiesHere = (t: Task) => copiesOf(t).filter(c => c.worktree && existsSync(c.worktree));

/** Since when nothing happened to a task's copies: its last change, or when one was (re)made. */
function quietSince(t: Task): number {
  const made = copiesHere(t).map(c => { try { return statSync(`${c.worktree}/.git`).mtimeMs; } catch { return 0; } });
  return Math.max(Date.parse(t.updated_at), ...made);
}

/** Whether nothing of its own is in a task's branch, in any project it works in. */
async function nothingIn(t: Task): Promise<boolean> {
  if (!t.branch || !t.worktree) return true;
  for (const c of copiesOf(t)) {
    const repo = repoFor(c);
    const left = repo && c.base_branch ? await sh(repo, 'rev-list', '--count', `refs/heads/${c.base_branch}..refs/heads/${t.branch}`) : null;
    // Copy and branch both gone: an earlier cleanup found nothing in it to merge.
    const gone = !(c.worktree && existsSync(c.worktree)) && !!repo && !(await sh(repo, 'rev-parse', '-q', '--verify', `refs/heads/${t.branch}`)).ok;
    if (!(gone || (left?.ok ? left.out === '0' : CLOSED.includes(t.status)))) return false;
  }
  return true;
}

/** Why one copy has to stay, or null when it can go. */
async function whyKeep(t: Task, wt: string, busy: string[] | null): Promise<string | null> {
  const at = real(wt);
  if (!at.startsWith(real(WORKTREES_DIR) + '/')) return "it isn't in DevOS's folder";
  if (!busy) return "DevOS couldn't tell whether something runs in it";
  if (busy.some(d => d === at || d.startsWith(at + '/'))) return 'a program is running in it';
  if (t.status === 'discarded') return null;
  const st = await sh(wt, 'status', '--porcelain');
  if (!st.ok) return "git can't read it";
  if (st.out) return 'it has uncommitted changes';
  const on = await sh(wt, 'branch', '--all', '--format=%(refname)', '--contains', 'HEAD');
  return !on.ok || !on.out.split('\n').some(l => l.startsWith('refs/')) ? 'it has commits on no branch' : null;
}

/** What the sweep would do with each copy and each old finished task. Reads only. */
export async function look(only?: string, nowMs = Date.now()): Promise<Item[]> {
  const items: Item[] = [];
  const tasks = (only ? [getTask(only)].filter(t => !!t) : db.prepare('select * from tasks order by updated_at').all()) as Task[];
  const busy = await busyFolders();
  for (const t of tasks) {
    const here = copiesHere(t), has = here.length > 0;
    const finished = FINISHED.includes(t.status), closed = CLOSED.includes(t.status) || (finished && !!t.done_at);
    if (!has && (closed || !finished)) continue;
    const idle = nowMs - quietSince(t), old = idle > (has ? COPY_DAYS : TASK_DAYS) * DAY;
    const say = (what: Item['what'], why: string) => items.push({ task_id: t.id, project: t.project, folder: here[0]?.worktree ?? null, what, why });
    if (!closed && !finished) { say('keep', 'the build is still open'); continue; }
    if (!closed && (!old || t.auto_run)) { if (has) say('keep', t.auto_run ? 'waits for an automatic run' : 'finished recently'); continue; }
    const nothing = await nothingIn(t);
    if (!has) { if (nothing) say('put_away', `finished, nothing to merge, untouched for ${TASK_DAYS} days`); continue; }
    let keep: string | null = null;
    for (const c of here) { const why = await whyKeep(t, c.worktree!, busy); if (why) { keep = here.length > 1 ? `${c.project}: ${why}` : why; break; } }
    if (keep) { say('keep', keep); continue; }
    say('remove', CLOSED.includes(t.status) ? t.status : t.done_at ? 'done' : nothing ? 'finished with nothing to merge' : `untouched for ${COPY_DAYS} days; its branch keeps the work`);
  }
  if (!only && existsSync(WORKTREES_DIR)) {
    const mine = new Set((db.prepare('select * from tasks where worktree is not null').all() as Task[]).flatMap(t => copiesOf(t).filter(c => c.worktree).map(c => real(c.worktree!))));
    for (const n of readdirSync(WORKTREES_DIR)) {
      const p = `${WORKTREES_DIR}/${n}`;
      if (!n.startsWith('.') && statSync(p).isDirectory() && !mine.has(real(p))) items.push({ task_id: null, project: n, folder: p, what: 'keep', why: "no DevOS task made it: remove it yourself if you don't need it" });
    }
  }
  return items;
}

const sizeOf = async (dir: string) => Number((await pexec('du', ['-sk', dir], { timeout: 60_000 }).then(r => r.stdout, e => String(e.stdout ?? ''))).split(/\s/)[0]) * 1024 || 0;
/** Everything an item takes up: all its task's copies. */
const sizeOfItem = async (i: Item) => (await Promise.all((i.task_id ? copiesHere(getTask(i.task_id)!).map(c => c.worktree!) : [i.folder!]).map(sizeOf))).reduce((a, b) => a + b, 0);

export type Swept = { at: string; removed: number; put_away: number; freed_bytes: number };
const saved = (): { last: Swept | null; checked_at: string | null; total_bytes: number } => {
  const r = db.prepare("select value from settings where key = 'cleanup'").get() as { value: string } | undefined;
  return r ? JSON.parse(r.value) : { last: null, checked_at: null, total_bytes: 0 };
};

let sweeping: Promise<unknown> = Promise.resolve();
/** Clean up now: everything, or one task's copy. One at a time. */
export function sweep(only?: string): Promise<Swept> {
  const p = sweeping.then(async () => {
    const r: Swept = { at: now(), removed: 0, put_away: 0, freed_bytes: 0 };
    for (const i of await look(only)) {
      if (i.what === 'put_away') { if (FINISHED.includes(getTask(i.task_id!)?.status ?? '')) { setTaskDone(i.task_id!, now(), 'cleanup'); r.put_away++; } continue; }
      if (i.what !== 'remove') continue;
      const size = await sizeOfItem(i);
      if (await removeCopy(i.task_id!)) { r.removed++; r.freed_bytes += size; }
    }
    if (!only) forgetOldEvents();
    const s = saved(), did = r.removed + r.put_away > 0;   // `last`: the last one that found something to do
    if (!only) s.checked_at = r.at;
    if (did && s.last?.at.slice(0, 10) === r.at.slice(0, 10)) s.last = { at: r.at, removed: s.last.removed + r.removed, put_away: s.last.put_away + r.put_away, freed_bytes: s.last.freed_bytes + r.freed_bytes };   // a day's together
    else if (did) s.last = r;
    s.total_bytes += r.freed_bytes;
    db.prepare("insert into settings (key, value) values ('cleanup', ?) on conflict(key) do update set value = excluded.value").run(JSON.stringify(s));
    if (r.removed || r.put_away) console.log(`[cleanup] removed ${r.removed} copies (${Math.round(r.freed_bytes / 1e6)} MB), put away ${r.put_away} finished tasks`);
    return r;
  });
  sweeping = p.catch(() => {});
  return p;
}

/** Old events that only held the state of that moment. The newest of each kind stays; what happened in tasks stays. */
export function forgetOldEvents(nowMs = Date.now()): number {
  const q = STATE_EVENTS.map(() => '?').join(', ');
  return Number(db.prepare(`delete from events where task_id is null and kind in (${q}) and at < ? and id not in (select max(id) from events where kind in (${q}) group by kind)`)
    .run(...STATE_EVENTS, new Date(nowMs - EVENT_DAYS * DAY).toISOString(), ...STATE_EVENTS).changes);
}

/** For the phone: what the last cleanup did, and the copies still on the Mac with why each stays. */
export async function cleanupStatus() {
  const kept = (await look()).filter(i => i.folder);
  const sizes: number[] = [];
  for (let n = 0; n < kept.length; n += 4) sizes.push(...await Promise.all(kept.slice(n, n + 4).map(sizeOfItem)));   // a few at a time: it reads a lot
  return { ...saved(), copy_days: COPY_DAYS, bytes: sizes.reduce((a, b) => a + b, 0),
    copies: kept.map((i, n) => ({ ...i, bytes: sizes[n], title: i.task_id ? getTask(i.task_id)?.prompt.split('\n')[0].slice(0, 100) ?? '' : i.folder!.split('/').at(-1) })) };
}

export function startCleanup() {
  const go = () => void sweep().catch(e => console.error('[cleanup]', e));
  setTimeout(go, 90_000).unref();   // after builds merged by hand have been found (main.ts)
  setInterval(go, 6 * 3_600_000).unref();
}
