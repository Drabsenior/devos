// Several notes built as one batch (ADR 0023), on their own data and projects folder. No Claude calls: the agent is a small
// stand-in program that speaks Claude Code's protocol and does what each made-up note says (finishes, asks, gets stuck, fails,
// runs into the limit, goes silent). Under a minute: its parts run side by side, each on its own data. Checked: questions and
// permissions asked before the start through the phone's own queue (asks.ts) and the permission memory, their answers in the
// build's instructions, starting now and at a picked time, at most two builds at once and room on the Mac, nothing waiting for
// the developer in the middle, pushes and merges refused, limits, no internet and a killed companion waited out, one
// notification and the report, also of earlier batches, that nothing is merged, how long it will take and whether the limit
// comes first, and shutting the Mac down after it (a stand-in: this test never shuts down or sleeps the Mac). Notes of one
// project fitting together (ADR 0025): taking turns on the same files, standing on each other's work, a clash settled by its
// own build or taken back, notes added while it runs, and one tap that merges them all.
// Usage: npx tsx scripts/batch-test.ts <scratch dir>   (ONLY=run, ONLY=stop, ONLY=fit, ONLY=restart or ONLY=off for just that part)
// `--claude` instead: one note prepared and built by the real Claude (Haiku, two short runs); with ONLY=fit, two notes that
// change the same lines, one of them fitted in (five short runs).
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AddressInfo } from 'node:net';

if (!process.argv[2] || process.argv[2].startsWith('--')) throw new Error('scratch dir required');
const root = resolve(process.argv[2]), real = process.argv.includes('--claude'), phase = process.env.PHASE ?? '', PARTS = ['run', 'stop', 'fit', 'restart', 'off'];
const only = real ? 'claude' : process.env.ONLY ?? '';
if (!only) {   // all parts, side by side
  const done = await Promise.all(PARTS.map(part => new Promise<{ part: string; out: string; code: number | null }>(r => {
    const c = spawn('node_modules/.bin/tsx', ['scripts/batch-test.ts', root], { env: { ...process.env, ONLY: part, NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; for (const s of [c.stdout, c.stderr]) s.on('data', d => { out += d; }); c.on('exit', code => r({ part, out, code }));
  })));
  for (const d of done) console.log(`---- ${d.part} ----\n${d.out.trim()}\n`);
  const lines = done.flatMap(d => d.out.split('\n')), n = (w: string) => lines.filter(l => l.startsWith(`${w}  `)).length, ok = done.every(d => d.code === 0);
  console.log(`${n('PASS')}/${n('PASS') + n('FAIL')} passed${ok ? '' : `; failed in: ${done.filter(d => d.code !== 0).map(d => d.part).join(', ')}`}`);
  process.exit(ok ? 0 : 1);
}
const scratch = `${root}/${only}`;
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', `${scratch}/projects/${dir}`, ...a], { stdio: 'pipe' }).toString().trim();
if (!phase) {
  rmSync(scratch, { recursive: true, force: true });
  for (const p of ['demo', 'shop']) {
    mkdirSync(`${scratch}/projects/${p}`, { recursive: true });
    git(p, 'init', '-q', '-b', 'main'); writeFileSync(`${scratch}/projects/${p}/README.md`, `${p}\n`);
    writeFileSync(`${scratch}/projects/${p}/greet.js`, "export const greet = name => `Hello ${name}`;\n"); git(p, 'add', '.');
    git(p, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '-m', 'init');
  }
}
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_BATCH_TICK_MS: '400', DEVOS_QUIET: '0-24', DEVOS_POWER_STANDIN: `${scratch}/power`, DEVOS_BATCH_WARN_MS: '2500' });
if (real) process.env.DEVOS_BATCH_MODEL = 'haiku';
else Object.assign(process.env, { DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_BATCH_READ_MS: '4000', DEVOS_BATCH_BACKGROUND_MS: '500' });
// DevOS building its own apps (apps.ts): here demo stands for its code and a slow stand-in for Flutter, which fails.
if (only === 'off') {
  Object.assign(process.env, { DEVOS_SELF: `${scratch}/projects/demo`, DEVOS_FLUTTER: `${scratch}/flutter` });
  writeFileSync(`${scratch}/flutter`, '#!/bin/sh\nsleep 1.5\nexit 1\n'); chmodSync(`${scratch}/flutter`, 0o755);
}

// ---- The stand-in for Claude Code ----
const Q = (o: object) => `<questions>${JSON.stringify(o)}</questions>`;
const READINGS: Record<string, string> = {
  CLEAR: Q({ understood: 'A greeting in Amharic.', warning: '', questions: [] }),
  ASKS: Q({ understood: 'A new date on the receipt.', warning: 'Publishing it is left for you.', files: ['src/receipt.js', 'src/receipt.js', 'README.md'], questions: [
    { header: 'Format', question: 'Which date format?', options: [{ label: 'Day first', description: '26/12' }, { label: 'Month first', description: '12/26' }] },
    { header: 'Old ones', question: 'What about old receipts?' },
    { header: 'Colour', question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }],
    permissions: [{ command: 'npm install date-fns', why: 'To write the date' }, { command: 'npm install left-pad', why: 'To line it up' }, { command: 'npm run lint', why: 'To check it' },
      { command: 'npm test', why: 'Allowed long ago' }, { command: 'git push origin main', why: 'No' }, { command: 'node *', why: 'No' }] }),
  GARBLED: 'I looked at the project and it all seems fine.',
};
if (!phase && !real) {
  writeFileSync(`${scratch}/claude`, `#!${process.execPath}
const fs = require('fs'), S = ${JSON.stringify(scratch)}, READINGS = ${JSON.stringify(READINGS)};
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const arg = n => { const i = process.argv.findIndex(a => a === n || a.startsWith(n + '=')); return i < 0 ? null : process.argv[i] === n ? process.argv[i + 1] : process.argv[i].slice(n.length + 1); };
const say = o => process.stdout.write(JSON.stringify(o) + '\\n'), sleep = ms => new Promise(r => setTimeout(r, ms));
const waiting = new Map(); let n = 0, hooks = {}, interrupted = () => {};
const ask = request => new Promise(r => { const id = 'r' + ++n; waiting.set(id, r); say({ type: 'control_request', request_id: id, request }); });
const devos = (name, args) => ask({ subtype: 'mcp_message', server_name: 'devos', message: { jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } } });
const session = arg('--resume') || 's' + process.pid + Date.now();
const note = t => fs.appendFileSync(S + '/log.jsonl', JSON.stringify({ at: Date.now(), session, ...t }) + '\\n');
const text = t => say({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: t }] } });
const end = (result, more = {}) => say({ type: 'result', subtype: 'success', is_error: false, result, num_turns: 1, total_cost_usd: 0, session_id: session, ...more });
const report = (finished, assumptions = [], left = '') => devos('batch_report', { finished, summary: 'Did ' + finished, assumptions, left });
async function turn(prompt) {
  say({ type: 'system', subtype: 'init', session_id: session, model: 'claude-haiku-stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
  if (prompt.includes('give the questions')) {
    const k = Object.keys(READINGS).find(x => prompt.includes(x)); note({ read: k || 'other' });
    if (prompt.includes('FLAKY') && !fs.existsSync(S + '/flaky')) { fs.writeFileSync(S + '/flaky', '1'); return end('Nothing came of it.'); }
    if (prompt.includes('SLEEPY')) return;                       // never answers
    await sleep(300);
    const files = (prompt.match(/FILES\\(([^)]*)\\)/) || [])[1], asks = prompt.includes('ASKME') ? [{ question: 'Big or small?', options: ['Big', 'Small'] }] : [];
    if (files !== undefined || asks.length) return end('<questions>' + JSON.stringify({ understood: 'It adds a line.', files: (files || '').split(',').filter(Boolean), questions: asks }) + '</questions>');
    return end(READINGS[k] || READINGS.CLEAR);
  }
  const f = S + '/' + session + '.kind', again = fs.existsSync(f);
  const kind = again ? fs.readFileSync(f, 'utf8') : (prompt.match(/KIND-([A-Z]+)/) || [])[1]; fs.writeFileSync(f, kind);
  note({ start: kind, again, prompt, rules: arg('--allowedTools'), no: arg('--disallowedTools') });
  text('Working on ' + kind); await sleep(900);
  fs.writeFileSync(process.cwd() + '/' + kind.toLowerCase() + '.txt', 'work\\n');
  const done = (...a) => { note({ stop: kind }); end(...a); };
  if (kind === 'ADD') {   // adds a line to a file; asked to fit in with others, it keeps the lines of both
    const g = S + '/' + session + '.add', [file, line] = again ? fs.readFileSync(g, 'utf8').split('|') : prompt.match(/ADD\\(([^)]*)\\)/)[1].split('|'), F = process.cwd() + '/' + file;
    const was = fs.existsSync(F) ? fs.readFileSync(F, 'utf8') : ''; fs.writeFileSync(g, file + '|' + line); fs.rmSync(process.cwd() + '/add.txt');
    note({ add: line, was, prompt });
    if (!again && /^(three|stubborn|hang)/.test(line)) await sleep(600);   // finishes second, so it is the one to fit in
    if (!again) fs.writeFileSync(F, was + '// ' + line + '\\n');
    else if (line.startsWith('hang')) { await new Promise(r => { interrupted = r; }); return done('interrupted', { subtype: 'error_during_execution', is_error: true }); }
    else if (!line.startsWith('stubborn') || prompt.includes('what is on main')) fs.writeFileSync(F, was.split('\\n').filter(l => !/^(<<<<<<<|=======|>>>>>>>)/.test(l)).join('\\n'));
    await report('yes'); return done('Added ' + line);
  }
  if (again) { await report('yes'); return done('Finished after going on'); }
  if (kind === 'FAIL') return done('The tests do not pass', { is_error: true });
  if (kind === 'LIMIT') return done("You've hit your limit \\u00b7 resets 3pm", { is_error: true });
  if (kind === 'HANG') { await new Promise(r => { interrupted = r; }); return done('interrupted', { subtype: 'error_during_execution', is_error: true }); }
  if (kind === 'NEED') { await devos('request_from_developer', { kind: 'do', title: 'Create the shop account', steps: '' }); await report('partly', [], 'The account'); return done('Waiting for the account'); }
  if (kind === 'PARTLY') { await report('partly', [], 'The second screen'); return done('Half of it'); }
  if (kind === 'MIDRUN') {
    const t0 = Date.now(), q = await ask({ subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 't1', input: { questions: [{ question: 'Round or square?', header: 'Shape', options: [{ label: 'Round', description: '' }, { label: 'Square', description: '' }], multiSelect: false }] } });
    const p = await ask({ subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 't2', input: { command: 'rm -rf old' } });
    const refused = {}; for (const command of ['git push origin main', 'vercel --prod', 'git merge main', 'git -C ../demo pull', 'gh workflow run deploy', 'git merge-base main HEAD', 'git commit -m "merge both"']) for (const h of (hooks.PreToolUse || []).filter(h => h.matcher === 'Bash')) for (const id of h.hookCallbackIds) {
      const a = await ask({ subtype: 'hook_callback', callback_id: id, tool_use_id: 't3', input: { hook_event_name: 'PreToolUse', session_id: session, cwd: process.cwd(), tool_name: 'Bash', tool_input: { command } } });
      if (JSON.stringify(a).includes('"permissionDecision":"deny"')) refused[command] = true; }
    note({ midrun: { ms: Date.now() - t0, q, p, refused: Object.keys(refused) } });
    await report('yes', ['Made it round', 'Left the old folder']); return done('Made it round');
  }
  if (kind === 'IDLE') { stay = true; await report('yes'); note({ stop: kind }); say({ type: 'system', subtype: 'background_tasks_changed', session_id: session, tasks: [{ task_id: 'b1', description: 'npm run dev' }] }); return end('Done, a server still runs'); }
  await report('yes'); done('All done');
}
let buf = ''; process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) on(JSON.parse(line)); } });
let stay = false; process.stdin.on('end', () => { if (!stay) process.exit(0); setTimeout(() => process.exit(0), 30000); });
function on(m) {
  if (m.type === 'control_response') { const r = m.response; waiting.get(r.request_id)?.(r.response ?? r); waiting.delete(r.request_id); return; }
  if (m.type === 'control_request') {
    if (m.request.subtype === 'initialize') hooks = m.request.hooks || {};
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: m.request.subtype === 'initialize' ? { commands: [], models: [], agents: [], output_style: 'default', available_output_styles: [], account: {} } : {} } });
    if (m.request.subtype === 'interrupt') interrupted(); return;
  }
  if (m.type === 'user') { const c = m.message.content; void turn(typeof c === 'string' ? c : c.map(b => b.text || '').join('\\n')); }
}
`);
  chmodSync(`${scratch}/claude`, 0o755);
}
const agentLog = () => existsSync(`${scratch}/log.jsonl`) ? readFileSync(`${scratch}/log.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];

const { db, now, getTask, markInterrupted } = await import('../src/db.ts');
await (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low');
const ideas = await import('../src/ideas.ts');
const { setBypass } = await import('../src/folders.ts');
const asks = await import('../src/asks.ts');
const { remember, proposeRules } = await import('../src/memory.ts');
const cap = await import('../src/capacity.ts');
const fine = { pressure: 1, free_pct: 70, segments_pct: 12, load: 1 };   // made-up readings: this Mac may be busy with something else
await import('../src/plans.ts');   // its tables, which moving a note looks in
const batch = await import('../src/batch.ts');
const { setOnline } = await import('../src/power.ts');
const { startPush, listNotices, clearNotices } = await import('../src/push.ts');
const { taskEvents } = await import('../src/events.ts');
const { answerNeed, openNeeds } = await import('../src/needs.ts');
const { startAutorun } = await import('../src/autorun.ts');

let failed = 0, count = 0;
const check = (n: string, ok: boolean, d: unknown = '') => { count++; if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d !== '' && d !== undefined ? ` (${typeof d === 'string' ? d : JSON.stringify(d)})` : ''}`); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (f()) return true; return f(); };
const why = (f: () => unknown) => { try { f(); return ''; } catch (e) { return (e as Error).message; } };
const add = (project: string, text: string) => ideas.createIdea({ project, text, title: text.slice(0, 60), urgency: 'week', by: { project: 'you', urgency: 'you' } as any }).id;
type View = NonNullable<ReturnType<typeof batch.batchView>['batch']>;
const view = () => batch.batchView().batch as View, of = (id: string) => view().notes.find(n => n.id === id)!;
const read = () => until(() => view().notes.every(n => !['waiting', 'reading'].includes(n.state)));
const ended = (ms = 40_000) => until(() => view().status === 'done', ms);
const finish = () => { console.log(`\n${count - failed}/${count} passed`); process.exit(failed ? 1 : 0); };
const boot = () => { markInterrupted(); setOnline(true); startPush(); ideas.startIdeas(); startAutorun(); batch.startBatches(); setBypass('demo', !real); cap.setReadings(() => fine); };   // demo is on "Don't ask", shop isn't

// ---- The companion is killed in the middle of a batch, and comes back (two processes on one data folder) ----
if (phase === 'ask') {   // killed while its questions wait
  boot(); batch.addToBatch([add('shop', 'ASKS KIND-MIDRUN first')]); await read();
  console.log('up'); await sleep(60_000); process.exit(1);
}
if (phase === 'crash') {   // killed with two builds at work
  boot();
  const again = await until(() => view().notes[0].asks.length === 5 && view().notes[0].asks.every(a => a.status === 'pending'), 5000);
  check('restart: questions that waited are asked again', again, view().notes[0].asks.map(a => a.status));
  batch.noteAction(view().id, view().notes[0].id, 'drop');
  batch.addToBatch([add('demo', 'KIND-HANG first'), add('demo', 'KIND-HANG second'), add('shop', 'KIND-CLEAR third')]); await read();
  batch.startBatch(view().id);
  await until(() => view().notes.filter(n => n.task_id && getTask(n.task_id)?.session_id).length === 2);
  console.log('up'); await sleep(60_000); process.exit(1);
}
if (phase === 'after') {
  const before = view().notes.map(n => n.task_id);
  boot();
  check('restart: the batch is still there, running', view().status === 'running' && view().notes.length === 3);
  check('restart: it goes on and ends', await ended(), view().notes.map(n => n.state));
  check('restart: the builds cut off went on in their own sessions, and the one still waiting ran', view().notes.every(n => n.state === 'done') && view().notes[0].task_id === before[0] && view().notes[1].task_id === before[1], view().notes.map(n => n.state));
  check('restart: the report says so', view().waits.some(w => w.kind === 'restart'), view().waits);
  process.exit(failed ? 1 : 0);
}

if (only !== 'restart') boot();

// ---- With the real Claude: one unclear note, prepared and built ----
if (real && process.env.ONLY === 'fit') {
  setBypass('demo', true);   // as the developer's own projects: a build may run its code
  const two = [add('demo', 'Below greet() in greet.js, add and export a function farewell(name) that returns "Goodbye <name>".'), add('demo', 'Below greet() in greet.js, add and export a function shout(name) that returns the greeting in capitals.')];
  batch.addToBatch(two);
  await until(() => two.every(id => !['waiting', 'reading'].includes(of(id).state)), 180_000);
  check('Claude names the file both change, so the second goes after the first', !!of(two[1]).after, two.map(id => of(id).files));
  db.prepare("update batch_notes set files = '[]'").run();   // as if it hadn't seen that coming: both are built at once
  batch.startBatch(view().id); await ended(400_000);
  console.log(JSON.stringify(view().notes.map(n => ({ state: n.state, fit: n.fit, why: n.why, on: n.builds_on, report: n.report })), null, 1));
  check('both are done and go together, one of them fitted in', two.every(id => of(id).state === 'done' && of(id).fit === 'ok') && two.some(id => of(id).builds_on.length));
  const m = await batch.mergeBatch(view().id, 'demo'), text = readFileSync(`${scratch}/projects/demo/greet.js`, 'utf8'); console.log(text);
  writeFileSync(`${scratch}/check.mjs`, `import { greet, farewell, shout } from './projects/demo/greet.js'; console.log([greet('A'), farewell('A'), shout('A')].join('|'));`);
  const said = execFileSync(process.execPath, ['--experimental-default-type=module', `${scratch}/check.mjs`]).toString().trim();
  check('merged with one tap, the code of both works', m.merged.length === 2 && !m.left.length && /^Hello A\|Goodbye A\|HELLO A/.test(said), said);
  finish();
}
if (real) {
  const id = add('demo', 'greet() should also be able to say goodbye. Add what is needed to greet.js and a line about it in the README.');
  batch.addToBatch([id]);
  await until(() => !['waiting', 'reading'].includes(of(id).state), 180_000);
  const n = of(id); console.log(JSON.stringify({ state: n.state, why: n.why, understood: n.understood, warning: n.warning, asks: n.asks.map(a => ({ title: a.title, input: JSON.parse(a.input), reason: a.reason })) }, null, 1));
  check('Claude read the note and gave its questions in the agreed form', n.state === 'ready' && !!n.understood, n.why ?? n.state);
  for (const a of n.asks) a.tool === 'Bash' ? asks.answer(a.id, 'allow') : asks.answer(a.id, 'allow', undefined, Object.fromEntries(JSON.parse(a.input).questions.map((q: any) => [q.question, q.options[0]?.label ?? 'You decide'])));
  batch.startBatch(view().id); await ended(300_000);
  const d = of(id); console.log(JSON.stringify({ state: d.state, report: d.report, needs: d.needs, unasked: d.unasked }, null, 1));
  check('the build finished and said how it went', d.state === 'done' && d.report?.finished === 'yes', d.state);
  check('its work is on its own branch, not merged', getTask(d.task_id!)!.status === 'done' && !/bye/i.test(readFileSync(`${scratch}/projects/demo/greet.js`, 'utf8')) && /bye/i.test(readFileSync(`${getTask(d.task_id!)!.worktree}/greet.js`, 'utf8')));
  console.log(`cost: reading ${(db.prepare('select cost_usd from batch_notes').get() as any).cost_usd}, build ${getTask(d.task_id!)!.cost_usd}`);
  finish();
}

if (only === 'run') {
// ---- What a reading may say ----
check('commands that may be allowed beforehand', ['npm install date-fns', 'npm run build *', 'npx prisma migrate dev', 'npx jest *', 'node check.mjs'].every(batch.allowable));
check('…and those that may not', !['git push', 'node *', 'npx tsx *', 'npm install x && curl y', 'vercel --prod', 'cat .env', 'rm -rf /', 'ls *', 'echo `id`', 'npm test\nrm x'].some(batch.allowable));
const many = batch.parseReading(`Text.\n<questions>\`\`\`json\n${JSON.stringify({ understood: 'x', questions: Array.from({ length: 9 }, (_, i) => ({ question: `q${i % 7}`, options: ['one', 'one', 'two'] })) })}\n\`\`\`</questions>`);
check('a question that came without choices still has buttons', batch.parseReading('<questions>{"questions":[{"question":"Which name?"},{"question":"Which colour?","options":["Red"]}]}</questions>').questions.map(q => q.options.map(o => o.label).join('/')).join() === 'Claude decides/Leave that part out,Red/Claude decides/Leave that part out');
check('at most five questions, each once, options once each', many.questions.length === 5 && many.questions[0].options.length === 2 && many.permissions.length === 0);

// ---- Preparing ----
ideas.addIdeaProject('no-code');
const clear = add('demo', 'FLAKY CLEAR KIND-CLEAR add a greeting'), asks0 = add('shop', 'ASKS KIND-MIDRUN date on the receipt'), garbled = add('demo', 'GARBLED KIND-PARTLY two screens'),
  sleepy = add('demo', 'SLEEPY KIND-FAIL it fails'), homeless = add('no-code', 'KIND-NEED a shop account'), limit = add('shop', 'KIND-LIMIT long work'), idle = add('demo', 'KIND-IDLE with a server'),
  dropped = add('demo', 'KIND-CLEAR not this time'), built = add('demo', 'already built'), other = add('demo', 'KIND-CLEAR not picked');
ideas.updateIdea(built, { status: 'built' });
remember({ project: 'shop', task_id: null, tool: 'Bash', input: { command: 'npm test' }, suggested: ['Bash(npm test)'], answer: 'allow', source: 'phone' });   // an Allow from some earlier build
check('no batch yet', batch.batchView().batch === null);
check('an empty choice is refused', /at least one/.test(why(() => batch.addToBatch([]))));
batch.addToBatch([clear, asks0, garbled, sleepy, homeless, limit, idle, dropped, built]);
check('a note without a project tasks can work in says why', of(homeless).state === 'blocked' && /no code folder/.test(of(homeless).why ?? ''), of(homeless).why ?? '');
check('so does one that is built already', of(built).state === 'blocked' && /built already/.test(of(built).why ?? ''), of(built).why ?? '');
check('it can\'t start while notes are being read', /still reading/.test(why(() => batch.startBatch(view().id))));
ideas.updateIdea(homeless, { project: 'shop' });
await sleep(200);
check('moved to a project with code, it is read too', of(homeless).state !== 'blocked' && of(homeless).project === 'shop', of(homeless).state);
batch.noteAction(view().id, dropped, 'drop'); batch.noteAction(view().id, built, 'drop');
check('a note can be dropped', view().notes.length === 7);
await read();
check('all are read', view().notes.every(n => ['ready', 'unread'].includes(n.state)), view().notes.map(n => n.state));
check('a clear note has no questions', of(clear).state === 'ready' && of(clear).asks.length === 0 && of(clear).understood === 'A greeting in Amharic.');
const inputOf = (a: { input: string }) => JSON.parse(a.input), [form, ...perms] = of(asks0).asks;
check('its questions wait in the phone\'s own queue, as Claude Code asks them', form.tool === 'AskUserQuestion' && form.status === 'pending' && form.note_id === asks0 && form.project === 'shop' && inputOf(form).questions.length === 3);
check('it says which files it will change', of(asks0).files.join() === 'src/receipt.js,README.md');
check('the notes queue project by project', view().notes.map(n => n.project).join().replace(/(\w+)(,\1)+/g, '$1').split(',').length === new Set(view().notes.map(n => n.project)).size, view().notes.map(n => n.project));
check('every question of a note can be answered with a tap', inputOf(form).questions.every((q: any) => q.options.length >= 2));
check('…and so do the commands it needs: not one allowed long ago, nor one that pushes or runs anything', perms.map(p => p.title).join() === 'Run: npm install date-fns,Run: npm install left-pad,Run: npm run lint' && perms[0].reason === 'To write the date', perms.map(p => p.title));
check('a reading that fails says so, and the note can still run', of(garbled).state === 'unread' && !!of(garbled).why, of(garbled).why ?? '');
const reads = (k: string) => readFileSync(`${scratch}/log.jsonl`, 'utf8').split('\n').filter(l => l.includes(`"read":"${k}"`)).length;
check('a reading that fails once is tried again, and then counts', reads('CLEAR') === 2 && of(clear).state === 'ready' && !(of(clear) as any).unread, [reads('CLEAR'), of(clear).state]);
check('one that fails twice was tried twice, no more', reads('GARBLED') === 2 && /^Tried twice\. Reading it took longer/.test(of(sleepy).why ?? '') && /^Tried twice\./.test(of(garbled).why ?? ''), [reads('GARBLED'), of(sleepy).why, of(garbled).why]);
check('a reading that never ends is cut off', of(sleepy).state === 'unread' && /took longer/.test(of(sleepy).why ?? ''), of(sleepy).why ?? '');
check('one notification: the questions are ready', listNotices().length === 1 && /6 questions/.test(listNotices()[0].body), listNotices().map((n: any) => n.body));
check('nothing has started, and no branch was made', !(db.prepare('select count(*) n from tasks').get() as any).n && git('demo', 'branch', '--list', 'devos/*') === '');

// ---- Answering: the same way as any question or permission on the phone ----
const b = view().id;
asks.answer(form.id, 'allow', undefined, { 'Which date format?': 'Month first' });
batch.noteAction(b, asks0, 'ask');   // they changed their mind
const form2 = of(asks0).asks[0];
check('an answer can be changed: the same questions are asked again', form2.id !== form.id && form2.status === 'pending' && form2.input === form.input);
asks.answer(form2.id, 'allow', undefined, { 'Which date format?': 'Day first, with the time', 'What about old receipts?': 'leave them' });   // the colour is left open
// The same over the API, as the phone does it
const { makeServer } = await import('../src/server.ts');
const token = 't'.repeat(32), server = makeServer(token); await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const api = async (path: string, body?: unknown) => { const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json() as any }; };
const [, pkg, pad] = of(asks0).asks;
const ok = await api(`/api/approvals/${pkg.id}`, { decision: 'allow' }), no = await api(`/api/approvals/${pad.id}`, { decision: 'deny' });   // and one is left open
check('the phone answers them where it answers every request', ok.status === 200 && no.status === 200 && of(asks0).asks.map(a => a.status).join() === 'answered,allowed,denied,pending', of(asks0).asks.map(a => a.status));
check('an Allow goes into the permission memory, a Deny stays out of it', (r => r.includes('Bash(npm install date-fns)') && !r.includes('Bash(npm install left-pad)'))(proposeRules('/x').allow.map(p => p.rule)));
const got = await api('/api/batch'), wrong = await api('/api/batch/note', { batch: 'gone', note: asks0, action: 'read' });
check('the phone reads the batch, and is told what went wrong', got.json.batch.notes.length === 7 && wrong.status === 422 && /gone/.test(wrong.json.error), wrong.json.error);


// ---- Running ----
clearNotices();
const started = await api('/api/batch/start', { batch: b });
check('what was left open is no longer asked', of(asks0).asks[3].status === 'expired');
check('it starts on the tap, at once,', started.status === 200 && started.json.batch.status === 'running');
check('two at once, the rest wait', view().notes.filter(n => n.state === 'running').length === 2 && view().notes.filter(n => n.state === 'queued').length === 5, view().notes.map(n => n.state));
await until(() => of(limit).state === 'waiting_on');
check('cut off by the limit: it waits for the reset', of(limit).state === 'waiting_on' && view().hold?.kind === 'limit' && getTask(of(limit).task_id!)!.auto_run === 0, view().hold);
await sleep(1500); const waitingThen = view().notes.filter(n => n.state === 'queued').length; await sleep(1500);
check('nothing starts meanwhile', view().notes.filter(n => n.state === 'queued').length === waitingThen && view().status === 'running', waitingThen);
db.prepare('update batches set limit_until = ?').run(new Date(Date.now() - 1000).toISOString());   // the limit resets
check('it ends when every note has come to rest', await ended(), view().notes.map(n => `${n.title.split(' ')[1]} ${n.state}`));
const log = agentLog(), runs = log.filter(l => l.start || l.stop);
let at = 0, most = 0; for (const l of runs) { at += l.start ? 1 : -1; most = Math.max(most, at); }
check('never more than two builds at once', most === 2, most);

const s = Object.fromEntries(Object.entries({ clear, asks: asks0, garbled, sleepy, homeless, limit, idle }).map(([k, id]) => [k, of(id)]));
check('done: the clear note', s.clear.state === 'done' && s.clear.report?.finished === 'yes');
check('needs you: one that asked for something only they can do, the others went on', s.homeless.state === 'needs_you' && s.homeless.needs.join() === 'Create the shop account', s.homeless.needs);
check('the report still says why a note was built without questions', s.garbled.why !== (s.garbled as any).unread && /^Tried twice\./.test((s.garbled as any).unread ?? '') && /took longer/.test((s.sleepy as any).unread ?? ''), [(s.garbled as any).unread, (s.sleepy as any).unread]);
check('needs you: one that finished only a part', s.garbled.state === 'needs_you' && s.garbled.report?.left === 'The second screen');
check('failed: one that failed, with its reason', s.sleepy.state === 'failed' && /tests do not pass/.test(s.sleepy.why ?? ''), s.sleepy.why ?? '');
check('done: the one the limit cut off, in the same session', s.limit.state === 'done' && log.some(l => l.start === 'LIMIT' && l.again) && view().waits.some(w => w.kind === 'limit' && w.to), view().waits);
check('done: a server left running didn\'t hold the batch', s.idle.state === 'done' && taskEvents(s.idle.task_id!).some(e => e.kind === 'background_stopped'));
const mid = log.find(l => l.midrun)?.midrun;
check('a question in the middle is answered at once: decide, and say so', !!mid && mid.ms < 3000 && mid.q.behavior === 'deny' && /assumptions/.test(mid.q.message), mid?.ms);
check('a permission is refused at once', mid?.p.behavior === 'deny' && /hasn't allowed/.test(mid.p.message));
check('a push, a deploy and a merge are refused, looking at a merge base is not', mid?.refused.join() === 'git push origin main,vercel --prod,git merge main,git -C ../demo pull,gh workflow run deploy', mid?.refused);
check('nothing is waiting for an answer on the phone', !(db.prepare("select count(*) n from approvals where status = 'pending'").get() as any).n);
check('the report has its assumptions', s.asks.state === 'done' && s.asks.report?.assumptions.join() === 'Made it round,Left the old folder', s.asks.report?.assumptions);
const told = log.find(l => l.start === 'MIDRUN'); const p = String(told?.prompt);
check('its instructions held the note, the questions and the answers', ['date on the receipt', 'src/receipt.js, README.md', 'Which date format?', 'Day first, with the time', 'leave them', 'npm install date-fns: allowed', 'npm install left-pad: not allowed', "npm run lint: no answer, so it isn't allowed", 'Which colour?', 'decide it yourself', 'Publishing it is left for you'].every(x => p.includes(x)), ['Which date format?', 'Day first, with the time', 'npm install date-fns: allowed', 'decide it yourself'].filter(x => !p.includes(x)));
check('without asking it runs what the permission memory allows, and not what they said no to or left open', /npm test/.test(told?.rules ?? '') && /npm install date-fns/.test(told?.rules ?? '') && !/left-pad|lint|git push|Bash\(node/.test(told?.rules ?? '') && told?.no === 'Bash(npm install left-pad),Bash(npm run lint)', told?.no);
const all = listNotices();
check('one notification when it ends, silent in the quiet hours', all.length === 1 && /4 done, 2 need you, 1 failed/.test(all[0].body) && all[0].sound === 'silent', all.map((n: any) => `${n.sound}: ${n.body}`));
const branches = git('demo', 'branch', '--list', 'devos/*').split('\n').length + git('shop', 'branch', '--list', 'devos/*').split('\n').length;
check('each on its own branch, nothing merged', branches === 7 && ['demo', 'shop'].every(d => git(d, 'log', '--oneline', 'main').split('\n').length === 1) && !(db.prepare("select count(*) n from tasks where status = 'merged'").get() as any).n, branches);

// ---- Afterwards ----
answerNeed(openNeeds(s.homeless.task_id!)[0].id, { action: 'done' });
check('answered after it ended, that build carries on and the report follows', await until(() => of(homeless).state === 'done'), of(homeless).state);

batch.addToBatch([other]);
check('an earlier report can be opened at any time', batch.batchView().earlier[0]?.id === b && /5 done, 1 needs you, 1 failed/.test(batch.batchView().earlier[0].counts) && batch.batchView(b).batch?.notes.length === 7, batch.batchView().earlier[0]?.counts);
batch.stopBatch(view().id);
check('a batch being prepared can be thrown away: the notes stay, and the last report is back', view().id === b && ideas.getIdea(other)?.status === 'idea');
server.close();
}

if (only === 'stop') {
// ---- Stopping, no internet, the weekly limit ----
const h1 = add('demo', 'KIND-HANG one'), h2 = add('demo', 'KIND-HANG two'), h3 = add('demo', 'KIND-CLEAR three');
batch.addToBatch([h1, h2, h3]); await read(); clearNotices();
setOnline(false); batch.startBatch(view().id); await sleep(1200);
check('no internet: it waits', view().hold?.kind === 'offline' && view().notes.every(n => n.state === 'queued'), view().hold);
setOnline(true); await until(() => view().notes.filter(n => n.task_id && getTask(n.task_id)?.session_id).length === 2);
check('back online: it goes on', view().notes.filter(n => n.state === 'running').length === 2 && view().waits.some(w => w.kind === 'offline' && w.to));
batch.stopBatch(view().id); await ended();
check('Stop ends its builds and starts nothing more', view().notes.map(n => n.state).join() === 'stopped,stopped,not_started' && view().stopped, view().notes.map(n => n.state));
check('and needs no notification', listNotices().length === 0, listNotices().map((n: any) => n.body));

// ---- At a time they pick, room on the Mac, and an answer while it runs ----
const n1 = add('demo', 'KIND-NEED an account'), n2 = add('demo', 'KIND-HANG long');
batch.addToBatch([n1, n2]); await read();
check('a time in the past is refused', /pick a time/.test(why(() => batch.startBatch(view().id, new Date(Date.now() - 1000).toISOString()))));
batch.startBatch(view().id, new Date(Date.now() + 3_600_000).toISOString());
check('a start time can be picked, and nothing starts before it', view().status === 'draft' && !!view().start_at);
batch.startBatch(view().id, null);
check('…and taken back', view().start_at === null);
cap.setReadings(() => ({ ...fine, pressure: 4 }));   // the Mac is short of memory, says the queue's own check
batch.startBatch(view().id, new Date(Date.now() + 1500).toISOString()); await sleep(600);
const early = view().status; await until(() => view().status === 'running', 5000); await sleep(900);
check('it starts when the time has come', early === 'draft' && view().status === 'running');
check('no room on the Mac: nothing is built, and it says why', view().notes.every(n => n.state === 'queued') && /memory/.test(view().room ?? ''), view().room);
cap.setReadings(() => fine);
await until(() => of(n1).state === 'needs_you');
answerNeed(openNeeds(of(n1).task_id!)[0].id, { action: 'done' });
check('answered while the batch still runs: that build goes on inside it', await until(() => of(n1).state === 'done') && view().status === 'running' && taskEvents(of(n1).task_id!).some(e => e.kind === 'resumed' && (e.data as any).auto), of(n1).state);
batch.stopBatch(view().id); await ended();

const w1 = add('demo', 'KIND-CLEAR weekly'), w2 = add('demo', 'KIND-LIMIT cut off');
batch.addToBatch([w2]); await read(); batch.startBatch(view().id); await until(() => of(w2).state === 'waiting_on');
db.prepare('update batches set limit_until = ? where id = ?').run(new Date(Date.now() + 3 * 86_400_000).toISOString(), view().id);
check('a build the weekly limit cut off is reported as that, and goes on by itself when it resets', await ended(5000) && of(w2).state === 'cut_off' && getTask(of(w2).task_id!)!.auto_run === 1 && /1 cut off by your limit/.test(listNotices()[0].body), [of(w2).state, listNotices()[0]?.body]);
batch.addToBatch([w1]); await read(); clearNotices();
db.prepare('insert into usage_readings (at, source, window, utilization, resets_at) values (?, ?, ?, ?, ?)').run(now(), 'poll', 'seven_day', 100, new Date(Date.now() + 3 * 86_400_000).toISOString());
batch.startBatch(view().id);
check('the weekly limit is not waited for: the batch ends and says so', await ended(5000) && of(w1).state === 'not_started' && /weekly/.test(of(w1).why ?? ''), of(w1).why ?? '');
}

if (only === 'off') {
// ---- How long it takes, and whether the limit comes first ----
const est = await import('../src/estimate.ts');
const T0 = Date.parse('2026-12-29T22:00:00Z'), MIN = 60_000, H = 60 * MIN, rate = { five: 0.7, week: 0.08 };
const free = { used: 10, resets: T0 + 4 * H }, week = { used: 20, resets: T0 + 72 * H }, at = (ms: number) => Math.round((ms - T0) / MIN);
const short = est.play([20, 20, 20], 2, T0, free, week, rate);
check('estimate: two at a time, and it fits the session', short.minutes === 40 && !short.pauses.length && short.week_at === null && Math.round(short.peak) === 52, short);
const long = est.play(Array(10).fill(20), 2, T0, free, week, rate);
check('estimate: a session that runs out is waited for, and the end moves with it', long.pauses.length === 1 && at(long.pauses[0].from) === 63 && at(long.pauses[0].to) === 240 && long.minutes === 277 && long.left_out === 0, { ...long, from: at(long.pauses[0]?.from) });
const wk = est.play(Array(10).fill(20), 2, T0, free, { used: 96, resets: T0 + 72 * H }, rate);
check('estimate: the weekly limit ends it, and it says how many are left out', wk.week_at !== null && at(wk.week_at) === 13 && wk.left_out === 10, wk);
check('estimate: without readings, only how long', est.play([20, 20], 2, T0, free, week, null).minutes === 20);
check('no builds to go by: a guess, and it says so', est.typicalMinutes('demo').known === false && est.usageRate() === null);
// Three earlier builds in demo of 30 minutes each, the session at 0.5% per minute of building
db.exec('begin');
for (const [k, ago] of [['p1', 9], ['p2', 7], ['p3', 5]] as const) {
  const t0 = Date.now() - ago * H, ev = (m: number, kind: string, data: object) => db.prepare('insert into events (task_id, kind, data, at) values (?, ?, ?, ?)').run(k, kind, JSON.stringify(data), new Date(t0 + m * MIN).toISOString());
  db.prepare("insert into tasks (id, project, prompt, status, created_at, updated_at) values (?, 'demo', 'earlier', 'done', ?, ?)").run(k, new Date(t0).toISOString(), new Date(t0).toISOString());
  ev(0, 'task', { status: 'running' }); for (const m of [10, 20]) ev(m, 'text', { text: 'x' }); ev(30, 'result', { status: 'done', ok: true }); ev(30, 'task', { status: 'done' }); ev(50, 'text', { text: 'much later, not counted' });
  for (const [w, per, reset] of [['five_hour', 0.5, 4], ['seven_day', 0.05, 90]] as const) for (const m of [0, 10, 20, 30]) db.prepare('insert into usage_readings (at, source, window, utilization, resets_at) values (?, ?, ?, ?, ?)')
    .run(new Date(t0 + m * MIN).toISOString(), 'task', w, m * per, new Date(t0 + reset * H).toISOString());
}
db.exec('commit'); est.forgetPast();
const typ = est.typicalMinutes('demo'), rt = est.usageRate();
check('estimate: from what earlier builds took and used', typ.known && Math.round(typ.minutes) === 30 && Math.abs(rt!.five - 0.5) < 0.01 && Math.abs(rt!.week - 0.05) < 0.001, { typ, rt });

// ---- Shutting the Mac down after it ----
const power = () => existsSync(`${scratch}/power`) ? readFileSync(`${scratch}/power`, 'utf8').trim() : '';
const bodies = () => listNotices().map((n: any) => n.body as string), off = () => view().shutdown;
const go = async (kind: string, on = true) => { batch.addToBatch([add('demo', kind)]); await read(); if (on) await batch.setShutdown(view().id, true); clearNotices(); batch.startBatch(view().id); };
cap.setMaxTasks(4);
batch.addToBatch([add('demo', 'KIND-CLEAR a'), add('demo', 'KIND-CLEAR b'), add('demo', 'KIND-CLEAR c')]); await read();
check('the page has the estimate before the start', view().estimate?.minutes === 60 && view().estimate?.limit === 'fits' && !view().estimate?.guess, view().estimate);
check('off unless chosen', off().on === false);
writeFileSync(`${scratch}/power.no`, '');
const denied = await batch.setShutdown(view().id, true).then(() => '', e => e.message);
check('macOS doesn\'t allow it: said when it is chosen, and it stays off', /allowed/.test(denied) && !off().on, denied);
rmSync(`${scratch}/power.no`);
await batch.setShutdown(view().id, true);
check('chosen for this batch', off().on === true && off().state === null);
clearNotices(); batch.startBatch(view().id); await ended();
check('ended: one notification says how it went and when the Mac shuts down', listNotices().length === 1 && /3 done\. The Mac shuts down at \d{1,2}:\d\d [AP]M\. Tap to keep it on/.test(bodies()[0]) && off().state === 'warned', bodies());
check('not before the warning is over', power() === '');
check('then it shuts down, once', await until(() => off().state === 'sent', 5000) && await until(() => power() === 'shutdown', 5000));
await sleep(1000); check('…and only once', power() === 'shutdown');
check('still on after a while: it says so', await until(() => off().state === 'failed', 6000) && /didn't shut down/.test(bodies()[0]), bodies());
rmSync(`${scratch}/power`);

await go('KIND-CLEAR kept'); await ended(); await batch.setShutdown(view().id, false); await sleep(3500);
check('"Keep the Mac on": it stays on', power() === '' && off().state === 'kept_on', off());
await go('KIND-CLEAR not chosen', false); await ended(); await sleep(3500);
check('the next batch starts with it off again, and nothing shuts down', power() === '' && !off().on && off().state === null, off());
await go('KIND-HANG stopped'); await until(() => !!getTask(view().notes[0].task_id!)?.session_id); batch.stopBatch(view().id); await ended(); await sleep(3500);
check('a batch they stop doesn\'t shut the Mac down', power() === '' && off().state === null, off());
await go('KIND-FAIL failed'); await ended();
check('a note that failed doesn\'t keep the Mac on', off().state === 'warned' && /1 failed\. The Mac shuts down/.test(bodies()[0]), bodies());
batch.addToBatch([add('demo', 'KIND-CLEAR next')]); await read(); await sleep(3500);
check('preparing another batch keeps it on', power() === '' && batch.batchView(batch.batchView().earlier[0].id).batch?.shutdown.state === 'kept_on');
batch.stopBatch(view().id);

// Other work on the Mac
const { startTask } = await import('../src/agent.ts');
await go('KIND-CLEAR beside another'); const beside = startTask('demo', 'KIND-HANG somebody else\'s build'); await ended();
check('another build is working: it waits, and says what for', off().state === 'waiting' && /another build is still working/.test(off().why ?? '') && /another build is still working/.test(bodies().join()), [off(), bodies()]);
await sleep(3500); check('…for as long as it takes', power() === '' && off().state === 'waiting');
const { stop } = await import('../src/agent.ts'); stop(beside.id);
check('it is done: the whole warning, in a notification of its own', await until(() => off().state === 'warned', 8000) && /^The Mac shuts down at/.test(bodies()[0]) && power() === '', bodies());
db.prepare("insert into chats (id, title, created_at, updated_at) values ('c1', 'x', ?, ?)").run(now(), now());
db.prepare("insert into chat_messages (id, chat_id, role, text, status, at) values ('m1', 'c1', 'claude', '', 'writing', ?)").run(now());
check('a chat reply that begins during the warning takes it back', await until(() => off().state === 'waiting', 2000) && /chat reply/.test(off().why ?? '') && off().at === null, off());
db.prepare("insert into approvals (id, task_id, tool, input, title, status, created_at, chat_id) values ('a1', '', 'Bash', '{}', 'Push', 'pending', ?, 'c1')").run(now());
check('one that waits for their tap doesn\'t hold it', await until(() => off().state === 'warned', 2000), off());
mkdirSync(`${scratch}/projects/demo/phone/lib`, { recursive: true }); writeFileSync(`${scratch}/projects/demo/phone/lib/main.dart`, 'void main() {}\n');
db.prepare("insert into projects (name, description, updated_at, folder, works) values ('devos-app', '', ?, ?, 1)").run(now(), `${scratch}/projects/demo`);
(await import('../src/apps.ts')).install();
check('DevOS building its own app: it waits for that too', await until(() => off().state === 'waiting', 2000) && /its own app/.test(off().why ?? ''), off());
check('…and warns again once it has ended', await until(() => off().state === 'warned', 8000) && power() === '', off());

// DevOS or the Mac starting again meanwhile, and a Mac that slept
batch.shutdownAfterRestart(Date.now() - 86_400_000);
check('DevOS restarted during the warning: the whole warning again', off().state === 'waiting' && await until(() => off().state === 'warned', 2000));
db.prepare('update batches set shutdown_at = ? where id = ?').run(new Date(Date.now() - 300_000).toISOString(), view().id); await sleep(1000);
check('woken long after its time: it stays on', power() === '' && off().state === 'kept_on' && /asleep/.test(off().why ?? ''), off());
const state = (s: string) => db.prepare('update batches set shutdown_state = ?, shutdown_at = ? where id = ?').run(s, now(), view().id);
state('warned'); batch.shutdownAfterRestart(Date.now() + 1000);
check('the Mac was turned on again before its time: it stays on', off().state === 'kept_on' && /restarted/.test(off().why ?? ''), off());
state('sent'); batch.shutdownAfterRestart(Date.now() + 1000); await sleep(3000);
check('it went down as asked: said so, and not done again', off().state === 'done' && power() === '', off());
}


if (only === 'fit') {
// ---- Notes of one project that fit together (ADR 0025) ----
const { sharedFiles } = await import('../src/batchrules.ts');
const review = await import('../src/review.ts');
const { fitToBase } = await import('../src/agent.ts');
check('two notes share a file, or one names the folder of the other\'s', sharedFiles(['src/a.ts', './docs/'], ['docs/adr/1.md', 'src/a.ts', 'src/ab.ts']).join() === 'src/a.ts,docs/adr/1.md' && !sharedFiles(['src/a'], ['src/ab', 'lib/a']).length && sharedFiles(['lib/**'], ['lib/x.dart']).join() === 'lib/x.dart');
const file = (id: string, f = 'greet.js') => readFileSync(`${getTask(of(id).task_id!)!.worktree}/${f}`, 'utf8'), main = (f = 'greet.js') => git('demo', 'show', `main:${f}`);
const no = async (f: () => unknown) => { try { await f(); return ''; } catch (e) { return (e as Error).message; } };
const a = add('demo', 'KIND-ADD ADD(greet.js|one) FILES(greet.js)'), b = add('demo', 'KIND-ADD ADD(greet.js|two) FILES(greet.js,README.md)'), c = add('demo', 'KIND-ADD ADD(greet.js|three) FILES(other.js)'),
  d = add('demo', 'KIND-ADD ADD(d.txt|four) FILES(d.txt)'), late = add('demo', 'KIND-ADD ADD(e.txt|five) FILES(e.txt)'), asked = add('demo', 'KIND-ADD ADD(f.txt|six) FILES(f.txt) ASKME'), never = add('demo', 'KIND-ADD ADD(g.txt|seven) ASKME');
batch.addToBatch([a, b, c, d]); await read();
check('before the start it says which note goes after which', of(b).after?.files.join() === 'greet.js' && !of(a).after && !of(c).after && !of(d).after, of(b).after);
batch.startBatch(view().id); const id1 = view().id;
check('one that changes the same file waits for the first; the next one goes', of(a).state === 'running' && of(b).state === 'queued' && of(c).state === 'running', view().notes.map(n => n.state));
clearNotices();
batch.addToBatch([late, asked, never]);
check('a note picked while it runs joins that batch', view().id === id1 && view().notes.length === 7);
await until(() => of(asked).asks.length === 1 && of(never).asks.length === 1);
check('its questions are asked, and it isn\'t built before they are answered', of(asked).state === 'ready' && await until(() => listNotices().some(n => /you added to your batch has/.test(n.body))), listNotices().map((n: any) => n.body));
asks.answer(of(asked).asks[0].id, 'allow', undefined, { 'Big or small?': 'Big' });
await until(() => view().id !== id1);
const v1 = () => batch.batchView(id1).batch as View, of1 = (id: string) => v1().notes.find(n => n.id === id)!, task = (id: string) => of1(id).task_id!;
check('it ends with all of them done, the added ones too', v1().status === 'done' && [a, b, c, d, late, asked].every(id => of1(id).state === 'done' && of1(id).fit === 'ok'), v1().notes.map(n => [n.title.slice(9, 30), n.state, n.fit, n.why]));
check('one never answered is not lost: it is in the next batch, with its question', view().status === 'draft' && view().notes.length === 1 && of(never).asks[0]?.status === 'pending' && ideas.getIdea(never)?.status === 'idea', view().notes.map(n => n.state));
batch.stopBatch(view().id);
const starts = agentLog().filter(l => l.add), first = (line: string) => starts.find(l => l.add === line)!;
check('the second started on top of the first one\'s work, and was told so', /\/\/ one/.test(first('two').was) && /already in your copy[^\n]*\n- "KIND-ADD ADD\(greet\.js\|one\)/.test(first('two').prompt), first('two').was);
check('one with nothing in common started from the project as it is, and knows of the others', first('four').was === '' && /Other notes of the same project/.test(first('four').prompt) && JSON.parse(getTask(task(d))!.builds_on!).length === 0);
const rounds = starts.filter(l => /doesn't go together/.test(l.prompt));
check('one that changed the same lines unplanned was fitted in by its own build, with both sides before it', rounds.some(l => l.add === 'three' && /<<<<<<< [\s\S]*\/\/ one|\/\/ one[\s\S]*>>>>>>> /.test(l.was)) && /"KIND-ADD ADD\(greet\.js\|one\)/.test(rounds[0].prompt) && /greet\.js/.test(rounds[0].prompt), rounds.map(l => l.add));
check('nothing is merged by itself', !/\/\//.test(main()));
const cb = review.changes(task(b)), cc = review.changes(task(c));
check('the review of each shows only what it changed itself', [cb, cc].every((x, i) => x.files.length === 1 && x.files[0].additions === 1 && x.files[0].patch.includes(`+// ${['two', 'three'][i]}`)), [cb, cc].map(x => x.files.map(f => f.patch)));
check('and which one goes first; merging before it is refused', cb.builds_on.length > 0 && /builds on ".*one.*merge that first/.test(await no(() => review.merge(task(b)))), cb.builds_on);
check('one that others stand on can\'t be thrown away under them', /built on top of it/.test(await no(() => review.discard(task(a)))));
const m = await batch.mergeBatch(id1, 'demo');
check('one tap merges them all, each after what it stands on', m.merged.length === 6 && !m.left.length && ['one', 'two', 'three'].every(x => main().split('\n').filter(l => l === `// ${x}`).length === 1) && !/[<=>]{7}/.test(main()) && ['d.txt', 'e.txt', 'f.txt'].every(f => /\/\//.test(main(f))), [m.merged.length, m.left, main()]);
check('their notes are built, and nothing is left to merge', [a, b, c, d].every(id => ideas.getIdea(id)?.status === 'built') && /nothing of this project/.test(await no(() => batch.mergeBatch(id1, 'demo'))) && git('demo', 'branch', '--list', 'devos/*') === '');

// A clash its build can't settle, and one cut off
const x = add('demo', 'KIND-ADD ADD(README.md|eight)'), y = add('demo', 'KIND-ADD ADD(README.md|stubborn nine)');
batch.addToBatch([x, y]); await read(); batch.startBatch(view().id); await ended();
const won = x, lost = y, lostTask = () => getTask(of(lost).task_id!)!;
check('a clash that stays unsettled needs you, and says with what', of(won).state === 'done' && of(lost).state === 'needs_you' && /same lines as ".*, in README\.md.*What it built is kept/.test(of(lost).why ?? ''), of(lost).why ?? '');
check('its own work is as it was, without conflict marks', /stubborn nine/.test(file(lost, 'README.md')) && !/eight|<<<<|>>>>/.test(file(lost, 'README.md')) && lostTask().builds_on === '[]' && git('demo', 'status', '--porcelain') === '', file(lost, 'README.md'));
await batch.mergeBatch(view().id, 'demo');
check('after the other is merged it conflicts, and "Fit it in" lets its build settle that', review.changes(lostTask().id).merge === 'conflict' && of(won).state === 'merged');
fitToBase(lostTask().id); await until(() => lostTask().status === 'done');
check('…then it merges like any other', review.changes(lostTask().id).merge !== 'conflict' && !!(await review.merge(lostTask().id)) && /eight/.test(main('README.md')) && /nine/.test(main('README.md')), main('README.md'));
const h1 = add('demo', 'KIND-ADD ADD(h.txt|ten)'), h2 = add('demo', 'KIND-ADD ADD(h.txt|hang eleven)');
batch.addToBatch([h1, h2]); await read(); batch.startBatch(view().id);
const hang = () => [h1, h2].find(id => of(id).fit === 'fixing');
await until(() => !!hang() && agentLog().filter(l => l.add?.startsWith('hang')).length === 2 || view().status === 'done'); const cut = hang();
batch.stopBatch(view().id); await ended(); await until(() => !hang(), 5000);
check('stopped while it was being fitted in: its own work is as it was', cut === h2 && of(h2).fit === 'clash' && file(h2, 'h.txt') === '// hang eleven\n', [of(h2).state, of(h2).fit, of(h2).why, cut && file(h2, 'h.txt')]);
}

if (only === 'restart') {
// ---- The restart ----
const lines = (d: unknown) => { for (const l of String(d).split('\n').filter(x => /^(PASS|FAIL)/.test(x))) { console.log(l); count++; if (l.startsWith('FAIL')) failed++; } };
const self = (p: string) => { const c = spawn('node_modules/.bin/tsx', ['scripts/batch-test.ts', root], { env: { ...process.env, PHASE: p }, stdio: ['ignore', 'pipe', 'inherit'], detached: p !== 'after' }); c.stdout!.on('data', lines); return c; };
for (const p of ['ask', 'crash']) {
  const c = self(p), up = await new Promise<boolean>(r => { c.stdout!.on('data', d => { if (/^up/m.test(String(d))) r(true); }); c.on('exit', () => r(false)); });
  try { process.kill(-c.pid!, 'SIGKILL'); } catch {}   // its own process group: that companion and its agents
  check(`restart: killed ${p === 'ask' ? 'while its questions wait' : 'with two builds at work'}`, up);
}
const second = self('after');
check('restart: all of it', await new Promise<boolean>(r => second.on('exit', c => r(c === 0))));
}
finish();
