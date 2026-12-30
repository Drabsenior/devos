// Plans in notes (asked 2026-12-22: "I want the AI to recognize plans and, if they're one project, merge the plans
// together, with an option"). A small Haiku pass over the open notes marks the ones that are plans, and suggests merging
// a project's notes that are parts of one plan. Nothing merges by itself: the phone shows each suggestion, and the
// developer picks which of its notes go in, or keeps them separate (not suggested again). The merged plan is a new note
// written from them (Sonnet); the notes it came from are hidden, not deleted, and "Unmerge" brings them back as they were.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { randomBytes, createHash } from 'node:crypto';
import { CLAUDE_BIN, PROJECTS_DIR, agentEnv } from './config.ts';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { createIdea, getIdea, deleteIdea, nextReminder, GENERAL, URGENCY, PRIORITY } from './ideas.ts';

db.exec(`create table if not exists plan_merges (id text primary key, project text not null, ids text not null, title text not null,
  why text not null default '', status text not null, merged_idea text, at text not null, decided_at text)`);
db.exec('create table if not exists plan_scans (at text not null, fingerprint text not null, notes integer not null, cost_usd real)');

type Note = { id: string; project: string; title: string; text: string; kind: string | null; status: string; urgency: string | null;
  urgency_by: string | null; priority: string | null; priority_rank: number | null; chat_id: string | null; task_id: string | null;
  merged_into: string | null; created_at: string };
type Merge = { id: string; project: string; ids: string; title: string; why: string; status: 'suggested' | 'merged' | 'dismissed';
  merged_idea: string | null; at: string; decided_at: string | null };

const MIN = 60_000;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const note = (id: string) => db.prepare('select * from ideas where id = ?').get(id) as Note | undefined;
/** Notes that can still be planned or merged: not started, not finished, not merged already. */
const openNotes = () => db.prepare("select * from ideas where status = 'idea' and merged_into is null and coalesce(kind, '') != 'reminder' order by project, created_at").all() as Note[];
const mergeable = (n: Note | undefined): n is Note => !!n && n.status === 'idea' && !n.merged_into;

async function ask(model: 'haiku' | 'sonnet', system: string, prompt: string, schema: object): Promise<{ out: any; cost: number }> {
  let res: any = null;
  for await (const m of query({ prompt, options: { cwd: PROJECTS_DIR, pathToClaudeCodeExecutable: CLAUDE_BIN, model, systemPrompt: system,
    tools: [], settingSources: [], persistSession: false, maxTurns: 2, env: agentEnv(), outputFormat: { type: 'json_schema', schema } } as any }))
    if (m.type === 'result') res = m;
  if (!res?.structured_output) throw new Error(String(res?.result ?? 'no answer').slice(0, 200));
  return { out: res.structured_output, cost: res.total_cost_usd ?? 0 };
}

// ---- Finding plans ----

const FIND = `You help a solo developer keep their notes tidy. Below are their open notes (things they told their phone,
often by voice), by project.
1. "plans": the ids of notes that are plans: a bigger piece of work still being worked out, with several parts to design
   or decide (a new feature area, a flow across screens, a redesign), often with open questions. One feature, change,
   fix, screen tweak or task is not a plan, even when it's written as a few steps. Most notes are not plans.
2. "groups": notes in the SAME project that are parts of one plan (the same feature, screen, flow or piece of work), so
   the developer would rather keep them as one plan. A group has at least 2 notes; a note is in at most one group. Give
   the merged plan a title (at most 8 words, no project name) and say in one short sentence why they belong together.
   Only group notes that really are one piece of work: notes that merely share a project or a theme (two unrelated
   features of the same app) stay apart. Never group across projects, and never a set the developer said to keep separate.
   No groups is a fine answer.`;
const findSchema = { type: 'object', additionalProperties: false, required: ['plans', 'groups'], properties: {
  plans: { type: 'array', items: { type: 'string' } },
  groups: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ids', 'title', 'why'], properties: {
    ids: { type: 'array', items: { type: 'string' } }, title: { type: 'string' }, why: { type: 'string' } } } } } };

const fingerprint = (ns: Note[]) => createHash('sha1').update(ns.map(n => `${n.id}:${n.project}:${n.title}:${n.text.length}`).join('|')).digest('hex');
const keptApart = () => (db.prepare("select ids from plan_merges where status = 'dismissed'").all() as { ids: string }[]).map(r => JSON.parse(r.ids) as string[]);

/** Turn a reading into suggestions: only real, open notes of one project (not "general"), not a set they kept apart. */
export function applyFound(ns: Note[], out: { plans?: string[]; groups?: { ids: string[]; title: string; why: string }[] }) {
  const byId = new Map(ns.map(n => [n.id, n]));
  for (const id of out.plans ?? []) if (byId.has(id) && byId.get(id)!.kind !== 'plan') db.prepare("update ideas set kind = 'plan' where id = ?").run(id);
  const apart = keptApart(), used = new Set<string>(), found: Merge[] = [];
  for (const g of out.groups ?? []) {
    const ids = [...new Set((g.ids ?? []).map(String))].filter(id => byId.has(id) && !used.has(id));
    const project = byId.get(ids[0])?.project;
    if (ids.length < 2 || !project || project === GENERAL || ids.some(id => byId.get(id)!.project !== project)) continue;
    if (apart.some(a => ids.every(id => a.includes(id)))) continue;      // they said keep these separate
    ids.forEach(id => used.add(id));
    found.push({ id: randomBytes(4).toString('hex'), project, ids: JSON.stringify(ids), title: clip(String(g.title || 'One plan'), 90),
      why: clip(String(g.why ?? ''), 240), status: 'suggested', merged_idea: null, at: now(), decided_at: null });
  }
  db.prepare("delete from plan_merges where status = 'suggested'").run();   // the latest reading replaces the last one's
  for (const m of found) db.prepare('insert into plan_merges (id, project, ids, title, why, status, at) values (?, ?, ?, ?, ?, ?, ?)')
    .run(m.id, m.project, m.ids, m.title, m.why, m.status, m.at);
  for (const id of out.plans ?? []) if (byId.has(id)) emit(null, 'idea', getIdea(id));
  emit(null, 'plans', { found: found.length });
  return found.length;
}

let running: Promise<number> | null = null;
/** Read the open notes for plans when they changed (at most every 15 minutes), or now when `force`. */
export function scanPlans(force = false): Promise<number> {
  if (!running) running = (async () => {
    const ns = openNotes(), fp = fingerprint(ns);
    const last = db.prepare('select at, fingerprint from plan_scans order by at desc limit 1').get() as { at: string; fingerprint: string } | undefined;
    if (!force && last && (last.fingerprint === fp || Date.now() - Date.parse(last.at) < 15 * MIN)) return -1;
    let cost = 0, n = 0;
    if (ns.length >= 1) {
      const apart = keptApart();
      const prompt = [...ns.map(x => `[${x.id}] ${x.project === GENERAL ? 'no project' : x.project} · ${x.kind ?? 'note'} · ${x.title} — ${clip(x.text.replace(/\s+/g, ' '), 600)}`),
        ...(apart.length ? ['', 'Sets they said to keep separate:', ...apart.map(a => `- ${a.join(', ')}`)] : [])].join('\n');
      const r = await ask('haiku', FIND, prompt, findSchema); cost = r.cost;
      n = applyFound(ns, r.out);
    }
    db.prepare('insert into plan_scans (at, fingerprint, notes, cost_usd) values (?, ?, ?, ?)').run(now(), fp, ns.length, cost);
    return n;
  })().finally(() => { running = null; });
  return running;
}

/** What the phone shows: each suggestion with its notes still open (gone when fewer than two are left). */
export function listPlans() {
  const rows = db.prepare("select * from plan_merges where status = 'suggested' order by at desc").all() as Merge[];
  const last = db.prepare('select at from plan_scans order by at desc limit 1').get() as { at: string } | undefined;
  return { plans: rows.map(m => ({ id: m.id, project: m.project, title: m.title, why: m.why,
    notes: (JSON.parse(m.ids) as string[]).map(note).filter(mergeable).map(n => ({ id: n.id, title: n.title, kind: n.kind, priority: n.priority })) }))
    .filter(m => m.notes.length >= 2), scanned_at: last?.at ?? null, scanning: !!running };
}

export function dismissPlan(id: string) {
  const r = db.prepare("update plan_merges set status = 'dismissed', decided_at = ? where id = ? and status = 'suggested'").run(now(), id);
  if (!r.changes) throw new Error('that suggestion is gone');
  emit(null, 'plans', { dismissed: id });
  return listPlans();
}

// ---- Merging ----

const MERGE = `Merge a developer's notes into one plan note. They're parts of one piece of work in one project, written at
different times, often by voice. Write:
- title: what the plan is, at most 8 words, no project name.
- text: the plan in plain words for a phone (plain text, no Markdown headings or bold): a line or two on what it's for,
  then its parts as short "- " bullets, then "Decided:" and "Open questions:" with bullets when the notes or their
  conversations have any. Keep every specific detail they gave (names, numbers, wording, examples, limits). Where two
  notes disagree, keep the later one and say so in a few words. Add nothing that isn't in the notes. Under 2500 characters.`;
const mergeSchema = { type: 'object', additionalProperties: false, required: ['title', 'text'], properties: { title: { type: 'string' }, text: { type: 'string' } } };

/** Merge the notes the developer kept ticked (at least two of the suggestion's) into one plan. */
export async function mergePlan(id: string, pick?: unknown) {
  const m = db.prepare('select * from plan_merges where id = ?').get(id) as Merge | undefined;
  if (!m || m.status !== 'suggested') throw new Error('that suggestion is gone');
  const offered = JSON.parse(m.ids) as string[];
  const ids = Array.isArray(pick) && pick.length ? offered.filter(x => pick.map(String).includes(x)) : offered;
  const ns = ids.map(note).filter(mergeable);
  if (ns.length < 2) throw new Error(ids.length < 2 ? 'pick at least two notes' : 'those notes changed: pull to refresh');
  const talk = (n: Note) => n.chat_id ? (db.prepare('select role, text from chat_messages where chat_id = ? order by at desc limit 8').all(n.chat_id) as { role: string; text: string }[])
    .reverse().map(c => `  ${c.role === 'you' ? 'They' : 'Claude'}: ${clip(c.text.replace(/\s+/g, ' '), 400)}`) : [];
  const prompt = ns.map((n, k) => [`Note ${k + 1} (${n.created_at.slice(0, 10)}): ${n.title}`, n.text, ...(talk(n).length ? ['Its conversation:', ...talk(n)] : [])].join('\n')).join('\n\n');
  const { out, cost } = await ask('sonnet', MERGE, prompt, mergeSchema);
  const text = String(out.text ?? '').trim(); if (!text) throw new Error('no plan came back');

  // The plan keeps the most urgent reminder of its notes, and the highest of their priorities (in that list's place).
  const urgency = URGENCY.find(u => ns.some(n => n.urgency === u)) ?? 'month';
  const plan = createIdea({ project: m.project, title: String(out.title || m.title), text: text.slice(0, 4000), urgency, kind: 'plan',
    by: { project: 'you', urgency: ns.some(n => n.urgency_by === 'you' && n.urgency === urgency) ? 'you' : 'ai' } });
  const prio = PRIORITY.find(p => ns.some(n => n.priority === p)) ?? null;
  const rank = prio ? Math.min(...ns.filter(n => n.priority === prio).map(n => n.priority_rank ?? 1e9)) : null;
  db.prepare('update ideas set text = ?, priority = ?, priority_rank = ?, priority_at = ? where id = ?').run(text.slice(0, 8000), prio, rank, prio ? now() : null, plan.id);
  for (const n of ns) { db.prepare('update ideas set merged_into = ?, remind_at = null, similar_to = null where id = ?').run(plan.id, n.id); emit(null, 'idea_removed', { id: n.id }); }
  db.prepare("update plan_merges set status = 'merged', merged_idea = ?, ids = ?, decided_at = ? where id = ?").run(plan.id, JSON.stringify(ns.map(n => n.id)), now(), id);
  // Other suggestions holding these notes no longer fit.
  for (const o of db.prepare("select id, ids from plan_merges where status = 'suggested'").all() as { id: string; ids: string }[])
    if ((JSON.parse(o.ids) as string[]).some(x => ns.some(n => n.id === x))) db.prepare('delete from plan_merges where id = ?').run(o.id);
  const v = getIdea(plan.id)!;
  emit(null, 'idea', v); emit(null, 'plans', { merged: id });
  return { idea: v, cost_usd: cost };
}

/** Undo a merge: the notes come back as they were, and the plan note goes (with anything added to it since). */
export function unmergePlan(planId: string) {
  const from = db.prepare('select * from ideas where merged_into = ?').all(planId) as Note[];
  if (!from.length) throw new Error('this note was not merged from others');
  const plan = note(planId);
  if (plan && (plan.status !== 'idea' || plan.task_id)) throw new Error('this plan is already being built: unmerging would lose that');
  for (const n of from) {
    const u = (URGENCY as readonly string[]).includes(n.urgency ?? '') ? n.urgency as typeof URGENCY[number] : 'month';
    db.prepare('update ideas set merged_into = null, remind_at = ? where id = ?').run(new Date(nextReminder(u, Date.now(), true)).toISOString(), n.id);
  }
  db.prepare("update plan_merges set status = 'dismissed', decided_at = ? where merged_idea = ?").run(now(), planId);  // not suggested again
  if (plan) deleteIdea(planId);
  for (const n of from) emit(null, 'idea', getIdea(n.id));
  emit(null, 'plans', { unmerged: planId });
  return { ideas: from.map(n => getIdea(n.id)) };
}

export function startPlans() {
  const run = (force: boolean) => void scanPlans(force).catch(e => console.error(`[plans] ${(e as Error).message}`));
  setTimeout(() => run(false), 90_000).unref();
  setInterval(() => run(false), 10 * MIN).unref();
}
