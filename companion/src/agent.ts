// Runs agent tasks: one git worktree and branch per task (ADR 0005), one Agent SDK session driving the installed
// `claude` (ADRs 0001, 0003), and every permission request parked in the approval queue until the phone answers (ADR 0002).
// Network give-ups pause a task and it resumes by itself when the API is reachable again (ADR 0009); the Mac is kept
// awake while tasks work (ADR 0007).
import { query, type PermissionResult, type Query, type SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import { execFileSync, execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readdirSync, statSync, mkdirSync, readFileSync, copyFileSync, chmodSync, rmSync, appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { CLAUDE_BIN, PROJECTS_DIR, WORKTREES_DIR, STUCK_MS, agentEnv } from './config.ts';
import { claudeChoice, checkPick, movePick, setOwnPick, learnModel, modelLabel, AUTO, type Effort } from './claude.ts';
import { buildPick, deployPick, quickPick, LIGHT_RULE } from './auto.ts';
import { replyRule } from './reply.ts';
import { FILES_DIR } from './files.ts';
import { db, now, getTask, pendingApprovals, updateTask, alsoOf, copiesOf, type Task } from './db.ts';
import { emit, subscribe } from './events.ts';
import { beingRemoved, bringIn, changes, checkpoint, currentBranch, FINISHED, snapshot, takeBack, type Point, type startPoint } from './review.ts';
import { canReachApi, looksOffline } from './net.ts';
import { setBusy, setOnline, asleepMsSince } from './power.ts';
import { guardFor, label, danger, withoutExclusions, remote, OUTWARD } from './memory.ts';
import { onRateLimitEvent, addTaskTokens, sessionTotals, since, totalsOf, usageStatus } from './usage.ts';
import { accountDir, activeAccount, type AccountId } from './accounts.ts';
import { repoDir, isReal, projectFolders, workingProjects, SECRET, PROTECTED, bypassOn, envOn } from './folders.ts';
import { sessionActivity, liveSessions } from './live.ts';
import { queueAsk, dropAsk, describe } from './asks.ts';
import { OPTIONS_RULE, DEPLOY_RULE, beforeOptions, findOptions } from './options.ts';
import { tuneRule } from './tune.ts';
import { needTools, NEED_TOOLS, NEEDS_RULES, deliverHook, openNeeds, undelivered, undeliveredCount, ownRecord } from './needs.ts';
import { overview, recordsRule } from './knowledge.ts';
import { projectKnowledge } from './context.ts';
import { notify } from './push.ts';
import { activeTasks, noRoom, waitingTasks } from './capacity.ts';
import { homedir, tmpdir } from 'node:os';
import { resolve, relative, isAbsolute, dirname } from 'node:path';
import { batchGoing, inBatch, refusedRules } from './db.ts';
import { endGroup, keep, keptNote, lookAt } from './localhost.ts';
import { answerUnwatched, BATCH_RULES, fitMessage, mergeGuard } from './batchrules.ts';

const id = () => randomBytes(4).toString('hex');
// turnOpen: Claude is working on a message (false once its result is in). bg: background commands still running. After
// the result of a one-message run, Claude Code stays up while background commands run and answers no control requests
// (interrupt and stopTask never return): only close() ends it (2026-12-18, task 0719d7b7: a log-follow kept a finished
// build "running" for 30 minutes and Stop did nothing).
type Live = { q: Query; lastEventAt: number; stuck: boolean; stopRequested: boolean; turnOpen: boolean;
  bg: { id: string; description: string; shell: boolean }[]; closeTimer?: NodeJS.Timeout; claude?: ChildProcess; watching?: boolean; ending?: boolean;
  held?: boolean };   // held: stopped for a pause (ADR 0047)
const live = new Map<string, Live>();
const runs = new Map<string, Promise<void>>();   // each task's run, until it has committed what it left
/** Start a run and keep its end, for whoever has to wait for it (stopAndWait). */
function go(...a: Parameters<typeof run>) {
  const id = a[0].id;
  const p: Promise<void> = run(...a).finally(() => { if (runs.get(id) === p) runs.delete(id); });
  runs.set(id, p);
}
const MAX_RESUME_FAILURES = 3;

/** Projects tasks can run for: the git repos directly inside the projects folder, and real project folders the
 *  developer linked with "Tasks can work here" on. */
export function listProjects(): string[] {
  const sandbox = readdirSync(PROJECTS_DIR).filter(n => !n.startsWith('.') && statSync(`${PROJECTS_DIR}/${n}`).isDirectory() && existsSync(`${PROJECTS_DIR}/${n}/.git`));
  return [...new Set([...sandbox, ...workingProjects()])].sort();
}

/** The model and effort picked for a new build: picked with it, or the scope they were picked under before it existed
 *  (its note's or activity's, claude.ts). */
type Picked = string | { model?: unknown; effort?: unknown } | null;
function takePick(tid: string, pick: Picked) { if (typeof pick === 'string') movePick(pick, `build:${tid}`); else if (checkPick(pick)) setOwnPick(`build:${tid}`, pick); }

// ---- Room on the Mac (ADR 0041) ----
// Every start goes through admit(): it runs now when the Mac has room, otherwise it waits its turn as a 'queued' task
// that carries what to start (run_request). The oldest goes first; it survives a restart of the companion.
type From = ReturnType<typeof startPoint>;
/** What a follow-up's 'resumed' event also says (takeback.ts). A pick without a point gets one when it starts. */
type Mark = { pick?: string; point?: Point | null; change?: string };
type RunRequest = { kind: 'new'; from?: From } | { kind: 'folder' } | { kind: 'continue'; session: string; message: string }
  | { kind: 'resume'; message: string; auto: boolean; from: string; mark?: Mark } | { kind: 'fresh'; message: string; from: string };

function admit(taskId: string, req: RunRequest, force = false): Task {
  const why = force ? null : waitingTasks() ? 'other tasks are ahead of it' : noRoom(activeTasks());
  if (!why) return launch(taskId, req);
  // A follow-up on a build marked done brings it back into the lists, also while it waits.
  const task = updateTask(taskId, { status: 'queued', pause: null, run_request: JSON.stringify(req), wait_reason: why, wait_since: now(), ...(req.kind === 'resume' || req.kind === 'fresh' ? { done_at: null } : {}) });
  emit(taskId, 'note', { text: `Waiting for room on the Mac: ${why}. It starts by itself.` });
  emit(taskId, 'task', task); refreshBusy();
  return task;
}

function launch(taskId: string, req: RunRequest): Task {
  const waited = !!getTask(taskId)!.run_request;
  const clear = { run_request: null, wait_reason: null, wait_since: null, pause: null };
  let task: Task;
  if (req.kind === 'new') task = makeCopy(taskId, req.from);
  else if (req.kind === 'resume' || req.kind === 'fresh') {
    if (req.kind === 'resume' && req.from === 'merged') reopenCopy(getTask(taskId)!);
    task = getTask(taskId)!;
    if (task.worktree && task.branch) task = bringBack(task);
    const dir = task.worktree ?? task.folder;
    if (!dir || !existsSync(dir)) throw new Error(task.folder ? `the folder ${task.folder} is gone` : "the task's copy of the project is gone");
  } else task = getTask(taskId)!;
  // What was taken back since the last run is said with the next thing said to it (takeback.ts).
  const taken = task.took_back, mark = req.kind === 'resume' ? req.mark : undefined;
  const marked = mark?.pick !== undefined && mark.point === undefined ? { ...mark, point: checkpoint(task) } : mark;
  const fresh = req.kind === 'fresh' ? [req.message, taken, handover(task)].filter(Boolean).join('\n\n') : '';   // before its 'resumed' below
  task = updateTask(taskId, { status: 'running', ...clear, ...(req.kind === 'resume' || req.kind === 'fresh' ? { took_back: null, done_at: null } : {}) });
  if (waited) emit(taskId, 'note', { text: 'There is room on the Mac now: starting.' });
  if (req.kind === 'resume') emit(taskId, 'resumed', { message: req.message, auto: req.auto, ...marked });
  if (req.kind === 'fresh') emit(taskId, 'resumed', { message: req.message, auto: false, fresh: true });
  emit(taskId, 'task', task);
  const rules = req.kind === 'new' ? JSON.parse(task.allowed_rules ?? '[]') as string[] : [];
  if (rules.length) emit(taskId, 'preapproved', { rules, labels: rules.map(label) });
  if (req.kind === 'new') go(task, task.prompt);
  else if (req.kind === 'folder') go(task, task.prompt, undefined, true);
  else if (req.kind === 'continue') go(task, req.message, req.session, true, true);
  else if (req.kind === 'fresh') go(task, fresh, undefined, true, false, req.message);
  else go(task, taken ? `${taken}\n\n${req.message}` : req.message, task.session_id!, !req.auto);
  return task;
}

const waitingRow = () => db.prepare("select * from tasks where status = 'queued' and run_request is not null order by wait_since, rowid limit 1").get() as Task | undefined;
/** Start the task that has waited longest, if there's room. One per call, so its load shows before the next. */
export function startWaiting(): Task | null {
  const t = waitingRow(); if (!t) return null;
  const why = noRoom(activeTasks());
  if (why) { if (why !== t.wait_reason) emit(t.id, 'task', updateTask(t.id, { wait_reason: why })); return null; }
  const req = JSON.parse(t.run_request!) as RunRequest;
  try { return launch(t.id, req); }
  catch (e) {   // e.g. its folder is gone: say so, and let the next one start
    emit(t.id, 'error', { message: `couldn't start: ${(e as Error).message.slice(0, 300)}` });
    const from = req.kind === 'resume' || req.kind === 'fresh' ? req.from : null;
    const back = updateTask(t.id, { ...(from ? { status: from } : { status: 'failed', result: (e as Error).message.slice(0, 300) }), run_request: null, wait_reason: null, wait_since: null });
    emit(t.id, 'task', from ? { ...back, quiet: true } : back);
    return null;
  }
}

/** Take a waiting task out of the line. A follow-up goes back to how its build was: the build itself is never touched.
 *  False when it wasn't waiting for room (or is a new build: discard() removes that). */
export function cancelWaiting(taskId: string): Task | null {
  const t = getTask(taskId);
  if (!t?.run_request || !['queued', 'paused'].includes(t.status)) return null;
  const req = JSON.parse(t.run_request) as RunRequest;
  if (req.kind === 'new') return null;
  // Not sent, so nothing that was waiting to follow it is sent either.
  const followUp = req.kind === 'resume' || req.kind === 'fresh' ? req : null;
  const back = updateTask(taskId, { status: followUp ? followUp.from : 'discarded', run_request: null, wait_reason: null, wait_since: null, next_message: null, pause: null });
  emit(taskId, 'note', { text: followUp ? `Not sent: ${followUp.message.slice(0, 200)}` : 'Removed before it started.' });
  emit(taskId, 'task', { ...back, quiet: true }); refreshBusy();   // quiet: back to 'done' is not a task that just finished (push.ts)
  return back;
}

/** Look for room every 10 s, and as soon as a task stops working. */
export function startLine() {
  setInterval(() => void startWaiting(), 10_000).unref();
  subscribe(e => { if (e.kind === 'task' && (e.data as Task | null)?.status !== 'running' && waitingTasks()) setTimeout(() => void startWaiting(), 1000).unref(); });
}

/** Start a task now, or queue it for the "before you leave" check (its worktree is made when it starts). */
export function startTask(project: string, prompt: string, queue = false, also: string[] = [], pick: Picked = null): Task {
  for (const p of [project, ...also]) if (!listProjects().includes(p)) throw new Error(`unknown project: ${p}`);
  if (!prompt.trim()) throw new Error('empty prompt');
  if (typeof pick !== 'string') checkPick(pick);
  const tid = id(); const t = now();
  // Two names for one repository are one copy.
  const seen = new Set([repoDir(project)]);
  const more = also.filter(p => { const r = repoDir(p); return !seen.has(r) && !!seen.add(r); });
  db.prepare('insert into tasks (id, project, prompt, status, branch, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?)')
    .run(tid, project, prompt, 'queued', `devos/${tid}`, t, t);
  takePick(tid, pick);
  if (more.length) updateTask(tid, { also: JSON.stringify(more.map(p => ({ project: p, worktree: null, base_branch: null, base_commit: null }))) });
  if (queue) { const task = getTask(tid)!; emit(tid, 'task', task); return task; }
  return startQueued(tid, []);
}

/** Run a queued task in its own copy, with `rules` allowed without asking (ADR 0008), when the Mac has room. `from`: start on top
 *  of finished builds that aren't merged yet (a batch, ADR 0025). `now`: the developer tapped "Start now" on one that was
 *  waiting for room, so it starts regardless. */
export function startQueued(taskId: string, rules: string[], from: From = null, now = false): Task {
  const q = getTask(taskId);
  if (!q || q.status !== 'queued') throw new Error('task is not queued');
  if (q.run_request) return now ? launch(taskId, JSON.parse(q.run_request)) : q;
  updateTask(taskId, { allowed_rules: JSON.stringify(rules) });
  return admit(taskId, { kind: 'new', from });
}

/** The task's copy of each project it works in, from that project's current branch. `from` is for the task's own project;
 *  its other copies start from their branch as it is. */
function makeCopy(taskId: string, from: From = null): Task {
  const q = getTask(taskId)!;
  // Every project's folder and branch looked at before any copy is made; a copy that fails takes the made ones with it.
  const copies = [q.project, ...alsoOf(q).map(c => c.project)].map(project => {
    const repo = repoDir(project);
    if (!repo) throw new Error(`${project} has no folder tasks can work in`);
    const { branch, commit } = currentBranch(repo);
    return { project, repo, worktree: `${WORKTREES_DIR}/${project}-${q.id}`, base: { branch, commit: (project === q.project && from?.commit) || commit } };
  });
  mkdirSync(WORKTREES_DIR, { recursive: true });
  const made: typeof copies = [];
  try {
    for (const c of copies) {
      execFileSync('git', ['-C', c.repo, 'worktree', 'add', '-q', '-b', q.branch!, c.worktree, c.base.commit], { stdio: 'pipe' });
      made.push(c);
      syncEnv(c.project, c.worktree);
    }
  } catch (e) {
    for (const c of made) for (const a of [['worktree', 'remove', '--force', c.worktree], ['branch', '-D', q.branch!]])
      try { execFileSync('git', ['-C', c.repo, ...a], { stdio: 'pipe' }); } catch {}
    throw e;
  }
  const [own, ...others] = copies.map(c => ({ project: c.project, worktree: c.worktree, base_branch: c.base.branch, base_commit: c.base.commit }));
  return updateTask(taskId, { worktree: own.worktree, base_branch: own.base_branch, base_commit: own.base_commit,
    builds_on: JSON.stringify(from?.builds_on ?? []), ...(others.length ? { also: JSON.stringify(others) } : {}) });
}

/** Continue one of the developer's own Claude Code sessions from the phone (asked 2026-12-16): a copy of the
 *  conversation (the SDK's fork, so the terminal's session is left as it was) runs as a task in that session's own
 *  folder, like the terminal would. Edits there are allowed; risky commands ask on the phone; push and deploy are
 *  refused; secrets stay unread. The task has no worktree and no branch: nothing to merge, and no cleanup can reach
 *  the folder. */
/** Why a session of the developer's can't be continued from the phone, or null when it can. Said before anything is
 *  typed (2026-12-18). A folder under Desktop, Documents or Downloads is never touched, not even to check it exists:
 *  macOS would ask on the Mac's screen first, and the companion would wait for that answer (folders.ts). */
export function whyNotContinue(cwd: string | null, folder: string | null = cwd): string | null {
  if (!cwd) return "DevOS couldn't tell which folder this session works in.";
  const home = homedir();
  if (!cwd.startsWith(home + '/')) return `It works in ${folder}, outside your home folder: DevOS only works inside it.`;
  const top = cwd.slice(home.length + 1).split('/')[0];
  if (PROTECTED.test(top)) return `It works in ${folder}, inside ~/${top}. macOS asks on the Mac's screen before any program reads ~/${top}, so DevOS stays out of it. To continue it from the phone, move the project out of ~/${top} (for example to ~/${cwd.split('/').at(-1)}) and open it from there.`;
  if (!existsSync(cwd)) return `The folder ${folder} is gone.`;
  return null;
}

/** Tasks that continued this session of the developer's from the phone, newest first. */
export function continuedFrom(sessionId: string): { id: string; status: string; prompt: string; updated_at: string }[] {
  return db.prepare(`select t.id, t.status, t.prompt, t.updated_at from tasks t where t.id in
      (select task_id from events where kind = 'continued' and json_extract(data, '$.session') = ?) order by t.updated_at desc limit 5`).all(sessionId) as any;
}

/** The developer's folder takes one session at a time: two would edit the same files. The phone knows it by its code and
 *  offers to start the task in its own copy instead (asked 2026-12-28). */
export class FolderBusy extends Error {
  readonly code = 'folder_busy';
  constructor() { super('A session from the phone is already working in this folder. Follow up there, or start this one as a build in its own copy.'); }
}

/** A new Claude Code session in the developer's own checkout, as when they type `claude` in it at the Mac (2026-12-22:
 *  their choice for sessions started from the phone; "Build it" keeps its own copy). */
export function startInFolder(project: string, prompt: string, pick: Picked = null): Task {
  if (!prompt.trim()) throw new Error('empty prompt');
  if (typeof pick !== 'string') checkPick(pick);
  const folder = repoDir(project);
  if (!folder) throw new Error(`${project} has no folder on the Mac`);
  const why = whyNotContinue(folder);
  if (why) throw new Error(why.replace('this session works', 'it is'));
  const open = db.prepare("select id from tasks where folder = ? and status in ('running', 'waiting_approval', 'queued')").get(folder) as { id: string } | undefined;
  if (open) throw new FolderBusy();
  const tid = id(); const t = now();
  db.prepare('insert into tasks (id, project, prompt, status, folder, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?)')
    .run(tid, project, prompt, 'queued', folder, t, t);
  takePick(tid, pick);
  return admit(tid, { kind: 'folder' });
}

export async function continueSession(sessionId: string, message: string): Promise<Task> {
  if (!message.trim()) throw new Error('empty message');
  const a = await sessionActivity(sessionId, 1);
  const why = whyNotContinue(a.cwd, a.folder);
  if (why) throw new Error(why);
  const busy = liveSessions().find(l => l.id === sessionId && (l.status === 'working' || l.status === 'running_tool'));
  if (busy) throw new Error("It's busy at the Mac right now. Wait until it stops, then continue it here.");
  const open = db.prepare("select id from tasks where folder = ? and status in ('running', 'waiting_approval', 'queued')").get(a.cwd) as { id: string } | undefined;
  if (open) throw new Error('A session continued from the phone is already working in this folder. Follow up there instead.');
  const tid = id(); const t = now();
  db.prepare('insert into tasks (id, project, prompt, status, folder, session_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(tid, a.project ?? 'general', `${a.title ? `${a.title}: ` : ''}${message}`, 'queued', a.cwd, sessionId, t, t);
  emit(tid, 'continued', { session: sessionId, folder: a.folder, title: a.title });
  return admit(tid, { kind: 'continue', session: sessionId, message });
}

const RESUMABLE = ['paused_offline', 'paused', 'needs_you', 'interrupted', 'failed', 'done', 'waiting_you', 'merged'];

/** Continue a task's own session in its worktree: "continue" after a pause, or a follow-up from the phone. */
export function resume(taskId: string, message = 'continue', auto = false, mark?: Mark): Task {
  const t = getTask(taskId);
  if (!t) throw new Error('unknown task');
  // Continue on one that was to pause after this step: it just goes on. One paused before it could start: now it starts.
  if (t.pause && message === 'continue' && ['running', 'waiting_approval'].includes(t.status)) return keepGoing(t);
  if (t.status === 'paused' && t.run_request) return startPaused(t, message);
  if (!RESUMABLE.includes(t.status)) throw new Error(`task is ${t.status}`);
  if (!t.session_id) throw new Error('task has no session to resume');
  if (t.status === 'merged') {
    if (auto) throw new Error('a merged task only continues when you ask');
    if (!message.trim() || message.trim() === 'continue') throw new Error("Say what's still wrong or what to do next.");
  } else {
    const dir = t.worktree ?? t.folder;
    // A copy the cleanup removed comes back when it starts (bringBack); the developer's own folder can't.
    if (!dir || (!existsSync(dir) && !(t.worktree && t.branch))) throw new Error(t.folder ? `the folder ${t.folder} is gone` : "the task's copy of the project is gone");
  }
  if (!message.trim()) throw new Error('empty message');
  return admit(taskId, { kind: 'resume', message, auto, from: t.status, mark });
}

// ---- Pause (ADR 0047, asked 2026-12-31: long-press a session, pause it to save usage, continue it later) ----
// A running build stops once the step it's on is over (the PostToolBatch hook in run()), and keeps its conversation and
// its copy. It goes on when tapped, or by itself when the 5-hour session next resets (autorun.ts, resumePaused).

/** When the session in use now resets; with no reading of it, a session's whole length from now, which is past it. */
export function resumesAt(from = Date.now()): string {
  const at = usageStatus().windows.find(w => w?.window === 'five_hour')?.resets_at;
  return at && Date.parse(at) > from ? at : new Date(from + 5 * 3_600_000).toISOString();
}

export function pause(taskId: string): Task {
  const t = getTask(taskId);
  if (!t) throw new Error('unknown task');
  if (t.status === 'paused' || (t.pause && ['running', 'waiting_approval'].includes(t.status))) return t;   // safe to repeat
  if (batchGoing(taskId)) throw new Error("It's part of a batch that's running: stop the batch instead.");
  const mark = JSON.stringify({ at: now(), until: resumesAt() });
  // Nothing is being worked on: it's paused at once. A message waiting for room on the Mac is kept with it.
  if (t.status === 'paused_offline' || (t.status === 'queued' && t.run_request)) {
    const task = updateTask(taskId, { status: 'paused', pause: mark, wait_reason: null, wait_since: null });
    emit(taskId, 'paused', { reason: 'you' }); emit(taskId, 'task', task); refreshBusy();
    return task;
  }
  if (!['running', 'waiting_approval'].includes(t.status)) throw new Error("There's nothing to pause: this build isn't working.");
  const l = live.get(taskId);
  if (l && !l.turnOpen) throw new Error('Claude has finished its part: only commands it left running are up. Stop ends them.');
  let task = updateTask(taskId, { pause: mark });
  emit(taskId, 'pausing', {}); emit(taskId, 'task', task);
  // Waiting for your tap, so no step is under way: its question is taken back and it pauses now.
  const asks = l ? pendingApprovals().filter(a => a.task_id === taskId) : [];
  if (l && asks.length) {
    l.held = true;
    for (const a of asks) dropAsk(a.id, 'The developer paused this build. Ask again when it continues, if you still need to.');
    void l.q.interrupt().catch(() => {});
    l.closeTimer ??= setTimeout(() => { if (live.get(taskId) === l) l.q.close(); }, 5000);
    task = getTask(taskId)!;
  }
  return task;
}

function keepGoing(t: Task): Task {
  if (live.get(t.id)?.held) throw new Error("It's pausing now: continue it in a moment.");
  const task = updateTask(t.id, { pause: null });
  emit(t.id, 'note', { text: 'Not pausing: it goes on.' }); emit(t.id, 'task', task);
  return task;
}

/** Paused while it waited for room, so what it was about to do is still to be done. */
function startPaused(t: Task, message: string): Task {
  const req = JSON.parse(t.run_request!) as RunRequest;
  if (message.trim() && message !== 'continue') {
    if (req.kind === 'new' || req.kind === 'folder') throw new Error("It hasn't started yet: continue it first.");
    req.message = `${req.message}\n\n${message}`;
  }
  return admit(t.id, req);
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max).trimEnd()}…` : s);

/** What a new session needs to know of the build whose copy it works in: what was asked, what was added, and the last
 *  report of the work itself (not of an earlier clash). */
function handover(t: Task): string {
  const added: string[] = []; let report = '', fresh = false;
  for (const e of db.prepare("select kind, data from events where task_id = ? and kind in ('resumed', 'result') order by id").all(t.id) as { kind: string; data: string }[]) {
    const d = JSON.parse(e.data);
    if (e.kind === 'resumed') { if (d.fresh) fresh = true; else if (!d.auto) { fresh = false; if (String(d.message).trim() !== 'continue') added.push(String(d.message)); } }
    else if (!fresh && d.ok && d.text) report = String(d.text);
  }
  return [`(From DevOS: this is a new session. An earlier one did this build's work, in this folder and on this branch; you don't have its conversation. `
    + `Its commits are in \`git log ${t.base_commit ? `${t.base_commit.slice(0, 12)}..HEAD` : ''}\`. What was said, so you keep what the work is for; don't start it again:)`,
    `## What the developer asked for\n${cut(t.prompt, 6000)}`,
    added.length ? `## What they added later\n${added.slice(-5).map(m => `- ${cut(m, 800)}`).join('\n')}` : '',
    report ? `## The earlier session's last report\n${cut(report, 4000)}` : ''].filter(Boolean).join('\n\n');
}

/** Clear a clash with the branch a build came from, or another job about its files that doesn't need its conversation: in
 *  the build's own copy and on its branch, but in a new session (asked 2026-12-30). Resuming the old one first loads all of
 *  it again, 200k tokens on average with its cache long gone: 18 of these at once used up a third of a 5-hour limit in 96
 *  seconds. What is said to the build after this goes on in the new session. */
export function startFresh(taskId: string, message: string): Task {
  const t = getTask(taskId);
  if (!t) throw new Error('unknown task');
  if (!RESUMABLE.includes(t.status) || t.status === 'merged') throw new Error(`task is ${t.status}`);
  if (!t.worktree) throw new Error('this task worked in your folder, not its own copy');
  if (!existsSync(t.worktree) && !t.branch) throw new Error("the task's copy of the project is gone");
  if (!message.trim()) throw new Error('empty message');
  return admit(taskId, { kind: 'fresh', message, from: t.status });
}

/** "Fit it in" (ADR 0025): a finished build that conflicts with its base branch. DevOS brings the branch into the build's copy,
 *  and its own session settles what both changed. Nothing is merged: that is still the developer's tap. */
export function fitToBase(taskId: string): Task {
  ensureCopy(taskId);
  const c = changes(taskId), t = getTask(taskId)!;
  if (!['done', 'failed', 'interrupted'].includes(t.status)) throw new Error(`task is ${t.status}`);
  if (c.merge !== 'conflict') throw new Error(`it has no conflicts with ${c.base}`);
  if (c.projects) throw new Error("a build across several projects can't be fitted in by itself: settle the conflicts on the Mac");
  if (!t.session_id || !t.worktree || !existsSync(t.worktree)) throw new Error('its conversation or its copy of the project is gone');
  const before = bringIn(t, []);
  try { return resume(taskId, fitMessage([], c.base, before.files.length ? before.files : c.conflicts), false); }
  catch (e) { takeBack(t, before); throw e; }
}

/** A merged build's copy was removed with its branch. A follow-up on it ("it's still not fixed", asked 2026-12-23) gets a
 *  new copy at the same path, from the branch it was merged into (so it has the merged work, and anything since), and
 *  the same conversation goes on there: Claude Code keeps a session under its folder's path, which is unchanged. What
 *  it changes now goes to review and merge again, as a diff from the new starting point. */
function reopenCopy(t: Task): Task {
  if (!t.worktree || !t.branch) throw new Error('this task worked in your folder, not its own copy');
  if (beingRemoved(t.id)) throw new Error('its old copy is being cleaned up: try again in a moment');
  const found = copiesOf(t).map(c => {
    const repo = repoDir(c.project);
    if (!repo) throw new Error(`${c.project} has no folder tasks can work in`);
    if (existsSync(c.worktree!)) {   // merged by hand, and not cleaned up yet. Git refuses if it has uncommitted changes.
      try { execFileSync('git', ['-C', repo, 'worktree', 'remove', c.worktree!], { stdio: 'pipe' }); }
      catch { throw new Error(`its old copy ${c.worktree} has changes that aren't committed: commit or move them on the Mac, then try again`); }
    }
    return { ...c, repo };
  });
  const reopened = found.map(c => {
    const git = (...a: string[]) => execFileSync('git', ['-C', c.repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('worktree', 'prune');
    let base = c.base_branch ?? '', commit = '';
    try { commit = base ? git('rev-parse', '--verify', `refs/heads/${base}`) : ''; } catch {}
    if (!commit) ({ branch: base, commit } = currentBranch(c.repo));
    // -B: the branch was deleted at the merge, or (merged by hand) its commits are all in the base already.
    git('worktree', 'add', '-q', '-B', t.branch!, c.worktree!, commit);
    syncEnv(c.project, c.worktree!);
    return { project: c.project, worktree: c.worktree, base_branch: base, base_commit: commit };
  });
  const [own, ...others] = reopened;
  const task = updateTask(t.id, { base_branch: own.base_branch, base_commit: own.base_commit, merged_commit: null, commented_commit: null, commented_at: null, ...(others.length ? { also: JSON.stringify(others) } : {}) });
  emit(t.id, 'reopened', { base: own.base_branch, commit: own.base_commit.slice(0, 12) });
  return task;
}

/** A finished build whose copies were cleaned up (cleanup.ts): each again, from its branch; from the base branch where
 *  there was nothing of its own, so the branch went too. */
function bringBack(t: Task): Task {
  if (beingRemoved(t.id)) throw new Error('its copy is being cleaned up: try again in a moment');
  const gone = copiesOf(t).filter(c => c.worktree && !existsSync(c.worktree)).map(c => {
    const repo = repoDir(c.project);
    if (!repo) throw new Error(`${c.project} has no folder tasks can work in`);
    return { ...c, repo };
  });
  if (!gone.length) return t;
  mkdirSync(WORKTREES_DIR, { recursive: true });
  const rebased = new Map<string, { base_branch: string; base_commit: string }>();
  for (const c of gone) {
    const git = (...a: string[]) => execFileSync('git', ['-C', c.repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('worktree', 'prune');
    let kept = true; try { git('rev-parse', '-q', '--verify', `refs/heads/${t.branch}`); } catch { kept = false; }
    if (kept) git('worktree', 'add', '-q', c.worktree!, t.branch!);
    else {
      let base = c.base_branch ?? '', commit = '';
      try { commit = base ? git('rev-parse', '--verify', `refs/heads/${base}`) : ''; } catch {}
      if (!commit) ({ branch: base, commit } = currentBranch(c.repo));
      git('worktree', 'add', '-q', '-b', t.branch!, c.worktree!, commit);
      rebased.set(c.project, { base_branch: base, base_commit: commit });
    }
    syncEnv(c.project, c.worktree!);
  }
  if (!rebased.size) return t;
  const also = alsoOf(t).map(c => ({ ...c, ...rebased.get(c.project) }));
  return updateTask(t.id, { ...rebased.get(t.project), ...(also.length ? { also: JSON.stringify(also) } : {}) });
}

/** Before a terminal, a preview, a run on the phone or git work in a build's copy: bring it back if it was cleaned up. */
export function ensureCopy(taskId: unknown) {
  const t = getTask(String(taskId ?? ''));
  if (t?.worktree && t.branch && FINISHED.includes(t.status) && copiesOf(t).some(c => c.worktree && !existsSync(c.worktree))) bringBack(t);
}

/** Stop a run: ends Claude's turn and any background commands it left running. Safe to repeat (the phone resends a
 *  Stop that failed offline): a task that isn't running just reports its status. */
export function stop(taskId: string): { state: string } {
  const l = live.get(taskId);
  if (!l) {
    let t = getTask(taskId); if (!t) throw new Error('unknown task');
    // A paused one has no run to end, but it mustn't go on by itself any more (nor one waiting for the internet).
    if (t.status === 'paused' && t.run_request) {
      const back = cancelWaiting(taskId);   // a message not sent; null: the build never began, so it goes
      if (!back) { emit(taskId, 'note', { text: 'Removed before it started.' }); t = updateTask(taskId, { status: 'discarded', run_request: null, pause: null }); emit(taskId, 'task', { ...t, quiet: true }); }
      else t = back;
    } else if (t.status === 'paused' || t.status === 'paused_offline') {
      // A message waiting behind it isn't sent now (that would start it again): it waits under Up next (ADR 0033).
      const up = t.next_message ? { items: [...(t.up_next ? JSON.parse(t.up_next).items : []), { id: id(), text: t.next_message, at: now(), voice: false }], held: 'The build stopped before it finished.' } : null;
      t = updateTask(taskId, { status: 'interrupted', pause: null, result: 'Stopped from the phone', ...(up ? { next_message: null, up_next: JSON.stringify(up) } : {}) });
      emit(taskId, 'stopped', {}); emit(taskId, 'task', t); refreshBusy();
    }
    return { state: t.status };
  }
  if (pauseAsked(taskId)) updateTask(taskId, { pause: null });   // Stop wins over a pause that was waiting for the step
  if (!l.stopRequested) { l.stopRequested = true; emit(taskId, 'stopping', { background: l.bg.length }); }
  for (const a of pendingApprovals()) if (a.task_id === taskId) dropAsk(a.id, 'The task was stopped.');
  if (!l.turnOpen) { l.q.close(); return { state: 'stopping' }; }   // only background commands left: nothing to interrupt
  void l.q.interrupt().catch(() => {});
  // An interrupt that doesn't end the run within seconds (a hung command, a lost control channel) closes it.
  l.closeTimer ??= setTimeout(() => { if (live.get(taskId) === l) l.q.close(); }, 5000);
  return { state: 'stopping' };
}

const pauseAsked = (taskId: string) => !!getTask(taskId)?.pause;

/** Stop a run and wait until it has ended: its copy is then still, with what it left committed. */
export async function stopAndWait(taskId: string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  for (let p; (p = runs.get(taskId)); ) {
    stop(taskId);   // nothing to stop until Claude is up (its copy is still being made ready): asked again
    if (Date.now() > end) throw new Error("It didn't stop in time. Try again in a moment.");
    await Promise.race([p, new Promise(r => setTimeout(r, 200))]);
  }
}

/** The live runs' states, for a phone that has just connected: possibly stuck, stopping, or waiting on background commands. */
export function runStates() {
  const out: Record<string, { stuck: boolean; idle_s: number; stopping: boolean; turn_open: boolean; background: { id: string; description: string }[] }> = {};
  for (const [id, l] of live) out[id] = { stuck: l.stuck, idle_s: Math.round((Date.now() - l.lastEventAt) / 1000), stopping: l.stopRequested, turn_open: l.turnOpen, background: l.bg };
  return out;
}

/** A message from the phone for a run whose turn is over but whose background commands still run: end those so the
 *  message can run now (as at the Mac, where you can type while they run). True if it ended a run. */
export function endIdleRun(taskId: string, why = 'your new message', servers: 'keep' | 'end' = 'keep'): boolean {
  const l = live.get(taskId);
  if (!l || l.turnOpen) return false;
  if (servers === 'end' || !l.bg.length || !l.claude?.pid) { emit(taskId, 'background_stopped', { tasks: l.bg, why }); l.q.close(); return true; }
  if (l.ending) return true;
  l.ending = true;
  void lookAt(l.claude.pid).catch(() => null).then(r => {
    if (live.get(taskId) !== l) return;   // it ended meanwhile
    if (l.turnOpen) { l.ending = false; return; }   // a command's end woke Claude: the message goes when that turn is over
    letGo(taskId, l, r, why);
  });
  return true;
}

/** End a run whose turn is over, but not the localhost servers it left running (localhost.ts). */
function letGo(taskId: string, l: Live, r: Awaited<ReturnType<typeof lookAt>> | null, why: string) {
  const up = r?.commands.filter(c => c.port) ?? [];
  if (!r || !up.length) { emit(taskId, 'background_stopped', { tasks: l.bg, why }); l.q.close(); return; }
  // Which is which: Claude Code lists its commands in the order they were started, as the processes are.
  const named = r.commands.length === l.bg.length ? l.bg : [];
  l.claude!.kill('SIGKILL');   // told to end, it would end them first
  for (const pid of r.others) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  for (const c of r.commands) if (!c.port) endGroup(c.pid);
  const ended = named.filter((_, i) => !r.commands[i].port);
  if (ended.length) emit(taskId, 'background_stopped', { tasks: ended, why });
  for (const c of up) {
    const k = keep(taskId, c, named[r.commands.indexOf(c)]?.description || 'A server');
    emit(taskId, 'note', { text: `localhost:${k.port} stays up (${k.what}). Stop it under Previews; it also ends when this build is merged, discarded or marked done.` });
  }
}

/** Its turn is over and commands still run. Only localhost servers, seen twice in a row: the build is finished, and they stay
 *  up. Anything else (tests it waits for, a log) keeps it working, as before. In a batch nobody is there to look at a page. */
async function watchServers(taskId: string, l: Live) {
  if (l.watching || !l.claude?.pid || batchGoing(taskId)) return;
  l.watching = true;
  const idle = () => live.get(taskId) === l && !l.turnOpen && l.bg.length > 0 && !l.stopRequested && !l.ending;
  for (let was = '', from = Date.now(); idle();) {
    const r = await lookAt(l.claude.pid).catch(() => null);
    const only = r && l.bg.every(b => b.shell) && r.commands.length === l.bg.length && r.commands.every(c => c.port) ? r.commands.map(c => c.pid).join() : '';
    if (!idle()) break;
    if (only && only === was) { l.ending = true; letGo(taskId, l, r, ''); break; }
    was = only;
    await new Promise(done => setTimeout(done, only || Date.now() - from < 30_000 ? 1500 : 15_000).unref());
  }
  l.watching = false;
}

export function keepWaiting(taskId: string) {
  const l = live.get(taskId);
  if (!l) throw new Error('task is not running');
  l.lastEventAt = Date.now(); l.stuck = false;
  emit(taskId, 'stuck_cleared', {});
}

function refreshBusy() {
  const paused = (db.prepare("select count(*) n from tasks where status = 'paused_offline'").get() as any).n;
  setBusy(live.size > 0 || paused > 0 || waitingTasks() > 0);   // one waiting for room must not wait out a sleep
}

const UNATTENDED = `This task was started automatically while the developer is away (DevOS runs queued work before their
usage allowance resets). Rules for this run:
- Do not push, deploy, release or publish anything, and don't run commands on other machines. DevOS refuses those.
- Change files only in this folder; you may read the developer's other projects. Your changes stay on this branch for
  the developer to review and merge.
- Finish the task properly, with tests where the project has them. If you can't finish all of it, stop and say plainly
  at the end what is done, what is not, and why. Never present unfinished work as finished.`;

// As at the Mac (2026-12-22, the developer's decision): a session from the phone may push, deploy and use their servers
// when asked. DevOS asks the phone before each push or deploy; only unattended runs (UNATTENDED) never do them.
const AS_AT_THE_MAC = `- Work as you would at the Mac, with the same tools and access. When the developer asks, you may push, deploy, read
  server logs and run commands on their servers, the way the project's memory and instructions describe (its deploy path,
  its servers). ${DEPLOY_RULE}
  Anything irreversible on production data (deleting or bulk-changing real records, messaging or charging real
  customers, changing production settings) needs their explicit go-ahead in this conversation first: ask with
  AskUserQuestion, which shows them buttons.`;

const FROM_PHONE = `The developer is working with you from their phone, through DevOS, while away from the Mac. You work in
their own checkout of the project, as at the Mac. Rules for this part:
${AS_AT_THE_MAC}
- Use the project's .env, keys and config files as at the Mac; show a secret's value only when the developer asks for it.
- Don't commit, switch branches, stash, reset or discard changes unless the developer asks: leave the work in place for them.`;

const ENV_FILE = /^\.env(\.[\w.-]+)?$/;
// Untracked config a project needs to build and run, anywhere in it (2026-12-18: an Android build failed without
// google-services.json, which only exists in the developer's own checkout): copied with the .env.
const CONFIG_FILE = /^(google-services\.json|GoogleService-Info\.plist|local\.properties|key\.properties)$/;
/** The untracked env and config files of the developer's checkout, as paths relative to it. */
function configFiles(repo: string): string[] {
  let listed: string[] = [];
  try { listed = execFileSync('git', ['-C', repo, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory'], { encoding: 'utf8', maxBuffer: 8 << 20 }).split('\n'); } catch {}
  const root = readdirSync(repo).filter(f => ENV_FILE.test(f));
  const nested = listed.filter(p => p && !p.endsWith('/') && CONFIG_FILE.test(p.split('/').pop()!));
  return [...new Set([...root, ...nested])].filter(f => !/example|sample|template/i.test(f));
}
/** "Builds get your .env": copy the project's .env and untracked config files into the build's copy (never committed:
 *  git's exclude), or take them out again when the switch is off. Run at the start and before every run. */
export function syncEnv(project: string, worktree: string) {
  const repo = repoDir(project); if (!repo || !existsSync(worktree)) return;
  const files = configFiles(repo);
  if (envOn(project)) {
    try {
      const exclude = execFileSync('git', ['-C', worktree, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim();
      const path = exclude.startsWith('/') ? exclude : `${worktree}/${exclude}`;
      mkdirSync(dirname(path), { recursive: true });
      const had = existsSync(path) ? readFileSync(path, 'utf8') : '';
      const want = ['.env*', ...files.filter(f => !ENV_FILE.test(f)).map(f => `/${f}`)].filter(l => !had.split('\n').includes(l));
      if (want.length) appendFileSync(path, `\n# DevOS: the project's .env and config, copied in for builds; never committed\n${want.join('\n')}\n`);
    } catch {}
    for (const f of files) {
      if (!existsSync(`${repo}/${f}`)) continue;
      mkdirSync(dirname(`${worktree}/${f}`), { recursive: true });
      copyFileSync(`${repo}/${f}`, `${worktree}/${f}`); chmodSync(`${worktree}/${f}`, 0o600);
    }
  } else {
    for (const f of files) if (existsSync(`${worktree}/${f}`)) try { rmSync(`${worktree}/${f}`); } catch {}
  }
}

/** What Claude has in the developer's own checkout that a fresh worktree lacks (2026-12-19, scripts/context-parity-test.ts):
 *  CLAUDE.local.md, gitignored by design. Copied in, and kept out of commits. Claude Code's memory and the checkout's
 *  .claude/settings.local.json need nothing: it finds them through the repository from a worktree too (tested). */
export function syncClaudeContext(repo: string, worktree: string) {
  const others = (extra: string[]) => { try { return execFileSync('git', ['-C', repo, 'ls-files', '--others', ...extra, '--exclude-standard', '--directory'], { encoding: 'utf8', maxBuffer: 8 << 20 }).split('\n'); } catch { return []; } };
  const files = [...new Set([...others(['--ignored']), ...others([])])].filter(f => f && (f === 'CLAUDE.local.md' || f.endsWith('/CLAUDE.local.md')));
  for (const f of files) {
    try {
      mkdirSync(dirname(`${worktree}/${f}`), { recursive: true });
      copyFileSync(`${repo}/${f}`, `${worktree}/${f}`);
      let ignored = true; try { execFileSync('git', ['-C', worktree, 'check-ignore', '-q', f], { stdio: 'ignore' }); } catch { ignored = false; }
      if (!ignored) {
        const exclude = execFileSync('git', ['-C', worktree, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim();
        const path = exclude.startsWith('/') ? exclude : `${worktree}/${exclude}`;
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, `\n# DevOS: your CLAUDE.local.md, copied into builds; never committed\n/${f}\n`);
      }
    } catch {}
  }
}

/** The checkout's dependencies, in the build's copy as on the Mac (2026-12-19): node_modules folders (the top one and a
 *  monorepo's), as an APFS clone: instant, no extra space, the exact versions the developer runs. Only ones git ignores
 *  (else they'd land in the task's commit). Builds used to reinstall them first. */
const pexec = promisify(execFile);
export async function cloneDeps(repo: string, worktree: string): Promise<string[]> {
  let dirs: string[] = [];
  try {
    dirs = (await pexec('git', ['-C', repo, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory'], { maxBuffer: 16 << 20 })).stdout
      .split('\n').filter(d => /(^|\/)node_modules\/$/.test(d) && !/node_modules\/.+node_modules/.test(d)).map(d => d.replace(/\/$/, ''));
  } catch {}
  const done: string[] = [];
  for (const d of dirs) {
    const to = `${worktree}/${d}`;
    if (existsSync(to) || !existsSync(`${repo}/${d}`) || !existsSync(dirname(to))) continue;
    try { await pexec('cp', ['-cR', `${repo}/${d}`, to], { timeout: 300_000 }); done.push(d); } catch { rmSync(to, { recursive: true, force: true }); }
  }
  return done;
}

/** With the project's .env and config given to builds, a command may use those files (copy them, build with them, run
 *  code that loads them); only one that would show their contents still asks: a viewer (cat, grep, head…) given the
 *  file itself, or printing the environment. Each simple command is judged on its own (2026-12-19: 9 of the last 12
 *  asks from the guard were false alarms: a script written through a heredoc that loads .env, code saying
 *  process.env.X, or `| head` trimming a script's output, with "cat" or ".env" elsewhere in the command). */
const VIEWERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'awk', 'sed', 'strings', 'xxd', 'od',
  'hexdump', 'base64', 'jq', 'bat', 'nl', 'cut', 'sort', 'uniq', 'diff', 'cmp', 'vi', 'vim', 'nano', 'code', 'open', 'pbcopy', 'curl',
  'wget', 'scp', 'nc', 'tee', 'dd', 'column', 'fold', 'tr', 'rev', 'tac', 'look', 'view', 'emacs', 'mail']);
/** The command without its heredoc bodies: text written to a file or fed to a program, not files it opens. */
function withoutHeredocs(cmd: string): string {
  const out: string[] = []; let end: string | null = null;
  for (const l of cmd.split('\n')) {
    if (end !== null) { if (l.trim() === end) end = null; continue; }
    out.push(l);
    const m = l.match(/(?<!<)<<-?\s*(['"]?)([A-Za-z_]\w*)\1/); if (m) end = m[2];
  }
  return out.join('\n');
}
export function showsSecret(command: string): boolean {
  const cmd = withoutExclusions(withoutHeredocs(command));
  if (/\becho\s+["']?\$|\bprintenv\b|\bexport\s+-p\b|(^|[;&|]\s*)(env|set)\s*($|[;&|])/m.test(cmd)) return true;
  for (const seg of cmd.split(/\|\||&&|[|;\n]/)) {
    const files = seg.split(/[\s<>|;&()=,{}`]+/).map(t => t.replace(/^['"@]+|['"]+$/g, ''))
      .filter(t => SECRET.test(t) && !/\b(process|import\.meta)\.env\b|\benviron\b/.test(t));
    if (!files.length) continue;
    const words = seg.trim().split(/\s+/).filter(w => !/^\w+=/.test(w));   // VAR=value before the program
    while (words[0] && /^(sudo|command|exec|nohup|time|xargs|nice)$/.test(words[0])) words.shift();
    if (VIEWERS.has((words[0] ?? '').replace(/^['"(]+/, '').split('/').pop()!)) return true;
  }
  return false;
}

export const REAL = `This is the developer's real project. You work in your own git worktree on the branch shown by git; the
developer reviews and merges it from their phone. Rules:
${AS_AT_THE_MAC} Deploy what has been reviewed and merged, not this unmerged branch, unless the developer says so.
- Use .env files, keys and config as at the Mac; show a secret's value only when the developer asks for it. Untracked
  files such as .env are not in this copy: the developer's own checkout has them. If dependencies are missing, install them.
- Look anywhere on this Mac that helps, as the developer's own sessions do: their other projects (their folders
  are listed below), such as the backend this frontend calls. Never say you can't see another project: open it.
  Your changes go in this folder, where they're reviewed and merged. Change another project, or the developer's own
  checkout of this one, only when they ask for it, and say in your summary what you changed there. Don't search the whole
  home folder: in ~/Desktop, ~/Documents and ~/Downloads macOS may ask on the Mac's screen first, and the command waits.
- Commit nothing yourself unless asked: DevOS commits your changes on this branch when you finish.`;

/** The same rules when the developer gave builds their .env ("Builds get your .env"). */
export const REAL_WITH_ENV = REAL.replace(/- Use \.env files, keys and config[\s\S]*?If dependencies are missing, install them\./,
`- A copy of the project's .env and its untracked config (google-services.json, GoogleService-Info.plist,
  local.properties…) is in this folder, as in the developer's own checkout: build, run the app, scripts and tests
  normally. Use those files and any keys as at the Mac; show a secret's value only when the developer asks for it.
- Test the way the developer does on the Mac: run the tests, start the app or API, and use the test accounts,
  credentials and approach your memory and the project's instructions (CLAUDE.md, CLAUDE.local.md) describe. Creating
  test data with those accounts is fine. It is the developer's real data, so anything irreversible (deleting or
  bulk-changing real records, messaging, calling or charging real customers, changing production settings) needs their
  explicit go-ahead in this conversation first, as it would at the Mac.
- If dependencies are missing, install them.`);

/** With "Don't ask" off, opening or changing a secret file asks on the phone first. With it on, nothing here: Claude opens
 *  them as at the Mac (2026-12-23, the developer: "give it all access the mac claude have", ADR 0018). */
export const secretGuard = async (input: any) => {
  const i = input?.tool_input ?? {};
  const paths = [i.file_path, i.notebook_path, i.path, i.pattern, i.glob].filter(Boolean).map(String);
  if (!paths.some(p => SECRET.test(p))) return {};
  return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'ask' as const,
    permissionDecisionReason: 'DevOS guard: this opens a secrets file (.env, keys), so it asks you.' } };
};

/** What a build that spans several projects is told: where each copy is, and what each project's instructions say. */
export function severalProjects(task: Task, others: { project: string; worktree: string }[]): string {
  return [`This task spans ${others.length + 1} projects, each in its own copy on the branch ${task.branch}:
- ${task.project}: ${task.worktree} (your current folder)
${others.map(o => `- ${o.project}: ${o.worktree}`).join('\n')}
Make each project's changes in its own copy above, never in the developer's checkout of it. Where these rules say "this
folder", they mean all of these copies. Read a project's CLAUDE.md before changing it, and run its own tests. DevOS commits
each copy, and the developer reviews and merges them together. A value asked for with request_from_developer (kind "env")
is saved for ${task.project} only: for another project, ask with kind "do".`,
    ...others.map(o => { const k = projectKnowledge(o.project, 6_000).text; return k ? `What ${o.project}'s own instructions and memory say:\n${k}` : ''; })].filter(Boolean).join('\n\n');
}

/** Auto's pick for this run. A build that only resumes by itself keeps the model it had. */
async function autoPick(taskId: string, prompt: string, resumed: boolean, byDeveloper: boolean): Promise<{ model: string; effort: Effort | null; why: string | null; simple?: boolean; kept?: boolean }> {
  const before = getTask(taskId)!;
  if (resumed && !byDeveloper && before.run_model) return { model: before.run_model, effort: (before.run_effort as Effort | null) ?? null, why: before.run_why ?? null, kept: true };
  const last = db.prepare("select data from events where task_id = ? and kind = 'result' order by id desc limit 1").get(taskId) as { data: string } | undefined;
  const lastOk = last ? JSON.parse(last.data)?.ok : null;
  return deployPick(prompt) ?? (resumed && lastOk === false ? null : quickPick(prompt)) ?? buildPick({ prompt, project: before.project,
    previous: resumed && before.run_model ? { model: modelLabel(before.run_model), effort: before.run_effort ?? null, status: lastOk === true ? 'finished' : lastOk === false ? 'without finishing' : 'stopped' } : undefined });
}

async function run(task: Task, prompt: string, resumeId?: string, byDeveloper = false, fork = false, job = prompt) {   // job: what Auto picks the model from
  let progressed = false, resultShown = false, limited: { resets_at: string | null; window: string | null } | null = null;
  let outcome: { status: string; result: string; cost: number | null } | null = null;
  const unattended = !!getTask(task.id)!.auto_started_at && !byDeveloper;   // a follow-up from the developer is attended
  const going = batchGoing(task.id), batched = unattended && inBatch(task.id);   // in a batch: nothing it asks may wait (batchrules.ts, ADR 0023)
  const dir = task.worktree ?? task.folder!;   // a task's own copy, or the folder of a session continued from the phone
  const others = alsoOf(task).filter((c): c is typeof c & { worktree: string } => !!c.worktree && existsSync(c.worktree));
  const real = !task.folder && [task.project, ...others.map(o => o.project)].some(isReal);
  // Auto reads the job while the build's copy is being prepared (3 to 18 s for a project with many dependencies), not after.
  let choice = claudeChoice('agent', `build:${task.id}`), simple = choice.model !== AUTO && !!quickPick(prompt);
  const picking = choice.model === AUTO ? autoPick(task.id, job, !!resumeId, byDeveloper) : null;
  for (const { project, worktree } of task.worktree ? [{ project: task.project, worktree: task.worktree }, ...others] : []) {
    syncEnv(project, worktree);
    const repo = repoDir(project);
    if (repo) {
      syncClaudeContext(repo, worktree);
      if (!resumeId) {
        if (existsSync(`${repo}/node_modules`) && !existsSync(`${worktree}/node_modules`))
          emit(task.id, 'note', { text: 'Copying the dependencies from your checkout (a clone: no download, no extra space)…' });
        const cloned = await cloneDeps(repo, worktree);
        if (cloned.length) emit(task.id, 'note', { text: `Dependencies from your checkout: ${cloned.join(', ')} (cloned, no reinstall)` });
      }
    }
  }
  // A build's copy gets the .env when the developer chose so; a session in their own checkout uses the one that's there.
  const withEnv = (task.worktree ? real : !!task.folder) && envOn(task.project);
  // A build that ran without the .env and has it now: say so in this turn, or it trusts its earlier "there's no .env"
  // (2026-12-18: it did, and kept saying database access was blocked). And the reverse when it's been taken away.
  const hadEnv = (db.prepare('select env_noted from tasks where id = ?').get(task.id) as { env_noted: number | null } | undefined)?.env_noted ?? null;
  if (task.worktree && resumeId && withEnv && hadEnv !== 1) prompt = `(Note from DevOS: the project's .env and untracked config files (google-services.json, local.properties and the like) are now in your folder, copied in by the developer's choice, so builds, the app, scripts and tests work and connect as on the developer's machine. Forget earlier conclusions that these files are missing or that you can't reach the database. Use them freely, but don't print their contents. Test as on the Mac, with the test accounts your memory and the project's instructions name; ask before anything irreversible to real data.)\n\n${prompt}`;
  if (task.worktree && resumeId && !withEnv && hadEnv === 1) prompt = `(Note from DevOS: the project's .env is no longer in your folder: the code can't reach the database now.)\n\n${prompt}`;
  db.prepare('update tasks set env_noted = ? where id = ?').run(withEnv ? 1 : 0, task.id);
  const recorded = overview(task.project, ownRecord(task.id));
  const append = [batched ? BATCH_RULES : unattended ? UNATTENDED : '', real ? (withEnv ? REAL_WITH_ENV : REAL) : '', task.folder ? FROM_PHONE : '', others.length ? severalProjects(task, others) : '', replyRule(task.project), NEEDS_RULES, OPTIONS_RULE, unattended ? '' : tuneRule(null), recordsRule(true),
    recorded ? `What DevOS has recorded in "${task.project}", and where each stands (as this run began):\n${recorded}` : '',
    real || task.folder ? `The developer's projects on this Mac:\n${projectFolders()}` : ''].filter(Boolean).join('\n\n');
  // The same Claude Code as at the Mac (2026-12-18): its system prompt, the developer's settings and CLAUDE.md files
  // (user, project, local: permission rules, hooks, auto-mode rules), and the model and effort the Mac uses unless the
  // phone picked others, for this build or for all of them. "Don't ask" is Claude Code's auto mode, as at the Mac: its
  // classifier approves or refuses each action and asks the phone only when it can't decide. DevOS's own hooks still run
  // first and win: pushing, deploying and publishing ask the phone (and are refused in unattended runs). Everything else
  // is as at the Mac, secrets included.
  let why: string | null = null; const strict = unattended || going; const dontAskOn = [task.project, ...others.map(o => o.project)].every(bypassOn);
  if (choice.model === AUTO) {
    const p = await picking!;
    const yours = choice.effort;   // an effort picked for this build stays: Auto picks only the model
    choice = { ...choice, model: p.model, effort: yours ?? p.effort }; simple = !!p.simple; why = p.why;
    if (!p.kept) {
      emit(task.id, 'note', { text: `Auto picked ${modelLabel(p.model)}${choice.effort ? ` · ${choice.effort}${yours ? ' (your effort)' : ''}` : ''}: ${p.why}${simple ? ' (a simple request: quick checks)' : ''}` });
      emit(task.id, 'task', updateTask(task.id, { run_model: p.model, run_effort: choice.effort, run_why: why }));   // on the build's button right away
    }
  }
  // The account picked now, for the whole run. A session last used on the other account goes on in a copy: the API can
  // refuse to continue one begun under another sign-in (2026-12-18, `stored_login_refused`).
  const account = activeAccount();
  const last = (db.prepare('select account from tasks where id = ?').get(task.id) as { account: AccountId | null } | undefined)?.account ?? 'main';
  if (resumeId && last !== account) { fork = true; emit(task.id, 'note', { text: 'Going on with your other Claude account, in a copy of the conversation.' }); }
  const bashGuard = dontAskOn ? hardGuard(strict) : withEnv ? envGuard(guardFor(strict)) : guardFor(strict);
  // The session's count so far: a resumed one goes on from there, and only what this run adds is its own.
  let counted = resumeId ? await sessionTotals(resumeId).catch(() => null) : null, spent = 0;
  const upNote = resumeId ? keptNote(task.id) : ''; if (upNote) prompt = `${upNote}\n\n${prompt}`;
  let claude: ChildProcess | undefined, said = '';   // its process, to let its servers outlive it, and its last error output (the SDK reads it only from a process it started itself)
  const q = query({ prompt, options: {
    spawnClaudeCodeProcess: o => {
      claude = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, signal: o.signal, stdio: ['pipe', 'pipe', 'pipe'] });
      claude.stderr!.setEncoding('utf8').on('data', d => { said = (said + d).slice(-2000); }).on('error', () => {});
      return claude as SpawnedProcess;
    },
    systemPrompt: { type: 'preset' as const, preset: 'claude_code' as const, ...(append || simple ? { append: simple ? `${append}\n\n${LIGHT_RULE}` : append } : {}) },
    cwd: dir, pathToClaudeCodeExecutable: CLAUDE_BIN, model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}), env: agentEnv(accountDir(account)),
    settingSources: ['user', 'project', 'local'], permissionMode: dontAskOn ? 'auto' : 'default',
    ...(resumeId ? { resume: resumeId } : {}), ...(fork ? { forkSession: true } : {}),
    // This task's pre-approvals, plus edits inside its own worktree (it's on its own branch; nothing merges unreviewed).
    allowedTools: [...JSON.parse(getTask(task.id)!.allowed_rules ?? '[]'), `Edit(/${dir}/**)`, ...others.map(o => `Edit(/${o.worktree}/**)`), ...NEED_TOOLS, `Read(/${FILES_DIR}**)`,   // what the developer attached (files.ts)
      ...(going ? [`Read(/${WORKTREES_DIR}/${task.project}-*/**)`] : [])],   // the batch's other notes in this project, to fit in with (ADR 0025)
    ...(others.length ? { additionalDirectories: others.map(o => o.worktree) } : {}),
    ...(batched ? { disallowedTools: refusedRules(task.id) } : {}),
    // Asking the developer for what only they can do, while it keeps working (needs.ts); their answers reach it at its
    // next step, or before it stops.
    mcpServers: { devos: needTools(task.id) },
    hooks: { PreToolUse: [
      { matcher: 'Bash', hooks: [bashGuard, ...(going ? [mergeGuard] : [])] },
      ...(dontAskOn ? [] : [{ matcher: 'Read|Edit|Write|MultiEdit|NotebookEdit|Grep|Glob', hooks: [secretGuard] }])],
      // Pausing: answers that came in wait for the step after it continues.
      PostToolUse: [{ hooks: [async () => (pauseAsked(task.id) ? {} : deliverHook(task.id, 'PostToolUse')())] }],
      // "Pause": Claude stops here, between one step and the next (ADR 0047). A subagent's steps are part of the step.
      PostToolBatch: [{ hooks: [async (input: any) => {
        if (input?.agent_id || !pauseAsked(task.id)) return {};
        const l = live.get(task.id); if (l) l.held = true;
        return { continue: false, stopReason: 'Paused from the phone' };
      }] }],
      Stop: [{ hooks: [deliverHook(task.id, 'Stop')] }] },
    canUseTool: (tool, input, o) => batched ? Promise.resolve(answerUnwatched(task.id, tool, input, dir)) : tool === 'AskUserQuestion' && unattended
      ? Promise.resolve({ behavior: 'deny' as const, message: "Nobody is watching this automatic run, so questions can't be answered. Make a reasonable choice, say which, and go on." })
      : askPhone(task.id, tool, input, o) } });
  const l: Live = { q, lastEventAt: Date.now(), stuck: false, stopRequested: false, turnOpen: true, bg: [], get claude() { return claude; } };
  live.set(task.id, l); refreshBusy();
  const words = beforeOptions();
  try {
    for await (const m of q) {
      l.lastEventAt = Date.now();
      if (l.stuck) { l.stuck = false; emit(task.id, 'stuck_cleared', {}); }
      if (m.type === 'system' && m.subtype === 'init') {
        learnModel(choice.model, m.model);
        db.prepare('update tasks set account = ? where id = ?').run(account, task.id);   // with its session's id, never before it
        const ran = updateTask(task.id, { session_id: m.session_id, run_model: m.model, run_effort: choice.effort, run_mode: m.permissionMode, run_why: why });
        emit(task.id, 'session', { model: m.model, model_from: choice.model_from, effort: choice.effort, effort_from: choice.effort_from,
          permission_mode: m.permissionMode, claude_code: m.claude_code_version });
        emit(task.id, 'task', ran);
      }
      if (m.type === 'system' && (m as any).subtype === 'background_tasks_changed') {
        l.bg = ((m as any).tasks ?? []).map((t: any) => ({ id: String(t.task_id), description: String(t.description ?? t.task_type ?? ''), shell: (t.task_type ?? 'local_bash') === 'local_bash' }));
        if (!l.turnOpen) { emit(task.id, 'background', { tasks: l.bg }); if (l.bg.length) void watchServers(task.id, l); }
      }
      if ((m as any).type === 'rate_limit_event') {
        const info = (m as any).rate_limit_info; onRateLimitEvent(info, account);
        if (info?.status === 'rejected') limited = { resets_at: info.resetsAt ? new Date(info.resetsAt * 1000).toISOString() : null, window: info.rateLimitType ?? null };
      }
      if (m.type === 'system' && (m as any).subtype === 'api_retry') {
        const r = m as any;   // a status, not an alarm (ADR 0009)
        emit(task.id, 'retry', { attempt: r.attempt, max: r.max_retries, delay_ms: r.retry_delay_ms, status: r.error_status });
      }
      if (m.type === 'assistant') {
        words.see(m); progressed = true; l.turnOpen = true;   // also when a background command's end wakes Claude for another turn
        for (const b of m.message.content as any[]) {
          if (b.type === 'text' && b.text.trim()) emit(task.id, 'text', { text: b.text });
          if (b.type === 'tool_use') emit(task.id, 'tool', { tool: b.name, title: describe(b.name, b.input, dir) });
        }
      }
      if (m.type === 'user' && Array.isArray(m.message.content)) for (const b of m.message.content as any[]) {
        if (b.type !== 'tool_result') continue;
        // After a Stop, Claude Code's rejection text ("The user doesn't want to proceed…") is noise: say what happened.
        emit(task.id, 'tool_result', l.stopRequested && b.is_error ? { is_error: false, preview: 'Command stopped.' } : { is_error: !!b.is_error, preview: preview(b.content).split(`${dir}/`).join('') });
      }
      if (m.type === 'result') {
        const r = m as any, total = totalsOf(r.modelUsage, r.total_cost_usd), own = since(total, counted);
        counted = total; spent += own.usd; addTaskTokens(task.id, own.models);
        // Paused: it stopped between steps, or failed while it was to pause (then it's paused all the same). One that
        // finished before the pause took hold is just finished.
        const paused = !l.stopRequested && pauseAsked(task.id) && (l.held || r.is_error);
        const text = l.stopRequested ? 'Stopped from the phone' : paused ? 'Paused' : words.whole(String(r.result ?? r.errors?.join('; ') ?? r.subtype));
        // Read the outcome from is_error and terminal_reason, never from subtype (spike 07, ADR 0009).
        if (['five_hour_line_reached', 'blocking_limit'].includes(r.terminal_reason)) limited ??= { resets_at: null, window: r.terminal_reason === 'five_hour_line_reached' ? 'five_hour' : null };
        if (paused) outcome = { status: 'paused', result: text, cost: spent };
        else if (!r.is_error && r.subtype === 'success') outcome = { status: 'done', result: text, cost: spent };
        else outcome = { status: await failureStatus(l, r.terminal_reason, text), result: text, cost: spent };
        if (!paused) emit(task.id, 'result', { ok: outcome.status === 'done', status: outcome.status, text, turns: r.num_turns, cost_usd_estimate: spent });
        resultShown = true; l.turnOpen = false;
        if (l.bg.length && !l.stopRequested) {
          if (paused) endIdleRun(task.id, 'you paused it');
          else { emit(task.id, 'background', { tasks: l.bg }); void watchServers(task.id, l); }   // the run stays up for these
        }
      }
    }
  } catch (e) {
    // After a result (or a Stop) the SDK can still throw about it: that is the same ending, not a new error.
    if (!outcome && !l.stopRequested && !l.held) {
      const text = `${(e as Error).message}${said.trim() ? `. stderr: ${said.trim()}` : ''}`.slice(0, 500);
      outcome = { status: await failureStatus(l, undefined, text), result: text, cost: null };
      emit(task.id, 'error', { message: text });
    }
  } finally {
    if (l.closeTimer) clearTimeout(l.closeTimer);
    live.delete(task.id);
  }
  if (l.stopRequested) emit(task.id, 'stopped', {});
  outcome ??= l.stopRequested ? { status: 'interrupted', result: 'Stopped from the phone', cost: null }
    : l.held ? { status: 'paused', result: 'Paused', cost: null }
    : { status: 'failed', result: 'the session ended without a result', cost: null };
  if (l.stopRequested && !resultShown) emit(task.id, 'result', { ok: false, status: 'interrupted', text: outcome.result });
  const before = getTask(task.id)!;
  const failures = outcome.status === 'paused_offline' && !progressed ? (before.resume_failures ?? 0) + 1 : 0;
  let status = outcome.status;
  if (status === 'paused_offline' && failures >= MAX_RESUME_FAILURES) status = 'needs_you';
  // Finished its part with requests to the developer still open: it waits, and carries on when they're answered (needs.ts).
  const waitingFor = status === 'done' ? openNeeds(task.id) : [];
  if (waitingFor.length) status = 'waiting_you';
  const cost = outcome.cost === null ? before.cost_usd : (before.cost_usd ?? 0) + outcome.cost;
  if (status === 'paused_offline') emit(task.id, 'paused', { reason: 'offline', since: now() });
  if (status === 'needs_you') emit(task.id, 'paused', { reason: 'resume_failed', failures });
  if (status === 'paused') emit(task.id, 'paused', { reason: 'you' });
  emit(task.id, 'task', updateTask(task.id, { status, result: outcome.result, cost_usd: cost, resume_failures: failures, ...(status === 'paused' ? {} : { pause: null }) }));
  // Its reset time counts only while its account is still the one in use.
  if (limited && status === 'failed') emit(task.id, 'limit_hit', account === activeAccount() ? limited : { ...limited, resets_at: null });   // stopped by the plan's limit, not by the task
  if (waitingFor.length) {
    void notify(`Claude is waiting for you · ${task.project}`, waitingFor.length === 1 ? waitingFor[0].title : `${waitingFor.length} things: ${waitingFor.map(n => n.title).join('; ')}`,
      { task_id: task.id }, `waiting-${task.id}`, true).catch(() => {});
  }
  if (status === 'done' && undeliveredCount(task.id)) {   // answered just as it finished: tell it, and let it finish with that
    setTimeout(() => { try { resume(task.id, `${undelivered(task.id)}\n\nCarry on with that, then finish.`, batched); } catch {} }, 500);
  } else if (status === 'done' || waitingFor.length) void addButtons(task.id, outcome.result, waitingFor.map(n => n.title)).catch(() => {});
  refreshBusy();
  if (!task.folder && ['done', 'failed', 'interrupted', 'waiting_you', 'paused'].includes(status)) {   // never commits in the developer's own checkout
    try { if (snapshot(getTask(task.id)!)) emit(task.id, 'snapshot', { branch: task.branch }); }
    catch (e) { emit(task.id, 'error', { message: `couldn't commit the task's changes: ${(e as Error).message.slice(0, 300)}` }); }
  }
}

/** The build's last words ask a choice and it offered no buttons: DevOS adds them (ADR 0040), unless the build has gone on or
 *  was merged meanwhile. The phone shows the buttons offered since the build last started (choices.dart, buildOptions). */
async function addButtons(taskId: string, text: string, apart: string[] = []) {
  const latest = () => db.prepare("select id, kind from events where task_id = ? and kind in ('options', 'resumed') order by id desc limit 1").get(taskId) as { id: number; kind: string } | undefined;
  const before = latest(); if (before?.kind === 'options') return;
  const options = await findOptions(text, apart);
  if (options.length && latest()?.id === before?.id && ['done', 'waiting_you'].includes(getTask(taskId)?.status ?? '')) emit(taskId, 'options', { options });
}

/** A failed run is "paused: offline" when it looks like the network, not the task (ADR 0009). */
async function failureStatus(l: Live, terminalReason: string | undefined, text: string): Promise<string> {
  if (l.stopRequested) return 'interrupted';
  if (looksOffline(text)) { setOnline(await canReachApi()); return 'paused_offline'; }
  if (terminalReason === 'api_error') { const ok = await canReachApi(); setOnline(ok); if (!ok) return 'paused_offline'; }
  return 'failed';
}

/** Every 15 s: while tasks are paused for the network, check the API and resume them one per check. Also flag
 *  tasks with no events for STUCK_MS while the Mac was awake and online (never stopped automatically). */
export function startWatchdog() {
  let checking = false;
  setInterval(async () => {
    if (checking) return; checking = true;
    try {
      const paused = db.prepare("select id from tasks where status = 'paused_offline' order by updated_at").all() as { id: string }[];
      if (paused.length) {
        const ok = await canReachApi(); setOnline(ok);
        if (ok) { try { resume(paused[0].id, 'continue', true); } catch (e) { emit(paused[0].id, 'error', { message: (e as Error).message }); } }
      }
      for (const [taskId, l] of live) {
        if (l.stuck || getTask(taskId)?.status !== 'running' || (!l.turnOpen && l.bg.length)) continue;   // waiting on background commands: shown as such
        const idle = Date.now() - l.lastEventAt - asleepMsSince(l.lastEventAt);
        if (idle > STUCK_MS) {
          const ok = await canReachApi(); setOnline(ok);
          if (ok) { l.stuck = true; emit(taskId, 'stuck', { idle_s: Math.round(idle / 1000) }); }
        }
      }
    } finally { checking = false; }
  }, 15_000).unref();
}

/** Park the request in the approval queue and wait, as long as it takes, for the phone (spike 02: waits of 10+ min work). */
const SECRET_WHY = 'touches a secrets file (.env, keys)';
/** The guard, except that using (not showing) the project's .env and config passes when builds have been given them. */
const envGuard = (guard: (input: any) => Promise<any>) => async (input: any) => {
  const cmd = String(input?.tool_input?.command ?? '');
  if (input?.tool_name === 'Bash' && danger(cmd) === SECRET_WHY && !showsSecret(cmd)) return {};
  return guard(input);
};

/** The Bash guard when "Don't ask" is on: auto mode decides like at the Mac, secrets included. DevOS only asks before a
 *  push, deploy or publish, and refuses them (and commands on other machines) when nobody is watching (`strict`). */
export const hardGuard = (strict: boolean) => async (input: any) => {
  const cmd = String(input?.tool_input?.command ?? ''); const why = danger(cmd);
  if (!why) return {};
  return OUTWARD.has(why) || (strict && remote(cmd)) ? guardFor(strict)(input) : {};
};

/** Claude's requests and questions (AskUserQuestion) wait on the phone (asks.ts); the answer goes back as the tool's
 *  input, as at the Mac's terminal (2026-12-22: questions used to be refused with "make a reasonable choice"). */
function askPhone(taskId: string, tool: string, input: Record<string, unknown>,
  { signal, suggestions, decisionReason }: { signal: AbortSignal; suggestions?: unknown; decisionReason?: string }): Promise<PermissionResult> {
  const t = getTask(taskId);
  const { answered } = queueAsk({ task_id: taskId }, tool, input, t?.worktree ?? t?.folder, { signal, suggestions,
    reason: decisionReason?.startsWith('DevOS guard') ? decisionReason : null,   // the guard's reason is for the card
    before: () => {
      emit(taskId, 'task', updateTask(taskId, { status: 'running' }));
      const l = live.get(taskId); if (l) l.lastEventAt = Date.now();   // waiting for the user is not being stuck
    } });
  emit(taskId, 'task', updateTask(taskId, { status: 'waiting_approval' }));
  return answered;
}

function preview(content: unknown): string {
  const text = Array.isArray(content) ? content.map((c: any) => c.text ?? '').join('') : String(content ?? '');
  return text.slice(0, 400);
}
