// Talking to Claude about a note (asked 2026-12-14; first a separate "chat", folded into notes the same day).
// Every conversation belongs to a note, so it is filed under a project, comes back with the note's reminders, and is
// one place with everything said about it. A note that asks something is answered by itself; "Ask Claude" when
// jotting answers any note; and any note can be talked through later.
// By default Claude is called with nothing loaded (no tools, no codebase, no project files: measured 1.2-2.3 s to the
// first words, against much longer for an agent), streamed to the phone as it writes. It knows the note, your
// projects' one-line descriptions and the note's project's other open notes.
// "Look in the code" (asked 2026-12-14): for a note in a project with code, Claude may read that project, read-only:
// Read, Grep, Glob inside its folder (never .env or key files) and git's read commands, to answer "is X built? is it
// deployed?". Nothing can be changed or run. A reply, or a summary of the conversation, can be added to the note.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { randomBytes } from 'node:crypto';
import { CLAUDE_BIN, DATA, PROJECTS_DIR, agentEnv } from './config.ts';
import { realpathSync } from 'node:fs';
import { isAbsolute, resolve, relative } from 'node:path';
import { db, now } from './db.ts';
import { emit, flash } from './events.ts';
import { GENERAL, createIdea, listIdeas, getIdea, linkChat, touchIdea, addToIdea, hasCode } from './ideas.ts';
import { projectsWithDescriptions } from './inbox.ts';

const MODEL = process.env.DEVOS_CHAT_MODEL ?? 'sonnet';
const HISTORY = 30;   // messages of the chat sent back each turn

export type Chat = { id: string; project: string | null; title: string; created_at: string; updated_at: string; idea_id: string | null };
export type Msg = { id: string; chat_id: string; role: 'you' | 'claude'; text: string; status: 'writing' | 'done' | 'error'; error: string | null; cost_usd: number | null; at: string; looked?: string | null };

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

export function deleteChat(cid: string) {
  db.prepare('delete from chat_messages where chat_id = ?').run(cid); db.prepare('delete from chats where id = ?').run(cid);
  emit(null, 'chat_deleted', { id: cid });
}

function system(project: string | null, ideaId: string | null = null, code = false) {
  const note = ideaId ? getIdea(ideaId) : undefined;
  const projects = projectsWithDescriptions().filter(p => p.name !== GENERAL)
    .map(p => `- ${p.name}${p.description ? `: ${p.description}` : ''}${p.has_code ? '' : ' (notes only)'}`).join('\n');
  const notes = project ? listIdeas().filter(i => i.project === project && i.id !== ideaId && !['deployed', 'dropped'].includes(i.status as string)).slice(0, 40)
    .map(i => `- [${i.status}, ${i.urgency}] ${i.title}`).join('\n') : '';
  return `You are a quick thinking partner for a solo developer who runs many projects at once and keeps lots of ideas.
They talk to you from their phone, often by voice, so messages may ramble or repeat: work out what they mean.
Answer fast and short: a few sentences or a short list. Ask one good question when it helps them decide.
Be concrete and practical; say plainly when something is a guess. Write code only if asked, and keep it short.
${code ? `You can read the code of "${project}" (your working folder), read-only: Read, Grep, Glob, and git's read commands
through Bash (log, show, status, branch incl. -r, tag, diff, ls-files). Nothing else is allowed, and nothing can be
changed. When they ask what is built, how something works or where it is, look before answering: search, read the few
files that matter, and name them. For "is it deployed?", check git (is it on the main branch, pushed to origin, tagged)
and any deploy config, say what that shows and how sure you are: the code alone can't prove what is live.
Keep the answer short.` : `You cannot see their code or run anything; you only know what is below and what they tell you.`}
Today is ${new Date().toDateString()}.

Their projects:
${projects || '(none listed yet)'}
${note ? `\nThis conversation is about their note in ${note.project === GENERAL ? 'no particular project' : `"${note.project}"`} (${note.status}, ${note.urgency ?? 'no urgency'}):
"${note.title}"
${note.text}` : ''}
${project && project !== GENERAL ? `\nOther open notes in "${project}":\n${notes || '(none)'}` : ''}`;
}

function update(mid: string, f: Partial<Msg>) {
  const keys = Object.keys(f); if (!keys.length) return;
  db.prepare(`update chat_messages set ${keys.map(k => `${k} = ?`).join(', ')} where id = ?`).run(...keys.map(k => (f as any)[k]), mid);
}

/** Add your message, then stream Claude's answer to the phone ('chat' events). Returns at once with both messages. */
export function say(cid: string | null, text: string, project: string | null = null, ideaId: string | null = null, code = false) {
  text = text.trim(); if (!text) throw new Error('say something first');
  const t = now();
  if (!cid) {
    cid = id();
    db.prepare('insert into chats (id, project, title, created_at, updated_at, idea_id) values (?, ?, ?, ?, ?, ?)').run(cid, project || null, text.slice(0, 80), t, t, ideaId);
    if (ideaId) linkChat(ideaId, cid);
  }
  const c = getChat(cid); if (!c) throw new Error('no such chat');
  const you: Msg = { id: id(), chat_id: cid, role: 'you', text, status: 'done', error: null, cost_usd: null, at: t };
  const reply: Msg = { id: id(), chat_id: cid, role: 'claude', text: '', status: 'writing', error: null, cost_usd: null, at: new Date(Date.parse(t) + 1).toISOString() };
  for (const m of [you, reply]) db.prepare('insert into chat_messages (id, chat_id, role, text, status, error, cost_usd, at) values (?, ?, ?, ?, ?, ?, ?, ?)').run(m.id, m.chat_id, m.role, m.text, m.status, m.error, m.cost_usd, m.at);
  db.prepare('update chats set updated_at = ? where id = ?').run(t, cid);
  const ideaOf = getChat(cid)!.idea_id; if (ideaOf && getIdea(ideaOf)) touchIdea(ideaOf);
  emit(null, 'chat', { chat: getChat(cid), message: you });
  emit(null, 'chat', { chat: getChat(cid), message: reply });
  void answer(c, reply, code);
  return { chat: getChat(cid)!, messages: [you, reply] };
}

/** Code mode's fence: the project folder, read-only, no secrets. */
const SECRET = /(^|\/)(\.env[^/]*|.*\.(pem|key|p12|keystore|jks)|id_(rsa|ed25519)[^/]*|\.npmrc|\.netrc|credentials[^/]*|secrets?[^/]*|service-account[^/]*\.json|google-services\.json)$/i;
const GIT_READ = /^git (log|show|status|branch|tag|diff|ls-files|describe|rev-parse|shortlog|blame)\b[^;&|<>`$\n]*$/;
export function codeGuard(root: string) {
  const inside = (p: unknown) => {
    if (p === undefined || p === null || p === '') return true;   // defaults to the project folder
    const abs = resolve(root, String(p));
    let real = abs; try { real = realpathSync(abs); } catch {}
    const rel = relative(root, real);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  };
  const secretIn = (cmd: string) => cmd.split(/\s+/).some(t => SECRET.test(t.replace(/^[^:]*:/, '').replace(/^['"]|['"]$/g, '')));
  return async (tool: string, input: Record<string, unknown>) => {
    const no = (why: string) => ({ behavior: 'deny' as const, message: `Not allowed in this read-only chat: ${why}` });
    if (tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
      const p = tool === 'Read' ? input.file_path : input.path;
      if (!inside(p)) return no('only this project\'s folder can be read');
      if (SECRET.test(String(p ?? '')) || (tool !== 'Read' && SECRET.test(String(input.pattern ?? input.glob ?? '')))) return no('secrets (.env, keys) stay unread');
      return { behavior: 'allow' as const, updatedInput: input };
    }
    if (tool === 'Bash') {
      const cmd = String(input.command ?? '').trim();
      if (secretIn(cmd)) return no('secrets (.env, keys) stay unread');
      const parts = cmd.split(/\s*(?:;|&&)\s*/).filter(Boolean);   // "git status; git log" is fine: each part is checked
      return parts.length > 0 && parts.every(c => GIT_READ.test(c)) ? { behavior: 'allow' as const, updatedInput: input }
        : no('only git\'s read commands (log, show, status, branch, tag, diff…)');
    }
    return no(`${tool} isn't available here`);
  };
}

async function answer(c: Chat, reply: Msg, code = false) {
  const root = code && c.project && c.project !== GENERAL && hasCode(c.project) ? realpathSync(`${PROJECTS_DIR}/${c.project}`) : null;
  const looked = new Set<string>(); let doing = '';   // what it read, searched and checked, for the phone
  const past = messages(c.id).filter(m => m.id !== reply.id && m.status === 'done').slice(-HISTORY);
  const last = past.pop()!;
  const transcript = past.map(m => `${m.role === 'you' ? 'Developer' : 'You'}: ${m.text}`).join('\n\n');
  const prompt = transcript ? `The chat so far:\n\n${transcript}\n\nDeveloper: ${last.text}` : last.text;
  let text = ''; let lastSent = 0;
  const push = (force = false) => {   // a few updates a second is plenty for the phone
    if (!force && Date.now() - lastSent < 250) return;
    lastSent = Date.now(); flash('chat_delta', { chat_id: c.id, id: reply.id, text, doing });
  };
  try {
    let res: any = null;
    // Claude Code lets reads inside the folder and read-only commands through without asking, so canUseTool alone never
    // sees them: the same fence runs as a PreToolUse hook on every tool call (found 2026-12-14: a chained
    // `git status; git log` ran unasked).
    const guard = root ? codeGuard(root) : null;
    const hook = async (input: any) => {
      const tool = String(input.tool_name), i = (input.tool_input ?? {}) as Record<string, any>;
      const r = await guard!(tool, i);
      if (r.behavior === 'allow') {   // only what it was allowed to look at goes on the list shown with the answer
        const where = String(i.file_path ?? i.pattern ?? i.command ?? i.path ?? '');
        const short = where.startsWith(root!) ? where.slice(root!.length + 1) : where;
        looked.add(tool === 'Read' || tool === 'Bash' ? short : `search: ${short}`);
      }
      return r.behavior === 'allow' ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: r.message } };
    };
    const options = root
      ? { tools: ['Read', 'Grep', 'Glob', 'Bash'], canUseTool: guard, hooks: { PreToolUse: [{ hooks: [hook] }] }, permissionMode: 'default', maxTurns: 24, cwd: root }
      : { tools: [], maxTurns: 1, cwd: DATA };
    for await (const m of query({ prompt, options: { pathToClaudeCodeExecutable: CLAUDE_BIN, model: MODEL, systemPrompt: system(c.project, c.idea_id, !!root),
      settingSources: [], persistSession: false, includePartialMessages: true, env: agentEnv(), ...options } as any })) {
      const ev = (m as any).event;
      if (m.type === 'stream_event' && ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { text += ev.delta.text; push(); }
      if (m.type === 'stream_event' && ev?.type === 'message_start' && text) { text += '\n\n'; }   // a new turn after looking
      if (m.type === 'assistant' && root) for (const b of (m as any).message?.content ?? []) {
        if (b.type !== 'tool_use') continue;
        const i = b.input ?? {};
        const where = String(i.file_path ?? i.pattern ?? i.command ?? i.path ?? '');
        const short = where.startsWith(root) ? where.slice(root.length + 1) : where;
        doing = b.name === 'Read' ? `Reading ${short}` : b.name === 'Bash' ? `Checking git: ${short.replace(/^git /, '')}` : `Searching for ${short}`;
        push(true);
      }
      if (m.type === 'result') res = m;
    }
    if (res?.is_error) throw new Error(String(res.result ?? res.subtype ?? 'error').slice(0, 300));
    text = String(res?.result ?? text).trim() || text;
    const cost = typeof res?.total_cost_usd === 'number' ? res.total_cost_usd : null;
    update(reply.id, { text, status: 'done', cost_usd: cost, looked: root ? JSON.stringify([...looked].slice(0, 30)) : null });
  } catch (e) {
    update(reply.id, { text, status: 'error', error: (e as Error).message.slice(0, 300) });
  }
  push(true);
  emit(null, 'chat', { chat: getChat(c.id), message: db.prepare('select * from chat_messages where id = ?').get(reply.id) });
  const ideaOf = getChat(c.id)?.idea_id; const idea = ideaOf ? getIdea(ideaOf) : undefined;
  if (idea) emit(null, 'idea', idea);   // its reply count changed
}

/** Talk about a note: its conversation, started on first use. */
export function noteSay(ideaId: string, text: string, code = false) {
  const i = getIdea(ideaId); if (!i) throw new Error('no such note');
  const c = i.chat_id ? getChat(i.chat_id) : undefined;
  return say(c ? c.id : null, text, i.project, ideaId, code);
}

/** Answer the note itself (it asks something, or the developer tapped "Ask Claude"). */
export function askNote(ideaId: string, code = false) {
  const i = getIdea(ideaId); if (!i) throw new Error('no such note');
  if (i.chat_id && getChat(i.chat_id)) return chatView(i.chat_id);
  return say(null, i.text, i.project, ideaId, code);
}

/** A conversation started before its note was filed ("Ask Claude" while jotting): attach it once the note exists. */
export function attachChat(cid: string, ideaId: string) {
  const c = getChat(cid), i = getIdea(ideaId); if (!c || !i) return;
  db.prepare('update chats set idea_id = ?, project = ?, title = ? where id = ?').run(ideaId, i.project, i.title.slice(0, 80), cid);
  linkChat(ideaId, cid);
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
  db.prepare('update chats set project = ?, updated_at = ? where id = ?').run(project || null, now(), cid);
  emit(null, 'chat', { chat: getChat(cid) });
  return getChat(cid);
}
