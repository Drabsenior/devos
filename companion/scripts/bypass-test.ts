// "Don't ask" per project: what goes through without asking, and what still asks (no Claude calls).
// Usage: npx tsx scripts/bypass-test.ts <scratch dir>
import { rmSync } from 'node:fs';
const root = process.argv[2]; if (!root) throw new Error('scratch dir required');
rmSync(root, { recursive: true, force: true }); process.env.DEVOS_DATA = `${root}/data/`;
const { db, now } = await import('../src/db.ts');
const { hardGuard } = await import('../src/agent.ts');
const { setBypass, bypassOn, setBypassAll } = await import('../src/folders.ts');
const results: string[] = [];
const check = (name: string, ok: boolean, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);

check('off by default', !bypassOn('demo'));
setBypass('demo', true);
check('turned on for the project', bypassOn('demo'));
// With "Don't ask" on, Claude Code's auto mode decides as at the Mac (2026-12-18); DevOS's Bash guard keeps only its
// hard rules: nothing reaches beyond the Mac from a real project, and secrets aren't shown.
const decide = async (strict: boolean, withEnv: boolean, command: string) => {
  const r = await hardGuard(strict, withEnv)({ tool_name: 'Bash', tool_input: { command } });
  return r?.hookSpecificOutput?.permissionDecision ?? 'auto mode decides';
};
check('an ordinary command: auto mode decides', await decide(true, false, 'npx tsc --noEmit') === 'auto mode decides');
check('rm -rf no longer always asks: auto mode decides, as at the Mac', await decide(true, false, 'rm -rf /tmp/base-x') === 'auto mode decides');
check('git reset --hard: auto mode decides', await decide(true, false, 'git reset --hard HEAD~1') === 'auto mode decides');
check('git push from a real project is refused', await decide(true, false, 'git push origin devos/x') === 'deny');
check('a deploy from a real project is refused', await decide(true, true, 'npx vercel --prod') === 'deny');
check('npm publish from a real project is refused', await decide(true, false, 'npm publish') === 'deny');
check('in the sandbox a push asks instead', await decide(false, false, 'git push') === 'ask');
check('showing the .env asks', await decide(true, true, 'cat .env') === 'ask');
check('using the .env given to builds runs', await decide(true, true, 'cp .env /tmp/x/.env && node scripts/dry-run.js') === 'auto mode decides');
check('without the .env given, touching it asks', await decide(true, false, 'ls -la .env') === 'ask');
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
