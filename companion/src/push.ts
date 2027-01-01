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
// Which notification channels the app on that phone has (0: the ones before DevOS's voice, 2026-12-26). Android gives a
// push for a channel it doesn't have a plain sound and no pop-up, and the app is updated apart from the Mac.
if (!new Set((db.prepare('pragma table_info(push_tokens)').all() as { name: string }[]).map(c => c.name)).has('channels')) db.exec('alter table push_tokens add column channels integer not null default 0');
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

export function addToken(token: string, channels = 0) {
  if (!/^[\w:-]{20,4096}$/.test(token)) throw new Error('not a push token');
  db.prepare('insert into push_tokens (token, created_at, channels) values (?, ?, ?) on conflict(token) do update set channels = excluded.channels').run(token, now(), channels);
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

/** How it sounds on the phone (an Android channel each): a voice, with no chime or ring before it (asked 2027-01-01).
 *  'quiet' (Updates: "DevOS"), 'loud' (Needs you, pops up: "DevOS needs you"), 'done' (Task finished, pops up: "DevOS, task
 *  update"), 'silent' (At night: no sound). The app makes the channels (Sounds.kt): a new id there is a new number and id
 *  here. */
export type Sound = 'quiet' | 'loud' | 'done' | 'silent';
const CHANNELS: Record<Sound, string>[] = [
  { quiet: 'updates', loud: 'reminders', done: 'task_done', silent: 'updates' },
  { quiet: 'devos_updates_1', loud: 'devos_needs_you_1', done: 'devos_task_1', silent: 'devos_silent_1' },
  { quiet: 'devos_updates_1', loud: 'devos_needs_you_2', done: 'devos_task_1', silent: 'devos_silent_1' },
  { quiet: 'devos_updates_2', loud: 'devos_needs_you_3', done: 'devos_task_2', silent: 'devos_silent_1' },
];
export const channelFor = (sound: Sound, channels: number) => (CHANNELS[channels] ?? CHANNELS.at(-1)!)[sound];
const pops = (sound: Sound) => sound === 'loud' || sound === 'done';

db.exec('create table if not exists rings (about text primary key, tag text not null, notice_id integer not null, rung integer not null, next_at text not null)');
const RING_AGAIN_MS = [3, 10].map(m => m * 60_000);   // after the first ring
// Lists DevOS sends again by itself: what's due, unfinished work, what waits for a merge or an install.
const COMES_BACK = new Set(['due', 'work', 'waiting']);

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
  if (sound === 'loud' && !COMES_BACK.has(data.screen)) db.prepare('insert or replace into rings (about, tag, notice_id, rung, next_at) values (?, ?, ?, 0, ?)')
    .run(data.task_id ?? data.chat_id ?? tag ?? 'devos', tag ?? 'devos', id, new Date(Date.parse(at) + RING_AGAIN_MS[0]).toISOString());
  return send(title, body, data, tag, sound, id);
}

/** To every phone with the app, or only those from a set of channels on. Returns sends that worked. */
async function send(title: string, body: string, data: Record<string, string>, tag: string | undefined, sound: Sound, id: number, from = 0): Promise<number> {
  const sa = account(); if (!sa) return 0;
  const tokens = db.prepare('select token, channels from push_tokens where channels >= ?').all(from) as { token: string; channels: number }[];
  if (!tokens.length) return 0;
  const bearer = await accessToken(sa); let ok = 0;
  for (const { token, channels } of tokens) {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token, notification: { title, body },
        data: { ...data, notice_id: String(id), sound },   // for the app when it's on screen: it plays the sound itself, once
        // The channel sets the sound and the pop-up (Android 8+).
        android: { priority: 'HIGH', notification: { tag: tag ?? 'devos', channel_id: channelFor(sound, channels),
          ...(pops(sound) ? { default_vibrate_timings: true, notification_priority: 'PRIORITY_HIGH' } : {}) } } } }) });
    if (r.ok) { ok++; db.prepare('update push_tokens set last_ok = ? where token = ?').run(now(), token); continue; }
    const err = await r.text();
    // A phone that uninstalled the app or reset its token: forget it.
    if (r.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(err)) db.prepare('delete from push_tokens where token = ?').run(token);
    else db.prepare('update push_tokens set last_error = ? where token = ?').run(`${r.status} ${err.slice(0, 300)}`, token);
  }
  return ok;
}

// ---- A "needs you" alert you missed rings twice more (asked 2026-12-31) ----
// Missed: you haven't opened DevOS on your phone since it rang (the app says when you do), and what it asked is still
// open; a reminder has nothing to answer. One schedule for each build or chat: its newest alert. Only phones whose app
// says when it's opened (channels 2 on) hear it again.

/** Has it been answered? What has nothing to answer stays until you open DevOS. */
function stillOpen(d: Record<string, string>): boolean {
  const has = (sql: string, id: string) => !!db.prepare(sql).get(id);
  if (d.need_id) return has("select 1 from task_needs where id = ? and status = 'open'", d.need_id);
  if (d.chat_id) return has("select 1 from approvals where chat_id = ? and status = 'pending'", d.chat_id);
  if (d.task_id) return has("select 1 from approvals where task_id = ? and status = 'pending'", d.task_id)
    || has("select 1 from tasks where id = ? and status in ('waiting_you', 'needs_you')", d.task_id);
  return true;
}

/** You opened DevOS on your phone: nothing that rang so far was missed. */
export function alertsSeen() { db.prepare('delete from rings').run(); }

/** Ring again what's due. Returns how many rang. */
export async function ringAgain(nowMs = Date.now()): Promise<number> {
  const due = db.prepare(`select r.about, r.tag, r.rung, r.notice_id, n.title, n.body, n.data from rings r
    left join notices n on n.id = r.notice_id where r.next_at <= ? order by r.notice_id`).all(new Date(nowMs).toISOString()) as
    { about: string; tag: string; rung: number; notice_id: number; title: string | null; body: string; data: string }[];
  let rang = 0;
  for (const r of due) {
    const data = r.title === null ? null : JSON.parse(r.data) as Record<string, string>;   // null: swiped off the bell
    const open = !!data && stillOpen(data), last = r.rung + 1 >= RING_AGAIN_MS.length;
    if (open && !last) db.prepare('update rings set rung = ?, next_at = ? where about = ?').run(r.rung + 1, new Date(nowMs + RING_AGAIN_MS[r.rung + 1] - RING_AGAIN_MS[r.rung]).toISOString(), r.about);
    else db.prepare('delete from rings where about = ?').run(r.about);
    // Counted before it's sent: a send that fails isn't tried over and over.
    if (open && await send(r.title!, r.body, data, r.tag, 'loud', r.notice_id, 2)) rang++;
  }
  return rang;
}

/** What deserves a notification: things that need you, and things you are waiting for. */
export function startPush() {
  setInterval(() => void ringAgain().catch(err => console.error(`push: ${(err as Error).message}`)), 20_000).unref();
  subscribe(e => {
    const d = e.data as any; if (e.kind === 'task' && d?.quiet) return;
    const project = e.task_id ? getTask(e.task_id)?.project ?? 'DevOS' : 'DevOS';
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
    // What needs you and what finished pop up, each with its own words.
    const sound: Sound = e.kind === 'approval' || d.status === 'needs_you' ? 'loud' : e.kind === 'task' && (d.status === 'done' || d.status === 'failed') ? 'done' : 'quiet';
    notify('DevOS', text, { task_id: e.task_id }, e.task_id, sound).catch(err => console.error(`push: ${(err as Error).message}`));
  });
}
