// Pick then Send, and Stop for a chat reply, on the real phone (ADR 0020), without touching the developer's DevOS: the
// "DevOS test" app (dev.devos.devos_phone.test) against a server of its own on 127.0.0.1:8799, on throwaway projects.
// Needs what access-phone-test.ts needs (see its header); the server runs for as long as this script does.
// Usage: TOKEN=… APK=… npx tsx scripts/choices-stop-phone-test.ts <scratch dir>   About three small Haiku turns.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { makeRepos, linkRepos } from './access-repos.ts';
const scratch = process.argv[2], { TOKEN, APK } = process.env; if (!scratch || !TOKEN || !APK) throw new Error('scratch dir, TOKEN and APK required');
const PKG = 'dev.devos.devos_phone.test', PORT = 8799;
const { FE, API, git, clean } = makeRepos(scratch, `choices-phone-${process.pid}`);
const SHOTS = `${scratch}/shots`; mkdirSync(SHOTS, { recursive: true });
await linkRepos(FE, API);
writeFileSync(`${FE}/slow.sh`, `#!/bin/sh\necho one >> "${scratch}/before"\nsleep 487\necho two >> "${scratch}/after"\n`); chmodSync(`${FE}/slow.sh`, 0o755);
git(FE, 'add', '.'); git(FE, 'commit', '-qm', 'a slow script');
const { makeServer } = await import('../src/server.ts');
const { createIdea, getIdea } = await import('../src/ideas.ts');
const { chatView } = await import('../src/chat.ts');
const server = makeServer(TOKEN); await new Promise<void>(r => server.listen(PORT, '127.0.0.1', r));

const ADB = `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`;
const DEVICE = execFileSync(ADB, ['devices']).toString().split('\n').slice(1).map(l => l.split('\t')).find(p => p[1] === 'device')?.[0];
if (!DEVICE) throw new Error('no phone connected over adb');
const adb = (...a: string[]) => execFileSync(ADB, ['-s', DEVICE, ...a], { maxBuffer: 32 << 20, stdio: 'pipe' });
// The server is this process: it only answers while the script waits here, not during an adb call.
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const t0 = Date.now(); const say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${s}`);
type Node = { text: string; cls: string; on: boolean; enabled: boolean; x: number; y: number };
function screen(): Node[] {
  for (let i = 0; ; i++) { try { adb('shell', 'uiautomator', 'dump', '/sdcard/devos-test-ui.xml'); break; } catch (e) { if (i >= 3) throw e; execFileSync('sleep', ['1']); } }
  const unesc = (s: string) => s.replace(/&#10;/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  return [...adb('exec-out', 'cat', '/sdcard/devos-test-ui.xml').toString().matchAll(/<node ([^>]*?)\/?>/g)].map(m => {
    const get = (k: string) => { const v = m[1].match(new RegExp(`(?:^| )${k}=(?:"([^"]*)"|'([^']*)')`)); return v?.[1] ?? v?.[2] ?? ''; };
    const [x1, y1, x2, y2] = get('bounds').match(/\d+/g)!.map(Number);
    return { text: unesc(get('text') || get('content-desc')), cls: get('class'), on: get('checked') === 'true' || get('selected') === 'true', enabled: get('enabled') === 'true', x: (x1 + x2) >> 1, y: (y1 + y2) >> 1 };
  });
}
const ours = () => adb('shell', 'dumpsys', 'window').toString().match(/mCurrentFocus=Window\{[^}]* ([\w.]+)\//)?.[1] === PKG;
/** Only the test app is ever tapped, typed into or photographed: if the developer picks up the phone, the test stops. */
const mustBeOurs = () => { if (!ours()) throw new Error('the test app is not in front any more'); };
const shot = (name: string) => { if (ours()) writeFileSync(`${SHOTS}/${name}.png`, adb('exec-out', 'screencap', '-p')); };
async function waitFor(re: RegExp, ms = 25_000): Promise<Node> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(700)) { mustBeOurs(); const n = screen().filter(n => re.test(n.text)); if (n.length) return n.at(-1)!; }
  shot('timeout'); throw new Error(`waited for ${re}; on screen: ${JSON.stringify(screen().map(n => n.text).filter(Boolean).slice(0, 14)).slice(0, 700)}`);
}
const tapAt = async (n: Node) => { mustBeOurs(); adb('shell', 'input', 'tap', String(n.x), String(n.y)); await sleep(900); };
const tap = async (re: RegExp) => { const n = await waitFor(re); await tapAt(n); return n; };
async function type(text: string) {
  const f = screen().filter(n => n.cls === 'android.widget.EditText').at(-1); if (!f) throw new Error('no text field');
  await tapAt(f); mustBeOurs(); adb('shell', `input text '${text.replace(/ /g, '%s')}'`); await sleep(700);
  adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER'); await sleep(900);
}
const back = async () => { mustBeOurs(); adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await sleep(900); };
/** The keyboard away, and the end of the conversation in view. */
async function settle() { if (/mInputShown=true/.test(adb('shell', 'dumpsys', 'input_method').toString())) await back(); mustBeOurs(); for (let i = 0; i < 2; i++) { adb('shell', 'input', 'swipe', '540', '1500', '540', '500', '200'); await sleep(600); } }

const results: string[] = []; const check = (n: string, ok: boolean, d = '') => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d.replace(/\s+/g, ' ').slice(0, 200)})` : ''}`); say(results.at(-1)!); };
const noteId = (createIdea({ project: 'shop-frontend', title: 'Which file next', urgency: 'week',
  text: 'Ask me which to add next, a README, a LICENSE or a CHANGELOG, and give me a button for each. Do nothing yet.' }) as any).id as string;
const messages = () => { const cid = getIdea(noteId)?.chat_id; return cid ? chatView(cid).messages as any[] : []; };
const mine = () => messages().filter(m => m.role === 'you');
const replies = () => messages().filter(m => m.role === 'claude');
const until = async <T>(f: () => T | undefined | null | false, ms = 90_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const r = f(); if (r) return r as T; } };
const sleeping = () => { try { return execFileSync('pgrep', ['-f', '^sleep 487'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length; } catch { return 0; } };

let failed = '';
try {
  adb('install', '-r', APK); adb('shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS'); adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
  say('installed');
  adb('shell', 'am', 'start', '-n', `${PKG}/dev.devos.devos_phone.MainActivity`); await sleep(4000);
  if (/^Pair$/.test((await waitFor(/^(Pair|Open navigation menu)$/)).text)) await tap(/^Pair$/);
  await tap(/^Open navigation menu$/); await tap(/^Notes\b/); await tap(/Which file next/); await tap(/^Chat$/);
  const first = await until(() => replies()[0]?.status !== 'writing' && replies()[0]); await sleep(1500); await settle();
  check('the reply came, with its choices', !!first && JSON.parse((first as any).options ?? '[]').length === 3, (first as any)?.options ?? 'no reply');

  // ---- Pick, unpick, Send.
  const chip = (re: RegExp) => screen().filter(n => re.test(n.text) && n.text.length < 40).at(-1)!;
  const README = /README/i, LICENSE = /LICENSE/i, SEND = /^Send$/;
  await waitFor(SEND); shot('1-nothing-picked');
  check('nothing picked: Send is off', !chip(SEND).enabled);
  await tapAt(chip(README));
  check('a tap picks, and sends nothing', chip(README).on && chip(SEND).enabled && mine().length === 1, `picked ${chip(README).on}, messages ${mine().length}`);
  await tapAt(chip(LICENSE)); shot('2-two-picked');
  check('two can be picked', chip(README).on && chip(LICENSE).on);
  await tapAt(chip(README)); shot('3-one-unpicked');
  check('one can be unpicked, still nothing sent', !chip(README).on && chip(LICENSE).on && mine().length === 1);
  await tapAt(chip(SEND)); await until(() => mine().length > 1, 20_000); await sleep(1500);
  const want = JSON.parse((first as any).options).find((o: any) => LICENSE.test(o.label))?.send;
  check('Send sends what is picked, once', mine().length === 2 && mine()[1].text === want, mine().slice(1).map(m => m.text).join(' | '));
  await until(() => replies().length > 1 && replies()[1].status !== 'writing'); await settle(); shot('4-answered');

  // ---- Stop.
  await type('Say in one sentence that you are starting, then run ./slow.sh in this project with the Bash tool in the foreground. Run nothing else.');
  const running = await until(() => sleeping() === 1 && existsSync(`${scratch}/before`));
  const writing = replies().at(-1);
  check('a reply is being written, with its command running', !!running && writing?.status === 'writing', writing?.text);
  await settle(); const stop = await waitFor(/^Stop$/); shot('5-writing-with-stop');
  check('the reply has a Stop button', !!stop);
  const tapped = Date.now(); await tapAt(stop);
  const ended = await until(() => { const m = messages().find(x => x.id === writing?.id); return m?.status !== 'writing' && m; }, 20_000);
  check('Stop ends the reply', !!ended && (ended as any).status === 'done' && (ended as any).text.includes('> Stopped.'), `${Date.now() - tapped} ms: ${(ended as any)?.text}`);
  check('…and its command', !!await until(() => sleeping() === 0, 10_000) && !existsSync(`${scratch}/after`) && existsSync(`${scratch}/before`));
  await sleep(3000); await settle(); shot('6-stopped');
  check('the phone shows it stopped, and the Stop button is gone', screen().some(n => /Stopped\./.test(n.text)) && !screen().some(n => /^Stop$/.test(n.text)));
  await type('Never mind that. Reply with exactly one word: pineapple.');
  const next = await until(() => { const m = replies().at(-1); return m?.id !== writing?.id && m?.status !== 'writing' && m; });
  await sleep(1500); await settle(); shot('7-redirected');
  check('the next message is answered as usual', /pineapple/i.test((next as any)?.text ?? ''), (next as any)?.text);
} catch (e) { failed = (e as Error).message; say(`STOPPED: ${failed}`); shot('stopped'); }
finally {
  try { execFileSync('pkill', ['-f', '^sleep 487']); } catch {}
  for (const a of [['uninstall', PKG], ['reverse', '--remove', `tcp:${PORT}`], ['shell', 'rm', '-f', '/sdcard/devos-test-ui.xml']]) { try { adb(...a); } catch {} }
  clean();
}
const passed = results.filter(r => r.startsWith('PASS')).length;
console.log(`\n${passed}/${results.length} passed${failed ? `, stopped early: ${failed}` : ''}; screenshots in ${SHOTS}`); process.exit(passed === results.length && !failed ? 0 : 1);
