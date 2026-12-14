// Voice memos (milestone 3, ADR 0013): the phone records, the Mac keeps the audio for 30 days, Gemini turns it into
// text, and the exact transcript becomes an inbox thought that goes through the same router as typed ones.
// The Gemini key lives in the macOS Keychain (service dev.devos.gemini, account devos); it is never logged or stored.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { DATA } from './config.ts';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { projectsWithDescriptions, route } from './inbox.ts';

export const AUDIO_DIR = `${DATA}audio/`;
mkdirSync(AUDIO_DIR, { recursive: true, mode: 0o700 });
const KEEP_DAYS = 30;
// Compared on a real memo from the Galaxy A16 (2026-12-13), where the request's first words were quiet:
// gemini-3.5-flash-lite and gemini-transcribe-1 lost the verb ("…are a function" for "…add a function"),
// gemini-4-hydrogen kept it in 3 of 3 runs (6-11 s), gemini-3.5-flash was right but took 80-140 s.
const MODEL = process.env.DEVOS_GEMINI_MODEL ?? 'gemini-4-hydrogen';
const PRICE = { in: 1.50, out: 7.50 };   // USD per million tokens, paid tier list price for gemini-4-hydrogen (Dec 2026)
const MAX_BYTES = 12 << 20;   // about 6 minutes of 16 kHz mono WAV; Gemini's inline limit is 20 MB per request

const cols = new Set((db.prepare('pragma table_info(inbox)').all() as any[]).map(c => c.name));
if (!cols.has('audio')) db.exec('alter table inbox add column audio text');
if (!cols.has('transcript')) db.exec('alter table inbox add column transcript text');   // Gemini's words, kept when the text is edited
if (!cols.has('gemini_usd')) db.exec('alter table inbox add column gemini_usd real');   // transcription, kept apart from Claude spend
if (!cols.has('clean')) db.exec('alter table inbox add column clean text');             // the router's cleaned-up version

/** The key, read from the Keychain each time (so adding or changing it needs no restart). */
export function geminiKey(): string | null {
  try { return execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'dev.devos.gemini', '-a', 'devos', '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; }
  catch { return null; }
}

/** Seconds of 16-bit PCM WAV louder than -45 dBFS, in 20 ms frames; null for other formats. Room silence measured
 * on the Galaxy A16 peaked at -59 dBFS; speech is around -27 dBFS. Without this check Gemini "heard" a project name
 * from the vocabulary hint in 11 s of silence. */
export function speechSeconds(wav: Buffer): number | null {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12, rate = 16000, bits = 16, chans = 1;
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4), size = wav.readUInt32LE(off + 4), body = off + 8;
    if (id === 'fmt ') { chans = wav.readUInt16LE(body + 2); rate = wav.readUInt32LE(body + 4); bits = wav.readUInt16LE(body + 14); }
    if (id === 'data') {
      if (bits !== 16) return null;
      const end = Math.min(wav.length, body + size), frame = Math.max(1, Math.floor(rate / 50)) * chans * 2; let loud = 0;
      for (let i = body; i + frame <= end; i += frame) {
        let sum = 0; for (let j = i; j < i + frame; j += 2) { const v = wav.readInt16LE(j); sum += v * v; }
        if (20 * Math.log10(Math.sqrt(sum / (frame / 2)) / 32768 || 1e-9) > -45) loud++;
      }
      return loud * 0.02;
    }
    off = body + size + (size % 2);
  }
  return null;
}

const NO_SPEECH = 'NO_SPEECH';

const MIME: Record<string, string> = { wav: 'audio/wav', m4a: 'audio/m4a', aac: 'audio/aac', ogg: 'audio/ogg', mp3: 'audio/mp3' };

/** Save the memo and start transcribing it. Returns the new inbox item. */
export function addVoiceMemo(audio: Buffer, ext: string, ask = false) {
  if (!MIME[ext]) throw new Error(`unsupported audio type: ${ext}`);
  if (audio.length < 1000) throw new Error('the recording is empty');
  if (audio.length > MAX_BYTES) throw new Error('the recording is too long (about 6 minutes at most)');
  const id = randomBytes(4).toString('hex'); const at = now(); const file = `${id}.${ext}`;
  writeFileSync(`${AUDIO_DIR}${file}`, audio, { mode: 0o600 });
  db.prepare('insert into inbox (id, text, source, status, audio, ask, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)').run(id, '', 'voice', 'transcribing', file, ask ? 1 : 0, at, at);
  emit(null, 'inbox', db.prepare('select * from inbox where id = ?').get(id));
  void transcribe(id);
  return db.prepare('select * from inbox where id = ?').get(id);
}

function set(id: string, f: Record<string, unknown>) {
  const k = Object.keys(f);
  db.prepare(`update inbox set ${k.map(x => `${x} = ?`).join(', ')}, updated_at = ? where id = ?`).run(...k.map(x => f[x] as any), now(), id);
  emit(null, 'inbox', db.prepare('select * from inbox where id = ?').get(id));
}

/** Gemini generateContent with the audio inline. The project names go along as a vocabulary hint (ADR 0013). */
/** Speech to text with Gemini: the words, or why there are none. Shared by voice memos and the chat. */
export async function speechToText(audio: Buffer, ext: string, force = false): Promise<{ text: string; usd: number } | { error: string }> {
  const key = geminiKey();
  if (!key) return { error: 'No Gemini key on the Mac yet. Add it to the Keychain, then tap Try again.' };
  if (!MIME[ext]) return { error: `unsupported audio type: ${ext}` };
  const speech = force ? null : speechSeconds(audio);
  if (speech !== null && speech < 0.3) return { error: "Didn't hear any speech: the recording is almost silent. Try again sends it anyway." };
  const vocab = projectsWithDescriptions().map(p => p.name).join(', ');
  const prompt = `Transcribe this voice memo from a software developer word for word, in the language spoken. `
    + `Project names that may come up (only write one if it is actually said): ${vocab}. Output only the transcript, with no notes. If no words are spoken, output exactly ${NO_SPEECH}.`;
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' }, signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({ contents: [{ role: 'user', parts: [
      { inlineData: { mimeType: MIME[ext], data: audio.toString('base64') } },
      { text: prompt }] }], generationConfig: { temperature: 0 } }) });
  const j = await r.json() as any;
  if (!r.ok) throw new Error(`Gemini ${r.status}: ${j?.error?.message ?? 'error'}`.slice(0, 240));
  const text = (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('').trim();
  if (!text || text.includes(NO_SPEECH)) return { error: "Didn't catch any words in this memo." };
  // Cost estimate from Gemini's token counts at the paid list price (free tier: no charge). An estimate, not a bill.
  const u = j.usageMetadata ?? {};
  return { text, usd: ((u.promptTokenCount ?? 0) * PRICE.in + (u.candidatesTokenCount ?? 0) * PRICE.out) / 1e6 };
}

export async function transcribe(id: string, force = false) {
  const item = db.prepare('select * from inbox where id = ?').get(id) as { audio: string | null } | undefined;
  if (!item?.audio) return;
  set(id, { status: 'transcribing', error: null });
  try {
    const r = await speechToText(readFileSync(`${AUDIO_DIR}${item.audio}`), item.audio.split('.').pop()!, force);
    if ('error' in r) return set(id, { status: 'new', error: r.error });
    set(id, { text: r.text, transcript: r.text, status: 'routing', gemini_usd: r.usd });
    await route(id);
  } catch (e) {
    set(id, { status: 'new', error: `Couldn't transcribe: ${(e as Error).message}`.slice(0, 300) });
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
export function startAudioCleanup() { cleanupAudio(); setInterval(cleanupAudio, 6 * 3_600_000).unref(); }
chmodSync(AUDIO_DIR, 0o700);
