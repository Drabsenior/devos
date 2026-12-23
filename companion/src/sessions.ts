// Unfinished work (asked 2026-12-16): the developer's own Claude Code sessions on this Mac, read from Claude Code's
// transcripts (read-only), each summed up by Haiku as "where it stands and what's next", with the folder's git state
// (uncommitted, not pushed). Shown on Home and reminded once a day, until done, dismissed or kept as a note.
// Only sessions the developer typed in (not DevOS's own SDK sessions), from the last week, once they've been quiet
// for a while; a session is summed up again only when it grew. Folders macOS guards (Desktop, Documents, Downloads)
// are never read: their git state is left out (the transcripts themselves live in ~/.claude).
import { query } from '@anthropic-ai/claude-agent-sdk';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, stat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { CLAUDE_BIN, PROJECTS_DIR, agentEnv } from './config.ts';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { notify } from './push.ts';
import { PROTECTED } from './folders.ts';
import { GENERAL, createIdea, projectName, outOfQuiet } from './ideas.ts';

const ROOT = process.env.DEVOS_CLAUDE_PROJECTS ?? `${homedir()}/.claude/projects`;
const HOME = homedir();
const WEEK = 7 * 86_400_000;
const QUIET_MS = Number(process.env.DEVOS_WORK_QUIET_MS ?? 20 * 60_000);   // a session still being typed in isn't summed up yet
const PER_SCAN = 12;                                                      // Haiku calls per scan, at most
const DIGEST_HOUR = Number(process.env.DEVOS_WORK_DIGEST_HOUR ?? 9);     // local hour of the daily reminder

// One row per session read; one row per piece of unfinished work in it (a session can hold several).
db.exec('drop table if exists work');   // the first version (one item per session), 2026-12-16 only
db.exec(`create table if not exists work_sessions (session_id text primary key, size integer not null, summarized_at text not null,
  skipped text, cost_usd real)`);
db.exec(`create table if not exists work_items (id text primary key, session_id text not null, n integer not null, project text not null,
  cwd text not null, title text not null, state text not null, where_now text not null, next_step text not null, last_at text not null,
  status text not null default 'open', snooze_until text, note_id text)`);
db.exec('create table if not exists work_digest (day text primary key, at text not null, items integer not null)');

export type Git = { root: string | null; branch: string | null; changed: number; ahead: number; behind: number; upstream: boolean; last_commit: string | null };
type Item = { id: string; session_id: string; n: number; project: string; cwd: string; title: string; state: string; where_now: string; next_step: string;
  last_at: string; status: string; snooze_until: string | null; note_id: string | null };

const short = (p: string) => (p.startsWith(HOME) ? `~${p.slice(HOME.length)}` : p);
export const guarded = (p: string) => { const top = p.startsWith(HOME + sep) ? p.slice(HOME.length + 1).split(sep)[0] : ''; return PROTECTED.test(top); };
/** DevOS's own folders: its sandbox and task copies are DevOS's work, not the developer's sessions. */
const ours = (dir: string) => /devos-worktrees|devos-spike-sandbox/.test(dir);

/** One git command in a folder, read-only (no locks taken), never waiting more than 5 s: what it printed, or null. */
export const gitOut = (cwd: string, args: string[]) => new Promise<string | null>(res => execFile('git', ['-C', cwd, ...args],
  { timeout: 5000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 2_000_000 }, (e, out) => res(e ? null : out)));

/** `git status --porcelain=v1 --branch`, read. A branch name can have dots (release/1.2). */
export function parseStatus(st: string) {
  const [head, ...files] = st.split('\n');
  const m = head.match(/^## (?:No commits yet on )?(\S+?)(?:\.\.\.(\S+))?(?: \(no branch\))?(?: \[(.*)\])?$/), ab = m?.[3] ?? '';
  return { branch: m?.[1] ?? null, upstream: !!m?.[2], ahead: Number(ab.match(/ahead (\d+)/)?.[1] ?? 0), behind: Number(ab.match(/behind (\d+)/)?.[1] ?? 0),
    files: files.filter(Boolean) };
}

/** The folder's git state. Null when it isn't a repo, is gone, or macOS guards it. */
export async function gitState(cwd: string): Promise<Git | null> {
  if (guarded(cwd) || !existsSync(cwd)) return null;   // guarded first: even checking it would ask macOS
  const st = await gitOut(cwd, ['status', '--porcelain=v1', '--branch']); if (st === null) return null;
  const { files, ...s } = parseStatus(st);
  const log = await gitOut(cwd, ['log', '-1', '--format=%cr: %s']);
  const root = (await gitOut(cwd, ['rev-parse', '--show-toplevel']))?.trim() || null;
  return { root, ...s, changed: files.length, last_commit: log?.trim().slice(0, 140) || null };
}

const gitWords = (g: Git | null) => !g ? 'not a git repository (or not readable)' : [
  `branch ${g.branch ?? '?'}`, g.changed ? `${g.changed} uncommitted file(s)` : 'nothing uncommitted',
  !g.upstream ? 'no upstream (never pushed?)' : g.ahead ? `${g.ahead} commit(s) not pushed` : 'pushed', g.last_commit ? `last commit ${g.last_commit}` : ''].filter(Boolean).join('; ');

/** What the developer typed (not tool results, commands or system text), and what Claude answered, from a transcript. */
export function readTranscript(text: string) {
  const prompts: { at: string; text: string }[] = []; const answers: string[] = [];
  let title: string | null = null, cwd: string | null = null, branch: string | null = null, sdk = false, lastAt = '';
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let j: any; try { j = JSON.parse(line); } catch { continue; }
    if (j.type === 'ai-title' && j.aiTitle) title = String(j.aiTitle);
    if (j.type === 'custom-title' && j.customTitle) title = String(j.customTitle);
    if (j.type !== 'user' && j.type !== 'assistant') continue;
    if (j.isSidechain) continue;
    if (j.cwd) cwd = j.cwd; if (j.gitBranch) branch = j.gitBranch; if (j.timestamp) lastAt = j.timestamp;
    if (typeof j.entrypoint === 'string' && /^sdk/.test(j.entrypoint)) sdk = true;
    const c = j.message?.content;
    if (j.type === 'user') {
      if (j.isMeta) continue;
      const t = (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n') : '')
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
      if (!t || /^<(command-|local-command|bash-|task-notification)/.test(t) || /^\[Request interrupted/.test(t)) continue;
      prompts.push({ at: j.timestamp ?? '', text: t });
    } else if (Array.isArray(c)) {
      const t = c.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n').trim();
      if (t) answers.push(t);
    }
  }
  return { prompts, answers, title, cwd, branch, sdk, lastAt };
}

const SYSTEM = `You read one of a developer's Claude Code sessions and say where their work stands, so they can pick it up
days later without rereading it. Be concrete and brief, in plain words. Judge from what was actually done and said, and
from the folder's git state: say plainly when something was built but isn't committed, pushed or deployed. Never invent.
A session can hold several separate pieces of work (a question about one feature, then a fix in another place): list
each one that is still unfinished on its own, the most important first, at most 2. Only work the developer would want a
reminder about: skip small checks, questions that got their answer, and things finished in the session. Judge the work, not the tool: a
session that ended on a login error, a usage limit or a /fork hint is not "blocked" by that. Uncommitted or unpushed
changes are not a piece of work on their own: say so in the item they belong to. Leave out anything that isn't the
developer's work (a personal errand, a phone problem).`;
const schema = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', maxItems: 2,
  description: 'Unfinished pieces of work; empty when nothing is worth coming back to (trivia, finished one-offs, throwaway tests)',
  items: { type: 'object', additionalProperties: false, required: ['title', 'state', 'where', 'next'], properties: {
    title: { type: 'string', description: 'What the work is, at most 8 words, no project name' },
    state: { type: 'string', enum: ['question', 'planned', 'in_progress', 'built', 'blocked'],
      description: 'question: only asked or explored; planned: decided, not started; in_progress: partly built; built: works but not committed, pushed or deployed; blocked: waiting on something outside the work (a person, an account, a decision)' },
    where: { type: 'string', description: 'At most 2 short sentences: what was done and what is left' },
    next: { type: 'string', description: 'One concrete next step, imperative, at most 15 words' } } } } } };

function digest(t: ReturnType<typeof readTranscript>, cwd: string, git: Git | null, lastAt: string) {
  const ps = t.prompts.length > 15 ? [t.prompts[0], ...t.prompts.slice(-14)] : t.prompts;
  return [`Session title: ${t.title ?? '(none)'}`, `Folder: ${short(cwd)} · last active ${lastAt}`, `Git now: ${gitWords(git)}`, '',
    'What the developer typed (oldest first):', ...ps.map(p => `- ${p.text.replace(/\s+/g, ' ').slice(0, 400)}`), '',
    "Claude's last answers (oldest first):", ...t.answers.slice(-3).map(a => `---\n${a.slice(0, 1500)}`)].join('\n').slice(0, 14_000);
}

async function summarize(text: string): Promise<{ out: any; cost: number }> {
  let res: any = null;
  for await (const m of query({ prompt: text, options: { cwd: PROJECTS_DIR, pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'haiku',
    systemPrompt: SYSTEM, tools: [], settingSources: [], persistSession: false, maxTurns: 2, env: agentEnv(),
    outputFormat: { type: 'json_schema', schema } } as any })) if (m.type === 'result') res = m;
  if (!res?.structured_output) throw new Error(String(res?.result ?? 'no summary').slice(0, 200));
  return { out: res.structured_output, cost: res.total_cost_usd ?? 0 };
}

/** The DevOS project a folder belongs to: the one linked to it, else one named like the folder; home → general. */
export function projectFor(cwd: string): string {
  if (cwd === HOME || cwd === '/') return GENERAL;
  const linked = db.prepare('select name from projects where folder = ?').get(cwd) as { name: string } | undefined;
  return linked?.name ?? (projectName(basename(cwd)) || GENERAL);
}

/** Two titles about the same work: most of their meaningful words shared. */
export function similar(a: string, b: string) {
  const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 3));
  const x = words(a), y = words(b); if (!x.size || !y.size) return false;
  let both = 0; for (const w of x) if (y.has(w)) both++;
  return both / Math.min(x.size, y.size) >= 0.6;
}

let scanning: Promise<number> | null = null;
/** Find sessions that are new or grew, and sum them up (at most PER_SCAN). Returns how many were summed up. */
export function scan(nowMs = Date.now()): Promise<number> {
  return scanning ??= (async () => {
    let done = 0;
    try {
      if (!existsSync(ROOT)) return 0;
      const files: { path: string; id: string; size: number; mtime: number }[] = [];
      for (const d of await readdir(ROOT, { withFileTypes: true })) {
        if (!d.isDirectory() || ours(d.name)) continue;
        for (const f of await readdir(join(ROOT, d.name)).catch(() => [] as string[])) {
          if (!f.endsWith('.jsonl')) continue;
          const p = join(ROOT, d.name, f); const s = await stat(p).catch(() => null);
          if (s && nowMs - s.mtimeMs < WEEK && nowMs - s.mtimeMs > QUIET_MS) files.push({ path: p, id: f.slice(0, -6), size: s.size, mtime: s.mtimeMs });
        }
      }
      files.sort((a, b) => b.mtime - a.mtime);
      const known = new Map((db.prepare('select session_id, size from work_sessions').all() as { session_id: string; size: number }[]).map(r => [r.session_id, r.size]));
      for (const f of files) {
        if (done >= PER_SCAN) break;
        if (known.get(f.id) === f.size) continue;
        const t = readTranscript(await readFile(f.path, 'utf8'));
        const seen = (skipped: string | null, cost = 0) => db.prepare(`insert into work_sessions (session_id, size, summarized_at, skipped, cost_usd) values (?, ?, ?, ?, ?)
          on conflict(session_id) do update set size = excluded.size, summarized_at = excluded.summarized_at, skipped = excluded.skipped,
          cost_usd = coalesce(work_sessions.cost_usd, 0) + excluded.cost_usd`).run(f.id, f.size, now(), skipped, cost);
        if (t.sdk || !t.cwd || ours(t.cwd)) { seen('not a session the developer typed in'); continue; }
        if (!t.prompts.length) { seen('nothing typed'); continue; }
        const lastAt = t.lastAt || new Date(f.mtime).toISOString();
        const git = await gitState(t.cwd);
        try {
          const { out, cost } = await summarize(digest(t, t.cwd, git, lastAt)); done++;
          seen(null, cost);
          // The session's open items are replaced by the new reading. What the developer already answered stays: an item
          // they dismissed stays dismissed if it comes up again (same title); done or kept-as-note ones come back as new.
          const before = db.prepare('select * from work_items where session_id = ?').all(f.id) as Item[];
          const dismissed = new Set(before.filter(i => i.status === 'dismissed').map(i => i.title.toLowerCase()));
          db.prepare("delete from work_items where session_id = ? and status = 'open'").run(f.id);
          const cwd = t.cwd, project = projectFor(git?.root ?? t.cwd); let n = Math.max(-1, ...before.map(i => i.n));
          for (const it of ((out.items ?? []) as any[]).slice(0, 2)) {
            const title = String(it.title).slice(0, 80);
            // The same work picked up again in a newer session: the newer reading replaces the older one.
            for (const o of db.prepare("select id, title, last_at from work_items where status = 'open' and project = ? and session_id != ?").all(project, f.id) as Item[])
              if (o.last_at <= lastAt && similar(o.title, title)) db.prepare("update work_items set status = 'superseded' where id = ?").run(o.id);
            db.prepare(`insert into work_items (id, session_id, n, project, cwd, title, state, where_now, next_step, last_at, status) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
              .run(`${f.id}.${++n}`, f.id, n, project, cwd, title, String(it.state), String(it.where).slice(0, 600), String(it.next).slice(0, 200), lastAt,
                dismissed.has(title.toLowerCase()) ? 'dismissed' : 'open');
          }
        } catch (e) { console.error(`[work] couldn't sum up ${f.id}: ${(e as Error).message}`); }
      }
      if (done) emit(null, 'work', { summed_up: done });
    } finally { scanning = null; }
    return done;
  })();
}

const OPEN = `status = 'open' and (snooze_until is null or snooze_until <= ?)`;

/** Open unfinished work, newest first, with the folder's git state read now. */
export async function listWork() {
  const rows = db.prepare(`select * from work_items where ${OPEN} order by last_at desc, n limit 60`).all(now()) as Item[];
  const gits = new Map<string, Git | null>();
  for (const cwd of new Set(rows.map(r => r.cwd))) gits.set(cwd, await gitState(cwd));
  return rows.map(r => ({ id: r.id, project: r.project, folder: short(r.cwd), title: r.title, state: r.state, where: r.where_now,
    next: r.next_step, last_at: r.last_at, git: gits.get(r.cwd) ?? null, resume: `cd ${short(r.cwd)} && claude --resume ${r.session_id}` }));
}

/** done / dismiss / snooze (a day) / note (keep it as a DevOS note, with its own reminders). */
export function actOnWork(id: string, action: string) {
  const r = db.prepare('select * from work_items where id = ?').get(id) as Item | undefined;
  if (!r) throw new Error('no such work');
  if (action === 'done' || action === 'dismiss') db.prepare('update work_items set status = ? where id = ?').run(action === 'done' ? 'done' : 'dismissed', id);
  else if (action === 'snooze') db.prepare('update work_items set snooze_until = ? where id = ?').run(new Date(outOfQuiet(Date.now() + 86_400_000)).toISOString(), id);
  else if (action === 'note') {
    const note = createIdea({ project: r.project, title: r.title, urgency: 'week', kind: r.state === 'question' ? 'question' : 'task',
      text: `${r.where_now}\n\nNext: ${r.next_step}\n\nFrom a Claude Code session in ${short(r.cwd)} (resume: claude --resume ${r.session_id})` });
    db.prepare("update work_items set status = 'noted', note_id = ? where id = ?").run(note.id, id);
    emit(null, 'work', {}); return { note_id: note.id };
  } else throw new Error('unknown action');
  emit(null, 'work', {}); return {};
}

const STATE_WORDS: Record<string, string> = { question: 'asked', planned: 'planned', in_progress: 'half done', built: 'built, not shipped', blocked: 'blocked' };
/** Once a day, at DIGEST_HOUR or after (never in quiet hours): one push listing what's unfinished. */
export async function digestIfDue(nowMs = Date.now()) {
  const d = new Date(nowMs); const day = d.toLocaleDateString('en-CA');
  if (d.getHours() < DIGEST_HOUR || outOfQuiet(nowMs) !== nowMs) return null;
  if (db.prepare('select 1 from work_digest where day = ?').get(day)) return null;
  const items = await listWork();
  db.prepare('insert into work_digest (day, at, items) values (?, ?, ?)').run(day, now(), items.length);
  if (!items.length) return 0;
  const line = (i: typeof items[number]) => `${i.project === GENERAL ? '' : `${i.project}: `}${i.title} (${STATE_WORDS[i.state] ?? i.state})`;
  const body = items.length === 1 ? line(items[0]) : `${items.length} to finish: ${items.slice(0, 4).map(line).join('; ')}${items.length > 4 ? '; …' : ''}`;
  await notify(items.length === 1 ? 'Unfinished work' : 'Unfinished work to pick up', body.slice(0, 230), { screen: 'work' }, 'work', true).catch(() => 0);
  return items.length;
}

export function startWork() {
  setTimeout(() => void scan(), 60_000).unref();
  setInterval(() => void scan().then(() => digestIfDue()), 10 * 60_000).unref();
}
