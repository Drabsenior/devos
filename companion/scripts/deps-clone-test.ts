// Builds get the checkout's node_modules (2026-12-19): cloned into the task's worktree (APFS clone), the top one and
// a monorepo's nested ones, only when git ignores them. No Claude. Usage: npx tsx scripts/deps-clone-test.ts
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
process.env.DEVOS_DATA ??= '/tmp/devos-deps-test/';
const { cloneDeps } = await import('../src/agent.ts');
const SB = `${homedir()}/devos-spike-sandbox/deps-test`, git = (...a: string[]) => execFileSync('git', a, { stdio: 'pipe' }).toString();
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
function repo(name: string, ignore: boolean) {
  const r = `${SB}/${name}`, w = `${SB}/${name}-wt`;
  mkdirSync(`${r}/node_modules/left-pad`, { recursive: true }); mkdirSync(`${r}/packages/a/node_modules/dep`, { recursive: true });
  mkdirSync(`${r}/node_modules/inner/node_modules/x`, { recursive: true });
  writeFileSync(`${r}/node_modules/left-pad/index.js`, 'module.exports = 1\n'); writeFileSync(`${r}/packages/a/node_modules/dep/index.js`, '1\n');
  writeFileSync(`${r}/packages/a/package.json`, '{}\n'); writeFileSync(`${r}/package.json`, '{}\n');
  writeFileSync(`${r}/.gitignore`, ignore ? 'node_modules\n' : '\n');
  git('-C', r, 'init', '-q'); git('-C', r, 'add', 'package.json', '.gitignore', 'packages/a/package.json');
  git('-C', r, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  git('-C', r, 'worktree', 'add', '-q', '-b', 'wt', w);
  return { r, w };
}
rmSync(SB, { recursive: true, force: true });
try {
  const a = repo('ignored', true);
  const t0 = Date.now(); const done = await cloneDeps(a.r, a.w);
  check('the top and nested node_modules are cloned into the build copy', existsSync(`${a.w}/node_modules/left-pad/index.js`) && existsSync(`${a.w}/packages/a/node_modules/dep/index.js`), `${done.join(', ')} in ${Date.now() - t0} ms`);
  check('folders inside node_modules come along with it, not separately', done.length === 2, done.join(', '));
  check('git sees no change in the build copy (they stay out of its commit)', git('-C', a.w, 'status', '--porcelain') === '');
  check('a second run leaves them as they are', (await cloneDeps(a.r, a.w)).length === 0);
  const b = repo('not-ignored', false);
  const done2 = await cloneDeps(b.r, b.w);
  check('node_modules that git does not ignore are not copied', done2.length === 0 && !existsSync(`${b.w}/node_modules`), done2.join(', '));
} finally { rmSync(SB, { recursive: true, force: true }); }
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
