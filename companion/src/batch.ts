// A batch of notes built while the developer sleeps (asked 2026-12-26: "I want an option where [it] asks me for clarification
// beforehand about … each of my notes before I start … and all of them would be finished when I get up"; ADR 0021).
// 1. They pick notes. Each is read against its project's code, read-only, for the questions only they can answer.
// 2. They answer them all in one sitting; the answers are kept here as they come.
// 3. "Start batch": each note becomes an ordinary build on its own branch, a few at a time (noRoom). Nothing in it waits for
//    them (overnight.ts): a build that can't go on without them is set aside as "needs you" and the next one starts.
// 4. When every note has come to rest there is one notification, and the report is the batch's page.
// Never merged, pushed or deployed. A used-up limit, a lost connection and a restart of the companion are waited out.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { randomBytes } from 'node:crypto';
import { CLAUDE_BIN, WORKTREES_DIR, agentEnv } from './config.ts';
import { db, now, getTask, updateTask, type Task } from './db.ts';
import { emit, subscribe } from './events.ts';
import { endIdleRun, resume, runStates, startQueued, stop } from './agent.ts';
import { CONTINUE, hitLimit, setAutoRun, usedUp } from './autorun.ts';
import { codeGuard } from './chat.ts';
import { projectKnowledge } from './context.ts';
import { bypassOn, linkedFolder, projectFolders, repoDir } from './folders.ts';
import { GENERAL, REMINDER, getIdea, hasCode, ideaToTask, notePrompt } from './ideas.ts';
import { danger, label, proposeRules } from './memory.ts';
import { openNeeds } from './needs.ts';
import type { Report } from './overnight.ts';
import { asleepMsSince, isOnline, setBatch } from './power.ts';
import { notify } from './push.ts';
import { currentBranch, discard } from './review.ts';

const env = (name: string, otherwise: number) => Number(process.env[name] ?? otherwise);
const AT_ONCE = 2;                                                  // builds at once, all of DevOS's counted
const READ_AT_ONCE = 2, READ_MS = env('DEVOS_BATCH_READ_MS', 6 * 60_000), MAX_NOTES = 20, MAX_QUESTIONS = 5, MAX_RESTARTS = 3;
const TICK_MS = env('DEVOS_BATCH_TICK_MS', 15_000);
const BACKGROUND_MS = env('DEVOS_BATCH_BACKGROUND_MS', 15 * 60_000);   // a finished build's background commands get this long
const SILENT_MS = env('DEVOS_BATCH_SILENT_MS', 25 * 60_000);           // …and a silent build this long, after it was flagged as stuck
const LONG_WAIT_MS = 6 * 3_600_000;                                 // a session resets within 5 h; a wait beyond this is the weekly limit
const [QUIET_FROM, QUIET_TO] = (process.env.DEVOS_QUIET ?? '22-8').split('-').map(Number);

export type Answer = { picked: string[]; text: string; skipped: boolean };
export type Question = { id: string; kind: 'scope' | 'choice' | 'permission'; header: string; question: string; multi: boolean;
  options: { label: string; description: string }[]; rules: string[]; answer: Answer | null };
type Batch = { id: string; status: 'draft' | 'running' | 'done' | 'dropped'; created_at: string; updated_at: string; told_at: string | null;
  started_at: string | null; ended_at: string | null; limit_until: string | null; stopped: number; log: string };
/** Before the start: waiting (to be read), reading, ready, unread (reading it failed), blocked. After: queued, started,
 *  parked (DevOS stopped it), failed (it couldn't start), not_started. */
type Note = { batch_id: string; idea_id: string; position: number; title: string; project: string; state: string; why: string | null;
  understood: string | null; warning: string | null; questions: string; extra: string | null; cost_usd: number | null; task_id: string | null;
  quiet: number; commands: number; carry_on: 'limit' | 'restart' | null; restarts: number };
type Wait = { kind: 'limit' | 'offline' | 'restart'; from: string; to: string | null; why: string };

const latest = () => db.prepare("select * from batches where status != 'dropped' order by created_at desc, rowid desc limit 1").get() as Batch | undefined;
const withStatus = (s: Batch['status']) => db.prepare('select * from batches where status = ? order by created_at desc, rowid desc limit 1').get(s) as Batch | undefined;
const notesOf = (id: string) => db.prepare('select * from batch_notes where batch_id = ? order by position').all(id) as Note[];
const noteOf = (batch: string, idea: string) => db.prepare('select * from batch_notes where batch_id = ? and idea_id = ?').get(batch, idea) as Note | undefined;
const byTask = (taskId: string) => db.prepare('select * from batch_notes where task_id = ? order by rowid desc limit 1').get(taskId) as Note | undefined;
function setBatchRow(id: string, f: Partial<Batch>) {
  const k = Object.keys(f);
  db.prepare(`update batches set ${k.map(x => `${x} = ?`).join(', ')}, updated_at = ? where id = ?`).run(...k.map(x => (f as any)[x]), now(), id);
}
function setNote(n: Pick<Note, 'batch_id' | 'idea_id'>, f: Partial<Note>) {
  const k = Object.keys(f);
  db.prepare(`update batch_notes set ${k.map(x => `${x} = ?`).join(', ')} where batch_id = ? and idea_id = ?`).run(...k.map(x => (f as any)[x]), n.batch_id, n.idea_id);
}
const questionsOf = (n: Note) => JSON.parse(n.questions) as Question[];

// ---- Room on the Mac ----

/** Why another build can't start now, or null. The one place a batch asks this: when the queue of branch devos/d1deae48 is
 *  merged (its ADR 0020), this becomes `waitingTasks() ? 'other tasks are ahead of it' : noRoom(activeTasks())`. Every build
 *  working in DevOS counts; one whose turn is over and only keeps background commands doesn't. */
export function noRoom(): string | null {
  const runs = runStates();
  const working = (db.prepare("select id from tasks where status = 'running'").all() as { id: string }[]).filter(t => runs[t.id]?.turn_open !== false).length;
  return working >= AT_ONCE ? `${working} builds are already working` : null;
}

// ---- Which notes can go in ----

/** Why this note can't be built, in words that say what to do about it; null when it can. */
function whyNot(i: NonNullable<ReturnType<typeof getIdea>>): string | null {
  if (i.kind === REMINDER) return "It's a reminder, not work on a project.";
  if (i.merged_into) return 'It was merged into a plan: pick the plan instead.';
  if (i.status !== 'idea') return i.status === 'building' ? 'It already has a build.' : i.status === 'dropped' ? 'It was dropped.' : 'It is built already.';
  if (i.project === GENERAL) return 'It belongs to no project yet: move it to one.';
  if (!hasCode(i.project)) return linkedFolder(i.project) ? `Tasks can't work in ${i.project} yet: turn on "Tasks can work here" on its page.`
    : `${i.project} has no code folder on this Mac: link one on its page, or move the note to another project.`;
  try { currentBranch(repoDir(i.project)!); } catch { return `${i.project}'s folder has no branch checked out, or no commit yet: fix that at the Mac first.`; }
  return null;
}

/** Put notes in the batch being prepared (or start one), and read the new ones. */
export function addToBatch(ids: unknown) {
  const list = [...new Set(Array.isArray(ids) ? ids.map(String) : [])];
  if (!list.length) throw new Error('pick at least one note');
  if (withStatus('running')) throw new Error('A batch is running. Stop it, or wait until it has ended, to prepare the next one.');
  let b = withStatus('draft');
  const have = b ? notesOf(b.id) : [];
  const fresh = list.filter(id => !have.some(n => n.idea_id === id)).map(id => { const i = getIdea(id); if (!i) throw new Error('one of these notes was deleted'); return i; });
  if (have.length + fresh.length > MAX_NOTES) throw new Error(`a batch holds at most ${MAX_NOTES} notes`);
  if (!b) {
    const id = randomBytes(4).toString('hex'), t = now();
    db.prepare("insert into batches (id, status, created_at, updated_at) values (?, 'draft', ?, ?)").run(id, t, t);
    b = withStatus('draft')!;
  }
  let at = Math.max(0, ...have.map(n => n.position));
  for (const i of fresh) {
    const why = whyNot(i);
    db.prepare('insert into batch_notes (batch_id, idea_id, position, title, project, state, why) values (?, ?, ?, ?, ?, ?, ?)').run(b.id, i.id, ++at, i.title, i.project, why ? 'blocked' : 'waiting', why);
    if (!why) setBatchRow(b.id, { told_at: null });
  }
  readNext(); publish();
  return batchView();
}

/** The notes being prepared, against what changed since: moved to another project, a folder linked, deleted, started by hand. */
function recheck() {
  const b = withStatus('draft'); if (!b) return;
  for (const n of notesOf(b.id)) {
    const i = getIdea(n.idea_id);
    if (!i) { drop(n); continue; }
    const why = whyNot(i), moved = i.project !== n.project;
    if (i.title !== n.title || moved) setNote(n, { title: i.title, project: i.project });
    if (why) { if (n.state !== 'blocked' || n.why !== why) { readers.get(n.idea_id)?.abort(); setNote(n, { state: 'blocked', why }); } }
    else if (n.state === 'blocked' || moved) readAgain(n);
  }
  readNext(); publish();
}
function drop(n: Note) {
  readers.get(n.idea_id)?.abort();
  db.prepare('delete from batch_notes where batch_id = ? and idea_id = ?').run(n.batch_id, n.idea_id);
}

// ---- Reading a note for its questions ----

const readers = new Map<string, AbortController>();   // by note
function readAgain(n: Note) {
  readers.get(n.idea_id)?.abort();
  setNote(n, { state: 'waiting', why: null, understood: null, warning: null, questions: '[]' });
  setBatchRow(n.batch_id, { told_at: null });
}

function readNext() {
  const b = withStatus('draft');
  if (b) for (const n of notesOf(b.id)) {
    if (readers.size >= (noRoom() ? 1 : READ_AT_ONCE)) break;   // builds already fill the Mac: one at a time beside them
    if (n.state !== 'waiting' || readers.has(n.idea_id)) continue;   // has: an aborted reading of it is still ending
    const ac = new AbortController(); readers.set(n.idea_id, ac);
    setNote(n, { state: 'reading' });
    void read(n, ac).catch(e => ({ state: 'unread', why: (e as Error).message.slice(0, 300) }) as Partial<Note>).then(f => {
      f.questions = JSON.stringify([...JSON.parse(f.questions ?? '[]'), ...standing(n.project)]);
      readers.delete(n.idea_id);
      if (noteOf(n.batch_id, n.idea_id)?.state === 'reading') setNote(n, f);   // else dropped, moved or to be read again meanwhile
      readNext(); tellReady(); publish();
    });
  }
  awake();
}

const READ = `You prepare one of a developer's notes so that an agent can build it overnight, while they sleep. Nobody can be asked anything
during the build, so what only they can decide must be asked now. Read just enough of their project to see what exists and what
the note leaves open (read-only: search, read files, read-only git; never change anything). Then give the questions.

Ask only what matters. A good question changes what gets built:
- "scope": the note could mean clearly different pieces of work;
- "choice": a decision only they can make: what a user will see, which of two real options, which test account or data to use;
- "permission": something the work will very likely need and they should allow first: adding a dependency, changing the database's
  structure, removing or replacing something that exists, a slow or costly run.
Don't ask what the code, the project's instructions or an ordinary default answers, and don't ask them to confirm your plan. No
questions is a good result for a clear note. At most ${MAX_QUESTIONS}, the most important first.
Never ask about pushing, deploying, publishing or running commands on servers: the build never does those. When the note itself
needs one of them, or a step on real data that can't be undone, or a person or a device, say in "warning" which part will be left
for them. Never ask for a password, a key or any other secret.

They answer on a phone, without the code in front of them: each question is short, in plain words, and stands on its own. Give 2 to
4 options when it can be answered by choosing (the one you'd pick first; a label of 1 to 5 words, and what it means in one line), or
none when only their own words will do. Leave out "other" and "you decide": they can always write their own answer or skip.
A "permission" needs no options (they get Allow and Don't). In its "rules", list the exact commands it covers, as Claude Code rules
like "Bash(npm install date-fns)"; none when it isn't about a command.

End your answer with exactly one JSON object between <questions> and </questions>:
{"understood": "one or two plain sentences: what will be built, as you understand the note", "warning": "or empty",
 "questions": [{"kind": "scope|choice|permission", "header": "1 or 2 words", "question": "…?", "multi": false,
  "options": [{"label": "…", "description": "…"}], "rules": []}]}`;

export const ALLOW = 'Allow it', DONT = "Don't";
/** A command they may allow beforehand: one plain command they can read on the card, never something the guard asks about or
 *  refuses, and never an open-ended interpreter ("Bash(node *)"). */
export function allowable(rule: string): boolean {
  const cmd = rule.match(/^Bash\(([^\n]{3,200})\)$/)?.[1]; if (!cmd) return false;
  const open = cmd.endsWith(' *') || cmd.endsWith(':*'), plain = cmd.replace(/(:| )\*$/, '');
  if (/[;&|`$<>*(){}\\]/.test(plain) || danger(plain)) return false;
  const words = plain.split(/\s+/);
  return !open || (words.length >= 2 && !/^(sh|bash|zsh|node|npx|python\d*|ruby|perl|env|xargs|eval|exec|command|git|find|osascript)$/.test(words[0]));
}

/** Asked by DevOS itself, for a project that isn't on "Don't ask": there every command asks (tests, the app), and at night that
 *  means refused, so nothing could be checked (seen with a real build, 2026-12-26). Allowed: this build runs as with "Don't ask". */
const RUN = 'run';
const standing = (project: string): Question[] => bypassOn(project) ? [] : [{ id: RUN, kind: 'permission', header: 'Commands', multi: false, rules: [], answer: null,
  question: 'May it run commands in its own copy without asking (tests, the app, installs)? Without this it can only read and edit files. Pushes and deploys stay refused.',
  options: [{ label: ALLOW, description: '' }, { label: DONT, description: '' }] }];

/** What the reading said, made safe to show and to act on. */
export function parseReading(text: string): { understood: string; warning: string; questions: Question[] } {
  const json = text.match(/<questions>\s*([\s\S]*?)\s*<\/questions>/)?.[1];
  if (!json) throw new Error("the reading came back without its questions");
  const r = JSON.parse(json.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  const s = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
  const questions = ((Array.isArray(r.questions) ? r.questions : []) as any[]).filter(q => s(q?.question, 1)).slice(0, MAX_QUESTIONS).map((q, i): Question => {
    const kind = (['scope', 'choice', 'permission'].includes(q.kind) ? q.kind : 'choice') as Question['kind'];
    const seen = new Set<string>();
    const options = kind === 'permission' ? [{ label: ALLOW, description: '' }, { label: DONT, description: '' }]
      : ((Array.isArray(q.options) ? q.options : []) as any[]).map(o => ({ label: s(o?.label ?? o, 80), description: s(o?.description, 300) }))
        .filter(o => o.label && !seen.has(o.label) && !!seen.add(o.label)).slice(0, 4);
    return { id: `q${i + 1}`, kind, header: s(q.header, 40), question: s(q.question, 600), multi: q.multi === true && kind !== 'permission', options: options.length > 1 ? options : [],
      rules: kind === 'permission' ? ((Array.isArray(q.rules) ? q.rules : []) as unknown[]).map(String).filter(allowable).slice(0, 5) : [], answer: null };
  });
  return { understood: s(r.understood, 600), warning: s(r.warning, 600), questions };
}

async function read(n: Note, ac: AbortController): Promise<Partial<Note>> {
  const root = repoDir(n.project)!;
  const guard = codeGuard(root);   // the assessments' fence: it runs by itself, so it only reads, and no secrets
  const hook = async (input: any) => {
    const r = await guard(String(input.tool_name), (input.tool_input ?? {}) as Record<string, unknown>);
    return r.behavior === 'allow' ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: r.message } };
  };
  const known = projectKnowledge(n.project).text;
  const system = [READ, `Their projects on this Mac:\n${projectFolders()}`, known && `What this project's own instructions and memory say:\n${known}`].filter(Boolean).join('\n\n');
  const timer = setTimeout(() => ac.abort(new Error('timeout')), READ_MS);
  let res: any = null;
  try {
    for await (const m of query({ prompt: `The note, in their project "${n.project}":\n\n${notePrompt(n.idea_id)}\n\nRead the project in this folder and give the questions to settle before it is built overnight.`,
      options: { pathToClaudeCodeExecutable: CLAUDE_BIN, model: process.env.DEVOS_BATCH_MODEL ?? 'sonnet', effort: 'medium', systemPrompt: system, cwd: root,
        tools: ['Read', 'Grep', 'Glob', 'Bash'], canUseTool: guard, hooks: { PreToolUse: [{ hooks: [hook] }] }, permissionMode: 'default',
        maxTurns: 30, settingSources: [], persistSession: false, env: agentEnv(), abortController: ac } as any })) if (m.type === 'result') res = m;
    if (!res || res.is_error || res.subtype !== 'success') throw new Error(String(res?.result ?? res?.errors?.join('; ') ?? 'the reading ended without an answer'));
    const r = parseReading(String(res.result ?? ''));
    return { state: 'ready', why: null, understood: r.understood, warning: r.warning || null, questions: JSON.stringify(r.questions), cost_usd: res.total_cost_usd ?? null };
  } catch (e) {
    if (ac.signal.aborted && (ac.signal.reason as Error)?.message === 'timeout') return { state: 'unread', why: `Reading it took longer than ${Math.ceil(READ_MS / 60_000)} minutes.` };
    throw e;
  } finally { clearTimeout(timer); }
}

const answered = (q: Question) => !!q.answer;
/** Every note is read: say so once, for a phone that was put away meanwhile. */
function tellReady() {
  const b = withStatus('draft'); if (!b || b.told_at) return;
  const ns = notesOf(b.id), read = ns.filter(n => ['ready', 'unread'].includes(n.state));
  if (!read.length || ns.some(n => ['waiting', 'reading'].includes(n.state))) return;
  setBatchRow(b.id, { told_at: now() });
  const open = read.flatMap(questionsOf).filter(q => !answered(q)).length;
  void notify('DevOS', open ? `Your batch: ${open} question${open === 1 ? '' : 's'} to answer before it can start` : `Your batch has no questions: ${read.length === 1 ? 'the note is' : `${read.length} notes are`} ready to start`,
    { screen: 'batch' }, 'batch', true).catch(() => 0);
}

// ---- The developer answers, starts, stops ----

function draftOf(id: unknown): Batch {
  const b = withStatus('draft');
  if (!b || (id !== undefined && b.id !== id)) throw new Error('this batch has already started, or is gone');
  return b;
}

/** Answers to one note's questions, by question id: options picked, their own words, or skipped (null takes an answer back).
 *  `extra`: anything they add to the note or correct. Kept at once. */
export function answerNote(batchId: unknown, ideaId: string, answers: unknown, extra?: unknown) {
  const b = draftOf(batchId); const n = noteOf(b.id, ideaId); if (!n) throw new Error('this note is no longer in the batch');
  const qs = questionsOf(n);
  for (const [qid, a] of Object.entries((answers ?? {}) as Record<string, any>)) {
    const q = qs.find(x => x.id === qid); if (!q) throw new Error('the questions have changed: look again');
    if (a === null) { q.answer = null; continue; }
    const picked = q.options.map(o => o.label).filter(l => Array.isArray(a.picked) && a.picked.includes(l));
    const text = String(a.text ?? '').trim().slice(0, 2000);
    if (!q.multi && picked.length > 1) throw new Error('pick one answer');
    if (a.skipped !== true && !picked.length && !text) throw new Error('pick an answer, write one, or skip the question');
    q.answer = a.skipped === true ? { picked: [], text: '', skipped: true } : { picked, text, skipped: false };
  }
  setNote(n, { questions: JSON.stringify(qs), ...(extra === undefined ? {} : { extra: String(extra ?? '').trim().slice(0, 2000) || null }) });
  publish();
  return batchView();
}

/** Take a note out (before the start: gone from the batch; after: it isn't started), or read it again. */
export function noteAction(batchId: unknown, ideaId: string, action: string) {
  const b = latest(); if (!b || (batchId !== undefined && b.id !== batchId)) throw new Error('this batch is gone');
  const n = noteOf(b.id, ideaId); if (!n) throw new Error('this note is no longer in the batch');
  if (action === 'drop') {
    if (b.status === 'draft') { drop(n); if (!notesOf(b.id).length) setBatchRow(b.id, { status: 'dropped' }); readNext(); tellReady(); }
    else if (n.state === 'queued') { setNote(n, { state: 'not_started', why: 'You took it out of the batch.' }); pump(); }
    else throw new Error('it has started: stop its build instead');
  } else if (action === 'read') { draftOf(b.id); if (n.state === 'blocked') throw new Error(n.why ?? "it can't run"); readAgain(n); readNext(); }
  else throw new Error('unknown action');
  publish();
  return batchView();
}

export function startBatch(batchId: unknown) {
  const b = draftOf(batchId);
  recheck();
  const ns = notesOf(b.id);
  if (ns.some(n => ['waiting', 'reading'].includes(n.state))) throw new Error('DevOS is still reading some of the notes. Start when it has.');
  const go = ns.filter(n => ['ready', 'unread'].includes(n.state));
  if (!go.length) throw new Error('none of these notes can run yet');
  for (const n of ns) setNote(n, go.includes(n) ? { state: 'queued', why: null } : { state: 'not_started' });
  setBatchRow(b.id, { status: 'running', started_at: now() });
  awake(); pump();
  return batchView();
}

/** Before the start: throw the batch away (the notes stay). After: nothing new starts and its builds are stopped; what they did
 *  stays on their branches. */
export function stopBatch(batchId: unknown) {
  const b = latest(); if (!b || (batchId !== undefined && b.id !== batchId)) throw new Error('this batch is gone');
  if (b.status === 'draft') {
    for (const n of notesOf(b.id)) readers.get(n.idea_id)?.abort();
    setBatchRow(b.id, { status: 'dropped' }); awake(); publish();
    return batchView();
  }
  if (b.status !== 'running') throw new Error('this batch has already ended');
  setBatchRow(b.id, { stopped: 1 });
  for (const n of notesOf(b.id)) {
    if (n.state === 'queued') setNote(n, { state: 'not_started', why: 'You stopped the batch.' });
    const t = n.task_id && n.quiet ? getTask(n.task_id) : undefined; if (!t) continue;
    if (n.carry_on) setNote(n, { carry_on: null, why: 'You stopped the batch before it could go on.' });
    if (t.status === 'paused_offline') emit(t.id, 'task', updateTask(t.id, { status: 'interrupted', result: 'Stopped from the phone' }));
    else if (t.status === 'running') stop(t.id);
  }
  pumpSoon(); publish();
  return batchView();
}

// ---- Running it ----

/** What was settled beforehand, for the build: their answers decide; what they left open it decides and says so. */
export function settled(n: Pick<Note, 'questions' | 'understood' | 'warning' | 'extra'>): string {
  const lines = (JSON.parse(n.questions) as Question[]).map((q, i) => {
    const a = q.answer, own = a?.text ? `${a.picked.length ? '. In their words: ' : ''}"${a.text}"` : '';
    const said = a && !a.skipped ? `${a.picked.join(', ')}${own}` : null;
    const outcome = q.kind === 'permission'
      ? said === null ? 'No answer, so it is not allowed: do without it, or leave that part and say so.'
        : `${said}${a!.picked.includes(ALLOW) && q.rules.length ? ` (you may run: ${q.rules.map(r => r.slice(5, -1)).join('; ')})` : ''}`
      : said ?? 'No answer: decide it yourself and list it under assumptions in batch_report.';
    return `${i + 1}. ${q.question}\n   ${said === null ? '' : 'Answer: '}${outcome}`;
  });
  return [`this note runs in a batch while the developer sleeps.${n.understood ? ` What DevOS told them it would build: ${n.understood}` : ''}`,
    lines.length ? `They were asked beforehand, and their answers decide:\n${lines.join('\n')}` : '',
    n.extra ? `They added: "${n.extra}"` : '',
    n.warning ? `To leave for them: ${n.warning}` : ''].filter(Boolean).join('\n\n');
}

function startNote(n: Note) {
  const i = getIdea(n.idea_id), why = i ? whyNot(i) : 'The note was deleted.';
  if (why) { setNote(n, { state: 'not_started', why }); return; }
  let t: Task | null = null;
  try {
    t = ideaToTask(n.idea_id, true, false, 'leftover', settled(n)).task;
    setNote(n, { state: 'started', task_id: t.id, quiet: 1, carry_on: null, why: null, commands: questionsOf(n).some(q => q.id === RUN && q.answer?.picked.includes(ALLOW)) ? 1 : 0 });
    db.prepare('update tasks set auto_started_at = ? where id = ?').run(now(), t.id);
    // Without asking: what their permission memory pre-approves (ADR 0008), and the commands they allowed for this note.
    const known = proposeRules(`${WORKTREES_DIR}/${t.project}-${t.id}`).allow.map(p => p.rule).filter(r => !danger(r));
    const given = questionsOf(n).filter(q => q.answer?.picked.includes(ALLOW)).flatMap(q => q.rules).filter(allowable);
    startQueued(t.id, [...new Set([...known, ...given])]);
  } catch (e) {   // its worktree couldn't be made, say: the others go on
    const msg = `It couldn't start: ${(e as Error).message.slice(0, 300)}`;
    setNote(n, { state: 'failed', why: msg });
    if (t) emit(t.id, 'task', updateTask(t.id, { status: 'failed', result: msg }));
  }
}

/** Go on with a build that the limit or a restart cut off, in its own session. */
function carryOn(n: Note) {
  setNote(n, { carry_on: null, why: null });
  try { resume(n.task_id!, CONTINUE, true); }
  catch (e) { setNote(n, { state: 'parked', why: `It couldn't go on: ${(e as Error).message.slice(0, 300)}` }); }
}

/** What keeps every build from working now: no internet, or the plan's limit. */
function holdNow(b: Batch, ns: Note[]): { kind: 'offline' | 'limit'; why: string; until: string | null } | null {
  if (isOnline() === false || ns.some(n => n.task_id && n.quiet && getTask(n.task_id)?.status === 'paused_offline')) return { kind: 'offline', why: 'The Mac has no internet', until: null };
  const full = usedUp(), told = b.limit_until && Date.parse(b.limit_until) > Date.now() ? b.limit_until : null;
  const until = [full?.resets_at, told].filter((x): x is string => !!x).sort().at(-1);
  if (!until) return null;
  return { kind: 'limit', until, why: Date.parse(until) - Date.now() > LONG_WAIT_MS ? "Your weekly usage is used up" : 'Your session limit is reached' };
}

/** Keep the record of what it waited for, for the report. */
function logWait(b: Batch, hold: { kind: Wait['kind']; why: string } | null) {
  const log = JSON.parse(b.log) as Wait[]; const open = log.at(-1)?.to === null ? log.at(-1)! : null;
  if (open?.kind === hold?.kind) return;
  if (open) open.to = now();
  if (hold) log.push({ kind: hold.kind, from: now(), to: null, why: hold.why });
  setBatchRow(b.id, { log: JSON.stringify(log) });
}

const overSince = new Map<string, number>(), silentSince = new Map<string, number>();
/** A build must not hold its place for nothing: background commands left running after its last word are ended, and one that
 *  has been silent for half an hour (Mac awake and online) is stopped and set aside. */
function freeUp(ns: Note[]) {
  const runs = runStates();
  for (const n of ns) {
    const id = n.task_id, r = id ? runs[id] : undefined;
    if (!id || !r || !n.quiet) continue;
    const since = (m: Map<string, number>, on: boolean) => { if (!on) { m.delete(id); return 0; } if (!m.has(id)) m.set(id, Date.now()); return Date.now() - m.get(id)! - asleepMsSince(m.get(id)!); };
    if (since(overSince, !r.turn_open) > BACKGROUND_MS) endIdleRun(id, 'the batch goes on');
    if (since(silentSince, r.stuck && !r.stopping) > SILENT_MS) { setNote(n, { state: 'parked', why: 'It went silent for half an hour, so DevOS stopped it.' }); stop(id); }
  }
}

const RESTING = new Set(['done', 'needs_you', 'failed', 'stopped', 'not_started', 'merged', 'discarded']);
let pumping = false;
/** Look at the running batch: start what there is room for, wait out what must be waited out, and end it when all is at rest. */
export function pump() {
  if (pumping) return; pumping = true;
  try {
    let b = withStatus('running'); if (!b) return;
    freeUp(notesOf(b.id));
    const hold = b.stopped ? null : holdNow(b, notesOf(b.id));
    logWait(b, hold);
    if (hold?.until && Date.parse(hold.until) - Date.now() > LONG_WAIT_MS) giveUp(b, hold.until);   // days: not a night's wait
    // A Stop that came before its session was up (dependencies being copied) did nothing: said again until it has ended.
    else if (b.stopped) { for (const n of notesOf(b.id)) if (n.quiet && n.task_id && getTask(n.task_id)?.status === 'running') stop(n.task_id); }
    else if (!hold) {
      const ns = notesOf(b.id);
      for (const n of [...ns.filter(x => x.carry_on), ...ns.filter(x => x.state === 'queued')]) {
        if (noRoom()) break;
        if (n.carry_on) carryOn(n); else startNote(n);
      }
    }
    b = withStatus('running')!;
    if (notesOf(b.id).every(n => RESTING.has(stateOf(n)))) end(b);
  } catch (e) { console.error(`[batch] ${(e as Error).stack}`); }
  finally { pumping = false; publish(); }
}
let soon: NodeJS.Timeout | null = null;
/** After the events of the moment have all arrived: a build's end and the reason for it come one after the other. */
const pumpSoon = () => { soon ??= setTimeout(() => { soon = null; pump(); }, 700); };

/** The weekly limit: the rest isn't started, and what was cut off goes on by itself when the limit resets (autorun.ts). */
function giveUp(b: Batch, until: string) {
  const left = notesOf(b.id).filter(n => n.state === 'queued' || n.carry_on); if (!left.length) return;
  for (const n of left) {
    if (n.state === 'queued') setNote(n, { state: 'not_started', why: 'Your weekly usage ran out.' });
    if (n.carry_on && n.task_id) {
      setNote(n, { carry_on: null, why: 'Cut off by your weekly limit. It goes on by itself when that resets.' });
      try { setAutoRun(n.task_id, true, 'reset'); } catch (e) { setNote(n, { why: `Cut off by your weekly limit: ${(e as Error).message}` }); }
    }
  }
  console.log(`[batch] ${b.id}: the limit resets ${until}, not waiting for it`);
}

function end(b: Batch) {
  logWait(b, null);
  setBatchRow(b.id, { status: 'done', ended_at: now() });
  awake();
  if (b.stopped) return;   // they were there
  const h = new Date().getHours(), night = QUIET_FROM > QUIET_TO ? h >= QUIET_FROM || h < QUIET_TO : h >= QUIET_FROM && h < QUIET_TO;
  // Only counts go through Google (push.ts). Without a sound at night: it's for the morning.
  void notify('DevOS', `Your batch has ended: ${countsText(notesOf(b.id).map(stateOf))}`, { screen: 'batch' }, 'batch', night ? 'quiet' : 'done').catch(() => 0);
}
export function countsText(states: string[]): string {
  const n = (...s: string[]) => states.filter(x => s.includes(x)).length;
  return [[n('done', 'merged'), 'done'], [n('needs_you'), n('needs_you') === 1 ? 'needs you' : 'need you'], [n('failed'), 'failed'], [n('stopped', 'discarded'), 'stopped'], [n('not_started'), 'not started']]
    .filter(([c]) => c).map(([c, w]) => `${c} ${w}`).join(', ');
}

// ---- What the phone sees ----

/** The build's own word on how it went; its verdict counts until the developer goes on with it themselves. */
function reportOf(taskId: string): (Report & { stands: boolean }) | null {
  const r = db.prepare("select id, data from events where task_id = ? and kind = 'batch_report' order by id desc limit 1").get(taskId) as { id: number; data: string } | undefined;
  if (!r) return null;
  const since = db.prepare("select 1 from events where task_id = ? and kind = 'resumed' and id > ? and json_extract(data, '$.auto') = 0").get(taskId, r.id);
  return { ...JSON.parse(r.data), stands: !since };
}

/** Where a note stands, in one word: from the batch until it has a build, then from the build itself, also after the batch. */
export function stateOf(n: Note): string {
  if (!n.task_id || ['failed', 'not_started'].includes(n.state)) return n.state;
  const t = getTask(n.task_id); if (!t) return 'discarded';
  if (n.carry_on) return 'waiting_on';
  switch (t.status) {
    case 'queued': return 'queued';   // waits for room on the Mac
    case 'running': return 'running';
    case 'paused_offline': return 'waiting_on';
    case 'waiting_approval': case 'waiting_you': case 'needs_you': return 'needs_you';
    case 'interrupted': return n.state === 'parked' ? 'needs_you' : 'stopped';
    case 'done': { const r = reportOf(t.id); return r?.stands && r.finished !== 'yes' ? 'needs_you' : 'done'; }
    default: return t.status;   // failed, merged, discarded
  }
}

function noteView(n: Note) {
  const t = n.task_id ? getTask(n.task_id) : undefined, r = t ? reportOf(t.id) : null;
  const unasked = t ? (db.prepare("select data from events where task_id = ? and kind = 'batch_unasked' order by id").all(t.id) as { data: string }[]).flatMap(e => JSON.parse(e.data).questions as string[]) : [];
  const state = stateOf(n);
  return { id: n.idea_id, title: n.title, project: n.project, state, understood: n.understood, warning: n.warning, extra: n.extra,
    why: n.why ?? (n.carry_on === 'limit' ? 'Cut off by your limit. It goes on when that resets.' : n.carry_on === 'restart' ? 'DevOS restarted. It goes on.'
      : t?.status === 'needs_you' ? "It couldn't go on after the Mac was offline." : state === 'failed' ? String(t?.result ?? '').slice(0, 300) : null),
    questions: questionsOf(n).map(q => ({ ...q, rules: q.rules.map(label) })),
    task_id: n.task_id, task_status: t?.status ?? null, needs: t ? openNeeds(t.id).map(x => x.title) : [],
    report: r ? { finished: r.finished, summary: r.summary, assumptions: r.assumptions, left: r.stands ? r.left : '' }
      : t?.status === 'done' ? { finished: null, summary: String(t.result ?? '').slice(0, 600), assumptions: [], left: '' } : null,
    unasked: r ? [] : unasked };
}

/** The batch being prepared or running, else the last one (null when there never was one); and beside a newer one, the last
 *  that ended, so its report isn't lost when the next is prepared. */
export function batchView() {
  const b = latest(), before = b && b.status !== 'done' ? withStatus('done') : undefined;
  return { batch: b ? viewOf(b) : null, previous: before ? viewOf(before) : null };
}
function viewOf(b: Batch) {
  const ns = notesOf(b.id), hold = b.status === 'running' && !b.stopped ? holdNow(b, ns) : null;
  return { id: b.id, status: b.status, created_at: b.created_at, started_at: b.started_at, ended_at: b.ended_at, stopped: !!b.stopped,
    at_once: AT_ONCE, hold, waits: JSON.parse(b.log) as Wait[], notes: ns.map(noteView) };
}

let shown = '';
/** Tell the phone to look again when something it shows has changed. */
function publish() {
  const v = JSON.stringify(batchView()); if (v === shown) return;
  shown = v; const b = latest();
  emit(null, 'batch', { id: b?.id ?? null, status: b?.status ?? null });
}
let showing: NodeJS.Timeout | null = null;
const publishSoon = () => { showing ??= setTimeout(() => { showing = null; publish(); }, 300); };

/** Keep the Mac awake while a batch runs or its notes are being read. */
const awake = () => setBatch(!!withStatus('running') || readers.size > 0);

/** After a restart: notes half-read are read again, and builds it cut off go on in their own sessions. */
async function afterRestart() {
  const d = withStatus('draft');
  if (d) for (const n of notesOf(d.id)) if (n.state === 'reading') setNote(n, { state: 'waiting' });
  const b = withStatus('running'); if (!b) return;
  const cut = notesOf(b.id).filter(n => n.quiet && n.state === 'started' && n.task_id && !n.carry_on && ['interrupted', 'queued'].includes(getTask(n.task_id)!.status));
  if (b.stopped || !cut.length) return;
  const at = now(), log = JSON.parse(b.log) as Wait[]; if (log.at(-1)?.to === null) log.at(-1)!.to = at;
  setBatchRow(b.id, { log: JSON.stringify([...log, { kind: 'restart', from: at, to: at, why: 'DevOS restarted' }]) });
  for (const n of cut) {
    const t = getTask(n.task_id!)!;
    if (n.restarts >= MAX_RESTARTS) { setNote(n, { state: 'parked', why: `DevOS restarted ${n.restarts + 1} times while it worked, so it was set aside.` }); continue; }
    setNote(n, { restarts: n.restarts + 1 });
    if (t.session_id) { setNote(n, { carry_on: 'restart' }); continue; }
    if (t.status === 'queued' && (t as any).run_request) continue;   // the queue of ADR 0020 starts it
    // Cut off before Claude had begun: nothing to go on from, so it starts afresh in a new copy.
    try { await discard(t.id); setNote(n, { state: 'queued', task_id: null, quiet: 0 }); }
    catch (e) { setNote(n, { state: 'failed', why: `It couldn't start again after a restart: ${(e as Error).message.slice(0, 200)}` }); }
  }
}

export function startBatches() {
  subscribe(e => {
    if (['idea', 'idea_removed', 'projects'].includes(e.kind)) { if (withStatus('draft')) setTimeout(recheck, 50).unref(); return; }
    if (!e.task_id || !['task', 'limit_hit', 'resumed', 'stopped', 'need', 'batch_report'].includes(e.kind)) return;
    const n = byTask(e.task_id); if (!n) return;
    const d = e.data as any;
    // They took it over (a follow-up, or Stop): from here it's an ordinary build that asks and tells them.
    if (e.kind === 'resumed') setNote(n, { carry_on: null, why: null, state: 'started', ...(d.auto === false ? { quiet: 0 } : {}) });
    if (e.kind === 'stopped' && n.state !== 'parked') setNote(n, { quiet: 0 });
    const cut = e.kind === 'limit_hit' || (e.kind === 'task' && d.status === 'failed' && hitLimit(d.result));
    const b = withStatus('running');
    if (cut && n.quiet && n.state === 'started' && b?.id === n.batch_id && !b.stopped && getTask(e.task_id)?.session_id) {
      // At least 10 minutes, so a reset time already past can't make it try again and again.
      const until = d.resets_at ?? (n.carry_on ? b.limit_until : usedUp()?.resets_at ?? new Date(Date.now() + 30 * 60_000).toISOString());
      if (!n.carry_on) { setNote(n, { carry_on: 'limit' }); emit(e.task_id, 'paused', { reason: 'usage_limit' }); }
      setBatchRow(b.id, { limit_until: new Date(Math.max(Date.parse(until), Date.now() + 10 * 60_000)).toISOString() });
    }
    if (b?.id === n.batch_id) pumpSoon();
    publishSoon();
  });
  awake();
  void afterRestart().then(() => { readNext(); pump(); });
  setInterval(pump, TICK_MS).unref();
}
