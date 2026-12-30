// Preview (2026-12-18): a frontend and its backend on the Mac, opened as the phone would, through a preview port.
// Stand-in servers in the sandbox (no npm install, no Claude): a "frontend" whose .env calls its backend at
// http://localhost:<port> and that, like Vite, answers only Host: localhost; a "backend"; a server you started yourself.
// Usage: npx tsx scripts/preview-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { connect } from 'node:net';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PREVIEW_PORTS = '18791,18792';
const SB = `${homedir()}/devos-spike-sandbox/preview-test`; rmSync(SB, { recursive: true, force: true });
const API = 18601, WEB = 18602, MINE = 18603;

const write = (p: string, s: string) => { mkdirSync(p.replace(/\/[^/]+$/, ''), { recursive: true }); writeFileSync(p, s); };
write(`${SB}/api/package.json`, JSON.stringify({ scripts: { dev: 'node api.js' } }));
write(`${SB}/api/api.js`, `require('http').createServer((q, s) => {
  if (q.url === '/api/redirect') { s.writeHead(302, { location: 'http://localhost:${API}/api/v1/after' }); return s.end(); }
  s.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'apisess=1; Path=/api; Domain=localhost; HttpOnly' });
  s.end(JSON.stringify({ path: q.url, host: q.headers.host, origin: q.headers.origin ?? null, cookie: q.headers.cookie ?? null }));
}).listen(${API}, '127.0.0.1');`);
write(`${SB}/web/package.json`, JSON.stringify({ scripts: { dev: 'node web.js' } }));
write(`${SB}/web/.env`, `VITE_BACKEND_URL=http://localhost:${API}/api/v1/\nSECRET_KEY=http://localhost:${API}/never-pointed\nVITE_TITLE=test\n`);
write(`${SB}/web/web.js`, `const http = require('http'), crypto = require('crypto');
const srv = http.createServer((q, s) => {
  if (q.headers.host !== 'localhost:${WEB}') { s.writeHead(403); return s.end('Blocked request. This host is not allowed.'); }   // as Vite does
  s.writeHead(200, { 'content-type': 'text/html' });
  s.end('<h1>DevOS preview test</h1>BACKEND=' + process.env.VITE_BACKEND_URL + ' SECRET=' + (process.env.SECRET_KEY ?? 'unset'));
});
srv.on('upgrade', (q, sock) => {   // a WebSocket handshake, like live reload's
  const acc = crypto.createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + acc + '\\r\\nX-Saw-Host: ' + q.headers.host + '\\r\\n\\r\\n');
});
srv.listen(${WEB}, 'localhost');`);
write(`${SB}/mine/server.js`, `require('http').createServer((q, s) => s.end('mine')).listen(${MINE}, '127.0.0.1');`);

const { db, now } = await import('../src/db.ts');
await import('../src/inbox.ts');   // makes the projects table
for (const n of ['api', 'web', 'mine']) db.prepare('insert into projects (name, description, updated_at, folder, works) values (?, ?, ?, ?, 1)').run(`pv-${n}`, '', now(), `${SB}/${n}`);
const P = await import('../src/preview.ts');
P.startPreview();
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const waitPort = async (id: string) => { for (let i = 0; i < 30; i++) { const s = (await P.devServers()).find(x => x.id === id); if (s?.port) return s; await sleep(500); } throw new Error(`no port for ${id}`); };

const mine = spawn('node', ['server.js'], { cwd: `${SB}/mine`, stdio: 'ignore' });
const INSPECT = 18609;
const dbg = spawn('node', [`--inspect=127.0.0.1:${INSPECT}`, '-e', 'setInterval(() => {}, 1000)'], { cwd: `${SB}/mine`, stdio: 'ignore' });
try {
  const api = await P.startDev({ project: 'pv-api', host: '127.0.0.1' }); const apiS = await waitPort(api.id);
  const web = await P.startDev({ project: 'pv-web', host: '127.0.0.1' }); const webS = await waitPort(web.id);
  await sleep(500);
  const all = await P.devServers();
  const mineS = all.find(s => s.port === MINE);
  check('dev servers DevOS started are found, with their ports and projects', apiS.port === API && webS.port === WEB && apiS.project === 'pv-api' && webS.by === 'devos', `${apiS.port} ${webS.port}`);
  check('one you started yourself is found too, as yours', mineS?.by === 'you' && mineS.project === 'pv-mine', JSON.stringify(mineS && { by: mineS.by, project: mineS.project }));
  check('DevOS itself, Claude and databases are not listed', !all.some(s => [8790, 5432].includes(s.port ?? 0)));
  check('the frontend is seen to call its backend at localhost, and that it runs', JSON.stringify(all.find(s => s.port === WEB)?.calls) === JSON.stringify([{ key: 'VITE_BACKEND_URL', port: API, running: true }]));
  let refused = ''; try { P.stopDev(`p${MINE}`); } catch (e) { refused = (e as Error).message; }
  check('a dev server of yours is never stopped from the phone', refused.includes('only stops dev servers it started'), refused);

  const o = await P.openPreview(WEB);
  const base = `http://127.0.0.1:${o.slot}`;
  check('opening it gives a preview port and a one-time link', P.PREVIEW_PORTS.includes(o.slot) && /^\/__devos\/enter\?c=[\w-]{20,}$/.test(o.path), `${o.slot} ${o.path.slice(0, 20)}…`);
  const no = await fetch(`${base}/`, { redirect: 'manual' });
  check('without the link, nothing (401)', no.status === 401, String(no.status));
  const enter = await fetch(`${base}${o.path}`, { redirect: 'manual' });
  const cookie = (enter.headers.get('set-cookie') ?? '').split(';')[0];
  check('the link gives a session cookie (HttpOnly) and goes to the app', enter.status === 302 && enter.headers.get('location') === '/' && /HttpOnly/.test(enter.headers.get('set-cookie') ?? ''), `${enter.status}`);
  const again = await fetch(`${base}${o.path}`, { redirect: 'manual' });
  check('the link works once', again.status === 403, String(again.status));
  const H = { cookie };
  const home = await (await fetch(`${base}/`, { headers: H })).text();
  check('the page loads (the dev server sees Host: localhost, as on the Mac)', home.includes('DevOS preview test'), home.slice(0, 60));
  check("the frontend's backend address points at this preview (same origin), set at launch", home.includes(`BACKEND=${base}/__port/${API}/api/v1/`), home.slice(home.indexOf('BACKEND'), home.indexOf('BACKEND') + 70));
  check('only public variables are changed (a server-side one is left alone)', home.includes('SECRET=unset'));
  const j = await (await fetch(`${base}/__port/${API}/api/v1/users`, { headers: { ...H, origin: base } })).json() as any;
  check('the backend answers through the preview', j.path === '/api/v1/users' && j.host === `localhost:${API}`, JSON.stringify(j));
  check("…and sees the frontend's localhost origin, as on the Mac (its CORS list is unchanged)", j.origin === `http://localhost:${WEB}`, j.origin);
  check("…and never gets DevOS's cookie", !String(j.cookie ?? '').includes('__devos_preview'), String(j.cookie));
  const ck = await fetch(`${base}/__port/${API}/api/v1/x`, { headers: H });
  const sc = ck.headers.get('set-cookie') ?? '';
  check("the backend's cookies are kept for the preview (no Domain=localhost, path under /__port)", !/Domain/i.test(sc) && sc.includes(`Path=/__port/${API}/api`), sc);
  const rd = await fetch(`${base}/__port/${API}/api/redirect`, { headers: H, redirect: 'manual' });
  check("a backend redirect to localhost stays in the preview", rd.headers.get('location') === `/__port/${API}/api/v1/after`, String(rd.headers.get('location')));
  const pg = await fetch(`${base}/__port/5432/`, { headers: H });
  check('ports that are not dev servers are not reachable (a database)', pg.status === 502, String(pg.status));
  const own = await fetch(`${base}/__port/8790/api/status`, { headers: H });
  check("…nor DevOS's own API", own.status === 502, String(own.status));
  const other = await fetch(`${base}/__port/${MINE}/`, { headers: H });
  check("…nor another dev server its frontend doesn't call", other.status === 502, String(other.status));
  check('a debugger port (--inspect) is never listed', !all.some(s => s.port === INSPECT), String(all.map(s => s.port)));

  // A WebSocket upgrade (live reload), with and without the cookie.
  const ws = (withCookie: boolean) => new Promise<string>(res => {
    const c = connect(o.slot, '127.0.0.1', () => c.write(`GET /hmr HTTP/1.1\r\nHost: 127.0.0.1:${o.slot}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
      + `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n${withCookie ? `Cookie: ${cookie}\r\n` : ''}\r\n`));
    let b = ''; c.on('data', d => { b += d; if (b.includes('\r\n\r\n')) { c.destroy(); res(b); } }); c.on('error', e => res(String(e)));
    setTimeout(() => { c.destroy(); res(b || 'timeout'); }, 3000);
  });
  const w1 = await ws(true);
  check('live reload (WebSocket) passes through, as localhost', w1.startsWith('HTTP/1.1 101') && w1.includes(`X-Saw-Host: localhost:${WEB}`), w1.split('\r\n')[0]);
  const w2 = await ws(false);
  check('…not without the cookie', w2.startsWith('HTTP/1.1 401'), w2.split('\r\n')[0]);

  P.stopDev(web.id); P.stopDev(api.id); await sleep(5000);
  const after = await P.devServers();
  check('Stop ends the dev servers DevOS started (their whole process group)', !after.some(s => s.port === WEB || s.port === API) && after.find(s => s.id === web.id)?.status === 'exited');
  check("…and says how they ended", /stopped|exited/.test(after.find(s => s.id === web.id)?.exit ?? ''), after.find(s => s.id === web.id)?.exit ?? '');
  const gone = await fetch(`${base}/`, { headers: H });
  check('the preview then says nothing is running (not an old page)', gone.status === 502, String(gone.status));
  let prot = ''; db.prepare("insert into projects (name, description, updated_at, folder, works) values ('pv-dl', '', ?, ?, 1)").run(now(), `${homedir()}/Downloads/x`);
  try { await P.startDev({ project: 'pv-dl', host: '127.0.0.1' }); } catch (e) { prot = (e as Error).message; }
  check('never started in Desktop, Documents or Downloads', prot.includes('macOS guards'), prot);
  let bad = ''; try { await P.startDev({ project: 'pv-web', host: 'x"; rm -rf /' }); } catch (e) { bad = (e as Error).message; }
  check('a bad host is refused', bad === 'bad host', bad);
} finally {
  mine.kill(); dbg.kill(); P.stopAllDev();
  await sleep(1500);
  try { execFileSync('pkill', ['-f', `${SB}/`]); } catch {}
  rmSync(SB, { recursive: true, force: true });
}
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
