// The Mac's limits (ADR 0041), no Claude calls, about 30 s: what counts as full, tasks waiting in line for room (new, in
// your folder, follow-ups), the memory guard on made-up test workers with made-up readings (it only looks at this
// test's own processes), and the Claude Code hook that limits Jest and Vitest.
// Usage: npx tsx scripts/capacity-test.ts <scratch dir inside your home folder>
// Faster, side by side, each with its own folder: ONLY=line, ONLY=guard, ONLY=hook.
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { resolve } from 'node:path';

if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]);
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects/demo`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
writeFileSync(`${scratch}/claude`, '#!/bin/sh\nexec sleep 100\n'); chmodSync(`${scratch}/claude`, 0o755);   // an agent that just works on
process.env.DEVOS_CLAUDE = `${scratch}/claude`; delete process.env.DEVOS_MAX_TASKS;
const git = (...a: string[]) => execFileSync('git', ['-C', `${scratch}/projects/demo`, ...a], { stdio: 'pipe' });
git('init', '-q', '-b', 'main'); writeFileSync(`${scratch}/projects/demo/README.md`, 'demo\n'); git('add', '.');
git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '-m', 'init');

const cap = await import('../src/capacity.ts');
const { alsoOf, db, getTask, updateTask } = await import('../src/db.ts');
await (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low');
const agent = await import('../src/agent.ts');
const guard = await import('../src/memguard.ts');
const { discard } = await import('../src/review.ts');
const { leaveCheck } = await import('../src/leave.ts');
const { setAutoRun } = await import('../src/autorun.ts');
const { moveTask } = await import('../src/movetask.ts');
const { startPush, listNotices } = await import('../src/push.ts');

const part = (n: string) => !process.env.ONLY || process.env.ONLY === n;
let failed = 0; const check = (n: string, ok: boolean, d: unknown = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d !== '' ? ` (${d})` : ''}`); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 12_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (f()) return true; return f(); };
const throws = (f: () => unknown) => { try { f(); return ''; } catch (e) { return (e as Error).message; } };
type R = ReturnType<typeof cap.reading>;
const fine: R = { pressure: 1, free_pct: 70, segments_pct: 12, load: 2 };

if (part('hook')) {   // ---- What counts as full
const real = cap.reading();
check('this Mac answers every reading', [real.pressure, real.free_pct, real.segments_pct].every(x => x !== null), JSON.stringify(real));
check('tasks at once: 16 GB/10 cores 2, 8 GB 1, 32 GB/12 cores 4, 128 GB/16 cores 5', [[16, 10], [8, 8], [32, 12], [128, 16]].map(([m, c]) => cap.autoMax(m, c)).join() === '2,1,4,5');
check('the readings of the 2026-12-23 crash are danger', cap.memoryState({ pressure: 4, free_pct: 1, segments_pct: 100, load: 40 }) === 'danger');
check('a normal day is ok', cap.memoryState(fine) === 'ok' && cap.noRoom(1, 2, fine) === null);
check('full at the limit', /most for this Mac/.test(cap.noRoom(2, 2, fine) ?? ''));
check('a busy processor holds the second task, not the first', !!cap.noRoom(1, 2, { ...fine, load: 40 }, 10) && cap.noRoom(0, 2, { ...fine, load: 40 }, 10) === null);
check('low memory holds even the first', !!cap.noRoom(0, 2, { ...fine, pressure: 4 }));
check('the limit can be chosen, and given back', (cap.setMaxTasks(3), cap.maxTasks()) === 3 && !!throws(() => cap.setMaxTasks(99)) && (cap.setMaxTasks(null), cap.maxTasks()) === cap.autoMax());

}
if (part('line')) {   // ---- The line
cap.setReadings(() => fine); cap.setMaxTasks(2); startPush(); agent.startLine();
const st = (id: string) => getTask(id)!.status;
const a = agent.startTask('demo', 'first'), b = agent.startTask('demo', 'second'), c = agent.startTask('demo', 'third'), d = agent.startTask('demo', 'fourth');
check('two start, the rest wait', [a, b, c, d].map(t => st(t.id)).join() === 'running,running,queued,queued');
check('a waiting one says why', /2 tasks are already working/.test(c.wait_reason ?? '') && /ahead of it/.test(d.wait_reason ?? ''), c.wait_reason);
check('it has no copy of the project yet', !c.worktree);
check('it isn\'t in "Before you leave"', (await leaveCheck()).tasks.length === 0);
check('nor can it go in the automatic list', /starts by itself/.test(throws(() => setAutoRun(c.id, true))));
agent.stop(a.id);
check('when one stops, the oldest waiting starts', await until(() => st(c.id) === 'running') && st(d.id) === 'queued' && !!getTask(c.id)!.worktree && !getTask(c.id)!.run_request);

const folder = agent.startInFolder('demo', 'in my folder');
check('a session in your folder waits too, behind the others', folder.status === 'queued');
check('…and holds its folder: a second one there is refused', !!throws(() => agent.startInFolder('demo', 'again')));
mkdirSync(`${scratch}/projects/other`);
const g2 = (...x: string[]) => execFileSync('git', ['-C', `${scratch}/projects/other`, ...x], { stdio: 'pipe' });
g2('init', '-q', '-b', 'main'); g2('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '--allow-empty', '-m', 'init');
const moved = (await moveTask(folder.id, 'other')).task;
check('moving a waiting folder session takes it to the new folder', moved.status === 'queued' && !!moved.folder?.endsWith('/projects/other'), moved.folder);
check('removing it only removes it', agent.cancelWaiting(folder.id)?.status === 'discarded');

// A follow-up on a finished build
await until(() => st(a.id) !== 'running'); updateTask(a.id, { status: 'done', session_id: 'fake', next_message: 'and this' });
const f = agent.resume(a.id, 'one more thing');
check('a follow-up waits', f.status === 'queued' && !!f.wait_reason);
const refused = await moveTask(a.id, 'other').then(() => '', (e: Error) => e.message);
check('a build with a waiting message can\'t be moved', /waiting to be sent/.test(refused) && getTask(a.id)!.project === 'demo', refused);
const notices = listNotices().length;
const back = agent.cancelWaiting(a.id); await sleep(300);
check('taking it back leaves the build done, with its copy', back?.status === 'done' && !!back.worktree && !back.next_message);
check('…and doesn\'t ring "finished"', listNotices().length === notices);
check('cancelling isn\'t offered for a build that isn\'t waiting', agent.cancelWaiting(b.id) === null);

// The newer ways of saying something to a finished build wait in the same line (a fresh session for a clash, a pick from buttons)
const { pickForBuild, takeBack } = await import('../src/takeback.ts');
const said = () => (db.prepare("select data from events where task_id = ? and kind = 'resumed' order by id").all(a.id) as { data: string }[]).map(e => JSON.parse(e.data));
const before = said().length;
check('a clash to fix in a new session waits too', agent.startFresh(a.id, 'fix the clash').status === 'queued' && agent.cancelWaiting(a.id)?.status === 'done' && said().length === before);
await pickForBuild(a.id, 'the first'); const second = await pickForBuild(a.id, 'the second');
check('another pick replaces one that still waits', second.status === 'queued' && JSON.parse(second.run_request!).message === 'the second' && said().length === before);
const taken = await takeBack([{ how: 'sent', task_id: a.id, waited: true, event: 0 + ((db.prepare("select max(id) n from events where task_id = ? and kind = 'resumed'").get(a.id) as { n: number | null }).n ?? 0) }]);
check('taking back a message that still waits leaves the build as it was', st(a.id) === 'done' && /waiting/.test(taken.join()) && said().length === before, taken);
await pickForBuild(a.id, 'the third'); agent.startQueued(a.id, [], null, true);
check('a pick that waited gets its point to go back to when it starts', said().at(-1)?.pick === 'the third' && !!said().at(-1)?.point);
await agent.stopAndWait(a.id);
check('"Start now" starts a waiting one anyway', agent.startQueued(d.id, [], null, true).status === 'running');

const g = agent.startTask('demo', 'fifth');
check('discarding a new one that waits', agent.cancelWaiting(g.id) === null && (await discard(g.id)).status === 'discarded');
cap.setReadings(() => ({ ...fine, pressure: 4 }));
await sleep(1500);   // d has only just started
for (const t of [b, c, d]) agent.stop(t.id);
const h = agent.startTask('demo', 'sixth');
check('all stopped', await until(() => cap.activeTasks() === 0));
await sleep(1500);
check('with memory nearly full nothing starts', st(h.id) === 'queued' && /memory/.test(getTask(h.id)!.wait_reason ?? ''), getTask(h.id)!.wait_reason);
cap.setReadings(() => fine);
check('and it starts by itself when memory is back', await until(() => st(h.id) === 'running', 14_000));
await sleep(1500);   // h has only just started
agent.stop(h.id);

// A build across two projects (ADR 0038) that has to wait
await until(() => cap.activeTasks() === 0); await sleep(1500); cap.setMaxTasks(1);
const one = agent.startTask('demo', 'seventh'), both = agent.startTask('demo', 'eighth', false, ['other']);
check('a build across projects waits too, with no copy of either yet', st(both.id) === 'queued' && !both.worktree && !alsoOf(both)[0].worktree);
await sleep(1500);
agent.stop(one.id);
check('…and gets a copy of each when it starts', await until(() => st(both.id) === 'running', 14_000)
  && [getTask(both.id)!.worktree, ...alsoOf(getTask(both.id)!).map(x => x.worktree)].every(w => !!w && existsSync(w)));
agent.stop(both.id);

}
if (part('guard')) {   // ---- The guard
const W = `${scratch}/node_modules/jest-worker/build/workers`; mkdirSync(W, { recursive: true }); mkdirSync(`${scratch}/node_modules/.bin`);
writeFileSync(`${W}/processChild.js`, 'setInterval(() => {}, 1000);');
writeFileSync(`${scratch}/node_modules/.bin/jest`, `const { fork } = require('child_process'); for (let i = 0; i < 4; i++) fork(${JSON.stringify(`${W}/processChild.js`)}); setInterval(() => {}, 1000);`);
const mine = (p: { command: string }) => p.command.includes(scratch);
const ps = () => guard.parsePs(execFileSync('/bin/ps', ['-Axww', '-o', 'pid=,ppid=,uid=,rss=,stat=,lstart=,command='], { encoding: 'utf8', maxBuffer: 32 << 20, env: { LC_ALL: 'C' } })).filter(p => mine(p) && guard.isWorker(p));
check('knows a test worker from other programs', guard.isWorker({ command: '/opt/homebrew/bin/node /x/node_modules/jest-worker/build/workers/processChild.js' }) && guard.isWorker({ command: '/f/bin/cache/artifacts/engine/darwin-x64/flutter_tester --disable-vm-service' })
  && !['node server.js', 'vim /x/jest-worker/build/workers/processChild.js', 'grep flutter_tester x', '/Applications/Cursor.app/Contents/MacOS/Cursor'].some(command => guard.isWorker({ command })));
const startRun = () => spawn(process.execPath, [`${scratch}/node_modules/.bin/jest`], { stdio: 'ignore' });
const runs = [startRun()]; await sleep(1500); runs.push(startRun());   // ps tells start times to the second
check('two test runs with four workers each', await until(() => ps().length === 8));
const states = () => { const w = ps(); return `${w.filter(p => !p.stopped).length} running, ${w.filter(p => p.stopped).length} paused`; };
await guard.check(mine); check('nothing happens while memory is fine', states() === '8 running, 0 paused');
cap.setReadings(() => ({ ...fine, free_pct: 8 })); await guard.check(mine);
check('low memory: all but two are paused', states() === '2 running, 6 paused', states());
cap.setReadings(() => fine); await guard.check(mine); await guard.check(mine);
check('memory back: they continue one at a time', states() === '4 running, 4 paused', states());
cap.setReadings(() => ({ ...fine, pressure: 4, segments_pct: 80 })); await guard.check(mine);
check('almost out: the newest run is ended, the older one stays', await until(() => ps().length === 4 && runs[1].signalCode === 'SIGTERM') && runs[0].signalCode === null, states());
await guard.release();
check('a companion that stops or restarts leaves nothing frozen', await until(() => states() === '4 running, 0 paused'), states());
process.kill(ps()[0].pid, 'SIGSTOP'); cap.setReadings(() => ({ ...fine, free_pct: 8 })); await guard.check(mine);
cap.setReadings(() => fine); for (let i = 0; i < 4; i++) await guard.check(mine);
check('one you paused yourself stays paused', states() === '3 running, 1 paused', states());
for (const p of ps()) process.kill(p.pid, 'SIGKILL'); for (const r of runs) r.kill('SIGKILL');

}
if (part('hook')) {   // ---- The hook
const hook = (command: string, busy = 0) => { const o = execFileSync(new URL('../mac/cap-cpu.sh', import.meta.url).pathname, { input: JSON.stringify({ tool_input: { command, timeout: 5 } }), encoding: 'utf8', env: { ...process.env, CLAUDE_CPU_BUSY: String(busy) } });
  return o ? JSON.parse(o).hookSpecificOutput.updatedInput.command as string : null; };
const crash = "(npx tsc --noEmit | head -5) & (npx jest --shard=1/3 2>&1 | sort) & (npx jest --shard=2/3 2>&1 | sort) & (npx jest --shard=3/3 2>&1 | sort) & wait";
check('the command that crashed the Mac: 3 workers in all, was 27', hook(crash)?.match(/npx jest --maxWorkers=1 --shard/g)?.length === 3);
check('the same as a loop', hook('for i in 1 2 3; do npx jest --shard=$i/3 > $i.log 2>&1 & done; wait') === 'for i in 1 2 3; do npx jest --maxWorkers=1 --shard=$i/3 > $i.log 2>&1 & done; wait');
check('one run gets 4', hook('cd x && npx jest src/a.spec.ts 2>&1 | tail -5; echo done') === 'cd x && npx jest --maxWorkers=4 src/a.spec.ts 2>&1 | tail -5; echo done');
check('one after another: 4 each', hook('npx jest --shard=1/2 && npx jest --shard=2/2') === 'npx jest --maxWorkers=4 --shard=1/2 && npx jest --maxWorkers=4 --shard=2/2');
check('workers already running count', hook('npx jest', 3) === 'npx jest --maxWorkers=1' && hook('npx vitest run', 1) === 'npx vitest --maxWorkers=3 run');
check('a number you chose stays', hook('npx jest --maxWorkers=2') === null && hook('npx jest -i') === null && hook('npx jest --runInBand') === null);
check('text written to a file is never edited', hook("cat > a.ts <<'E'\nconst jest = 1;\njest\n  npx jest\nE\nnpx jest a") === "cat > a.ts <<'E'\nconst jest = 1;\njest\n  npx jest\nE\nnpx jest --maxWorkers=4 a");
check('other commands stay as they are', ['grep -rn jest src', 'cat jest.config.js', 'npm i -D jest', 'pgrep -fl jest', 'echo "run jest"', 'jest = 1', 'ls'].every(x => hook(x) === null));
}

console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
await sleep(200); db.close(); process.exit(failed ? 1 : 0);
