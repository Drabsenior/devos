// Done and cleanup (cleanup.ts) on throwaway repos, with fake tasks (no Claude calls, about 20 s).
// Usage: npx tsx scripts/cleanup-test.ts <scratch dir>
import { execFileSync, spawn } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';

const root = process.argv[2]; if (!root) throw new Error('scratch dir required');
rmSync(root, { recursive: true, force: true });
process.env.DEVOS_PROJECTS = `${root}/projects`; process.env.DEVOS_DATA = `${root}/data/`;
const repo = `${root}/projects/demo`; mkdirSync(repo, { recursive: true });
const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
sh(repo, 'init', '-q', '-b', 'main'); sh(repo, 'config', 'user.name', 'Test'); sh(repo, 'config', 'user.email', 'test@localhost');
writeFileSync(`${repo}/a.txt`, 'one\n'); writeFileSync(`${repo}/.gitignore`, 'node_modules\n'); sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'init');

const { db, now, getTask } = await import('../src/db.ts');
const { emit, subscribe } = await import('../src/events.ts');
const { startIdeas, createIdea, getIdea } = await import('../src/ideas.ts');
await import('../src/session.ts'); await import('../src/needs.ts');
const { reconcileMerged, changes } = await import('../src/review.ts');
const { done, undone, look, sweep, forgetOldEvents, cleanupStatus } = await import('../src/cleanup.ts');
const { ensureCopy } = await import('../src/agent.ts');
const { WORKTREES_DIR } = await import('../src/config.ts');
const { standOf } = await import('../src/knowledge.ts');
startIdeas();
let ended = 0; subscribe(e => { if (e.kind === 'task' && (e.data as any).status === 'done') ended++; });

const OLD = 9 * 86_400_000; let n = 0;
const has = (b: string) => { try { sh(repo, 'rev-parse', '-q', '--verify', `refs/heads/${b}`); return true; } catch { return false; } };
/** A task with its copy; `age`: how long nothing happened to it. */
function task(edit: (wt: string) => void, o: { status?: string; age?: number; commit?: boolean } = {}) {
  const id = (++n).toString(16).padStart(8, '0'), branch = `devos/${id}`, wt = `${WORKTREES_DIR}/demo-${id}`, at = new Date(Date.now() - (o.age ?? 0));
  mkdirSync(WORKTREES_DIR, { recursive: true });
  const base = sh(repo, 'rev-parse', 'HEAD');
  sh(repo, 'worktree', 'add', '-q', '-b', branch, wt, base);
  edit(wt);
  if (o.commit !== false && sh(wt, 'status', '--porcelain')) { sh(wt, 'add', '-A'); sh(wt, 'commit', '-q', '-m', `work ${id}`); }
  utimesSync(`${wt}/.git`, at, at);
  db.prepare('insert into tasks (id, project, prompt, status, branch, worktree, base_branch, base_commit, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)')
    .run(id, 'demo', `test task ${id}`, o.status ?? 'done', branch, wt, 'main', base, at.toISOString(), at.toISOString());
  return { id, branch, wt };
}
const note = (taskId: string | null, text = 'a note') => { const i = createIdea({ project: 'demo', text, urgency: 'today' }); if (taskId) db.prepare("update ideas set status = 'building', task_id = ? where id = ?").run(taskId, i.id); return i.id; };
const file = (name: string) => (wt: string) => writeFileSync(`${wt}/${name}`, `${name}\n`);
const results: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === '' ? '' : ` (${JSON.stringify(detail)})`}`);
const err = async (f: () => unknown) => { try { await f(); return ''; } catch (e) { return (e as Error).message; } };
const why = async (id: string) => (await look(id)).map(i => `${i.what}: ${i.why}`).join('; ');

// ---- Done ----
const plain = note(null); await done({ idea: plain });
check('a note without a build is done, with no more reminders', getIdea(plain)!.status === 'done' && !getIdea(plain)!.remind_at);
undone({ idea: plain });
check('undo puts it back, reminding again', getIdea(plain)!.status === 'idea' && !!getIdea(plain)!.remind_at);

const t1 = task(file('one.txt')), n1 = note(t1.id);
const asked = await done({ idea: n1 }) as any;
check('unmerged work: it asks, and nothing changed', asked.ask?.merge === 'fast-forward' && asked.ask.files === 1 && getIdea(n1)!.status === 'building' && !getTask(t1.id)!.done_at, asked);
db.prepare("insert into notices (title, body, data, sound, at) values ('DevOS', 'finished', ?, 'done', ?)").run(JSON.stringify({ task_id: t1.id }), now());
await done({ idea: n1 }, 'merge');
check('merge: in main, note done, copy and branch gone', existsSync(`${repo}/one.txt`) && getIdea(n1)!.status === 'done' && getTask(t1.id)!.status === 'merged' && !!getTask(t1.id)!.done_at && !existsSync(t1.wt) && !has(t1.branch));
check('its notification is gone', (db.prepare('select count(*) n from notices').get() as any).n === 0);
undone({ idea: n1 });
check('undo after a merge: the note is built, the task is back', getIdea(n1)!.status === 'built' && !getTask(t1.id)!.done_at, getIdea(n1)!.status);

const t2 = task(file('two.txt')), n2 = note(t2.id);
const before = ended; await done({ task: t2.id }, 'keep');
check('keep: from the build, its note is done too', getIdea(n2)!.status === 'done' && !!getTask(t2.id)!.done_at && getTask(t2.id)!.status === 'done');
check('marking done does not say a run finished (the phone would ring)', ended === before);
check('chats are told a build you marked done is done', standOf('build', t2.id) === 'Done', standOf('build', t2.id));
await sweep(t2.id);
check('keep: the copy goes, the branch keeps the work', !existsSync(t2.wt) && has(t2.branch) && changes(t2.id).files[0]?.path === 'two.txt');
ensureCopy(t2.id);
check('the copy comes back from its branch when needed', existsSync(`${t2.wt}/two.txt`));
emit(t2.id, 'task', { ...getTask(t2.id)!, status: 'running' });
check('a follow-up on the build opens its note again', getIdea(n2)!.status === 'building', getIdea(n2)!.status);

const t3 = task(file('three.txt'), { commit: false }), n3 = note(t3.id);
await done({ idea: n3 }, 'discard');
check('throw away: copy and branch gone, note done and still linked', !existsSync(t3.wt) && !has(t3.branch) && getIdea(n3)!.status === 'done' && getIdea(n3)!.task_id === t3.id && !existsSync(`${repo}/three.txt`));

const t4 = task(file('four.txt'), { status: 'running' });
check('a build that is working refuses', /still working/.test(await err(() => done({ task: t4.id }))));
const t5 = task(() => {}, { status: 'waiting_you' });
db.prepare("insert into task_needs (id, task_id, kind, title, steps, status, created_at) values ('aaaaaaaa', ?, 'do', 'plug it in', '', 'open', ?)").run(t5.id, now());
await done({ task: t5.id });
check('a build waiting for you: over, its request closed', getTask(t5.id)!.status === 'interrupted' && (db.prepare("select status from task_needs where id = 'aaaaaaaa'").get() as any).status === 'skipped');
db.prepare("insert into tasks (id, project, prompt, status, branch, created_at, updated_at) values ('0000abcd', 'demo', 'queued one', 'queued', 'devos/0000abcd', ?, ?)").run(now(), now());
await done({ task: '0000abcd' });
check('a queued build is taken out of the queue', getTask('0000abcd')!.status === 'discarded');

// ---- The sweep: what goes ----
const hand = task(file('hand.txt')); sh(repo, 'merge', '-q', '--no-edit', hand.branch); reconcileMerged();
const empty = task(() => {}, { age: OLD });
const quiet = task(wt => { file('quiet.txt')(wt); mkdirSync(`${wt}/node_modules`); writeFileSync(`${wt}/node_modules/big`, 'x'.repeat(3_000_000)); }, { age: OLD });
db.prepare("insert into tasks (id, project, prompt, status, folder, created_at, updated_at) values ('0000f01d', 'demo', 'in the folder', 'done', ?, ?, ?)").run(repo, new Date(Date.now() - OLD).toISOString(), new Date(Date.now() - OLD).toISOString());
// ---- and what stays ----
const recent = task(file('recent.txt'));
const dirty = task(file('dirty.txt'), { age: OLD, commit: false });
const open = task(file('open.txt'), { age: OLD, status: 'needs_you' });
const detached = task(wt => { sh(wt, 'checkout', '-q', '--detach'); }, { age: OLD }); file('lost.txt')(detached.wt); sh(detached.wt, 'add', '-A'); sh(detached.wt, 'commit', '-q', '-m', 'on no branch');
const inUse = task(file('used.txt'), { age: OLD }); const shell = spawn('sleep', ['60'], { cwd: inUse.wt, stdio: 'ignore' });
const auto = task(file('auto.txt'), { age: OLD, status: 'interrupted' }); db.prepare('update tasks set auto_run = 1 where id = ?').run(auto.id);
const adbHome = task(file('adb.txt'), { age: OLD }); copyFileSync(process.execPath, `${root}/adb`, constants.COPYFILE_FICLONE);
const adb = spawn(`${root}/adb`, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: adbHome.wt, stdio: 'ignore' });
const stray = `${WORKTREES_DIR}/not-a-task`; mkdirSync(stray);
await new Promise(r => setTimeout(r, 300));
const plan = JSON.stringify(await look()), r = await sweep();
const copyFirst = !existsSync(empty.wt) && !getTask(empty.id)!.done_at; await sweep();   // the next one finds nothing left of it
check('merged by hand: copy and branch gone', !existsSync(hand.wt) && !has(hand.branch), plan);
check('finished with nothing to merge, a week old: gone, then under Finished', copyFirst && !existsSync(empty.wt) && !has(empty.branch) && !!getTask(empty.id)!.done_at);
check("put away by the cleanup isn't the developer calling it done", getTask(empty.id)!.done_by === 'cleanup' && standOf('build', empty.id) !== 'Done', standOf('build', empty.id));
check('its changes page still opens', changes(empty.id).merge === 'nothing');
check('a week old with unmerged work: copy gone, branch kept, still to review', !existsSync(quiet.wt) && changes(quiet.id).files.some(f => f.path === 'quiet.txt') && !getTask(quiet.id)!.done_at);
check('an old session in your folder moves under Finished', !!getTask('0000f01d')!.done_at && existsSync(`${repo}/a.txt`));
check('says how much it freed', r.freed_bytes > 3_000_000 && r.removed >= 3, r);
for (const [name, t, re] of [['finished recently', recent, /recently/], ['uncommitted changes', dirty, /uncommitted/], ['still open', open, /still open/],
  ['commits on no branch', detached, /no branch/], ['a program running in it', inUse, /running in it/], ['waits for an automatic run', auto, /automatic/]] as const)
  check(`stays: ${name}`, existsSync(t.wt) && re.test(await why(t.id)), await why(t.id));
check('stays: a folder no task made', existsSync(stray) && (await look()).some(i => i.folder && realpathSync(i.folder) === realpathSync(stray) && i.what === 'keep'));
check('the adb server started from a copy does not keep it', !existsSync(adbHome.wt) && has(adbHome.branch), await why(adbHome.id));
shell.kill(); adb.kill();

ensureCopy(quiet.id);
check('a cleaned copy opened again is not swept at once', existsSync(`${quiet.wt}/quiet.txt`) && /recently/.test(await why(quiet.id)), await why(quiet.id));

const old = new Date(Date.now() - 20 * 86_400_000).toISOString(); db.prepare('delete from events').run();
for (const [task_id, kind] of [[null, 'usage'], [null, 'usage'], [null, 'prompts'], ['00000001', 'result'], [null, 'idea']] as const) db.prepare("insert into events (task_id, kind, data, at) values (?, ?, '{}', ?)").run(task_id, kind, old);
check('old state events go, except the newest of each kind and what tasks did', forgetOldEvents() === 1 && (db.prepare('select count(*) n from events').get() as any).n === 4);
const st = await cleanupStatus();
check('the phone sees what stays and why', st.copies.length >= 7 && st.copies.every(c => c.why) && st.last!.removed >= 3 && st.bytes > 0);

// ---- A build across two projects: a copy in each ----
const other = `${root}/projects/other`; mkdirSync(other);
sh(other, 'init', '-q', '-b', 'main'); sh(other, 'config', 'user.name', 'Test'); sh(other, 'config', 'user.email', 'test@localhost');
writeFileSync(`${other}/b.txt`, 'two\n'); sh(other, 'add', '-A'); sh(other, 'commit', '-q', '-m', 'init');
const hasThere = (b: string) => { try { sh(other, 'rev-parse', '-q', '--verify', `refs/heads/${b}`); return true; } catch { return false; } };
/** Its own project's copy unchanged unless `here`; the other project's with `there`, committed or not. */
function across(here: (wt: string) => void, there: (wt: string) => void, o: { commit?: boolean } = {}) {
  const t = task(here, { age: OLD }), wt = `${WORKTREES_DIR}/other-${t.id}`, base = sh(other, 'rev-parse', 'HEAD'), at = new Date(Date.now() - OLD);
  sh(other, 'worktree', 'add', '-q', '-b', t.branch, wt, base);
  there(wt);
  if (o.commit !== false && sh(wt, 'status', '--porcelain')) { sh(wt, 'add', '-A'); sh(wt, 'commit', '-q', '-m', `work ${t.id}`); }
  utimesSync(`${wt}/.git`, at, at);
  db.prepare('update tasks set also = ? where id = ?').run(JSON.stringify([{ project: 'other', worktree: wt, base_branch: 'main', base_commit: base }]), t.id);
  return { ...t, there: wt };
}
const held = across(file('mine.txt'), file('theirs.txt'), { commit: false });
await sweep(held.id);
check('two projects: uncommitted work in either keeps both copies, and says where', existsSync(held.wt) && existsSync(held.there) && /other: it has uncommitted/.test(await why(held.id)), await why(held.id));
const both = across(() => {}, file('far.txt'));
await sweep(both.id);
check('two projects: both copies go, a branch only where nothing was its own', !existsSync(both.wt) && !existsSync(both.there) && !has(both.branch) && hasThere(both.branch));
check('…no copy is listed as made by no task', !(await look()).some(i => i.task_id === null && i.folder!.endsWith(both.id)));
ensureCopy(both.id);
check('…and both come back when needed', existsSync(`${both.wt}/a.txt`) && existsSync(`${both.there}/far.txt`) && changes(both.id).files.some(f => f.path === 'other/far.txt'), changes(both.id).files.map(f => f.path));
await done({ task: both.id }, 'discard');
check('…thrown away: nothing of it is left in either', !existsSync(both.wt) && !existsSync(both.there) && !has(both.branch) && !hasThere(both.branch));

console.log(results.join('\n')); const ok = results.filter(x => x.startsWith('PASS')).length;
console.log(`${ok}/${results.length} passed`); process.exit(ok === results.length ? 0 : 1);
