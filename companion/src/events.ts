// Every change the phone should see is stored as an event first, then pushed to connected phones.
import { db, now, type Event } from './db.ts';

type Listener = (e: Event) => void;
const listeners = new Set<Listener>();

export function emit(task_id: string | null, kind: string, data: unknown): Event {
  const at = now();
  const r = db.prepare('insert into events (task_id, kind, data, at) values (?, ?, ?, ?)').run(task_id, kind, JSON.stringify(data), at);
  const e: Event = { id: Number(r.lastInsertRowid), task_id, kind, data, at };
  deliver(e);
  return e;
}

// Events raised while another is being delivered (a listener reacting to it: a notification for a permission request,
// an activity moving because its task finished) wait until that one has reached every listener, so phones get them
// in the order they happened (2026-12-17: the reaction arrived first and the cause was dropped as "already seen").
const queue: Event[] = []; let delivering = false;
function deliver(e: Event) {
  queue.push(e);
  if (delivering) return;
  delivering = true;
  try { while (queue.length) { const next = queue.shift()!; for (const l of listeners) l(next); } }
  finally { delivering = false; }
}

/** Send to connected phones without storing it (id 0): a reply being written, many times a second. A phone that
 *  reconnects gets the finished message from the stored 'chat' event instead. */
export function flash(kind: string, data: unknown) {
  const e: Event = { id: 0, task_id: null, kind, data, at: now() };
  deliver(e);
}

/** Events after `id`, oldest first, for a phone catching up. */
export function eventsSince(id: number, limit = 2000): Event[] {
  // Far behind (a new phone asks from 0): the latest `limit`, not the oldest; the phone then asks for the current state.
  return (db.prepare('select * from (select * from events where id > ? order by id desc limit ?) order by id').all(id, limit) as any[])
    .map(r => ({ ...r, data: JSON.parse(r.data) }));
}

/** One task's events, oldest first (the latest 2,000). */
export function taskEvents(taskId: string): Event[] {
  return (db.prepare('select * from (select * from events where task_id = ? order by id desc limit 2000) order by id').all(taskId) as any[])
    .map(r => ({ ...r, data: JSON.parse(r.data) }));
}

export function lastEventId(): number {
  return Number((db.prepare('select coalesce(max(id), 0) as m from events').get() as any).m);
}

export function subscribe(l: Listener): () => void { listeners.add(l); return () => listeners.delete(l); }
