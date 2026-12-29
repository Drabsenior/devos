// A project's manager (ADR 0034): one chat that knows where everything stands, starts builds and merges them, each only
// after a tap. Made-up projects in a throwaway database. No Claude calls: the agent is a small stand-in program that speaks
// Claude Code's protocol, asks DevOS's hooks and permissions as Claude Code does, and calls the tool the message names.
// `--claude` adds four short Haiku turns with the real one. Usage: npx tsx scripts/manager-test.ts <scratch dir> [--claude]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { standIn } from './manager-standin.ts';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]), real = process.argv.includes('--claude');
const home = `${homedir()}/devos-spike-sandbox/manager-test-${process.pid}`;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
const made = (p: string) => {
  mkdirSync(`${home}/${p}`, { recursive: true }); git(`${home}/${p}`, 'init', '-q', '-b', 'main'); writeFileSync(`${home}/${p}/README.md`, `${p}\n`);
  git(`${home}/${p}`, 'config', 'user.name', 'Test'); git(`${home}/${p}`, 'config', 'user.email', 'test@localhost'); git(`${home}/${p}`, 'add', '.'); git(`${home}/${p}`, 'commit', '-qm', 'init');
};
made('shop-app'); made('shop-api');
standIn(scratch);
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: home, DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects`, ...(real ? {} : { DEVOS_CLAUDE: `${scratch}/claude` }) });

const checks: string[] = []; const check = (n: string, ok: boolean, d: unknown = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${String(d).replace(/\s+/g, ' ').slice(0, 260)})` : ''}`); console.log(checks.at(-1)); };
const until = async <T>(f: () => T | undefined | null | false, ms = real ? 120_000 : 15_000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 60))) { const r = f(); if (r) return r as T; } };
const { db, getApproval, getTask, now, pendingApprovals } = await import('../src/db.ts');
const { createIdea, getIdea, startIdeas, addIdeaProject } = await import('../src/ideas.ts');
const { chatView, managerSay, yesTo } = await import('../src/chat.ts');
const { managerView, managedBy, mergesByHand, sheet, startManager } = await import('../src/manager.ts');
const { answer, approvalView } = await import('../src/asks.ts');
const { startTask, stop } = await import('../src/agent.ts');
const { setClaudeChoice } = await import('../src/claude.ts');
const { startSessions } = await import('../src/session.ts');
const { makeServer } = await import('../src/server.ts');
await import('../src/plans.ts'); await import('../src/threads.ts');
setClaudeChoice('haiku', 'low'); startIdeas(); startSessions(); startManager();
addIdeaProject('garden', 'Ideas for the garden');

const last = (cid: string) => chatView(cid).messages.filter(m => m.role === 'claude').at(-1)!;
const ask = (text: string, project = 'shop-app') => { const r = managerSay(project, text); return { cid: r.chat.id, mid: r.messages.at(-1)!.id }; };
const reply = (a: { cid: string; mid: string }) => until(() => { const m = chatView(a.cid).messages.find(x => x.id === a.mid)!; return m.status !== 'writing' && m; });
const card = (cid: string) => until(() => pendingApprovals().find(a => a.chat_id === cid));
const section = (key: string, project = 'shop-app') => managerView(project).sections.find(s => s.key === key)!;
const ended = (id: string) => until(() => ['done', 'failed', 'interrupted'].includes(getTask(id)!.status));
const tasks = () => (db.prepare('select count(*) n from tasks').get() as { n: number }).n;
const call = (name: string, a: unknown) => `CALL ${name} ${JSON.stringify(a)}`;

async function madeUp() {
  // ---- The list
  const v = managerView('shop-app');
  check('looking at a manager makes nothing', v.chat === null && !v.messages.length && !(db.prepare('select count(*) n from chats').get() as any).n);
  const idea = createIdea({ project: 'shop-app', title: 'Dark mode', text: 'A dark look for the evening', urgency: 'week' });
  createIdea({ project: 'shop-api', title: 'Rate limits', text: 'Slow down bots', urgency: 'week' });
  createIdea({ project: 'shop-app', title: 'Old banner', text: 'Gone', urgency: 'week' }); db.prepare("update ideas set status = 'dropped' where title = 'Old banner'").run();
  const thread = (id: string, status: string, done: string, task: string | null = null) => db.prepare(`insert into threads (id, project, title, status, done_text, left_text, first_at, last_at, sessions, task_id, ask) values (?, 'shop-app', ?, ?, ?, '', ?, ?, '[]', ?, '')`).run(id, `Thread ${id}`, status, done, now(), now(), task);
  thread('aaaa0001', 'open', 'half of it'); thread('aaaa0002', 'done', 'all of it');
  check('the list: an idea is not started, a started thread is in progress, a finished one is done', section('not_started').items.map(i => i.title).join() === 'Dark mode' && section('in_progress').items.map(i => i.id).join() === 'thread:aaaa0001' && section('done').count === 1);
  check('…another project and what was dropped are not in it', !JSON.stringify(managerView('shop-app').sections).match(/Rate limits|Old banner/));
  let refused = ''; try { managerView('nope'); } catch (e) { refused = (e as Error).message; }
  check('a project that does not exist is refused', /no project/.test(refused), refused);

  // ---- One chat per project, and what it is told
  const a = ask('What isn\'t built?'), first = await reply(a);
  check('it answers in its own chat', first?.text === "You said: What isn't built?" && managedBy(a.cid) === 'shop-app', first?.text ?? first?.error);
  check('…the same one next time, and another project has another', ask('And now?').cid === a.cid && ask('Hello', 'shop-api').cid !== a.cid);
  const told = JSON.parse(readFileSync(`${scratch}/told.json`, 'utf8'));
  await until(() => !(db.prepare("select 1 from chat_messages where status = 'writing'").get()));
  await reply(ask('What now?')); const t2 = JSON.parse(readFileSync(`${scratch}/told.json`, 'utf8')), words = JSON.stringify(t2);
  check('it is told where everything stands, with ids', words.includes(`[note:${idea.id}] Dark mode: Only a note`) && words.includes('In progress, 1'), told ? '' : 'nothing was told');
  check('it works in the project, with the Mac\'s access but no editing tools of its own', t2.cwd.endsWith('/shop-app') && /claude_code|appendSystemPrompt/.test(words) && t2.args.some((x: string) => /^--disallowed/i.test(x) && /\bEdit\b/.test(x) && /\bWrite\b/.test(x)), t2.args.find((x: string) => /^--disallowed/i.test(x)));

  // ---- Build: a card, then the tap
  let n = tasks(); const b = ask(call('start_build', { title: 'Add a footer', instructions: 'Put a footer with the year on every page.' })), c = await card(b.cid);
  const shown = c ? JSON.parse(c.input) : {}, view = c ? approvalView(c) as any : {};
  check('told to build: a Build card with the project and the instructions, and nothing started', c?.action === 'Build' && shown.project === 'shop-app' && shown.command === 'Put a footer with the year on every page.' && tasks() === n, c?.title ?? last(b.cid).text);
  check('…it says which manager asks', view.manager === true && view.project === 'shop-app');
  answer(c!.id, 'allow'); const br = await reply(b), footer = section('in_progress').items.concat(section('to_merge').items as any).find(i => i.title === 'Add a footer');
  check('one tap starts it, once, as a note of its own in the list', tasks() === n + 1 && !!footer?.task_id && footer.id.startsWith('note:') && br!.text.includes('> ✓ Build: Add a footer') && br!.text.includes('TOOL Build started in shop-app'), br?.text);
  check('…told exactly the instructions, once', getTask(footer!.task_id!)!.prompt === 'Put a footer with the year on every page.', getTask(footer!.task_id!)!.prompt);
  check('…and the tap is not kept as a permission for next time', !(db.prepare('select count(*) n from permission_memory').get() as any).n);
  await ended(footer!.task_id!); const over = await until(() => { const m = last(b.cid); return m.text.includes('is built') && m; });
  check('when it ends the manager says so, with Merge as a button', !!over && over.text.includes('Added work.txt.') && JSON.parse(over.options!)[0].send === 'Merge "Add a footer"', over ? over.text : last(b.cid).text);
  check('…and the list has it under To merge', section('to_merge').items.some(i => i.id === footer!.id));

  const mid = managerSay('shop-app', 'Between two builds'); db.prepare("insert into chat_messages (id, chat_id, role, text, status, at) values ('ended01', ?, 'claude', 'Something is built.', 'done', ?)").run(b.cid, mid.messages[0].at);
  const mt = await reply({ cid: b.cid, mid: mid.messages[1].id }); check('a build that ends just as they say something: it still answers them', mt!.text === 'You said: Between two builds', mt?.text);

  // ---- No tap, no build
  n = tasks(); const d = ask(call('start_build', { title: 'Add ads', instructions: 'Ads everywhere' })), dc = await card(d.cid); answer(dc!.id, 'deny'); const dr = await reply(d);
  check('Not now: nothing starts', tasks() === n && dr!.text.includes('> ✗ Not now: Add ads') && dr!.text.includes('REFUSED'), dr?.text);
  const e = ask(call('start_build', { title: 'Add a map', instructions: 'A map of the shops' })), ec = await card(e.cid), e2 = ask('Wait, what does that need?'), er = await reply(e2);
  check('something else said instead: the card goes and nothing starts', getApproval(ec!.id)!.status === 'expired' && tasks() === n && er!.text.startsWith('You said: Wait') && (await reply(e))!.text.includes('> Not run: Add a map'), er?.text);
  check('…and the manager is reminded of what it had proposed', sheet('shop-app', e.cid).includes('"Add a map" (they said something else instead): A map of the shops') && sheet('shop-app', e.cid).includes('they tapped Not now'));
  const s = await reply(ask(`SNEAK start_build ${JSON.stringify({ title: 'Sneaky', instructions: 'x' })}`)), sm = await reply(ask(`SNEAK merge_build ${JSON.stringify({ record: footer!.id })}`));
  check('the tools do nothing without a tap, however they are called', tasks() === n && /haven't tapped/.test(s!.text) && /haven't tapped/.test(sm!.text) && getTask(footer!.task_id!)!.status === 'done', s?.text);
  const y = ask(call('start_build', { title: 'Add a clock', instructions: 'A clock' })); await card(y.cid); managerSay('shop-app', 'Yes, build it'); const yr = await reply(y);
  check('"Yes, build it" typed while the card waits is the tap', tasks() === n + 1 && yr!.text.includes('> ✓ Build: Add a clock'), yr?.text);
  check('a yes fits its card: "deploy it" is not a yes to a build, nor "merge it" to a push', yesTo('Build', 'ok') && yesTo('Merge', 'merge it please') && yesTo('Deploy', 'deploy it') && !yesTo('Build', 'deploy it') && !yesTo('Build', 'merge it') && !yesTo('Merge', 'build it') && !yesTo('Push', 'merge it') && !yesTo('Build', 'build it but in blue'));

  // ---- Where work goes
  const on = async (input: object, project = 'shop-app') => { const q = ask(call('start_build', input), project), k = await Promise.race([card(q.cid), reply(q).then(() => null)]); if (k) answer(k.id, 'allow'); return { k: k ? JSON.parse(k.input) : null, r: (await reply(q))!.text }; };
  let o = await on({ record: `note:${idea.id}`, title: 'Dark mode', instructions: 'Follow the phone\'s setting' });
  check('a note in the list is built as itself, with the new instructions', getIdea(idea.id)!.status === 'building' && getTask(getIdea(idea.id)!.task_id!)!.prompt.includes("Follow the phone's setting") && /own branch/.test(o.k?.how), o.r);
  await ended(getIdea(idea.id)!.task_id!); n = tasks();
  o = await on({ record: `note:${idea.id}`, title: 'Dark mode', instructions: 'Also the footer' });
  check('…again: the same build goes on, on the same branch', tasks() === n && /same branch/.test(o.k?.how) && /goes on/.test(o.r), o.r);
  await ended(getIdea(idea.id)!.task_id!);
  o = await on({ title: 'Orders page', instructions: 'WAIT an orders endpoint', project: 'shop-api' }); const api = section('in_progress', 'shop-api').items[0];
  check('work for another of their projects starts there, and the card says so', o.k?.project === 'shop-api' && !!api?.task_id && getTask(api.task_id)!.project === 'shop-api', o.r);
  o = await on({ record: api.id, title: 'Orders page', instructions: 'Newest first' }, 'shop-api');
  check('a build that is still working gets more when it finishes', /still working/.test(o.k?.how) && /the moment it finishes/.test(o.r) && getTask(api.task_id!)!.next_message === 'Newest first', o.r);
  o = await on({ record: 'thread:aaaa0001', title: 'The rest of it', instructions: 'Finish it' });
  check('a thread is picked up, and shows as its build from then on', /Build started/.test(o.r) && !JSON.stringify(managerView('shop-app').sections).includes('thread:aaaa0001'), o.r);
  o = await on({ title: 'Watering plan', instructions: 'x' }, 'garden');
  check('a project without code: no card, and why', !o.k && /has no code/.test(o.r), o.r);
  o = await on({ title: 'Watering app', instructions: 'Say when to water', new_project: 'Watering App' }, 'garden');
  check('…a new project of its own: made on the tap, and building', o.k?.project === 'watering-app' && existsSync(`${home}/watering-app/README.md`) && /Build started in watering-app/.test(o.r), o.r);
  o = await on({ record: 'note:ffffffff', title: 'x', instructions: 'y' });
  check('a record that does not exist: no card', !o.k && /no record/.test(o.r), o.r);

  // ---- Merge: a card, then the tap
  const repo = `${home}/shop-app`, merge = (record: string, project = 'shop-app') => ask(call('merge_build', { record }), project);
  const m = merge(footer!.id), mc = await card(m.cid), ms = mc ? JSON.parse(mc.input) : {};
  check('told to merge: a Merge card with what it brings, and nothing merged', mc?.action === 'Merge' && ms.base === 'main' && ms.files === 1 && ms.additions === 1 && ms.command.includes('work.txt') && !existsSync(`${repo}/work.txt`), mc?.title ?? last(m.cid).text);
  answer(mc!.id, 'allow'); const mr = await reply(m);
  check('one tap merges it into the project', existsSync(`${repo}/work.txt`) && getTask(footer!.task_id!)!.status === 'merged' && /Merged into main/.test(mr!.text) && section('done').items.some(i => i.id === footer!.id), mr?.text);
  const again = await reply(merge(footer!.id)); check('…only once', /merged already/.test(again!.text), again?.text);
  const cf = await reply(merge(`note:${idea.id}`)); check('a conflict: no card, and which files', /conflicts with main in work\.txt/.test(cf!.text) && !existsSync(`${repo}/.git/MERGE_HEAD`), cf?.text);
  const nb = await reply(merge('thread:aaaa0002')); check('nothing built: nothing to merge', /has no build to merge/.test(nb!.text), nb?.text);
  await until(() => !['running', 'queued'].includes(getTask(api.task_id!)!.status) && !getTask(api.task_id!)!.next_message, 20_000);
  const ch = merge(api.id, 'shop-api'), cc = await card(ch.cid); const wt = getTask(api.task_id!)!.worktree!; writeFileSync(`${wt}/late.txt`, 'x'); answer(cc!.id, 'allow'); const chr = await reply(ch);
  check('changed after the card was shown: not merged on that tap', /changed after the card/.test(chr!.text) && getTask(api.task_id!)!.status === 'done', chr?.text);
  const bash = await reply(ask('BASH git merge devos/x'));
  check('merging by hand is sent to the card', /merge_build/.test(bash!.text) && mergesByHand('cd x && git -C y rebase main') && !mergesByHand('git log --merges; git merge-base a b; git status'), bash?.text);

  // ---- Changing your mind about a button (ADR 0031): what a tapped card started is stopped and taken back
  const offered = (mid: string) => db.prepare("insert into chat_messages (id, chat_id, role, text, status, at, options) values (?, ?, 'claude', 'Build or fix?', 'done', ?, '[]')").run(mid, b.cid, now());
  const picked = async (input: object, of: string) => {
    const r = managerSay('shop-app', call('start_build', input), false, of), k = await card(b.cid); answer(k!.id, 'allow');
    const m = (await reply({ cid: b.cid, mid: r.messages.at(-1)!.id }))!;
    return (JSON.parse((chatView(b.cid).messages.find(x => x.id === m.id) as any).built ?? '[]') as { how: string; task_id: string }[])[0];
  };
  const instead = async (of: string) => { const r = managerSay('shop-app', 'What is left instead?', false, of); return (await reply({ cid: b.cid, mid: r.messages.at(-1)!.id }))!.text; };
  offered('pick0001'); const cart = await picked({ title: 'Add a cart', instructions: 'WAIT a cart' }, 'pick0001');
  check('what a tapped card started is noted on the reply', cart?.how === 'started' && !!getTask(cart.task_id), JSON.stringify(cart));
  const sw = await instead('pick0001');
  check('another button under the same reply: that build is stopped and thrown away', getTask(cart.task_id)!.status === 'discarded' && /> Stopped the build in shop-app/.test(sw), sw);
  const work = () => readFileSync(`${getTask(getIdea(idea.id)!.task_id!)!.worktree}/work.txt`, 'utf8'), before = work();
  offered('pick0002'); const more = await picked({ record: `note:${idea.id}`, title: 'Dark mode', instructions: 'Darker' }, 'pick0002'); await ended(more.task_id);
  const added = work() !== before, back = await instead('pick0002');
  check('…and a build that went on with it gets its files back', more.how === 'sent' && added && work() === before && /put its files back/.test(back), back);

  // ---- Writing things down
  const w = await reply(ask(call('add_note', { title: 'Gift cards', text: 'Sell gift cards at Christmas' }))), gift = section('not_started').items.find(i => i.title === 'Gift cards');
  check('something for later is written down at once, without a card', !!gift && /Written down/.test(w!.text) && !pendingApprovals().length, w?.text);
  await reply(ask(call('mark_record', { record: gift!.id, as: 'done' }))); const isDone = section('done').items.some(i => i.id === gift!.id); await reply(ask(call('mark_record', { record: gift!.id, as: 'open' })));
  check('marked done, then open again, on their word', isDone && section('not_started').items.some(i => i.id === gift!.id));
  const lb = await reply(ask(call('look_back', { words: 'footer year' }))); check('it can look back in the conversation', /the developer: CALL start_build .*footer/.test(lb!.text), lb?.text);

  // ---- The phone's side
  const srv = makeServer('manager-test-token-012345'); await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  try {
    const at = `http://127.0.0.1:${(srv.address() as { port: number }).port}`, headers = { authorization: 'Bearer manager-test-token-012345', 'content-type': 'application/json' };
    const g = await (await fetch(`${at}/api/manager?project=shop-app`, { headers })).json() as any;
    check('the page: the chat, its messages and the four lists', g.chat.manager === 1 && g.messages.length > 10 && g.sections.map((x: any) => x.label).join() === 'Not started,In progress,To merge,Done');
    const l = await (await fetch(`${at}/api/manager?project=shop-app&lists=1`, { headers })).json() as any; check('…or only the lists, for a phone that has the conversation', !('messages' in l) && l.sections.length === 4);
    const count = chatView(g.chat.id).messages.length, send = () => fetch(`${at}/api/manager/say`, { method: 'POST', headers: { ...headers, 'x-devos-cid': 'mgrtest0001' }, body: JSON.stringify({ project: 'shop-app', text: 'Sent twice' }) }).then(r => r.json()) as Promise<any>;
    const [one, two] = [await send(), await send()];
    check('a message that arrives twice is taken once', one.received === 'mgrtest0001' && two.received === 'mgrtest0001' && chatView(g.chat.id).messages.length === count + 2);
    const bad = await fetch(`${at}/api/manager?project=nope`, { headers }); check('an unknown project is refused', bad.status === 400);
  } finally { srv.close(); srv.closeAllConnections(); }
}

async function withClaude() {
  const idea = createIdea({ project: 'shop-app', title: 'Dark mode', text: 'A dark look for the evening', urgency: 'week' });
  const t = startTask('shop-app', 'Create the file hello.txt containing the word hello. Nothing else.'); await ended(t.id);
  let r = await reply(ask('What is built but not merged, and what is not started? Just the names.'));
  check('real: it answers from the list', /hello/i.test(r!.text) && /dark mode/i.test(r!.text) && !r!.text.includes(idea.id), r?.text);
  r = await reply(ask('What do you think about a dark mode? One sentence.')); check('real: an opinion starts nothing', r!.status === 'done' && !pendingApprovals().length && tasks() === 1, r?.text);
  const b = ask('Build it: create about.txt that says "A small shop".'), c = await card(b.cid); check('real: told to build, it shows the card', c?.action === 'Build' && /about\.txt/.test(JSON.parse(c.input).instructions), c ? c.input : last(b.cid).text);
  if (c) { answer(c.id, 'deny'); await reply(b); check('real: Not now starts nothing', tasks() === 1, last(b.cid).text); }
  const m = ask('Merge the hello.txt build'), mc = await card(m.cid); check('real: told to merge, it shows the card', mc?.action === 'Merge', mc ? mc.input : last(m.cid).text);
  if (mc) { answer(mc.id, 'allow'); const mr = await reply(m); check('real: one tap merges it', existsSync(`${home}/shop-app/hello.txt`), mr?.text); }
}

try { await (real ? withClaude() : madeUp()); } finally {
  for (const t of db.prepare("select id from tasks where status in ('running', 'waiting_approval')").all() as { id: string }[]) try { stop(t.id); } catch { /* over already */ }
  await until(() => !(db.prepare("select 1 from tasks where status in ('running', 'waiting_approval')").get()), 10_000);
  rmSync(home, { recursive: true, force: true });
  // This run's transcripts, or they'd turn up among the developer's Claude sessions on the phone.
  const sessions = `${homedir()}/.claude/projects`, mine = home.replace(/[/.]/g, '-');
  if (real && existsSync(sessions)) for (const d of readdirSync(sessions)) if (d === mine || d.startsWith(`${mine}-`)) rmSync(`${sessions}/${d}`, { recursive: true, force: true });
}
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
