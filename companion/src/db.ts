// Storage: one SQLite file. Tasks (our own session record, ADR 0003), the approval queue (ADR 0002), and every
// event the phone sees, with increasing ids so the phone can catch up from its last id (ADR 0010).
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, readdirSync } from 'node:fs';
import { DATA } from './config.ts';

export const db = new DatabaseSync(`${DATA}devos.sqlite`);
// Notes and threads you moved to another project: what was guessed and where it belongs. The memo sorter sees the latest.
db.exec('create table if not exists project_moves (at text not null, kind text not null, item text not null, title text, from_project text, to_project text not null)');
db.exec(`
  pragma journal_mode = wal;
  create table if not exists tasks (
    id text primary key, project text not null, prompt text not null, status text not null,
    branch text, worktree text, session_id text, result text, cost_usd real,
    created_at text not null, updated_at text not null);
  create table if not exists approvals (
    id text primary key, task_id text not null, tool text not null, input text not null, title text not null,
    status text not null, message text, created_at text not null, answered_at text);
  create table if not exists events (
    id integer primary key autoincrement, task_id text, kind text not null, data text not null, at text not null);
`);
// Columns added after the first release of the table.
const cols = new Set((db.prepare('pragma table_info(tasks)').all() as any[]).map(c => c.name));
for (const c of ['base_branch', 'base_commit', 'merged_commit']) if (!cols.has(c)) db.exec(`alter table tasks add column ${c} text`);
// The build's commit when you last sent it line comments, and when: its changes since then can be shown alone (review.ts).
for (const c of ['commented_commit', 'commented_at']) if (!cols.has(c)) db.exec(`alter table tasks add column ${c} text`);
if (!cols.has('allowed_rules')) db.exec('alter table tasks add column allowed_rules text');
if (!cols.has('auto_run')) db.exec('alter table tasks add column auto_run integer not null default 0');   // in the "run before usage resets" list
if (!cols.has('auto_started_at')) db.exec('alter table tasks add column auto_started_at text');            // started by itself (milestone 7)
if (!cols.has('auto_when')) db.exec("alter table tasks add column auto_when text not null default 'leftover'");  // 'reset': as soon as the session resets
if (!cols.has('auto_added_at')) db.exec('alter table tasks add column auto_added_at text');                 // when it went in the list (the order)

// Conversations with Claude (chat.ts). Each belongs to a note (idea_id); created here so notes can count replies.
db.exec(`
create table if not exists chats (id text primary key, project text, title text not null, created_at text not null, updated_at text not null);
create table if not exists chat_messages (id text primary key, chat_id text not null, role text not null, text text not null,
  status text not null default 'done', error text, cost_usd real, at text not null);
create index if not exists chat_messages_chat on chat_messages (chat_id, at);
`);
if (!(db.prepare('select * from pragma_table_info(?)').all('chat_messages') as { name: string }[]).some(c => c.name === 'looked'))
  db.exec('alter table chat_messages add column looked text');   // code mode: the files an answer read (JSON list)
if (!(db.prepare('select * from pragma_table_info(?)').all('chat_messages') as { name: string }[]).some(c => c.name === 'engine'))
  db.exec('alter table chat_messages add column engine text');   // who wrote a reply: claude or gemini
if (!(db.prepare('select * from pragma_table_info(?)').all('chat_messages') as { name: string }[]).some(c => c.name === 'options'))
  db.exec('alter table chat_messages add column options text');   // buttons under a reply (options.ts; JSON list)

// Picking buttons (ADR 0031). choice_of: your message came from the buttons under that reply. built: what a reply's build
// tool set going (JSON), so picking another button can take it back.
for (const k of ['choice_of', 'built']) if (!(db.prepare('select * from pragma_table_info(?)').all('chat_messages') as { name: string }[]).some(c => c.name === k))
  db.exec(`alter table chat_messages add column ${k} text`);

if (!new Set((db.prepare('pragma table_info(chats)').all() as { name: string }[]).map(c => c.name)).has('idea_id')) db.exec('alter table chats add column idea_id text');
// A conversation about an activity from another system (the ingestor): adding detail, or disagreeing with its assessment.
if (!new Set((db.prepare('pragma table_info(chats)').all() as { name: string }[]).map(c => c.name)).has('activity_id')) db.exec('alter table chats add column activity_id text');
// The one ongoing conversation that manages a project (manager.ts).
if (!new Set((db.prepare('pragma table_info(chats)').all() as { name: string }[]).map(c => c.name)).has('manager')) db.exec('alter table chats add column manager integer');
const acols = new Set((db.prepare('pragma table_info(approvals)').all() as any[]).map(c => c.name));
// chat_id: a chat asks, not a task (task_id is then ''). note_id: asked about a note before its batch starts (batch.ts). action: the button of a push or deploy ("Deploy").
// point: the build's copy as it was when a question was answered, to go back to if the answer is changed (takeback.ts).
for (const c of ['suggested', 'reason', 'chat_id', 'action', 'note_id', 'point']) if (!acols.has(c)) db.exec(`alter table approvals add column ${c} text`);
if (!cols.has('folder')) db.exec('alter table tasks add column folder text');   // a Claude Code session continued from the phone: its own folder (never a worktree)
if (!cols.has('moved_to')) db.exec('alter table tasks add column moved_to text');   // started in the wrong project, then moved: the project it went to (movetask.ts)
if (!cols.has('took_back')) db.exec('alter table tasks add column took_back text');   // told with its next message: the last pick's work was taken back (takeback.ts)
if (!cols.has('resume_failures')) db.exec('alter table tasks add column resume_failures integer not null default 0');
// The developer paused it (ADR 0047): {at, until}; `until` is when it goes on by itself (the session's next reset). On a
// running build: it pauses once the step it's on is over.
if (!cols.has('pause')) db.exec('alter table tasks add column pause text');
for (const f of readdirSync(DATA)) if (f.startsWith('devos.sqlite')) chmodSync(`${DATA}${f}`, 0o600);

if (!new Set((db.prepare('pragma table_info(tasks)').all() as { name: string }[]).map(c => c.name)).has('env_noted')) db.exec('alter table tasks add column env_noted integer');   // the build has been told whether it has the .env
{ const c = new Set((db.prepare('pragma table_info(tasks)').all() as { name: string }[]).map(c => c.name));
  // What the latest run used (asked 2026-12-18: show which Claude a build runs on): model id, effort, permission mode, and
  // run_why: Auto's reason when Auto picked, null when it didn't.
  for (const k of ['run_model', 'run_effort', 'run_mode', 'run_why']) if (!c.has(k)) db.exec(`alter table tasks add column ${k} text`); }
if (!cols.has('done_at')) db.exec('alter table tasks add column done_at text');   // marked done, or put away by the cleanup (cleanup.ts): out of the lists
if (!cols.has('done_by')) db.exec('alter table tasks add column done_by text');   // 'you' or 'cleanup': only 'you' means done
// Waiting for room on the Mac (ADR 0041): status 'queued' plus what to start when there is room, why it waits, and since when.
{ const c = new Set((db.prepare('pragma table_info(tasks)').all() as { name: string }[]).map(c => c.name));
  for (const k of ['run_request', 'wait_reason', 'wait_since', 'next_message', 'up_next'])   // next_message, up_next: session.ts
    if (!c.has(k)) db.exec(`alter table tasks add column ${k} text`); }
// The finished builds this one was started on top of, or that were brought into it: [{id, commit}] (review.ts, ADR 0025).
if (!new Set((db.prepare('pragma table_info(tasks)').all() as { name: string }[]).map(c => c.name)).has('builds_on')) db.exec("alter table tasks add column builds_on text not null default '[]'");
export type Task = { done_at?: string | null; done_by?: string | null; id: string; project: string; prompt: string; status: string; branch: string | null; worktree: string | null;
  session_id: string | null; result: string | null; cost_usd: number | null; created_at: string; updated_at: string;
  base_branch: string | null; base_commit: string | null; merged_commit: string | null; resume_failures: number; allowed_rules: string | null;
  auto_run: number; auto_started_at: string | null; auto_when: 'leftover' | 'reset'; auto_added_at: string | null; folder: string | null; moved_to?: string | null; next_message?: string | null; up_next?: string | null; took_back?: string | null;
  run_model?: string | null; run_effort?: string | null; run_mode?: string | null; run_why?: string | null;
  builds_on?: string; run_request?: string | null; wait_reason?: string | null; wait_since?: string | null; also?: string | null;
  commented_commit?: string | null; commented_at?: string | null; pause?: string | null };
// A build that spans several projects (notes merged across them): its own copy of each other project, on the same branch.
if (!new Set((db.prepare('pragma table_info(tasks)').all() as { name: string }[]).map(c => c.name)).has('also')) db.exec('alter table tasks add column also text');
export type Copy = { project: string; worktree: string | null; base_branch: string | null; base_commit: string | null };
export const alsoOf = (t: { also?: string | null }): Copy[] => t.also ? JSON.parse(t.also) : [];
/** Every copy a task works in, its own project's first. */
export const copiesOf = (t: Task): Copy[] => [{ project: t.project, worktree: t.worktree, base_branch: t.base_branch, base_commit: t.base_commit }, ...alsoOf(t)];
export type Approval = { id: string; task_id: string; tool: string; input: string; title: string; status: string;
  message: string | null; created_at: string; answered_at: string | null; suggested: string | null; reason: string | null;
  chat_id: string | null; action: string | null; note_id: string | null; point?: string | null };
export type Event = { id: number; task_id: string | null; kind: string; data: unknown; at: string };

export const now = () => new Date().toISOString();
export const getTask = (id: string) => db.prepare('select * from tasks where id = ?').get(id) as Task | undefined;
export const listTasks = (limit = 50) => db.prepare('select * from tasks order by created_at desc limit ?').all(Math.min(Math.max(1, limit), 1000)) as Task[];
export const getApproval = (id: string) => db.prepare('select * from approvals where id = ?').get(id) as Approval | undefined;
export const pendingApprovals = () => db.prepare("select * from approvals where status = 'pending' order by created_at").all() as Approval[];

export function updateTask(id: string, fields: Partial<Task>) {
  const keys = Object.keys(fields);
  db.prepare(`update tasks set ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? where id = ?`)
    .run(...keys.map(k => (fields as any)[k]), now(), id);
  return getTask(id)!;
}

/** After a companion restart, nothing is running any more: mark it, so the phone doesn't wait forever. */
export function markInterrupted() {
  db.prepare("update tasks set status = case when pause is null then 'interrupted' else 'paused' end, updated_at = ? where status in ('running', 'waiting_approval')").run(now());
  const held = db.prepare("select distinct chat_id from approvals where status = 'pending' and chat_id is not null").all() as { chat_id: string }[];
  db.prepare("update approvals set status = 'expired', answered_at = ? where status = 'pending'").run(now());
  for (const { chat_id } of held) db.prepare("update chat_messages set status = 'error', error = 'DevOS restarted before you tapped, so nothing ran. Ask for it again.' where chat_id = ? and status = 'writing'").run(chat_id);
  db.prepare("update chat_messages set status = 'error', error = 'DevOS restarted while this was being written. Ask again.' where status = 'writing'").run();
}

// ---- Batches of notes (batch.ts, ADR 0023). Here because tasks, requests and notifications ask about them. ----
// batches.status: draft (being read, or its questions answered), running, done, dropped. A note's `state` is where it stands
// in the batch; once it has a build (task_id), the build's own status says the rest. asks: its questions and permission
// requests (ids in approvals, which has the answers). quiet: nobody watches its build. refused: rules they said no to.
db.exec(`
create table if not exists batches (id text primary key, status text not null, created_at text not null, updated_at text not null,
  told_at text, start_at text, started_at text, ended_at text, limit_until text, stopped integer not null default 0, log text not null default '[]');
create table if not exists batch_notes (batch_id text not null, idea_id text not null, position integer not null, title text not null, project text not null,
  state text not null, why text, understood text, warning text, files text not null default '[]', asks text not null default '[]', cost_usd real, unread text,
  task_id text, quiet integer not null default 0, refused text not null default '[]', carry_on text, restarts integer not null default 0, primary key (batch_id, idea_id));
create index if not exists batch_notes_task on batch_notes (task_id);
`);
// "Shut the Mac down when it ends" (asked 2026-12-29). shutdown: chosen for this batch. shutdown_state, once it has ended: waiting
// (other work goes on), warned (at shutdown_at it shuts down), sent, done, kept_on or failed (why in shutdown_why).
{ const c = new Set((db.prepare('pragma table_info(batches)').all() as { name: string }[]).map(c => c.name));
  if (!c.has('shutdown')) db.exec('alter table batches add column shutdown integer not null default 0');
  for (const k of ['shutdown_state', 'shutdown_at', 'shutdown_why']) if (!c.has(k)) db.exec(`alter table batches add column ${k} text`); }
// Notes of one project fitting together (ADR 0025). fit: null (not looked at yet), ok, fixing (its build is fitting it to the
// others), clash (that didn't work). fit_try: rounds so far. fit_was: how its branch stood before such a round (review.ts, Before).
{ const c = new Set((db.prepare('pragma table_info(batch_notes)').all() as { name: string }[]).map(c => c.name));
  for (const [k, type] of [['fit', 'text'], ['fit_try', 'integer not null default 0'], ['fit_was', 'text'], ['fit_why', 'text']]) if (!c.has(k)) db.exec(`alter table batch_notes add column ${k} ${type}`); }
/** Its batch is still going: no pushing, deploying or merging, whoever asked for this turn. */
export const batchGoing = (taskId: string) => !!db.prepare(`select 1 from batch_notes n join batches b on b.id = n.batch_id
  where n.task_id = ? and b.status = 'running'`).get(taskId);
/** …and nobody watches it: it can't ask anyone, and nobody is told about it one by one. */
export const inBatch = (taskId: string) => !!db.prepare(`select 1 from batch_notes n join batches b on b.id = n.batch_id
  where n.task_id = ? and n.quiet = 1 and b.status = 'running'`).get(taskId);
/** Commands the developer said no to beforehand, for this build. */
export const refusedRules = (taskId: string): string[] =>
  JSON.parse((db.prepare('select refused from batch_notes where task_id = ? order by rowid desc limit 1').get(taskId) as { refused: string } | undefined)?.refused ?? '[]');
