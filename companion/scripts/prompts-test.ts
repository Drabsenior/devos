// Claude Code prompts (asked 2026-12-14) on a made-up history file: grouping by folder, "Unclassified" for the home
// folder, slash commands left out, newest first, pasted content never included, and a new prompt noticed. No model calls.
// Usage: npx tsx scripts/prompts-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';

const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/claude`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`;
process.env.DEVOS_CLAUDE_HISTORY = `${scratch}/claude/history.jsonl`;
const line = (display: string, project: string, t: number, pasted = {}) => JSON.stringify({ display, pastedContents: pasted, project, sessionId: 's1', timestamp: t }) + '\n';
const T = Date.parse('2026-12-14T10:00:00Z');
writeFileSync(process.env.DEVOS_CLAUDE_HISTORY,
  line('fix the login bug', '/Users/x/code/shop-api', T) + line('/clear', '/Users/x/code/shop-api', T + 1000) +
  line('add tests for payments', '/Users/x/code/shop-api', T + 2000, { 1: { content: 'SECRET PASTE' } }) +
  line('what does this error mean', homedir(), T + 3000) + line('make the app icon bigger', '/Users/x/code/shop-app', T + 4000) + '{"broken');
const { promptProjects, promptsOf, startPrompts } = await import('../src/prompts.ts');
const { subscribe } = await import('../src/events.ts');

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const ps = promptProjects();
check('grouped by folder name, most recent first', ps.map(p => p.name).join() === 'shop-app,Unclassified,shop-api', ps.map(p => p.name).join());
check('the home folder is "Unclassified"', ps.find(p => p.name === 'Unclassified')?.count === 1);
check('slash commands and broken lines are left out', ps.find(p => p.name === 'shop-api')?.count === 2);
const api = promptsOf('shop-api');
check('newest first', api[0].text === 'add tests for payments' && api[1].text === 'fix the login bug');
check('pasted content is never included', !JSON.stringify(promptProjects()).includes('SECRET') && !JSON.stringify(api).includes('SECRET'));
check('no folder paths are shared', !JSON.stringify(promptProjects()).includes('/Users/') && !JSON.stringify(api).includes('/Users/'));
let seen: any = null; subscribe(e => { if (e.kind === 'prompts') seen = e.data; });
startPrompts();
await new Promise(r => setTimeout(r, 300));
appendFileSync(process.env.DEVOS_CLAUDE_HISTORY, '\n' + line('a brand new prompt', '/Users/x/code/shop-app', T + 9000));
for (let i = 0; i < 40 && !seen; i++) await new Promise(r => setTimeout(r, 100));
check('a new prompt is noticed and sent to the phone', seen?.projects?.[0]?.last_text === 'a brand new prompt', JSON.stringify(seen?.projects?.[0]));
const passed = checks.filter(c => c.startsWith('PASS')).length;
console.log(`${passed}/${checks.length} passed`);
process.exit(passed === checks.length ? 0 : 1);
