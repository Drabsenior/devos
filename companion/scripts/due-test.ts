// Due and overdue (due.ts, and the reader's dates in threads.ts). Made-up threads, notes and activities in a throwaway
// database. Without --claude: no Claude at all. With --claude: two Haiku passes that look for dates in words.
// Usage: npx tsx scripts/due-test.ts <scratch dir> [--claude]
import { rmSync, mkdirSync } from 'node:fs';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const withClaude = process.argv.includes('--claude');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
process.env.DEVOS_CLAUDE_PROJECTS = `${scratch}/claude-projects`;

const { applyReading, briefContext, listThreads } = await import('../src/threads.ts');
const { createIdea, updateIdea, addToIdea, getIdea } = await import('../src/ideas.ts');
const { dueView, dueLines, answerDue, dueTick, fillDues, daysTo } = await import('../src/due.ts');
const { db } = await import('../src/db.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA');
const row = (t: string, id: string) => db.prepare(`select * from ${t} where id = ?`).get(id) as any;
const item = (id: string) => dueView().items.find(i => i.id === id);
const P = 'due-test-shop', S = '44444444-dddd-4ddd-8ddd-000000000004';
const turns = (hAgo: number) => [{ at: new Date(Date.now() - hAgo * 3600_000).toISOString(), prompt: 'x', reply: '' }];
const read = (hAgo: number, threads: any[]) => applyReading({ project: P, cwd: scratch, sessionId: S, turns: turns(hAgo), known: db.prepare('select * from threads').all() as any[], threads });
const base = { status: 'open', done: '', left: 'x', next: '', ask: '', kind: 'work', first_turn: 1, last_turn: 1 };

// ---- A date named in a session ----
const [app] = read(30, [{ ...base, match: '', title: 'Job application', due: day(3), due_what: 'Application closes' }]);
const [quiet] = read(30, [{ ...base, match: '', title: 'Refactor the cart', due: '', due_what: '' }]);
check('a date named in a session goes on the thread, not confirmed', item(app)?.due === day(3) && item(app)?.sure === false && item(app)?.days === 3);
check('…and no date is made up for the others', !item(quiet) && row('threads', quiet).due_seen !== null);
read(20, [{ ...base, match: app, title: 'Job application', due: '', due_what: '' }]);
check("a later part that doesn't mention it keeps the date", item(app)?.due === day(3));
answerDue('thread', app, 'yes');
check('"Right" confirms it', item(app)?.sure === true && (listThreads().threads.find(t => t.id === app) as any)?.due_sure === true);
answerDue('thread', app, 'date', day(5));
read(25, [{ ...base, match: app, title: 'Job application', due: day(3), due_what: 'x' }]);
check('their own date stands against an older reading', item(app)?.due === day(5) && item(app)?.by === 'you');
answerDue('thread', quiet, 'no');
read(25, [{ ...base, match: quiet, title: 'Refactor the cart', due: day(2), due_what: 'x' }]);
check('"No deadline" stands too', !item(quiet));
db.prepare('update threads set due_set_at = ? where id = ?').run(new Date(Date.now() - 2 * 3600_000).toISOString(), quiet);   // they said it 2 hours ago
read(1, [{ ...base, match: quiet, title: 'Refactor the cart', due: day(9), due_what: 'Demo' }]);
check('…until a later session names a new date', item(quiet)?.due === day(9));

// ---- Notes, and CRM activities ----
const n = createIdea({ project: P, text: 'Renew the domain', urgency: 'month' });
updateIdea(n.id, { due_at: day(-2) });
check('a note can have your own due date', item(n.id)?.due === day(-2) && item(n.id)?.days === -2 && item(n.id)?.sure === true);
db.prepare("update ideas set due_seen = ? where id = ?").run(new Date().toISOString(), n.id);
addToIdea(n.id, 'also the SSL certificate');
check('changing its words has it looked at again', row('ideas', n.id).due_seen === null);
db.exec(`create table if not exists activities (id text primary key, project text, title text, deadline text, status text)`);
db.prepare("insert into activities (id, project, title, deadline, status) values ('crm:1', ?, 'Call the client', ?, 'assessed'), ('crm:2', ?, 'Old task', ?, 'assessed'), ('crm:3', ?, 'Done task', ?, 'done')")
  .run(P, `${day(0)}T15:00:00`, P, `${day(-12)}T09:00:00`, P, `${day(-1)}T09:00:00`);
const v = dueView();
check('CRM deadlines are in the list; done ones are not', v.items.some(i => i.id === 'crm:1' && i.days === 0) && !v.items.some(i => i.id === 'crm:3'));
check('counts: late, today, this week', v.counts.late === 2 && v.counts.today === 1 && v.counts.week === 1, JSON.stringify(v.counts));
let refused = ''; try { answerDue('activity', 'crm:1', 'no'); } catch (e) { refused = (e as Error).message; }
check("a CRM deadline is changed in the CRM, not here", refused.includes('CRM'));
const lines = dueLines();
check('the brief gets late and soon, with the CRM\'s late ones as a count', lines.some(l => l.includes('2 days late') && l.includes('Renew the domain')) && lines.some(l => l.includes('CRM activities past their deadline: 1')) && !lines.some(l => l.includes('Old task')), lines.join(' | '));
check('…in its context', briefContext(new Date(Date.now() - 86_400_000).toISOString()).includes('Due and overdue'));
check('days are counted by calendar day', daysTo(day(1)) === 1 && daysTo(day(-1)) === -1);

// ---- Pushes ----
answerDue('note', n.id, 'date', day(1));
const at10 = new Date(); at10.setHours(10, 0, 0, 0);
const first = await dueTick(at10.getTime()), again = await dueTick(at10.getTime());
check('one push for what is due today and tomorrow, once', first >= 2 && again === 0, `${first}, then ${again}`);
const at23 = new Date(); at23.setHours(23, 0, 0, 0);
db.prepare('delete from due_pushes').run();
check('none at night', (await dueTick(at23.getTime())) === 0);

if (withClaude) {
  db.prepare('update threads set due_seen = null, due_at = null, due_by = null').run();
  const mm = read(5, [{ ...base, match: '', title: 'Grant application', left: 'Confirm the grant application is submitted before the Jan 10 close.', due: '', due_what: '' }])[0];
  const asap = read(5, [{ ...base, match: '', title: 'Payout bug', left: 'Fix it asap, users are waiting.', due: '', due_what: '' }])[0];
  db.prepare("update threads set due_seen = null, last_at = '2026-12-16T10:00:00Z' where id in (?, ?)").run(mm, asap);
  const fri = createIdea({ project: P, text: 'Send the invoice to the courier company by Friday', urgency: 'week' });
  db.prepare("update ideas set created_at = '2026-12-15T09:00:00Z', due_seen = null, due_at = null, due_by = null where id = ?").run(fri.id);
  db.prepare("update ideas set due_seen = ? where id != ?").run(new Date().toISOString(), fri.id);
  const r = await fillDues(1);
  console.log(`   looked ${r.looked}, found ${r.found}: ${dueView().items.filter(i => i.source !== 'activity').map(i => `${i.title}=${i.due} "${i.what}"`).join('; ')}`);
  check('a named date is found in words, worked out from when it was written', row('threads', mm).due_at === '2027-01-10' && row('ideas', fri.id).due_at === '2026-12-18');   // Tue 15 Dec → Fri 18 Dec
  check('"asap" is not a date', !row('threads', asap).due_at);
  check('found dates wait for their OK', item(mm)?.sure === false && (getIdea(fri.id) as any).due_sure === false);
}

const failed = checks.filter(c => c.startsWith('FAIL')).length;
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
