// Attaching files on a real Android (ADR 0045), without touching the developer's DevOS: a second app ("DevOS test",
// dev.devos.devos_phone.test) paired with a second companion on 127.0.0.1:8799. Picks a photo in Android's own photo picker and
// a PDF in its file picker, sends both with a note, and compares what reached the Mac byte by byte. Then a finished build's
// page: pictures of it, of it while reading, and of its full screen (ADR 0046). No Claude calls. Made for an emulator: it puts
// a photo and a PDF on the device, and removes them.
// Needs: an APK built with that applicationId and
// --dart-define=DEVOS_PAIR="devos://pair?host=127.0.0.1&port=8799&token=$TOKEN" (the same TOKEN in the environment).
// Usage: TOKEN=… APK=… DEVICE=emulator-5580 [ONLY=page|files] npx tsx scripts/files-phone-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { TOKEN, APK, DEVICE } = process.env; if (!process.argv[2] || !TOKEN || !APK || !DEVICE) throw new Error('scratch dir, TOKEN, APK and DEVICE required');
const scratch = resolve(process.argv[2]), PORT = 8799, PKG = 'dev.devos.devos_phone.test', SHOTS = `${scratch}/shots`;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(SHOTS, { recursive: true }); mkdirSync(`${scratch}/projects/demo`, { recursive: true });
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE: '/usr/bin/false', DEVOS_STT: 'off', DEVOS_QUIET: '0-24', DEVOS_CHECKS: '0' });
const { makeServer } = await import('../src/server.ts');
const { db, now } = await import('../src/db.ts');
const { emit } = await import('../src/events.ts');
const t = now();
db.prepare("insert into tasks (id, project, prompt, status, created_at, updated_at, branch) values ('f11e5001', 'demo', 'Make the header on the orders page smaller', 'done', ?, ?, 'devos/f11e5001')").run(t, t);
for (let i = 0; i < 60; i++) emit('f11e5001', 'text', { text: `Step ${i}: looked at the orders page and wrote down what is there.` });
const server = makeServer(TOKEN); await new Promise<void>(r => server.listen(PORT, '127.0.0.1', r));

const ADB = `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`;
const adb = (...a: string[]) => execFileSync(ADB, ['-s', DEVICE, ...a], { maxBuffer: 32 << 20, stdio: 'pipe' });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
type Node = { text: string; cls: string; id: string; x: number; y: number };
function screen(): Node[] {
  let xml = '';
  for (let i = 0; !xml.includes('<node'); i++) { if (i > 5) throw new Error("can't read the screen"); xml = adb('exec-out', 'uiautomator dump /sdcard/devos-test-ui.xml >/dev/null 2>&1 && cat /sdcard/devos-test-ui.xml || sleep 1').toString(); }
  return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(m => {
    const get = (k: string) => m[1].match(new RegExp(`(?:^| )${k}="([^"]*)"`))?.[1] ?? '';
    const [x1, y1, x2, y2] = get('bounds').match(/\d+/g)!.map(Number);
    return { text: (get('text') || get('content-desc')).replace(/&#10;/g, '\n').replace(/&amp;/g, '&'), cls: get('class'), id: get('resource-id'), x: (x1 + x2) >> 1, y: (y1 + y2) >> 1 };
  });
}
const shot = (name: string) => writeFileSync(`${SHOTS}/${name}.png`, adb('exec-out', 'screencap', '-p'));
async function waitFor(what: RegExp | ((n: Node) => boolean), ms = 20_000): Promise<Node> {
  const is = typeof what === 'function' ? what : (n: Node) => what.test(n.text);
  for (const end = Date.now() + ms; Date.now() < end; await sleep(400)) { const n = screen().filter(is); if (n.length) return n[0]; }
  shot('timeout'); throw new Error(`waited for ${what}; on screen: ${JSON.stringify(screen().map(n => n.text).filter(Boolean).slice(0, 20))}`);
}
const tap = async (what: Parameters<typeof waitFor>[0], ms?: number) => { const n = await waitFor(what, ms); adb('shell', 'input', 'tap', String(n.x), String(n.y)); await sleep(700); return n; };
const swipe = async (from: number, to: number) => { adb('shell', 'input', 'swipe', '500', String(from), '500', String(to), '250'); await sleep(900); };

const out: string[] = []; const check = (n: string, ok: boolean, d = '') => { out.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(out.at(-1)); };
const photo = `${scratch}/devos-test photo.jpg`, pdf = `${scratch}/devos-test plan.pdf`;
execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', '/System/Library/CoreServices/DefaultDesktop.heic', '--resampleWidth', '3000', '--out', photo], { stdio: 'ignore' });
writeFileSync(pdf, `%PDF-1.4\n${'% a made-up plan\n'.repeat(100_000)}%%EOF\n`);
let failed = '';
try {
  try { adb('uninstall', PKG); } catch {}   // the test app's own leftovers from a run with KEEP=1
  adb('install', '-r', '-g', APK); adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
  adb('push', photo, '/sdcard/Pictures/devos-test-photo.jpg'); adb('push', pdf, '/sdcard/Download/devos-test-plan.pdf');
  for (const f of ['Pictures/devos-test-photo.jpg', 'Download/devos-test-plan.pdf']) adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', `file:///sdcard/${f}`);
  adb('shell', 'am', 'start', '-n', `${PKG}/dev.devos.devos_phone.MainActivity`);
  if ((await waitFor(/^(Pair|Open navigation menu)$/, 60_000)).text === 'Pair') await tap(/^Pair$/);
  if (process.env.ONLY !== 'page') {
  await tap(/^Add$/, 40_000); await sleep(800);
  await tap(n => n.cls === 'android.widget.EditText'); adb('shell', 'input text look%sat%sthese'); await sleep(600);
  await tap(/^Attach photos or files$/); shot('1-choose');
  await tap(/^Photos and videos$/); await sleep(2500); shot('2-photo-picker');
  await tap(n => /^Photo taken|^Media item|icon_thumbnail/.test(`${n.text}${n.id.split('/').pop()}`)); await sleep(600);
  await tap(/^(Add|Done|Select)\b/); const pic = await waitFor(/^Remove .*\.jpg$/); await sleep(800); shot('3-photo-attached');
  check('a photo from the photo picker shows above the box', !!pic);
  await tap(/^Attach photos or files$/); await tap(/^Files$/); await sleep(2500); shot('4-file-picker');
  const file = await tap(/^devos-test-plan\.pdf/); await sleep(1200);
  if (screen().some(n => /^(SELECT|Select|OPEN|Open)$/.test(n.text))) await tap(/^(SELECT|Select|OPEN|Open)$/);
  await waitFor(/^Remove devos-test-plan\.pdf$/); shot('5-both-attached'); check('a PDF from the file picker shows by its name', !!file);
  await tap(/^Send$/);
  let text = ''; for (let i = 0; i < 60 && !text; i++) { await sleep(500); text = (db.prepare("select text from inbox where text like 'look at these%' or text like 'Look at these%'").get() as any)?.text ?? ''; }
  const paths = [...text.matchAll(/^📎 (.*)$/gm)].map(m => m[1]);
  check('the note is on the Mac with both files under its words', paths.length === 2, text.replaceAll(scratch, '…'));
  check('the photo arrived whole', !!paths[0] && readFileSync(paths[0]).equals(readFileSync(photo)), paths[0]?.split('/').pop());
  check('the PDF arrived whole', !!paths[1] && readFileSync(paths[1]).equals(readFileSync(pdf)), paths[1]?.split('/').pop());
  await sleep(1500); shot('6-sent');
  }
  if (process.env.ONLY !== 'files') {

  // The build's page, by its notification's address.
  for (let i = 0; i < 6 && !screen().some(n => n.text === 'Open navigation menu'); i++) { adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await sleep(700); }
  await waitFor(/^Open navigation menu$/, 40_000); await sleep(1500); await tap(/^Open navigation menu$/); await tap(/^All sessions(\n|$)/); await tap(/Make the header on the orders page smaller/); await waitFor(/^Full screen$/); await sleep(800); shot('7-build');
  check('the log is at its end, with the bar and the box', screen().some(n => /Step 59/.test(n.text)) && screen().some(n => n.text === 'Send follow-up'));
  await swipe(700, 1300); await swipe(700, 1300); shot('8-reading');
  check('scrolling up hides both bars', !screen().some(n => n.text === 'Send follow-up' || n.text === 'Back'));
  await tap(/^Full screen$/); shot('9-full'); check('full screen opens from there', screen().some(n => n.text === 'Close full screen'));
  await tap(/^Close full screen$/); await tap(/^To the bottom$/); await sleep(800);
  check('back at the end the bars are there again', screen().some(n => n.text === 'Send follow-up'));
  }
} catch (e) { failed = (e as Error).message; console.log(`STOPPED: ${failed}`); }
for (const f of ['Pictures/devos-test-photo.jpg', 'Download/devos-test-plan.pdf', 'devos-test-ui.xml']) try { adb('shell', 'rm', '-f', `/sdcard/${f}`); } catch {}
if (!process.env.KEEP) try { adb('uninstall', PKG); adb('reverse', '--remove', `tcp:${PORT}`); } catch {}
console.log(`\n${out.filter(r => r.startsWith('PASS')).length}/${out.length} passed${failed ? `, stopped early: ${failed}` : ''}; screenshots in ${SHOTS}`);
process.exit(failed || out.some(r => r.startsWith('FAIL')) ? 1 : 0);
