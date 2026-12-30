// Threads (asked 2026-12-19: "my chain of thoughts are very messy, I don't know what task I did ... what are the tasks
// that are not done"; "the AI should suggest things, initiate the conversation"). Replaces Unfinished work
// (sessions.ts), which kept at most 2 items per session, read from its first and last 14 prompts: on a 21-turn session
// of 2026-12-02 it kept 2 of the 22 pieces of work in it, and lost "CloudWatch, later" and the health alerts' leftovers.
//
// Every Claude Code session the developer typed in (terminal or editor; not DevOS's own) is read whole, turn by turn, by
// Haiku. Each piece of work in it is a thread: open, later (put off), done or dropped. A later session that goes on with
// the same work updates that thread instead of adding another (Haiku gets the project's list and names the match). When
// a session grows only its new turns are read, and the lines a forked session copied from its parent are read once, in
// the parent. What the developer says, on the phone or in the brief chat, wins over the reader's reading until the work
// moves again in a session.
//
// Each morning, a brief: a chat Claude starts (what was finished, three to pick up, one forgotten), talked through by
// text or voice. In that chat Claude can mark threads, note new ones and start a build (briefTools).
import { query, createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { readdir, stat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { CLAUDE_BIN, PROJECTS_DIR, agentEnv } from './config.ts';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { notify } from './push.ts';
import { OPTIONS_RULE } from './options.ts';
import { recordsRule } from './knowledge.ts';
import { gitState, projectFor } from './sessions.ts';
import { GENERAL, NOT_IN_DONE, outOfQuiet, hasCode, allProjects, dueDate } from './ideas.ts';
import { startTask } from './agent.ts';
import { dueItems, dueLines } from './due.ts';
import { askable, askNow, getCheck, keyOf, saveCheck, settle, standing } from './checks.ts';

const ROOT = process.env.DEVOS_CLAUDE_PROJECTS ?? `${homedir()}/.claude/projects`;
const HOME = homedir();
const DAY = 86_400_000;
const WINDOW = Number(process.env.DEVOS_THREADS_DAYS ?? 30) * DAY;        // sessions changed in this window are read
const QUIET_MS = Number(process.env.DEVOS_WORK_QUIET_MS ?? 20 * 60_000);   // a session still being typed in waits
const PER_SCAN = 12;                                                       // sessions read per scan, at most
const CHUNK = 28_000;                                                      // characters of turns per Haiku call
const BRIEF_HOUR = Number(process.env.DEVOS_BRIEF_HOUR ?? process.env.DEVOS_WORK_DIGEST_HOUR ?? 9);

db.exec(`create table if not exists threads (id text primary key, project text not null, cwd text, title text not null,
  status text not null, done_text text not null default '', left_text text not null default '', next_step text not null default '',
  kind text not null default 'work', first_at text not null, last_at text not null, done_at text, sessions text not null default '[]',
  set_by text not null default 'reader', set_at text, snooze_until text, task_id text)`);
db.exec(`create table if not exists thread_reads (session_id text primary key, size integer not null, turns integer not null default 0,
  read_at text not null, skipped text, cost_usd real, tail text)`);
db.exec('create table if not exists briefs (day text primary key, chat_id text not null, picks text not null, forgotten text, at text not null, cost_usd real)');
// Quick questions (asked 2026-12-20: "instead of just assuming … have a short questions list, yes or no, or I specify the
// detail"): a thread whose next step only the developer can confirm (published, deployed, replied, tested on a phone)
// carries a yes/no question. ask: null = not looked at yet, '' = nothing to ask. A "no" asks again after ask_after.
{
  const tc = new Set((db.prepare('pragma table_info(threads)').all() as { name: string }[]).map(c => c.name));
  for (const c of ['ask', 'ask_after', 'answer', 'answered_at']) if (!tc.has(c)) db.exec(`alter table threads add column ${c} text`);
  // Due dates (asked 2026-12-22: "does the system know what's due and not done?"): a date named in a session (due_by
  // 'reader', unconfirmed until due_ok = 'yes') or set by the developer ('you'). due_seen: looked for one (due.ts fills
  // threads read before this).
  for (const c of ['due_at', 'due_text', 'due_by', 'due_ok', 'due_set_at', 'due_seen']) if (!tc.has(c)) db.exec(`alter table threads add column ${c} text`);
  // moved_from: the project a thread was found in, when you moved it to another (its old folder's sessions still continue it)
  if (!tc.has('moved_from')) db.exec('alter table threads add column moved_from text');
  // done_why: DevOS found it in the code and marked it done (donecheck.ts); set_by is then 'check'.
  if (!tc.has('done_why')) db.exec('alter table threads add column done_why text');
  const bc = new Set((db.prepare('pragma table_info(briefs)').all() as { name: string }[]).map(c => c.name));
  if (!bc.has('questions')) db.exec(`alter table briefs add column questions text not null default '[]'`);
}

export const STATUSES = ['open', 'later', 'done', 'dropped'] as const;
type Status = typeof STATUSES[number];
export type Thread = { id: string; project: string; cwd: string | null; title: string; status: Status; done_text: string; left_text: string;
  next_step: string; kind: string; first_at: string; last_at: string; done_at: string | null; sessions: string; set_by: string; set_at: string | null;
  snooze_until: string | null; task_id: string | null; ask: string | null; ask_after: string | null; answer: string | null; answered_at: string | null;
  due_at: string | null; due_text: string | null; due_by: string | null; due_ok: string | null; due_set_at: string | null; due_seen: string | null;
  moved_from: string | null; done_why: string | null };

/** The question to put to the developer now, if any. Never whether code is done: DevOS looks (checks.ts, asked 2026-12-27),
 *  and once it has, asks only about a step they do by hand. */
const asking = (t: Thread): string | null => {
  if (t.status !== 'open' && t.status !== 'later') return null;
  const c = standing('thread', t);
  if (c && ['building', 'review', 'partly', 'open', 'done', 'step'].includes(c.state)) return c.ask;
  return !!t.ask && (!t.ask_after || t.ask_after <= now()) && askable(t) ? t.ask : null;
};

const newId = () => randomBytes(4).toString('hex');
const short = (p: string) => (p.startsWith(HOME) ? `~${p.slice(HOME.length)}` : p);
const ours = (dir: string) => /devos-worktrees|devos-spike-sandbox/.test(dir);
export const getThread = (id: string) => get(id);
const get = (id: string) => db.prepare('select * from threads where id = ?').get(id) as Thread | undefined;
const clip = (s: string, n: number) => { s = s.replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
const ends = (s: string, head: number, tail: number) => { s = s.replace(/\s+/g, ' ').trim(); return s.length > head + tail + 20 ? `${s.slice(0, head)} … ${s.slice(-tail)}` : s; };

// ---- Reading a session ----

export type Turn = { at: string; prompt: string; reply: string };
/** The developer's prompts, each with the last thing Claude wrote before the next one. Lines a fork copied from a
 *  parent session that is still there are left out (they're read in the parent). */
export function readTurns(text: string, parentThere: (sessionId: string) => boolean = () => false) {
  const turns: Turn[] = []; let cwd: string | null = null, title: string | null = null, sdk = false, lastAt = '';
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let j: any; try { j = JSON.parse(line); } catch { continue; }
    if (j.type === 'ai-title' && j.aiTitle) title = String(j.aiTitle);
    if (j.type === 'custom-title' && j.customTitle) title = String(j.customTitle);
    if ((j.type !== 'user' && j.type !== 'assistant') || j.isSidechain) continue;
    if (j.cwd) cwd = j.cwd;
    if (j.timestamp) lastAt = j.timestamp;
    if (typeof j.entrypoint === 'string' && /^sdk/.test(j.entrypoint)) sdk = true;
    if (j.forkedFrom?.sessionId && parentThere(String(j.forkedFrom.sessionId))) continue;
    const c = j.message?.content;
    if (j.type === 'user') {
      if (j.isMeta || j.isCompactSummary) continue;
      const t = (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n') : '')
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
      if (!t || /^<(command-|local-command|bash-|task-notification)/.test(t) || /^\[Request interrupted/.test(t)
        || /^This session is being continued from a previous conversation/.test(t)) continue;
      turns.push({ at: j.timestamp ?? '', prompt: t, reply: '' });
    } else if (Array.isArray(c) && turns.length) {
      const t = c.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n').trim();
      if (t) turns[turns.length - 1].reply = t;
    }
  }
  return { turns, cwd, title, sdk, lastAt };
}

const turnText = (t: Turn, n: number) =>
  `#${n} ${new Date(Date.parse(t.at)).toLocaleDateString('en-GB', { weekday: 'short' })} ${t.at.slice(0, 16).replace('T', ' ')}\nDeveloper: ${clip(t.prompt, 900)}\nClaude (its reply, start and end): ${ends(t.reply, 250, 550) || '(none)'}`;

/** Turns from `from` on (0-based), as chunks of about CHUNK characters, numbered as in the whole session. */
export function chunks(turns: Turn[], from: number): { first: number; last: number; text: string }[] {
  const out: { first: number; last: number; text: string }[] = []; let cur: string[] = [], first = from;
  for (let i = from; i < turns.length; i++) {
    const t = turnText(turns[i], i + 1);
    if (cur.length && cur.join('\n\n').length + t.length > CHUNK) { out.push({ first, last: i - 1, text: cur.join('\n\n') }); cur = []; first = i; }
    cur.push(t);
  }
  if (cur.length) out.push({ first, last: turns.length - 1, text: cur.join('\n\n') });
  return out;
}

const READER = `You keep a developer's list of threads: each separate piece of work they started in their Claude Code sessions,
so nothing gets forgotten and they can see what they finished. You get the list as it is now for this project, then the
next part of one of their sessions, turn by turn. Return every thread this part touches:
- Work that goes on with (or finishes) one on the list: put its id in "match", even when it's worded differently. Then
  status, done and left describe that thread as a whole, as of the end of this part.
- New work: "match" is "".
Status, from what was actually done and said: done = finished (and committed, deployed or sent, when that applied: built
but not committed or deployed is still open); open = started or asked for, not finished; later = the developer put it
off ("later", "not now", "for the future"); dropped = the developer decided against it, or it turned out not needed.
A session often moves between several pieces of work: list each one. A thread is what the developer would think of as
one to-do: changes built together that ship together (one upload, one deploy, one app release) are ONE thread (name the
batch, list its parts in "done"), not one per change. Skip small questions that got their answer and checks that left
nothing to do. Steps the developer must do themselves (a console setting, a reply to a client, a
deploy) count when they were named as still to do. Personal things (errands, career, life admin) are kind "personal".
Don't assume what happened outside the session. When only the developer can know whether the next step happened (they
may have done it since: published, deployed, uploaded, replied to someone, set something in a console, tested on a
phone, decided), give a short yes/no question in "ask" that settles it, worded so that "yes" means the thread is finished
(e.g. "Did you publish the region fix on Play?"). Never ask whether code is written, finished, committed, pushed or merged:
DevOS checks the code and git itself. "ask" is "" when the session or the code shows where it stands, or the thread is done
or dropped.
When a date was named by which it must be done (a deadline, a closing date, "by Friday", "before the 15th"), give it in
"due" as YYYY-MM-DD, worked out from the date of the turn it was said in, and what's due then in "due_what". Words like
urgent, asap, today or soon are not deadlines. Otherwise both "".
Never invent: judge only from the turns. Leave out threads on the list that this part doesn't touch.`;

const readerSchema = { type: 'object', additionalProperties: false, required: ['threads'], properties: { threads: { type: 'array', items: {
  type: 'object', additionalProperties: false, required: ['match', 'title', 'status', 'done', 'left', 'next', 'ask', 'due', 'due_what', 'kind', 'first_turn', 'last_turn'], properties: {
    match: { type: 'string', description: 'The id of the thread on the list this is, or "" for new work' },
    title: { type: 'string', description: 'What the work is, at most 8 words, no project name' },
    status: { type: 'string', enum: [...STATUSES] },
    done: { type: 'string', description: 'What is done so far, at most 2 short sentences' },
    left: { type: 'string', description: 'What is left, at most 2 short sentences; "" when done or dropped' },
    next: { type: 'string', description: 'One concrete next step, imperative, at most 15 words; "" when done or dropped' },
    ask: { type: 'string', description: 'A yes/no question only the developer can answer that settles it ("yes" = finished), or ""' },
    due: { type: 'string', description: 'YYYY-MM-DD it must be done by, when a date was named; else ""' },
    due_what: { type: 'string', description: 'What is due then, at most 8 words; "" when no date' },
    kind: { type: 'string', enum: ['work', 'personal'] },
    first_turn: { type: 'integer', description: 'Turn number where this part first touches it' },
    last_turn: { type: 'integer', description: 'Turn number where this part last touches it' } } } } } };

async function haiku(system: string, prompt: string, schema: object): Promise<{ out: any; cost: number }> {
  let res: any = null;
  for await (const m of query({ prompt, options: { cwd: PROJECTS_DIR, pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'haiku', systemPrompt: system,
    tools: [], settingSources: [], persistSession: false, maxTurns: 2, env: agentEnv(), outputFormat: { type: 'json_schema', schema } } as any }))
    if (m.type === 'result') res = m;
  if (!res?.structured_output) throw new Error(String(res?.result ?? 'no answer').slice(0, 200));
  return { out: res.structured_output, cost: res.total_cost_usd ?? 0 };
}

/** The list Haiku matches against: the project's (and personal) threads still open or put off, and recently finished. */
export function knownFor(project: string): Thread[] {
  const since = new Date(Date.now() - 21 * DAY).toISOString();
  // A thread you moved elsewhere is still continued by sessions in its old folder (no duplicate there).
  return db.prepare(`select * from threads where (project in (?, ?) or moved_from = ?) and (status in ('open', 'later') or last_at > ?)
    order by last_at desc limit 90`).all(project, GENERAL, project, since) as Thread[];
}

/** Move a thread to the project it belongs to. Builds and Continue then start there; sessions where it was found
 *  still update it. */
export function moveThread(id: string, to: string) {
  const t = get(id); if (!t) throw new Error('no such thread');
  to = to.trim();
  const known = new Set([...allProjects(),   // what the phone lists: projects with a folder, and ideas-only ones
    ...(db.prepare('select distinct project from threads').all() as { project: string }[]).map(r => r.project), GENERAL]);
  if (!known.has(to)) throw new Error(`there's no project called ${to}`);
  if (to === t.project) return threadView(t);
  db.prepare('update threads set project = ?, moved_from = coalesce(moved_from, ?), set_at = ? where id = ?').run(to, t.project, now(), id);
  db.prepare("insert into project_moves (at, kind, item, title, from_project, to_project) values (?, 'thread', ?, ?, ?, ?)").run(now(), id, t.title, t.project, to);
  emit(null, 'threads', { id });
  return threadView(get(id)!);
}
const listLine = (t: Thread) => `[${t.id}] (${t.status}, last ${t.last_at.slice(0, 10)}${t.project === GENERAL ? ', personal/other' : ''}) ${t.title}${t.left_text ? ` — left: ${clip(t.left_text, 160)}` : ''}`;

/** Apply one reading to the list. `known` is what Haiku was shown: only those ids can be matched. */
export function applyReading(o: { project: string; cwd: string; sessionId: string; turns: Turn[]; known: Thread[]; threads: any[] }) {
  const ids = new Set(o.known.map(t => t.id)); const touched: string[] = [];
  const atTurn = (n: unknown, fallback: string) => o.turns[Math.max(0, Math.min(o.turns.length - 1, Number(n) - 1))]?.at || fallback;
  for (const r of o.threads) {
    const status: Status = (STATUSES as readonly string[]).includes(r.status) ? r.status : 'open';
    const end = o.turns[o.turns.length - 1]?.at || now();
    const last = atTurn(r.last_turn, end), first = atTurn(r.first_turn, last);
    const ex = r.match && ids.has(r.match) ? get(r.match) : undefined;
    if (ex) {
      // The developer's own word (on the phone or in the brief), and what was closed because the code shows it done
      // (donecheck.ts, checker.ts), stand until the work moves again after them.
      const theirs = ex.set_by !== 'reader' && !!ex.set_at && ex.set_at >= last;
      const st = theirs ? ex.status : status;
      const sessions = [...new Set([...JSON.parse(ex.sessions) as string[], o.sessionId])];
      const ask = theirs ? ex.ask : st === 'open' || st === 'later' ? String(r.ask ?? '').slice(0, 200) : '';
      db.prepare(`update threads set ask = ?, ask_after = ?, status = ?, done_text = ?, left_text = ?, next_step = ?, last_at = ?, done_at = ?, sessions = ?,
        set_by = ?, cwd = coalesce(cwd, ?) where id = ?`).run(ask, ask === ex.ask ? ex.ask_after : null, st, String(r.done || ex.done_text).slice(0, 600),
        String(theirs ? ex.left_text : r.left ?? '').slice(0, 600), String(theirs ? ex.next_step : r.next ?? '').slice(0, 200),
        last > ex.last_at ? last : ex.last_at, st === 'done' ? (ex.status === 'done' && ex.done_at ? ex.done_at : last) : null,
        JSON.stringify(sessions), theirs ? ex.set_by : 'reader', o.cwd, ex.id);
      if (st !== 'done') db.prepare('update threads set done_why = null where id = ?').run(ex.id);
      // A date named now replaces the reader's earlier one; their own (set or "no deadline") stands until the work moves after it.
      const due = dueDate(r.due);
      if (due && !(ex.due_by === 'you' && !!ex.due_set_at && ex.due_set_at >= last) && due !== ex.due_at)
        db.prepare("update threads set due_at = ?, due_text = ?, due_by = 'reader', due_ok = null where id = ?").run(due, String(r.due_what ?? '').slice(0, 120), ex.id);
      db.prepare('update threads set due_seen = ? where id = ?').run(now(), ex.id);
      touched.push(ex.id);
    } else {
      const id = newId(), personal = r.kind === 'personal';
      const due = dueDate(r.due);
      db.prepare(`insert into threads (id, project, cwd, title, status, done_text, left_text, next_step, kind, first_at, last_at, done_at, sessions, ask,
        due_at, due_text, due_by, due_seen) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, personal ? GENERAL : o.project, o.cwd, String(r.title || 'Untitled').slice(0, 90), status,
        String(r.done ?? '').slice(0, 600), String(r.left ?? '').slice(0, 600), String(r.next ?? '').slice(0, 200), personal ? 'personal' : 'work',
        first, last, status === 'done' ? last : null, JSON.stringify([o.sessionId]), status === 'open' || status === 'later' ? String(r.ask ?? '').slice(0, 200) : '',
        due, due ? String(r.due_what ?? '').slice(0, 120) : null, due ? 'reader' : null, now());
      touched.push(id);
    }
  }
  return touched;
}

/** Read one session from turn `from` on: each chunk sees the list as the chunks before it left it. */
async function readSession(sessionId: string, turns: Turn[], from: number, cwd: string, title: string | null) {
  const git = await gitState(cwd);
  const project = projectOf(cwd, git?.root ?? null);
  const gitLine = !git ? 'not a git repository (or not readable)' : [`branch ${git.branch ?? '?'}`, git.changed ? `${git.changed} uncommitted file(s)` : 'nothing uncommitted',
    !git.upstream ? 'no upstream' : git.ahead ? `${git.ahead} commit(s) not pushed` : 'pushed'].join('; ');
  let cost = 0;
  for (const c of chunks(turns, from)) {
    const known = knownFor(project);
    const prompt = [`Project: ${project} · folder ${short(cwd)} · git now: ${gitLine}`, `Session: ${title ?? '(untitled)'} · turns ${c.first + 1}–${c.last + 1} of ${turns.length}`,
      '', 'The list now:', ...(known.length ? known.map(listLine) : ['(empty)']), '', 'The turns:', c.text].join('\n');
    const { out, cost: k } = await haiku(READER, prompt, readerSchema); cost += k;
    applyReading({ project, cwd, sessionId, turns, known, threads: out.threads ?? [] });
  }
  return cost;
}

/** The project a session's folder belongs to: its git repository; else a linked folder it's in; else the folder above
 *  generic ones (shop/server/src → shop, notes/spikes/05-x → notes, an app's dist → the app). */
const GENERIC = /^(src|dist|build|out|server|client|app|apps|lib|web|frontend|backend|public|scripts|spikes|packages|\d\d-.*)$/i;
export function projectOf(cwd: string, gitRoot: string | null): string {
  if (gitRoot) return projectFor(gitRoot);
  const linked = (db.prepare('select folder from projects where folder is not null').all() as { folder: string }[])
    .map(r => r.folder).filter(f => cwd === f || cwd.startsWith(`${f}/`)).sort((a, b) => b.length - a.length)[0];
  if (linked) return projectFor(linked);
  let dir = cwd;
  while (GENERIC.test(dir.split('/').pop() ?? '') && dir.lastIndexOf('/') > HOME.length) dir = dir.slice(0, dir.lastIndexOf('/'));
  return projectFor(dir);
}

let scanning: Promise<number> | null = null;
/** Read sessions that are new or grew (at most `max`), oldest change first. Returns how many were read. `fresh`: also one
 *  still being typed in, and only those changed since then (the end-of-day summary must not miss the last hour). */
export function scan(max = PER_SCAN, nowMs = Date.now(), fresh: { since: number } | null = null): Promise<number> {
  return scanning ??= (async () => {
    let read = 0;
    await null;   // `scanning` is set first: finishing before that would leave it set for good
    try {
      if (!existsSync(ROOT)) return 0;
      const files: { path: string; dir: string; id: string; size: number; mtime: number }[] = [];
      for (const d of await readdir(ROOT, { withFileTypes: true })) {
        if (!d.isDirectory() || ours(d.name)) continue;
        for (const f of await readdir(join(ROOT, d.name)).catch(() => [] as string[])) {
          if (!/^[0-9a-f-]{36}\.jsonl$/.test(f)) continue;
          const p = join(ROOT, d.name, f); const s = await stat(p).catch(() => null);
          if (s && s.size > 0 && nowMs - s.mtimeMs < WINDOW && (fresh ? s.mtimeMs >= fresh.since : nowMs - s.mtimeMs > QUIET_MS))
            files.push({ path: p, dir: join(ROOT, d.name), id: f.slice(0, -6), size: s.size, mtime: s.mtimeMs });
        }
      }
      files.sort((a, b) => a.mtime - b.mtime);
      const known = new Map((db.prepare('select session_id, size, turns, skipped, tail from thread_reads').all() as
        { session_id: string; size: number; turns: number; skipped: string | null; tail: string | null }[]).map(r => [r.session_id, r]));
      for (const f of files) {
        if (read >= max) break;
        const was = known.get(f.id);
        if (was?.size === f.size) continue;
        const seen = (turns: number, skipped: string | null, cost = 0, tail: string | null = null) => db.prepare(`insert into thread_reads
          (session_id, size, turns, read_at, skipped, cost_usd, tail) values (?, ?, ?, ?, ?, ?, ?) on conflict(session_id) do update set size = excluded.size,
          turns = excluded.turns, read_at = excluded.read_at, skipped = excluded.skipped, tail = excluded.tail,
          cost_usd = coalesce(thread_reads.cost_usd, 0) + excluded.cost_usd`).run(f.id, f.size, turns, now(), skipped, cost, tail);
        const t = readTurns(await readFile(f.path, 'utf8'), sid => existsSync(join(f.dir, `${sid}.jsonl`)));
        if (t.sdk || !t.cwd || ours(t.cwd)) { seen(0, 'not a session the developer typed in'); continue; }
        if (!t.turns.length) { seen(0, 'nothing typed'); continue; }
        // The last turn read may have gone on (more of Claude's reply): it's read again with the new ones. A file that grew
        // with no new turn and the same last turn (a title, a snapshot) isn't read again.
        const last = t.turns[t.turns.length - 1], tail = createHash('sha1').update(`${t.turns.length}\0${last.prompt}\0${last.reply}`).digest('hex').slice(0, 16);
        if (was && !was.skipped && was.tail === tail) { seen(t.turns.length, null, 0, tail); continue; }
        const from = was && !was.skipped ? Math.max(0, Math.min(was.turns, t.turns.length) - 1) : 0;
        try {
          const cost = await readSession(f.id, t.turns, from, t.cwd, t.title); read++;
          seen(t.turns.length, null, cost, tail);
        } catch (e) { console.error(`[threads] couldn't read ${f.id}: ${(e as Error).message}`); }
      }
      if (read) emit(null, 'threads', { read });
    } finally { scanning = null; }
    return read;
  })();
}

/** Everything typed in sessions since then, read now: waits for a scan already going, then takes what it left out. */
export async function readSince(since: number, nowMs = Date.now()) {
  while (scanning) await scanning;
  return scan(40, nowMs, { since });
}

// ---- The list, and what the developer says about it ----

const OPEN = `(snooze_until is null or snooze_until <= ?)`;
const STALE_MS = 14 * DAY;   // open, and neither worked on nor answered for this long: asked about ("keep or drop?")
const isStale = (t: Thread) => t.status === 'open' && Date.now() - Date.parse(t.set_at && t.set_at > t.last_at ? t.set_at : t.last_at) > STALE_MS;
export function threadView(t: Thread, code: (p: string) => boolean = hasCode) {
  const sessions = JSON.parse(t.sessions) as string[];
  return { id: t.id, project: t.project, folder: t.cwd ? short(t.cwd) : null, title: t.title, status: t.status, done: t.done_text, left: t.left_text,
    next: t.next_step, kind: t.kind, first_at: t.first_at, last_at: t.last_at, done_at: t.done_at, set_by: t.set_by, task_id: t.task_id,
    session_id: sessions[sessions.length - 1] ?? null, sessions: sessions.length, has_code: code(t.project), stale: isStale(t),
    ask: asking(t), check: standing('thread', t), answer: t.answer, answered_at: t.answered_at, done_why: t.done_why,
    due_at: t.due_at, due_text: t.due_text, due_sure: !!t.due_at && (t.due_by === 'you' || t.due_ok === 'yes'),
    resume: t.cwd && sessions.length ? `cd ${short(t.cwd)} && claude --resume ${sessions[sessions.length - 1]}` : null };
}

/** Open and put-off threads (not snoozed), and what was finished in the last two weeks; today's brief. */
export function listThreads() {
  const t = now(), since = new Date(Date.now() - 14 * DAY).toISOString();
  const rows = db.prepare(`select * from threads where (status in ('open', 'later') and ${OPEN}) or (status = 'done' and done_at > ?)
    order by last_at desc limit 600`).all(t, since) as Thread[];
  const withCode = new Map<string, boolean>(); const code = (p: string) => withCode.get(p) ?? (withCode.set(p, hasCode(p)), withCode.get(p)!);
  return { threads: rows.map(r => threadView(r, code)), brief: todaysBrief(), reading: readingState() };
}

export async function threadDetail(id: string) {
  const t = get(id); if (!t) throw new Error('no such thread');
  return { ...threadView(t), git: t.cwd ? await gitState(t.cwd) : null };
}

function readingState() {
  const r = db.prepare("select count(*) n, sum(skipped is null) read, round(coalesce(sum(cost_usd), 0), 3) usd from thread_reads").get() as any;
  return { sessions: r.n ?? 0, read: r.read ?? 0, cost_usd: r.usd ?? 0 };
}

/** done / later / dropped / open, or snooze (back tomorrow morning). The developer's word stands until the work moves. */
export function setThread(id: string, action: string, note = '') {
  const t = get(id); if (!t) throw new Error('no such thread');
  if (action === 'snooze') db.prepare('update threads set snooze_until = ? where id = ?').run(new Date(outOfQuiet(Date.now() + DAY)).toISOString(), id);
  else {
    const status = action === 'drop' ? 'dropped' : action;
    if (!(STATUSES as readonly string[]).includes(status)) throw new Error('unknown action');
    const at = now();
    db.prepare(`update threads set status = ?, set_by = 'you', set_at = ?, snooze_until = null, done_at = ?, done_why = null,
      ask = case when ? in ('done', 'dropped') then '' else ask end,
      left_text = case when ? != '' and ? in ('open', 'later') then ? else left_text end,
      done_text = case when ? != '' and ? = 'done' then trim(done_text || ' ' || ?) else done_text end where id = ?`)
      .run(status, at, status === 'done' ? (t.done_at ?? at) : null, status, note, status, note, note, status, note, id);
  }
  emit(null, 'threads', { id });
  return threadView(get(id)!);
}

/** The same action on several threads (the phone's "drop all of these"). */
export function setThreads(ids: string[], action: string) {
  const done = ids.filter(id => get(id)).map(id => setThread(id, action));
  return { changed: done.length };
}

/** A thread the developer names in the brief chat ("remind me to …"). */
export function addThread(project: string, title: string, left: string, status: Status = 'open') {
  const p = allProjects().includes(project) ? project : GENERAL; const id = newId(), at = now();
  db.prepare(`insert into threads (id, project, cwd, title, status, left_text, kind, first_at, last_at, sessions, set_by, set_at, ask)
    values (?, ?, null, ?, ?, ?, ?, ?, ?, '[]', 'you', ?, '')`).run(id, p, title.slice(0, 90), status, left.slice(0, 600), p === GENERAL ? 'personal' : 'work', at, at, at);
  emit(null, 'threads', { id });
  return threadView(get(id)!);
}

// ---- Quick questions ----

const ANSWER = `A developer answered a question about one of their threads (a piece of work from their Claude Code sessions),
in their own words, maybe by voice. Update the thread from what they said: status (done = finished; open = still to do;
later = they put it off; dropped = not doing it), what's done, what's left, the next step, and "ask": a new yes/no
question only if their answer leaves a step that only they can confirm later ("yes" = finished; never whether code is done: DevOS
checks that itself), else "". Use only what
they said and what the thread already says.`;
const answerSchema = { type: 'object', additionalProperties: false, required: ['status', 'done', 'left', 'next', 'ask'], properties: {
  status: { type: 'string', enum: [...STATUSES] }, done: { type: 'string' }, left: { type: 'string' }, next: { type: 'string' }, ask: { type: 'string' } } };

/** yes: it's finished. no: not yet (asked again in 3 days). other: their own words, read by Haiku to update the thread. */
export async function answerThread(id: string, answer: string, text = '') {
  const t = get(id); if (!t) throw new Error('no such thread');
  const q = asking(t) || t.ask || 'Where does this stand?', at = now(), step = getCheck(keyOf('thread', id));
  if (answer === 'yes') {
    setThread(id, 'done', `You said yes to "${q}"`);
    db.prepare("update threads set ask = '', answer = 'yes', answered_at = ? where id = ?").run(at, id);
  } else if (answer === 'no') {
    db.prepare(`update threads set ask_after = ?, answer = 'no', answered_at = ?, set_by = 'you', set_at = ? where id = ?`)
      .run(new Date(outOfQuiet(Date.now() + 3 * DAY)).toISOString(), at, at, id);
    if (askNow(step)) saveCheck(step!.key, { ask_after: new Date(outOfQuiet(Date.now() + 3 * DAY)).toISOString() });
  } else if (answer === 'other') {
    if (!text.trim()) throw new Error('say what happened');
    const { out } = await haiku(ANSWER, [`Thread: ${t.title} (${label(t.project)}, ${t.status})`, `Done so far: ${t.done_text || '-'}`, `Left: ${t.left_text || '-'}`,
      `Next: ${t.next_step || '-'}`, `Question asked: ${q}`, `Their answer: ${text.trim()}`].join('\n'), answerSchema);
    const st: Status = (STATUSES as readonly string[]).includes(out.status) ? out.status : t.status;
    db.prepare(`update threads set status = ?, done_text = ?, left_text = ?, next_step = ?, ask = ?, ask_after = null, answer = ?, answered_at = ?,
      set_by = 'you', set_at = ?, done_at = ?, done_why = null where id = ?`).run(st, String(out.done || t.done_text).slice(0, 600), String(out.left ?? '').slice(0, 600),
      String(out.next ?? '').slice(0, 200), st === 'open' || st === 'later' ? String(out.ask ?? '').slice(0, 200) : '', text.trim(), at, at,
      st === 'done' ? (t.done_at ?? at) : null, id);
  } else throw new Error('answer yes, no or other');
  emit(null, 'threads', { id });
  return threadView(get(id)!);
}

const ASKS = `For each of a developer's open threads (pieces of work from their Claude Code sessions), decide whether only the
developer can know if its next step happened since (they may have done it outside the session: published, deployed,
uploaded, replied to someone, set something in a console, tested on a phone, decided). If so, write a short yes/no
question that settles it, worded so "yes" means the thread is finished (e.g. "Did you publish the region fix on Play?").
Otherwise "" (the code or a later session will show it, or it's plainly still to do). Never ask whether code is written,
finished, committed, pushed or merged: DevOS checks the code and git itself.`;
const asksSchema = { type: 'object', additionalProperties: false, required: ['asks'], properties: { asks: { type: 'array', items: {
  type: 'object', additionalProperties: false, required: ['id', 'ask'], properties: { id: { type: 'string' }, ask: { type: 'string' } } } } } };

/** Threads read before questions existed get theirs, 40 to a Haiku call (at most `batches` calls). */
export async function fillAsks(batches = 3) {
  let n = 0;
  for (let b = 0; b < batches; b++) {
    const rows = db.prepare("select * from threads where ask is null and status in ('open', 'later') order by last_at desc limit 40").all() as Thread[];
    if (!rows.length) break;
    const { out } = await haiku(ASKS, rows.map(t => `[${t.id}] ${label(t.project)} · ${t.title} — done: ${clip(t.done_text, 200) || '-'} — left: ${clip(t.left_text, 200) || '-'} — next: ${clip(t.next_step, 120) || '-'}`).join('\n'), asksSchema);
    const got = new Map(((out.asks ?? []) as { id: string; ask: string }[]).map(a => [a.id, String(a.ask ?? '').slice(0, 200)]));
    for (const t of rows) db.prepare('update threads set ask = ? where id = ?').run(got.get(t.id) ?? '', t.id);
    n += rows.length;
  }
  if (n) emit(null, 'threads', { asked: n });
  return n;
}

/** Start a build of a thread: a DevOS task in its project, told where the work stands. */
export function buildThread(id: string, instructions = '') {
  const t = get(id); if (!t) throw new Error('no such thread');
  if (!hasCode(t.project)) throw new Error(`${t.project} has no code DevOS can build in on this Mac`);
  const sessions = JSON.parse(t.sessions) as string[];
  const prompt = [`Pick up this piece of work: ${t.title}.`, t.done_text && `Done so far: ${t.done_text}`, t.left_text && `What's left: ${t.left_text}`,
    t.next_step && `Next step: ${t.next_step}`, sessions.length ? `It was worked on in Claude Code session(s) ${sessions.join(', ')} (in ${t.cwd ? short(t.cwd) : 'the project folder'}).` : '',
    instructions.trim() && `The developer's instruction: ${instructions.trim()}`, 'Check the code for what is really there before building: the notes above can be out of date.']
    .filter(Boolean).join('\n\n');
  const task = startTask(t.project, prompt);
  db.prepare("update threads set task_id = ?, status = 'open', set_by = 'you', set_at = ?, done_why = null where id = ?").run(task.id, now(), id);
  emit(null, 'threads', { id });
  return { thread: threadView(get(id)!), task };
}

// ---- The morning brief: a chat Claude starts ----

const dayOf = (ms: number) => new Date(ms).toLocaleDateString('en-CA');
type Brief = { day: string; chat_id: string; picks: string; forgotten: string | null; at: string; questions: string };
export function todaysBrief() {
  const b = db.prepare('select * from briefs where day = ?').get(dayOf(Date.now())) as Brief | undefined;
  if (!b || !b.chat_id) return null;
  return { day: b.day, chat_id: b.chat_id, at: b.at, picks: (JSON.parse(b.picks) as string[]).map(get).filter(Boolean).map(t => threadView(t!)),
    forgotten: b.forgotten && get(b.forgotten) ? threadView(get(b.forgotten)!) : null,
    // Its questions, answered or not (the brief shows what you answered); then any others still waiting, up to 8 in all.
    questions: (() => {
      const mine = (JSON.parse(b.questions || '[]') as string[]).map(get).filter((t): t is Thread => !!t && (!!asking(t) || !!t.answered_at));
      const more = (db.prepare(`select * from threads where status in ('open', 'later') and ${OPEN} order by last_at desc limit 200`).all(now()) as Thread[])
        .filter(t => !mine.some(m => m.id === t.id) && !isStale(t) && !!asking(t));
      return [...mine, ...more].slice(0, 8).map(t => threadView(t));
    })() };
}
export const isBriefChat = (chatId: string) => !!db.prepare('select 1 from briefs where chat_id = ?').get(chatId);

const ago = (iso: string) => { const d = Math.floor((Date.now() - Date.parse(iso)) / DAY); return d <= 0 ? 'today' : d === 1 ? '1 day ago' : `${d} days ago`; };
const label = (p: string) => (p === GENERAL ? 'personal/other' : p);

/** Everything the brief and its chat know: what was finished lately, what's open, what was put off. */
export function briefContext(sinceIso: string) {
  const done = db.prepare("select * from threads where status = 'done' and done_at > ? order by done_at desc limit 30").all(sinceIso) as Thread[];
  const openAll = db.prepare(`select * from threads where status = 'open' and ${OPEN} order by last_at desc limit 600`).all(now()) as Thread[];
  // Moving work in full; what's sat untouched for two weeks in short, with its exact count (the brief offers a keep-or-drop).
  const open = openAll.filter(t => !isStale(t)).slice(0, 150), stale = openAll.filter(isStale);
  const later = db.prepare(`select * from threads where status = 'later' and ${OPEN} order by last_at desc limit 60`).all(now()) as Thread[];
  const notes = db.prepare(`select project, title, status, urgency, created_at from ideas where status in ('idea', 'building', 'built') and ${NOT_IN_DONE} and merged_into is null
    and priority is null and coalesce(kind, '') != 'reminder' order by created_at desc limit 30`).all() as any[];
  // Their own priority lists (set by hand on the phone), in their order.
  const listed = db.prepare(`select project, title, status, kind, priority, priority_at from ideas where status in ('idea', 'building', 'built') and ${NOT_IN_DONE} and merged_into is null
    and priority is not null order by case priority when 'today' then 0 when 'next' then 1 else 2 end, priority_rank`).all() as any[];
  const inList = (p: string) => listed.filter(n => n.priority === p).map((n, k) => `${k + 1}. ${label(n.project)} · ${n.title}${n.kind === 'plan' ? ' (a plan)' : ''}${n.status !== 'idea' ? ` (${n.status})` : ''}${p === 'today' && n.priority_at && dayOf(Date.parse(n.priority_at)) !== dayOf(Date.now()) ? ` (on the list since ${n.priority_at.slice(0, 10)})` : ''}`);
  const builds = db.prepare(`select id, project, status, substr(prompt, 1, 140) p, updated_at from tasks where status in ('done', 'waiting_approval', 'interrupted') order by updated_at desc limit 15`).all() as any[];
  const merged = db.prepare(`select project, substr(prompt, 1, 120) p from tasks where status = 'merged' and updated_at > ? limit 10`).all(sinceIso) as any[];
  let crm: { status: string; n: number }[] = [];   // the CRM's table exists once ingest.ts has loaded
  try { crm = db.prepare(`select status, count(*) n from activities where status not in ('done') group by status`).all() as typeof crm; } catch {}
  // What DevOS found by looking in the code itself: closed since, and what it says about the open ones.
  const closedHere = closedByCheck(sinceIso);
  const found = (t: Thread) => { const c = standing('thread', t); return c?.line && c.state !== 'waiting' ? ` — DevOS checked the code: ${c.line}` : ''; };
  const line = (t: Thread) => `[${t.id}] ${label(t.project)} · ${t.title} (${t.status}${isStale(t) ? ', untouched 2+ weeks' : ''}${t.set_by === 'you' ? ', set by them' : ''}; started ${t.first_at.slice(0, 10)}, last touched ${ago(t.last_at)})${t.left_text ? ` — left: ${clip(t.left_text, 200)}` : ''}${t.next_step ? ` — next: ${clip(t.next_step, 120)}` : ''}${t.task_id ? ` — a DevOS build was started (task ${t.task_id})` : ''}${found(t)}${asking(t) ? ` — UNCONFIRMED, may be done already; ask: "${asking(t)}"` : ''}${t.answer && t.answered_at && Date.now() - Date.parse(t.answered_at) < 7 * DAY ? ` — they answered ${ago(t.answered_at)}: "${clip(t.answer, 120)}"` : ''}`;
  return [
    `Finished since ${sinceIso.slice(0, 16).replace('T', ' ')} (newest first):`, ...(done.length ? done.map(t => `- ${label(t.project)} · ${t.title}: ${ends(t.done_text, 70, 160)}`) : ['(nothing recorded)']),   // the end holds what they said last
    ...(merged.length ? ['Builds from the phone merged in that time:', ...merged.map(m => `- ${m.project}: ${clip(m.p, 120)}`)] : []),
    ...(closedHere.length ? [`Closed by DevOS itself in that time, because the code shows them done (${closedHere.length}; each can be put back on the phone):`, ...closedHere.slice(0, 20)] : []), '',
    `Open threads (${open.length}, most recently touched first):`, ...open.map(t => `- ${line(t)}`), '',
    `Open but untouched 2+ weeks (${stale.length} in all; they can keep or drop these):`,
    ...stale.slice(0, 150).map(t => `- [${t.id}] ${label(t.project)} · ${t.title} (started ${t.first_at.slice(0, 10)}, last touched ${ago(t.last_at)})`), '',
    `Put off for later (${later.length}):`, ...later.map(t => `- ${line(t)}`), '',
    `Due and overdue (late or within a week; dates are theirs, the CRM's, or found in their words and marked not confirmed):`,
    ...(() => { const d = dueLines(); return d.length ? d : ['(nothing)']; })(), '',
    `Their own priority list for notes (they set it by hand: respect it, never reorder it):`,
    `Today: ${inList('today').length ? '' : '(empty)'}`, ...inList('today'), `Next: ${inList('next').length ? '' : '(empty)'}`, ...inList('next'),
    `Planning: ${inList('planning').length ? '' : '(empty)'}`, ...inList('planning'), '',
    `Their other notes still open (from the phone; not threads, can't be marked here): ${notes.length ? '' : '(none)'}`, ...notes.map(n => `- ${label(n.project)} · ${n.title} (${n.status}, ${n.urgency ?? 'no urgency'}, ${ago(n.created_at)})`), '',
    `Phone builds waiting for them: ${builds.length ? '' : '(none)'}`, ...builds.map(b => `- ${b.project} (${b.status}): ${clip(b.p, 120)}`), '',
    `Client activities from their CRM not done: ${crm.map(c => `${c.n} ${c.status}`).join(', ') || 'none'} (they have their own page)`,
  ].join('\n');
}

/** Notes, reminders, activities and threads DevOS closed itself since then, a line each. */
function closedByCheck(sinceIso: string): string[] {
  const one = (sql: string) => { try { return db.prepare(sql).all(sinceIso) as { project: string; title: string; says: string }[]; } catch { return []; } };   // no such table yet
  return [['threads', 'thread'], ['ideas', 'note'], ['activities', 'activity']].flatMap(([table, kind]) => one(`select t.project, t.title, c.says from checks c join ${table} t on c.key = '${kind}:' || t.id where c.closed_at > ? order by c.closed_at desc`))
    .map(r => `- ${label(r.project)} · ${r.title}: ${clip(r.says, 140)}`);
}

const ROLE = `You are the developer's chief of staff. They're a solo developer juggling many projects (live products with real
users and money, client work, their own tools, personal plans) and they lose track of what they started.`;
const BRIEF = `You are the developer's chief of staff. They're a solo developer juggling many projects (live products with real
users and money, client work, their own tools, personal plans) and they lose track of what they started. Each morning you
write them a short brief on their phone, before they have to remember anything. Write in plain words, for a phone, in Markdown:

**Yesterday** (or "Since last time"): what they finished, one short line each, at most 5. Leave the section out if nothing.

**Due**: what's late or due in the next 3 days (from "Due and overdue"), late first, one short line each with its
date; say "(date not confirmed)" after a date found in their words; the CRM's late ones as one line with their count.
Leave the section out when nothing is. Something due soon outranks other picks.

**Your list for today**: when their own Today list for notes isn't empty, give it first, in their order, one short line
each (their choice: don't reorder or judge it). Leave this section out when it's empty.

**Today I'd pick**: up to 3 open threads (status open, not put off), numbered; fewer when fewer are worth it. For each: the project in bold, what it is, why now in a few words,
and the next step. Choose in this order: what live users or money feel now (production bugs, payments, outages, data
loss); then work that's nearly shipped (built but not committed, merged or deployed); then deadlines and people waiting
on them. Prefer work they can actually move today.

DevOS checks the code and git itself, and what it found is beside each item. Never ask them whether code is done, committed
or merged, and don't pick something only to have them check it. "Built, waiting for your review" is a review to do, not work
to start; "Partly done" means only what's named is left. When DevOS closed things itself, say how many in one line under
**Yesterday** (they can put any back on the phone).

Don't assume what happened outside their sessions. A thread marked UNCONFIRMED may be done already (they published,
deployed or replied without telling you): don't pick it as if it weren't. Put the ones that matter today in "questions"
(up to 5, most important first): the phone shows each as a yes/no question right under your brief. Say in one line,
before the picks, that a few quick questions are below so you don't guess.

**You may have forgotten**: one thread untouched for a while (often one put off for later) that still matters, not one
of the picks: when it came up and what they said.

If there are threads under "untouched 2+ weeks", give their number (as stated there) in one line: they can tell you here which to
keep and which to drop, or review them on the Threads page.

End with one short question (which to start; never whether some code is already done).

At most 230 words in all. Don't list everything: the full list is one tap away. Never invent: use only what's below.`;
const briefSchema = { type: 'object', additionalProperties: false, required: ['text', 'picks', 'forgotten', 'questions'], properties: {
  text: { type: 'string', description: 'The brief, Markdown' },
  picks: { type: 'array', items: { type: 'string' }, description: 'The ids of the threads under "Today I\'d pick", in order (at most 3)' },
  forgotten: { type: 'string', description: 'The id of the forgotten thread, or ""' },
  questions: { type: 'array', items: { type: 'string' }, description: 'Ids of UNCONFIRMED threads to ask about today (at most 5), most important first' } } };

/** Write today's brief as the first message of a new chat, and send a push. `force` writes another one today. */
export async function makeBrief(force = false, nowMs = Date.now()) {
  const day = dayOf(nowMs);
  const had = db.prepare('select * from briefs where day = ?').get(day) as Brief | undefined;
  if (had && !force) return todaysBrief();
  const prev = db.prepare('select at from briefs where day < ? and chat_id != \'\' order by day desc limit 1').get(day) as { at: string } | undefined;
  const since = prev?.at && nowMs - Date.parse(prev.at) < 3 * DAY ? prev.at : new Date(nowMs - 1.5 * DAY).toISOString();
  // What's due, on today's list or carries a question is looked at first, so the brief isn't about finished things.
  await settle([...dueItems(nowMs).filter(i => i.days >= 0 && i.days <= 3).map(i => keyOf(i.source, i.id)), ...(db.prepare("select id from ideas where priority = 'today' and status in ('idea', 'building', 'built')").all() as { id: string }[]).map(i => keyOf('note', i.id))], 6 * 60_000);
  if (!force && db.prepare('select 1 from briefs where day = ?').get(day)) return todaysBrief();   // written meanwhile
  const openCount = (db.prepare(`select count(*) n from threads where status in ('open', 'later')`).get() as { n: number }).n;
  if (!openCount) { db.prepare("insert or replace into briefs (day, chat_id, picks, forgotten, at) values (?, '', '[]', null, ?)").run(day, now()); return null; }
  const ctx = briefContext(since);
  let res: any = null;
  for await (const m of query({ prompt: `Now: ${new Date(nowMs).toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short' })}\n\n${ctx}`,
    options: { cwd: PROJECTS_DIR, pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'sonnet', systemPrompt: BRIEF, tools: [], settingSources: [],
      persistSession: false, maxTurns: 2, env: agentEnv(), outputFormat: { type: 'json_schema', schema: briefSchema } } as any }))
    if (m.type === 'result') res = m;
  const out = res?.structured_output; if (!out?.text) throw new Error(String(res?.result ?? 'no brief').slice(0, 200));
  const picks = (out.picks as string[]).filter(id => get(id)).slice(0, 3);
  const forgotten = out.forgotten && get(out.forgotten) ? out.forgotten as string : null;
  const questions = ((out.questions ?? []) as string[]).filter(id => { const t = get(id); return !!t && !!asking(t); }).slice(0, 5);
  const cid = newId(), at = now(), title = `Morning brief · ${new Date(nowMs).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`;
  db.prepare('insert into chats (id, project, title, created_at, updated_at, idea_id, activity_id) values (?, null, ?, ?, ?, null, null)').run(cid, title, at, at);
  const msg = { id: newId(), chat_id: cid, role: 'claude', text: String(out.text).trim(), status: 'done', error: null, cost_usd: res.total_cost_usd ?? null, at };
  db.prepare('insert into chat_messages (id, chat_id, role, text, status, error, cost_usd, at) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(msg.id, cid, msg.role, msg.text, msg.status, msg.error, msg.cost_usd, msg.at);
  db.prepare('insert or replace into briefs (day, chat_id, picks, forgotten, at, cost_usd, questions) values (?, ?, ?, ?, ?, ?, ?)')
    .run(day, cid, JSON.stringify(picks), forgotten, at, res.total_cost_usd ?? null, JSON.stringify(questions));
  emit(null, 'chat', { chat: db.prepare('select * from chats where id = ?').get(cid), message: msg });
  emit(null, 'threads', { brief: cid });
  const names = picks.map(id => get(id)!).map(t => `${t.project === GENERAL ? '' : `${t.project}: `}${t.title}`);
  await notify('Morning brief', `${questions.length ? `${questions.length} quick question${questions.length > 1 ? 's' : ''}. ` : ''}${names.length ? `Today: ${names.join('; ')}` : 'What you finished, and what to pick up'}`.slice(0, 230),
    { screen: 'brief', chat_id: cid }, 'brief', true).catch(() => 0);
  return todaysBrief();
}

/** Once a day, at BRIEF_HOUR or after, outside quiet hours. */
export async function briefIfDue(nowMs = Date.now()) {
  if (new Date(nowMs).getHours() < BRIEF_HOUR || outOfQuiet(nowMs) !== nowMs) return null;
  if (db.prepare('select 1 from briefs where day = ?').get(dayOf(nowMs))) return null;
  return makeBrief(false, nowMs);
}

/** What Claude knows when the developer answers in the brief chat. */
export function briefSystem() {
  const b = db.prepare("select at from briefs where chat_id != '' order by day desc limit 1").get() as { at: string } | undefined;
  const since = new Date((b ? Date.parse(b.at) : Date.now()) - 1.5 * DAY).toISOString();
  return `${ROLE}

You wrote this morning's brief (first message of this chat), and now you talk it through with them. They often answer by
voice, so a message may ramble or have a misheard word: work out what they mean. Keep answers short, in Markdown for a phone.

You can act on their list with your tools, when they say so:
- update_thread: they finished something ("I did the prune" → done, "I already published it" → done), want it later, drop
  it, or want it open again. Add what they said as a note when it adds something. Where code stands is DevOS's to check, not
  theirs to tell you: use what it found (beside each item) and never ask whether code is done. Ask only about what the code
  can't show: a step they do by hand, or a decision.
- add_thread: something new to keep ("remind me to …", "I also need to …").
- start_build: they want a thread built now. It starts a DevOS build in that project (it can't for projects without code
  on the Mac). Start it only when they ask for it; say in one line what it will do, then start it.
After acting, say what you did in one line. Use the ids below; never invent one. If they want to continue the Claude Code
session itself, tell them to open the thread (its card under the brief) and tap "Continue".
- ${OPTIONS_RULE}
- ${recordsRule(true).replace(/\n/g, '\n  ')}

Their list now:
${briefContext(since)}`;
}

/** The tools of the brief chat (an in-process MCP server: nothing else is reachable from it). */
export function briefTools(built: (taskId: string) => void = () => {}) {
  const ok = (text: string) => ({ content: [{ type: 'text' as const, text }] });
  const fail = (e: unknown) => ({ content: [{ type: 'text' as const, text: `Failed: ${(e as Error).message}` }], isError: true });
  return createSdkMcpServer({ name: 'threads', version: '1.0.0', tools: [
    tool('update_thread', 'Mark one of their threads done, later, dropped or open again, with an optional note of what they said.',
      { id: z.string(), status: z.enum(['done', 'later', 'dropped', 'open']), note: z.string().optional() },
      async a => { try { const t = setThread(a.id, a.status, a.note ?? ''); return ok(`${t.title}: now ${t.status}`); } catch (e) { return fail(e); } }),
    tool('add_thread', 'Add a new thread to their list. project: one of their project names, or "general" for personal and other.',
      { project: z.string(), title: z.string(), left: z.string(), status: z.enum(['open', 'later']).optional() },
      async a => { try { const t = addThread(a.project, a.title, a.left, a.status ?? 'open'); return ok(`Added to ${t.project}: ${t.title} (${t.id})`); } catch (e) { return fail(e); } }),
    tool('start_build', 'Start a DevOS build of a thread now, in its project, with their instruction.',
      { id: z.string(), instructions: z.string().optional() },
      async a => { try { const r = buildThread(a.id, a.instructions ?? ''); built(r.task.id); return ok(`Build started: task ${r.task.id} in ${r.task.project}`); } catch (e) { return fail(e); } }),
  ] });
}

export function startThreads() {
  setTimeout(() => void scan().then(() => fillAsks(8)).catch(e => console.error(`[threads] ${(e as Error).message}`)), 60_000).unref();
  setInterval(() => void scan().then(() => fillAsks()).then(() => briefIfDue()).catch(e => console.error(`[threads] ${(e as Error).message}`)), 10 * 60_000).unref();
}
