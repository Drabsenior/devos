// Claude Code sessions running on this Mac right now (asked 2026-12-16): the developer's own sessions in a terminal or
// an editor, several per project if so, shown on the phone with what each is doing. Read-only: found from the running
// `claude` processes and their working folders, and read from Claude Code's transcripts. DevOS's own sessions (its
// tasks, chats, router) are left out: they run under the companion.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { db } from './db.ts';
import { flash } from './events.ts';
import { GENERAL, projectName } from './ideas.ts';

const ROOT = process.env.DEVOS_CLAUDE_PROJECTS ?? `${homedir()}/.claude/projects`;
const HOME = homedir();
const short = (p: string) => (p.startsWith(HOME) ? `~${p.slice(HOME.length)}` : p);
const sh = (cmd: string, args: string[]) => new Promise<string>(res =>
  execFile(cmd, args, { timeout: 5000, maxBuffer: 4_000_000 }, (_e, out) => res(String(out ?? ''))));

type Proc = { pid: number; ppid: number; started: number; command: string };
export type Status = 'working' | 'running_tool' | 'waiting' | 'replied' | 'idle';
export type LiveSession = { id: string; pid: number; project: string; folder: string; title: string | null; status: Status;
  last_at: string | null; started_at: string; where: string; last: string | null; resume: string };

/** `claude` processes that are a person's session: not DevOS's own (anything under the companion), not helpers. */
let allProcs: Proc[] = [];
export async function claudeProcesses(): Promise<Proc[]> {
  const rows = (await sh('ps', ['-axo', 'pid=,ppid=,etime=,command='])).split('\n').map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter(Boolean).map(m => ({ pid: +m![1], ppid: +m![2], started: Date.now() - etime(m![3]), command: m![4] }));
  allProcs = rows;
  const parent = new Map(rows.map(r => [r.pid, r.ppid]));
  const underUs = (pid: number) => { for (let p = pid, i = 0; p > 1 && i < 12; p = parent.get(p) ?? 1, i++) if (p === process.pid) return true; return false; };
  return rows.filter(r => /(^|\/)claude(\s|$)/.test(r.command.split(' --')[0]) && !/\b(mcp|daemon|update)\b/.test(r.command.split(' ')[1] ?? '') && !underUs(r.pid));
}
function etime(s: string): number {   // [[dd-]hh:]mm:ss
  const [d, rest] = s.includes('-') ? s.split('-') : ['0', s];
  const p = rest.split(':').map(Number); while (p.length < 3) p.unshift(0);
  return ((+d * 24 + p[0]) * 3600 + p[1] * 60 + p[2]) * 1000;
}

async function cwds(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>(); if (!pids.length) return out;
  let pid = 0;
  for (const l of (await sh('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn'])).split('\n')) {
    if (l.startsWith('p')) pid = +l.slice(1); else if (l.startsWith('n') && pid) out.set(pid, l.slice(1));
  }
  return out;
}

/** Claude Code keeps a folder's transcripts in ~/.claude/projects/<the path with every other character as "-">. */
export const transcriptDir = (cwd: string) => join(ROOT, cwd.replace(/[^a-zA-Z0-9]/g, '-'));

/** The last part of a transcript, enough to tell what's happening (big transcripts are tens of MB). */
async function tail(path: string, bytes = 400_000): Promise<string> {
  const f = await open(path, 'r');
  try { const { size } = await f.stat(); const start = Math.max(0, size - bytes); const b = Buffer.alloc(size - start);
    await f.read(b, 0, b.length, start); const s = b.toString('utf8'); return start ? s.slice(s.indexOf('\n') + 1) : s; }
  finally { await f.close(); }
}

export type Step = { at: string; who: 'you' | 'claude' | 'tool' | 'result'; text: string; error?: boolean };
const toolLine = (name: string, i: any): string => {
  const s = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').slice(0, 200);
  if (name === 'Bash') return `Run: ${s(i?.command)}`;
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read'].includes(name)) return `${name}: ${s(i?.file_path ?? i?.notebook_path).replace(HOME, '~')}`;
  if (name === 'Grep' || name === 'Glob') return `${name}: ${s(i?.pattern)}`;
  if (name === 'WebFetch') return `Fetch: ${s(i?.url)}`;
  if (name === 'WebSearch') return `Search: ${s(i?.query)}`;
  if (name === 'Task' || name === 'Agent') return `Agent: ${s(i?.description)}`;
  if (name === 'TodoWrite') return 'Updated its to-do list';
  return name;
};

/** What a transcript says: its title, the steps (prompts, answers, tool calls and results), and its state now. */
export function parse(text: string) {
  const steps: Step[] = []; let title: string | null = null, last: any = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let j: any; try { j = JSON.parse(line); } catch { continue; }
    if (j.type === 'ai-title' && j.aiTitle) title = String(j.aiTitle);
    if (j.type === 'custom-title' && j.customTitle) title = String(j.customTitle);
    if ((j.type !== 'user' && j.type !== 'assistant') || j.isSidechain) continue;
    last = j; const at = j.timestamp ?? ''; const c = j.message?.content;
    if (j.type === 'user') {
      if (j.isMeta) continue;
      if (typeof c === 'string' || Array.isArray(c) && c.some((b: any) => b.type === 'text')) {
        const t = (typeof c === 'string' ? c : c.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n'))
          .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
        if (t && !/^<(command-|local-command|bash-|task-notification)/.test(t)) steps.push({ at, who: 'you', text: t.slice(0, 2000) });
      }
      if (Array.isArray(c)) for (const b of c) if (b.type === 'tool_result') {
        const r = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.filter((x: any) => x.type === 'text').map((x: any) => x.text).join('\n') : '';
        steps.push({ at, who: 'result', text: r.trim().split('\n').slice(0, 4).join('\n').slice(0, 300), error: !!b.is_error });
      }
    } else if (Array.isArray(c)) for (const b of c) {
      if (b.type === 'text' && b.text.trim()) steps.push({ at, who: 'claude', text: b.text.trim().slice(0, 3000) });
      if (b.type === 'tool_use') steps.push({ at, who: 'tool', text: toolLine(b.name, b.input) });
    }
  }
  return { title, steps, last };
}

/** Working (writing), running a tool, waiting for you (a tool waits long: likely a permission prompt), replied (its
 *  turn ended: your move, but nothing is stuck), or idle (quiet for half an hour). 2026-12-23: a finished reply was
 *  "waiting for you", which read as something needing the developer when nothing did. */
export function statusOf(last: any, quietMs: number, toolStillRunning = false): Status {
  if (!last) return 'idle';
  if (last.type === 'assistant') {
    const stop = last.message?.stop_reason;
    if (stop === 'tool_use') return quietMs > 45_000 && !toolStillRunning ? 'waiting' : 'running_tool';
    if (stop === 'end_turn' || stop === 'stop_sequence' || stop === 'max_tokens') return quietMs > 30 * 60_000 ? 'idle' : 'replied';
    return quietMs > 120_000 ? 'waiting' : 'working';
  }
  // A line from you that Claude doesn't answer: a slash command or its output (/usage, /compact), an interrupt (Esc),
  // or the summary after compacting. Claude isn't working: it's your turn. (2026-12-16: such sessions showed a
  // spinner on the phone for 5 minutes after they had stopped at the Mac.)
  const c = last.message?.content;
  const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n') : '';
  if (last.isMeta || last.isCompactSummary || /^\s*(<command-name>|<local-command-|\[Request interrupted)|^This session is being continued/.test(text))
    return quietMs > 30 * 60_000 ? 'idle' : 'replied';
  if (quietMs > 30 * 60_000) return 'idle';
  return quietMs > 5 * 60_000 ? 'waiting' : 'working';   // after your prompt or a tool's result, Claude is thinking
}
/** A long tool call, not a permission prompt: a command it started is still going (a child process born with the
 *  tool call), or a tool that works inside Claude Code itself (an agent, a web fetch) for up to 10 minutes. */
function toolRunning(pid: number, last: any): boolean {
  const c = last?.message?.content; const use = (Array.isArray(c) ? c : []).filter((b: any) => b.type === 'tool_use').pop();
  if (!use) return false;
  const at = Date.parse(last.timestamp ?? '') || 0;
  if (['Task', 'Agent', 'WebFetch', 'WebSearch'].includes(use.name)) return Date.now() - at < 10 * 60_000;
  return allProcs.some(p => p.ppid === pid && p.started >= at - 3000);
}
const WORDS: Record<Status, string> = { working: 'Working', running_tool: 'Running a tool', waiting: 'Waiting for you', replied: 'Replied', idle: 'Idle' };
export const statusWords = (s: Status) => WORDS[s];

function projectFor(cwd: string): string {
  if (cwd === HOME || cwd === '/') return GENERAL;
  const linked = db.prepare('select name from projects where folder = ? or ? like folder || \'/%\'').get(cwd, cwd) as { name: string } | undefined;
  return linked?.name ?? (projectName(basename(cwd)) || GENERAL);
}

let current: LiveSession[] = []; let lastKey = '';
const files = new Map<string, string>();   // session id -> transcript path

/** Find the running sessions: each process's folder, then that folder's newest transcripts (one per process there). */
export async function refresh(): Promise<LiveSession[]> {
  const procs = await claudeProcesses(); const dirs = await cwds(procs.map(p => p.pid));
  const byCwd = new Map<string, Proc[]>();
  for (const p of procs) { const d = dirs.get(p.pid); if (d && !/devos-worktrees|devos-spike-sandbox/.test(d)) byCwd.set(d, [...(byCwd.get(d) ?? []), p]); }
  const out: LiveSession[] = [];
  for (const [cwd, ps] of byCwd) {
    const dir = transcriptDir(cwd); if (!existsSync(dir)) continue;
    const ts = (await Promise.all((await readdir(dir)).filter(f => f.endsWith('.jsonl')).map(async f => ({ f, s: await stat(join(dir, f)).catch(() => null) }))))
      .filter(x => x.s).sort((a, b) => b.s!.mtimeMs - a.s!.mtimeMs);
    ps.sort((a, b) => b.started - a.started);
    for (let i = 0; i < ps.length && i < ts.length; i++) {
      const path = join(dir, ts[i].f); const id = ts[i].f.slice(0, -6);
      if (ts[i].s!.mtimeMs < ps[ps.length - 1].started - 60_000) break;   // older than every session open here: not one of them
      const { title, steps, last } = parse(await tail(path, 200_000));
      if (last?.entrypoint && /^sdk/.test(last.entrypoint) && !/claude-vscode|cursor/i.test(ps[i].command)) continue;
      files.set(id, path);
      const quiet = Date.now() - ts[i].s!.mtimeMs; const status = statusOf(last, quiet, toolRunning(ps[i].pid, last));
      const lastStep = [...steps].reverse().find(s => s.who !== 'result');
      out.push({ id, pid: ps[i].pid, project: projectFor(cwd), folder: short(cwd), title: title ?? steps.find(s => s.who === 'you')?.text.slice(0, 80) ?? null,
        status, last_at: new Date(ts[i].s!.mtimeMs).toISOString(), started_at: new Date(ps[i].started).toISOString(),
        where: /cursor|vscode/i.test(ps[i].command) ? 'Editor' : 'Terminal', last: lastStep ? `${lastStep.who === 'you' ? 'You: ' : ''}${lastStep.text.split('\n')[0].slice(0, 160)}` : null,
        resume: `cd ${short(cwd)} && claude --resume ${id}` });
    }
  }
  out.sort((a, b) => (b.last_at ?? '').localeCompare(a.last_at ?? ''));
  current = out;
  const key = JSON.stringify(out.map(s => [s.id, s.status, s.last]));
  if (key !== lastKey) { lastKey = key; flash('live', { sessions: out }); }   // a passing state: not kept in the event log
  return out;
}

export const liveSessions = () => current;

/** One session's activity: its newest steps (up to `limit`), for the phone's live view. */
export async function sessionActivity(id: string, limit = 120) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('bad session id');
  let path = files.get(id);
  if (!path) {   // not running any more, or not seen yet: find it among the transcripts
    for (const d of await readdir(ROOT).catch(() => [] as string[])) if (existsSync(join(ROOT, d, `${id}.jsonl`))) { path = join(ROOT, d, `${id}.jsonl`); break; }
  }
  if (!path) throw new Error('no such session');
  const s = await stat(path); const { title, steps, last } = parse(await tail(path));
  const running = current.find(c => c.id === id);
  const cwd = typeof last?.cwd === 'string' ? last.cwd : null;
  return { id, title, running: !!running, status: running?.status ?? statusOf(last, Date.now() - s.mtimeMs), last_at: new Date(s.mtimeMs).toISOString(),
    folder: running?.folder ?? (cwd ? short(cwd) : null), project: running?.project ?? (cwd ? projectFor(cwd) : null),
    resume: running?.resume ?? (cwd ? `cd ${short(cwd)} && claude --resume ${id}` : null), cwd, steps: steps.slice(-limit) };
}

/** The first part of a transcript (its first prompt), whole lines only. */
async function head(path: string, bytes = 200_000): Promise<string> {
  const f = await open(path, 'r');
  try { const b = Buffer.alloc(bytes); const { bytesRead } = await f.read(b, 0, bytes, 0); const s = b.subarray(0, bytesRead).toString('utf8');
    return bytesRead < bytes ? s : s.slice(0, s.lastIndexOf('\n')); }
  finally { await f.close(); }
}

/** The developer's recent Claude Code sessions, running or not (asked 2026-12-19: "Claude sessions, not prompts"),
 *  newest first: from the transcripts of every folder, with their title (Claude Code's own, or the first prompt), the
 *  last thing said, and whether one is open now. DevOS's own sessions (its tasks, chats: the SDK) are left out, and so
 *  are its build copies and the spike sandbox. Read the end of each transcript only, and again only when it changed. */
export type RecentSession = { id: string; title: string | null; project: string; folder: string; where: string; last_at: string;
  last: string | null; running: boolean; status: Status; resume: string };
const recentSeen = new Map<string, { mtime: number; row: Omit<RecentSession, 'running' | 'status' | 'last_at'> & { lastLine: any } | null }>();
export async function recentSessions(limit = 40): Promise<RecentSession[]> {
  const dirs = (await readdir(ROOT).catch(() => [] as string[])).filter(d => !/devos-worktrees|devos-spike-sandbox/.test(d));
  const all: { path: string; id: string; mtime: number }[] = [];
  for (const d of dirs) for (const f of await readdir(join(ROOT, d)).catch(() => [] as string[])) {
    if (!/^[0-9a-f-]{36}\.jsonl$/.test(f)) continue;
    const st = await stat(join(ROOT, d, f)).catch(() => null);
    if (st && st.size > 0) all.push({ path: join(ROOT, d, f), id: f.slice(0, -6), mtime: st.mtimeMs });
  }
  all.sort((a, b) => b.mtime - a.mtime);
  const out: RecentSession[] = [];
  for (const t of all) {
    if (out.length >= limit) break;
    let c = recentSeen.get(t.path);
    if (!c || c.mtime !== t.mtime) {
      const { title, steps, last } = parse(await tail(t.path, 150_000));
      const cwd = typeof last?.cwd === 'string' ? last.cwd : null;
      const entry = String(last?.entrypoint ?? '');
      // Long sessions end in tool calls with no prompt in sight (2026-12-19: 60 of 95 did): any conversation counts.
      const mine = cwd && last && !/^sdk/.test(entry) && !/devos-worktrees|devos-spike-sandbox/.test(cwd);
      const first = title ?? (mine ? parse(await head(t.path)).steps.find(x => x.who === 'you')?.text.split('\n')[0].slice(0, 80) : null);
      const lastStep = [...steps].reverse().find(x => x.who !== 'result');
      c = { mtime: t.mtime, row: !mine ? null : {
        id: t.id, title: first ?? steps.find(x => x.who === 'you')?.text.split('\n')[0].slice(0, 80) ?? null,
        project: projectFor(cwd!), folder: short(cwd!), where: entry === 'claude-vscode' ? 'Editor' : 'Terminal',
        last: lastStep ? `${lastStep.who === 'you' ? 'You: ' : ''}${lastStep.text.split('\n')[0].slice(0, 160)}` : null,
        resume: `cd ${short(cwd!)} && claude --resume ${t.id}`, lastLine: last } };
      recentSeen.set(t.path, c);
    }
    if (!c.row) continue;
    const { lastLine: _, ...row } = c.row;
    const open = current.find(x => x.id === t.id);
    out.push({ ...row, last_at: new Date(t.mtime).toISOString(), running: !!open, status: open?.status ?? 'idle' });
  }
  return out;
}

export function startLive() {
  void refresh();
  setInterval(() => void refresh().catch(e => console.error(`[live] ${(e as Error).message}`)), 10_000).unref();
}
