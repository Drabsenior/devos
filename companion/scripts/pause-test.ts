// Pause (ADR 0047): a build stops after the step it's on, keeps its conversation and copy, and goes on when tapped or when
// the session resets. A made-up project in a throwaway database; the agent is a stand-in program that takes a step, runs
// DevOS's own hooks after it (as Claude Code does) or asks for a permission, when told to. No Claude calls; a few seconds.
// Usage: npx tsx scripts/pause-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]), home = `${scratch}/projects`, ctl = `${scratch}/ctl`;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(ctl, { recursive: true });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
const repo = `${home}/card-api`;
mkdirSync(repo, { recursive: true }); git(repo, 'init', '-q', '-b', 'main'); writeFileSync(`${repo}/README.md`, 'card-api\n');
git(repo, 'add', '.'); git(repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'init');

// It writes each message it gets to <ctl>/<its folder>.said, then does what <ctl>/<its folder>.do says, once each:
// step (a tool call, then the after-the-tools hook: ends there if the hook says stop), ask (a permission), ok, fail.
writeFileSync(`${scratch}/claude`, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const fs = require('fs'), me = '${ctl}/' + require('path').basename(process.cwd()), say = o => process.stdout.write(JSON.stringify(o) + '\\n');
const at = process.argv.findIndex(a => a.startsWith('--resume')), id = at > 0 ? process.argv[at].split('=')[1] || process.argv[at + 1] : '00000000-0000-4000-8000-' + String(process.pid).padStart(12, '0');
let hooks = {}, timer, n = 0;
const result = o => { clearInterval(timer); say({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', num_turns: 1, total_cost_usd: 0, session_id: id, ...o }); setTimeout(() => process.exit(0), 50); };
const failed = { subtype: 'error_during_execution', is_error: true };
function watch() {
  timer = setInterval(() => {
    if (!fs.existsSync(me + '.do')) return; const what = fs.readFileSync(me + '.do', 'utf8'); if (!what) return; fs.unlinkSync(me + '.do');
    if (what === 'ok') result({ terminal_reason: 'completed' });
    if (what === 'fail') result(failed);
    if (what === 'ask') say({ type: 'control_request', request_id: 'ask1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'brew install thing' }, tool_use_id: 'a1' } });
    if (what === 'step') { n++; fs.appendFileSync(me + '.steps', 'x');
      say({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't' + n, name: 'Bash', input: { command: 'echo ' + n } }] }, session_id: id });
      fs.writeFileSync('step-' + Date.now() + '.txt', 'x');
      say({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't' + n, content: String(n) }] }, session_id: id });
      const h = (hooks.PostToolBatch || [])[0];
      if (h) say({ type: 'control_request', request_id: 'batch' + n, request: { subtype: 'hook_callback', callback_id: h.hookCallbackIds[0], input: { hook_event_name: 'PostToolBatch', tool_calls: [], session_id: id, cwd: process.cwd() } } });
    }
  }, 30);
}
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') {
    if (m.request.subtype === 'initialize') hooks = m.request.hooks || {};
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
    if (m.request.subtype === 'interrupt') result(failed);
  } else if (m.type === 'control_response') {
    if (m.response.response && m.response.response.continue === false) result({ result: '', terminal_reason: 'hook_stopped' });
  } else if (m.type === 'user') {
    const c = m.message.content; fs.appendFileSync(me + '.said', JSON.stringify({ text: typeof c === 'string' ? c : c.map(b => b.text).join(''), resumed: at > 0 }) + '\\n');
    say({ type: 'system', subtype: 'init', session_id: id, model: 'claude-haiku-stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
    watch();
  }
}).on('close', () => process.exit(0));
`);
chmodSync(`${scratch}/claude`, 0o755);
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: home, DEVOS_WORKTREES: `${scratch}/worktrees`, DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects`, DEVOS_STT: 'off' });

const checks: string[] = []; const check = (name: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end && !ok()) await wait(30); return ok(); };
const { startTask, stop, pause, resume, resumesAt } = await import('../src/agent.ts');
const { db, getTask, markInterrupted, pendingApprovals } = await import('../src/db.ts');
const { setClaudeChoice } = await import('../src/claude.ts');
const { setReadings, setMaxTasks } = await import('../src/capacity.ts');
await import('../src/chat.ts'); await import('../src/plans.ts');
const { startSessions, addNext } = await import('../src/session.ts');
const { resumePaused } = await import('../src/autorun.ts');
const { onRateLimitEvent } = await import('../src/usage.ts');
const { makeServer } = await import('../src/server.ts');
setReadings(() => ({ pressure: 1, free_pct: 60, segments_pct: 5, load: 1 })); setMaxTasks(4);   // whatever else this Mac is doing
setClaudeChoice('haiku', 'low'); startSessions();
const TOKEN = 'pause-test-token-0123456';
const srv = makeServer(TOKEN); await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
const post = async (path: string, body: unknown = {}) => {
  const r = await fetch(`http://127.0.0.1:${(srv.address() as { port: number }).port}${path}`, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } });
  return { status: r.status, j: await r.json() as any };
};
const key = (id: string) => `card-api-${id}`;
const said = (id: string): { text: string; resumed: boolean }[] => existsSync(`${ctl}/${key(id)}.said`) ? readFileSync(`${ctl}/${key(id)}.said`, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l)) : [];
const steps = (id: string) => existsSync(`${ctl}/${key(id)}.steps`) ? readFileSync(`${ctl}/${key(id)}.steps`, 'utf8').length : 0;
const tell = (id: string, what: 'step' | 'ask' | 'ok' | 'fail') => writeFileSync(`${ctl}/${key(id)}.do`, what);
const status = (id: string) => getTask(id)!.status;
const kinds = (id: string) => (db.prepare('select kind from events where task_id = ? order by id').all(id) as { kind: string }[]).map(e => e.kind);
const hour = 3_600_000;
const reading = (five: number, week: number, fiveResets = Date.now() + 2 * hour, weekResets = Date.now() + 48 * hour) => onRateLimitEvent({ unifiedWindows: {
  five_hour: { utilization: five, resetsAt: Math.round(fiveResets / 1000) }, seven_day: { utilization: week, resetsAt: Math.round(weekResets / 1000) } } }, 'main');
const all: string[] = [];
const build = async (prompt: string) => { const t = startTask('card-api', prompt); all.push(t.id); await until(() => said(t.id).length === 1 && !!getTask(t.id)!.session_id); return t.id; };

try {
  const sessionResets = Math.round((Date.now() + 2 * hour) / 1000) * 1000;
  check('with no reading of the session, a paused build waits a session’s length at most', Math.abs(Date.parse(resumesAt()) - Date.now() - 5 * hour) < 5000);
  reading(0.4, 0.3, sessionResets);
  check('…with one, until the session resets', Date.parse(resumesAt()) === sessionResets, resumesAt());

  // Pause after the step it's on, and continue with a tap.
  const a = await build('Add a cart'), session = getTask(a)!.session_id;
  tell(a, 'step'); await until(() => steps(a) === 1 && kinds(a).includes('tool_result'));
  await wait(200);
  check('a step without a pause goes on', status(a) === 'running');
  let r = await post(`/api/tasks/${a}/pause`);
  check('Pause: taken, and it goes on until the step is over', r.status === 200 && r.j.task.status === 'running' && !!getTask(a)!.pause);
  r = await post(`/api/tasks/${a}/pause`);
  check('…sent twice, the same', r.status === 200 && kinds(a).filter(k => k === 'pausing').length === 1);
  addNext(a, 'Then add a total');
  tell(a, 'step'); await until(() => status(a) === 'paused');
  check('the step ends and it is paused', status(a) === 'paused' && steps(a) === 2, status(a));
  check('…with when it goes on by itself', Date.parse(JSON.parse(getTask(a)!.pause!).until) === sessionResets);
  check('…said in its log, with no result as if it had finished or failed', kinds(a).includes('paused') && !kinds(a).includes('result') && !kinds(a).includes('error'));
  check('…its work committed on its branch, the conversation kept', await until(() => kinds(a).includes('snapshot')) && getTask(a)!.session_id === session);
  await wait(300);
  check('…and what was put up next waits', status(a) === 'paused' && said(a).length === 1 && !!getTask(a)!.up_next);
  check('nothing goes on before the reset', resumePaused(sessionResets - 60_000).length === 0 && status(a) === 'paused');
  r = await post(`/api/tasks/${a}/resume`, { message: 'continue' });
  await until(() => said(a).length === 2);
  check('a tap continues the same conversation', r.status === 200 && said(a)[1].resumed && said(a)[1].text.endsWith('continue') && !getTask(a)!.pause && status(a) === 'running', said(a)[1]?.text);
  tell(a, 'ok'); await until(() => said(a).length === 3);
  check('…and then what was up next', said(a)[2].text.endsWith('Then add a total'));
  tell(a, 'ok'); await until(() => status(a) === 'done');

  // Keep going, and a build that finishes before the pause takes hold.
  const b = await build('Add search');
  await post(`/api/tasks/${b}/pause`);
  r = await post(`/api/tasks/${b}/resume`, { message: 'continue' });
  check('Keep going before the step is over: no pause', r.status === 200 && !getTask(b)!.pause && status(b) === 'running' && said(b).length === 1);
  tell(b, 'step'); await until(() => steps(b) === 1); await wait(300);
  check('…the step ends and it goes on', status(b) === 'running');
  await post(`/api/tasks/${b}/pause`); tell(b, 'ok'); await until(() => status(b) !== 'running');
  check('one that finishes first is finished, not paused', status(b) === 'done' && !getTask(b)!.pause, status(b));
  r = await post(`/api/tasks/${b}/pause`);
  check('a finished build has nothing to pause', r.status === 400 && /nothing to pause/.test(r.j.error), r.j.error);

  // Waiting for a tap: no step is under way.
  const c = await build('Install a tool');
  tell(c, 'ask'); await until(() => status(c) === 'waiting_approval');
  await post(`/api/tasks/${c}/pause`); await until(() => status(c) === 'paused');
  check('asking for a permission, it pauses at once and takes the question back', status(c) === 'paused' && !pendingApprovals().some(x => x.task_id === c) && !kinds(c).includes('error'), status(c));

  // Stop.
  db.prepare("update tasks set next_message = 'and tell me when it is in' where id = ?").run(c);
  r = await post(`/api/tasks/${c}/stop`); await wait(300);
  check('…a message waiting behind it isn’t sent, so it stays stopped: it waits under Up next', said(c).length === 1 && !getTask(c)!.next_message && /and tell me/.test(getTask(c)!.up_next ?? ''));
  check('Stop on a paused build ends it for good', status(c) === 'interrupted' && !getTask(c)!.pause && resumePaused(Date.now() + 24 * hour).length === 0, status(c));
  const d = await build('Add a footer');
  await post(`/api/tasks/${d}/pause`); await post(`/api/tasks/${d}/stop`); await until(() => status(d) !== 'running');
  check('Stop wins over a pause still waiting for its step', status(d) === 'interrupted' && !getTask(d)!.pause, status(d));

  // By itself, when the session resets.
  reading(0.4, 0.3, sessionResets);
  const e = await build('Add a header');
  await post(`/api/tasks/${e}/pause`); tell(e, 'step'); await until(() => status(e) === 'paused'); await wait(200);
  check('a week that is used up holds it until the week resets', resumePaused(sessionResets + 60_000, [{ window: 'seven_day', label: 'This week', utilization: 100, resets_at: new Date(sessionResets + 3 * hour).toISOString(), stale: false }]).length === 0
    && status(e) === 'paused' && Date.parse(JSON.parse(getTask(e)!.pause!).until) === sessionResets + 3 * hour);
  const went = resumePaused(sessionResets + 4 * hour, []);
  await until(() => said(e).length === 2);
  check('at the reset it goes on by itself', went.join() === e && said(e)[1].resumed && status(e) === 'running' && !getTask(e)!.pause);
  check('…marked as resumed by DevOS', (db.prepare("select json_extract(data, '$.auto') a from events where task_id = ? and kind = 'resumed'").get(e) as { a: number }).a === 1);
  tell(e, 'ok'); await until(() => status(e) === 'done');

  // Waiting for room on the Mac.
  setMaxTasks(1);
  const f = await build('Add a sidebar');
  const g = startTask('card-api', 'Add a menu'); all.push(g.id);
  check('a second build waits for room', status(g.id) === 'queued');
  await post(`/api/tasks/${g.id}/pause`);
  check('…paused, it doesn’t start', status(g.id) === 'paused' && said(g.id).length === 0);
  r = await post(`/api/tasks/${g.id}/resume`, { message: 'and a logo' });
  check('…and takes no message before it has started', r.status === 400 && /hasn't started/.test(r.j.error), r.j.error);
  await post(`/api/tasks/${g.id}/resume`, { message: 'continue' });
  check('…continued, it waits its turn again', status(g.id) === 'queued' && !getTask(g.id)!.pause);
  await post(`/api/tasks/${g.id}/pause`); await post(`/api/tasks/${g.id}/stop`);
  check('…and stopped before it began, it is removed', status(g.id) === 'discarded', status(g.id));
  setMaxTasks(4);

  // Offline, and a restart of DevOS.
  await post(`/api/tasks/${f}/pause`); tell(f, 'fail'); await until(() => status(f) !== 'running');
  check('a failure while it was to pause leaves it paused', status(f) === 'paused', status(f));
  db.prepare("update tasks set status = 'paused_offline', pause = null where id = ?").run(f);
  await post(`/api/tasks/${f}/pause`);
  check('one waiting for the internet can be paused', status(f) === 'paused' && !!getTask(f)!.pause);
  db.prepare("update tasks set status = 'paused_offline', pause = null where id = ?").run(f);
  await post(`/api/tasks/${f}/stop`);
  check('…or stopped, and then it no longer comes back by itself', status(f) === 'interrupted');
  const h = await build('Add a banner');
  await post(`/api/tasks/${h}/pause`); markInterrupted();
  check('a restart of DevOS leaves a pausing build paused', status(h) === 'paused' && !!getTask(h)!.pause);
  db.prepare("update tasks set status = 'running' where id = ?").run(h); tell(h, 'step'); await until(() => status(h) === 'paused');
} finally {
  srv.close(); srv.closeAllConnections();
  for (const id of all) try { stop(id); } catch { /* not started */ }
  await until(() => !all.some(id => status(id) === 'running'), 10_000);
}
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
