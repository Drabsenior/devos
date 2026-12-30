// "Fix the clash" on a build runs in a new session in the build's own copy, told what the work is for; and a build's usage
// counts each run once although a resumed session goes on counting from where it was (both 2026-12-30). A made-up project,
// a throwaway database, and a stand-in agent that keeps its count in its log as Claude Code does. No Claude calls.
// Usage: npx tsx scripts/fresh-fix-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]), home = `${scratch}/projects`, logs = `${scratch}/claude-projects`, repo = `${home}/shop`;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(repo, { recursive: true }); mkdirSync(`${logs}/x`, { recursive: true });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
git(repo, 'init', '-q', '-b', 'main'); writeFileSync(`${repo}/README.md`, 'shop\n'); git(repo, 'add', '.');
git(repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'init');
// Each turn costs $1, 100 tokens out and 1000 read. Its result and its log's cost-state have the session's total so far.
writeFileSync(`${scratch}/claude`, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const fs = require('fs'), say = o => process.stdout.write(JSON.stringify(o) + '\\n'), log = id => '${logs}/x/' + id + '.jsonl';
const at = process.argv.findIndex(a => a.startsWith('--resume')), from = at > 0 ? process.argv[at].split('=')[1] || process.argv[at + 1] : null;
const id = from && !process.argv.includes('--fork-session') ? from : '00000000-0000-4000-8000-' + String(process.pid).padStart(12, '0');
const last = from && fs.existsSync(log(from)) ? fs.readFileSync(log(from), 'utf8').trim().split('\\n').filter(l => l.includes('cost-state')).map(l => JSON.parse(l)).pop() : null;
const n = (last ? last.totalCostUSD : 0) + 1;
const usage = { 'claude-haiku-stand-in': { inputTokens: 0, outputTokens: 100 * n, cacheReadInputTokens: 1000 * n, cacheCreationInputTokens: 0 } };
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  else if (m.type === 'user') {
    const c = m.message.content, text = typeof c === 'string' ? c : c.map(b => b.text).join('');
    fs.appendFileSync('${scratch}/said', JSON.stringify({ from, id, cwd: process.cwd(), text }) + '\\n');
    say({ type: 'system', subtype: 'init', session_id: id, model: 'claude-haiku-stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
    fs.appendFileSync(log(id), JSON.stringify({ type: 'cost-state', sessionId: id, totalCostUSD: n, modelUsage: usage }) + '\\n');
    say({ type: 'result', subtype: 'success', is_error: false, result: 'Report ' + n + '.', num_turns: 1, total_cost_usd: n, modelUsage: usage, session_id: id });
    setTimeout(() => process.exit(0), 50);
  }
});
`);
chmodSync(`${scratch}/claude`, 0o755);
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: home, DEVOS_WORKTREES: `${scratch}/worktrees`, DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_CLAUDE_PROJECTS: logs, DEVOS_CLAUDE_HOME: `${scratch}/home` });

let failed = 0; const check = (n: string, ok: boolean, d = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); };
const until = async (ok: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end && !ok()) await new Promise(r => setTimeout(r, 50)); return ok(); };
const { startTask, resume } = await import('../src/agent.ts');
const { db, getTask, now } = await import('../src/db.ts');
const { setClaudeChoice } = await import('../src/claude.ts');
const { since, totalsOf, recountTasks } = await import('../src/usage.ts');
const { makeServer } = await import('../src/server.ts');
setClaudeChoice('haiku', 'low');
const TOKEN = 'fresh-fix-test-token-0123', srv = makeServer(TOKEN); await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
const say = async (id: string, body: unknown) => (await fetch(`http://127.0.0.1:${(srv.address() as { port: number }).port}/api/tasks/${id}/resume`,
  { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } })).status;
type Said = { from: string | null; id: string; cwd: string; text: string };
const said = (): Said[] => existsSync(`${scratch}/said`) ? readFileSync(`${scratch}/said`, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
const results = (id: string) => (db.prepare("select count(*) n from events where task_id = ? and kind = 'result'").get(id) as { n: number }).n;
const done = (id: string, n: number) => until(() => results(id) === n && getTask(id)!.status === 'done');
const used = (id: string) => { const t = db.prepare('select cost_usd, tokens from tasks where id = ?').get(id) as any, m = JSON.parse(t.tokens)['claude-haiku-stand-in']; return `$${t.cost_usd} ${m.out} ${m.cache_read}`; };

const a = startTask('shop', 'Add a red button to the shop').id;
check('the build runs', await done(a, 1)); const first = getTask(a)!.session_id;
resume(a, 'Make it blue instead');
check('a follow-up goes on in the same conversation', await done(a, 2) && said()[1].from === first && getTask(a)!.session_id === first);
check('two runs are counted once each, not 1 + 2', used(a) === '$2 200 2000', used(a));

const FIX = 'Your branch no longer merges cleanly into main. Merge main into this branch here.';
check('the fix is accepted', await say(a, { message: FIX, fresh: true }) === 200 && await done(a, 3));
let f = said()[2];
check('it runs in a new session', f.from === null && f.id !== first && getTask(a)!.session_id === f.id);
check("…in the build's own copy, on its branch", f.cwd.endsWith(`/shop-${a}`) && git(getTask(a)!.worktree!, 'branch', '--show-current') === `devos/${a}`, f.cwd);
check('…with the job first, then what was asked, added and reported', f.text.startsWith(FIX) && /asked for\nAdd a red button/.test(f.text) && /added later\n- Make it blue/.test(f.text) && /last report\nReport 2\./.test(f.text));
check('…and what it used is added', used(a) === '$3 300 3000', used(a));
await say(a, { message: FIX, fresh: true }); await done(a, 4); f = said()[3];
check("a second fix is new again, with the work's own report, not the first fix's", f.from === null && /last report\nReport 2\./.test(f.text) && !f.text.slice(FIX.length).includes('no longer merges'));
resume(a, 'Now add a test'); await done(a, 5);
check('what is said after a fix goes on in its session', said()[4].from === f.id && used(a) === '$5 500 5000', used(a));
const b = startTask('shop', 'Something else').id; await done(b, 1);
check('an ordinary message still resumes', await say(b, { message: 'And this' }) === 200 && await done(b, 2) && said().at(-1)!.from === said().at(-2)!.id);
db.prepare("update tasks set status = 'merged' where id = ?").run(b);
check('a merged build has no clash to fix', await say(b, { message: FIX, fresh: true }) !== 200 && getTask(b)!.status === 'merged');

const T = (usd: number, out: number) => totalsOf({ m: { outputTokens: out } }, usd);
check('a run that reports only its own use is taken as it is', since(T(1, 10), T(5, 50)).usd === 1 && since(T(1, 10), null).usd === 1);
check('a run that used nothing adds nothing', since(T(5, 50), T(5, 50)).usd === 0 && !Object.keys(since(T(5, 50), T(5, 50)).models).length);

// Builds counted before this: put right once, from the sessions' logs.
const old = (id: string, sid: string, usd: number, status = 'done') => db.prepare('insert into tasks (id, project, prompt, status, session_id, cost_usd, tokens, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  .run(id, 'shop', 'x', status, sid, usd, JSON.stringify({ m: { in: 0, out: usd * 100, cache_read: 0, cache_write: 0 } }), '2026-12-29T10:00:00.000Z', '2026-12-29T11:00:00.000Z');
const line = (sid: string, usd: number, at: string) => appendFileSync(`${logs}/x/${sid}.jsonl`, `${JSON.stringify({ type: 'user', timestamp: at })}\n${JSON.stringify({ type: 'cost-state', sessionId: sid, totalCostUSD: usd, modelUsage: { m: { outputTokens: usd * 100 } } })}\n`);
line('s-twice', 2, '2026-12-29T10:10:00.000Z'); line('s-twice', 3, '2026-12-29T10:20:00.000Z'); old('aaaa0001', 's-twice', 5);
line('s-mac', 40, '2026-12-29T09:00:00.000Z'); line('s-mac', 90, '2026-12-29T18:00:00.000Z'); line('s-copy', 42, '2026-12-29T10:10:00.000Z'); old('aaaa0002', 's-copy', 42);
db.prepare("insert into events (task_id, kind, data, at) values ('aaaa0002', 'continued', ?, ?)").run(JSON.stringify({ session: 's-mac' }), now());
old('aaaa0003', 's-gone', 7); line('s-run', 1, '2026-12-29T10:10:00.000Z'); old('aaaa0004', 's-run', 9, 'running');
const row = (id: string) => db.prepare('select cost_usd, tokens, counted_before, updated_at from tasks where id = ?').get(id) as any;
const n = await recountTasks();
check('a build counted twice gets its real total, and keeps the old one', row('aaaa0001').cost_usd === 3 && JSON.parse(row('aaaa0001').tokens).m.out === 300 && JSON.parse(row('aaaa0001').counted_before).cost_usd === 5);
check("one continued from the Mac loses the Mac's part", row('aaaa0002').cost_usd === 2, `$${row('aaaa0002').cost_usd}`);
check('without a log, and with a fresh fix, nothing changes', row('aaaa0003').cost_usd === 7 && used(a) === '$5 500 5000' && n === 2, `${n} corrected`);
check("its place in the lists doesn't move", row('aaaa0001').updated_at === '2026-12-29T11:00:00.000Z');
check('one that is running waits for the next start', row('aaaa0004').cost_usd === 9);
db.prepare("update tasks set status = 'done' where id = 'aaaa0004'").run();
check('…and is then put right, once', await recountTasks() === 1 && row('aaaa0004').cost_usd === 1 && await recountTasks() === 0);
srv.close(); console.log(failed ? `${failed} FAILED` : 'all passed'); process.exit(failed ? 1 : 0);
