// What a note refers to: the project's files, Claude's memory notes and the developer's threads that the note is about
// (2026-12-22: "a background job that cleans up the memo with context and file and project referenced"). Found in the
// background after a note is filed or changed; shown on the note, and given to builds and chats started from it.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE_BIN, DATA, agentEnv } from './config.ts';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { getIdea } from './ideas.ts';
import { memoryDirFor, projectFolder, type Ref } from './context.ts';
import { PROTECTED } from './folders.ts';



const STOP = new Set(`that this with from have will what when where which about there their them they then than into just like
make more some also should would could need needs want wants after before still only really maybe think going because thing
things something stuff kind sort want using used work works working check checks done open later today next week month time
voice memo note idea plan want lets let's okay yeah well very much many other same each every first last back over under`.split(/\s+/));
const words = (t: string) => [...new Set(t.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)))];
const overlap = (have: string[], text: string) => { const t = words(text); return have.filter(w => t.some(x => x.startsWith(w) || w.startsWith(x))).length; };

const SKIP = /(^|\/)(node_modules|dist|build|\.dart_tool|Pods|\.next|coverage|\.git)\/|\.(png|jpe?g|gif|svg|ico|webp|lock|map|ttf|otf|woff2?|mp3|mp4|wav|zip|pdf|jar|keystore|jks|p12|pem)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|\.env[^/]*)$/i;
const filesCache = new Map<string, { at: number; files: string[] }>();
function filesOf(folder: string): string[] {
  const c = filesCache.get(folder); if (c && Date.now() - c.at < 600_000) return c.files;
  let files: string[] = [];
  try { files = execFileSync('git', ['-C', folder, 'ls-files'], { encoding: 'utf8', maxBuffer: 32 << 20, timeout: 15_000 }).split('\n').filter(f => f && !SKIP.test(f)); } catch {}
  filesCache.set(folder, { at: Date.now(), files });
  return files;
}

/** The note's candidates: the files, memory notes and threads whose words it shares, best first. */
function candidates(project: string, text: string) {
  const have = words(text);
  const folder = projectFolder(project);
  const top = folder?.startsWith(homedir() + '/') ? folder.slice(homedir().length + 1).split('/')[0] : '';
  const files = folder && !PROTECTED.test(top) ? filesOf(folder).map(f => ({ f, n: overlap(have, f.replace(/\.[a-z]+$/i, '')) })).filter(x => x.n > 0)
    .sort((a, b) => b.n - a.n || a.f.length - b.f.length).slice(0, 80).map(x => x.f) : [];
  let memory: { file: string; line: string }[] = [];
  if (folder) try {
    memory = readFileSync(join(memoryDirFor(folder), 'MEMORY.md'), 'utf8').split('\n')
      .map(line => ({ line: line.trim(), file: line.match(/\]\(([^)]+\.md)\)/)?.[1] ?? '' })).filter(m => m.file)
      .map(m => ({ ...m, n: overlap(have, m.line) })).filter(m => m.n > 0).sort((a, b) => b.n - a.n).slice(0, 30);
  } catch {}
  const threads = (db.prepare("select id, title, left_text from threads where project = ? and status in ('open', 'later') order by last_at desc limit 200").all(project) as
    { id: string; title: string; left_text: string }[]).map(t => ({ ...t, n: overlap(have, `${t.title} ${t.left_text}`) })).filter(t => t.n > 0)
    .sort((a, b) => b.n - a.n).slice(0, 15);
  return { files, memory, threads };
}

const SCHEMA = { type: 'object', additionalProperties: false, required: ['refs'], properties: { refs: { type: 'array', maxItems: 6, items: {
  type: 'object', additionalProperties: false, required: ['kind', 'ref', 'why'], properties: {
    kind: { type: 'string', enum: ['file', 'memory', 'thread'] }, ref: { type: 'string' }, why: { type: 'string' } } } } } };

let running = false;

/** Find and save what this note refers to. Returns the refs (none when nothing clearly fits). */
export async function findRefs(ideaId: string): Promise<Ref[] | null> {
  const i = getIdea(ideaId); if (!i) return null;
  const text = `${i.title}\n${i.text}`;
  const c = candidates(i.project, text);
  const save = (refs: Ref[], usd = 0) => {
    db.prepare('update ideas set refs = ?, refs_at = ? where id = ?').run(JSON.stringify(refs), now(), ideaId);
    const v = getIdea(ideaId); if (v) emit(null, 'idea', v);
    if (usd) console.log(`[refs] ${ideaId}: ${refs.length} found ($${usd.toFixed(4)})`);
    return refs;
  };
  if (!c.files.length && !c.memory.length && !c.threads.length) return save([]);
  const prompt = `A developer's note in their project "${i.project}":
"""${text.slice(0, 4000)}"""

Which of these does the note clearly refer to, or would someone doing it need to read first? Pick at most 6, the clearest
first; none is fine. Use the ref exactly as given. "why": a few words.

Files in the project (ref = the path):
${c.files.join('\n') || '(none)'}

Claude's memory notes about the project (ref = the file name):
${c.memory.map(m => `${m.file}: ${m.line.replace(/^-\s*/, '').replace(/\]\([^)]*\)/, ']').slice(0, 200)}`).join('\n') || '(none)'}

Their open threads in the project (ref = the id):
${c.threads.map(t => `${t.id}: ${t.title}${t.left_text ? ` (left: ${t.left_text.slice(0, 120)})` : ''}`).join('\n') || '(none)'}`;
  let res: any = null;
  for await (const m of query({ prompt, options: { pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'haiku', tools: [], settingSources: [],
    persistSession: false, maxTurns: 2, env: agentEnv(), cwd: DATA, outputFormat: { type: 'json_schema', schema: SCHEMA } } as any })) if (m.type === 'result') res = m;
  const out = (res?.structured_output?.refs ?? []) as { kind: Ref['kind']; ref: string; why: string }[];
  const refs: Ref[] = [];
  for (const r of out) {
    if (r.kind === 'file' && c.files.includes(r.ref)) refs.push({ ...r, title: r.ref.split('/').pop()! });
    const mem = r.kind === 'memory' ? c.memory.find(m => m.file === r.ref) : undefined;
    if (mem) refs.push({ ...r, title: mem.line.match(/\[([^\]]+)\]/)?.[1] ?? r.ref });
    const th = r.kind === 'thread' ? c.threads.find(t => t.id === r.ref) : undefined;
    if (th) refs.push({ ...r, title: th.title });
  }
  return save(refs.slice(0, 6), res?.total_cost_usd ?? 0);
}

/** New and changed notes in projects on this Mac, a few at a time, newest first. */
async function sweep() {
  if (running) return; running = true;
  try {
    const due = db.prepare(`select id, project from ideas where refs_at is null and merged_into is null and status not in ('deployed', 'done', 'dropped')
      and created_at > datetime('now', '-60 days') order by created_at desc limit 20`).all() as { id: string; project: string }[];
    let n = 0;
    for (const d of due) {
      if (n >= 4) break;
      if (!projectFolder(d.project)) { db.prepare('update ideas set refs = ?, refs_at = ? where id = ?').run('[]', now(), d.id); continue; }
      try { await findRefs(d.id); n++; } catch (e) { console.log(`[refs] ${d.id}: ${(e as Error).message.slice(0, 160)}`); }
    }
  } finally { running = false; }
}

export function startRefs() { setTimeout(() => void sweep(), 150_000).unref(); setInterval(() => void sweep(), 300_000).unref(); }
/** Look soon (a note was just filed or changed). */
export function refsSoon() { setTimeout(() => void sweep(), 5_000).unref(); }
