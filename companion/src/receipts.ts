// What the phone sent that this Mac has (ADR 0024). The phone keeps everything you type or record until the Mac answers
// "received" with that item's own id (the x-devos-cid header), and sends it again whenever it didn't hear that: the Mac was
// off, the connection dropped halfway, the app was closed. So the same item can arrive twice. Its receipt, written in the
// same step as the item itself, makes the second time answer what the first one did, and do nothing.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { db, now } from './db.ts';

db.exec('create table if not exists receipts (cid text primary key, path text not null, reply text, at text not null)');
/** The answers are only for a phone that missed the first one: a week. The ids stay, so nothing is ever done twice. */
db.prepare('update receipts set reply = null where reply is not null and at < ?').run(new Date(Date.now() - 7 * 86_400_000).toISOString());

const cids = new WeakMap<ServerResponse, { cid: string; path: string }>();
const underWay = new Map<string, Promise<void>>();

/** The phone's id for what this request brings, if it keeps it until it's received. */
export const clientId = (req: IncomingMessage, url: URL): string | null => {
  const h = req.headers['x-devos-cid'] ?? (/^\/api\/ideas\/[0-9a-f]{8}\/voice$/.test(url.pathname) ? url.searchParams.get('cid') : null);
  return req.method === 'POST' && typeof h === 'string' && /^[0-9a-z]{6,40}$/.test(h) ? h : null;
};

/** Do the work of a request once. A second try while the first is still being worked on (the phone gave up waiting) waits
 *  for it. Returns the first one's answer when it was already done; null when `work` ran now. */
export async function once(cid: string, path: string, res: ServerResponse, work: () => Promise<unknown>): Promise<Record<string, unknown> | null> {
  for (let w; (w = underWay.get(cid)); ) await w;
  const had = db.prepare('select reply from receipts where cid = ?').get(cid) as { reply: string | null } | undefined;
  if (had) return { ...JSON.parse(had.reply ?? '{}'), received: cid };
  cids.set(res, { cid, path });
  let done = () => {}; underWay.set(cid, new Promise<void>(r => { done = r; }));
  try { await work(); } finally { underWay.delete(cid); done(); }
  return null;
}

/** Called with every answer, before it goes out: one that took the phone's item is written down first, then says so. A
 *  refusal (an error) leaves no receipt: the phone still has the item, and a later try is a new one. */
export function receipt(res: ServerResponse, status: number, data: unknown): unknown {
  const c = cids.get(res);
  if (!c || status < 200 || status > 299 || !data || typeof data !== 'object') return data;
  db.prepare('insert or ignore into receipts (cid, path, reply, at) values (?, ?, ?, ?)').run(c.cid, c.path, JSON.stringify(data), now());
  return { ...data, received: c.cid };
}
