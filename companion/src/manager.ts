// The manager (asked 2026-12-28: "instead of separate sessions, tasks, and notes … one senior-developer agent that manages
// my different tasks", ADR 0034): one ongoing conversation per project that knows where everything in it stands, talks
// things through, and hands work to builds. It keeps no records of its own: its list is knowledge.ts's records, grouped the
// way the app shows them, so what it says and what the list says can't differ.
// Two things it does wait for a tap on a card in the chat: starting a build (the card has the project and the whole
// instructions) and merging one. The hook in chat.ts asks for the tap; the tools below do nothing without it.
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { batchGoing, db, getTask, now, type Task } from './db.ts';
import { emit, subscribe } from './events.ts';
import { BUILD_TOOL, type Option } from './options.ts';
import { GENERAL, allProjects, createIdea, getIdea, hasCode, placeIdea, projectName, updateIdea } from './ideas.ts';
import { getActivity, markDone } from './ingest.ts';
import { buildStands, records, sameProject, shortly, type Rec } from './knowledge.ts';
import { changes, merge, mergeBranch, snapshot } from './review.ts';
import { branchMerge, count, notMerged, plan, unmergedBuilds, type Item } from './unmerged.ts';
import { linkedFolder, repoDir } from './folders.ts';
import { obstacle, whereIs } from './git.ts';
import type { Built } from './takeback.ts';
import { GIT, withoutHeredocs } from './memory.ts';

db.exec('create table if not exists manager_builds (task_id text primary key, chat_id text not null, title text not null, waiting integer not null default 1)');

export const MERGE_TOOL = 'mcp__devos__merge_build';
/** What only runs after a tap, and what runs straight away (it writes things down, all easily changed back). */
export const TAP_TOOLS = [BUILD_TOOL, MERGE_TOOL], MANAGER_TOOLS = ['mcp__devos__not_merged', 'mcp__devos__add_note', 'mcp__devos__mark_record', 'mcp__devos__look_back'];

// ---- Its chat ----

/** The project this chat manages, or null for any other chat. */
export const managedBy = (chatId: string): string | null =>
  (db.prepare('select project from chats where id = ? and manager = 1').get(chatId) as { project: string } | undefined)?.project ?? null;

const existing = (project: string) => (db.prepare('select id from chats where manager = 1 and project = ?').get(project) as { id: string } | undefined)?.id ?? null;

/** The project's one manager chat, made when it's first talked to. */
export function managerChat(project: string): string {
  if (project !== GENERAL && !allProjects().includes(project)) throw new Error(`no project called "${project}"`);
  const had = existing(project); if (had) return had;
  const id = randomBytes(4).toString('hex'), t = now();
  db.prepare('insert into chats (id, project, title, created_at, updated_at, manager) values (?, ?, ?, ?, ?, 1)').run(id, project, `Manager of ${project === GENERAL ? 'everything else' : project}`, t, t);
  return id;
}

/** Whether it can read the project's code: then it has the Mac's full access (ADR 0018), like any chat with it on. */
export const managerReads = (project: string) => project !== GENERAL && !!(repoDir(project) ?? linkedFolder(project));

// ---- The list ----

export const SECTIONS = [
  { key: 'not_started', label: 'Not started', states: ['not_started', 'planning', 'put_off'] },
  { key: 'in_progress', label: 'In progress', states: ['in_progress'] },
  { key: 'to_merge', label: 'To merge', states: ['to_review'] },
  { key: 'done', label: 'Done', states: ['built', 'done'] },
] as const;
type Section = { key: string; label: string; items: Rec[] };

/** Where everything in a project stands, latest first; threads from Claude Code sessions after what they wrote down
 *  themselves. A thread that has a build shows as that build. What was dropped isn't listed. */
export function standings(project: string): Section[] {
  const mine = records().filter(r => sameProject(r.project, project)).filter(r => {
    if (r.kind !== 'thread' || !r.task) return true;
    const t = getTask(r.task); return !t || t.status === 'discarded';
  }).sort((a, b) => b.at.localeCompare(a.at));
  return SECTIONS.map(s => {
    const items = mine.filter(r => (s.states as readonly string[]).includes(r.state));
    return { key: s.key, label: s.label, items: s.key === 'done' ? items : [...items.filter(r => r.kind !== 'thread'), ...items.filter(r => r.kind === 'thread')] };
  });
}

const MESSAGES = 200, ITEMS = 100;   // what the phone gets at once; the counts are of all of them

/** The manager's page: the list, and (unless only that is asked for) the latest of the conversation. Looking makes nothing. */
export function managerView(project: string, lists = false) {
  if (project !== GENERAL && !allProjects().includes(project)) throw new Error(`no project called "${project}"`);
  const chat = existing(project);
  return { project, has_code: hasCode(project), reads: managerReads(project),
    ...(lists ? {} : chat ? { chat: db.prepare('select * from chats where id = ?').get(chat),
      messages: (db.prepare('select * from chat_messages where chat_id = ? order by at desc, rowid desc limit ?').all(chat, MESSAGES) as unknown[]).reverse() } : { chat: null, messages: [] }),
    sections: standings(project).map(s => ({ key: s.key, label: s.label, count: s.items.length,
      items: s.items.slice(0, ITEMS).map(r => ({ id: r.id, kind: r.kind, title: r.title, stands: shortly(r.says), says: r.says, at: r.at, task_id: r.task })) })) };
}

// ---- What it's told ----

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const cut = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The list as the manager gets it with every message, and the builds it proposed that weren't tapped. */
export function sheet(project: string, chatId: string): string {
  const most: Record<string, number> = { not_started: 30, in_progress: 25, to_merge: 40, done: 20 };
  const list = standings(project).map(s => s.items.length
    ? `${s.label}, ${s.items.length}${s.items.length > most[s.key] ? ` (the latest ${most[s.key]}; search_records has the rest)` : ''}:\n${s.items.slice(0, most[s.key]).map(r => `- [${r.id}] ${cut(r.title, 100)}: ${shortly(r.says)} (${day(r.at)})`).join('\n')}`
    : `${s.label}: nothing`).join('\n');
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const left = db.prepare(`select input, status from approvals where chat_id = ? and tool = ? and status in ('denied', 'expired') and created_at > ? order by created_at desc limit 3`)
    .all(chatId, BUILD_TOOL, since) as { input: string; status: string }[];
  const cards = left.map(a => { const i = JSON.parse(a.input); return `- "${i.title}" (${a.status === 'denied' ? 'they tapped Not now' : 'they said something else instead'}): ${cut(String(i.instructions ?? ''), 1200)}`; }).join('\n');
  return `Where everything in "${project}" stands (they see this same list beside the chat):\n${list}${cards ? `\n\nBuilds you proposed in the last day that did not start:\n${cards}` : ''}`;
}

/** How the manager works; the rest of a chat's instructions stand (chat.ts). */
export function managerRules(project: string): string {
  const where = whereIs(project), why = where ? obstacle(where)?.why : null;
  return `- You are the manager of ${project === GENERAL ? "what belongs to none of the developer's projects" : `"${project}"`}: one senior developer who keeps track of all the work in it, so they don't have to open
  separate sessions, tasks and notes. This is one ongoing conversation, and everything about the project can come up in it.
- What isn't merged, or isn't in the main branch: call not_merged and answer from it, not from the list or your own git
  commands. Say how many first, then three groups by name: finished builds on their own branches (which can merge now, which
  clash), builds already in the branch they work on but not in the main branch, and what else is left (other branches,
  uncommitted work). End with the answers as buttons, such as "Merge all that can".
- What is built, not built or unfinished: answer from the list below, which is up to date with every message. Give
  the names, the ones that matter most first, and how many there are; leave the [ids] out of what you write. Whether one
  particular thing is done: open_record, and check the code or git when you can.
- An opinion, an idea, "what do you think": talk it through as a senior colleague would, and say what you would do.
- When they tell you to build, fix, add or change something, call start_build: a short title and complete instructions, with
  every decision settled here (their latest word wins) and nothing about git. DevOS shows them a card with the project and
  your instructions, and it starts only when they tap Build. So don't ask in words first, and don't do the build's work
  yourself here, not even a small edit. A question or a "should we" is not a request to build: answer it.
  Something already in the list: give its record, and the work goes on there instead of starting twice. One card per job.
  When they change something while a card waits, the card goes: call start_build again with the new instructions.${hasCode(project) ? '' : `
  This project has no code DevOS can build in${why ? `: ${why}` : ' on this Mac'}. Say so in one line when they want something built, and offer what fits:
  another of their projects (project), or an app of its own (new_project).`}
- When they ask you to merge, call merge_build: record for one build, records for several, all for "merge all of them",
  branch for a branch of theirs into the main branch. One call, one card for all of it, and it merges only when they tap
  Merge. The card leaves out what can't go in; afterwards say what was merged, what wasn't and why. "All" is the finished
  builds: when the branch they work on isn't in the main branch either, offer that as the next step (branch), not unasked.
  When not_merged says a build clashes with the branch they work on, say so and advise merging that branch into main first.
  Never merge, rebase or cherry-pick with git yourself.
- Clashes: for one build, offer to have it bring in its main branch and settle it (start_build with that record), then merge.
  For several, offer one new build that brings them together: start_build without a record, and here the instructions do
  speak of git: name each branch from not_merged, to be merged one by one into the build's own branch, keeping what both
  sides meant, with the tests run at the end. It then merges with one card. Ones that newer work may have replaced: say so.
- Something to remember but not build now: add_note. Something they say is done, dropped or open again: mark_record.
- What was said here longer ago than you can see: look_back.
- Never say something is started, merged or written down unless the tool said so.`;
}

// ---- The cards ----

type Input = Record<string, any>;
/** What a card shows, and `seen`: the code a merge card was made from, so a tap never merges something else. */
type Ready = { card: Record<string, unknown>; what: string; action: 'Build' | 'Merge'; seen: string };

const WORKING = ['running', 'waiting_approval', 'queued', 'paused_offline', 'paused'];
const recordOf = (id: string): Rec => {
  const all = records(), key = id.trim(), bare = key.replace(/^(note|reminder|activity|build|thread):/, '');
  const r = all.find(x => x.id === key) ?? all.find(x => x.id.endsWith(`:${bare}`)) ?? all.find(x => x.task === bare);
  if (!r) throw new Error(`no record "${id}": use an id from the list or from search_records, such as note:1a2b3c4d`);
  return r;
};
const buildOf = (r: Rec | null): Task | null => { const t = r?.task ? getTask(r.task) : undefined; return t && t.status !== 'discarded' ? t : null; };
const projectNamed = (name: string) => allProjects().find(p => p === name) ?? allProjects().find(p => sameProject(p, name)) ?? name;

function readyToBuild(own: string, i: Input): Ready {
  const title = cut(String(i.title ?? ''), 100), instructions = String(i.instructions ?? '').trim();
  if (!title || !instructions) throw new Error('give a title and the complete instructions');
  const r = i.record ? recordOf(String(i.record)) : null, t = buildOf(r);
  if (r?.kind === 'reminder') throw new Error("that's a reminder: leave record out, and the build gets a note of its own");
  if (i.new_project) {
    const name = projectName(String(i.new_project));
    if (t) throw new Error('it has a build already: leave new_project out, or leave record out to start something new');
    if (r && !r.id.startsWith('note:')) throw new Error('only a note can move to a new project: leave record out');
    if (name.length < 2) throw new Error('a new project needs a name: lowercase words with dashes');
    if (allProjects().includes(name)) throw new Error(`there is a project "${name}" already: use project instead`);
    if (i.based_on && !hasCode(projectNamed(String(i.based_on)))) throw new Error(`"${i.based_on}" has no code on this Mac to take after`);
    return { action: 'Build', what: `${title} (new project ${name})`, seen: '', card: { project: name, title, how: `A new project${i.based_on ? `, taking after ${projectNamed(String(i.based_on))}` : ''}`,
      description: `${title}, as the new project ${name}`, command: instructions } };
  }
  // What a build is part of decides where it goes on; otherwise the project they named, or this one.
  const project = t ? t.project : i.project ? projectNamed(String(i.project)) : r && hasCode(r.project) ? r.project : own;
  if (t && i.project && !sameProject(projectNamed(String(i.project)), t.project)) throw new Error(`its build is in ${t.project}: leave project out to go on there, or leave record out to start something new`);
  if (!hasCode(project)) { const w = whereIs(project), why = w ? obstacle(w)?.why : null; throw new Error(`"${project}" has no code DevOS can build in${why ? `: ${why}` : ' on this Mac'}`); }
  if (r && !t && r.kind !== 'note' && !sameProject(r.project, project)) throw new Error(`that record belongs to ${r.project}: leave record out to build it in ${project}`);
  const how = !t ? `A new build, on its own branch${r?.kind === 'note' && !sameProject(r.project, project) ? `. The note moves here from ${r.project}` : ''}`
    : WORKING.includes(t.status) ? 'Its build is still working: it gets this when it finishes'
    : t.status === 'merged' ? 'Its build goes on, from the merged code'
    : t.folder ? 'Goes on in your own folder' : 'Its build goes on, on the same branch';
  return { action: 'Build', what: `${title}${sameProject(project, own) ? '' : ` in ${project}`}`, seen: '',
    card: { project, title, how, description: `${title}, in ${project}`, command: instructions } };
}

async function readyToMerge(own: string, i: Input): Promise<Ready> {
  if (i.all || i.records?.length) return readyToMergeMany(own, i);
  if (i.branch) return readyToMergeBranch(own, String(i.branch));
  if (!i.record) throw new Error('say what to merge: record, records, all or branch');
  const r = recordOf(String(i.record ?? '')), t = buildOf(r);
  if (!t) throw new Error(`"${r.title}" has no build to merge: ${r.says}`);
  if (t.status === 'merged') throw new Error(`it's merged already (${day(t.updated_at)})`);
  if (!t.worktree || !t.branch) throw new Error("it was worked on in the developer's own folder, not on a branch of its own: there is nothing to merge, only to review and commit there");
  if (WORKING.includes(t.status) || !['done', 'failed', 'interrupted'].includes(t.status)) throw new Error(`its build isn't finished: ${buildStands(t).says}`);
  if (batchGoing(t.id)) throw new Error("it's part of a batch that is still going: merge it when the batch has ended");
  const c = changes(t.id);
  if (c.merge === 'nothing') throw new Error('its build changed no code: there is nothing to merge');
  if (c.merge === 'conflict') throw new Error(`it conflicts with ${c.base} in ${c.conflicts.join(', ')}, so it can't merge as it is`);
  const tried = (await plan([t], true))[0]; if (tried?.state === 'open') throw new Error(`${tried.why}. That has to be committed first`);
  const sum = (k: 'additions' | 'deletions') => c.files.reduce((n, f) => n + (f[k] ?? 0), 0);
  const files = c.files.slice(0, 12).map(f => `${f.status} ${f.path}${f.additions == null ? '' : `  +${f.additions} −${f.deletions ?? 0}`}`);
  return { action: 'Merge', what: `${cut(r.title, 100)} into ${c.base}`, seen: tip(t),
    card: { project: t.project, title: cut(r.title, 100), task_id: t.id, base: c.base, files: c.files.length, additions: sum('additions'), deletions: sum('deletions'),
      ...(t.status === 'done' ? {} : { warning: 'This build stopped before it finished.' }),
      description: `"${cut(r.title, 100)}" into ${c.base}`, command: `${files.join('\n')}${c.files.length > 12 ? `\nand ${c.files.length - 12} more` : ''}` } };
}
/** One card for several builds: what goes in, in order, and what stays out and why. */
async function readyToMergeMany(own: string, i: Input): Promise<Ready> {
  const named = !i.all, tasks = named ? [...new Map((i.records as unknown[]).map(id => {
    const r = recordOf(String(id)), t = buildOf(r); if (!t) throw new Error(`"${r.title}" has no build to merge: ${r.says}`);
    if (t.status === 'merged') throw new Error(`"${r.title}" is merged already: leave it out`);
    if (!t.worktree || !t.branch) throw new Error(`"${r.title}" was worked on in the developer's own folder: there is nothing to merge, leave it out`);
    return [t.id, t] as const;
  })).values()] : unmergedBuilds(own);
  const items = await plan(tasks, named), go = items.filter(x => x.state === 'ready'), out = items.filter(x => x.state !== 'ready' && (named || x.state !== 'busy'));
  const why = (l: Item[]) => l.map(x => `- "${x.title}": ${x.why}`).join('\n');
  if (!go.length) throw new Error(out.length ? `none of them can merge as it is:\n${why(out)}` : 'no finished build waits to be merged');
  const bases = [...new Set(go.map(x => x.base))], sum = (k: 'files' | 'additions' | 'deletions') => go.reduce((n, x) => n + x[k], 0), title = count(go.length, 'build');
  const half = go.filter(x => x.task.status !== 'done').length, against = go.filter(x => x.against);
  const warning = [half ? `${count(half, 'build')} of these stopped before finishing.` : '',
    against.length ? `${against.length === go.length ? (go.length === 1 ? 'It clashes' : 'These clash') : `${against.length} of these clash${against.length === 1 ? 'es' : ''}`} with ${against[0].against}, the branch you work on: merging that later will need the clash settled.` : ''].filter(Boolean).join(' ');
  return { action: 'Merge', what: `${title} into ${bases.join(' and ')}`, seen: JSON.stringify(go.map(x => [x.task.id, x.tip])),
    card: { project: go[0].task.project, title, base: bases.join(' and '), files: sum('files'), additions: sum('additions'), deletions: sum('deletions'), builds: go.length,
      ...(warning ? { warning } : {}), description: `${title} into ${bases.join(' and ')}`,
      command: `${go.map((x, n) => `${n + 1}. ${x.title}${bases.length > 1 ? ` (into ${x.base})` : ''}`).join('\n')}${out.length ? `\n\nNot in this:\n${why(out)}` : ''}` } };
}

async function readyToMergeBranch(own: string, branch: string): Promise<Ready> {
  const m = await branchMerge(own, branch);
  if (m.clash.length) throw new Error(`${branch} conflicts with ${m.into} in ${m.clash.join(', ')}, so it can't merge as it is`);
  if (m.open.length) throw new Error(`it changes files with uncommitted work where ${m.into} is checked out: ${m.open.slice(0, 6).join(', ')}. That has to be committed first`);
  const title = `${branch}, ${count(m.commits, 'commit')}`;
  return { action: 'Merge', what: `${title} into ${m.into}`, seen: m.tip, card: { project: own, title, base: m.into, files: m.files, additions: m.additions, deletions: m.deletions,
    ...(m.uncommitted ? { warning: `${count(m.uncommitted, 'file')} with uncommitted work ${m.uncommitted === 1 ? "isn't" : "aren't"} part of this.` } : {}), description: `${title} into ${m.into}`,
    command: `${m.subjects.join('\n')}${m.commits > m.subjects.length ? '\n…' : ''}` } };
}

/** What a merge would bring in: the last commit of the build's branch (`changes` commits what was left uncommitted). */
// Its copy may be gone (cleanup.ts): then the branch, in the project's own repository.
const tip = (t: Task) => execFileSync('git', ['-C', existsSync(t.worktree!) ? t.worktree! : repoDir(t.project)!, 'rev-parse', existsSync(t.worktree!) ? 'HEAD' : `refs/heads/${t.branch}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The card for a call of start_build or merge_build; throws, in words for Claude, when there is nothing to tap. */
export const ready = async (project: string, name: string, i: Input): Promise<Ready> => name === MERGE_TOOL ? readyToMerge(project, i) : readyToBuild(project, i);

/** What they tapped, until the tool runs: once each. */
export class Taps {
  private given = new Map<string, string>();
  private key = (name: string, i: Input) => JSON.stringify([name, i.record ?? '', i.title ?? '', i.instructions ?? '', i.project ?? '', i.new_project ?? '', i.based_on ?? '', i.records ?? [], !!i.all, i.branch ?? '']);
  give(name: string, i: Input, seen: string) { this.given.set(this.key(name, i), seen); }
  /** What the card was made from; undefined: no tap. */
  take(name: string, i: Input) { const k = this.key(name, i), seen = this.given.get(k); this.given.delete(k); return seen; }
}

// ---- Doing it ----

/** Start what was tapped. New work gets a note first, so it is one thing in the list from the start. `built` is told
 *  what it set going, so another pick from the chat's buttons can take it back (takeback.ts). */
async function begin(own: string, chatId: string, i: Input, built: (b: Built) => void): Promise<string> {
  const { sessionBuild, moreFor } = await import('./session.ts');
  const title = cut(String(i.title), 100), text = String(i.instructions).trim();
  const r = i.record ? recordOf(String(i.record)) : null, t = buildOf(r);
  const project = String(readyToBuild(own, i).card.project);
  const started = (task_id: string): Built => ({ how: 'started', task_id });
  let b: Built;
  const note = (id: string) => {
    if (i.new_project) placeIdea(id, { new_project: project, based_on: i.based_on ? projectNamed(String(i.based_on)) : undefined });
    else if (!t && getIdea(id)!.project !== project) updateIdea(id, { project });
    return sessionBuild('note', id, text);
  };
  if (!r) {
    // The note's words are the instructions, so the build is told once: nothing extra goes with it.
    const made = createIdea({ project: i.new_project ? own : project, title, text, urgency: 'week', by: { project: 'you', urgency: 'ai' } });
    if (i.new_project) placeIdea(made.id, { new_project: project, based_on: i.based_on ? projectNamed(String(i.based_on)) : undefined });
    const { ideaToTask } = await import('./ideas.ts');
    b = started(ideaToTask(made.id).task.id);
  } else if (r.id.startsWith('note:')) b = note(r.id.slice(5));
  else if (r.kind === 'activity') b = sessionBuild('activity', r.id.slice(9), text);
  else if (t) b = moreFor(t, null, text);
  else if (r.kind === 'thread') { const { buildThread } = await import('./threads.ts'); b = started(buildThread(r.id.slice(7), text).task.id); }
  else { const { startTask } = await import('./agent.ts'); b = started(startTask(project, `${getTask(r.id.slice(6))!.prompt}\n\nThe developer's instruction for this build: ${text}`).id); }
  built(b);
  db.prepare('insert into manager_builds (task_id, chat_id, title) values (?, ?, ?) on conflict(task_id) do update set chat_id = excluded.chat_id, title = excluded.title, waiting = 1').run(b.task_id, chatId, title);
  return b.how === 'started' ? `Build started in ${project}. This chat hears when it ends.` : b.how === 'sent' ? 'Its build goes on with this. This chat hears when it ends.' : 'Its build is still working: it gets this the moment it finishes.';
}

async function bring(own: string, i: Input, seen: string, stopped: () => boolean): Promise<string> {
  if (i.all || i.records?.length) return bringMany(JSON.parse(seen), stopped);
  if (i.branch) {
    const m = await branchMerge(own, String(i.branch)), at = await mergeBranch(m.repo, m.branch, m.into, seen);
    return `Merged ${m.branch} into ${m.into} as ${at.slice(0, 9)} (${count(m.commits, 'commit')}). ${m.branch} is still there. Nothing was pushed or deployed.`;
  }
  const t = buildOf(recordOf(String(i.record))); if (!t) throw new Error('its build is gone');
  changes(t.id);
  if (tip(t) !== seen) throw new Error('its build changed after the card was shown, so nothing was merged: look at it again and call merge_build again');
  const done = await merge(t.id);
  return `Merged into ${done.base_branch ?? 'the main branch'}${done.merged_commit ? ` as ${done.merged_commit.slice(0, 9)}` : ''}. Nothing was pushed or deployed.`;
}

/** One after the other, as on the card. One that can't go in any more is left as it was, and the rest go on. */
async function bringMany(go: [string, string][], stopped: () => boolean): Promise<string> {
  const names = new Map(records().filter(r => r.task).map(r => [r.task!, cut(r.title, 100)])), done: string[] = [], not: string[] = [];
  for (const [id, tipSeen] of go) {
    const t = getTask(id), name = `- "${names.get(id) ?? cut(t?.prompt ?? id, 100)}"`;
    if (stopped()) { not.push(`${name}: they pressed Stop first`); continue; }
    try {
      if (!t || t.status === 'discarded') throw new Error('its build is gone');
      if (t.status !== 'merged') { snapshot(t); if (tip(t) !== tipSeen) throw new Error('it changed after the card was shown'); }
      const m = t.status === 'merged' ? t : await merge(id); done.push(`${name} into ${m.base_branch ?? 'the main branch'}`);
    } catch (e) { not.push(`${name}: ${(e as Error).message}`); }
    await new Promise(r => setImmediate(r));   // the phone's other requests, and Stop, get their turn
  }
  if (!done.length) throw new Error(`none of them went in:\n${not.join('\n')}`);
  return `Merged ${done.length} of ${go.length}:\n${done.join('\n')}${not.length ? `\nNot merged:\n${not.join('\n')}` : ''}\nNothing was pushed or deployed.`;
}

const REOPEN = { done: 'deployed', dropped: 'dropped', open: 'idea' } as const;
async function mark(id: string, as: keyof typeof REOPEN): Promise<string> {
  const r = recordOf(id), key = r.id.slice(r.id.indexOf(':') + 1);
  if (r.kind === 'note' || r.kind === 'reminder') updateIdea(key, { status: as === 'open' && r.task ? 'building' : REOPEN[as] });
  else if (r.kind === 'activity') { if (as === 'dropped') throw new Error("an activity comes from a client's system: it can be marked done or open, not dropped"); markDone(key, as === 'done'); }
  else if (r.kind === 'thread') { const { setThread } = await import('./threads.ts'); setThread(key, as === 'dropped' ? 'drop' : as); }
  else throw new Error('a build is done when it is merged: merge it, or they can discard it on its page');
  return `"${r.title}" is marked ${as}.`;
}

/** Older messages of this conversation that share words with `words`, newest first. */
function lookBack(chatId: string, words: string): string {
  const want = [...new Set(words.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 2))]; if (!want.length) throw new Error('give a few words it was about');
  const all = db.prepare("select role, text, at from chat_messages where chat_id = ? and status = 'done' order by at desc").all(chatId) as { role: string; text: string; at: string }[];
  const found = all.map(m => ({ m, hits: want.filter(w => m.text.toLowerCase().includes(w)).length })).filter(x => x.hits).sort((a, b) => b.hits - a.hits || b.m.at.localeCompare(a.m.at)).slice(0, 8);
  return found.length ? found.map(({ m }) => `${day(m.at)}, ${m.role === 'you' ? 'the developer' : 'you'}: ${cut(m.text, 700)}`).join('\n\n') : 'Nothing said here matches those words.';
}

/** The manager's own tools, beside the records and the buttons every chat has. */
export function managerTools(o: { project: string; chatId: string; taps: Taps; stopped: () => boolean; built: (b: Built) => void }) {
  const say = async (f: () => string | Promise<string>, not: string) => {
    try { return { content: [{ type: 'text' as const, text: await f() }] }; } catch (e) { return { content: [{ type: 'text' as const, text: `${not}: ${(e as Error).message}` }], isError: true }; }
  };
  const tapped = (name: string, i: Input) => {
    const seen = o.taps.take(name, i);
    if (seen === undefined) throw new Error("they haven't tapped the card, so nothing happened");
    if (o.stopped()) throw new Error('they pressed Stop');
    return seen;
  };
  return [
    tool('start_build', 'Show the developer a card with this build (its project and your instructions); it starts when they tap Build. For anything they tell you to build, fix, add or change.',
      { title: z.string().describe('What it is, in 2 to 8 words'),
        instructions: z.string().describe('What to build or fix, complete enough for a developer who has not read this chat, with every decision settled here. Leave git out: the build has its own branch.'),
        record: z.string().optional().describe('The record this is about, when there is one, e.g. note:1a2b3c4d. Its build goes on, or its first one starts.'),
        project: z.string().optional().describe('Only when it belongs in another of their projects: its name, exactly as listed.'),
        new_project: z.string().optional().describe('Only for an app of its own that does not exist yet: its name, lowercase words with dashes.'),
        based_on: z.string().optional().describe('With new_project: the existing project it takes after.') },
      async a => say(() => { tapped(BUILD_TOOL, a); return begin(o.project, o.chatId, a, o.built); }, 'Not started'), { alwaysLoad: true }),
    tool('merge_build', 'Show the developer one card to merge finished builds into the project, or a branch of theirs into the main branch; it merges when they tap Merge. Only when they ask to merge. Give one of these.',
      { record: z.string().optional().describe('One build: its record, e.g. note:1a2b3c4d'),
        records: z.array(z.string()).optional().describe('Several builds they named: their records'),
        all: z.boolean().optional().describe('Every finished build of this project that can merge; the card says which are left out and why'),
        branch: z.string().optional().describe("A branch of the developer's own, such as the one they work on, into the main branch. Not a build's.") },
      async a => say(() => bring(o.project, a, tapped(MERGE_TOOL, a), o.stopped), 'Not merged'), { alwaysLoad: true }),
    tool('not_merged', "Everything in this project that isn't in its main branch, read from git now: finished builds (which can merge, which clash and where), builds that are only in the branch the developer works on, their other branches, uncommitted work.",
      {}, async () => say(() => notMerged(o.project), 'Could not look'), { annotations: { readOnlyHint: true }, alwaysLoad: true }),
    tool('add_note', 'Write something down as a note in this project, to build or think about later.',
      { title: z.string(), text: z.string().describe('In their words, with what was settled here'), urgency: z.enum(['today', 'week', 'month', 'someday']).optional() },
      async a => say(() => `Written down as "${createIdea({ project: o.project, title: a.title, text: a.text, urgency: a.urgency ?? 'week', by: { project: 'you', urgency: a.urgency ? 'you' : 'ai' } }).title}".`, 'Not written down'), { alwaysLoad: true }),
    tool('mark_record', "Set where a note, reminder, activity or thread stands, on the developer's word.",
      { record: z.string(), as: z.enum(['done', 'dropped', 'open']) }, async a => say(() => mark(a.record, a.as), 'Not changed'), { alwaysLoad: true }),
    tool('look_back', 'Search what was said earlier in this conversation, further back than the messages you were given.',
      { words: z.string().describe('A few key words') }, async a => say(() => lookBack(o.chatId, a.words), 'Failed'), { annotations: { readOnlyHint: true }, alwaysLoad: true }),
  ];
}

/** What the phone shows while one of its tools is called. */
export const managerDoing = (name: string): string | null => ({ [BUILD_TOOL]: 'Preparing the build', [MERGE_TOOL]: 'Checking what it would merge', 'mcp__devos__not_merged': "Checking what isn't merged", 'mcp__devos__add_note': 'Writing it down',
  'mcp__devos__mark_record': 'Updating the list', 'mcp__devos__look_back': 'Looking back in this conversation' } as Record<string, string>)[name] ?? null;

// Merging by hand would go around the card (and the checks the merge does). The rest of git is as at the Mac.
const BY_HAND = new RegExp(`${GIT}(merge|rebase|cherry-pick|am|update-ref)\\b(?!-)`);
export const mergesByHand = (command: string) => BY_HAND.test(withoutHeredocs(command));

// ---- When a build it started ends ----

/** The manager says so in its chat, without a Claude call: what the build reported, and Merge as a button. */
export function startManager() {
  subscribe(e => {
    if (e.kind !== 'task') return;
    const t = e.data as Task; if (!t || WORKING.includes(t.status) || t.next_message) return;
    if (t.up_next && !JSON.parse(t.up_next).held) return;   // what's up next starts now (session.ts); if it can't, this comes again with why
    const b = db.prepare('select * from manager_builds where task_id = ? and waiting = 1').get(t.id) as { chat_id: string; title: string } | undefined; if (!b) return;
    if (['waiting_you', 'needs_you'].includes(t.status)) return;   // it asks them, and goes on: not over yet
    db.prepare('update manager_builds set waiting = 0 where task_id = ?').run(t.id);
    if (!['done', 'failed'].includes(t.status) || !managedBy(b.chat_id)) return;   // stopped, merged or discarded: they did that themselves
    setImmediate(() => { try { tellEnd(getTask(t.id)!, b); } catch (err) { console.error(`[manager] ${(err as Error).message}`); } });
  });
}

function tellEnd(t: Task, b: { chat_id: string; title: string }) {
  const stands = buildStands(t), first = String(t.result ?? '').trim().split(/\n\s*\n/).slice(0, 2).join('\n\n').slice(0, 700);
  const ready = stands.state === 'to_review';
  const head = t.status === 'failed' ? `**The build "${b.title}" stopped before finishing.**` : ready ? `**"${b.title}" is built.** It's on its own branch, not merged yet.`
    : `**The build "${b.title}" ended.** ${shortly(stands.says)}.`;
  const options: Option[] = t.status === 'failed' ? [{ label: 'Go on with it', send: `Go on with the build "${b.title}"` }, { label: 'What went wrong?', send: `What went wrong in the build "${b.title}"?` }]
    : ready ? [{ label: 'Merge it', send: `Merge "${b.title}"` }, { label: 'What changed?', send: `What did "${b.title}" change, and how do I check it?` }] : [];
  say(b.chat_id, `${head}${first ? `\n\n${first}` : ''}`, options);
}

/** A message from the manager that DevOS wrote itself: no Claude call. */
function say(chatId: string, text: string, options: Option[]) {
  const m = { id: randomBytes(4).toString('hex'), text, at: now() };
  db.prepare("insert into chat_messages (id, chat_id, role, text, status, at, options) values (?, ?, 'claude', ?, 'done', ?, ?)").run(m.id, chatId, m.text, m.at, options.length ? JSON.stringify(options) : null);
  db.prepare('update chats set updated_at = ? where id = ?').run(m.at, chatId);
  emit(null, 'chat', { chat: db.prepare('select * from chats where id = ?').get(chatId), message: db.prepare('select * from chat_messages where id = ?').get(m.id) });
}

// ---- Finished work nobody picked up (asked 2026-12-29: "it just can text me like this thing you build, but it's not merged or
// rebuilt on your phone … instead of watching these weird statuses") ----

const STILL = '**Still waiting for you.**';
export type StillWaiting = { project: string; builds: { title: string; clash: boolean }[]; install?: string };

/** With waiting.ts's reminder: each project's manager says what is built and not merged, or not in the apps yet. While you
 *  haven't written since the last one, that one is brought up to date instead of adding another. */
export function tellWaiting(all: StillWaiting[]) {
  for (const w of all) {
    if (w.project !== GENERAL && !allProjects().includes(w.project)) continue;
    const one = w.builds.length === 1 ? w.builds[0] : null;
    const lines = [...w.builds.slice(0, 6).map(b => `- "${b.title}" is built but not merged${b.clash ? '; it clashes with newer work' : ''}.`),
      ...(w.builds.length > 6 ? [`- And ${w.builds.length - 6} more.`] : []), ...(w.install ? [`- ${w.install}`] : [])];
    const options: Option[] = one && !one.clash ? [{ label: 'Merge it', send: `Merge "${one.title}"` }, { label: 'What changed?', send: `What did "${one.title}" change, and how do I check it?` }]
      : one ? [{ label: 'Fix the clash', send: `Have the build "${one.title}" settle its clash with the main branch` }]
      : w.builds.length ? [...(w.builds.filter(b => !b.clash).length > 1 ? [{ label: 'Merge all that can', send: 'Merge all the finished builds that can merge' }] : []), { label: 'What first?', send: 'Which of the builds that wait should I merge first, and why?' }] : [];
    const chat = managerChat(w.project), text = `${STILL}\n\n${lines.join('\n')}`;
    const last = db.prepare('select id, role, text from chat_messages where chat_id = ? order by at desc, rowid desc limit 1').get(chat) as { id: string; role: string; text: string } | undefined;
    if (last?.role !== 'claude' || !last.text.startsWith(STILL)) { say(chat, text, options); continue; }
    const t = now();
    db.prepare('update chat_messages set text = ?, options = ?, at = ? where id = ?').run(text, options.length ? JSON.stringify(options) : null, t, last.id);
    db.prepare('update chats set updated_at = ? where id = ?').run(t, chat);
    emit(null, 'chat', { chat: db.prepare('select * from chats where id = ?').get(chat), message: db.prepare('select * from chat_messages where id = ?').get(last.id) });
  }
}
