// Claude Code prompts on this Mac (asked 2026-12-14): what the developer typed into Claude Code, from Claude Code's own
// history file, grouped by project folder, newest first; read-only. Only the typed text (`display`), never pasted
// content; only a folder's name, never its path. Prompts typed outside a project folder (the home folder) are
// "Unclassified". New prompts reach the phone as they are typed (the file is watched).
// The history file only has what was typed in the terminal: sessions in the editor (the Claude Code extension in Cursor
// or VS Code) never reach it (2026-12-18: 23 such sessions in a week, none listed). Those prompts are read from the
// session transcripts themselves (the developer's own prompts only: origin "human"), for the last 30 days.
import { existsSync, readFileSync, statSync, watch, readdirSync, openSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { emit } from './events.ts';

const FILE = process.env.DEVOS_CLAUDE_HISTORY ?? `${homedir()}/.claude/history.jsonl`;
const TRANSCRIPTS = process.env.DEVOS_CLAUDE_PROJECTS ?? `${homedir()}/.claude/projects`;
const WINDOW_MS = 30 * 86_400_000;
export const UNCLASSIFIED = 'Unclassified';
export type Prompt = { text: string; at: string; project: string; session: string | null };

let cache: { size: number; mtime: number; prompts: Prompt[] } | null = null;

const projectOf = (p: unknown) => (typeof p !== 'string' || !p || p === homedir() || p === '/' ? UNCLASSIFIED : basename(p));
const isCommandOnly = (t: string) => /^\/[\w:-]+\s*$/.test(t.trim());   // "/clear", "/login": not prompts

/** Every prompt, oldest first: the terminal's history, plus editor sessions from their transcripts. */
function all(): Prompt[] {
  const h = fromHistory();
  const inHistory = new Set(h.map(p => p.session));
  const t = fromTranscripts(inHistory).filter(p => !inHistory.has(p.session));
  return t.length ? [...h, ...t].sort((a, b) => a.at.localeCompare(b.at)) : h;
}

/** The terminal's prompt history, oldest first. Re-read only when the file changed. */
function fromHistory(): Prompt[] {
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

// Each transcript is read once, then only what was added (they only grow). Sessions DevOS or other programs ran through
// the SDK, and terminal sessions (already in the history), are skipped after their first lines.
type Indexed = { offset: number; rest: string; prompts: Prompt[]; skip: boolean };
const indexed = new Map<string, Indexed>();
const MAX_READ = 64 << 20;   // per file and call: a huge transcript is caught up over a few calls

/** The developer's own prompts in a transcript line, or null: a message typed by a person (origin "human"), not a
 *  tool result, a summary, a subagent's prompt or one DevOS sent. The editor's context blocks (<ide_…>) are left out. */
export function typedPrompt(line: string): Prompt | null {
  if (!line.includes('"kind":"human"')) return null;
  let j: any; try { j = JSON.parse(line); } catch { return null; }
  if (j.type !== 'user' || j.origin?.kind !== 'human' || j.isMeta || j.isCompactSummary || j.isSidechain) return null;
  const c = j.message?.content;
  const text = (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b: any) => b?.type === 'text' && typeof b.text === 'string' && !/^\s*<(ide_|system-reminder|command-|local-command)/.test(b.text)).map((b: any) => b.text).join('\n') : '').trim();
  if (!text || isCommandOnly(text) || /^<(command-|local-command|bash-|task-notification)/.test(text)) return null;
  return { text: text.slice(0, 4000), at: new Date(Date.parse(j.timestamp) || 0).toISOString(), project: projectOf(j.cwd), session: typeof j.sessionId === 'string' ? j.sessionId : null };
}

function fromTranscripts(inHistory: Set<string | null>): Prompt[] {
  const out: Prompt[] = [];
  let dirs: string[] = []; try { dirs = readdirSync(TRANSCRIPTS); } catch { return out; }
  const since = Date.now() - WINDOW_MS;
  for (const d of dirs) {
    let files: string[] = []; try { files = readdirSync(join(TRANSCRIPTS, d)).filter(f => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const path = join(TRANSCRIPTS, d, f);
      let ix = indexed.get(path);
      if (ix?.skip) continue;
      if (inHistory.has(f.slice(0, -6))) { indexed.set(path, { offset: 0, rest: '', prompts: [], skip: true }); continue; }   // a terminal session
      let st; try { st = statSync(path); } catch { continue; }
      if (!ix && st.mtimeMs < since) continue;
      if (!ix || st.size < ix.offset) { ix = { offset: 0, rest: '', prompts: [], skip: false }; indexed.set(path, ix); }
      if (st.size > ix.offset) {
        const n = Math.min(st.size - ix.offset, MAX_READ); const buf = Buffer.alloc(n);
        const fd = openSync(path, 'r'); try { readSync(fd, buf, 0, n, ix.offset); } finally { closeSync(fd); }
        ix.offset += n;
        const lines = (ix.rest + buf.toString('utf8')).split('\n'); ix.rest = lines.pop() ?? '';
        if (ix.rest.length > 8 << 20) ix.rest = '';   // a line this long is no typed prompt
        for (const line of lines) {
          // Sessions run through the SDK (DevOS's own builds, scripts) are not the developer's typing.
          if (!ix.prompts.length && /"entrypoint":"sdk-/.test(line) && line.includes('"type":"user"')) { ix.skip = true; ix.prompts = []; break; }
          const p = typedPrompt(line); if (p) ix.prompts.push(p);
        }
      }
      for (const p of ix.prompts) if (Date.parse(p.at) >= since) out.push(p);
    }
  }
  return out;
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
  let timer: NodeJS.Timeout | null = null; let last = all().length;
  const changed = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const n = all().length; if (n === last) return;
      last = n; emit(null, 'prompts', { projects: promptProjects(), recent: recentPrompts() });
    }, 1500);
  };
  if (existsSync(FILE)) try {
    watch(dirname(FILE), (_e, name) => { if (name === basename(FILE)) changed(); }).unref();
  } catch (e) { console.error(`prompts: can't watch Claude Code's history: ${(e as Error).message}`); }
  // Editor sessions: any transcript that grows (macOS watches the whole folder tree).
  if (existsSync(TRANSCRIPTS)) try {
    watch(TRANSCRIPTS, { recursive: true }, (_e, name) => { if (String(name ?? '').endsWith('.jsonl')) changed(); }).unref();
  } catch (e) { console.error(`prompts: can't watch Claude Code's transcripts: ${(e as Error).message}`); }
}
