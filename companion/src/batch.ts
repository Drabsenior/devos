// Several notes built as one batch, at any time of day (asked 2026-12-26: "an option where [it] asks me for clarification
// beforehand about … each of my notes before I start", and "it doesn't have to be overnight, I should have an option to run it
// any time"; ADR 0023).
// 1. They pick notes. Each is read against its project's code, read-only, for the questions only they can answer and the
//    commands it will need.
// 2. They answer it all in one sitting. Both wait in the phone's own queue of questions and permission requests (asks.ts).
// 3. "Start batch", now or at a time they pick: each note becomes an ordinary build on its own branch, two at a time. Nothing
//    in it waits for them (batchrules.ts): a build that can't go on without them is set aside as "needs you", the next starts.
// 4. Notes of one project fit together (ADR 0025): two that change the same files are built one after the other, the second on
//    top of the first; each finished one is checked against the others, and fitted in by its own build when it clashes.
// 5. The report is the batch's page, from the start on; one notification when every note has come to rest. One tap there merges
//    a project's finished notes. A note picked while it runs joins it, once its questions are answered.
// 6. If they chose so for this batch, the Mac shuts down once it has ended and nothing else is at work, after a warning (asked 2026-12-29).
// Never merged, pushed or deployed. A used-up limit, a lost connection and a restart of the companion are waited out.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { randomBytes } from 'node:crypto';
import { uptime } from 'node:os';
import { CLAUDE_BIN, WORKTREES_DIR, agentEnv } from './config.ts';
import { approvalView, dropAsk, queueAsk } from './asks.ts';
import { activeTasks, noRoom as noRoomOnMac, waitingTasks } from './capacity.ts';
import { db, alsoOf, now, getApproval, getTask, updateTask, type Approval, type Task } from './db.ts';
import { emit, subscribe } from './events.ts';
import { cancelWaiting, endIdleRun, resume, runStates, startQueued, stop } from './agent.ts';
import { CONTINUE, hitLimit, setAutoRun, usedUp } from './autorun.ts';
import { codeGuard } from './chat.ts';
import { projectKnowledge } from './context.ts';
import { estimate } from './estimate.ts';
import { installing } from './apps.ts';
import { bypassOn, linkedFolder, projectFolders, repoDir, whyNoTasks } from './folders.ts';
import { GENERAL, REMINDER, alsoProjects, getIdea, hasCode, ideaToTask, notePrompt } from './ideas.ts';
import { danger, proposeRules } from './memory.ts';
import { answeredMessage, openNeeds } from './needs.ts';
import { alongside, fitMessage, sharedFiles, type Other, type Report } from './batchrules.ts';
import { liveSessions } from './live.ts';
import { asleepMsSince, canShutDown, isOnline, powerAction, setBatch } from './power.ts';
import { notify } from './push.ts';
import { bringIn, broughtIn, clashOf, currentBranch, discard, merge, ownFiles, startPoint, takeBack, type Before } from './review.ts';

const env = (name: string, otherwise: number) => Number(process.env[name] ?? otherwise);
const AT_ONCE = 2;                                                  // notes built at once; the Mac may have room for fewer (capacity.ts)
const READ_AT_ONCE = 2, READ_MS = env('DEVOS_BATCH_READ_MS', 6 * 60_000), MAX_NOTES = 20, MAX_QUESTIONS = 5, MAX_COMMANDS = 6, MAX_FILES = 8, MAX_RESTARTS = 3, MAX_FITS = 2;
const TICK_MS = env('DEVOS_BATCH_TICK_MS', 15_000);
const BACKGROUND_MS = env('DEVOS_BATCH_BACKGROUND_MS', 15 * 60_000);   // a finished build's background commands get this long
const SILENT_MS = env('DEVOS_BATCH_SILENT_MS', 25 * 60_000);           // …and a silent build this long, after it was flagged as stuck
const WARN_MS = env('DEVOS_BATCH_WARN_MS', 5 * 60_000);                // the time to say no before the Mac shuts down
const LATE_MS = 60_000;                                             // past its time by this much: the Mac slept, someone woke it
const LONG_WAIT_MS = 6 * 3_600_000;                                 // a session resets within 5 h; a wait beyond this is the weekly limit
const [QUIET_FROM, QUIET_TO] = (process.env.DEVOS_QUIET ?? '22-8').split('-').map(Number);

export type Question = { header: string; question: string; multiSelect: boolean; options: { label: string; description: string }[] };   // as AskUserQuestion has them
type Batch = { id: string; status: 'draft' | 'running' | 'done' | 'dropped'; created_at: string; updated_at: string; told_at: string | null;
  start_at: string | null; started_at: string | null; ended_at: string | null; limit_until: string | null; stopped: number; log: string;
  shutdown: number; shutdown_state: 'waiting' | 'warned' | 'sent' | 'done' | 'kept_on' | 'failed' | null; shutdown_at: string | null; shutdown_why: string | null };
/** Before the start: waiting (to be read), reading, ready, unread (reading it failed), blocked. After: queued, started,
 *  parked (DevOS stopped it), failed (it couldn't start), cut_off (by the usage limit, for longer than a batch waits), not_started. */
type Note = { batch_id: string; idea_id: string; position: number; title: string; project: string; state: string; why: string | null;
  understood: string | null; warning: string | null; files: string; asks: string; cost_usd: number | null; unread: string | null; task_id: string | null;
  quiet: number; refused: string; carry_on: 'limit' | 'restart' | 'answered' | 'fit' | null; restarts: number;
  fit: 'ok' | 'fixing' | 'clash' | null; fit_try: number; fit_was: string | null; fit_why: string | null };
type Wait = { kind: 'limit' | 'offline' | 'restart'; from: string; to: string | null; why: string };

const latest = () => db.prepare("select * from batches where status != 'dropped' order by created_at desc, rowid desc limit 1").get() as Batch | undefined;
const withStatus = (s: Batch['status']) => db.prepare('select * from batches where status = ? order by created_at desc, rowid desc limit 1').get(s) as Batch | undefined;
/** The one notes can still be put in: being prepared, or running. Never both (ADR 0025). */
const openBatch = () => withStatus('draft') ?? withStatus('running');
/** Not in the line yet: to be read, or its questions are open. */
const PRE = ['waiting', 'reading', 'ready', 'unread', 'blocked'];
/** In the order they run: project by project, as each project was first picked, and in a project as they were picked. */
const notesOf = (id: string) => db.prepare(`select * from batch_notes n where batch_id = ?
  order by (select min(position) from batch_notes p where p.batch_id = n.batch_id and p.project = n.project), position`).all(id) as Note[];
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
/** Its questions and permission requests, answers included: the rows of the phone's own queue. */
const asksOf = (n: Pick<Note, 'asks'>) => (JSON.parse(n.asks) as string[]).map(getApproval).filter((a): a is Approval => !!a);

// ---- Room on the Mac ----

const buildingNow = (ns: Note[]) => ns.filter(n => n.quiet && n.task_id && getTask(n.task_id)?.status === 'running').length;
/** Why another build can't start now, or null. Whether the Mac has room is the queue's to say (capacity.ts), so
 *  there is one answer: a note's build starts only when that queue would start it at once, after what already waits in it. */
export function noRoom(ns: Note[] = []): string | null {
  const mine = buildingNow(ns);
  return mine >= AT_ONCE ? `${mine} notes are being built` : waitingTasks() ? 'other tasks are ahead of it' : noRoomOnMac(activeTasks());
}

// ---- Which notes can go in ----

/** Why this note can't be built, in words that say what to do about it; null when it can. */
function whyNot(i: NonNullable<ReturnType<typeof getIdea>>): string | null {
  if (i.kind === REMINDER) return "It's a reminder, not work on a project.";
  if (i.merged_into) return 'It was merged into a plan: pick the plan instead.';
  if (i.status !== 'idea') return i.status === 'building' ? 'It already has a build.' : i.status === 'dropped' ? 'It was dropped.' : i.status === 'done' ? 'It is marked done.' : 'It is built already.';
  if (i.project === GENERAL) return 'It belongs to no project yet: move it to one.';
  if (!hasCode(i.project)) return linkedFolder(i.project) ? whyNoTasks(i.project)
    : `${i.project} has no code folder on this Mac: link one on its page, or move the note to another project.`;
  // Merged across projects, it works in each of them.
  for (const p of [i.project, ...alsoProjects(i)]) {
    if (!hasCode(p)) return whyNoTasks(p);
    try { currentBranch(repoDir(p)!); } catch { return `${p}'s folder has no branch checked out, or no commit yet: fix that at the Mac first.`; }
  }
  return null;
}

/** Put notes in the batch being prepared (or start one), and read the new ones. */
export function addToBatch(ids: unknown) {
  const list = [...new Set(Array.isArray(ids) ? ids.map(String) : [])];
  if (!list.length) throw new Error('pick at least one note');
  let b = openBatch();   // a running one takes new notes too: an idea that comes meanwhile
  if (b?.stopped) throw new Error('The batch is being stopped. Try again in a moment.');
  if (b?.status === 'running') db.prepare(`delete from batch_notes where batch_id = ? and state = 'not_started' and idea_id in (${list.map(() => '?').join()})`).run(b.id, ...list);   // taken out before, and picked again
  keepOn('You began another batch.');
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
  const b = openBatch(); if (!b) return;
  for (const n of notesOf(b.id).filter(n => PRE.includes(n.state))) {
    const i = getIdea(n.idea_id);
    if (!i) { drop(n); continue; }
    const why = whyNot(i), moved = i.project !== n.project;
    if (i.title !== n.title || moved) setNote(n, { title: i.title, project: i.project });
    if (why) { if (n.state !== 'blocked' || n.why !== why) { readers.get(n.idea_id)?.abort(); unask(n); setNote(n, { state: 'blocked', why, asks: '[]' }); } }
    else if (n.state === 'blocked' || moved) readAgain(n);
  }
  readNext(); publish();
}
function drop(n: Note) {
  readers.get(n.idea_id)?.abort(); unask(n);
  db.prepare('delete from batch_notes where batch_id = ? and idea_id = ?').run(n.batch_id, n.idea_id);
}

// ---- Reading a note for its questions ----

const readers = new Map<string, AbortController>();   // by note

type Ask = { tool: 'AskUserQuestion' | 'Bash'; input: Record<string, unknown>; reason: string | null; rules: string[] };
/** Put a note's questions and permission requests in the phone's queue. An Allow is remembered there like any other. */
const ask = (n: Note, asks: Ask[]) => asks.map(a => queueAsk({ note_id: n.idea_id }, a.tool, a.input, null, { signal: new AbortController().signal, reason: a.reason,
  suggestions: a.rules.map(r => ({ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: r.slice(5, -1) }] })) }).id);
const unask = (n: Note) => { for (const a of asksOf(n)) dropAsk(a.id); };
/** The same ones once more: they want to change an answer, or a restart of DevOS took them out of the queue. */
function askAgain(n: Note, which: (a: Approval) => boolean) {
  setNote(n, { asks: JSON.stringify(asksOf(n).map(a => { if (!which(a)) return a.id; dropAsk(a.id);
    return ask(n, [{ tool: a.tool as Ask['tool'], input: JSON.parse(a.input), reason: a.reason, rules: JSON.parse(a.suggested ?? '[]') }])[0]; })) });
}

function readAgain(n: Note) {
  readers.get(n.idea_id)?.abort(); unask(n);
  setNote(n, { state: 'waiting', why: null, understood: null, warning: null, unread: null, files: '[]', asks: '[]' });
  setBatchRow(n.batch_id, { told_at: null });
}

function readNext() {
  const b = openBatch(), ns = b ? notesOf(b.id) : [];
  if (b && !b.stopped && !(b.status === 'running' && holdNow(b, ns))) for (const n of ns) {
    if (readers.size >= (noRoom() ? 1 : READ_AT_ONCE)) break;   // builds already fill the Mac: one at a time beside them
    if (n.state !== 'waiting' || readers.has(n.idea_id)) continue;   // has: an aborted reading of it is still ending
    const ac = new AbortController(); readers.set(n.idea_id, ac);
    setNote(n, { state: 'reading' });
    void read(n, ac).catch(e => unreadable((e as Error).message)).then(({ f, asks }) => {
      readers.delete(n.idea_id);
      if (noteOf(n.batch_id, n.idea_id)?.state === 'reading') setNote(n, { ...f, asks: JSON.stringify(ask(n, asks)) });   // else dropped, moved or to be read again meanwhile
      readNext(); tellReady(); publish(); if (withStatus('running')) pumpSoon();
    });
  }
  awake();
}

const READ = `You prepare one of a developer's notes so that an agent can build it on its own, together with others they picked. Nobody can be
asked anything during the build, so what only they can decide or allow must be asked now. Read just enough of their project to see
what exists and what the note leaves open (read-only: search, read files, read-only git; never change anything).

"questions": ask only what matters, when the answer changes what gets built: the note could mean clearly different pieces of
work, or a decision is only theirs (what a user will see, which of two real options, which test account or data to use, whether
something that exists may be removed). Don't ask what the code, the project's instructions or an ordinary default answers, and
don't ask them to confirm your plan. No questions is a good result for a clear note. At most ${MAX_QUESTIONS}, the most important first.

"permissions": the exact commands the work will need that it may not run yet (below you see what it may). One plain command each, as it
will be typed ("npm install date-fns"); end it with " *" only when its arguments vary ("npx jest *"). At most ${MAX_COMMANDS}, often none.

The build never pushes, deploys, publishes, merges or runs commands on servers: don't ask about those. When the note itself needs
one of them, or a step on real data that can't be undone, or a person or a device, say in "warning" which part will be left for
them. Never ask for a password, a key or any other secret.

"files": the files or folders it will change or add, as paths in the project (at most ${MAX_FILES}, the ones that matter; a folder
when there are many). They need no permission, as the build works in its own copy: the developer sees them to know what is touched.
Be exact: notes that change the same file are built one after the other, the others side by side.

They answer on a phone by tapping, without the code in front of them: each question is short, in plain words, stands on its own, and
always has 2 to 4 options that together cover the likely answers (the one you'd pick first; a label of 1 to 5 words, and what it
means in one line). When you would ask for free text (a name, a wording), offer concrete proposals to choose from. Leave out
"other" and "you decide": they can always add their own words or skip.

End your answer with exactly one JSON object between <questions> and </questions>:
{"understood": "one or two plain sentences: what will be built, as you understand the note", "warning": "or empty", "files": ["src/…"],
 "questions": [{"header": "1 or 2 words", "question": "…?", "multi": false, "options": [{"label": "…", "description": "…"}]}],
 "permissions": [{"command": "…", "why": "what it is for, in a few plain words"}]}`;

/** A command they may allow beforehand: one plain command they can read on the card, never something the guard asks about or
 *  refuses, and never an open-ended interpreter ("node *"). */
export function allowable(command: string): boolean {
  if (!/^[^\n]{3,200}$/.test(command)) return false;
  const open = command.endsWith(' *'), plain = command.replace(/ \*$/, '');
  if (/[;&|`$<>*(){}\\]/.test(plain) || danger(plain)) return false;
  const words = plain.split(/\s+/);
  const runsAnything = (w: string) => /^(sh|bash|zsh|node|tsx|ts-node|deno|bun|python\d*|ruby|perl|env|xargs|eval|exec|command|git|find|osascript)$/.test(w);
  return !open || (words.length >= 2 && !words.slice(0, 2).some(runsAnything));
}

/** Commands it may run without asking, from the permission memory (ADR 0008): every Allow they ever tapped, unless they said no later. */
const remembered = (copy: string) => proposeRules(copy).allow.map(p => p.rule).filter(r => !danger(r));

/** Every question can be answered with a tap (ADR 0019), also one that came without enough to choose from. */
const TAPS = [{ label: 'Claude decides', description: 'It picks something sensible and tells you what' }, { label: 'Leave that part out', description: "It isn't built, and stays for you" }];

/** What the reading said, made safe to show and to act on. */
export function parseReading(text: string): { understood: string; warning: string; files: string[]; questions: Question[]; permissions: { command: string; why: string }[] } {
  const json = text.match(/<questions>\s*([\s\S]*?)\s*<\/questions>/)?.[1];
  if (!json) throw new Error('the reading came back without its questions');
  const r = JSON.parse(json.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  const s = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n), list = (v: unknown) => (Array.isArray(v) ? v : []) as any[];
  const asked = new Set<string>(), commands = new Set<string>();   // answers go by the question's text: each once
  const questions = list(r.questions).map((q): Question => {
    const seen = new Set<string>();
    const options = list(q?.options).map(o => ({ label: s(o?.label ?? o, 80), description: s(o?.description, 300) })).filter(o => o.label && !seen.has(o.label) && !!seen.add(o.label)).slice(0, 4);
    return { header: s(q?.header, 40), question: s(q?.question, 600), multiSelect: q?.multi === true, options: options.length > 1 ? options : [...options, ...TAPS.filter(t => t.label !== options[0]?.label)] };
  }).filter(q => q.question && !asked.has(q.question) && !!asked.add(q.question)).slice(0, MAX_QUESTIONS);
  const permissions = list(r.permissions).map(p => ({ command: s(p?.command ?? p, 201), why: s(p?.why, 300) }))
    .filter(p => allowable(p.command) && !commands.has(p.command) && !!commands.add(p.command)).slice(0, MAX_COMMANDS);
  const files = [...new Set(list(r.files).map(f => s(f, 200)).filter(f => f && !/[\n]/.test(f)))].slice(0, MAX_FILES);
  return { understood: s(r.understood, 600), warning: s(r.warning, 600), files, questions, permissions };
}

/** It can still be built, without questions. `unread` stays for the report; `why` is cleared when it starts. */
const unreadable = (why: string) => ({ f: { state: 'unread', why: why.slice(0, 300), unread: why.slice(0, 300) } as Partial<Note>, asks: [] as Ask[] });

async function read(n: Note, ac: AbortController): Promise<{ f: Partial<Note>; asks: Ask[] }> {
  const root = repoDir(n.project)!;
  const guard = codeGuard(root);   // the assessments' fence: it runs by itself, so it only reads, and no secrets
  const hook = async (input: any) => {
    const r = await guard(String(input.tool_name), (input.tool_input ?? {}) as Record<string, unknown>);
    return r.behavior === 'allow' ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: r.message } };
  };
  const known = projectKnowledge(n.project).text, may = remembered(root).filter(x => x.startsWith('Bash('));
  const allowed = bypassOn(n.project) ? 'What it may run: ordinary commands (tests, the app, reading), without asking. So list under "permissions" only what changes more than the code: a new dependency, the structure of a database, a slow or costly run.'
    : `What it may run: reading files and git, and ${may.length ? `these: ${may.map(x => x.slice(5, -1)).slice(0, 60).join('; ')}` : 'nothing else'}. Everything else is refused, so list what it needs to install, run and test its work.`;
  const system = [READ, `Their projects on this Mac:\n${projectFolders()}`, known && `What this project's own instructions and memory say:\n${known}`, allowed].filter(Boolean).join('\n\n');
  // One reading: its own time limit, and stopped too when the note is dropped or moved.
  const once = async (): Promise<{ f: Partial<Note>; asks: Ask[] }> => {
    const own = new AbortController(), stopped = () => own.abort(ac.signal.reason);
    ac.signal.addEventListener('abort', stopped);
    const timer = setTimeout(() => own.abort(new Error('timeout')), READ_MS);
    let res: any = null;
    try {
    for await (const m of query({ prompt: `The note, in their project "${n.project}":\n\n${notePrompt(n.idea_id)}\n\nRead the project in this folder and give the questions to settle before it is built.`,
      options: { pathToClaudeCodeExecutable: CLAUDE_BIN, model: process.env.DEVOS_BATCH_MODEL ?? 'sonnet', effort: 'medium', systemPrompt: system, cwd: root,
        tools: ['Read', 'Grep', 'Glob', 'Bash'], canUseTool: guard, hooks: { PreToolUse: [{ hooks: [hook] }] }, permissionMode: 'default',
        maxTurns: 30, settingSources: [], persistSession: false, env: agentEnv(), abortController: own } as any })) if (m.type === 'result') res = m;
    if (!res || res.is_error || res.subtype !== 'success') throw new Error(String(res?.result ?? res?.errors?.join('; ') ?? 'the reading ended without an answer'));
    const r = parseReading(String(res.result ?? ''));
    return { f: { state: 'ready', why: null, unread: null, understood: r.understood, warning: r.warning || null, files: JSON.stringify(r.files), cost_usd: res.total_cost_usd ?? null },
      asks: [...(r.questions.length ? [{ tool: 'AskUserQuestion' as const, input: { questions: r.questions }, reason: null, rules: [] }] : []),
        ...r.permissions.filter(p => !may.includes(`Bash(${p.command})`)).map(p => ({ tool: 'Bash' as const, input: { command: p.command }, reason: p.why || null, rules: [`Bash(${p.command})`] }))] };
    } catch (e) {
      if ((own.signal.reason as Error)?.message === 'timeout') throw new Error(`Reading it took longer than ${Math.ceil(READ_MS / 60_000)} minutes.`);
      throw e;
    } finally { clearTimeout(timer); ac.signal.removeEventListener('abort', stopped); }
  };
  // Some readings fail now and then (seen 2026-12-26: one note of three, then fine three times over), so once more.
  try { return await once(); } catch (e) {
    if (ac.signal.aborted) throw e;
    console.log(`[batch] reading ${n.idea_id} again: ${(e as Error).message.slice(0, 300)}`);
  }
  try { return await once(); } catch (e) { return unreadable(`Tried twice. ${(e as Error).message}`); }
}

/** Still open in the phone's queue: a question counts one by one, a permission is one. */
const openAsks = (n: Note) => asksOf(n).filter(a => a.status === 'pending').reduce((sum, a) => sum + (a.tool === 'AskUserQuestion' ? JSON.parse(a.input).questions.length : 1), 0);
/** Every note is read: say so once, for a phone that was put away meanwhile. */
function tellReady() {
  const b = openBatch(); if (!b || b.told_at) return;
  const ns = notesOf(b.id), read = ns.filter(n => ['ready', 'unread'].includes(n.state));
  if (!read.length || ns.some(n => ['waiting', 'reading'].includes(n.state))) return;
  setBatchRow(b.id, { told_at: now() });
  const open = read.reduce((sum, n) => sum + openAsks(n), 0);
  if (b.status === 'running') {   // added meanwhile: with nothing to ask, it simply joins the line
    if (open) void notify('DevOS', `A note you added to your batch has ${open} question${open === 1 ? '' : 's'}: it joins when you have answered`, { screen: 'batch' }, 'batch', true).catch(() => 0);
    return;
  }
  void notify('DevOS', open ? `Your batch: ${open} question${open === 1 ? '' : 's'} to answer before it can start` : `Your batch has no questions: ${read.length === 1 ? 'the note is' : `${read.length} notes are`} ready to start`,
    { screen: 'batch' }, 'batch', true).catch(() => 0);
}

// ---- The developer answers, starts, stops ----

function draftOf(id: unknown): Batch {
  const b = withStatus('draft');
  if (!b || (id !== undefined && b.id !== id)) throw new Error('this batch has already started, or is gone');
  return b;
}

/** Take a note out (before the start: gone from the batch; after: it isn't started), read it again, or ask its questions again. */
export function noteAction(batchId: unknown, ideaId: string, action: string) {
  const b = latest(); if (!b || (batchId !== undefined && b.id !== batchId)) throw new Error('this batch is gone');
  const n = noteOf(b.id, ideaId); if (!n) throw new Error('this note is no longer in the batch');
  if (action === 'drop') {
    if (b.status === 'draft' || (b.status === 'running' && PRE.includes(n.state))) { drop(n); if (!notesOf(b.id).length) setBatchRow(b.id, { status: 'dropped' }); readNext(); tellReady(); }
    else if (n.state === 'queued') { setNote(n, { state: 'not_started', why: 'You took it out of the batch.' }); }
    else throw new Error('it has started: stop its build instead');
  } else if (action === 'go' && b.status === 'running' && ['ready', 'unread'].includes(n.state)) { unask(n); joinLine(n); }   // what is still open is the build's to decide
  else if (action === 'read') { canAsk(b, n); if (n.state === 'blocked') throw new Error(n.why ?? "it can't run"); readAgain(n); readNext(); }
  else if (action === 'ask') { canAsk(b, n); askAgain(n, () => true); }
  else throw new Error('unknown action');
  if (b.status === 'running') pumpSoon();
  publish();
  return batchView();
}

const canAsk = (b: Batch, n: Note) => { if (b.status !== 'running') draftOf(b.id); else if (!PRE.includes(n.state)) throw new Error('its build has begun, or it is in the line: tell the build instead'); };
const joinLine = (n: Note) => setNote(n, { state: 'queued', why: null });

/** Start it now, or (`at`) at a time they picked; null takes that time back. */
export function startBatch(batchId: unknown, at?: unknown) {
  const b = draftOf(batchId);
  if (at !== undefined) {
    const t = at === null ? null : Date.parse(String(at));
    if (t !== null && !(t > Date.now() && t < Date.now() + 7 * 86_400_000)) throw new Error('pick a time from now to a week from now');
    if (t !== null) canStart(b);
    setBatchRow(b.id, { start_at: t === null ? null : new Date(t).toISOString() });
    awake(); publish();
    return batchView();
  }
  begin(b);
  return batchView();
}
function canStart(b: Batch): Note[] {
  recheck();
  const ns = notesOf(b.id);
  if (ns.some(n => ['waiting', 'reading'].includes(n.state))) throw new Error('DevOS is still reading some of the notes. Start when it has.');
  const go = ns.filter(n => ['ready', 'unread'].includes(n.state));
  if (!go.length) throw new Error('none of these notes can run yet');
  return go;
}
function begin(b: Batch) {
  const go = canStart(b).map(n => n.idea_id);
  for (const n of notesOf(b.id)) { unask(n); setNote(n, go.includes(n.idea_id) ? { state: 'queued', why: null } : { state: 'not_started' }); }   // what they left open is the build's to decide
  setBatchRow(b.id, { status: 'running', started_at: now(), start_at: null });
  awake(); pump();
}
/** The time they picked has come. */
function beginInTime() {
  const b = withStatus('draft');
  if (!b?.start_at || Date.parse(b.start_at) > Date.now() || notesOf(b.id).some(n => ['waiting', 'reading'].includes(n.state))) return;
  try { begin(b); } catch (e) {
    setBatchRow(b.id, { start_at: null }); awake(); publish();
    void notify('DevOS', "Your batch couldn't start at the time you picked. Tap to see why.", { screen: 'batch' }, 'batch', true).catch(() => 0);
    console.log(`[batch] ${b.id}: ${(e as Error).message}`);
  }
}

/** Before the start: throw the batch away (the notes stay). After: nothing new starts and its builds are stopped; what they did
 *  stays on their branches. */
export function stopBatch(batchId: unknown) {
  const b = latest(); if (!b || (batchId !== undefined && b.id !== batchId)) throw new Error('this batch is gone');
  if (b.status === 'draft') {
    for (const n of notesOf(b.id)) { readers.get(n.idea_id)?.abort(); unask(n); }
    setBatchRow(b.id, { status: 'dropped' }); awake(); publish();
    return batchView();
  }
  if (b.status !== 'running') throw new Error('this batch has already ended');
  setBatchRow(b.id, { stopped: 1 });
  for (const n of notesOf(b.id)) {
    if (PRE.includes(n.state)) { readers.get(n.idea_id)?.abort(); unask(n); setNote(n, { state: 'not_started', why: n.state === 'blocked' ? n.why : 'You stopped the batch.' }); continue; }
    if (n.state === 'queued') setNote(n, { state: 'not_started', why: 'You stopped the batch.' });
    const t = n.task_id && n.quiet ? getTask(n.task_id) : undefined; if (!t) continue;
    if (n.carry_on === 'fit') { clash(n, 'you stopped the batch before it was fitted in'); continue; }
    if (n.carry_on) setNote(n, { ...(n.carry_on === 'limit' ? { state: 'cut_off' } : {}), carry_on: null, why: 'You stopped the batch before it could go on.' });
    if (t.status === 'paused_offline') emit(t.id, 'task', updateTask(t.id, { status: 'interrupted', result: 'Stopped from the phone' }));
    else if (t.status === 'running') stop(t.id);
    else if (t.status === 'queued' && t.run_request) cancelWaiting(t.id);   // waiting for room: it must not start later
  }
  pumpSoon(); publish();
  return batchView();
}

// ---- Running it ----

/** What was settled beforehand, for the build: their answers decide; what they left open it decides and says so. */
export function settled(n: Pick<Note, 'asks' | 'understood' | 'warning' | 'files'>): string {
  const files = JSON.parse(n.files) as string[];
  const asks = asksOf(n);
  const questions = asks.filter(a => a.tool === 'AskUserQuestion').flatMap(a => {
    const given = a.status === 'answered' ? JSON.parse(a.message ?? '{}') as Record<string, string> : {};
    return (JSON.parse(a.input).questions as Question[]).map(q => `- ${q.question}\n  ${given[q.question] ? `Answer: ${given[q.question]}` : 'No answer: decide it yourself and list it under assumptions in batch_report.'}`);
  });
  const commands = asks.filter(a => a.tool === 'Bash').map(a => `- ${JSON.parse(a.input).command}: ${a.status === 'allowed' ? 'allowed' : a.status === 'denied' ? "not allowed. Do without it, or leave that part and say so" : "no answer, so it isn't allowed. Do without it, or leave that part and say so"}`);
  return [`this note runs in a batch with others, without the developer watching.${n.understood ? ` What DevOS told them it would build: ${n.understood}` : ''}`,
    files.length ? `The files they were told it would change: ${files.join(', ')}. Others may be needed too; when the work turns out clearly bigger than that, say so in batch_report.` : '',
    questions.length ? `They were asked beforehand, and their answers decide:\n${questions.join('\n')}` : '',
    commands.length ? `Commands they were asked about:\n${commands.join('\n')}` : '',
    n.warning ? `To leave for them: ${n.warning}` : ''].filter(Boolean).join('\n\n');
}

// ---- Notes of one project that fit together (ADR 0025) ----

const planned = (n: Note) => JSON.parse(n.files) as string[];
const sameProject = (n: Note, ns: Note[]) => ns.filter(x => x.project === n.project && x.idea_id !== n.idea_id);
/** The note it takes turns with, and the files: one that changes the same place is at work, or comes before it in the line. */
function waitsFor(n: Note, ns: Note[]): { n: Note; files: string[] } | null {
  const before = ns.findIndex(x => x.idea_id === n.idea_id);
  for (const [i, x] of ns.entries()) {
    if (x.project !== n.project || x.idea_id === n.idea_id) continue;
    const state = stateOf(x), first = ['running', 'waiting_on'].includes(state) || (i < before && ['queued', 'ready', 'unread', 'waiting', 'reading'].includes(state) && (n.state !== 'queued' || state === 'queued'));
    const files = first ? sharedFiles(planned(n), planned(x)) : [];
    if (files.length) return { n: x, files };
  }
  return null;
}
/** The finished ones it can stand on, or must go together with. */
const finished = (n: Note, ns: Note[]) => sameProject(n, ns).filter(x => x.task_id && x.fit === 'ok' && stateOf(x) === 'done');

/** Where its build starts: on top of the finished notes that changed the files it will change (else as every build), and what
 *  it is told about the others. */
function placeOf(n: Note, ns: Note[]): { from: ReturnType<typeof startPoint>; told: string } {
  const files = planned(n), on = finished(n, ns).map(x => getTask(x.task_id!)!).filter(t => sharedFiles(files, ownFiles(t)).length);
  const from = startPoint(n.project, on), inIt = new Set(from?.builds_on.map(u => u.id));
  const told = sameProject(n, ns).map((x): Other | null => {
    const t = x.task_id ? getTask(x.task_id) : undefined, state = stateOf(x);
    const where = state === 'merged' || (t && inIt.has(t.id)) ? 'in' : state === 'done' ? 'finished' : ['running', 'waiting_on', 'needs_you'].includes(state) ? 'now' : state === 'queued' ? 'later' : null;
    return where && { title: x.title, understood: x.understood, files: planned(x), where, branch: t?.branch ?? null, copy: t?.worktree ?? null };
  });
  return { from, told: alongside(told.filter((x): x is Other => !!x)) };
}

const beforeFit = (n: Note) => n.fit_was ? JSON.parse(n.fit_was) as Before : null;
const clash = (n: Note, why: string) => setNote(n, { fit: 'clash', carry_on: null, fit_was: null, fit_why: `${n.fit_why ?? 'It clashes with another note'}, and ${why}. What it built is kept: merge the others first, then tap "Fit it in" on its changes.` });

/** Rounds of fitting that have ended: settled, or its own work is put back as it was. Also after the batch, when one was cut off. */
function settleFits() {
  for (const n of db.prepare("select * from batch_notes where fit = 'fixing' and carry_on is null").all() as Note[]) {
    const t = getTask(n.task_id!), b = beforeFit(n);
    if (!t || !b || ['merged', 'discarded'].includes(t.status)) { setNote(n, { fit: null, fit_was: null }); continue; }
    if (!['done', 'failed', 'interrupted'].includes(t.status) || t.id in runStates() || t.auto_run) continue;   // at work, or waiting for something
    try {
      if (t.status === 'done' && broughtIn(t, b)) setNote(n, { fit: null, fit_was: null });   // looked at once more, below
      else { takeBack(t, b); clash(n, t.status === 'done' ? 'its build left some of it unsettled' : 'fitting it in was cut off'); }
    } catch (e) { clash(n, `it couldn't be fitted in (${(e as Error).message.slice(0, 200)})`); }
  }
}
/** Each note that has just finished, against the ones finished before it. When it clashes, its own build fits it in. */
function checkFits(b: Batch) {
  for (const n of notesOf(b.id)) {
    if (n.fit || n.carry_on || !n.quiet || !n.task_id || stateOf(n) !== 'done') continue;
    const t = getTask(n.task_id)!; if (t.status !== 'done') continue;   // merged already
    try {
      const c = clashOf(t, finished(n, notesOf(b.id)).map(x => getTask(x.task_id!)!).filter(x => x.status === 'done'));
      if (!c) { setNote(n, { fit: 'ok' }); continue; }
      const names = c.with.map(x => `"${byTask(x.id)?.title ?? x.id}"`), whom = [...names, ...(c.base ? [`what is on ${t.base_branch} now`] : [])].join(' and ');
      const why = `It changes the same lines as ${whom}, in ${c.files.join(', ')}`;
      setNote(n, { fit_why: why });
      if (alsoOf(t).length) setNote(n, { fit: 'clash', fit_why: `${why}. A build across several projects isn't fitted in by itself: settle it on the Mac.` });
      else if (n.fit_try >= MAX_FITS) clash({ ...n, fit_why: why }, `fitting it in didn't work ${MAX_FITS} times`);
      else setNote(n, { carry_on: 'fit' });
    } catch (e) { console.error(`[batch] fit ${n.idea_id}: ${(e as Error).message}`); setNote(n, { fit: 'clash', fit_why: `DevOS couldn't check whether it goes together with the others: ${(e as Error).message.slice(0, 200)}` }); }
  }
}
/** The round itself: what it clashes with is brought into its copy, and its own session settles it. */
function fitIn(n: Note) {
  const t = getTask(n.task_id!)!;
  const others = finished(n, notesOf(n.batch_id)).map(x => getTask(x.task_id!)!).filter(x => x.status === 'done');
  const c = clashOf(t, others);
  if (!c) { setNote(n, { carry_on: null, fit: 'ok' }); return; }   // the other one was thrown away meanwhile, say
  let before: Before;
  try { before = bringIn(t, c.with); } catch (e) { clash(n, `it couldn't be fitted in (${(e as Error).message.slice(0, 200)})`); return; }
  setNote(n, { carry_on: null, why: null, fit: 'fixing', fit_try: n.fit_try + 1, fit_was: JSON.stringify(before) });
  emit(t.id, 'note', { text: `${n.fit_why}. That work is now in this copy, and Claude fits the two together.` });
  try { resume(t.id, fitMessage(c.with.map(x => byTask(x.id)?.title ?? x.id), c.base ? t.base_branch : null, before.files), true); }
  catch (e) { takeBack(getTask(t.id)!, before); clash(n, `its build couldn't go on (${(e as Error).message.slice(0, 200)})`); }
}

/** One tap: a project's finished notes into its branch, each after the ones it stands on. One that can't go stays, with why. */
export async function mergeBatch(batchId: unknown, project: unknown) {
  const b = db.prepare("select * from batches where id = ? and status != 'dropped'").get(String(batchId ?? '')) as Batch | undefined;
  if (!b) throw new Error('this batch is gone');
  if (b.status !== 'done') throw new Error('Wait until the batch has ended, or stop it: its notes are still being fitted together.');
  let left = notesOf(b.id).filter(n => n.project === project && n.fit !== 'clash' && n.task_id && getTask(n.task_id)?.status === 'done' && stateOf(n) === 'done');
  if (!left.length) throw new Error('nothing of this project is ready to merge');
  const merged: string[] = [], why = new Map<string, string>();
  for (let again = true; again && left.length;) {   // one that waits for another gets its turn after it
    again = false;
    for (const n of [...left]) {
      try { await merge(n.task_id!); merged.push(n.title); left = left.filter(x => x !== n); again = true; }
      catch (e) { why.set(n.idea_id, (e as Error).message); }
    }
  }
  publish();
  return { ...batchView(b.id), merged, left: left.map(n => ({ title: n.title, why: why.get(n.idea_id)! })) };
}

function startNote(n: Note) {
  const i = getIdea(n.idea_id), why = i ? whyNot(i) : 'The note was deleted.';
  if (why) { setNote(n, { state: 'not_started', why }); return; }
  let t: Task | null = null;
  try {
    const { from, told } = placeOf(n, notesOf(n.batch_id));
    t = ideaToTask(n.idea_id, true, false, 'leftover', [settled(n), told].filter(Boolean).join('\n\n')).task;
    const refused = asksOf(n).filter(a => a.tool === 'Bash' && a.status !== 'allowed').flatMap(a => JSON.parse(a.suggested ?? '[]') as string[]);
    setNote(n, { state: 'started', task_id: t.id, quiet: 1, carry_on: null, why: null, refused: JSON.stringify(refused) });
    db.prepare('update tasks set auto_started_at = ? where id = ?').run(now(), t.id);
    // Without asking: what the permission memory allows (ADR 0008), the answers they just gave included.
    startQueued(t.id, remembered(`${WORKTREES_DIR}/${t.project}-${t.id}`).filter(r => !refused.includes(r)), from);
  } catch (e) {   // its worktree couldn't be made, say: the others go on
    const msg = `It couldn't start: ${(e as Error).message.slice(0, 300)}`;
    setNote(n, { state: 'failed', why: msg });
    if (t) emit(t.id, 'task', updateTask(t.id, { status: 'failed', result: msg }));
  }
}

/** Go on, in its own session, with a build that the limit or a restart cut off, or whose requests they have answered. */
function carryOn(n: Note) {
  if (n.carry_on === 'fit') return fitIn(n);
  const say = n.carry_on === 'answered' ? answeredMessage(n.task_id!) : CONTINUE;
  setNote(n, { carry_on: null, why: null });
  try { resume(n.task_id!, say, true); }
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
/** For how long (Mac awake) this has been so for a build; `on` false starts it over. */
function lasting(m: Map<string, number>, id: string, on: boolean) {
  if (!on) { m.delete(id); return 0; }
  if (!m.has(id)) m.set(id, Date.now());
  return Date.now() - m.get(id)! - asleepMsSince(m.get(id)!);
}
/** A build must not hold its place for nothing: background commands left running after its last word are ended, and one that
 *  has been silent for half an hour (Mac awake and online) is stopped and set aside. */
function freeUp(ns: Note[]) {
  const runs = runStates();
  for (const n of ns) {
    const id = n.task_id, r = id ? runs[id] : undefined;
    if (!id || !r || !n.quiet) continue;
    if (lasting(overSince, id, !r.turn_open) > BACKGROUND_MS) endIdleRun(id, 'the batch goes on', 'end');
    if (lasting(silentSince, id, r.stuck && !r.stopping) > SILENT_MS) { setNote(n, { state: 'parked', why: 'It went silent for half an hour, so DevOS stopped it.' }); stop(id); }
  }
}

const RESTING = new Set(['done', 'needs_you', 'failed', 'cut_off', 'stopped', 'not_started', 'merged', 'discarded']);
let pumping = false;
/** Look at the running batch: start what there is room for, wait out what must be waited out, and end it when all is at rest. */
export function pump() {
  if (pumping) return;
  settleFits();
  if (withStatus('draft')?.start_at) { beginInTime(); if (withStatus('draft')) return; }
  pumping = true;
  try {
    let b = withStatus('running'); if (!b) return;
    // They answered what it had asked for: it goes on in the batch, when there is a place.
    for (const n of notesOf(b.id)) if (!b.stopped && n.quiet && n.state === 'started' && !n.carry_on && getTask(n.task_id!)?.status === 'waiting_you' && !openNeeds(n.task_id!).length) setNote(n, { carry_on: 'answered' });
    freeUp(notesOf(b.id));
    if (!b.stopped) {
      checkFits(b);
      // Added while it runs: read, and nothing left to ask.
      for (const n of notesOf(b.id)) if (['ready', 'unread'].includes(n.state) && !openAsks(n)) joinLine(n);
      readNext();
    }
    const hold = b.stopped ? null : holdNow(b, notesOf(b.id));
    logWait(b, hold);
    if (hold?.until && Date.parse(hold.until) - Date.now() > LONG_WAIT_MS) giveUp(b, hold.until);   // days: not a wait for a batch
    // A Stop that came before its session was up (dependencies being copied) did nothing: said again until it has ended.
    else if (b.stopped) { for (const n of notesOf(b.id)) if (n.quiet && n.task_id && getTask(n.task_id)?.status === 'running') stop(n.task_id); }
    else if (!hold) {
      const ns = notesOf(b.id);
      for (const n of [...ns.filter(x => x.carry_on), ...ns.filter(x => x.state === 'queued')]) {
        const at = notesOf(b.id); if (noRoom(at)) break;
        if (!n.carry_on && waitsFor(n, at)) continue;   // it takes turns with one that changes the same files; the next may go
        if (n.carry_on) carryOn(n); else startNote(n);
      }
    }
    b = withStatus('running')!;
    if (notesOf(b.id).every(n => RESTING.has(stateOf(n)) || leftOver(b!, n))) end(b);
  } catch (e) { console.error(`[batch] ${(e as Error).stack}`); }
  finally { pumping = false; publish(); }
}
let soon: NodeJS.Timeout | null = null;
/** After the events of the moment have all arrived: a build's end and the reason for it come one after the other. */
const pumpSoon = () => { soon ??= setTimeout(() => { soon = null; pump(); }, 700); };

/** Added while it ran and not in the line: its questions are open, or the weekly limit keeps it from being read. */
const leftOver = (b: Batch, n: Note) => ['ready', 'unread', 'blocked'].includes(n.state)
  || (n.state === 'waiting' && (b.stopped === 1 || Date.parse(holdNow(b, notesOf(b.id))?.until ?? '') - Date.now() > LONG_WAIT_MS));

/** The weekly limit: the rest isn't started, and what was cut off goes on by itself when the limit resets (autorun.ts). */
function giveUp(b: Batch, until: string) {
  const left = notesOf(b.id).filter(n => n.state === 'queued' || n.carry_on); if (!left.length) return;
  for (const n of left) {
    if (n.carry_on === 'fit') { clash(n, 'your weekly usage ran out before it could be fitted in'); continue; }
    if (n.carry_on === 'answered') { setNote(n, { state: 'cut_off', carry_on: null, why: 'You answered, but your weekly usage ran out. Tell it to go on when that resets.' }); continue; }
    if (n.state === 'queued') setNote(n, { state: 'not_started', why: 'Your weekly usage ran out.' });
    if (n.carry_on && n.task_id) {
      setNote(n, { state: 'cut_off', carry_on: null, why: 'Cut off by your weekly limit. It goes on by itself when that resets.' });
      try { setAutoRun(n.task_id, true, 'reset'); } catch (e) { setNote(n, { why: `Cut off by your weekly limit: ${(e as Error).message}` }); }
    }
  }
  console.log(`[batch] ${b.id}: the limit resets ${until}, not waiting for it`);
}

function end(b: Batch) {
  logWait(b, null);
  setBatchRow(b.id, { status: 'done', ended_at: now() });
  // Added while it ran, with questions still open: they and the answers so far become the next batch.
  const rest = notesOf(b.id).filter(n => leftOver(b, n)), open = rest.filter(n => n.state !== 'blocked');
  for (const n of rest) if (n.state === 'blocked') setNote(n, { state: 'not_started' });
  if (open.length) {
    const id = randomBytes(4).toString('hex'), t = now();
    db.prepare("insert into batches (id, status, created_at, updated_at, told_at) values (?, 'draft', ?, ?, ?)").run(id, t, t, t);
    for (const n of open) db.prepare('update batch_notes set batch_id = ? where batch_id = ? and idea_id = ?').run(id, b.id, n.idea_id);
  }
  // Shutting down would leave those questions where the phone can't answer them: the Mac stays on.
  const stays = open.length ? 'A note you added while it ran still waits for you.' : null;
  if (b.shutdown && !b.stopped) setBatchRow(b.id, stays ? { shutdown_state: 'kept_on', shutdown_why: stays } : { shutdown_state: 'waiting' });
  awake();
  if (b.stopped) return;   // they were there, so the Mac stays on too
  const off = !b.shutdown ? null : stays ? `The Mac stays on. ${stays}` : shutdownNext(false);
  // Only counts go through Google (push.ts). Without a sound in the quiet hours.
  void notify('DevOS', `Your batch has ended: ${countsText(notesOf(b.id).map(stateOf))}${off ? `. ${off}` : ''}`, { screen: 'batch' }, 'batch', night() ? 'silent' : 'done').catch(() => 0);
}
function night() {
  const h = new Date().getHours();
  return QUIET_FROM > QUIET_TO ? h >= QUIET_FROM || h < QUIET_TO : h >= QUIET_FROM && h < QUIET_TO;
}
export function countsText(states: string[]): string {
  const n = (...s: string[]) => states.filter(x => s.includes(x)).length;
  return [[n('done', 'merged'), 'done'], [n('needs_you'), n('needs_you') === 1 ? 'needs you' : 'need you'], [n('failed'), 'failed'], [n('cut_off'), 'cut off by your limit'], [n('stopped', 'discarded'), 'stopped'], [n('not_started'), 'not started']]
    .filter(([c]) => c).map(([c, w]) => `${c} ${w}`).join(', ');
}

// ---- Shutting the Mac down after it ----

const clock = (iso: string) => { const t = new Date(iso); return `${t.getHours() % 12 || 12}:${String(t.getMinutes()).padStart(2, '0')} ${t.getHours() < 12 ? 'AM' : 'PM'}`; };
const some = (n: number, one: string, many: string) => `${n === 1 ? one : `${n} ${many}`} still working`;
/** The batch that has ended and after which the Mac is to shut down, until it has. */
const toShutDown = () => db.prepare("select * from batches where status = 'done' and shutdown_state in ('waiting', 'warned', 'sent') order by ended_at desc limit 1").get() as Batch | undefined;

/** Work a shutdown would cut off, in words for the phone; null when there is none. What only waits for their tap isn't work: it
 *  would hold the Mac all night, and it can go on later. Nor is a build that is only a server left running, or gone silent. */
function otherWork(): string | null {
  const runs = runStates();
  const builds = (db.prepare("select id from tasks where status in ('running', 'paused_offline')").all() as { id: string }[]).filter(({ id }) => {
    const r = runs[id];
    return !r || !(lasting(overSince, id, !r.turn_open) > BACKGROUND_MS || lasting(silentSince, id, r.stuck && !r.stopping) > SILENT_MS);
  }).length + waitingTasks();
  if (builds) return some(builds, 'another build is', 'other builds are');
  if (installing()) return 'DevOS is still building its own app';   // apps.ts: cut off, it would leave the old one
  const replies = (db.prepare(`select count(*) n from chat_messages m where status = 'writing'
    and not exists (select 1 from approvals a where a.chat_id = m.chat_id and a.status = 'pending')`).get() as { n: number }).n;
  if (replies) return some(replies, 'a chat reply is', 'chat replies are');
  const own = liveSessions().filter(s => s.status === 'working' || s.status === 'running_tool').length;   // theirs, in a terminal or an editor
  return own ? some(own, 'a Claude Code session at the Mac is', 'Claude Code sessions at the Mac are') : null;
}

/** What is next for the Mac after the batch: wait for other work, warn, or shut down. Returns what to tell them when that is new.
 *  `tell`: in a notification of its own, else the caller says it in the batch's. */
function shutdownNext(tell = true): string | null {
  const b = toShutDown(); if (!b) return null;
  const say = (text: string) => { if (tell) void notify('DevOS', text, { screen: 'batch' }, 'batch-shutdown', !night()).catch(() => 0); return text; };
  const set = (f: Partial<Batch>) => { setBatchRow(b.id, f); awake(); publish(); };
  const at = Date.parse(b.shutdown_at ?? '');
  if (b.shutdown_state === 'sent') {   // still here: it didn't go down
    if (Date.now() - at < WARN_MS) return null;
    set({ shutdown_state: 'failed', shutdown_why: 'An app with unsaved work may have stopped it.' });
    return say("The Mac didn't shut down after your batch: an app with unsaved work may have stopped it.");
  }
  const work = otherWork();
  if (work) {
    if (b.shutdown_state === 'waiting' && b.shutdown_why === work) return null;
    set({ shutdown_state: 'waiting', shutdown_at: null, shutdown_why: work });
    return tell ? null : `The Mac shuts down when nothing else works on it: ${work}`;
  }
  if (b.shutdown_state === 'waiting') {
    const when = new Date(Date.now() + WARN_MS).toISOString();
    set({ shutdown_state: 'warned', shutdown_at: when, shutdown_why: null });
    return say(`The Mac shuts down at ${clock(when)}. Tap to keep it on.`);
  }
  if (Date.now() < at) return null;
  if (Date.now() - at > LATE_MS + TICK_MS) { set({ shutdown_state: 'kept_on', shutdown_at: null, shutdown_why: 'It was asleep when it was time.' }); return null; }
  set({ shutdown_state: 'sent', shutdown_at: now() });
  console.log(`[batch] ${b.id}: shutting the Mac down`);
  void powerAction('shutdown').catch(e => {
    set({ shutdown_state: 'failed', shutdown_why: (e as Error).message });
    say("The Mac couldn't shut down after your batch. Tap to see why.");
  });
  return null;
}

/** The Mac stays on after all. */
function keepOn(why: string) {
  const b = toShutDown(); if (!b || b.shutdown_state === 'sent') return;
  setBatchRow(b.id, { shutdown_state: 'kept_on', shutdown_at: null, shutdown_why: why }); awake();
}

/** Shut the Mac down when this batch ends, or not. Off, after it has ended: the Mac stays on. */
export async function setShutdown(batchId: unknown, on: boolean) {
  const same = () => { const b = latest(); if (!b || (batchId !== undefined && b.id !== batchId)) throw new Error('this batch is gone'); return b; };
  if (same().status !== 'done' && on) await canShutDown();   // said now, while they may be at the Mac to allow it, not in the middle of the night
  const b = same();
  if (b.status !== 'done') setBatchRow(b.id, { shutdown: on ? 1 : 0 });
  else if (on) throw new Error('this batch has ended already. To shut the Mac down now, tap its status at the top.');
  else if (b.shutdown_state === 'sent') throw new Error('the Mac is already shutting down');
  else keepOn('You kept it on.');
  publish();
  return batchView();
}

/** DevOS has started again. The Mac too: it went down as asked, or someone turned it on meanwhile, and then it stays on. Only DevOS:
 *  they get the whole warning once more. */
export function shutdownAfterRestart(macStarted = Date.now() - uptime() * 1000) {
  const b = toShutDown(); if (!b) return;
  if (b.shutdown_state === 'sent') { if (macStarted > Date.parse(b.shutdown_at!)) setBatchRow(b.id, { shutdown_state: 'done' }); }
  else if (macStarted > Date.parse(b.ended_at!)) keepOn('It was restarted before it was time.');
  else setBatchRow(b.id, { shutdown_state: 'waiting', shutdown_at: null, shutdown_why: null });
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
  if (!n.task_id || ['failed', 'cut_off', 'not_started'].includes(n.state)) return n.state;
  const t = getTask(n.task_id); if (!t) return 'discarded';
  if (n.carry_on) return 'waiting_on';
  if (n.fit === 'clash' && ['done', 'failed', 'interrupted'].includes(t.status) && n.quiet) return 'needs_you';   // its own work is finished; it doesn't go with the others
  switch (t.status) {
    case 'queued': return 'queued';   // waits for room on the Mac
    case 'running': return 'running';
    case 'paused_offline': case 'paused': return 'waiting_on';
    case 'waiting_approval': case 'waiting_you': case 'needs_you': return 'needs_you';
    case 'interrupted': return n.state === 'parked' ? 'needs_you' : 'stopped';
    case 'done': { const r = reportOf(t.id); return r?.stands && r.finished !== 'yes' ? 'needs_you' : 'done'; }
    default: return t.status;   // failed, merged, discarded
  }
}

function noteView(n: Note, ns: Note[]) {
  const t = n.task_id ? getTask(n.task_id) : undefined, r = t ? reportOf(t.id) : null;
  const unasked = t ? (db.prepare("select data from events where task_id = ? and kind = 'batch_unasked' order by id").all(t.id) as { data: string }[]).flatMap(e => JSON.parse(e.data).questions as string[]) : [];
  const state = stateOf(n), after = ['queued', 'ready', 'unread'].includes(n.state) && !n.task_id ? waitsFor(n, ns) : null;
  const on = t ? (JSON.parse(t.builds_on ?? '[]') as { id: string }[]).map(u => byTask(u.id)?.title).filter(x => !!x) : [];
  return { id: n.idea_id, title: n.title, project: n.project, state, understood: n.understood, warning: n.warning, unread: n.unread, files: JSON.parse(n.files) as string[],
    after: after && { title: after.n.title, files: after.files }, builds_on: on, fit: t && alsoOf(t).length ? null : n.fit,   // its other copies weren't checked
    why: n.why ?? (n.fit === 'clash' && ['needs_you', 'stopped'].includes(state) ? n.fit_why : n.carry_on === 'fit' || (n.fit === 'fixing' && ['running', 'waiting_on'].includes(state)) ? `${n.fit_why}. Its build fits the two together.` : null) ?? (n.carry_on === 'limit' ? 'Cut off by your limit. It goes on when that resets.' : n.carry_on === 'restart' ? 'DevOS restarted. It goes on.' : n.carry_on === 'answered' ? 'You answered. It goes on as soon as there is a place.'
      : t?.status === 'needs_you' ? "It couldn't go on after the Mac was offline." : state === 'failed' ? String(t?.result ?? '').slice(0, 300) : null),
    asks: asksOf(n).map(approvalView),
    task_id: n.task_id, task_status: t?.status ?? null, needs: t ? openNeeds(t.id).map(x => x.title) : [],
    report: r ? { finished: r.finished, summary: r.summary, assumptions: r.assumptions, left: r.stands ? r.left : '' }
      : t?.status === 'done' ? { finished: null, summary: String(t.result ?? '').slice(0, 600), assumptions: [], left: '' } : null,
    unasked: r ? [] : unasked };
}

/** The batch being prepared or running, else the last one (null when there never was one), and the earlier ones with a report.
 *  `id`: one of those instead. */
export function batchView(id?: string) {
  const b = id ? db.prepare("select * from batches where id = ? and status != 'dropped'").get(id) as Batch | undefined : latest();
  const earlier = (db.prepare("select * from batches where status = 'done' and id != ? order by created_at desc, rowid desc limit 20").all(b?.id ?? '') as Batch[])
    .map(e => ({ id: e.id, started_at: e.started_at, ended_at: e.ended_at, counts: countsText(notesOf(e.id).map(stateOf)) }));
  return { batch: b ? viewOf(b) : null, earlier };
}
function viewOf(b: Batch) {
  const ns = notesOf(b.id), on = b.status === 'running' && !b.stopped, hold = on ? holdNow(b, ns) : null;
  // Why the next one isn't being built, when it isn't the batch's own two.
  const room = on && !hold && buildingNow(ns) < AT_ONCE && ns.some(n => n.carry_on || n.state === 'queued') ? noRoom(ns) : null;
  const left = b.status === 'draft' ? ns.filter(n => n.state !== 'blocked') : on ? ns.filter(n => ['running', 'queued', 'waiting_on'].includes(stateOf(n))) : [];
  const from = Math.max(Date.now(), Date.parse(b.start_at ?? '') || 0, Date.parse(hold?.until ?? '') || 0);
  return { shutdown: { on: !!b.shutdown, state: b.shutdown_state, at: b.shutdown_at, why: b.shutdown_why }, estimate: estimate(left, AT_ONCE, from),
    id: b.id, status: b.status, created_at: b.created_at, start_at: b.start_at, started_at: b.started_at, ended_at: b.ended_at, stopped: !!b.stopped,
    at_once: AT_ONCE, hold, room, waits: JSON.parse(b.log) as Wait[], notes: ns.map(n => noteView(n, ns)) };
}

let shown = '';
/** Tell the phone to look again when something it shows has changed. */
function publish() {
  // The clock times of a batch that hasn't started move by themselves: no reason to wake the phone, which asks when it opens the page.
  const view = batchView(), e = view.batch?.status === 'draft' ? view.batch.estimate : null;
  const v = JSON.stringify(e ? { ...view, batch: { ...view.batch, estimate: [e.minutes, e.limit] } } : view); if (v === shown) return;
  shown = v; const b = latest();
  emit(null, 'batch', { id: b?.id ?? null, status: b?.status ?? null });
}
let showing: NodeJS.Timeout | null = null;
const publishSoon = () => { showing ??= setTimeout(() => { showing = null; publish(); }, 300); };

/** Keep the Mac awake while a batch runs, its notes are being read, it is to start at a time they picked, or the Mac is to shut
 *  down after it (ADR 0007). */
const awake = () => setBatch(!!withStatus('running') || readers.size > 0 || !!withStatus('draft')?.start_at || !!toShutDown());

/** After a restart: notes half-read are read again, and builds it cut off go on in their own sessions. */
async function afterRestart() {
  const d = openBatch();
  if (d) for (const n of notesOf(d.id).filter(n => PRE.includes(n.state))) { if (n.state === 'reading') setNote(n, { state: 'waiting' }); askAgain(n, a => a.status === 'expired'); }   // the queue forgets what waits in it
  const b = withStatus('running'); if (!b) return;
  const cut = notesOf(b.id).filter(n => n.quiet && n.state === 'started' && n.task_id && !n.carry_on && ['interrupted', 'queued'].includes(getTask(n.task_id)!.status));
  if (b.stopped || !cut.length) return;
  const at = now(), log = JSON.parse(b.log) as Wait[]; if (log.at(-1)?.to === null) log.at(-1)!.to = at;
  setBatchRow(b.id, { log: JSON.stringify([...log, { kind: 'restart', from: at, to: at, why: 'DevOS restarted' }]) });
  for (const n of cut) {
    const t = getTask(n.task_id!)!;
    if (t.status === 'queued' && t.run_request) continue;   // the queue of ADR 0041 starts it, with what it was about to be told
    if (n.restarts >= MAX_RESTARTS) { setNote(n, { state: 'parked', why: `DevOS restarted ${n.restarts + 1} times while it worked, so it was set aside.` }); continue; }
    setNote(n, { restarts: n.restarts + 1 });
    if (t.session_id) { setNote(n, { carry_on: 'restart' }); continue; }
    // Cut off before Claude had begun: nothing to go on from, so it starts afresh in a new copy.
    try { await discard(t.id); setNote(n, { state: 'queued', task_id: null, quiet: 0 }); }
    catch (e) { setNote(n, { state: 'failed', why: `It couldn't start again after a restart: ${(e as Error).message.slice(0, 200)}` }); }
  }
}

export function startBatches() {
  subscribe(e => {
    if (e.kind === 'approval' && (e.data as any)?.note_id) { publishSoon(); if (withStatus('running')) pumpSoon(); return; }
    if (['idea', 'idea_removed', 'projects'].includes(e.kind)) { if (openBatch()) setTimeout(recheck, 50).unref(); return; }
    if (!e.task_id || !['task', 'limit_hit', 'resumed', 'stopped', 'need', 'batch_report'].includes(e.kind)) return;
    const n = byTask(e.task_id); if (!n) return;
    const d = e.data as any;
    // They took it over (a follow-up, or Stop): from here it's an ordinary build that asks and tells them.
    if (e.kind === 'resumed') setNote(n, { carry_on: null, why: null, state: 'started', ...(d.auto === false ? { quiet: 0, fit: n.fit === 'fixing' ? n.fit : null } : {}) });
    if (e.kind === 'stopped' && n.state !== 'parked') setNote(n, { quiet: 0 });
    const cut = e.kind === 'limit_hit' || (e.kind === 'task' && d.status === 'failed' && hitLimit(d.result));
    const b = withStatus('running');
    if (cut && n.quiet && n.state === 'started' && b?.id === n.batch_id && !b.stopped && getTask(e.task_id)?.session_id) {
      // At least 10 minutes, so a reset time already past can't make it try again and again.
      const until = d.resets_at ?? (n.carry_on ? b.limit_until : usedUp()?.resets_at ?? new Date(Date.now() + 30 * 60_000).toISOString());
      if (!n.carry_on) { setNote(n, { carry_on: 'limit' }); emit(e.task_id, 'paused', { reason: 'usage_limit' }); }
      setBatchRow(b.id, { limit_until: new Date(Math.max(Date.parse(until), Date.now() + 10 * 60_000)).toISOString() });
    }
    if (b?.id === n.batch_id || n.fit === 'fixing') pumpSoon();
    publishSoon();
  });
  shutdownAfterRestart();
  awake();
  void afterRestart().then(() => { readNext(); pump(); });
  setInterval(() => { pump(); try { shutdownNext(); } catch (e) { console.error(`[batch] ${(e as Error).stack}`); } }, TICK_MS).unref();
}
