// What a note whose build has ended needs from the developer (asked 2026-12-28: "it's on the needs-you page, it's already
// built, and I'm not seeing what it needs me for"). Worked out from the build's own last report and from git, without a
// model: the question it ended on (with its answer buttons), what it says is left to do or wasn't tried, and whether its
// changes can be merged. The phone shows it with the buttons that do it (next_step.dart).
import { execFile } from 'node:child_process';
import { db, getTask, type Task } from './db.ts';
import { subscribe } from './events.ts';
import { repoDir } from './folders.ts';
import type { Option } from './options.ts';

/** Can its branch be merged? 'nothing': it changed no files (an answer, or a decision not to build). */
export type MergeState = { merge: 'ready' | 'conflict' | 'nothing'; base: string; conflicts: string[] };
export type NextStep = { stage: 'review' | 'merged' | 'stopped'; at: string; did: string; todo: string; ask: string; options: Option[]; fixing?: boolean } & Partial<MergeState>;

/** Is its build working on a clash it was sent to fix ("Have Claude fix it", fixClash in next_step.dart)? Its cards stay,
 *  saying so, until the run ends (asked 2026-12-30). A 'continue' after a pause is the same job. */
export function fixingClash(t: { id: string; status: string }): boolean {
  if (!['running', 'waiting_approval', 'queued', 'paused_offline', 'paused'].includes(t.status)) return false;
  const e = db.prepare("select json_extract(data, '$.message') m from events where task_id = ? and kind = 'resumed' and json_extract(data, '$.message') != 'continue' order by id desc limit 1").get(t.id) as { m: string } | undefined;
  return !!e?.m.startsWith('Your branch no longer merges cleanly into ');
}

// ---- What the report says is left ----

const LEFT = /^(what('s| is) )?left( to do| for you)?\b|^for you$|\bwhat (you|i) need (to do|from you)|^(before|after|when|once) you (merge|rely)|^to (make it live|turn it on|start using it|see it|try it|finish)|^merge (it|this)\b|^(next steps?|to do|your turn)\b/i;
const UNTRIED = /\b(have|has|had|is|was|were|could|can|did)(n't| not)\b.*\b(tried|tested|try|test|seen|run against|judge|live yet|installed|been run)\b/i;
const MERGING = /^\W*(\d+\.\s*)?(review and )?merge\b[^.;,]*[.;,]?\s*$/i;
const LIST = /^\s*([-*]|\d+\.)\s+/;
const heading = (l: string) => (l.match(/^#{1,4}\s+(.+?):?\s*$/) ?? l.match(/^\*\*([^*]+?):?\*\*:?(?:\s*\([^)]*\):?)?\s*$/))?.[1] ?? null;
const sentences = (p: string) => p.split(/(?<=[.!?])\s+(?=[A-Z*`"“])/);
const cut = (s: string, n: number) => { if (s.length <= n) return s; const c = s.slice(0, n), at = c.lastIndexOf('\n') > n / 2 ? c.lastIndexOf('\n') : c.lastIndexOf(' '); return `${c.slice(0, at).trimEnd()}…`; };

/** The parts of a build's last report the developer has to act on. `did`: its first words, what was built. */
export function readReport(report: string): { did: string; todo: string; ask: string } {
  const text = report.replace(/\r/g, '').replace(/[’‘]/g, "'").trim();
  const lines = text.split('\n'), todo: string[] = [];
  const paras = text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const last = paras.at(-1) ?? '';
  let ask = '';
  if (!last.split('\n').some(l => LIST.test(l)) && /\?\s*$/.test(last)) {
    const s = sentences(last); let n = s.length - 1;
    while (n > 0 && last.length <= 400) n--;   // short: all of it, it says what the question is about
    ask = s.slice(n).join(' ');
    if (/^(anything|is there anything) else\b/i.test(ask)) ask = '';
  }
  for (let i = 0; i < lines.length; i++) {
    const h = heading(lines[i]);
    if (h !== null) {
      if (!LEFT.test(h)) continue;
      // Its first block: a list (which may have blank lines between items) or a paragraph.
      let j = i + 1; while (j < lines.length && !lines[j].trim()) j++;
      const list = LIST.test(lines[j] ?? '');
      for (; j < lines.length && heading(lines[j]) === null; j++) {
        if (lines[j].trim()) { todo.push(lines[j].trimEnd()); continue; }
        let k = j; while (k < lines.length && !lines[k].trim()) k++;
        if (!list || !LIST.test(lines[k] ?? '')) break;
      }
      i = j - 1; continue;
    }
    const lead = lines[i].match(/^\s*(?:(?:[-*]|\d+\.)\s+)?\*\*([^*]+?):?\*\*:?\s+(\S.*)$/);
    if (lead && LEFT.test(lead[1])) { todo.push(`- ${lead[2]}`); continue; }
    if (LIST.test(lines[i])) continue;
    for (const s of sentences(lines[i].trim())) if (!ask.includes(s) && (/^(after|before|when|once) you merge\b/i.test(s) || UNTRIED.test(s))) todo.push(`- ${s}`);
  }
  const seen = new Set<string>();
  // "Merge this" alone is the button under it.
  const kept = todo.filter(l => !MERGING.test(l)).map(l => {
    const body = l.trim().replace(LIST, ''); return `- ${body[0].toUpperCase()}${body.slice(1)}`;
  }).filter(l => !seen.has(l) && !!seen.add(l));
  const did = sentences((paras.find(p => heading(p) === null) ?? '').replace(/\n/g, ' ')).slice(0, 2).filter(s => !seen.has(`- ${s}`) && s !== ask);
  return { did: cut(did.join(' '), 240), todo: cut(kept.join('\n'), 700), ask: cut(ask, 400) };
}

/** The answers offered with the question the build ended on; none once it went on. */
function offered(taskId: string): Option[] {
  const e = db.prepare("select kind, data from events where task_id = ? and kind in ('options', 'resumed') order by id desc limit 1").get(taskId) as { kind: string; data: string } | undefined;
  return e?.kind === 'options' ? JSON.parse(e.data).options : [];
}

const merges = new Map<string, MergeState>();   // by task, as last looked at in git (lookAtMerges)

/** What a note needs now that its build has ended; null while it runs, and for notes without a build. */
export function nextStep(i: { status: string; task_id: string | null }): NextStep | null {
  if (!i.task_id || !['building', 'built'].includes(i.status)) return null;
  const t = getTask(i.task_id); if (!t) return null;
  const { did, todo, ask } = readReport(String(t.result ?? ''));
  if (['failed', 'interrupted'].includes(t.status)) return { stage: 'stopped', at: t.updated_at, did, todo: '', ask: '', options: [] };
  // Merged, or built in the developer's own folder: nothing to merge any more.
  if (t.status === 'merged' || (t.status === 'done' && !t.worktree)) {
    const open = t.status === 'done';   // merging it answered what it asked at its end
    return { stage: 'merged', at: t.updated_at, did, todo, ask: open ? ask : '', options: open && ask ? offered(t.id) : [] };
  }
  if (fixingClash(t)) return { stage: 'review', at: t.updated_at, did: '', todo: '', ask: '', options: [], merge: 'conflict', base: t.base_branch ?? 'main', conflicts: [], fixing: true };
  if (t.status !== 'done') return null;
  return { stage: 'review', at: t.updated_at, did, todo, ask, options: ask ? offered(t.id) : [], ...merges.get(t.id) };
}

// ---- Git, in the background: a note's row is read far too often to ask git each time ----

const git = (cwd: string, args: string[]) => new Promise<{ code: number; out: string }>(done =>
  execFile('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 20_000, maxBuffer: 16 << 20 }, (e, out) => done({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: String(out) })));

/** Read-only. Null: git couldn't say (the project's folder or the branch is gone). */
export async function mergeState(t: Task): Promise<MergeState | null> {
  const repo = repoDir(t.project); if (!repo || !t.branch) return null;
  const base = t.base_branch ?? (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim();
  const ahead = await git(repo, ['rev-list', '--count', `${base}..${t.branch}`]); if (ahead.code) return null;
  if (Number(ahead.out) === 0) {
    // Its changes may not be committed yet (snapshot, right after it ends): then this isn't known.
    if (t.worktree && (await git(t.worktree, ['status', '--porcelain'])).out.trim()) return null;
    return { merge: 'nothing', base, conflicts: [] };
  }
  const m = await git(repo, ['merge-tree', '--write-tree', '--name-only', base, t.branch]);
  if (m.code === 0) return { merge: 'ready', base, conflicts: [] };
  return m.code === 1 ? { merge: 'conflict', base, conflicts: m.out.split('\n\n')[0].split('\n').slice(1).filter(Boolean) } : null;
}

let looking: Promise<string[]> | null = null, again = false;
/** Look at every finished build that isn't merged, one at a time. Returns the tasks whose answer changed. */
export function lookAtMerges(changed: (taskId: string) => void): Promise<string[]> {
  if (looking) { again = true; return looking; }
  return looking = (async () => {
    const out: string[] = [];
    do {
      again = false;
      const rows = db.prepare("select * from tasks where status = 'done' and worktree is not null and id in (select task_id from ideas where status = 'building')").all() as Task[];
      for (const t of rows) {
        const s = await mergeState(t).catch(() => null);
        if (JSON.stringify(s ?? undefined) === JSON.stringify(merges.get(t.id))) continue;
        s ? merges.set(t.id, s) : merges.delete(t.id);
        out.push(t.id); changed(t.id);
      }
    } while (again);
    return out;
  })().finally(() => { looking = null; });
}

/** Keep the phone's notes in step: when a build starts, ends or is merged (another may now clash with it), and every few
 *  minutes, for what was committed or merged at the Mac. */
export function startNextSteps(changed: (taskId: string) => void) {
  const look = () => void lookAtMerges(changed).catch(e => console.error(`[next step] ${(e as Error).message}`));
  const was = new Map<string, string>();
  let soon: NodeJS.Timeout | undefined;
  subscribe(e => {
    const t = e.data as Task | null;
    if (e.kind !== 'task' || !t?.id || was.get(t.id) === t.status) return;
    if (t.status !== 'done') merges.delete(t.id);   // working again: what git said before no longer holds when it ends
    was.set(t.id, t.status); changed(t.id);
    if (!['done', 'merged', 'discarded'].includes(t.status)) return;
    clearTimeout(soon); soon = setTimeout(look, 3_000); soon.unref();   // after its last changes are committed
  });
  setTimeout(look, 5_000).unref();
  setInterval(look, 10 * 60_000).unref();
}
