// Threads (threads.ts). Made-up transcripts and a throwaway repo, never the developer's real sessions or projects.
// Without --claude: no Claude at all. With --claude: about 4 Haiku readings, one Sonnet brief and one reply in the
// brief chat (the Claude chosen for chats), to see the reader merge across sessions and the chat act on the list.
// Usage: npx tsx scripts/threads-test.ts <scratch dir> [--claude]
import { rmSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const withClaude = process.argv.includes('--claude');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
process.env.DEVOS_CLAUDE_PROJECTS = `${scratch}/claude-projects`; process.env.DEVOS_WORK_QUIET_MS = '60000';

const repo = `${scratch}/thread-test-shop`;
mkdirSync(repo, { recursive: true });
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
writeFileSync(`${repo}/app.js`, 'export const pay = () => null;\n');
git('init', '-q', '-b', 'main'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start');

const hour = 3600_000;
let clock = Date.now() - 50 * hour;
const line = (type: string, content: any, extra: any = {}) => JSON.stringify({ type, cwd: repo, entrypoint: 'cli', sessionId: extra.sessionId,
  timestamp: new Date(clock += 60_000).toISOString(), message: { role: type, content }, ...extra });
const say = (text: string, extra: any = {}) => line('user', text, extra);
const reply = (text: string, extra: any = {}) => line('assistant', [{ type: 'text', text }], extra);
const D = '-Users-x-thread-test-shop';
const session = (id: string, lines: string[], ageMs = 5 * hour) => {
  mkdirSync(`${scratch}/claude-projects/${D}`, { recursive: true });
  const p = `${scratch}/claude-projects/${D}/${id}.jsonl`; writeFileSync(p, lines.join('\n') + '\n');
  const t = (Date.now() - ageMs) / 1000; utimesSync(p, t, t);
};

const { readTurns, chunks, applyReading, setThread, addThread, listThreads, briefContext, isBriefChat, buildThread, scan, makeBrief, todaysBrief } = await import('../src/threads.ts');
const { db } = await import('../src/db.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };

// ---- Reading a transcript ----
const S1 = '11111111-aaaa-4aaa-8aaa-000000000001';
const text1 = [
  JSON.stringify({ type: 'ai-title', aiTitle: 'Server health' }),
  say('add memory and disk alerts to the server'), reply('Looking.'), line('user', [{ type: 'tool_result', content: 'ok' }]), reply('Added alerts at 85% disk.'),
  say('<command-name>/compact</command-name>'),
  say('This session is being continued from a previous conversation that ran out of context. Summary: …'),
  say('cloudwatch too but later'), reply('Noted for later.'),
  say('meta', { isMeta: true }), say('[Request interrupted by user]'),
].join('\n');
const r1 = readTurns(text1);
check('turns: only what the developer typed, each with Claude\'s last words before the next', r1.turns.length === 2 && r1.turns[0].reply === 'Added alerts at 85% disk.'
  && r1.turns[1].prompt === 'cloudwatch too but later' && r1.title === 'Server health', JSON.stringify(r1.turns.map(t => t.prompt)));
const forked = [say('old turn', { forkedFrom: { sessionId: S1, messageUuid: 'x' } }), reply('old reply', { forkedFrom: { sessionId: S1, messageUuid: 'y' } }), say('new turn'), reply('new reply')].join('\n');
check("a fork's copied lines are read once, in the parent", readTurns(forked, id => id === S1).turns.map(t => t.prompt).join() === 'new turn');
check('…unless the parent is gone', readTurns(forked, () => false).turns.length === 2);
check('DevOS\'s own SDK sessions are recognised', readTurns(say('x', { entrypoint: 'sdk-ts' })).sdk);
const many = Array.from({ length: 60 }, (_, i) => ({ at: new Date(Date.now() + i).toISOString(), prompt: 'p'.repeat(800), reply: 'r'.repeat(900) }));
const cs = chunks(many, 10);
check('long sessions are read in parts, numbered as in the whole session', cs.length > 1 && cs[0].first === 10 && cs.at(-1)!.last === 59
  && cs[0].text.startsWith('#11 ') && cs.every((c, i) => i === 0 || c.first === cs[i - 1].last + 1), cs.map(c => `${c.first}-${c.last}`).join(' '));

// ---- Applying a reading ----
const turns = [{ at: '2026-12-02T10:00:00.000Z', prompt: 'a', reply: '' }, { at: '2026-12-02T11:00:00.000Z', prompt: 'b', reply: '' }];
const P = 'thread-test-shop';
const ids1 = applyReading({ project: P, cwd: repo, sessionId: S1, turns, known: [], threads: [
  { match: '', title: 'Disk and memory alerts', status: 'open', done: 'Alerts at 85%.', left: 'Deploy them.', next: 'Deploy', kind: 'work', first_turn: 1, last_turn: 1 },
  { match: '', title: 'CloudWatch alarms', status: 'later', done: '', left: 'Set up CloudWatch.', next: '', kind: 'work', first_turn: 2, last_turn: 2 },
  { match: '', title: 'Apply to a job', status: 'open', done: '', left: 'Send the CV.', next: 'Send it', kind: 'personal', first_turn: 2, last_turn: 2 }] });
const row = (id: string) => db.prepare('select * from threads where id = ?').get(id) as any;
check('every piece of work in a session is kept (not 2 at most)', ids1.length === 3 && row(ids1[1]).status === 'later');
check('personal work goes under general, not the project', row(ids1[2]).project === 'general' && row(ids1[2]).kind === 'personal' && row(ids1[0]).project === P);
check('a thread starts and ends at its own turns', row(ids1[0]).first_at === turns[0].at && row(ids1[1]).last_at === turns[1].at);
const known = db.prepare('select * from threads').all() as any[];
const S2 = '22222222-bbbb-4bbb-8bbb-000000000002';
const turns2 = [{ at: '2026-12-05T09:00:00.000Z', prompt: 'c', reply: '' }];
const ids2 = applyReading({ project: P, cwd: repo, sessionId: S2, turns: turns2, known, threads: [
  { match: ids1[0], title: 'Server alerts (reworded)', status: 'done', done: 'Alerts deployed.', left: '', next: '', kind: 'work', first_turn: 1, last_turn: 1 },
  { match: 'deadbeef', title: 'Made-up match', status: 'open', done: '', left: 'x', next: '', kind: 'work', first_turn: 1, last_turn: 1 }] });
const a = row(ids1[0]);
check('a later session that finishes the work updates the same thread', ids2[0] === ids1[0] && a.status === 'done' && a.done_at === turns2[0].at
  && a.title === 'Disk and memory alerts' && JSON.parse(a.sessions).length === 2, JSON.stringify({ s: a.status, d: a.done_at, t: a.title }));
check("an id the reader wasn't shown can't be matched (new thread instead)", ids2[1] !== 'deadbeef' && !!row(ids2[1]));

// The developer's word wins until the work moves again.
setThread(ids1[1], 'drop');
const known3 = db.prepare('select * from threads').all() as any[];
applyReading({ project: P, cwd: repo, sessionId: S1, turns, known: known3, threads: [
  { match: ids1[1], title: 'CloudWatch', status: 'later', done: '', left: 'Set up CloudWatch.', next: '', kind: 'work', first_turn: 2, last_turn: 2 }] });
check('what they said stands against an older reading', row(ids1[1]).status === 'dropped' && row(ids1[1]).set_by === 'you');
const future = [{ at: new Date(Date.now() + hour).toISOString(), prompt: 'd', reply: '' }];
applyReading({ project: P, cwd: repo, sessionId: S2, turns: future, known: known3, threads: [
  { match: ids1[1], title: 'CloudWatch', status: 'open', done: 'Started CloudWatch.', left: 'Alarms for RDS.', next: 'Add alarms', kind: 'work', first_turn: 1, last_turn: 1 }] });
check('…and gives way when the work moves again after it', row(ids1[1]).status === 'open' && row(ids1[1]).set_by === 'reader');

// ---- The list and what the developer does with it ----
const done = setThread(ids1[2], 'done', 'Sent it on Friday.');
check('marking done keeps their note and the time', done.status === 'done' && !!done.done_at && done.done.includes('Sent it on Friday.'));
setThread(ids2[1], 'snooze');
const l = listThreads();
check('snoozed threads are hidden until tomorrow; recent done ones show', !l.threads.some(t => t.id === ids2[1]) && l.threads.some(t => t.id === ids1[2]),
  l.threads.map(t => `${t.title}:${t.status}`).join(', '));
const added = addThread('no-such-project', 'Renew the domain', 'Before Jan 10');
check('a thread named in the chat is added (unknown project → general)', added.project === 'general' && added.status === 'open' && added.set_by === 'you');
let threw = ''; try { buildThread(ids1[0]); } catch (e) { threw = (e as Error).message; }
check("a build needs code DevOS can build in", /no code/.test(threw), threw);
const ctx = briefContext(new Date(Date.now() - 10 * 86_400_000).toISOString());
check('the brief sees what was finished, what is open and what was put off', ctx.includes(`[${ids1[1]}]`) && ctx.includes('Finished since') && ctx.includes('Put off for later'));
check('an ordinary chat is not the brief', !isBriefChat('nope'));
const old = addThread(P, 'Old forgotten work', 'Something');
db.prepare('update threads set last_at = ?, set_at = ?, set_by = ? where id = ?').run(new Date(Date.now() - 20 * 86_400_000).toISOString(), null, 'reader', old.id);
const fresh = listThreads().threads;
check('open work untouched for 2 weeks is flagged for review', fresh.find(t => t.id === old.id)?.stale === true && fresh.find(t => t.id === ids1[1])?.stale === false);
check('…and is in the brief as such', briefContext(new Date().toISOString()).includes(`[${old.id}]`) && briefContext(new Date().toISOString()).includes('untouched 2+ weeks'));
const { setThreads } = await import('../src/threads.ts');
check('several dropped at once', setThreads([old.id, 'nope'], 'drop').changed === 1 && row(old.id).status === 'dropped');

// ---- Quick questions: ask instead of assuming ----
const { answerThread, todaysBrief: tb } = await import('../src/threads.ts');
const S3 = '33333333-cccc-4ccc-8ccc-000000000003';
const turns3 = [{ at: new Date(Date.now() - 2 * hour).toISOString(), prompt: 'e', reply: '' }];
const [q1, q2, q3] = applyReading({ project: P, cwd: repo, sessionId: S3, turns: turns3, known: [], threads: [
  { match: '', title: 'Region fix on the store', status: 'open', done: 'Fixed the country list.', left: 'Publish it.', next: 'Publish', ask: 'Did you publish the region fix?', kind: 'work', first_turn: 1, last_turn: 1 },
  { match: '', title: 'Reply to the client', status: 'open', done: '', left: 'Send the reply.', next: 'Send it', ask: 'Did you send the reply?', kind: 'work', first_turn: 1, last_turn: 1 },
  { match: '', title: 'Console alarms', status: 'open', done: '', left: 'Set alarms.', next: 'Set them', ask: 'Did you set the alarms?', kind: 'work', first_turn: 1, last_turn: 1 }] });
const view = (id: string) => listThreads().threads.find(t => t.id === id)!;
check('a step only the developer can confirm becomes a question', view(q1).ask === 'Did you publish the region fix?');
check('the brief is told not to assume it', briefContext(new Date().toISOString()).includes('UNCONFIRMED') && briefContext(new Date().toISOString()).includes('Did you publish the region fix?'));
const y = await answerThread(q1, 'yes');
check('"yes" marks it done and stops asking', y.status === 'done' && y.ask === null && row(q1).answer === 'yes' && y.set_by === 'you');
const n = await answerThread(q2, 'no');
check('"no" keeps it open and asks again in a few days', n.status === 'open' && n.ask === null && !!row(q2).ask_after && row(q2).ask_after > new Date().toISOString());
db.prepare('update threads set ask_after = ? where id = ?').run(new Date(Date.now() - 1000).toISOString(), q2);
check('…then asks again', view(q2).ask === 'Did you send the reply?');
applyReading({ project: P, cwd: repo, sessionId: S3, turns: turns3, known: db.prepare('select * from threads').all() as any[], threads: [
  { match: q2, title: 'Reply', status: 'open', done: '', left: 'Send the reply.', next: '', ask: 'Did you send the reply?', kind: 'work', first_turn: 1, last_turn: 1 }] });
check("an older reading doesn't bring back a question they answered", row(q2).set_by === 'you' && row(q2).answer === 'no');
setThread(q3, 'drop');
check('a dropped thread asks nothing', row(q3).ask === '' && view(q3) === undefined);

if (withClaude) {
  // A real reading: one session with three pieces of work (one put off), then another session that finishes one of them.
  db.exec('delete from threads'); clock = Date.now() - 30 * hour;
  const A = 'aaaaaaaa-1111-4111-8111-000000000001', B = 'bbbbbbbb-2222-4222-8222-000000000002', F = 'cccccccc-3333-4333-8333-000000000003';
  const linesA = [
    say('the refund for order 4411 is stuck in pending, fix it'), reply('Re-sent the $19 refund through the admin. It is paid now (ref R22).'),
    say('add an alert when disk goes above 85% and memory above 90%, by SMS'), reply('Built the disk and memory alert in src/ops/health.ts with SMS. Not committed or deployed yet.'),
    say("cloudwatch alarms would be nice but let's do that later"), reply('Okay, CloudWatch alarms are noted for later.'),
    say('also the admin page is slow, can we cache the driver stats?'), reply('Yes: a 60 s cache on /admin/stats would cut most queries. Want me to build it?'),
    say('not now'), reply('Okay.'),
  ];
  session(A, linesA, 20 * hour);
  session(B, [say('deploy the disk and memory alerts we built yesterday'), reply('Committed as 4c4358b and deployed: the alerts are live, a test SMS arrived.'),
    say('drivers on Android 8 say the app crashes when they open the map, look into it'), reply('Found it: the map plugin needs API 26 features. The fix is a fallback map; not started yet.')], 10 * hour);
  session(F, [...linesA.map(x => { const j = JSON.parse(x); return JSON.stringify({ ...j, forkedFrom: { sessionId: A, messageUuid: 'm' } }); }),
    say('what is the weather like in Addis'), reply('I cannot check live weather.')], 5 * hour);
  const n = await scan(10);
  const all = db.prepare('select * from threads order by first_at').all() as any[];
  console.log(all.map(t => `   [${t.status}] ${t.title} — sessions ${JSON.parse(t.sessions).length} — left: ${t.left_text}`).join('\n'));
  const alerts = all.filter(t => /alert/i.test(t.title) && !/cloudwatch/i.test(t.title));
  check('three sessions read (the fork only for its own turn)', n === 3, `read ${n}`);
  check('the alerts are one thread, finished by the second session', alerts.length === 1 && alerts[0].status === 'done' && JSON.parse(alerts[0].sessions).length === 2,
    alerts.map(t => `${t.title}:${t.status}`).join(', '));
  check('"later" is kept as later', all.some(t => /cloudwatch/i.test(t.title) && t.status === 'later'));
  check('the fork added no copy of its parent\'s work', all.filter(t => /refund|4411/i.test(t.title)).length <= 1 && all.length <= 6, `${all.length} threads`);

  const brief = await makeBrief(true);
  const msg = brief ? db.prepare("select text from chat_messages where chat_id = ? and role = 'claude'").get(brief.chat_id) as { text: string } : null;
  console.log(`   brief: ${msg?.text.replace(/\n/g, '\n   ')}`);
  check('the brief is a chat Claude starts, with picks from the list', !!brief && isBriefChat(brief.chat_id) && brief.picks.length >= 1 && !!msg?.text, JSON.stringify(brief?.picks.map(p => p.title)));
  check('the brief is today\'s', todaysBrief()?.chat_id === brief?.chat_id);

  const { say: chatSay } = await import('../src/chat.ts');
  const later = all.find(t => /cache|stats/i.test(t.title)) ?? all.find(t => t.status === 'open')!;
  chatSay(brief!.chat_id, `I don't need the ${later.title.toLowerCase()} anymore, drop it.`);
  for (let i = 0; i < 90 && (db.prepare("select status from chat_messages where chat_id = ? order by at desc limit 1").get(brief!.chat_id) as any).status === 'writing'; i++)
    await new Promise(r => setTimeout(r, 1000));
  const last = db.prepare("select text, status, looked from chat_messages where chat_id = ? order by at desc limit 1").get(brief!.chat_id) as any;
  console.log(`   reply: ${last.text}  (${last.looked})`);
  check('in the brief chat, Claude acts on the list when asked', row(later.id).status === 'dropped' && row(later.id).set_by === 'you', `${later.title}: ${row(later.id).status}`);

  // Their own words instead of yes or no: Haiku reads them and updates the thread.
  const crash = all.find(t => /android|map|crash/i.test(t.title))!;
  console.log(`   the reader asked about "${crash.title}": ${JSON.stringify(row(crash.id).ask)}`);
  const other = await answerThread(crash.id, 'other', "I built the fallback map and sent the APK to two drivers, waiting to hear if it still crashes");
  console.log(`   after "other": ${other.status} — left: ${other.left} — ask: ${JSON.stringify(row(crash.id).ask)}`);
  check('"something else" in their words updates where it stands', other.status === 'open' && /driver|crash|hear|test/i.test(other.left + other.next) && row(crash.id).answer?.includes('fallback map'));
  // Threads read before questions existed get them in one batch.
  const { fillAsks } = await import('../src/threads.ts');
  const legacy = addThread(P, 'Deploy the invoice page', 'Built and tested locally; deploy it to production.');
  db.prepare('update threads set ask = null where id = ?').run(legacy.id);
  const filled = await fillAsks(1);
  console.log(`   filled ${filled}: ${JSON.stringify(row(legacy.id).ask)}`);
  check('older threads get their question in a batch', filled >= 1 && row(legacy.id).ask !== null);
}

const failed = checks.filter(c => c.startsWith('FAIL')).length;
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
