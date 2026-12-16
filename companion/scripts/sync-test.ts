// What the phone reloads after a reconnect (2026-12-16 sync fixes): the current tasks and open questions, and one task's
// whole log even when it's older than the 2,000 events a reconnect replays. Starts its own companion on a spare port.
// Usage: npx tsx scripts/sync-test.ts <scratch dir>
import { rmSync } from 'node:fs';
const root = process.argv[2]; if (!root) throw new Error('scratch dir required');
rmSync(root, { recursive: true, force: true });
process.env.DEVOS_DATA = `${root}/data/`;
const { db, now } = await import('../src/db.ts');
const { emit, eventsSince } = await import('../src/events.ts');
const { makeServer } = await import('../src/server.ts');
const { token: makeToken } = await import('../src/config.ts');

const results: string[] = [];
const check = (name: string, ok: boolean, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);

const addTask = (id: string, at: string) => db.prepare('insert into tasks (id, project, prompt, status, created_at, updated_at) values (?, ?, ?, ?, ?, ?)').run(id, 'p', `task ${id}`, 'done', at, at);
addTask('aaaa0001', '2026-01-01T00:00:00Z');
emit('aaaa0001', 'text', { text: 'first step of an old task' });
emit('aaaa0001', 'result', { ok: true, status: 'done', text: 'done' });
for (let i = 0; i < 2100; i++) emit(null, 'usage', { n: i });   // pushes the old task out of the replay
addTask('aaaa0002', now());
db.prepare("insert into approvals (id, task_id, tool, input, title, status, created_at) values ('ap000001', 'aaaa0002', 'Bash', '{}', 'Run: x', 'pending', ?)").run(now());

check("a reconnect's replay misses the old task's steps", !eventsSince(0).some(e => e.task_id === 'aaaa0001'));

const token = makeToken();
const srv = makeServer(token);
await new Promise<void>(r => srv.listen(8797, '127.0.0.1', () => r()));
const get = async (p: string) => (await fetch(`http://127.0.0.1:8797${p}`, { headers: { authorization: `Bearer ${token}` } })).json() as any;

const all = await get('/api/tasks?limit=300');
check('the task list has both tasks', all.tasks.map((t: any) => t.id).sort().join() === 'aaaa0001,aaaa0002', all.tasks.map((t: any) => t.id).join());
check('…and the open question', all.approvals.length === 1 && all.approvals[0].id === 'ap000001');
const log = await get('/api/tasks/aaaa0001/events');
check("the old task's whole log loads", log.events.length === 2 && log.events[0].data.text === 'first step of an old task', String(log.events?.length));
db.prepare("delete from tasks where id = 'aaaa0001'").run();
check('a task removed on the Mac is gone from the list', !(await get('/api/tasks?limit=300')).tasks.some((t: any) => t.id === 'aaaa0001'));
db.prepare("update approvals set status = 'allowed' where id = 'ap000001'").run();
check('an answered question is gone from the open ones', (await get('/api/tasks')).approvals.length === 0);
check('the default list is still 50 at most', (await get('/api/tasks')).tasks.length <= 50);

console.log(results.join('\n'));
const failed = results.filter(x => x.startsWith('FAIL')).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
srv.close();
process.exit(failed ? 1 : 0);
