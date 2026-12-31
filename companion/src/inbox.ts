// Thought inbox and prompt router (milestone 3, ADR 0012). A thought typed (or, later, spoken) on the phone has no
// place yet; one Haiku call suggests where it goes: a new task in a known project, a follow-up to a recent task,
// a new project folder, or just a note. The router suggests; nothing starts until the developer picks.
// Every suggestion and the developer's choice are kept, to measure the router on real prompts (ADR 0012 decision 6).
import { refsSoon } from './refs.ts';
import { vocabulary, recentThreads } from './vocab.ts';
import { soundsText, learnFromEdit } from './heard.ts';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { CLAUDE_BIN, PROJECTS_DIR, agentEnv } from './config.ts';
import { db, now, getTask, listTasks, updateTask } from './db.ts';
import { checkpoint, type Point } from './review.ts';
import { added, giveUp, halt, inTurn, putBack } from './takeback.ts';
import { emit } from './events.ts';
import { listProjects, startTask, startInFolder, resume } from './agent.ts';
import { joinFiles, splitFiles } from './files.ts';
import { basedOnText, codeOf, createProject } from './newproject.ts';
import { allProjects, hasCode, projectName, createIdea, appendToIdea, addToIdea, updateIdea, getIdea, listIdeas, GENERAL, NOTE_MAX } from './ideas.ts';
import { linkedShort, repoDir, worksHere, bypassOn, envOn } from './folders.ts';
import { sessionFolders } from './context.ts';
import { homedir } from 'node:os';

db.exec(`
  create table if not exists projects (name text primary key, description text not null, updated_at text not null);
  create table if not exists inbox (
    id text primary key, text text not null, source text not null, status text not null,
    suggestion text, error text, chosen text, agreed integer, task_id text, cost_usd real,
    created_at text not null, updated_at text not null);
`);
{
  const ic = new Set((db.prepare('pragma table_info(inbox)').all() as { name: string }[]).map(c => c.name));
  if (!ic.has('idea_id')) db.exec('alter table inbox add column idea_id text');
  if (!ic.has('ask')) db.exec('alter table inbox add column ask integer not null default 0');   // "Ask Claude" when jotting
  if (!ic.has('chat_id')) db.exec('alter table inbox add column chat_id text');                  // its conversation
  if (!ic.has('client_id')) db.exec('alter table inbox add column client_id text');               // the phone's id for a note or recording: sent again, it isn't saved twice
  if (!ic.has('hold')) db.exec('alter table inbox add column hold integer not null default 0');   // from the + sheet: suggest, then wait for a tap
}

export type InboxItem = { id: string; text: string; transcript?: string | null; clean?: string | null; source: string; status: string; suggestion: string | null; error: string | null;
  chosen: string | null; agreed: number | null; task_id: string | null; idea_id?: string | null; cost_usd: number | null; created_at: string; updated_at: string;
  ask?: number; chat_id?: string | null; hold?: number };
type Suggestion = { decision: 'idea' | 'new_task' | 'follow_up' | 'new_project' | 'note'; project: string; task_id: string; title: string; confidence: number; reason: string; duplicate_of: string;
  urgency?: string;
  /** It describes an app or codebase of its own: a name for it, and the known project it takes after ('' when neither). */
  new_name?: string; based_on?: string };

const get = (id: string) => db.prepare('select * from inbox where id = ?').get(id) as InboxItem | undefined;
export const listInbox = () => db.prepare("select * from inbox where status != 'dismissed' and not (status = 'filed' and updated_at < ?) order by created_at desc limit 100")
  .all(new Date(Date.now() - 3_600_000).toISOString()) as InboxItem[];
function update(id: string, f: Partial<InboxItem>) {
  const k = Object.keys(f);
  db.prepare(`update inbox set ${k.map(x => `${x} = ?`).join(', ')}, updated_at = ? where id = ?`).run(...k.map(x => (f as any)[x]), now(), id);
  const item = get(id)!; emit(null, 'inbox', item); return item;
}

// ---- Project descriptions: the router is only as good as these (ADR 0012 decision 4). ----

/** The developer's own description, else the README's first line, else package.json, else the tracked file names. */
export function describeProject(name: string): string {
  const saved = db.prepare('select description from projects where name = ?').get(name) as { description: string } | undefined;
  if (saved?.description) return saved.description;
  if (!hasCode(name)) return '(ideas only, no description yet)';
  const dir = repoDir(name)!;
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
  if (!allProjects().includes(name)) throw new Error(`unknown project: ${name}`);
  db.prepare('insert into projects (name, description, updated_at) values (?, ?, ?) on conflict(name) do update set description = excluded.description, updated_at = excluded.updated_at')
    .run(name, description.trim().slice(0, 300), now());
}
/** Every project to move a note or thread to (the phone's picker): the linked ones with their folder; the ones only known
 *  from Claude Code sessions (folders that aren't git repositories, or are under Downloads) with where they ran; and
 *  the ideas-only ones. */
export function projectsToPick(): { name: string; folder: string | null; kind: 'linked' | 'sessions' | 'ideas' | 'general'; more: number }[] {
  const short = (f: string) => f.startsWith(homedir() + '/') ? `~${f.slice(homedir().length)}` : f;
  const names = [...new Set([...allProjects(), ...sessionProjects()])].filter(n => n !== GENERAL).sort();
  return [...names.map(name => {
    const linked = linkedShort(name) ?? (repoDir(name) ? short(repoDir(name)!) : null);
    if (linked) return { name, folder: linked, kind: 'linked' as const, more: 0 };
    const s = sessionFolders(name);
    if (s.length) return { name, folder: short(s[0]), kind: 'sessions' as const, more: s.length - 1 };
    return { name, folder: null, kind: 'ideas' as const, more: 0 };
  }), { name: GENERAL, folder: null, kind: 'general' as const, more: 0 }];
}

/** Projects known only from the developer's Claude Code sessions: no DevOS link, so notes only (no tasks from here). */
export function sessionProjects(): string[] {
  const linked = new Set(listProjects());
  return (db.prepare('select distinct project from threads where moved_from is null and cwd is not null').all() as { project: string }[])
    .map(r => r.project).filter(p => p !== GENERAL && !linked.has(p) && sessionFolders(p).length > 0);
}

export const projectsWithDescriptions = () => allProjects().map(name => ({ name, description: describeProject(name), has_code: hasCode(name), folder: linkedShort(name), works: worksHere(name), bypass: bypassOn(name), env: envOn(name),
  own: !!(db.prepare('select description from projects where name = ?').get(name) as { description: string } | undefined)?.description }));

// ---- The router: one Haiku call, no tools, structured output (spike 11: 20/20, median 3 s). ----

const SYSTEM = `You sort a developer's quick thought, jotted on their phone, before it reaches a coding agent.
The developer works on many projects at once and mostly jots down ideas to keep, not work to start now.
Choose one decision:
- idea: an idea, plan, feature, fix or question about a project, to keep for later. Choose this unless they clearly ask
  for work to start now. Set project to the project it is about: a known name, or a short kebab-case name if it is about
  a project that isn't listed.
- new_task: they clearly want a coding agent to do it now, in a known project marked "code here" (set project to its exact name).
- follow_up: they want to continue one of the recent tasks now (set task_id, and project to that task's project).
- new_project: they want a coding agent to start a brand-new codebase now (set project to a short kebab-case folder name).
- note: about no project at all (a personal reminder, a general question).
Separately from the decision, say whether the thought describes an app, site or service of its own that doesn't exist yet
(even as an idea for later): "a small app for my agents", "a mobile version of the portal", "a new landing site for drivers".
Then set new_name to a short kebab-case name for it, in the style of the known projects' names, and based_on to the exact
name of the known project it takes after, replicates or belongs with ("" if none). A web app and a phone app are different
codebases. A feature, page, screen, setting or fix inside an existing project is not one: leave both "".
If the thought repeats or adds to one of the open ideas listed, set duplicate_of to that idea's id; otherwise "".
Set urgency to how soon they should be reminded: "today" (a deadline today, something broken for users, "urgent", "asap"),
"week" (soon, this week, a bug or fix that matters), "month" (a normal feature or plan), "someday" ("would be nice", "maybe",
"one day"). When unsure, "month".
Set kind to what the thought is: "brainstorm" (thinking aloud, exploring, several loose ideas), "idea" (one small feature
or improvement to keep), "plan" (something bigger to design or build that's still being worked out: several parts, steps
or open questions), "task" (concrete work that could be started), "fix" (something broken to repair), "question" (they want an answer).
Set title to a short title (at most 8 words). Give confidence from 0 to 1 and a one-sentence reason.
Set answer_now to true when the thought asks something they want answered or thought through ("what's the best way to…",
"should I…?", "how would I…", "is it worth…", "help me figure out…"); false for a plain idea, plan, task or reminder.
Use only what the thought says; don't invent details.

When asked for clean_text: the thought is a transcript of the developer thinking out loud (filler, repeats, false starts,
misheard words). Rewrite it as what they meant, in their voice, ready for a coding agent or as a clear note:
- drop filler, repetition and abandoned starts; fix words that were clearly misheard, using the project names, the names and
  terms they use (spell them exactly as listed: "Telebirr" not "tele bear"), their recent threads and recent tasks;
- when they clearly mean one of their projects or threads in other words ("the passenger app", "that health check thing"),
  keep their words and add the exact name once in brackets, e.g. "the passenger app [taxi-pay-passenger-app]";
- keep every requirement, name, number and condition they gave; add nothing they didn't say;
- if they make several points, list them as short "- " lines;
- if a part stays unclear, keep your best reading and put "(?)" right after it.
When asked for fixed_text: the thought was typed quickly on a phone. Fix only spelling mistakes and clearly wrong words
(typos, autocorrect slips, a word that sounds like the meant one: "future" for "feature" in a sentence about software),
using the project names. Keep their wording, order and tone; don't rephrase, shorten or add anything. If nothing needs
fixing, return the thought unchanged.
Otherwise set clean_text to an empty string.`;
const schema = { type: 'object', additionalProperties: false, required: ['decision', 'project', 'task_id', 'title', 'confidence', 'reason', 'duplicate_of', 'urgency', 'clean_text', 'answer_now', 'kind', 'new_name', 'based_on'], properties: {
  new_name: { type: 'string' }, based_on: { type: 'string' },
  answer_now: { type: 'boolean' },
  kind: { type: 'string', enum: ['brainstorm', 'idea', 'plan', 'task', 'fix', 'question'] },
  urgency: { type: 'string', enum: ['today', 'week', 'month', 'someday'] },
  decision: { type: 'string', enum: ['idea', 'new_task', 'follow_up', 'new_project', 'note'] }, project: { type: 'string' }, task_id: { type: 'string' },
  title: { type: 'string' }, confidence: { type: 'number' }, reason: { type: 'string' }, duplicate_of: { type: 'string' }, clean_text: { type: 'string' } } };

/** Notes they moved to another project after it was guessed: similar project names are easy to mix up. */
export function movedNotes(): string {
  const m = db.prepare(`select title, from_project, to_project from project_moves where kind = 'note' order by at desc limit 12`).all() as
    { title: string | null; from_project: string | null; to_project: string }[];
  return m.length ? `\nNotes they moved to the right project after it was guessed (learn from these: similar names are easy to mix up):
${m.map(x => `- "${x.title ?? ''}": not ${x.from_project}, but ${x.to_project}`).join('\n')}
` : '';
}

function context(text: string, clean: boolean, files: string[] = []): string {
  const recent = listTasks().filter(t => !['discarded'].includes(t.status)).slice(0, 8);
  const open = listIdeas().filter(i => i.kind !== 'reminder' && ['idea', 'building', 'built'].includes(i.status) && !i.in_done).slice(0, 60);
  const fromSessions = projectsToPick().filter(p => p.kind === 'sessions');
  return `Known projects:
${projectsWithDescriptions().map(p => `- ${p.name} (${p.has_code ? 'code here' : 'ideas only'}): ${p.description}`).join('\n') || '(none)'}
${fromSessions.length ? `
More projects they work on in Claude Code (not linked to DevOS, so notes only: use these exact names, never a new one for them):
${fromSessions.map(p => `- ${p.name} (${p.folder})`).join('\n')}
` : ''}
Open ideas (newest first):
${open.map(i => `- ${i.id} [${i.project}]: ${i.title}`).join('\n') || '(none)'}
${movedNotes()}
Recent tasks (newest first):
${recent.map(t => `- ${t.id} [${t.project}, ${t.status}]: ${t.prompt.replace(/\s+/g, ' ').slice(0, 140)}`).join('\n') || '(none)'}
${clean ? `
What they've been working on lately (open threads, newest first):
${recentThreads(30) || '(none)'}

Names and terms they use, as they spell them:
${vocabulary(220).join(', ')}

${soundsText()}` : ''}
The thought${clean ? ' (a spoken memo: give clean_text)' : ' (typed: give fixed_text as clean_text)'}: "${text}"${files.length ? `\nAttached to it, not shown to you: ${files.join(', ')}` : ''}`;
}

/** Keep the router honest: a project or task it names must exist, and a project it would create must not. */
export function check(s: Suggestion): Suggestion {
  const name = kebab(s.new_name || (s.decision === 'new_project' ? s.project : ''));
  const own = !!name && !hasCode(name) && !sessionProjects().includes(name);
  // Work to start now on something of its own: a new project, not a task inside the one it takes after.
  if (own && s.new_name && s.decision === 'new_task') s = { ...s, decision: 'new_project', project: name };
  const r = place(s);
  const from = [s.based_on, r.project].find(p => p && p !== name && codeOf(p));
  const based_on = own && s.based_on && from ? from : '';
  // A plan for it is kept with the project it takes after, where it can be talked over and started from.
  const project = r.decision === 'idea' && based_on && r.project === name ? based_on : r.project;
  return { ...r, project, new_name: own ? name : '', based_on };
}
const kebab = (n: string) => n.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');

function place(s: Suggestion): Suggestion {
  const projects = listProjects();
  const dup = s.duplicate_of && listIdeas().find(i => i.id === s.duplicate_of && ['idea', 'building', 'built'].includes(i.status) && !i.in_done);
  const fromSessions = sessionProjects();
  if ((s.decision === 'new_task' || s.decision === 'new_project') && fromSessions.includes(projectName(s.project))) {
    s = { ...s, decision: 'idea', project: projectName(s.project) };   // a project of theirs DevOS can't run tasks in: a note there
  }
  if (s.decision === 'idea' || s.decision === 'note') {   // both are filed as notes; a note about no project goes under "general"
    const known = [...allProjects(), ...fromSessions];
    const project = dup ? dup.project : s.decision === 'note' ? (known.includes(s.project) ? s.project : GENERAL)
      : known.includes(s.project) ? s.project : projectName(s.project) || GENERAL;
    return { ...s, decision: 'idea', project, task_id: '', duplicate_of: dup ? dup.id : '' };
  }
  s = { ...s, duplicate_of: '' };
  if (s.decision === 'new_task' && allProjects().includes(s.project) && !projects.includes(s.project)) return { ...s, decision: 'idea' };   // ideas only
  if (s.decision === 'follow_up') {
    const t = getTask(s.task_id);
    if (!t) return { ...s, decision: projects.includes(s.project) ? 'new_task' : 'note', task_id: '', confidence: Math.min(s.confidence, 0.4), reason: `${s.reason} (the task it named doesn't exist)` };
    return { ...s, project: t.project };
  }
  if (s.decision === 'new_task' && !projects.includes(s.project)) return { ...s, decision: 'new_project', confidence: Math.min(s.confidence, 0.5) };
  if (s.decision === 'new_project') {
    const name = kebab(s.project) || 'new-project';
    return projects.includes(name) ? { ...s, decision: 'new_task', project: name } : { ...s, project: name };
  }
  return { ...s, task_id: '' };
}

const ROUTE_MS = Number(process.env.DEVOS_ROUTE_MS ?? 3 * 60_000);
/** The latest sorting of each thought: words corrected meanwhile start a new one. */
const sorting = new Map<string, symbol>();
export async function route(id: string) {
  let item = get(id); if (!item || item.status === 'dismissed') return;
  // "Ask Claude": start answering at once, in parallel with filing; the conversation joins the note when it's filed.
  if (item.ask && !item.chat_id && item.text.trim()) {
    const { say } = await import('./chat.ts');
    update(id, { chat_id: say(null, item.text, null, null).chat.id });
    item = get(id)!;
  }
  const attached = splitFiles(item.text);   // its words are sorted and corrected; its files stay as they are
  const run = Symbol(); sorting.set(id, run);
  const stop = new AbortController(), late = setTimeout(() => stop.abort(), ROUTE_MS);   // no answer at all: say so, don't spin
  update(id, { status: 'routing', error: null });
  const clean = item.source === 'voice' && !!item.transcript && item.text === item.transcript;
  const typed = item.source === 'typed' && !item.transcript;   // typed and not yet fixed: fix the typos, keep the original
  try {
    let res: any = null;
    for await (const m of query({ prompt: context(attached.words, clean, attached.names), options: { cwd: PROJECTS_DIR, pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'haiku',
      abortController: stop, systemPrompt: SYSTEM, tools: [], settingSources: [], persistSession: false, maxTurns: 2, env: agentEnv(),
      outputFormat: { type: 'json_schema', schema } } as any })) if (m.type === 'result') res = m;
    const out = res?.structured_output as Suggestion | undefined;
    if (!out) throw new Error(res?.is_error ? String(res.result ?? 'router error').slice(0, 200) : 'the router gave no answer');
    const { clean_text, ...suggestion } = out as Suggestion & { clean_text?: string };
    const fixed = typed && attached.words && clean_text?.trim() && clean_text.trim() !== attached.words.trim() && clean_text.trim().length < attached.words.length * 1.3 + 20
      ? joinFiles(clean_text.trim(), attached.files) : null;   // a fix, not a rewrite: anything much longer is ignored
    // As it is now: while this was being sorted its words may have been corrected, or the box it came from closed (2026-12-29).
    if (sorting.get(id) !== run) return;   // corrected and being sorted again: that one counts
    const cur = get(id)!;
    if (cur.status === 'dismissed') return;   // thrown away meanwhile: it doesn't come back
    const corrected = cur.text !== item.text;
    const text = corrected ? cur.text : clean && clean_text?.trim() ? clean_text.trim() : fixed ?? item.text;
    let s = check(suggestion as Suggestion);
    if (item.ask && s.decision !== 'idea') s = check({ ...s, decision: 'idea' });   // they asked to talk it through: keep it as a note
    const answerNow = !!(out as any).answer_now;
    update(id, { status: 'new', text, ...(!corrected && clean && clean_text?.trim() ? { clean: text } : {}), ...(!corrected && fixed ? { transcript: attached.words } : {}), suggestion: JSON.stringify(s), cost_usd: (item.cost_usd ?? 0) + (res.total_cost_usd ?? 0) });   // adds to transcription
    // A note is filed straight away, with DevOS's guess of project and urgency (marked as guessed; the developer can change
    // both later). A repeat of an open note is filed on its own and linked, so the developer can merge it or keep both.
    if (s.decision === 'idea' && !cur.hold) await fileNote(id);   // held (the + sheet, the Mac's note box): the developer picks from the buttons instead
  } catch (e) {
    if (sorting.get(id) !== run || get(id)?.status === 'dismissed') return;
    update(id, { status: 'new', error: `Couldn't sort this automatically: ${stop.signal.aborted ? 'Claude took too long' : (e as Error).message}`.slice(0, 300) });
  } finally {
    clearTimeout(late);
    if (sorting.get(id) === run) sorting.delete(id);
  }
}

/** File a sorted thought as a note, with DevOS's guess of project and urgency (marked as guessed; the developer can
 *  change both later). A repeat of an open note is filed on its own and linked, so they can merge it or keep both. */
async function fileNote(id: string) {
  const it = get(id); if (!it || it.status !== 'new' || !it.suggestion) return;
  const s = JSON.parse(it.suggestion) as Suggestion & { kind?: string; answer_now?: boolean };
  if (s.decision !== 'idea') return;
  const note = createIdea({ project: s.project, text: it.text, title: s.title, transcript: it.transcript && it.transcript !== it.text ? it.transcript : null,
    urgency: ['today', 'week', 'month', 'someday'].includes(String(s.urgency)) ? s.urgency : 'month', inbox_id: id,
    by: { project: 'ai', urgency: 'ai' }, similar_to: s.duplicate_of || null, kind: s.kind ?? null });
  update(id, { status: 'filed', idea_id: note.id });
  refsSoon();   // what it refers to: files, memory notes, threads (in the background)
  // The note's conversation: the one already started ("Ask Claude"), or an answer now if the note asks something.
  const chat = await import('./chat.ts');
  const cid = get(id)!.chat_id;
  if (cid) chat.attachChat(cid, note.id);
  else if (s.answer_now && !s.duplicate_of) chat.askNote(note.id);
}

/** A memo held in the + sheet that was left without a choice: it's filed like any other (2026-12-17: it waited in
 *  "Needs a decision" for good). Called when the sheet closes, and for any held more than 15 minutes. */
export async function releaseHeld(id: string) {
  const it = get(id); if (!it || !it.hold) return it;
  update(id, { hold: 0 } as any);
  await fileNote(id);
  return get(id);
}
setInterval(() => {
  const old = new Date(Date.now() - 15 * 60_000).toISOString();
  for (const r of db.prepare("select id from inbox where hold = 1 and status = 'new' and suggestion is not null and created_at < ?").all(old) as { id: string }[])
    void releaseHeld(r.id).catch(() => {});
}, 5 * 60_000).unref();

const words = (text: string) => { const t = text.trim(); if (!t) throw new Error('empty thought');
  if (t.length > NOTE_MAX) throw new Error(`that's too long for one note (${NOTE_MAX.toLocaleString('en')} characters at most): split it`); return t; };
/** `clientId`: the phone's id for it, written in the same row, so a note sent twice (it didn't hear back) is one note. */
export function addThought(text: string, source: 'typed' | 'voice' = 'typed', ask = false, hold = false, clientId: string | null = null): InboxItem {
  const seen = clientId ? db.prepare('select * from inbox where client_id = ?').get(clientId) as InboxItem | undefined : undefined;
  if (seen) return seen;
  const t = words(text);
  const id = randomBytes(4).toString('hex'); const at = now();
  db.prepare('insert into inbox (id, text, source, status, ask, hold, client_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, t, source, 'routing', ask ? 1 : 0, hold ? 1 : 0, clientId, at, at);
  const item = get(id)!; emit(null, 'inbox', item);
  void route(id);
  return item;
}

// ---- Acting on a thought: always the developer's choice. ----

type Choice = { /** Another pick for a thought that already went somewhere: the first is taken back. */
  change?: boolean; action: 'idea' | 'chat' | 'start' | 'queue' | 'follow_up' | 'new_project' | 'note' | 'dismiss'; project?: string; task_id?: string; queue?: boolean;
  /** new_project: the project it takes after, read as the reference and never changed. */
  based_on?: string;
  /** 'folder': Start runs Claude Code in the project's own checkout, as at the Mac (what the phone's "Your folder" picks). */
  where?: string;
  /** The model and effort picked for the build it starts (claude.ts). */
  pick?: { model?: string; effort?: string };
  /** …and for the chat it starts. */
  chat_pick?: { model?: string; effort?: string };
  urgency?: string; merge_into?: string };

/** What the agent receives: the thought, and for a memo whose words were cleaned up, the exact words too. */
function promptOf(item: InboxItem): string {
  return item.transcript && item.transcript !== item.text
    ? `${item.text}\n\n(From a voice memo. Exact words: "${item.transcript}")` : item.text;
}

/** `after`: added to what a build is told, when an earlier pick of this thought was stopped. */
export function act(id: string, c: Choice, after = ''): InboxItem {
  const item = get(id); if (!item) throw new Error('no such thought');
  // Cancel while it's recorded or worked on (until 2026-12-30 it was refused here, and the memo came back as a note).
  if (c.action === 'dismiss' && ['recording', 'transcribing', 'routing'].includes(item.status)) return update(id, { status: 'dismissed', chosen: JSON.stringify(c) });
  if (!['new', 'note'].includes(item.status)) throw new Error(`this thought is already ${item.status}`);
  if (!item.text.trim() && c.action !== 'dismiss') throw new Error('there is no text yet: transcribe it first');
  const s: (Suggestion & { kind?: string }) | null = item.suggestion ? JSON.parse(item.suggestion) : null;
  // Did the developer take the suggestion? Dismissing counts as disagreeing, unless the router said "note".
  const decided: string = c.action === 'start' || c.action === 'queue' ? 'new_task' : c.action === 'dismiss' ? 'note' : c.action;
  const agreed = s ? Number(s.decision === decided && (decided === 'note' || (s.project === c.project && (decided !== 'follow_up' || s.task_id === c.task_id)))) : null;
  const record = { chosen: JSON.stringify(c), agreed };
  if (c.action === 'dismiss') return update(id, { status: 'dismissed', ...record });
  if (c.action === 'idea' || c.action === 'chat') {   // chat: keep it as a note, and Claude answers it there
    const transcript = item.transcript && item.transcript !== item.text ? item.transcript : null;
    const guess = ['today', 'week', 'month', 'someday'].includes(String(s?.urgency)) ? s!.urgency! : 'month';
    const project = c.project ? String(c.project) : s?.decision === 'idea' ? s.project : GENERAL;
    const idea = c.merge_into
      ? appendToIdea(c.merge_into, item.text, c.urgency ?? guess)
      : createIdea({ project, text: item.text, title: s?.title, transcript, urgency: c.urgency ?? guess, inbox_id: id,
          by: { project: c.project ? 'you' : 'ai', urgency: c.urgency ? 'you' : 'ai' }, similar_to: s?.duplicate_of || null, kind: s?.kind ?? null });
    if (c.action === 'chat') void import('./chat.ts').then(m => m.askNote(idea.id, false, c.chat_pick)).catch(e => console.error(`[inbox] chat: ${(e as Error).message}`));
    return update(id, { status: 'filed', idea_id: idea.id, ...record });
  }
  if (c.action === 'note') return update(id, { status: 'note', ...record });
  if (c.action === 'follow_up') {
    const before = getTask(String(c.task_id ?? ''));
    const point = before ? checkpoint(before) : null;   // a way back, if they pick something else
    const t = resume(String(c.task_id ?? ''), promptOf(item));
    const event = (db.prepare("select max(id) n from events where task_id = ? and kind = 'resumed'").get(t.id) as { n: number }).n;
    return update(id, { status: 'sent', task_id: t.id, ...record, chosen: JSON.stringify({ ...c, point, event }) });
  }
  if (c.action === 'new_project') {
    createProject(String(c.project ?? ''), s?.title ?? item.text.slice(0, 80), c.based_on);
    const t = startTask(String(c.project), promptOf(item) + after + basedOnText(c.based_on), !!c.queue, [], c.pick);
    return update(id, { status: 'sent', task_id: t.id, ...record });
  }
  const t = c.action === 'start' && c.where === 'folder'
    ? startInFolder(String(c.project ?? ''), promptOf(item) + after, c.pick)
    : startTask(String(c.project ?? ''), promptOf(item) + after, c.action === 'queue', [], c.pick);
  return update(id, { status: 'sent', task_id: t.id, ...record });
}

/** Take back where a thought went (ADR 0031), so it can go somewhere else. Returns what to add to the next build. */
async function unpick(item: InboxItem): Promise<string> {
  if (['new', 'note'].includes(item.status)) return '';
  const c = JSON.parse(item.chosen ?? '{}') as Choice & { point?: Point | null; event?: number };
  let after = '';
  if (item.status === 'sent') {
    const t = item.task_id ? getTask(item.task_id) : undefined;
    if (t && t.status !== 'discarded') {
      if (t.status === 'merged') throw new Error(`It's already merged into ${t.project}: that can't be taken back. Write a note with what to change.`);
      if (added(t.id, c.action === 'follow_up' ? c.event : 0)) throw new Error("You've added to that build since. Stop or discard it on its own page.");
      if (c.action === 'follow_up') {
        const undone = putBack(await halt(t.id), c.point);
        updateTask(t.id, { took_back: `(DevOS: the developer took back their last message and it was stopped. ${undone ? 'The files are back to how they were before it.' : 'Undo what you changed for it.'})` });
      } else {
        await giveUp(t.id);
        if (t.folder) after = '\n\n(An earlier session on this was stopped because the developer changed their mind. If `git status` shows changes it left in this folder, say so and ask before undoing them.)';
      }
    }
  } else if (item.status === 'filed') {
    const idea = item.idea_id ? getIdea(item.idea_id) : null;
    if (idea?.task_id) throw new Error('That note is being built now: change it on the note.');
    if (c.merge_into) throw new Error('Those words were added to another note: edit that note.');
    if (idea) {
      if (idea.chat_id) (await import('./chat.ts')).stopReply(idea.chat_id);
      updateIdea(idea.id, { status: 'dropped' });
    }
  } else if (item.status !== 'dismissed') throw new Error(`this thought is ${item.status}: wait a moment`);
  update(item.id, { status: 'new', task_id: null, idea_id: null, chat_id: null, chosen: null, agreed: null });
  return after;
}

/** Another pick for a thought: stop what the first one started, then do the second from the start. */
export const changeThought = (id: string, c: Choice): Promise<InboxItem> => inTurn(`memo:${id}`, async () => {
  const item = get(id); if (!item) throw new Error('no such thought');
  const { change: _, ...choice } = c;
  const had = JSON.parse(item.chosen ?? 'null') as Choice | null;
  if (had && (['action', 'project', 'task_id', 'based_on', 'where'] as const).every(k => had[k] === choice[k])) return item;   // the same again
  return act(id, choice, await unpick(item));
});

/** Fix a thought's words (a misheard memo, a typo) and sort it again. A memo's original transcript stays in `transcript`. */
/** `reroute` false: the developer corrected the words and picks what it becomes right away (no new suggestion needed). */
export function editThought(id: string, text: string, reroute = true): InboxItem {
  const item = get(id); if (!item) throw new Error('no such thought');
  const t = words(text);
  // Filed while the correction waited on the phone (the Mac was off): it goes into the note, in place of the words it was
  // filed with, or under them when the note has changed since.
  const idea = item.status === 'filed' && item.idea_id ? getIdea(item.idea_id) : null;
  if (idea) { if (idea.text === item.text) updateIdea(idea.id, { text: t }); else addToIdea(idea.id, t); return update(id, { text: t }); }
  if (!['new', 'note', 'routing'].includes(item.status)) throw new Error(`this thought is already ${item.status}`);
  if (item.source === 'voice') learnFromEdit(item.text, splitFiles(t).words);   // the same words are heard right next time
  const updated = update(id, { text: t, error: null });
  if (reroute) void route(id);
  return updated;
}

/** How often the developer took the router's suggestion (ADR 0012's shadow mode). */
export function routerStats() {
  const r = db.prepare('select count(*) n, sum(agreed) ok from inbox where agreed is not null').get() as { n: number; ok: number | null };
  return { decided: r.n, agreed: r.ok ?? 0 };
}
