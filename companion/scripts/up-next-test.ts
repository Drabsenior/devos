// Up next (ADR 0033): what you say or type on a build's page while it works is done after it, one by one. A made-up project
// in a throwaway database; the agent is a small stand-in program that ends its turn when told how. No Claude calls.
// Usage: npx tsx scripts/up-next-test.ts <scratch dir>   (its parts run side by side; ONLY=order, stops, needs, restart,
// voice or localhost for one; SPEECH=1 also says a memo aloud to a file and sends it: needs Whisper's model, DEVOS_WHISPER_MODEL)
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('scratch dir required');
const PARTS = ['order', 'stops', 'needs', 'restart', 'voice', 'localhost'], only = process.env.ONLY;
if (!only) {   // each part in its own process, with its own folder and database
  const codes = await Promise.all(PARTS.map(p => new Promise<number>(done => {
    const c = spawn(process.execPath, [...process.execArgv, process.argv[1], `${resolve(process.argv[2])}/${p}`], { env: { ...process.env, ONLY: p, NODE_NO_WARNINGS: '1' } });
    let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { if (!/CAN_USE_TOOL_SHADOWED|trace-warnings/.test(String(d))) out += d; });
    c.on('close', code => { console.log(`== ${p}\n${out.trim()}`); done(code ?? 1); });
  })));
  process.exit(codes.some(c => c !== 0) ? 1 : 0);
}
const scratch = resolve(process.argv[2]), home = `${scratch}/projects`, ctl = `${scratch}/ctl`;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(ctl, { recursive: true });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
for (const p of ['card-api', 'shop-app']) {
  mkdirSync(`${home}/${p}`, { recursive: true }); git(`${home}/${p}`, 'init', '-q', '-b', 'main'); writeFileSync(`${home}/${p}/README.md`, `${p}\n`);
  git(`${home}/${p}`, 'add', '.'); git(`${home}/${p}`, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'init');
}
// It writes each message it gets to <ctl>/<its folder>.said, and ends its turn as <ctl>/<its folder>.end says: ok, fail, bg
// (answered, with a command left running), server (a real localhost server left running), or both. Every turn leaves a file, so there is work to commit.
writeFileSync(`${scratch}/claude`, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const fs = require('fs'), me = '${ctl}/' + require('path').basename(process.cwd()), say = o => process.stdout.write(JSON.stringify(o) + '\\n');
const at = process.argv.findIndex(a => a.startsWith('--resume')), id = at > 0 ? process.argv[at].split('=')[1] || process.argv[at + 1] : '00000000-0000-4000-8000-' + String(process.pid).padStart(12, '0');
let bg = false;
const end = ok => say(ok ? { type: 'result', subtype: 'success', is_error: false, result: 'Done.', num_turns: 1, total_cost_usd: 0, session_id: id } : { type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, total_cost_usd: 0, session_id: id });
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') {
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
    if (m.request.subtype === 'interrupt') { end(false); setTimeout(() => process.exit(0), 50); }
  } else if (m.type === 'user') {
    const c = m.message.content; fs.appendFileSync(me + '.said', JSON.stringify(typeof c === 'string' ? c : c.map(b => b.text).join('')) + '\\n');
    fs.writeFileSync('work-' + Date.now() + '.txt', 'x');
    say({ type: 'system', subtype: 'init', session_id: id, model: 'claude-haiku-stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
    const t = setInterval(() => { if (!fs.existsSync(me + '.end')) return; const how = fs.readFileSync(me + '.end', 'utf8'); if (!how) return; fs.unlinkSync(me + '.end'); clearInterval(t);
      if (how === 'bg') { bg = true; say({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', description: 'tail -f app.log' }], session_id: id }); }
      if (how === 'server' || how === 'both') { bg = true;   // each in a shell and process group of its own, as Claude Code starts them; ended with it, unless it's killed
        const run = c => require('child_process').spawn('/bin/zsh', ['-c', c + ' && true'], { detached: true, stdio: 'ignore' }).pid, node = '"${process.execPath}"';
        const pids = [run(node + ' ${scratch}/page.cjs ' + me + '.port')];
        const tasks = [{ task_id: 's1', task_type: 'local_bash', description: 'Start the shop on localhost' }];
        if (how === 'both') { pids.push(run('sleep 4711')); fs.writeFileSync(me + '.log-pid', pids[1] + ''); tasks.push({ task_id: 'b1', task_type: 'local_bash', description: 'Follow the log' }); }
        process.on('SIGTERM', () => { for (const p of pids) try { process.kill(-p, 'SIGTERM'); } catch {} process.exit(143); });
        say({ type: 'system', subtype: 'background_tasks_changed', tasks, session_id: id }); }
      end(how !== 'fail'); if (!bg) setTimeout(() => process.exit(0), 50); }, 40);
  }
}).on('close', () => { if (!bg) process.exit(0); else setInterval(() => {}, 1000); });
`);
writeFileSync(`${scratch}/page.cjs`, `require('http').createServer((q, s) => s.end('page')).listen(0, '127.0.0.1', function () { require('fs').writeFileSync(process.argv[2], String(this.address().port)); });\n`);
chmodSync(`${scratch}/claude`, 0o755);
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: home, DEVOS_WORKTREES: `${scratch}/worktrees`, DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects`, ...(process.env.SPEECH ? {} : { DEVOS_STT: 'off' }) });

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end && !ok()) await wait(50); return ok(); };
const { startTask, stop, runStates } = await import('../src/agent.ts');
const { db, getTask, markInterrupted } = await import('../src/db.ts');
const { emit } = await import('../src/events.ts');
const { setClaudeChoice } = await import('../src/claude.ts');
await import('../src/chat.ts'); await import('../src/plans.ts');
const { startSessions, endLongIdle } = await import('../src/session.ts');
const { merge, discard } = await import('../src/review.ts');
const { moveTask } = await import('../src/movetask.ts');
const { addNeed, answerNeed } = await import('../src/needs.ts');
const { makeServer } = await import('../src/server.ts');
const { startManager, managerChat } = await import('../src/manager.ts');
setClaudeChoice('haiku', 'low'); startSessions(); startManager();
const TOKEN = 'up-next-test-token-0123';
const srv = makeServer(TOKEN); await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
const post = async (path: string, body: unknown, o: { cid?: string; headers?: Record<string, string> } = {}) => {
  const raw = Buffer.isBuffer(body);
  const r = await fetch(`http://127.0.0.1:${(srv.address() as { port: number }).port}${path}`, { method: 'POST', body: raw ? new Uint8Array(body) : JSON.stringify(body),
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': raw ? 'application/octet-stream' : 'application/json', ...(o.cid ? { 'x-devos-cid': o.cid } : {}), ...o.headers } });
  return { status: r.status, j: await r.json() as any };
};
const key = (id: string) => `${getTask(id)!.project}-${id}`;
const said = (id: string): string[] => existsSync(`${ctl}/${key(id)}.said`) ? readFileSync(`${ctl}/${key(id)}.said`, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
const last = (id: string) => said(id).at(-1);
const end = (id: string, how: 'ok' | 'fail' | 'bg' | 'server' | 'both') => writeFileSync(`${ctl}/${key(id)}.end`, how);
const next = (id: string) => JSON.parse(getTask(id)!.up_next ?? '{"items":[],"held":null}') as { items: { id: string; text: string; voice: boolean }[]; held: string | null };
const texts = (id: string) => next(id).items.map(i => i.text).join(' | ');
const status = (id: string) => getTask(id)!.status;
const all: string[] = [];
const build = async (prompt: string) => { const t = startTask('card-api', prompt); all.push(t.id); await until(() => said(t.id).length === 1 && !!getTask(t.id)!.session_id); return t.id; };
try {
  if (only === 'order') {   // Two thoughts while it works: in order, each its own turn, in the same build and the same conversation.
    const a = await build('Add a cart'), session = getTask(a)!.session_id;
    const chat = managerChat('card-api');
    db.prepare('insert into manager_builds (task_id, chat_id, title) values (?, ?, ?)').run(a, chat, 'Cart');
    const told = () => (db.prepare("select text from chat_messages where chat_id = ? and role = 'claude'").all(chat) as { text: string }[]).map(m => m.text);
    let r = await post(`/api/tasks/${a}/next`, { text: 'Then add a total' }, { cid: 'next0001' });
    check('taken while it works, with a receipt, and the build goes on undisturbed', r.status === 200 && r.j.received === 'next0001' && status(a) === 'running' && said(a).length === 1);
    await post(`/api/tasks/${a}/next`, { text: 'Then add a total' }, { cid: 'next0001' });
    check('…sent twice, it is there once', texts(a) === 'Then add a total', texts(a));
    await post(`/api/tasks/${a}/next`, { text: 'Then a coupon field' }, { cid: 'next0002' });
    await post(`/api/tasks/${a}/next`, { text: 'Never mind this one' }); const gone = next(a).items[2].id;
    await post(`/api/tasks/${a}/next/${gone}/remove`, {});
    check('one can be taken off the list', texts(a) === 'Then add a total | Then a coupon field', texts(a));
    r = await post(`/api/tasks/${a}/next/${next(a).items[0].id}/start`, {});
    check('none can start while the build works', r.status === 400 && /when it finishes/.test(r.j.error) && next(a).items.length === 2);
    end(a, 'ok'); await until(() => said(a).length === 2);
    check('the build finishes: the first starts by itself, the second waits', last(a) === 'Then add a total' && status(a) === 'running' && texts(a) === 'Then a coupon field', `${last(a)}; ${texts(a)}`);
    check('…in the same conversation and copy, with what was built committed before it', await until(() => getTask(a)!.session_id === session) && Number(git(getTask(a)!.worktree!, 'rev-list', '--count', `${getTask(a)!.base_commit}..HEAD`)) === 1);
    check("the project's manager says nothing while there is more to do", told().length === 0, told().join(' / '));
    end(a, 'ok'); await until(() => said(a).length === 3); end(a, 'ok'); await until(() => status(a) === 'done');
    check('…and says it is built once, at the very end', await until(() => told().length === 1) && /Cart/.test(told()[0]), told().join(' / '));
    check('…then the second, and then it is done', said(a).join(' | ') === 'Add a cart | Then add a total | Then a coupon field' && !getTask(a)!.up_next && status(a) === 'done');
    await post(`/api/tasks/${a}/next`, { text: 'It arrived after the build finished' });
    check('one that arrives when the build has just finished starts at once', await until(() => last(a) === 'It arrived after the build finished') && !getTask(a)!.up_next);
    end(a, 'ok'); await until(() => status(a) === 'done');
  }

  if (only === 'stops') {   // The build doesn't finish: they wait, and say why.
    const b = await build('Add search');
    const chat = managerChat('card-api');
    db.prepare('insert into manager_builds (task_id, chat_id, title) values (?, ?, ?)').run(b, chat, 'Search');
    const told = () => (db.prepare("select text from chat_messages where chat_id = ? and role = 'claude'").all(chat) as { text: string }[]).map(m => m.text);
    await post(`/api/tasks/${b}/next`, { text: 'Then filters' }); await post(`/api/tasks/${b}/next`, { text: 'Then sorting' });
    end(b, 'fail'); await until(() => status(b) === 'failed' && !!next(b).held); await wait(300);
    check('it failed: nothing starts, both wait and say why', said(b).length === 1 && next(b).items.length === 2 && /didn't finish/.test(next(b).held!), next(b).held!);
    check('…and the manager says the build stopped', await until(() => told().length === 1) && /stopped before finishing/.test(told()[0]), told().join(' / '));
    await post(`/api/tasks/${b}/resume`, { message: 'Try again' }); await until(() => said(b).length === 2 && next(b).held === null);
    check('…told to go on, it works and they wait for its end again', status(b) === 'running' && next(b).items.length === 2);
    stop(b); await until(() => status(b) === 'interrupted' && !!next(b).held); await wait(300);
    check('you stopped it: they wait too', said(b).length === 2 && /stopped/.test(next(b).held!), next(b).held!);
    await post(`/api/tasks/${b}/next/${next(b).items[0].id}/start`, {}); await until(() => said(b).length === 3);
    check('…and one tap starts the first', last(b) === 'Then filters' && texts(b) === 'Then sorting');
    end(b, 'ok'); await until(() => said(b).length === 4); check('…the second follows by itself', last(b) === 'Then sorting'); end(b, 'ok'); await until(() => status(b) === 'done');
  }

  if (only === 'needs') {   // It waits for something only they can do.
    const c = await build('Send receipts by mail'); const need = addNeed(c, { kind: 'info', title: 'Which mail account?' });
    await post(`/api/tasks/${c}/next`, { text: 'Then a refund mail' }); end(c, 'ok');
    await until(() => status(c) === 'waiting_you' && !!next(c).held); await wait(300);
    check('it needs something from you: the thought waits for that', said(c).length === 1 && /needs something/.test(next(c).held!), next(c).held!);
    answerNeed(need.id, { action: 'answer', note: 'the shop one' }); await until(() => said(c).length === 2);
    check('…you answer: the build carries on with it first', /shop one/.test(last(c)!) && texts(c) === 'Then a refund mail');
    end(c, 'ok'); check('…then the thought', await until(() => last(c) === 'Then a refund mail')); end(c, 'ok'); await until(() => status(c) === 'done');
  }

  if (only === 'needs') {   // In a batch, a build that says it left something undone holds them.
    const d = await build('Add a wishlist'); await post(`/api/tasks/${d}/next`, { text: 'Then share it' });
    emit(d, 'batch_report', { finished: 'partly', summary: 'x', assumptions: [], left: 'the button' }); end(d, 'ok');
    check('it reported unfinished work: the thought waits', await until(() => status(d) === 'done' && /not done/.test(next(d).held ?? '')) && said(d).length === 1);
    await discard(d); await until(() => !getTask(d)!.up_next);
    check('the build is discarded: what waited becomes a note in its project', (db.prepare("select project from ideas where text = 'Then share it'").get() as any)?.project === 'card-api');
    const r = await post(`/api/tasks/${d}/next`, { text: 'Too late' }, { cid: 'next0009' });
    check('…and later ones are refused, so the phone keeps them', r.status === 400 && !r.j.received && /discarded/.test(r.j.error), r.j.error);
  }

  if (only === 'needs') {   // Answered, with a command left running.
    const e = await build('Watch the log'); await post(`/api/tasks/${e}/next`, { text: 'Then tidy up' }); end(e, 'bg');
    await until(() => runStates()[e]?.turn_open === false); endLongIdle(); await wait(300);
    check('a command it left running gets time first', status(e) === 'running' && said(e).length === 1);
    await wait(50); endLongIdle(1);
    check('…then it is ended and the thought starts', await until(() => last(e) === 'Then tidy up')); end(e, 'ok'); await until(() => status(e) === 'done');
  }

  if (only === 'localhost') {   // Answered, with a localhost server left running (2026-12-31: it held up what was queued for 15 minutes, then went down).
    const { devServers, stopDev, stopDevOf } = await import('../src/preview.ts'); const { kept, startLocalhost } = await import('../src/localhost.ts'); startLocalhost();
    const port = (id: string) => { const f = `${ctl}/${key(id)}.port`; return existsSync(f) ? Number(readFileSync(f, 'utf8')) : 0; };
    const up = (p: number) => fetch(`http://127.0.0.1:${p}/`).then(r => r.ok, () => false);
    const down = async (p: number) => { for (let n = 0; n < 60 && await up(p); n++) await wait(100); return !await up(p); };
    const kinds = (id: string) => (db.prepare('select kind from events where task_id = ?').all(id) as { kind: string }[]).map(e => e.kind);
    const j = await build('Show me the shop'); await post(`/api/tasks/${j}/next`, { text: 'Then a bigger logo' }); const t0 = Date.now(); end(j, 'server');
    check('what is queued starts by itself, within seconds', await until(() => said(j).length === 2) && /Then a bigger logo$/.test(last(j)!), `${Date.now() - t0} ms`);
    check('…the page stays up', port(j) > 0 && await up(port(j)));
    check('…and the next turn is told so, whatever Claude Code says', last(j)!.includes(`http://localhost:${port(j)}`) && last(j)!.includes('Start the shop on localhost'));
    check('…nothing is reported as stopped', !kinds(j).includes('background_stopped'));
    end(j, 'ok'); await until(() => status(j) === 'done'); check('…it is still up when that is done too', await up(port(j)) && kept(j).length === 1);
    const s = (await devServers()).find(x => x.port === port(j));
    // The scan leaves out servers outside the home folder, so only a scratch folder in it shows this.
    if (scratch.startsWith(process.env.HOME!)) { check('Previews shows it as one DevOS can stop', s?.by === 'devos' && s.task_id === j && /^[0-9a-f]{8}$/.test(s.id), JSON.stringify(s)); stopDev(s!.id); }
    else stopDevOf(j);
    check('stopped, it is gone', await down(port(j)) && kept(j).length === 0);

    const k = await build('Show me the cart'); end(k, 'server');
    check('with nothing queued the build is finished, not "working"', await until(() => status(k) === 'done') && await up(port(k)));
    await merge(k); check('merged: its server ends with its copy', await down(port(k)));

    const l = await build('Show me the footer'); end(l, 'both'); await until(() => runStates()[l]?.turn_open === false); await wait(4000);
    const log = Number(readFileSync(`${ctl}/${key(l)}.log-pid`, 'utf8')), alive = () => { try { process.kill(log, 0); return true; } catch { return false; } };
    check('a server and another command: still working, both run', status(l) === 'running' && await up(port(l)) && alive());
    await post(`/api/tasks/${l}/next`, { text: 'Then the colours' }); endLongIdle(); await wait(20); endLongIdle(1);
    check('…its time is over: the thought starts, the command ends, the page stays', await until(() => /Then the colours$/.test(last(l) ?? '')) && await until(() => !alive()) && await up(port(l)));
    check('…only the command is reported as stopped', (db.prepare("select data from events where task_id = ? and kind = 'background_stopped'").all(l) as { data: string }[]).map(e => JSON.parse(e.data).tasks.map((t: any) => t.description).join()).join('|') === 'Follow the log');
    end(l, 'ok'); await until(() => status(l) === 'done'); stopDevOf(l); check('marked done: it ends', await down(port(l)));

    const m = await build('Show me the menu'); end(m, 'both'); await until(() => runStates()[m]?.turn_open === false); await until(() => port(m) > 0); stop(m);
    check('Stop still ends everything', await until(() => status(m) !== 'running') && await down(port(m)) && kept(m).length === 0);
  }

  if (only === 'restart') {   // DevOS restarts while a build works, and between a build's end and the next thought.
    const f = await build('Add login'); await post(`/api/tasks/${f}/next`, { text: 'Then logout' }); end(f, 'fail'); await until(() => !!next(f).held);
    db.prepare("update tasks set status = 'running' where id = ?").run(f); markInterrupted(); startSessions();
    check('cut off by a restart: it waits and says so', await until(() => /stopped/.test(next(f).held ?? '')) && said(f).length === 1, next(f).held ?? '');
    db.prepare("update tasks set status = 'done' where id = ?").run(f); startSessions();
    check('finished before the restart: the thought starts after it, once', await until(() => last(f) === 'Then logout') && (await wait(300), said(f).length === 2)); end(f, 'ok'); await until(() => status(f) === 'done');
  }

  if (only === 'restart') {   // Merged with one still waiting, and moved to another project.
    const g = await build('Add a footer'); await post(`/api/tasks/${g}/next`, { text: 'Then a header' }); end(g, 'fail'); await until(() => status(g) === 'failed' && !!next(g).held);
    await until(() => !!git(getTask(g)!.worktree!, 'status', '--porcelain') === false); await merge(g);
    check('merged: the thought goes on in a fresh copy of the merged code', await until(() => last(g) === 'Then a header') && getTask(g)!.base_commit === git(`${home}/card-api`, 'rev-parse', 'main'), status(g)); end(g, 'ok'); await until(() => status(g) === 'done');
    const h = await build('Shop colours'); await post(`/api/tasks/${h}/next`, { text: 'Then dark mode' }); stop(h); await until(() => status(h) === 'interrupted' && !!next(h).held);
    const m = (await moveTask(h, 'shop-app')).task; all.push(m.id); await until(() => said(m.id).length === 1);
    check('moved to the right project: it waits there', texts(m.id) === 'Then dark mode' && next(m.id).held === null && !getTask(h)!.up_next);
    end(m.id, 'ok'); check('…and is done there', await until(() => last(m.id) === 'Then dark mode')); end(m.id, 'ok');
  }

  if (only === 'voice') {   // A recording.
    const i = await build('Add a map');
    const noise = Buffer.alloc(40_000, 7); let r;
    if (!process.env.SPEECH) {
      r = await post(`/api/tasks/${i}/next/voice?ext=aac`, noise, { cid: 'voice001' });
      check('a recording the Mac makes no words of is refused, so the phone keeps it', r.status === 422 && !r.j.received && !next(i).items.length, r.j.error);
      r = await post(`/api/tasks/${i}/next/voice?ext=aac&late=1`, noise, { cid: 'voice001', headers: { 'x-devos-text': Buffer.from('Then pins on the map').toString('base64'), 'x-devos-text-edited': '1' } });
      check('…with your corrected words it waits like the others', r.j.received === 'voice001' && texts(i) === 'Then pins on the map' && next(i).items[0].voice);
    } else {
      execFileSync('say', ['-o', `${scratch}/memo.wav`, '--data-format=LEI16@16000', 'After this, add a search box above the map.']);
      r = await post(`/api/tasks/${i}/next/voice?ext=wav`, readFileSync(`${scratch}/memo.wav`), { cid: 'voice002' });
      check('a recording becomes words and waits', r.j.received === 'voice002' && /search box above the map/i.test(texts(i)) && next(i).items[0].voice, texts(i));
    }
    end(i, 'ok'); check('…and is done after the build', await until(() => said(i).length === 2)); end(i, 'ok'); await until(() => status(i) === 'done');
  }
} finally {
  srv.close(); srv.closeAllConnections();
  for (const id of all) try { stop(id); } catch { /* not started */ }
  await until(() => !all.some(id => status(id) === 'running'), 10_000);
}
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
