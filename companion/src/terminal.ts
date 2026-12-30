// Terminal fallback (ADR 0011): a shell on the Mac that the phone can watch and type into, for fixing something
// by hand. Agents never run here (they have their own views). Each session is a PTY plus a headless xterm that
// keeps the screen, so a viewer that reconnects or joins late gets the exact screen, not a replay of old output.
// One viewer owns the session at a time (the most recently active): its size is the PTY's size, and only its
// answers to terminal queries reach the program; other viewers follow at that size. Sessions end when the
// companion restarts (v1). Shells start in a sandbox project or a task's worktree, without CLAUDE* variables.
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { WebSocket } from 'ws';
import * as pty from 'node-pty';
import headlessPkg from '@xterm/headless';
import serializePkg from '@xterm/addon-serialize';
import { agentEnv, PROJECTS_DIR } from './config.ts';
import { getTask } from './db.ts';
import { listProjects } from './agent.ts';
import { repoDir, guardedTop } from './folders.ts';
import { projectFolder } from './context.ts';
const { Terminal } = headlessPkg as any;
const { SerializeAddon } = serializePkg as any;

const BUF_MAX = 256 * 1024;                 // recent output kept for viewers that are only slightly behind
const IDLE_MS = 24 * 3600_000;              // a session nobody has watched or used for a day is closed
const HEARTBEAT_MS = 5000;

type Viewer = { ws: WebSocket; id: number; cols: number; rows: number; alive: boolean; missed: number };
type Session = {
  id: string; label: string; cwd: string; created_at: string; last_used: number;
  p: pty.IPty | null; head: any; ser: any; total: number; buf: string; headOff: number;
  viewers: Set<Viewer>; owner: Viewer | null; cols: number; rows: number; exited: { code: number } | null; closed: boolean;
};
const sessions = new Map<string, Session>();
let nextViewer = 1;

// Answers a terminal gives to a program's questions (device attributes, cursor position, colours, mode reports,
// focus in/out). From a viewer that doesn't own the session they are dropped: two answers confuse the program.
const REPLY = /^(?:\x1b\[[?>=]?[\d;]*[cnR]|\x1b\[[IO]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\|\x1b\[\??[\d;]*\$y)+$/;

function shellEnv(): Record<string, string> {
  const env = agentEnv();
  for (const k of Object.keys(env)) if (/^(TERM_|npm_|INIT_CWD$|DEVOS_)/.test(k)) delete env[k];
  let tmp = env.TMPDIR; try { tmp = execFileSync('getconf', ['DARWIN_USER_TEMP_DIR']).toString().trim(); } catch { /* keep */ }
  return { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: env.LANG || 'en_US.UTF-8', ...(tmp ? { TMPDIR: tmp } : {}) };
}

const send = (v: Viewer, m: object) => { if (v.ws.readyState === WebSocket.OPEN) v.ws.send(JSON.stringify(m)); };
const tellSizes = (s: Session) => { for (const v of s.viewers) send(v, { t: 'size', cols: s.cols, rows: s.rows, owner: v === s.owner }); };

function resize(s: Session, cols: number, rows: number) {
  if (!(cols >= 10 && rows >= 4 && cols <= 500 && rows <= 200) || (cols === s.cols && rows === s.rows)) return;
  if (s.closed) return;
  s.cols = cols; s.rows = rows;
  if (s.p && !s.exited) try { s.p.resize(cols, rows); } catch { /* the shell just ended */ }
  s.head.resize(cols, rows);
}
function makeOwner(s: Session, v: Viewer) {
  s.owner = v;
  resize(s, v.cols, v.rows);
  tellSizes(s);
}

/** Start a shell in a sandbox project, a task's worktree, or the sandbox folder itself. */
export function openTerminal(o: { project?: string; task_id?: string }): ReturnType<typeof info> {
  let cwd = PROJECTS_DIR, label = 'sandbox';
  if (o.task_id) {
    const t = getTask(o.task_id);
    if (!t) throw new Error('no such task');
    if (!t.worktree || !existsSync(t.worktree)) throw new Error("the task's copy of the project is gone");
    cwd = t.worktree; label = `${t.project} · task ${t.id}`;
  } else if (o.project) {
    // A project with code here (linked, or one you run Claude Code in on the Mac): its own folder, as in your terminal.
    const dir = listProjects().includes(o.project) ? repoDir(o.project) : projectFolder(o.project);
    if (!dir || !existsSync(dir)) throw new Error(`${o.project} has no folder on this Mac`);
    const top = guardedTop(dir);
    if (top) throw new Error(`${o.project} is in ~/${top}, which macOS guards: DevOS doesn't open a shell there. Move it out of ~/${top} to use it here.`);
    cwd = dir; label = o.project;
  }
  const id = randomBytes(4).toString('hex');
  const cols = 80, rows = 24;
  const head = new Terminal({ cols, rows, scrollback: 2000, allowProposedApi: true });
  const ser = new SerializeAddon(); head.loadAddon(ser);
  const s: Session = { id, label, cwd, created_at: new Date().toISOString(), last_used: Date.now(), p: null, head, ser,
    total: 0, buf: '', headOff: 0, viewers: new Set(), owner: null, cols, rows, exited: null, closed: false };
  sessions.set(id, s);
  return info(s);
}

/** The shell starts when the first viewer connects, at that viewer's size: no redraw from a resize right away. */
function spawnShell(s: Session, cols: number, rows: number) {
  if (cols >= 10 && rows >= 4 && cols <= 500 && rows <= 200) { s.cols = cols; s.rows = rows; s.head.resize(cols, rows); }
  const p = pty.spawn(process.env.SHELL || '/bin/zsh', ['-l', '-i'], { name: 'xterm-256color', cols: s.cols, rows: s.rows, cwd: s.cwd, env: shellEnv() });
  s.p = p;
  p.onData(d => {
    s.total += d.length; s.buf += d; if (s.buf.length > BUF_MAX) s.buf = s.buf.slice(s.buf.length - BUF_MAX);
    s.last_used = Date.now();
    s.head.write(d, () => { s.headOff += d.length; });
    for (const v of s.viewers) send(v, { o: s.total, d });
  });
  p.onExit(e => { s.exited = { code: e.exitCode }; for (const v of s.viewers) send(v, { t: 'exit', code: e.exitCode }); });
}

function info(s: Session) {
  return { id: s.id, label: s.label, created_at: s.created_at, viewers: s.viewers.size, exited: !!s.exited, cols: s.cols, rows: s.rows };
}
export const listTerminals = () => [...sessions.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).map(info);

export function closeTerminal(id: string) {
  const s = sessions.get(id); if (!s) return false;
  s.closed = true; sessions.delete(id);
  if (s.p && !s.exited) s.p.kill();
  for (const v of s.viewers) { send(v, { t: 'closed' }); v.ws.close(); }
  s.head.dispose();
  return true;
}

/** What the screen shows now, as plain text (for tests and a preview). */
export function screenText(id: string): { text: string; cols: number; rows: number } | null {
  const s = sessions.get(id); if (!s) return null;
  const b = s.head.buffer.active, lines: string[] = [];
  for (let i = 0; i < s.rows; i++) lines.push(b.getLine(b.viewportY + i)?.translateToString(true) ?? '');
  return { text: lines.join('\n').replace(/\n+$/, ''), cols: s.cols, rows: s.rows };
}

/** A phone page connected: catch it up (missed output, or the whole screen), then stream. */
export function attachViewer(ws: WebSocket, id: string, since: number, cols: number, rows: number) {
  const s = sessions.get(id);
  if (!s) { ws.send(JSON.stringify({ t: 'closed' })); ws.close(); return; }
  const v: Viewer = { ws, id: nextViewer++, cols, rows, alive: true, missed: 0 };
  if (!s.p) spawnShell(s, cols, rows);
  const start = () => {
    s.viewers.add(v); s.last_used = Date.now();
    makeOwner(s, v);                                        // the newest viewer is the active one
    if (s.exited) send(v, { t: 'exit', code: s.exited.code });
  };
  const bufStart = s.total - s.buf.length;
  if (since > 0 && since >= bufStart && since <= s.total) {   // slightly behind: just what it missed
    send(v, { o: s.total, d: s.buf.slice(since - bufStart) });
    start();
  } else {
    s.head.write('', () => {                                  // new or far behind: the screen, then what came after
      const snap = s.ser.serialize({ scrollback: 500 });
      const tail = s.buf.slice(Math.max(0, s.headOff - (s.total - s.buf.length)));
      send(v, { t: 'snap', d: snap, o: s.headOff });
      if (tail) send(v, { o: s.total, d: tail });
      start();
    });
  }
  ws.on('pong', () => { v.alive = true; });
  ws.on('message', raw => {
    let m: any; try { m = JSON.parse(String(raw)); } catch { return; }
    if (s.closed) return;
    if (m.t === 'i' && typeof m.d === 'string' && !s.exited) {
      if (s.owner !== v) { if (REPLY.test(m.d)) return; makeOwner(s, v); }   // typing makes this viewer the active one
      s.last_used = Date.now(); s.p?.write(m.d);
    } else if (m.t === 'r' && Number.isInteger(m.cols) && Number.isInteger(m.rows)) {
      v.cols = m.cols; v.rows = m.rows;
      if (s.owner === v) makeOwner(s, v);
    } else if (m.t === 'own') makeOwner(s, v);
  });
  const hb = setInterval(() => {
    v.missed = v.alive ? 0 : v.missed + 1;
    if (v.missed >= 3) { ws.terminate(); return; }
    v.alive = false; ws.ping(); send(v, { t: 'hb' });
  }, HEARTBEAT_MS);
  ws.on('close', () => {
    clearInterval(hb); s.viewers.delete(v);
    if (s.closed) return;
    if (s.owner === v) { s.owner = [...s.viewers].at(-1) ?? null; if (s.owner) makeOwner(s, s.owner); }
  });
  ws.on('error', () => {});
}

export function startTerminals() {
  setInterval(() => {
    for (const s of sessions.values()) if (s.viewers.size === 0 && Date.now() - s.last_used > IDLE_MS) closeTerminal(s.id);
  }, 600_000).unref();
  const stopAll = () => { for (const s of sessions.values()) if (s.p && !s.exited) s.p.kill(); };
  process.on('exit', stopAll);
}
