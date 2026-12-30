// Tuning and the embedded preview on the real phone (asked 2026-12-25, ADR 0039), without touching the developer's DevOS:
// a second app ("DevOS test", dev.devos.devos_phone.test) paired with a second server on 127.0.0.1:8799 over adb reverse,
// on the throwaway web app of tune-test.ts. No model calls: a stand-in for Claude that fails at once, and the tuning is
// offered from here. Everything is tapped and dragged on the phone; what it set is read on the server.
// Needs: the phone unlocked; an APK built with that applicationId (in a copy of phone/, so the repo stays as it is) and
// --dart-define=DEVOS_PAIR="devos://pair?host=127.0.0.1&port=8799&token=$TOKEN" (the same TOKEN in the environment).
// Usage: TOKEN=… APK=… npx tsx scripts/tune-phone-test.ts <scratch dir>   ONLY=preview: just that part (40 s). DEVICE=<serial>
// for an emulator you started. Screenshots in <scratch dir>/shots.
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { makeApp, linkApp, CONTROLS } from './tune-repos.ts';
const scratch = process.argv[2], { TOKEN, APK } = process.env; if (!scratch || !TOKEN || !APK) throw new Error('scratch dir, TOKEN and APK required');
const PKG = 'dev.devos.devos_phone.test', PORT = 8799, SLOTS = [18781, 18782, 18783];
process.env.DEVOS_PREVIEW_PORTS = SLOTS.join(); process.env.DEVOS_CLAUDE = '/usr/bin/false';
const { FE, BE, clean } = makeApp(scratch, `tune-phone-${process.pid}`, 18622, 18621);
const SHOTS = `${scratch}/shots`; mkdirSync(SHOTS, { recursive: true });
await linkApp(FE, BE);
const { makeServer } = await import('../src/server.ts');
const { createIdea } = await import('../src/ideas.ts');
const { askNote, chatView } = await import('../src/chat.ts');
const P = await import('../src/preview.ts'), T = await import('../src/tune.ts');
P.startPreview(); T.startTune();
const server = makeServer(TOKEN); await new Promise<void>(r => server.listen(PORT, '127.0.0.1', r));

const ADB = `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`, run = promisify(execFile);
// The phone, or the emulator named in DEVICE. Never just any emulator: another session may be using it.
const DEVICE = process.env.DEVICE ?? execFileSync(ADB, ['devices']).toString().split('\n').slice(1).map(l => l.split('\t')).find(p => p[1] === 'device' && !p[0].startsWith('emulator-'))?.[0];
if (!DEVICE) { clean(); throw new Error('no phone connected over adb'); }
const adb = async (...a: string[]) => (await run(ADB, ['-s', DEVICE, ...a], { maxBuffer: 32 << 20, encoding: 'buffer', timeout: 60_000 })).stdout;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const t0 = Date.now(); const say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
type Node = { text: string; cls: string; x: number; y: number; x1: number; y1: number; x2: number; y2: number };
async function screen(): Promise<Node[]> {
  for (let i = 0; ; i++) { try { await adb('shell', 'uiautomator', 'dump', '/sdcard/devos-test-ui.xml'); break; } catch (e) { if (i >= 3) throw e; await sleep(700); } }
  const unesc = (s: string) => s.replace(/&#10;/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  return [...(await adb('exec-out', 'cat', '/sdcard/devos-test-ui.xml')).toString().matchAll(/<node ([^>]*?)\/?>/g)].map(m => {
    const get = (k: string) => { const v = m[1].match(new RegExp(`(?:^| )${k}=(?:"([^"]*)"|'([^']*)')`)); return v?.[1] ?? v?.[2] ?? ''; };
    const [x1, y1, x2, y2] = get('bounds').match(/-?\d+/g)!.map(Number);
    return { text: unesc(get('text') || get('content-desc')), cls: get('class'), x: (x1 + x2) >> 1, y: (y1 + y2) >> 1, x1, y1, x2, y2 };
  });
}
const ours = async () => (await adb('shell', 'dumpsys', 'window')).toString().match(/mCurrentFocus=Window\{[^}]* ([\w.]+)\//)?.[1] === PKG;
/** Only the test app is ever tapped or photographed: if the developer picks up the phone, the test stops. */
const mustBeOurs = async () => { if (!await ours()) throw new Error('the test app is not in front any more'); };
const shot = async (name: string) => { if (await ours()) writeFileSync(`${SHOTS}/${name}.png`, await adb('exec-out', 'screencap', '-p')); };
async function waitFor(re: RegExp, ms = 20_000): Promise<Node> {
  let last: Node[] = [];
  for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) { await mustBeOurs(); last = await screen(); const n = last.filter(n => re.test(n.text)); if (n.length) return n.at(-1)!; }
  await shot('timeout'); throw new Error(`waited for ${re}; on screen: ${JSON.stringify(last.map(n => n.text).filter(Boolean).slice(0, 20)).slice(0, 900)}`);
}
const tapAt = async (n: { x: number; y: number }) => { await mustBeOurs(); await adb('shell', 'input', 'tap', String(Math.round(n.x)), String(Math.round(n.y))); await sleep(500); };
const tap = async (re: RegExp, ms?: number) => { const n = await waitFor(re, ms); await tapAt(n); return n; };
const drag = async (x1: number, y1: number, x2: number, y2: number, ms = 700) => { await mustBeOurs(); await adb('shell', 'input', 'draganddrop', ...[x1, y1, x2, y2, ms].map(n => String(Math.round(n)))); await sleep(900); };
const back = async () => { await mustBeOurs(); await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await sleep(700); };
async function menu(name: string) {
  const home = async () => (await screen()).some(n => /^Open navigation menu$/.test(n.text));
  for (let i = 0; i < 6 && !await home(); i++) await back();
  for (let i = 0; i < 4 && !(await screen()).some(n => new RegExp(`^${name}\\n`).test(n.text)); i++) { await tap(/^Open navigation menu$/); await sleep(600); }
  await tap(new RegExp(`^${name}\\n`));
}

const results: string[] = []; const check = (n: string, ok: boolean, d = '') => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d.replace(/\s+/g, ' ').slice(0, 300)})` : ''}`); say(results.at(-1)!); };
let failed = '';
try {
  await adb('install', '-r', APK); await adb('shell', 'pm', 'grant', PKG, 'android.permission.POST_NOTIFICATIONS').catch(() => {});
  for (const p of [PORT, ...SLOTS]) await adb('reverse', `tcp:${p}`, `tcp:${p}`);
  const n = (createIdea({ project: 'driver-web', title: 'Tune the driver page', text: 'Let me tune the driver page', urgency: 'week' }) as any).id as string;
  const cid = (askNote(n, true) as any).chat.id as string;
  const t = T.offer({ chat_id: cid }, { title: 'Driver page', page: '/driver', controls: CONTROLS } as any, 'driver-web', FE);
  const state = () => (T.getTuning(t.id)!.state ?? {}) as Record<string, any>;
  // The backend is running, as it would be for you; the web app itself is started by opening the tuning.
  const api = await P.startDev({ project: 'driver-api', host: '127.0.0.1' });
  for (let i = 0; i < 40 && !P.previewSlots().some(s => s.started === api.id && s.target); i++) { await sleep(200); await P.devServers(); }

  await adb('shell', 'am', 'start', '-n', `${PKG}/dev.devos.devos_phone.MainActivity`); await sleep(2000);
  await mustBeOurs(); if (/^Pair$/.test((await waitFor(/^(Pair|Open navigation menu)$/)).text)) await tap(/^Pair$/);
  await waitFor(/^Open navigation menu$/); say('paired');
  if (process.env.ONLY !== 'preview') {
  await menu('Notes'); await tap(/Tune the driver page/); await waitFor(/Tune: Driver page/); await sleep(500); await shot('1-card');
  check('the card is in the conversation, with what can be tuned', (await screen()).some(x => /Main color/.test(x.text)));

  await tap(/^(Tune it|Tune: Driver page[\s\S]*)$/);
  await waitFor(/Go online|Keep it as it is|Keep this/, 40_000); await sleep(1200); await shot('2-tuning');
  const nodes = await screen(); say(`on screen: ${nodes.map(x => x.text.replace(/\s+/g, ' ')).filter(Boolean).join(' | ').slice(0, 700)}`);
  check('the real page and its controls are inside DevOS', nodes.some(x => /1,240 birr/.test(x.text)) && nodes.some(x => /^Keep/.test(x.text)) && nodes.some(x => /^Open in browser$/.test(x.text)));

  const swatch = nodes.find(x => /#0d9488/i.test(x.text)); if (swatch) await tapAt(swatch);
  await sleep(700); check("one of Claude's colors, tapped", state()['main-color'] === '#0d9488', JSON.stringify(state())); await shot('3-color');
  // The color ring: from its top, a quarter turn. It sits at the left of the panel, above the tabs.
  const hex = nodes.find(x => x.cls === 'android.widget.EditText'), density = Number((await adb('shell', 'wm', 'density')).toString().match(/(\d+)\s*$/)![1]) / 160;
  if (hex) {
    const cx = (16 + 88) * density, cy = hex.y;
    await drag(cx, cy - 76 * density, cx + 76 * density, cy); check('turning the color knob with a finger', /^#/.test(state()['main-color']) && state()['main-color'] !== '#0d9488', state()['main-color']);
    await shot('4-knob'); if (swatch) await tapAt(swatch);
  }

  await tap(/^Corners/); let s = (await screen()).find(x => x.cls === 'android.widget.SeekBar');
  if (s) await drag(s.x1 + (s.x2 - s.x1) * 0.27, s.y, s.x1 + (s.x2 - s.x1) * 0.6, s.y);
  check('dragging the slider', state().corners > 12, String(state().corners)); await shot('5-corners');

  await tap(/^Sections/); await sleep(400); const rows = (await screen()).filter(x => /^Move /i.test(x.text));
  say(`grips: ${rows.map(r => `${r.text}@${r.x},${r.y}`).join(' ')}`);
  if (rows.length >= 3) await drag(rows[2].x, rows[2].y, rows[0].x, rows[0].y - 30, 1000);
  check('dragging a section up moves it', JSON.stringify(state().sections?.order) === '[2,0,1,3]', JSON.stringify(state().sections)); await shot('6-order');

  // Later tabs are off to the side: swipe the tabs.
  const row = await waitFor(/^Sections/); await adb('shell', 'input', 'swipe', '900', String(row.y > 1500 ? row.y : 1900), '200', String(row.y > 1500 ? row.y : 1900), '250'); await sleep(500);
  await tap(/^New trip sound/); await tap(/^(Next|›)$/); await sleep(300); await shot('7-sound');
  check('flipping through the sounds', !!state()['new-trip-sound']?.pick, JSON.stringify(state()['new-trip-sound']));
  await tap(/^Original$/); await sleep(500); await shot('8-original'); await tap(/^Yours$/); await sleep(300);

  await tap(/^Keep this$/); await waitFor(/You tuned: Driver page/); await shot('9-kept');
  const sent = chatView(cid).messages.filter((m: any) => m.role === 'you').at(-1)!.text as string;
  check('"Keep this" goes back to the chat, with the exact values', T.getTuning(t.id)!.status === 'kept' && /#0d9488/.test(sent) && new RegExp(`Corners: ${state().corners}px`).test(sent), sent.split(T.FOR_CLAUDE)[0]);
  check('what only Claude needs is not in your message', !(await screen()).some(x => /For Claude/.test(x.text)));

  } else { await P.startDev({ project: 'driver-web', host: '127.0.0.1' }); for (let i = 0; i < 10; i++) { await sleep(200); await P.devServers(); } }
  // This Mac's other dev servers are listed too (the test never opens them): the button under driver-web's own title.
  await menu('Preview'); await waitFor(/driver-web · /, 20_000); let open: Node | undefined;
  for (let i = 0; i < 6 && !open; i++) {
    const l = await screen(), title = l.find(x => /^driver-web · /.test(x.text)); open = title && l.filter(x => /^Open$/.test(x.text) && x.y > title.y).sort((a, b) => a.y - b.y)[0];
    if (!open) { await mustBeOurs(); await adb('shell', 'input', 'swipe', '500', '1500', '500', '900', '300'); await sleep(400); }
  }
  await shot('10-preview-list'); await tapAt(open!); await waitFor(/1,240 birr/, 20_000); await sleep(800); await shot('11-preview');
  check('Preview opens the web app inside DevOS, with its backend', (await screen()).some(x => /Bole to Piassa/.test(x.text)));
  // The Mac can't be reached for a moment (here: the way to the preview ports is taken away), then it can again.
  for (const p of SLOTS) await adb('reverse', '--remove', `tcp:${p}`);
  await tap(/^Reload$/); await waitFor(/^Try again$/); await shot('12-no-connection');
  for (const p of SLOTS) await adb('reverse', `tcp:${p}`, `tcp:${p}`);
  await tap(/^Try again$/); await waitFor(/Bole to Piassa/, 15_000); await shot('13-back-again'); check('the connection drops while it is open: it says so, and Try again brings the page back', true);
  await back(); check('back closes it', (await screen()).some(x => /Running on your Mac/.test(x.text)));
} catch (e) { failed = (e as Error).message; say(`STOPPED: ${failed}`); await shot('stopped').catch(() => {}); }
if (!process.env.KEEP) {
  await adb('uninstall', PKG).catch(() => {}); for (const p of [PORT, ...SLOTS]) await adb('reverse', '--remove', `tcp:${p}`).catch(() => {});
  await adb('shell', 'rm', '-f', '/sdcard/devos-test-ui.xml').catch(() => {});
}
P.stopAllDev(); await sleep(800); clean();
const passed = results.filter(r => r.startsWith('PASS')).length;
console.log(`\n${passed}/${results.length} passed${failed ? `, stopped early: ${failed}` : ''}; screenshots in ${SHOTS}`); process.exit(passed === results.length && !failed ? 0 : 1);
