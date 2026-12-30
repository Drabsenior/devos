// What isn't merged, and merging several builds with one card (ADR 0038), through the manager's chat: a throwaway project on
// a branch of its own, seven builds that merge, clash or are held up. No Claude calls: the manager tests' stand-in program.
// Usage: npx tsx scripts/merge-all-test.ts <scratch dir>   (about 15 s)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { standIn } from './manager-standin.ts';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]), home = `${homedir()}/devos-spike-sandbox/merge-all-test-${process.pid}`, repo = `${home}/shop`;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true }); mkdirSync(repo, { recursive: true });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
const put = (dir: string, files: Record<string, string>, msg?: string) => { for (const [f, t] of Object.entries(files)) writeFileSync(`${dir}/${f}`, t); if (msg) { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg); } };
git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.name', 'Test'); git(repo, 'config', 'user.email', 'test@localhost');
put(repo, { 'title.txt': 'Shop\n', 'price.txt': '10\n', 'notes.txt': 'notes\n' }, 'init'); git(repo, 'checkout', '-qb', 'redesign');
standIn(scratch);
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: home, DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects`, DEVOS_CLAUDE: `${scratch}/claude` });

const checks: string[] = []; const check = (n: string, ok: boolean, d: unknown = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && d ? `\n      ${String(d)}` : ''}`); console.log(checks.at(-1)); };
const until = async <T>(f: () => T | undefined | null | false, ms = 15_000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 40))) { const r = f(); if (r) return r as T; } };
const { db, getTask, pendingApprovals } = await import('../src/db.ts');
const { startIdeas } = await import('../src/ideas.ts');
const { chatView, managerSay, yesTo } = await import('../src/chat.ts');
const { startManager, tellWaiting } = await import('../src/manager.ts');
const { answer } = await import('../src/asks.ts');
const { startTask } = await import('../src/agent.ts');
const { startSessions } = await import('../src/session.ts');
await import('../src/plans.ts'); await import('../src/threads.ts');
startIdeas(); startSessions(); startManager();

const say = (text: string) => { const r = managerSay('shop', text); return { cid: r.chat.id, mid: r.messages.at(-1)!.id }; };
const reply = async (a: { cid: string; mid: string }) => (await until(() => { const m = chatView(a.cid).messages.find(x => x.id === a.mid)!; return m.status !== 'writing' && m; }))!.text;
const merge = (input: object) => say(`CALL merge_build ${JSON.stringify(input)}`);
const card = async (a: { cid: string; mid: string }) => { const c = await until(() => pendingApprovals().find(x => x.chat_id === a.cid), 8_000); return c && { id: c.id, action: c.action, ...JSON.parse(c.input) }; };
const tip = (b: string) => git(repo, 'rev-parse', b), report = async () => reply(say('CALL not_merged {}'));
/** A finished build whose branch has just these files, the last one left uncommitted. */
const build = async (name: string, files: Record<string, string>, status = 'done') => {
  const t = startTask('shop', name); await until(() => getTask(t.id)!.status === 'done'); const dir = getTask(t.id)!.worktree!;
  git(dir, 'reset', '-q', '--hard', getTask(t.id)!.base_commit!); git(dir, 'clean', '-fdq'); put(dir, files);
  if (status !== 'done') db.prepare('update tasks set status = ? where id = ?').run(status, t.id);
  return t.id;
};
const state = (id: string) => getTask(id)!.status;

try {
  const cart = await build('Add a cart', { 'cart.txt': 'cart\n' });
  const search = await build('Add search', { 'search.txt': 'search\n', 'price.txt': '12\n' });
  const sale = await build('Sale prices', { 'price.txt': '5\n' });          // clashes with search, once that is in
  const title = await build('New title', { 'title.txt': 'Best shop\n' });   // clashes with the branch
  const notes = await build('Tidy the notes', { 'notes.txt': 'tidy\n' });   // the developer is changing that file
  const half = await build('Half a map', { 'map.txt': 'map\n' }, 'interrupted');
  const none = await build('Only a question', {});
  put(repo, { 'title.txt': 'Shop, redesigned\n' }, 'Redesign the title'); put(repo, { 'notes.txt': 'notes I am writing\n' });
  git(repo, 'branch', 'experiment', 'main'); const at = { redesign: tip('redesign'), main: tip('main') };

  // ---- What isn't merged
  let r = await report(); const part = (head: string) => r.split('\n\n').find(p => p.startsWith(head)) ?? '';
  check('it counts the finished builds that wait', r.includes('FINISHED BUILDS NOT MERGED: 5'), r);
  check('…which can merge now, with where to', /Add a cart \(into redesign, 1 file/.test(part('Can be merged now')) && /Add search \(into redesign, 2 files/.test(part('Can be merged now')) && !/Sale/.test(part('Can be merged now')), r);
  check('…which clash, where, and with what', /Sale prices \(clashes with the ones merged before it, in price\.txt/.test(part('Clash')) && /New title \(clashes with redesign in title\.txt/.test(part('Clash')), r);
  check('…which wait for uncommitted work, and which stopped halfway', /Tidy the notes \(it changes files with uncommitted work in .*notes\.txt/.test(part('Held up')) && /Half a map/.test(part('Stopped')), r);
  check('…not one that changed nothing', !/Only a question/.test(r), r);
  check('the branch they work on is not in main, and what is uncommitted', /BRANCH redesign \(the one they work on\): 1 commit not in main; can be merged into main/.test(r) && /Uncommitted in their folder: notes\.txt \(1 file\)/.test(r) && !/experiment/.test(r), r);
  check('looking moves nothing', tip('redesign') === at.redesign && tip('main') === at.main && git(repo, 'status', '--porcelain') === 'M notes.txt', git(repo, 'status', '--porcelain'));

  // ---- Merge all: one card, then one tap
  let m = merge({ all: true }), c = (await card(m))!;
  check('merge all: one card, with what goes in and what stays out and why', c?.action === 'Merge' && c.title === '2 builds' && c.base === 'redesign' && c.files === 3 && /^1\. Add a cart\n2\. Add search\n\nNot in this:/.test(c.command) && /"New title": clashes/.test(c.command) && /"Half a map": it stopped/.test(c.command), c ? c.command : await reply(m));
  check('…nothing merged before the tap', tip('redesign') === at.redesign);
  answer(c.id, 'deny'); r = await reply(m);
  check('Not now: nothing merges', tip('redesign') === at.redesign && state(cart) === 'done' && r.includes('✗ Not now: 2 builds into redesign'), r);
  r = await reply(say('SNEAK merge_build {"all":true}')); check('…nor without a tap at all', /haven't tapped/.test(r) && state(cart) === 'done', r);
  m = merge({ all: true }); c = (await card(m))!; put(getTask(search)!.worktree!, { 'late.txt': 'late\n' }); answer(c.id, 'allow'); r = await reply(m);
  check('one tap merges them; one that changed after the card stays out, and it says so', state(cart) === 'merged' && state(search) === 'done' && existsSync(`${repo}/cart.txt`) && /Merged 1 of 2/.test(r) && /"Add search": it changed after the card/.test(r), r);
  m = merge({ all: true }); c = (await card(m))!; answer(c.id, 'allow'); r = await reply(m);
  check('…asked again, it goes in with what was added', state(search) === 'merged' && existsSync(`${repo}/late.txt`) && /Merged 1 of 1/.test(r), r);
  check("the developer's uncommitted work is untouched, and main didn't move", readFileSync(`${repo}/notes.txt`, 'utf8') === 'notes I am writing\n' && tip('main') === at.main);
  r = await reply(merge({ all: true })); check('only clashes left: no card, and why for each', /none of them can merge as it is/.test(r) && /"Sale prices": clashes with redesign in price\.txt/.test(r) && !pendingApprovals().length && state(sale) === 'done', r);
  r = await reply(merge({ record: `build:${notes}` })); check('one by itself that touches uncommitted work: said before a card, not after the tap', /uncommitted work/.test(r) && !pendingApprovals().length, r);
  r = await reply(merge({})); check('nothing named: it asks what', /say what to merge/.test(r), r);

  // ---- The ones they name
  m = merge({ records: [`build:${half}`, `build:${title}`] }); c = (await card(m))!;
  check('two they name: one that stopped halfway counts too, with a warning', c?.title === '1 build' && /1\. Half a map/.test(c.command) && /stopped before finishing/.test(c.warning) && /"New title"/.test(c.command), c ? JSON.stringify(c) : await reply(m));
  answer(c.id, 'allow'); await reply(m); check('…and goes in on the tap', state(half) === 'merged' && existsSync(`${repo}/map.txt`));

  // ---- Their own branch into main
  r = await report(); check('what was merged is built but not in main yet', /Builds merged into it, so built but not in main yet, 3:\n  - Add a cart/.test(r) || /not in main yet, 3:/.test(r) && /- Add a cart/.test(r) && /- Half a map/.test(r), r);
  m = merge({ branch: 'redesign' }); c = (await card(m))!;
  check('their branch into main: a card with its commits, and what is uncommitted stays out', c?.base === 'main' && /^redesign, \d+ commits$/.test(c.title) && /1 file with uncommitted work isn't part/.test(c.warning) && tip('main') === at.main, c ? JSON.stringify(c) : await reply(m));
  answer(c.id, 'allow'); r = await reply(m);
  check('…one tap brings main up to it; the branch and the folder stay as they are', tip('main') === tip('redesign') && git(repo, 'rev-parse', '--abbrev-ref', 'HEAD') === 'redesign' && readFileSync(`${repo}/notes.txt`, 'utf8') === 'notes I am writing\n' && /Merged redesign into main/.test(r), r);
  r = await reply(merge({ branch: 'redesign' })); check('…once', /is in main already/.test(r), r);
  git(repo, 'branch', '-f', 'experiment', at.main); const wt = `${home}/exp`; git(repo, 'worktree', 'add', '-q', wt, 'experiment'); put(wt, { 'extra.txt': 'x\n' }, 'An experiment');
  m = merge({ branch: 'experiment' }); c = (await card(m))!; put(wt, { 'extra.txt': 'y\n' }, 'More of it'); answer(c.id, 'allow'); r = await reply(m);
  check('a branch that moved after the card: not merged on that tap', /changed after the card/.test(r) && tip('main') === tip('redesign'), r);
  m = merge({ branch: 'experiment' }); c = (await card(m))!; answer(c.id, 'allow'); await reply(m);
  check('…a branch beside main gets a merge commit', git(repo, 'show', 'main:extra.txt') === 'y' && git(repo, 'show', 'main:cart.txt') === 'cart' && git(repo, 'rev-list', '--parents', '-n1', 'main').split(' ').length === 3);

  // ---- Made from main while the work happens on another branch
  const old = await build('Old price page', { 'page.txt': 'page\n', 'title.txt': 'Old shop\n' }); db.prepare("update tasks set base_branch = 'old' where id = ?").run(old); git(repo, 'branch', 'old', at.main);
  git(getTask(old)!.worktree!, 'reset', '-q', '--hard', at.main); put(getTask(old)!.worktree!, { 'page.txt': 'page\n', 'title.txt': 'Old shop\n' });
  r = await report(); check('one that can merge, but clashes with the branch they work on: it says so', /Old price page \(into old, 2 files, but it clashes with redesign, the branch they work on/.test(r), r);
  m = merge({ records: [`build:${old}`] }); c = (await card(m))!; answer(c.id, 'deny'); await reply(m);
  check('…and so does the card', /^It clashes with redesign, the branch you work on/.test(c.warning ?? ''), JSON.stringify(c));

  // ---- Words and buttons
  check('"merge them all" at the card is the tap, "merge them but not the title" is not', yesTo('Merge', 'yes merge them all') && yesTo('Merge', 'merge all of them') && yesTo('Merge', 'merge them') && !yesTo('Merge', 'merge them but not the title') && !yesTo('Build', 'merge them all'));
  tellWaiting([{ project: 'shop', builds: [{ title: 'A', clash: false }, { title: 'B', clash: false }, { title: 'C', clash: true }] }]);
  check('the reminder in the chat offers merging all', JSON.parse(chatView(m.cid).messages.at(-1)!.options ?? '[]')[0]?.label === 'Merge all that can');
  void none;
} finally { rmSync(home, { recursive: true, force: true }); }
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
