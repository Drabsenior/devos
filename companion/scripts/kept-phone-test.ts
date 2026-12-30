// Nothing typed or recorded on the phone is lost (ADR 0024), on a real phone or an emulator, without touching the developer's
// DevOS: a second app ("DevOS test", dev.devos.devos_phone.test) paired with a second companion on 127.0.0.1:8799, its own
// process and data folder, killed to be "the Mac is off". Typed: a note, a message in a note's chat, words not sent. Recorded:
// a note, a message in that chat, one cut off by closing the app, one with the Mac on. With the Mac off the app is closed hard (and an emulator
// restarted, REBOOT=1); everything must still be there, and arrive exactly once when the Mac is back. No Claude calls.
// Needs: the phone unlocked; an APK built with that applicationId and
// --dart-define=DEVOS_PAIR="devos://pair?host=127.0.0.1&port=8799&token=$TOKEN" (the same TOKEN in the environment).
// Usage: TOKEN=… APK=… [DEVICE=emulator-5554] [REBOOT=1] [KEEP=1] npx tsx scripts/kept-phone-test.ts <scratch dir>
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const scratch = resolve(process.argv[2] ?? ''), { TOKEN, APK } = process.env; if (!process.argv[2] || !TOKEN || (!APK && !process.env.PHASE)) throw new Error('scratch dir, TOKEN and APK required');
const PORT = 8799, PKG = 'dev.devos.devos_phone.test', DATA = `${scratch}/data`, SHOTS = `${scratch}/shots`;
Object.assign(process.env, { DEVOS_DATA: `${DATA}/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE: '/usr/bin/false', DEVOS_STT: 'off', DEVOS_QUIET: '0-24' });
if (process.env.PHASE === 'server') {
  const { makeServer } = await import('../src/server.ts');
  makeServer(TOKEN).listen(PORT, '127.0.0.1', () => console.log('up'));
} else {
  rmSync(scratch, { recursive: true, force: true }); mkdirSync(SHOTS, { recursive: true }); mkdirSync(`${scratch}/projects`);
  let mac: ChildProcess | undefined;
  const on = async () => { mac = spawn('node_modules/.bin/tsx', ['scripts/kept-phone-test.ts', scratch], { env: { ...process.env, PHASE: 'server', NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'pipe', 'inherit'], detached: true });
    await new Promise<void>(r => mac!.stdout!.on('data', d => { if (/up/.test(String(d))) r(); })); };
  const off = async () => { if (!mac) return; const gone = new Promise(r => mac!.on('exit', r)); process.kill(-mac.pid!, 'SIGKILL'); await gone; mac = undefined; };
  const rows = (sql: string, ...a: string[]) => { const d = new DatabaseSync(`${DATA}/devos.sqlite`, { readOnly: true }); try { return d.prepare(sql).all(...a) as any[]; } finally { d.close(); } };

  const ADB = `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`;
  const DEVICE = process.env.DEVICE ?? execFileSync(ADB, ['devices']).toString().split('\n').slice(1).map(l => l.split('\t')).find(p => p[1] === 'device')?.[0];
  if (!DEVICE) throw new Error('no phone connected over adb');
  const adb = (...a: string[]) => execFileSync(ADB, ['-s', DEVICE, ...a], { maxBuffer: 32 << 20, stdio: 'pipe' });
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const t0 = Date.now(); const say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${s}`);
  type Node = { text: string; cls: string; x: number; y: number };
  function screen(): Node[] {
    let xml = '';   // read in one go: each call to the phone takes its time
    for (let i = 0; !xml.includes('<node'); i++) { if (i > 3) throw new Error("can't read the screen"); xml = adb('exec-out', 'uiautomator dump /sdcard/devos-test-ui.xml >/dev/null 2>&1 && cat /sdcard/devos-test-ui.xml || sleep 1').toString(); }
    const unesc = (s: string) => s.replace(/&#10;/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(m => {
      const get = (k: string) => { const v = m[1].match(new RegExp(`(?:^| )${k}=(?:"([^"]*)"|'([^']*)')`)); return v?.[1] ?? v?.[2] ?? ''; };
      const [x1, y1, x2, y2] = get('bounds').match(/\d+/g)!.map(Number);
      return { text: unesc(get('text') || get('content-desc')).replace(/^(Typed note|Chat message|Words not sent)/, s => s.toLowerCase()),   // some keyboards start with a capital
        cls: get('class'), x: (x1 + x2) >> 1, y: (y1 + y2) >> 1 };
    });
  }
  /** Only the test app is ever tapped, typed into or photographed: if the developer picks up the phone, the test stops. */
  const ours = () => adb('shell', 'dumpsys', 'window').toString().match(/mCurrentFocus=Window\{[^}]* ([\w.]+)\//)?.[1] === PKG;
  const mustBeOurs = () => { if (!ours()) throw new Error('the test app is not in front any more'); };
  const shot = (name: string) => { if (ours()) writeFileSync(`${SHOTS}/${name}.png`, adb('exec-out', 'screencap', '-p')); };
  const seen = () => screen().map(n => n.text).filter(Boolean);
  async function waitFor(re: RegExp, ms = 20_000): Promise<Node> {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(400)) { mustBeOurs(); const n = screen().filter(n => re.test(n.text)); if (n.length) return n.at(-1)!; }
    shot('timeout'); throw new Error(`waited for ${re}; on screen: ${JSON.stringify(seen().slice(0, 14)).slice(0, 700)}`);
  }
  const tapAt = (n: Node) => { mustBeOurs(); adb('shell', 'input', 'tap', String(n.x), String(n.y)); };
  const tap = async (re: RegExp, ms?: number) => { const n = await waitFor(re, ms); tapAt(n); await sleep(600); return n; };
  async function type(text: string) {
    const f = screen().filter(n => n.cls === 'android.widget.EditText').at(-1); if (!f) throw new Error('no text field');
    tapAt(f); await sleep(800); mustBeOurs(); adb('shell', `input text '${text.replace(/ /g, '%s')}'`); await sleep(500);
  }
  const back = async () => { mustBeOurs(); adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await sleep(700); };
  const hideKeys = async () => { if (/mInputShown=true/.test(adb('shell', 'dumpsys', 'input_method').toString())) await back(); };
  const home = async () => { for (let i = 0; i < 6 && !seen().some(t => t === 'Open navigation menu'); i++) await back(); };
  async function menu(name: string) {
    await home();
    for (let i = 0; i < 4 && !seen().some(t => t.startsWith(`${name}\n`)); i++) await tap(/^Open navigation menu$/);
    await tap(new RegExp(`^${name}\\n`));
  }
  const start = async () => { adb('shell', 'am', 'start', '-n', `${PKG}/dev.devos.devos_phone.MainActivity`); for (let i = 0; i < 40 && !ours(); i++) await sleep(500); await sleep(2000); };
  const close = () => adb('shell', 'am', 'force-stop', PKG);
  /** Everything on a page, top to bottom. */
  async function whole() { const all: string[] = []; for (let i = 0; i < 6; i++) { const now = seen(), more = now.filter(t => !all.includes(t)); all.push(...more); if (!more.length) break; adb('shell', 'input', 'swipe', '540', '1700', '540', '900', '300'); await sleep(600); } return all.join('\n---\n'); }

  const out: string[] = []; const check = (n: string, ok: boolean, d = '') => { out.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); say(out.at(-1)!); };
  let failed = '';
  try {
    await on();
    const n = await (await fetch(`http://127.0.0.1:${PORT}/api/ideas`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ project: 'general', text: 'Orders page idea', urgency: 'week' }) })).json() as any;
    const noteId = n.idea.id as string;
    try { adb('uninstall', PKG); } catch {}   // the test app's own leftovers from a run with KEEP=1
    adb('install', '-r', APK!); adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
    for (const p of ['POST_NOTIFICATIONS', 'RECORD_AUDIO']) adb('shell', 'pm', 'grant', PKG, `android.permission.${p}`);
    await start();
    mustBeOurs(); if ((await waitFor(/^(Pair|Open navigation menu)$/)).text === 'Pair') await tap(/^Pair$/);
    await waitFor(/^Open navigation menu$/); say('paired');

    // The usual case: the Mac is on and gets the recording as you talk.
    await tap(/^Add$/); await hideKeys(); await tap(/^Record$/); await sleep(5000); await tap(/^Stop$/); await sleep(3000); shot('0-mac-on'); await home();
    check('recorded with the Mac on: it has it, and the phone keeps nothing', rows('select * from inbox where audio is not null').length === 1 && !seen().some(t => /still on your phone/.test(t)));

    await menu('Notes'); await tap(/Orders page idea/); await tap(/^Chat$/);
    await off(); say('the Mac is off');
    await type('chat message with the mac off'); await tap(/^Send$/); await sleep(1500);
    let t = seen().join('\n'); shot('1-chat-typed');
    check("a chat message stays in its chat, and says it's on the phone", t.includes('chat message with the mac off') && /Saved on your phone/.test(t));
    await hideKeys(); await tap(/^Record a voice memo$/); await sleep(4000); await tap(/^Stop and send$/); await sleep(1500);
    t = seen().join('\n'); shot('2-chat-voice');
    check('a spoken one too', /What you recorded/.test(t));

    await home(); await tap(/^Add$/); await type('typed note with the mac off'); await tap(/^Send$/);
    const said = await waitFor(/Saved on your phone/, 15_000).catch(() => null); shot('3-note-typed');
    check('Send says at once where the note is', !!said, said?.text.replace(/\n/g, ' '));
    await sleep(1500); await home(); await tap(/^Add$/); await hideKeys(); await tap(/^Record$/); await sleep(4000); await tap(/^Stop$/); await sleep(2500); await home();
    // Closed in the middle of a recording, then with words in the box.
    await tap(/^Add$/); await hideKeys(); await tap(/^Record$/); await sleep(5000); shot('4-recording'); close(); say('closed while recording');
    await start(); await tap(/^Add$/); await type('words not sent yet'); await sleep(700); close(); say('closed with words in the box');
    if (process.env.REBOOT) { adb('reboot'); await sleep(8000); adb('wait-for-device'); for (;;) { try { if (adb('shell', 'getprop', 'sys.boot_completed').toString().trim() === '1') break; } catch {} await sleep(1000); } await sleep(6000);
      adb('shell', 'input', 'keyevent', '82'); adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`); say('the phone was restarted'); }
    await start(); await tap(/^Add$/); const box = await waitFor(/^words not sent yet/, 5000).catch(() => null); shot('5-draft');
    check('words not sent are in the box again after the app was closed', !!box);
    await home(); shot('6-home-after');
    const card = await waitFor(/^Notes on this phone/); check('opened with the Mac off, it says how many things wait', card.text === 'Notes on this phone (5)', card.text);
    tapAt(card); await sleep(1200); shot('7-notes-on-this-phone');
    t = await whole(); shot('8-notes-on-this-phone-end');
    check('typed ones are there with their words', t.includes('typed note with the mac off') && t.includes('chat message with the mac off'));
    check('each says it waits, with Send now', /goes to your Mac when it answers/.test(t) && /Send now/.test(t));
    check('and the words never sent', /Typed, not sent/.test(t) && t.includes('words not sent yet'));
    check('the cut-off recording is there', /cut off when DevOS was closed/.test(t));

    await on(); const back0 = Date.now(); say('the Mac is back');
    const up = () => adb('shell', 'input', 'swipe', '540', '900', '540', '1700', '200');
    // Speech to text is off here (and an emulator hears nothing), so the Mac can't take the spoken chat message as words.
    for (let i = 0; i < 90 && !(rows('select count(*) n from receipts')[0].n >= 4 && seen().some(t => /didn't take it/.test(t))); i++) { up(); await sleep(500); }
    shot('9-refused'); say(`the rest had arrived ${((Date.now() - back0) / 1000).toFixed(0)} s after`);
    check("what the Mac won't take stays on the phone, and says why", seen().some(t => /Still on your phone. Your Mac didn't take it/.test(t)) && !seen().some(t => t.includes('typed note with the mac off')));
    await tap(/^Send as a new note$/); await waitFor(/^Nothing waiting/, 30_000).catch(() => {}); shot('10-all-sent');
    check('sent as a new note instead, and nothing is left on the phone', seen().some(t => /^Nothing waiting/.test(t)));
    await sleep(Math.max(0, 35_000 - (Date.now() - back0)));   // past its next round of sending (every 30 s), had it kept anything
    const typed = rows("select * from inbox where lower(text) = 'typed note with the mac off'"), voice = rows('select * from inbox where audio is not null');
    check('the typed note is on the Mac once', typed.length === 1, `${typed.length}`);
    // As macOS reads it: the Mac turns every recording into words from there.
    const length = (file: string) => { try { return Number(execFileSync('/usr/bin/afinfo', [`${DATA}/audio/${file}`], { stdio: 'pipe' }).toString().match(/estimated duration: ([\d.]+)/)?.[1] ?? 0); } catch { return 0; } };
    check('all four recordings are on the Mac once, playable to the end', voice.length === 4 && voice.every(v => length(v.audio) > 2.5), voice.map(v => `${v.audio} ${length(v.audio)} s`).join(', '));
    const chat = rows("select m.* from chat_messages m join ideas i on i.chat_id = m.chat_id where i.id = ? and m.role = 'you' and m.text <> i.text order by m.rowid", noteId);
    check('the chat message is in its chat once', chat.length === 1 && chat[0].text.toLowerCase() === 'chat message with the mac off', chat.map(m => m.text).join(' | '));
  } catch (e) { failed = (e as Error).message; say(`STOPPED: ${failed}`); shot('stopped'); }
  await off();
  if (!process.env.KEEP) { try { adb('uninstall', PKG); } catch {} try { adb('reverse', '--remove', `tcp:${PORT}`); } catch {} try { adb('shell', 'rm', '-f', '/sdcard/devos-test-ui.xml'); } catch {} }
  const passed = out.filter(r => r.startsWith('PASS')).length;
  console.log(`\n${passed}/${out.length} passed${failed ? `, stopped early: ${failed}` : ''}; screenshots in ${SHOTS}`); process.exit(passed === out.length && !failed ? 0 : 1);
}
