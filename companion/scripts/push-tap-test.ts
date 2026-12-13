// Tapping a DevOS notification opens its task: with the app in the background, and after Android killed it.
// No Claude calls: a test push carries the id of an existing task. Needs the phone unlocked.
// Usage: npx tsx scripts/push-tap-test.ts [screenshot dir]
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { PORT, bindHost } from '../src/config.ts';

const SHOTS = process.argv[2] ?? '/tmp/devos-push-test'; mkdirSync(SHOTS, { recursive: true });
const ADB = `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`;
const DEVICE = execFileSync(ADB, ['devices']).toString().split('\n').slice(1).map(l => l.split('\t')).find(p => p[1] === 'device')?.[0];
if (!DEVICE) throw new Error('no phone connected over adb');
const adb = (...a: string[]) => execFileSync(ADB, ['-s', DEVICE, ...a], { maxBuffer: 32 << 20 });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const URL_ = `http://${bindHost()}:${PORT}`; const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
const api = async (path: string, body?: unknown) => (await fetch(URL_ + path, { method: body ? 'POST' : 'GET',
  headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;

function screen(): { text: string; x: number; y: number }[] {
  adb('shell', 'uiautomator', 'dump', '/sdcard/devos-ui.xml');
  const xml = adb('exec-out', 'cat', '/sdcard/devos-ui.xml').toString().replace(/&#10;/g, '\n').replace(/&amp;/g, '&');
  return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(m => {
    const a = m[1]; const get = (k: string) => a.match(new RegExp(`${k}="([^"]*)"`))?.[1] ?? '';
    const [x1, y1, x2, y2] = (get('bounds').match(/\d+/g) ?? ['0', '0', '0', '0']).map(Number);
    return { text: get('text') || get('content-desc'), x: (x1 + x2) >> 1, y: (y1 + y2) >> 1 };
  });
}
async function waitFor(re: RegExp, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const n = screen().find(n => re.test(n.text)); if (n) return n; await sleep(700); }
  return null;
}

const task = (await api('/api/tasks')).tasks.find((t: any) => t.status !== 'queued');
if (!task) throw new Error('no task to open');
const want = new RegExp(task.prompt.slice(0, 25).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const results: string[] = [];

for (const mode of (process.env.MODE ? [process.env.MODE] : ['background', 'killed']) as ('background' | 'killed')[]) {
  adb('shell', 'cmd', 'statusbar', 'collapse');
  adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await sleep(1500);
  if (mode === 'killed') { adb('shell', 'am', 'kill', 'dev.devos.devos_phone'); await sleep(1500); }
  const sent = await api('/api/push-test', { task_id: task.id });
  await sleep(4000);
  adb('shell', 'cmd', 'statusbar', 'expand-notifications'); await sleep(3000);   // let the shade finish sliding down
  const n = await waitFor(/Test notification: push works/, 10_000);
  if (!n) { writeFileSync(`${SHOTS}/no-notification-${mode}.png`, adb('exec-out', 'screencap', '-p')); results.push(`FAIL  ${mode}: notification not in the shade (sent ${sent.sent})`); continue; }
  adb('shell', 'input', 'tap', String(n.x), String(n.y));
  let opened = await waitFor(want, 10_000);
  if (!opened) { const again = await waitFor(/Test notification: push works/, 2000); if (again) { adb('shell', 'input', 'tap', String(again.x), String(again.y)); results.push(`note  ${mode}: first tap didn't open it; tapped again`); opened = await waitFor(want, 15_000); } }
  writeFileSync(`${SHOTS}/tapped-${mode}.png`, adb('exec-out', 'screencap', '-p'));
  results.push(`${opened ? 'PASS' : 'FAIL'}  ${mode}: tapping the notification opens task ${task.id}`);
}
console.log(results.join('\n'));
