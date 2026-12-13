// The terminal fallback (ADR 0011) on a test companion at 127.0.0.1:8796: token checks, a shell in a sandbox
// project, live output, catching up after a reconnect, a late viewer getting the exact screen inside a full-screen
// program, one viewer owning the size and the answers to terminal queries, and closing. No Claude calls.
// Usage: npx tsx scripts/term-test.ts <scratch dir>
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, mkdirSync } from 'node:fs';
import { WebSocket } from 'ws';

const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`;
// Two finished tasks, as if they had run: one whose copy of the project still exists, one whose copy is gone.
{ const { db, now } = await import('../src/db.ts');
  const ins = db.prepare('insert into tasks (id, project, prompt, status, worktree, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?)');
  ins.run('e00e0001', 'project-b', 'test task', 'done', `${process.env.HOME}/devos-spike-sandbox/project-b`, now(), now());
  ins.run('e00e0002', 'project-a', 'test task', 'done', `${scratch}/gone`, now(), now()); }
const port = 8796;
const companion = spawn('node_modules/.bin/tsx', ['src/main.ts'], { env: { ...process.env, DEVOS_HOST: '127.0.0.1', DEVOS_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
companion.stderr.on('data', d => { const s = String(d); if (!/ExperimentalWarning|trace-warnings/.test(s)) process.stderr.write(s); });
await new Promise<void>(r => companion.stdout.on('data', d => { if (/listening/.test(String(d))) r(); }));
const TOKEN = readFileSync(`${scratch}/data/token`, 'utf8').trim(); const BASE = `http://127.0.0.1:${port}`;
const api = async (path: string, body?: unknown, token = TOKEN) => {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) as any };
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };

// A viewer, like the phone page: keeps what it has received and its offset.
class Viewer {
  ws!: WebSocket; out = ''; off = 0; snap = ''; size: any = null; msgs: any[] = [];
  constructor(public id: string, public cols: number, public rows: number) {}
  connect(since = 0) {
    return new Promise<void>((res, rej) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${port}/term/ws?t=${TOKEN}&id=${this.id}&since=${since}&cols=${this.cols}&rows=${this.rows}`);
      this.ws.on('message', raw => {
        const m = JSON.parse(String(raw)); this.msgs.push(m);
        if (m.t === 'snap') { this.snap = m.d; this.off = m.o; }
        else if (m.t === 'size') this.size = m;
        else if (m.d !== undefined) { this.out += m.d; if (m.o) this.off = m.o; }
      });
      this.ws.on('open', () => res()); this.ws.on('error', rej);
    });
  }
  type(d: string) { this.ws.send(JSON.stringify({ t: 'i', d })); }
  close() { this.ws.close(); }
}
const screen = async (id: string) => (await api(`/api/terminals/${id}/screen`)).json;
const waitScreen = async (id: string, re: RegExp, ms = 8000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(150)) { const s = await screen(id); if (re.test(s.text)) return s; }
  return await screen(id);
};

try {
  check('no token: refused', (await api('/api/terminals', undefined, 'x'.repeat(TOKEN.length))).status === 403);
  const bad = await api('/api/terminals', { project: '../..' });
  check('unknown project: refused', bad.status >= 400 && /no such project/.test(bad.json?.error ?? ''), `${bad.status} ${bad.json?.error}`);
  const ws403 = await new Promise<number>(r => { const w = new WebSocket(`ws://127.0.0.1:${port}/term/ws?t=bad&id=x`); w.on('unexpected-response', (_q, res) => r(res.statusCode ?? 0)); w.on('error', () => r(-1)); });
  check('WebSocket without the token: refused', ws403 === 403, String(ws403));

  const { json: { terminal } } = await api('/api/terminals', { project: 'project-a' });
  check('a terminal opens in project-a', !!terminal?.id && terminal.label === 'project-a');
  const id = terminal.id;
  const page = await fetch(`${BASE}/term?id=${id}&t=${TOKEN}`);
  const html = await page.text();
  check('the page is served with the token, labelled keys and the project name', page.status === 200 && html.includes('Ctrl + key') && html.includes('project-a') && html.includes(`'${id}'`));
  check('xterm.js is served', (await fetch(`${BASE}/term/xterm.js?t=${TOKEN}`)).status === 200);

  const a = new Viewer(id, 60, 20); await a.connect();
  await sleep(1500);
  a.type('echo "DEVOS_$((6*7))"; pwd; env | grep -c "^CLAUDE" || true\r');
  let s = await waitScreen(id, /DEVOS_42/);
  check('a command runs and its output reaches the viewer', /DEVOS_42/.test(a.out) && /DEVOS_42/.test(s.text));
  check('the shell starts in the project folder', /devos-spike-sandbox\/project-a\s*$/m.test(s.text));
  check('no CLAUDE* variables in the shell', /^0\s*$/m.test(s.text.split('DEVOS_42')[1] ?? ''), (s.text.split('\n').filter((l: string) => /^\d+\s*$/.test(l)).join(',')));
  check('the session takes the first viewer\'s size', s.cols === 60 && s.rows === 20 && a.size?.owner === true, `${s.cols}x${s.rows}`);

  // Reconnect slightly behind: only what was missed.
  const before = a.off; a.close(); await sleep(300);
  const tmp = new Viewer(id, 60, 20); await tmp.connect(); tmp.type('echo MISSED_LINE\r'); await waitScreen(id, /MISSED_LINE/); tmp.close(); await sleep(300);
  const a2 = new Viewer(id, 60, 20); await a2.connect(before); await sleep(500);
  check('a reconnect gets just the output it missed', !a2.snap && /MISSED_LINE/.test(a2.out) && !/DEVOS_42/.test(a2.out));

  // Full-screen program, then a late viewer: it must get the exact screen.
  a2.type('printf "line %s\\n" $(seq 1 300) | less\r');
  s = await waitScreen(id, /line 19/);
  const late = new Viewer(id, 60, 20); await late.connect(); await sleep(600);
  check('a late viewer gets the screen inside less', /line 1\b/.test(late.snap) && /line 19/.test(late.snap) && !/line 250/.test(late.snap), `${late.snap.length} chars`);
  a2.type('q'); await sleep(300);

  // Size and answers: the late viewer is active now; the first one follows.
  const phone = new Viewer(id, 45, 30); await phone.connect(); await sleep(400);
  s = await screen(id);
  check('the newest viewer sets the size; others are told to follow', s.cols === 45 && phone.size?.owner === true && late.size?.owner === false && late.size?.cols === 45, `${s.cols}x${s.rows}`);
  late.type('\x1b[?1;2c');                                       // a device-attributes answer from a follower
  await sleep(300);
  s = await screen(id);
  check('a follower\'s answer to a terminal query is dropped', s.cols === 45 && late.size?.owner === false);
  late.type('echo FROM_LATE\r');                                  // typing makes it the active viewer
  s = await waitScreen(id, /FROM_LATE/);
  check('typing makes a viewer the active one, with its size', s.cols === 60 && late.size?.owner === true && phone.size?.owner === false, `${s.cols}x${s.rows}`);
  phone.ws.send(JSON.stringify({ t: 'own' })); await sleep(300);
  check('"Use my screen size" takes over', (await screen(id)).cols === 45 && phone.size?.owner === true);

  const tt = (await api('/api/terminals', { task_id: 'e00e0001' })).json.terminal;
  const tv = new Viewer(tt.id, 70, 20); await tv.connect(); await sleep(1200); tv.type('pwd\r');
  check("a task's terminal opens in that task's copy", tt.label === 'project-b · task e00e0001' && /devos-spike-sandbox\/project-b\s*$/m.test((await waitScreen(tt.id, /project-b\s*$/m)).text));
  tv.close(); await api(`/api/terminals/${tt.id}/close`, {});
  const gone = await api('/api/terminals', { task_id: 'e00e0002' });
  check("a task whose copy is gone: refused", gone.status >= 400 && /gone/.test(gone.json?.error ?? ''), gone.json?.error);

  const list = (await api('/api/terminals')).json.terminals;
  check('the list shows the session and its viewers', list.length === 1 && list[0].viewers === 3);
  check('close ends the shell and tells the viewers', (await api(`/api/terminals/${id}/close`, {})).json.closed === true);
  await sleep(300);
  check('viewers were told it closed', phone.msgs.some(m => m.t === 'closed') && (await api('/api/terminals')).json.terminals.length === 0);
} finally {
  companion.kill();
}
const passed = checks.filter(c => c.startsWith('PASS')).length;
console.log(`${passed}/${checks.length} passed`);
process.exit(passed === checks.length ? 0 : 1);
