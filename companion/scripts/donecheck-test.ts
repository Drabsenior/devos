// "Is it done already?" (donecheck.ts, ADR 0029): made-up projects in git, made-up notes, reminders, threads and
// activities in a throwaway database. No Claude calls: stand-ins give the verdicts, the git tools and everything after a
// verdict are real. With --claude: one real run over three items (DEVOS_CHECK_MODEL to pick the model, else haiku) and
// one real sorting call.
// Usage: npx tsx scripts/donecheck-test.ts <scratch dir> [--claude]
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

if (!process.argv[2] || process.argv[2].startsWith('--')) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]), withClaude = process.argv.includes('--claude');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects/shop`, { recursive: true });
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects`, DEVOS_QUIET: '24-0' });
if (withClaude) process.env.DEVOS_CHECK_MODEL ??= 'haiku';

const repo = `${scratch}/projects/shop`;
const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const commit = (file: string, text: string, message: string) => {
  mkdirSync(dirname(`${repo}/${file}`), { recursive: true }); writeFileSync(`${repo}/${file}`, text);
  git('add', '-f', file); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD');
};
git('init', '-q', '-b', 'main');
commit('README.md', 'shop\n', 'init');
const csv = commit('src/export.js', "export function ordersCsv(orders) {\n  return ['id,total', ...orders.map(o => `${o.id},${o.total}`)].join('\\n');\n}\n", 'Add CSV export of orders');
commit('.env', 'API_KEY=not-a-real-key\n', 'oops, the env file');

const { createIdea, updateIdea, getIdea, checkReminders, REMINDER, GENERAL } = await import('../src/ideas.ts');
const { applyReading, threadView } = await import('../src/threads.ts');
const { dueView, dueTick } = await import('../src/due.ts');
const dc = await import('../src/donecheck.ts');
const { records } = await import('../src/knowledge.ts');
const { db } = await import('../src/db.ts');
await import('../src/ingest.ts');   // makes the activities table

const checks: string[] = [];
const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA');
const row = (t: string, id: string) => db.prepare(`select * from ${t} where id = ?`).get(id) as any;
const due = (id: string) => dueView().items.find(i => i.id === id);
const checked = (id: string) => dueView().checked.find(i => i.id === id);
const standing = (key: string) => records().find(r => r.id === key)!;
const LATER = 31 * 60_000;
const finish = () => { const failed = checks.filter(c => c.startsWith('FAIL')).length; console.log(`\n${checks.length - failed}/${checks.length} passed`); process.exit(failed ? 1 : 0); };

const note = (text: string, over: Record<string, unknown> = {}) => createIdea({ project: 'shop', text, urgency: 'month', due_at: day(1), ...over });
const reminder = (text: string) => createIdea({ project: GENERAL, text, urgency: 'week', kind: REMINDER });

if (withClaude) {
  const a = note('Add a CSV export of the orders (id and total)');
  const b = note('Add a PDF invoice for each order');
  const c = reminder('Call the bank about the loan');
  const d = reminder('The orders export needs to be a CSV file');   // no project named: sorted by Claude
  db.prepare("update projects set description = ? where name = 'shop'").run('A web shop');
  const r = await dc.checkDone();
  const got = (id: string) => db.prepare("select verdict, why, commit_ref, about from done_checks where id = ?").get(id) as any;
  for (const x of [a, b, c, d]) console.log(`   ${x.title}: ${JSON.stringify(got(x.id) ?? null)} → ${row('ideas', x.id).status}`);
  check('what is on main is marked done, with why', row('ideas', a.id).status === 'deployed' && /commit [0-9a-f]{7,}/.test(row('ideas', a.id).done_why ?? ''), row('ideas', a.id).done_why);
  check('what is not there stays', row('ideas', b.id).status === 'idea');
  check('a phone call stays', row('ideas', c.id).status === 'idea');
  check('a reminder that names no project is sorted into one', got(d.id)?.about === 'shop', got(d.id)?.about);
  console.log(`   read ${r.read}, cost $${r.cost.toFixed(4)}`);
  finish();
}

// ---- Git: only the main branch ----
const main = (await dc.mainOf(repo))!;
check('the main branch is main', main.branch === 'main' && main.sha === git('rev-parse', 'main'));
git('checkout', '-q', '-b', 'feature');
const onFeature = commit('src/coupons.js', 'export const coupon = () => 10;\n', 'Coupons');
const code = dc.mainCode(main.repo, main.sha);
check('a branch still to be merged is not the main code', (await dc.mainOf(repo))!.sha === main.sha && (await code.search('coupon')) === 'No match on main.' && (await code.read('src/coupons.js')) === 'No such file on main.');
check('search, list, read and history see what is on main', (await code.search('ordersCsv')).startsWith('src/export.js:1:') && (await code.list('src')) === 'src/export.js'
  && (await code.read('src/export.js')).includes('id,total') && (await code.history('csv')).includes('Add CSV export') && (await code.commit(csv.slice(0, 10), 'src')).includes('+export function ordersCsv'));
const refused = async (f: () => Promise<string>) => { try { await f(); return false; } catch { return true; } };
check('committed secrets and other folders stay unread', await refused(() => code.read('.env')) && await refused(() => code.read('../../data/token')) && await refused(() => code.read('/etc/hosts'))
  && !(await code.search('API_KEY')).includes('not-a-real-key') && !(await code.list()).includes('.env') && !(await code.commit(main.sha, '.')).includes('not-a-real-key'));
check('a commit off main is not shown', (await code.commit(onFeature)) === 'No such commit on main.');
check('evidence must be on main', await code.confirms({ commit: csv }) && await code.confirms({ file: 'src/export.js:2' }) && !await code.confirms({}) && !await code.confirms({ commit: onFeature })
  && !await code.confirms({ commit: 'deadbeef' }) && !await code.confirms({ commit: csv, file: 'src/nope.js' }) && !await code.confirms({ commit: '--all' }));
git('checkout', '-q', 'main');
// A remote's main that is ahead (merged on the server, not pulled) is the main code.
git('update-ref', 'refs/remotes/origin/main', onFeature);
check("the remote's main is used when it is ahead", (await dc.mainOf(repo))!.sha === onFeature);
git('update-ref', '-d', 'refs/remotes/origin/main');

// ---- What is looked at ----
const done = note('Add a CSV export of the orders');
const notYet = note('Add a PDF invoice for each order');
const lying = note('Add dark mode to the shop');
const call = reminder('Call the accountant');
const named = reminder('In shop, the orders need a CSV export');
const unnamed = reminder('Orders should download as a spreadsheet');
const far = createIdea({ project: 'shop', text: 'Some day: a wish list', urgency: 'someday' });
const S = '55555555-eeee-4eee-8eee-000000000005';
const turns = (hAgo: number) => [{ at: new Date(Date.now() - hAgo * 3600_000).toISOString(), prompt: 'x', reply: '' }];
const read = (hAgo: number, t: any) => applyReading({ project: 'shop', cwd: repo, sessionId: S, turns: turns(hAgo), known: db.prepare('select * from threads').all() as any[],
  threads: [{ status: 'open', done: '', left: 'Write it', next: '', ask: '', kind: 'work', first_turn: 1, last_turn: 1, due: day(2), due_what: 'Ship the export', ...t }] });
const [thread] = read(30, { match: '', title: 'Orders export' });
const [undated] = read(30, { match: '', title: 'Tidy up', due: '' });
db.prepare("insert into sources (id, kind, name, project, config) values ('crm', 'cutcrm', 'CRM', 'shop', '{}')").run();
const activity = (id: string, title: string, assessment: object | null) => db.prepare(`insert into activities (id, source, external_id, project, title, description, deadline, status, assessment, created_at, updated_at)
  values (?, 'crm', ?, 'shop', ?, '', ?, ?, ?, ?, ?)`).run(id, id, title, day(0), assessment ? 'assessed' : 'new', assessment && JSON.stringify(assessment), new Date().toISOString(), new Date().toISOString());
activity('crm:export', 'Client wants a CSV export', { code_work: true });
activity('crm:phone', 'Ring the client', { code_work: false });
const keys = dc.candidates().map(c => c.id);
check('dated notes, reminders, dated threads and code activities are looked at', [done.id, notYet.id, call.id, named.id, thread, 'crm:export'].every(id => keys.includes(id)));
check('what is not due soon, has no date, or needs no code is not', ![far.id, undated, 'crm:phone'].some(id => keys.includes(id)));

// ---- The check ----
type Asked = { project: string; titles: string[] };
const asked: Asked[] = []; const sorted: string[][] = [];
const verdictFor = (title: string): { verdict: 'done' | 'not_done' | 'unknown' | 'no_code'; why: string; commit?: string; file?: string } =>
  /CSV|export|spreadsheet/i.test(title) ? { verdict: 'done', why: 'The CSV export is there.', commit: csv, file: 'src/export.js' }
  : /dark mode/i.test(title) ? { verdict: 'done', why: 'Dark mode is there.', commit: 'deadbeef' }
  : /Call/.test(title) ? { verdict: 'no_code', why: 'A phone call.' } : { verdict: 'not_done', why: 'Not on main.' };
let breaks = false, reads = 1;
dc.setStandIns(async o => {
  if (breaks) throw new Error('usage limit');
  asked.push({ project: o.project, titles: o.items.map(i => i.title) });
  return { verdicts: o.items.map(i => ({ key: i.key, ...verdictFor(i.title) })), read: reads, cost: 0 };
}, async (items) => { sorted.push(items.map(i => i.title)); return new Map(items.map(i => [i.key, /spreadsheet/.test(i.title) ? 'shop' : ''])); });

breaks = true;
const quiet = console.error; console.error = () => {};
await dc.checkDone();
console.error = quiet;
check('a check that fails marks nothing', row('ideas', done.id).status === 'idea' && !!due(done.id));
breaks = false;
const t0 = Date.now() + LATER;   // past the wait after a failure
const realNow = Date.now; Date.now = () => realNow() + LATER;
const first = await dc.checkDone({ nowMs: t0 });
check('one run per project, sorting once what names no project', asked.length === 1 && asked[0].project === 'shop' && sorted.length === 1 && sorted[0].length === 2 && !sorted[0].some(t => /In shop/.test(t)), JSON.stringify({ asked: asked.length, sorted }));
check('what is in the code is marked done, with why and the commit', row('ideas', done.id).status === 'deployed' && row('ideas', done.id).done_why === `The CSV export is there. (commit ${csv.slice(0, 8)})`, row('ideas', done.id).done_why);
check('…and leaves the due list, listed with why', !due(done.id) && checked(done.id)?.why.includes('CSV export') === true && (getIdea(done.id) as any).done_why.length > 0);
check('a reminder naming its project, or sorted into one, too', row('ideas', named.id).status === 'deployed' && row('ideas', unnamed.id).status === 'deployed' && !getIdea(done.id)!.due);
check('a thread and an activity too', row('threads', thread).status === 'done' && row('threads', thread).set_by === 'check' && (threadView(row('threads', thread)) as any).done_why.includes('commit')
  && row('activities', 'crm:export').status === 'done' && checked('crm:export')!.why.includes('Still open in the client system'));
check('what is not there, a call, and a verdict citing nothing real stay', [notYet.id, call.id, lying.id].every(id => row('ideas', id).status === 'idea'));
check('the records say DevOS found it', standing(`note:${done.id}`).state === 'done' && standing(`note:${done.id}`).says.includes('found it in the main code') && standing(`thread:${thread}`).says.includes('found it'));
check('they are told what was marked', first.marked.length === 5 && !!db.prepare("select 1 from notices where title like 'Marked done%'").get(), first.marked.join('; '));

// ---- Only when the code changes ----
const runs = () => asked.length;
let n = runs();
await dc.checkDone({ nowMs: t0 + LATER });
check('the same code is not read again', runs() === n);
git('checkout', '-q', 'feature'); commit('src/pdf.js', 'export const pdf = 1;\n', 'PDF invoices, on a branch'); git('checkout', '-q', 'main');
await dc.checkDone({ nowMs: t0 + 2 * LATER });
check('…nor after a commit on a branch', runs() === n);
commit('src/pdf.js', 'export const invoicePdf = order => order.id;\n', 'PDF invoices');
await dc.checkDone({ nowMs: t0 + 2 * LATER });
check('a commit on main has what was not done read again, but not the phone call', runs() === n + 1 && asked.at(-1)!.titles.some(t => /PDF/.test(t)) && !asked.at(-1)!.titles.some(t => /Call/.test(t)), asked.at(-1)?.titles.join('; '));
n = runs();
commit('src/more.js', '1\n', 'more');
await dc.checkDone({ nowMs: t0 + 2 * LATER + 60_000 });
check('not again within half an hour', runs() === n);
reads = 0;
const unread = note('Add a CSV export of the customers');
await dc.checkDone({ only: [`note:${unread.id}`], nowMs: t0 + 3 * LATER });
check('"done" from a run that read nothing does not count', row('ideas', unread.id).status === 'idea');
reads = 1;

// ---- "Not done" ----
dc.notDone('note', done.id); dc.notDone('thread', thread); dc.notDone('activity', 'crm:export');
check('"Not done" opens it again, as it was', row('ideas', done.id).status === 'idea' && !row('ideas', done.id).done_why && !!row('ideas', done.id).remind_at && !!due(done.id) && !checked(done.id)
  && row('threads', thread).status === 'open' && row('threads', thread).set_by === 'you' && row('activities', 'crm:export').status === 'assessed' && !!due('crm:export'));
commit('src/again.js', '1\n', 'again');
await dc.checkDone({ nowMs: t0 + 4 * LATER });
check('…and it is not marked again, however the code changes', [row('ideas', done.id).status, row('threads', thread).status, row('activities', 'crm:export').status].join() === 'idea,open,assessed');
updateIdea(done.id, { text: 'Add a CSV export of the orders, with the dates' });
await dc.checkDone({ nowMs: t0 + 5 * LATER });
check('…until its words change', row('ideas', done.id).status === 'deployed');
updateIdea(done.id, { status: 'idea' });
check('reopening it any other way drops the reason', !row('ideas', done.id).done_why && !checked(done.id));
let said = ''; try { dc.notDone('note', notYet.id); } catch (e) { said = (e as Error).message; }
check("\"not done\" is only for what DevOS marked", said.includes("didn't mark"));

// ---- A thread marked from the code, and the session reader ----
const [other] = read(30, { match: '', title: 'CSV export of refunds' });
await dc.checkDone({ only: [`thread:${other}`], nowMs: t0 + 6 * LATER });
read(100, { match: other, title: 'CSV export of refunds' });
check('an older part of a session read late leaves it done', row('threads', other).status === 'done' && row('threads', other).set_by === 'check');
read(-24, { match: other, title: 'CSV export of refunds', left: 'The dates are wrong' });
check('a later one opens it again', row('threads', other).status === 'open' && !row('threads', other).done_why);

// ---- A thread's merged build says it without Claude; notes and the Done list ----
const T = new Date().toISOString();
const merged = (id: string, prompt: string) => db.prepare(`insert into tasks (id, project, prompt, status, merged_commit, created_at, updated_at) values (?, 'shop', ?, 'merged', ?, ?, ?)`).run(id, prompt, csv, T, T);
const [cards] = read(30, { match: '', title: 'Gift cards', left: 'Add gift cards' });
merged('t1', 'Pick up this work. What\'s left: Add gift cards');
db.prepare("update threads set task_id = 't1' where id = ?").run(cards);
n = runs();
await dc.checkDone({ only: [`thread:${cards}`], nowMs: t0 + 7 * LATER });
check('a merged build marks its thread done, with no Claude run', runs() === n && row('threads', cards).status === 'done' && row('threads', cards).done_why.startsWith('Its build is merged into main.'), row('threads', cards).done_why);
const inList = note('Add a CSV export of the coupons'), brought = note('Add a CSV export of the returns'), reopened = note('Add a CSV export of the carts');
db.prepare("update ideas set status = 'built' where id in (?, ?)").run(inList.id, brought.id);
updateIdea(brought.id, { in_done: false });
merged('t2', reopened.text);
db.prepare("update ideas set task_id = 't2', status = 'idea' where id = ?").run(reopened.id);
const looked = dc.candidates().map(c => c.id);
check('built notes (in Done), ones brought back and ones reopened after their build merged are left alone',
  ![inList.id, brought.id, reopened.id].some(id => looked.includes(id)) && !due(inList.id) && !!due(brought.id) && !!due(reopened.id));
const shelved = note('Add a CSV export of the gifts');
await dc.checkDone({ only: [`note:${shelved.id}`], nowMs: t0 + 8 * LATER });
check('a note DevOS marks done goes to the Done list; a reminder stays on its own page', (getIdea(shelved.id) as any).in_done === true && (getIdea(named.id) as any).in_done === false);

// ---- Before a reminder or a due push goes out ----
// (the clock stays ahead: the wait after the failed check is over)
dc.startDoneCheck();
db.prepare("update ideas set remind_at = null").run();
db.prepare("delete from due_pushes").run();
const soon = note('Add a CSV export of the stock'), open = note('Add a map of the shops');
const at = Date.now() + 90 * 86_400_000;
db.prepare('update ideas set remind_at = ? where id in (?, ?)').run(new Date(Date.now()).toISOString(), soon.id, open.id);
const reminded = await checkReminders(at);
check('what is in the code is not reminded about; the rest is', !reminded.includes(soon.id) && reminded.includes(open.id) && row('ideas', soon.id).status === 'deployed', reminded.join());
const stock = note('Add a CSV export of the suppliers', { due_at: day(0) });
db.prepare("delete from notices").run();
const at10 = new Date(); at10.setHours(10, 0, 0, 0);
await dueTick(at10.getTime());
const pushes = (db.prepare("select body from notices where title like 'Due%'").all() as { body: string }[]).map(p => p.body).join(' ');
check('…nor announced as due', row('ideas', stock.id).status === 'deployed' && !pushes.includes('suppliers'), pushes);

// ---- The phone's way in ----
const { makeServer } = await import('../src/server.ts');
const server = makeServer('test-token'); await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const ask = async (path: string, method = 'GET') => { const r = await fetch(`${base}${path}`, { method, headers: { authorization: 'Bearer test-token' } }); return { status: r.status, body: await r.json() as any }; };
const list = await ask('/api/due');
check('the due list says what DevOS marked done, and why', list.body.checked.some((i: any) => i.id === stock.id && i.why.includes('CSV export')));
const back = await ask(`/api/due/note/${stock.id}/not-done`, 'POST');
check('…and its "not done" puts it back', back.status === 200 && back.body.items.some((i: any) => i.id === stock.id) && !back.body.checked.some((i: any) => i.id === stock.id));
server.close();

finish();
