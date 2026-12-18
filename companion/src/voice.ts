// Voice memos (milestone 3, ADR 0013): the phone records, the Mac keeps the audio for 30 days, Gemini turns it into
// text, and the exact transcript becomes an inbox thought that goes through the same router as typed ones.
// The Gemini key lives in the macOS Keychain (service dev.devos.gemini, account devos); it is never logged or stored.
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
const execFileP = promisify(execFile);
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, chmodSync, unlinkSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { DATA } from './config.ts';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { projectsWithDescriptions, route } from './inbox.ts';
import { dropLive } from './voicelive.ts';

export const AUDIO_DIR = `${DATA}audio/`;
mkdirSync(AUDIO_DIR, { recursive: true, mode: 0o700 });
const KEEP_DAYS = 30;
// Compared on a real memo from the Galaxy A16 (2026-12-13), where the request's first words were quiet:
// gemini-3.5-flash-lite and gemini-transcribe-1 lost the verb ("…are a function" for "…add a function"),
// gemini-4-hydrogen kept it in 3 of 3 runs (6-11 s), gemini-3.5-flash was right but took 80-140 s.
// 2026-12-16: hydrogen's default thinking made a 43 s memo take 26 s to over 170 s (about 1,800 thinking tokens), which
// looked on the phone like voice not working. thinkingLevel "low" took 5.5 s with the same words ("minimal" is refused).
// Even then the same request took 9 s one time and over 90 s the next (the upload size made no difference: WAV and AAC
// timed the same), so requests are hedged: a second copy goes at 12 s, gemini-transcribe-1 (no thinking, a little less
// exact) at 25 s, and the first good answer wins.
const MODEL = process.env.DEVOS_GEMINI_MODEL ?? 'gemini-4-hydrogen';
const FALLBACK = process.env.DEVOS_GEMINI_FALLBACK ?? 'gemini-transcribe-1';
const THINKING: Record<string, unknown> = { 'gemini-4-hydrogen': { thinkingLevel: 'low' } };
const HEDGE: [string, number][] = [[MODEL, 0], [MODEL, 12_000], [FALLBACK, 25_000]];   // model, start after (ms)
const GIVE_UP_MS = 150_000;
const PRICE = { in: 1.50, out: 7.50 };   // USD per million tokens, paid tier list price for gemini-4-hydrogen (Dec 2026)
const MAX_BYTES = 12 << 20;   // about 6 minutes of 16 kHz mono WAV; Gemini's inline limit is 20 MB per request

const cols = new Set((db.prepare('pragma table_info(inbox)').all() as any[]).map(c => c.name));
if (!cols.has('audio')) db.exec('alter table inbox add column audio text');
if (!cols.has('transcript')) db.exec('alter table inbox add column transcript text');   // Gemini's words, kept when the text is edited
if (!cols.has('gemini_usd')) db.exec('alter table inbox add column gemini_usd real');   // transcription, kept apart from Claude spend
if (!cols.has('clean')) db.exec('alter table inbox add column clean text');
if (!cols.has('partial')) db.exec('alter table inbox add column partial integer not null default 0');   // only part of a streamed memo arrived
if (!cols.has('client_id')) db.exec('alter table inbox add column client_id text');   // the phone's id for a recording: a retried upload isn't saved twice             // the router's cleaned-up version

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
/** `text`: the words the phone already made of it, offline, as the developer corrected them (2026-12-18): used as they
 *  are (no transcription here); the recording is kept with the memo. */
export function addVoiceMemo(audio: Buffer, ext: string, ask = false, clientId: string | null = null, hold = false, text: string | null = null) {
  if (clientId) {   // the phone retries until it hears back: the same recording arriving twice is one memo
    const seen = db.prepare('select * from inbox where client_id = ?').get(clientId) as { id: string; audio: string | null; status: string; partial?: number } | undefined;
    // A memo streamed live whose stream broke: the phone sends the whole recording, which takes over that item.
    if (seen && ['recording', 'new', 'transcribing', 'routing'].includes(seen.status) && (!seen.audio || seen.partial) && MIME[ext] && audio.length >= 1000) {
      dropLive(seen.id);
      writeFileSync(`${AUDIO_DIR}${seen.id}.${ext}`, audio, { mode: 0o600 });
      set(seen.id, { audio: `${seen.id}.${ext}`, text: '', partial: 0 });
      void transcribe(seen.id);
      return db.prepare('select * from inbox where id = ?').get(seen.id);
    }
    if (seen) return seen;
  }
  if (!MIME[ext]) throw new Error(`unsupported audio type: ${ext}`);
  if (audio.length < 1000) throw new Error('the recording is empty');
  if (audio.length > MAX_BYTES) throw new Error('the recording is too long (about 6 minutes at most)');
  const id = randomBytes(4).toString('hex'); const at = now(); const file = `${id}.${ext}`;
  writeFileSync(`${AUDIO_DIR}${file}`, audio, { mode: 0o600 });
  const words = text?.trim().slice(0, 4000) || null;
  db.prepare('insert into inbox (id, text, source, status, audio, ask, client_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, words ?? '', 'voice', words ? 'routing' : 'transcribing', file, ask ? 1 : 0, clientId, at, at);
  if (hold) db.prepare('update inbox set hold = 1 where id = ?').run(id);
  if (words) db.prepare('update inbox set transcript = ? where id = ?').run(words, id);
  emit(null, 'inbox', db.prepare('select * from inbox where id = ?').get(id));
  if (words) void route(id); else void transcribe(id);
  return db.prepare('select * from inbox where id = ?').get(id);
}

export function set(id: string, f: Record<string, unknown>) {
  const k = Object.keys(f);
  db.prepare(`update inbox set ${k.map(x => `${x} = ?`).join(', ')}, updated_at = ? where id = ?`).run(...k.map(x => f[x] as any), now(), id);
  emit(null, 'inbox', db.prepare('select * from inbox where id = ?').get(id));
}

/** Gemini generateContent with the audio inline. The project names go along as a vocabulary hint (ADR 0013). */
/** Speech to text with Gemini: the words, or why there are none. Shared by voice memos and the chat. */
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
const WHISPER_BIN = ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'].find(f => existsSync(f));
const WHISPER_MODEL = process.env.DEVOS_WHISPER_MODEL ?? `${DATA}whisper/ggml-large-v3-turbo-q5_0.bin`;
export const whisperReady = () => !!WHISPER_BIN && existsSync(WHISPER_MODEL) && statSync(WHISPER_MODEL).size > 100e6 && process.env.DEVOS_STT !== 'gemini';
let whisperQueue: Promise<unknown> = Promise.resolve();   // one at a time: they share the GPU

async function whisper(wav: Buffer, hint: string): Promise<string> {
  const run = whisperQueue.then(async () => {
    const tmp = `${DATA}tmp-${randomBytes(4).toString('hex')}.wav`;
    writeFileSync(tmp, wav, { mode: 0o600 });
    try {
      const { stdout } = await execFileP(WHISPER_BIN!, ['-m', WHISPER_MODEL, '-f', tmp, '-l', 'auto', '-nt', '-np', '-t', '4',
        '--prompt', hint.slice(-800)], { timeout: 120_000, maxBuffer: 4 << 20 });
      // Whisper marks silence and noise in brackets ("[BLANK_AUDIO]", "(music)"); those aren't words.
      const text = stdout.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
      return /[\p{L}\p{N}]/u.test(text) ? text : '';   // "... ..." for noise is no words
    } finally { try { unlinkSync(tmp); } catch {} }
  });
  whisperQueue = run.catch(() => {});
  return run;
}

export async function speechToText(audio: Buffer, ext: string, force = false, part?: { before: string }): Promise<{ text: string; usd: number; engine?: string } | { error: string }> {
  if (!MIME[ext]) return { error: `unsupported audio type: ${ext}` };
  if (ext !== 'wav') { audio = toWav(audio, ext); ext = 'wav'; }
  const speech = force ? null : speechSeconds(audio);
  if (speech !== null && speech < 0.3) return { error: "Didn't hear any speech: the recording is almost silent. Try again sends it anyway." };
  const projects = projectsWithDescriptions().filter(p => p.name !== 'general')
    .map(p => `${p.name}${p.description ? ` (${p.description})` : ''}`).join('; ');
  if (whisperReady()) {
    // Whisper's prompt is text it reads as "what came before": the vocabulary, then the memo so far.
    const names = projectsWithDescriptions().map(p => p.name).filter(n => n !== 'general').join(', ');
    const hint = `A software developer's voice memo about their projects (${names}). Flutter, Claude, API, endpoint, repo, commit, merge, `
      + `backend, frontend, deploy, feature, WhatsApp, Firebase.${part?.before ? ` ${part.before}` : ''}`;
    const t = Date.now();
    try {
      const text = await whisper(audio, hint);
      if (process.env.DEVOS_VOICE_DEBUG) console.log(`[voice] whisper ${Date.now() - t} ms:`, JSON.stringify(text).slice(0, 120));
      if (text) return { text, usd: 0, engine: 'whisper' };
      if (speech !== null) return { error: "Didn't catch any words in this memo." };
    } catch (e) { console.log(`[voice] whisper failed, trying Gemini: ${(e as Error).message.slice(0, 200)}`); }
  }
  const key = geminiKey();
  if (!key) return { error: 'No Gemini key on the Mac yet. Add it to the Keychain, then tap Try again.' };
  const prompt = `Transcribe this voice memo, in the language spoken. The speaker is a software developer talking about their own projects `
    + `and ideas, often thinking aloud. Keep their words, but where a word could be heard two ways, write the one that fits the sentence `
    + `and software work: "feature" not "future", "deploy" not "the ploy", "API", "endpoint", "repo", "commit", "merge", "backend", `
    + `"frontend", "Flutter", "Claude", "WhatsApp", and so on. Their projects (write a name only if it is actually said): ${projects || 'none listed'}. `
    + (part ? `This audio is one part of a longer memo, cut at a pause, so it may start or end mid-sentence. Transcribe only `
      + `this part, and don't repeat the earlier words. ${part.before ? `The memo so far, for context: «${part.before.slice(-400)}». ` : ''}` : '')
    + `Output only the transcript, with no notes. If no words are spoken, output exactly ${NO_SPEECH}.`;
  const body = (model: string) => JSON.stringify({ contents: [{ role: 'user', parts: [
    { inlineData: { mimeType: MIME[ext], data: audio.toString('base64') } },
    { text: prompt }] }], generationConfig: { temperature: 0, ...(THINKING[model] ? { thinkingConfig: THINKING[model] } : {}) } });
  // Gemini answers 503 "high demand" or 429 at busy times, or sometimes not at all: hedged requests (see HEDGE above);
  // a busy answer starts the next one early. The first answer with words wins and the others are cancelled. An empty
  // answer doesn't win (2026-12-16: gemini-transcribe-1 returned nothing for a clear 10 s part while hydrogen was
  // still working); only when every request comes back empty is the memo wordless.
  const stop = new AbortController();
  const fails: string[] = [];
  let empty = 0;
  let kick: () => void = () => {};
  const one = async (m: string, after: number): Promise<{ j: any; model: string; text: string }> => {
    await new Promise<void>(res => { const t = setTimeout(res, after); const k = kick; kick = () => { k(); clearTimeout(t); res(); }; });
    if (stop.signal.aborted) throw new Error('cancelled');
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(GIVE_UP_MS)]), body: body(m) });
      const j: any = await r.json();
      if (!r.ok) throw new Error(`Gemini ${r.status}: ${j?.error?.message ?? 'error'}`.slice(0, 200));
      const text = (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('').trim();
      if (process.env.DEVOS_VOICE_DEBUG) console.log('[voice raw]', m, JSON.stringify(text).slice(0, 120), j.candidates?.[0]?.finishReason);
      if (!text || text.includes(NO_SPEECH)) { empty++; throw new Error('no words'); }
      return { j, model: m, text };
    } catch (e) {
      if (!stop.signal.aborted) { fails.push(`${m}: ${(e as Error).message}`); const k = kick; kick = () => {}; k(); }   // start the next one now
      throw e;
    }
  };
  let j: any, model: string, text: string;
  try { ({ j, model, text } = await Promise.any(HEDGE.map(([m, after]) => one(m, after)))); }
  catch {
    if (process.env.DEVOS_VOICE_DEBUG) console.log("[voice fails]", fails);
    if (empty) return { error: "Didn't catch any words in this memo." };
    throw new Error((fails.at(-1) ?? "Gemini didn't answer").replace(/^[^:]+: /, '').slice(0, 240));
  }
  finally { stop.abort(); }
  // Cost estimate from Gemini's token counts at the paid list price (free tier: no charge). An estimate, not a bill.
  const u = j.usageMetadata ?? {};
  if (model !== MODEL) console.log(`[voice] ${model} transcribed (${MODEL} was slow or failed)`);
  return { text, engine: model, usd: ((u.promptTokenCount ?? 0) * PRICE.in + ((u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0)) * PRICE.out) / 1e6 };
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
export function startAudioCleanup() { cleanupAudio(); setInterval(cleanupAudio, 6 * 3_600_000).unref(); setInterval(retryFailed, 5 * 60_000).unref(); }

/** Every 5 minutes: memos whose transcription failed for a passing reason (Gemini busy, network) are tried again, up to a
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
