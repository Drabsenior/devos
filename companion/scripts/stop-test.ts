// Stop that works (2026-12-18, task 0719d7b7): a build whose turn ended while a background command still ran stayed
// "running" for 30 minutes, was flagged "may be stuck", and Stop did nothing (interrupt and stopTask never return once
// the turn is over). A throwaway sandbox project; small Haiku runs at low effort (picked as the phone would).
// Usage: npx tsx scripts/stop-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects/demo`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`; process.env.DEVOS_STUCK_MS = '4000';
const repo = `${scratch}/projects/demo`;
writeFileSync(`${repo}/README.md`, '# demo\n');
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
git('init', '-q', '-b', 'main'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start');

const { startTask, stop, endIdleRun, startWatchdog } = await import('../src/agent.ts');
const { getTask } = await import('../src/db.ts');
const { subscribe } = await import('../src/events.ts');
const { setClaudeChoice } = await import('../src/claude.ts');
const { setBypassAll } = await import('../src/folders.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const sleeps = () => { try { return execFileSync('pgrep', ['-f', '^sleep 47[0-9]'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length; } catch { return 0; } };
setClaudeChoice('haiku', 'low'); setBypassAll(true); startWatchdog();
const events: { task: string | null; kind: string; data: any; at: number }[] = [];
subscribe(e => events.push({ task: e.task_id, kind: e.kind, data: e.data, at: Date.now() }));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (Date.now() < end && !ok()) await new Promise(r => setTimeout(r, 250)); return ok(); };
const has = (id: string, kind: string) => events.some(e => e.task === id && e.kind === kind);

// 1. The turn ends while a background command runs: the run stays up and says why; it isn't "stuck"; Stop ends it now.
const a = startTask('demo', 'Start the shell command `sleep 471` with the Bash tool and run_in_background set to true. Do not wait for it and do not check on it. Then reply with one word: started.');
check('the run says which Claude it is on', await until(() => has(a.id, 'session'), 60_000) && events.find(e => e.task === a.id && e.kind === 'session')!.data.model.includes('haiku'),
  JSON.stringify(events.find(e => e.task === a.id && e.kind === 'session')?.data));
check('"Don\'t ask" runs in auto mode', getTask(a.id)!.run_mode === 'auto', String(getTask(a.id)!.run_mode));
check('the turn ends with the command still running in the background', await until(() => has(a.id, 'result') && has(a.id, 'background'), 120_000) && sleeps() === 1,
  `background events: ${events.filter(e => e.task === a.id && e.kind === 'background').length}, sleeps: ${sleeps()}`);
await new Promise(r => setTimeout(r, 20_000));   // 5 watchdog checks past the 4 s "stuck" mark
check('waiting on a background command is not flagged "may be stuck"', !has(a.id, 'stuck'));
check('…and the task is still running (its process is up)', getTask(a.id)!.status === 'running');
const t0 = Date.now(); const r = stop(a.id);
check('Stop answers "stopping" at once', r.state === 'stopping');
check('the run ends within seconds', await until(() => !['running', 'waiting_approval'].includes(getTask(a.id)!.status), 10_000), `${Date.now() - t0} ms, status ${getTask(a.id)!.status}`);
check('the phone is told: stopping, then stopped', has(a.id, 'stopping') && has(a.id, 'stopped'));
check('the background command is gone', await until(() => sleeps() === 0, 5000), `sleeps: ${sleeps()}`);
check('a repeated Stop (resent after a lost connection) is harmless', stop(a.id).state === getTask(a.id)!.status);

// 2. Stop during a working turn: interrupt, closed if it doesn't end within 5 s.
const b = startTask('demo', 'Run the shell command `sleep 472` with the Bash tool in the foreground (not in the background), then reply: done.');
await until(() => sleeps() === 1, 120_000);
const t1 = Date.now(); stop(b.id);
check('Stop during a running command ends the run', await until(() => !['running', 'waiting_approval'].includes(getTask(b.id)!.status), 15_000), `${Date.now() - t1} ms, status ${getTask(b.id)!.status}`);
check('…as "interrupted", and its command is gone', getTask(b.id)!.status === 'interrupted' && await until(() => sleeps() === 0, 5000), `${getTask(b.id)!.status}, sleeps ${sleeps()}`);

// 3. A new message while only background commands run: the idle run ends so the message can go now.
const c = startTask('demo', 'Start the shell command `sleep 473` with the Bash tool and run_in_background set to true. Do not wait for it. Then reply with one word: started.');
await until(() => has(c.id, 'result') && has(c.id, 'background'), 120_000);
check('a new message ends a run that is only waiting on background commands', endIdleRun(c.id) && await until(() => getTask(c.id)!.status === 'done', 10_000), getTask(c.id)!.status);
check('…and its background command is gone', await until(() => sleeps() === 0, 5000));

console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
