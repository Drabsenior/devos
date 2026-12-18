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

export type Choice = { model: string; effort: Effort | null; model_from: 'mac' | 'phone'; effort_from: 'mac' | 'phone' | 'default' };

/** What the next build or chat runs on. */
export function claudeChoice(): Choice {
  const pm = get('claude_model'), pe = get('claude_effort') as Effort | '';
  const model = pm || macSettings().model || 'opus';
  const inherited = macEffort(model);
  return { model, effort: pe || inherited, model_from: pm ? 'phone' : 'mac', effort_from: pe ? 'phone' : inherited ? 'mac' : 'default' };
}

/** The phone's pick: '' goes back to the Mac's setting. */
export function setClaudeChoice(model: string, effort: string) {
  if (model && !(MODELS as readonly string[]).includes(model) && !/^claude-[\w.-]+$/.test(model)) throw new Error(`unknown model: ${model}`);
  if (effort && !EFFORTS.includes(effort as Effort)) throw new Error(`unknown effort: ${effort}`);
  set('claude_model', model); set('claude_effort', effort);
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
  return { ...c, model_label: modelLabel(c.model), mac_model: mac, mac_model_label: modelLabel(mac), mac_effort: macEffort(mac),
    phone_model: get('claude_model'), phone_effort: get('claude_effort'), models: MODELS, efforts: EFFORTS };
}
