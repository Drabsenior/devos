// A follow-up on a merged build (2026-12-23: "when I go back to say the issue is not resolved or do more fix, I couldn't
// find it"): it gets a new copy at the same path, from the merged code, and the same conversation goes on there; what it
// changes then is reviewed and merged as a diff from the new starting point. A throwaway sandbox project; small Haiku runs.
// Usage: npx tsx scripts/followup-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects/demo`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
const repo = `${scratch}/projects/demo`;
writeFileSync(`${repo}/README.md`, '# demo\n');
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
git('init', '-q', '-b', 'main'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start');

const { startTask, resume } = await import('../src/agent.ts');
const { getTask } = await import('../src/db.ts');
const { merge, changes } = await import('../src/review.ts');
const { subscribe } = await import('../src/events.ts');
const { setClaudeChoice } = await import('../src/claude.ts');
const { setBypassAll } = await import('../src/folders.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
setClaudeChoice('haiku', 'low'); setBypassAll(true);
const events: { task: string | null; kind: string; data: any }[] = [];
subscribe(e => events.push({ task: e.task_id, kind: e.kind, data: e.data }));
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (Date.now() < end && !ok()) await new Promise(r => setTimeout(r, 250)); return ok(); };
const settled = (id: string) => !['running', 'waiting_approval', 'queued'].includes(getTask(id)!.status);

const a = startTask('demo', 'Create a file named notes.txt containing exactly one line: ORANGE. Also remember this code word for later, but never write it in any file: KIWI-42. Then commit the file and reply: done.');
check('the build finishes', await until(() => settled(a.id), 180_000) && getTask(a.id)!.status === 'done', getTask(a.id)!.status);
const copy = getTask(a.id)!.worktree!;
await merge(a.id);
check('merged: the copy is removed and main has the work', getTask(a.id)!.status === 'merged' && !existsSync(copy) && readFileSync(`${repo}/notes.txt`, 'utf8').includes('ORANGE'));

let refused = '';
try { resume(a.id, 'continue'); } catch (e) { refused = (e as Error).message; }
check('a bare "continue" on a merged build asks what to do', /still wrong/.test(refused), refused);

const mark = events.length;
resume(a.id, 'It is not finished: add a second line to notes.txt with the word GRAPE and commit it. Then tell me the code word I gave you at the start.');
check('the follow-up reopens a copy at the same path', getTask(a.id)!.worktree === copy && existsSync(copy) && events.slice(mark).some(e => e.task === a.id && e.kind === 'reopened'));
check('…and finishes', await until(() => settled(a.id), 180_000) && getTask(a.id)!.status === 'done', getTask(a.id)!.status);
const said = JSON.stringify(events.slice(mark).filter(e => e.task === a.id));
check('the same conversation went on: it remembers the code word it never wrote down', /KIWI-42/.test(said));
const file = readFileSync(`${copy}/notes.txt`, 'utf8');
check('the copy started from the merged code and has the new line', file.includes('ORANGE') && file.includes('GRAPE'), JSON.stringify(file));
const c = changes(a.id);
check('review shows only the follow-up\'s change', c.files.length === 1 && c.files[0].additions === 1 && /GRAPE/.test(c.files[0].patch) && !/^\+ORANGE/m.test(c.files[0].patch),
  c.files.map(f => `${f.path} +${f.additions} -${f.deletions}`).join(', '));
await merge(a.id);
check('merged again: main has both lines', getTask(a.id)!.status === 'merged' && /ORANGE[\s\S]*GRAPE/.test(readFileSync(`${repo}/notes.txt`, 'utf8')));

console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
