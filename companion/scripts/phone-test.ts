// End-to-end test on the real phone, driven over adb (wireless debugging): the same steps the developer did by hand.
// Reads the screen with uiautomator (Flutter exposes its text to it) and taps with `input tap`.
// Needs: the phone unlocked with the DevOS app installed and paired, the companion running. Two tiny Haiku tasks.
// Usage: npx tsx scripts/phone-test.ts [screenshot dir]
// RETURN=<task id>: at the end, pass or fail, open that task again (the developer is in its chat while the test drives the phone).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const SHOTS = process.argv[2] ?? '/tmp/devos-phone-test'; mkdirSync(SHOTS, { recursive: true });
const ADB = `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`;
const findDevice = () => execFileSync(ADB, ['devices']).toString().split('\n').slice(1).map(l => l.split('\t')).find(p => p[1] === 'device')?.[0];
let DEVICE = findDevice();
if (!DEVICE) throw new Error('no phone connected over adb');
const adb = (...a: string[]): Buffer => {
  const run = () => execFileSync(ADB, ['-s', DEVICE!, ...a], { maxBuffer: 32 << 20 });
  try { return run(); }
  catch (e) {   // wireless debugging drops for a moment and may come back under another name (2026-12-22): the command never arrived, so send it again
    if (!/device offline|device '.*' not found/.test(String((e as any).stderr))) throw e;
    for (let i = 0; i < 20; i++) { execFileSync('sleep', ['1']); const d = findDevice(); if (d) { DEVICE = d; return run(); } }
    throw e;
  }
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const t0 = Date.now(); const say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${s}`);

type Node = { text: string; cls: string; clickable: boolean; x: number; y: number; top: number; bottom: number };
function screen(): Node[] {
  for (let i = 0; ; i++) { try { adb('shell', 'uiautomator', 'dump', '/sdcard/devos-ui.xml'); break; } catch (e) { if (i >= 3) throw e; execFileSync('sleep', ['1']); } }
  const xml = adb('exec-out', 'cat', '/sdcard/devos-ui.xml').toString();
  const unesc = (s: string) => s.replace(/&#10;/g, '\n').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  return [...xml.matchAll(/<node ([^>]*)>|<node ([^>]*)\/>/g)].map(m => {
    const a = m[1] ?? m[2]; const get = (k: string) => { const m = a.match(new RegExp(`\\b${k}=(?:"([^"]*)"|'([^']*)')`)); return m?.[1] ?? m?.[2] ?? ''; };   // single quotes when the text has double quotes
    const [x1, y1, x2, y2] = get('bounds').match(/\d+/g)!.map(Number);
    return { text: unesc(get('text') || get('content-desc')), cls: get('class'), clickable: get('clickable') === 'true', x: (x1 + x2) >> 1, y: (y1 + y2) >> 1, top: y1, bottom: y2 };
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
  await inMenu(new RegExp(`^${name}\\n`)); await tap(new RegExp(`^${name}\\n`)); await sleep(600);
}
/** A row of the open side menu, scrolled into view (it is longer than the screen). */
async function inMenu(re: RegExp) {
  const there = () => screen().some(n => re.test(n.text) && n.y > 150 && n.y < 2100);
  for (const [from, to] of [['1700', '700'], ['700', '1700']]) for (let k = 0; k < 5 && !there(); k++) { adb('shell', 'input', 'swipe', '400', from, '400', to, '300'); await sleep(600); }
}
const onHome = () => texts().some(t => /^Open navigation menu$/.test(t));   // only Home has the menu button
async function toHome() {
  adb('shell', 'am', 'start', '-n', 'dev.devos.devos_phone/.MainActivity'); await sleep(800);
  for (let i = 0; i < 6 && !onHome(); i++) { rawBack(); await sleep(700); }
  await waitFor(/^Open navigation menu$/, 10_000);
  for (let k = 0; k < 6 && !texts().some(t => /^(Connection|Mac)\n/.test(t)); k++) { adb('shell', 'input', 'swipe', '540', '500', '540', '1900', '250'); await sleep(700); }   // back to the top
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
/** The Now tab: what needs you, what's working, what finished; "New task" is there. */
async function toNow() { await menu('All sessions'); }
const toTaskList = toNow;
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
  await step('app open on Home, connected', async () => { await toHome(); await waitFor(/^live$/, 20_000); });
  const ONLY = process.env.ONLY;   // ONLY=leave or ONLY=inbox runs just that part
  if (!ONLY) {
  await step('Mac line shows power state', async () => { await waitFor(/On power|Battery \d+%/); shot('1-task-list'); });

  await step('start a task from the phone', async () => { await toTaskList(); await newTask('Create a file PHONE_TEST.md containing the word ok. Then reply done.'); });
  await step('approval card appears; Allow', async () => { await tap(/^Allow this\? /, 60_000); await waitFor(/The agent wants to/); shot('2-approval'); await tap(/^Allow$/); });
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
    await toNow(); await tap(/^Before you leave\n/);   // the banner: title and subtitle in one node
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
      if (s.some(t => /^Allow this\? /.test(t)) && !s.some(t => /The agent wants to/.test(t))) { await tap(/^Allow this\? /); continue; }   // folded into a bar (ADR 0046)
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
  const api = async (path: string, body?: unknown) => (await fetchRetry(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  for (const t of (await api('/api/terminals')).terminals) await api(`/api/terminals/${t.id}/close`, {});
  await toTaskList();
  let id = '';
  await step('Terminals opens from the menu and starts a shell in project-a', async () => {
    await menu('Terminals'); await waitFor(/^New terminal$/);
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
    if (!texts().some(t => /^New terminal$/.test(t))) { await menu('Terminals'); }
    await waitFor(/^project-a/, 10_000); shot('20-terminals-list');
    await tap(/^Close$/); await sleep(1000);
    if ((await api('/api/terminals')).terminals.length) throw new Error('still open on the Mac');
  });
  await toTaskList();
  }

  if (ONLY === 'usage') {   // the usage line and screen; one usage check (no model call)
  await toHome();
  await step('Home shows the session and week tiles', async () => { await waitFor(/^Session\n\d+%/, 20_000); await waitFor(/^Week\n\d+%/); shot('16-usage-tiles'); });
  await step('the usage screen shows both windows with reset times', async () => {
    await tap(/^Session\n/); await waitFor(/5-hour window/, 15_000); await waitFor(/This week/);
    await waitFor(/resets /); await waitFor(/as of \d+:\d\d/); shot('17-usage-screen');
  });
  await step('Check now reads usage again', async () => { await tap(/^Check now$/); await sleep(4000); await waitFor(/as of \d+:\d\d/); });
  {
    const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
    const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
    const api = async (path: string, body?: unknown) => (await fetchRetry(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
    const before = (await api('/api/usage')).notify;
    try {
      await step('the "Notify me" switches change what the Mac sends', async () => {
        for (let k = 0; k < 6 && !texts().some(t => /^When it resets/.test(t)); k++) { adb('shell', 'input', 'swipe', '540', '1700', '540', '700', '300'); await sleep(700); }
        shot('18-usage-notify');
        await tap(/^When it resets/); await sleep(1500);
        if ((await api('/api/usage')).notify.reset !== !before.reset) throw new Error('did not change');
        await tap(/^When it resets/); await sleep(1500);
        if ((await api('/api/usage')).notify.reset !== before.reset) throw new Error('did not change back');
      });
    } finally { await api('/api/usage/notify', before); }
  }
  await toNow();
  await step('tasks are grouped by project', async () => {
    const projects = (await (await import('../src/agent.ts')).listProjects());
    await waitFor(new RegExp(`^(${projects.join('|')})\\n`), 10_000); shot('19-tasks-by-project');
  });
  }

  if (ONLY === 'voice') {   // a short memo from the phone's microphone (whatever the room says), through Gemini; at most one router call
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string, body?: unknown) => (await fetchRetry(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  adb('shell', 'pm', 'grant', 'dev.devos.devos_phone', 'android.permission.RECORD_AUDIO');
  const before = new Set((await api('/api/inbox')).items.map((i: any) => i.id));
  await toTaskList();
  await step('open Notes', async () => { await menu('Notes'); await waitFor(/^Add$/); });
  const uid = execFileSync('id', ['-u']).toString().trim(), plist = `${process.env.HOME}/Library/LaunchAgents/dev.devos.companion.plist`;
  await step('with the Mac unreachable, a memo is kept on the phone (not lost)', async () => {
    await toHome();
    execFileSync('launchctl', ['bootout', `gui/${uid}/dev.devos.companion`]); await sleep(3000);   // the companion stops (back in a moment)
    try {
      await tap(/^Add$/); await sleep(900); await tap(/^Record$/); await waitFor(/^Recording \d/, 10_000); shot('14-recording'); await sleep(4000);
      await tap(/^Stop and send$/);
      await waitFor(/Saved on your phone/, 60_000);
      await toHome(); await scrollTo(/voice note not sent yet/, 4); shot('14b-not-sent');
    } finally {
      execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plist]);   // the companion is back; the phone sends the memo by itself
    }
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
  const api = async (path: string, body?: unknown) => (await fetchRetry(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  const sql = (q: string, ...a: any[]) => { const d = new DatabaseSync(new URL('../data/devos.sqlite', import.meta.url).pathname); try { d.prepare(q).run(...a); } finally { d.close(); } };
  const P = 'devos-test-notes';   // a test project; everything it leaves is removed at the end
  const cleanup = async () => {   // dismiss through the API first, so the phone hears about it, then remove the rows
    for (const i of (await api('/api/inbox')).items) if (i.text.includes(P) && ['new', 'note'].includes(i.status)) await api(`/api/inbox/${i.id}/act`, { action: 'dismiss' });
    sql('delete from ideas where project = ?', P); sql("delete from inbox where text like ?", `%${P}%`); sql('delete from projects where name = ?', P);
  };
  const jot = async (text: string) => {   // the "+" opens one rounded box; Enter sends it, then you pick what it becomes
    await tap(/^Add$/); await sleep(900); await waitFor(/^Record$/);
    const field = screen().find(n => n.cls === 'android.widget.EditText')!; tapAt(field); await sleep(900);
    typeText(text); await sleep(600); enter();
    await tap(/^Keep as note$/, 60_000); await waitFor(/^Kept as a note in /, 10_000); await tap(/^Open$/); await sleep(800);
  };
  const testNote = async () => (await api('/api/ideas')).ideas.find((i: any) => i.project === P);
  await cleanup();
  await api('/api/projects', { name: P, description: 'A test project for DevOS notes: a workout tracker' });
  try {
    await toTaskList();
    await step('open Notes', async () => { await menu('Notes'); await waitFor(/^Add$/); });
    await step('a typed note: Keep as note says where it went and opens it, with guesses and a kind', async () => {
      await jot(`${P}: a streak counter for workouts would be nice`);
      for (let i = 0; i < 60 && !(await testNote()); i++) await sleep(1000);   // filed on the Mac
      await waitFor(/streak counter/i, 15_000); await waitFor(/^Chat$/, 15_000);   // the note itself is open: Chat is offered
      const n = await testNote();
      if (!n || n.urgency_by !== 'ai' || n.status !== 'idea' || !n.kind) throw new Error(`note: ${JSON.stringify(n)}`);
      await waitFor(new RegExp(`^${n.kind[0].toUpperCase()}${n.kind.slice(1)}$`), 5_000);   // its kind, shown under the title
      shot('21-note-open'); console.log(`  guessed urgency: ${n.urgency}, kind: ${n.kind}`);
    });
    await step('keep adding to it from the box at the bottom', async () => {
      const before = (await testNote()).text.length;
      const field = screen().find(n => n.cls === 'android.widget.EditText')!; tapAt(field); await sleep(900);
      typeText('also show the best streak ever'); await sleep(500); enter(); await sleep(1500);
      const n = await testNote(); if (!(n.text.length > before) || !/best streak/.test(n.text) || n.chat_id) throw new Error(`note: ${JSON.stringify(n)}`);
    });
    await step('the board shows it under its project', async () => {
      await menu('Notes'); await waitFor(/^Add$/, 10_000);   // by the menu, not Back: the keyboard check can be wrong, and an extra Back leaves the app
      await tap(/^View and filter$/); await sleep(600); await tap(/^By project(\n|$)/); await sleep(600);
      await scrollTo(new RegExp(`^${P}\\n`), 8); await tap(new RegExp(`^${P}\\n`), 15_000);
      await waitFor(/streak counter/i); shot('22-notes-board'); back(); await sleep(600);
    });
    await step('change its urgency and mark it "Built, not deployed"', async () => {
      await scrollTo(/\ndevos-test-notes · /, 8); await tap(/\ndevos-test-notes · /); await sleep(800);   // tapping the note opens it
      await scrollTo(/^Note details/, 4); await tap(/^Note details/, 10_000); await sleep(600);   // one compact line until opened
      await scrollTo(/Remind me \(DevOS guessed\)/, 4);
      await scrollTo(/^This week$/, 4); await tap(/^This week$/); await sleep(1200);
      await scrollTo(/^Built, not deployed$/, 4); await tap(/^Built, not deployed$/); await sleep(1200);
      const n = await testNote(); if (n?.status !== 'built' || n?.urgency !== 'week' || n?.urgency_by !== 'you') throw new Error(`note: ${JSON.stringify(n)}`);
      shot('23-note-page');
    });
    await step('pick a reminder date and time with the calendar and the clock', async () => {
      await scrollTo(/^Pick a date$/, 4); await tap(/^Pick a date$/); await sleep(1200);
      await waitFor(/^Remind me on(\n|$)/, 8_000); shot('23b-calendar'); await tap(/^OK$/); await sleep(1200);
      await waitFor(/(^|\n)At$/, 8_000); shot('23c-clock'); await tap(/^OK$/); await sleep(1500);
      const n = await testNote(); if (n?.remind_by !== 'you' || !n?.remind_at || Date.parse(n.remind_at) < Date.now()) throw new Error(`note: ${JSON.stringify(n)}`);
      await scrollTo(/(^|\n)Reminds you (Mon|Tue|Wed|Thu|Fri|Sat|Sun) /, 4); shot('23d-picked');
      back(); await sleep(500);
    });
    await step('a reminder arrives as a push, and tapping it opens Notes with the note due', async () => {
      adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await sleep(1000);
      sql('update ideas set remind_at = ? where project = ?', new Date(Date.now() - 60_000).toISOString(), P);
      const r = await api('/api/ideas/check', {}); if (!r.due?.length) throw new Error('nothing came due');
      await sleep(4000);
      adb('shell', 'cmd', 'statusbar', 'expand-notifications'); await sleep(1500);
      const n = await waitFor(/note to look at|Notes to look at|streak counter/i, 20_000);   // no screenshot: the shade shows other apps
      tapAt(n); await sleep(2500);
      await waitFor(/^Notes$/, 15_000); await scrollTo(/^Due now/); shot('25-notes-due');   // its heading has the count: "Due now (1)"
    });
  } finally {
    await cleanup();
  }
  await toTaskList();
  }

  if (ONLY === 'layout') {   // Home, the menu, the one-word connection chip and its details, the Mac sheet, Claude prompts. No model calls.
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string) => (await fetchRetry(`http://${bindHost()}:${PORT}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } })).json() as any;
  await toHome();
  await step('Home is status tiles and what is due', async () => {
    for (const re of [/^(live|offline|connecting)$/, /^Mac\n/, /^Session\n/, /^Week\n/, /^Tasks\n/]) await waitFor(re, 10_000);
    await waitFor(/^Needs you$/, 10_000);
    shot('40-home');
  });
  await step('the + opens one box with a voice button (no Note/Task choice)', async () => {
    await toHome(); await tap(/^Add$/); await sleep(900); await waitFor(/^Record$/);
    if (!screen().some(n => n.cls === 'android.widget.EditText')) throw new Error('no field');
    if (texts().some(t => /^(Note|Task)$/.test(t))) throw new Error('still offers Note/Task');
    shot('40b-add'); back(); await sleep(500); if (!onHome()) { back(); await sleep(600); }
  });
  await step('the status chip is one word, and tapping it explains', async () => {
    await tap(/^live$/); await waitFor(/^Connected to your Mac$/, 5_000); shot('41-connection'); await tap(/^Close$/);
  });
  await step('the Mac is one line; tapping it shows details and Away mode', async () => {
    await toHome(); await tap(/^Mac\n/); await waitFor(/^Your Mac$/, 5_000); await waitFor(/^Away mode/); back(); await sleep(600);
  });
  await step('the menu lists every place', async () => {
    await toHome(); await tap(/^Open navigation menu$/); await sleep(600);
    for (const re of [/^Jobs\n/, /^Notes\n/, /^Claude sessions\n/, /^Claude usage\n/, /^Automatic runs\n/, /^Your Mac\n/, /^Terminals\n/, /^Projects\n/]) { await inMenu(re); await waitFor(re, 5_000); }
    shot('42-menu'); back(); await sleep(600);
  });
  await step('Claude prompts: the recent ones first, then by project, the same counts as the Mac', async () => {
    const mac = (await api('/api/prompts')).projects as any[];
    await menu('Claude sessions'); await waitFor(/^Claude sessions$/, 10_000); await tap(/^Prompts(\n|$)/);
    await waitFor(/^Recent$/, 10_000); shot('43-prompts-recent');
    const first = mac[0]; if (!first) throw new Error('no prompts on the Mac');
    await scrollTo(/^By project$/, 8);
    await scrollTo(new RegExp(`^${first.name}\\n${first.count} prompts?`), 8);
    await tap(new RegExp(`^${first.name}\\n`)); await sleep(1500);
    const rows = screen().filter(n => /\n(just now|\d+ (min|h|d) ago|\d+\/\d+)$/.test(n.text)).length;
    if (rows < Math.min(3, first.count)) throw new Error(`only ${rows} prompts shown`);
  });
  await step('a project opens one page: tasks by what they need, notes by where they stand', async () => {
    await menu('Projects'); await sleep(800);
    if (!texts().some(t => /^Projects$/.test(t))) { say('(a project page opened from the menu tap; going back)'); back(); await sleep(800); }
    await waitFor(/^Projects$/, 10_000);
    await tap(/^project-a\n/); await waitFor(/^Tasks$/, 10_000); await waitFor(/^Notes$/, 10_000); await waitFor(/^Code here/, 5_000);
    shot('44-project-page'); back(); await sleep(600);
  });
  await step('a notes-only project can be linked to a folder on the Mac (offered, not linked here)', async () => {
    const notesOnly = (await api('/api/projects')).details.find((d: any) => !d.has_code && d.name !== 'general' && !d.folder);
    if (!notesOnly) { say('no notes-only project to try'); return; }
    await scrollTo(new RegExp(`^${notesOnly.name}\\n`), 8); await tap(new RegExp(`^${notesOnly.name}\\n`));
    await tap(/^Link its folder on the Mac/, 10_000); await waitFor(/^Folder for /, 10_000);
    await waitFor(/\n~\//, 20_000);   // folders found on the Mac, shown as ~/…
    shot('44b-folder-picker'); back(); await sleep(600); back(); await sleep(600);
  });
  await toHome();
  }

  if (ONLY === 'chat') {   // talking to a note: + → Note, Enter, then Chat: Claude answers, a follow-up, add a reply to the note. Two short Sonnet replies, one Haiku sort.
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string, body?: unknown) => (await fetchRetry(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  const Q = 'devos note test: name one fruit, one word only';
  const note = async () => (await api('/api/ideas')).ideas.find((i: any) => i.text.startsWith('devos note test'));
  const addCount = () => screen().filter(n => /^Save to note$/.test(n.text)).length;
  try {
    await toHome();
    await step('+, sent with Enter: the note opens; Chat: Claude answers', async () => {
      await tap(/^Add$/); await sleep(900); await waitFor(/^Record$/);
      const field = screen().find(n => n.cls === 'android.widget.EditText')!; tapAt(field); await sleep(1200);
      typeText(Q); await sleep(800);
      enter();
      const t0 = Date.now();
      const next = await waitFor(/^Chat$|^Save to note$/, 40_000);   // a question is answered by itself; otherwise Chat starts it
      if (/^Chat$/.test(next.text)) { tapAt(next); await sleep(500); } else say('(read as a question: Claude answered without a tap)');
      await waitFor(/^Save to note$/, 40_000);
      say(`answer on screen after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      shot('45-note-asked');
    });
    await step('it is filed as a note, with the conversation in it', async () => {
      for (let i = 0; i < 30 && !(await note())?.chat_id; i++) await sleep(1000);
      const n = await note(); if (!n?.chat_id) throw new Error(`note: ${JSON.stringify(n)}`);
      await waitFor(/^Talking it through$/, 10_000); await waitFor(/^Note details/, 10_000);
    });
    await step('talk on: a follow-up in the note gets its own answer', async () => {
      const field = screen().find(n => n.cls === 'android.widget.EditText')!; tapAt(field); await sleep(1200);
      typeText('and one vegetable, one word'); await sleep(800); enter(); await sleep(600);
      if (keyboardUp()) { back(); await sleep(600); }
      for (let i = 0; i < 60 && addCount() < 2; i++) await sleep(500);
      if (addCount() < 2) { await scrollTo(/^Save to note$/, 3); }
      for (let i = 0; i < 30 && addCount() < 2; i++) await sleep(500);
      if (addCount() < 2) throw new Error(`answers on screen: ${addCount()}`);
      shot('46-note-talk');
    });
    await step('the answer style shows as one line, and opens the settings', async () => {
      if (keyboardUp()) { back(); await sleep(500); }
      await tap(/Answer style|^Claude · /, 10_000); await waitFor(/^How answers are written$/, 8_000);
      await waitFor(/^Plain language$/, 5_000); shot('47-style-sheet');
      await tap(/^Plain language$/); await sleep(1500);
      const p = await api('/api/chat-prefs'); if (!p.everywhere.presets.includes('Plain language')) throw new Error(`prefs: ${JSON.stringify(p)}`);
      await api('/api/chat-prefs', { scope: 'everywhere', presets: [], text: '' });   // put it back
      back(); await sleep(800);
    });
    await step('a reply can be saved to the note', async () => {
      const before = (await note()).text.length;
      const adds = screen().filter(n => /^Save to note$/.test(n.text)); tapAt(adds[adds.length - 1]);
      await waitFor(/^Saved to the note$/, 15_000);
      const n = await note(); if (!(n.text.length > before) || n.replies !== 2) throw new Error(`note: ${n.replies} replies, ${n.text.length} chars`);
      back(); await sleep(600);
    });
  } finally {
    const n = await note();
    if (n) {   // tell the phone first (dropped), then remove the rows
      await api(`/api/ideas/${n.id}`, { status: 'dropped' });
      const { DatabaseSync } = await import('node:sqlite'); const d = new DatabaseSync(new URL('../data/devos.sqlite', import.meta.url).pathname);
      try { d.prepare('delete from ideas where id = ?').run(n.id); d.prepare("delete from inbox where text like 'devos note test%'").run(); if (n.chat_id) { d.prepare('delete from chat_messages where chat_id = ?').run(n.chat_id); d.prepare('delete from chats where id = ?').run(n.chat_id); } } finally { d.close(); }
    }
  }
  await toHome();
  }

  if (ONLY === 'active') {   // Home's long lists (Needs you, Active): three items, Show more opens the rest, Show less folds them. No model calls.
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const notes = ((await (await fetchRetry(`http://${bindHost()}:${PORT}/api/ideas`, { headers: { authorization: `Bearer ${TOKEN}` } })).json() as any).ideas as any[]).filter(i => i.due === true).map(i => i.title as string);
  const swipe = (from: number, to: number) => { adb('shell', 'input', 'swipe', '540', String(from), '540', String(to), '900'); return sleep(400); };   // slow: a quick one flings past rows and they're never seen (2026-12-22)
  /** One look at a section: its header, its rows, and the button under it (the next section has one too). */
  const look = (header: RegExp, row: RegExp) => { const s = screen(), h = s.find(n => header.test(n.text)), top = h?.y ?? 260;
    const button = s.filter(n => /^Show (more \(\d+\)|less)$/.test(n.text) && n.y > top && n.y < 2150).sort((a, b) => a.y - b.y)[0];
    return { header: h, button, rows: s.filter(n => n.clickable && row.test(n.text) && n.y > top && (!button || n.y < button.y)).map(n => n.text) }; };
  async function folds(name: string, header: RegExp, row: RegExp, titles?: string[]) {
    let hidden = 0;
    await step(`${name} is folded to three`, async () => {
      let l = look(header, row);
      for (let k = 0; k < 8 && !(l.header && l.button); k++) { await swipe(1500, l.header && l.header.y < 900 ? 1200 : 900); l = look(header, row); }
      shot(`50-${name}-folded`);
      if (!l.header || !l.button) throw new Error('the header and Show more are not on one screen');
      if (l.rows.length !== 3) throw new Error(`${l.rows.length} shown`);
      hidden = Number(l.button.text.match(/\d+/)![0]); say(`3 shown, ${hidden} folded`);
      if (titles && hidden !== titles.length - 3) throw new Error(`the Mac has ${titles.length}`);
      tapAt(l.button); await sleep(500);
    });
    await step(`${name}: Show more opens all of it, Show less folds it back to its top`, async () => {
      shot(`51-${name}-open`);
      const seen = new Set<string>(); let l = look(header, row);
      for (let k = 0; k < 12; k++) { l.rows.forEach(t => seen.add(t)); if (l.button) break; await swipe(1750, 650); l = look(/^$/, row); }
      if (l.button?.text !== 'Show less') throw new Error(`no Show less: ${l.button?.text}`);
      const missing = (titles ?? []).filter(t => ![...seen].some(x => x.startsWith(t))); if (missing.length) throw new Error(`not in the list: ${missing.join('; ')}`);
      if (seen.size !== hidden + 3) throw new Error(`${seen.size} seen, not ${hidden + 3}`);
      tapAt(l.button); await sleep(700); l = look(header, row); shot(`52-${name}-folded-again`);
      if (!l.header || l.rows.length !== 3 || !/^Show more/.test(l.button?.text ?? '')) throw new Error(`after Show less: ${l.rows.length} rows, ${l.button?.text}`);
    });
  }
  if (notes.length > 3) await folds('Needs you', /^Needs you$/, /reminder$/, notes); else say(`only ${notes.length} reminders: nothing to fold`);
  // Active may be short today: then all of it shows, with no button. Its end is the Today header.
  let short = false;
  for (let k = 0; k < 6; k++) {
    const s = screen(), h = s.find(n => /^Active$/.test(n.text)), end = s.find(n => /^Today$/.test(n.text));
    if (h && end) {
      const between = s.filter(n => n.y > h.y && n.y < end.y);
      if (between.some(n => /^Show /.test(n.text))) break;
      const n = between.filter(n => n.clickable && /\n/.test(n.text)).length; short = true; shot('50-Active-short');
      await step(`Active has ${n}: all shown, no button`, async () => { if (n > 3) throw new Error(`${n} shown without folding`); });
      break;
    }
    if (h && s.some(n => /^Show (more|less)/.test(n.text) && n.y > h.y)) break;
    await swipe(1500, h && h.y < 900 ? 1200 : 900);
  }
  if (!short) await folds('Active', /^Active$/, /\n/);
  }

  if (ONLY === 'ask') {   // a build's question, answered in your own words with the keyboard open (2026-12-23: the field was cut off). One Haiku task.
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string, body?: unknown) => { const r = await fetchRetry(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${await r.text()}`); return r.json() as any; };
  /** Where the keyboard starts, as Android lays it out. */
  const keyboardTop = () => { const m = adb('shell', 'dumpsys', 'window').toString().match(/type=ime[^\n]*?frame=\[\d+,(\d+)\]\[\d+,\d+\][^\n]*?visible=true/); if (!m) throw new Error('the keyboard is not showing'); return Number(m[1]); };
  let id = '';
  try {
    await step('a build asks two questions', async () => {
      const was = await api('/api/claude');   // Haiku for this one task, then your choice back
      await api('/api/claude', { model: 'haiku', effort: '' });
      try {
        id = (await api('/api/tasks', { project: 'preview-demo', where: 'folder', prompt: 'DevOS test. Use your AskUserQuestion tool once, with two questions in that one call: "Where should the switch live?" (header Place) and "What does a new user get?" (header Default), each with three options whose descriptions are a full sentence. Then reply with only my two answers. Change no files, run nothing.' })).task.id;
        for (let i = 0; i < 40 && !(await api(`/api/tasks/${id}/events`)).events.some((e: any) => e.kind === 'session'); i++) await sleep(500);
      } finally { await api('/api/claude', { model: was.phone_model, effort: was.phone_effort }); }
      for (let i = 0; ; i++) { if ((await api('/api/tasks')).approvals.some((a: any) => a.task_id === id && a.tool === 'AskUserQuestion')) break; if (i > 45) throw new Error('no question came'); await sleep(1000); }
    });
    await step('its page has the question in a slim bar; a tap opens it', async () => {
      if (!onHome()) await toHome(); tapAt(await scrollTo(/^preview-demo needs your permission/, 4)); await sleep(800); await tap(/^Claude asks: Where should/); await waitFor(/^Claude asks\b(?!:)/); await waitFor(/Where should the switch live/); shot('60-question');
      if (texts().some(t => /^Needs your permission\n/.test(t))) throw new Error('the banner covers the page that shows the question');
    });
    const said = ['In the side menu under Settings and also on the first screen', 'Whatever the phone itself is set to'];
    for (const [i, words] of said.entries()) await step(`answer ${i + 1}: the box stays above the keyboard while typing`, async () => {
      const box = () => screen().filter(n => n.cls === 'android.widget.EditText');
      if (i) for (let k = 0; k < 6 && !box().some(n => !said.some(w => n.text.includes(w))); k++) { adb('shell', 'input', 'swipe', '540', '900', '540', '500', '400'); await sleep(600); }
      else for (let k = 0; k < 6 && !box().length; k++) { adb('shell', 'input', 'swipe', '540', '1500', '540', '1200', '400'); await sleep(600); }
      const field = box().filter(n => !said.some(w => n.text.includes(w))).at(-1); if (!field) throw new Error('no box to type in');
      tapAt(field); await sleep(1200); typeText(words); await sleep(1200);
      const kb = keyboardTop(), now = box().find(n => n.text.includes(words)); shot(`61-typing-${i + 1}`);
      if (!now) throw new Error(`what was typed is not on screen: ${JSON.stringify(texts().slice(0, 12))}`);
      say(`box ${now.top}–${now.bottom}, keyboard from ${kb}`);
      if (now.bottom > kb || now.bottom - now.top < 60) throw new Error('the box is cut off');
    });
    await step('Answer can be tapped with the keyboard still open', async () => {
      const kb = keyboardTop(), n = screen().find(n => n.text === 'Answer'); if (!n || n.bottom > kb) throw new Error(`Answer is ${n ? `at ${n.top}–${n.bottom}, keyboard from ${kb}` : 'not on screen'}`);
      tapAt(n); await waitFor(/Finished/, 60_000); await sleep(800); shot('62-answered');
      const end = (await api(`/api/tasks/${id}/events`)).events.filter((e: any) => e.kind === 'result').at(-1)?.data.text ?? '';
      if (!/side menu/i.test(end) || !/phone/i.test(end)) throw new Error(`Claude got: ${end.slice(0, 200)}`);
    });
  } finally {
    if (id) { const st = (await api('/api/tasks')).tasks.find((t: any) => t.id === id)?.status; if (st === 'running' || st === 'waiting_approval') { await api(`/api/tasks/${id}/stop`, {}); await sleep(3000); } await api(`/api/tasks/${id}/discard`, {}).catch(e => say(`(test task not discarded: ${(e as Error).message})`)); }
  }
  }

  if (ONLY === 'autorun') {   // the Automatic runs screen: the defaults, the 5-hour switch (restored), the next chance. No model calls.
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string, body?: unknown) => (await fetchRetry(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  const before = (await api('/api/autorun')).settings;
  try {
    await toTaskList();
    await step('menu → Automatic runs', async () => {
      await menu('Automatic runs');
      await waitFor(/^When the session resets \(\d+\)(\n|$)/, 10_000); await waitFor(/^Before usage resets \(\d+\)(\n|$)/); shot('31-autorun');
    });
    await step('the 5-hour switch turns that option on and off', async () => {
      await scrollTo(/^Last hour of each 5-hour session/, 4);
      await tap(/^Last hour of each 5-hour session/); await sleep(1500);
      if ((await api('/api/autorun')).settings.five_hour !== !before.five_hour) throw new Error('did not change');
      await tap(/^Last hour of each 5-hour session/); await sleep(1500);
      if ((await api('/api/autorun')).settings.five_hour !== before.five_hour) throw new Error('did not change back');
    });
    await step('Add lists tasks not done and open notes', async () => {
      await tap(/^Add$/); await sleep(1200);
      await waitFor(/^Add to an automatic run$/, 8_000); await waitFor(/^Tasks not done \(\d+\)$/); await waitFor(/^Open notes \(\d+\)$/);
      shot('32-autorun-add'); back(); await sleep(800);
    });
  } finally {
    await api('/api/autorun', before);
  }
  await toTaskList();
  }

  if (!ONLY || ONLY === 'inbox') {   // the thought inbox: two Haiku router calls, no agent runs
  const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
  const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
  const api = async (path: string, body?: unknown) => (await fetchRetry(`http://${bindHost()}:${PORT}${path}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  const jot = async (text: string, keep: boolean) => {   // Enter sends it; then Keep as note, or close the box without a pick (it waits for a decision)
    await tap(/^Add$/); await sleep(900); await waitFor(/^Record$/);
    const field = screen().find(n => n.cls === 'android.widget.EditText')!; tapAt(field); await sleep(900);
    typeText(text); await sleep(600); enter();
    await waitFor(/^Keep as note$/, 60_000); keep ? await tap(/^Keep as note$/) : back(); await tap(/^Open$/, 10_000); await sleep(800);
  };
  for (const i of (await api('/api/inbox')).items) if (/cube function|renew the domain/.test(i.text) && ['new', 'note'].includes(i.status)) await api(`/api/inbox/${i.id}/act`, { action: 'dismiss' });
  await toTaskList();
  await step('open Notes', async () => { await menu('Notes'); await waitFor(/^Add$/); });
  await step('a request for work now is suggested as a task for project-a', async () => {
    await jot('start a task now: add a cube function to the math utils', false);
    await waitFor(/^Queue$/, 60_000); const it = (await api('/api/inbox')).items.find((i: any) => /cube function/.test(i.text) && i.status === 'new'); const sg = JSON.parse(it?.suggestion ?? '{}'); if (sg.decision !== 'new_task' || sg.project !== 'project-a') throw new Error(`suggested ${sg.decision} ${sg.project}`); shot('11-inbox-suggestion');
  });
  await step('queue it from the suggestion', async () => { await tap(/^Queue$/); await waitFor(/^Open task$/, 15_000); back(); await sleep(800); });
  await step('a personal reminder is kept under Unclassified', async () => {
    await waitFor(/^Add$/, 10_000);
    await jot('remember to renew the domain next week', true);
    await waitFor(/^Unclassified/, 60_000); await waitFor(/renew the domain/i, 10_000); shot('12-general-note'); back(); await sleep(800);
    const n = (await api('/api/ideas')).ideas.find((i: any) => /renew the domain/i.test(i.text));
    if (n?.project !== 'general') throw new Error(`filed in ${n?.project}`);
    await api(`/api/ideas/${n.id}`, { status: 'dropped' });
  });
  await step('projects screen', async () => { await menu('Projects'); await waitFor(/Small JavaScript math utility/); shot('13-projects'); back(); });
  const queued = (await api('/api/tasks')).tasks.filter((t: any) => t.status === 'queued' && /cube function/.test(t.prompt));
  for (const t of queued) await api(`/api/tasks/${t.id}/discard`, {});
  await toTaskList();
  }
} catch (e) { if (!results.some(r => r.startsWith('FAIL'))) results.push(`FAIL  before the first step: ${(e as Error).message}`); }
if (process.env.RETURN) {   // back to the chat the developer was in, whatever happened above
  try {
    await step('back in the task you came from', async () => {
      const { readFileSync } = await import('node:fs'); const { PORT, bindHost } = await import('../src/config.ts');
      const TOKEN = readFileSync(new URL('../data/token', import.meta.url), 'utf8').trim();
      const all = (await (await fetchRetry(`http://${bindHost()}:${PORT}/api/tasks`, { headers: { authorization: `Bearer ${TOKEN}` } })).json() as any).tasks as any[];
      const task = all.find(t => t.id === process.env.RETURN); if (!task) throw new Error(`no task ${process.env.RETURN}`);
      const re = new RegExp('^' + task.prompt.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const here = onHome() ? screen().find(n => re.test(n.text) && n.y > 300 && n.y < 1900) : undefined;   // often still in view
      if (!here) await toHome();
      const onHomePage = ['waiting_approval', 'running', 'paused_offline', 'queued'].includes(task.status);   // a finished one isn't in Active: straight to its project's page
      if (!here) try { if (!onHomePage) throw 0; await scrollTo(re, 8); } catch { await toNow(); await tap(new RegExp(`^${task.project}\\n`)); await scrollTo(re, 8); }   // not among Active's first rows: its project's page has it
      await tap(re); await sleep(1500);
      if (onHome()) throw new Error('still on Home');
      await waitFor(re, 10_000);
      const down = screen().find(n => /^To the bottom$/.test(n.text)); if (down) { tapAt(down); await sleep(900); }   // the newest message, not the start
      shot('99-returned');
    });
  } catch { /* the step above already reported it */ }
}
console.log('\n' + results.join('\n'));
console.log(`${results.filter(r => r.startsWith('PASS')).length}/${results.length} passed · screenshots in ${SHOTS}`);
