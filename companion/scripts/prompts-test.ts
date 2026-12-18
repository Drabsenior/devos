// Claude Code prompts (asked 2026-12-14) on a made-up history file: grouping by folder, "Unclassified" for the home
// folder, slash commands left out, newest first, pasted content never included, and a new prompt noticed. No model calls.
// Usage: npx tsx scripts/prompts-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';

const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/claude`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`;
process.env.DEVOS_CLAUDE_HISTORY = `${scratch}/claude/history.jsonl`;
process.env.DEVOS_CLAUDE_PROJECTS = `${scratch}/claude/projects`;
const line = (display: string, project: string, t: number, pasted = {}) => JSON.stringify({ display, pastedContents: pasted, project, sessionId: 's1', timestamp: t }) + '\n';
const T = Date.parse('2026-12-14T10:00:00Z');
writeFileSync(process.env.DEVOS_CLAUDE_HISTORY,
  line('fix the login bug', '/Users/x/code/shop-api', T) + line('/clear', '/Users/x/code/shop-api', T + 1000) +
  line('add tests for payments', '/Users/x/code/shop-api', T + 2000, { 1: { content: 'SECRET PASTE' } }) +
  line('what does this error mean', homedir(), T + 3000) + line('make the app icon bigger', '/Users/x/code/shop-app', T + 4000) + '{"broken');
// Session transcripts (2026-12-18): an editor session (never in the history file), a DevOS build run through the SDK,
// and a terminal session that is in the history too.
const now = Date.now(), iso = (ms: number) => new Date(ms).toISOString();
const tl = (o: Record<string, unknown>) => JSON.stringify({ sessionId: 'e1', cwd: '/Users/x/code/shop-web', ...o }) + '\n';
const human = (text: unknown, at: number, extra = {}) => tl({ type: 'user', entrypoint: 'claude-vscode', origin: { kind: 'human' }, timestamp: iso(at), message: { role: 'user', content: text }, ...extra });
mkdirSync(`${scratch}/claude/projects/-Users-x-code-shop-web`, { recursive: true });
mkdirSync(`${scratch}/claude/projects/-Users-x-devos-worktrees-shop-web-1`, { recursive: true });
const editor = `${scratch}/claude/projects/-Users-x-code-shop-web/e1.jsonl`;
writeFileSync(editor,
  human([{ type: 'text', text: '<ide_opened_file>The user opened src/cart.ts</ide_opened_file>' }, { type: 'text', text: 'why is the cart total wrong' }], now - 60_000) +
  tl({ type: 'user', isMeta: true, origin: { kind: 'human' }, timestamp: iso(now - 59_000), message: { content: 'meta' } }) +
  tl({ type: 'user', timestamp: iso(now - 58_000), message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } }) +
  tl({ type: 'user', isSidechain: true, origin: { kind: 'human' }, timestamp: iso(now - 57_000), message: { content: 'a subagent prompt' } }) +
  human('fix it and add a test', now - 30_000));
writeFileSync(`${scratch}/claude/projects/-Users-x-devos-worktrees-shop-web-1/b1.jsonl`,
  tl({ sessionId: 'b1', type: 'user', entrypoint: 'sdk-ts', timestamp: iso(now - 20_000), message: { content: 'a DevOS build prompt' } }) +
  tl({ sessionId: 'b1', type: 'user', entrypoint: 'sdk-ts', origin: { kind: 'human' }, timestamp: iso(now - 19_000), message: { content: 'a DevOS follow-up' } }));
mkdirSync(`${scratch}/claude/projects/-Users-x-code-shop-api`, { recursive: true });
writeFileSync(`${scratch}/claude/projects/-Users-x-code-shop-api/s1.jsonl`, tl({ sessionId: 's1', cwd: '/Users/x/code/shop-api', type: 'user', entrypoint: 'cli', origin: { kind: 'human' }, timestamp: iso(T), message: { content: 'fix the login bug' } }));
const { promptProjects, promptsOf, startPrompts, recentPrompts } = await import('../src/prompts.ts');
const { subscribe } = await import('../src/events.ts');

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const ps = promptProjects();
check('grouped by folder name, most recent first (editor sessions included)', ps.map(p => p.name).join() === 'shop-web,shop-app,Unclassified,shop-api', ps.map(p => p.name).join());
const web = promptsOf('shop-web');
check('an editor session\'s prompts are listed, newest first', web.map(p => p.text).join('|') === 'fix it and add a test|why is the cart total wrong', web.map(p => p.text).join('|'));
check('…without the editor\'s context, meta lines, tool results or subagent prompts', !JSON.stringify(web).includes('ide_opened') && web.length === 2);
check('…with its session id (to open it)', web[0].session === 'e1');
check('the newest prompts start with the editor session', recentPrompts(2)[0].text === 'fix it and add a test');
check("DevOS's own builds (SDK sessions) are not the developer's prompts", !JSON.stringify(promptProjects()).includes('DevOS') && !ps.some(p => p.name === 'shop-web-1'));
check('a terminal session in both the history and a transcript is listed once', promptsOf('shop-api').filter(p => p.text === 'fix the login bug').length === 1);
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
check('a new prompt is noticed and sent to the phone', seen?.projects?.some((p: any) => p.last_text === 'a brand new prompt'), JSON.stringify(seen?.projects));
seen = null;
appendFileSync(editor, human('now the shipping cost too', Date.now()));
for (let i = 0; i < 50 && !seen; i++) await new Promise(r => setTimeout(r, 100));
check('a prompt typed in the editor is noticed and sent to the phone', seen?.recent?.[0]?.text === 'now the shipping cost too', JSON.stringify(seen?.recent?.[0]));
const passed = checks.filter(c => c.startsWith('PASS')).length;
console.log(`${passed}/${checks.length} passed`);
process.exit(passed === checks.length ? 0 : 1);
