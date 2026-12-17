// "Don't ask" per project: what goes through without asking, and what still asks (no Claude calls).
// Usage: npx tsx scripts/bypass-test.ts <scratch dir>
import { rmSync } from 'node:fs';
const root = process.argv[2]; if (!root) throw new Error('scratch dir required');
rmSync(root, { recursive: true, force: true }); process.env.DEVOS_DATA = `${root}/data/`;
const { db, now } = await import('../src/db.ts');
const { dontAsk } = await import('../src/agent.ts');
const { setBypass, bypassOn, setBypassAll } = await import('../src/folders.ts');
const results: string[] = [];
const check = (name: string, ok: boolean, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);

db.prepare('insert into tasks (id, project, prompt, status, created_at, updated_at) values (?, ?, ?, ?, ?, ?)').run('t0000001', 'demo', 'x', 'running', now(), now());
check('off by default', !bypassOn('demo'));
setBypass('demo', true);
check('turned on for the project', bypassOn('demo'));
const dir = '/Users/someone/devos-worktrees/demo-t0000001';
const signal = new AbortController().signal;
const pending = () => (db.prepare("select count(*) n from approvals where status = 'pending'").get() as { n: number }).n;
const decide = async (tool: string, input: Record<string, unknown>) => {
  const before = pending();
  const r = await Promise.race([dontAsk('t0000001', dir, tool, input, { signal }), new Promise(res => setTimeout(() => res('asked'), 50))]);
  return r === 'asked' && pending() > before ? 'asked' : (r as any).behavior;
};
check('an ordinary command runs', await decide('Bash', { command: 'npx tsc --noEmit' }) === 'allow');
check('git diff runs', await decide('Bash', { command: 'git diff --stat' }) === 'allow');
check('an edit in its own copy runs', await decide('Edit', { file_path: `${dir}/src/a.ts` }) === 'allow');
check('a test script in /tmp runs', await decide('Write', { file_path: '/tmp/revert-harness/run.js' }) === 'allow');
check('git reset --hard still asks', await decide('Bash', { command: 'git reset --hard HEAD~1' }) === 'asked');
check('rm -rf still asks', await decide('Bash', { command: 'rm -rf build' }) === 'asked');
check('touching .env still asks', await decide('Bash', { command: 'cat .env' }) === 'asked');
check('writing in the real project folder still asks', await decide('Write', { file_path: '/Users/someone/Ecallsai-backend/src/a.ts' }) === 'asked');
check('a web search runs', await decide('WebSearch', { query: 'x' }) === 'allow');
setBypass('demo', false);
check('turned off again', !bypassOn('demo'));
setBypassAll(true);
check('"all projects" makes it the default', bypassOn('demo') && bypassOn('linked-later'));
setBypass('demo', false);
check("…and a project's own switch still turns it off", !bypassOn('demo') && bypassOn('linked-later'));
setBypassAll(false);

console.log(results.join('\n'));
const failed = results.filter(x => x.startsWith('FAIL')).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
