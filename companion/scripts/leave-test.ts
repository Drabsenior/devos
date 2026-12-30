// End to end: the permission memory pre-approves familiar work, and the guard still asks for risky commands.
// A test companion on 127.0.0.1:8798 with its own data folder; agents work in a project-a made for the test. Two tiny Haiku tasks.
// Usage: npx tsx scripts/leave-test.ts <scratch dir>
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]);
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
{ const repo = `${scratch}/projects/project-a`; mkdirSync(repo, { recursive: true }); writeFileSync(`${repo}/README.md`, 'a\n');
  for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.name', 'Test'], ['config', 'user.email', 'test@localhost'], ['add', '.'], ['commit', '-q', '-m', 'init']]) execFileSync('git', ['-C', repo, ...a]); }
const t0 = Date.now(); const say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${s}`);

// Seed the memory as if these had been allowed from the phone before (one from another project).
{ const { remember } = await import('../src/memory.ts');
  const r = (tool: string, suggested: string[], answer: 'allow' | 'deny', project = 'project-a') => remember({ project, task_id: 'seed', tool, input: {}, suggested, answer, source: 'seed' });
  r('Write', [], 'allow'); r('Bash', ['Bash(git add *)'], 'allow', 'project-b'); r('Bash', ['Bash(git commit *)'], 'allow'); r('Bash', ['Bash(rm NOTE.md)'], 'deny'); }

const port = 8798;   // outside the preview ports (8791 to 8795) the real companion listens on
const companion = spawn('node_modules/.bin/tsx', ['src/main.ts'], { env: { ...process.env, DEVOS_HOST: '127.0.0.1', DEVOS_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
companion.stderr.on('data', d => { const s = String(d); if (!/ExperimentalWarning|trace-warnings/.test(s)) process.stderr.write(s); });
await new Promise<void>(r => companion.stdout.on('data', d => { if (/listening/.test(String(d))) r(); }));
const TOKEN = readFileSync(`${scratch}/data/token`, 'utf8').trim(); const URL_ = `http://127.0.0.1:${port}`;
const api = async (path: string, body?: unknown) => (await fetch(URL_ + path, { method: body ? 'POST' : 'GET',
  headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); say(`${ok ? 'PASS' : 'FAIL'} ${n} ${d}`); };
const A = (await api('/api/tasks', { project: 'project-a', queue: true, prompt:
  'Create a file NOTE.md containing the word hi. Then run `git add NOTE.md` and then `git commit -m "add note"`, as two separate Bash commands. Then reply done.' })).task;
const B = (await api('/api/tasks', { project: 'project-a', queue: true, prompt:
  'Run exactly this one Bash command and nothing else: git commit --allow-empty --amend --no-edit. Then reply with what happened.' })).task;
check('tasks are queued, not started', A.status === 'queued' && B.status === 'queued');

const lc = await api('/api/leave-check');
say(`checks: ${lc.checks.map((c: any) => `${c.level}:${c.title}`).join(' | ')}`);
const pa = lc.tasks.find((t: any) => t.task.id === A.id);
say(`proposed for A: ${pa.allow.map((a: any) => a.label).join(' | ')} · said no before: ${pa.denied_before.map((d: any) => d.label).join(' | ')}`);
const editRule = `Edit(/${scratch}/projects/.devos-worktrees/project-a-${A.id}/**)`;
check('proposal has the remembered rules, edits re-scoped', ['Bash(git add *)', 'Bash(git commit *)', editRule].every(r => pa.allow.some((a: any) => a.rule === r)));
check('"you said no" listed, not proposed', pa.denied_before.some((d: any) => d.rule === 'Bash(rm NOTE.md)'));

const asked: Record<string, any[]> = { [A.id]: [], [B.id]: [] }; const finished = new Set<string>();
const ws = new (await import('ws')).default(`ws://127.0.0.1:${port}/ws?t=${TOKEN}`);
const done = new Promise<void>(res => ws.on('message', async raw => {
  const m = JSON.parse(String(raw)); if (m.type !== 'event') return; const e = m.event, d = e.data;
  if (!(e.task_id in asked)) return;
  if (e.kind === 'tool') say(`${e.task_id === A.id ? 'A' : 'B'} tool: ${d.title}`);
  if (e.kind === 'approval' && d.status === 'pending') {
    asked[e.task_id].push(d); say(`${e.task_id === A.id ? 'A' : 'B'} ASKED: ${d.title} · reason: ${d.reason ?? '-'}`);
    await api(`/api/approvals/${d.id}`, { decision: 'deny', message: 'Not this one (test).' });
  }
  if (e.kind === 'task' && ['done', 'failed', 'interrupted', 'needs_you'].includes(d.status)) { finished.add(e.task_id); if (finished.size === 2) res(); }
}));
await new Promise(r => ws.on('open', r));
const approve = await api('/api/leave-check', { tasks: [A, B].map(t => ({ id: t.id, rules: lc.tasks.find((x: any) => x.task.id === t.id).allow.map((a: any) => a.rule) })) });
say(`started: ${approve.started?.map((t: any) => `${t.id}:${t.status}`).join(', ') ?? JSON.stringify(approve)}`);
await Promise.race([done, new Promise(r => setTimeout(r, 4 * 60_000))]);
const tasks = (await api('/api/tasks')).tasks; const a = tasks.find((t: any) => t.id === A.id), b = tasks.find((t: any) => t.id === B.id);
check('A finished with zero phone approvals', a.status === 'done' && asked[A.id].length === 0, `${a.status}, asked ${asked[A.id].length}`);
check('B\'s --amend still asked, with the guard\'s reason', asked[B.id].some(x => /amend/.test(x.title) && /DevOS guard/.test(x.reason ?? '')), asked[B.id].map(x => x.reason).join(' | '));
const { db } = await import('../src/db.ts');
const remembered = (db.prepare("select count(*) n from permission_memory where source = 'phone' and answer = 'deny' and input like '%amend%'").get() as any).n;
check('the phone\'s "no" to the amend was remembered', remembered > 0, `${remembered} entries`);
for (const t of [A, B]) await api(`/api/tasks/${t.id}/discard`, {});
console.log('\n' + checks.join('\n'));
ws.close(); companion.kill(); setTimeout(() => process.exit(0), 500);
