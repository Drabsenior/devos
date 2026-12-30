// Checks review/merge/discard on a throwaway repo, with fake tasks (no Claude calls).
// Usage: npx tsx scripts/review-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';

const root = process.argv[2]; if (!root) throw new Error('scratch dir required');
rmSync(root, { recursive: true, force: true });
process.env.DEVOS_PROJECTS = `${root}/projects`; process.env.DEVOS_DATA = `${root}/data/`;
const repo = `${root}/projects/demo`; mkdirSync(repo, { recursive: true });
const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
sh(repo, 'init', '-q', '-b', 'main'); sh(repo, 'config', 'user.name', 'Test'); sh(repo, 'config', 'user.email', 'test@localhost');
writeFileSync(`${repo}/a.txt`, 'one\ntwo\nthree\n'); writeFileSync(`${repo}/b.txt`, 'bee\n'); sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'init');

const { db, now, getTask } = await import('../src/db.ts');
const { changes, merge, discard, commentsMessage, commentPoint, markCommented } = await import('../src/review.ts');
const { WORKTREES_DIR } = await import('../src/config.ts');
let n = 0;
function fakeTask(edit: (wt: string) => void, status = 'done') {
  const id = (++n).toString(16).padStart(8, '0'); const branch = `devos/${id}`; const wt = `${WORKTREES_DIR}/demo-${id}`;
  mkdirSync(WORKTREES_DIR, { recursive: true });
  const base = sh(repo, 'rev-parse', 'HEAD');
  sh(repo, 'worktree', 'add', '-q', '-b', branch, wt, base);
  db.prepare('insert into tasks (id, project, prompt, status, branch, worktree, base_branch, base_commit, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)')
    .run(id, 'demo', `test task ${id}`, status, branch, wt, 'main', base, now(), now());
  edit(wt); return id;
}
const results: string[] = [];
const check = (name: string, ok: boolean, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
const err = async (f: () => unknown) => { try { await f(); return ''; } catch (e) { return (e as Error).message; } };

// 1. Fast-forward; the agent left its file uncommitted.
const t1 = fakeTask(wt => writeFileSync(`${wt}/hello.md`, 'hello\n'));
const c1 = changes(t1);
check('1 uncommitted work is snapshotted and shown', c1.files.length === 1 && c1.files[0].path === 'hello.md' && c1.files[0].status === 'A', JSON.stringify(c1.files.map(f => [f.path, f.status, f.additions])));
check('1 merge kind is fast-forward', c1.merge === 'fast-forward', c1.merge);
await merge(t1);
check('1 merged into the checkout, worktree and branch removed', readFileSync(`${repo}/hello.md`, 'utf8') === 'hello\n' && !existsSync(`${WORKTREES_DIR}/demo-${t1}`) && !sh(repo, 'branch', '--list', `devos/${t1}`) && getTask(t1)!.status === 'merged');

// 2. Clean merge: the base moved on another file meanwhile.
const t2 = fakeTask(wt => { writeFileSync(`${wt}/a.txt`, 'one\ntwo\nthree\nfour\n'); });
writeFileSync(`${repo}/b.txt`, 'bee\nsea\n'); sh(repo, 'commit', '-q', '-am', 'user edits b');
const c2 = changes(t2);
check('2 merge kind is clean', c2.merge === 'clean', c2.merge);
check('2 diff shows only the task\'s change', c2.files.length === 1 && c2.files[0].path === 'a.txt' && c2.files[0].patch.includes('+four'));
await merge(t2);
check('2 merge commit has two parents and both changes', sh(repo, 'rev-list', '--parents', '-n1', 'HEAD').split(' ').length === 3 && readFileSync(`${repo}/a.txt`, 'utf8').includes('four') && readFileSync(`${repo}/b.txt`, 'utf8').includes('sea'));
check('2 checkout left clean', sh(repo, 'status', '--porcelain') === '');

// 3. Conflict.
const t3 = fakeTask(wt => writeFileSync(`${wt}/b.txt`, 'BEE from task\n'));
writeFileSync(`${repo}/b.txt`, 'bee from user\n'); sh(repo, 'commit', '-q', '-am', 'user edits b again');
const c3 = changes(t3);
check('3 conflict detected with the file named', c3.merge === 'conflict' && c3.conflicts.includes('b.txt'), JSON.stringify(c3.conflicts));
const head3 = sh(repo, 'rev-parse', 'HEAD'); const e3 = await err(() => merge(t3));
check('3 merge refused, nothing moved', /conflicts/.test(e3) && sh(repo, 'rev-parse', 'HEAD') === head3 && existsSync(`${WORKTREES_DIR}/demo-${t3}`), e3.slice(0, 80));

// 4. Uncommitted change in the user's checkout on a file the merge touches.
const t4 = fakeTask(wt => writeFileSync(`${wt}/hello.md`, 'hello\nagain\n'));
writeFileSync(`${repo}/hello.md`, 'hello\nmy unsaved edit\n');
const head4 = sh(repo, 'rev-parse', 'HEAD'); const e4 = await err(() => merge(t4));
check('4 merge refused, user edit kept', /uncommitted changes/.test(e4) && readFileSync(`${repo}/hello.md`, 'utf8').includes('my unsaved edit') && sh(repo, 'rev-parse', 'HEAD') === head4, e4.slice(0, 90));
execFileSync('git', ['-C', repo, 'checkout', '--', 'hello.md']);

// 5. Nothing changed: merge refused, discard cleans up.
const t5 = fakeTask(() => {});
check('5 nothing to merge', changes(t5).merge === 'nothing');
check('5 merge refused', /nothing to merge/.test(await err(() => merge(t5))));
await discard(t5);
check('5 discard removes worktree and branch', !existsSync(`${WORKTREES_DIR}/demo-${t5}`) && !sh(repo, 'branch', '--list', `devos/${t5}`) && getTask(t5)!.status === 'discarded');

// 6. Base branch not checked out anywhere: the ref moves directly.
sh(repo, 'checkout', '-q', '-b', 'elsewhere');
const t6 = fakeTask(wt => writeFileSync(`${wt}/six.txt`, '6\n'));
db.prepare("update tasks set base_branch = 'main' where id = ?").run(t6);
await merge(t6);
check('6 main moved without a checkout; current checkout untouched', sh(repo, 'show', 'main:six.txt') === '6' && !existsSync(`${repo}/six.txt`) && sh(repo, 'rev-parse', '--abbrev-ref', 'HEAD') === 'elsewhere');

// 7. A running task can't be merged or discarded.
const t7 = fakeTask(wt => writeFileSync(`${wt}/x.txt`, 'x\n'), 'running');
check('7 running task refused', /running/.test(await err(() => merge(t7))) && /running/.test(await err(() => discard(t7))));

// 8. Builds that stand on another's unmerged work (ADR 0025). In a batch this is tested end to end: batch-test.ts, ONLY=fit.
sh(repo, 'checkout', '-q', 'main');
const { startPoint, clashOf } = await import('../src/review.ts');
const t8 = fakeTask(wt => writeFileSync(`${wt}/eight.txt`, '8\n')), t9 = fakeTask(wt => writeFileSync(`${wt}/nine.txt`, '9\n'));
const from = startPoint('demo', [getTask(t8)!, getTask(t9)!])!;
check('8 one start with both in it', from.builds_on.length === 2 && sh(repo, 'ls-tree', '--name-only', from.commit).includes('eight.txt') && sh(repo, 'ls-tree', '--name-only', from.commit).includes('nine.txt'));
const t10 = fakeTask(wt => { sh(wt, 'reset', '-q', '--hard', from.commit); writeFileSync(`${wt}/eight.txt`, '8\nmore\n'); });
db.prepare('update tasks set base_commit = ?, builds_on = ? where id = ?').run(from.commit, JSON.stringify(from.builds_on), t10);
check('8 its diff is its own', changes(t10).files.map(f => f.path).join() === 'eight.txt' && changes(t10).files[0].additions === 1);
check('8 it waits for both', /builds on .* and .*merge that first/.test(await err(() => merge(t10))) && changes(t10).builds_on.length === 2);
await merge(t8);
check('8 and then for the other', changes(t10).builds_on.map(u => u.id).join() === t9 && /merge that first/.test(await err(() => merge(t10))));
sh(repo, 'merge', '-q', '-m', 'by hand', `devos/${t9}`);
check('8 one merged by hand counts too', changes(t10).builds_on.length === 0 && changes(t10).files.length === 1);
await merge(t10);
check('8 all of it is in main', sh(repo, 'show', 'main:eight.txt') === '8\nmore' && sh(repo, 'show', 'main:nine.txt') === '9');

// 9. Whether finished builds go together, and conflict marks a build left behind.
const p1 = fakeTask(wt => writeFileSync(`${wt}/p.txt`, 'left\n')), p2 = fakeTask(wt => writeFileSync(`${wt}/p.txt`, 'right\n')), p3 = fakeTask(wt => writeFileSync(`${wt}/q.txt`, 'q\n'));
const cl = clashOf(getTask(p2)!, [getTask(p1)!, getTask(p3)!]);
check('9 a clash names the build and the file', cl?.with.map(t => t.id).join() === p1 && cl.files.join() === 'p.txt' && !cl.base && clashOf(getTask(p3)!, [getTask(p1)!]) === null, JSON.stringify(cl?.files));
const p4 = fakeTask(wt => writeFileSync(`${wt}/r.txt`, '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n'));
check('9 conflict marks left behind are not merged', changes(p4).merge === 'conflict' && /conflicts/.test(await err(() => merge(p4))));

// 10. A build across two projects (ADR 0038) with what ADR 0025 added: one review and merge, never fitted in by itself.
const other = `${root}/projects/other`; mkdirSync(other, { recursive: true });
sh(other, 'init', '-q', '-b', 'main'); sh(other, 'config', 'user.name', 'Test'); sh(other, 'config', 'user.email', 'test@localhost');
writeFileSync(`${other}/o.txt`, 'o\n'); sh(other, 'add', '-A'); sh(other, 'commit', '-q', '-m', 'init');
const m1 = fakeTask(wt => writeFileSync(`${wt}/ten.txt`, 'from the build\n'));
const wt2 = `${WORKTREES_DIR}/other-${m1}`, base2 = sh(other, 'rev-parse', 'HEAD');
sh(other, 'worktree', 'add', '-q', '-b', `devos/${m1}`, wt2, base2); writeFileSync(`${wt2}/o.txt`, 'o\nmore\n');
db.prepare('update tasks set also = ?, session_id = ? where id = ?').run(JSON.stringify([{ project: 'other', worktree: wt2, base_branch: 'main', base_commit: base2 }]), 'x', m1);
const c10 = changes(m1);
check('10 both projects in one review', c10.projects?.join() === 'demo,other' && c10.files.map(f => f.path).join() === 'demo/ten.txt,other/o.txt' && c10.builds_on.length === 0, JSON.stringify(c10.files.map(f => f.path)));
markCommented(m1, commentPoint(m1));
check('10 comments can be sent, without a since-comments view', !changes(m1, 'comments').since_comments && changes(m1, 'comments').comments_sent === null && changes(m1, 'comments').files.length === 2);
writeFileSync(`${repo}/ten.txt`, 'from the developer\n'); sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'ten');
const { fitToBase } = await import('../src/agent.ts');
check('10 a conflict there is not fitted in by itself', changes(m1).conflicts.join() === 'demo/ten.txt' && /several projects/.test(await err(() => fitToBase(m1))));
check('10 and nothing of either is merged', /settle them on the Mac/.test(await err(() => merge(m1))) && sh(other, 'show', 'main:o.txt') === 'o');


// 11. Line comments: what changed since they were sent, apart from everything the build changed.
sh(repo, 'checkout', '-q', 'main');
const t11 = fakeTask(wt => { writeFileSync(`${wt}/first.txt`, 'first\n'); writeFileSync(`${wt}/second.txt`, 'alpha\nbeta\n'); });
const wt11 = `${WORKTREES_DIR}/demo-${t11}`;
check('11 nothing commented yet: no since view', changes(t11).comments_sent === null && changes(t11, 'comments').since_comments === false && changes(t11, 'auto').files.length === 2);
writeFileSync(`${wt11}/late.txt`, 'late\n');   // left uncommitted: part of what you commented on, so of the starting point
const mark = commentPoint(t11);
markCommented(t11, mark);
check('11 the starting point has the uncommitted work', sh(repo, 'show', `${mark}:late.txt`) === 'late' && mark === sh(repo, 'rev-parse', `devos/${t11}`));
const same = changes(t11, 'auto');
check('11 nothing changed since: auto shows everything', !same.since_comments && same.files.length === 3 && !!same.comments_sent);
check('11 asked for since with nothing changed: empty', changes(t11, 'comments').since_comments && changes(t11, 'comments').files.length === 0);
writeFileSync(`${wt11}/second.txt`, 'alpha\nBETA fixed\n');   // the follow-up's fix
const since = changes(t11, 'auto');
check('11 since view: only the fix', since.since_comments && since.files.length === 1 && since.files[0].path === 'second.txt' && since.files[0].patch.includes('-beta') && since.files[0].patch.includes('+BETA fixed'), JSON.stringify(since.files.map(f => f.path)));
const all = changes(t11);
check('11 all view unchanged, merge still takes everything', !all.since_comments && all.files.length === 3 && all.merge === since.merge && all.commits === since.commits);
db.prepare("update tasks set commented_commit = ? where id = ?").run('0'.repeat(40), t11);
check('11 a starting point git no longer has is ignored', changes(t11, 'comments').comments_sent === null && changes(t11, 'comments').files.length === 3);
const t11b = fakeTask(() => {}, 'running');
check('11 a working build takes no comments', /still working/.test(await err(() => commentPoint(t11b))));
await merge(t11);
check('11 a merged build takes no comments', /merged/.test(await err(() => commentPoint(t11))));

// 12. The follow-up written from the comments.
const { message, comments } = commentsMessage([
  { path: 'a.txt', line: 2, side: 'new', code: '  two', text: 'call it deux' },
  { path: 'b.txt', line: 7, side: 'old', code: 'bee', text: 'why was this removed?\nput it back' },
  { path: 'a.txt', line: 3, side: 'new', code: 'x', text: '   ' },
]);
check('12 empty comments dropped', comments.length === 2);
check('12 each names its file, line and code', message.includes('2 comments on lines') && message.includes('1. a.txt, line 2:\n   > two\n   call it deux')
  && message.includes('2. b.txt, a line you removed (it was line 7):\n   > bee\n   why was this removed?\n   put it back'), message);
check('12 nothing to send is refused', /no comments/.test(await err(() => commentsMessage([]))) && /no comments/.test(await err(() => commentsMessage('x'))));

console.log(results.join('\n'));
console.log(`${results.filter(r => r.startsWith('PASS')).length}/${results.length} passed`);
