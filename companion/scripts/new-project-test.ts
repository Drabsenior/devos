// A new project based on an existing one, and asking where to start when the guess is unsure (ADR 0022).
// Throwaway projects; builds are queued, so none runs. Five Haiku router calls and two short Haiku replies; ROUTER=0 skips them.
// Usage: npx tsx scripts/new-project-test.ts <scratch dir>
import { existsSync, readFileSync } from 'node:fs';
import { makeRepos, linkRepos } from './access-repos.ts';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const { FE, API, git, clean } = makeRepos(scratch, `new-project-test-${process.pid}`);
await linkRepos(FE, API);
(await import('../src/claude.ts')).setClaudeChoice('haiku', 'low', 'chat');
const { db, now, getTask } = await import('../src/db.ts');
const { check: checkRoute, act, addThought, listInbox, setProjectDescription } = await import('../src/inbox.ts');
const { createIdea, getIdea, ideaToTask, placeIdea } = await import('../src/ideas.ts');
await import('../src/plans.ts');   // its table: moving a note looks there
const { chatView, noteSay } = await import('../src/chat.ts');
const { stop } = await import('../src/agent.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const fails = (f: () => unknown) => { try { f(); return ''; } catch (e) { return (e as Error).message; } };
const base = { decision: 'idea', project: 'shop-frontend', task_id: '', title: 'Shop phone app', confidence: 0.5, reason: '', duplicate_of: '', urgency: 'month', new_name: '', based_on: '' } as any;
const thought = (id: string, s: any) => db.prepare("insert into inbox (id, text, source, status, suggestion, hold, created_at, updated_at) values (?, 'A phone app of the shop', 'typed', 'new', ?, 1, ?, ?)").run(id, JSON.stringify(s), now(), now());
const P = process.env.DEVOS_PROJECTS!;
try {
  // What the router says is checked against what exists.
  let s = checkRoute({ ...base, new_name: 'Shop Phone App', based_on: 'shop-frontend' });
  check('a plan for an app of its own keeps its name and reference', s.new_name === 'shop-phone-app' && s.based_on === 'shop-frontend' && s.decision === 'idea', JSON.stringify(s));
  s = checkRoute({ ...base, decision: 'new_task', new_name: 'shop-phone-app', based_on: 'shop-frontend' });
  check('work to start now on it is a new project, not a task in the shop', s.decision === 'new_project' && s.project === 'shop-phone-app');
  s = checkRoute({ ...base, new_name: 'shop-api', based_on: 'shop-frontend' });
  check('a name already taken is dropped', s.new_name === '' && s.based_on === '');
  s = checkRoute({ ...base, decision: 'new_task' });
  check('an ordinary task is left as it was', s.decision === 'new_task' && s.project === 'shop-frontend' && s.new_name === '');

  // From a memo.
  thought('aaaa0001', { ...base, new_name: 'shop-phone-app', based_on: 'shop-frontend' });
  const t = getTask(act('aaaa0001', { action: 'new_project', project: 'shop-phone-app', based_on: 'shop-frontend', queue: true }).task_id!)!;
  check('the project is made, with a README that names its reference', readFileSync(`${P}/shop-phone-app/README.md`, 'utf8').includes('based on shop-frontend') && t.project === 'shop-phone-app');
  check('the build is told where the reference is, and to leave it alone', t.prompt.includes(FE) && t.prompt.includes("don't change shop-frontend"));
  check('the reference is untouched', git(FE, 'status', '--short') === '' && git(FE, 'worktree', 'list').trim().split('\n').length === 1);
  thought('aaaa0002', base);
  check('bad names, taken names and unknown references are refused', !!fails(() => act('aaaa0002', { action: 'new_project', project: '../x' })) && /exists/.test(fails(() => act('aaaa0002', { action: 'new_project', project: 'shop-api' })))
    && /no code/.test(fails(() => act('aaaa0002', { action: 'new_project', project: 'shop-x', based_on: 'nope' }))) && !existsSync(`${P}/shop-x`));

  // From a note.
  const note = (inbox: string, by: 'ai' | 'you' = 'ai') => (createIdea({ project: 'shop-frontend', title: 'Shop phone app', text: 'A phone version of the shop, with the same orders.', urgency: 'month', inbox_id: inbox, by: { project: by, urgency: 'ai' } }) as any).id as string;
  thought('aaaa0003', { ...base, new_name: 'shop-kiosk', based_on: 'shop-frontend' });
  thought('aaaa0004', { ...base, confidence: 0.9 });
  const n = note('aaaa0003');
  check('a guessed note says it is unsure, with the new project', JSON.stringify(getIdea(n)!.start_hint) === '{"new_name":"shop-kiosk","based_on":"shop-frontend","unsure":true}', JSON.stringify(getIdea(n)!.start_hint));
  check('a sure guess, or a project they chose, asks nothing', getIdea(note('aaaa0004'))!.start_hint?.unsure === false && getIdea(note('aaaa0003', 'you'))!.start_hint === null);
  placeIdea(n, { new_project: 'shop-kiosk', based_on: 'shop-frontend' });
  const nt = ideaToTask(n, true);
  check('the note moves to the new project and builds there, with the reference', nt.task.project === 'shop-kiosk' && nt.idea.project === 'shop-kiosk' && nt.task.prompt.includes(FE) && getIdea(n)!.start_hint === null);

  if (process.env.ROUTER !== '0') {
    setProjectDescription('shop-frontend', 'The shop website (React): customers browse, order and see their orders');
    const cases: [string, boolean][] = [
      ["I want to create a small app for our customers. The main thing is showing where their delivery is, live, on their phone. I think I have the shop website, basically replicating those features in the app will also be good.", true],
      ['Plan a separate admin dashboard site for the shop, taking after the shop website', true],
      ['add a dark mode switch to the shop website', false],
      ['the orders page in the shop should show the delivery date too', false],
      ['build a page in the shop website for returns, now', false],
    ];
    const ids = cases.map(([text]) => addThought(text, 'typed', false, true).id);
    // A note's conversation: Claude asks where before it builds, then does what they say.
    thought('aaaa0005', { ...base, new_name: 'shop-pocket', based_on: 'shop-frontend' });
    const c = note('aaaa0005');
    const reply = async () => { let m: any; for (let i = 0; i < 900; i++) { const cid = getIdea(c)?.chat_id; m = cid ? chatView(cid).messages.at(-1) : null; if (m?.role === 'claude' && m.status !== 'writing') break; await sleep(100); } return m; };
    noteSay(c, 'Build it.', false);
    let m = await reply();
    check('"build it" with an unsure project: nothing starts, Claude asks where', !getIdea(c)!.task_id && !existsSync(`${P}/shop-pocket`), m?.text?.replace(/\s+/g, ' ').slice(0, 160));
    noteSay(c, 'As a new project called shop-pocket, based on the shop website.', false);
    m = await reply();
    const tid = getIdea(c)!.task_id;
    check('told a new project: it is made and the build starts there', !!tid && getTask(tid)!.project === 'shop-pocket' && getTask(tid)!.prompt.includes(FE), m?.text?.replace(/\s+/g, ' ').slice(0, 160));
    if (tid) { try { stop(tid); } catch {} for (let i = 0; i < 40 && ['running', 'waiting_approval'].includes(getTask(tid)!.status); i++) await sleep(500); }
    for (let i = 0; i < 120 && ids.some(id => listInbox().find(x => x.id === id)?.status === 'routing'); i++) await sleep(500);
    for (const [k, [text, own]] of cases.entries()) {
      const it = listInbox().find(x => x.id === ids[k]), g = it?.suggestion ? JSON.parse(it.suggestion) : null;
      check(`router, ${own ? 'its own app' : 'part of the shop'}: "${text.slice(0, 45)}…"`, !!g && (own ? !!g.new_name && g.based_on === 'shop-frontend' : !g.new_name && g.project === 'shop-frontend'),
        g ? `${g.decision} ${g.project} ${g.confidence} new=${g.new_name || '-'} from=${g.based_on || '-'}` : it?.error ?? 'none');
    }
  }
} finally { clean(); }
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
