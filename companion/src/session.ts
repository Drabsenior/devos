// One page per activity or note (asked 2026-12-18), like an agent chat in Cursor: the conversation and the build share
// one timeline and one box. "Ask" talks (read-only, chat.ts); "Build" goes to the build: it starts one (with the whole
// conversation and this message), or sends the finished build this message plus what was discussed since its last run.
// While the build is still working, the message waits and is sent the moment it finishes.
import { db, getTask, type Task } from './db.ts';
import { emit, subscribe } from './events.ts';
import { resume, endIdleRun } from './agent.ts';
import { getActivity, startBuild } from './ingest.ts';
import { getIdea, ideaToTask } from './ideas.ts';
import { checkpoint } from './review.ts';
import type { Built } from './takeback.ts';

if (!new Set((db.prepare('pragma table_info(tasks)').all() as { name: string }[]).map(c => c.name)).has('next_message')) db.exec('alter table tasks add column next_message text');   // a "Build" message waiting for the build to finish

const WORKING = ['running', 'waiting_approval', 'queued', 'paused_offline'];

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
    const at = getTask(t.id)!.base_commit;
    return { how: 'sent', task_id: t.id, point: at ? { head: at, snap: at } : null, event: lastMessage(t.id) };
  }
  if (WORKING.includes(t.status)) {
    const queued = [t.next_message, text].filter(Boolean).join('\n\n');
    db.prepare('update tasks set next_message = ? where id = ?').run(queued, t.id);
    emit(t.id, 'task', getTask(t.id));
    // Its turn is over and only background commands keep it up: end them, and the message goes when the run ends.
    endIdleRun(t.id);
    return { how: 'queued', task_id: t.id, text };
  }
  const point = checkpoint(t);
  followUp(t.id, chatId, text);
  return { how: 'sent', task_id: t.id, point, event: lastMessage(t.id) };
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

/** A build that finishes with a message waiting gets it straight away. */
export function startSessions() {
  subscribe(e => {
    if (e.kind !== 'task') return;
    const t = e.data as { id: string; status: string; next_message?: string | null };
    if (!t.next_message || WORKING.includes(t.status) || ['merged', 'discarded'].includes(t.status)) return;
    db.prepare('update tasks set next_message = null where id = ?').run(t.id);
    const a = db.prepare('select chat_id from activities where task_id = ?').get(t.id) as { chat_id: string | null } | undefined;
    const n = db.prepare('select chat_id from ideas where task_id = ?').get(t.id) as { chat_id: string | null } | undefined;
    setImmediate(() => { try { followUp(t.id, a?.chat_id ?? n?.chat_id ?? null, t.next_message!); } catch (err) { console.error(`[session] ${(err as Error).message}`); } });
  });
}
