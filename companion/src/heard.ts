// What the developer's names sound like, and what speech-to-text got wrong before (2026-12-23: "Seeb AI" was written
// "CBI"; they typed "seeb ai not cbi", and the next memo said "CBI" again). Two parts:
// - spoken names: a folder is called "ecallsai-backend", but they say "Ecalls AI". One Haiku call turns the project list
//   into names as spoken and what each may be misheard as; made again only when the list changes.
// - fixes: "X not Y" in a chat, or a transcript they corrected, is remembered and applied to everything heard after that.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { readFileSync } from 'node:fs';
import { CLAUDE_BIN, DATA, agentEnv } from './config.ts';
import { db, now } from './db.ts';

db.exec('create table if not exists settings (key text primary key, value text not null)');
// how: 'said' ("X not Y"), 'edit' (they corrected a transcript) or 'added' (by hand). n: times corrected.
db.exec('create table if not exists heard_fixes (heard text primary key, meant text not null, how text not null, n integer not null default 1, at text not null)');

export type SpokenName = { name: string; projects: string[]; sounds: string[] };
export type Fix = { heard: string; meant: string; how: string; n: number; at: string };

const flat = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const tokens = (s: string) => s.match(/[\p{L}\p{N}]+/gu) ?? [];

// ---- Sounding alike ----

const LETTER: Record<string, string> = { a: 'ei', b: 'bi', c: 'si', d: 'di', e: 'i', f: 'ef', g: 'ji', h: 'eich', i: 'ai', j: 'jei', k: 'kei', l: 'el', m: 'em',
  n: 'en', o: 'ou', p: 'pi', q: 'kiu', r: 'ar', s: 'es', t: 'ti', u: 'iu', v: 'vi', w: 'dabliu', x: 'eks', y: 'wai', z: 'zi' };

/** Roughly how it's said: "CBI" and "Seeb AI" are spelled nothing alike but come out as "sibiai" and "sibeiai". */
export function sound(s: string): string {
  return tokens(s.replace(/([a-z])([A-Z])/g, '$1 $2')).map(t => {
    if (/^[A-Z]{1,5}$/.test(t) || t.length === 1 || /^(ai|ui|api|cbi)$/i.test(t)) return [...t.toLowerCase()].map(c => LETTER[c] ?? c).join('');
    return t.toLowerCase().replace(/ph/g, 'f').replace(/qu|ck/g, 'k').replace(/c(?=[eiy])/g, 's').replace(/c(?!h)/g, 'k').replace(/x/g, 'ks')
      .replace(/ee|ea|ie/g, 'i').replace(/oo|ou/g, 'u').replace(/ay|ai|ey/g, 'ei').replace(/y/g, 'i').replace(/(.)\1/g, '$1');
  }).join('');
}

/** 0 to 1: how alike two phrases sound. */
export function alike(a: string, b: string): number {
  const x = sound(a), y = sound(b); if (!x || !y) return 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const row = [i];
    for (let j = 1; j <= y.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = row;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}
const ALIKE = 0.55;

// ---- Names as spoken ----

const KEY = 'spoken_names';
const stored = (): { of: string; names: SpokenName[] } | null => {
  try { return JSON.parse((db.prepare('select value from settings where key = ?').get(KEY) as { value: string } | undefined)?.value ?? 'null'); } catch { return null; }
};
const ALWAYS_KNOWN = ['Claude Code', 'Claude', 'DevOS'];
// What a repo is, not what the product is called.
const PART = /^(app|server|backend|frontend|admin|client|api|web|webview|landing|portal|agent|driver|passenger|flutter|mobile|chatbot|b2c|ingest|v\d+)$/;

/** Their product names as spoken. Until Haiku has made the list: the folder names without "-backend" and the like. */
export function spokenNames(): SpokenName[] {
  const s = stored(); if (s?.names.length) return s.names;
  const by = new Map<string, SpokenName>();
  for (const p of (db.prepare("select name from projects where name <> 'general'").all() as { name: string }[]).map(r => r.name)) {
    const w = p.split('-'); while (w.length > 1 && PART.test(w[w.length - 1])) w.pop();
    const name = w.map(x => x[0].toUpperCase() + x.slice(1)).join(' ');
    const e = by.get(name) ?? { name, projects: [], sounds: [] }; e.projects.push(p); by.set(name, e);
  }
  return [...by.values()];
}

/** The names, the project worked on last first: Whisper's hint only has room for some, and heeds the first ones most. */
export function namesByUse(): string[] {
  const at = new Map<string, string>();
  for (const sql of ['select project p, max(last_at) t from threads group by project', 'select project p, max(created_at) t from ideas group by project']) {
    try { for (const r of db.prepare(sql).all() as { p: string; t: string }[]) if (r.t > (at.get(r.p) ?? '')) at.set(r.p, r.t); } catch {}
  }
  const last = (n: SpokenName) => n.projects.map(p => at.get(p) ?? '').sort().at(-1) ?? '';
  return spokenNames().map(n => ({ name: n.name, last: last(n) })).sort((a, b) => b.last.localeCompare(a.last)).map(n => n.name);
}

const isName = (s: string) => [...ALWAYS_KNOWN, ...spokenNames().map(n => n.name)].some(n => flat(n) === flat(s));

const SCHEMA = { type: 'object', additionalProperties: false, required: ['names'], properties: { names: { type: 'array', items: {
  type: 'object', additionalProperties: false, required: ['name', 'projects', 'sounds'], properties: {
    name: { type: 'string' }, projects: { type: 'array', items: { type: 'string' } }, sounds: { type: 'array', items: { type: 'string' } } } } } } };

/** Make the spoken names again when the project list changed. `lines`: things they wrote, to see how they spell a name. */
export async function refreshNames(projects: string[], lines: string[], force = false): Promise<SpokenName[]> {
  const list = projects.filter(p => p !== 'general').sort(), of = list.join(',');
  const s = stored(); if (!list.length || (s?.of === of && !force)) return s?.names ?? [];
  // For each name's first word, up to three lines that use it.
  const firsts = [...new Set(list.map(p => p.split('-')[0].replace(/(ai|app)$/, '')).filter(w => w.length > 2))];
  const seen = firsts.flatMap(w => lines.filter(l => flat(l).includes(w)).slice(0, 3)).map(l => `- ${l.replace(/\s+/g, ' ').slice(0, 160)}`);
  let res: any = null;
  for await (const m of query({ prompt: `A developer talks about these projects in voice memos (folder names):
${list.join(', ')}

Lines from their notes, for how they write the names:
${[...new Set(seen)].slice(0, 80).join('\n') || '(none)'}

Give each product or brand once, as a person would SAY and write it, not the folder name: folders that belong to one
product share one name ("acme-pay-server" and "acme-pay-admin" are "Acme Pay"; "zenbotai-backend" is "Zenbot AI"). A brand
whose site is name.ai is said "Name AI". Latin letters only. Every folder belongs to exactly one name; don't invent products.
sounds: 2 to 5 things speech-to-text would likely write instead when it doesn't know the name: real words, or spelled-out
letters, that sound the same ("Zenbot AI": "then bot AI"; "Katie Ex": "KTX"). Never an ordinary short word on its own.`,
    options: { pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'haiku', tools: [], settingSources: [], persistSession: false, maxTurns: 2,
      env: agentEnv(), cwd: DATA, outputFormat: { type: 'json_schema', schema: SCHEMA } } as any })) if (m.type === 'result') res = m;
  const out = (res?.structured_output?.names ?? []) as SpokenName[];
  const names = out.map(n => ({ name: n.name.trim().slice(0, 40), projects: n.projects.filter(p => list.includes(p)),   // each checked: only real folders
    sounds: n.sounds.map(x => x.trim().slice(0, 40)).filter(x => x.length > 2 && flat(x) !== flat(n.name)).slice(0, 5) })).filter(n => /^[\x20-\x7e]+$/.test(n.name) && n.projects.length);
  if (!names.length) throw new Error('no names came back');
  db.prepare('insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(KEY, JSON.stringify({ of, names }));
  console.log(`[heard] ${names.length} spoken names for ${list.length} projects ($${(res?.total_cost_usd ?? 0).toFixed(4)})`);
  return names;
}

// ---- Fixes ----

export const listFixes = () => db.prepare('select * from heard_fixes order by at desc').all() as Fix[];
export function forgetFix(heard: string) { return db.prepare('delete from heard_fixes where heard = ?').run(heard.trim().toLowerCase()).changes > 0; }

let dict: Set<string> | null = null;
/** An ordinary English word (or its plural)? "future" for "feature" can't be replaced everywhere; "CBI" can. */
function ordinary(w: string): boolean {
  if (!dict) { try { dict = new Set(readFileSync('/usr/share/dict/words', 'utf8').toLowerCase().split('\n')); } catch { dict = new Set(); } }
  const x = w.toLowerCase(); return dict.size === 0 || dict.has(x) || dict.has(x.replace(/(es|s|ed|ing)$/, ''));
}

/** Safe to replace wherever it's heard? Otherwise it's only a hint for the memo cleaner, which reads the sentence. */
function everywhere(f: Fix): boolean {
  const w = tokens(f.heard), name = isName(f.meant);
  if (w.every(ordinary) && !(w.length > 1 && name)) return false;
  return f.how !== 'edit' || name || f.n >= 2;   // an edit can also be a change of mind: once is enough only for a name
}

/** Their spelling of it: "seeb ai" typed in a hurry is "Seeb AI". */
const spelled = (s: string) => [...spokenNames().map(n => n.name), ...ALWAYS_KNOWN].find(n => flat(n) === flat(s)) ?? s;

/** Remember that `heard` was meant as `meant`, when it can be a mishearing at all. */
export function learn(heard: string, meant: string, how: 'said' | 'edit' | 'added'): Fix | null {
  const clean = (s: string) => s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').replace(/\s+/g, ' ').trim();
  heard = clean(heard).toLowerCase(); meant = spelled(clean(meant));
  if (flat(heard).length < 3 || !/\p{L}/u.test(heard) || !/\p{L}/u.test(meant) || tokens(heard).length > 4 || tokens(meant).length > 5) return null;
  // The opposite of something learned: that one was wrong.
  for (const f of listFixes()) if (flat(f.heard) === flat(meant) && flat(f.meant) === flat(heard)) { forgetFix(f.heard); console.log(`[heard] forgot "${f.heard}" -> "${f.meant}"`); return null; }
  if (flat(heard) === flat(meant) || isName(heard)) return null;   // only the spelling, or a real name of theirs
  // Lowercased above: letters said one by one ("cbi") have to be compared as letters.
  if (how !== 'added' && Math.max(alike(heard, meant), alike(heard.toUpperCase(), meant)) < ALIKE) return null;
  db.prepare(`insert into heard_fixes (heard, meant, how, n, at) values (?, ?, ?, 1, ?) on conflict(heard) do update set
    n = case when lower(meant) = lower(excluded.meant) then n + 1 else 1 end, meant = excluded.meant, how = case when how = 'edit' then excluded.how else how end, at = excluded.at`)
    .run(heard, meant, how, now());
  const f = db.prepare('select * from heard_fixes where heard = ?').get(heard) as Fix;
  console.log(`[heard] learned "${f.heard}" -> "${f.meant}" (${f.how}, ${f.n}x${everywhere(f) ? '' : ', as a hint'})`);
  return f;
}

/** The words with what was corrected before put right. "Seeb AI, not CBI" keeps its CBI: that's a correction being said. */
export function applyFixes(text: string): string {
  for (const f of listFixes().filter(everywhere).sort((a, b) => b.heard.length - a.heard.length)) {
    const phrase = tokens(f.heard).join('[\\s\\-]+');
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}]|\\b(?:not|instead of) )${phrase}(?![\\p{L}\\p{N}]|\\.\\p{L})`, 'giu'), () => f.meant);
  }
  return soundFixes(text);
}

/** Never corrected, but it can only be the name: "equals AI" and "seb-ai" for "Ecalls AI" and "Seeb AI". Strict: almost the
 *  same sound, not all ordinary words ("tax pay"), not a lone acronym (a "CBI" may be real until they say otherwise). */
function soundFixes(text: string): string {
  const names = spokenNames().map(n => n.name).filter(n => sound(n).length >= 5);
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map(m => ({ w: m[0], from: m.index, to: m.index + m[0].length }));
  const plain = (w: string) => !/^[A-Z]{2,}$/.test(w) && w.toLowerCase() !== 'ai' && ordinary(w);
  let out = '', done = 0;
  for (let i = 0; i < words.length; i++) {
    for (let n = 3; n >= 1; n--) {
      const part = words.slice(i, i + n); if (part.length < n) continue;
      if (part.some((p, k) => k > 0 && !/^[\s-]$/.test(text.slice(part[k - 1].to, p.from)))) continue;   // one phrase: only a space or dash between
      const phrase = text.slice(part[0].from, part[n - 1].to);
      if (/[._/@]$/.test(text.slice(0, part[0].from)) || /^[._/@]\p{L}/u.test(text.slice(part[n - 1].to))) continue;   // a file, a site
      if (n === 1 && /^[A-Z]+$/.test(phrase) || part.every(p => plain(p.w)) || names.some(x => flat(x) === flat(phrase))) continue;
      const best = names.map(x => ({ x, s: alike(phrase, x) })).sort((a, b) => b.s - a.s)[0];
      if (!best || best.s < 0.85 || tokens(best.x).length !== n) continue;
      out += text.slice(done, part[0].from) + best.x; done = part[n - 1].to; i += n - 1; break;
    }
  }
  return out + text.slice(done);
}

// What speech-to-text wrote lately, to tell a corrected transcript from new typing (kept in memory only).
const recent: { at: number; raw: string; text: string }[] = [];
export function heardNow(raw: string, text: string) { recent.push({ at: Date.now(), raw, text }); if (recent.length > 60) recent.shift(); }

const has = (text: string, phrase: string) => ` ${tokens(text.toLowerCase()).join(' ')} `.includes(` ${tokens(phrase.toLowerCase()).join(' ')} `);
function wasHeard(phrase: string): boolean {
  if (recent.some(r => has(r.raw, phrase) || has(r.text, phrase))) return true;
  try { return (db.prepare("select transcript from inbox where source = 'voice' and transcript is not null order by created_at desc limit 60").all() as { transcript: string }[]).some(r => has(r.transcript, phrase)); }
  catch { return false; }
}

/** They corrected a transcript: learn the words they replaced. Ignored when it was rewritten rather than corrected. */
export function learnFromEdit(before: string, after: string): Fix[] {
  const a = before.split(/\s+/).filter(Boolean), b = after.split(/\s+/).filter(Boolean);
  if (a.length > 700 || b.length > 700) return [];
  const L = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = flat(a[i]) === flat(b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  if (L[0][0] < 0.6 * Math.max(a.length, b.length) && a.length > 4) return [];
  const out: Fix[] = [];
  let i = 0, j = 0, x: string[] = [], y: string[] = [];
  const flush = () => {
    if (x.length && y.length) {
      // "equals" corrected to "Ecalls" in "equals AI": the whole name is what was misheard, so take the words around it that complete one.
      let l = 0, r = 0;
      grow: for (let p = 0; p <= 2; p++) for (let q = 0; q <= 2; q++) if (isName(b.slice(Math.max(0, j - y.length - p), j + q).join(' '))) { l = p; r = q; break grow; }
      const f = learn([...b.slice(Math.max(0, j - y.length - l), j - y.length), ...x, ...b.slice(j, j + r)].join(' '), b.slice(Math.max(0, j - y.length - l), j + r).join(' '), 'edit');
      if (f) out.push(f);
    }
    x = []; y = [];
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && flat(a[i]) === flat(b[j])) { flush(); i++; j++; }
    else if (j >= b.length || (i < a.length && L[i + 1][j] >= L[i][j + 1])) x.push(a[i++]);
    else y.push(b[j++]);
  }
  flush();
  return out;
}

/** A message they sent: "seeb ai not cbi" corrects what was heard, and words from the mic may have been fixed before sending.
 *  "Use Redis, not Postgres" teaches nothing: it must be something speech-to-text wrote, and sound alike. */
export function learnFromMessage(text: string): Fix[] {
  try {
    const t = text.trim();
    const m = t.length < 90 ? t.match(/^(?:(?:no|nope|sorry|it'?s|its|i said|i meant|i mean|that'?s)[,.:]?\s+)*["“]?(.{2,40}?)["”]?,?\s+(?:not|instead of)\s+["“]?(.{2,40}?)["”]?[.!]*$/i) : null;
    if (m) { const f = wasHeard(m[2]) ? learn(m[2], m[1], 'said') : null; return f ? [f] : []; }
    const said = [...recent].reverse().find(r => Date.now() - r.at < 15 * 60_000 && r.text !== t && tokens(r.text).length > 2
      && tokens(r.text.toLowerCase()).filter(w => has(t, w)).length >= 0.6 * tokens(r.text).length);
    return said ? learnFromEdit(said.text, t) : [];
  } catch (e) { console.error(`[heard] ${(e as Error).message}`); return []; }
}

// ---- What the others are told ----

/** For the memo cleaner: how their names sound, and what was corrected before. */
export function soundsText(): string {
  const names = spokenNames().map(n => `- ${n.name} (${n.projects.slice(0, 4).join(', ')}${n.projects.length > 4 ? ', …' : ''})${n.sounds.length ? `: may be written ${n.sounds.map(s => `"${s}"`).join(', ')}` : ''}`);
  const fixes = listFixes().slice(0, 60).map(f => `- "${f.heard}" was "${f.meant}"`);
  return `Their product names as they say them, with their projects. Speech-to-text often writes a name as other words or letters that
sound the same: when something makes no sense as written but sounds like one of these, it's the name.
${names.join('\n') || '(none)'}
${fixes.length ? `\nMishearings they corrected before (the same ones come back):\n${fixes.join('\n')}\n` : ''}`;
}

/** At startup: learn once from corrections already typed in chats, then keep the spoken names up to date. */
export function startHeard() {
  if (!db.prepare("select 1 from settings where key = 'heard_backfill'").get()) {
    try {
      for (const m of db.prepare("select text from chat_messages where role = 'you' and length(text) < 90 order by at").all() as { text: string }[]) learnFromMessage(m.text);
      db.prepare("insert into settings (key, value) values ('heard_backfill', ?)").run(now());
    } catch (e) { console.error(`[heard] backfill: ${(e as Error).message}`); }
  }
  const names = async () => {
    try {
      const { projectsToPick } = await import('./inbox.ts'); const { writtenLines } = await import('./vocab.ts');
      await refreshNames(projectsToPick().map(p => p.name), writtenLines());
    } catch (e) { console.error(`[heard] names: ${(e as Error).message.slice(0, 160)}`); }
  };
  setTimeout(() => void names(), 30_000).unref(); setInterval(() => void names(), 6 * 3_600_000).unref();
}
