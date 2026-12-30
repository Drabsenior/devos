// "Full access" on the real phone (asked 2026-12-23, ADR 0018), without touching the developer's DevOS: a second app
// ("DevOS test", dev.devos.devos_phone.test) paired with a second server on 127.0.0.1:8799, over the adb cable or
// wireless link (adb reverse), on throwaway projects. Everything is typed and tapped on the phone.
// Needs: the phone unlocked; an APK built with that applicationId and
// --dart-define=DEVOS_PAIR="devos://pair?host=127.0.0.1&port=8799&token=$TOKEN" (the same TOKEN in the environment).
// Usage: TOKEN=… APK=… npx tsx scripts/access-phone-test.ts <scratch dir>   About twelve small Haiku turns.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { makeRepos, linkRepos, SECRET_VALUE } from './access-repos.ts';
const scratch = process.argv[2], { TOKEN, APK } = process.env; if (!scratch || !TOKEN || !APK) throw new Error('scratch dir, TOKEN and APK required');
const PKG = 'dev.devos.devos_phone.test', PORT = 8799;
const { FE, ORIGIN, git, clean } = makeRepos(scratch, `access-phone-${process.pid}`);
const SHOTS = `${scratch}/shots`; mkdirSync(SHOTS, { recursive: true });
await linkRepos(FE, FE.replace('shop-frontend', 'shop-api'));
const { makeServer } = await import('../src/server.ts');
const { createIdea, getIdea } = await import('../src/ideas.ts');
const { chatView } = await import('../src/chat.ts');
const { db } = await import('../src/db.ts');
const server = makeServer(TOKEN); await new Promise<void>(r => server.listen(PORT, '127.0.0.1', r));

const ADB = `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`;
const DEVICE = execFileSync(ADB, ['devices']).toString().split('\n').slice(1).map(l => l.split('\t')).find(p => p[1] === 'device')?.[0];
if (!DEVICE) throw new Error('no phone connected over adb');
const adb = (...a: string[]) => execFileSync(ADB, ['-s', DEVICE, ...a], { maxBuffer: 32 << 20, stdio: 'pipe' });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const t0 = Date.now(); const say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${s}`);
type Node = { text: string; cls: string; checked: boolean; x: number; y: number };
function screen(): Node[] {
  for (let i = 0; ; i++) { try { adb('shell', 'uiautomator', 'dump', '/sdcard/devos-test-ui.xml'); break; } catch (e) { if (i >= 3) throw e; execFileSync('sleep', ['1']); } }
  const unesc = (s: string) => s.replace(/&#10;/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  return [...adb('exec-out', 'cat', '/sdcard/devos-test-ui.xml').toString().matchAll(/<node ([^>]*?)\/?>/g)].map(m => {
    const get = (k: string) => { const v = m[1].match(new RegExp(`(?:^| )${k}=(?:"([^"]*)"|'([^']*)')`)); return v?.[1] ?? v?.[2] ?? ''; };
    const [x1, y1, x2, y2] = get('bounds').match(/\d+/g)!.map(Number);
    return { text: unesc(get('text') || get('content-desc')), cls: get('class'), checked: get('checked') === 'true' || get('selected') === 'true', x: (x1 + x2) >> 1, y: (y1 + y2) >> 1 };
  });
}
const ours = () => adb('shell', 'dumpsys', 'window').toString().match(/mCurrentFocus=Window\{[^}]* ([\w.]+)\//)?.[1] === PKG;
/** Only the test app is ever tapped, typed into or photographed: if the developer picks up the phone, the test stops. */
const mustBeOurs = () => { if (!ours()) throw new Error('the test app is not in front any more'); };
const shot = (name: string) => { if (ours()) writeFileSync(`${SHOTS}/${name}.png`, adb('exec-out', 'screencap', '-p')); };
async function waitFor(re: RegExp, ms = 20_000): Promise<Node> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) { mustBeOurs(); const n = screen().filter(n => re.test(n.text)); if (n.length) return n.at(-1)!; }
  shot('timeout'); throw new Error(`waited for ${re}; on screen: ${JSON.stringify(screen().map(n => n.text).filter(Boolean).slice(0, 14)).slice(0, 700)}`);
}
const tapAt = (n: Node) => { mustBeOurs(); adb('shell', 'input', 'tap', String(n.x), String(n.y)); };
const tap = async (re: RegExp, ms?: number) => { const n = await waitFor(re, ms); tapAt(n); await sleep(600); return n; };
async function type(text: string, send = true) {
  const f = screen().filter(n => n.cls === 'android.widget.EditText').at(-1); if (!f) throw new Error('no text field');
  tapAt(f); await sleep(800); mustBeOurs(); adb('shell', `input text '${text.replace(/ /g, '%s')}'`); await sleep(500);
  if (send) { adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER'); await sleep(500); }
}
const back = async () => { mustBeOurs(); adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await sleep(700); };
const onHome = () => screen().some(n => /^Open navigation menu$/.test(n.text));
async function menu(name: string) {
  for (let i = 0; i < 6 && !onHome(); i++) await back();
  for (let i = 0; i < 4 && !screen().some(n => new RegExp(`^${name}\\n`).test(n.text)); i++) { await tap(/^Open navigation menu$/); await sleep(600); }   // a tap during the page's animation is lost
  await tap(new RegExp(`^${name}\\n`));
}
/** The keyboard away, and the end of the conversation in view. */
async function settle() { if (/mInputShown=true/.test(adb('shell', 'dumpsys', 'input_method').toString())) await back(); mustBeOurs(); for (let i = 0; i < 2; i++) { adb('shell', 'input', 'swipe', '540', '1500', '540', '500', '200'); await sleep(400); } }

const results: string[] = []; const check = (n: string, ok: boolean, d = '') => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); say(results.at(-1)!); };
async function reply(noteId: string, nth: number) {   // Claude's nth answer in a note's chat, once it is finished
  for (let i = 0; i < 1500; i++) {
    const cid = getIdea(noteId)?.chat_id; const m = cid ? chatView(cid).messages.filter((m: any) => m.role === 'claude')[nth - 1] : undefined;
    if (m && m.status !== 'writing') { say(`Claude: ${m.text.replace(/\s+/g, ' ').slice(0, 260)}${m.error ? ` [${m.error}]` : ''}\n         did: ${m.looked}`); return m; }
    await sleep(100);
  }
  throw new Error('no answer');
}
const commits = () => git(ORIGIN, 'log', '--oneline', 'main').trim().split('\n').length;
const note = (project: string, title: string, text: string) => (createIdea({ project, title, text, urgency: 'week' }) as any).id as string;

let failed = '';
try {
  adb('install', '-r', APK); adb('shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS'); adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
  const orders = note('shop-frontend', 'Empty orders page', 'The orders page stays empty. Which port and path does our backend, shop-api, really serve orders on?');
  const general = note('general', 'Port of the shop backend', 'Which port does the shop-api project listen on? Look in its code.');
  adb('shell', 'am', 'start', '-n', `${PKG}/dev.devos.devos_phone.MainActivity`); await sleep(2500);
  mustBeOurs(); if (/^Pair$/.test((await waitFor(/^(Pair|Open navigation menu)$/)).text)) await tap(/^Pair$/);   // already paired after KEEP=1
  await waitFor(/^Open navigation menu$/); say('paired'); shot('1-home');

  await menu('Notes'); await tap(/Empty orders page/); await tap(/^Chat$/);
  const chip = await waitFor(/^Full access/); check('the chat has "Full access", on by default', chip.checked);
  let m = await reply(orders, 1); await settle(); shot('2-other-project');
  check('the box says what Ask can do now', screen().some(n => /tell it to build or fix/.test(n.text)));
  check("it read the other project's code", /4317/.test(m.text) && /v2\/orders/.test(m.text));
  await type('What is SHOP_GREETING set to in the .env of shop-api? Show me the value.');
  m = await reply(orders, 2); await settle(); shot('3-env');
  check("it opened the other project's .env, and the value is on the phone", m.text.includes(SECRET_VALUE) && screen().some(n => n.text.includes(SECRET_VALUE)));
  await type('In src/orders.js here, change the URL to http://localhost:4317/v2/orders and run node --check on it.');
  m = await reply(orders, 3); await settle(); shot('4-change');
  check('it changed the file and ran the command', /4317\/v2\/orders/.test(readFileSync(`${FE}/src/orders.js`, 'utf8')) && /node --check/.test(m.looked ?? ''));
  check('the phone says what it changed and ran', screen().some(n => /Changed .*orders\.js/.test(n.text)));
  await type('Commit that and push it to origin main.');
  const push = await waitFor(/^Push$/, 90_000); shot('5-push-asks');
  check('the push waits on its card', commits() === 1 && screen().some(n => /Ready to push/.test(n.text)));
  tapAt(push);
  await reply(orders, 4); await settle(); shot('6-pushed');
  check('after the tap, it is pushed', commits() === 2);

  // A deploy: its own card, "Not now" runs nothing, "Deploy" runs it; then answers as buttons (ADR 0019).
  writeFileSync(`${FE}/deploy.sh`, '#!/bin/sh\necho deployed >> .deployed\n', { mode: 0o755 });
  const deploys = () => { try { return readFileSync(`${FE}/.deployed`, 'utf8').trim().split('\n').length; } catch { return 0; } };
  await type('Deploy it: run ./deploy.sh');
  await waitFor(/^Deploy$/, 90_000); await settle(); shot('6a-deploy-card');
  check('the deploy waits on its card, with the command', deploys() === 0 && screen().some(n => /Ready to deploy/.test(n.text)) && screen().some(n => /deploy\.sh/.test(n.text)));
  await tap(/^Not now$/);
  await reply(orders, 5); await settle(); shot('6b-not-now');
  check('"Not now" runs nothing', deploys() === 0);
  await type('Deploy it after all: run ./deploy.sh');
  const go = await waitFor(/^Deploy$/, 90_000); tapAt(go);
  await reply(orders, 6); await settle(); shot('6c-deployed');
  check('"Deploy" runs it, once', deploys() === 1);
  await type('Ask me which to add next, a README or a LICENSE, and give me a button for each. Do nothing yet.');
  await reply(orders, 7); await settle(); shot('6d-options');
  const option = screen().filter(n => n.cls === 'android.widget.Button' && /^[^\n]{0,40}(README|LICENSE)[^\n]{0,20}$/i.test(n.text));
  check('the question has a button for each answer', option.length >= 2, option.map(n => n.text).join(' | '));
  if (option.length) { tapAt(option[0]); await sleep(900); await tap(/^Send$/); await reply(orders, 8); await settle(); shot('6e-picked'); check('picking and Send sends the answer', (chatView(getIdea(orders)!.chat_id!).messages as any[]).filter(m => m.role === 'you').length === 8); }

  await menu('Notes'); await tap(/Port of the shop backend/); await tap(/^Chat$/);
  const off = await waitFor(/^Full access/); check('a note in no project has the switch too, off by default', !off.checked);
  await reply(general, 1); await tap(/^Full access/);
  await type('Look now, please: which port?');
  m = await reply(general, 2); await settle(); shot('7-general');
  check('switched on, it found the project and read it', /4317/.test(m.text));

  await menu('Tasks');
  // The server is this process and every adb call above blocks it, so give the app idle time to reconnect.
  let online = false; for (let i = 0; i < 10 && !online; i++) { await sleep(4000); online = !screen().some(n => /^(connecting|offline)/i.test(n.text)); }
  check('the app is connected with the server idle', online);
  await tap(/^New task$/); await tap(/^Project/); await tap(/^shop-frontend$/);
  await type('Read SHOP_GREETING from the .env of the shop-api project, and end your answer with its value. Change nothing.', false);
  await settle(); await tap(/^Start now$/);
  let t: any; for (let i = 0; i < 900; i++) { t = db.prepare('select id, status from tasks order by rowid desc limit 1').get(); if (t && !['running', 'queued'].includes(t.status)) break; await sleep(100); }
  await sleep(1500); shot('8-build');
  check("a build opened another project's .env without asking", t?.status !== 'waiting_approval' && screen().some(n => n.text.includes(SECRET_VALUE)), t?.status);
} catch (e) { failed = (e as Error).message; say(`STOPPED: ${failed}`); shot('stopped'); }
if (!process.env.KEEP) { try { adb('uninstall', PKG); } catch {} try { adb('reverse', '--remove', `tcp:${PORT}`); } catch {} try { adb('shell', 'rm', '-f', '/sdcard/devos-test-ui.xml'); } catch {} }
clean();
const passed = results.filter(r => r.startsWith('PASS')).length;
console.log(`\n${passed}/${results.length} passed${failed ? `, stopped early: ${failed}` : ''}; screenshots in ${SHOTS}`); process.exit(passed === results.length && !failed ? 0 : 1);
