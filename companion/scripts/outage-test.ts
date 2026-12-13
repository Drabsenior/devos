// Network-drop test without touching the Mac's Wi-Fi: the companion and its agents use a local CONNECT proxy
// (HTTPS_PROXY), and this script switches the proxy "offline" (refuse and cut tunnels) and back.
// Checks: keep-awake while the task works, pause on give-up, automatic resume, task finished, keep-awake released.
// Usage: npx tsx scripts/outage-test.ts <scratch dir>     (a few short Haiku turns)
import { createServer, connect, type Socket } from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, rmSync, mkdirSync } from 'node:fs';
import WebSocket from 'ws';

const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
const t0 = Date.now(); const say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${s}`);

// --- the switchable proxy
let offline = false; const tunnels = new Set<Socket>();
const proxy = createServer(c => {
  if (offline) { c.destroy(); return; }
  c.once('data', d => {
    const m = d.toString().match(/^CONNECT ([^:\s]+):(\d+)/);
    if (!m) { c.destroy(); return; }
    const up = connect(Number(m[2]), m[1], () => { c.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.pipe(c); c.pipe(up); });
    tunnels.add(c); tunnels.add(up);
    const close = () => { c.destroy(); up.destroy(); tunnels.delete(c); tunnels.delete(up); };
    up.on('error', close); c.on('error', close); up.on('close', close); c.on('close', close);
  });
}).listen(0, '127.0.0.1');
await new Promise(r => proxy.once('listening', r));
const proxyUrl = `http://127.0.0.1:${(proxy.address() as any).port}`;
const goOffline = () => { offline = true; for (const s of tunnels) s.destroy(); tunnels.clear(); };

// --- the companion, on 127.0.0.1 with its own data folder, through the proxy
const port = 8793;
const companion = spawn('node_modules/.bin/tsx', ['src/main.ts'], { env: { ...process.env, HTTPS_PROXY: proxyUrl, DEVOS_HOST: '127.0.0.1', DEVOS_PORT: String(port),
  DEVOS_DATA: `${scratch}/data/`, DEVOS_AGENT_MAX_RETRIES: '2', DEVOS_STUCK_MS: '600000' }, stdio: ['ignore', 'pipe', 'pipe'] });
companion.stderr.on('data', d => { const s = String(d); if (!/ExperimentalWarning|trace-warnings/.test(s)) process.stderr.write(s); });
await new Promise<void>(r => companion.stdout.on('data', d => { if (/listening/.test(String(d))) r(); }));
const TOKEN = readFileSync(`${scratch}/data/token`, 'utf8').trim(); const URL_ = `http://127.0.0.1:${port}`;
const api = async (path: string, body?: unknown) => (await fetch(URL_ + path, { method: body ? 'POST' : 'GET',
  headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
// Match the companion's own keep-awake exactly (a loose pattern also matches shells whose command line mentions it).
const hasChildCaffeinate = () => execFileSync('ps', ['-axo', 'command=']).toString().split('\n').some(l => /^\/usr\/bin\/caffeinate -s -i -w \d+$/.test(l.trim()));
say(`companion up; proxy ${proxyUrl}; keep-awake before any task: ${hasChildCaffeinate()}`);

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); say(`${ok ? 'PASS' : 'FAIL'} ${n} ${d}`); };
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?t=${TOKEN}`);
let taskId = ''; const seen: string[] = []; let firstTool = false; let resolveDone: () => void; const done = new Promise<void>(r => (resolveDone = r));
ws.on('message', raw => {
  const m = JSON.parse(String(raw)); if (m.type !== 'event') return; const e = m.event, d = e.data;
  if (e.kind === 'mac') { say(`mac: power=${d.power} awake=${d.keeping_awake} online=${d.online}`); return; }
  if (!taskId || e.task_id !== taskId) return;
  const line = e.kind === 'task' ? `task ${d.status}` : e.kind === 'retry' ? `retry ${d.attempt}/${d.max}` : `${e.kind} ${JSON.stringify(d).slice(0, 100)}`;
  seen.push(e.kind === 'task' ? `task:${d.status}` : e.kind); say(line);
  if (e.kind === 'approval' && d.status === 'pending') void api(`/api/approvals/${d.id}`, { decision: 'allow' });
  if (e.kind === 'tool' && !firstTool) {
    firstTool = true; check('keep-awake held while the task works', hasChildCaffeinate());
    say('>>> proxy OFFLINE'); goOffline();
    setTimeout(() => { say('>>> proxy ONLINE'); offline = false; }, 70_000);
  }
  if (e.kind === 'task' && ['done', 'failed', 'needs_you', 'interrupted'].includes(d.status)) resolveDone();
});
await new Promise(r => ws.on('open', r));
const created = await api('/api/tasks', { project: 'project-a', prompt:
  'Do these steps one at a time, each as its own Bash call: (1) `sleep 4 && echo one`, (2) `sleep 4 && echo two`, (3) `sleep 4 && echo three`. Then reply "done".' });
taskId = created.task.id; say(`task ${taskId} started`);
await Promise.race([done, new Promise(r => setTimeout(r, 8 * 60_000))]);
const final = await api('/api/tasks'); const t = final.tasks.find((x: any) => x.id === taskId);
check('task paused for the network (not failed)', seen.includes('task:paused_offline'));
check('task resumed by itself', seen.includes('resumed'));
check('task finished', t.status === 'done', t.status);
await new Promise(r => setTimeout(r, 1500));
check('keep-awake released after the task', !hasChildCaffeinate());
console.log('\n' + checks.join('\n'));
// Clean up the task's worktree in the sandbox (this is a test).
await api(`/api/tasks/${taskId}/discard`, {});
ws.close(); companion.kill(); proxy.close(); setTimeout(() => process.exit(0), 500);
