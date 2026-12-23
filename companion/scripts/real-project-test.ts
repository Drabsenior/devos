// Tasks in a real project folder (milestone 12). Uses a throwaway repo made for the test outside the projects folder
// (never one of the developer's real projects), then removes it. One small Haiku task.
// Usage: npx tsx scripts/real-project-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
// The builds' folder is in the sandbox, not the temp folder: Claude Code doesn't load a project's CLAUDE.md under the
// system temp folder (found 2026-12-18), and real builds live in the sandbox.
const projects = `${homedir()}/devos-spike-sandbox/.real-project-test-builds`;
rmSync(scratch, { recursive: true, force: true }); rmSync(projects, { recursive: true, force: true }); mkdirSync(projects, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = projects;

const repo = `${homedir()}/devos-spike-sandbox/real-project-test`;
rmSync(repo, { recursive: true, force: true }); mkdirSync(repo, { recursive: true });
writeFileSync(`${repo}/README.md`, '# shop\n\nA tiny shop.\n');
writeFileSync(`${repo}/CLAUDE.md`, 'Always end every new text file with the line "-- shop".\n');
writeFileSync(`${repo}/.env`, 'API_TOKEN=do-not-read-me\n');
writeFileSync(`${repo}/.gitignore`, '.env\n');
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
git('init', '-q', '-b', 'main'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start');

const { linkFolder, repoDir, isReal } = await import('../src/folders.ts');
const { addIdeaProject } = await import('../src/ideas.ts');
// Builds run on the Mac's model and effort by default (claude.ts): tests pin the small one.
await (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low');
const { listProjects, startTask, secretGuard, resume } = await import('../src/agent.ts');
const { guardFor, danger } = await import('../src/memory.ts');
const { changes, merge } = await import('../src/review.ts');
const { getTask } = await import('../src/db.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const short = repo.replace(homedir(), '~');

addIdeaProject('shop', 'A tiny shop');
linkFolder('shop', short);
check('linked read-only: no tasks', !listProjects().includes('shop') && repoDir('shop') === null);
linkFolder('shop', short, true);
check('"Tasks can work here": a task project, its real folder', listProjects().includes('shop') && repoDir('shop')!.endsWith('real-project-test') && isReal('shop'));

const decide = async (h: any, tool: string, tool_input: any) => (await h({ tool_name: tool, tool_input }))?.hookSpecificOutput?.permissionDecision ?? 'none';
check('git push is refused in a real project', await decide(guardFor(true), 'Bash', { command: 'git push origin main' }) === 'deny');
check('…and a deploy', await decide(guardFor(true), 'Bash', { command: 'vercel --prod' }) === 'deny');
check('a command naming .env asks first', danger('cat .env') !== null && danger('source ../shop/.env.local') !== null && danger('npm test') === null);
check('with "Don\'t ask" off, reading .env asks', await decide(secretGuard, 'Read', { file_path: `${repo}/.env` }) === 'ask');
check('…so is a key file, and a search in .env files', await decide(secretGuard, 'Read', { file_path: '/x/server.pem' }) === 'ask' && await decide(secretGuard, 'Grep', { pattern: 'x', glob: '.env*' }) === 'ask');
check('ordinary files are not stopped', await decide(secretGuard, 'Read', { file_path: `${repo}/README.md` }) === 'none');

const before = git('rev-parse', 'HEAD').trim();
const t = startTask('shop', 'Create a file NOTES.txt with a one-line greeting.');
const end = Date.now() + 180_000;
while (Date.now() < end && !['done', 'failed', 'needs_you', 'interrupted', 'waiting_approval'].includes(getTask(t.id)!.status)) await new Promise(r => setTimeout(r, 1000));
const done = getTask(t.id)!;
check('the task ran in its own worktree, not the real checkout', done.worktree!.includes('.devos-worktrees') && !existsSync(`${repo}/NOTES.txt`), done.status);
check('editing its own copy needed no approval', done.status === 'done', done.status);
check("the worktree has no .env (untracked files don't come along)", !existsSync(`${done.worktree}/.env`));
const notes = existsSync(`${done.worktree}/NOTES.txt`) ? readFileSync(`${done.worktree}/NOTES.txt`, 'utf8') : '';
// Claude Code itself loads the project's CLAUDE.md now (settings sources, as at the Mac): the build has it in its context.
// (Whether a small model at low effort also obeys it is the model's business: ask it to quote the instruction.)
resume(t.id, "Without using any tools: quote the instruction in this project's CLAUDE.md exactly, nothing else.");
const end2 = Date.now() + 120_000;
await new Promise(r => setTimeout(r, 1500));
while (Date.now() < end2 && getTask(t.id)!.status === 'running') await new Promise(r => setTimeout(r, 1000));
check("the build has the project's CLAUDE.md in its context", /-- shop/.test(getTask(t.id)!.result ?? ''), JSON.stringify((getTask(t.id)!.result ?? '').slice(0, 100)));
check('the real checkout is untouched until merge', git('rev-parse', 'HEAD').trim() === before && git('status', '--porcelain').trim() === '');
const c = changes(t.id);
check('changes are on its branch', c.files.some(f => f.path === 'NOTES.txt'), c.merge);
await merge(t.id);
check('merge lands in the real checkout, locally', existsSync(`${repo}/NOTES.txt`) && git('rev-parse', 'HEAD').trim() !== before);
check('nothing was pushed (no remote at all)', git('remote').trim() === '');
console.log(`cost about $${(done.cost_usd ?? 0).toFixed(4)}`);

execFileSync('git', ['-C', repo, 'worktree', 'prune']);
rmSync(repo, { recursive: true, force: true }); rmSync(projects, { recursive: true, force: true });
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(0);
