// Voice notes made while the Mac couldn't be reached (2026-12-18): the phone sends the recording with the words it made
// of it (corrected by the developer). The Mac uses those words (no transcription), keeps the recording, and a retried
// upload is still one note. Also: correcting a held memo's words before picking what it becomes doesn't sort it again.
// One small Haiku sort may start in the background (the test ends without waiting for it).
// Usage: npx tsx scripts/phone-voice-test.ts <scratch dir>
import { rmSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
execFileSync('say', ['-o', `${scratch}/memo.aiff`, 'Remember to add a retry to the upload.']);
execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', `${scratch}/memo.aiff`, `${scratch}/memo.wav`]);
const wav = readFileSync(`${scratch}/memo.wav`);

const { addVoiceMemo } = await import('../src/voice.ts');
const { editThought } = await import('../src/inbox.ts');
const { db } = await import('../src/db.ts');
const { DATA } = await import('../src/config.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const row = (id: string) => db.prepare('select * from inbox where id = ?').get(id) as any;

const words = 'Remember to add a retry to the upload (corrected on the phone).';
const a = addVoiceMemo(wav, 'wav', false, 'cid-offline-1', false, words) as any;
check("the phone's words are the note's words", a.text === words && row(a.id).transcript === words, a.text);
check('…used as they are: no transcription on the Mac', a.status === 'routing', a.status);
check('the recording is kept with the note', !!a.audio && existsSync(`${DATA}audio/${a.audio}`), a.audio);
const again = addVoiceMemo(wav, 'wav', false, 'cid-offline-1', false, words) as any;
check('a retried upload (the answer was lost) is the same note, not a second one', again.id === a.id && (db.prepare("select count(*) n from inbox where client_id = 'cid-offline-1'").get() as any).n === 1);
const b = addVoiceMemo(wav, 'wav', false, 'cid-online-1', true) as any;
check('without words from the phone, the Mac transcribes as before', b.status === 'transcribing', b.status);

// A held memo, transcribed and sorted: the developer corrects it and picks at once.
db.prepare("update inbox set status = 'new', text = 'add a retry to the up load', suggestion = '{}' where id = ?").run(b.id);
const e = editThought(b.id, 'Add a retry to the upload', false) as any;
check('correcting it before picking keeps it as it was (not sorted again)', e.text === 'Add a retry to the upload' && e.status === 'new', e.status);
const e2 = editThought(b.id, 'Add a retry to the upload, with backoff') as any;
check('"Check again" sorts it again with the corrected words', row(b.id).status === 'routing' || e2.status === 'routing', row(b.id).status);

console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
