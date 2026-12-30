// A build started in the wrong project, moved to the right one (2026-12-27). Made-up projects in a throwaway database;
// the agent is a small stand-in program that waits until it's stopped. No Claude calls.
// Usage: npx tsx scripts/move-task-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]);
const home = `${homedir()}/devos-spike-sandbox/move-task-test-${process.pid}`;   // "your folder" has to be in the home folder
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
for (const p of ['card-api', 'shop-app', 'web-app']) {
  mkdirSync(`${home}/${p}`, { recursive: true }); git(`${home}/${p}`, 'init', '-q', '-b', 'main'); writeFileSync(`${home}/${p}/README.md`, `${p}\n`);
  git(`${home}/${p}`, 'add', '.'); git(`${home}/${p}`, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'init');
}
writeFileSync(`${scratch}/claude`, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const say = o => process.stdout.write(JSON.stringify(o) + '\\n'), id = 's' + process.pid;
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') {
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
    if (m.request.subtype === 'interrupt') { say({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, total_cost_usd: 0, session_id: id }); setTimeout(() => process.exit(0), 50); }
  } else if (m.type === 'user') say({ type: 'system', subtype: 'init', session_id: id, model: 'claude-haiku-stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
}).on('close', () => process.exit(0));
`);
chmodSync(`${scratch}/claude`, 0o755);
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: home, DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects`, DEVOS_MAX_TASKS: '8' });

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const until = async (ok: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end && !ok()) await new Promise(r => setTimeout(r, 100)); return ok(); };
// Several stand-in builds are left running: room for all of them, whatever this Mac is doing (waiting is capacity-test.ts's).
(await import('../src/capacity.ts')).setReadings(() => ({ pressure: 1, free_pct: 70, segments_pct: 12, load: 2 }));
const { startTask, startInFolder, stop } = await import('../src/agent.ts');
const { alsoOf, db, getTask, now } = await import('../src/db.ts');
const { createIdea, ideaToTask, getIdea, updateIdea, startIdeas } = await import('../src/ideas.ts');
const { setClaudeChoice } = await import('../src/claude.ts');
const { linkFolder } = await import('../src/folders.ts');
await import('../src/chat.ts'); await import('../src/plans.ts');
const { moveTask } = await import('../src/movetask.ts');
setClaudeChoice('haiku', 'low'); startIdeas();
for (const p of ['card-api', 'shop-app', 'web-app']) try { linkFolder(p, `${home}/${p}`, true); } catch { /* found by itself in the projects folder */ }
const refused = async (f: () => Promise<unknown>) => { try { await f(); return ''; } catch (e) { return (e as Error).message; } };
const stopped = async (id: string) => { await until(() => !!getTask(id)!.session_id); stop(id); return until(() => getTask(id)!.status === 'interrupted'); };
const all: string[] = []; const track = <T extends { id: string }>(t: T) => { all.push(t.id); return t; };
try {
  // 1. In your folder, from a memo: what happened on 2026-12-27.
  const a = track(startInFolder('card-api', 'Why can tasks not run in the shop app?'));
  db.prepare("insert into inbox (id, text, source, status, task_id, created_at, updated_at) values ('aaaa0001', 'x', 'voice', 'sent', ?, ?, ?)").run(a.id, now(), now());
  check('a running build is not moved: stop it first', /stop it first/.test(await refused(() => moveTask(a.id, 'shop-app'))));
  check('it stops', await stopped(a.id), getTask(a.id)!.status);
  const no = await refused(() => moveTask(a.id, 'no-such'));
  check('a project tasks can\'t work in is refused, and nothing changed', /Tasks can work here/.test(no) && getTask(a.id)!.status === 'interrupted' && !getTask(a.id)!.moved_to, no);
  const [m, twice] = await Promise.all([moveTask(a.id, 'shop-app'), refused(() => moveTask(a.id, 'shop-app'))]); track(m.task);
  check('moved: it runs in the right project\'s folder, with the same words', m.task.project === 'shop-app' && m.task.folder === `${home}/shop-app` && m.task.prompt === a.prompt, `${m.task.status}`);
  check('…the old one is out of the lists and says where it went', getTask(a.id)!.status === 'discarded' && getTask(a.id)!.moved_to === 'shop-app');
  check('…tapping twice starts it once', /already moved/.test(twice), twice);
  check('…its memo leads to the new one', (db.prepare("select task_id from inbox where id = 'aaaa0001'").get() as any).task_id === m.task.id);
  check('…the new one can be stopped', await stopped(m.task.id));

  // 2. A note's build in its own copy, with nothing changed yet.
  const note = createIdea({ project: 'card-api', text: 'Show the total in the cart', title: 'Cart total', urgency: 'week' } as any) as any;
  const b = track(ideaToTask(note.id).task); await stopped(b.id);
  db.prepare("update tasks set prompt = prompt || ? where id = ?").run('\n\nWhat the note refers to (found by DevOS from its words; read these first):\n- src/card.ts', b.id);
  db.prepare("insert into events (task_id, kind, data, at) values (?, 'resumed', ?, ?)").run(b.id, JSON.stringify({ message: 'With the tax in it', auto: false }), now());
  const n = await moveTask(b.id, 'shop-app'); track(n.task);
  check('a build in its own copy starts in a copy of the right project', !n.task.folder && existsSync(`${n.task.worktree}/README.md`) && git(n.task.worktree!, 'show', 'HEAD:README.md') === 'shop-app');
  check('…the empty copy and branch in the wrong project are gone', !n.kept && !existsSync(b.worktree ?? getTask(b.id)!.worktree!) && git(`${home}/card-api`, 'branch', '--list', 'devos/*') === '');
  const i = getIdea(note.id)!;
  check('…its note came along and shows the new build', i.project === 'shop-app' && i.task_id === n.task.id && i.status === 'building', `${i.project} ${i.status}`);
  check('…with what was added since, without the old project\'s files', n.task.prompt.includes('With the tax in it') && !n.task.prompt.includes('src/card.ts'));
  await stopped(n.task.id);

  // 3. Work in the old copy is never thrown away.
  const c = track(startTask('card-api', 'Add a page')); await stopped(c.id);
  writeFileSync(`${getTask(c.id)!.worktree}/page.txt`, 'work\n');
  const k = await moveTask(c.id, 'shop-app', 'folder'); track(k.task);
  check('a copy with work in it is kept, stopped', k.kept && getTask(c.id)!.status === 'interrupted' && existsSync(`${getTask(c.id)!.worktree}/page.txt`) && getTask(c.id)!.moved_to === 'shop-app');
  check('…and it can start in your folder instead', k.task.folder === `${home}/shop-app`);

  // 4. The folder is busy: nothing moves; its own copy works.
  const d = track(startInFolder('card-api', 'Another')); await stopped(d.id);
  const busy = await refused(() => moveTask(d.id, 'shop-app'));
  check('the other folder is busy: refused, still stopped where it was', /already working in this folder/.test(busy) && getTask(d.id)!.status === 'interrupted' && !getTask(d.id)!.moved_to);
  const e = await moveTask(d.id, 'shop-app', 'copy'); track(e.task);
  check('…its own copy works', !!e.task.worktree && e.task.project === 'shop-app');

  // 5. Queued: it only changes project.
  const q = track(startTask('card-api', 'Later', true)); const qm = await moveTask(q.id, 'shop-app');
  check('a queued one changes project and stays queued', qm.task.id === q.id && qm.task.project === 'shop-app' && qm.task.status === 'queued');

  // 6. Moving the note instead of its stopped build: "Build" then starts in the new project.
  const other = createIdea({ project: 'card-api', text: 'Dark mode', title: 'Dark mode', urgency: 'week' } as any) as any;
  const f = track(ideaToTask(other.id).task); await stopped(f.id); updateIdea(other.id, { project: 'shop-app' });
  check('a moved note lets go of its stopped build in the old project', getIdea(other.id)!.status === 'idea' && !getIdea(other.id)!.task_id);
  const g = track(ideaToTask(other.id).task);
  check('…and builds in the new one', g.project === 'shop-app');

  // 7. "Your folder" is busy (2026-12-28): the phone hears why by a code, and the same request goes again for its own copy.
  const { makeServer } = await import('../src/server.ts');
  const srv = makeServer('move-task-test-token-0123'); await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  try {
    const post = async (path: string, body: unknown, cid?: string) => {
      const r = await fetch(`http://127.0.0.1:${(srv.address() as { port: number }).port}${path}`, { method: 'POST', headers: { authorization: 'Bearer move-task-test-token-0123', 'content-type': 'application/json', ...(cid ? { 'x-devos-cid': cid } : {}) }, body: JSON.stringify(body) });
      return { status: r.status, j: await r.json() as any };
    };
    const words = { project: 'shop-app', prompt: 'A second task beside the first' };
    let r = await post('/api/tasks', { ...words, where: 'folder' }, 'busy0001');
    check('a busy folder is refused with its code', r.status === 400 && r.j.code === 'folder_busy' && !r.j.received, r.j.error);
    r = await post('/api/tasks', words, 'busy0001'); track(r.j.task);
    check('…the same task then starts in its own copy, beside the running one', r.status === 201 && r.j.received === 'busy0001' && !!r.j.task.worktree && !r.j.task.folder && getTask(k.task.id)!.status === 'running');
    db.prepare("insert into inbox (id, text, source, status, created_at, updated_at) values ('aaaa0002', 'From a memo', 'voice', 'new', ?, ?)").run(now(), now());
    r = await post('/api/inbox/aaaa0002/act', { action: 'start', project: 'shop-app', where: 'folder' });
    check('a memo too, and it is still there to start', r.j.code === 'folder_busy' && (db.prepare("select status from inbox where id = 'aaaa0002'").get() as any).status === 'new');
    r = await post('/api/inbox/aaaa0002/act', { action: 'start', project: 'shop-app', where: 'copy' }); track({ id: r.j.item.task_id });
    check('…then in its own copy', !!getTask(r.j.item.task_id)!.worktree);
    r = await post('/api/tasks', { project: 'no-such', prompt: 'x' });
    check('other refusals carry no code', r.status === 400 && !r.j.code);
  } finally { srv.close(); srv.closeAllConnections(); }

  // 8. A build across several projects (ADR 0038): only the wrong project is replaced.
  const names = (t: any) => [t.project, ...alsoOf(t).map(c => c.project)].join(' + ');
  const list = (p: string) => `Totals\n\nThis note was merged from notes in several projects, and is one task across all of them. Make the changes each project needs:\n- ${p} (the developer's checkout: ${home}/${p}): from "Totals"\n- web-app (the developer's checkout: ${home}/web-app): from "Total page"`;
  const s = track(startTask('card-api', list('card-api'), false, ['web-app'])); await stopped(s.id);
  const sf = await refused(() => moveTask(s.id, 'shop-app', 'folder'));
  check('several projects: not into your folder, and nothing changed', /its own copy of each/.test(sf) && !getTask(s.id)!.moved_to, sf);
  const sm = track((await moveTask(s.id, 'shop-app')).task);
  check('…moved, it still works in the other project, in a copy of each', names(sm) === 'shop-app + web-app' && [sm.worktree, ...alsoOf(sm).map(x => x.worktree)].every(w => !!w && existsSync(w)), names(sm));
  check('…its words name the new project and its folder', sm.prompt === list('shop-app'), sm.prompt.slice(-220));
  check('…and the old copies are gone from both', git(`${home}/card-api`, 'branch', '--list', s.branch!) === '' && git(`${home}/web-app`, 'branch', '--list', s.branch!) === '');
  const u = track(startTask('card-api', list('card-api'), true, ['web-app', 'shop-app']));
  const um = (await moveTask(u.id, 'shop-app')).task;
  check('…queued, moved to a project it has already: there once', names(um) === 'shop-app + web-app' && um.status === 'queued', names(um));
} finally {
  for (const id of all) try { stop(id); } catch { /* not started */ }
  await until(() => !all.some(id => getTask(id)!.status === 'running'), 10_000);
  rmSync(home, { recursive: true, force: true });
}
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
