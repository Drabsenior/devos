// Thought inbox and prompt router (milestone 3, ADR 0012). A thought typed (or, later, spoken) on the phone has no
// place yet; one Haiku call suggests where it goes: a new task in a known project, a follow-up to a recent task,
// a new project folder, or just a note. The router suggests; nothing starts until the developer picks.
// Every suggestion and the developer's choice are kept, to measure the router on real prompts (ADR 0012 decision 6).
import { query } from '@anthropic-ai/claude-agent-sdk';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { CLAUDE_BIN, PROJECTS_DIR, agentEnv } from './config.ts';
import { db, now, getTask, listTasks } from './db.ts';
import { emit } from './events.ts';
import { listProjects, startTask, resume } from './agent.ts';
import { identityEnv } from './review.ts';

db.exec(`
  create table if not exists projects (name text primary key, description text not null, updated_at text not null);
  create table if not exists inbox (
    id text primary key, text text not null, source text not null, status text not null,
    suggestion text, error text, chosen text, agreed integer, task_id text, cost_usd real,
    created_at text not null, updated_at text not null);
`);

export type InboxItem = { id: string; text: string; transcript?: string | null; clean?: string | null; source: string; status: string; suggestion: string | null; error: string | null;
  chosen: string | null; agreed: number | null; task_id: string | null; cost_usd: number | null; created_at: string; updated_at: string };
type Suggestion = { decision: 'new_task' | 'follow_up' | 'new_project' | 'note'; project: string; task_id: string; title: string; confidence: number; reason: string };

const get = (id: string) => db.prepare('select * from inbox where id = ?').get(id) as InboxItem | undefined;
export const listInbox = () => db.prepare("select * from inbox where status not in ('dismissed') order by created_at desc limit 100").all() as InboxItem[];
function update(id: string, f: Partial<InboxItem>) {
  const k = Object.keys(f);
  db.prepare(`update inbox set ${k.map(x => `${x} = ?`).join(', ')}, updated_at = ? where id = ?`).run(...k.map(x => (f as any)[x]), now(), id);
  const item = get(id)!; emit(null, 'inbox', item); return item;
}

// ---- Project descriptions: the router is only as good as these (ADR 0012 decision 4). ----

/** The developer's own description, else the README's first line, else package.json, else the tracked file names. */
export function describeProject(name: string): string {
  const saved = db.prepare('select description from projects where name = ?').get(name) as { description: string } | undefined;
  if (saved) return saved.description;
  const dir = `${PROJECTS_DIR}/${name}`;
  try {
    const line = readFileSync(`${dir}/README.md`, 'utf8').split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#') && !l.startsWith('!['));
    if (line) return line.slice(0, 200);
  } catch {}
  try { const d = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')).description; if (d) return String(d).slice(0, 200); } catch {}
  try {
    const files = execFileSync('git', ['-C', dir, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean).slice(0, 12);
    return files.length ? `(no description) files: ${files.join(', ')}` : '(empty project)';
  } catch { return '(no description)'; }
}
export function setProjectDescription(name: string, description: string) {
  if (!listProjects().includes(name)) throw new Error(`unknown project: ${name}`);
  db.prepare('insert into projects (name, description, updated_at) values (?, ?, ?) on conflict(name) do update set description = excluded.description, updated_at = excluded.updated_at')
    .run(name, description.trim().slice(0, 300), now());
}
export const projectsWithDescriptions = () => listProjects().map(name => ({ name, description: describeProject(name),
  own: !!db.prepare('select 1 from projects where name = ?').get(name) }));

// ---- The router: one Haiku call, no tools, structured output (spike 11: 20/20, median 3 s). ----

const SYSTEM = `You sort a developer's quick thought, jotted on their phone, before it reaches a coding agent.
Choose one decision:
- new_task: work for one of the known projects (set project to its exact name).
- follow_up: it continues one of the recent tasks (set task_id, and project to that task's project).
- new_project: code work that fits none of the known projects (set project to a short kebab-case folder name).
- note: not a request for a coding agent (an idea, a reminder, a question for later).
Set title to a short title (at most 8 words). Give confidence from 0 to 1 and a one-sentence reason.
Use only what the thought says; don't invent details.

When asked for clean_text: the thought is a transcript of the developer thinking out loud (filler, repeats, false starts,
misheard words). Rewrite it as what they meant, in their voice, ready for a coding agent or as a clear note:
- drop filler, repetition and abandoned starts; fix words that were clearly misheard, using the project names and recent tasks;
- keep every requirement, name, number and condition they gave; add nothing they didn't say;
- if they make several points, list them as short "- " lines;
- if a part stays unclear, keep your best reading and put "(?)" right after it.
Otherwise set clean_text to an empty string.`;
const schema = { type: 'object', additionalProperties: false, required: ['decision', 'project', 'task_id', 'title', 'confidence', 'reason', 'clean_text'], properties: {
  decision: { type: 'string', enum: ['new_task', 'follow_up', 'new_project', 'note'] }, project: { type: 'string' }, task_id: { type: 'string' },
  title: { type: 'string' }, confidence: { type: 'number' }, reason: { type: 'string' }, clean_text: { type: 'string' } } };

function context(text: string, clean: boolean): string {
  const recent = listTasks().filter(t => !['discarded'].includes(t.status)).slice(0, 8);
  return `Known projects:
${projectsWithDescriptions().map(p => `- ${p.name}: ${p.description}`).join('\n') || '(none)'}

Recent tasks (newest first):
${recent.map(t => `- ${t.id} [${t.project}, ${t.status}]: ${t.prompt.replace(/\s+/g, ' ').slice(0, 140)}`).join('\n') || '(none)'}

The thought${clean ? ' (a spoken memo: also give clean_text)' : ''}: "${text}"`;
}

/** Keep the router honest: a project or task it names must exist. */
function check(s: Suggestion): Suggestion {
  const projects = listProjects();
  if (s.decision === 'follow_up') {
    const t = getTask(s.task_id);
    if (!t) return { ...s, decision: projects.includes(s.project) ? 'new_task' : 'note', task_id: '', confidence: Math.min(s.confidence, 0.4), reason: `${s.reason} (the task it named doesn't exist)` };
    return { ...s, project: t.project };
  }
  if (s.decision === 'new_task' && !projects.includes(s.project)) return { ...s, decision: 'new_project', confidence: Math.min(s.confidence, 0.5) };
  if (s.decision === 'new_project') {
    const name = s.project.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'new-project';
    return projects.includes(name) ? { ...s, decision: 'new_task', project: name } : { ...s, project: name };
  }
  return { ...s, task_id: '' };
}

export async function route(id: string) {
  const item = get(id); if (!item) return;
  update(id, { status: 'routing', error: null });
  const clean = item.source === 'voice' && !!item.transcript && item.text === item.transcript;
  try {
    let res: any = null;
    for await (const m of query({ prompt: context(item.text, clean), options: { cwd: PROJECTS_DIR, pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'haiku',
      systemPrompt: SYSTEM, tools: [], settingSources: [], persistSession: false, maxTurns: 2, env: agentEnv(),
      outputFormat: { type: 'json_schema', schema } } as any })) if (m.type === 'result') res = m;
    const out = res?.structured_output as Suggestion | undefined;
    if (!out) throw new Error(res?.is_error ? String(res.result ?? 'router error').slice(0, 200) : 'the router gave no answer');
    const { clean_text, ...suggestion } = out as Suggestion & { clean_text?: string };
    const text = clean && clean_text?.trim() ? clean_text.trim() : item.text;
    update(id, { status: 'new', text, ...(clean && clean_text?.trim() ? { clean: text } : {}), suggestion: JSON.stringify(check(suggestion as Suggestion)), cost_usd: (item.cost_usd ?? 0) + (res.total_cost_usd ?? 0) });   // adds to transcription
  } catch (e) {
    update(id, { status: 'new', error: `Couldn't sort this automatically: ${(e as Error).message}`.slice(0, 300) });
  }
}

export function addThought(text: string, source: 'typed' | 'voice' = 'typed'): InboxItem {
  const t = text.trim(); if (!t) throw new Error('empty thought'); if (t.length > 4000) throw new Error('thought too long');
  const id = randomBytes(4).toString('hex'); const at = now();
  db.prepare('insert into inbox (id, text, source, status, created_at, updated_at) values (?, ?, ?, ?, ?, ?)').run(id, t, source, 'routing', at, at);
  const item = get(id)!; emit(null, 'inbox', item);
  void route(id);
  return item;
}

// ---- Acting on a thought: always the developer's choice. ----

type Choice = { action: 'start' | 'queue' | 'follow_up' | 'new_project' | 'note' | 'dismiss'; project?: string; task_id?: string; queue?: boolean };

/** A new, empty git repo in the projects folder, so a new idea gets its own place (spike 11's "new folder"). */
function createProject(name: string, title: string) {
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(name)) throw new Error('project names are lowercase letters, digits and dashes');
  const dir = `${PROJECTS_DIR}/${name}`;
  if (existsSync(dir)) throw new Error(`${name} already exists`);
  mkdirSync(dir);
  writeFileSync(`${dir}/README.md`, `# ${name}\n\n${title}\n`);
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', dir, 'add', 'README.md']);
  execFileSync('git', ['-C', dir, 'commit', '-q', '--no-verify', '-m', 'Start project (DevOS)'], { env: { ...process.env, ...identityEnv(dir) } });
}

/** What the agent receives: the thought, and for a memo whose words were cleaned up, the exact words too. */
function promptOf(item: InboxItem): string {
  return item.transcript && item.transcript !== item.text
    ? `${item.text}\n\n(From a voice memo. Exact words: "${item.transcript}")` : item.text;
}

export function act(id: string, c: Choice): InboxItem {
  const item = get(id); if (!item) throw new Error('no such thought');
  if (!['new', 'note'].includes(item.status)) throw new Error(`this thought is already ${item.status}`);
  if (!item.text.trim() && c.action !== 'dismiss') throw new Error('there is no text yet: transcribe it first');
  const s: Suggestion | null = item.suggestion ? JSON.parse(item.suggestion) : null;
  // Did the developer take the suggestion? Dismissing counts as disagreeing, unless the router said "note".
  const decided: string = c.action === 'start' || c.action === 'queue' ? 'new_task' : c.action === 'dismiss' ? 'note' : c.action;
  const agreed = s ? Number(s.decision === decided && (decided === 'note' || (s.project === c.project && (decided !== 'follow_up' || s.task_id === c.task_id)))) : null;
  const record = { chosen: JSON.stringify(c), agreed };
  if (c.action === 'dismiss') return update(id, { status: 'dismissed', ...record });
  if (c.action === 'note') return update(id, { status: 'note', ...record });
  if (c.action === 'follow_up') {
    const t = resume(String(c.task_id ?? ''), promptOf(item));
    return update(id, { status: 'sent', task_id: t.id, ...record });
  }
  if (c.action === 'new_project') {
    createProject(String(c.project ?? ''), s?.title ?? item.text.slice(0, 80));
    const t = startTask(String(c.project), promptOf(item), !!c.queue);
    return update(id, { status: 'sent', task_id: t.id, ...record });
  }
  const t = startTask(String(c.project ?? ''), promptOf(item), c.action === 'queue');
  return update(id, { status: 'sent', task_id: t.id, ...record });
}

/** Fix a thought's words (a misheard memo, a typo) and sort it again. A memo's original transcript stays in `transcript`. */
export function editThought(id: string, text: string): InboxItem {
  const item = get(id); if (!item) throw new Error('no such thought');
  if (!['new', 'note'].includes(item.status)) throw new Error(`this thought is already ${item.status}`);
  const t = text.trim(); if (!t) throw new Error('empty thought'); if (t.length > 4000) throw new Error('thought too long');
  const updated = update(id, { text: t, error: null });
  void route(id);
  return updated;
}

/** How often the developer took the router's suggestion (ADR 0012's shadow mode). */
export function routerStats() {
  const r = db.prepare('select count(*) n, sum(agreed) ok from inbox where agreed is not null').get() as { n: number; ok: number | null };
  return { decided: r.n, agreed: r.ok ?? 0 };
}
