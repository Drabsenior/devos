// Tuning (asked 2026-12-25: "configuring and picking things to see what I like and what I don't like and pick it"): the
// developer picks a design choice by seeing or hearing it, in DevOS. Claude, asked to let them tune something, offers a
// tuning: the page of their web app and the controls that fit (a color knob, a slider, samples to flip through, a list
// to drag). It shows as a card in the conversation; opening it shows the real page with the controls beside it.
// "Keep this" sends the exact values back to Claude as their message, and Claude writes them into the code. ADR 0039.
//
// The page with the controls (tune-page.html) comes from the companion on the preview's own address, with the app in a
// frame, so one page serves the phone, the Mac app and any browser, and a new kind of control needs no new app.
// What it sends back is only ever a choice this tuning offered: the app in the frame shares its address and could send
// it too, and what arrives here becomes a message to Claude. So every value is checked against the tuning, and
// nothing typed freely is taken.
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { extname } from 'node:path';
import { db, now, getTask, type Task } from './db.ts';
import { emit } from './events.ts';
import { absPath, linkedFolder, PROTECTED, repoDir, SECRET } from './folders.ts';
import { devLog, devServers, onDevosPath, openPath, startDev, type DevServer } from './preview.ts';

db.exec(`create table if not exists tunings (id text primary key, chat_id text, task_id text, project text, title text not null, page text,
  controls text not null, status text not null, state text, kept text, created_at text not null, kept_at text)`);

export type Option = { id: string; label: string; css?: string; file?: string; svg?: string; font?: string };
export type Control = { id: string; label: string } & (
  | { kind: 'color'; css: string; value: string; format: 'hex' | 'hsl-channels' | 'rgb-channels'; swatches: string[] }
  | { kind: 'size'; css: string; value: number; min: number; max: number; step: number; unit: string }
  | { kind: 'pick'; options: Option[]; value: string | null; sample: string | null }
  | { kind: 'order'; container: string });
/** What they set, by control: only the ones they touched. */
type Value = string | number | { pick: string; liked: string[]; skipped: string[] } | { order: number[]; labels: string[] };
export type State = Record<string, Value>;
export type Tuning = { id: string; chat_id: string | null; task_id: string | null; project: string | null; title: string; page: string | null;
  controls: Control[]; status: 'open' | 'kept'; state: State | null; kept: { label: string; value: string }[] | null; created_at: string; kept_at: string | null };

/** Between what the developer reads of their picks and what only Claude needs (session.dart folds the rest). */
export const FOR_CLAUDE = '\n\n(For Claude, how the tuning page showed it';

const row = (r: any): Tuning => ({ ...r, controls: JSON.parse(r.controls), state: r.state ? JSON.parse(r.state) : null, kept: r.kept ? JSON.parse(r.kept) : null });
export const getTuning = (id: string) => { const r = db.prepare('select * from tunings where id = ?').get(id); return r ? row(r) : undefined; };

/** As the phone gets it: enough for the card. The controls themselves stay on the tuning page. */
export const tuningView = (t: Tuning) => ({ id: t.id, chat_id: t.chat_id, task_id: t.task_id, project: t.project, title: t.title, page: t.page,
  controls: t.controls.map(c => ({ label: c.label, kind: c.kind })), status: t.status, kept: t.kept, started: !!t.state, created_at: t.created_at, kept_at: t.kept_at });
export const listTunings = () => (db.prepare('select * from tunings order by created_at desc limit 100').all() as any[]).map(r => tuningView(row(r)));

// ---- Claude offers one ----

const MEDIA: Record<string, [kind: 'sound' | 'image' | 'font', type: string]> = {
  mp3: ['sound', 'audio/mpeg'], wav: ['sound', 'audio/wav'], ogg: ['sound', 'audio/ogg'], opus: ['sound', 'audio/ogg'], m4a: ['sound', 'audio/mp4'],
  aac: ['sound', 'audio/aac'], flac: ['sound', 'audio/flac'], caf: ['sound', 'audio/x-caf'], aiff: ['sound', 'audio/aiff'],
  png: ['image', 'image/png'], jpg: ['image', 'image/jpeg'], jpeg: ['image', 'image/jpeg'], webp: ['image', 'image/webp'], gif: ['image', 'image/gif'],
  avif: ['image', 'image/avif'], svg: ['image', 'image/svg+xml'], ico: ['image', 'image/x-icon'],
  woff2: ['font', 'font/woff2'], woff: ['font', 'font/woff'], ttf: ['font', 'font/ttf'], otf: ['font', 'font/otf'],
};
const mediaOf = (path: string) => MEDIA[extname(path).slice(1).toLowerCase()];
const HOME = homedir();

/** A sample's file: a sound, picture or font under the home folder, outside what macOS guards. */
function sampleFile(path: string, folder: string | null): string {
  const p = absPath(folder ?? HOME, path), m = mediaOf(p);
  if (!m) throw new Error(`${path} isn't a sound, picture or font file`);
  if (SECRET.test(p) || (p.startsWith(`${HOME}/`) && PROTECTED.test(p.slice(HOME.length + 1).split('/')[0]))) throw new Error(`${path} can't be shown from there: copy it into the project or a temporary folder`);
  if (!existsSync(p)) throw new Error(`there is no file ${p}`);
  const real = realpathSync(p); if (!mediaOf(real) || !statSync(real).isFile()) throw new Error(`${path} isn't a sound, picture or font file`);
  if (statSync(real).size > 25 << 20) throw new Error(`${path} is over 25 MB`);
  return real;
}

type Given = z.infer<z.ZodObject<typeof SHAPE>>;
const OPTION = z.object({
  label: z.string().describe('Its name on the panel, e.g. "Chime"'),
  css: z.string().optional().describe('CSS that shows this option on the page, e.g. ".grid { grid-template-columns: 1fr 1fr }". {file} is the address of its file or svg, {font} the font\'s name.'),
  file: z.string().optional().describe("A sound, picture or font file on this Mac (path from the project's folder, or a full path)"),
  svg: z.string().optional().describe('An icon as SVG markup, instead of a file'),
  font: z.string().optional().describe('A font family: from `file` when given, else from Google Fonts'),
});
const CONTROL = z.object({
  label: z.string().describe('Plain words, e.g. "Card corners"'),
  kind: z.enum(['color', 'size', 'pick', 'order']).describe('color: a color knob. size: a slider (roundness, spacing, text size, a nudge up or down). pick: samples to flip through, like or skip (sounds, icons, fonts, layouts, on/off). order: drag the items of one list or section.'),
  css: z.string().optional().describe('color and size: the CSS rules this changes, with {value} where the value goes, its unit included, e.g. ":root { --primary: {value} }" or ".card, .panel { border-radius: {value} }". It wins over the page\'s own styles.'),
  value: z.union([z.string(), z.number()]).optional().describe('What the code has now. color: a CSS color. size: the number. pick: the label of the option in use (leave out if none is).'),
  format: z.enum(['hex', 'hsl-channels', 'rgb-channels']).optional().describe('color: how {value} is written. "hsl-channels" gives "175 84% 32%" for themes that wrap it in hsl().'),
  swatches: z.array(z.string()).max(12).optional().describe('color: colors worth trying, as hex'),
  min: z.number().optional(), max: z.number().optional(), step: z.number().optional(), unit: z.string().optional().describe('size: px (default), rem, em, %, deg, ms or "" for none'),
  options: z.array(OPTION).max(24).optional().describe('pick: 2 to 24 samples'),
  sample: z.string().optional().describe('pick, fonts: the words to show in each font'),
  container: z.string().optional().describe('order: CSS selector of the one element whose direct children they reorder, e.g. "main > .sections"'),
});
const SHAPE = {
  title: z.string().describe('What they tune, e.g. "Driver page"'),
  page: z.string().optional().describe('The page of their web app to show, as a path with real ids filled in, e.g. "/driver". Leave out when there is no web page (only sounds or pictures to choose from).'),
  controls: z.array(CONTROL).min(1).max(12),
};

const HEX = /^#[0-9a-f]{6}$/i, UNIT = /^(px|rem|em|%|vh|vw|ch|deg|ms|s|)$/;
const words = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Checks what Claude gave, and says in words what to change: it can then call again. */
export function readControls(given: Given['controls'], folder: string | null, hasPage: boolean): Control[] {
  const ids = new Set<string>();
  const idOf = (label: string) => { const b = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x'; let id = b; for (let i = 2; ids.has(id); i++) id = `${b}-${i}`; ids.add(id); return id; };
  return given.map(c => {
    const label = words(c.label, 60); if (!label) throw new Error('every control needs a label');
    const bad = (why: string): never => { throw new Error(`"${label}": ${why}`); };
    const base = { id: idOf(label), label };
    let css = String(c.css ?? '').trim();
    if (css.length > 6000) bad('its css is over 6000 characters');
    if ((c.kind === 'color' || c.kind === 'size') && (!css.includes('{value}') || !/\{[^{}]*:/.test(css))) bad('css has to be whole rules with {value} in them, like ".card { border-radius: {value} }"');
    if (!hasPage && c.kind !== 'pick') bad('it needs a page to show it on: give `page`');
    if (c.kind === 'color') {
      const swatches = (c.swatches ?? []).map(s => s.trim().toLowerCase()); if (!swatches.every(s => HEX.test(s))) bad('swatches are hex colors like #0d9488');
      const value = words(c.value, 80); if (!value) bad('value: the color it has now');
      css = css.replaceAll('#{value}', '{value}');
      if ((c.format ?? 'hex') === 'hex' && /\b(hsl|rgb)a?\(\s*\{value\}/i.test(css)) bad('{value} is a hex color: write it alone, or set format to "hsl-channels" or "rgb-channels"');
      return { ...base, kind: 'color', css, value, format: c.format ?? 'hex', swatches };
    }
    if (c.kind === 'size') {
      const unit = c.unit ?? 'px'; if (!UNIT.test(unit)) bad('unit is px, rem, em, %, vh, vw, ch, deg, ms, s or empty');
      // {value} comes with its unit. Claude likes to write it again ("{value}px" gave 18pxpx, and nothing moved on the page).
      if (unit) css = css.replace(new RegExp(`\\{value\\}${unit}(?![a-z%])`, 'gi'), '{value}');
      if (unit && /\{value\}[a-z%]/i.test(css)) bad(`{value} already ends in "${unit}": leave out the unit after it, and set \`unit\` to the right one`);
      const value = typeof c.value === 'number' ? c.value : parseFloat(String(c.value ?? '')); if (!Number.isFinite(value)) bad('value: the number it has now');
      if (c.min == null || c.max == null || !(c.min < c.max)) bad('give min and max');
      const min = Math.min(c.min!, value), max = Math.max(c.max!, value), step = c.step && c.step > 0 ? c.step : unit === 'rem' || unit === 'em' ? 0.05 : 1;
      return { ...base, kind: 'size', css, value, min, max, step, unit };
    }
    if (c.kind === 'order') {
      const container = words(c.container, 300); if (!container) bad('container: the selector of the element whose children they reorder');
      return { ...base, kind: 'order', container };
    }
    if ((c.options?.length ?? 0) < 2) bad('give at least two options');
    const seen = new Set<string>();
    const options = c.options!.map((o, i): Option => {
      const name = words(o.label, 60) || `Option ${i + 1}`; if (seen.has(name.toLowerCase())) bad(`two options are called "${name}"`); seen.add(name.toLowerCase());
      if (o.svg && !/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(o.svg)) bad(`"${name}": svg starts with <svg`);
      if ((o.css ?? '').length > 6000 || (o.svg ?? '').length > 60_000) bad(`"${name}" is too long`);
      const file = o.file ? sampleFile(o.file, folder) : undefined;
      if (!hasPage && !file && !o.svg && !o.font) bad(`"${name}" has nothing to show or play: give a file, svg or font, or a page`);
      if (hasPage && !file && !o.svg && !o.font && !o.css?.trim()) bad(`"${name}" changes nothing: give css, or a file, svg or font`);
      const font = o.font ? words(o.font, 60).replace(/["'\\;{}<>]/g, '') : undefined;
      return { id: `o${i + 1}`, label: name, ...(o.css?.trim() ? { css: o.css.trim() } : {}), ...(file ? { file } : {}), ...(o.svg && !file ? { svg: o.svg.trim() } : {}), ...(font ? { font } : {}) };
    });
    const now = c.value == null ? null : options.find(o => o.label.toLowerCase() === words(c.value, 60).toLowerCase())?.id ?? null;
    return { ...base, kind: 'pick', options, value: now, sample: c.sample ? words(c.sample, 200) : null };
  });
}

/** A page of their app: a path on the preview, never DevOS's own pages or another site. */
export function pagePath(p: string | undefined): string | null {
  const s = (p ?? '').trim(); if (!s) return null;
  if (!/^\/(?![\/\\]|__)[^\s\\\x00-\x1f]{0,500}$/.test(s)) throw new Error('page is a path in their app, like /driver');
  return s;
}

type Owner = { chat_id: string } | { task_id: string };
export function offer(owner: Owner, a: Given, project: string | null, folder: string | null): Tuning {
  const title = words(a.title, 80); if (!title) throw new Error('give it a title');
  const page = pagePath(a.page);
  if (page && !project) throw new Error('this conversation has no project, so there is no web app to open: leave `page` out, or work from a note in the project');
  const controls = readControls(a.controls, folder, !!page);
  const id = randomBytes(4).toString('hex');
  db.prepare("insert into tunings (id, chat_id, task_id, project, title, page, controls, status, created_at) values (?, ?, ?, ?, ?, ?, ?, 'open', ?)")
    .run(id, 'chat_id' in owner ? owner.chat_id : null, 'task_id' in owner ? owner.task_id : null, project, title, page, JSON.stringify(controls), now());
  const t = getTuning(id)!; emit(t.task_id, 'tuning', tuningView(t));
  return t;
}

export const tuneTool = (owner: Owner, project: () => string | null, folder: () => string | null) => tool('offer_tuning',
  'Let the developer pick a design choice by seeing or hearing it: opens the real page of their web app in DevOS with a small panel of controls you choose '
  + '(color knob, sliders, samples to flip through with like and skip, a list to drag into order). They play with it, compare it with the original and tap '
  + '"Keep this"; the exact values come back as their next message. Read the code first: the selectors have to match what the page really renders '
  + '(prefer the CSS variables or classes the design hangs on), and `value` is what the code has now. Call it before your final reply.',
  SHAPE, async a => {
    try {
      const t = offer(owner, a, project(), folder());
      return { content: [{ type: 'text' as const, text: `It shows as a card with an Open button (${t.controls.length} control${t.controls.length === 1 ? '' : 's'}${t.page ? `, on ${t.page}` : ''}). `
        + "Don't change the code for this yet. Now write one or two lines saying what they can tune"
        + `${'task_id' in owner ? ', and end your turn once the rest is done: DevOS carries on with you' : ': their picks come back as their next message'} when they tap Keep this. No other buttons are needed.` }] };
    } catch (e) { return { content: [{ type: 'text' as const, text: `Not shown: ${(e as Error).message}` }], isError: true }; }
  }, { alwaysLoad: true });

/** Told to builds and to chats with full access. `from`: the folder the page will run from. */
export const tuneRule = (from: string | null) => `When they want to tune, try out or pick something by seeing or hearing it ("let me tune the driver page", "let me play with the
  corners", "which sound"), don't describe choices or decide for them: call the devos offer_tuning tool with the controls
  that fit. Colors, roundness, spacing, text size, order in a list, layouts, icons, fonts and sounds all work, on web apps.${from ? `
  Their page runs from ${from.replace(HOME, '~')}: read the current values there.` : ''} When their picks come back, write exactly those
  values into the code, where the project defines them (its theme, tokens or components), never the tuning's CSS as an override.`;

// ---- Opening it ----

/** The copy of the project the page is shown from. A build's own copy while it isn't merged: what's kept goes there. */
function copyOf(t: Pick<Tuning, 'chat_id' | 'task_id'>): Task | undefined {
  const own = t.task_id ?? (db.prepare('select coalesce(i.task_id, a.task_id) task from chats c left join ideas i on i.id = c.idea_id left join activities a on a.id = c.activity_id where c.id = ?')
    .get(t.chat_id) as { task: string | null } | undefined)?.task;
  const task = own ? getTask(own) : undefined;
  // 'queued' too: one that never started has no copy, and one waiting for room to take a follow-up still has its own (ADR 0041).
  return task?.worktree && !['merged', 'discarded'].includes(task.status) && existsSync(task.worktree) ? task : undefined;
}
export function tuneFolder(chatId: string, project: string | null): string | null {
  return copyOf({ chat_id: chatId, task_id: null })?.worktree ?? (project ? repoDir(project) ?? linkedFolder(project) : null);
}

const starting = new Map<string, string>();   // tuning → the dev server started for it
/** Open it: `path` on a preview port, or `starting` while its web app starts (the phone asks again). */
export async function openTuning(id: string, o: { host: string; dark?: boolean }): Promise<{ slot: number; path: string } | { starting: string }> {
  const t = getTuning(id); if (!t) throw new Error('this tuning is gone');
  const to = `/__devos/tune/${t.id}${o.dark ? '?dark=1' : ''}`;
  if (!t.page) return openPath(null, to);
  const copy = copyOf(t);
  const servers = await devServers();
  const mine = (s: DevServer) => copy ? s.task_id === copy.id : s.project === t.project && !s.task_id;
  const up = servers.filter(s => mine(s) && s.port).sort((a, b) => Number(b.frontend) - Number(a.frontend) || Number(b.by === 'devos') - Number(a.by === 'devos'))[0];
  if (up?.frontend || (up && up.id === starting.get(id))) { starting.delete(id); return openPath(up.port!, to); }
  const was = starting.get(id), s = was ? servers.find(x => x.id === was) : undefined;
  if (s?.status === 'exited') {
    starting.delete(id);
    throw new Error(`the web app didn't start (${s.exit}): ${devLog(s.id).filter(l => !l.startsWith('DevOS:')).slice(-3).join(' · ').slice(0, 400)}`);
  }
  if (s) return { starting: s.command };
  const d = await startDev({ ...(copy ? { task_id: copy.id } : { project: t.project! }), host: o.host });
  if (d.port) return openPath(d.port, to);
  starting.set(id, d.id);
  return { starting: d.command };
}

// ---- What they set ----

/** Only what this tuning offers, whatever was sent. */
export function readState(t: Tuning, raw: unknown): State {
  const given = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}, out: State = {};
  for (const c of t.controls) {
    const v = given[c.id] as any; if (v == null) continue;
    if (c.kind === 'color') { if (typeof v === 'string' && HEX.test(v)) out[c.id] = v.toLowerCase(); }
    else if (c.kind === 'size') { if (typeof v === 'number' && v >= c.min && v <= c.max) out[c.id] = Number(v.toFixed(3)); }
    else if (c.kind === 'pick') {
      const known = (x: unknown) => Array.isArray(x) ? [...new Set(x.map(String))].filter(o => c.options.some(p => p.id === o)) : [];
      if (c.options.some(o => o.id === v.pick)) out[c.id] = { pick: v.pick, liked: known(v.liked), skipped: known(v.skipped) };
    } else if (Array.isArray(v.order) && v.order.length > 1 && v.order.length <= 100 && [...v.order].sort((a: number, b: number) => a - b).every((n: unknown, i: number) => n === i)) {
      // The names are read off the page: short, and quoted in the message as that.
      const labels = v.order.map((_: number, i: number) => words(String(v.labels?.[i] ?? '').replace(/["\p{C}]/gu, ' '), 40) || `item ${i + 1}`);
      out[c.id] = { order: v.order, labels };
    }
  }
  return out;
}

/** A hex color the way the project's CSS wants it. The tuning page has the same three lines. */
export function colorAs(hex: string, format: 'hex' | 'hsl-channels' | 'rgb-channels'): string {
  if (format === 'hex') return hex;
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  if (format === 'rgb-channels') return `${r} ${g} ${b}`;
  const [x, y, z] = [r / 255, g / 255, b / 255], max = Math.max(x, y, z), min = Math.min(x, y, z), d = max - min, l = (max + min) / 2;
  const h = !d ? 0 : max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  const n = (v: number) => Number(v.toFixed(1));
  return `${n(h * 60)} ${n(d ? d / (1 - Math.abs(2 * l - 1)) * 100 : 0)}% ${n(l * 100)}%`;
}

/** Their picks: one line each for them and for Claude, then what only Claude needs. */
export function describePicks(t: Tuning, state: State, missing: string[]): { kept: { label: string; value: string }[]; text: string } {
  const kept: { label: string; value: string }[] = [], lines: string[] = [], how: string[] = [], same: string[] = [];
  for (const c of t.controls) {
    const v = state[c.id]; if (v === undefined) { same.push(c.label); continue; }
    if (c.kind === 'color') {
      const hex = String(v), as = colorAs(hex, c.format);
      kept.push({ label: c.label, value: hex }); lines.push(`- ${c.label}: ${hex}${as === hex ? '' : ` (in the CSS: ${as})`}, was ${c.value}`); how.push(`${c.label}: ${c.css.replaceAll('{value}', as)}`);
    } else if (c.kind === 'size') {
      kept.push({ label: c.label, value: `${v}${c.unit}` }); lines.push(`- ${c.label}: ${v}${c.unit}, was ${c.value}${c.unit}`); how.push(`${c.label}: ${c.css.replaceAll('{value}', `${v}${c.unit}`)}`);
    } else if (c.kind === 'pick') {
      const p = v as { pick: string; liked: string[]; skipped: string[] }, name = (id: string) => c.options.find(o => o.id === id)!.label, o = c.options.find(x => x.id === p.pick)!;
      const also = p.liked.filter(x => x !== p.pick).map(name), was = c.value ? name(c.value) : null;
      kept.push({ label: c.label, value: o.label });
      lines.push(`- ${c.label}: "${o.label}"${was && was !== o.label ? `, was "${was}"` : ''}${also.length ? ` (also liked: ${also.join(', ')})` : ''}`);
      how.push(`${c.label}: ${[o.file ? `file ${o.file.replace(HOME, '~')}` : '', o.font ? `font ${o.font}` : '', o.svg ? `svg ${o.svg.slice(0, 1500)}` : '', o.css ?? ''].filter(Boolean).join('; ')}`);
    } else {
      const { order, labels } = v as { order: number[]; labels: string[] };
      if (order.every((n, i) => n === i)) { same.push(c.label); continue; }
      const now = order.map(n => labels[n]);
      kept.push({ label: c.label, value: now.join(', ') });
      lines.push(`- ${c.label}, top to bottom: ${now.map(l => `"${l}"`).join(', ')}`);
      how.push(`${c.label}: the children of ${c.container}, by their place now: ${order.map(n => n + 1).join(', ')} (names read off the page). Change the order in the markup or data, not with CSS order.`);
    }
  }
  const unseen = t.controls.filter(c => missing.includes(c.id)).map(c => c.label);
  const where = `"${t.title}"${t.page ? ` (${t.page})` : ''}`;
  if (!lines.length) return { kept, text: `I tried the tuning ${where} and keep everything as it was. Change nothing for it.` };
  const text = `Keep these from the tuning ${where}, exactly, and write them into the code:\n${lines.join('\n')}${same.length ? `\nAs they were: ${same.join(', ')}.` : ''}`
    + `${FOR_CLAUDE}; put the values where the project defines them:\n${how.join('\n')}`
    + `${unseen.length ? `\nNothing on the page matched these, so they were not seen working: ${unseen.join(', ')}. Say so, and check the selectors.` : ''})`;
  return { kept, text };
}

/** "Keep this": to the chat or the build that offered it, as the developer's message. */
export async function keepTuning(id: string, raw: { state?: unknown; missing?: unknown }): Promise<Tuning> {
  const t = getTuning(id); if (!t) throw new Error('this tuning is gone');
  const state = readState(t, raw.state), missing = Array.isArray(raw.missing) ? raw.missing.map(String) : [];
  const { kept, text } = describePicks(t, state, missing);
  if (t.status === 'kept' && JSON.stringify(t.kept) === JSON.stringify(kept)) return t;   // tapped twice
  if (t.chat_id) {
    const { say, chatView } = await import('./chat.ts'); chatView(t.chat_id);   // throws when the conversation was deleted
    say(t.chat_id, text, null, null, true);
  } else (await import('./session.ts')).tellBuild(t.task_id!, text);
  db.prepare("update tunings set status = 'kept', state = ?, kept = ?, kept_at = ? where id = ?").run(JSON.stringify(state), JSON.stringify(kept), now(), id);
  const after = getTuning(id)!; emit(t.task_id, 'tuning', tuningView(after));
  return after;
}

// ---- Its page, on the preview's address (the preview has checked who asks) ----

const PAGE = new URL('./tune-page.html', import.meta.url);   // read per request, like the terminal's: a fix needs only reopening it
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'";
const inPage = (x: unknown) => JSON.stringify(x).replace(/</g, '\\u003c');

async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const m = url.pathname.match(/^\/__devos\/tune\/([0-9a-f]{8})(?:\/(state|keep|file)(?:\/([a-z0-9-]{1,50})\/(o\d{1,2}))?)?$/); if (!m) return false;
  const json = (status: number, x: unknown) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(x)); return true; };
  const t = getTuning(m[1]); if (!t) return json(404, { error: 'This tuning is gone.' });
  if (req.method === 'GET' && !m[2]) {
    const controls = t.controls.map(c => c.kind !== 'pick' ? c : { ...c, options: c.options.map(({ file, svg, ...o }) =>
      ({ ...o, ...(file || svg ? { file: `/__devos/tune/${t.id}/file/${c.id}/${o.id}`, media: file ? mediaOf(file)![0] : 'image' } : {}) })) });
    const data = { id: t.id, title: t.title, page: t.page, project: t.project, controls, state: t.state };
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': CSP })
      .end(readFileSync(PAGE, 'utf8').replace('"__TUNING__"', () => inPage(data)));
    return true;
  }
  if (req.method === 'GET' && m[2] === 'file' && m[3]) {
    const c = t.controls.find(x => x.id === m[3]), o = c?.kind === 'pick' ? c.options.find(x => x.id === m[4]) : undefined;
    const headers = { 'cache-control': 'private, max-age=600', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" };
    if (o?.svg) { res.writeHead(200, { ...headers, 'content-type': 'image/svg+xml' }).end(o.svg.includes('xmlns=') ? o.svg : o.svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"')); return true; }
    if (!o?.file || !existsSync(o.file)) return json(404, { error: 'That file is gone.' });
    // In pieces when asked: Safari's engine (the Mac app) plays no sound without ranges.
    const size = statSync(o.file).size, type = mediaOf(o.file)![1], r = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (r && (r[1] || r[2])) {
      const from = r[1] ? Number(r[1]) : Math.max(0, size - Number(r[2])), to = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
      if (from > to) { res.writeHead(416, { 'content-range': `bytes */${size}` }).end(); return true; }
      res.writeHead(206, { ...headers, 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${to}/${size}`, 'content-length': to - from + 1 });
      createReadStream(o.file, { start: from, end: to }).pipe(res); return true;
    }
    res.writeHead(200, { ...headers, 'content-type': type, 'accept-ranges': 'bytes', 'content-length': size }); createReadStream(o.file).pipe(res); return true;
  }
  if (req.method === 'POST' && (m[2] === 'state' || m[2] === 'keep')) {
    let s = ''; for await (const c of req) { s += c; if (s.length > 100_000) return json(413, { error: 'too large' }); }
    try {
      const b = JSON.parse(s || '{}');
      if (m[2] === 'keep') return json(200, { kept: (await keepTuning(t.id, b)).kept });
      const state = readState(t, b.state);   // as they go, so closing it by mistake loses nothing
      db.prepare('update tunings set state = ? where id = ?').run(Object.keys(state).length ? JSON.stringify(state) : null, t.id);
      return json(200, { ok: true });
    } catch (e) { return json(422, { error: (e as Error).message }); }
  }
  return json(404, { error: 'not found' });
}
export function startTune() { onDevosPath(handle); }
