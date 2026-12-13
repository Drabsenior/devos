// Every change the phone should see is stored as an event first, then pushed to connected phones.
import { db, now, type Event } from './db.ts';

type Listener = (e: Event) => void;
const listeners = new Set<Listener>();

export function emit(task_id: string | null, kind: string, data: unknown): Event {
  const at = now();
  const r = db.prepare('insert into events (task_id, kind, data, at) values (?, ?, ?, ?)').run(task_id, kind, JSON.stringify(data), at);
  const e: Event = { id: Number(r.lastInsertRowid), task_id, kind, data, at };
  for (const l of listeners) l(e);
  return e;
}

/** Events after `id`, oldest first, for a phone catching up. */
export function eventsSince(id: number, limit = 2000): Event[] {
  return (db.prepare('select * from events where id > ? order by id limit ?').all(id, limit) as any[])
    .map(r => ({ ...r, data: JSON.parse(r.data) }));
}

export function lastEventId(): number {
  return Number((db.prepare('select coalesce(max(id), 0) as m from events').get() as any).m);
}

export function subscribe(l: Listener): () => void { listeners.add(l); return () => listeners.delete(l); }
