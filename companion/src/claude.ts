// Which Claude builds and chats run on (asked 2026-12-18: the phone did worse work than the Mac because every build ran
// on Haiku at the default effort while the Mac runs Opus at xhigh). By default the same model and effort as Claude Code
// on this Mac, read from ~/.claude/settings.json at each run; the phone can pick others. Background jobs (assessing
// activities, sorting notes, summaries) keep the small MODEL from config.ts.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { db } from './db.ts';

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

/** What the next build (agent) or chat message runs on. A chat follows the agent's choice unless it has its own. */
export function claudeChoice(kind: Kind = 'agent'): Choice {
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
  if (model && model !== AUTO && !(MODELS as readonly string[]).includes(model) && !/^claude-[\w.-]+$/.test(model)) throw new Error(`unknown model: ${model}`);
  if (model === AUTO) effort = '';   // Auto picks both
  if (effort && !EFFORTS.includes(effort as Effort)) throw new Error(`unknown effort: ${effort}`);
  const k = kind === 'chat' ? 'chat' : 'claude';
  set(`${k}_model`, model); set(`${k}_effort`, effort);
  return claudeInfo();
}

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
    chat: { ...ch, model_label: modelLabel(ch.model), pick_model: get('chat_model'), pick_effort: get('chat_effort') } };
}
