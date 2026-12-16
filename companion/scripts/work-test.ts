// Unfinished work from Claude Code sessions (milestone 13). Uses made-up transcripts and a throwaway repo, never the
// developer's real sessions or projects. Two or three Haiku summaries.
// Usage: npx tsx scripts/work-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
process.env.DEVOS_CLAUDE_PROJECTS = `${scratch}/claude-projects`; process.env.DEVOS_WORK_QUIET_MS = '60000';

const repo = `${scratch}/work-test-shop`;
rmSync(repo, { recursive: true, force: true }); mkdirSync(repo, { recursive: true });
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
writeFileSync(`${repo}/app.js`, 'export const book = () => null;\n');
git('init', '-q', '-b', 'main'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start');
writeFileSync(`${repo}/booking.js`, '// Microsoft Bookings chatbot: draft\n');   // built, not committed

const hour = 3600_000, t0 = Date.now() - 5 * hour;
const line = (type: string, content: any, extra: any = {}, i = 0) => JSON.stringify({ type, cwd: repo, gitBranch: 'main', entrypoint: 'cli',
  timestamp: new Date(t0 + i * 60_000).toISOString(), message: { role: type, content }, ...extra });
const session = (dir: string, id: string, lines: string[], ageMs = 5 * hour) => {
  mkdirSync(`${scratch}/claude-projects/${dir}`, { recursive: true });
  const p = `${scratch}/claude-projects/${dir}/${id}.jsonl`; writeFileSync(p, lines.join('\n') + '\n');
  const t = (Date.now() - ageMs) / 1000; utimesSync(p, t, t);
};
const D = '-Users-x-work-test-shop';
session(D, '11111111-aaaa-4aaa-8aaa-000000000001', [
  JSON.stringify({ type: 'ai-title', aiTitle: 'Bookings chatbot estimate' }),
  line('user', 'How long would it take to build a chatbot that books appointments through Microsoft Bookings?', {}, 0),
  line('assistant', [{ type: 'text', text: 'About 3-5 days: Graph API auth (1 day), booking flow (2 days), tests. I drafted booking.js with the outline.' }], {}, 1),
  line('user', [{ type: 'tool_result', content: 'ok' }], {}, 2),
  line('user', '<command-name>/compact</command-name>', {}, 3),
  line('user', 'ok leave it there, I will continue tomorrow', {}, 4),
  line('assistant', [{ type: 'text', text: 'Stopped. Next: register the Azure app for Graph and wire the booking call. booking.js is not committed.' }], {}, 5)]);
session(D, '77777777-aaaa-4aaa-8aaa-000000000007', [
  line('user', 'How long to build a website chatbot that books appointments with Microsoft Bookings for Shea?', {}, 0),
  line('assistant', [{ type: 'text', text: 'Roughly a week. Open questions for Shea: the booking link, pricing rules, live handoff. Nothing built yet.' }], {}, 1),
  line('user', 'separately: give Nate SSH access to the prod server', {}, 2),
  line('assistant', [{ type: 'text', text: "Added Nate's key as root. Decide whether he keeps root or gets a non-root user." }], {}, 3)]);
session(D, '22222222-bbbb-4bbb-8bbb-000000000002', [line('user', 'run the tests', { entrypoint: 'sdk-ts' }), line('assistant', [{ type: 'text', text: 'done' }])]);
session(D, '33333333-cccc-4ccc-8ccc-000000000003', [line('user', 'what is 2+2'), line('assistant', [{ type: 'text', text: '4' }])]);
session(D, '44444444-dddd-4ddd-8ddd-000000000004', [line('user', 'old work'), line('assistant', [{ type: 'text', text: 'ok' }])], 9 * 24 * hour);
session(D, '55555555-eeee-4eee-8eee-000000000005', [line('user', 'still typing here')], 10_000);
session('-Users-x-devos-spike-sandbox--devos-worktrees-a-1', '66666666-ffff-4fff-8fff-000000000006', [line('user', 'a DevOS task')]);

const { scan, listWork, actOnWork, readTranscript, gitState, digestIfDue, similar } = await import('../src/sessions.ts');
const { db } = await import('../src/db.ts');
const { getIdea } = await import('../src/ideas.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };

const t = readTranscript(line('user', [{ type: 'tool_result', content: 'x' }]) + '\n' + line('user', 'hi <system-reminder>secret</system-reminder>') + '\n' + line('user', 'meta', { isMeta: true }));
check('only what the developer typed is read', t.prompts.length === 1 && t.prompts[0].text === 'hi', JSON.stringify(t.prompts));
check('same work, reworded, is recognised', similar('MMCY job application', 'MMCY job application: pick a role') && !similar('Seat payment fix', 'Driver app SMS issue'));
const g = await gitState(repo);
check('git state: branch, uncommitted, never pushed', g?.branch === 'main' && g.changed === 1 && !g.upstream, JSON.stringify(g));
check("macOS-guarded folders aren't even looked at", await gitState(`${homedir()}/Downloads/x`) === null);

const n = await scan();
const rows = db.prepare('select session_id, skipped from work_sessions').all() as any[];
const items0 = db.prepare('select * from work_items').all() as any[];
const st = (id: string) => rows.find(r => r.session_id.startsWith(id));
check('summed up only the real, quiet, recent sessions', n === 3, `${n} summed up`);
check("DevOS's own SDK sessions are skipped", !!st('2222')?.skipped);
check('older than a week, still being typed in, DevOS task copies: not read', !st('4444') && !st('5555') && !st('6666'));
const items = await listWork();
const b = items.find(i => i.id.startsWith('1111'));
check('the Bookings session is unfinished work', !!b, JSON.stringify(b && { title: b.title, state: b.state }));
console.log(`   where: ${b?.where}\n   next: ${b?.next}`);
check('…with a concrete next step and how to resume it', !!b?.next && b.resume.includes('claude --resume 11111111'));
check('…and the git state (1 uncommitted)', b?.git?.changed === 1);
const two = items.filter(i => i.id.startsWith('7777'));
check('a session with two pieces of work gives two items (the chatbot not buried)', two.length === 2 && two.some(i => /chatbot|booking/i.test(i.title)), two.map(i => i.title).join(' | '));
check('a trivial question is not listed', !items0.some(i => i.session_id.startsWith('3333')));
check('a second scan does nothing (nothing grew)', await scan() === 0);

const sent = await digestIfDue(new Date(new Date().setHours(10, 0, 0, 0)).getTime());
check('the daily reminder counts it, once a day', sent === items.length && await digestIfDue(new Date(new Date().setHours(11, 0, 0, 0)).getTime()) === null);
actOnWork(b!.id, 'snooze');
check('snoozed: off the list until tomorrow', !(await listWork()).some(i => i.id === b!.id));
db.prepare('update work_items set snooze_until = null where id = ?').run(b!.id);
const { note_id } = actOnWork(b!.id, 'note') as any;
const note = getIdea(note_id);
check('kept as a note: in its project, with the next step, off the list', note?.project === 'work-test-shop' && /Next:/.test(note.text) && !(await listWork()).some(i => i.id === b!.id), note?.project);
const cost = (db.prepare('select sum(cost_usd) c from work_sessions').get() as any).c;
console.log(`cost about $${(cost ?? 0).toFixed(4)}`);
rmSync(repo, { recursive: true, force: true });
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(0);
