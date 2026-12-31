// Changing your mind about a choice you already tapped (ADR 0031, asked 2026-12-29: "if I pick build it and then change my
// mind and want to start fixing, I want to be able to switch"). What the first pick started is stopped, its build's own
// copy goes back to how it was (what it held is kept under refs/devos/replaced), and then the second pick runs. The
// developer's own checkout is never reset: there Claude is told to undo what it changed.
import { db, getApproval, getTask, updateTask, type Approval, type Task } from './db.ts';
import { emit } from './events.ts';
import { cancelWaiting, ensureCopy, resume, stopAndWait } from './agent.ts';
import { replaceCopy, restore, type Point } from './review.ts';
import { approvalView } from './asks.ts';

/** What a pick set going, kept so it can be taken back. */
/** `waited`: sent while the Mac had no room, so its message was written down only when it started. */
export type Built = { how: 'started' | 'sent' | 'queued'; task_id: string; point?: Point | null; text?: string; event?: number; waited?: boolean };

const UNFINISHED = ['queued', 'running', 'waiting_approval', 'paused_offline', 'paused', 'needs_you', 'waiting_you'];

/** Stop it for good: its run has ended when this returns, and nothing starts it again by itself. */
export async function halt(id: string): Promise<Task> {
  db.prepare('update tasks set next_message = null, auto_run = 0 where id = ?').run(id);
  await stopAndWait(id);
  // Waiting for room (ADR 0041): what it was about to be told isn't sent, and a new build doesn't start.
  if (getTask(id)!.run_request && !cancelWaiting(id)) updateTask(id, { run_request: null, wait_reason: null, wait_since: null });
  const t = getTask(id)!;
  if (!UNFINISHED.includes(t.status)) return t;
  const stopped = updateTask(id, { status: 'interrupted', pause: null });
  emit(id, 'task', stopped);
  return stopped;
}

export const putBack = (t: Task, point?: Point | null) => { if (!point) return false; ensureCopy(t.id); return restore(t, point); };

const takenBack = (undone: boolean) => `(DevOS: they changed their mind about your last instruction, and it was stopped. ${undone
  ? 'The files are back to how they were before it.' : 'Undo what you changed for it, and say what can\'t be undone.'})`;

/** A build that only this pick was for: given up. One in their own folder keeps its files. */
export async function giveUp(id: string): Promise<void> {
  const t = await halt(id);
  if (t.branch) { await replaceCopy(id); return; }
  const gone = updateTask(id, { status: 'discarded' });
  emit(id, 'task', gone);
}

/** Messages a build got after `after` (its event), not counting it resuming by itself or a plain "continue". `change`:
 *  nor the ones that changed the answer to that question. */
export const added = (id: string, after = 0, change?: string) => (db.prepare("select data from events where task_id = ? and kind = 'resumed' and id > ?").all(id, after) as { data: string }[])
  .map(r => JSON.parse(r.data)).filter(d => !d.auto && d.message !== 'continue' && !(change && d.change === change)).length;

/** Take back what a chat's replies started. Returns what to say was done, newest first. */
export async function takeBack(built: Built[]): Promise<string[]> {
  const said: string[] = [];
  for (const b of [...built].reverse()) {
    const t = getTask(b.task_id);
    if (!t || t.status === 'discarded') continue;
    if (t.status === 'merged') { said.push(`The build in ${t.project} is already merged, so it stays.`); continue; }
    if (b.how === 'queued' && b.text && t.next_message?.includes(b.text)) {   // not handed over yet: it just doesn't go
      const left = t.next_message.replace(b.text, '').replace(/\n{3,}/g, '\n\n').trim();
      db.prepare('update tasks set next_message = ? where id = ?').run(left || null, t.id);
      emit(t.id, 'task', getTask(t.id));
      said.push(`Took back the message waiting for the build in ${t.project}.`);
      continue;
    }
    if (b.waited && added(t.id, b.event) === 0 && cancelWaiting(t.id)) {   // still waiting for room: it just doesn't go
      said.push(`Took back the message waiting for the build in ${t.project}.`);
      continue;
    }
    if (b.how === 'started') {
      const own = built.filter(x => x !== b && x.task_id === b.task_id).length;   // follow-ups from this same pick
      if (added(t.id) > own) { await halt(t.id); said.push(`Stopped the build in ${t.project}. You had added to it, so its work is kept.`); continue; }
      await giveUp(t.id);
      said.push(t.folder ? `Stopped the build in ${t.project}. Files it changed in your folder are still changed.` : `Stopped the build in ${t.project} and threw its copy away.`);
      continue;
    }
    // More was said to it since, on its own page: putting the files back would take that work too.
    const later = built.filter(x => x !== b && x.task_id === b.task_id && (x.event ?? 0) > (b.event ?? 0)).length;
    const mine = b.event === undefined || added(t.id, b.event) <= later + (b.waited ? 1 : 0);
    const halted = await halt(t.id), undone = mine && putBack(halted, b.point);
    updateTask(t.id, { took_back: takenBack(undone) });
    said.push(undone ? `Stopped the build in ${t.project} and put its files back.` : `Stopped the build in ${t.project}. What it had changed is still there.`);
  }
  return said;
}

const oneAtATime = new Map<string, Promise<unknown>>();
/** Two taps in a row on the same thing: the second waits for the first. */
export function inTurn<T>(key: string, f: () => Promise<T>): Promise<T> {
  const p = (oneAtATime.get(key) ?? Promise.resolve()).then(f, f);
  oneAtATime.set(key, p.catch(() => {}));
  return p;
}

/** The pick that is under way on a build: the last message you sent it came from the buttons, and it asked nothing since. */
function lastPick(id: string): { pick: string; point: Point | null } | null {
  const rows = db.prepare("select kind, data from events where task_id = ? and kind in ('resumed', 'options') order by id desc").all(id) as { kind: string; data: string }[];
  for (const r of rows) {
    if (r.kind === 'options') return null;
    const d = JSON.parse(r.data);
    if (d.auto) continue;
    return typeof d.pick === 'string' ? { pick: d.pick, point: d.point ?? null } : null;
  }
  return null;
}

/** A pick from the buttons under a build's question. Another pick after it replaces it. */
export const pickForBuild = (id: string, pick: string): Promise<Task> => inTurn(`task:${id}`, async () => {
  let t = getTask(id);
  if (!t) throw new Error('unknown task');
  if (t.run_request && t.status === 'queued') {   // the pick before is still waiting for room: it never ran
    if ((JSON.parse(t.run_request) as { mark?: { pick?: string } }).mark?.pick === pick) return t;
    if (cancelWaiting(id)) t = getTask(id)!;
  }
  const first = lastPick(id);
  if (!first) return resume(id, pick, false, { pick });   // its point is taken when it starts (a merged build gets its copy first)
  if (first.pick === pick) return t;   // the same again
  if (t.status === 'merged') throw new Error('What you picked first is already merged: say what to change instead.');
  const undone = putBack(await halt(id), first.point);
  return resume(id, `I changed my mind about what I picked before. ${undone ? '(DevOS has already stopped it and removed what it changed: the files are as they were when you asked, so nothing of it is left to clean up.)' : 'Undo what you changed for it.'} Do this instead:\n${pick}`,
    false, { pick, point: first.point });
});

/** Another answer to a question a build asked, after it went on with the first. */
export const changeAnswer = (aid: string, answers: Record<string, string>): Promise<Approval> => inTurn(`ask:${aid}`, async () => {
  const a = getApproval(aid);
  if (!a || a.tool !== 'AskUserQuestion' || !a.task_id) throw new Error('unknown question');
  if (a.status !== 'answered') throw new Error("that question wasn't answered");
  const t = getTask(a.task_id);
  if (!t || ['merged', 'discarded'].includes(t.status)) throw new Error(`that build is ${t?.status ?? 'gone'}: tell it what to change instead`);
  const had = JSON.parse(a.message ?? '{}') as Record<string, string>;
  const given = Object.fromEntries(Object.entries(answers).filter(([q, v]) => q in had && typeof v === 'string' && v.trim()).map(([q, v]) => [q, v.trim()]));
  const changed = Object.entries(given).filter(([q, v]) => had[q] !== v);
  if (!changed.length) return a;
  const point = a.point ? JSON.parse(a.point) as Point : null;
  if (point && added(t.id, point.event, aid)) throw new Error("you've written to that build since: tell it what to change instead");
  const undone = putBack(await halt(t.id), point);
  db.prepare('update approvals set message = ? where id = ?').run(JSON.stringify({ ...had, ...given }), aid);
  resume(t.id, `I changed my answer. ${undone ? 'What you did for the old one was taken back: the files are as they were when you asked.' : 'Undo what you did for the old one.'} Go on with the new one.\n\n${changed.map(([q, v]) => `${q}\nBefore: ${had[q]}\nNow: ${v}`).join('\n\n')}`, false, { change: aid });
  const updated = getApproval(aid)!;
  emit(t.id, 'approval', approvalView(updated));   // after the message, so it is the newest thing said: it can be changed again
  return updated;
});
