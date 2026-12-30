// The ideas board (milestone 6) on its own data folder: reminder pacing and quiet hours, filing a thought as an idea
// with its urgency, a repeat added to the existing idea, status changes, ideas-only projects, and an idea's merged
// task marking it built. Then the sorter on eight thoughts (eight tiny Haiku calls; ROUTER=0 skips them).
// Usage: npx tsx scripts/ideas-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';

const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`;
// Its own project-a: a small git repository in the sandbox, removed at the end.
const home = `${homedir()}/devos-spike-sandbox/ideas-test-${process.pid}`, repo = `${home}/project-a`; process.on('exit', () => rmSync(home, { recursive: true, force: true }));
process.env.DEVOS_PROJECTS = home; mkdirSync(repo, { recursive: true });
writeFileSync(`${repo}/math.js`, 'export const add = (a, b) => a + b;\nexport const multiply = (a, b) => a * b;\n');
for (const a of [['init', '-q', '-b', 'main'], ['add', 'math.js'], ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'Math helpers']]) execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' });
const { db, now } = await import('../src/db.ts');
const { emit } = await import('../src/events.ts');
const ideas = await import('../src/ideas.ts');
const inbox = await import('../src/inbox.ts');
await import('../src/threads.ts');   // its table, which the sorter reads, as in the running companion
ideas.startIdeas();

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const local = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const hm = (ms: number) => { const t = new Date(ms); return `${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };
const H = 3_600_000, D = 24 * H;

// Reminder pacing and quiet hours (22:00-08:00 by default).
check('"today" comes back 2 h later in the day', hm(ideas.nextReminder('today', local(2026, 12, 14, 10), true)) === '14 12:00');
check('a reminder due at night moves to 8:30 next morning', hm(ideas.nextReminder('today', local(2026, 12, 14, 21), true)) === '15 08:30');
check('one due in the early morning waits until 8:30', hm(ideas.outOfQuiet(local(2026, 12, 15, 3))) === '15 08:30');
check('"someday" comes back in two weeks, then monthly',
  ideas.nextReminder('someday', local(2026, 12, 14, 10), true) - local(2026, 12, 14, 10) === 14 * D &&
  ideas.nextReminder('someday', local(2026, 12, 14, 10), false) - local(2026, 12, 14, 10) === 30 * D);

// Ideas-only projects and ideas.
const gym = ideas.addIdeaProject('Gym App', 'Workout tracking app for Android');
const pay = ideas.addIdeaProject('pay-server', 'Backend for driver wallets, top-ups and payments');
check('ideas-only projects are added with clean names', gym === 'gym-app' && ideas.allProjects().includes('pay-server') && !ideas.hasCode('gym-app'));
const a = ideas.createIdea({ project: gym, text: 'Add a rest timer between sets', urgency: 'week' });
check('an idea is filed with its urgency and a reminder in about a day', a.urgency === 'week' && !!a.remind_at && Math.abs(Date.parse(a.remind_at) - Date.now() - D) < 11 * H);
let bad = ''; try { ideas.createIdea({ project: gym, text: 'x', urgency: 'soon' }); } catch (e) { bad = (e as Error).message; }
check('an unknown urgency is refused', /urgency/.test(bad));
const b = ideas.createIdea({ project: 'Reading Tracker', text: 'An app that tracks my reading list', urgency: 'someday' });
check('an idea for an unlisted project adds that project, ideas only', b.project === 'reading-tracker' && ideas.ideaProjects().includes('reading-tracker'));

// Reminders: one push for everything due, most urgent first; due until touched.
const c = ideas.createIdea({ project: pay, text: 'Rate limit the whole API', urgency: 'today' });
db.prepare('update ideas set remind_at = ?').run(new Date(Date.now() - 60_000).toISOString());   // all due now
const due = await ideas.checkReminders();
check('everything due comes back at once, most urgent first', due.length === 3 && due[0] === c.id, due.join(','));
let ci = ideas.getIdea(c.id)!;
check('a reminded idea is marked due and gets its next reminder', ci.due && ci.reminders === 1 && Date.parse(ci.remind_at!) > Date.now() + 20 * H);
ci = ideas.updateIdea(c.id, { status: 'building' });
check('touching it clears "due"', !ci.due && ci.status === 'building');
ci = ideas.updateIdea(c.id, { snooze_days: 3 });
check('snooze moves the next reminder about 3 days out', Math.abs(Date.parse(ci.remind_at!) - Date.now() - 3 * D) < 14 * H);
ci = ideas.updateIdea(c.id, { status: 'deployed' });
check('deployed: no more reminders', ci.remind_at === null);
ci = ideas.updateIdea(c.id, { status: 'idea' });
check('back to "not built": reminders start again', !!ci.remind_at);

// Filing from the inbox, and a repeat added to the existing idea.
const thought = (text: string, s: object) => {
  const id = Math.random().toString(16).slice(2, 10);
  db.prepare('insert into inbox (id, text, source, status, suggestion, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?)')
    .run(id, text, 'typed', 'new', JSON.stringify({ confidence: 0.9, reason: 'test', task_id: '', duplicate_of: '', ...s }), now(), now());
  return id;
};
const t1 = thought('the dashboard needs a refunds chart', { decision: 'idea', project: 'pay-admin', title: 'Refunds chart' });
const f1 = inbox.act(t1, { action: 'idea', project: 'pay-admin', urgency: 'month' });
const i1 = ideas.getIdea(f1.idea_id!)!;
check('a thought is filed as an idea with the router\'s title', f1.status === 'filed' && i1.title === 'Refunds chart' && i1.urgency === 'month' && f1.agreed === 1);
const t2 = thought('refunds chart should also split by driver', { decision: 'idea', project: 'pay-admin', duplicate_of: i1.id });
const f2 = inbox.act(t2, { action: 'idea', merge_into: i1.id, urgency: 'today' });
const i2 = ideas.getIdea(i1.id)!;
check('a repeat is added to the existing idea, keeping the more urgent', f2.idea_id === i1.id && /split by driver/.test(i2.text) && i2.urgency === 'today');
check('filed thoughts stay in the inbox for an hour', inbox.listInbox().some(x => x.id === t1));

// Building: ideas-only projects can't start a task; a code project can; its merged task marks the idea built.
let err = ''; try { ideas.ideaToTask(a.id, true); } catch (e) { err = (e as Error).message; }
check('an ideas-only project can\'t start a task', /notes only/.test(err));
const d = ideas.createIdea({ project: 'project-a', text: 'Add a cube function with a test', urgency: 'week' });
const { idea: built, task } = ideas.ideaToTask(d.id, true);
check('a code project\'s idea becomes a (queued) task and shows building', built.status === 'building' && task.status === 'queued' && built.task_id === task.id);
emit(task.id, 'task', { ...task, status: 'merged' });
check('when its task is merged, the idea is built (not deployed)', ideas.getIdea(d.id)!.status === 'built');

// The Done list: a built note leaves the notes lists once merged, stops reminding, and can be brought back.
const { dueItems } = await import('../src/due.ts');
const { updateTask } = await import('../src/db.ts');
const e = ideas.createIdea({ project: 'project-a', text: 'Add a square function', urgency: 'today', due_at: new Date().toISOString().slice(0, 10) });
const et = ideas.ideaToTask(e.id, true).task;
const past = () => db.prepare('update ideas set remind_at = ? where id = ?').run(new Date(Date.now() - 60_000).toISOString(), e.id);
const build = (status: 'running' | 'done' | 'interrupted') => emit(et.id, 'task', updateTask(et.id, { status, worktree: '/somewhere' }));
build('running');
check('while it builds it stays on the list', !ideas.getIdea(e.id)!.in_done);
build('done');
let ei = ideas.getIdea(e.id)!;
check('finished, not merged: in Done, still not merged', ei.in_done && ei.status === 'building' && ei.build === 'review' && ei.remind_at === null);
past();
check('not merged, in Done: never reminded about or listed as due', !(await ideas.checkReminders()).includes(e.id) && !dueItems().some(x => x.id === e.id));
ei = ideas.updateIdea(e.id, { in_done: false });
check('it can be brought back before it is merged', !ei.in_done && ei.build === 'review' && Date.parse(ei.remind_at!) > Date.now() && dueItems().some(x => x.id === e.id));
ei = ideas.updateIdea(e.id, { in_done: true });
check('and put in Done again', ei.in_done);
ideas.updateIdea(e.id, { in_done: false });
build('running');
ei = ideas.getIdea(e.id)!;
check('its build running again: on the list, reminding', !ei.in_done && !ei.back_at && Date.parse(ei.remind_at!) > Date.now());
build('interrupted');
check('a stopped build stays on the list', !ideas.getIdea(e.id)!.in_done);
build('done');
check('finished again: back in Done', ideas.getIdea(e.id)!.in_done);
emit(et.id, 'task', { ...et, status: 'merged' });
ei = ideas.getIdea(e.id)!;
check('merged: in Done, with no next reminder', ei.in_done && ei.status === 'built' && ei.remind_at === null && !ei.due);
past();   // as a note built before there was a Done list
check('a note in Done is never reminded about', !(await ideas.checkReminders()).includes(e.id) && !ideas.getIdea(e.id)!.due);
check('nor listed as due', !dueItems().some(x => x.id === e.id));
ei = ideas.updateIdea(e.id, { in_done: false });
check('brought back: on the list, still built, reminding again later',
  !ei.in_done && ei.status === 'built' && !!ei.back_at && Date.parse(ei.remind_at!) > Date.now() && dueItems().some(x => x.id === e.id));
ei = ideas.updateIdea(e.id, { title: 'Square' });
check('editing it keeps it on the list', !ei.in_done);
ei = ideas.updateIdea(e.id, { status: 'built' });
check('tapping the mark it already has keeps it on the list', !ei.in_done);
ei = ideas.updateIdea(e.id, { in_done: true });
check('it can be put in Done again', ei.in_done && ei.remind_at === null);
ideas.updateIdea(e.id, { in_done: false });
ei = ideas.updateIdea(e.id, { status: 'deployed' });
check('marked deployed after being brought back: in Done again', ei.in_done && !ei.back_at);
ei = ideas.updateIdea(e.id, { in_done: false });
check('a deployed one brought back keeps its mark and doesn\'t remind', !ei.in_done && ei.status === 'deployed' && ei.remind_at === null);
ideas.updateIdea(e.id, { in_done: true });
ei = ideas.appendToIdea(e.id, 'it still needs negative numbers', 'week');
check('new words filed onto a note in Done bring it back', !ei.in_done && /negative numbers/.test(ei.text));
bad = ''; try { ideas.updateIdea(a.id, { in_done: true }); } catch (x) { bad = (x as Error).message; }
check('a note that isn\'t built can\'t be put in Done', /only a built note/.test(bad));
const g = ideas.createIdea({ project: 'project-a', text: 'Add a modulo function', urgency: 'week' });
const gt = ideas.ideaToTask(g.id, true).task;
emit(gt.id, 'task', { ...gt, status: 'discarded' });
check('a discarded build leaves the note on the list', !ideas.getIdea(g.id)!.in_done && ideas.getIdea(g.id)!.status === 'idea');

// The router, on six thoughts (Haiku).
if (process.env.ROUTER !== '0') {
  const rate = ideas.createIdea({ project: pay, text: 'Add rate limiting to the API', urgency: 'week' });
  // Each case: what the sorter should decide, and (for notes) the note it files by itself, with guesses marked.
  type Row = { s: any; n: any };
  const cases: [string, (r: Row) => boolean, string][] = [
    ['for the gym app, a streak counter for workouts would be cool', ({ s, n }) => s.decision === 'idea' && n?.project === 'gym-app' && ['month', 'someday'].includes(n.urgency), 'note in gym-app, month or someday'],
    ['we really need rate limiting on the payment server API', ({ s, n }) => n?.project === 'pay-server' && [rate.id, c.id].includes(n.similar_to) && n.id !== rate.id, 'note in pay-server, linked to the open one'],
    ['the payment server should also limit login attempts per phone number', ({ n }) => n?.project === 'pay-server', 'note in pay-server (related, may stay separate)'],
    ['in project-a add a cube function now and run the tests', ({ s, n }) => s.decision === 'new_task' && s.project === 'project-a' && !n, 'waits for a tap: new task in project-a'],
    ['remember to call the bank tomorrow morning', ({ n }) => n?.project === 'general' && ['today', 'week'].includes(n.urgency), 'note in general, today or this week'],
    ['maybe someday build a little app that tracks the books I read', ({ n }) => n?.project === 'reading-tracker' && n.urgency === 'someday', 'note in reading-tracker, someday'],
    ['idea: a browser extension that blocks social media during work hours', ({ n }) => !!n && n.project !== 'general' && !['gym-app', 'pay-server', 'reading-tracker'].includes(n.project), 'note in a new project'],
    ['the login page is broken for everyone, fix asap', ({ n, s }) => (s.decision === 'new_task' || n?.urgency === 'today'), 'today (or a task to start)'],
  ];
  let cost = 0;
  for (const [text, ok, want] of cases) {
    const id = inbox.addThought(text).id;
    for (let i = 0; i < 120 && (db.prepare('select status from inbox where id = ?').get(id) as any).status === 'routing'; i++) await new Promise(r => setTimeout(r, 500));
    const row = db.prepare('select * from inbox where id = ?').get(id) as any; const s = row.suggestion ? JSON.parse(row.suggestion) : {};
    const n = row.idea_id ? ideas.getIdea(row.idea_id) : null;
    cost += row.cost_usd ?? 0;
    const guessedOk = !n || (n.urgency_by === 'ai' && n.project_by === 'ai' && row.status === 'filed');
    check(`sorter: "${text.slice(0, 45)}…" → ${want}`, ok({ s, n }) && guessedOk,
      n ? `${n.project} · ${n.urgency} · ${row.status}${n.similar_to ? ` · like ${n.similar_to}` : ''}` : `${s.decision} ${s.project} · ${row.status}`);
  }
  console.log(`router cost ≈ $${cost.toFixed(4)} (estimate at API prices)`);
}
const passed = checks.filter(x => x.startsWith('PASS')).length;
console.log(`${passed}/${checks.length} passed`);
process.exit(passed === checks.length ? 0 : 1);
