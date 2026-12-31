// A localhost server a build leaves running (asked 2026-12-31: "it said finished but still keeps spinning": `vite` was its
// last background command, so the build counted as working and what was queued after it waited 15 minutes, and then the
// server was ended with it). Claude Code ends its background commands when it ends, unless it has no chance to: so once
// its turn is over and only servers are left, its process is killed and the servers, each in a process group of its own,
// go on (agent.ts, letGo). They're kept here with their start time (pids are reused), shown under Previews with Stop, and
// end when the build is merged, discarded or marked done. The next turn is told they're still up.
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { db, now, type Task } from './db.ts';
import { subscribe } from './events.ts';
import { processes, type Proc } from './memguard.ts';

const pexec = promisify(execFile);
db.exec('create table if not exists kept_servers (pid integer primary key, started text not null, task_id text not null, port integer not null, what text not null, at text not null)');
export type Kept = { pid: number; started: string; task_id: string; port: number; what: string; at: string };

export type Listening = { pid: number; port: number; name: string };
/** What listens on this Mac and can be reached at localhost. */
export async function listening(): Promise<Listening[]> {
  const out = await pexec('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], { maxBuffer: 8 << 20 }).then(r => r.stdout, e => String(e.stdout ?? ''));
  const seen = new Set<string>(); const r: Listening[] = []; let pid = 0, name = '';
  for (const l of out.split('\n')) {
    if (l[0] === 'p') pid = Number(l.slice(1));
    else if (l[0] === 'c') name = l.slice(1);
    else if (l[0] === 'n') {
      const i = l.lastIndexOf(':'); const host = l.slice(1, i); const port = Number(l.slice(i + 1));
      // Reachable at localhost: loopback or every interface (not a server bound to one LAN address only).
      if (!port || !/^(127\.0\.0\.1|\[::1\]|\*|0\.0\.0\.0|\[::\])$/.test(host)) continue;
      const k = `${pid}:${port}`; if (seen.has(k)) continue; seen.add(k); r.push({ pid, port, name });
    }
  }
  return r;
}

/** One background command of a run: the shell Claude Code started for it, and the port when it's a server. */
export type Command = { pid: number; started: string; port: number | null };
const SHELL = /^(?:\S*\/)?(?:zsh|bash|sh)\s+(?:-\w+\s+)*-\w*c\s/;
/** Tests can start a server of their own, and Claude waits for how they end: never taken for one. */
const TESTS = /\b(playwright|cypress|jest|vitest|mocha|ava|pytest|rspec|phpunit|flutter_tester)\b|\b(npm|pnpm|yarn|bun|go|cargo|flutter|deno)\s+(run\s+)?test\b|\bnode\b.*\s--test\b/;
const DEBUGGER = (port: number) => port >= 9222 && port <= 9240;

/** What the run of Claude Code with this pid has started and still runs: its background commands, and the rest (MCP servers). */
export function commandsOf(claude: number, procs: Proc[], open: Listening[]): { commands: Command[]; others: number[] } {
  const children = new Map<number, Proc[]>();
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  const tree = (p: Proc): Proc[] => [p, ...(children.get(p.pid) ?? []).flatMap(tree)];
  const commands: Command[] = [], others: number[] = [];
  for (const c of (children.get(claude) ?? []).sort((a, b) => Date.parse(a.started) - Date.parse(b.started) || a.pid - b.pid)) {
    if (!SHELL.test(c.command)) { others.push(c.pid); continue; }
    const all = tree(c), ports = open.filter(l => !DEBUGGER(l.port) && all.some(p => p.pid === l.pid)).map(l => l.port);
    commands.push({ pid: c.pid, started: c.started, port: ports.length && !all.some(p => TESTS.test(p.command)) ? Math.min(...ports) : null });
  }
  return { commands, others };
}
export const lookAt = async (claude: number) => { const [procs, open] = await Promise.all([processes(), listening()]); return commandsOf(claude, procs, open); };

// ---- The ones that stay up ----

const running = (k: Kept) => {
  try { return execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(k.pid)], { encoding: 'utf8', env: { LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'] }).trim().replace(/\s+/g, ' ') === k.started; }
  catch { return false; }   // gone
};
export function keep(taskId: string, c: Command, what: string): Kept {
  const k = { pid: c.pid, started: c.started, task_id: taskId, port: c.port!, what, at: now() };
  db.prepare('insert or replace into kept_servers (pid, started, task_id, port, what, at) values (?, ?, ?, ?, ?, ?)').run(k.pid, k.started, k.task_id, k.port, k.what, k.at);
  return k;
}
/** Those still up, of one build or of all. */
export function kept(taskId?: string): Kept[] {
  return (db.prepare('select * from kept_servers order by at').all() as Kept[]).filter(k => {
    if (taskId && k.task_id !== taskId) return false;
    if (running(k)) return true;
    db.prepare('delete from kept_servers where pid = ?').run(k.pid); return false;
  });
}
/** End a command and all it started: each has a process group of its own. */
export function endGroup(pid: number, signal: NodeJS.Signals = 'SIGTERM') { try { process.kill(-pid, signal); } catch { /* gone */ } }
export function stopKept(k: Kept) {
  if (!running(k)) return;
  endGroup(k.pid);
  setTimeout(() => { if (running(k)) endGroup(k.pid, 'SIGKILL'); }, 4000).unref();
}
export const stopKeptOf = (taskId: string) => { for (const k of kept(taskId)) stopKept(k); };

/** For the build's next turn: Claude Code tells it that its background commands were stopped. */
export function keptNote(taskId: string): string {
  const l = kept(taskId); if (!l.length) return '';
  return `(Note from DevOS: ${l.map(k => `"${k.what}" is still running at http://localhost:${k.port} (process group ${k.pid})`).join('; ')}, also if you're told it was stopped. The developer may have that page open: use it as it is, don't start a second one. Only if it needs a restart, end it with \`kill -- -PID\` first and start it again in the background.)`;
}

/** Merged or discarded: its copy goes, and the servers in it. (Marked done: stopDevOf, preview.ts.) */
export function startLocalhost() {
  subscribe(e => { const t = e.kind === 'task' ? e.data as Task | null : null; if (t && ['merged', 'discarded'].includes(t.status)) stopKeptOf(t.id); });
}
