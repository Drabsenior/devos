// Changing your mind about a choice (ADR 0031): picking another button, answering a question again, or sending a memo
// somewhere else stops what the first started and puts it back. Made-up projects in a throwaway database; the agent is a
// small stand-in program that does what the words say (WRITE:name, WAIT, ASK). No Claude calls.
// Usage: npx tsx scripts/takeback-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]);
const home = `${homedir()}/devos-spike-sandbox/takeback-test-${process.pid}`;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
const repo = `${home}/shop-app`;
mkdirSync(repo, { recursive: true }); git(repo, 'init', '-q', '-b', 'main'); writeFileSync(`${repo}/README.md`, 'shop\n'); writeFileSync(`${repo}/.gitignore`, 'local.cache\n');
git(repo, 'add', '.'); git(repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'init');
writeFileSync(`${scratch}/claude`, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const fs = require('fs'), say = o => process.stdout.write(JSON.stringify(o) + '\\n'), at = process.argv.indexOf('--resume'), id = at > 0 ? process.argv[at + 1] : 's' + process.pid;
const done = text => say({ type: 'result', subtype: 'success', is_error: false, result: text, num_turns: 1, total_cost_usd: 0, session_id: id });
const write = (n, t) => fs.writeFileSync(n + '.txt', t);
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') {
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
    if (m.request.subtype === 'interrupt') { say({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, total_cost_usd: 0, session_id: id }); setTimeout(() => process.exit(0), 50); }
  } else if (m.type === 'control_response') {
    const a = Object.values(m.response.response?.updatedInput?.answers ?? {})[0];
    if (a) write('paid-with-' + a, 'x');
    done('went on with ' + a);
  } else if (m.type === 'user') {
    const c = m.message.content, words = typeof c === 'string' ? c : c.map(x => x.text || '').join('');
    fs.appendFileSync(${JSON.stringify(`${scratch}/heard.log`)}, JSON.stringify(words) + '\\n');
    say({ type: 'system', subtype: 'init', session_id: id, model: 'claude-haiku-stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
    if (words.includes('ASK')) return say({ type: 'control_request', request_id: 'q' + process.pid, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 't1', input: { questions: [{ question: 'Which one?', options: [{ label: 'Stripe' }, { label: 'Chapa' }] }] } } });
    for (const w of words.matchAll(/WRITE:([\\w-]+)/g)) write(w[1], w[1]);
    const now = words.match(/Now: (\\w+)/); if (now) write('paid-with-' + now[1], 'x');
    if (!words.includes('WAIT')) done('ok');
  }
}).on('close', () => process.exit(0));
`);
chmodSync(`${scratch}/claude`, 0o755);
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: home, DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects` });

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const until = async (ok: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end && !ok()) await new Promise(r => setTimeout(r, 100)); return ok(); };
const { startTask, startInFolder, resume, stop, stopAndWait } = await import('../src/agent.ts');
const { db, getTask, now, pendingApprovals } = await import('../src/db.ts');
const { emit } = await import('../src/events.ts');
const { getIdea, createIdea, startIdeas } = await import('../src/ideas.ts');
const { setClaudeChoice } = await import('../src/claude.ts');
const { linkFolder } = await import('../src/folders.ts');
const { answer } = await import('../src/asks.ts');
const { say } = await import('../src/chat.ts');
const { merge } = await import('../src/review.ts');
await import('../src/plans.ts');
const { pickForBuild, changeAnswer, takeBack } = await import('../src/takeback.ts');
const { sessionBuild, startSessions } = await import('../src/session.ts');
const { act, changeThought } = await import('../src/inbox.ts');
setClaudeChoice('haiku', 'low'); startIdeas(); startSessions();
try { linkFolder('shop-app', repo, true); } catch { /* found by itself in the projects folder */ }

const all: string[] = []; const track = <T extends { id: string }>(t: T) => { all.push(t.id); return t; };
const is = (id: string, status: string) => until(() => getTask(id)!.status === status);
const idle = async (id: string) => { await until(() => getTask(id)!.status !== 'running'); await stopAndWait(id); };
const has = (id: string, f: string) => existsSync(`${getTask(id)!.worktree}/${f}`);
const offer = (id: string) => emit(id, 'options', { options: [{ label: 'Build it', send: 'Build it' }, { label: 'Fix it', send: 'Fix it' }] });
const refused = async (f: () => Promise<unknown> | unknown) => { try { await f(); return ''; } catch (e) { return (e as Error).message; } };
try {
  // 1. The buttons under a build's question.
  const a = track(startTask('shop-app', 'WRITE:base')); await idle(a.id); offer(a.id);
  writeFileSync(`${getTask(a.id)!.worktree}/local.cache`, 'mine\n');   // ignored by git, like .env
  await pickForBuild(a.id, 'WRITE:first WAIT'); await until(() => has(a.id, 'first.txt'));
  await pickForBuild(a.id, 'WRITE:first WAIT');
  check('the same pick again changes nothing', getTask(a.id)!.status === 'running' && has(a.id, 'first.txt'));
  await pickForBuild(a.id, 'WRITE:second');
  check('another pick: the first is stopped and its file is gone', await until(() => has(a.id, 'second.txt')) && !has(a.id, 'first.txt'));
  check('…what was there before it stays, ignored files too', has(a.id, 'base.txt') && has(a.id, 'local.cache'));
  await idle(a.id);
  const kept = git(repo, 'for-each-ref', '--format=%(refname)', `refs/devos/replaced/${a.id}`).split('\n').filter(Boolean);
  check('…and what was taken back is still kept', kept.some(r => git(repo, 'ls-tree', '--name-only', r).includes('first.txt')));
  const heard = () => readFileSync(`${scratch}/heard.log`, 'utf8').trim().split('\n').map(l => JSON.parse(l) as string);
  check('…Claude is told it was a change of mind', /changed my mind[\s\S]*removed what it changed[\s\S]*WRITE:second/.test(heard().at(-1)!));
  await pickForBuild(a.id, 'WRITE:third'); await idle(a.id);
  check('after it finished too: only the newest pick\'s work is there', has(a.id, 'third.txt') && !has(a.id, 'second.txt') && has(a.id, 'base.txt'));
  offer(a.id); await pickForBuild(a.id, 'WRITE:fourth'); await idle(a.id);
  check('a pick on a newer question takes nothing back', has(a.id, 'third.txt') && has(a.id, 'fourth.txt'));
  check('the project\'s own checkout was never touched', git(repo, 'status', '--porcelain') === '' && !existsSync(`${repo}/base.txt`));

  // 2. A question it went on with, answered again.
  const b = track(startTask('shop-app', 'ASK about paying'));
  await until(() => pendingApprovals().some(p => p.task_id === b.id));
  const q = pendingApprovals().find(p => p.task_id === b.id)!;
  answer(q.id, 'allow', undefined, { 'Which one?': 'Stripe' }); await idle(b.id);
  check('answered: it went on with it', has(b.id, 'paid-with-Stripe.txt'));
  await changeAnswer(q.id, { 'Which one?': 'Chapa' }); await idle(b.id);
  check('answered again: the first answer\'s work is gone, the new one\'s is there', has(b.id, 'paid-with-Chapa.txt') && !has(b.id, 'paid-with-Stripe.txt'));
  check('…and it was told what changed', /Before: Stripe\nNow: Chapa/.test(heard().at(-1)!));
  await changeAnswer(q.id, { 'Which one?': 'Cash' }); await idle(b.id);
  check('…and can be changed again', has(b.id, 'paid-with-Cash.txt') && !has(b.id, 'paid-with-Chapa.txt'));
  resume(b.id, 'WRITE:receipt'); await idle(b.id);
  check('once you have written to it, an old answer is left alone', /written to that build/.test(await refused(() => changeAnswer(q.id, { 'Which one?': 'Stripe' }))) && has(b.id, 'receipt.txt'));

  // 3. A memo sent somewhere else.
  const memo = (id: string, text: string) => db.prepare("insert into inbox (id, text, source, status, created_at, updated_at) values (?, ?, 'voice', 'new', ?, ?)").run(id, text, now(), now());
  memo('aaaa0001', 'WRITE:cart WAIT');
  const started = act('aaaa0001', { action: 'start', project: 'shop-app' }); const first = track({ id: started.task_id! });
  await until(() => has(first.id, 'cart.txt'));
  const worktree = getTask(first.id)!.worktree!;
  await changeThought('aaaa0001', { action: 'start', project: 'shop-app', change: true });
  check('the same pick again starts nothing new', getTask(first.id)!.status === 'running' && (db.prepare("select task_id from inbox where id = 'aaaa0001'").get() as any).task_id === first.id);
  const noted = await changeThought('aaaa0001', { action: 'idea', project: 'shop-app', change: true });
  check('from a build to a note: the build stops and its copy and branch go', getTask(first.id)!.status === 'discarded' && !existsSync(worktree) && git(repo, 'branch', '--list', `devos/${first.id}`) === '');
  check('…the memo is a note now', noted.status === 'filed' && getIdea(noted.idea_id!)!.status === 'idea' && !noted.task_id);
  const again = await changeThought('aaaa0001', { action: 'start', project: 'shop-app', change: true }); const second = track({ id: again.task_id! });
  check('and back to a build: the note goes, a new build starts from scratch', again.status === 'sent' && second.id !== first.id && getIdea(noted.idea_id!)!.status === 'dropped');
  await until(() => has(second.id, 'cart.txt'));
  db.prepare("update tasks set status = 'merged' where id = ?").run(first.id);
  db.prepare("insert into inbox (id, text, source, status, task_id, chosen, created_at, updated_at) values ('aaaa0002', 'x', 'voice', 'sent', ?, '{\"action\":\"start\"}', ?, ?)").run(first.id, now(), now());
  check('merged work is not taken back', /already merged/.test(await refused(() => changeThought('aaaa0002', { action: 'idea' }))));
  stop(second.id); await idle(second.id);
  emit(second.id, 'resumed', { message: 'and add tax', auto: false });
  check('nor a build you have added to', /added to that build/.test(await refused(() => changeThought('aaaa0001', { action: 'dismiss' }))) && getTask(second.id)!.status === 'interrupted');

  // In your own folder: stopped, but its files are yours to keep or undo.
  memo('aaaa0003', 'WRITE:in-folder WAIT');
  const inFolder = act('aaaa0003', { action: 'start', project: 'shop-app', where: 'folder' }); track({ id: inFolder.task_id! });
  await until(() => existsSync(`${repo}/in-folder.txt`));
  const moved = await changeThought('aaaa0003', { action: 'start', project: 'shop-app', where: 'copy' }); track({ id: moved.task_id! });
  check('a session in your folder is stopped, not reset', getTask(inFolder.task_id!)!.status === 'discarded' && existsSync(`${repo}/in-folder.txt`));
  await until(() => heard().some(h => /left in this folder/.test(h)));
  check('…and the new one is told about it', heard().some(h => /WRITE:in-folder/.test(h) && /left in this folder/.test(h)));
  rmSync(`${repo}/in-folder.txt`); stop(moved.task_id!); await idle(moved.task_id!);

  // 4. A note's chat: what a reply started.
  const note = createIdea({ project: 'shop-app', text: 'Totals', title: 'Totals', urgency: 'week' } as any) as any;
  const built = sessionBuild('note', note.id, 'WRITE:totals WAIT'); track({ id: built.task_id });
  check('a chat\'s build says it started one', built.how === 'started' && !!getTask(built.task_id));
  await until(() => has(built.task_id, 'totals.txt'));
  const queued = sessionBuild('note', note.id, 'WRITE:tax');
  check('…a message while it works waits', queued.how === 'queued' && getTask(built.task_id)!.next_message === 'WRITE:tax');
  await takeBack([queued]);
  check('…and can be taken back before it is handed over', !getTask(built.task_id)!.next_message);
  await takeBack([built]);
  check('taking back a started build throws its copy away, and the note is a to-do again', getTask(built.task_id)!.status === 'discarded' && getIdea(note.id)!.status === 'idea' && !getIdea(note.id)!.task_id);
  const c = sessionBuild('note', note.id, 'WRITE:v1'); track({ id: c.task_id }); await idle(c.task_id);
  const sent = sessionBuild('note', note.id, 'WRITE:v2 WAIT'); await until(() => has(c.task_id, 'v2.txt'));
  await takeBack([sent]);
  check('taking back a follow-up puts the build\'s files back', sent.how === 'sent' && has(c.task_id, 'v1.txt') && !has(c.task_id, 'v2.txt') && getTask(c.task_id)!.status === 'interrupted');
  sessionBuild('note', note.id, 'WRITE:v3'); await idle(c.task_id);
  check('…and the next message says so', /changed their mind[\s\S]*WRITE:v3/.test(heard().at(-1)!) && !getTask(c.task_id)!.took_back);

  check('the ways back are tidied away with the copy they belong to', git(repo, 'for-each-ref', `refs/devos/checkpoint/${built.task_id}`) === '');

  const e = sessionBuild('note', note.id, 'WRITE:v4 WAIT'); track({ id: e.task_id }); await until(() => has(e.task_id, 'v4.txt'));
  stop(e.task_id); await idle(e.task_id);
  resume(e.task_id, 'WRITE:by-hand'); await idle(e.task_id);
  await takeBack([e]);
  check('a follow-up you have built on is not undone', has(e.task_id, 'v4.txt') && has(e.task_id, 'by-hand.txt'));

  // 5. The chat's own buttons.
  const t = now();
  db.prepare("insert into chats (id, project, title, created_at, updated_at) values ('c0000001', 'shop-app', 'Totals', ?, ?)").run(t, t);
  db.prepare("insert into chat_messages (id, chat_id, role, text, status, at, options) values ('m0000001', 'c0000001', 'claude', 'Build or fix?', 'done', ?, '[]')").run(t);
  const rows = () => db.prepare("select * from chat_messages where chat_id = 'c0000001' order by at, rowid").all() as any[];
  const written = () => until(() => rows().every(m => m.status !== 'writing'));
  const one = say('c0000001', 'Build it', null, null, false, null, { of: 'm0000001' }); await written();
  check('a pick is marked with the reply it came from', (one.messages[0] as any).choice_of === 'm0000001' && one.messages[0].text === 'Build it');
  const d = track(startTask('shop-app', 'WRITE:chat WAIT')); await until(() => has(d.id, 'chat.txt'));
  db.prepare('update chat_messages set built = ? where id = ?').run(JSON.stringify([{ how: 'started', task_id: d.id }]), one.messages[1].id);
  check('the same pick again says nothing', say('c0000001', 'Build it', null, null, false, null, { of: 'm0000001' }).messages.length === 0);
  const two = say('c0000001', 'Fix it', null, null, false, null, { of: 'm0000001' }); await written();
  check('another pick says it replaces the first', /changed my mind[\s\S]*\nFix it$/.test(two.messages[0].text));
  check('…the build the first one started is stopped and thrown away', getTask(d.id)!.status === 'discarded');
  check('…and the reply shows that', /> Stopped the build in shop-app/.test(rows().at(-1).text), rows().at(-1).text);
  say('c0000001', 'Something else entirely', null); await written();
  const late = say('c0000001', 'Build it', null, null, false, null, { of: 'm0000001' }); await written();
  check('once something else was said, a pick is just a message', late.messages[0].text === 'Build it' && !(late.messages[0] as any).choice_of);

  // 6. A pick on a build that is already merged (the next-step card offers them): its new copy has a way back too.
  const f = track(startTask('shop-app', 'WRITE:shipped')); await idle(f.id); await merge(f.id); offer(f.id);
  await pickForBuild(f.id, 'WRITE:more WAIT'); await until(() => has(f.id, 'more.txt'));
  await pickForBuild(f.id, 'WRITE:other'); await idle(f.id);
  check('a pick on a merged build can be changed: the first one\'s work is gone, the merged work stays', has(f.id, 'other.txt') && !has(f.id, 'more.txt') && has(f.id, 'shipped.txt'));
} finally {
  for (const id of all) try { stop(id); } catch { /* not started */ }
  await until(() => !all.some(id => getTask(id)?.status === 'running'), 10_000);
  rmSync(home, { recursive: true, force: true });
}
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
