// Notes merged by hand, and the one build that then works in several projects (ADR 0038), on their own data and made-up
// repositories. No Claude calls: a small stand-in speaks Claude Code's protocol, writes the merged plan and changes a
// file in every folder the build is given. Checked: merging picked notes over the API (and what can't be merged),
// unmerging, moving, the build's copies and instructions, one review of all of them, a merge that takes all or nothing,
// a follow-up after the merge, discard, and a merged note in a batch.
// Usage: npx tsx scripts/merge-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AddressInfo } from 'node:net';

if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]);
rmSync(scratch, { recursive: true, force: true });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const repo = (p: string) => `${scratch}/projects/${p}`;
for (const p of ['shop-web', 'shop-app']) {
  mkdirSync(repo(p), { recursive: true });
  git(repo(p), 'init', '-q', '-b', 'main'); git(repo(p), 'config', 'user.name', 'T'); git(repo(p), 'config', 'user.email', 't@localhost');
  writeFileSync(`${repo(p)}/README.md`, `${p}\n`); writeFileSync(`${repo(p)}/CLAUDE.md`, `The rules of ${p}.\n`);
  git(repo(p), 'add', '.'); git(repo(p), 'commit', '-q', '-m', 'init');
}
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE: `${scratch}/claude`,
  DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects`, DEVOS_QUIET: '0-24', DEVOS_BATCH_TICK_MS: '400' });

// ---- The stand-in for Claude Code ----
writeFileSync(`${scratch}/claude`, `#!${process.execPath}
const fs = require('fs'), S = ${JSON.stringify(scratch)};
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const all = n => process.argv.flatMap((a, i) => a === n ? [process.argv[i + 1]] : a.startsWith(n + '=') ? [a.slice(n.length + 1)] : []);
const say = o => process.stdout.write(JSON.stringify(o) + '\\n'), sleep = ms => new Promise(r => setTimeout(r, ms));
const log = o => fs.appendFileSync(S + '/log.jsonl', JSON.stringify(o) + '\\n');
const session = all('--resume')[0] || 's' + process.pid + Date.now();
let init = {};
const end = (result, more = {}) => say({ type: 'result', subtype: 'success', is_error: false, result, num_turns: 1, total_cost_usd: 0, session_id: session, ...more });
async function turn(prompt) {
  say({ type: 'system', subtype: 'init', session_id: session, model: 'claude-haiku-stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
  if (prompt.startsWith('Note 1 (')) {                               // writing a merged plan
    log({ plan: prompt }); await sleep(Number(process.env.SLOW ?? (prompt.includes('SLOW') ? 1500 : 50)));
    if (prompt.includes('NOTHING')) return end('I could not.');
    return end('ok', { structured_output: { title: 'Round the totals everywhere', text: 'Round totals.\\n- In shop-web: the cart.\\n- In shop-app: the receipt.' } });
  }
  if (prompt.includes('give the questions')) { log({ read: prompt }); return end('<questions>{"understood":"Rounding","questions":[]}</questions>'); }
  const dirs = [process.cwd(), ...all('--add-dir')];
  log({ build: prompt, dirs, system: JSON.stringify(init), argv: process.argv.join(' ') });
  const stamp = String(Date.now());
  for (const d of dirs) if (!prompt.includes('ONLY-SECOND') || d !== dirs[0]) fs.writeFileSync(d + '/change-' + stamp + '.txt', 'work\\n');
  end('Done');
}
let buf = ''; process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) on(JSON.parse(line)); } });
process.stdin.on('end', () => process.exit(0));
function on(m) {
  if (m.type === 'control_request') {
    if (m.request.subtype === 'initialize') init = m.request;
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: m.request.subtype === 'initialize' ? { commands: [], models: [], agents: [], output_style: 'default', available_output_styles: [], account: {} } : {} } });
    return;
  }
  if (m.type === 'user') { const c = m.message.content; void turn(typeof c === 'string' ? c : c.map(b => b.text || '').join('\\n')); }
}
`);
chmodSync(`${scratch}/claude`, 0o755);
const log = () => existsSync(`${scratch}/log.jsonl`) ? readFileSync(`${scratch}/log.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
const lastBuild = () => log().filter(l => l.build).at(-1);

const { db, getTask } = await import('../src/db.ts');
await (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low');
const ideas = await import('../src/ideas.ts');
await import('../src/inbox.ts');
const { mergeNotes, mergePlan, unmergePlan, listPlans, applyFound, mainProject } = await import('../src/plans.ts');
const { changes, merge, discard, reconcileMerged } = await import('../src/review.ts');
const { resume } = await import('../src/agent.ts');
const { open, search } = await import('../src/knowledge.ts');
const { setBypass } = await import('../src/folders.ts');
const batch = await import('../src/batch.ts');
const cap = await import('../src/capacity.ts');
const { makeServer } = await import('../src/server.ts');
ideas.startIdeas(); batch.startBatches(); setBypass('shop-web', false); setBypass('shop-app', false);
cap.setReadings(() => ({ pressure: 1, free_pct: 70, segments_pct: 12, load: 1 }));

let failed = 0, count = 0;
const check = (n: string, ok: boolean, d: unknown = '') => { count++; if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d !== '' && d !== undefined ? ` (${typeof d === 'string' ? d : JSON.stringify(d)})` : ''}`); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (f()) return true; return f(); };
const why = async (f: () => unknown) => { try { await f(); return ''; } catch (e) { return (e as Error).message; } };
const add = (project: string, text: string, extra: object = {}) => ideas.createIdea({ project, text, urgency: 'month', ...extra }).id;
const row = (id: string) => db.prepare('select * from ideas where id = ?').get(id) as any;
const listed = () => ideas.listIdeas().map(i => i.id);
const copy = (t: string, p: string) => `${scratch}/projects/.devos-worktrees/${p}-${t}`;
const finished = (t: string) => until(() => getTask(t)!.status === 'done');
const changed = (p: string) => git(repo(p), 'ls-files').split('\n').filter(f => f.startsWith('change-')).length;

const token = 't'.repeat(32), server = makeServer(token); await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const api = async (path: string, body?: unknown) => { const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json() as any }; };

// ---- Merging ----
ideas.addIdeaProject('no-code');
const web = add('shop-web', 'The cart total shows three decimals: round it'), app = add('shop-app', 'The receipt total needs the same rounding'),
  app2 = add('shop-app', 'Round the tip too'), idea = add('no-code', 'Ask the accountant how to round'), rem = add('general', 'Pay the rent', { kind: 'reminder' });
ideas.updateIdea(app, { priority: 'today' }); ideas.updateIdea(app2, { due_at: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) });
ideas.updateIdea(web, { due_at: new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10) });

check('the merged note goes where the code is, then where most notes are', mainProject([{ project: 'no-code' }, { project: 'no-code' }, { project: 'shop-web' }]) === 'shop-web'
  && mainProject([{ project: 'shop-web' }, { project: 'shop-app' }, { project: 'shop-app' }]) === 'shop-app' && mainProject([{ project: 'general' }, { project: 'no-code' }]) === 'no-code');
check('one note, or one note twice, is nothing to merge', /two/.test(await why(() => mergeNotes([web]))) && /two/.test(await why(() => mergeNotes([web, web]))));
check('a reminder and a deleted note are refused', /reminder/.test(await why(() => mergeNotes([web, rem]))) && /deleted/.test(await why(() => mergeNotes([web, 'ffffffff']))));
const built = add('shop-web', 'Already done'); ideas.updateIdea(built, { status: 'built' });
const no = await api('/api/plans/merge', { ids: [web, built] });
check('a built note is refused, and the phone is told why', no.status === 422 && /built already/.test(no.json.error), no.json.error);
const nothing = add('shop-web', 'NOTHING comes back for this');
check('when no plan comes back, the notes stay as they were', !!(await why(() => mergeNotes([nothing, web]))) && row(web).merged_into === null && row(nothing).merged_into === null);
const slow = add('shop-web', 'SLOW one'), slow2 = add('shop-web', 'another');
const first = mergeNotes([slow, slow2]); const second = await why(() => mergeNotes([slow, slow2]));
ideas.updateIdea(slow2, { status: 'dropped' });
check('a second tap while it writes is refused, and a note changed meanwhile stops it', /already/.test(second) && /changed/.test(await why(() => first)) && row(slow).merged_into === null, second);

applyFound([row(app), row(app2)], { groups: [{ ids: [app, app2], title: 'Totals', why: 'x' }] });
const res = await api('/api/plans/merge', { ids: [web, app, app2, idea] });
const plan = res.json.idea;
check('picked notes of several projects become one plan over the API', res.status === 200 && plan.kind === 'plan' && plan.project === 'shop-app', res.json.error ?? plan.project);
check('it knows the other projects with code (not the notes-only one)', JSON.stringify(plan.also_projects) === '["shop-web"]', plan.also_projects);
check('Claude is told which project each note is from', /project shop-web/.test(log().filter(l => l.plan).at(-1).plan) && /project no-code/.test(log().filter(l => l.plan).at(-1).plan));
check('the notes are hidden, not deleted, and the plan says what it came from', [web, app, app2, idea].every(i => row(i).merged_into === plan.id && !listed().includes(i)) && plan.merged_from.length === 4 && plan.merged_from.some((n: any) => n.project === 'shop-web'));
check('it keeps the highest priority and the earliest due date', plan.priority === 'today' && plan.due_at === row(app2).due_at, [plan.priority, plan.due_at]);
check('a suggestion holding one of them goes', listPlans().plans.length === 0);

unmergePlan(plan.id);
check('Unmerge brings every note back to its own project', [web, app, app2, idea].every(i => listed().includes(i)) && row(web).project === 'shop-web' && !row(plan.id));

// The merge DevOS suggests goes the same way.
const s1 = add('shop-app', 'Receipt logo'), s2 = add('shop-app', 'Receipt footer');
applyFound([row(s1), row(s2)], { groups: [{ ids: [s1, s2], title: 'Receipt', why: 'x' }] });
const suggestion = listPlans().plans[0].id, taken = (await mergePlan(suggestion)).idea;
const kept = () => (db.prepare('select status, merged_idea from plan_merges where id = ?').get(suggestion) as any);
check('a suggested merge still works and is remembered as taken', row(s1).merged_into === taken.id && kept().status === 'merged' && kept().merged_idea === taken.id && !listPlans().plans.length);
unmergePlan(taken.id);
check('…and unmerged, it isn\'t suggested again', kept().status === 'dismissed' && row(s1).merged_into === null);

// A merged note merged again, and moved.
const inner = (await mergeNotes([web, app])).idea;
const outer = (await mergeNotes([inner.id, app2])).idea;
check('a merged note can be merged again, and still knows every project', outer.project === 'shop-web' || outer.project === 'shop-app' ? outer.also_projects.length === 1 : false, [outer.project, outer.also_projects]);
check('search finds the words of a note merged twice', open(`note:${outer.id}`).includes(row(outer.id).title) && search({ query: 'cart decimals' }).includes(outer.id));
unmergePlan(outer.id); unmergePlan(inner.id);
const m = (await mergeNotes([web, app, app2])).idea;
ideas.updateIdea(m.id, { project: 'no-code' });
check('moving a merged note moves the notes of its own project, not the others', row(app).project === 'no-code' && row(app2).project === 'no-code' && row(web).project === 'shop-web');
ideas.updateIdea(m.id, { project: 'shop-app' });
check('…and back', row(app).project === 'shop-app' && row(web).project === 'shop-web');

// ---- One build, several projects ----
const t = ideas.ideaToTask(m.id).task;
await finished(t.id);
const run = lastBuild();
check('one task, with a copy of each project on the same branch', existsSync(copy(t.id, 'shop-app')) && existsSync(copy(t.id, 'shop-web')) && ['shop-app', 'shop-web'].every(p => git(copy(t.id, p), 'rev-parse', '--abbrev-ref', 'HEAD') === t.branch));
check('Claude is given the other copy as a folder it may edit', run.dirs.length === 2 && run.dirs[1] === copy(t.id, 'shop-web') && run.argv.includes(`Edit(/${copy(t.id, 'shop-web')}/**)`), run.dirs);
check('…told the projects in the task, and the other one\'s instructions', /one task across all of them/.test(run.build) && run.system.includes('spans 2 projects') && run.system.includes('The rules of shop-web'));
check('the developer\'s checkouts are untouched', changed('shop-app') === 0 && changed('shop-web') === 0 && ['shop-app', 'shop-web'].every(p => git(repo(p), 'status', '--porcelain') === ''));
let c = changes(t.id);
check('one review shows both, each file under its project', c.merge === 'fast-forward' && c.projects?.join() === 'shop-app,shop-web' && c.files.map(f => f.path.split('/')[0]).sort().join() === 'shop-app,shop-web', c.files.map(f => f.path));

// The second project can't take it: nothing at all is merged.
const inTheWay = c.files.find(f => f.path.startsWith('shop-web/'))!.path.slice('shop-web/'.length);
writeFileSync(`${repo('shop-web')}/${inTheWay}`, 'mine\n');
const dirty = await why(() => merge(t.id));
check('a checkout in the way stops the whole merge, before anything moves', /shop-web/.test(dirty) && /Nothing was merged/.test(dirty) && changed('shop-app') === 0 && getTask(t.id)!.status === 'done', dirty);
rmSync(`${repo('shop-web')}/${inTheWay}`);
writeFileSync(`${repo('shop-web')}/${inTheWay}`, 'theirs\n'); git(repo('shop-web'), 'add', '.'); git(repo('shop-web'), 'commit', '-q', '-m', 'mine');
c = changes(t.id);
const clash = await why(() => merge(t.id));
check('a conflict in one stops both, and names the file under its project', c.merge === 'conflict' && c.conflicts[0] === `shop-web/${inTheWay}` && /shop-web\//.test(clash) && changed('shop-app') === 0, c.conflicts);
git(repo('shop-web'), 'reset', '-q', '--hard', 'HEAD~1');

await merge(t.id);
check('one Merge merges both and removes the copies and branches', changed('shop-app') === 1 && changed('shop-web') === 1 && !existsSync(copy(t.id, 'shop-app')) && !existsSync(copy(t.id, 'shop-web'))
  && ['shop-app', 'shop-web'].every(p => git(repo(p), 'branch', '--list', t.branch!) === '') && getTask(t.id)!.status === 'merged');
check('the note reads built', await until(() => row(m.id).status === 'built'), row(m.id).status);

// A follow-up after the merge: every copy again, only the other project changed this time.
resume(t.id, 'ONLY-SECOND one more thing');
await finished(t.id);
c = changes(t.id);
check('a follow-up gets every copy back, and a change in the second project alone is reviewed', existsSync(copy(t.id, 'shop-app')) && c.files.length === 1 && c.files[0].path.startsWith('shop-web/'), c.files.map(f => f.path));
check('…and the records don\'t call it a build that changed nothing', !/Nothing built/.test(open(`build:${t.id}`)));
git(repo('shop-web'), 'merge', '-q', '--ff-only', t.branch!);
check('merged by hand at the Mac: it is marked merged', reconcileMerged().includes(t.id) && getTask(t.id)!.status === 'merged');

// ---- Discard, and a note that can't be built ----
const w2 = add('shop-web', 'Second fix on the web'), a2 = add('shop-app', 'Second fix in the app');
const m2 = (await mergeNotes([w2, a2])).idea;
const t2 = ideas.ideaToTask(m2.id).task; await finished(t2.id);
await discard(t2.id);
check('Discard removes every copy and branch, and the note is a to-do again', ['shop-app', 'shop-web'].every(p => !existsSync(copy(t2.id, p)) && git(repo(p), 'branch', '--list', t2.branch!) === '') && await until(() => row(m2.id).status === 'idea'));

const worktrees = () => git(repo('shop-web'), 'worktree', 'list').split('\n').length, before = worktrees();
git(repo('shop-app'), 'checkout', '-q', '--detach');
const half = await why(() => ideas.ideaToTask(m2.id));
check('a project that can\'t take a build leaves nothing half made', /detached/.test(half) && worktrees() === before, half);
git(repo('shop-app'), 'checkout', '-q', 'main');
db.prepare("delete from tasks where status = 'queued'").run(); db.prepare("update ideas set status = 'idea', task_id = null where id = ?").run(m2.id);

// ---- In a batch ----
batch.addToBatch([m2.id]);
await until(() => !['waiting', 'reading'].includes(batch.batchView().batch!.notes[0].state));
batch.startBatch(batch.batchView().batch!.id);
check('a merged note runs in a batch, in both projects', await until(() => batch.batchView().batch!.status === 'done', 40_000) && lastBuild().dirs.length === 2, batch.batchView().batch!.notes.map(n => [n.state, n.why]));

server.close();
console.log(`\n${count - failed}/${count} passed`);
process.exit(failed ? 1 : 0);
