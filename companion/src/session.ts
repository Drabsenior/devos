// One page per activity or note (asked 2026-12-18), like an agent chat in Cursor: the conversation and the build share
// one timeline and one box. "Ask" talks (read-only, chat.ts); "Build" goes to the build: it starts one (with the whole
// conversation and this message), or sends the finished build this message plus what was discussed since its last run.
// While the build is still working, the message waits and is sent the moment it finishes.
// "Up next" (below, ADR 0033): thoughts said or typed on a build's own page while it works, done one by one after it.
import { randomBytes } from 'node:crypto';
import { db, getTask, now, type Task } from './db.ts';
import { emit, subscribe } from './events.ts';
import { resume, endIdleRun, ensureCopy, runStates } from './agent.ts';
import { getActivity, startBuild } from './ingest.ts';
import { createIdea, getIdea, ideaToTask, NOTE_MAX } from './ideas.ts';
import { undeliveredCount } from './needs.ts';
import { asleepMsSince } from './power.ts';
import { checkpoint } from './review.ts';
import type { Built } from './takeback.ts';

if (!new Set((db.prepare('pragma table_info(tasks)').all() as { name: string }[]).map(c => c.name)).has('next_message')) db.exec('alter table tasks add column next_message text');   // a "Build" message waiting for the build to finish

const WORKING = ['running', 'waiting_approval', 'queued', 'paused_offline', 'paused'];

type Owner = { kind: 'activity' | 'note'; id: string; chatId: string | null; taskId: string | null };
function owner(kind: string, id: string): Owner {
  if (kind === 'activity') { const a = getActivity(id); if (!a) throw new Error('no such activity'); return { kind, id, chatId: a.chat_id, taskId: a.task_id }; }
  const n = getIdea(id); if (!n) throw new Error('no such note'); return { kind: 'note', id, chatId: (n as any).chat_id ?? null, taskId: n.task_id };
}

/** What was said in the conversation since the build last got its instructions. */
function talkSince(chatId: string | null, taskId: string): string {
  if (!chatId) return '';
  const t = getTask(taskId); if (!t) return '';
  const last = (db.prepare("select max(at) at from events where task_id = ? and kind = 'resumed'").get(taskId) as { at: string | null }).at;
  const since = last && last > t.created_at ? last : t.created_at;
  const msgs = db.prepare("select role, text from chat_messages where chat_id = ? and status = 'done' and at > ? order by at").all(chatId, since) as { role: string; text: string }[];
  return msgs.map(m => `${m.role === 'you' ? 'Developer' : 'Assistant'}: ${m.text.trim()}`).join('\n\n').slice(-10_000);
}

function followUp(taskId: string, chatId: string | null, text: string) {
  const talk = talkSince(chatId, taskId);
  resume(taskId, talk
    ? `${text}\n\n(What the developer discussed in the conversation since your last run; build what they settled, they decide the scope, their latest word wins:)\n\n${talk}`
    : text);
}

/** Give a build more to do: now when it has finished, otherwise the moment it does. Returns how it went, and what is
 *  needed to take it back (takeback.ts). */
export function moreFor(t: Task, chatId: string | null, text: string): Built {
  if (t.status === 'merged') {
    followUp(t.id, chatId, text);
    const now = getTask(t.id)!, waited = !!now.run_request, at = waited ? null : now.base_commit;   // waiting: no new copy yet
    return { how: 'sent', task_id: t.id, point: at ? { head: at, snap: at } : null, event: lastMessage(t.id), waited };
  }
  if (WORKING.includes(t.status)) {
    const queued = [t.next_message, text].filter(Boolean).join('\n\n');
    db.prepare('update tasks set next_message = ? where id = ?').run(queued, t.id);
    emit(t.id, 'task', getTask(t.id));
    // Its turn is over and only background commands keep it up: end them, and the message goes when the run ends.
    endIdleRun(t.id);
    return { how: 'queued', task_id: t.id, text };
  }
  ensureCopy(t.id);   // cleaned up (cleanup.ts): its point needs the copy
  const point = checkpoint(t);
  followUp(t.id, chatId, text);
  return { how: 'sent', task_id: t.id, point, event: lastMessage(t.id), waited: !!getTask(t.id)!.run_request };
}

/** "Build" from the one box. Returns how it went: started, sent, or waiting for the build to finish. */
export function sessionBuild(kind: string, id: string, text: string): Built {
  text = text.trim(); if (!text) throw new Error('say what to build');
  const o = owner(kind, id);
  const t = o.taskId ? getTask(o.taskId) : undefined;
  const fresh = (): Built => {
    if (o.kind === 'activity') startBuild(id, false, text); else ideaToTask(id, false, false, 'leftover', text);
    return { how: 'started', task_id: owner(kind, id).taskId! };
  };
  if (!t || t.status === 'discarded') return fresh();
  // Merged: the same build goes on, in a fresh copy of the merged code (2026-12-23: "it's still not fixed" after a merge).
  if (t.status === 'merged') { try { return moreFor(t, o.chatId, text); } catch { return fresh(); } }
  return moreFor(t, o.chatId, text);
}
const lastMessage = (id: string) => (db.prepare("select max(id) n from events where task_id = ? and kind = 'resumed'").get(id) as { n: number }).n;

// ---- Up next (ADR 0033; asked by voice: "while it's building, I wanna record and queue my next chain of thoughts …
// so when it's finished, it's gonna build it, the next one"). Kept with the task (tasks.up_next), so the phone has it
// wherever it has the build. Each thought is a turn of its own in the same build, oldest first. ----
type Thought = { id: string; text: string; at: string; voice: boolean };
/** held: why they wait although the build isn't working; null while it works. */
type UpNext = { items: Thought[]; held: string | null };
const upNext = (t: Task): UpNext => t.up_next ? JSON.parse(t.up_next) : { items: [], held: null };
function saveNext(id: string, n: UpNext) {
  db.prepare('update tasks set up_next = ? where id = ?').run(n.items.length ? JSON.stringify(n) : null, id);
  emit(id, 'task', getTask(id));
}

/** Its batch report says part of the work isn't done, and nobody has gone on with it since. */
function reportedUnfinished(taskId: string): boolean {
  const r = db.prepare("select kind, data from events where task_id = ? and kind in ('batch_report', 'resumed') order by id desc limit 1").get(taskId) as { kind: string; data: string } | undefined;
  return r?.kind === 'batch_report' && JSON.parse(r.data).finished !== 'yes';
}
/** Why the next thought doesn't start by itself: only a build that finished goes on to it. */
function holds(t: Task): string | null {
  switch (t.status) {
    case 'merged': return null;
    case 'done': return reportedUnfinished(t.id) ? 'The build ended with part of its work not done.' : null;
    case 'waiting_you': return 'The build needs something from you first.';
    case 'interrupted': return 'The build stopped before it finished.';
    default: return "The build didn't finish.";   // failed, needs_you
  }
}

const chatOf = (taskId: string) => ((db.prepare('select chat_id from activities where task_id = ?').get(taskId) ?? db.prepare('select chat_id from ideas where task_id = ?').get(taskId)) as { chat_id: string | null } | undefined)?.chat_id ?? null;

/** Off the list only once the build has it. */
function startThought(t: Task, n: Thought) {
  followUp(t.id, chatOf(t.id), n.text);
  saveNext(t.id, { items: upNext(getTask(t.id)!).items.filter(x => x.id !== n.id), held: null });
}

/** The build's state changed, or something was added: start the next thought, or say why it waits. */
function goOn(taskId: string) {
  const t = getTask(taskId); if (!t) return;
  const n = upNext(t); if (!n.items.length) return;
  if (t.status === 'discarded') {   // thrown away with the build? No: your words become notes
    for (const x of n.items) createIdea({ project: t.project, text: x.text, urgency: 'month', by: { project: 'you', urgency: 'ai' } });
    return saveNext(t.id, { items: [], held: null });
  }
  let held: string | null = null;
  if (!WORKING.includes(t.status)) {
    if (t.status === 'done' && undeliveredCount(t.id)) return;   // it first carries on with what they just answered (agent.ts)
    held = holds(t);
    if (!held) try { return startThought(t, n.items[0]); } catch (e) { held = `It couldn't start: ${(e as Error).message}`; }
  }
  if (held !== n.held) saveNext(t.id, { ...n, held });
}

/** Something to do after what this build is doing now. A build that has finished meanwhile starts on it at once. */
export function addNext(taskId: string, text: string, voice = false): Task {
  const t = getTask(taskId); if (!t) throw new Error('that build is gone');
  if (t.moved_to) throw new Error(`that build was moved to ${t.moved_to}`);
  if (t.status === 'discarded') throw new Error('that build was discarded');
  text = text.trim(); if (!text) throw new Error('say what to do next');
  if (text.length > NOTE_MAX) throw new Error(`that's too long (${NOTE_MAX.toLocaleString('en')} characters at most): split it`);
  const n = upNext(t);
  saveNext(t.id, { ...n, items: [...n.items, { id: randomBytes(4).toString('hex'), text, at: now(), voice }] });
  goOn(t.id);
  return getTask(t.id)!;
}

/** Take one off the list, or start it now although the build didn't finish. */
export function actOnNext(taskId: string, id: string, action: 'remove' | 'start'): Task {
  const t = getTask(taskId); if (!t) throw new Error('that build is gone');
  const n = upNext(t), x = n.items.find(i => i.id === id);
  if (!x) throw new Error('it has started already, or was removed');
  if (action === 'remove') saveNext(t.id, { ...n, items: n.items.filter(i => i !== x) });
  else if (WORKING.includes(t.status)) throw new Error('the build is working: this starts when it finishes');
  else startThought(t, x);
  return getTask(t.id)!;
}

/** A build moved to another project takes them along (movetask.ts). */
export function moveNext(from: string, to: string) {
  const n = upNext(getTask(from)!); if (from === to || !n.items.length) return;
  saveNext(to, { ...n, held: null }); saveNext(from, { items: [], held: null });
}

/** A build that has answered but left commands running (a log it follows) counts as working. They may be tests it waits for,
 *  so they get time; then they're ended and the next thought starts. As in a batch: 15 minutes. */
const idleSince = new Map<string, number>();
export function endLongIdle(ms = 15 * 60_000) {
  const runs = runStates();
  for (const id of idleSince.keys()) if (runs[id]?.turn_open !== false) idleSince.delete(id);
  for (const [id, r] of Object.entries(runs)) {
    if (r.turn_open || !getTask(id)?.up_next) continue;
    if (!idleSince.has(id)) idleSince.set(id, Date.now());
    const since = idleSince.get(id)!;
    if (Date.now() - since - asleepMsSince(since) >= ms) endIdleRun(id, 'what you put up next');
  }
}
/** The same, for a message that came by another way than the box (their picks from a tuning, tune.ts). */
export function tellBuild(taskId: string, text: string) {
  const t = getTask(taskId); if (!t) throw new Error('the build is gone');
  if (t.status === 'discarded') throw new Error('this build was discarded');
  return moreFor(t, chatOf(taskId), text);
}

/** A build that finishes with a message waiting gets it straight away; then what's up next, one by one. */
export function startSessions() {
  subscribe(e => {
    if (e.kind !== 'task') return;
    const t = e.data as Task;
    if (t.next_message && !WORKING.includes(t.status) && !['merged', 'discarded'].includes(t.status)) {
      db.prepare('update tasks set next_message = null where id = ?').run(t.id);
      setImmediate(() => { try { followUp(t.id, chatOf(t.id), t.next_message!); } catch (err) { console.error(`[session] ${(err as Error).message}`); } });
    }
    // After the message above, and after the run has committed its work. It looks at the build again by then.
    if (t.up_next) setImmediate(() => { try { goOn(t.id); } catch (err) { console.error(`[session] ${(err as Error).message}`); } });
  });
  // What a restart of DevOS left: a finished build goes on, one it cut off says so.
  for (const { id } of db.prepare('select id from tasks where up_next is not null').all() as { id: string }[]) setImmediate(() => { try { goOn(id); } catch (err) { console.error(`[session] ${(err as Error).message}`); } });
  setInterval(() => endLongIdle(), 60_000).unref();
}
