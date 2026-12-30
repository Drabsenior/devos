// Automatic runs (milestone 7) on their own data and projects folder, with no model calls: when a run may start
// (weekly by default, 5-hour optional, limits), the list only the developer fills, one run at a time, and the guard
// refusing pushes and deploys in an unattended run. The "agent" is /usr/bin/false, so a started task fails at once.
// Usage: npx tsx scripts/autorun-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects/demo`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`;
process.env.DEVOS_PROJECTS = `${scratch}/projects`;
process.env.DEVOS_CLAUDE = '/usr/bin/false';
const git = (...a: string[]) => execFileSync('git', ['-C', `${scratch}/projects/demo`, ...a], { stdio: 'pipe' });
git('init', '-q', '-b', 'main'); writeFileSync(`${scratch}/projects/demo/README.md`, 'demo\n'); git('add', '.');
git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '-m', 'init');

const { db, now, getTask } = await import('../src/db.ts');
// Builds run on the Mac's model and effort by default (claude.ts): tests pin the small one.
await (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low');
const agent = await import('../src/agent.ts');
const auto = await import('../src/autorun.ts');
import('../src/usage.ts');
const { guardFor } = await import('../src/memory.ts');
const ideas = await import('../src/ideas.ts');
const { emit } = await import('../src/events.ts');

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const H = 3_600_000; const T = Date.parse('2026-12-16T12:00:00Z');
const win = (window: string, utilization: number, resetsInMs: number) => ({ window, label: window, utilization, resets_at: new Date(T + resetsInMs).toISOString(), stale: false });

// When a run may start
check('weekly is on and 5-hour is off by default', JSON.stringify(auto.autoSettings()) === JSON.stringify({ week: true, five_hour: false, after_limit: true }));
let d = auto.decide(T, [win('seven_day', 40, 3 * 24 * H), win('five_hour', 10, 2 * H)]);
check('not while the week is days from resetting', !d.go && d.opens_at === new Date(T + 2 * 24 * H).toISOString(), d.why);
d = auto.decide(T, [win('seven_day', 40, 10 * H), win('five_hour', 10, 2 * H)]);
check('in the last day before the weekly reset, with allowance left', d.go && d.window === 'seven_day', d.why);
check('not when the week is nearly used up', !auto.decide(T, [win('seven_day', 92, 10 * H), win('five_hour', 10, 2 * H)]).go);
check('not while the 5-hour window is nearly used up', !auto.decide(T, [win('seven_day', 40, 10 * H), win('five_hour', 88, 2 * H)]).go);
check('not without a fresh reading', !auto.decide(T, [{ ...win('seven_day', 40, 10 * H), stale: true }]).go);
check('the 5-hour window alone does nothing while that option is off', !auto.decide(T, [win('seven_day', 40, 3 * 24 * H), win('five_hour', 20, 30 * 60_000)]).go);
auto.setAutoSettings({ five_hour: true });
d = auto.decide(T, [win('seven_day', 40, 3 * 24 * H), win('five_hour', 20, 30 * 60_000)]);
check('with the option on: the last hour of a 5-hour window', d.go && d.window === 'five_hour', d.why);
check('…but not when that window is 80% used', !auto.decide(T, [win('seven_day', 40, 3 * 24 * H), win('five_hour', 85, 30 * 60_000)]).go);
auto.setAutoSettings({ week: false, five_hour: false });
check('both off: never', !auto.decide(T, [win('seven_day', 40, 10 * H), win('five_hour', 10, 30 * 60_000)]).go);
auto.setAutoSettings({ week: true, five_hour: false });

// The list: only what the developer put there
const plain = agent.startTask('demo', 'a queued task the developer did not put in the list', true);
const a = agent.startTask('demo', 'first task for the automatic run', true);
const b = agent.startTask('demo', 'second task for the automatic run', true);
auto.setAutoRun(a.id, true); auto.setAutoRun(b.id, true);
check('only listed tasks wait for an automatic run', auto.autoStatus().waiting.map(t => t.id).join() === [a.id, b.id].join());
let err = ''; try { auto.setAutoRun('nope', true); } catch (e) { err = (e as Error).message; }
check('an unknown task can\'t be listed', /unknown task/.test(err));
ideas.addIdeaProject('notes-only-project');
const note = ideas.createIdea({ project: 'demo', text: 'a note about demo', urgency: 'week', by: { project: 'ai', urgency: 'ai' } });
check('a note is never in the list by itself', !auto.autoStatus().waiting.some(t => t.prompt.includes('a note about demo')));
const moved = ideas.ideaToTask(note.id, false, true);
check('a note the developer moves into the list waits there, queued', moved.task.status === 'queued' && moved.task.auto_run === 1 && auto.autoStatus().waiting.length === 3);
auto.setAutoRun(moved.task.id, false);
check('…and can be taken out again', auto.autoStatus().waiting.length === 2);

// Starting: the oldest listed task, one at a time. Fake a fresh weekly reading close to its reset.
const rec = (w: string, u: number, resetsInMs: number) => db.prepare('insert into usage_readings (at, source, window, utilization, resets_at) values (?, ?, ?, ?, ?)').run(now(), 'poll', w, u, new Date(Date.now() + resetsInMs).toISOString());
rec('seven_day', 40, 3 * 24 * H); rec('five_hour', 10, 2 * H);
check('nothing starts while the week is far from resetting', (await auto.tick()) === null && getTask(a.id)!.status === 'queued');
rec('seven_day', 40, 10 * H);
const started = await auto.tick();
check('near the weekly reset the oldest listed task starts by itself', started?.id === a.id && !!getTask(a.id)!.auto_started_at, started?.id);
check('the unlisted queued task stays queued', getTask(plain.id)!.status === 'queued');
const second = getTask(a.id)!.status === 'running' ? await auto.tick() : 'skipped';
check('only one at a time', second === null || second === 'skipped', String(second && (second as any).id));
await new Promise(r => setTimeout(r, 4000));   // the fake agent exits; the run ends as failed
check('the automatic run ends without merging anything', ['failed', 'done'].includes(getTask(a.id)!.status) && !getTask(a.id)!.merged_commit, getTask(a.id)!.status);
const next = await auto.tick();
check('then the next listed task starts', next?.id === b.id, next?.id);
await new Promise(r => setTimeout(r, 4000));

// "When the session resets": now if the session has room, otherwise right after it resets
const dr = (five: number, inMs: number, week = 40) => auto.decideReset(T, [win('seven_day', week, 3 * 24 * H), win('five_hour', five, inMs)]);
check('reset list: runs now when the session has room', dr(30, 2 * H).go);
const full = dr(95, H);
check('reset list: a used-up session waits for its reset', !full.go && full.opens_at === new Date(T + H).toISOString(), full.why);
check('reset list: runs once the reset time has passed, even before a new reading', dr(100, -60_000).go);
check('reset list: not when the week is used up', !dr(10, H, 98).go);
const unused = (stale = false, week = 40) => auto.decideReset(T, [win('seven_day', week, 3 * 24 * H), { ...win('five_hour', 0, 0), resets_at: null, stale }]);
check('reset list: runs in a session nothing has used yet, which has no reset time (another account)', unused().go, unused().why);
check('…but not on an old reading of one, or when the week is used up', !unused(true).go && !unused(false, 98).go);

// Unfinished tasks can go in either list; a stopped or failed one continues its own session
db.prepare("update tasks set session_id = 'fake-session' where id = ?").run(a.id);
rec('five_hour', 95, 2 * H);   // a used-up session: adding to the reset list must not start anything yet
let e2 = ''; try { auto.setAutoRun(plain.id, true, 'reset'); auto.setAutoRun(plain.id, false); } catch (e) { e2 = (e as Error).message; }
check('a queued task can go in the reset list (it waits while the session is used up)', e2 === '' && getTask(plain.id)!.status === 'queued', e2 || getTask(plain.id)!.status);
const noSession = agent.startTask('demo', 'a task that never got a session', true);
db.prepare("update tasks set status = 'failed' where id = ?").run(noSession.id);
let e3 = ''; try { auto.setAutoRun(noSession.id, true, 'reset'); } catch (e) { e3 = (e as Error).message; }
check("a failed task with no session can't (start it again instead)", /no session/.test(e3), e3);
const merged = agent.startTask('demo', 'a merged task', true); db.prepare("update tasks set status = 'merged' where id = ?").run(merged.id);
let e4 = ''; try { auto.setAutoRun(merged.id, true); } catch (e) { e4 = (e as Error).message; }
check("a finished (merged) task can't", /merged task/.test(e4), e4);
const later = agent.startTask('demo', 'a leftover-list task', true); auto.setAutoRun(later.id, true, 'leftover');
auto.setAutoRun(a.id, true, 'reset');
check('the failed task waits in the reset list', getTask(a.id)!.auto_run === 1 && getTask(a.id)!.auto_when === 'reset');
rec('seven_day', 40, 3 * 24 * H); rec('five_hour', 30, 2 * H);   // the week is far from resetting, the session has room
const cont = await auto.tick();
for (let i = 0; i < 40 && auto.autoStatus().running; i++) await new Promise(r => setTimeout(r, 500));   // the previous fake run ends first
check('the reset list goes first, and a failed task continues its session (not a new one)',
  cont?.id === a.id && auto.autoStatus().waiting.every(t => t.id !== a.id) && getTask(later.id)!.status === 'queued', cont?.id);
await new Promise(r => setTimeout(r, 4000));

// A task cut off by the session limit joins the reset list by itself
check('a limit message is recognised', auto.hitLimit("You've hit your limit · resets 3pm") && auto.hitLimit('Claude AI usage limit reached|1765000000') && auto.hitLimit('Rate limit exceeded'));
check('a network failure is not a limit', !auto.hitLimit('getaddrinfo ENOTFOUND api.anthropic.com') && !auto.hitLimit('the session ended without a result'));
auto.startAutorun();
for (let i = 0; i < 40 && auto.autoStatus().running; i++) await new Promise(r => setTimeout(r, 500));
rec('five_hour', 100, 2 * H);   // the session is used up: the task waits for the reset
db.prepare("update tasks set status = 'failed', auto_run = 0, session_id = 'fake-2', result = ? where id = ?").run("You've hit your limit · resets 3pm", b.id);
emit(b.id, 'task', getTask(b.id));
check('a task stopped by the session limit waits to continue when it resets', getTask(b.id)!.auto_run === 1 && getTask(b.id)!.auto_when === 'reset');
auto.setAutoSettings({ after_limit: false });
db.prepare("update tasks set auto_run = 0 where id = ?").run(b.id); emit(b.id, 'task', getTask(b.id));
check('…unless that switch is off', getTask(b.id)!.auto_run === 0);
auto.setAutoSettings({ after_limit: true });

// The guard: an unattended run never pushes or deploys; risky local commands still ask
const decision = async (unattended: boolean, command: string) =>
  ((await guardFor(unattended)({ tool_name: 'Bash', tool_input: { command } })) as any).hookSpecificOutput?.permissionDecision ?? 'none';
for (const c of ['git push origin main', 'vercel --prod', 'vercel', 'netlify deploy --prod', 'firebase deploy', 'npm publish', 'docker push me/app', 'ssh prod-server ls', 'gh pr create --fill', 'rsync -a dist/ me@host:/srv'])
  check(`unattended: "${c}" is refused`, (await decision(true, c)) === 'deny');
check('unattended: "rm -rf build" asks the phone', (await decision(true, 'rm -rf build')) === 'ask');
check('attended: "git push" asks the phone', (await decision(false, 'git push origin main')) === 'ask');
check('a commit message that mentions deploy is fine', (await decision(true, 'git commit -m "explain how to deploy"')) === 'none');
check('ordinary commands pass', (await decision(true, 'npm test')) === 'none');
check('"vercel dev" (local) passes', (await decision(true, 'vercel dev')) === 'none');

const passed = checks.filter(c => c.startsWith('PASS')).length;
console.log(`\n${passed}/${checks.length} passed`);
process.exit(passed === checks.length ? 0 : 1);
