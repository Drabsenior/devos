// Mobile parity checks on the real phone (2026-12-18), driven over adb like phone-test.ts (helpers copied from it).
// Reads the screen with uiautomator (Flutter exposes its text to it) and taps with `input tap`.
// Needs: the phone unlocked with the DevOS app installed and paired, the companion running. Two tiny Haiku tasks.
// Usage: npx tsx scripts/phone-test.ts [screenshot dir]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const SHOTS = process.argv[2] ?? '/tmp/devos-phone-test'; mkdirSync(SHOTS, { recursive: true });
const ADB = `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`;
const DEVICE = execFileSync(ADB, ['devices']).toString().split('\n').slice(1).map(l => l.split('\t')).find(p => p[1] === 'device')?.[0];
if (!DEVICE) throw new Error('no phone connected over adb');
const adb = (...a: string[]) => execFileSync(ADB, ['-s', DEVICE, ...a], { maxBuffer: 32 << 20 });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const t0 = Date.now(); const say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${s}`);

type Node = { text: string; cls: string; clickable: boolean; x: number; y: number };
function screen(): Node[] {
  for (let i = 0; ; i++) { try { adb('shell', 'uiautomator', 'dump', '/sdcard/devos-ui.xml'); break; } catch (e) { if (i >= 3) throw e; execFileSync('sleep', ['1']); } }
  const xml = adb('exec-out', 'cat', '/sdcard/devos-ui.xml').toString();
  const unesc = (s: string) => s.replace(/&#10;/g, '\n').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  return [...xml.matchAll(/<node ([^>]*)>|<node ([^>]*)\/>/g)].map(m => {
    const a = m[1] ?? m[2]; const get = (k: string) => { const m = a.match(new RegExp(`\\b${k}=(?:"([^"]*)"|'([^']*)')`)); return m?.[1] ?? m?.[2] ?? ''; };   // single quotes when the text has double quotes
    const [x1, y1, x2, y2] = get('bounds').match(/\d+/g)!.map(Number);
    return { text: unesc(get('text') || get('content-desc')), cls: get('class'), clickable: get('clickable') === 'true', x: (x1 + x2) >> 1, y: (y1 + y2) >> 1 };
  });
}
const texts = () => screen().map(n => n.text).filter(Boolean);
async function waitFor(re: RegExp, timeoutMs = 30_000, what = re.source): Promise<Node> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { const n = screen().filter(n => re.test(n.text)); if (n.length) return n[n.length - 1]; await sleep(800); }
  shot(`timeout-${what.replace(/\W+/g, '_').slice(0, 30)}`);
  throw new Error(`timed out waiting for /${re.source}/ — on screen: ${JSON.stringify(texts().slice(0, 15))}`);
}
const tapAt = (n: Node) => adb('shell', 'input', 'tap', String(n.x), String(n.y));
async function tap(re: RegExp, timeoutMs = 15_000) { const n = await waitFor(re, timeoutMs); tapAt(n); await sleep(500); return n; }
/** Type into the focused field. `input text` needs spaces as %s and shell specials quoted. */
function typeText(s: string) { adb('shell', `input text '${s.replace(/'/g, '').replace(/ /g, '%s')}'`); }
const rawBack = () => adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
/** Back, but never on Home: there it would close DevOS and leave the phone's home screen in front. */
const back = () => { if (!texts().some(t => /^Open navigation menu$/.test(t))) rawBack(); };
/** The keyboard's Enter: in DevOS fields it sends (there is no send button). */
const enter = () => adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER');
const keyboardUp = () => /mInputShown=true/.test(adb('shell', 'dumpsys', 'input_method').toString());
function shot(name: string) {   // only DevOS: a screenshot of the phone's home screen or another app is never kept
  const top = adb('shell', 'dumpsys', 'window').toString().match(/mCurrentFocus=Window\{[^}]* ([\w.]+)\//)?.[1];
  if (top !== 'dev.devos.devos_phone') { say(`(no screenshot "${name}": DevOS isn't in front)`); return; }
  writeFileSync(`${SHOTS}/${name}.png`, adb('exec-out', 'screencap', '-p'));
}

/** The test's own calls to the Mac: one retry on a dropped connection (seen once per run in the notes test, 2026-12-14; not reproducible outside it), logged. */
async function fetchRetry(url: string, init?: RequestInit) {
  try { return await fetch(url, init); }
  catch (e) { say(`(call to the Mac failed: ${(e as any).cause?.code ?? (e as Error).message}; retrying once)`); await sleep(500); return fetch(url, init); }
}
const results: string[] = [];
async function step(name: string, f: () => Promise<unknown>) {
  try { await f(); results.push(`PASS  ${name}`); say(`PASS ${name}`); }
  catch (e) {
    const c = (e as any).cause, why = `${(e as Error).message}${c ? ` (${c.code ?? ''} ${c.message ?? ''})` : ''}`.slice(0, 300);
    results.push(`FAIL  ${name}: ${why}`); say(`FAIL ${name}: ${why}`); shot(`fail-${results.length}`); throw e;
  }
}

/** A place from the side menu (☰ on Home), e.g. "Notes": its row reads "Notes\n<what it is>". */
async function menu(name: string) {
  await toHome();
  await tap(/^Open navigation menu$/); await sleep(600);
  await tap(new RegExp(`^${name}\\n`)); await sleep(600);
}
const onHome = () => texts().some(t => /^Open navigation menu$/.test(t));   // only Home has the menu button
async function toHome() {
  adb('shell', 'am', 'start', '-n', 'dev.devos.devos_phone/.MainActivity'); await sleep(800);
  for (let i = 0; i < 6 && !onHome(); i++) { rawBack(); await sleep(700); }
  await waitFor(/^Open navigation menu$/, 10_000);
  for (let k = 0; k < 6 && !texts().some(t => /^Connection\n/.test(t)); k++) { adb('shell', 'input', 'swipe', '540', '500', '540', '1900', '250'); await sleep(700); }   // back to the top
}
/** Scroll down until something shows (a section below the fold). */
async function scrollTo(re: RegExp, swipes = 6) {   // down first, then back up
  if (keyboardUp()) { back(); await sleep(500); }
  for (let k = 0; k < swipes && !texts().some(t => re.test(t)); k++) { adb('shell', 'input', 'swipe', '540', '1500', '540', '800', '300'); await sleep(700); }
  for (let k = 0; k < swipes && !texts().some(t => re.test(t)); k++) { adb('shell', 'input', 'swipe', '540', '800', '540', '1500', '300'); await sleep(700); }
  let n = await waitFor(re, 5_000);
  // Not at the screen's edges: a row half under Android's navigation buttons gets a tap meant for Home (found 2026-12-14).
  for (let k = 0; k < 3 && (n.y > 1900 || n.y < 300); k++) {
    adb('shell', 'input', 'swipe', '540', n.y > 1900 ? '1500' : '900', '540', n.y > 1900 ? '1000' : '1400', '400'); await sleep(700);
    n = await waitFor(re, 5_000);
  }
  return n;
}
const toTaskList = () => menu('Tasks');   // "New task" is on the Tasks page

const TOKEN = (await import('node:fs')).readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
const api = async (p: string, init?: RequestInit) => (await fetchRetry(`http://127.0.0.1:8790${p}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } })).json() as Promise<any>;
const only = process.argv[3]?.split(',');
const want = (k: string) => !only || only.includes(k);

if (want('picker')) await step('the Claude picker shows the Mac\'s model and effort (1.1)', async () => {
  const c = await api('/api/claude');
  await menu('Claude for builds');
  await waitFor(/Same as (your )?Mac/);
  const t = texts().join('\n');
  if (!/Opus 5\.5|opus/i.test(t) || !/xhigh/i.test(t)) throw new Error(`expected Opus / xhigh on screen; API says ${JSON.stringify(c)}; screen: ${t.slice(0, 300)}`);
  shot('picker'); rawBack(); await sleep(600);
});

if (want('prompts')) await step('Prompts lists the latest editor prompts (6.1)', async () => {
  const r = (await api('/api/prompts')).recent as any[];
  await menu('Claude prompts');
  const first = r[0].text.split('\n')[0].slice(0, 25).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await waitFor(new RegExp(first));
  shot('prompts');
});

/** A project's newest prompt, from "By project" (Recent shows only the latest 10). */
const openRecent = async (project: string) => {
  await menu('Claude prompts');
  tapAt(await scrollTo(new RegExp(`^${project}\\n\\d+ prompts? · last`))); await sleep(1500);
  await waitFor(/Read it whole, copy it, keep it as a note/);
  const row = screen().find(n => /\n(\d+ (min|h|d) ago|just now|\d+\/\d+)$/.test(n.text) && n.y > 250);
  if (!row) throw new Error(`no prompt rows: ${JSON.stringify(texts().slice(0, 8))}`);
  tapAt(row); await sleep(1500);
};

if (want('blocked')) await step('a session in ~/Downloads says up front it can\'t be continued (6.1)', async () => {
  const r = (await api('/api/prompts')).recent as any[];
  const dl = r.find(p => p.project === 'taxi-pay-passenger-app');
  if (!dl) { say('(no recent prompt in the Downloads project: skipped)'); return; }
  await openRecent('taxi-pay-passenger-app');
  await waitFor(/Can't be continued from the phone/);
  if (texts().some(t => /Continue this session/.test(t))) throw new Error('the continue box is still there');
  shot('blocked');
});

if (want('open')) await step('tapping a prompt opens its session with a box to continue it (6.1)', async () => {
  const r = (await api('/api/prompts')).recent as any[];
  const p = r.find(x => x.project === 'taxi-pay-server') ?? r.find(x => x.project !== 'taxi-pay-passenger-app');
  await openRecent(p.project);
  await waitFor(/^Continue here: a copy carries on|busy at the Mac/);   // (the box's own hint isn't readable over adb)
  shot('open');
});

if (want('menu')) await step('⋮ on a prompt: open and continue, copy, keep as a note', async () => {
  await menu('Claude prompts');
  const dots = screen().filter(n => /Read it whole, copy it, keep it as a note/.test(n.text));
  if (!dots.length) throw new Error('no ⋮ on the rows');
  tapAt(dots[0]); await sleep(900);
  await waitFor(/^Open and continue$/); await waitFor(/^Copy$/); await waitFor(/^Keep as a note$/);
  shot('menu'); rawBack(); await sleep(500);
});

// ---- A real continuation, in the sandbox (2026-12-18): needs a terminal session there whose first prompt is
// "What is 17 plus 25? Reply with just the number." (made with `claude --model haiku` in ~/devos-spike-sandbox/phone-continue).
const SANDBOX = `${process.env.HOME}/devos-spike-sandbox/phone-continue`;
const { existsSync, readFileSync, rmSync } = await import('node:fs');
const taskHere = async () => ((await api('/api/tasks')).tasks as any[]).filter(t => t.folder === SANDBOX).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
const until = async (f: () => Promise<boolean>, ms: number, what: string) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await sleep(1500); } throw new Error(`timed out: ${what}`); };
const ended = (t: any) => t && !['running', 'waiting_approval', 'queued'].includes(t.status);
/** The sandbox session, and only it: the folder is checked before anything is typed (a tap once landed on another row
 *  when the list refreshed under it, opening one of the developer's real sessions; nothing was sent). */
const openSandboxSession = async () => {
  for (let i = 0; i < 3; i++) {
    await menu('Claude prompts'); await sleep(2500);   // the list refreshes when it opens: let it settle
    await tap(/^What is 17 plus 25/);
    try { await waitFor(/devos-spike-sandbox\/phone-continue/, 10_000); return; }
    catch { say('(another session opened: back out and try again)'); rawBack(); await sleep(800); }
  }
  throw new Error("couldn't open the sandbox session");
};
const box = async () => { const n = screen().find(n => n.cls === 'android.widget.EditText'); if (!n) throw new Error('no text box'); tapAt(n); await sleep(700); };

if (want('pick')) await step('pick Haiku · low on the phone (1.1)', async () => {
  await menu('Claude for builds');
  await tap(/^Model\nSame as Mac/); await tap(/^Haiku$/); await sleep(900);
  await tap(/^Effort\nSame as Mac/); await tap(/^low$/); await sleep(1200);
  const c = await api('/api/claude');
  if (c.model !== 'haiku' || c.effort !== 'low' || c.model_from !== 'phone') throw new Error(JSON.stringify(c));
  shot('picked'); rawBack(); await sleep(500);
});

if (want('continue')) await step('continue a terminal session from the phone: it works in that folder, on the picked Claude (6.1, 1.1)', async () => {
  rmSync(`${SANDBOX}/ANSWER.txt`, { force: true });
  await openSandboxSession(); await waitFor(/^Continue here: a copy carries on/);
  await box(); typeText('Create a file ANSWER.txt containing only the number you replied with.'); enter();
  const t0 = Date.now();
  await waitFor(/Haiku.*effort low|Stop|Done|Working/, 30_000);
  await until(async () => ended(await taskHere()), 240_000, 'the continued task to end');
  const t = await taskHere();
  say(`task ${t.id}: ${t.status} in ${((Date.now() - t0) / 1000).toFixed(0)} s; ran ${t.run_model} · ${t.run_effort} · ${t.run_mode}`);
  if (t.status !== 'done') throw new Error(`ended ${t.status}`);
  const f = existsSync(`${SANDBOX}/ANSWER.txt`) ? readFileSync(`${SANDBOX}/ANSWER.txt`, 'utf8').trim() : '(missing)';
  if (f !== '42') throw new Error(`ANSWER.txt: ${f}`);
  if (!/haiku/.test(t.run_model ?? '') || t.run_effort !== 'low') throw new Error(`ran on ${t.run_model} · ${t.run_effort}`);
  await sleep(1500); shot('continued');
});

if (want('card')) await step('opening the Mac session again leads to the phone\'s copy (6.1)', async () => {
  await openSandboxSession(); await waitFor(/^You continued this from the phone/);
  shot('card');
  await tap(/^You continued this from the phone/); await details();
});

/** The task's page with its details open (ADR 0046: a tap on the line under the project). */
const details = async () => { await waitFor(/ANSWER\.txt/, 15_000); if (!texts().some(x => /continued from the phone in/.test(x))) await tap(/ · [\s\S]*ANSWER\.txt/); await waitFor(/continued from the phone in/, 15_000); };

/** On the continued task's page: a follow-up that keeps the turn busy with `sleep <s>`. */
const busyFollowUp = async (s: number) => {
  const t = await taskHere();
  if (!texts().some(x => /continued from the phone in/.test(x))) { await openSandboxSession(); await tap(/^You continued this from the phone/); }
  await details();   // the sandbox task's page (its first message), never another
  await box();
  for (let i = 0; i < 3; i++) adb('shell', 'input', 'keyevent', 'KEYCODE_MOVE_END', ...Array(60).fill('KEYCODE_DEL'));   // a draft left in the box from an earlier try
  typeText(`Run the shell command: sleep ${s} (in the foreground, not in the background). Then reply done.`); await sleep(400);
  await tap(/^(Send follow-up|Resume)$/);   // (Enter makes a new line in this box)
  await until(async () => sleeping(s), 90_000, `sleep ${s} to start`);
  return t.id as string;
};
const sleeping = (s: number) => { try { execFileSync('pgrep', ['-f', `^sleep ${s}$`]); return true; } catch { return false; } };

if (want('stop')) await step('Stop on a working turn: Stopping… then stopped, within seconds, nothing left running (3.1)', async () => {
  const id = await busyFollowUp(47);
  await tap(/^Stop$/); await sleep(600); await tap(/^Stop$/);   // the button, then the dialog's
  const t0 = Date.now();
  await waitFor(/Stopping…|Stopped|stopped/, 10_000).catch(() => say('(no "Stopping…" seen: it may have stopped before the screen was read)'));
  shot('stopping');
  await until(async () => ended((await api('/api/tasks')).tasks.find((x: any) => x.id === id)), 20_000, 'the task to stop');
  say(`stopped in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await sleep(1500);
  if (sleeping(47)) throw new Error('sleep 47 still running');
  shot('stopped');
});

const net = (on: boolean) => {
  if (on) { adb('shell', 'cmd', 'connectivity', 'set-package-networking-enabled', 'true', 'dev.devos.devos_phone'); adb('shell', 'cmd', 'connectivity', 'set-chain3-enabled', 'false'); }
  else { adb('shell', 'cmd', 'connectivity', 'set-chain3-enabled', 'true'); adb('shell', 'cmd', 'connectivity', 'set-package-networking-enabled', 'false', 'dev.devos.devos_phone'); }
};
if (want('offlinestop')) await step('Stop pressed with the Mac out of reach: kept, shown as waiting, sent on reconnect (3.1)', async () => {
  const id = await busyFollowUp(58);
  net(false);
  try {
    await sleep(1500);
    await tap(/^Stop$/); await sleep(600); await tap(/^Stop$/);
    await waitFor(/Stop is waiting for your Mac/, 45_000);
    shot('stop-pending');
    const t = (await api('/api/tasks')).tasks.find((x: any) => x.id === id);
    if (ended(t) || !sleeping(58)) throw new Error(`the Mac stopped it without the phone? ${t?.status}`);
    say('the Mac has not heard the Stop yet; turning the network back on');
  } finally { net(true); }
  const t0 = Date.now();
  await until(async () => ended((await api('/api/tasks')).tasks.find((x: any) => x.id === id)), 60_000, 'the pending Stop to arrive and stop the task');
  say(`stopped ${((Date.now() - t0) / 1000).toFixed(1)} s after the network came back`);
  await sleep(1500);
  if (sleeping(58)) throw new Error('sleep 58 still running');
  shot('stop-sent');
});

if (want('speech')) await step('the speech model comes from the Mac and is ready on the phone (4.1)', async () => {
  await menu('Notes on this phone');
  if (!texts().some(t => /^Ready: when the Mac is out of reach/.test(t))) {
    const t0 = Date.now();
    await tap(/^Get it from the Mac$/);
    await waitFor(/^Ready: when the Mac is out of reach/, 300_000);
    say(`model downloaded and checked in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  shot('speech-ready'); rawBack(); await sleep(500);
});

// ---- Preview (2026-12-18): a Vite frontend and its backend in the sandbox (~/devos-spike-sandbox/preview-demo, linked as
// preview-demo-web and preview-demo-api), started from the phone and opened in its browser; then a change on the Mac
// shows up there without a reload. The browser's text is read (no screenshot of it is kept: it isn't DevOS).
const focus = () => adb('shell', 'dumpsys', 'window').toString().match(/mCurrentFocus=Window\{[^}]* ([\w.]+)\//)?.[1] ?? '';
const startRow = async (project: string) => {
  const row = await scrollTo(new RegExp(`^${project}\\n`));
  const btn = screen().filter(n => /^Start$/.test(n.text) && Math.abs(n.y - row.y) < 120)[0];
  if (!btn) throw new Error(`no Start button next to ${project}`);
  tapAt(btn); await sleep(1500);
};
const browserText = async (re: RegExp, ms: number) => {
  const end = Date.now() + ms; let last: string[] = [];
  while (Date.now() < end) { if (focus() !== 'dev.devos.devos_phone') { last = texts(); if (last.some(t => re.test(t))) return last; } await sleep(1500); }
  throw new Error(`browser never showed /${re.source}/ (focus ${focus()}; text ${JSON.stringify(last.slice(0, 12))})`);
};
if (want('preview')) await step("a frontend and its backend, started from the phone, open in its browser and update live", async () => {
  const label = `${process.env.HOME}/devos-spike-sandbox/preview-demo/web/label.js`;
  (await import('node:fs')).writeFileSync(label, "export const label = 'Preview demo v1';\n");
  await menu('Preview'); await waitFor(/^Running on your Mac$/);
  await startRow('preview-demo-api');
  await until(async () => (await api('/api/previews')).servers.some((s: any) => s.port === 5101), 60_000, 'the backend on :5101');
  say('backend running on :5101');
  await startRow('preview-demo-web');
  // The demo page pings its backend with the title it shows (on load, and after each live update); the backend logs
  // which browser did. Chrome doesn't expose page text to adb, and screenshots are only taken of DevOS.
  const apiLog = async () => { const s = (await api('/api/previews')).servers.find((x: any) => x.project === 'preview-demo-api' && x.by === 'devos');
    return s ? ((await api(`/api/previews/${s.id}/log`)).lines as string[]).join('\n') : ''; };
  const t0 = Date.now();
  await until(async () => /ping from Android browser showing: Preview demo v1/.test(await apiLog()), 90_000, "the phone's browser to load the page and reach its backend");
  say(`the phone's browser (${focus()}) loaded the page and reached its backend through the preview, ${((Date.now() - t0) / 1000).toFixed(0)} s after Start`);
  (await import('node:fs')).writeFileSync(label, "export const label = 'Preview demo v2 (changed on the Mac)';\n");
  const t1 = Date.now();
  await until(async () => /ping from Android browser showing: Preview demo v2 \(changed on the Mac\)/.test(await apiLog()), 30_000, 'the change to show on the phone');
  say(`the change showed on the phone ${((Date.now() - t1) / 1000).toFixed(1)} s after the file was saved (live update, no reload)`);
  adb('shell', 'am', 'start', '-n', 'dev.devos.devos_phone/.MainActivity'); await sleep(1500);
  await scrollTo(/preview-demo-web · Vite · :\d+/); shot('preview-list');
});

if (want('reset')) await step('back to "Same as Mac"', async () => {
  await api('/api/claude', { method: 'POST', body: JSON.stringify({ model: '', effort: '' }) });
  const c = await api('/api/claude'); if (c.model_from !== 'mac') throw new Error(JSON.stringify(c));
});

await toHome();
console.log(`\n${results.filter(r => r.startsWith('PASS')).length}/${results.length} passed`);
for (const r of results) console.log(r);
