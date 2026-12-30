// Preview (asked 2026-12-18): open on the phone a web app running on the Mac, as you would on localhost, with its backend.
//
// DevOS finds the dev servers running on the Mac, whether started by you (in a terminal or the editor) or by DevOS
// from the phone. Each one opened from the phone is served on one of the preview ports on 127.0.0.1, which
// bin/devos-tailnet makes reachable on DevOS's tailnet machine, so only the developer's own devices reach it. Every
// request needs a session cookie, and the cookie comes only for a one-time code that the app gets with the pairing
// token. Requests reach the dev server labelled as localhost (Host, Origin), so servers that only answer localhost
// (Vite, Next) do.
//
// A frontend whose code calls its backend at http://localhost:<port> can't do that from the phone (there, localhost
// is the phone). When DevOS starts a frontend, it points those addresses at this preview's /__port/<port>/, which
// leads to the dev server on that port here. That covers the public variables in its .env files (VITE_,
// NEXT_PUBLIC_, …), set at launch, which win over the files, so the project's files don't change. The address
// is the page's own origin, so the browser makes no cross-origin (CORS) check.
//
// Since 2026-12-25 it opens inside DevOS, on the phone and in the Mac app (ADR 0039), and the same server may be opened
// from both, each at its own address of this Mac. So the scripts a frontend sends are corrected on the way: a backend
// address written for the other device, or a plain http://localhost:<port> in a dev server you started yourself, becomes
// this preview's /__port/<port>/ as seen from the device that asks.
import { spawn, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, request, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { db } from './db.ts';
import { PORT, WORKTREES_DIR } from './config.ts';
import { PROTECTED } from './folders.ts';

const pexec = promisify(execFile);
const HOME = homedir();
export const PREVIEW_PORTS = (process.env.DEVOS_PREVIEW_PORTS ?? '8791,8792,8793,8794,8795').split(',').map(Number);
const COOKIE = '__devos_preview';
const SESSION_MS = 12 * 3600_000, CODE_MS = 120_000;
const PUBLIC = /^(VITE_|NEXT_PUBLIC_|REACT_APP_|PUBLIC_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_)/;
const LOCAL_URL = /^(https?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::(\d+))?(\/.*)?$/i;

export type DevServer = {
  id: string; port: number | null; pid: number | null; folder: string | null; project: string | null;
  task_id: string | null; kind: string; frontend: boolean; by: 'you' | 'devos';
  status: 'starting' | 'running' | 'exited'; command: string; started_at: string | null; exit: string | null;
  /** localhost addresses its public variables call (another dev server's port), and whether that one runs */
  calls: { key: string; port: number; running: boolean }[];
};

// ---- Finding the dev servers on the Mac ----

type Listening = { pid: number; port: number; name: string };
async function listening(): Promise<Listening[]> {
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

/** Not dev servers: DevOS itself, Claude Code, editors, databases, Android tooling. */
const NOT_DEV = /^(claude|Cursor|Code|Electron|adb|postgres|mongod|redis-server|mysqld|devos-tai|ControlCe|rapportd|java|com\.docke|Docker|qemu|ollama|figma_age|Dropbox|Google|netsimd|emulator|crashpad)/i;   // the Android emulator's daemons listen too

async function details(pids: number[]) {
  const info = new Map<number, { pgid: number; cmd: string; cwd: string | null }>();
  if (!pids.length) return info;
  const ps = await pexec('ps', ['-o', 'pid=,pgid=,command=', '-p', pids.join(',')], { maxBuffer: 4 << 20 }).then(r => r.stdout, e => String(e.stdout ?? ''));
  for (const l of ps.split('\n')) { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/); if (m) info.set(Number(m[1]), { pgid: Number(m[2]), cmd: m[3], cwd: null }); }
  const cw = await pexec('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], { maxBuffer: 4 << 20 }).then(r => r.stdout, e => String(e.stdout ?? ''));
  let pid = 0;
  for (const l of cw.split('\n')) { if (l[0] === 'p') pid = Number(l.slice(1)); else if (l[0] === 'n' && info.has(pid)) info.get(pid)!.cwd = l.slice(1); }
  return info;
}

/** What kind of server, from its command line. */
export function kindOf(cmd: string): { kind: string; frontend: boolean } {
  const k: [RegExp, string, boolean][] = [
    [/\bvite\b/, 'Vite', true], [/\bnext(\.js)?\b.*\b(dev|start)\b|\/next\/dist\/|next-server/, 'Next.js', true], [/react-scripts/, 'React', true],
    [/webpack(-dev-server)?\b.*\bserve\b|webpack-dev-server/, 'webpack', true], [/\bastro\b/, 'Astro', true], [/\bnuxt\b/, 'Nuxt', true],
    [/\bremix\b|react-router\b/, 'Remix', true], [/\bng\b.*\bserve\b|@angular\/cli/, 'Angular', true], [/\bexpo\b/, 'Expo', true],
    [/\bsvelte-kit\b/, 'SvelteKit', true], [/\bnest\b|@nestjs/, 'NestJS', false], [/uvicorn|gunicorn|flask|manage\.py\s+runserver/, 'Python', false],
    [/\brails\b|\bpuma\b/, 'Rails', false], [/nodemon|ts-node|\btsx\b|\bnode\b/, 'Node', false], [/\bbun\b/, 'Bun', false], [/\bdeno\b/, 'Deno', false],
  ];
  for (const [re, kind, frontend] of k) if (re.test(cmd)) return { kind, frontend };
  return { kind: 'Server', frontend: false };
}

const inProtected = (dir: string) => dir.startsWith(HOME + '/') && PROTECTED.test(dir.slice(HOME.length + 1).split('/')[0]);

function projectOf(dir: string): string {
  const linked = db.prepare("select name from projects where folder is not null and (? = folder or ? like folder || '/%') order by length(folder) desc").get(dir, dir) as { name: string } | undefined;
  return linked?.name ?? basename(dir);
}
function taskOf(dir: string): string | null {
  if (!dir.startsWith(WORKTREES_DIR + '/')) return null;
  const top = join(WORKTREES_DIR, dir.slice(WORKTREES_DIR.length + 1).split('/')[0]);
  return (db.prepare('select id from tasks where worktree = ?').get(top) as { id: string } | undefined)?.id ?? null;
}

// ---- Dev servers started from the phone ----

type Started = { id: string; folder: string; project: string; task_id: string | null; pgid: number; slot: number;
  command: string; status: 'starting' | 'running' | 'exited'; port: number | null; log: string[]; started_at: string; exit: string | null; origin: string };
const started = new Map<string, Started>();

let known: DevServer[] = []; let knownAt = 0;
const devPorts = () => new Set(known.filter(s => s.port).map(s => s.port!));

/** The dev servers running now (and those starting from the phone), newest scan at most `maxAgeMs` old. */
let scanning: Promise<DevServer[]> | null = null;
export async function devServers(maxAgeMs = 0): Promise<DevServer[]> {
  if (maxAgeMs > 0 && Date.now() - knownAt <= maxAgeMs) return known;   // 0: always a new scan, even within the same millisecond (a server just started was missing)
  scanning ??= scan().finally(() => { scanning = null; });
  return scanning;
}
async function scan(): Promise<DevServer[]> {
  const ls = (await listening()).filter(l => l.port !== PORT && !PREVIEW_PORTS.includes(l.port) && !NOT_DEV.test(l.name));
  const info = await details([...new Set(ls.map(l => l.pid))]);
  // Debugger ports run code: never listed, never reachable (the preview's "localhost" label would pass their Host check).
  const inspect = new Set<number>([9222, ...Array.from({ length: 12 }, (_, i) => 9229 + i)]);
  for (const d of info.values()) for (const m of d.cmd.matchAll(/--inspect(?:-brk|-wait)?(?:=(?:[\w.\[\]:]*:)?(\d+))?/g)) inspect.add(Number(m[1] ?? 9229));
  const groups = new Map([...started.values()].map(s => [s.pgid, s] as const));
  const out: DevServer[] = []; const taken = new Set<string>();
  for (const l of ls.sort((a, b) => a.port - b.port)) {
    if (inspect.has(l.port)) continue;
    const d = info.get(l.pid);
    // Your projects: under the home folder, not in its hidden folders or Library (tools and apps run there).
    if (!d?.cwd || l.pid === process.pid || !d.cwd.startsWith(HOME + '/') || d.cwd.startsWith(`${HOME}/.`) || d.cwd.startsWith(`${HOME}/Library/`)) continue;
    const mine = groups.get(d.pgid);
    if (mine) { if (mine.port == null) { mine.port = l.port; mine.status = 'running'; } if (mine.port !== l.port || taken.has(mine.id)) continue; taken.add(mine.id); }
    const { kind, frontend } = kindOf(d.cmd);
    out.push({ id: mine?.id ?? `p${l.port}`, port: l.port, pid: l.pid, folder: d.cwd, project: mine?.project ?? projectOf(d.cwd),
      task_id: mine?.task_id ?? taskOf(d.cwd), kind, frontend, by: mine ? 'devos' : 'you', status: 'running',
      command: mine?.command ?? d.cmd.replace(HOME, '~').slice(0, 160), started_at: mine?.started_at ?? null, exit: null, calls: [] });
  }
  for (const s of started.values()) if (!taken.has(s.id)) {   // starting (or restarting), or ended, with why
    out.push({ id: s.id, port: null, pid: null, folder: s.folder, project: s.project, task_id: s.task_id, kind: 'Server', frontend: false,
      by: 'devos', status: s.status === 'running' ? 'starting' : s.status, command: s.command, started_at: s.started_at, exit: s.exit, calls: [] });
  }
  const ports = new Set(out.filter(s => s.port).map(s => s.port!));
  for (const s of out) {
    if (!s.folder || inProtected(s.folder)) continue;
    s.calls = Object.entries(envFiles(s.folder)).flatMap(([key, v]) => {
      const m = PUBLIC.test(key) ? v.match(LOCAL_URL) : null; const p = m?.[3] ? Number(m[3]) : null;
      return p && p !== s.port ? [{ key, port: p, running: ports.has(p) }] : [];
    });
    if (s.calls.length && !s.frontend && s.kind === 'Node') s.frontend = true;   // a frontend run by a plain node script
  }
  known = out; knownAt = Date.now();
  return out;
}

/** The variables in a project's .env files, as a dev server would see them (later files win). Never sent anywhere:
 *  only localhost addresses are read from them, to point them at the preview. */
function envFiles(dir: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const f of ['.env', '.env.local', '.env.development', '.env.development.local']) {
    let text = ''; try { text = readFileSync(join(dir, f), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/); if (!m) continue;
      vars[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return vars;
}

/** Where a package manager is installed. The companion's shell doesn't read ~/.zshrc, so tools installed through nvm,
 *  pnpm's or bun's installer aren't on its PATH (2026-12-18: msb's Start failed with "pnpm: command not found", while
 *  the terminal has it under ~/.nvm). npm comes with the companion's own node. */
const toolDirs = new Map<string, { dir: string | null; at: number }>();
function toolDir(pm: string): string | null {
  if (pm === 'npm') return dirname(process.execPath);
  const c = toolDirs.get(pm); if (c && Date.now() - c.at < 60_000) return c.dir;
  let nvm: string[] = [];
  try { nvm = readdirSync(`${HOME}/.nvm/versions/node`).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map(v => `${HOME}/.nvm/versions/node/${v}/bin`); } catch {}
  const dirs = [...(process.env.PATH ?? '').split(':'), ...nvm, `${HOME}/.bun/bin`, `${HOME}/Library/pnpm`, `${HOME}/.local/share/pnpm`,
    `${HOME}/.yarn/bin`, `${HOME}/.volta/bin`, '/opt/homebrew/bin', '/usr/local/bin'];
  const dir = dirs.find(d => d && existsSync(join(d, pm))) ?? null;
  toolDirs.set(pm, { dir, at: Date.now() });
  return dir;
}

/** The script that starts a project's dev server, and the package manager to run it with: the one whose lockfile changed
 *  last (some folders have several), if it's installed; else npm, which runs any project's scripts from node_modules. */
export function devScript(dir: string): { script: string; pm: string; bin: string; note: string | null } | null {
  let pkg: { scripts?: Record<string, string> };
  try { pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')); } catch { return null; }
  const script = ['dev', 'start:dev', 'develop', 'serve', 'start', 'start:debug'].find(s => pkg.scripts?.[s]);
  if (!script) return null;
  const locks = ([['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun'], ['package-lock.json', 'npm']] as const)
    .flatMap(([f, pm]) => { try { return [{ pm, at: statSync(join(dir, f)).mtimeMs }]; } catch { return []; } })
    .sort((a, b) => b.at - a.at);
  const want = locks[0]?.pm ?? 'npm';
  const pm = want === 'npm' || toolDir(want) ? want : 'npm';
  return { script, pm, bin: toolDir(pm)!, note: pm === want ? null : `${want} isn't installed where DevOS can find it: running with npm` };
}

/** Linked projects that can start a dev server, for the phone's list. */
export function startable(): { project: string; folder: string; command: string }[] {
  const rows = db.prepare('select name, folder from projects where folder is not null order by name').all() as { name: string; folder: string }[];
  return rows.flatMap(r => {
    if (inProtected(r.folder) || !existsSync(r.folder)) return [];
    const d = devScript(r.folder); return d ? [{ project: r.name, folder: r.folder.replace(HOME, '~'), command: `${d.pm} run ${d.script}` }] : [];
  });
}

/** Start a dev server from the phone: a project's own folder, or a task's copy of it (to see a change before merging).
 *  `host` is the address the phone reaches the Mac at, for the frontend's backend addresses. */
export async function startDev(o: { project?: string; task_id?: string; host: string }): Promise<DevServer> {
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(o.host)) throw new Error('bad host');
  let folder: string | null = null, project = o.project ?? '', task_id: string | null = null;
  if (o.task_id) {
    const t = db.prepare('select project, worktree, folder from tasks where id = ?').get(o.task_id) as { project: string; worktree: string | null; folder: string | null } | undefined;
    if (!t) throw new Error('unknown task');
    folder = t.worktree ?? t.folder; project = t.project; task_id = t.worktree ? o.task_id : null;
    if (!folder || !existsSync(folder)) throw new Error("the task's copy of the project is gone");
  } else {
    folder = (db.prepare('select folder from projects where name = ?').get(project) as { folder: string | null } | undefined)?.folder ?? null;
    if (!folder) throw new Error('that project has no folder on the Mac');
  }
  if (inProtected(folder)) throw new Error(`${folder.replace(HOME, '~')} is inside a folder macOS guards (Desktop, Documents, Downloads): DevOS stays out of it`);
  const d = devScript(folder); if (!d) throw new Error('no dev script in its package.json (dev, start:dev, develop, serve or start)');
  const already = [...started.values()].find(s => s.folder === folder && s.status !== 'exited');
  if (already) return (await devServers()).find(s => s.id === already.id)!;
  if (task_id) await cloneModules(folder, project);

  if (slots.every(sl => sl.started && started.get(sl.started)?.status !== 'exited')) throw new Error(`DevOS runs at most ${slots.length} dev servers: stop one first`);
  const slot = freeSlot(null);
  const origin = `http://${o.host}:${slot.port}`;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v != null && !/^(DEVOS_|CLAUDE|ANTHROPIC)/.test(k)) env[k] = v;
  env.PATH = [...new Set([dirname(process.execPath), d.bin])].join(':') + `:${env.PATH ?? '/usr/bin:/bin'}`;
  env.BROWSER = 'none'; env.FORCE_COLOR = '0';
  const pointed: string[] = [];
  for (const [k, v] of Object.entries(envFiles(folder))) {
    const m = PUBLIC.test(k) ? v.match(LOCAL_URL) : null;
    if (m?.[3]) { env[k] = `${origin}/__port/${m[3]}${m[4] ?? ''}`; pointed.push(`${k} → this preview's /__port/${m[3]}`); }
  }
  const command = `${d.pm} run ${d.script}`;
  const c = spawn('/bin/zsh', ['-lc', command], { cwd: folder, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const s: Started = { id: randomBytes(4).toString('hex'), folder, project, task_id, pgid: c.pid!, slot: slot.port, command, status: 'starting',
    port: null, log: [`$ ${command}  (in ${folder.replace(HOME, '~')})`, ...(d.note ? [`DevOS: ${d.note}`] : []), ...pointed.map(p => `DevOS: ${p}`)], started_at: new Date().toISOString(), exit: null, origin };
  slot.started = s.id; slot.target = null; slot.usedAt = Date.now();
  started.set(s.id, s);
  const add = (b: Buffer) => { for (const l of b.toString().split('\n')) { const t = l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trimEnd(); if (t) s.log.push(t); } if (s.log.length > 300) s.log.splice(0, s.log.length - 300); };
  c.stdout!.on('data', add); c.stderr!.on('data', add);
  c.on('exit', (code, sig) => {
    s.status = 'exited'; s.port = null; s.exit = sig ? `stopped (${sig})` : `exited with code ${code}`; s.log.push(`DevOS: ${s.exit}`);
    for (const sl of slots) if (sl.started === s.id) { sl.started = null; sl.target = null; }
  });
  // Its port shows up in the next scans (the first port its process group listens on); the phone asks again.
  return (await devServers()).find(x => x.id === s.id)!;
}

/** A task's copy of the project has no node_modules (they're not in git). It gets its own, as an APFS clone of the
 *  project's (instant, no extra space until something changes): a link would share Vite's cache with the project's
 *  own dev server and point outside the folder Vite serves. Never when git would then see a change. */
async function cloneModules(worktree: string, project: string) {
  const nm = join(worktree, 'node_modules'); if (existsSync(nm)) return;
  const main = (db.prepare('select folder from projects where name = ?').get(project) as { folder: string | null } | undefined)?.folder;
  const from = main ? join(main, 'node_modules') : null;
  if (!from || !existsSync(from)) return;   // the dev script will say what's missing
  await pexec('cp', ['-cR', from, nm], { timeout: 300_000 });
  let seen = '';
  try { seen = execFileSync('git', ['-C', worktree, 'status', '--porcelain', '--', 'node_modules'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  if (seen) { rmSync(nm, { recursive: true, force: true }); throw new Error("node_modules isn't ignored by git in this project, so DevOS won't add it to the task's copy"); }
}

/** Stop a dev server DevOS started (never one of yours). */
export function stopDev(id: string) {
  const s = started.get(id);
  if (!s) throw new Error('DevOS only stops dev servers it started: stop yours where you started it');
  if (s.status !== 'exited') {
    try { process.kill(-s.pgid, 'SIGTERM'); } catch {}
    setTimeout(() => { if (s.status !== 'exited') try { process.kill(-s.pgid, 'SIGKILL'); } catch {} }, 4000).unref();
  } else started.delete(id);
  return { ok: true };
}
/** A task was marked done: the dev servers DevOS started in its copy end with it. */
export function stopDevOf(taskId: string) { for (const s of started.values()) if (s.task_id === taskId && s.status !== 'exited') stopDev(s.id); }
export const devLog = (id: string) => started.get(id)?.log ?? [];
/** DevOS's dev servers end with the companion (they'd otherwise run on unseen). */
export function stopAllDev() { for (const s of started.values()) if (s.status !== 'exited') try { process.kill(-s.pgid, 'SIGTERM'); } catch {} }

// ---- The preview ports ----

type Slot = { port: number; target: number | null; started: string | null; usedAt: number; server: Server | null };
const slots: Slot[] = PREVIEW_PORTS.map(port => ({ port, target: null, started: null, usedAt: 0, server: null }));
const sessions = new Map<string, number>();
const codes = new Map<string, { slot: number; until: number; to: string }>();

function freeSlot(port: number | null): Slot {
  const byStart = port != null ? slots.find(s => s.started && started.get(s.started)?.port === port) : undefined;
  if (byStart) return byStart;
  const same = port != null ? slots.find(s => s.target === port && !s.started) : undefined;
  if (same) return same;
  const free = slots.find(s => s.target == null && !s.started);
  if (free) return free;
  return [...slots].filter(s => !s.started).sort((a, b) => a.usedAt - b.usedAt)[0] ?? [...slots].sort((a, b) => a.usedAt - b.usedAt)[0];
}

/** Open a dev server on the phone: its preview port, and a one-time code for the browser (good for 2 minutes). */
export async function openPreview(port: number) {
  if (!(await devServers(2000)).some(x => x.port === port)) throw new Error('nothing is running on that port now');
  return openPath(port, '/');
}
/** The same, on one page of it (`to`). port null: a page of DevOS's own that needs no dev server, on any preview port. */
export function openPath(port: number | null, to: string): { slot: number; path: string } {
  const slot = port == null ? slots[0] : freeSlot(port);
  if (port != null) { if (!slot.started) slot.target = port; slot.usedAt = Date.now(); }
  const code = randomBytes(16).toString('base64url');
  codes.set(code, { slot: slot.port, until: Date.now() + CODE_MS, to });
  return { slot: slot.port, path: `/__devos/enter?c=${code}` };
}

/** DevOS's own pages on the preview ports (/__devos/…, tune.ts): asked only once the browser is logged in. */
type DevosPath = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
let devosPath: DevosPath | null = null;
export const onDevosPath = (f: DevosPath) => { devosPath = f; };

const targetOf = (slot: Slot) => slot.started ? started.get(slot.started)?.port ?? null : slot.target;
const cookieOf = (req: IncomingMessage) => (req.headers.cookie ?? '').split(/;\s*/).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
function authed(req: IncomingMessage) {
  const c = cookieOf(req); const until = c ? sessions.get(c) : undefined;
  return !!until && until > Date.now();
}

/** Where a request goes: /__port/<n>/… to the dev server on port n (only a dev server), anything else to this
 *  preview's own server. */
/** The backends a preview may reach: the localhost ports its own frontend calls (its .env), when they're dev servers. */
function reachable(slot: Slot): Set<number> {
  const t = targetOf(slot); const s = known.find(x => x.port === t);
  return new Set((s?.calls ?? []).map(c => c.port).filter(p => devPorts().has(p)));
}
async function route(slot: Slot, url: string): Promise<{ port: number; path: string; prefix: string } | null> {
  const m = url.match(/^\/__port\/(\d{2,5})(\/.*)?$/);
  if (m) {
    const p = Number(m[1]);
    if (!reachable(slot).has(p)) await devServers(3000);
    return reachable(slot).has(p) ? { port: p, path: m[2] ?? '/', prefix: `/__port/${p}` } : null;
  }
  const t = targetOf(slot);
  return t ? { port: t, path: url, prefix: '' } : null;
}

/** Headers as the dev server would get them on the Mac: from localhost, without DevOS's cookie. */
function upstreamHeaders(raw: string[], to: number, frontend: number | null): [string, string][] {
  const out: [string, string][] = [];
  for (let i = 0; i < raw.length; i += 2) {
    const k = raw[i], lk = k.toLowerCase(); let v = raw[i + 1];
    if (lk === 'host') v = `localhost:${to}`;
    else if (lk === 'origin') v = `http://localhost:${frontend ?? to}`;
    else if (lk === 'referer') v = v.replace(/^https?:\/\/[^/]+/, `http://localhost:${frontend ?? to}`);
    else if (lk === 'cookie') { v = v.split(/;\s*/).filter(c => !c.startsWith(`${COOKIE}=`)).join('; '); if (!v) continue; }
    out.push([k, v]);
  }
  return out;
}

function rewriteLocation(loc: string, slot: Slot): string {
  const m = loc.match(LOCAL_URL); if (!m) return loc;
  const p = Number(m[3] ?? 80), rest = m[4] ?? '/';
  if (p === targetOf(slot)) return rest;
  return reachable(slot).has(p) ? `/__port/${p}${rest}` : loc;
}

/** The frontend's scripts name its backend by an address this browser can't use: one written for the other device, or
 *  localhost. How to correct them for this request; null when there's nothing to correct. */
function pointHere(slot: Slot, req: IncomingMessage): ((script: string) => string) | null {
  const host = req.headers.host ?? ''; if (!/^[\w.-]+:\d+$|^\[[0-9a-f:]+\]:\d+$/i.test(host)) return null;
  const s = slot.started ? started.get(slot.started) : undefined;
  if (s) return s.origin === `http://${host}` ? null : js => js.replaceAll(`${s.origin}/__port/`, `http://${host}/__port/`);
  const ports = known.find(x => x.port === slot.target)?.calls.map(c => c.port) ?? [];   // running now or not: route() decides what's reachable
  if (!ports.length) return null;
  const at = new RegExp(`\\b(http|ws)://(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0):(${ports.join('|')})(?!\\d)`, 'g');
  return js => js.replace(at, `$1://${host}/__port/$2`);
}
/** Shown in the tuning page's frame, at the same address: an app that refuses every frame (or names who may) is let in. */
function framable(h: Record<string, string | string[]>) {
  if (/deny/i.test(String(h['x-frame-options'] ?? ''))) delete h['x-frame-options'];
  for (const k of ['content-security-policy', 'content-security-policy-report-only']) {
    if (h[k]) h[k] = [h[k]].flat().map(p => p.split(',').map(x => x.split(';').filter(d => !/^\s*frame-ancestors\b/i.test(d)).join(';')).join(','));
  }
}

const page = (title: string, body: string) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>`
  + `<body style="font-family:system-ui;margin:2em;line-height:1.5"><h2>${title}</h2><p>${body}</p></body>`;

function serve(slot: Slot) {
  const server = createServer(async (req, res) => {
    const url = req.url ?? '/';
    if (url.startsWith('/__devos/enter')) {
      const c = new URL(url, 'http://x').searchParams.get('c') ?? ''; const e = codes.get(c); codes.delete(c);
      if (!e || e.until < Date.now() || e.slot !== slot.port) {
        res.writeHead(403, { 'content-type': 'text/html' }); return res.end(page('Link expired', 'Open the preview again from the DevOS app.'));
      }
      const sid = randomBytes(24).toString('base64url'); sessions.set(sid, Date.now() + SESSION_MS);
      res.writeHead(302, { location: e.to, 'cache-control': 'no-store', 'set-cookie': `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}` });
      return res.end();
    }
    if (!authed(req)) { res.writeHead(401, { 'content-type': 'text/html' }); return res.end(page('DevOS: not logged in', 'Open this page again from the DevOS app.')); }   // the app reads this title, and opens it again by itself (web_page.dart)
    if (url.startsWith('/__devos/')) {
      if (req.method !== 'GET' && req.headers.origin !== `http://${req.headers.host}`) { res.writeHead(403); return res.end(); }   // another preview's page, on another port
      try { if (await devosPath?.(req, res, new URL(url, 'http://x'))) return; } catch (e) { console.log(`[preview] ${url}: ${(e as Error).message}`); }
      if (!res.headersSent) { res.writeHead(404, { 'content-type': 'text/html' }); res.end(page('Not found', 'Open it again from the DevOS app.')); }
      return;
    }
    const r = await route(slot, url);
    if (!r) { res.writeHead(502, { 'content-type': 'text/html' }); return res.end(page('Nothing running here', 'The dev server for this preview has stopped. Start it again from the DevOS app.')); }
    slot.usedAt = Date.now();
    const fix = r.prefix ? null : pointHere(slot, req);
    let sent = upstreamHeaders(req.rawHeaders, r.port, targetOf(slot));
    // Scripts that get corrected come whole and as text; "unchanged since" would keep one corrected differently.
    if (fix) sent = [...sent.filter(([k]) => !/^(accept-encoding|if-none-match|if-modified-since)$/i.test(k)), ['accept-encoding', 'identity']];
    const up = request({ host: 'localhost', port: r.port, method: req.method, path: r.path, headers: sent.flat() }, ur => {
      const h: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(ur.headers)) if (v != null) h[k] = v;
      if (typeof h.location === 'string') h.location = rewriteLocation(h.location, slot);
      if (Array.isArray(h['set-cookie'])) h['set-cookie'] = h['set-cookie'].map(c => {
        let x = c.replace(/;\s*Domain=[^;]*/i, '');
        if (r.prefix) x = /;\s*Path=/i.test(x) ? x.replace(/;\s*Path=([^;]*)/i, (_, p) => `; Path=${r.prefix}${p.startsWith('/') ? p : '/' + p}`) : `${x}; Path=${r.prefix}/`;
        return x;
      });
      framable(h);
      if (fix && ur.statusCode === 200 && /javascript/i.test(String(h['content-type'] ?? '')) && !h['content-encoding'] && req.method === 'GET') {
        const parts: Buffer[] = []; ur.on('data', b => parts.push(b));
        ur.on('error', () => res.destroy());
        ur.on('end', () => {
          const out = Buffer.from(fix(Buffer.concat(parts).toString('utf8')));
          for (const k of ['etag', 'last-modified', 'transfer-encoding']) delete h[k];
          h['content-length'] = String(out.length); res.writeHead(200, h); res.end(out);
        });
        return;
      }
      res.writeHead(ur.statusCode ?? 502, ur.statusMessage, h);
      ur.pipe(res);
    });
    up.on('error', e => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/html' }); res.end(page('The dev server didn\'t answer', e.message)); } else res.destroy(); });
    req.pipe(up);
  });
  server.requestTimeout = 0;   // live reload keeps requests open
  // WebSockets (live reload, the app's own sockets): the same check, then the bytes as they are.
  server.on('upgrade', async (req, sock, head) => {
    if (!authed(req)) { sock.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
    const r = await route(slot, req.url ?? '/');
    if (!r) { sock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); return; }
    const up = connect({ host: 'localhost', port: r.port, autoSelectFamily: true }, () => {
      const lines = upstreamHeaders(req.rawHeaders, r.port, targetOf(slot)).map(([k, v]) => `${k}: ${v}`);
      up.write(`${req.method} ${r.path} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (head.length) up.write(head);
      sock.pipe(up); up.pipe(sock);
    });
    const end = () => { sock.destroy(); up.destroy(); };
    up.on('error', end); sock.on('error', end); up.on('close', end); sock.on('close', end);
  });
  server.on('error', e => console.log(`[preview] port ${slot.port}: ${e.message}`));
  server.listen(slot.port, '127.0.0.1');
  slot.server = server;
}

export function startPreview() {
  for (const s of slots) serve(s);
  setInterval(() => {   // forget old codes and sessions; notice dev servers that came or went
    const now = Date.now();
    for (const [k, v] of codes) if (v.until < now) codes.delete(k);
    for (const [k, v] of sessions) if (v < now) sessions.delete(k);
  }, 60_000).unref();
}
export const previewSlots = () => slots.map(s => ({ port: s.port, target: targetOf(s), started: s.started }));
