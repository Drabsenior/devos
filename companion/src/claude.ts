// Which Claude builds and chats run on (asked 2026-12-18: the phone did worse work than the Mac because every build ran
// on Haiku at the default effort while the Mac runs Opus at xhigh). By default the same model and effort as Claude Code
// on this Mac, read from ~/.claude/settings.json at each run; the phone can pick others, for everything or for one chat or build. Background jobs (assessing
// activities, sorting notes, summaries) keep the small MODEL from config.ts.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { db } from './db.ts';
import { flash } from './events.ts';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const MODELS = ['opus', 'sonnet', 'haiku'] as const;
export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

const SETTINGS = process.env.DEVOS_CLAUDE_SETTINGS ?? `${homedir()}/.claude/settings.json`;
db.exec('create table if not exists settings (key text primary key, value text not null)');
const get = (k: string) => (db.prepare('select value from settings where key = ?').get(k) as { value: string } | undefined)?.value ?? '';
const set = (k: string, v: string) => db.prepare('insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(k, v);

function macSettings(): { model?: string; effortLevel?: string; modelSettings?: Record<string, { effortLevel?: string }> } {
  try { return JSON.parse(readFileSync(SETTINGS, 'utf8')); } catch { return {}; }
}

/** The full model id an alias last ran as ("opus" → "claude-opus-5-5"), learned from each run's init message. */
export function learnModel(asked: string, ran: string) { if (asked && ran && asked !== ran) set(`model_id:${asked}`, ran); }
const fullId = (m: string) => (m.startsWith('claude-') ? m : get(`model_id:${m}`) || m);

/** The effort Claude Code on the Mac uses for a model: its per-model setting, else the global one, else none (the
 *  model's own default). */
function macEffort(model: string): Effort | null {
  const s = macSettings(); const id = fullId(model);
  const per = s.modelSettings?.[id]?.effortLevel ?? Object.entries(s.modelSettings ?? {}).find(([k]) => k.includes(model))?.[1]?.effortLevel;
  const e = per ?? s.effortLevel;
  return EFFORTS.includes(e as Effort) ? (e as Effort) : null;
}

/** The model and effort they use at the Mac, whatever is picked in the app. */
export function macChoice(): { model: string; effort: Effort | null } { const model = macSettings().model || 'opus'; return { model, effort: macEffort(model) }; }

export type Choice = { model: string; effort: Effort | null; model_from: 'mac' | 'phone' | 'agent' | 'auto'; effort_from: 'mac' | 'phone' | 'agent' | 'default' | 'auto' };
/** "Auto": DevOS picks the model and effort for each build and chat message (auto.ts). */
export const AUTO = 'auto';
/** Agent: builds and Claude Code sessions. Chat: Ask conversations (and their "look in the code"), which can be set
 *  apart, e.g. a quicker model for talking things through (asked 2026-12-23: "a separate configuration"). */
export type Kind = 'agent' | 'chat';

// ---- A pick for one chat or one build (asked 2026-12-26: "a manual override of model and effort", lasting for "this chat
// or build"; ADR 0042). It goes over the defaults below; '' for a part keeps the default for that part. Scopes:
//   build:<task id>, or build:note:<id> and build:activity:<id> until that note or activity has a build, which takes it over;
//   chat:note:<id>, chat:activity:<id>, or chat:<chat id> for a conversation with neither.
db.exec('create table if not exists claude_picks (scope text primary key, model text not null, effort text not null, at text not null)');
export type Own = { model: string; effort: Effort | '' };
export const ownPick = (scope: string) => db.prepare('select model, effort from claude_picks where scope = ?').get(scope) as Own | undefined;
const SCOPE = /^(build|chat):((note|activity):)?[\w:-]{1,80}$/;

/** A pick as it arrives, checked: null when it picks nothing. */
export function checkPick(p: { model?: unknown; effort?: unknown } | null | undefined): Own | null {
  const model = String(p?.model ?? ''), effort = String(p?.effort ?? '');
  if (model && model !== AUTO && !(MODELS as readonly string[]).includes(model) && !/^claude-[\w.-]+$/.test(model)) throw new Error(`unknown model: ${model}`);
  if (effort && !EFFORTS.includes(effort as Effort)) throw new Error(`unknown effort: ${effort}`);
  return model || effort ? { model, effort: effort as Effort | '' } : null;
}
/** Pick for one chat or build; nothing picked goes back to the default. With Auto the effort may be picked too: Auto then
 *  picks only the model. */
export function setOwnPick(scope: string, p: { model?: unknown; effort?: unknown } | null) {
  if (!SCOPE.test(scope)) throw new Error('unknown chat or build');
  const own = checkPick(p);
  if (own) db.prepare('insert into claude_picks (scope, model, effort, at) values (?, ?, ?, ?) on conflict(scope) do update set model = excluded.model, effort = excluded.effort, at = excluded.at')
    .run(scope, own.model, own.effort, new Date().toISOString());
  else db.prepare('delete from claude_picks where scope = ?').run(scope);
  return tell();
}
/** A note's pick goes to its build when that starts; a chat's to the note it's filed under. */
export function movePick(from: string, to: string) { const p = ownPick(from); if (p) { setOwnPick(from, null); setOwnPick(to, p); } }
/** A note is gone, and with it what was picked on it. */
export function dropPicks(owner: string) { db.prepare('delete from claude_picks where scope in (?, ?)').run(`chat:${owner}`, `build:${owner}`); }

/** What the next build (agent) or chat message runs on: this one's own pick (`scope`), else the default. */
export function claudeChoice(kind: Kind = 'agent', scope?: string): Choice {
  const d = defaultChoice(kind), own = scope ? ownPick(scope) : undefined;
  if (!own) return d;
  const model = own.model || d.model, inherited = own.model ? (own.model === AUTO ? null : macEffort(own.model)) : d.effort;
  return { model, effort: own.effort || inherited, model_from: model === AUTO ? 'auto' : own.model ? 'phone' : d.model_from,
    effort_from: own.effort ? 'phone' : model === AUTO ? 'auto' : own.model ? (inherited ? 'mac' : 'default') : d.effort_from };
}

/** The default for every build, and for every chat. A chat follows the agent's choice unless chats have their own. */
function defaultChoice(kind: Kind): Choice {
  const pm = get('claude_model'), pe = get('claude_effort') as Effort | '';
  const model = pm || macSettings().model || 'opus';
  const inherited = macEffort(model);
  const agent: Choice = pm === AUTO ? { model: AUTO, effort: null, model_from: 'auto', effort_from: 'auto' }
    : { model, effort: pe || inherited, model_from: pm ? 'phone' : 'mac', effort_from: pe ? 'phone' : inherited ? 'mac' : 'default' };
  if (kind === 'agent') return agent;
  const cm = get('chat_model'), ce = get('chat_effort') as Effort | '';
  if (cm === AUTO || (!cm && agent.model === AUTO)) return { model: AUTO, effort: null, model_from: cm ? 'auto' : 'agent', effort_from: 'auto' };
  // Its own model without its own effort: that model's effort on the Mac (an effort picked for Opus may not suit Haiku).
  const effort = ce || (cm ? macEffort(cm) : agent.effort);
  return { model: cm || agent.model, effort, model_from: cm ? 'phone' : 'agent', effort_from: ce ? 'phone' : cm ? (effort ? 'mac' : 'default') : 'agent' };
}

/** A pick from the app: '' goes back to the default (the Mac's setting for the agent, the agent's for chats). */
export function setClaudeChoice(model: string, effort: string, kind: Kind = 'agent') {
  checkPick({ model, effort });
  if (model === AUTO) effort = '';   // Auto picks both
  const k = kind === 'chat' ? 'chat' : 'claude';
  set(`${k}_model`, model); set(`${k}_effort`, effort);
  return tell();
}
/** Every open app shows the same choice (the phone and the Mac's). */
function tell() { const info = claudeInfo(); flash('claude', info); return info; }

/** "Opus 5.5" from "claude-opus-5-5" (or "Opus" from the alias). */
export function modelLabel(m: string) {
  const id = fullId(m);
  const x = id.match(/^claude-(\w+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
  if (!x) return m.charAt(0).toUpperCase() + m.slice(1);
  return `${x[1].charAt(0).toUpperCase() + x[1].slice(1)} ${x[2]}${x[3] ? `.${x[3]}` : ''}`;
}

/** For the phone's settings: what runs now, what the Mac has, and the choices. */
export function claudeInfo() {
  const c = claudeChoice(); const mac = macSettings().model || 'opus';
  const ch = claudeChoice('chat');
  return { ...c, model_label: modelLabel(c.model), mac_model: mac, mac_model_label: modelLabel(mac), mac_effort: macEffort(mac),
    phone_model: get('claude_model'), phone_effort: get('claude_effort'), models: [AUTO, ...MODELS], efforts: EFFORTS,
    // Each model's name and the effort it gets when none is picked; and what is picked for single chats and builds.
    known: Object.fromEntries(MODELS.map(m => [m, { label: modelLabel(m), effort: macEffort(m) }])),
    picks: Object.fromEntries((db.prepare('select scope, model, effort from claude_picks').all() as (Own & { scope: string })[]).map(p => [p.scope, { model: p.model, effort: p.effort }])),
    chat: { ...ch, model_label: modelLabel(ch.model), pick_model: get('chat_model'), pick_effort: get('chat_effort') } };
}
