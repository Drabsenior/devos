// What a note whose build has ended needs from the developer (nextstep.ts): read from its report and from git, and sent
// to the phone when it changes. A throwaway database and git repository. No Claude at all.
// Usage: npx tsx scripts/next-step-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true });
const repo = `${scratch}/projects/shop-api`; mkdirSync(repo, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`; process.env.DEVOS_CLAUDE_PROJECTS = `${scratch}/claude-projects`;
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
git(repo, 'init', '-q', '-b', 'main'); writeFileSync(`${repo}/a.txt`, 'one\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'init');

const { db, now, getTask, updateTask } = await import('../src/db.ts');
const { emit, subscribe } = await import('../src/events.ts');
const ideas = await import('../src/ideas.ts');
const { readReport, lookAtMerges } = await import('../src/nextstep.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };

// ---- The report ----
const left = readReport(`The button works. All tests pass, but I haven't tried it on your real phone.

**What changed**
- The footer is new.

**Left for you**
1. Merge this branch.
2. Restart the server.

3. Try it on a phone.

**Choices I made for you**
- Kept the old colours.`);
check('what is left for them, and what was not tried; not what changed, nor a bare "merge this"',
  left.todo === "- All tests pass, but I haven't tried it on your real phone.\n- Restart the server.\n- Try it on a phone.", left.todo);
check('what it did is not said twice', left.did === 'The button works.' && left.ask === '', left.did);
check('"After you merge:" on a line of its own counts', readReport('Done.\n\n- **After you merge:** restart the server.').todo === '- Restart the server.');
check('the question it ended on', readReport('It is fixed.\n\nShould I deploy it to production?').ask === 'Should I deploy it to production?');
check('"Anything else?" is not a question that needs them', readReport('It is fixed.\n\nAnything else for this one?').ask === '');
check('nothing to do reads as nothing', readReport('Fixed the typo. Tests pass.').todo === '' && readReport('').did === '');

// ---- Builds in git ----
const build = (id: string, result: string, edit?: (dir: string) => void) => {
  const wt = `${scratch}/worktrees/${id}`, base = git(repo, 'rev-parse', 'HEAD').trim();
  git(repo, 'worktree', 'add', '-q', '-b', `devos/${id}`, wt);
  if (edit) { edit(wt); git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', id); }
  db.prepare(`insert into tasks (id, project, prompt, status, branch, worktree, base_branch, base_commit, result, created_at, updated_at) values (?, 'shop-api', 'x', 'done', ?, ?, 'main', ?, ?, ?, ?)`)
    .run(id, `devos/${id}`, wt, base, result, now(), now());
  const i = ideas.createIdea({ project: 'shop-api', text: `Note ${id}`, urgency: 'week' });
  db.prepare("update ideas set status = 'building', task_id = ?, reminded_at = ? where id = ?").run(id, new Date(Date.now() + 1000).toISOString(), i.id);
  return i.id;
};
const clean = build('aaaa1111', 'Added b.', d => writeFileSync(`${d}/b.txt`, 'b\n'));
const other = build('bbbb2222', 'Changed a.\n\nShould I also change c?', d => writeFileSync(`${d}/a.txt`, 'two\n'));
const none = build('cccc3333', 'I built nothing for this note.');
emit('bbbb2222', 'options', { options: [{ label: 'Yes', send: 'Yes, change c' }, { label: 'No', send: 'No' }] });
const next = (id: string) => ideas.getIdea(id)!.next;
// Finished and not merged: in Done, silent, but still saying what it needs.
check('finished, not merged: in Done, not due, its next step still there', ideas.getIdea(clean)!.in_done && !ideas.getIdea(clean)!.due && next(clean)?.stage === 'review');
// The rest is about notes on the list: brought back from Done.
for (const id of [clean, other, none]) ideas.updateIdea(id, { in_done: false });
db.prepare('update ideas set reminded_at = ?').run(new Date(Date.now() + 1000).toISOString());
check('before git is looked at, it still says it is there to review', next(clean)?.stage === 'review' && next(clean)?.merge === undefined);
const told: string[] = [];
await lookAtMerges(id => told.push(id));
check('one can be merged, and one has nothing to merge', next(clean)?.merge === 'ready' && next(clean)?.base === 'main' && next(none)?.merge === 'nothing');
check('its question comes with its answers', next(other)?.ask === 'Should I also change c?' && next(other)?.options.map(o => o.label).join() === 'Yes,No');
check('the phone is told about each, once', told.length === 3 && (await lookAtMerges(() => {})).length === 0);
writeFileSync(`${repo}/a.txt`, 'three\n'); git(repo, 'commit', '-q', '-am', 'at the Mac');
check('main moved on at the Mac: now it clashes, and says where', (await lookAtMerges(() => {})).join() === 'bbbb2222' && next(other)?.merge === 'conflict' && next(other)?.conflicts.join() === 'a.txt', JSON.stringify(next(other)));

// ---- Its life after ----
ideas.startIdeas();
const sent: any[] = []; subscribe(e => { if (e.kind === 'idea') sent.push(e.data); });
emit('bbbb2222', 'resumed', { message: 'No' });
emit('bbbb2222', 'task', updateTask('bbbb2222', { status: 'running' }));
let i = ideas.getIdea(other)!;
check('while it runs again it needs nothing: no next step, not due', i.next === null && !i.due && sent.at(-1)?.id === other && sent.at(-1)?.next === null);
emit('bbbb2222', 'task', updateTask('bbbb2222', { status: 'done', result: 'Left c alone.' }));
i = ideas.getIdea(other)!;
check('when it ends the note is sent again, in Done, without the old answers', i.in_done && !i.due && i.next?.stage === 'review' && i.next.options.length === 0 && sent.at(-1)?.next?.did === 'Left c alone.');
emit('aaaa1111', 'task', updateTask('aaaa1111', { status: 'merged' }));
check('merged: it moves to Done and asks for nothing', ideas.getIdea(clean)!.status === 'built' && ideas.getIdea(clean)!.in_done === true && !next(clean));
check('brought back from Done: is it live?', ideas.updateIdea(clean, { in_done: false }).next?.stage === 'merged' && !next(clean)?.ask);
check('marked live: nothing more', ideas.updateIdea(clean, { status: 'deployed' }).next === null);
emit('cccc3333', 'task', updateTask('cccc3333', { status: 'failed', result: 'the session ended without a result' }));
check('stopped: says so', next(none)?.stage === 'stopped' && getTask('cccc3333')?.status === 'failed');
check('a note without a build has none', ideas.createIdea({ project: 'shop-api', text: 'Later', urgency: 'week' }).next === null);

const failed = checks.filter(c => c.startsWith('FAIL')).length;
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
