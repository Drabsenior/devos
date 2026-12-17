// Voice memos streamed while you talk (voicelive.ts). Feeds a real recording as 2 s pieces at real speed and measures
// the wait after "stop", against transcribing the whole memo at once. Uses Whisper when installed, else Gemini (a few cents
// at most), and the router.
// Usage: npx tsx scripts/voicelive-test.ts <scratch dir> <a memo: m4a or wav>
import { rmSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const [root, memo] = process.argv.slice(2); if (!root || !memo) throw new Error('usage: <scratch dir> <memo>');
rmSync(root, { recursive: true, force: true }); process.env.DEVOS_DATA = `${root}/data/`;
// The Whisper model lives in the real data folder (too big to copy); without it, Gemini transcribes.
process.env.DEVOS_WHISPER_MODEL ??= new URL('../data/whisper/ggml-large-v3-turbo-q5_0.bin', import.meta.url).pathname;
const { db } = await import('../src/db.ts');
const { startLive, addPcm, endLive, quietCut, wavOf, expireStale } = await import('../src/voicelive.ts');
const { addVoiceMemo, speechToText } = await import('../src/voice.ts');

const results: string[] = [];
const check = (name: string, ok: boolean, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
const item = (id: string) => db.prepare('select * from inbox where id = ?').get(id) as any;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const BPS = 32000;

// 1. The cut falls in a pause: 9.6 s of tone, 0.4 s of silence, then tone.
const tone = (s: number) => { const b = Buffer.alloc(Math.round(s * BPS)); for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i / 5)), i * 2); return b; };
const synth = Buffer.concat([tone(9.6), Buffer.alloc(0.4 * BPS), tone(4)]);
const at = quietCut(synth, 0) / BPS;
check('cut lands in the pause', at > 9.6 && at < 10.0, `${at.toFixed(2)} s`);

// 2. Pieces in order: a repeat is fine, a gap is refused, an end with the wrong count is refused.
const a = startLive('test0001', true, false) as any;
check('start makes a held "recording" item', a.status === 'recording' && a.hold === 1);
check('same cid is the same memo', (startLive('test0001', true, false) as any).id === a.id);
check('piece 0 taken', 'ok' in addPcm(a.id, 0, Buffer.alloc(BPS)));
check('repeat of piece 0 is fine', 'ok' in addPcm(a.id, 0, Buffer.alloc(BPS)));
check('gap refused', (addPcm(a.id, 2, Buffer.alloc(BPS)) as any).status === 409);
check('end with wrong count refused', (endLive(a.id, 5) as any).status === 409);

// 3. The stream broke: the whole recording sent the old way takes the item over.
const pcm = execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', memo, `${root}/m.wav`]) && readFileSync(`${root}/m.wav`);
const data = pcm.subarray(pcm.indexOf('data') + 8);   // afconvert adds other chunks before the samples
const whole = wavOf(data);
const t0 = Date.now();
const back = addVoiceMemo(whole, 'wav', false, 'test0001', true) as any;
check('whole recording takes the live item over', back.id === a.id && back.audio === `${a.id}.wav`);
while (['transcribing', 'recording'].includes(item(a.id).status) && Date.now() - t0 < 180_000) await sleep(250);
const wholeMs = Date.now() - t0;
check('…and is transcribed', item(a.id).text.length > 20, `${(wholeMs / 1000).toFixed(1)} s`);
const wholeText = item(a.id).text as string;

// 4. Streamed at real speed: how long after "stop" until the words are done.
const b = startLive('test0002', true, false) as any;
const PIECE = 2 * BPS; let seq = 0, seen = '';
for (let off = 0; off < data.length; off += PIECE) {
  await sleep(2000);
  const r = addPcm(b.id, seq++, data.subarray(off, Math.min(data.length, off + PIECE - (PIECE % 2))));
  if (!('ok' in r)) check(`piece ${seq - 1}`, false, r.error);
  const tx = item(b.id).text as string; if (tx !== seen) { seen = tx; console.log(`  ${(off / BPS).toFixed(0)} s in: ${tx.slice(-70)}`); }
}
const t1 = Date.now();
const e = endLive(b.id, seq) as any;
check('end accepted', !!e.item);
while (['transcribing', 'recording'].includes(item(b.id).status) && Date.now() - t1 < 180_000) await sleep(100);
const liveMs = Date.now() - t1;
const liveText = item(b.id).text as string;
check('streamed memo transcribed', liveText.length > 20 && item(b.id).status !== 'new', `${(liveMs / 1000).toFixed(1)} s after stop, status ${item(b.id).status}`);
check('audio kept', item(b.id).audio === `${b.id}.wav`);
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
const wl = words(liveText), ww = new Set(words(wholeText));
const overlap = wl.filter(w => ww.has(w)).length / Math.max(1, wl.length);
check('streamed words match the whole-memo words', overlap > 0.8, `${Math.round(overlap * 100)}% shared; ${wl.length} vs ${ww.size} distinct`);
console.log(`\n  whole:    ${wholeText}\n  streamed: ${liveText}\n`);

// 4b. A stream that stops halfway (the app closed, the link dropped): what arrived is kept and transcribed, marked partial.
const c = startLive('test0003', true, false) as any;
for (let off = 0, n = 0; off < 10 * BPS; off += PIECE, n++) addPcm(c.id, n, data.subarray(off, off + PIECE));
expireStale(Date.now() + 3 * 60_000);
const t3 = Date.now();
while (['transcribing', 'recording'].includes(item(c.id).status) && Date.now() - t3 < 120_000) await sleep(100);
check('a stream cut off halfway keeps what arrived', item(c.id).partial === 1 && item(c.id).audio === `${c.id}.wav` && item(c.id).text.length > 10, `"${String(item(c.id).text).slice(0, 60)}"`);
const whole2 = addVoiceMemo(whole, 'wav', false, 'test0003', true) as any;
check('…and the whole recording, arriving later, takes it over', whole2.id === c.id && item(c.id).partial === 0);

// 5. The whole memo at once, for comparison.
const t2 = Date.now();
try { const r = await speechToText(whole, 'wav'); console.log(`  whole memo at once: ${((Date.now() - t2) / 1000).toFixed(1)} s ${'error' in r ? r.error : r.engine}`); }
catch (e) { console.log(`  whole memo at once failed: ${(e as Error).message.slice(0, 120)}`); }

console.log(results.join('\n'));
const failed = results.filter(x => x.startsWith('FAIL')).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
