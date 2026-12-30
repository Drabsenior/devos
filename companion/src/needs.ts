// Things only the developer can do, asked for while Claude keeps working (asked for 2026-12-22): connect the phone for
// wireless debugging, create a database, enable something in a console, a value for an environment variable, a test
// account's name. Claude asks with request_from_developer as soon as it knows it will need one; the phone shows it at
// once (a push, Home's "Needs you", the task page) and the developer does it while the code is being written.
// Answers reach Claude at its next step (a PostToolUse hook) or before it stops (a Stop hook): it isn't stopped.
// A run that ends with requests still open waits ('waiting_you') and carries on by itself when the last is answered.
// An environment variable's value goes straight into the project's .env file: Claude is told it's set, never what it is,
// and the value is stored nowhere else (not in the database, the events or the logs).
// A piece of information that can be answered by choosing has buttons (ADR 0040): Claude's own, or found by findOptions.
// Questions about what to build still go through AskUserQuestion, as always.
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { db, inBatch, now, getTask } from './db.ts';
import { emit } from './events.ts';
import { notify } from './push.ts';
import { repoDir } from './folders.ts';
import { answersSchema, asOptions, findOptions, optionsTool, OPTIONS_TOOL, TUNE_TOOL, type Option } from './options.ts';
import { reportTool, REPORT_TOOL } from './batchrules.ts';
import { recordTools, RECORD_TOOLS } from './knowledge.ts';
import { tuneTool } from './tune.ts';

db.exec(`create table if not exists task_needs (id text primary key, task_id text not null, kind text not null, title text not null,
  steps text not null default '', env_name text, env_file text, status text not null, note text, created_at text not null,
  answered_at text, delivered_at text)`);
if (!(db.prepare('select * from pragma_table_info(?)').all('task_needs') as { name: string }[]).some(c => c.name === 'options'))
  db.exec('alter table task_needs add column options text');   // the answers to choose from (JSON list, options.ts)

export type NeedKind = 'do' | 'env' | 'info';
export type Need = { id: string; task_id: string; kind: NeedKind; title: string; steps: string; env_name: string | null; env_file: string | null;
  status: 'open' | 'done' | 'skipped'; note: string | null; created_at: string; answered_at: string | null; delivered_at: string | null; options: string | null };

const MAX_OPEN = 10;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const ENV_FILE = /^\.env[A-Za-z0-9._-]{0,40}$/;   // a .env file at the top of the project: .env, .env.local, .env.development…

const get = (id: string) => db.prepare('select * from task_needs where id = ?').get(id) as Need | undefined;
export const needsOf = (taskId: string) => db.prepare('select * from task_needs where task_id = ? order by created_at').all(taskId) as Need[];
export const openNeeds = (taskId: string) => needsOf(taskId).filter(n => n.status === 'open');
/** What the phone shows: every open request, and the ones answered in the last day. */
export function listNeeds() {
  const since = new Date(Date.now() - 86_400_000).toISOString();
  return (db.prepare(`select n.*, t.project from task_needs n join tasks t on t.id = n.task_id
    where n.status = 'open' or n.answered_at > ? order by n.created_at`).all(since) as (Need & { project: string })[]).map(n => ({ ...n, options: choices(n) }));
}
const choices = (n: Need) => JSON.parse(n.options ?? '[]') as Option[];
const view = (n: Need) => ({ ...n, options: choices(n), project: getTask(n.task_id)?.project ?? null });

/** Claude asks. The same open request asked twice (same title or same variable) is the one request. */
export function addNeed(taskId: string, a: { kind: string; title: string; steps?: string; env_name?: string; env_file?: string; options?: { label: string; send?: string }[] }): Need {
  const kind = (['do', 'env', 'info'].includes(a.kind) ? a.kind : 'do') as NeedKind;
  const title = String(a.title ?? '').trim().slice(0, 160); if (!title) throw new Error('say what you need in the title');
  const envName = kind === 'env' ? String(a.env_name ?? '').trim() : null;
  if (kind === 'env' && !ENV_NAME.test(envName!)) throw new Error('env_name must be a variable name like MONGODB_URI');
  const envFile = kind === 'env' ? (String(a.env_file ?? '').trim() || '.env') : null;
  if (kind === 'env' && !ENV_FILE.test(envFile!)) throw new Error('env_file must be a .env file at the top of the project, like .env or .env.local');
  if (a.options?.length && kind !== 'info') throw new Error('options go with kind "info": a question they answer by choosing');
  const options = asOptions([{ options: a.options ?? [] }]);
  if (a.options?.length && !options.length) throw new Error('give at least two different answers in options, or none');
  const open = openNeeds(taskId);
  const same = open.find(n => n.title.toLowerCase() === title.toLowerCase() || (envName && n.env_name === envName && n.env_file === envFile));
  if (same) return same;
  if (open.length >= MAX_OPEN) throw new Error(`there are already ${MAX_OPEN} open requests: wait for some of them first`);
  const n: Need = { id: randomBytes(4).toString('hex'), task_id: taskId, kind, title, steps: String(a.steps ?? '').trim().slice(0, 3000),
    env_name: envName, env_file: envFile, status: 'open', note: null, created_at: now(), answered_at: null, delivered_at: null,
    options: options.length ? JSON.stringify(options) : null };
  db.prepare(`insert into task_needs (id, task_id, kind, title, steps, env_name, env_file, status, created_at, options)
    values (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`).run(n.id, taskId, kind, n.title, n.steps, envName, envFile, n.created_at, n.options);
  emit(taskId, 'need', view(n));
  const project = getTask(taskId)?.project ?? '';
  void notify(`Claude needs you · ${project}`, title, { task_id: taskId, need_id: n.id }, `need-${n.id}`, true).catch(() => {});
  return n;
}

/** A question sent without its answers: when it names choices, they become buttons a moment later. Typing works meanwhile. */
export async function addChoices(id: string) {
  const n = get(id); if (!n || n.kind !== 'info' || n.options) return;
  const found = await findOptions(`${n.title}${/[?？፧؟]\s*$/.test(n.title) ? '' : '?'}\n\n${n.steps}`);
  if (!found.length || get(id)?.status !== 'open') return;
  db.prepare('update task_needs set options = ? where id = ?').run(JSON.stringify(found), id);
  emit(n.task_id, 'need', view(get(id)!));
}

/** What Claude is told about an answer: for a variable, only that it's set. */
function said(n: Need): string {
  const note = n.note ? ` They said: "${n.note}"` : '';
  const what = n.status === 'skipped' ? `the developer can't do this one.${note} Work around it, or say what's blocked.`
    : n.kind === 'env' ? `${n.env_name} is now set in ${n.env_file}, which DevOS keeps out of git (git ignores it here).${note} You can't read its value (secrets stay unread); the code can.`
    : n.kind === 'info' ? `they answered: "${n.note ?? ''}"`
    : `done.${note}`;
  return `Request ${n.id} "${n.title}": ${what}`;
}

export const undeliveredCount = (taskId: string) => (db.prepare("select count(*) n from task_needs where task_id = ? and status != 'open' and delivered_at is null").get(taskId) as { n: number }).n;

/** Answers Claude hasn't been told yet, as one message; marks them told. '' when there are none. */
export function undelivered(taskId: string): string {
  const ns = db.prepare("select * from task_needs where task_id = ? and status != 'open' and delivered_at is null order by answered_at").all(taskId) as Need[];
  if (!ns.length) return '';
  const at = now();
  for (const n of ns) db.prepare('update task_needs set delivered_at = ? where id = ?').run(at, n.id);
  const open = openNeeds(taskId).length;
  return `From the developer, through DevOS:\n${ns.map(n => `- ${said(n)}`).join('\n')}${open ? `\n(${open} of your requests still open.)` : ''}`;
}

/** Hooks for a task's run: answers arrive after any tool call, and before Claude stops (then it carries on). */
export function deliverHook(taskId: string, event: 'PostToolUse' | 'Stop') {
  return async () => {
    const text = undelivered(taskId);
    return text ? { hookSpecificOutput: { hookEventName: event, additionalContext: text } } : {};
  };
}

/** The record a build belongs to: its note's or activity's, or the build itself (knowledge.ts). */
export function ownRecord(taskId: string): string {
  const of = (table: string) => db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(table)
    ? (db.prepare(`select id from ${table} where task_id = ?`).get(taskId) as { id: string } | undefined)?.id : undefined;
  const note = of('ideas'), act = note ? undefined : of('activities');
  return note ? `note:${note}` : act ? `activity:${act}` : `build:${taskId}`;
}

/** Claude's tools in a build: these requests, buttons for the question it ends with (options.ts), and DevOS's records. */
export function needTools(taskId: string) {
  const list = () => {
    const ns = needsOf(taskId);
    if (!ns.length) return 'No requests sent yet.';
    return ns.map(n => n.status === 'open' ? `Request ${n.id} "${n.title}": still open.` : said(n)).join('\n');
  };
  return createSdkMcpServer({ name: 'devos', version: '1.0.0', tools: [
    tool('request_from_developer',
      'Ask the developer for something only they can do, so they do it while you keep working: connect a device (e.g. the phone for ' +
      'wireless debugging), create a database or an account, enable something in a console, give a value for an environment variable ' +
      '(kind "env": they type it on their phone and DevOS writes it into the .env file; you are told it is set, never the value), or ' +
      'give a piece of information (kind "info": a database name, which test account to use; with "options" when they can choose the answer). It returns at once; you are told ' +
      "when they've done it at your next step. Ask as early as you can. Questions about what to build go through AskUserQuestion instead.",
      {
        kind: z.enum(['do', 'env', 'info']).describe('"do": something for them to do, then tap Done. "env": a value for an environment variable. "info": a short answer you need.'),
        title: z.string().describe('What you need, in a few plain words, e.g. "Create a MongoDB database for the app"'),
        steps: z.string().describe('How to do it, as short numbered steps they can follow from their phone or Mac. For "env": where to find the value.'),
        env_name: z.string().optional().describe('For "env": the variable name, e.g. MONGODB_URI'),
        env_file: z.string().optional().describe('For "env": which .env file at the top of the project; .env when left out'),
        options: answersSchema.optional().describe('For "info": the answers they can choose from, shown as buttons so they needn\'t type. Always give them for a yes or no, or when you know the likely answers. Leave out only when the answer can\'t be known, such as a password or a name'),
      },
      async a => {
        try {
          const n = addNeed(taskId, a);
          if (n.kind === 'info' && !n.options) void addChoices(n.id).catch(() => {});
          return { content: [{ type: 'text' as const, text: `Sent to the developer's phone as request ${n.id}. Keep working on everything that doesn't depend on it: ` +
            "you'll be told at your next step when they've done it, or call check_requests. If you can't go further without it, end your " +
            "turn saying what you're waiting for: DevOS carries on with you when they're done." }] };
        } catch (e) { return { content: [{ type: 'text' as const, text: `Not sent: ${(e as Error).message}` }], isError: true }; }
      }),
    optionsTool(options => emit(taskId, 'options', { options })),
    tuneTool({ task_id: taskId }, () => getTask(taskId)?.project ?? null, () => { const t = getTask(taskId); return t?.worktree ?? t?.folder ?? null; }),
    ...(inBatch(taskId) ? [reportTool(taskId)] : []),
    tool('check_requests', 'Where your requests to the developer stand.', {}, async () => ({ content: [{ type: 'text' as const, text: list() }] })),
    ...recordTools(ownRecord(taskId)),
  ] });
}
export const NEED_TOOLS = ['mcp__devos__request_from_developer', 'mcp__devos__check_requests', OPTIONS_TOOL, TUNE_TOOL, REPORT_TOOL, ...RECORD_TOOLS];

/** Told to every task: ask early for what only the developer can do. */
export const NEEDS_RULES = `Things only the developer can do (connect a device such as their phone for wireless debugging, create a database or an account, enable something in a console, give an API key or another value for an environment variable, tell you which test account or data to use): ask for each with the devos request_from_developer tool as soon as you know you'll need it, ideally before you start coding, so they can do it while you work. Don't wait until the end to mention them. Then carry on with everything that doesn't depend on them. For an environment variable use kind "env" with its name: they type the value on their phone and DevOS writes it into the .env file; you never see it. For kind "info", give the answers they can choose from as options whenever there are any: they show as buttons. If you reach a step you can't do without an open request, end your turn saying what you're waiting for: DevOS carries on with you when they're done. Questions about what to build still go through AskUserQuestion as usual. Never ask them whether code work is done or whether you should check it: check it. When something is left to try by hand, say what you tested yourself and ask how they want to test the rest, with the ways as answers.`;

// ---- The developer answers (from the phone) ----

/** Put NAME=value into a .env file, replacing the line if it's there; the file is kept out of git (locally) and private. */
function writeEnv(dir: string, file: string, name: string, value: string) {
  const path = join(dir, file);
  const line = `${name}=${/^[A-Za-z0-9_./:@%+,=-]*$/.test(value) ? value : `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`}`;
  const had = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const lines = had ? had.replace(/\n$/, '').split('\n') : [];
  const at = lines.findIndex(l => new RegExp(`^\\s*(export\\s+)?${name}\\s*=`).test(l));
  if (at >= 0) lines[at] = line; else lines.push(line);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.join('\n')}\n`, { mode: 0o600 }); chmodSync(path, 0o600);
  keepOutOfGit(dir, file);
}

/** Make sure git never picks the file up: when it isn't ignored already, add it to the repository's local exclude list
 *  (.git/info/exclude: not a tracked file, so the project's own .gitignore isn't changed). */
function keepOutOfGit(dir: string, file: string) {
  try { execFileSync('git', ['-C', dir, 'check-ignore', '-q', file], { stdio: 'ignore' }); return; } catch { /* not ignored, or not a repo */ }
  try {
    const ex = execFileSync('git', ['-C', dir, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim();
    const path = ex.startsWith('/') ? ex : join(dir, ex);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `\n# DevOS: a value you gave on the phone; never committed\n/${file}\n`);
  } catch { /* not a git repository: nothing commits it */ }
}

const hasVar = (dir: string, file: string, name: string) => {
  try { return new RegExp(`^\\s*(export\\s+)?${name}\\s*=\\s*\\S`, 'm').test(readFileSync(join(dir, file), 'utf8')); } catch { return false; }
};

/** Where a task's .env lives: its own folder, and for a build in its own copy also the project's checkout (so the value
 *  is there after the merge, and for the next build). */
function envDirs(taskId: string): string[] {
  const t = getTask(taskId); if (!t) return [];
  const own = t.worktree ?? t.folder;
  const repo = t.worktree ? repoDir(t.project) : null;
  return [own, repo].filter((d): d is string => !!d && existsSync(d));
}

/** Done, can't, a variable's value (or "I added it myself"), or a short answer. */
export function answerNeed(id: string, b: { action?: unknown; note?: unknown; value?: unknown }): Need {
  const n = get(id); if (!n) throw new Error('no such request');
  if (n.status !== 'open') throw new Error('this request is already answered');
  const action = String(b.action ?? '');
  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 20_000) : null;
  let status: 'done' | 'skipped' = 'done';
  if (action === 'skip') status = 'skipped';
  else if (n.kind === 'env') {
    const dirs = envDirs(n.task_id); if (!dirs.length) throw new Error("the task's folder is gone");
    const value = typeof b.value === 'string' ? b.value : '';
    if (action === 'value') {
      if (!value.trim()) throw new Error('type the value first');
      for (const d of dirs) writeEnv(d, n.env_file!, n.env_name!, value.trim());
    } else if (action === 'added') {   // they put it in the file themselves: check it's there (the value isn't read out)
      const where = dirs.find(d => hasVar(d, n.env_file!, n.env_name!));
      if (!where) throw new Error(`${n.env_name} isn't in ${n.env_file} yet`);
      const v = readFileSync(join(where, n.env_file!), 'utf8').match(new RegExp(`^\\s*(?:export\\s+)?${n.env_name}\\s*=(.*)$`, 'm'))?.[1] ?? '';
      for (const d of dirs) if (d !== where && !hasVar(d, n.env_file!, n.env_name!)) writeEnv(d, n.env_file!, n.env_name!, v.trim().replace(/^"(.*)"$/, '$1'));
    } else throw new Error('give the value, or say you added it');
  } else if (n.kind === 'info') {
    if (action !== 'answer' || !note) throw new Error('type your answer');
  } else if (action !== 'done') throw new Error('unknown answer');
  db.prepare('update task_needs set status = ?, note = ?, answered_at = ? where id = ?').run(status, note, now(), id);
  const done = get(id)!;
  emit(n.task_id, 'need', view(done));
  carryOn(n.task_id);
  return done;
}

/** The task was marked done: what it still asked for isn't needed any more. */
export function skipNeeds(taskId: string) {
  for (const n of openNeeds(taskId)) {
    db.prepare("update task_needs set status = 'skipped', note = 'Marked done', answered_at = ? where id = ?").run(now(), n.id);
    emit(taskId, 'need', view(get(n.id)!));
  }
}

/** What a task that waited for the developer is told once everything is answered; marks the answers told. */
export const answeredMessage = (taskId: string) =>
  `${undelivered(taskId)}\n\nEverything you asked the developer for is answered. Carry on: do the steps that needed it (and the checks that depend on it), then finish.`;

/** A task that stopped to wait for the developer carries on when the last request is answered. */
function carryOn(taskId: string) {
  const t = getTask(taskId);
  if (!t || t.status !== 'waiting_you' || openNeeds(taskId).length) return;
  if (inBatch(taskId)) return;   // its batch carries it on, when there is a place for it (batch.ts)
  void import('./agent.ts').then(m => m.resume(taskId, answeredMessage(taskId)))
    .catch(e => emit(taskId, 'error', { message: `couldn't carry on: ${(e as Error).message}` }));
}
