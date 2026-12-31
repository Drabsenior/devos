// Photos, videos and files attached on the phone (asked 2026-12-30, ADR 0045). They belong to the words they were sent with:
// the phone brings the file first (in pieces, so a dropped connection goes on where it stopped), then the message, in which
// each file is a line of its own, `📎 <id>/<name>`. Here that line becomes the file's path on this Mac, before anything else
// sees the message. So notes, chats, tasks, follow-ups and answers all carry their files without knowing about them, and
// Claude opens them by path like any other file.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import { DATA } from './config.ts';

const run = promisify(execFile);
export const FILES_DIR = `${DATA}files/`;
/** The largest one taken. */
export const MAX_FILE = 2 * 1024 ** 3;
/** One piece of it. */
export const MAX_PIECE = 8 << 20;

const ID = '[0-9a-f]{16}', NAME = String.raw`[^\s"\\/.][^\s"\\/]{0,119}`;
/** As the phone writes it, until the file's place here is known. */
const SENT = new RegExp(`^([ \\t]*)📎 (${ID})/(${NAME})$`, 'gm');
/** As it is once it's here. */
const HERE = new RegExp(`^[ \\t]*📎 /.*/${ID}/(${NAME})(?: \\(.*\\))?$`);
/** `/api/files/<id>/<name>`, decoded. */
export const FILE_PATH = new RegExp(`^/api/files/(${ID})/(${NAME})$`);

/** What every chat and build is told. */
export const FILES_RULE = `A line that starts with 📎 is a file the developer attached to those words, with its path on this Mac. Open it with Read before you
answer or build (Read shows images and PDFs). For a video the line also names stills taken from it: look at those.`;

const dirOf = (id: string) => `${FILES_DIR}${id}`;

const busy = new Map<string, Promise<unknown>>();
/** One piece of a file. Answers how much of it is here; `received` once it's whole. A piece that doesn't follow on what is
 *  here isn't used: the phone goes on from `have`. */
export async function takePiece(id: string, name: string, at: number, size: number, piece: Buffer): Promise<{ have: number; received?: string }> {
  if (!Number.isInteger(at) || !Number.isInteger(size) || at < 0 || size < 0) throw new Error('which part of the file, and how long is it?');
  if (size > MAX_FILE) throw new Error(`"${name}" is too large: 2 GB at most`);
  const turn = (busy.get(id) ?? Promise.resolve()).then(() => {   // the same file for two messages at once: one piece after the other
    const whole = `${dirOf(id)}/${name}`, part = `${dirOf(id)}/.part`;
    if (existsSync(whole)) return { have: size, received: id };
    mkdirSync(dirOf(id), { recursive: true, mode: 0o700 });
    let have = existsSync(part) ? statSync(part).size : 0;
    if (have > size) { truncateSync(part, 0); have = 0; }
    if (at === have && at + piece.length <= size) {
      const f = openSync(part, 'a', 0o600);
      try { for (let n = 0; n < piece.length; ) n += writeSync(f, piece, n); } finally { closeSync(f); }
      have += piece.length;
    }
    if (have < size) return { have };
    if (!existsSync(part)) writeFileSync(part, '', { mode: 0o600 });   // an empty file
    renameSync(part, whole);
    void lineOf(id, name).catch(() => {});   // a video's stills are ready by the time its message comes
    return { have, received: id };
  });
  const quiet = turn.catch(() => {}); busy.set(id, quiet);
  try { return await turn; } finally { if (busy.get(id) === quiet) busy.delete(id); }
}

/** The file itself, to show on the phone; null when it isn't here. */
export function storedFile(id: string, name: string): { path: string; size: number; type: string } | null {
  const path = `${dirOf(id)}/${name}`;
  try { const s = statSync(path); return s.isFile() ? { path, size: s.size, type: TYPES[ext(name)] ?? 'application/octet-stream' } : null; } catch { return null; }
}
const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
const ext = (name: string) => name.split('.').pop()!.toLowerCase();

const lines = new Map<string, Promise<string>>();
/** Its line, as Claude reads it. Made once: a photo Read can't show becomes a JPEG, a video gets stills. */
function lineOf(id: string, name: string): Promise<string> {
  let l = lines.get(id);
  if (!l) { l = makeLine(id, name); lines.set(id, l); l.catch(() => lines.delete(id)); }
  return l;
}
async function makeLine(id: string, name: string): Promise<string> {
  const dir = dirOf(id), path = `${dir}/${name}`, kept = `${dir}/.line`;
  if (!existsSync(path)) throw new Error(`"${name}" didn't reach your Mac. Attach it again.`);
  if (existsSync(kept)) return readFileSync(kept, 'utf8');
  let line = `📎 ${path}`;
  if (['heic', 'heif', 'avif', 'tif', 'tiff', 'bmp'].includes(ext(name))) {
    const jpg = `${name.replace(/\.[^.]+$/, '')}.jpg`;
    try { await run('/usr/bin/sips', ['-s', 'format', 'jpeg', path, '--out', `${dir}/${jpg}`], { timeout: 60_000 }); if (existsSync(`${dir}/${jpg}`)) line = `📎 ${dir}/${jpg}`; } catch {}
  } else if (['mp4', 'mov', 'm4v', 'webm', 'mkv', '3gp', 'avi'].includes(ext(name))) {
    const stills = await stillsOf(path, `${dir}/stills`);
    line += stills ? ` (a video, ${stills.length_s} s; ${stills.count} stills from it, in order: ${dir}/stills/01.jpg to ${String(stills.count).padStart(2, '0')}.jpg)` : ' (a video; no stills could be made of it)';
  }
  writeFileSync(kept, line, { mode: 0o600 });
  return line;
}

const tool = (name: string) => ['/opt/homebrew/bin/', '/usr/local/bin/'].map(d => d + name).find(existsSync) ?? null;
/** Up to 12 pictures spread over a video, as Claude can't watch one. Null without ffmpeg on this Mac, or when it can't read it. */
async function stillsOf(video: string, dir: string): Promise<{ count: number; length_s: number } | null> {
  const ffmpeg = tool('ffmpeg'), ffprobe = tool('ffprobe'); if (!ffmpeg || !ffprobe) return null;
  try {
    const { stdout } = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video], { timeout: 20_000 });
    const length = Number(stdout.trim()); if (!(length > 0)) return null;
    const count = Math.min(12, Math.max(1, Math.ceil(length)));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const until = Date.now() + 45_000; let made = 0;   // the phone waits a minute and a half for its message's answer
    for (let i = 0; i < count && Date.now() < until; i++) {   // jumping to each moment: a long video isn't read through
      const to = `${dir}/${String(made + 1).padStart(2, '0')}.jpg`;
      await run(ffmpeg, ['-v', 'error', '-y', '-ss', ((i + 0.5) * length / count).toFixed(2), '-i', video, '-frames:v', '1', '-vf', 'scale=w=1280:h=1280:force_original_aspect_ratio=decrease', to], { timeout: 15_000 }).catch(() => {});
      if (existsSync(to)) made++;
    }
    return made ? { count: made, length_s: Math.round(length) } : null;
  } catch (e) { console.error(`[files] stills: ${(e as Error).message.slice(0, 200)}`); return null; }
}

/** Everything a message from the phone holds, with its files' lines as paths here. */
export async function withFiles<T>(v: T): Promise<T> {
  if (typeof v === 'string') {
    if (!v.includes('📎 ')) return v;
    const made = new Map<string, string>();
    for (const m of v.matchAll(SENT)) made.set(m[2], await lineOf(m[2], m[3]));
    return v.replace(SENT, (_, indent, id) => indent + made.get(id)!) as T;
  }
  if (Array.isArray(v)) return await Promise.all(v.map(withFiles)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await withFiles(x)]))) as T;
  return v;
}

/** The words, apart from the files that came with them: for what rewrites or reads only the words. */
export function splitFiles(text: string): { words: string; files: string[]; names: string[] } {
  const all = text.split('\n'), files = all.filter(l => HERE.test(l));
  return { words: files.length ? all.filter(l => !HERE.test(l)).join('\n').trim() : text, files: files.map(l => l.trim()), names: files.map(l => l.match(HERE)![1]) };
}
export const joinFiles = (words: string, files: string[]) => [words, files.join('\n')].filter(Boolean).join('\n\n');
export const hasFiles = (text: string | null | undefined) => !!text?.includes('📎 ') && splitFiles(text).files.length > 0;
