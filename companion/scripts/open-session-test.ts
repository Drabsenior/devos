// Opening a Mac session from the phone's Prompts list (2026-12-18): the phone is told before anything is typed when a
// session can't be continued (and why), and where it was already continued from the phone. No Claude calls.
// Usage: npx tsx scripts/open-session-test.ts <scratch dir>
import { rmSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
const { whyNotContinue, continuedFrom, continueSession } = await import('../src/agent.ts');
const { db, now } = await import('../src/db.ts');
const { emit } = await import('../src/events.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const H = homedir();

const dl = whyNotContinue(`${H}/Downloads/split/some-app`, '~/Downloads/split/some-app');
check('a session in ~/Downloads: said up front, with what to do', !!dl && dl.includes('~/Downloads') && dl.includes('move the project out'), dl ?? '');
check('…and Desktop and Documents too', !!whyNotContinue(`${H}/Desktop/x`) && !!whyNotContinue(`${H}/Documents/x/y`));
check('outside the home folder', (whyNotContinue('/opt/x') ?? '').includes('outside your home folder'));
check('a folder that is gone', (whyNotContinue(`${H}/devos-spike-sandbox/no-such-folder-42`) ?? '').includes('is gone'));
check('no folder known', !!whyNotContinue(null));
check('a project in the home folder can be continued', whyNotContinue(`${H}/devos-spike-sandbox`) === null);

const sid = '11111111-2222-3333-4444-555555555555', other = '99999999-2222-3333-4444-555555555555';
const add = (id: string, session: string, status: string, at: string) => {
  db.prepare('insert into tasks (id, project, prompt, status, folder, session_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)').run(id, 'p', `msg ${id}`, status, '/x', session, at, at);
  emit(id, 'continued', { session, folder: '~/x', title: 't' });
};
add('aaaa0001', sid, 'done', '2026-12-18T10:00:00Z'); add('aaaa0002', sid, 'needs_you', '2026-12-18T11:00:00Z'); add('aaaa0003', other, 'done', now());
const c = continuedFrom(sid);
check("the phone's continuations of this session, newest first", c.map(t => t.id).join() === 'aaaa0002,aaaa0001', c.map(t => t.id).join());
check("…not another session's", continuedFrom(other).length === 1 && continuedFrom('00000000-0000-0000-0000-000000000000').length === 0);

let err = '';
try { await continueSession('00000000-0000-0000-0000-000000000000', 'hello'); } catch (e) { err = (e as Error).message; }
check('continuing a session that does not exist fails plainly', err === 'no such session', err);

console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
