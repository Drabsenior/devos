// Push notifications through Firebase Cloud Messaging (HTTP v1), so approvals reach a locked phone (milestone 2).
// Only a minimal text goes through Google: the project and what kind of attention is needed, never commands or code.
// The service-account key lives in data/fcm-service-account.json (this user only, not in git).
import { createSign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { DATA } from './config.ts';
import { db, inBatch, now, getTask } from './db.ts';
import { emit, subscribe } from './events.ts';

const KEY_FILE = `${DATA}fcm-service-account.json`;
db.exec('create table if not exists push_tokens (token text primary key, created_at text not null, last_ok text, last_error text)');
// Every notification is also kept here, for the phone's bell (asked 2026-12-16): the list of what happened, with or
// without push set up, and a notification missed or swiped away can still be found.
db.exec(`create table if not exists notices (id integer primary key autoincrement, title text not null, body text not null,
  data text not null, sound text not null, at text not null)`);
export const listNotices = (limit = 100) => (db.prepare('select * from notices order by id desc limit ?').all(Math.min(Math.max(1, limit), 300)) as any[])
  .map(n => ({ ...n, data: JSON.parse(n.data) }));
/** Swiped away, or Clear all, on the phone: gone from the list for good. */
export function removeNotice(id: number) { db.prepare('delete from notices where id = ?').run(id); emit(null, 'notice_removed', { id }); }
export function clearNotices() { db.prepare('delete from notices').run(); emit(null, 'notices_cleared', {}); }
setInterval(() => db.prepare("delete from notices where at < ?").run(new Date(Date.now() - 30 * 86_400_000).toISOString()), 6 * 3_600_000).unref();

type Account = { project_id: string; client_email: string; private_key: string; token_uri?: string };
const account = (): Account | null => (existsSync(KEY_FILE) ? JSON.parse(readFileSync(KEY_FILE, 'utf8')) : null);
export const pushConfigured = () => existsSync(KEY_FILE);

export function addToken(token: string) {
  if (!/^[\w:-]{20,4096}$/.test(token)) throw new Error('not a push token');
  db.prepare('insert into push_tokens (token, created_at) values (?, ?) on conflict(token) do nothing').run(token, now());
}

let cached: { token: string; exp: number } | null = null;
/** An OAuth access token for FCM, from a JWT signed with the service account's key. */
async function accessToken(sa: Account): Promise<string> {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const iat = Math.floor(Date.now() / 1000); const aud = sa.token_uri ?? 'https://oauth2.googleapis.com/token';
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud, iat, exp: iat + 3600 })}`;
  const jwt = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url')}`;
  const r = await fetch(aud, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }) });
  const j = await r.json() as any;
  if (!r.ok) throw new Error(`token: ${r.status} ${j.error_description ?? j.error ?? ''}`);
  cached = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return cached.token;
}

/** How it sounds on the phone (an Android channel each): 'quiet' (Updates), 'loud' (Reminders and approvals: pops up
 *  with the phone's sound), 'done' (Task finished: pops up with DevOS's own chime, even with the screen off). */
type Sound = 'quiet' | 'loud' | 'done';
const CHANNEL: Record<Sound, string> = { quiet: 'updates', loud: 'reminders', done: 'task_done' };

/** Keep it for the bell, then send to every registered phone. `tag` collapses notifications for the same task into one.
 *  Returns sends that worked. `loud`: true for 'loud' (older callers), or the sound by name. */
export async function notify(title: string, body: string, data: Record<string, string> = {}, tag?: string, loud: boolean | Sound = false): Promise<number> {
  if (data.task_id && inBatch(data.task_id)) return 0;   // the batch tells you once, when it ends (ADR 0023)
  const sound: Sound = loud === true ? 'loud' : loud === false ? 'quiet' : loud;
  const at = now();
  const id = Number(db.prepare('insert into notices (title, body, data, sound, at) values (?, ?, ?, ?, ?)').run(title, body, JSON.stringify(data), sound, at).lastInsertRowid);
  // After the event that caused it has gone out (emit runs listeners in turn: sent from inside one, this would reach the
  // phone first, numbered higher).
  setImmediate(() => emit(null, 'notice', { id, title, body, data, sound, at }));
  const sa = account(); if (!sa) return 0;
  const tokens = db.prepare('select token from push_tokens').all() as { token: string }[];
  if (!tokens.length) return 0;
  const bearer = await accessToken(sa); let ok = 0;
  for (const { token } of tokens) {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token, notification: { title, body }, data,
        // The channel sets the sound and the pop-up (Android 8+); the rest is for older phones.
        android: { priority: 'HIGH', notification: { tag: tag ?? 'devos', channel_id: CHANNEL[sound],
          ...(sound === 'loud' ? { default_sound: true, default_vibrate_timings: true, notification_priority: 'PRIORITY_HIGH' } : {}),
          ...(sound === 'done' ? { sound: 'devos_done', default_vibrate_timings: true, notification_priority: 'PRIORITY_HIGH' } : {}) } } } }) });
    if (r.ok) { ok++; db.prepare('update push_tokens set last_ok = ? where token = ?').run(now(), token); continue; }
    const err = await r.text();
    // A phone that uninstalled the app or reset its token: forget it.
    if (r.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(err)) db.prepare('delete from push_tokens where token = ?').run(token);
    else db.prepare('update push_tokens set last_error = ? where token = ?').run(`${r.status} ${err.slice(0, 300)}`, token);
  }
  return ok;
}

/** What deserves a notification: things that need you, and things you are waiting for. */
export function startPush() {
  subscribe(e => {
    const d = e.data as any; const project = e.task_id ? getTask(e.task_id)?.project ?? 'DevOS' : 'DevOS';
    let text: string | null = null;
    if (e.kind === 'approval' && d.status === 'pending') text = d.action ? `${project}: ${d.action}? Tap to look and confirm` : `${project}: a task is waiting for your approval`;
    else if (e.kind === 'task' && d.status === 'done') text = `${project}: a task finished`;
    else if (e.kind === 'task' && d.status === 'failed') text = `${project}: a task failed`;
    else if (e.kind === 'task' && d.status === 'needs_you') text = `${project}: a task couldn't resume after a network drop`;
    else if (e.kind === 'stuck') text = `${project}: a task may be stuck`;
    // A chat holding a push or deploy (or a command Claude Code would ask about) until you tap: its page has the card.
    if (e.kind === 'approval' && d.status === 'pending' && d.chat_id) {
      notify('DevOS', `${d.project ?? 'A chat'}: ${d.action ? `${d.action}? Tap to look and confirm` : 'Claude needs your OK to go on'}`,
        { chat_id: d.chat_id, ...(d.idea_id ? { idea_id: d.idea_id } : {}), ...(d.activity_id ? { screen: 'activity', activity_id: d.activity_id } : {}),
          ...(d.manager ? { screen: 'manager', project: d.project } : {}) },
        `chat-${d.chat_id}`, 'loud').catch(err => console.error(`push: ${(err as Error).message}`));
      return;
    }
    if (!text || !e.task_id) return;
    // A finished or failed task rings with DevOS's own sound (asked 2026-12-16); questions use the loud channel.
    const sound: Sound = e.kind === 'approval' || d.status === 'needs_you' ? 'loud' : e.kind === 'task' && (d.status === 'done' || d.status === 'failed') ? 'done' : 'quiet';
    notify('DevOS', text, { task_id: e.task_id }, e.task_id, sound).catch(err => console.error(`push: ${(err as Error).message}`));
  });
}
