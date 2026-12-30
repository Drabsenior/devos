// The switch between the two real Claude accounts (ADR 0036): both answer at once, neither signs the other out, and a
// conversation goes on across the switch and back. Four short Haiku turns, a throwaway project and database.
// It needs both accounts signed in, and links ~/.claude-account2 to ~/.claude as the switch does.
// Usage: npx tsx scripts/accounts-live-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]), demo = `${scratch}/projects/demo`;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(demo, { recursive: true });
const git = (...a: string[]) => execFileSync('git', ['-C', demo, ...a], { stdio: 'pipe' });
git('init', '-q', '-b', 'main'); writeFileSync(`${demo}/README.md`, 'demo\n'); git('add', '.');
git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'init');
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects` });
const checks: boolean[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); };
const { getTask, db } = await import('../src/db.ts');
const { startTask, resume } = await import('../src/agent.ts');
const { checkLogins, login, switchAccount } = await import('../src/accounts.ts');
const usage = await import('../src/usage.ts');
(await import('../src/claude.ts')).setClaudeChoice('haiku', 'low');
const ended = async (id: string) => { const end = Date.now() + 60_000; while (Date.now() < end && getTask(id)!.status === 'running') await new Promise(r => setTimeout(r, 200)); return getTask(id)!; };
const on = (id: string) => (db.prepare('select account from tasks where id = ?').get(id) as any).account;
const said = (id: string) => { const t = getTask(id)!; return `${t.status}: ${String(t.result).slice(0, 120)}`; };

await usage.poll();
check('both are signed in, as different accounts', !!login('main').signed_in && !!login('second').signed_in && login('main').org !== login('second').org);
for (const a of usage.usageStatus().accounts) check(`${a.id}: its usage is read`, a.windows.some(w => w!.utilization !== null), a.error ?? a.windows.map(w => `${w!.window} ${w!.utilization}%`).join(', '));
const full = usage.usageStatus().accounts.flatMap(x => x.windows.filter(w => (w!.utilization ?? 0) >= 98).map(w => `${x.id} is at its limit until ${new Date(w!.resets_at!).toLocaleTimeString()}`));
if (full.length) { console.log(`\nNot run: ${full.join('; ')}. An account at its limit can't answer.`); process.exit(2); }
const a = startTask('demo', 'Remember the word "papaya". Use no tools. Reply only: OK');
while (!getTask(a.id)!.session_id && getTask(a.id)!.status === 'running') await new Promise(r => setTimeout(r, 100));
await switchAccount('second');
const b = startTask('demo', 'Use no tools. Reply only: HELLO');
await Promise.all([ended(a.id), ended(b.id)]);
check('both answer at the same time, each on its own account', getTask(a.id)!.status === 'done' && getTask(b.id)!.status === 'done' && on(a.id) === 'main' && on(b.id) === 'second', `${said(a.id)} | ${said(b.id)}`);
const first = getTask(a.id)!.session_id;
resume(a.id, 'Use no tools. Which word did I ask you to remember? Reply with only the word.'); await ended(a.id);
check('the conversation goes on on the second account', on(a.id) === 'second' && /papaya/i.test(getTask(a.id)!.result ?? '') && getTask(a.id)!.session_id !== first, said(a.id));
await switchAccount('main');
resume(a.id, 'Use no tools. That word once more, only the word.'); await ended(a.id);
check('…and back on the first', on(a.id) === 'main' && /papaya/i.test(getTask(a.id)!.result ?? ''), said(a.id));
await checkLogins();
check('neither signed the other out', !!login('main').signed_in && !!login('second').signed_in);
console.log(`\n${checks.filter(Boolean).length}/${checks.length} passed`);
process.exit(checks.every(Boolean) ? 0 : 1);
