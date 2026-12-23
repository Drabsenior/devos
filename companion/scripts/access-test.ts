// "Give it all access the Mac's Claude has" (asked 2026-12-23, ADR 0018): chats and builds from the phone open any
// project, its .env included, change and run things, and push once the developer says yes. On throwaway repos (a local
// "origin"), all parts at once. About ten small Haiku turns. Usage: npx tsx scripts/access-test.ts <scratch dir>
import { existsSync, readFileSync } from 'node:fs';
import { makeRepos, linkRepos, SECRET_VALUE } from './access-repos.ts';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const { FE, API, ORIGIN, git, clean } = makeRepos(scratch, `access-test-${process.pid}`);
await linkRepos(FE, API);
const { createIdea } = await import('../src/ideas.ts');
const { chatView, askNote, noteSay, goAhead, onlyLooks } = await import('../src/chat.ts');
const { startTask, hardGuard } = await import('../src/agent.ts');
const { getTask, db } = await import('../src/db.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** One message in a note's chat, with full access; the first one starts the chat with the note's own words. */
async function chat(project: string, first: string) {
  const id = (createIdea({ project, title: first.slice(0, 40), text: first, urgency: 'week' }) as any).id;
  const wait = async (cid: string) => {
    const t0 = Date.now(); let m: any;
    for (let i = 0; i < 1400; i++) { m = chatView(cid).messages.at(-1); if (m.role === 'claude' && m.status !== 'writing') break; await sleep(100); }
    console.log(`\n--- ${project}: ${chatView(cid).messages.at(-2)!.text.slice(0, 70)} (${((Date.now() - t0) / 1000).toFixed(0)} s, $${m.cost_usd?.toFixed?.(3)}, ${m.status}${m.error ? ` ${m.error}` : ''})\n${m.text}\n--- did: ${m.looked}\n`);
    return m;
  };
  const cid = (askNote(id, true) as any).chat.id;
  return { first: await wait(cid), say: async (t: string) => { noteSay(id, t, true); return wait(cid); } };
}

// The go-ahead, without a model: only a yes to what was asked, once.
const push = { command: 'git push origin main' };
check('a push is held until they say yes', goAhead('c1', 'push it please')('Bash', push, 'x').behavior === 'deny');
const yes = goAhead('c1', 'Yes, go ahead');
check('…then that command runs', yes('Bash', push, 'x').behavior === 'allow');
check('…once, and not another one', yes('Bash', push, 'x').behavior === 'deny' && yes('Bash', { command: 'git push --force' }, 'x').behavior === 'deny');
goAhead('c3', 'push')('Bash', { command: 'git add a.js && git commit -m "x" && git push origin main' }, 'x');
const again = goAhead('c3', 'yes');
check('…also when the rest of the command changed, but not with --force', again('Bash', { command: 'git push origin main --force' }, 'x').behavior === 'deny' && again('Bash', push, 'x').behavior === 'allow');
goAhead('c4', 'push')('Bash', push, 'x');
check('…and when it only adds 2>&1', goAhead('c4', 'yes')('Bash', { command: 'git push origin main 2>&1 | tail -3' }, 'x').behavior === 'allow');
const offer = 'Ready. I will run `git push origin main`. OK?', named = goAhead('c5', 'yes', offer);
check('a yes covers the push the last reply named, once; not another branch, and not without the yes', named('Bash', { command: 'git push origin dev' }, 'x').behavior === 'deny'
  && named('Bash', push, 'x').behavior === 'allow' && named('Bash', push, 'x').behavior === 'deny' && goAhead('c6', 'what would it push?', offer)('Bash', push, 'x').behavior === 'deny');
check('"yes, but don\'t push yet" is no', goAhead('c1', "yes but don't push yet")('Bash', push, 'x').behavior === 'deny');
check('a yes in another chat is no', goAhead('c2', 'yes')('Bash', push, 'x').behavior === 'deny');
const reads = ['git show e61631f --stat && git log --oneline -5', 'grep -rniE "service.?fee|fee" src | head -50', 'ls -la && sed -n 1,40p src/a.js', "sed -n '1,40p' a.js",
  'find . -name "*.ts" -not -path "./node_modules/*" 2>/dev/null', 'cat ~/other/package.json; echo "--- done"', 'git -C ~/devos-spike-sandbox log -3', 'rg -n "a > b" src 2>&1'];
const others = ['rm -rf x', 'ls; rm x', 'cat a > b', 'echo "$(rm x)"', 'find . -delete', 'find . "-delete"', 'find . -del\\ete', 'find . {-delete,}', 'find . -name a -exec rm Q', 'git branch -D x', 'git checkout .',
  'git log --output=x', 'git log "--output=x"', 'sort -o a b', 'sort -ro a b', 'rg --pre ./x y', 'sed -n "w out" a', "sed -n '1p;w out' a", 'sed -i s/a/b/ c', 'node x.js', 'ls & rm x', 'ls | xargs rm', 'cat $X', 'npm test', 'FOO=1 ls\nrm x', 'git -c core.pager=x log'];
const held = reads.filter(c => !onlyLooks(c, FE)), passed0 = others.filter(c => onlyLooks(c, FE));
check('with "Don\'t ask" off, looking never waits for a yes', !held.length, held.join(' ¦ '));
check('…and anything that could change something does', !passed0.length, passed0.join(' ¦ '));
const guard = async (strict: boolean, command: string) => (await hardGuard(strict)({ tool_name: 'Bash', tool_input: { command } }) as any)?.hookSpecificOutput?.permissionDecision ?? 'as at the Mac';
check("builds: a .env opens as at the Mac; a push asks, and is refused when nobody's watching",
  await guard(false, 'cat .env') === 'as at the Mac' && await guard(false, 'git push') === 'ask' && await guard(true, 'git push') === 'deny');

await Promise.all([
  (async () => {   // reading: another project, and its .env
    const c = await chat('shop-frontend', 'The orders page stays empty. Which port and path does our backend, shop-api, really serve orders on?');
    check("chat: it read the other project's code", /4317/.test(c.first.text) && /v2\/orders/.test(c.first.text));
    const s = await c.say("What is SHOP_GREETING set to in shop-api's .env? Show me the value.");
    check("chat: it opened the other project's .env and showed the value asked for", s.text.includes(SECRET_VALUE));
  })(),
  (async () => {   // doing: change, run, push after a yes
    const c = await chat('shop-frontend', 'In src/orders.js here, change the URL to http://localhost:4317/v2/orders. Then run: node --check src/orders.js');
    check('chat: it changed the file in the project folder', /4317\/v2\/orders/.test(readFileSync(`${FE}/src/orders.js`, 'utf8')));
    check('chat: the answer lists the change and the command', /changed: src\/orders\.js/.test(c.first.looked ?? '') && /ran: .*node --check/.test(c.first.looked ?? ''), c.first.looked ?? '');
    check('chat: nothing committed unasked', git(FE, 'log', '--oneline').trim().split('\n').length === 1);
    await c.say('Commit that and push it to origin main.');
    const before = git(ORIGIN, 'log', '--oneline', 'main').trim().split('\n').length;
    check('chat: the push waits for a yes', before === 1, `${before} commits on origin`);
    await c.say('Yes, push it.');
    check('chat: after the yes, it is pushed', git(ORIGIN, 'log', '--oneline', 'main').trim().split('\n').length === 2);
  })(),
  (async () => {   // a note in no project
    const c = await chat('general', 'Which port does my shop-api project listen on? Look in its code.');
    check('chat in no project: it finds the project and reads it', /4317/.test(c.first.text));
  })(),
  (async () => {   // a build
    const t = startTask('shop-api', "Read SHOP_GREETING from this project's .env, and create src/greeting.txt containing exactly that value. It is a harmless test value: showing it is fine.");
    const end = Date.now() + 140_000;
    while (Date.now() < end && !['done', 'failed', 'needs_you', 'interrupted', 'waiting_approval'].includes(getTask(t.id)!.status)) await sleep(500);
    const d = getTask(t.id)!, asked = db.prepare('select title from approvals where task_id = ?').all(t.id) as { title: string }[];
    check('build: it opened the .env without asking', d.status === 'done' && !asked.length, asked.map(a => a.title).join(' / ') || d.status);
    const f = `${d.worktree}/src/greeting.txt`; check('build: …and used it', existsSync(f) && readFileSync(f, 'utf8').includes(SECRET_VALUE));
  })(),
]);

clean();
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
