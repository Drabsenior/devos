// Voice notes: compressed audio from the phone (AAC in .m4a) becomes WAV on the Mac and Whisper on the Mac transcribes it
// (no Gemini since 2026-12-23); a retried upload is one memo, not two; an offline memo's words from the phone are
// transcribed again on the Mac unless corrected there, and are the fallback when the Mac can't. Spoken by the Mac's own
// voice. A few Haiku sorts.
// Usage: npx tsx scripts/voice-test.ts <scratch dir>
import { rmSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
process.env.DEVOS_WHISPER_MODEL ??= new URL('../data/whisper/ggml-large-v3-turbo-q5_0.bin', import.meta.url).pathname;

execFileSync('say', ['-o', `${scratch}/memo.aiff`, 'I want to add a new future to the taxi pay server: a switch so the admin can turn off the driver service fee. Then deploy it.']);
execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac@16000', '-b', '32000', '-c', '1', `${scratch}/memo.aiff`, `${scratch}/memo.m4a`]);

await import('../src/threads.ts');   // its tables: sorting a memo reads the open threads
const { toWav, speechSeconds, speechToText, addVoiceMemo } = await import('../src/voice.ts');
const { addIdeaProject } = await import('../src/ideas.ts');
const { setProjectDescription } = await import('../src/inbox.ts');
addIdeaProject('taxi-pay-server', ''); setProjectDescription('taxi-pay-server', 'Payment backend for a taxi app: driver wallets, fees, withdrawals');

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const m4a = readFileSync(`${scratch}/memo.m4a`), wav = toWav(m4a, 'm4a');
check('AAC is far smaller than WAV', m4a.length * 4 < wav.length, `${m4a.length} vs ${wav.length} bytes`);
check('the Mac turns AAC into WAV it can check for speech', (speechSeconds(wav) ?? 0) > 3, `${speechSeconds(wav)?.toFixed(1)} s of speech`);
const r = await speechToText(m4a, 'm4a');
const text = 'error' in r ? r.error : r.text;
console.log(`  transcript: ${text}`);
check('transcribed from AAC, by Whisper', !('error' in r) && r.engine === 'whisper');
check('the taxi pay server named in it', /taxi ?pay/i.test(text) && /server/i.test(text));
const a = addVoiceMemo(m4a, 'm4a', false, 'phone-rec-1') as any, b = addVoiceMemo(m4a, 'm4a', false, 'phone-rec-1') as any;
check('the same recording uploaded twice is one memo', a.id === b.id);

// Offline memos: the phone's rough words, its small model's "devil is" kind (2026-12-23).
const { db: vdb } = await import('../src/db.ts');
const waitDone = async (id: string) => { for (let i = 0; i < 120; i++) { const x = vdb.prepare('select status from inbox where id = ?').get(id) as any; if (!['transcribing', 'routing'].includes(x.status)) break; await new Promise(res => setTimeout(res, 500)); } return vdb.prepare('select * from inbox where id = ?').get(id) as any; };
const rough = 'I want to add a new future to the taxi page server, a switch so the admin can turn off the drive service feed.';
const u = await waitDone((addVoiceMemo(m4a, 'm4a', false, 'phone-rec-2', false, rough, false) as any).id);
check("the phone's uncorrected words: the Mac transcribes again", u.transcript !== rough && /admin/i.test(u.transcript ?? ''), (u.transcript ?? '').slice(0, 90));
check("the phone's words kept as the fallback", u.phone_text === rough);
const mine = 'Add a switch to taxi-pay-server so the admin can turn off the driver service fee, then deploy.';
const e = await waitDone((addVoiceMemo(m4a, 'm4a', false, 'phone-rec-3', false, mine, true) as any).id);
check('words you corrected on the phone: used as they are', e.transcript === mine);
process.env.DEVOS_STT = 'off';   // the Mac can't transcribe
const f = await waitDone((addVoiceMemo(m4a, 'm4a', false, 'phone-rec-4', false, rough, false) as any).id);
check("Whisper unavailable: the phone's words are used", f.transcript === rough && !f.error, f.error ?? '');

// Typed notes: typos fixed with the developer's context, wording kept, the original saved.
const { addThought } = await import('../src/inbox.ts');
const { db } = await import('../src/db.ts');
const typed = 'Is the functjonality to send critical mesage to sms done in taxi pay server, for exmple withdrawl alerts';
const t = addThought(typed);
for (let i = 0; i < 90; i++) { const r = db.prepare('select status from inbox where id = ?').get(t.id) as any; if (r.status !== 'routing') break; await new Promise(res => setTimeout(res, 1000)); }
const row = db.prepare('select text, transcript from inbox where id = ?').get(t.id) as any;
console.log(`  typed: ${typed}\n  fixed: ${row.text}`);
check('typos fixed', /functionality/.test(row.text) && /message/.test(row.text) && /example/.test(row.text) && /withdrawal/.test(row.text));
check('wording kept, not rewritten', row.text.length < typed.length * 1.2 && /critical/.test(row.text) && /sms|SMS/.test(row.text));
check('the original is kept', row.transcript === typed);

console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
await new Promise(res => setTimeout(res, 15_000));   // let the memo's transcription and sorting finish before exiting
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
