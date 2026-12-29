// What waits for a tap on the phone (ADR 0002's durable queue): a build's permission requests and questions, and since
// 2026-12-23 a chat's too (ADR 0019). A push or deploy shows as a card with the whole command and its own button
// ("Deploy", "Push"…). Whoever asked waits as long as it takes and goes on from there, in the same session.
import { randomBytes } from 'node:crypto';
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { db, now, getApproval, getTask, type Approval } from './db.ts';
import { checkpoint } from './review.ts';
import { emit } from './events.ts';
import { remember, suggestedRules, outwardAction } from './memory.ts';

type Owner = { task_id: string } | { chat_id: string } | { note_id: string };   // note_id: before its batch starts (batch.ts)
type Waiting = { resolve: (r: PermissionResult) => void; before?: () => void };
const waiting = new Map<string, Waiting>();

/** As the phone gets it: with its project, and the page it belongs to when a chat asks. */
export function approvalView(a: Approval) {
  const c = a.chat_id ? db.prepare('select project, idea_id, activity_id, manager from chats where id = ?').get(a.chat_id) as { project: string | null; idea_id: string | null; activity_id: string | null; manager: number | null } | undefined : undefined;
  if (a.note_id) return { ...a, idea_id: a.note_id, activity_id: null, project: (db.prepare('select project from ideas where id = ?').get(a.note_id) as { project: string } | undefined)?.project ?? null };
  return { ...a, project: a.chat_id ? c?.project ?? null : getTask(a.task_id)?.project ?? null, idea_id: c?.idea_id ?? null, activity_id: c?.activity_id ?? null, manager: !!c?.manager };
}

/** Park a request until it's answered on the phone. `before`: run when it is, before the asker goes on. `action`: the
 *  button's word, when it isn't a push or deploy (the manager's Build and Merge, manager.ts). */
export function queueAsk(owner: Owner, tool: string, input: Record<string, unknown>, cwd: string | null | undefined,
  { signal, suggestions, reason, before, action }: { signal: AbortSignal; suggestions?: unknown; reason?: string | null; before?: () => void; action?: string }): { id: string; answered: Promise<PermissionResult> } {
  const aid = randomBytes(4).toString('hex'); const chat = 'chat_id' in owner ? owner.chat_id : null, note = 'note_id' in owner ? owner.note_id : null;
  db.prepare('insert into approvals (id, task_id, chat_id, tool, input, title, status, created_at, suggested, reason, action, note_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(aid, 'task_id' in owner ? owner.task_id : '', chat, tool, JSON.stringify(input), describe(tool, input, cwd), 'pending', now(),
      JSON.stringify(suggestedRules(suggestions)), reason ?? null, action ?? (tool === 'Bash' ? outwardAction(String(input.command ?? '')) : null), note);
  const answered = new Promise<PermissionResult>(resolve => {
    waiting.set(aid, { resolve, before });
    signal.addEventListener('abort', () => dropAsk(aid));
  });
  emit('task_id' in owner ? owner.task_id : null, 'approval', approvalView(getApproval(aid)!));
  return { id: aid, answered };
}

/** Nobody waits for this one any more: the run was stopped, or in a chat something else was said instead. */
export function dropAsk(aid: string, why = 'No longer waited for.') {
  const w = waiting.get(aid); if (!w) return;
  waiting.delete(aid); settle(aid, 'expired', null);
  w.resolve({ behavior: 'deny', message: why, interrupt: true });
}

export function answer(approvalId: string, decision: 'allow' | 'deny', message?: string, answers?: Record<string, string>): Approval {
  const a = getApproval(approvalId);
  if (!a) throw new Error('unknown approval');
  const w = waiting.get(approvalId);
  if (a.status !== 'pending' || !w) throw new Error(`approval is ${a.status === 'pending' ? 'no longer waited for' : a.status}`);
  if (a.tool === 'AskUserQuestion') {   // an answer, not a permission: nothing to remember
    const input = JSON.parse(a.input);
    const given = Object.fromEntries(Object.entries(answers ?? {}).filter(([, v]) => typeof v === 'string' && v.trim()).map(([q, v]) => [q, v.trim()]));
    if (decision === 'allow' && !Object.keys(given).length) throw new Error('no answer given');
    waiting.delete(approvalId);
    const t = decision === 'allow' && a.task_id ? getTask(a.task_id) : undefined;   // before the build goes on: a way back
    const point = t ? checkpoint(t) : null;
    if (point) db.prepare('update approvals set point = ? where id = ?').run(JSON.stringify(point), approvalId);
    const updated = settle(approvalId, decision === 'allow' ? 'answered' : 'denied', decision === 'allow' ? JSON.stringify(given) : (message ?? null));
    w.before?.();
    w.resolve(decision === 'allow' ? { behavior: 'allow', updatedInput: { ...input, answers: given } }
      : { behavior: 'deny', message: message || "The developer skipped this question. Make a reasonable choice, say which, and go on." });
    return updated;
  }
  waiting.delete(approvalId);
  const updated = settle(approvalId, decision === 'allow' ? 'allowed' : 'denied', message ?? null);
  // Remember the answer for the whole user (ADR 0008). Guard prompts are remembered too, but their rules are never proposed.
  // The manager's cards are DevOS's own, not a permission: each one is its own yes.
  if (!a.tool.startsWith('mcp__devos__')) remember({ project: approvalView(a).project ?? '', task_id: a.task_id || null, tool: a.tool, input: JSON.parse(a.input),
    suggested: JSON.parse(a.suggested ?? '[]'), answer: decision, source: 'phone' });
  w.before?.();
  w.resolve(decision === 'allow' ? { behavior: 'allow', updatedInput: JSON.parse(a.input) } : { behavior: 'deny', message: message || (a.action
    ? `The developer tapped "Not now": it did not run. Don't try it again or ask about it unless they bring it up; finish the rest and say it's still to do.`
    : 'The developer denied this from the phone.') });
  return updated;
}

function settle(approvalId: string, status: string, message: string | null): Approval {
  db.prepare('update approvals set status = ?, message = ?, answered_at = ? where id = ?').run(status, message, now(), approvalId);
  const a = getApproval(approvalId)!;
  emit(a.task_id || null, 'approval', approvalView(a));
  return a;
}

/** One line a person can approve on a phone screen. Paths inside the task's own copy are shown relative to it. */
export function describe(tool: string, input: any, cwd?: string | null): string {
  const s = (v: unknown) => { let t = String(v ?? '').replace(/\s+/g, ' '); if (cwd) t = t.split(`${cwd}/`).join(''); return t.slice(0, 200); };
  if (tool === 'Bash') return `Run: ${s(input.command)}`;
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) return `${tool}: ${s(input.file_path ?? input.notebook_path)}`;
  if (tool === 'Read') return `Read: ${s(input.file_path)}`;
  if (tool === 'WebFetch') return `Fetch: ${s(input.url)}`;
  if (tool === 'mcp__devos__start_build') return `Build: ${s(input.description ?? input.title)}`;
  if (tool === 'mcp__devos__merge_build') return `Merge: ${s(input.description ?? input.title)}`;
  if (tool === 'AskUserQuestion') return `Claude asks: ${s(input.questions?.[0]?.question)}`;
  return `${tool}: ${s(JSON.stringify(input))}`;
}
