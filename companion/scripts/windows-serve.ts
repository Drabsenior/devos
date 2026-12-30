// A companion with made-up work, for trying the Mac app's windows (ADR 0028) without Claude and away from the developer's own
// data: three builds, one of them working through its steps, on 127.0.0.1:8798. `GET /status/<task>/<status>` on :8797 changes one;
// `GET /notify/<task>` sends a notification about it.
// Needs a "DevOS test" app: PRODUCT_NAME and PRODUCT_BUNDLE_IDENTIFIER (dev.devos.desktop.test) changed in
// phone/macos/Runner/Configs/AppInfo.xcconfig for that build only, and
// --dart-define=DEVOS_PAIR="devos://pair?host=127.0.0.1&port=8798&token=$TOKEN" (the same TOKEN in the environment).
// Usage: TOKEN=… npx tsx scripts/windows-serve.ts <scratch dir>     Ctrl-C stops it.
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';

const { TOKEN } = process.env; if (!process.argv[2] || !TOKEN) throw new Error('scratch dir and TOKEN required');
const scratch = resolve(process.argv[2]), data = `${scratch}/windows-data`;
rmSync(data, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
Object.assign(process.env, { DEVOS_DATA: `${data}/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE: '/usr/bin/false', DEVOS_STT: 'off', DEVOS_QUIET: '0-24' });
const { db, now, updateTask } = await import('../src/db.ts');
const { emit } = await import('../src/events.ts');
const { notify } = await import('../src/push.ts');
const { makeServer } = await import('../src/server.ts');

const TASKS = [['aa0001', 'shop', 'Fix the checkout total when a coupon is used'], ['aa0002', 'driver-app', 'Add a night mode to the trip screen'], ['aa0003', 'admin', 'Export the payouts as CSV']];
for (const [id, project, prompt] of TASKS) {
  db.prepare("insert into tasks (id, project, prompt, status, created_at, updated_at) values (?, ?, ?, 'running', ?, ?)").run(id, project, prompt, now(), now());
  emit(id, 'text', { text: `Looking at **${project}** first.` });
}
let n = 0;
setInterval(() => emit('aa0001', 'tool', { title: `Read file ${++n}` }), 2000);
makeServer(TOKEN).listen(8798, '127.0.0.1', () => console.log('up'));
createServer((q, r) => {
  const [, what, id, status] = (q.url ?? '').split('/');
  if (what === 'notify') void notify('DevOS', `Task ${id} finished`, { task_id: id }, undefined, 'done');
  else emit(id, 'task', updateTask(id, { status }));
  r.end('ok\n');
}).listen(8797, '127.0.0.1');
