// The "before you leave" check (ADR 0006 decision 8, ADR 0007 decision 4, ADR 0008): the Mac's state, and for each
// queued task the rules it may use without asking. The user approves once; the tasks start with those rules.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { PROJECTS_DIR, WORKTREES_DIR } from './config.ts';
import { repoDir } from './folders.ts';
import { db, type Task } from './db.ts';
import { status as macStatus, setAway } from './power.ts';
import { canReachApi } from './net.ts';
import { proposeRules, remember, danger, type Proposed, type Refused } from './memory.ts';
import { startQueued } from './agent.ts';

export type Check = { id: string; level: 'ok' | 'warn' | 'fail'; title: string; detail?: string };
const plannedWorktree = (t: Task) => t.worktree ?? `${WORKTREES_DIR}/${t.project}-${t.id}`;
const queued = () => db.prepare("select * from tasks where status = 'queued' and run_request is null order by created_at").all() as Task[];

export async function leaveCheck(): Promise<{ checks: Check[]; tasks: { task: Task; allow: Proposed[]; denied_before: Refused[] }[] }> {
  const tasks = queued();
  const m = macStatus(); const checks: Check[] = [];
  checks.push(m.power === 'ac' ? { id: 'power', level: 'ok', title: 'On power' }
    : { id: 'power', level: 'warn', title: `On battery${m.battery !== null ? ` (${m.battery}%)` : ''}`, detail: 'Plug in the charger if you can. On battery, Away mode keeps working only while the lid stays open, and ends at 20%.' });
  checks.push(m.missing_tools.length ? { id: 'tools', level: 'fail', title: `Missing on the Mac: ${m.missing_tools.join(', ')}`, detail: 'Agents can\'t run until this is fixed at the Mac.' }
    : { id: 'tools', level: 'ok', title: 'Claude Code and git found' });
  checks.push(await canReachApi() ? { id: 'online', level: 'ok', title: 'Internet: Claude is reachable' }
    : { id: 'online', level: 'warn', title: 'No internet on the Mac', detail: 'Tasks will wait, then start by themselves when it\'s back.' });
  const protectedDir = ['Documents', 'Desktop', 'Downloads', 'Library/Mobile Documents'].map(d => `${homedir()}/${d}`).find(d => PROJECTS_DIR.startsWith(d));
  if (protectedDir) checks.push({ id: 'folders', level: 'fail', title: 'Projects are in a protected folder', detail: `${PROJECTS_DIR}: macOS blocks background access there. Move them.` });
  const needsDocker = tasks.some(t => ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml', 'Dockerfile'].some(f => existsSync(`${repoDir(t.project)}/${f}`)));
  if (needsDocker) {
    let up = false; try { execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 }); up = true; } catch {}
    checks.push(up ? { id: 'docker', level: 'ok', title: 'Docker is running' }
      : { id: 'docker', level: 'warn', title: 'Docker isn\'t running', detail: 'Open Docker Desktop at the Mac now: after a restart it asks for your password once.' });
  }
  if (autoUpdatesOn()) checks.push({ id: 'updates', level: 'warn', title: 'Automatic macOS updates are on',
    detail: 'If an update installs while you\'re away, the Mac restarts and DevOS stays offline until you log in.' });
  checks.push({ id: 'restart', level: 'ok', title: 'Can\'t be done from here', detail: 'A restart (your login password), admin passwords and macOS privacy pop-ups always need you at the Mac.' });
  return { checks, tasks: tasks.map(t => ({ task: t, ...proposeRules(plannedWorktree(t)) })) };
}

/** Start the approved tasks with their rules; optionally turn on Away mode. Only rules that were proposed are accepted. */
export async function approveLeave(body: { tasks?: { id: string; rules?: string[] }[]; away?: boolean }) {
  const started: Task[] = [];
  if (body.away) setAway(true, 'before you leave');
  for (const { id, rules = [] } of body.tasks ?? []) {
    const t = db.prepare("select * from tasks where id = ? and status = 'queued' and run_request is null").get(id) as Task | undefined;
    if (!t) throw new Error(`task ${id} is not queued`);
    const proposed = new Set(proposeRules(plannedWorktree(t)).allow.map(p => p.rule));
    const ok = rules.filter(r => proposed.has(r) && !danger(r));
    for (const r of ok) remember({ project: t.project, task_id: t.id, tool: r.match(/^\w+/)![0], input: { rule: r }, suggested: [r], answer: 'allow', source: 'before_you_leave' });
    started.push(startQueued(t.id, ok));
  }
  return { started };
}

function autoUpdatesOn(): boolean {
  try { return execFileSync('defaults', ['read', '/Library/Preferences/com.apple.SoftwareUpdate', 'AutomaticallyInstallMacOSUpdates'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === '1'; }
  catch { return false; }
}
