// Line comments on a build's diff (asked 2026-12-26), end to end over the phone's HTTP routes: a build, comments on its
// lines, the same conversation fixes them, and what changed since can be read alone. A throwaway sandbox project, a
// server on its own local port; two small Haiku runs. Resent by the phone with the same id, they run once (ADR 0024).
// Usage: npx tsx scripts/comments-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects/demo`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
const repo = `${scratch}/projects/demo`;
writeFileSync(`${repo}/README.md`, '# demo\n');
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
git('init', '-q', '-b', 'main'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start');

const { startTask } = await import('../src/agent.ts');
const { getTask, db } = await import('../src/db.ts');
const { makeServer } = await import('../src/server.ts');
const { setClaudeChoice } = await import('../src/claude.ts');
const { setBypassAll } = await import('../src/folders.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
setClaudeChoice('haiku', 'low'); setBypassAll(true);
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (Date.now() < end && !ok()) await new Promise(r => setTimeout(r, 250)); return ok(); };
const settled = (id: string) => !['running', 'waiting_approval', 'queued'].includes(getTask(id)!.status);

const server = makeServer('test-token');
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const call = async (path: string, body?: unknown, extra: Record<string, string> = {}) => {
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: 'Bearer test-token', 'content-type': 'application/json', ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
};

const a = startTask('demo', 'Create fruit.txt with exactly these two lines: apple and banana. Create color.txt with exactly one line: red. Commit them and reply: done.');
const early = await call(`/api/tasks/${a.id}/comments`, { comments: [{ path: 'x', line: 1, side: 'new', code: 'x', text: 'too early' }] });
check('a working build refuses comments', early.status === 400 && /still working/.test(early.json.error), early.json.error);
check('the build finishes', await until(() => settled(a.id), 180_000) && getTask(a.id)!.status === 'done', getTask(a.id)!.status);
const first = (await call(`/api/tasks/${a.id}/changes?since=auto`)).json;
check('before any comment: everything, no since view', first.files.length === 2 && first.comments_sent === null && first.since_comments === false);

const none = await call(`/api/tasks/${a.id}/comments`, { comments: [] });
check('no comments: refused, the build left alone', none.status === 400 && getTask(a.id)!.status === 'done', none.json.error);
// As the phone sends them (ADR 0024): with its own id, again if it didn't hear back.
const batch = { comments: [{ path: 'fruit.txt', line: 2, side: 'new', code: 'banana', text: 'This should be cherry. Commit, then reply: done.' }] };
const cid = { 'x-devos-cid': '1766800000001abc' };
const sent = await call(`/api/tasks/${a.id}/comments`, batch, cid);
check('comments are taken and the build picks up', sent.status === 200 && sent.json.task.status === 'running', JSON.stringify(sent.json).slice(0, 200));
const again = await call(`/api/tasks/${a.id}/comments`, batch, cid);
const resumes = () => (db.prepare("select count(*) n from events where task_id = ? and kind = 'resumed'").get(a.id) as { n: number }).n;
check('sent twice, taken once', sent.json.received === cid['x-devos-cid'] && again.status === 200 && again.json.received === cid['x-devos-cid'] && resumes() === 1, `${resumes()} follow-up(s)`);
check('…and finishes', await until(() => settled(a.id), 180_000) && getTask(a.id)!.status === 'done', getTask(a.id)!.status);

const since = (await call(`/api/tasks/${a.id}/changes?since=auto`)).json;
check('since your comments: only the fixed file', since.since_comments === true && !!since.comments_sent && since.files.length === 1 && since.files[0].path === 'fruit.txt'
  && /^-banana$/m.test(since.files[0].patch) && /^\+cherry$/m.test(since.files[0].patch), JSON.stringify(since.files.map((f: any) => [f.path, f.patch])));
const all = (await call(`/api/tasks/${a.id}/changes`)).json;
check('all changes: still both files', all.since_comments === false && all.files.length === 2 && !!all.comments_sent);

server.close();
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
