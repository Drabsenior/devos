// The end-of-day summary (daysummary.ts, ADR 0043): what a day held and where each thing goes, what the model may and may
// not say, when it is written, and corrections. A throwaway database; nothing of the developer's.
// Without --claude: no Claude at all. With --claude: one Haiku reading, one Sonnet summary and one reply in its chat (the Claude chosen for chats).
// Usage: npx tsx scripts/daysummary-test.ts <scratch dir> [--claude]
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`; process.env.DEVOS_CLAUDE_PROJECTS = `${scratch}/claude-projects`;
delete process.env.DEVOS_SUMMARY_HOUR; delete process.env.DEVOS_QUIET;

const { db } = await import('../src/db.ts');
const { createIdea, updateIdea } = await import('../src/ideas.ts');
await import('../src/ingest.ts');
const { setThread } = await import('../src/threads.ts');
const { listNotices } = await import('../src/push.ts');
const { dayItems, toLines, toMarkdown, makeSummary, summaryIfDue, todaysSummary, listSummaries, isDayChat, fixSummary, markRecord, daySystem } = await import('../src/daysummary.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d.replace(/\s+/g, ' ').slice(0, 300)})` : ''}`); console.log(checks.at(-1)); };

// Today at a given hour, whatever time the test runs; `off` days away.
const clock = (h: number, m = 0, off = 0) => { const d = new Date(); d.setDate(d.getDate() + off); d.setHours(h, m, 0, 0); return d.getTime(); };
const T = (h: number, m = 0, off = 0) => new Date(clock(h, m, off)).toISOString();
const insert = (table: string, o: any) => db.prepare(`insert into ${table} (${Object.keys(o).join(', ')}) values (${Object.keys(o).map(() => '?').join(', ')})`).run(...Object.values(o) as any[]);
const ev = (kind: string, at: string, task_id: string | null = null, data: any = {}) => insert('events', { task_id, kind, data: JSON.stringify(data), at });
const P = 'shop';
const task = (id: string, status: string, at: string, events: string[], o: any = {}) => { insert('tasks', { id, project: P, prompt: `Build ${id}`, status, created_at: at, updated_at: at, ...o }); for (const k of events) ev(k, at, id); };
const thread = (id: string, status: string, last_at: string, o: any = {}) => insert('threads', { id, project: P, title: `Thread ${id}`, status, first_at: last_at, last_at, ask: '', ...o });
/** A note as it would be had its changes happened at those times. */
const note = (title: string, steps: [string, string][], o: any = {}) => {
  const id = (createIdea({ project: P, title, text: `${title}, in more words`, urgency: 'week', ...o }) as any).id as string;
  db.prepare("delete from events where kind = 'idea' and json_extract(data, '$.id') = ?").run(id);
  for (const [status, at] of steps) ev('idea', at, null, { id, status });
  db.prepare('update ideas set status = ?, created_at = ?, updated_at = ? where id = ?').run(steps.at(-1)![0], steps[0][1], steps.at(-1)![1], id);
  return id;
};
const Y = T(11, 0, -1), D = T(10);

// ---- What the day held ----
task('b-merged', 'merged', D, ['session', 'result', 'merged'], { worktree: '/gone/1' });
task('b-review', 'done', D, ['session', 'result', 'snapshot'], { worktree: '/gone/2', result: 'Search built, tests pass.' });
task('b-own', 'done', D, ['session', 'result'], { folder: '/gone/3', result: 'Header tidied, all done.' });
task('b-failed', 'failed', D, ['session'], { worktree: '/gone/4' });
task('b-old', 'done', Y, ['session', 'result', 'snapshot'], { worktree: '/gone/5' });
db.prepare("update tasks set updated_at = ? where id = 'b-old'").run(D);   // touched today (put in a list), not worked on
thread('t-done', 'done', D, { done_at: D, done_text: 'Refund sent.' });
thread('t-open', 'open', D, { done_text: 'Cache added.', left_text: 'Deploy it.', first_at: Y });
thread('t-asked', 'open', D, { left_text: 'Look into maps.' });
thread('t-late', 'later', D, { done_text: 'Half of the alarms.', left_text: 'The rest.' });
thread('t-yesterday', 'open', Y, { done_text: 'Old work.' });
thread('t-again', 'done', D, { done_at: Y, done_text: 'Finished before.' });
const written = note('Coupons', [['idea', D]]), shipped = note('Footer', [['idea', Y], ['built', Y], ['deployed', D]]);
const before = note('Banner', [['idea', Y], ['deployed', Y], ['deployed', D]]);
const untouched = note('Loyalty', [['idea', Y], ['idea', D]]);   // a new reminder time today: nothing they did
const ticked = note('Renew the domain', [['idea', Y], ['deployed', D]], { kind: 'reminder', project: 'general' });
task('b-note', 'done', D, ['session', 'result', 'snapshot'], { worktree: '/gone/6' });
const building = note('Wishlist', [['idea', Y], ['building', D]]); db.prepare("update ideas set task_id = 'b-note' where id = ?").run(building);
task('b-built', 'done', D, ['session', 'result'], { folder: '/gone/7' });
const built = note('Receipts', [['idea', Y], ['building', Y], ['built', D]]); db.prepare("update ideas set task_id = 'b-built' where id = ?").run(built);
const act = (id: string, o: any) => insert('activities', { id, source: 'crm', external_id: id, project: P, title: id, description: '', created_at: Y, updated_at: D, ...o });
act('crm:mine', { status: 'done', done_at: D, crm_open: 1 }); act('crm:theirs', { status: 'done', done_at: D, crm_open: 0 }); act('crm:new', { status: 'new', created_at: D });
insert('chats', { id: 'c-loose', project: P, title: 'Which bank API', created_at: D, updated_at: D }); insert('chat_messages', { id: 'm1', chat_id: 'c-loose', role: 'you', text: 'hi', at: D });
insert('chats', { id: 'c-brief', title: 'Morning brief · Mon 1 Jan', created_at: D, updated_at: D }); insert('chat_messages', { id: 'm2', chat_id: 'c-brief', role: 'you', text: 'done', at: D });

// The Done button, what DevOS closes itself after looking in the code, and builds moved to another project.
const { saveCheck } = await import('../src/checks.ts');
const pressed = note('Invoice page', [['idea', Y], ['done', D]]), tidied = note('Old banner', [['idea', D], ['done', D]]);
db.prepare("update events set at = ? where kind = 'idea' and json_extract(data, '$.id') = ? and json_extract(data, '$.status') = 'idea'").run(Y, tidied);
const doneBefore = note('Old footer', [['idea', Y], ['deployed', Y], ['done', D]]);
saveCheck(`note:${tidied}`, { closed_at: D, outcome: 'done' });
act('crm:found', { status: 'done', done_at: D, crm_open: 1 }); saveCheck('activity:crm:found', { closed_at: D, outcome: 'done' });
task('b-step', 'done', D, ['session', 'result', 'snapshot'], { worktree: '/gone/8' });
const stepped = note('Store upload', [['idea', Y], ['building', D]]); db.prepare("update ideas set task_id = 'b-step' where id = ?").run(stepped);
saveCheck(`note:${stepped}`, { outcome: 'step', step: 'Upload it to the store', checked_at: D });
const merged = note('Checkout overhaul', [['idea', D]]), part = note('Faster checkout', [['idea', Y]]);
db.prepare('update ideas set merged_into = ? where id = ?').run(merged, part);
task('b-moved', 'interrupted', D, ['session'], { worktree: '/gone/9', moved_to: 'other-shop' });

const items = dayItems(T(0), T(21)), where = (id: string) => items.find(i => i.id === id)?.section ?? '-';
const is = (want: Record<string, string>) => [Object.entries(want).every(([id, s]) => where(id) === s), Object.keys(want).map(id => `${id}: ${where(id)}`).join(', ')] as const;
check('finished: merged, a thread done, a note deployed, a reminder ticked, a note marked built', ...is({ 'build:b-merged': 'finished', 'thread:t-done': 'finished', [`note:${shipped}`]: 'finished', [`note:${ticked}`]: 'finished', [`note:${built}`]: 'finished', 'activity:crm:mine': 'finished' }));
check("started, not finished: a build not merged is never finished", ...is({ 'build:b-review': 'started', 'build:b-failed': 'started', 'build:b-own': 'started', 'thread:t-open': 'started', 'thread:t-late': 'started', [`note:${building}`]: 'started' }));
check('anything else: new notes, what only came up, what the client closed, conversations', ...is({ [`note:${written}`]: 'other', 'thread:t-asked': 'other', 'thread:t-again': 'other', 'activity:crm:theirs': 'other', 'chat:c-loose': 'other' }));
check("only that day's: nothing from yesterday, and nothing only listed, reminded or pulled in today", ...is({ 'build:b-old': '-', 'thread:t-yesterday': '-', [`note:${before}`]: '-', [`note:${untouched}`]: '-', 'activity:crm:new': '-', 'chat:c-brief': '-' }));
check('a note merged from others says so, and its parts are not listed', where(`note:${part}`) === '-' && /merged 1 of their notes/.test(items.find(i => i.id === `note:${merged}`)?.says ?? ''));
check("a note's build isn't listed twice", where('build:b-note') === '-' && new Set(items.map(i => i.id)).size === items.length);
check('work in their own checkout is marked unclear', items.filter(i => !i.sure).map(i => i.id).join() === 'build:b-own');
setThread('t-yesterday', 'done');
const nowIso = new Date(Date.now() + 1000).toISOString();
check('an older thread they mark done today counts today', dayItems(T(0), nowIso).find(i => i.id === 'thread:t-yesterday')?.section === 'finished');
db.prepare("update threads set status = 'open', set_by = 'reader', set_at = null, done_at = null where id = 't-yesterday'").run();

// ---- What the model may say ----
const l = toLines(items, { finished: [
  { ids: ['build:b-merged'], text: 'Merged thing works.' }, { ids: ['build:b-review'], text: 'Search is finished!' }, { ids: ['build:b-own'], text: 'Header tidied (not confirmed).' }, { ids: ['made:up'], text: 'Invented.' }],
  started: [{ ids: ['thread:t-open'], text: '- Cache: deploy it.' }], other: [{ ids: [`note:${written}`, 'thread:t-late'], text: 'Wrote a note.' }] });
const all = JSON.stringify(l);
check("it can't call an unmerged build finished, or invent work", !/Search is finished|Invented/.test(all) && l.started.some(x => x.includes('Build b-review')), l.started.join(' | '));
check('it may when only the last report can tell', l.finished.some(x => x === '**shop**: Header tidied (not confirmed).'));
check('nothing finished or started is lost when it leaves some out', ['Thread t-done', 'Footer', 'Renew the domain', 'Receipts', 'crm:mine'].every(t => l.finished.some(x => x.includes(t))) && ['b-failed', 'Thread t-late', 'Wishlist'].every(t => l.started.some(x => x.includes(t))));
check('what it left out of the rest is named', /And \d+ more: /.test(l.other.at(-1)!), l.other.at(-1));
check('an empty day section says so', /\*\*Finished\*\*\n\nNothing recorded\./.test(toMarkdown({ finished: [], started: ['**a**: b'], other: [] })));

// ---- When it is written ----
db.exec("delete from settings where key = 'day_summary_from'");
let calls = 0, fail = false;
const writer = async (its: any[]) => { calls++; if (fail) throw new Error('offline'); return { wrote: { finished: its.filter(i => i.section === 'finished').map(i => ({ ids: [i.id], text: i.title })), started: [], other: [] }, cost: 0 }; };
const due = (ms: number) => summaryIfDue(ms, writer as any);
await due(clock(8, 40));
check("nothing is written for the days before it existed", calls === 0);
await due(clock(20, 59)); check('not before 9 pm', calls === 0);
const early = await makeSummary({ nowMs: clock(17), writer: writer as any });
check('asked for earlier: written, without a notification', !!early && isDayChat(early.chat_id) && !listNotices().some(n => n.data.screen === 'day'));
fail = true; let threw = ''; await due(clock(21, 1)).catch(e => { threw = e.message; });
check('no Claude at 9: tried again later', threw === 'offline' && todaysSummary(clock(21, 2))?.chat_id === early!.chat_id);
calls = 0; await due(clock(21, 5)); check('…not every minute', calls === 0);
fail = false; const eve = await due(clock(21, 12));
const pushed = listNotices().filter(n => n.data.screen === 'day');
check("the evening's replaces the earlier one and is pushed, with counts only", !!eve && eve.chat_id !== early!.chat_id && pushed.length === 1 && pushed[0].sound === 'loud' && pushed[0].data.chat_id === eve.chat_id && /^\d+ finished · \d+ started, not finished/.test(pushed[0].body), pushed[0]?.body);
check('…once', (await due(clock(21, 20)), calls) === 2 - 1);
check('the unfinished threads come with it', eve!.threads.map(t => t.id).sort().join() === 't-late,t-open', eve!.threads.map(t => t.id).join());
check('its chat is a chat Claude starts', /^Your day · /.test((db.prepare('select title from chats where id = ?').get(eve!.chat_id) as any).title));
check('one row a day in the list', listSummaries().length === 1 && listSummaries()[0].chat_id === eve!.chat_id);
thread('t-night', 'done', T(23), { done_at: T(23), done_text: 'Late fix.' });
const next = await due(clock(21, 0, 1)), nextRow = db.prepare('select * from day_summaries where chat_id = ?').get(next!.chat_id) as any;
check('work after 9 pm is in the next evening\'s', JSON.parse(nextRow.lines).finished.some((x: string) => x.includes('Thread t-night')) && nextRow.since === T(21, 12));
thread('t-missed', 'done', T(15, 0, 2), { done_at: T(15, 0, 2), done_text: 'Done.' });
check('the Mac slept through the evening: not in the night', (await due(clock(6, 0, 3))) === null);
const late = await due(clock(8, 31, 3));
check('…but the next morning, for the day before', late?.day === new Date(clock(12, 0, 2)).toLocaleDateString('en-CA') && listNotices()[0].title === 'Your day yesterday');
fail = true; thread('t-off', 'done', T(15, 0, 3), { done_at: T(15, 0, 3), done_text: 'Done.' });
const plain = await due(clock(21, 40, 3));
check('still no Claude half an hour after 9: the plain list', !!plain && (db.prepare('select plain from day_summaries where chat_id = ?').get(plain.chat_id) as any).plain === 1 && plain.finished === 1);
check('a day with nothing recorded sends nothing', (await due(clock(21, 0, 9))) === null && listNotices().filter(n => n.data.screen === 'day').length === 4);

// ---- Correcting it ----
const row = () => JSON.parse((db.prepare('select lines from day_summaries where chat_id = ?').get(eve!.chat_id) as any).lines);
const was = row();
fixSummary(eve!.chat_id, { ...was, finished: [...was.finished, '- **general**: Called the bank.'] });
const text = (db.prepare("select text from chat_messages where chat_id = ? order by at limit 1").get(eve!.chat_id) as any).text as string;
check('a correction changes the summary itself', text.includes('- **general**: Called the bank.') && row().finished.length === was.finished.length + 1);
let empty = ''; try { fixSummary(eve!.chat_id, { finished: [], started: [], other: [] }); } catch (e) { empty = (e as Error).message; }
check("it can't be emptied by mistake", /every line/.test(empty));
markRecord(`note:${written}`, 'dropped'); markRecord('activity:crm:new', 'done');
check('their word on a note and an activity is kept', (db.prepare('select status from ideas where id = ?').get(written) as any).status === 'dropped' && (db.prepare("select status from activities where id = 'crm:new'").get() as any).status === 'done');
const status = (id: string) => (db.prepare('select status from ideas where id = ?').get(id) as any).status;
markRecord(`note:${written}`, 'open'); markRecord(`note:${written}`, 'done'); const wasDone = status(written);
markRecord(`note:${written}`, 'open');
check('done is what the Done button does, and can be taken back', wasDone === 'done' && status(written) === 'idea', `${wasDone} → ${status(written)}`);
check('its chat knows the lines and the records', daySystem(eve!.chat_id).includes('Called the bank.') && daySystem(eve!.chat_id).includes('[thread:t-open]'));

// ---- The phone's way in ----
const { makeServer } = await import('../src/server.ts');
const made: any = makeServer('t0ken'), http = made.listen ? made : made.server;
await new Promise<void>(r => http.listen(0, '127.0.0.1', () => r()));
const get = async (path: string, token = 't0ken') => { const r = await fetch(`http://127.0.0.1:${http.address().port}${path}`, { headers: { authorization: `Bearer ${token}` } }); return { status: r.status, j: await r.json().catch(() => null) as any }; };
const days = await get('/api/days'), th = await get('/api/threads');
check('the days and today\'s summary reach the phone, with the token only', days.j?.days.length >= 4 && th.j?.summary?.chat_id === todaysSummary()?.chat_id && !!th.j?.threads && (await get('/api/days', 'wrong')).status === 403);
http.close();

if (process.argv.includes('--claude')) {
  // A session still being typed in (its file changed a moment ago): the usual reading would wait for it to go quiet.
  const SID = 'dddddddd-4444-4444-8444-000000000004', dir = `${scratch}/claude-projects/-Users-x-shop-app`; mkdirSync(dir, { recursive: true });
  const say1 = (type: string, content: any) => JSON.stringify({ type, cwd: `${scratch}/shop-app`, entrypoint: 'cli', sessionId: SID, timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: type, content } });
  writeFileSync(`${dir}/${SID}.jsonl`, [say1('user', 'add a dark mode switch to the settings page'), say1('assistant', [{ type: 'text', text: 'Added the dark mode switch, committed as 1a2b3c4 and deployed. It is live.' }])].join('\n') + '\n');
  const real = await makeSummary({ nowMs: Math.max(Date.now(), clock(21, 30)) });
  check('a session still being typed in is read first', /dark mode/i.test((db.prepare('select text from chat_messages where chat_id = ?').get(real!.chat_id) as any).text));
  const first = () => (db.prepare("select text from chat_messages where chat_id = ? order by at, rowid limit 1").get(real!.chat_id) as any).text as string;
  console.log(`   ${first().replace(/\n/g, '\n   ')}`);
  check('Claude writes it, with every finished and started thing', !!real && real.finished >= 6 && real.started >= 5, JSON.stringify({ f: real?.finished, s: real?.started }));
  const { say } = await import('../src/chat.ts');
  say(real!.chat_id, 'I finished thread t-open too, it is deployed. And I called the bank about the card.');
  const reply = () => db.prepare("select text, status, looked, error from chat_messages where chat_id = ? and role = 'claude' order by at desc, rowid desc limit 1").get(real!.chat_id) as any;
  for (let i = 0; i < 120 && reply().status === 'writing'; i++) await new Promise(r => setTimeout(r, 1000));
  console.log(`   reply: ${reply().text} (${reply().looked}) ${reply().error ?? ''}\n   ${first().replace(/\n/g, '\n   ')}`);
  check('told of a mistake, it marks the thread and corrects the summary', (db.prepare("select status from threads where id = 't-open'").get() as any).status === 'done' && /bank/i.test(first()));
}

const failed = checks.filter(c => c.startsWith('FAIL')).length;
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
