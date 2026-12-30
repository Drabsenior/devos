// The switch between two Claude accounts (ADR 0036), with a made-up home folder and a stand-in for `claude` that says who
// each configuration folder is signed in as. No Claude calls, and the real ~/.claude is never touched.
// Usage: npx tsx scripts/accounts-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]), home = `${scratch}/home`, second = `${home}/.claude-account2`;
rmSync(scratch, { recursive: true, force: true });
mkdirSync(`${home}/.claude/projects/-demo/memory`, { recursive: true }); mkdirSync(`${home}/.claude/skills/mine`, { recursive: true }); mkdirSync(`${home}/.claude/skills/synced`, { recursive: true });
mkdirSync(`${scratch}/projects/demo`, { recursive: true });
writeFileSync(`${home}/.claude/settings.json`, '{"model":"haiku"}');
writeFileSync(`${home}/.claude.json`, JSON.stringify({ oauthAccount: { emailAddress: 'one@example.com' }, projects: { '/demo': { hasTrustDialogAccepted: true, lastCost: 3 } } }));
const git = (...a: string[]) => execFileSync('git', ['-C', `${scratch}/projects/demo`, ...a], { stdio: 'pipe' });
git('init', '-q', '-b', 'main'); writeFileSync(`${scratch}/projects/demo/README.md`, 'demo\n'); git('add', '.');
git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'init');
const who = (main: string | null, two: string | null) => writeFileSync(`${scratch}/who.json`, JSON.stringify({ main, second: two }));
writeFileSync(`${scratch}/claude`, `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR ?? null, S = ${JSON.stringify(scratch)};
if (a[0] === '--version') { console.log('2.1.0 (stand-in)'); process.exit(0); }
if (a[0] === 'auth') { const w = JSON.parse(fs.readFileSync(S + '/who.json'))[dir ? 'second' : 'main'];
  console.log(JSON.stringify(w ? { loggedIn: true, email: w + '@example.com', orgId: 'org-' + w, subscriptionType: 'max' } : { loggedIn: false })); process.exit(w ? 0 : 1); }
const say = o => process.stdout.write(JSON.stringify(o) + '\\n'), id = 's' + process.pid;
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') { say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
    if (m.request.subtype === 'interrupt') { say({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, total_cost_usd: 0, session_id: id }); setTimeout(() => process.exit(0), 50); } }
  else if (m.type === 'user') { fs.appendFileSync(S + '/runs.jsonl', JSON.stringify({ dir, args: a }) + '\\n');
    say({ type: 'system', subtype: 'init', session_id: id, model: 'claude-haiku-stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] }); }
}).on('close', () => process.exit(0));
`);
chmodSync(`${scratch}/claude`, 0o755);
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_CLAUDE_HOME: home,
  DEVOS_CLAUDE_PROJECTS: `${home}/.claude/projects`, DEVOS_CLAUDE_SETTINGS: `${home}/.claude/settings.json` });

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const until = async (ok: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end && !ok()) await new Promise(r => setTimeout(r, 50)); return ok(); };
const { db, getTask } = await import('../src/db.ts');
const { startTask, resume, stop } = await import('../src/agent.ts');
const { agentEnv, macEnv } = await import('../src/config.ts');
const acc = await import('../src/accounts.ts');
const usage = await import('../src/usage.ts');
const auto = await import('../src/autorun.ts');
await import('../src/batch.ts');
(await import('../src/claude.ts')).setClaudeChoice('haiku', 'low');
const refused = async (id: string) => { try { await acc.switchAccount(id); return ''; } catch (e) { return (e as Error).message; } };
const runs = () => (existsSync(`${scratch}/runs.jsonl`) ? readFileSync(`${scratch}/runs.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { dir: string | null; args: string[] }) : []);
const view = (id: string) => usage.usageStatus().accounts.find(a => a.id === id)!;
const pct = (id: string) => view(id).windows.find(w => w!.window === 'five_hour')?.utilization ?? null;
const soon = Math.floor(Date.now() / 1000) + 3 * 3600;
const read = (u: number, a: 'main' | 'second') => usage.onRateLimitEvent({ status: 'allowed', unifiedWindows: { five_hour: { utilization: u, resetsAt: soon }, seven_day: { utilization: 0.2, resetsAt: soon + 86400 } } }, a);

who('one', null);
check('without the sign-in the switch is refused, and says what to run', /auth login/.test(await refused('second')) && acc.activeAccount() === 'main');
check('…an unknown account too', /unknown/.test(await refused('third')));
mkdirSync(second); writeFileSync(`${second}/.claude.json`, JSON.stringify({ oauthAccount: { emailAddress: 'two@example.com' } }));
writeFileSync(`${second}/settings.json`, '{"theirs":1}');
who('one', 'two'); await acc.checkLogins();
check('both accounts are listed with who they are', view('main').email === 'one@example.com' && view('second').email === 'two@example.com' && view('main').active && !view('second').active);

read(1, 'main');
const t = startTask('demo', 'a build'); await until(() => !!getTask(t.id)?.session_id);
const before = getTask(t.id)!.session_id;
check('a build starts on the Mac\'s own account, with nothing set', runs().at(-1)!.dir === null);
db.prepare("insert into batches (id, status, created_at, updated_at, limit_until) values ('b1', 'running', '2026-01-01', '2026-01-01', '2099-01-01')").run();

check('the switch', await refused('second') === '' && acc.activeAccount() === 'second');
check('…what DevOS starts now uses the second account; the terminal doesn\'t', agentEnv().CLAUDE_CONFIG_DIR === second && macEnv().CLAUDE_CONFIG_DIR === undefined);
check('…the build that was running stays on the first', getTask(t.id)!.status === 'running' && view('main').running === 1 && view('second').running === 0);
check('…a batch no longer waits for the first one\'s limit', (db.prepare("select limit_until from batches where id = 'b1'").get() as any).limit_until === null);
check('…sessions and settings are shared by link; what was there is kept', lstatSync(`${second}/projects`).isSymbolicLink() && lstatSync(`${second}/settings.json`).isSymbolicLink() && lstatSync(`${second}/skills/mine`).isSymbolicLink()
  && !existsSync(`${second}/skills/synced`) && execFileSync('ls', [second], { encoding: 'utf8' }).includes('settings.json.before-devos-'));
const sj = JSON.parse(readFileSync(`${second}/.claude.json`, 'utf8'));
check('…trusted folders are copied, the sign-in isn\'t', sj.projects['/demo'].hasTrustDialogAccepted === true && sj.projects['/demo'].lastCost === undefined && sj.oauthAccount.emailAddress === 'two@example.com');

read(0.05, 'second');
check('each account has its own usage', pct('main') === 100 && pct('second') === 5 && usage.usageStatus().windows[0]!.utilization === 5);
check('stopped work may go on: the account in use has room', auto.decideReset().go && auto.usedUp() === null, auto.decideReset().why);
read(1, 'main');
check('…a late reading from the first changes nothing for the second', usage.usageStatus().windows[0]!.utilization === 5);

stop(t.id); await until(() => getTask(t.id)!.status === 'interrupted');
resume(t.id); await until(() => getTask(t.id)!.session_id !== before && getTask(t.id)!.status === 'running');
const r = runs().at(-1)!;
check('a build continued after the switch: the second account, in a copy of its conversation', r.dir === second && r.args.includes('--fork-session') && r.args.join(' ').includes(before!), r.args.filter(x => /fork|resume/.test(x)).join(' '));
const mid = getTask(t.id)!.session_id; stop(t.id); await until(() => getTask(t.id)!.status === 'interrupted');
resume(t.id); await until(() => getTask(t.id)!.session_id !== mid && getTask(t.id)!.status === 'running');
check('…and continued again: no further copy', !runs().at(-1)!.args.includes('--fork-session'));
stop(t.id); await until(() => getTask(t.id)!.status === 'interrupted');

check('and back', await refused('main') === '' && agentEnv().CLAUDE_CONFIG_DIR === undefined && usage.usageStatus().windows[0]!.utilization === 100);

// Somebody else signed in to the Mac's own folder, in the terminal
who('three', 'two'); await usage.poll();
check('a /login in the terminal: the earlier account\'s usage isn\'t shown as the new one\'s', view('main').email === 'three@example.com' && pct('main') === null && pct('second') === 5);
who('one', 'two'); await usage.poll();
check('…and it is back when that account is', pct('main') === 100);
who('one', 'one'); await acc.checkLogins();
check('the same account in both is said', view('second').same === true);

console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
