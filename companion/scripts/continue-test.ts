// Continuing a Claude Code session from the phone (2026-12-16). A throwaway repo in the sandbox, one short Haiku
// session made with the real `claude -p` (as if typed in a terminal), then continued through DevOS: the same folder,
// a fork of the conversation, no worktree, no branch, no commit, and push refused. Two small Haiku calls.
// Usage: npx tsx scripts/continue-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;

const repo = `${homedir()}/devos-spike-sandbox/continue-test`;
rmSync(repo, { recursive: true, force: true }); mkdirSync(repo, { recursive: true });
writeFileSync(`${repo}/README.md`, '# notes\n');
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
git('init', '-q', '-b', 'main'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start');

const { CLAUDE_BIN } = await import('../src/config.ts');
// Builds run on the Mac's model and effort by default (claude.ts): tests pin the small one.
await (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low');
const { continueSession, resume } = await import('../src/agent.ts');
const { getTask, db } = await import('../src/db.ts');
const { changes } = await import('../src/review.ts');
const { setAutoRun } = await import('../src/autorun.ts');
const { guardFor } = await import('../src/memory.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };

// A session of the developer's own, made in the terminal's way.
const env = { ...process.env }; for (const k of Object.keys(env)) if (k.startsWith('CLAUDE')) delete env[k];
const first = JSON.parse(execFileSync(CLAUDE_BIN, ['-p', 'Remember the code word: PINEAPPLE. Reply with just OK.', '--model', 'haiku', '--output-format', 'json'],
  { cwd: repo, env, encoding: 'utf8', timeout: 120_000 }));
const sid = String(first.session_id);
const original = readFileSync(`${homedir()}/.claude/projects/${repo.replace(/[^a-zA-Z0-9]/g, '-')}/${sid}.jsonl`, 'utf8');
check('a terminal session exists', /^[0-9a-f-]{36}$/.test(sid));

await continueSession(sid, '').then(() => check('an empty message is refused', false), () => check('an empty message is refused', true));
const t = await continueSession(sid, 'What was the code word? Then create a file WORD.txt containing just that word. Do nothing else.');
check('it starts as a task in the session\'s own folder', t.folder === repo && t.worktree === null && t.branch === null);
await continueSession(sid, 'again').then(() => check('a second one in the same folder is refused while the first works', false),
  () => check('a second one in the same folder is refused while the first works', true));
const wait = async (id: string) => { const end = Date.now() + 180_000;
  while (Date.now() < end && !['done', 'failed', 'needs_you', 'interrupted', 'waiting_approval'].includes(getTask(id)!.status)) await new Promise(r => setTimeout(r, 1000)); };
await wait(t.id);
const done = getTask(t.id)!;
check('it finished without asking (edits in that folder are allowed)', done.status === 'done', done.status);
check('it remembered the conversation (resumed, not a new session)', /PINEAPPLE/i.test(done.result ?? '') || /PINEAPPLE/i.test(existsSync(`${repo}/WORD.txt`) ? readFileSync(`${repo}/WORD.txt`, 'utf8') : ''));
check('the file is in the real folder, left uncommitted', existsSync(`${repo}/WORD.txt`) && git('status', '--porcelain').includes('WORD.txt') && git('rev-list', '--count', 'HEAD').trim() === '1');
check('the terminal\'s own transcript was left as it was (a fork)', readFileSync(`${homedir()}/.claude/projects/${repo.replace(/[^a-zA-Z0-9]/g, '-')}/${sid}.jsonl`, 'utf8') === original && done.session_id !== sid);
let threw = false; try { changes(t.id); } catch { threw = true; }
check('nothing to merge or discard (no branch)', threw);
threw = false; try { setAutoRun(t.id, true); } catch { threw = true; }
check('it never runs by itself', threw);
const decide = async (h: any, command: string) => (await h({ tool_name: 'Bash', tool_input: { command } }))?.hookSpecificOutput?.permissionDecision ?? 'none';
check('push is refused there', await decide(guardFor(true), 'git push origin main') === 'deny');
resume(t.id, 'Reply with just the code word again.');
await wait(t.id);
check('a follow-up continues the same copy', getTask(t.id)!.status === 'done' && /PINEAPPLE/i.test(getTask(t.id)!.result ?? ''), getTask(t.id)!.result ?? '');
const cost = (db.prepare('select cost_usd from tasks where id = ?').get(t.id) as any).cost_usd ?? 0;
console.log(`cost about $${(cost + (first.total_cost_usd ?? 0)).toFixed(4)} (SDK estimate)`);

rmSync(repo, { recursive: true, force: true });
rmSync(`${homedir()}/.claude/projects/${repo.replace(/[^a-zA-Z0-9]/g, '-')}`, { recursive: true, force: true });
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.some(c => c.startsWith('FAIL')) ? 1 : 0);
