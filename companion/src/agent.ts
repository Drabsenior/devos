// Runs agent tasks: one git worktree and branch per task (ADR 0005), one Agent SDK session driving the installed
// `claude` (ADRs 0001, 0003), and every permission request parked in the approval queue until the phone answers (ADR 0002).
import { query, type PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { CLAUDE_BIN, MODEL, PROJECTS_DIR, WORKTREES_DIR, agentEnv } from './config.ts';
import { db, now, getTask, getApproval, updateTask, type Task, type Approval } from './db.ts';
import { emit } from './events.ts';
import { currentBranch, snapshot } from './review.ts';

const id = () => randomBytes(4).toString('hex');
const waiting = new Map<string, (r: PermissionResult) => void>();

/** Projects are the git repos directly inside the projects folder. */
export function listProjects(): string[] {
  return readdirSync(PROJECTS_DIR).filter(n => !n.startsWith('.') && statSync(`${PROJECTS_DIR}/${n}`).isDirectory() && existsSync(`${PROJECTS_DIR}/${n}/.git`)).sort();
}

export function startTask(project: string, prompt: string): Task {
  if (!listProjects().includes(project)) throw new Error(`unknown project: ${project}`);
  if (!prompt.trim()) throw new Error('empty prompt');
  const tid = id(); const branch = `devos/${tid}`; const worktree = `${WORKTREES_DIR}/${project}-${tid}`;
  const base = currentBranch(`${PROJECTS_DIR}/${project}`);
  mkdirSync(WORKTREES_DIR, { recursive: true });
  execFileSync('git', ['-C', `${PROJECTS_DIR}/${project}`, 'worktree', 'add', '-q', '-b', branch, worktree, base.commit], { stdio: 'pipe' });
  const t = now();
  db.prepare('insert into tasks (id, project, prompt, status, branch, worktree, base_branch, base_commit, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(tid, project, prompt, 'running', branch, worktree, base.branch, base.commit, t, t);
  const task = getTask(tid)!;
  emit(tid, 'task', task);
  void run(task);
  return task;
}

async function run(task: Task) {
  try {
    const q = query({ prompt: task.prompt, options: {
      cwd: task.worktree!, pathToClaudeCodeExecutable: CLAUDE_BIN, model: MODEL, env: agentEnv(),
      settingSources: [], permissionMode: 'default',
      canUseTool: (tool, input, { signal }) => askPhone(task.id, tool, input, signal) } });
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') updateTask(task.id, { session_id: m.session_id });
      if (m.type === 'assistant') for (const b of m.message.content as any[]) {
        if (b.type === 'text' && b.text.trim()) emit(task.id, 'text', { text: b.text });
        if (b.type === 'tool_use') emit(task.id, 'tool', { tool: b.name, title: describe(b.name, b.input) });
      }
      if (m.type === 'user' && Array.isArray(m.message.content)) for (const b of m.message.content as any[]) {
        if (b.type === 'tool_result') emit(task.id, 'tool_result', { is_error: !!b.is_error, preview: preview(b.content) });
      }
      if (m.type === 'result') {
        const r = m as any; const ok = r.subtype === 'success' && !r.is_error;
        emit(task.id, 'result', { ok, text: r.result ?? '', turns: r.num_turns, cost_usd_estimate: r.total_cost_usd });
        emit(task.id, 'task', updateTask(task.id, { status: ok ? 'done' : 'failed', result: r.result ?? r.subtype, cost_usd: r.total_cost_usd ?? null }));
      }
    }
  } catch (e) {
    emit(task.id, 'error', { message: (e as Error).message.slice(0, 500) });
    emit(task.id, 'task', updateTask(task.id, { status: 'failed', result: (e as Error).message.slice(0, 500) }));
  }
  try { if (snapshot(getTask(task.id)!)) emit(task.id, 'snapshot', { branch: task.branch }); }
  catch (e) { emit(task.id, 'error', { message: `couldn't commit the task's changes: ${(e as Error).message.slice(0, 300)}` }); }
}

/** Park the request in the approval queue and wait, as long as it takes, for the phone (spike 02: waits of 10+ min work). */
function askPhone(taskId: string, tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<PermissionResult> {
  if (tool === 'AskUserQuestion') return Promise.resolve({ behavior: 'deny', message: "Questions can't be answered from the phone yet. Make a reasonable choice and say which." });
  const aid = id(); const t = now();
  db.prepare('insert into approvals (id, task_id, tool, input, title, status, created_at) values (?, ?, ?, ?, ?, ?, ?)')
    .run(aid, taskId, tool, JSON.stringify(input), describe(tool, input), 'pending', t);
  emit(taskId, 'approval', getApproval(aid));
  emit(taskId, 'task', updateTask(taskId, { status: 'waiting_approval' }));
  return new Promise(resolve => {
    waiting.set(aid, resolve);
    signal.addEventListener('abort', () => { if (waiting.delete(aid)) settle(aid, 'expired', null); });
  });
}

export function answer(approvalId: string, decision: 'allow' | 'deny', message?: string): Approval {
  const a = getApproval(approvalId);
  if (!a) throw new Error('unknown approval');
  const resolve = waiting.get(approvalId);
  if (a.status !== 'pending' || !resolve) throw new Error(`approval is ${a.status === 'pending' ? 'no longer waited for' : a.status}`);
  waiting.delete(approvalId);
  const updated = settle(approvalId, decision === 'allow' ? 'allowed' : 'denied', message ?? null);
  emit(a.task_id, 'task', updateTask(a.task_id, { status: 'running' }));
  resolve(decision === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: message || 'The developer denied this from the phone.' });
  return updated;
}

function settle(approvalId: string, status: string, message: string | null): Approval {
  db.prepare('update approvals set status = ?, message = ?, answered_at = ? where id = ?').run(status, message, now(), approvalId);
  const a = getApproval(approvalId)!;
  emit(a.task_id, 'approval', a);
  return a;
}

/** One line a person can approve on a phone screen. */
function describe(tool: string, input: any): string {
  const s = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').slice(0, 200);
  if (tool === 'Bash') return `Run: ${s(input.command)}`;
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) return `${tool}: ${s(input.file_path ?? input.notebook_path)}`;
  if (tool === 'Read') return `Read: ${s(input.file_path)}`;
  if (tool === 'WebFetch') return `Fetch: ${s(input.url)}`;
  return `${tool}: ${s(JSON.stringify(input))}`;
}

function preview(content: unknown): string {
  const text = Array.isArray(content) ? content.map((c: any) => c.text ?? '').join('') : String(content ?? '');
  return text.slice(0, 400);
}
