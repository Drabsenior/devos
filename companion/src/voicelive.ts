// Voice memos streamed while you talk (asked 2026-12-16): the phone sends raw 16 kHz mono 16-bit PCM in pieces of about
// 2 s. Every ~10 s of audio is cut at the quietest moment between 8 and 12 s (a pause, so no word is split) and turned
// into text while the recording goes on, and the words appear on the phone as they come. With Whisper, the whole memo
// is transcribed once more at the end for the final words (see finish); with only Gemini, the parts are joined. If anything breaks (a lost piece, a part Gemini can't do), the whole recording is transcribed at
// once the old way: the phone also keeps the full recording and sends it if the stream didn't get through.
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { db, now } from './db.ts';
import { emit } from './events.ts';
import { route } from './inbox.ts';
import { AUDIO_DIR, keepAudio, onlyStock, set, speechSeconds, speechToText, transcribe, whisperReady } from './voice.ts';

const RATE = 16000, BPS = 2 * RATE;   // bytes per second
const MIN_CUT = 8 * BPS, AIM = 10 * BPS, MAX_CUT = 12 * BPS;
const MAX_BYTES = 6 * 60 * BPS;
const STALE_MS = 2 * 60_000;

type Piece = Promise<{ text: string; usd: number }>;
type Live = { id: string; chunks: Buffer[]; total: number; seq: number; cut: number; pieces: Piece[]; done: string[];
  failed: boolean; ended: boolean; last: number };
const lives = new Map<string, Live>();

export function wavOf(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(BPS, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const pcmOf = (l: Live) => { if (l.chunks.length > 1) l.chunks = [Buffer.concat(l.chunks)]; return l.chunks[0] ?? Buffer.alloc(0); };

/** Where to cut: the middle of the quietest 200 ms between MIN_CUT and the end of what's here (at most MAX_CUT). */
export function quietCut(pcm: Buffer, from: number): number {
  const frame = BPS / 50, win = 10;   // 20 ms frames, 200 ms window
  const end = Math.min(pcm.length, from + MAX_CUT);
  const energy: number[] = [];
  for (let i = from + MIN_CUT; i + frame <= end; i += frame) {
    let sum = 0; for (let j = i; j < i + frame; j += 2) { const v = pcm.readInt16LE(j); sum += v * v; }
    energy.push(sum);
  }
  let best = -1, bestAt = from + AIM, acc = 0;
  for (let k = 0; k < energy.length; k++) {
    acc += energy[k]; if (k >= win) acc -= energy[k - win];
    if (k >= win - 1 && (best < 0 || acc < best)) { best = acc; bestAt = from + MIN_CUT + (k - win / 2 + 1) * frame; }
  }
  return bestAt - (bestAt % 2);
}

function piece(l: Live, from: number, to: number) {
  const wav = wavOf(pcmOf(l).subarray(from, to));
  const i = l.pieces.length;
  const before = Promise.all(l.pieces.slice(Math.max(0, i - 1)).map(p => p.catch(() => ({ text: '', usd: 0 }))));
  const p: Piece = (async () => {
    const speech = speechSeconds(wav);
    if (speech !== null && speech < 0.3) return { text: '', usd: 0 };   // a pause between thoughts
    // Context from the part before helps with words cut at the edge, but don't wait long for it.
    const prev = await Promise.race([before, new Promise<{ text: string }[]>(r => setTimeout(() => r([]), 4_000))]);
    const r = await speechToText(wav, 'wav', true, { before: [...l.done.slice(0, Math.max(0, i - 1)).filter(Boolean), ...prev.map(x => x.text)].join(' ') });
    if (process.env.DEVOS_VOICE_DEBUG) console.log(`[voice] part ${i} ${(from / BPS).toFixed(1)}-${(to / BPS).toFixed(1)} s, speech ${speech?.toFixed(1)} s:`, JSON.stringify(r).slice(0, 160));
    if ('error' in r) return { text: '', usd: 0 };   // "no words in this part"
    return r;
  })();
  l.pieces.push(p);
  p.then(r => { l.done[i] = r.text; show(l); }, () => { l.failed = true; });
}

/** The words so far, in order, up to the first part still being worked on. */
function show(l: Live) {
  if (l.ended && whisperReady()) return;   // the final words are on their way: a late preview part mustn't replace them
  const words: string[] = [];
  for (let i = 0; i < l.pieces.length && l.done[i] !== undefined; i++) if (l.done[i]) words.push(l.done[i]);
  set(l.id, { text: words.join(' ') });
}

/** A new streamed memo: an inbox item with status "recording". The same cid twice is the same memo. */
export function startLive(cid: string, hold: boolean, ask: boolean) {
  const seen = db.prepare('select * from inbox where client_id = ?').get(cid) as { id: string } | undefined;
  if (seen) return seen;
  const id = randomBytes(4).toString('hex'), at = now();
  db.prepare('insert into inbox (id, text, source, status, ask, hold, client_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, '', 'voice', 'recording', ask ? 1 : 0, hold ? 1 : 0, cid, at, at);
  lives.set(id, { id, chunks: [], total: 0, seq: 0, cut: 0, pieces: [], done: [], failed: false, ended: false, last: Date.now() });
  const item = db.prepare('select * from inbox where id = ?').get(id);
  emit(null, 'inbox', item);
  return item;
}

/** Cancelled while it was recorded: its stream is forgotten. */
function dismissed(id: string): boolean {
  const it = db.prepare('select status from inbox where id = ?').get(id) as { status: string } | undefined;
  if (it?.status !== 'dismissed') return false;
  dropLive(id); return true;
}

/** One piece of audio, in order. A repeat of a piece already here is fine; a gap is refused (the phone then sends the
 *  whole recording instead). */
export function addPcm(id: string, seq: number, pcm: Buffer): { ok: true } | { error: string; status: number } {
  const l = lives.get(id);
  if (!l || l.ended || dismissed(id)) return { error: 'this recording is no longer streaming', status: 404 };
  if (seq < l.seq) return { ok: true };
  if (seq > l.seq) return { error: `missing piece ${l.seq}`, status: 409 };
  if (pcm.length % 2 || l.total + pcm.length > MAX_BYTES) return { error: 'bad or too long audio', status: 422 };
  l.chunks.push(pcm); l.total += pcm.length; l.seq++; l.last = Date.now();
  if (l.total - l.cut >= MAX_CUT) { const at = quietCut(pcmOf(l), l.cut); piece(l, l.cut, at); l.cut = at; }
  return { ok: true };
}

/** The recording ended after `pieces` pieces: keep the audio, transcribe what's left, put it together, route it. */
export function endLive(id: string, pieces: number): { item: unknown } | { error: string; status: number } {
  const l = lives.get(id);
  if (!l || dismissed(id)) return { error: 'this recording is no longer streaming', status: 404 };
  if (pieces !== l.seq) return { error: `the Mac has ${l.seq} of ${pieces} pieces`, status: 409 };
  if (l.ended) return { item: db.prepare('select * from inbox where id = ?').get(id) };
  l.ended = true;
  const pcm = pcmOf(l);
  if (pcm.length < BPS / 2) { lives.delete(id); set(id, { status: 'new', error: 'The recording is empty.' }); return { item: db.prepare('select * from inbox where id = ?').get(id) }; }
  keepAudio(`${id}.wav`, wavOf(pcm));
  set(id, { audio: `${id}.wav`, status: 'transcribing', error: null });
  if (pcm.length > l.cut && !whisperReady()) piece(l, l.cut, pcm.length);   // with Whisper, the whole memo is next anyway
  void finish(l);
  return { item: db.prepare('select * from inbox where id = ?').get(id) };
}

async function finish(l: Live) {
  // With Whisper on the Mac, the parts are only the live preview: the whole memo at once is about as fast (43 s of
  // speech: 3.6 s whole vs 3.3 s for the last part, 2026-12-16) and more exact (a part loses its context and can drop
  // its first words). The preview stays on screen until the final words replace it.
  if (whisperReady()) {
    lives.delete(l.id);   // a preview part still running finishes first (Whisper runs one at a time), then the whole
    return transcribe(l.id);
  }
  const results = await Promise.allSettled(l.pieces);
  lives.delete(l.id);
  if (results.some(r => r.status === 'rejected')) { console.log(`[voice] a part of ${l.id} failed: transcribing it whole`); return transcribe(l.id); }
  const ok = results.map(r => (r as PromiseFulfilledResult<{ text: string; usd: number }>).value);
  const text = ok.map(r => r.text).filter(Boolean).join(' ').trim();
  if (!text) return set(l.id, { status: 'new', text: '', error: "Didn't catch any words in this memo." });
  set(l.id, { text, transcript: text, status: 'routing', gemini_usd: ok.reduce((a, r) => a + r.usd, 0) });
  await route(l.id);
}

/** A memo now sent whole (the stream broke): forget its stream. */
export function dropLive(id: string) { const l = lives.get(id); if (l) { l.ended = true; lives.delete(id); } }

/** Streams that stopped arriving: say so. The phone sends the whole recording when it can, which takes the item over. */
export function expireStale(nowMs = Date.now()) {
  for (const l of lives.values()) {
    if (l.ended || nowMs - l.last < STALE_MS) continue;
    lives.delete(l.id);
    const st = (db.prepare('select status from inbox where id = ?').get(l.id) as { status: string } | undefined)?.status;
    if (st !== 'recording') continue;
    // What arrived is kept and transcribed, marked partial (2026-12-17: a memo cut off mid-stream was lost whole). If
    // the phone still has the whole recording, it takes the item over when it arrives (addVoiceMemo).
    const pcm = pcmOf(l);
    if (pcm.length >= BPS) {
      keepAudio(`${l.id}.wav`, wavOf(pcm));
      set(l.id, { audio: `${l.id}.wav`, partial: 1 });
      void transcribe(l.id);
    } else {
      set(l.id, { status: 'new', error: "This memo didn't arrive. If your phone still has it, it's sent when the Mac answers; otherwise dismiss it." });
    }
  }
}
setInterval(() => expireStale(), 30_000).unref();

/** The companion stops: what arrived of a memo being streamed goes to the disk, for [recoverUnfinished] to go on with. */
export function saveLives() {
  for (const l of lives.values()) {
    if (l.ended || l.total < BPS || dismissed(l.id)) continue;
    keepAudio(`${l.id}.wav`, wavOf(pcmOf(l)));
    set(l.id, { audio: `${l.id}.wav`, partial: 1 });
  }
}

/** At the start: what the last companion was still recording, transcribing or sorting goes on from there. Nobody else works
 *  on it any more, and until 2026-12-30 it showed a spinner for good (a restart in the middle of a memo, one day old). */
export async function recoverUnfinished() {
  const left = db.prepare("select id, status, text, audio from inbox where status in ('recording', 'transcribing', 'routing') order by created_at").all() as { id: string; status: string; text: string; audio: string | null }[];
  for (const m of left) {
    if (lives.has(m.id)) continue;   // one that has started since
    const words = m.text.trim() && !onlyStock(m.text);
    console.log(`[voice] ${m.id}: was ${m.status} when DevOS stopped, ${m.status !== 'routing' && m.audio ? 'transcribing its recording' : words ? 'sorting its words' : 'nothing of it is here'}`);
    if (m.status !== 'routing' && m.audio && existsSync(`${AUDIO_DIR}${m.audio}`)) await transcribe(m.id);
    // Only the words heard so far are here. The whole recording still takes over, if the phone has it (addVoiceMemo).
    else if (words) { if (m.status !== 'routing') set(m.id, { partial: 1 }); await route(m.id); }
    else set(m.id, { status: 'new', text: '', error: "This memo didn't arrive: DevOS restarted while it was being recorded. If your phone still has it, it's sent when the Mac answers; otherwise dismiss it." });
  }
}
