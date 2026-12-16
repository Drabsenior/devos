// Claude Code prompts on this Mac (asked 2026-12-14): what the developer typed into Claude Code, from Claude Code's own
// history file, grouped by project folder, newest first; read-only. Only the typed text (`display`), never pasted
// content; only a folder's name, never its path. Prompts typed outside a project folder (the home folder) are
// "Unclassified". New prompts reach the phone as they are typed (the file is watched).
import { existsSync, readFileSync, statSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname } from 'node:path';
import { emit } from './events.ts';

const FILE = process.env.DEVOS_CLAUDE_HISTORY ?? `${homedir()}/.claude/history.jsonl`;
export const UNCLASSIFIED = 'Unclassified';
export type Prompt = { text: string; at: string; project: string; session: string | null };

let cache: { size: number; mtime: number; prompts: Prompt[] } | null = null;

const projectOf = (p: unknown) => (typeof p !== 'string' || !p || p === homedir() || p === '/' ? UNCLASSIFIED : basename(p));
const isCommandOnly = (t: string) => /^\/[\w:-]+\s*$/.test(t.trim());   // "/clear", "/login": not prompts

/** Every prompt, oldest first. Re-read only when the file changed. */
function all(): Prompt[] {
  if (!existsSync(FILE)) return [];
  const st = statSync(FILE);
  if (cache && cache.size === st.size && cache.mtime === st.mtimeMs) return cache.prompts;
  const prompts: Prompt[] = [];
  for (const line of readFileSync(FILE, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      const text = typeof j.display === 'string' ? j.display.trim() : '';
      if (!text || isCommandOnly(text)) continue;
      prompts.push({ text: text.slice(0, 4000), at: new Date(Number(j.timestamp) || Date.parse(j.timestamp) || 0).toISOString(),
        project: projectOf(j.project), session: typeof j.sessionId === 'string' ? j.sessionId : null });
    } catch { /* a line being written */ }
  }
  cache = { size: st.size, mtime: st.mtimeMs, prompts };
  return prompts;
}

/** One row per project: how many prompts, and the latest one. Most recently used first. */
export function promptProjects() {
  const m = new Map<string, { name: string; count: number; last_at: string; last_text: string }>();
  for (const p of all()) {
    const r = m.get(p.project) ?? { name: p.project, count: 0, last_at: p.at, last_text: p.text };
    r.count++; if (p.at >= r.last_at) { r.last_at = p.at; r.last_text = p.text.slice(0, 120); }
    m.set(p.project, r);
  }
  return [...m.values()].sort((a, b) => b.last_at.localeCompare(a.last_at));
}

/** The latest prompts across every project, newest first (the prompts page opens on these). */
export const recentPrompts = (limit = 15) => all().slice(-limit).reverse().map(p => ({ ...p, text: p.text.slice(0, 2000) }));

/** A project's prompts, newest first. */
export function promptsOf(project: string, limit = 300): Prompt[] {
  return all().filter(p => p.project === project).reverse().slice(0, limit);
}

/** Tell the phone when Claude Code records a new prompt. */
export function startPrompts() {
  if (!existsSync(FILE)) return;
  let timer: NodeJS.Timeout | null = null; let last = all().length;
  try {
    watch(dirname(FILE), (_e, name) => {
      if (name !== basename(FILE)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const n = all().length; if (n === last) return;
        last = n; emit(null, 'prompts', { projects: promptProjects(), recent: recentPrompts() });
      }, 1000);
    }).unref();
  } catch (e) { console.error(`prompts: can't watch Claude Code's history: ${(e as Error).message}`); }
}
