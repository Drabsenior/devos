// Working in one project and looking in another (asked 2026-12-23: a chat about a frontend said it couldn't see the
// developer's other projects). Two throwaway repos, shop-frontend and shop-api: a chat about the frontend, then a build
// of it, each has to open the backend to answer. A few small Haiku turns.
// No .env here, but Claude may still try to print one, which asks by design (env-test.ts): that is answered no.
// Usage: npx tsx scripts/cross-project-test.ts <scratch dir>   (ONLY=chat or ONLY=build for just that part)
import { rmSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const only = process.env.ONLY;
// In the sandbox like real builds, not the temp folder (see real-project-test.ts). Removed at the end.
const home = `${homedir()}/devos-spike-sandbox/cross-project-test-${process.pid}`, builds = `${homedir()}/devos-spike-sandbox/.cross-project-test-builds-${process.pid}`;
for (const d of [scratch, home, builds]) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); }
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = builds;

const FE = `${home}/shop-frontend`, API = `${home}/shop-api`;
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
for (const [dir, file, text] of [
  [FE, 'src/orders.js', "export const loadOrders = () => fetch('http://localhost:4300/orders').then(r => r.json());\n"],
  [API, 'src/server.js', "import http from 'node:http';\nconst PORT = 4317;\nhttp.createServer((req, res) => {\n  if (req.url === '/v2/orders') res.end('[]');\n  else { res.statusCode = 404; res.end(); }\n}).listen(PORT);\n"],
] as const) {
  mkdirSync(`${dir}/src`, { recursive: true }); writeFileSync(`${dir}/${file}`, text);
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '.'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start');
}

const { linkFolder, setBypass, setEnvOn } = await import('../src/folders.ts');
const { addIdeaProject, createIdea } = await import('../src/ideas.ts');
await (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low');
const { chatView, askNote } = await import('../src/chat.ts');
const { startTask, answer } = await import('../src/agent.ts');
const { getTask, db } = await import('../src/db.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
addIdeaProject('shop-frontend', 'The shop website'); addIdeaProject('shop-api', "The shop's backend");
linkFolder('shop-frontend', FE, true); setBypass('shop-frontend', true); setEnvOn('shop-frontend', true);   // the developer's defaults
 linkFolder('shop-api', API, true);

async function chatPart() {
  const note = createIdea({ project: 'shop-frontend', title: 'Orders page is empty', urgency: 'week',
    text: 'The orders page stays empty. Look at our backend, the shop-api project: which port and path does it really serve orders on, and does the frontend call that?' });
  const { chat } = askNote((note as any).id, true) as any;
  let last: any;
  for (let i = 0; i < 1200; i++) { last = chatView(chat.id).messages.at(-1); if (last.role === 'claude' && last.status !== 'writing') break; await sleep(100); }
  console.log(`\n--- the chat's answer (cost $${last.cost_usd?.toFixed?.(4)}) ---\n${last.text}\n--- looked at: ${last.looked} ---\n`);
  check('the chat answered', last.status === 'done', last.error ?? '');
  check("it read the other project's code", /4317/.test(last.text) && /v2\/orders/.test(last.text));
  check('the answer shows where it looked', /shop-api/.test(last.looked ?? ''), last.looked ?? '');
  check("it doesn't say it can't see it", !/(can't|cannot|can’t|unable to|not able to) (see|read|access|look|open)/i.test(last.text));
}

async function buildPart() {
  const t = startTask('shop-frontend', 'The orders page stays empty. Check how our backend, the shop-api project on this Mac, serves orders, and make the frontend call the right port and path.');
  const end = Date.now() + 150_000;
  while (Date.now() < end && !['done', 'failed', 'needs_you', 'interrupted', 'waiting_approval'].includes(getTask(t.id)!.status)) {
    await sleep(500);
    for (const a of db.prepare("select id, title from approvals where task_id = ? and status = 'pending' and reason like '%secrets file%'").all(t.id) as { id: string; title: string }[]) {
      console.log(`(asked to look at a .env, answered no: ${a.title.slice(0, 100)})`); answer(a.id, 'deny', 'Leave .env files alone; the rest is fine.');
    }
  }
  const done = getTask(t.id)!;
  const asked = db.prepare("select title from approvals where task_id = ? and coalesce(reason, '') not like '%secrets file%'").all(t.id) as { title: string }[];
  console.log(`\n--- the build's result (${done.status}, cost $${done.cost_usd?.toFixed?.(4)}) ---\n${done.result}\n`);
  check('the build finished without asking to look in the other project', done.status === 'done' && !asked.length, asked.map(a => a.title).join(' / ') || done.status);
  const src = existsSync(`${done.worktree}/src/orders.js`) ? readFileSync(`${done.worktree}/src/orders.js`, 'utf8') : '';
  check("it fixed the frontend from the backend's code", /4317\/v2\/orders/.test(src), src.trim());
  check('the other project is unchanged', git(API, 'status', '--porcelain').trim() === '');
  check("the developer's own checkout is unchanged", git(FE, 'status', '--porcelain').trim() === '');
}

await Promise.all([only !== 'build' && chatPart(), only !== 'chat' && buildPart()]);
for (const d of [home, builds]) rmSync(d, { recursive: true, force: true });
// And this run's transcripts, or they'd turn up among the developer's Claude sessions on the phone.
const sessions = `${homedir()}/.claude/projects`, mine = [home, builds].map(d => `${d.replace(/[/.]/g, '-')}-`);
if (existsSync(sessions)) for (const d of readdirSync(sessions)) if (mine.some(m => d.startsWith(m))) rmSync(`${sessions}/${d}`, { recursive: true, force: true });
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
