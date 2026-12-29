// The manager on a phone or an emulator (ADR 0034), without touching the developer's DevOS: a second app ("DevOS test",
// dev.devos.devos_phone.test) paired with a second companion on 127.0.0.1:8799, on throwaway projects. Everything is typed and
// tapped on the device: Home and its four tabs, a voice memo that goes on outside the app, the manager's questions, a build
// started and merged from their cards, the lists, another project. No Claude
// calls (manager-standin.ts). Screenshots in <scratch>/shots: look at them, not only at the list.
// Needs: the phone unlocked; an APK built with that applicationId and
// --dart-define=DEVOS_PAIR="devos://pair?host=127.0.0.1&port=8799&token=$TOKEN" (the same TOKEN in the environment).
// Usage: TOKEN=… APK=… [DEVICE=emulator-5554] npx tsx scripts/manager-phone-test.ts <scratch dir>
// SERVE=1 TOKEN=… only runs that companion, to try the Mac app or the phone by hand; Ctrl-C stops it.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { standIn } from './manager-standin.ts';

const { TOKEN, APK, SERVE } = process.env; if (!process.argv[2] || !TOKEN || (!APK && !SERVE)) throw new Error('scratch dir, TOKEN and APK required');
const scratch = resolve(process.argv[2]), home = `${homedir()}/devos-spike-sandbox/manager-phone-${process.pid}`, PORT = 8799, PKG = 'dev.devos.devos_phone.test', SHOTS = `${scratch}/shots`;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(SHOTS, { recursive: true });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
for (const p of ['bakery-app', 'bakery-api']) {
  mkdirSync(`${home}/${p}`, { recursive: true }); git(`${home}/${p}`, 'init', '-q', '-b', 'main'); writeFileSync(`${home}/${p}/README.md`, `${p}\n`);
  git(`${home}/${p}`, 'config', 'user.name', 'Test'); git(`${home}/${p}`, 'config', 'user.email', 'test@localhost'); git(`${home}/${p}`, 'add', '.'); git(`${home}/${p}`, 'commit', '-qm', 'init');
}
standIn(scratch);
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: home, DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects`, DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_STT: 'off', DEVOS_QUIET: '0-24' });
const { db, now, getTask } = await import('../src/db.ts');
const { createIdea, startIdeas } = await import('../src/ideas.ts');
const { startSessions } = await import('../src/session.ts');
const { managerView, startManager } = await import('../src/manager.ts');
const { makeServer } = await import('../src/server.ts');
await import('../src/plans.ts'); await import('../src/threads.ts');
startIdeas(); startSessions(); startManager();
for (const [title, text] of [['Dark mode', 'A dark look for the evening'], ['Loyalty card', 'The tenth loaf is free'], ['Opening hours on the start page', 'Also on holidays']]) createIdea({ project: 'bakery-app', title, text, urgency: 'week' });
createIdea({ project: 'bakery-api', title: 'Nightly backup', text: 'Of the orders', urgency: 'week' });
const done = createIdea({ project: 'bakery-app', title: 'New logo', text: 'The round one', urgency: 'week' }); db.prepare("update ideas set status = 'deployed' where id = ?").run(done.id);
db.prepare(`insert into threads (id, project, title, status, done_text, left_text, first_at, last_at, sessions, ask) values ('aaaa0001', 'bakery-app', 'Faster start of the app', 'open', 'Measured it: 4 seconds', 'Load the pictures later', ?, ?, '[]', '')`).run(now(), now());
const server = makeServer(TOKEN); await new Promise<void>(r => server.listen(PORT, '127.0.0.1', r));
const clean = () => rmSync(home, { recursive: true, force: true });
if (SERVE) { console.log('up'); for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { clean(); process.exit(0); }); await new Promise(() => {}); }

const ADB = `${homedir()}/Library/Android/sdk/platform-tools/adb`;
const DEVICE = process.env.DEVICE ?? execFileSync(ADB, ['devices']).toString().split('\n').slice(1).map(l => l.split('\t')).find(p => p[1] === 'device')?.[0];
if (!DEVICE) { clean(); throw new Error('no phone connected over adb'); }
const adb = (...a: string[]) => execFileSync(ADB, ['-s', DEVICE, ...a], { maxBuffer: 32 << 20, stdio: 'pipe' });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
type Node = { text: string; cls: string; x: number; y: number };
function screen(): Node[] {
  for (let i = 0; ; i++) { try { adb('shell', 'uiautomator', 'dump', '/sdcard/devos-test-ui.xml'); break; } catch (e) { if (i >= 3) throw e; execFileSync('sleep', ['1']); } }
  const unesc = (s: string) => s.replace(/&#10;/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  return [...adb('exec-out', 'cat', '/sdcard/devos-test-ui.xml').toString().matchAll(/<node ([^>]*?)\/?>/g)].map(m => {
    const get = (k: string) => { const v = m[1].match(new RegExp(`(?:^| )${k}=(?:"([^"]*)"|'([^']*)')`)); return v?.[1] ?? v?.[2] ?? ''; };
    const [x1, y1, x2, y2] = get('bounds').match(/\d+/g)!.map(Number);
    return { text: unesc(get('text') || get('content-desc')), cls: get('class'), x: (x1 + x2) >> 1, y: (y1 + y2) >> 1 };
  });
}
/** Only the test app is ever tapped, typed into or photographed: if the developer picks up the phone, the test stops. */
const mustBeOurs = () => { if (adb('shell', 'dumpsys', 'window').toString().match(/mCurrentFocus=Window\{[^}]* ([\w.]+)\//)?.[1] !== PKG) throw new Error('the test app is not in front any more'); };
const shot = (name: string) => { mustBeOurs(); writeFileSync(`${SHOTS}/${name}.png`, adb('exec-out', 'screencap', '-p')); };
const sees = (re: RegExp) => screen().some(n => re.test(n.text));
async function waitFor(re: RegExp, ms = 20_000): Promise<Node> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(400)) { mustBeOurs(); const n = screen().filter(n => re.test(n.text)); if (n.length) return n.at(-1)!; }
  shot('timeout'); throw new Error(`waited for ${re}; on screen: ${JSON.stringify(screen().map(n => n.text).filter(Boolean)).slice(0, 900)}`);
}
const tap = async (re: RegExp, ms?: number) => { const n = await waitFor(re, ms); mustBeOurs(); adb('shell', 'input', 'tap', String(n.x), String(n.y)); await sleep(700); };
const back = async () => { mustBeOurs(); adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await sleep(700); };
const keyboardAway = async () => { if (/mInputShown=true/.test(adb('shell', 'dumpsys', 'input_method').toString())) await back(); };
async function type(text: string) {
  const f = screen().filter(n => n.cls === 'android.widget.EditText').at(-1)!; adb('shell', 'input', 'tap', String(f.x), String(f.y)); await sleep(800);
  mustBeOurs(); adb('shell', `input text '${text.replace(/ /g, '%s')}'`); await sleep(400); adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER'); await sleep(600); await keyboardAway();
}
/** The tabs scroll sideways: bring one into sight, then tap it. */
async function tab(re: RegExp) { for (let i = 0; i < 3 && !sees(re); i++) { const t = await waitFor(/^(Not started|In progress|To merge)/); adb('shell', 'input', 'swipe', String(t.x + 200), String(t.y), String(Math.max(20, t.x - 300)), String(t.y), '200'); await sleep(500); } await tap(re); }

const results: string[] = []; const check = (n: string, ok: boolean, d = '') => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(results.at(-1)); };
const section = (key: string) => managerView('bakery-app').sections.find(s => s.key === key)!.items;
let failed = '';
try {
  adb('install', '-r', APK!); adb('shell', 'pm', 'clear', PKG);   // the test app's own data, from an earlier run
  adb('shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS'); adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
  adb('shell', 'cmd', 'statusbar', 'collapse');
  adb('shell', 'am', 'start', '-n', `${PKG}/dev.devos.devos_phone.MainActivity`); await sleep(3000);
  if ((await waitFor(/^(Pair|Open navigation menu)$/, 40_000)).text === 'Pair') await tap(/^Pair$/);
  await waitFor(/^Open navigation menu$/); await waitFor(/^Sessions$/); shot('1-home');
  check('the app opens on Home: connected, usage, sessions, four tabs', sees(/^Mac\nConnected/) && [/^(\d+\n)?Home\n/, /^(\d+\n)?Notes\n/, /^(\d+\n)?Waiting\n/, /^(\d+\n)?Manager\n/].every(sees));
  await tap(/^(\d+\n)?Notes\n/); await waitFor(/Opening hours/); shot('1b-notes'); check('Notes is one tap away; when each was added, in 12-hour time', sees(/(Just now|min ago) · \d+:\d\d [AP]M/));
  await tap(/^(\d+\n)?Waiting\n/); await waitFor(/^Waiting for you$/); await tap(/^Done/); await waitFor(/New logo/); shot('1c-done'); check('Waiting has what is done on its other side', true);

  // A voice memo, and out of the app: its notification has the time and Stop.
  adb('shell', 'pm', 'grant', PKG, 'android.permission.RECORD_AUDIO');
  await tap(/^(\d+\n)?Home\n/); await tap(/^Add$/); await tap(/^Record$/); await waitFor(/^Listening/); await sleep(3500);
  adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await sleep(1000);
  const note = () => { const all = adb('shell', 'dumpsys', 'notification', '--noredact').toString(); return all.split(/(?=NotificationRecord\()/).find(x => x.includes(`pkg=${PKG} `) && /android\.title=String \(Recording\)/.test(x)) ?? ''; };
  const outside = note();
  check('outside the app the recording shows: what it is for, the time running, Stop', /android\.text=String \(A new note\)/.test(outside) && /showChronometer=Boolean \(true\)/.test(outside) && /"Stop"/.test(outside), outside.match(/flags=\S+/)?.[0]);
  adb('shell', 'cmd', 'statusbar', 'expand-notifications'); await sleep(1500); writeFileSync(`${SHOTS}/1d-outside.png`, adb('exec-out', 'screencap', '-p'));
  // The running clock keeps uiautomator from reading the shade: STOP_AT="306,1290" taps the button where the screenshot shows it, else what it sends is sent.
  if (process.env.STOP_AT) adb('shell', 'input', 'tap', ...process.env.STOP_AT.split(','));
  else { adb('shell', 'cmd', 'statusbar', 'collapse'); adb('shell', 'am', 'start', '-a', 'devos.STOP_MEMO', '-n', `${PKG}/dev.devos.devos_phone.MainActivity`); }
  await sleep(2500);
  shot('1e-stopped'); check('its Stop ends the memo and brings DevOS back; the notification is gone', !note() && !sees(/^Listening/));
  await tap(/^Discard$/); await sleep(800); if (!sees(/^Open navigation menu$/)) await back();   // nothing was said in it
  await waitFor(/^Open navigation menu$/);

  await tap(/^(\d+\n)?Manager\n/); await waitFor(/^Not started/); shot('1f-manager');
  check('the manager is a tab: the chat, the questions, the lists', sees(/^What isn't merged\?$/) && sees(/^bakery-ap[ip]\. Change project$/));
  if (sees(/^bakery-api\. Change project$/)) { await tap(/Change project$/); shot('2-projects'); await tap(/^bakery-app\n/); }
  await waitFor(/^bakery-app\. Change project$/); await waitFor(/^Not started 3/);
  await tap(/^What isn't merged\?$/); await waitFor(/Waiting to be merged: nothing/); shot('3-question');
  check('a ready-made question is answered in the chat', true);

  await type('Build a page with the bread of the day'); await waitFor(/^Build$/); shot('4-build-card');
  check('told to build: the card, with the project and the instructions', sees(/Ready to build/) && sees(/In bakery-app/) && sees(/check it on a small phone/) && !section('in_progress').some(i => i.task_id));
  await tap(/^Build$/); await waitFor(/is built/, 30_000); await sleep(600); shot('5-built');
  const built = section('to_merge')[0]; check('one tap builds it, and the chat says when it is done', built?.title === 'A page with the bread of the day', built?.title);
  await tab(/^To merge 1/); await waitFor(/bread of the day/); shot('6-to-merge'); check('it is in the list, with Review', sees(/^Review$/));
  await tap(/^Review$/); await waitFor(/work\.txt/); shot('7-changes'); await back(); check('Back from the changes is the manager again', sees(/^(In progress|To merge)/));
  for (let i = 0; i < 2 && !sees(/^Chat/); i++) { const t = await waitFor(/^(In progress|To merge)/); adb('shell', 'input', 'swipe', '400', String(t.y), '1200', String(t.y), '200'); await sleep(500); }
  await tap(/^Chat/); await tap(/^Merge it$/); await tap(/^Send$/); await waitFor(/^Merge$/); shot('8-merge-card');
  check('Merge it: the card, and nothing merged yet', sees(/Ready to merge/) && sees(/1 file changed/) && !existsSync(`${home}/bakery-app/work.txt`));
  await tap(/^Merge$/); await waitFor(/Merged into main/, 30_000); shot('9-merged');
  check('one tap merges it', existsSync(`${home}/bakery-app/work.txt`) && getTask(built.task_id!)!.status === 'merged' && section('done').some(i => i.id === built.id));

  await tap(/Change project$/); await waitFor(/^Which project\?$/); shot('10-projects'); await tap(/^bakery-api\n/);
  await waitFor(/^The manager of bakery-api$/); await waitFor(/^Not started 1/); shot('11-other-project'); check('another project has its own chat and list', !sees(/Merged into main/));
  await back(); await waitFor(/^Sessions$/); shot('12-home'); check('Back leads Home, with the merged build among the sessions', sees(/Merged · /));
} catch (e) { failed = (e as Error).message; console.log(`FAIL  ${failed}`); }
finally { try { adb('reverse', '--remove', `tcp:${PORT}`); adb('shell', 'am', 'force-stop', PKG); } catch { /* gone */ } clean(); server.close(); }
console.log(`\n${results.filter(r => r.startsWith('PASS')).length}/${results.length} passed${failed ? ', stopped early' : ''}. Screenshots: ${SHOTS}`);
process.exit(!failed && results.every(r => r.startsWith('PASS')) ? 0 : 1);
