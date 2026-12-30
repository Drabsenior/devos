// Voice memos (milestone 3, ADR 0013): the phone records, the Mac keeps the audio for 30 days, Whisper on the Mac turns
// it into text, and the exact transcript becomes an inbox thought that goes through the same router as typed ones.
// 2026-12-23: Gemini is no longer used for speech ("I want to move completely off Gemini"). The Gemini key in the
// Keychain (service dev.devos.gemini) is still read for Ask chats that you set to Gemini.
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
const execFileP = promisify(execFile);
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, chmodSync, unlinkSync, existsSync, openSync, fsyncSync, closeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { DATA } from './config.ts';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { route, editThought } from './inbox.ts';
import { allProjects, updateIdea, NOTE_MAX } from './ideas.ts';
import { dropLive } from './voicelive.ts';
import { vocabulary } from './vocab.ts';
import { applyFixes, heardNow, namesByUse } from './heard.ts';

export const AUDIO_DIR = `${DATA}audio/`;
mkdirSync(AUDIO_DIR, { recursive: true, mode: 0o700 });
const KEEP_DAYS = 30;
// Speech to text is Whisper large-v3-turbo (5-bit) on the Mac, with whisper.cpp. On 12 real memos (2026-12-23, M4) it
// took 2-7 s each, up to 92 s of audio, against 4 s to over 2 minutes for Gemini, whose hedged requests were dropped.
/** The largest recording taken: about 20 minutes of 16 kHz mono WAV (a memo stops at 5; one found on the phone may be longer). */
export const MAX_AUDIO = 40 << 20;

const cols = new Set((db.prepare('pragma table_info(inbox)').all() as any[]).map(c => c.name));
if (!cols.has('audio')) db.exec('alter table inbox add column audio text');
if (!cols.has('transcript')) db.exec('alter table inbox add column transcript text');   // Gemini's words, kept when the text is edited
if (!cols.has('gemini_usd')) db.exec('alter table inbox add column gemini_usd real');   // transcription, kept apart from Claude spend
if (!cols.has('clean')) db.exec('alter table inbox add column clean text');
if (!cols.has('partial')) db.exec('alter table inbox add column partial integer not null default 0');   // only part of a streamed memo arrived
if (!cols.has('phone_text')) db.exec('alter table inbox add column phone_text text');   // an offline memo's rough words from the phone, kept as a fallback

/** The key, read from the Keychain each time (so adding or changing it needs no restart). */
export function geminiKey(): string | null {
  try { return execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'dev.devos.gemini', '-a', 'devos', '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; }
  catch { return null; }
}

/** Seconds of 16-bit PCM WAV louder than -45 dBFS, in 20 ms frames; null for other formats. Room silence measured
 * on the Galaxy A16 peaked at -59 dBFS; speech is around -27 dBFS. Without this check Gemini "heard" a project name
 * from the vocabulary hint in 11 s of silence. */
export function speechSeconds(wav: Buffer): number | null {
  const s = levels(wav);
  return s && s.db.filter(d => d > -45).length * 0.02;
}

/** How loud each 20 ms of a 16-bit PCM WAV is, in dBFS, and where its samples are; null for other formats. */
function levels(wav: Buffer): { db: number[]; body: number; end: number; frame: number } | null {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12, rate = 16000, bits = 16, chans = 1;
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4), size = wav.readUInt32LE(off + 4), body = off + 8;
    if (id === 'fmt ') { chans = wav.readUInt16LE(body + 2); rate = wav.readUInt32LE(body + 4); bits = wav.readUInt16LE(body + 14); }
    if (id === 'data') {
      if (bits !== 16) return null;
      const end = Math.min(wav.length, body + size), frame = Math.max(1, Math.floor(rate / 50)) * chans * 2, db: number[] = [];
      for (let i = body; i + frame <= end; i += frame) {
        let sum = 0; for (let j = i; j < i + frame; j += 2) { const v = wav.readInt16LE(j); sum += v * v; }
        db.push(20 * Math.log10(Math.sqrt(sum / (frame / 2)) / 32768 || 1e-9));
      }
      return { db, body, end, frame };
    }
    off = body + size + (size % 2);
  }
  return null;
}

/** The recording without the silence before the first and after the last sound of 0.1 s or more (half a second of it is
 *  left): Whisper fills silence with a "Thank you." nobody said (2026-12-30: 9 s of room silence after a real memo did it).
 *  Quieter than -50 dBFS is silence here, a little below speechSeconds, so a soft first or last word stays. */
export function withoutSilentEnds(wav: Buffer): Buffer {
  const s = levels(wav); if (!s) return wav;
  const sound = (i: number) => i >= 0 && i + 5 <= s.db.length && s.db.slice(i, i + 5).every(d => d > -50);
  let first = 0; while (first < s.db.length && !sound(first)) first++;
  if (first === s.db.length) return wav;
  let last = s.db.length - 5; while (!sound(last)) last--;
  const from = Math.max(0, first - 25), to = Math.min(s.db.length, last + 5 + 25);
  if (from === 0 && to === s.db.length) return wav;
  const pcm = wav.subarray(s.body + from * s.frame, to === s.db.length ? s.end : s.body + to * s.frame);
  const head = Buffer.from(wav.subarray(0, s.body));
  head.writeUInt32LE(head.length - 8 + pcm.length, 4); head.writeUInt32LE(pcm.length, s.body - 4);
  return Buffer.concat([head, pcm]);
}

/** Only what Whisper writes for silence and noise ("Thank you. Thank you.", "Thanks for watching!"), and nothing else. */
export function onlyStock(text: string): boolean {
  const lines = text.toLowerCase().split(/[.!?,\u2026]+/).map(l => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.every(l => /^(thank you|thanks|thank you (very|so) much|(thank you|thanks) for (watching|listening)|please subscribe|bye|bye bye|you)$/.test(l));
}

const MIME: Record<string, string> = { wav: 'audio/wav', m4a: 'audio/m4a', aac: 'audio/aac', ogg: 'audio/ogg', mp3: 'audio/mp3' };   // what afconvert takes

/** Write a recording and see it on the disk before anything says the Mac has it: the phone deletes its own copy then. */
export function keepAudio(file: string, audio: Buffer) {
  const fd = openSync(`${AUDIO_DIR}${file}`, 'w', 0o600);
  try { writeFileSync(fd, audio); fsyncSync(fd); } finally { closeSync(fd); }
}

/** Save the memo and start transcribing it. Returns the new inbox item. */
/** `text`: the words the phone already made of it, offline (2026-12-18). Corrected there (`edited`), they're used as
 *  they are. Otherwise the Mac transcribes the recording again with its larger model, which knows the project words
 *  (2026-12-23: the phone's small model wrote "devil is" for DevOS), and the phone's words are only the fallback. */
export function addVoiceMemo(audio: Buffer, ext: string, ask = false, clientId: string | null = null, hold = false, text: string | null = null, edited = false) {
  if (clientId) {   // the phone retries until it hears back: the same recording arriving twice is one memo
    const seen = db.prepare('select * from inbox where client_id = ?').get(clientId) as { id: string; audio: string | null; status: string; partial?: number; idea_id: string | null } | undefined;
    // A memo streamed live whose stream broke: the phone sends the whole recording, which takes over that item.
    if (seen && ['recording', 'new', 'transcribing', 'routing'].includes(seen.status) && (!seen.audio || seen.partial) && MIME[ext] && audio.length >= 1000) {
      dropLive(seen.id);
      keepAudio(`${seen.id}.${ext}`, audio);
      set(seen.id, { audio: `${seen.id}.${ext}`, text: '', partial: 0 });
      void transcribe(seen.id);
      return db.prepare('select * from inbox where id = ?').get(seen.id);
    }
    // What arrived of a broken stream was already filed, sent or dismissed when the whole recording came: it's a memo of
    // its own then. (Until 2026-12-27 it was answered "already here", and the phone deleted the only whole copy.)
    if (seen && (!seen.audio || seen.partial) && MIME[ext] && audio.length >= 1000) db.prepare('update inbox set client_id = null where id = ?').run(seen.id);
    else if (seen) {
      // The words were corrected on the phone after a try it didn't hear back from: the correction still counts.
      const w = edited ? text?.trim().slice(0, NOTE_MAX) : null;
      if (w) try { editThought(seen.id, w); } catch { if (seen.idea_id) updateIdea(seen.idea_id, { text: w }); else set(seen.id, { phone_text: w }); }
      return db.prepare('select * from inbox where id = ?').get(seen.id);
    }
  }
  if (!MIME[ext]) throw new Error(`unsupported audio type: ${ext}`);
  if (audio.length < 1000) throw new Error('the recording is empty');
  if (audio.length > MAX_AUDIO) throw new Error('the recording is too long (about 20 minutes at most)');
  const id = randomBytes(4).toString('hex'); const at = now(); const file = `${id}.${ext}`;
  keepAudio(file, audio);
  let words = text?.trim().slice(0, NOTE_MAX) || null;
  if (words && !edited && onlyStock(words)) words = null;   // the phone's model makes the same things up
  const keep = !!words && edited;
  db.prepare('insert into inbox (id, text, source, status, audio, ask, client_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, words ?? '', 'voice', keep ? 'routing' : 'transcribing', file, ask ? 1 : 0, clientId, at, at);
  if (hold) db.prepare('update inbox set hold = 1 where id = ?').run(id);
  if (keep) db.prepare('update inbox set transcript = ? where id = ?').run(words, id);
  else if (words) db.prepare('update inbox set phone_text = ? where id = ?').run(words, id);
  emit(null, 'inbox', db.prepare('select * from inbox where id = ?').get(id));
  if (keep) void route(id); else void transcribe(id);
  return db.prepare('select * from inbox where id = ?').get(id);
}

export function set(id: string, f: Record<string, unknown>) {
  const k = Object.keys(f);
  db.prepare(`update inbox set ${k.map(x => `${x} = ?`).join(', ')}, updated_at = ? where id = ?`).run(...k.map(x => f[x] as any), now(), id);
  emit(null, 'inbox', db.prepare('select * from inbox where id = ?').get(id));
}

/** Compressed audio (the phone sends AAC, about 10x smaller than WAV) → 16 kHz mono WAV, with macOS's afconvert. */
export function toWav(audio: Buffer, ext: string): Buffer {
  if (ext === 'wav') return audio;
  const tmp = `${DATA}tmp-${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(`${tmp}.${ext}`, audio, { mode: 0o600 });
    execFileSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', `${tmp}.${ext}`, `${tmp}.wav`], { stdio: 'ignore', timeout: 60_000 });
    return readFileSync(`${tmp}.wav`);
  } finally {
    for (const f of [`${tmp}.${ext}`, `${tmp}.wav`]) try { unlinkSync(f); } catch {}
  }
}

// Whisper on the Mac (asked 2026-12-16): free, no daily limit, nothing leaves the Mac. Gemini's free tier allows 20
// requests a day per model, which ran out in one afternoon of testing. Whisper goes first when it's installed
// (brew install whisper-cpp, and a model in data/whisper/); Gemini is the fallback when Whisper fails or isn't there.
const WHISPER_BIN = [process.env.DEVOS_WHISPER_BIN ?? '', '/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'].find(f => f && existsSync(f));   // the variable: a stand-in, for tests
const WHISPER_MODEL = process.env.DEVOS_WHISPER_MODEL ?? `${DATA}whisper/ggml-large-v3-turbo-q5_0.bin`;
export const whisperReady = () => !!WHISPER_BIN && existsSync(WHISPER_MODEL) && statSync(WHISPER_MODEL).size > 100e6 && process.env.DEVOS_STT !== 'off';   // DEVOS_STT=off: no speech to text (tests)
let whisperQueue: Promise<unknown> = Promise.resolve();   // one at a time: they share the GPU

/** On music, a TV or noise Whisper can loop one made-up line (2026-12-23: "I want to make a set of eyes for the whole of
 *  the world." six times over 36 s of music): a line that is most of the memo, three times or more, is no words. */
export function looped(text: string): boolean {
  const lines = text.split(/(?<=[.!?"])\s+/).map(l => l.trim().toLowerCase()).filter(Boolean);
  const counts = new Map<string, number>(); for (const l of lines) counts.set(l, (counts.get(l) ?? 0) + 1);
  const top = Math.max(0, ...counts.values());
  if (lines.length >= 3 && top >= 3 && top / lines.length > 0.6) return true;
  return text.length > 60 && unloop(text).length < text.length * 0.4;   // the same without full stops: "Baby Baby Baby …"
}
/** The same words three times or more in a row, once: "Baby! Baby! Baby! Stop it." → "Baby! Stop it." */
export const unloop = (text: string) => text.replace(/(?<!\S)(\S+(?:\s+\S+){0,11}?)(?:\s+\1){2,}(?!\S)/giu, '$1');

/** `fresh`: without the hint and without carrying words over from one part of the memo to the next, which is what keeps
 *  a loop going. */
async function whisper(wav: Buffer, hint: string, fresh = false): Promise<string> {
  const run = whisperQueue.then(async () => {
    const tmp = `${DATA}tmp-${randomBytes(4).toString('hex')}.wav`;
    writeFileSync(tmp, wav, { mode: 0o600 });
    try {
      const { stdout } = await execFileP(WHISPER_BIN!, ['-m', WHISPER_MODEL, '-f', tmp, '-l', 'auto', '-nt', '-np', '-t', '4',
        ...(fresh ? ['-mc', '0'] : ['--prompt', hint.slice(-800)])], { timeout: 120_000, maxBuffer: 4 << 20 });
      // Whisper marks silence and noise ("[BLANK_AUDIO]", "(music)", "*knocking*"); those aren't words.
      const text = stdout.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ').replace(/\s+/g, ' ').trim();
      return /[\p{L}\p{N}]/u.test(text) ? text : '';   // "... ..." for noise is no words
    } finally { try { unlinkSync(tmp); } catch {} }
  });
  whisperQueue = run.catch(() => {});
  return run;
}

/** Speech to text with Whisper on the Mac: the words, or why there are none. Shared by voice memos and the chat mic.
 *  `memo`: a note of its own, so a lone "Thank you." is never what they meant to write down. */
export async function speechToText(audio: Buffer, ext: string, force = false, part?: { before: string }, memo = false): Promise<{ text: string; usd: number; engine?: string } | { error: string; silent?: boolean }> {
  if (!MIME[ext]) return { error: `unsupported audio type: ${ext}` };
  if (ext !== 'wav') { audio = toWav(audio, ext); ext = 'wav'; }
  const speech = force ? null : speechSeconds(audio);
  if (speech !== null && speech < 0.3) return { error: "Didn't hear any speech: the recording is almost silent.", silent: true };
  if (!whisperReady()) return { error: "Speech to text isn't set up on the Mac: Whisper's large model (data/whisper/ggml-large-v3-turbo-q5_0.bin) is missing." };
  // Whisper's prompt is text it reads as "what came before": their own terms, then the memo so far. Folder names
  // ("taxi-pay-admin") are left out: on 12 memos (2026-12-23) Whisper wrote them into memos where they weren't said, and
  // two memos were filed in the wrong project because of it. Their product names as spoken ("Ecalls AI") go in instead,
  // last: Whisper keeps the end of a long prompt. With them "equals AI" came out as "Ecalls AI" (2026-12-23).
  const folders = new Set(allProjects().map(p => p.toLowerCase()));
  let words = 'Claude, Claude Code, DevOS';
  let projects = '';
  for (const n of namesByUse()) if (projects.length + n.length < 330) projects += `${projects ? ', ' : ''}${n}`;
  for (const w of vocabulary(250)) {
    if (folders.has(w.toLowerCase()) || /^(claude|devos)$/i.test(w)) continue;
    if (words.length + w.length > 260) break;
    words += `, ${w}`;
  }
  const hint = `A software developer's voice memo about their projects. Words they use: ${words}. API, endpoint, repo, commit, `
    + `merge, backend, frontend, deploy, feature. Their projects: ${projects}.${part?.before ? ` ${part.before.slice(-300)}` : ''}`;
  const t = Date.now();
  audio = withoutSilentEnds(audio);
  let raw: string, noise = false;
  try {
    raw = await whisper(audio, hint);
    // A loop is tried once more from a clean start: real words can be in there too. Until 2026-12-29 it was only dropped,
    // and "Try again" ran exactly the same thing, so it never helped. Now "Try again" (force) keeps whatever was heard.
    if (looped(raw)) {
      const again = part ? '' : await whisper(audio, hint, true);
      noise = !force && looped(again);
      raw = noise ? '' : unloop(again || (force && !part ? raw : ''));
    }
    // Made up for noise. Into a chat it can be a real answer, but not one that takes over 6 s to say. "Try again" keeps it.
    if (onlyStock(raw) && (part || (!force && (memo || audio.length > 6 * 32000)))) raw = '';
  }
  catch (e) { throw new Error(`Whisper failed: ${(e as Error).message.slice(0, 200)}`); }
  const text = applyFixes(raw);   // what they corrected before, in every mic
  if (text !== raw) console.log('[voice] corrected from earlier fixes');
  if (text) heardNow(raw, text);
  if (process.env.DEVOS_VOICE_DEBUG) console.log(`[voice] whisper ${Date.now() - t} ms:`, JSON.stringify(text).slice(0, 120));
  if (noise) return { error: 'Heard sound but no clear words: maybe music, a TV or people talking nearby. Try again keeps whatever was heard.' };
  if (!text) return { error: force && !part ? "Still no words in this memo. Trying again won't change that: record it again, or discard it." : "Didn't catch any words in this memo." };
  return { text, usd: 0, engine: 'whisper' };
}

export async function transcribe(id: string, force = false) {
  const item = db.prepare('select * from inbox where id = ?').get(id) as { status: string; audio: string | null; phone_text: string | null } | undefined;
  if (!item?.audio || item.status === 'dismissed') return;
  const gone = () => (db.prepare('select status from inbox where id = ?').get(id) as { status: string } | undefined)?.status === 'dismissed';
  set(id, { status: 'transcribing', error: null });
  // An offline memo's rough words from the phone stand in when the Mac can't make better ones.
  const fallback = async (why: string) => {
    if (!item.phone_text) return false;
    console.log(`[voice] ${id}: the phone's words used (${why.slice(0, 160)})`);
    const words = applyFixes(item.phone_text);
    set(id, { text: words, transcript: words, status: 'routing' });
    await route(id);
    return true;
  };
  try {
    const r = await speechToText(readFileSync(`${AUDIO_DIR}${item.audio}`), item.audio.split('.').pop()!, force, undefined, true);
    if (gone()) return;   // thrown away while it was being turned into words
    if ('error' in r) { if (await fallback(r.error)) return; return set(id, { status: 'new', error: r.silent ? `${r.error} Try again sends it anyway.` : r.error }); }
    set(id, { text: r.text, transcript: r.text, status: 'routing' });
    await route(id);
  } catch (e) {
    if (gone()) return;
    const msg = `Couldn't transcribe: ${(e as Error).message}`.slice(0, 300);
    if (await fallback(msg).catch(() => false)) return;
    set(id, { status: 'new', error: msg });
  }
}

/** Audio is kept 30 days so a misheard memo can be transcribed again, then deleted (ADR 0013 decision 4). */
export function cleanupAudio() {
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  for (const f of readdirSync(AUDIO_DIR)) {
    const p = `${AUDIO_DIR}${f}`;
    if (statSync(p).mtimeMs < cutoff) { rmSync(p); db.prepare('update inbox set audio = null where audio = ?').run(f); }
  }
}
export function startAudioCleanup() { cleanupAudio(); setInterval(cleanupAudio, 6 * 3_600_000).unref(); setInterval(retryFailed, 5 * 60_000).unref(); }

/** Every 5 minutes: memos whose transcription failed for a passing reason (Whisper busy or stopped) are tried again, up to a
 *  day after they were recorded. A memo that was silent or had no key waits for the developer's "Try again". */
const retried = new Map<string, number>();
export function retryFailed() {
  const day = new Date(Date.now() - 86_400_000).toISOString();
  for (const m of db.prepare(`select id from inbox where source = 'voice' and status = 'new' and text = '' and audio is not null
      and error like 'Couldn''t transcribe%' and created_at > ?`).all(day) as { id: string }[]) {
    const n = retried.get(m.id) ?? 0; if (n >= 12) continue;
    retried.set(m.id, n + 1); void transcribe(m.id);
  }
}
chmodSync(AUDIO_DIR, 0o700);
