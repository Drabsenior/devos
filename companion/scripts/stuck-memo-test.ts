// A voice memo never spins for good, and silence isn't written down as "Thank you." (2026-12-30). What a restart cut off goes
// on at the next start, Cancel works while a memo is recorded, sorting that gets no answer ends, and the words Whisper makes
// up for silence are left out. Whisper and the sorter are small stand-in programs. No Claude calls; about 5 s.
// Usage: npx tsx scripts/stuck-memo-test.ts <scratch dir>      (REAL=<a memo.wav> also runs the real Whisper on it, with silence around it)
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]), real = process.env.REAL;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
// The sorter: files it under demo at once; words with "hang" never get an answer.
writeFileSync(`${scratch}/claude`, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const say = o => process.stdout.write(JSON.stringify(o) + '\\n'), id = 's' + process.pid;
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') return say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  if (m.type !== 'user' || /please hang/.test(l)) return;
  say({ type: 'system', subtype: 'init', session_id: id, model: 'stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
  say({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1, total_cost_usd: 0, session_id: id, structured_output: {
    decision: 'idea', project: 'demo', task_id: '', title: 'T', confidence: 0.9, reason: 'r', duplicate_of: '', urgency: 'week', kind: 'fix', answer_now: false, new_name: '', based_on: '', clean_text: '' } }); process.exit(0);
});
`);
// Whisper: says what's in the file "said", after 0.3 s.
writeFileSync(`${scratch}/whisper`, `#!/bin/sh\nsleep 0.3\ncat '${scratch}/said'\n`);
for (const f of ['claude', 'whisper']) chmodSync(`${scratch}/${f}`, 0o755);
writeFileSync(`${scratch}/model.bin`, ''); truncateSync(`${scratch}/model.bin`, 101e6);   // only its size is looked at
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects`, DEVOS_QUIET: '0-24', DEVOS_ROUTE_MS: '1500' });
if (real) process.env.DEVOS_WHISPER_MODEL = new URL('../data/whisper/ggml-large-v3-turbo-q5_0.bin', import.meta.url).pathname;
else Object.assign(process.env, { DEVOS_WHISPER_BIN: `${scratch}/whisper`, DEVOS_WHISPER_MODEL: `${scratch}/model.bin` });
const { db, now } = await import('../src/db.ts');
const { act, addThought, listInbox } = await import('../src/inbox.ts');
const { addVoiceMemo, onlyStock, speechToText, speechSeconds, withoutSilentEnds, AUDIO_DIR } = await import('../src/voice.ts');
const { addPcm, endLive, expireStale, recoverUnfinished, saveLives, startLive, wavOf } = await import('../src/voicelive.ts');
await import('../src/threads.ts'); await import('../src/chat.ts');   // their tables

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const it = (id: string) => db.prepare('select * from inbox where id = ?').get(id) as any;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (id: string, s: string) => { const end = Date.now() + 8_000; while (Date.now() < end && it(id).status !== s) await sleep(50); return it(id).status === s; };
const says = (t: string) => writeFileSync(`${scratch}/said`, t);
const tone = (s: number, vol = 6000) => { const b = Buffer.alloc(Math.round(s * 16000) * 2); for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(vol * Math.sin(i / 5)), i * 2); return b; };
const quiet = (s: number) => tone(s, 20);
/** An item as an earlier companion left it. */
const left = (id: string, status: string, text = '', audio: string | null = null, cid: string | null = null) => { const at = now();
  db.prepare("insert into inbox (id, text, source, status, audio, client_id, created_at, updated_at) values (?, ?, 'voice', ?, ?, ?, ?, ?)").run(id, text, status, audio, cid, at, at); };

if (real) {
  const b = readFileSync(real), pcm = b.subarray(b.indexOf('data') + 8), plain = await speechToText(b, 'wav') as any;
  const padded = await speechToText(wavOf(Buffer.concat([quiet(8), pcm, quiet(9)])), 'wav') as any;
  console.log(`  as recorded: ${plain.text}\n  silence around it: ${padded.text}`);
  check('silence around a real memo adds no "Thank you."', !!padded.text && !/thank/i.test(padded.text));
  process.exit(checks.some(c => c.startsWith('FAIL')) ? 1 : 0);
}

// 1. The silence at the ends goes, the sound stays.
const cut = withoutSilentEnds(wavOf(Buffer.concat([quiet(5), tone(2), quiet(3), tone(1), quiet(9)])));
const len = (cut.length - 44) / 32000;
check('silent ends are cut, a pause in the middle stays', Math.abs(len - 7) < 0.1 && Math.abs(speechSeconds(cut)! - 3) < 0.1, `${len.toFixed(2)} s`);
check('…its header says its new length', cut.readUInt32LE(40) === cut.length - 44 && cut.readUInt32LE(4) === cut.length - 8);
const whole = wavOf(tone(3));
check('nothing silent, or nothing but silence: as it was', withoutSilentEnds(whole) === whole && withoutSilentEnds(Buffer.alloc(99)).length === 99 && (w => withoutSilentEnds(w) === w)(wavOf(quiet(3))));
check('stock words alone, not in a sentence', onlyStock('Thank you. Thank you.') && onlyStock('Thanks for watching!') && !onlyStock('Thank you. Fix the login.') && !onlyStock('thank you page is broken') && !onlyStock(''));

// 2. "Thank you." for noise is no note; into a chat it can be a real answer.
says('*knocking* Thank you. Thank you.');
const noise = addVoiceMemo(wavOf(tone(8)), 'wav') as any;
check('noise: no words, and it says so', await until(noise.id, 'new') && it(noise.id).text === '' && /Didn't catch any words/.test(it(noise.id).error), it(noise.id).error);
const offline = addVoiceMemo(wavOf(tone(8)), 'wav', false, null, false, 'Thank you.') as any;
check('…also when the phone heard the same, offline', await until(offline.id, 'new') && it(offline.id).text === '', it(offline.id).text);
check('a short "thank you" said into a chat stays', (await speechToText(wavOf(tone(1.5)), 'wav') as any).text === 'Thank you. Thank you.');
check('…"Try again" keeps what was heard', (await speechToText(wavOf(tone(8)), 'wav', true, undefined, true) as any).text === 'Thank you. Thank you.');

// 3. Cancel while it's recorded: gone, and it doesn't come back.
says('Fix the login page.');
const c = startLive('cancel01', true, false) as any; addPcm(c.id, 0, tone(2));
act(c.id, { action: 'dismiss' });
check('cancelled while recorded: dismissed', it(c.id).status === 'dismissed' && !listInbox().some(x => x.id === c.id));
check('…its late pieces and end are refused', (addPcm(c.id, 1, tone(2)) as any).status === 404 && (endLive(c.id, 1) as any).status === 404);
expireStale(Date.now() + 5 * 60_000); await sleep(600);
check('…and it stays gone', it(c.id).status === 'dismissed' && !it(c.id).audio);
const d = addVoiceMemo(wavOf(tone(3)), 'wav') as any; act(d.id, { action: 'dismiss' }); await sleep(900);
check('dismissed while it is turned into words: stays gone', it(d.id).status === 'dismissed', it(d.id).status);

// 4. The companion stops in the middle of a memo: what arrived is on the disk.
const s = startLive('stop0001', true, false) as any; addPcm(s.id, 0, tone(3)); saveLives();
check('stopped while recording: what arrived is kept', it(s.id).partial === 1 && existsSync(`${AUDIO_DIR}${s.id}.wav`) && it(s.id).status === 'recording');

// 5. The next start: every way a restart can leave a memo.
expireStale(Date.now() + 5 * 60_000); await until(s.id, 'new');   // (the stand-in for the old process: its stream is gone from memory)
db.prepare("update inbox set status = 'recording', text = '' where id = ?").run(s.id);
left('00000001', 'recording', 'Thank you. Thank you.', null, 'phone001');   // the one that spun for a day
left('00000002', 'recording', 'the words heard so far');
writeFileSync(`${AUDIO_DIR}00000003.wav`, wavOf(tone(3))); left('00000003', 'transcribing', '', '00000003.wav');
left('00000004', 'routing', 'was being sorted');
await recoverUnfinished();
check('nothing of it here: it says so, and can be dismissed', it('00000001').status === 'new' && it('00000001').text === '' && /didn't arrive/.test(it('00000001').error));
check('only its words are here: they are kept, marked as a part', it('00000002').status === 'filed' && it('00000002').partial === 1 && it('00000002').text === 'the words heard so far');
check('its recording is here: turned into words', it('00000003').status === 'filed' && it('00000003').text === 'Fix the login page.', it('00000003').status);
check('it was being sorted: sorted', it('00000004').status === 'filed');
check('what was saved when it stopped: turned into words', it(s.id).text === 'Fix the login page.' && it(s.id).status === 'new' && it(s.id).hold === 1, it(s.id).status);
check('nothing spins', !listInbox().some(x => ['recording', 'transcribing', 'routing'].includes(x.status)));
addVoiceMemo(wavOf(tone(4)), 'wav', false, 'phone001');
check('the phone still had the whole recording: it takes over', await until('00000001', 'filed') && it('00000001').text === 'Fix the login page.', it('00000001').status);

// 6. The sorter never answers.
const h = addThought('please hang');
check('sorting without an answer ends, with a reason', await until(h.id, 'new') && /took too long/.test(it(h.id).error), it(h.id).error);

const bad = checks.filter(x => x.startsWith('FAIL')).length;
console.log(`\n${checks.length - bad}/${checks.length} passed`); process.exit(bad ? 1 : 0);
