// The ingestor (asked 2026-12-16): work that lives in another system comes into a DevOS project by itself. A source
// is an adapter (CutCRM first; Slack and others later) with a schedule and a project. Every pull brings new items in,
// updates changed ones, and closes the ones the other system no longer lists as open. Each new item is assessed by
// Claude reading the project's code (read-only, one at a time): what's asked, whether it's built, what's wrong, how to
// fix it, and a priority (from the deadline when there is one). From the phone: build it now (watch it), or switch it
// to the background (an automatic run that asks on the phone when it needs you). A finished, merged build marks the
// item done in DevOS; marking it done in the other system is a separate, confirmed step.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { CLAUDE_BIN, MODEL, agentEnv } from './config.ts';
import { db, now, getTask } from './db.ts';
import { emit, subscribe } from './events.ts';
import { linkedFolder, projectFolders, repoDir } from './folders.ts';
import { codeGuard, say, INVESTIGATE_MINUTES, STOPPED } from './chat.ts';
import { execFileSync } from 'node:child_process';
import { startTask, resume } from './agent.ts';
import { setAutoRun } from './autorun.ts';
import { notify } from './push.ts';
import { cutcrm } from './sources/cutcrm.ts';
import { standing } from './checks.ts';

/** One piece of work as the other system has it. */
export type Item = { externalId: string; title: string; description: string; type: string | null; contact: string | null;
  by: string | null; deadline: string | null; open: boolean; notes: string; why: string };
export type Adapter = { pull(): Promise<Item[]>; markDone?(externalId: string): Promise<void> };

db.exec(`
  create table if not exists sources (
    id text primary key, kind text not null, name text not null, project text not null, config text not null,
    every_hours real not null default 4, enabled integer not null default 1,
    last_run text, last_ok text, last_error text, next_run text, last_new integer);
  create table if not exists activities (
    id text primary key, source text not null, external_id text not null, project text not null,
    title text not null, description text not null, type text, contact text, assigned_by text, deadline text, notes text,
    why text, crm_open integer not null default 1,
    status text not null default 'new',            -- new, assessing, assessed, building, built (to review), done
    assessment text, assess_error text, assessed_at text, assess_usd real,
    priority integer, priority_why text, task_id text, background integer not null default 0,
    crm_done_at text, done_at text, created_at text not null, updated_at text not null, hash text);
`);
{ const have = new Set((db.prepare('pragma table_info(activities)').all() as { name: string }[]).map(c => c.name));
  // investigate: queued, running, done or failed (below); its note: the finding's first line, or why it failed.
  for (const c of ['chat_id', 'investigate', 'investigate_at', 'investigated_at', 'investigate_note']) if (!have.has(c)) db.exec(`alter table activities add column ${c} text`);
  // done_why: DevOS found it in the code and marked it done (donecheck.ts).
  if (!have.has('done_why')) db.exec('alter table activities add column done_why text'); }

export type Source = { id: string; kind: string; name: string; project: string; config: string; every_hours: number; enabled: number;
  last_run: string | null; last_ok: string | null; last_error: string | null; next_run: string | null; last_new: number | null };
export type Activity = { id: string; source: string; external_id: string; project: string; title: string; description: string;
  type: string | null; contact: string | null; assigned_by: string | null; deadline: string | null; notes: string | null; why: string | null;
  crm_open: number; status: string; assessment: string | null; assess_error: string | null; assessed_at: string | null; assess_usd: number | null;
  priority: number | null; priority_why: string | null; task_id: string | null; background: number; crm_done_at: string | null;
  done_at: string | null; created_at: string; updated_at: string; hash: string | null; chat_id: string | null;
  investigate: string | null; investigate_at: string | null; investigated_at: string | null; investigate_note: string | null; done_why?: string | null };

const ADAPTERS: Record<string, (cfg: any) => Adapter> = { cutcrm };
/** For tests: a stand-in for a real system. */
export const registerAdapter = (kind: string, f: (cfg: any) => Adapter) => { ADAPTERS[kind] = f; };
const adapterOf = (s: Source) => { const f = ADAPTERS[s.kind]; if (!f) throw new Error(`no adapter for ${s.kind}`); return f(JSON.parse(s.config)); };
const adapters = new Map<string, Adapter>();   // one per source: keeps its sign-in between pulls
const adapter = (s: Source) => { let a = adapters.get(s.id); if (!a) { a = adapterOf(s); adapters.set(s.id, a); } return a; };

export const listSources = () => db.prepare('select * from sources order by name').all() as Source[];
export const getSource = (id: string) => db.prepare('select * from sources where id = ?').get(id) as Source | undefined;
const getRow = (id: string) => db.prepare('select * from activities where id = ?').get(id) as Activity | undefined;

/** For the phone: the assessment parsed, the task's status alongside. */
export function view(a: Activity) {
  const t = a.task_id ? getTask(a.task_id) : undefined;
  return { ...a, assessment: a.assessment ? JSON.parse(a.assessment) : null, task_status: t?.status ?? null, source_name: getSource(a.source)?.name ?? a.source, check: standing('activity', a) };
}
export const getActivity = (id: string) => { const a = getRow(id); return a ? view(a) : undefined; };
export const listActivities = (project?: string) => (db.prepare(`select * from activities ${project ? 'where project = ?' : ''}
  order by case status when 'done' then 1 else 0 end, coalesce(priority, 5), coalesce(json_extract(assessment, '$.priority'), 5), coalesce(deadline, '9999'), created_at`).all(...(project ? [project] : [])) as Activity[]).map(view);

function save(id: string, f: Partial<Activity>) {
  const k = Object.keys(f);
  db.prepare(`update activities set ${k.map(x => `${x} = ?`).join(', ')}, updated_at = ? where id = ?`).run(...k.map(x => (f as any)[x]), now(), id);
  const a = getActivity(id); if (a) emit(null, 'activity', a);
  return a!;
}

/** Add or change a source (the phone's Sources page, or setup). */
export function upsertSource(s: { id: string; kind: string; name: string; project: string; config: unknown; every_hours?: number; enabled?: boolean }) {
  if (!ADAPTERS[s.kind]) throw new Error(`unknown kind ${s.kind}`);
  db.prepare(`insert into sources (id, kind, name, project, config, every_hours, enabled) values (?, ?, ?, ?, ?, ?, ?)
    on conflict(id) do update set kind = excluded.kind, name = excluded.name, project = excluded.project, config = excluded.config,
    every_hours = excluded.every_hours, enabled = excluded.enabled`)
    .run(s.id, s.kind, s.name, s.project, JSON.stringify(s.config), s.every_hours ?? 4, s.enabled === false ? 0 : 1);
  adapters.delete(s.id);
  emit(null, 'sources', { sources: listSources() });
  return getSource(s.id)!;
}

// ---- Priority: from the deadline when there is one, else from the assessment. 1 = most urgent. ----
export function deadlinePriority(deadline: string | null, nowMs = Date.now()): { p: number; why: string } | null {
  const t = deadline ? Date.parse(deadline) : NaN; if (!Number.isFinite(t)) return null;
  const days = (t - nowMs) / 86_400_000;
  if (days < 0) return { p: 1, why: `overdue since ${new Date(t).toISOString().slice(0, 10)}` };
  if (days < 1) return { p: 1, why: 'due today' };
  if (days < 3) return { p: 2, why: `due in ${Math.ceil(days)} days` };
  if (days < 14) return { p: 3, why: `due ${new Date(t).toISOString().slice(0, 10)}` };
  return { p: 4, why: `due ${new Date(t).toISOString().slice(0, 10)}` };
}
const hashOf = (i: Item) => JSON.stringify([i.title, i.description, i.deadline, i.notes, i.type, i.contact]);

/** Pull one source now: new items in, changed ones updated, ones no longer open closed. */
export async function pull(id: string): Promise<{ added: number; changed: number; closed: number }> {
  const s = getSource(id); if (!s) throw new Error('no such source');
  db.prepare('update sources set last_run = ? where id = ?').run(now(), id);
  try {
    const items = await adapter(s).pull();
    let added = 0, changed = 0, closed = 0;
    const seen = new Set<string>();
    for (const i of items) {
      const aid = `${s.id}:${i.externalId}`; seen.add(aid);
      const old = getRow(aid); const h = hashOf(i); const dp = deadlinePriority(i.deadline);
      if (!old) {
        db.prepare(`insert into activities (id, source, external_id, project, title, description, type, contact, assigned_by, deadline, notes, why,
          crm_open, status, priority, priority_why, created_at, updated_at, hash) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'new', ?, ?, ?, ?, ?)`)
          .run(aid, s.id, i.externalId, s.project, i.title, i.description, i.type, i.contact, i.by, i.deadline, i.notes, i.why, dp?.p ?? null, dp?.why ?? null, now(), now(), h);
        emit(null, 'activity', getActivity(aid)); added++;
      } else if (old.hash !== h || !old.crm_open) {
        // Changed in the other system: take the new words; an assessment of the old words is redone.
        // One DevOS marked done from the code opens again: what it asks has changed since.
        const reassess = old.hash !== h && (['assessed', 'new'].includes(old.status) || !!old.done_why);
        save(aid, { title: i.title, description: i.description, type: i.type, contact: i.contact, assigned_by: i.by, deadline: i.deadline, notes: i.notes,
          crm_open: 1, hash: h, ...(reassess ? { status: 'new', assessment: null, done_at: null, done_why: null } : {}), ...(dp && !old.assessment ? { priority: dp.p, priority_why: dp.why } : {}) });
        changed++;
      }
    }
    // Open here but no longer open there: done (or reassigned) in the other system.
    for (const a of db.prepare("select * from activities where source = ? and crm_open = 1").all(s.id) as Activity[]) {
      if (seen.has(a.id)) continue;
      save(a.id, { crm_open: 0, ...(['building', 'built'].includes(a.status) ? {} : { status: 'done', done_at: now(), done_why: null }) }); closed++;
    }
    db.prepare('update sources set last_ok = ?, last_error = null, last_new = ?, next_run = ? where id = ?')
      .run(now(), added, new Date(Date.now() + s.every_hours * 3_600_000).toISOString(), id);
    emit(null, 'sources', { sources: listSources() });
    if (added) void notify('DevOS', `${s.name}: ${added} new ${added === 1 ? 'activity' : 'activities'} in ${s.project}`, { screen: 'activities', project: s.project }, `source-${id}`).catch(() => 0);
    void assessQueue();
    return { added, changed, closed };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300);
    db.prepare('update sources set last_error = ?, next_run = ? where id = ?').run(msg, new Date(Date.now() + 30 * 60_000).toISOString(), id);   // try again in 30 min
    emit(null, 'sources', { sources: listSources() });
    throw e;
  }
}

// ---- Assessment: Claude reads the project's code, read-only, one activity at a time, soonest deadline first. ----
let assessing = false;
export async function assessQueue() {
  if (assessing) return; assessing = true;
  try {
    for (;;) {
      const a = db.prepare(`select * from activities where status = 'new' and crm_open = 1 order by coalesce(deadline, '9999'), created_at limit 1`).get() as Activity | undefined;
      if (!a) break;
      await assess(a.id).catch(e => console.error(`[ingest] assess ${a.id}: ${(e as Error).message}`));
    }
  } finally { assessing = false; }
}

const ASSESS_SYSTEM = `You assess one piece of work from the developer's CRM against their codebase, for them to read on their phone.
Read the code to find out (read-only: search, read files, read-only git and shell commands; never change anything).
When part of it lives in another of their projects (the backend this frontend calls), look there too: the folders are listed below.
Work out: what is being asked; whether it is already built ("yes"), partly built ("partly"), not built ("no") or you can't tell ("unclear");
for a problem report, what is most likely wrong and where; how to do or fix it (the files, the approach, the size of the job).
Be concrete and short. Name files. Don't pad. If the request isn't about this codebase (a call to make, an account to set up), say so.
End your answer with exactly one JSON object between <assessment> and </assessment>, with these keys:
{"summary": "one sentence: what's asked", "built": "yes|partly|no|unclear", "state": "2-4 sentences: what exists in the code today",
 "wrong": "for a problem: the likely cause and where; else empty", "fix": "how to build or fix it: steps, files",
 "effort": "small|medium|large", "priority": 1-4 (1 = urgent: a client is blocked or money is lost; 4 = nice to have), "priority_why": "short reason",
 "code_work": true|false (false when it needs no code change)}`;

export async function assess(id: string) {
  const a = getRow(id); if (!a) throw new Error('no such activity');
  const root = repoDir(a.project) ?? linkedFolder(a.project);
  if (!root) { save(id, { status: 'assessed', assess_error: `${a.project} has no code folder on this Mac` }); return; }
  save(id, { status: 'assessing', assess_error: null });
  const guard = codeGuard(root);
  const hook = async (input: any) => {
    const r = await guard(String(input.tool_name), (input.tool_input ?? {}) as Record<string, unknown>);
    return r.behavior === 'allow' ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: r.message } };
  };
  const talk = conversation(a);
  const prompt = activityText(a) + (talk ? `\n\nThe developer talked it through (their word wins on what they want; the latest word wins):\n\n${talk}` : '') + '\n\nAssess it against the code in this folder.';
  let text = '', usd = 0;
  try {
    for await (const m of query({ prompt, options: { pathToClaudeCodeExecutable: CLAUDE_BIN, model: MODEL, systemPrompt: `${ASSESS_SYSTEM}\n\nTheir projects on this Mac:\n${projectFolders()}`, cwd: root,
      tools: ['Read', 'Grep', 'Glob', 'Bash'], canUseTool: guard, hooks: { PreToolUse: [{ hooks: [hook] }] }, permissionMode: 'default',
      maxTurns: 24, settingSources: [], persistSession: false, env: agentEnv() } as any })) {
      if (m.type === 'result') { text = String((m as any).result ?? ''); usd = (m as any).total_cost_usd ?? 0; }
    }
    const json = text.match(/<assessment>\s*([\s\S]*?)\s*<\/assessment>/)?.[1];
    if (!json) throw new Error('the assessment came back without its summary block');
    const r = JSON.parse(json.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    r.notes = text.replace(/<assessment>[\s\S]*<\/assessment>/, '').trim();
    // The deadline decides when there is one; Claude's reading decides otherwise, and may only raise it (a blocked client).
    const dp = deadlinePriority(a.deadline); const cp = Math.min(4, Math.max(1, Number(r.priority) || 3));
    const p = dp ? Math.min(dp.p, cp) : cp;
    save(id, { status: 'assessed', assessment: JSON.stringify(r), assessed_at: now(), assess_usd: usd, priority: p,
      priority_why: dp ? (cp < dp.p ? `${dp.why}; ${r.priority_why}` : dp.why) : String(r.priority_why ?? '') });
    const after = getRow(id)!;
    if (after.background && !after.task_id) startBuild(id, true);
  } catch (e) {
    save(id, { status: 'assessed', assess_error: `Couldn't assess: ${(e as Error).message}`.slice(0, 300), assess_usd: usd || null });
  }
}

function activityText(a: Activity) {
  return [`${a.type ? `${a.type}: ` : ''}${a.title}`, a.description && `\n${a.description}`,
    `\nFrom ${getSource(a.source)?.name ?? a.source}${a.assigned_by ? `, assigned by ${a.assigned_by}` : ''}${a.contact ? `, about ${a.contact}` : ''}${a.deadline ? `, due ${a.deadline.slice(0, 10)}` : ''}.`,
    a.notes && `\nNotes on it (oldest first):\n${a.notes}`].filter(Boolean).join('');
}

/** The activity's conversation, oldest first, for the assessment and the build. */
function conversation(a: Activity): string {
  if (!a.chat_id) return '';
  const msgs = db.prepare("select role, text from chat_messages where chat_id = ? and status = 'done' order by at").all(a.chat_id) as { role: string; text: string }[];
  return msgs.map(m => `${m.role === 'you' ? 'Developer' : 'Assistant'}: ${m.text.trim()}`).join('\n\n').slice(-10_000);
}

/** Talk about it: add detail, or push back on the assessment. Claude can look in the project's code (read-only). */
export function activitySay(id: string, text: string, late = false, of?: string) {
  const a = getRow(id); if (!a) throw new Error('no such activity');
  const r = say(a.chat_id, text, a.project, null, true, id, { late, of });
  if (!a.chat_id) save(id, { chat_id: r.chat.id });
  return r;
}

// ---- Doing it ----
/** Build it: a task in the project with the activity and its assessment. In the background it waits for an
 *  automatic run (when your usage has room) and asks on the phone when it needs you. */
export function startBuild(id: string, background = false, extra = '') {
  const a = getRow(id); if (!a) throw new Error('no such activity');
  if (a.task_id) { const t = getTask(a.task_id); if (t && !['discarded', 'failed', 'interrupted'].includes(t.status)) throw new Error('it already has a task'); }
  const r = a.assessment ? JSON.parse(a.assessment) : null;
  const prompt = `${activityText(a)}${r ? `\n\nAn assessment of the code (read-only) found:\n- Built: ${r.built}\n- Today: ${r.state}${r.wrong ? `\n- Likely wrong: ${r.wrong}` : ''}\n- How: ${r.fix}` : ''}

${conversation(a) ? `The developer talked it through on their phone. The conversation, whose decisions win over the request and the
assessment above, including anything they added beyond the original request (they decide the scope; the latest word wins):\n\n${conversation(a)}\n\n` : ''}${extra ? `The developer's instruction for this build: ${extra}\n\n` : ''}Do this work in the codebase. Check the assessment against the code yourself before relying on it. Keep the change focused on this
request. If something is unclear or a decision is the developer's (behaviour a client will see, data changes, anything risky), ask
before doing it. Run the relevant checks or tests before you finish, and end with what you changed and how to verify it.`;
  let t = startTask(a.project, prompt, background, [], `build:activity:${id}`);
  if (background) t = setAutoRun(t.id, true, 'leftover');
  return save(id, { task_id: t.id, status: 'building', background: background ? 1 : a.background });
}

/** "Build what we agreed": the conversation goes to the build. With a finished build, it continues on its branch with
 *  what was settled since (the latest word wins); with none (or a merged or discarded one), a new build starts. */
export function buildAgreed(id: string) {
  const a = getRow(id); if (!a) throw new Error('no such activity');
  const t = a.task_id ? getTask(a.task_id) : undefined;
  if (!t || ['merged', 'discarded'].includes(t.status)) { if (t) save(id, { task_id: null }); return startBuild(id, false); }
  if (['running', 'waiting_approval', 'queued', 'paused_offline', 'paused'].includes(t.status)) throw new Error('the build is still working: send it this once it has finished');
  const talk = conversation(a);
  if (!talk) throw new Error('nothing has been talked through yet');
  resume(t.id, `The developer talked this activity through after your last run. Build what they settled, even where it goes beyond the original activity: they decide the scope (their latest word wins over the original request and your earlier plan). Then run the relevant checks or tests and end with what you changed and how to verify it.\n\nThe conversation:\n\n${talk}`);
  return save(id, { status: 'building' });
}

export function setBackground(id: string, on: boolean) {
  const a = getRow(id); if (!a) throw new Error('no such activity');
  if (on && !a.task_id && a.status === 'assessed') return startBuild(id, true);
  if (a.task_id) { const t = getTask(a.task_id); if (t && ['queued', 'interrupted', 'failed', 'needs_you'].includes(t.status)) setAutoRun(t.id, on); }
  return save(id, { background: on ? 1 : 0 });
}

export const markDone = (id: string, done = true) => save(id, { done_why: null, ...(done ? { status: 'done', done_at: now() } : { status: getRow(id)?.assessment ? 'assessed' : 'new', done_at: null }) });
export const reassess = (id: string) => { save(id, { status: 'new', assessment: null, assess_error: null }); void assessQueue(); return getActivity(id)!; };

/** Mark it done in the other system too (the phone asks first). */
export async function markDoneThere(id: string) {
  const a = getRow(id); if (!a) throw new Error('no such activity');
  const s = getSource(a.source); if (!s) throw new Error('its source is gone');
  const ad = adapter(s); if (!ad.markDone) throw new Error(`${s.name} can't be updated from DevOS`);
  await ad.markDone(a.external_id);
  return save(id, { crm_open: 0, crm_done_at: now(), done_why: null, ...(a.status === 'done' ? {} : { status: 'done', done_at: now() }) });
}

// ---- Investigate (asked 2026-12-24: "an ingest button for the activities I select, in a queue, or all of them; it gives me
// what's going on with the code behind it … the issue was this, this and this, and a build fix, or a question it wants
// cleared up … so I give the word on all of them; queue these so there's no stress on my Mac and it doesn't crash").
// Claude Code reads the code for one activity at a time, read-only (chat.ts), and answers in that activity's conversation
// with buttons for the next step. One at a time, never beside more than one other Claude run, never when memory is low.
const INVESTIGATE_SAYS = "Investigate this in the code: what's going on, the cause, and how to fix it. Ask me what you need to know.";
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Queue them in the order given, after those already waiting (on = false: take them off the queue). */
export function investigate(ids: string[], on = true) {
  const t0 = Date.now();
  const out = ids.map((id, i) => {
    const a = getRow(id); if (!a) return { id, error: 'no such activity' };
    if (!on) return a.investigate === 'queued' ? save(id, { investigate: a.investigated_at ? 'done' : null, investigate_at: null, investigate_note: null }) : view(a);
    if (a.investigate === 'queued' || a.investigate === 'running') return view(a);
    if (!(repoDir(a.project) ?? linkedFolder(a.project))) return { id, error: `${a.project} has no code folder on this Mac` };
    return save(id, { investigate: 'queued', investigate_at: new Date(t0 + i).toISOString(), investigate_note: null });
  });
  if (on) void investigateQueue();
  return out;
}

/** Why the next one waits, or null: at most one other Claude run on the Mac (a build, a chat), and memory not low. */
export function macBusy(): string | null {
  const builds = (db.prepare("select count(*) n from tasks where status = 'running'").get() as { n: number }).n;
  const chats = (db.prepare("select count(*) n from chat_messages where status = 'writing'").get() as { n: number }).n;
  if (builds + chats >= 2) return `waiting for room: ${[builds && `${builds} build${builds > 1 ? 's' : ''}`, chats && `${chats} ${chats > 1 ? 'chats' : 'chat'}`].filter(Boolean).join(' and ')} running`;
  let free = 100;   // macOS's own measure: the "memory free percentage" memory_pressure prints
  try { free = Number(execFileSync('sysctl', ['-n', 'kern.memorystatus_level'], { encoding: 'utf8', timeout: 5_000 }).trim()) || 100; } catch { /* not on macOS */ }
  return free < 20 ? `waiting for room: the Mac's memory is low (${free}% free)` : null;
}

let investigating = false;
export async function investigateQueue() {
  if (investigating) return; investigating = true;
  const batch: string[] = [];
  try {
    for (;;) {
      const next = () => db.prepare("select * from activities where investigate = 'queued' order by investigate_at limit 1").get() as Activity | undefined;
      let a = next(); if (!a) break;
      for (let why = macBusy(); why; why = macBusy()) {   // wait, and say so on the one that's next
        if (a.investigate_note !== why) a = save(a.id, { investigate_note: why }) as unknown as Activity;
        await sleep(30_000);
        a = next(); if (!a) break;
      }
      if (!a) break;
      batch.push(a.id);
      await investigateOne(a.id).catch(e => save(a!.id, { investigate: 'failed', investigated_at: now(), investigate_note: (e as Error).message.slice(0, 300) }));
      await sleep(5_000);   // a breather between two
    }
  } finally { investigating = false; }
  if (!batch.length || db.prepare("select 1 from activities where investigate in ('queued', 'running') limit 1").get()) return;
  const rows = batch.map(id => getRow(id)).filter((a): a is Activity => !!a && a.investigate === 'done');
  const asks = rows.filter(a => (db.prepare("select options from chat_messages where chat_id = ? and role = 'claude' order by at desc limit 1").get(a.chat_id) as { options: string | null } | undefined)?.options).length;
  if (rows.length) void notify('DevOS', `Investigated ${rows.length} ${rows.length === 1 ? 'activity' : 'activities'}: read ${rows.length === 1 ? 'it' : 'them'} and give your word${asks ? ` (${asks} with a question or a choice for you)` : ''}.`,
    { screen: 'activities', show: 'word', ...(new Set(rows.map(a => a.project)).size === 1 ? { project: rows[0].project } : {}) }, 'investigations').catch(() => 0);
}

/** One investigation: the tap goes into the activity's conversation, Claude answers there (read-only), and the first
 *  line of its answer becomes the activity's note. */
async function investigateOne(id: string) {
  const a = getRow(id); if (!a) return;
  if (a.chat_id && db.prepare("select 1 from chat_messages where chat_id = ? and status = 'writing'").get(a.chat_id))
    throw new Error('Its conversation was busy answering something else: investigate it again.');
  const r = say(a.chat_id, INVESTIGATE_SAYS, a.project, null, true, id, { investigate: true });
  const reply = r.messages.at(-1)!;
  save(id, { investigate: 'running', investigate_note: null, ...(a.chat_id ? {} : { chat_id: r.chat.id }) });
  const until = Date.now() + (INVESTIGATE_MINUTES + 2) * 60_000;
  for (;;) {
    await sleep(2_000);
    const m = db.prepare('select status, text, error from chat_messages where id = ?').get(reply.id) as { status: string; text: string; error: string | null } | undefined;
    if (!m) throw new Error('Its answer is gone (the conversation was deleted?)');
    if (m.status === 'writing') { if (Date.now() > until) throw new Error('No answer in time'); continue; }
    if (getRow(id)?.investigate !== 'running') return;   // taken off meanwhile
    const first = m.text.split('\n').map(l => l.replace(/[*_`#>]/g, '').trim()).find(Boolean) ?? '';
    if (m.text.split('\n').some(l => l.startsWith(STOPPED))) {   // their Stop on its reply: what it got to is no finding
      save(id, { investigate: 'failed', investigated_at: now(), investigate_note: 'You stopped it.' });
      return;
    }
    save(id, m.status === 'done' && first
      ? { investigate: 'done', investigated_at: now(), investigate_note: first.slice(0, 240) }
      : { investigate: 'failed', investigated_at: now(), investigate_note: (m.error ?? 'It came back empty').slice(0, 300) });
    return;
  }
}

/** Several at once from the phone: investigate, assess, build, background on/off, done. */
export async function bulk(ids: string[], action: string, on = true) {
  if (action === 'investigate') return investigate(ids, on);
  const out = [];
  for (const id of ids) {
    try {
      if (action === 'assess') out.push(reassess(id));
      else if (action === 'build') out.push(startBuild(id, false));
      else if (action === 'background') out.push(setBackground(id, on));
      else if (action === 'done') out.push(markDone(id, on));
      else throw new Error(`unknown action ${action}`);
    } catch (e) { out.push({ id, error: (e as Error).message }); }
  }
  return out;
}

/** A task's progress moves its activity along: finished → to review; merged → done in DevOS (and a nudge for the CRM). */
function followTasks() {
  subscribe(e => {
    if (e.kind !== 'task') return;
    const t = e.data as { id: string; status: string };
    const a = db.prepare('select * from activities where task_id = ?').get(t.id) as Activity | undefined; if (!a) return;
    if (t.status === 'done' && a.status === 'building') save(a.id, { status: 'built' });
    if (t.status === 'merged' && a.status !== 'done') {
      save(a.id, { status: 'done', done_at: now() });
      if (a.crm_open) void notify('DevOS', `${a.title}: merged. Mark it done in ${getSource(a.source)?.name ?? 'the CRM'} too?`, { screen: 'activity', activity_id: a.id }, `activity-${a.id}`).catch(() => 0);
    }
    if (t.status === 'discarded' && ['building', 'built'].includes(a.status)) save(a.id, { status: 'assessed', task_id: null });
  });
}

/** Every 5 minutes: pull the sources that are due. Assessments left half-done by a restart start again. */
export function startIngest() {
  db.prepare("update activities set status = 'new' where status = 'assessing'").run();
  // An investigation cut off by a restart (its answer was marked as cut off, db.ts) goes again, first in line.
  db.prepare("update activities set investigate = 'queued', investigate_at = '0' || coalesce(investigate_at, '') where investigate = 'running'").run();
  followTasks();
  const tick = () => {
    for (const s of listSources()) {
      if (!s.enabled || (s.next_run && Date.parse(s.next_run) > Date.now())) continue;
      void pull(s.id).catch(e => console.error(`[ingest] ${s.name}: ${(e as Error).message}`));
    }
    void assessQueue();
    void investigateQueue();
  };
  setTimeout(tick, 15_000).unref();
  setInterval(tick, 5 * 60_000).unref();
}
