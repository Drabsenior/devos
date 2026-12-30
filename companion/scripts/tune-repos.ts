// The throwaway web app of tune-test.ts and tune-phone-test.ts: "driver-web" (a driver's page: theme variables, cards in
// a list, a header icon) and its backend "driver-api". Like a strict dev server it answers only Host: localhost and
// refuses to be framed; like Vite it puts the backend's address from .env into its script. Also three short sounds.
// Sets DEVOS_DATA and DEVOS_PROJECTS: import it before anything of the companion's.
import { rmSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Driver</title><link rel="stylesheet" href="/theme.css"></head>
<body><header class="top"><h1>Hello, Dawit</h1><span class="bell"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21h4"/></svg></span></header>
<main class="sections">
<section class="card"><h2>Earnings</h2><p class="big">1,240 birr</p><p>Today, 6 trips</p></section>
<section class="card"><h2>Trips</h2><ul class="trips"><li>Loading…</li></ul></section>
<section class="card"><h2>Rating</h2><p class="big">4.9</p></section>
<section class="card"><h2>Documents</h2><p>License expires in 40 days</p></section>
</main><button class="go">Go online</button><script type="module" src="/app.js"></script></body></html>`;
const css = `:root { --primary: #2563eb; --radius: 8px; --gap: 12px; }
* { box-sizing: border-box; } body { margin: 0; font: 16px/1.4 system-ui, sans-serif; background: #f1f5f9; color: #0f172a; padding-bottom: 90px; }
.top { display: flex; justify-content: space-between; align-items: center; padding: 16px; background: var(--primary); color: #fff; } h1 { font-size: 22px; margin: 0; }
.sections { padding: 12px; } .card { background: #fff; border-radius: var(--radius); padding: 16px; margin-bottom: var(--gap); box-shadow: 0 1px 3px #0002; }
h2 { font-size: 15px; margin: 0 0 6px; color: #475569; } .card p { margin: 0; } .card .big { font-size: 28px; font-weight: 700; } .trips { margin: 0; padding-left: 18px; }
#nowhere .go, .go { position: fixed; left: 16px; right: 16px; bottom: 16px; height: 52px; border: 0; border-radius: var(--radius); background: var(--primary); color: #fff; font: inherit; font-weight: 600; }
`;

/** A short two-note chime as a WAV file. */
function wav(a: number, b: number): Buffer {
  const rate = 16_000, n = rate * 0.6, out = Buffer.alloc(44 + n * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * (i < n / 2 ? a : b) * i / rate) * Math.exp(-(i % (n / 2)) / 2600)), 44 + i * 2);
  return out;
}

export function makeApp(scratch: string, name: string, WEB: number, API: number) {
  const home = `${homedir()}/devos-spike-sandbox/${name}`, builds = `${homedir()}/devos-spike-sandbox/.${name}-builds`;
  for (const d of [scratch, home, builds]) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); }
  process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = builds;
  const FE = `${home}/driver-web`, BE = `${home}/driver-api`;
  const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' });
  const put = (p: string, s: string | Buffer) => { mkdirSync(p.replace(/\/[^/]+$/, ''), { recursive: true }); writeFileSync(p, s); };
  put(`${FE}/package.json`, JSON.stringify({ name: 'driver-web', type: 'module', scripts: { dev: 'node server.js' } }, null, 2));
  put(`${FE}/.gitignore`, '.env\n'); put(`${FE}/.env`, `VITE_API=http://localhost:${API}\n`);
  put(`${FE}/src/driver.html`, page); put(`${FE}/src/theme.css`, css);
  put(`${FE}/src/app.js`, `const API = "__VITE_API__";\nfetch(API + '/trips').then(r => r.json()).then(t => { document.querySelector('.trips').innerHTML = t.map(x => '<li>' + x + '</li>').join(''); })\n  .catch(e => { document.querySelector('.trips').innerHTML = '<li>No connection</li>'; });\n`);
  put(`${FE}/server.js`, `// A small dev server: serves src/, with VITE_API from the environment or .env put into the script. PORT, else ${WEB} (the next one when it's taken).
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
const api = process.env.VITE_API ?? readFileSync('.env', 'utf8').match(/VITE_API=(.*)/)[1];
const types = { html: 'text/html', css: 'text/css', js: 'text/javascript' };
let port = ${WEB};
const server = createServer((q, s) => {
  if (q.headers.host !== 'localhost:' + port) { s.writeHead(403); return s.end('Blocked request. This host is not allowed.'); }
  const f = { '/theme.css': 'theme.css', '/app.js': 'app.js' }[q.url] ?? 'driver.html';
  s.writeHead(200, { 'content-type': types[f.split('.').pop()], 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'; object-src 'none'", etag: '"' + f + '"' });
  s.end(readFileSync('src/' + f, 'utf8').replace('__VITE_API__', api));
});
server.on('error', () => server.listen(++port, 'localhost')); server.listen(port, 'localhost');
`);
  put(`${BE}/package.json`, JSON.stringify({ name: 'driver-api', type: 'module', scripts: { dev: 'node server.js' } }));
  put(`${BE}/server.js`, `import { createServer } from 'node:http';\ncreateServer((q, s) => { s.writeHead(200, { 'content-type': 'application/json' }); s.end(JSON.stringify(q.url === '/trips' ? ['Bole to Piassa', 'CMC to Megenagna'] : [])); }).listen(${API}, '127.0.0.1');\n`);
  put(`${FE}/sounds/chime.wav`, wav(660, 880)); put(`${FE}/sounds/bell.wav`, wav(990, 740)); put(`${FE}/sounds/low.wav`, wav(330, 262));
  for (const d of [FE, BE]) { git(d, 'init', '-q', '-b', 'main'); git(d, 'config', 'user.name', 'Test'); git(d, 'config', 'user.email', 'test@example.com'); git(d, 'add', '.'); git(d, 'commit', '-qm', 'start'); }
  const clean = () => {   // with this run's transcripts, or they'd turn up among the developer's sessions
    for (const d of [home, builds]) rmSync(d, { recursive: true, force: true });
    const sessions = `${homedir()}/.claude/projects`, mine = [home, builds].map(d => d.replace(/[/.]/g, '-'));
    if (existsSync(sessions)) for (const d of readdirSync(sessions)) if (mine.some(m => d === m || d.startsWith(`${m}-`))) rmSync(`${sessions}/${d}`, { recursive: true, force: true });
  };
  return { FE, BE, git, clean };
}
export async function linkApp(FE: string, BE: string) {
  const { linkFolder, setBypassAll, setEnvAll } = await import('../src/folders.ts');
  const { addIdeaProject } = await import('../src/ideas.ts');
  (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low'); (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low', 'chat');
  addIdeaProject('driver-web', "The drivers' website"); addIdeaProject('driver-api', "The drivers' backend");
  linkFolder('driver-web', FE, true); linkFolder('driver-api', BE, true); setBypassAll(true); setEnvAll(true);
}
/** The controls of the tests: one of each kind, two that find nothing or start from nothing. */
export const CONTROLS = [
  { label: 'Main color', kind: 'color' as const, css: ':root { --primary: {value} }', value: '#2563eb', swatches: ['#0d9488', '#7c3aed', '#ea580c'] },
  { label: 'Corners', kind: 'size' as const, css: '.card, .go { border-radius: {value} }', value: 8, min: 0, max: 32 },
  { label: 'Sections', kind: 'order' as const, container: 'main.sections' },
  { label: 'Bell icon', kind: 'pick' as const, options: [
    { label: 'Star', svg: '<svg viewBox="0 0 24 24" fill="#0f172a"><path d="M12 2l3 7h7l-5.500 4.500 2 7.500L12 16.500 5.500 21l2-7.500L2 9h7z"/></svg>', css: '.bell svg { display: none } .bell { width: 26px; height: 26px; background: url({file}) center/contain }' },
    { label: 'Dot', svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>', css: '.bell svg { display: none } .bell { width: 26px; height: 26px; background: url({file}) center/contain }' }] },
  { label: 'New trip sound', kind: 'pick' as const, value: 'Low', options: [{ label: 'Low', file: 'sounds/low.wav' }, { label: 'Chime', file: 'sounds/chime.wav' }, { label: 'Bell', file: 'sounds/bell.wav' }] },
  { label: 'Badge size', kind: 'size' as const, css: '.badge { font-size: {value} }', value: 12, min: 8, max: 20 },
];
