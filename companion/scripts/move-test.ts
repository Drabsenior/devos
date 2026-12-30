// Moving a note or a thread to another project (the phone: tap the project name at the top). Made-up projects, notes,
// a chat and threads in a throwaway database. No Claude at all.
// Usage: npx tsx scripts/move-test.ts <scratch dir>
import { rmSync, mkdirSync } from 'node:fs';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true });
const { execFileSync } = await import('node:child_process');
for (const p of ['shop-api', 'shop-admin']) { mkdirSync(`${scratch}/projects/${p}`, { recursive: true }); execFileSync('git', ['init', '-q', `${scratch}/projects/${p}`]); }
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
process.env.DEVOS_CLAUDE_PROJECTS = `${scratch}/claude-projects`;

const { createIdea, updateIdea, getIdea, listIdeas } = await import('../src/ideas.ts');
const { movedNotes, projectsToPick, check: checkRoute } = await import('../src/inbox.ts');
const { projectFolder, projectKnowledge } = await import('../src/context.ts');
await import('../src/chat.ts'); await import('../src/plans.ts');
const { applyReading, moveThread, knownFor, listThreads } = await import('../src/threads.ts');
const { db, now } = await import('../src/db.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const row = (t: string, id: string) => db.prepare(`select * from ${t} where id = ?`).get(id) as any;
const FROM = 'shop-api', TO = 'shop-admin';

// ---- A memo the sorter filed under the wrong one of two similar projects ----
db.prepare(`insert into inbox (id, text, source, status, suggestion, agreed, created_at, updated_at) values ('aaaa0001', 'x', 'voice', 'filed', ?, 1, ?, ?)`)
  .run(JSON.stringify({ decision: 'idea', project: FROM }), now(), now());
const note = createIdea({ project: FROM, text: 'Admin table for refunds, filter by date', title: 'Refunds table in the admin', urgency: 'week', inbox_id: 'aaaa0001', by: { project: 'ai', urgency: 'ai' } });
const part = createIdea({ project: FROM, text: 'Export refunds as CSV', title: 'Refunds CSV', urgency: 'week', by: { project: 'ai', urgency: 'ai' } });
db.prepare('update ideas set merged_into = ? where id = ?').run(note.id, part.id);   // merged into it earlier
db.prepare("update ideas set refs = ?, refs_at = ? where id = ?").run(JSON.stringify([{ kind: 'file', ref: 'src/refunds.ts', title: 'x', why: 'x' }]), now(), note.id);
db.prepare('insert into chats (id, project, title, created_at, updated_at, idea_id) values (?, ?, ?, ?, ?, ?)').run('cccc0001', FROM, 'x', now(), now(), note.id);
db.prepare('update ideas set chat_id = ? where id = ?').run('cccc0001', note.id);
const other = createIdea({ project: FROM, text: 'Rate limit the payments webhook', title: 'Webhook rate limit', urgency: 'week', by: { project: 'ai', urgency: 'ai' } });
const other2 = createIdea({ project: FROM, text: 'Retry failed webhooks', title: 'Webhook retries', urgency: 'week', by: { project: 'ai', urgency: 'ai' } });
const plan = (id: string, ids: string[]) => db.prepare(`insert into plan_merges (id, project, ids, title, why, status, at) values (?, ?, ?, 'x', '', 'suggested', ?)`).run(id, FROM, JSON.stringify(ids), now());
plan('pppp0001', [note.id, other.id]); plan('pppp0002', [other.id, other2.id]);

const v = updateIdea(note.id, { project: TO });
check('the note is in the project you picked, as your choice', v.project === TO && v.project_by === 'you');
check('…the note merged into it goes along', row('ideas', part.id).project === TO);
check('…its chat now reads the new project', row('chats', 'cccc0001').project === TO);
check('…its links are found again there', row('ideas', note.id).refs === null && row('ideas', note.id).refs_at === null);
check("…the plan suggestion it was in is gone, the others' stays", !row('plan_merges', 'pppp0001') && !!row('plan_merges', 'pppp0002'));
check("…the sorter's pick counts as wrong", row('inbox', 'aaaa0001').agreed === 0);
check('…and the sorter is shown the move next time', movedNotes().includes('"Refunds table in the admin": not shop-api, but shop-admin'), movedNotes().trim().split('\n').at(-1));
const moves = () => (db.prepare('select count(*) n from project_moves').get() as { n: number }).n;
const before = moves();
updateIdea(note.id, { project: TO }); updateIdea(note.id, { urgency: 'today' });
check('setting the same project again, or anything else, records no move', moves() === before && getIdea(note.id)?.project === TO);
check('the hidden merged note stays hidden', !listIdeas().some(i => i.id === part.id));

// ---- A thread found in one folder that belongs to the other project ----
const S = '55555555-eeee-4eee-8eee-000000000005';
const turns = [{ at: new Date(Date.now() - 3600_000).toISOString(), prompt: 'x', reply: '' }];
const base = { status: 'open', done: '', left: 'Add the admin page', next: '', ask: '', kind: 'work', first_turn: 1, last_turn: 1, due: '', due_what: '' };
const [th] = applyReading({ project: FROM, cwd: `${scratch}/projects/${FROM}`, sessionId: S, turns, known: knownFor(FROM), threads: [{ ...base, match: '', title: 'Refunds admin page' }] });
let threw = ''; try { moveThread(th, 'no-such-project'); } catch (e) { threw = (e as Error).message; }
check("a project that doesn't exist is refused", /no project called/.test(threw), threw);
const moved = moveThread(th, TO);
check('the thread is in the project you picked', moved.project === TO && row('threads', th).moved_from === FROM);
check('…sessions in its old folder still see it, so they continue it instead of starting a duplicate', knownFor(FROM).some(t => t.id === th));
check('…and so do the new project\'s', knownFor(TO).some(t => t.id === th));
applyReading({ project: FROM, cwd: `${scratch}/projects/${FROM}`, sessionId: S, turns, known: knownFor(FROM), threads: [{ ...base, match: th, title: 'Refunds admin page', left: 'Only the CSV export is left' }] });
check('a later session in the old folder updates it and leaves it where you put it', row('threads', th).project === TO && /CSV/.test(row('threads', th).left_text)
  && listThreads().threads.filter(t => t.title === 'Refunds admin page').length === 1);
createIdea({ project: 'shop-ideas', text: 'A loyalty programme', urgency: 'someday' });   // a project with notes only
check('a thread can go to a project that only has notes', moveThread(th, 'shop-ideas').project === 'shop-ideas');
moveThread(th, FROM);
check('moving it back keeps where it was first found', row('threads', th).project === FROM && row('threads', th).moved_from === FROM);

// ---- A project DevOS has no link to, only known from Claude Code sessions (a folder that isn't a git repository) ----
const app = `${scratch}/home/shop_mobile`;   // no .git
mkdirSync(`${app}/lib`, { recursive: true });
const { writeFileSync } = await import('node:fs');
writeFileSync(`${app}/CLAUDE.md`, 'Flutter app for shop drivers. Run with flutter run.');
const mem = `${scratch}/claude-projects/${app.replace(/[^a-zA-Z0-9]/g, '-')}/memory`; mkdirSync(mem, { recursive: true });
writeFileSync(`${mem}/MEMORY.md`, '- [Release](release.md) — build 10032 goes to drivers through Play');
const T2 = '66666666-ffff-4fff-8fff-000000000006';
const read2 = (cwd: string, title: string) => applyReading({ project: 'shop-mobile', cwd, sessionId: T2, turns, known: knownFor('shop-mobile'), threads: [{ ...base, match: '', title }] });
read2(app, 'Driver app offline mode'); read2(`${app}/lib`, 'Driver app login screen');
const pick = projectsToPick().find(p => p.name === 'shop-mobile');
check('the picker lists a project only known from your sessions, with its folder (not the nested one)', pick?.kind === 'sessions' && pick.folder === app && pick.more === 0, JSON.stringify(pick));
check('…and the projects DevOS links, and ideas-only ones', projectsToPick().find(p => p.name === FROM)?.kind === 'linked' && projectsToPick().find(p => p.name === 'shop-ideas')?.kind === 'ideas');
const n2 = updateIdea(other2.id, { project: 'shop-mobile' });
check('a note can move to it', n2.project === 'shop-mobile');
check("…and its chat gets that project's CLAUDE.md and memory, as at the Mac", projectFolder('shop-mobile') === app
  && /Flutter app for shop drivers/.test(projectKnowledge('shop-mobile').text) && /build 10032/.test(projectKnowledge('shop-mobile').text));
const sug = { decision: 'new_task', project: 'shop-mobile', task_id: '', title: 'x', confidence: 0.8, reason: 'x', duplicate_of: '', urgency: 'week', clean_text: '', answer_now: false, kind: 'task' } as any;
const routed = checkRoute(sug), routed2 = checkRoute({ ...sug, decision: 'new_project', project: 'Shop Mobile' });
check("the memo sorter files work for it as a note there, not as a new project", routed.decision === 'idea' && routed.project === 'shop-mobile'
  && routed2.decision === 'idea' && routed2.project === 'shop-mobile', `${routed.decision}/${routed.project}, ${routed2.decision}/${routed2.project}`);

const failed = checks.filter(c => c.startsWith('FAIL')).length;
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
