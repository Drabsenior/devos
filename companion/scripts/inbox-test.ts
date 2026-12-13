// The thought inbox and router (ADR 0012): six thoughts, one Haiku router call each, then acting on them.
// A test companion on 127.0.0.1:8795 with its own data folder. No agent runs (queued tasks are discarded).
// Usage: npx tsx scripts/inbox-test.ts <scratch dir>
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, mkdirSync, existsSync } from 'node:fs';

const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`;
const t0 = Date.now(); const say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${s}`);
const SANDBOX = `${process.env.HOME}/devos-spike-sandbox`; const NEW = 'photo-renamer-test';
if (existsSync(`${SANDBOX}/${NEW}`)) throw new Error(`${NEW} is left over from an earlier run; remove it first`);

// A finished task to follow up on, as if it had run before.
{ const { db, now } = await import('../src/db.ts');
  db.prepare('insert into tasks (id, project, prompt, status, created_at, updated_at) values (?, ?, ?, ?, ?, ?)')
    .run('d00d0001', 'project-a', 'Add a formatDuration(seconds) helper that prints minutes and seconds, like 1m 05s', 'done', now(), now()); }

const port = 8795;
const companion = spawn('node_modules/.bin/tsx', ['src/main.ts'], { env: { ...process.env, DEVOS_HOST: '127.0.0.1', DEVOS_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
companion.stderr.on('data', d => { const s = String(d); if (!/ExperimentalWarning|trace-warnings/.test(s)) process.stderr.write(s); });
await new Promise<void>(r => companion.stdout.on('data', d => { if (/listening/.test(String(d))) r(); }));
const TOKEN = readFileSync(`${scratch}/data/token`, 'utf8').trim(); const URL_ = `http://127.0.0.1:${port}`;
const api = async (path: string, body?: unknown) => {
  const r = await fetch(URL_ + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, ...(await r.json() as any) };
};
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); say(`${ok ? 'PASS' : 'FAIL'} ${n} ${d}`); };

try {
  await api('/api/projects/project-a', { description: 'Small JavaScript math utility library: add, multiply, power, duration formatting, with node:test tests.' });
  const pr = await api('/api/projects/project-b', { description: 'Node app configuration loader (reads config files and defaults), with tests.' });
  check('project descriptions are saved', pr.details?.find((p: any) => p.name === 'project-a')?.own === true);

  const thoughts: [string, string][] = [
    ['add a power function to the math utils, with a test', 'new_task:project-a'],
    ['the config loader should also read values from environment variables', 'new_task:project-b'],
    ['also make the duration helper handle hours, like 1h 02m', 'follow_up:d00d0001'],
    ['start a tiny CLI that renames my photos by the date they were taken', 'new_project'],
    ['remember to renew the domain name next week', 'note'],
    ["what's the difference between JWT and session cookies?", 'note'],
  ];
  const items: any[] = [];
  for (const [text] of thoughts) items.push((await api('/api/inbox', { text })).item);
  check('thoughts are saved and being sorted', items.every(i => i?.status === 'routing'));

  const end = Date.now() + 120_000; let list: any[] = [];
  while (Date.now() < end) { list = (await api('/api/inbox')).items; if (items.every(i => list.find(l => l.id === i.id)?.status === 'new')) break; await new Promise(r => setTimeout(r, 1000)); }
  let right = 0; let cost = 0;
  for (const [k, [text, want]] of thoughts.entries()) {
    const it = list.find(l => l.id === items[k].id); const s = it?.suggestion ? JSON.parse(it.suggestion) : null; cost += it?.cost_usd ?? 0;
    const got = !s ? `error: ${it?.error}` : s.decision === 'new_task' ? `new_task:${s.project}` : s.decision === 'follow_up' ? `follow_up:${s.task_id}` : s.decision;
    const ok = got === want; if (ok) right++;
    say(`${ok ? 'ok  ' : 'MISS'} "${text.slice(0, 50)}" → ${got}${s ? ` (${s.confidence}, "${s.title}") ${s.reason}` : ''}`);
  }
  check('router suggestions', right >= 5, `${right}/6 as expected, about $${cost.toFixed(4)}`);

  // Acting: queue the first as suggested, a new project (queued), keep a note, dismiss one, and refuse acting twice.
  const s0 = JSON.parse(list.find(l => l.id === items[0].id).suggestion);
  const a0 = await api(`/api/inbox/${items[0].id}/act`, { action: 'queue', project: s0.project });
  check('queue a thought as a task', a0.item?.status === 'sent' && !!a0.item.task_id && a0.item.agreed === 1, `agreed=${a0.item?.agreed}`);
  const again = await api(`/api/inbox/${items[0].id}/act`, { action: 'queue', project: 'project-a' });
  check('a thought can only be acted on once', again.status >= 400, String(again.error ?? ''));
  const a3 = await api(`/api/inbox/${items[3].id}/act`, { action: 'new_project', project: NEW, queue: true });
  check('new project: folder with a git repo, first task queued', a3.item?.status === 'sent' && existsSync(`${SANDBOX}/${NEW}/.git`) && existsSync(`${SANDBOX}/${NEW}/README.md`), String(a3.error ?? ''));
  const bad = await api(`/api/inbox/${items[1].id}/act`, { action: 'new_project', project: '../escape' });
  check('new project names are checked', bad.status >= 400 && !existsSync(`${SANDBOX}/../escape`), String(bad.error ?? ''));
  const a4 = await api(`/api/inbox/${items[4].id}/act`, { action: 'note' });
  const a5 = await api(`/api/inbox/${items[5].id}/act`, { action: 'dismiss' });
  const after = (await api('/api/inbox')).items;
  check('keep as note / dismiss', a4.item?.status === 'note' && a5.item?.status === 'dismissed' && !after.some((l: any) => l.id === items[5].id));
  const st = (await api('/api/inbox')).stats; say(`router taken: ${st.agreed}/${st.decided}`);

  for (const id of [a0.item?.task_id, a3.item?.task_id].filter(Boolean)) await api(`/api/tasks/${id}/discard`, {});
} finally {
  companion.kill();
  rmSync(`${SANDBOX}/${NEW}`, { recursive: true, force: true });
}
console.log(`\n${checks.join('\n')}\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(0);
