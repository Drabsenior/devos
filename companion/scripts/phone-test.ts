// End-to-end test on the real phone, driven over adb (wireless debugging): the same steps the developer did by hand.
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
    const a = m[1] ?? m[2]; const get = (k: string) => a.match(new RegExp(`${k}="([^"]*)"`))?.[1] ?? '';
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
const back = () => adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
const keyboardUp = () => /mInputShown=true/.test(adb('shell', 'dumpsys', 'input_method').toString());
function shot(name: string) { writeFileSync(`${SHOTS}/${name}.png`, adb('exec-out', 'screencap', '-p')); }

const results: string[] = [];
async function step(name: string, f: () => Promise<unknown>) {
  try { await f(); results.push(`PASS  ${name}`); say(`PASS ${name}`); }
  catch (e) { results.push(`FAIL  ${name}: ${(e as Error).message.slice(0, 300)}`); say(`FAIL ${name}: ${(e as Error).message.slice(0, 300)}`); shot(`fail-${results.length}`); throw e; }
}

async function toTaskList() {
  adb('shell', 'am', 'start', '-n', 'dev.devos.devos_phone/.MainActivity'); await sleep(800);
  for (let i = 0; i < 5 && !texts().some(t => /^New task$/.test(t)); i++) { back(); await sleep(700); }
  await waitFor(/^New task$/, 10_000);
}
async function newTask(prompt: string, queue = false) {
  await tap(/^New task$/);
  await tap(/^Project$/);
  await tap(/^project-a$/);
  const field = screen().find(n => n.cls === 'android.widget.EditText')!; tapAt(field); await sleep(400);
  typeText(prompt); await sleep(400);
  back(); await sleep(400);              // close the keyboard
  await tap(queue ? /^Queue$/ : /^Start now$/);
}

try {
  if (/isKeyguardShowing=true/.test(adb('shell', 'dumpsys', 'window').toString())) throw new Error('the phone is locked: unlock it and run again');
  adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
  await step('app open on the task list, connected', async () => { await toTaskList(); await waitFor(/^live$/, 20_000); });
  const ONLY = process.env.ONLY;   // ONLY=leave or ONLY=inbox runs just that part
  if (!ONLY) {
  await step('Mac line shows power state', async () => { await waitFor(/On (power|battery)/); shot('1-task-list'); });

  await step('start a task from the phone', () => newTask('Create a file PHONE_TEST.md containing the word ok. Then reply done.'));
  await step('approval card appears; Allow', async () => { await waitFor(/The agent wants to/, 60_000); shot('2-approval'); await tap(/^Allow$/); });
  await step('task finishes', async () => { await waitFor(/Finished/, 90_000); shot('3-finished'); });
  await step('review shows the file and a clean merge', async () => {
    await tap(/^Review changes$/); await waitFor(/PHONE_TEST\.md/, 20_000); await waitFor(/Merges cleanly/); shot('4-review');
  });
  await step('discard cleans up', async () => { await tap(/^Discard$/); await tap(/^Discard$/); await waitFor(/^Discarded$|Discarded/, 20_000); });

  await toTaskList();
  await step('start a long task', () => newTask('Run sleep 20 and then echo hi as one Bash command. Then reply done.'));
  await step('live "Running for" line while the command runs', async () => { await waitFor(/Running for \d+ s/, 60_000); shot('5-running'); });
  await step('Stop shows Stopped and no internal error', async () => {
    await tap(/^Stop$/); await tap(/^Stop$/);           // the button, then the dialog's button
    await waitFor(/Stopped/, 30_000);
    if (texts().some(t => /ede_diagnostic|Claude Code returned an error/.test(t))) throw new Error('internal error text is shown');
    shot('6-stopped');
  });
  await step('Resume continues and finishes', async () => {
    const field = screen().find(n => n.cls === 'android.widget.EditText')!; tapAt(field); await sleep(300);
    typeText('continue'); await sleep(300);
    await tap(/^Resume$/);
    await waitFor(/Resumed|You: continue/, 20_000);
    await waitFor(/Finished/, 120_000); shot('7-resumed-finished');
  });
  await step('discard the long task', async () => { await tap(/^Review changes$/); await tap(/^Discard$/, 20_000); await tap(/^Discard$/); await waitFor(/Discarded/, 20_000); });
  }

  if (!ONLY || ONLY === 'leave') {
  await toTaskList();
  await step('queue a task for before you leave', async () => { await newTask('Create a file LEAVE_TEST.md containing ok. Then reply done.', true); await sleep(800); });
  await step('Before you leave shows the Mac checks and the queued task', async () => {
    await toTaskList(); await tap(/^Before you leave\n/);   // the banner: title and subtitle in one node
    await waitFor(/^Your Mac$/, 20_000); await waitFor(/Claude Code and git found/); await waitFor(/LEAVE_TEST\.md/);
    const s = texts(); say(`leave screen: ${JSON.stringify(s.filter(t => /Run|Edit|asks|approved|said no|Start \d/.test(t)))}`);
    shot('8-before-you-leave');
  });
  let asked = 0;
  await step('Start from Before you leave; the task finishes', async () => {
    await tap(/^Start 1 task$/); await waitFor(/^New task$/, 15_000);
    tapAt(screen().find(n => /LEAVE_TEST\.md/.test(n.text) && /Running|Needs you|Finished|Done/.test(n.text)) ?? await waitFor(/LEAVE_TEST\.md[\s\S]*(Running|Done)/, 15_000)); await sleep(500);   // the new one, not an older discarded one
    const end = Date.now() + 120_000;
    while (Date.now() < end) {
      const s = texts();
      if (s.some(t => /Finished/.test(t))) break;
      if (s.some(t => /The agent wants to/.test(t))) { asked++; shot(`9-asked-${asked}`); await tap(/^Allow$/); }
      await sleep(1000);
    }
    await waitFor(/Finished/, 5_000); shot('10-leave-task-finished'); say(`approvals needed: ${asked}`);
  });
  await step('discard the queued task\'s work', async () => { await tap(/^Review changes$/); await tap(/^Discard$/, 20_000); await tap(/^Discard$/); await waitFor(/Discarded/, 20_000); });
  await toTaskList();
  }

  if (ONLY === 'terminal') {   // the terminal fallback: open one from the menu, type a command, check the Mac's screen, close it
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string, body?: unknown) => (await fetch(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  for (const t of (await api('/api/terminals')).terminals) await api(`/api/terminals/${t.id}/close`, {});
  await toTaskList();
  let id = '';
  await step('Terminals opens from the menu and starts a shell in project-a', async () => {
    await tap(/^Show menu$/); await tap(/^Terminals$/); await waitFor(/^New terminal$/);
    await tap(/^Start in/); await tap(/^project-a$/); await tap(/^New terminal$/);
    await waitFor(/^Ctrl \+ key$/, 20_000);
    for (let i = 0; i < 20 && !id; i++) { id = (await api('/api/terminals')).terminals[0]?.id ?? ''; await sleep(300); }
    if (!id) throw new Error('no terminal on the Mac');
    shot('18-terminal-open');
  });
  await step('the page shows the labelled key bar and goes live', async () => {
    for (const k of [/^Esc$/, /^Tab$/, /^Shift\+Tab$/, /^Ctrl\+C$/, /^↑ Up$/, /^Enter$/]) await waitFor(k, 5000);
    await waitFor(/^live$/, 15_000);
  });
  await step('typing on the phone runs a command in project-a', async () => {
    await sleep(1500);
    typeText('echo PHONE_$((6*7)); pwd'); await sleep(500);
    await tap(/^Enter$/);
    let txt = '';
    for (let i = 0; i < 20 && !/PHONE_42/.test(txt); i++) { txt = (await api(`/api/terminals/${id}/screen`)).text ?? ''; await sleep(500); }
    if (!/PHONE_42/.test(txt) || !/devos-spike-sandbox\/project-a/.test(txt.replace(/\n/g, ''))) throw new Error(`screen: ${JSON.stringify(txt.slice(-300))}`);
    shot('19-terminal-typed');
  });
  await step('the session takes the phone\'s screen size', async () => {
    const s = await api(`/api/terminals/${id}/screen`);
    if (!(s.cols >= 30 && s.cols <= 80)) throw new Error(`${s.cols}x${s.rows}`);
    say(`phone terminal size ${s.cols}x${s.rows}`);
  });
  await step('the sticky Ctrl key works (Ctrl + key, then c, cancels a running command)', async () => {
    typeText('sleep 30'); await tap(/^Enter$/); await sleep(800);
    await tap(/^Ctrl \+ key$/); typeText('c'); await sleep(1200);
    typeText('echo AFTER_CTRL'); await tap(/^Enter$/);
    let txt = '';
    for (let i = 0; i < 12 && !/^AFTER_CTRL/m.test(txt); i++) { txt = (await api(`/api/terminals/${id}/screen`)).text ?? ''; await sleep(500); }
    if (!/\^C/.test(txt) || !/^AFTER_CTRL/m.test(txt)) throw new Error(`screen: ${JSON.stringify(txt.slice(-300))}`);
  });
  await step('back to the app; the terminal is listed and closes', async () => {
    back(); await sleep(800); back(); await sleep(800);
    if (!texts().some(t => /^Terminals$/.test(t) || /^New terminal$/.test(t))) await toTaskList();
    if (!texts().some(t => /^New terminal$/.test(t))) { await tap(/^Show menu$/); await tap(/^Terminals$/); }
    await waitFor(/^project-a/, 10_000); shot('20-terminals-list');
    await tap(/^Close$/); await sleep(1000);
    if ((await api('/api/terminals')).terminals.length) throw new Error('still open on the Mac');
  });
  await toTaskList();
  }

  if (ONLY === 'usage') {   // the usage line and screen; one usage check (no model call)
  await toTaskList();
  await step('the task list shows the plan usage line', async () => { await waitFor(/^Claude plan\n5 h \d+%\nweek \d+%$/, 20_000); shot('16-usage-line'); });
  await step('the usage screen shows both windows with reset times', async () => {
    await tap(/^Claude plan\n/); await waitFor(/5-hour window/, 15_000); await waitFor(/This week/);
    await waitFor(/resets /); await waitFor(/as of \d\d:\d\d/); shot('17-usage-screen');
  });
  await step('Check now reads usage again', async () => { await tap(/^Check now$/); await sleep(4000); await waitFor(/as of \d\d:\d\d/); });
  await toTaskList();
  }

  if (ONLY === 'voice') {   // a short memo from the phone's microphone (whatever the room says), through Gemini; at most one router call
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string, body?: unknown) => (await fetch(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  adb('shell', 'pm', 'grant', 'dev.devos.devos_phone', 'android.permission.RECORD_AUDIO');
  const before = new Set((await api('/api/inbox')).items.map((i: any) => i.id));
  await toTaskList();
  await step('open Notes', async () => { await tap(/^Notes$/); await waitFor(/^Add note$/); });
  await step('record a few seconds, stop and send', async () => {
    await tap(/^Record a voice memo$/); await waitFor(/^Recording \d/, 10_000); shot('14-recording'); await sleep(4000);
    await tap(/^Stop and send$/);
  });
  await step('the memo reaches the Mac and is transcribed (or "no words")', async () => {
    const end = Date.now() + 90_000; let it: any;
    while (Date.now() < end) { it = (await api('/api/inbox')).items.find((i: any) => !before.has(i.id) && i.source === 'voice'); if (it && it.status === 'new') break; await sleep(1500); }
    shot('15-memo-card'); say(`memo: status=${it?.status} text=${JSON.stringify(it?.text)} error=${it?.error} suggestion=${it?.suggestion}`);
    if (!it || it.status !== 'new' || (!it.text && !/catch any words|hear any speech/.test(it.error ?? ''))) throw new Error(`memo ended as ${JSON.stringify(it)}`);
    await api(`/api/inbox/${it.id}/act`, { action: 'dismiss' });
  });
  await toTaskList();
  }

  if (ONLY === 'notes') {   // notes: typed with nothing to pick, filed with guesses, changed later, a reminder push and its tap. One Haiku call.
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const { DatabaseSync } = await import('node:sqlite');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string, body?: unknown) => (await fetch(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  const sql = (q: string, ...a: any[]) => { const d = new DatabaseSync(new URL('../data/devos.sqlite', import.meta.url).pathname); try { d.prepare(q).run(...a); } finally { d.close(); } };
  const P = 'devos-test-notes';   // a test project; everything it leaves is removed at the end
  const cleanup = async () => {   // dismiss through the API first, so the phone hears about it, then remove the rows
    for (const i of (await api('/api/inbox')).items) if (i.text.includes(P) && ['new', 'note'].includes(i.status)) await api(`/api/inbox/${i.id}/act`, { action: 'dismiss' });
    sql('delete from ideas where project = ?', P); sql("delete from inbox where text like ?", `%${P}%`); sql('delete from projects where name = ?', P);
  };
  const jot = async (text: string) => {
    const field = screen().find(n => n.cls === 'android.widget.EditText')!; tapAt(field); await sleep(400);
    typeText(text); await sleep(600); if (keyboardUp()) { back(); await sleep(400); } await tap(/^Add note$/);
  };
  const testNote = async () => (await api('/api/ideas')).ideas.find((i: any) => i.project === P);
  await cleanup();
  await api('/api/projects', { name: P, description: 'A test project for DevOS notes: a workout tracker' });
  try {
    await toTaskList();
    await step('open Notes', async () => { await tap(/^Notes$/); await waitFor(/^Add note$/); });
    await step('a typed note files itself, with a guessed project and urgency', async () => {
      await jot(`${P}: a streak counter for workouts would be nice`);
      await waitFor(/Filed in devos-test-notes/, 60_000); shot('21-note-filed');
      const n = await testNote();
      if (!n || n.urgency_by !== 'ai' || n.status !== 'idea') throw new Error(`note: ${JSON.stringify(n)}`);
      console.log(`  guessed urgency: ${n.urgency}`);
    });
    await step('the board shows it under its project', async () => {
      await waitFor(new RegExp(`^${P}`), 15_000); await waitFor(/streak counter/i); shot('22-notes-board');
    });
    await step('change its urgency and mark it "Built, not deployed"', async () => {
      await tap(/^Change$/); await sleep(800);   // the just-filed card's button opens the note
      await waitFor(/^How urgent\? \(DevOS guessed\)$/, 10_000);
      await tap(/^This week$/); await sleep(1200);
      await tap(/^Built, not deployed$/); await sleep(1200);
      const n = await testNote(); if (n?.status !== 'built' || n?.urgency !== 'week' || n?.urgency_by !== 'you') throw new Error(`note: ${JSON.stringify(n)}`);
      shot('23-note-sheet'); back(); await sleep(500);
    });
    await step('a reminder arrives as a push, and tapping it opens Notes with the note due', async () => {
      adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await sleep(1000);
      sql('update ideas set remind_at = ? where project = ?', new Date(Date.now() - 60_000).toISOString(), P);
      const r = await api('/api/ideas/check', {}); if (!r.due?.length) throw new Error('nothing came due');
      await sleep(4000);
      adb('shell', 'cmd', 'statusbar', 'expand-notifications'); await sleep(1500);
      const n = await waitFor(/note to look at|Notes to look at|streak counter/i, 20_000);   // no screenshot: the shade shows other apps
      tapAt(n); await sleep(2500);
      await waitFor(/^Due now$/, 15_000); shot('25-notes-due');
    });
  } finally {
    await cleanup();
  }
  await toTaskList();
  }

  if (ONLY === 'autorun') {   // the Automatic runs screen: the defaults, the 5-hour switch (restored), the next chance. No model calls.
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string, body?: unknown) => (await fetch(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  const before = (await api('/api/autorun')).settings;
  try {
    await toTaskList();
    await step('menu → Automatic runs', async () => {
      await tap(/^Show menu$/); await sleep(600); await tap(/^Automatic runs$/);
      await waitFor(/^Before the weekly usage resets/, 10_000); await waitFor(/^(Next chance|Can run now|Running now|Not now)/); shot('31-autorun');
    });
    await step('the 5-hour switch turns that option on and off', async () => {
      await tap(/^Before each 5-hour window resets/); await sleep(1500);
      if ((await api('/api/autorun')).settings.five_hour !== !before.five_hour) throw new Error('did not change');
      await tap(/^Before each 5-hour window resets/); await sleep(1500);
      if ((await api('/api/autorun')).settings.five_hour !== before.five_hour) throw new Error('did not change back');
    });
  } finally {
    await api('/api/autorun', before);
  }
  await toTaskList();
  }

  if (!ONLY || ONLY === 'inbox') {   // the thought inbox: two Haiku router calls, no agent runs
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string, body?: unknown) => (await fetch(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  const jot = async (text: string) => {
    const field = screen().find(n => n.cls === 'android.widget.EditText')!; tapAt(field); await sleep(400);
    typeText(text); await sleep(600); if (keyboardUp()) { back(); await sleep(400); } await tap(/^Add note$/);
  };
  for (const i of (await api('/api/inbox')).items) if (/cube function|renew the domain/.test(i.text) && ['new', 'note'].includes(i.status)) await api(`/api/inbox/${i.id}/act`, { action: 'dismiss' });
  await toTaskList();
  await step('open Notes', async () => { await tap(/^Notes$/); await waitFor(/^Add note$/); });
  await step('a request for work now is suggested as a task for project-a', async () => {
    await jot('start a task now: add a cube function to the math utils');
    await waitFor(/^Queue$/, 60_000); const it = (await api('/api/inbox')).items.find((i: any) => /cube function/.test(i.text) && i.status === 'new'); const sg = JSON.parse(it?.suggestion ?? '{}'); if (sg.decision !== 'new_task' || sg.project !== 'project-a') throw new Error(`suggested ${sg.decision} ${sg.project}`); shot('11-inbox-suggestion');
  });
  await step('queue it from the suggestion', async () => { await tap(/^Queue$/); await waitFor(/^Open task$/, 15_000); });
  await step('a personal reminder files itself under "general"', async () => {
    await jot('remember to renew the domain next week');
    await waitFor(/Filed in general/, 60_000); shot('12-general-note');
    const n = (await api('/api/ideas')).ideas.find((i: any) => /renew the domain/i.test(i.text));
    if (n?.project !== 'general') throw new Error(`filed in ${n?.project}`);
    await api(`/api/ideas/${n.id}`, { status: 'dropped' });
  });
  await step('projects screen', async () => { await tap(/^Projects$/); await waitFor(/Small JavaScript math utility/); shot('13-projects'); back(); });
  const queued = (await api('/api/tasks')).tasks.filter((t: any) => t.status === 'queued' && /cube function/.test(t.prompt));
  for (const t of queued) await api(`/api/tasks/${t.id}/discard`, {});
  await toTaskList();
  }
} catch (e) { if (!results.some(r => r.startsWith('FAIL'))) results.push(`FAIL  before the first step: ${(e as Error).message}`); }
console.log('\n' + results.join('\n'));
console.log(`${results.filter(r => r.startsWith('PASS')).length}/${results.length} passed · screenshots in ${SHOTS}`);
