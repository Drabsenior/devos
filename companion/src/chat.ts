// Talking to Claude about a note (asked 2026-12-14; first a separate "chat", folded into notes the same day).
// Every conversation belongs to a note, so it is filed under a project, comes back with the note's reminders, and is
// one place with everything said about it. A note that asks something is answered by itself; "Ask Claude" when
// jotting answers any note; and any note can be talked through later.
// By default Claude is called with nothing loaded (no tools, no codebase, no project files: measured 1.2-2.3 s to the
// first words, against much longer for an agent), streamed to the phone as it writes. It knows the note, your
// projects' one-line descriptions and the note's project's other open notes.
// "Full access" (2026-12-23, the developer: "give it all access the mac claude have", ADR 0018; until then "Look in the
// code", read-only): the chat is Claude Code as at the Mac, with every tool, their settings and memory, auto mode, and
// every project. It changes things when asked to in the chat. A push or deploy waits for a tap on its card (ADR 0019).
// A reply, or a summary of the conversation, can be added to the note.
import { query, createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { CLAUDE_BIN, DATA, PROJECTS_DIR, agentEnv } from './config.ts';
import { claudeChoice, learnModel, modelLabel, movePick, ownPick, setOwnPick, checkPick, AUTO } from './claude.ts';
import { chatPick, deployPick } from './auto.ts';
import { replyRule, readStyle, STYLES } from './reply.ts';
import { FILES_DIR, hasFiles, splitFiles } from './files.ts';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve, relative } from 'node:path';
import { db, now, getTask } from './db.ts';
import { emit, flash } from './events.ts';
import { GENERAL, createIdea, listIdeas, getIdea, linkChat, touchIdea, addToIdea, hasCode, updateIdea, placeIdea } from './ideas.ts';
import { projectsWithDescriptions } from './inbox.ts';
import { gitNote, obstacle, whereIs, withGit } from './git.ts';
import { getActivity } from './ingest.ts';
import { geminiKey } from './voice.ts';
import { absPath, bypassOn, closedToAssess, linkedFolder, projectFolders, repoDir, SECRET } from './folders.ts';
import { guardFor, danger, outwardAction, OUTWARD } from './memory.ts';
import { queueAsk, dropAsk, describe, answer as answerAsk } from './asks.ts';
import type { Built } from './takeback.ts';
import { optionsTool, beforeOptions, BUILD_TOOL, OPTIONS_TOOL, TUNE_TOOL, OPTIONS_RULE, DEPLOY_RULE } from './options.ts';
import { tuneTool, tuneRule, tuneFolder } from './tune.ts';
import { isBriefChat, briefSystem, briefTools } from './threads.ts';
import { isDayChat, daySystem, dayTools, DAY_TOOLS } from './daysummary.ts';
import { projectKnowledge, projectFolder, refsText } from './context.ts';
import { matching, overview, recordsRule, recordTools, standOf, RECORD_TOOLS } from './knowledge.ts';
import { managedBy, managerChat, managerDoing, managerReads, managerRules, managerTools, mergesByHand, ready, sheet, Taps, MANAGER_TOOLS, TAP_TOOLS } from './manager.ts';

// Gemini 3.5 Flash: answered in about 3 s (2026-12-14). "gemini-flash-latest" timed out at 60 s the same day.
const GEMINI_CHAT = process.env.DEVOS_GEMINI_CHAT_MODEL ?? 'gemini-3.5-flash';

const HISTORY = 30;   // messages of the chat sent back each turn

export type Chat = { id: string; project: string | null; title: string; created_at: string; updated_at: string; idea_id: string | null; activity_id?: string | null; manager?: number | null };
export type Msg = { id: string; chat_id: string; role: 'you' | 'claude'; text: string; status: 'writing' | 'done' | 'error'; error: string | null; cost_usd: number | null; at: string; looked?: string | null; options?: string | null; choice_of?: string | null; built?: string | null };

const id = () => randomBytes(4).toString('hex');
const getChat = (cid: string) => db.prepare('select * from chats where id = ?').get(cid) as Chat | undefined;
const messages = (cid: string) => db.prepare('select * from chat_messages where chat_id = ? order by at, rowid').all(cid) as Msg[];

export function listChats() {
  return (db.prepare('select * from chats order by updated_at desc limit 200').all() as Chat[]).map(c => {
    const last = db.prepare('select role, text from chat_messages where chat_id = ? order by at desc, rowid desc limit 1').get(c.id) as { role: string; text: string } | undefined;
    return { ...c, last: last ? { role: last.role, text: last.text.slice(0, 140) } : null };
  });
}

export function chatView(cid: string) {
  const c = getChat(cid); if (!c) throw new Error('no such chat');
  return { chat: c, messages: messages(cid) };
}

/** Where a model and effort picked for just this conversation are kept (claude.ts). */
const pickScope = (c: Chat) => `chat:${c.activity_id ? `activity:${c.activity_id}` : c.idea_id ? `note:${c.idea_id}` : c.id}`;

export function deleteChat(cid: string) {
  stopReply(cid);
  const c = getChat(cid); if (c && ownPick(pickScope(c))) setOwnPick(pickScope(c), null);
  db.prepare('delete from chat_messages where chat_id = ?').run(cid); db.prepare('delete from chats where id = ?').run(cid);
  emit(null, 'chat_deleted', { id: cid });
}

// ---- How answers are written (everywhere, plus per project) and who writes them (asked 2026-12-14). ----
db.exec('create table if not exists settings (key text primary key, value text not null)');
const getSetting = (k: string) => (db.prepare('select value from settings where key = ?').get(k) as { value: string } | undefined)?.value ?? null;
function setSetting(k: string, v: string | null) {
  if (v == null || v === '') db.prepare('delete from settings where key = ?').run(k);
  else db.prepare('insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(k, v);
}

export type Engine = 'claude' | 'gemini';
/** Whether Gemini may use Google Search now (off for a day after a quota refusal). */
const geminiSearch = () => (getSetting('gemini_search_off_until') ?? '') < new Date().toISOString();
export const engine = (): Engine => getSetting('chat_engine') === 'gemini' ? 'gemini' : 'claude';

export function chatPrefs(project: string | null) {
  return { engine: engine(), styles: Object.keys(STYLES), everywhere: readStyle('chat_style') ?? { presets: [], text: '' },
    project: project && project !== GENERAL ? readStyle(`chat_style:${project}`) ?? { presets: [], text: '' } : null,
    gemini_ready: !!geminiKey(), gemini_search: geminiSearch(), gemini_model: GEMINI_CHAT, claude_model: modelLabel(claudeChoice('chat').model) };
}

export function setChatPrefs(b: { engine?: string; scope?: string; project?: string; presets?: string[]; text?: string }) {
  if (b.engine === 'claude' || b.engine === 'gemini') {
    if (b.engine === 'gemini' && !geminiKey()) throw new Error('No Gemini key on the Mac yet');
    setSetting('chat_engine', b.engine);
  }
  if (b.presets || b.text !== undefined) {
    const key = b.scope === 'project' && b.project ? `chat_style:${b.project}` : 'chat_style';
    const presets = (b.presets ?? []).filter(p => p in STYLES), text = String(b.text ?? '').trim().slice(0, 500);
    setSetting(key, presets.length || text ? JSON.stringify({ presets, text }) : null);
  }
  return chatPrefs(b.project ?? null);
}

/** What they've been doing lately, so a question like "the thing I noted this morning" makes sense. */
function recentActivity(): string {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const day = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const notes = db.prepare("select id, project, title, created_at from ideas where created_at > ? and status != 'dropped' and merged_into is null order by created_at desc limit 15")
    .all(since) as { id: string; project: string; title: string; created_at: string }[];
  const tasks = (db.prepare('select id, project, prompt, created_at from tasks where created_at > ? order by created_at desc limit 10').all(since)) as
    { id: string; project: string; prompt: string; created_at: string }[];
  const lines = [
    ...notes.map(n => ({ at: n.created_at, line: `${day(n.created_at)}: noted in ${n.project}: "${n.title}" (${standOf('note', n.id)})` })),
    ...tasks.map(t => ({ at: t.created_at, line: `${day(t.created_at)}: task in ${t.project} (${standOf('build', t.id)}): ${t.prompt.replace(/\s+/g, ' ').slice(0, 100)}` })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 20).map(x => `- ${x.line}`);
  return lines.join('\n');
}

/** `full`: the chat has the Mac's full access, working in `folder` (null: a note with no project folder). */
type Full = { folder: string | null; started: boolean; tuneFrom?: string | null };   // tuneFrom left out: no tuning in this reply
function system(project: string | null, ideaId: string | null = null, full: Full | null = null, web = false, activityId: string | null = null, asked = '', manager: string | null = null) {
  const note = ideaId ? getIdea(ideaId) : undefined;
  const act = activityId ? getActivity(activityId) : undefined;
  const projects = projectsWithDescriptions().filter(p => p.name !== GENERAL)
    .map(p => `- ${p.name}${p.description ? `: ${p.description}` : ''}${p.has_code ? '' : ' (notes only)'}`).join('\n');
  const self = activityId ? `activity:${activityId}` : ideaId ? `note:${ideaId}` : null;
  const records = manager ? '' : overview(project, self), about = matching(asked, project, self);
  const recent = recentActivity();
  const known = projectKnowledge(project), gemini = web && !note && !act && !manager && engine() === 'gemini';
  const related = note ? refsText(note.refs, projectFolder(note.project)) : '';
  return `You are a sharp thinking partner for a solo developer who runs many projects at once and keeps lots of ideas.
They talk to you from their phone, often by voice, so a message may ramble, repeat itself or contain a misheard word
("future" for "feature"): work out what they mean and answer that.
${gitNote(!(web && !manager && engine() === 'gemini'))}

${replyRule(project)}

In this chat:
- The first sentence, the answer, is in bold. Don't describe yourself, how you read their message or what you can't do,
  unless it changes the answer. Answer only their latest message, not again what was answered before.
- Markdown shows: "- " bullets, numbered steps, \`code\` for names and commands, fenced code blocks for code.
- Be concrete and practical. Say plainly when something is a guess.
- End with one good question only when it would help them decide.
- ${OPTIONS_RULE}
- ${recordsRule(!gemini).replace(/\n/g, '\n  ')}
${manager ? managerRules(project ?? GENERAL) : canBuild(note, act) ? `- They never switch between asking and building: tell from their words which one they want. A question, a "should we",
  "how would you" or "what do you think": answer it. When they tell you to build, implement, fix, add or change something
  ("build it", "go ahead", "do it", "fix the footer"), call start_build right away, with complete instructions: what to
  build and every decision settled in this conversation (their latest word wins), and nothing about git: the build has its
  own branch, which they review and merge. Don't ask first, don't offer it, and
  don't do the build's work yourself here. Then say in one or two lines what you handed over. A build that is still
  working gets it when it finishes; a finished or merged one goes on from where it stopped. When you can't tell whether
  they want it built now, answer and ask that one question.` : movable(note, act) ? `- This note is filed under "${note!.project}", which has no code on this Mac. Questions: just answer them. When they
  ask you to fix, build or change something, work out which of their projects with code it is about (in the list below,
  the ones not marked "(notes only)"), call move_note with that project, then start_build right away with complete
  instructions and nothing about git. For an app of its own that doesn't exist yet, call start_build with new_project
  instead (and based_on, the project it takes after). Say in one line where you moved it and that the build started. If you can't tell
  which project, ask that one question, naming the two or three likeliest.` : full ? `- When they ask you to change, fix or run something here, do it: ${howToBuild(note, act)}` : `- You don't change code in this chat. When they ask you to implement, fix or build something, don't refuse or explain:
  ${howToBuild(note, act)}`}
${web ? `- When the answer depends on recent facts (news, new tools, releases, prices, current APIs), search the web first,
  then name your sources briefly at the end.` : ''}
${full ? `You are Claude Code on their Mac, with the same access as when they sit at it: every tool, their settings, memory and
instructions, the web, and every project (folders below). ${full.folder ? 'Your working folder is this project\'s.' : 'This chat has no project folder: use full paths.'}
- Look before answering: search, read the few files that matter, run what settles it. Look only as far as the question
  needs: a simple one is answered from the one or two files that hold the answer, right away. When the answer lies
  in another project (the backend a frontend calls, how they solved it elsewhere), open it; never say you can't see it.
  For "is it deployed?", check git, the deploy config and, the way their memory describes, the server.
- Run what answers the question yourself (git, logs, a test run). ${manager ? `Files are changed by builds, not by you (start_build).` : `Change files yourself only when they say to do it here,
  in this chat or in their folder, rather than build it; then say what you changed. In their own checkout, leave changes
  uncommitted unless they ask.`}
- Use .env files and keys as at the Mac; show a secret's value only when they ask for it. Anything irreversible on
  production data (deleting or bulk-changing real records, messaging or charging real customers, changing production
  settings) needs their explicit go-ahead in this conversation first.
- ${DEPLOY_RULE}
${full.tuneFrom === undefined ? '' : `- ${tuneRule(full.tuneFrom)}\n`}- Commands left running in the background end with your reply.
- Search one project's folder at a time, not the whole home folder: in ~/Desktop, ~/Documents and ~/Downloads macOS may
  ask on the Mac's screen first, and the command waits.${full.started ? `
- This conversation is already under way: what your instructions say to do at the start of a conversation is done.` : `
- Reminders your instructions have you bring up at the start of a conversation: one short line after the answer, at most
  the three most pressing.`}` : `This is a quick chat: you can't see their code or use the Mac in it. If a question needs that, say so in one line: ${manager ? 'this project has no code DevOS can read on this Mac.' : howToSeeCode(note)}`}
Now: ${new Date().toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short' })}.

Their projects:
${projects || '(none listed yet)'}
${full ? `\nWhere their code is:\n${projectFolders()}\n` : ''}${recent ? `\nWhat they've been doing lately (newest first):\n${recent}\n` : ''}${note ? `\nThis conversation is about their note in ${note.project === GENERAL ? 'no particular project' : `"${note.project}"`} (${note.status}, ${note.urgency ?? 'no urgency'}):
"${note.title}"
${note.text}${related ? `\n\nWhat the note refers to (found by DevOS from its words):\n${related}` : ''}` : ''}
${manager ? `\n${manager}` : ''}${records ? `\nWhat DevOS has recorded in "${project}", and where each stands:\n${records}` : ''}${about ? `\n\nRecords in any project that share words with their latest message (some may be unrelated):\n${about}` : ''}${act ? activityContext(act) : ''}${known.text ? `

What Claude Code at the Mac knows about "${project}" before anything is typed: the project's instructions and Claude's
memory of it. Use it as you would there; when a memory note matters to the answer, open it with Read before relying on it.
${known.text}` : ''}`;
}

// What the phone shows under this chat right now, so Claude names only buttons that are there (2026-12-17: it pointed
// to a "Build it" button the page didn't have). Keep in step with note_screen.dart and activities_screen.dart.
/** A conversation whose builds DevOS can start: an activity's, or a note's in a project with code. */
const canBuild = (note: ReturnType<typeof getIdea>, act: ReturnType<typeof getActivity>) => !!act || !!note?.has_code;
/** A note filed under a project without code (2026-12-24: a memo about the DevOS desktop app went to "devos-spikes", and
 *  "fix it" then did nothing): Claude moves it to the project it is about, then builds. Not when the code exists but
 *  macOS keeps DevOS out of its folder: moving wouldn't help, and the chat says why instead. */
const movable = (note: ReturnType<typeof getIdea>, act: ReturnType<typeof getActivity>) => {
  if (act || !note || note.has_code) return false;
  const w = whereIs(note.project); return !(w && obstacle(w));
};
const MOVE_TOOL = 'mcp__devos__move_note';
/** No Ask/Build switch (asked 2026-12-23: "if I tell it to build it should build, if I ask a question it should answer"):
 *  Claude tells which from their words and starts the build itself, the way the box's Build did (session.ts). */
function chatTools(owner: { kind: 'note' | 'activity'; id: string } | null, save: Parameters<typeof optionsTool>[0], undecided: () => boolean, stopped: () => boolean, built: (b: Built) => void, builds = true, tune: ReturnType<typeof tuneTool> | null = null) {
  const tuning = tune ? [tune] : [] as any[];
  const look = recordTools(owner && `${owner.kind}:${owner.id}`);
  if (!owner || !builds) return createSdkMcpServer({ name: 'devos', version: '1.0.0', tools: [optionsTool(save), ...tuning, ...look] });
  const { kind, id } = owner;
  return createSdkMcpServer({ name: 'devos', version: '1.0.0', tools: [
    optionsTool(save), ...tuning, ...look,
    ...(kind === 'note' ? [tool('move_note', 'Move this note, with its conversation, to the project it is really about: one of their projects with code. Then start_build can build it there.',
      { project: z.string().describe("The project's name, exactly as listed") },
      async a => {
        try {
          if (!hasCode(a.project)) throw new Error(`"${a.project}" has no code on this Mac: pick one of their projects with code`);
          updateIdea(id, { project: a.project });
          return { content: [{ type: 'text' as const, text: `Moved to ${a.project}.` }] };
        } catch (e) { return { content: [{ type: 'text' as const, text: `Not moved: ${(e as Error).message}` }], isError: true }; }
      })] : []),
    tool('start_build', "Start the build of what the developer told you to build (or hand it to this conversation's build, which goes on from where it is), with complete instructions.",
      { instructions: z.string().describe('What to build or fix, with every decision settled in the conversation. Leave git out (branches, commits, pushes): the build works on its own branch, and the developer reviews and merges it.'),
        ...(kind === 'note' ? {
          new_project: z.string().optional().describe('Only when they want it as a new project of its own: its name, lowercase words with dashes. DevOS creates it and the note moves there.'),
          based_on: z.string().optional().describe('With new_project: the existing project it takes after, exactly as listed. The build reads it as the reference and leaves it unchanged.'),
          here: z.boolean().optional().describe("True when they said it belongs inside the note's present project."),
        } : {}) },
      async a => {
        await new Promise(r => setTimeout(r, 700));   // the rest of this message, where the buttons may be, arrives in pieces
        if (undecided()) return { content: [{ type: 'text' as const, text: 'Not started: in the same message you offered them a choice, so they have not told you to build yet. Write your reply and wait. (If they did tell you to build it, call start_build again by itself.)' }], isError: true };
        try {
          const { sessionBuild } = await import('./session.ts');
          if (stopped()) return { content: [{ type: 'text' as const, text: 'Not started: they pressed Stop.' }], isError: true };
          const note = kind === 'note' ? getIdea(id) : undefined, hint = note?.start_hint, w = a as { new_project?: string; based_on?: string; here?: boolean };
          // DevOS only guessed where this belongs (2026-12-25): the developer says before anything starts.
          if (note && !note.task_id && hint?.unsure && !w.new_project && !w.here) return { content: [{ type: 'text' as const, text: `Not started: DevOS only guessed the project (${note.project}) and isn't sure. `
            + `If they already said where it goes, call start_build again with new_project (and based_on), or here: true. Otherwise ask them now, with offer_options: ${hint.new_name ? `a new project "${hint.new_name}"${hint.based_on ? ` based on ${hint.based_on}` : ''}` : 'a new project of its own (suggest a name)'}, or inside ${note.project}.` }], isError: true };
          if (note && !note.task_id && w.new_project) placeIdea(id, { new_project: w.new_project, based_on: w.based_on });
          else if (note && w.here) placeIdea(id, { project: note.project });
          const r = sessionBuild(kind, id, a.instructions);
          built(r);
          const said = r.how === 'started' ? 'Build started; it shows in this conversation.' : r.how === 'sent' ? 'Sent to the build: it goes on from where it stopped.'
            : 'The build is still working: it gets this the moment it finishes.';
          return { content: [{ type: 'text' as const, text: said }] };
        } catch (e) { return { content: [{ type: 'text' as const, text: `Couldn't start it: ${(e as Error).message}` }], isError: true }; }
      }),
  ] });
}

export function howToBuild(note: ReturnType<typeof getIdea>, act: ReturnType<typeof getActivity>): string {
  const plan = 'then give the short plan the task will follow.';
  if (act) {
    const t = act.task_id ? getTask(act.task_id) : undefined;
    if (!t || ['discarded'].includes(t.status)) return `say in one line that the "Build what we agreed" button right under this conversation starts the build with it; ${plan}`;
    if (t.status === 'merged') return `say in one line that the last build is merged, and the "Build what we agreed" button right under this conversation starts a new build with what you settle here; ${plan}`;
    if (['running', 'waiting_approval', 'queued', 'paused_offline', 'paused'].includes(t.status)) return `say in one line that a build of this activity is already ${t.status === 'queued' ? 'queued' : 'working'}, and that the box "Ask for a follow-up…" in its card on this page sends it more to do once it's done; ${plan}`;
    return `say in one line that the "Build what we agreed" button right under this conversation sends what you've settled here to the build (it continues on its branch), and "Review changes" in the build's card shows what it changed; ${plan}`;
  }
  if (note) {
    const w = note.has_code ? null : whereIs(note.project), o = w && obstacle(w);
    if (o) return `say in one line that "${note.project}" can't be built from here yet, and why: ${o.why} ${plan}`;
    if (!note.has_code) return `say in one line that "${note.project}" has no code on this Mac, so it can't be built from here: they can move the note to the project with the code (the ⋮ menu at the top → "Move to another project"), then "Build it" appears below this chat; ${plan}`;
    if (note.status === 'idea') return `say in one line that the "Build it" button just above the message box starts it as a task in "${note.project}", with this conversation (the ⋮ menu also has "Queue it" and "Run automatically"); ${plan}`;
    if (note.status === 'building') return 'say in one line that a task is already building this note: they can open it from the note (scroll up) and send it a follow-up there; then give the short plan.';
    return `say in one line that this note is already ${note.status}; for more work they can start a new task in "${note.project}" (project page → "New task"); ${plan}`;
  }
  return `say in one line that they can save your answer as a note ("Save to note" under it) and build it from the note; ${plan}`;
}

export function howToSeeCode(note: ReturnType<typeof getIdea>): string {
  return note ? 'they can turn on "Full access" just above the message box.' : 'this chat has no note to turn on "Full access" in.';
}

/** An activity's conversation: Claude starts from what was asked and what the assessment found, and the developer
 *  refines it (more detail, or "no, that's not what I want"). What they settle here goes into the build. */
function activityContext(a: NonNullable<ReturnType<typeof getActivity>>) {
  const r = a.assessment as any;
  return `

This conversation is about an activity from ${a.source_name} (${a.type ?? 'activity'}${a.assigned_by ? `, assigned by ${a.assigned_by}` : ''}${a.deadline ? `, due ${a.deadline.slice(0, 10)}` : ''}):
"${a.title}"
${a.description}${a.notes ? `\n\nNotes on it in ${a.source_name}:\n${a.notes}` : ''}
${a.task_id ? (() => { const t = getTask(a.task_id!); return t ? `\nA build of it ran (task ${t.id}, ${t.status}${t.branch ? `, branch ${t.branch}` : ''}). ${t.status === 'merged' ? 'It is merged into the project.' : 'Its changes are on its own branch, not in the main folder until the developer merges: your working folder here is that build\'s copy, so what you read includes its changes. `git diff` against the base shows what it changed.'}${t.result ? `\nIts summary: ${t.result.slice(0, 1500)}` : ''}\n` : ''; })() : ''}${r ? `\nAn assessment of the code found (read-only, before this conversation):
- Built: ${r.built}; effort: ${r.effort}
- Today: ${r.state}${r.wrong ? `\n- Likely wrong: ${r.wrong}` : ''}
- How: ${r.fix}` : '\nIt hasn\'t been assessed yet.'}

This is the developer's working session on this activity: they ask questions, refine it, disagree with the assessment,
or take it further than the original request. They decide the scope: answer whatever they ask, even beyond the activity,
and treat what they settle as what gets built. Their word on what they want wins over the assessment and over your own reading. Check the code when it matters, then say
plainly what changes: the scope, the approach, the files, the size of the job. Keep it short. When they've settled
something, restate it in one line starting with "**Agreed:**" so it's clear what the build will do. Whatever is
built next from this activity gets this whole conversation.`;
}

function update(mid: string, f: Partial<Msg>) {
  const keys = Object.keys(f); if (!keys.length) return;
  db.prepare(`update chat_messages set ${keys.map(k => `${k} = ?`).join(', ')} where id = ?`).run(...keys.map(k => (f as any)[k]), mid);
}

/** A conversation's name: its first words, or the names of the files it began with. */
const titled = (text: string) => { const f = splitFiles(text); return (f.words || f.names.join(', ')).slice(0, 80); };

/** Add your message, then stream Claude's answer to the phone ('chat' events). Returns at once with both messages. */
export function say(cid: string | null, text: string, project: string | null = null, ideaId: string | null = null, code = false, activityId: string | null = null, how: { investigate?: boolean; late?: boolean; of?: string; pick?: { model?: unknown; effort?: unknown } } = {}) {
  text = text.trim(); if (!text) throw new Error('say something first');
  const picked = checkPick(how.pick);   // the model and effort picked for this conversation, sent with its first message
  const t = now();
  if (!cid) {
    cid = id();
    db.prepare('insert into chats (id, project, title, created_at, updated_at, idea_id, activity_id) values (?, ?, ?, ?, ?, ?, ?)').run(cid, project || null, titled(text), t, t, ideaId, activityId);
    if (ideaId) linkChat(ideaId, cid);
  }
  const c = getChat(cid); if (!c) throw new Error('no such chat');
  if (picked) setOwnPick(pickScope(c), picked);
  // `of`: it was picked from the buttons under that reply. Picked again, with nothing else said since, it replaces the
  // first pick: the reply to it is stopped, and what that started is taken back (ADR 0031).
  const all = how.of ? messages(cid) : [], at = all.findIndex(m => m.id === how.of && m.role === 'claude');
  const since = at < 0 ? [] : all.slice(at + 1), mine = since.filter(m => m.role === 'you');
  const of = at >= 0 && mine.every(m => m.choice_of === how.of) ? how.of! : null, again = !!of && mine.length > 0;
  if (again && (mine.at(-1)!.text === text || mine.at(-1)!.text.endsWith(`\n${text}`))) return { chat: c, messages: [] };   // the same again
  if (again) stopReply(cid);
  const undo = again ? messages(cid).slice(at + 1).flatMap(m => m.role === 'claude' && m.built ? JSON.parse(m.built) as Built[] : []) : [];
  // A card waits in this chat: a plain yes, typed or said, is the tap (they're looking at the exact command). Anything
  // else ends the wait: nothing runs, and Claude answers what they said. `late`: it waited on the phone for the Mac, so it
  // was said before this card was there: never a yes to it.
  const held = [...holding.get(cid) ?? []], yes = !how.late && !again && held.length === 1 && yesTo(held[0].action, text);
  if (!yes) for (const h of held) h.end();
  const you: Msg = { id: id(), chat_id: cid, role: 'you', text: again ? `I changed my mind. Instead of what I picked before:\n${text}` : text, status: 'done', error: null, cost_usd: null, at: t, choice_of: of };
  const reply: Msg = { id: id(), chat_id: cid, role: 'claude', text: '', status: 'writing', error: null, cost_usd: null, at: new Date(Date.parse(t) + 1).toISOString() };
  if (yes) {
    db.prepare('insert into chat_messages (id, chat_id, role, text, status, at, choice_of) values (?, ?, ?, ?, ?, ?, ?)').run(you.id, cid, you.role, you.text, you.status, t, of);
    emit(null, 'chat', { chat: c, message: you });
    answerAsk(held[0].ask, 'allow');
    return { chat: c, messages: [you] };
  }
  for (const m of [you, reply]) db.prepare('insert into chat_messages (id, chat_id, role, text, status, error, cost_usd, at, choice_of) values (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(m.id, m.chat_id, m.role, m.text, m.status, m.error, m.cost_usd, m.at, m.choice_of ?? null);
  db.prepare('update chats set updated_at = ? where id = ?').run(t, cid);
  const ideaOf = getChat(cid)!.idea_id; if (ideaOf && getIdea(ideaOf)) touchIdea(ideaOf);
  emit(null, 'chat', { chat: getChat(cid), message: you });
  emit(null, 'chat', { chat: getChat(cid), message: reply });
  // Stop can come before anything is under way (git is read first): answer() then finds nothing left to do.
  writing.set(reply.id, { chat: cid, stop: () => {
    writing.delete(reply.id);
    update(reply.id, { text: STOPPED, status: 'done' });
    emit(null, 'chat', { chat: getChat(cid), message: db.prepare('select * from chat_messages where id = ?').get(reply.id) });
  } });
  // What the first pick started is stopped and taken back before Claude reads the second.
  const undone = undo.length ? import('./takeback.ts').then(m => m.inTurn(`chat:${c.id}`, () => m.takeBack(undo))).catch(e => [`Couldn't take back the first pick: ${(e as Error).message}`]) : Promise.resolve([] as string[]);
  void undone.then(took => withGit(c.project, messages(cid).filter(m => m.role === 'you').slice(-4).map(m => m.text), () => answer(c, reply, code, !!how.investigate, again ? took : null)));
  return { chat: getChat(cid)!, messages: [you, reply] };
}

/** The assessments' fence (ingest.ts): any project on the Mac, read-only, no secrets (closedToAssess has what stays closed).
 *  They run by themselves, on text other people wrote in the CRM. Chats don't use it: they have full access. */
const SECRET_PATHSPECS = ['**/.env*', '**/*.env', '**/*.env.*', '**/*.pem', '**/*.key', '**/*.p12', '**/*.keystore', '**/*.jks', '**/id_rsa*', '**/id_ed25519*',
  '**/.npmrc', '**/.netrc', '**/credentials*', '**/secret*', '**/*service-account*.json', '**/*firebase-adminsdk*.json', '**/google-services.json']
  .map(g => `':(exclude,glob)${g}'`).join(' ');
const GIT_READ = /^git (log|show|status|branch|tag|diff|ls-files|describe|rev-parse|shortlog|blame)\b[^;&|<>`$\n]*$/;
const GIT_AT = /^git\s+-C\s+("[^"$`\\]+"|'[^']+'|(?:~?\/)?[\w.@+-][\w.@+\/-]*)\s+/;   // git -C <folder>: another project's repository
const LISTS = /^(-[ravlqin]+\d*|--(list|all|remotes|verbose|contains|no-contains|merged|no-merged|points-at|sort|format|show-current|column|no-column|color|no-color|ignore-case)(=.*)?)$/;
/** One git command, split into where it runs and the command itself; a string says why it's refused. "git branch" and
 *  "git tag" only list, no option writes a file, and a path it names is held to the same rule as a file read: git diff
 *  prints any two files on the Mac (2026-12-23, when the fence opened to every project). */
function gitRead(c: string, root: string): { dir: string; cmd: string } | string {
  const only = 'only git\'s read commands (log, show, status, branch, tag, diff…)';
  const at = c.match(GIT_AT), dir = at ? absPath(root, at[1].replace(/^['"]|['"]$/g, '')) : root;
  const cmd = at ? `git ${c.slice(at[0].length)}` : c;
  if (!GIT_READ.test(cmd)) return only;
  const why = closedToAssess(root, dir); if (why) return why;
  const words = (cmd.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).slice(2).map(w => w.replace(/['"]/g, ''));
  if (words.some(w => /^--(ou|no-ind|ext-|textc|conte)/.test(w))) return 'that option writes or opens other files';
  if (/^git (branch|tag)\b/.test(cmd) && (words.some(w => w.startsWith('-') && !LISTS.test(w))
    || (words.some(w => !w.startsWith('-')) && !words.some(w => /^(-[a-z]*l|--(list|contains|no-contains|merged|no-merged|points-at)\b)/.test(w))))) return 'branches and tags can only be listed';
  for (const w of words) if (/^(\/|~|\.\.(\/|$))/.test(w)) {
    const no = /^~[^/]|[*?[{]/.test(w) ? 'name the file itself' : closedToAssess(dir, w); if (no) return no;
  }
  return { dir, cmd };
}
export function codeGuard(root: string) {
  const secretIn = (cmd: string) => cmd.split(/\s+/).some(t => SECRET.test(t.replace(/^[^:]*:/, '').replace(/^['"]|['"]$/g, '')));
  return async (tool: string, input: Record<string, unknown>) => {
    const no = (why: string) => ({ behavior: 'deny' as const, message: `Not allowed in this read-only look: ${why}` });
    if (tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
      let p = String((tool === 'Read' ? input.file_path : input.path) ?? '') || root;   // defaults to the project folder
      if (tool === 'Glob') {   // a pattern can name a folder of its own ("/Users/x/app/**/*.ts", "../api/*.js")
        const pattern = String(input.pattern ?? ''), folder = pattern.split(/[*?[{]/)[0].replace(/[^/]*$/, '');
        if (/(^|\/)\.\.(\/|$)/.test(pattern.slice(folder.length))) return no('put the folder to search in path');
        if (folder) p = absPath(absPath(root, p), folder);
      }
      const why = closedToAssess(root, p, tool !== 'Read'); if (why) return no(why);
      if (tool !== 'Read' && SECRET.test(String(input.pattern ?? input.glob ?? ''))) return no('secrets (.env, keys) stay unread');
      // A search that shows matching lines could show a line from a secret file (found 2026-12-14: a search named
      // ".env" as containing the token). Lines are shown only from code files: a file type or a "*.ext" glob.
      if (tool === 'Grep' && input.output_mode === 'content') {
        const g = String(input.glob ?? ''), ext = g.match(/^(?:\*\*\/)?\*\.([a-z0-9]+|\{[a-z0-9,]+\})$/i)?.[1];
        const narrow = !!input.type || (!!ext && !ext.replace(/[{}]/g, '').split(',').some(e => SECRET.test(`x.${e}`) || /^env/i.test(e)));
        if (!narrow) return no('to see matching lines, search code files only (set type, e.g. "ts", or glob, e.g. "*.ts"); or list the files and read them');
      }
      return { behavior: 'allow' as const, updatedInput: input };
    }
    if (tool === 'Bash') {
      const cmd = String(input.command ?? '').trim();
      if (secretIn(cmd)) return no('secrets (.env, keys) stay unread');
      const parts = cmd.split(/\s*(?:;|&&)\s*/).filter(Boolean);   // "git status; git log" is fine: each part is checked
      if (!parts.length) return no('nothing to run');
      const safe: string[] = [];
      for (const c of parts) {
        const g = gitRead(c, root); if (typeof g === 'string') return no(g);
        // Diffs can contain a committed secret file: show, diff and log leave secret files out of what they print.
        safe.push(!/^git (show|diff|log)\b/.test(g.cmd) || /\s\S+:\S/.test(g.cmd) ? c   // "git show HEAD:src/a.js" names one file (checked above)
          : `${c}${/\s--(\s|$)/.test(c) ? '' : ' -- .'} ${SECRET_PATHSPECS}`);
      }
      return { behavior: 'allow' as const, updatedInput: { ...input, command: safe.join(' && ') } };
    }
    return no(`${tool} isn't available here`);
  };
}

/** A command that only looks (ls, cat, grep, git log…, and pipes of them). With "Don't ask" off, a chat runs it without
 *  asking: it can't stop for an OK, and a read held until "yes" is no answer (found 2026-12-23). Anything unclear asks. */
const LOOKS = [/^(ls|cat|head|tail|wc|grep|egrep|fgrep|pwd|echo|cd|cut|stat|du|which|true)\b/, /^rg\b(?!.*\s--(pre|hostname-bin))/, /^sort\b(?!.*\s-\w*o|.*\s--(ou|co))/,
  /^sed -n (Q|[\d,]+p)( |$)/, /^find\b(?!.*\s-(exec|ok|delete|fprint|fls))/];
export function onlyLooks(command: string, root: string): boolean {
  if (/`|\$\(|<\(/.test(command)) return false;
  // Quoted words out of the way, unless they could hide an option ("-delete") or are glued to one; sed's must only print.
  let hides = false;
  const bare = command.replace(/(^|.)("(?:[^"\\]|\\.)*"|'[^']*')/gs, (_, before: string, q: string) => {
    if (/^.-(?!--)/.test(q) || (before && !/[\s=|;&(]/.test(before))) hides = true;
    return `${before}Q`;
  }).replace(/\s*\d?>\s*\/dev\/null|\s*2>&1/g, ' ').replace(/\\[()]/g, ' ');
  if (hides || /["'\\${}<>]/.test(bare) || /(^|[^&])&([^&]|$)/.test(bare)) return false;
  for (const m of command.matchAll(/\bsed\s+-n\s+(\S+)/g)) if (!/^(['"]?)[\d,$]+p\1$/.test(m[1])) return false;
  return bare.split(/&&|\|\||[;|\n]/).map(p => p.trim().replace(/\s+/g, ' ')).filter(Boolean)
    .every(p => LOOKS.some(r => r.test(p)) || (/^git\b/.test(p) && typeof gitRead(p, root) !== 'string'));
}

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const INVESTIGATE_MINUTES = 15;
const hostOf = (url: unknown) => { try { return new URL(String(url)).host; } catch { return String(url ?? ''); } };

/** The cards a chat waits on (asks.ts), and how to end the wait. */
type Held = { ask: string; action: string | null; end: () => void };
export const holding = new Map<string, Set<Held>>();
/** The replies being written now, by message id, and how to stop each. */
const writing = new Map<string, { chat: string; stop: () => void }>();
export const STOPPED = '> Stopped.';

/** The phone's Stop (ADR 0020): the reply ends here with what it has written, its process and any card it waits on go
 *  with it, and nothing it did is undone. It counts as said, so the next message can redirect it. `mid` names the reply,
 *  so a Stop that arrives late (sent again after a dropped connection) can't end a newer one. */
export function stopReply(cid: string, mid: string | null = null) {
  const c = getChat(cid); if (!c) throw new Error('no such chat');
  for (const [rid, w] of writing) if (w.chat === cid && (!mid || rid === mid)) w.stop();
  const message = mid ? db.prepare('select * from chat_messages where id = ? and chat_id = ?').get(mid, cid) as Msg | undefined : undefined;
  return { state: 'stopped', chat: c, ...(message ? { message } : {}) };
}
/** Nothing but a yes: "Yes, deploy it", "ok go ahead". Not "ok but change the footer first". */
const JUST_YES = /^\W*(yes|yeah|yep|yup|ok|okay|sure|go ahead|go for it|do it|please do|approved?|confirm(ed)?|(run|push|deploy|publish|ship) it|deploy|push)([\s,.!]+(yes|please|go ahead|go for it|do it|(run|push|deploy|publish|ship)( it)?( now)?|now|thanks|thank you))*\W*$/i;
export const isJustYes = (text: string) => JUST_YES.test(text);
/** A yes to this card: the manager's Build or Merge isn't tapped by "push it", nor a push by "merge it". */
export const yesTo = (action: string | null, text: string) => action !== 'Build' && action !== 'Merge' ? JUST_YES.test(text)
  : !/\b(run|push|deploy|publish|ship)\b/i.test(text) && JUST_YES.test(text.replace(new RegExp(`\\b(${action === 'Build' ? 'build|start' : 'merge'})\\b( it\\b| this\\b| that\\b| them( all)?\\b| all( of them)?\\b)?`, 'i'), 'run it'));

/** What an investigation is told beside the developer's tap (ingest.ts): look only, then the finding, the fix, and
 *  their next step as buttons. Nobody is watching while it runs, so nothing waits for a tap and nothing changes. */
const INVESTIGATE = `(DevOS: an investigation from the developer's queue. Look only: read, search, the git history and read-only
commands. Change nothing and start nothing (no edits, installs, builds, tests that write, deploys): nobody is watching
while it runs, and they decide what happens next when they read it. The cause may sit in another of their projects (the
frontend, app or widget this one serves, or the backend it calls): their folders are listed in your instructions, so look
there too.
Write it for their phone:
- The first line, in bold: what you found, in one sentence (the cause; or that it is already done, or isn't code work).
- What's going on: what the code does today and why that gives this, naming the files (path:line).
- The fix: what to change and where, and how big a job it is.
- Then the decisions the fix depends on that the code can't tell you (what a client should see, which of two ways),
  each as a question.
End with buttons (offer_options): the answers to each of your questions when there are any, otherwise the next step, e.g. "Build
the fix" (send: "Build the fix you found") and "Not now" (send: "Not now: I'll come back to this").)`;

/** `took`: set when this answers a changed pick, with what was taken back of the first. */
async function answer(c: Chat, reply: Msg, code = false, investigate = false, took: string[] | null = null) {
  const turn = writing.get(reply.id); if (!turn) return;   // stopped before it began
  // The sandbox copy, or the real folder the developer linked to this project; with neither, no folder of its own.
  // An activity with a build not merged yet: the chat reads the build's own copy (its branch), so "is it built? tested?"
  // is answered from the changes, not from the main folder that doesn't have them yet (2026-12-17).
  const act = c.activity_id ? getActivity(c.activity_id) : undefined;
  const build = act?.task_id ? getTask(act.task_id) : undefined;
  const buildDir = build?.worktree && !['merged', 'discarded'].includes(build.status) && existsSync(build.worktree) ? build.worktree : null;
  const folder = c.project && c.project !== GENERAL ? buildDir ?? repoDir(c.project) ?? linkedFolder(c.project) : null;
  const mgr = managedBy(c.id), given = new Taps();   // a project's manager (manager.ts): it always has what the project allows
  const root = code || (mgr && managerReads(mgr)) ? folder ?? PROJECTS_DIR : null;   // set: full access
  const looked = new Set<string>(); let doing = '';   // what it read, searched and checked, for the phone
  // "src/a.ts" in this project, "~/shop-api/src/b.ts" in another; "git log" in this one, "git -C ~/shop-api log" in another
  const shown = (w: string) => w.replaceAll(new RegExp(`${FILES_DIR}[0-9a-f]{16}/`, 'g'), '').split(`git -C ${root} `).join('git ').split(' ')
    .map(t => t.startsWith(`${root}/`) ? t.slice(root!.length + 1) : t.startsWith(`${homedir()}/`) ? `~${t.slice(homedir().length)}` : t).join(' ');
  // What came before this reply. A manager's own "it's built" can land while the reply is starting (2026-12-29: it then
  // answered that instead of the developer), so what it answers is their latest message, not just the latest one.
  const all = messages(c.id), past = all.slice(0, all.findIndex(m => m.id === reply.id)).filter(m => m.status === 'done').slice(-HISTORY);
  const last = past.splice(past.findLastIndex(m => m.role === 'you'), 1)[0];
  const transcript = past.map(m => `${m.role === 'you' ? 'Developer' : 'You'}: ${m.text}`).join('\n\n');
  // Each reply is a new session: without this, what their instructions say to do at the start of one comes with every answer.
  const underWay = root ? '(DevOS: this conversation is under way. No start-of-conversation reminders or checklists in this reply.)\n\n' : '';
  const changed = took ? `\n\n(DevOS: they changed their mind about your buttons.${took.length ? ` Done already: ${took.join(' ')}` : ''} If you changed or ran anything yourself for the first pick, undo what can be undone and say what can't.)` : '';
  const prompt = (transcript ? `The chat so far:\n\n${transcript}\n\n${underWay}Developer: ${last.text}` : last.text) + changed + (investigate && root ? `\n\n${INVESTIGATE}` : '');
  let text = ''; let lastSent = 0;
  let over = false, q: ReturnType<typeof query> | null = null;   // over: ended by them (Stop, or something else said at a card)
  const cut = new AbortController(), asks = new Map<string, string>();   // asks: its cards still waiting, and what each would do
  let using = '';   // the model and effort writing it, on the chat's button while it writes and under the answer after
  const taps: string[] = (took ?? []).map(x => `> ${x}`), words = beforeOptions(); let options: string | null = null;   // what they tapped; the reply's buttons
  const made: Built[] = [];   // builds this reply set going, written down at once: a Stop mustn't lose them
  const built = (b: Built) => { made.push(b); update(reply.id, { built: JSON.stringify(made) }); };
  const push = (force = false) => {   // a few updates a second is plenty for the phone
    if (over || (!force && Date.now() - lastSent < 250)) return;
    lastSent = Date.now(); flash('chat_delta', { chat_id: c.id, id: reply.id, text, doing, ...(using ? { engine: using } : {}) });
  };
  const finish = () => {
    writing.delete(reply.id);
    push(true);
    emit(null, 'chat', { chat: getChat(c.id), message: db.prepare('select * from chat_messages where id = ?').get(reply.id) });
    const ideaOf = getChat(c.id)?.idea_id; const idea = ideaOf ? getIdea(ideaOf) : undefined;
    if (idea) emit(null, 'idea', idea);   // its reply count changed
  };
  // An investigation that runs past this stops: the queue goes on (asked 2026-12-24: no stress on the Mac).
  let late = false; const limit = investigate ? setTimeout(() => { late = true; q?.close(); }, INVESTIGATE_MINUTES * 60_000) : null;
  const end = (note = '') => {
    if (over) return;
    over = true;
    const notRun = [...asks.values()].map(what => `> Not run: ${what}`);
    for (const h of holding.get(c.id) ?? []) if (asks.has(h.ask)) holding.get(c.id)!.delete(h);
    if (!holding.get(c.id)?.size) holding.delete(c.id);
    for (const ask of asks.keys()) dropAsk(ask);
    if (limit) clearTimeout(limit);
    cut.abort(); q?.close();
    update(reply.id, { text: [...taps, text.trim(), ...notRun, note].filter(Boolean).join('\n\n'), status: 'done', looked: looked.size ? JSON.stringify([...looked].slice(0, 30)) : null, ...(using ? { engine: using } : {}) } as any);
    finish();
  };
  turn.stop = () => end(root ? `${STOPPED} Nothing already changed or run was undone.` : STOPPED);
  try {
    let res: any = null;
    // The project's memory notes (the Mac's Claude Code memory for this project) may be read in a quick chat too.
    const memDir = isBriefChat(c.id) || isDayChat(c.id) ? null : projectKnowledge(c.project).memoryDir;
    const inMem = (tool: string, i: Record<string, any>) => !!memDir && tool === 'Read' && typeof i.file_path === 'string'
      && !relative(memDir, resolve(memDir, i.file_path)).startsWith('..') && !isAbsolute(relative(memDir, resolve(memDir, i.file_path)));
    // What the developer attached (files.ts) can be opened in every chat.
    const inFiles = (tool: string, i: Record<string, any>) => tool === 'Read' && typeof i.file_path === 'string' && resolve(i.file_path).startsWith(resolve(FILES_DIR) + '/');
    const attached = [...past, last].some(m => hasFiles(m.text));
    // Full access: as at the Mac, except that a push, deploy or publish waits for a tap on its card, as in builds, and so
    // does anything Claude Code itself would stop to ask about. The answer goes on from there, in the same session.
    const pushHook = async (input: any) => OUTWARD.has(danger(String(input.tool_input?.command ?? '')) ?? '') ? guardFor(false)(input) : {};
    const hold = async (tool: string, input: Record<string, unknown>, o: { signal: AbortSignal; suggestions?: unknown; decisionReason?: string }, own: Awaited<ReturnType<typeof ready>> | null = null) => {
      if (over) return { behavior: 'deny' as const, message: 'The reply was stopped.', interrupt: true };
      const action = own?.action ?? (tool === 'Bash' ? outwardAction(String(input.command ?? '')) : null);
      const what = own?.what ?? (String(input.description ?? '').trim() || describe(tool, input, root).replace(/^Run: /, '').slice(0, 120));
      const { id: ask, answered } = queueAsk({ chat_id: c.id }, tool, own ? { ...input, ...own.card } : input, root, { signal: o.signal, suggestions: own ? undefined : o.suggestions,
        reason: o.decisionReason?.startsWith('DevOS guard') ? o.decisionReason : null, action: own?.action });
      const h: Held = { ask, action, end: () => end() };
      asks.set(ask, what);
      holding.set(c.id, (holding.get(c.id) ?? new Set()).add(h));
      doing = `Waiting for your tap: ${action ?? 'Allow'}`; push(true);
      const r = await answered;
      asks.delete(ask); holding.get(c.id)?.delete(h); if (!holding.get(c.id)?.size) holding.delete(c.id);
      if (!over) { taps.push(r.behavior === 'allow' ? `> ✓ ${action ?? 'Allowed'}: ${what}` : `> ✗ Not now: ${what}`); doing = r.behavior === 'allow' ? own ? `${action === 'Merge' ? 'Merging' : 'Starting'}: ${what}` : `Running: ${what}` : ''; push(true); }
      return r;
    };
    // The manager's Build and Merge (manager.ts): checked first, so a card is only shown for what can really be done, then
    // held for the tap. The tools do nothing without it, however they came to be called.
    const tapHook = async (input: any) => {
      const tool = String(input.tool_name), no = (why: string) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: why } });
      if (tool === 'Bash') return mergesByHand(String(input.tool_input?.command ?? '')) ? no('Merging goes through merge_build: it checks for conflicts and shows them the card to tap.') : {};
      if (!TAP_TOOLS.includes(tool)) return {};
      if (tool === BUILD_TOOL) {
        await new Promise(r => setTimeout(r, 700));   // the rest of this message, where the buttons may be, arrives in pieces
        if (words.askedWhileBuilding()) return no('No card shown: in the same message you offered them a choice, so they have not told you to build yet. Write your reply and wait. (If they did tell you to build it, call start_build again by itself.)');
      }
      try { await ready(mgr!, tool, input.tool_input ?? {}); } catch (e) { return no(`No card shown: ${(e as Error).message}`); }
      return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'ask' as const, permissionDecisionReason: 'DevOS guard: this waits for their tap.' } };
    };
    const tap = async (tool: string, input: Record<string, unknown>, o: any) => {
      let own: Awaited<ReturnType<typeof ready>>;
      try { own = await ready(mgr!, tool, input); } catch (e) { return { behavior: 'deny' as const, message: `No card shown: ${(e as Error).message}` }; }
      const r = await hold(tool, input, o, own);
      if (r.behavior !== 'allow') return r;
      given.give(tool, input, own.seen);
      return { behavior: 'allow' as const, updatedInput: input };   // without what the card added
    };
    const seen = async (input: any) => {   // what it did, shown under the answer (only what ran)
      const tool = String(input.tool_name), i = (input.tool_input ?? {}) as Record<string, any>, file = shown(String(i.file_path ?? i.notebook_path ?? ''));
      if (tool === 'Read') looked.add(file);
      else if (EDITS.has(tool)) looked.add(`changed: ${file}`);
      else if (tool === 'Grep' || tool === 'Glob') looked.add(`search: ${shown(String(i.pattern ?? ''))}${i.path && i.path !== root ? ` in ${shown(String(i.path))}` : ''}`);
      else if (tool === 'Bash') { const cmd = shown(String(i.command ?? '')).replace(/\s+/g, ' ').slice(0, 160); looked.add(/^git /.test(cmd) ? cmd : `ran: ${cmd}`); }
      else if (tool === 'WebSearch') looked.add(`web: ${i.query ?? ''}`);
      else if (tool === 'WebFetch') looked.add(`web: ${hostOf(i.url)}`);
      return {};
    };
    // Gemini, if they chose it (not with full access: that is Claude Code; nor when they picked a Claude model for this chat).
    // If Gemini is busy or slow (it answered 503 "high demand", once after a full minute, on 2026-12-14), Claude answers.
    let by = 'claude';
    // The morning brief's chat (threads.ts): Claude with the developer's list, and tools to act on it; never Gemini.
    // The end-of-day summary's (daysummary.ts) works the same way, and can also correct the summary.
    const day = !root && isDayChat(c.id), brief = day || (!root && isBriefChat(c.id));
    const owner = c.activity_id ? { kind: 'activity' as const, id: c.activity_id } : c.idea_id && getIdea(c.idea_id) ? { kind: 'note' as const, id: c.idea_id } : null;
    const mcpServers = { devos: mgr ? createSdkMcpServer({ name: 'devos', version: '1.0.0', tools: [optionsTool(o => { options = JSON.stringify(o); }), ...recordTools(),
      ...managerTools({ project: mgr, chatId: c.id, taps: given, stopped: () => over, built })] }) : chatTools(brief ? null : owner, o => { options = JSON.stringify(o); }, words.askedWhileBuilding, () => over, built, true,
      root && !investigate ? tuneTool({ chat_id: c.id }, () => c.project && c.project !== GENERAL ? c.project : null, () => tuneFolder(c.id, c.project)) : null) };
    if (!root && !brief && !owner && !mgr && !attached && engine() === 'gemini' && !ownPick(pickScope(c))) {
      try {
        const g = await geminiAnswer(system(c.project, c.idea_id, null, true, null, last.text), past, last,
          t => { if (!over) text = t; push(); }, d => { doing = d; push(true); }, cut.signal);
        if (over) return;
        text = g.text;
        update(reply.id, { text, status: 'done', cost_usd: null, engine: 'gemini', looked: g.sources.length ? JSON.stringify(g.sources.map(s => `web: ${s}`)) : null } as any);
        return finish();
      } catch (e) {
        if (over) return;
        text = ''; by = 'claude (Gemini was busy)';
        doing = 'Gemini is busy right now; Claude is answering'; push(true);
        console.log(`[chat] Gemini failed, Claude answers: ${(e as Error).message.slice(0, 160)}`);
      }
    }
    // Without the code: Claude may search the web and read a page, nothing else (no files, no commands).
    const webOnly = async (tool: string, input: any) => ['WebSearch', 'WebFetch', BUILD_TOOL, MOVE_TOOL, OPTIONS_TOOL, ...RECORD_TOOLS, ...(mgr ? [...MANAGER_TOOLS, ...TAP_TOOLS] : [])].includes(tool) || inMem(tool, input) || inFiles(tool, input)
      ? { behavior: 'allow' as const, updatedInput: input } : { behavior: 'deny' as const, message: "Only web search (and the project's memory notes) are available in this chat." };
    // Reads in the working folder (the companion's data) would pass unasked: the same fence runs as a hook first.
    const webHook = async (input: any) => {
      const r = await webOnly(String(input.tool_name), input.tool_input ?? {});
      if (r.behavior === 'allow' && input.tool_name === 'Read' && !inFiles('Read', input.tool_input ?? {})) looked.add(`memory: ${String(input.tool_input?.file_path ?? '').split('/').pop()}`);
      return r.behavior === 'allow' ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: r.message } };
    };
    const BRIEF_TOOLS = ['mcp__threads__update_thread', 'mcp__threads__add_thread', 'mcp__threads__start_build', ...(day ? DAY_TOOLS : []), OPTIONS_TOOL, ...RECORD_TOOLS];
    // An investigation only looks; the hook holds even where their settings allow more (an allow rule skips canUseTool).
    const looks = (tool: string, i: Record<string, unknown>) => ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch', OPTIONS_TOOL, ...RECORD_TOOLS].includes(tool) || (tool === 'Bash' && onlyLooks(String(i.command ?? ''), root!));
    const LOOK_ONLY = 'An investigation only looks (read, search, read-only commands): say in your answer what you would change or run.';
    const lookHook = async (input: any) => looks(String(input.tool_name), input.tool_input ?? {}) ? {}
      : { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: LOOK_ONLY } };
    const setup = root && investigate
      ? { settingSources: ['user', 'project', 'local'], permissionMode: 'default', cwd: root, maxTurns: 40,
          disallowedTools: ['AskUserQuestion', 'EnterPlanMode', ...EDITS],
          mcpServers: { devos: chatTools(owner, o => { options = JSON.stringify(o); }, words.askedWhileBuilding, () => over, built, false) }, allowedTools: [OPTIONS_TOOL, ...RECORD_TOOLS],
          hooks: { PreToolUse: [{ hooks: [lookHook] }], PostToolUse: [{ hooks: [seen] }] },
          canUseTool: async (tool: string, input: Record<string, unknown>) => looks(tool, input)
            ? { behavior: 'allow' as const, updatedInput: input } : { behavior: 'deny' as const, message: LOOK_ONLY } }
      : root
      ? { settingSources: ['user', 'project', 'local'], permissionMode: bypassOn(c.project ?? GENERAL) ? 'auto' : 'default', cwd: root, maxTurns: 100,
          // It asks in its reply, with buttons (offer_options). A manager leaves changing files to builds, which start on a tap.
          disallowedTools: ['AskUserQuestion', 'EnterPlanMode', ...(mgr ? EDITS : [])],
          mcpServers, allowedTools: [OPTIONS_TOOL, TUNE_TOOL, ...RECORD_TOOLS, ...(mgr ? MANAGER_TOOLS : owner ? [BUILD_TOOL, MOVE_TOOL] : [])],
          hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [pushHook] }, ...(mgr ? [{ hooks: [tapHook] }] : [])], PostToolUse: [{ hooks: [seen] }] },
          canUseTool: async (tool: string, input: Record<string, unknown>, o: any) =>
            mgr && TAP_TOOLS.includes(tool) ? tap(tool, input, o) : ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'].includes(tool) || (tool === 'Bash' && onlyLooks(String(input.command ?? ''), root))
              ? { behavior: 'allow' as const, updatedInput: input } : hold(tool, input, o) }
      : brief
        // No built-in tools at all: only its own, allowed by name (nothing else exists to ask about).
        ? { tools: attached ? ['Read'] : [], mcpServers: { ...mcpServers, threads: briefTools(id => built({ how: 'started', task_id: id })), ...(day ? { day: dayTools(c.id, () => over) } : {}) }, allowedTools: [...BRIEF_TOOLS, ...(attached ? [`Read(/${FILES_DIR}**)`] : [])], permissionMode: 'dontAsk', maxTurns: 12, cwd: DATA }
        : { tools: ['WebSearch', 'WebFetch', 'Read'], mcpServers,
          canUseTool: async (tool: string, input: Record<string, unknown>, o: any) => mgr && TAP_TOOLS.includes(tool) ? tap(tool, input, o) : webOnly(tool, input),
          hooks: { PreToolUse: [{ hooks: [webHook] }, ...(mgr ? [{ hooks: [tapHook] }] : [])] }, permissionMode: 'default', maxTurns: mgr ? 20 : 10, cwd: DATA };
    const instructions = system(c.project, c.idea_id, root ? { folder, started: past.length > 0, ...(investigate ? {} : { tuneFrom: tuneFolder(c.id, c.project === GENERAL ? null : c.project) }) } : null, !root, c.activity_id ?? null, last.text, mgr && sheet(mgr, c.id));
    let choice = claudeChoice('chat', pickScope(getChat(c.id) ?? c));   // picked for this chat, else for all chats, else the same as builds (claude.ts)
    let why = '';   // Auto's reason, shown under the answer
    if (choice.model === AUTO && investigate) { choice = { ...choice, model: 'sonnet', effort: choice.effort ?? 'medium' }; why = 'an investigation from the queue: Sonnet, to keep a batch light'; }
    if (choice.model === AUTO) { const p = (root && deployPick(last.text)) || chatPick(last.text, !!root); choice = { ...choice, model: p.model, effort: choice.effort ?? p.effort }; why = p.why; }
    let ran = choice.model;
    // Which model and effort answers (asked 2026-12-23: always see it), and why when Auto picked.
    const said = () => `${modelLabel(ran)}${choice.effort ? ` · ${choice.effort}` : ''}${why ? ` (auto: ${why})` : ''}${by === 'claude' ? '' : ` · ${by.replace(/^claude /, '')}`}`;
    using = said(); push(true);
    q = query({ prompt, options: { pathToClaudeCodeExecutable: CLAUDE_BIN, model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}), systemPrompt: day ? daySystem(c.id) : brief ? briefSystem() : root ? { type: 'preset', preset: 'claude_code', append: instructions } : instructions,
      settingSources: [], persistSession: false, includePartialMessages: true, env: agentEnv(), ...setup } as any });
    for await (const m of q) {
      words.see(m);
      const ev = (m as any).event;
      if (m.type === 'system' && (m as any).subtype === 'init') { learnModel(choice.model, (m as any).model); ran = (m as any).model ?? ran; using = said(); push(true); }   // "Sonnet 5.6", not just "Sonnet"
      if (m.type === 'stream_event' && ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { text += ev.delta.text; push(); }
      if (m.type === 'stream_event' && ev?.type === 'message_start' && text) { text += '\n\n'; }   // a new turn after looking
      if (m.type === 'assistant' && !root) for (const b of (m as any).message?.content ?? []) {
        if (b.type !== 'tool_use') continue;
        const i = b.input ?? {};
        if (b.name === 'WebSearch') { doing = `Searching the web: ${i.query ?? ''}`; looked.add(`web: ${i.query ?? ''}`); }
        if (b.name === 'WebFetch') { let host = String(i.url ?? ''); try { host = new URL(host).host; } catch {} doing = `Reading ${host}`; looked.add(`web: ${host}`); }
        if (RECORD_TOOLS.includes(b.name)) { doing = 'Looking through your notes, tasks and activities'; looked.add('DevOS records'); }
        if (mgr && managerDoing(b.name)) doing = managerDoing(b.name)!;
        if (b.name === 'mcp__threads__update_thread') { doing = `Marking it ${i.status ?? ''}`; looked.add(`marked ${i.status ?? ''}: ${i.id ?? ''}`); }
        if (b.name === 'mcp__threads__add_thread') { doing = 'Adding it to your list'; looked.add(`added: ${i.title ?? ''}`); }
        if (b.name === 'mcp__day__fix_summary') { doing = 'Correcting the summary'; looked.add('corrected the summary'); }
        if (b.name === 'mcp__day__mark_record') { doing = `Marking it ${i.status ?? ''}`; looked.add(`marked ${i.status ?? ''}: ${i.id ?? ''}`); }
        if (b.name === 'mcp__threads__start_build') { doing = 'Starting the build'; looked.add(`build started: ${i.id ?? ''}`); }
        push(true);
      }
      if (m.type === 'assistant' && root) for (const b of (m as any).message?.content ?? []) {
        if (b.type !== 'tool_use') continue;
        const i = b.input ?? {}, file = shown(String(i.file_path ?? i.notebook_path ?? ''));
        if (RECORD_TOOLS.includes(b.name)) looked.add('DevOS records');
        doing = mgr && managerDoing(b.name) ? managerDoing(b.name)! : RECORD_TOOLS.includes(b.name) ? 'Looking through your notes, tasks and activities' : b.name === 'Read' ? `Reading ${file}` : EDITS.has(b.name) ? `Changing ${file}` : b.name === 'Bash' ? `Running: ${shown(String(i.command ?? '')).replace(/\s+/g, ' ').slice(0, 120)}`
          : b.name === 'Grep' || b.name === 'Glob' ? `Searching for ${shown(String(i.pattern ?? ''))}` : b.name === 'WebSearch' ? `Searching the web: ${i.query ?? ''}`
          : b.name === 'WebFetch' ? `Reading ${hostOf(i.url)}` : `Using ${String(b.name).replace(/^mcp__/, '').replace(/__/g, ': ')}`;
        push(true);
      }
      if (m.type === 'result') { res = m; if (root) break; }   // a command left in the background would keep the reply open
    }
    if (limit) clearTimeout(limit);
    if (late) throw new Error(`Stopped after ${INVESTIGATE_MINUTES} minutes without an answer. Investigate it again, or ask about one part of it.`);
    if (over) return;
    if (res?.is_error) throw new Error(String(res.result ?? res.subtype ?? 'error').slice(0, 300));
    text = [...taps, words.whole(String(res?.result ?? text).trim() || text)].join('\n\n');
    const cost = typeof res?.total_cost_usd === 'number' ? res.total_cost_usd : null;
    update(reply.id, { text, status: 'done', cost_usd: cost, engine: using, looked: looked.size ? JSON.stringify([...looked].slice(0, 30)) : null, options } as any);
  } catch (e) {
    if (limit) clearTimeout(limit);
    if (over) return;   // ended on purpose, and already written down
    update(reply.id, { text, status: 'error', error: (e as Error).message.slice(0, 300) });
  }
  finish();
}

/** Gemini, streamed, with Google Search: the chat history as turns, the same instructions as Claude gets. */
async function geminiAnswer(sys: string, past: Msg[], last: Msg, onText: (t: string) => void, onDoing: (d: string) => void, stop: AbortSignal) {
  const key = geminiKey(); if (!key) throw new Error('No Gemini key on the Mac yet');
  const contents = [...past, last].map(m => ({ role: m.role === 'you' ? 'user' : 'model', parts: [{ text: m.text }] }));
  // Google Search through Gemini has its own quota: on the developer's key it answered 429 "quota exceeded" while plain
  // calls worked (2026-12-14). Then answer without the web, and don't try search again for a day.
  let search = geminiSearch();
  const make = () => JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents, ...(search ? { tools: [{ google_search: {} }] } : {}) });
  let r!: Response;
  for (const wait of [0, 2_000, 0]) {   // "high demand" at busy times: one more try, then Claude answers instead
    if (wait) await new Promise(res => setTimeout(res, wait));
    const ctl = new AbortController(); const slow = setTimeout(() => ctl.abort(new Error('Gemini took over 25 s to start answering')), 25_000);
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_CHAT}:streamGenerateContent?alt=sse`, {
        method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' }, body: make(),
        signal: AbortSignal.any([ctl.signal, stop, AbortSignal.timeout(90_000)]) });
    } finally { clearTimeout(slow); }
    if (r.status === 429 && search) {
      search = false; setSetting('gemini_search_off_until', new Date(Date.now() + 86_400_000).toISOString());
      onDoing("Gemini can't search the web on this key; answering without it"); continue;
    }
    if (r.ok || ![429, 500, 502, 503, 504].includes(r.status)) break;
  }
  if (!r.ok) { const j = await r.json().catch(() => ({})) as any; throw new Error(`Gemini ${r.status}: ${j?.error?.message ?? 'error'}`.slice(0, 240)); }
  let text = '', buf = ''; const sources = new Set<string>(); const dec = new TextDecoder();
  for await (const chunk of r.body as any as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      let j: any; try { j = JSON.parse(line.slice(5)); } catch { continue; }
      const cand = j.candidates?.[0];
      for (const p of cand?.content?.parts ?? []) if (p.text && !p.thought) { text += p.text; onText(text); }
      const g = cand?.groundingMetadata;
      if (g?.webSearchQueries?.length) onDoing(`Searched the web: ${g.webSearchQueries[0]}`);
      for (const ch of g?.groundingChunks ?? []) if (ch.web?.title) sources.add(ch.web.title);
    }
  }
  if (!text.trim()) throw new Error('Gemini gave no answer');
  return { text: text.trim(), sources: [...sources].slice(0, 8) };
}

/** Talk about a note: its conversation, started on first use. */
export function noteSay(ideaId: string, text: string, code = false, late = false, of?: string) {
  const i = getIdea(ideaId); if (!i) throw new Error('no such note');
  const c = i.chat_id ? getChat(i.chat_id) : undefined;
  return say(c ? c.id : null, text, i.project, ideaId, code, null, { late, of });
}

/** Talk to a project's manager: its one conversation, started on first use. */
export const managerSay = (project: string, text: string, late = false, of?: string) => {
  if (!text.trim()) throw new Error('say something first');
  return say(managerChat(project), text, project, null, false, null, { late, of });
};

/** Answer the note itself (it asks something, or the developer tapped "Ask Claude"). */
export function askNote(ideaId: string, code = false, pick?: { model?: unknown; effort?: unknown }) {
  const i = getIdea(ideaId); if (!i) throw new Error('no such note');
  if (i.chat_id && getChat(i.chat_id)) return chatView(i.chat_id);
  return say(null, i.text, i.project, ideaId, code, null, { pick });
}

/** A conversation started before its note was filed ("Ask Claude" while jotting): attach it once the note exists. */
export function attachChat(cid: string, ideaId: string) {
  const c = getChat(cid), i = getIdea(ideaId); if (!c || !i) return;
  db.prepare('update chats set idea_id = ?, project = ?, title = ? where id = ?').run(ideaId, i.project, i.title.slice(0, 80), cid);
  linkChat(ideaId, cid);
  movePick(`chat:${cid}`, `chat:note:${ideaId}`);
  emit(null, 'chat', { chat: getChat(cid) });
}

/** Add one message, or (no message id) a short summary of the conversation, to its note (or, with no note, a new note). */
export async function keepAsNote(cid: string, mid: string | null) {
  const c = getChat(cid); if (!c) throw new Error('no such chat');
  let text: string;
  if (mid) {
    const m = db.prepare('select * from chat_messages where id = ? and chat_id = ?').get(mid, cid) as Msg | undefined;
    if (!m) throw new Error('no such message'); text = m.text;
  } else {
    const all = messages(cid).filter(m => m.status === 'done').map(m => `${m.role === 'you' ? 'Developer' : 'Claude'}: ${m.text}`).join('\n\n');
    let res: any = null;
    for await (const m of query({ prompt: `Summarize this chat as a note the developer keeps: what they want, what was decided, and open questions. `
      + `Plain text, under 120 words, no preamble.\n\n${all}`, options: { pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'haiku', tools: [], settingSources: [],
      persistSession: false, maxTurns: 1, env: agentEnv(), cwd: DATA } as any })) if (m.type === 'result') res = m;
    if (res?.is_error || !res?.result) throw new Error("Couldn't summarize the chat");
    text = String(res.result).trim();
  }
  if (c.idea_id && getIdea(c.idea_id)) return { idea: addToIdea(c.idea_id, text) };
  const idea = createIdea({ project: c.project || GENERAL, text, urgency: 'month', by: { project: c.project ? 'you' : 'ai', urgency: 'ai' } });
  return { idea };
}

/** Point a chat at a project (its notes then come into the chat). */
export function setChatProject(cid: string, project: string | null) {
  if (managedBy(cid)) throw new Error('a manager stays with its project');
  db.prepare('update chats set project = ?, updated_at = ? where id = ?').run(project || null, now(), cid);
  emit(null, 'chat', { chat: getChat(cid) });
  return getChat(cid);
}
