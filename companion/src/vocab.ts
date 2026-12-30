// The developer's own words: project names and the names, tools and terms they use (Telebirr, Ultravox, b2c, deploy.sh…),
// gathered from Claude's memory of each project, their threads and their notes. Speech-to-text gets them as a hint, and the
// memo cleaner as the spelling to use (2026-12-22: "the voice memo is not the most accurate").
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from './db.ts';
import { allProjects } from './ideas.ts';
import { memoryDirFor, projectFolder } from './context.ts';
import { listFixes, spokenNames } from './heard.ts';

// Capitalised words that start sentences or are just English: not vocabulary.
const COMMON = new Set(`The This That These Those When What Where Which Who Why How Add Fix Make Check Use Run Set Get Put Keep
Show Find Move Build Test Ask Tell Let Send Make Done Open Next Later Today Plan Note New Old All Any And But For From With Without
Into Over After Before Since Until Then Also Only Not Yes Now Here There Each Every Some One Two Three Can Could Should Would Will
Has Have Had Was Were Are Its Our Their They Them You Your His Her She Him Our May Might Must Need Needs Left Right Start Stop
Update Remove Delete Create Change Review Read Write Look See Try Work Works Working Wait Waiting Stuck Back Same Other More Most
Less First Last Mon Tue Wed Thu Fri Sat Sun Monday Tuesday Wednesday Thursday Friday Saturday Sunday Jan Feb Mar Apr Jun Jul Aug
Sep Sept Oct Nov Dec January February March April June July August September October November December Why Because Did Does
Don Isn Doesn Won Can't Found Fixed Added Built Moved Made Sent Asked Told Kept Shown Called Used See Via Per About`.split(/\s+/));

/** Words worth spelling exactly: CamelCase, ALLCAPS, with digits, dashes, dots or underscores, or capitalised mid-sentence. */
export function termsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z0-9]+)*/g)) {
    const w = m[0].replace(/[.]+$/, '');
    if (w.length < 3 || /^(https?|www|com|md|ts|js)$/i.test(w)) continue;
    const before = text.slice(Math.max(0, (m.index ?? 0) - 3), m.index ?? 0);
    const sentenceStart = (m.index ?? 0) === 0 || /[.!?:\n]\s*$|^\s*[-*]\s*$/.test(before);
    const distinctive = /[a-z][A-Z]/.test(w) || /^[A-Z0-9]{2,}s?$/.test(w) || (/\d/.test(w) && /[a-z]/i.test(w))
      || /[-_.]/.test(w) || (/^[A-Z][a-z]+$/.test(w) && !sentenceStart && !COMMON.has(w));
    if (distinctive && !COMMON.has(w)) out.push(w);
  }
  return out;
}

let cache: { at: number; terms: string[] } | null = null;

/** Not from a voice memo: those words are a guess. "Powered by CBI" (said: Seeb AI) had made "CBI" one of their own terms,
 *  which was then given back to speech-to-text and the cleaner as the right spelling (2026-12-23). */
const TYPED = "not exists (select 1 from inbox b where b.id = ideas.inbox_id and b.source = 'voice')";

const memoryLines = (project: string): string[] => {   // the memory index: one line per note, "- [Title](file.md) — hook"
  const folder = projectFolder(project); if (!folder) return [];
  try { return readFileSync(join(memoryDirFor(folder), 'MEMORY.md'), 'utf8').split('\n').slice(0, 300).map(l => l.replace(/\]\([^)]*\)/g, ']')); } catch { return []; }
};

/** Lines they or Claude wrote, for how their product names are spelled (heard.ts). Their own chat messages first. */
export function writtenLines(): string[] {
  const all = (sql: string) => { try { return (db.prepare(sql).all() as { t: string }[]).map(r => r.t); } catch { return []; } };
  return [...all("select text t from chat_messages where role = 'you' and length(text) < 400 order by at desc limit 200"),
    ...allProjects().flatMap(memoryLines), ...all('select title t from threads order by last_at desc limit 400'),
    ...all(`select title t from ideas where ${TYPED} order by created_at desc limit 200`)].filter(l => l?.trim());
}

/** Up to `max` of the developer's terms, most used first (cached for 10 minutes). Project names come first. */
export function vocabulary(max = 250): string[] {
  if (cache && Date.now() - cache.at < 600_000) return cache.terms.slice(0, max);
  const count = new Map<string, number>();
  const add = (text: string | null | undefined, weight = 1) => { for (const t of termsIn(text ?? '')) count.set(t, (count.get(t) ?? 0) + weight); };
  const projects = allProjects().filter(p => p !== 'general');
  for (const p of projects) for (const line of memoryLines(p)) add(line, 2);
  try {
    for (const t of db.prepare(`select title, left_text, next_step from threads where status in ('open', 'later') or last_at > datetime('now', '-30 days')
      order by last_at desc limit 400`).all() as { title: string; left_text: string; next_step: string }[]) { add(t.title, 2); add(t.left_text); add(t.next_step); }
  } catch {}
  try {
    for (const i of db.prepare(`select title, text from ideas where status not in ('deployed', 'done', 'dropped') and ${TYPED} order by created_at desc limit 300`).all() as { title: string; text: string }[]) { add(i.title, 2); add(i.text); }
  } catch {}
  // Merge case variants (CloudWatch / cloudwatch): keep the spelling used most.
  const best = new Map<string, [string, number]>();
  for (const [t, n] of count) {
    const k = t.toLowerCase(); const b = best.get(k);
    best.set(k, b ? [b[1] >= n ? b[0] : t, b[1] + n] : [t, n]);
  }
  const ranked = [...best.values()].filter(([t, n]) => n >= 2 || /[a-z][A-Z]|\d/.test(t)).sort((a, b) => b[1] - a[1]).map(([t]) => t);
  const known = new Set([...projects, ...spokenNames().map(n => n.name), ...listFixes().map(f => f.heard)].map(p => p.toLowerCase()));   // listed already, or known to be misheard
  cache = { at: Date.now(), terms: [...projects, ...ranked.filter(t => !known.has(t.toLowerCase()))] };
  return cache.terms.slice(0, max);
}

/** What they've been working on, for reading a memo: recent open threads, newest first. */
export function recentThreads(max = 30): string {
  try {
    return (db.prepare(`select project, title, next_step from threads where status in ('open', 'later') order by last_at desc limit ?`).all(max) as
      { project: string; title: string; next_step: string }[]).map(t => `- [${t.project}] ${t.title}${t.next_step ? ` — next: ${t.next_step.slice(0, 100)}` : ''}`).join('\n');
  } catch { return ''; }
}
