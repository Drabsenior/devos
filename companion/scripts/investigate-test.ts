// Investigate (asked 2026-12-24): activities queued one at a time, read-only, each answered in its own conversation with
// buttons; waits while the Mac is busy; can be taken off the queue. Throwaway projects in the sandbox, their own data
// folder; Haiku, to keep it small. Usage: npx tsx scripts/investigate-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { makeRepos, linkRepos } from './access-repos.ts';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const { FE, API, clean } = makeRepos(scratch, `investigate-test-${process.pid}`);
await linkRepos(FE, API);
(await import('../src/claude.ts')).setClaudeChoice('haiku', 'low', 'chat');
const { db, now } = await import('../src/db.ts');
const { bulk, getActivity } = await import('../src/ingest.ts');
const { chatView } = await import('../src/chat.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const clean2 = (d: string) => execFileSync('git', ['-C', d, 'status', '--porcelain'], { encoding: 'utf8' }).trim() === '';
try {
  db.prepare("insert into sources (id, kind, name, project, config) values ('t', 'none', 'TestCRM', 'shop-frontend', '{}')").run();
  const add = (id: string, title: string, description: string) => db.prepare(`insert into activities (id, source, external_id, project, title, description, status, created_at, updated_at)
    values (?, 't', ?, 'shop-frontend', ?, ?, 'assessed', ?, ?)`).run(id, id, title, description, now(), now());
  add('t:1', 'Orders page is empty', 'Client says the orders page shows nothing at all, even though they have orders.');
  add('t:2', 'Orders count on home', 'Show how many orders there are somewhere on the home page.');
  add('t:3', 'Dark mode', 'Add a dark mode.');
  // The Mac looks busy: two answers being written elsewhere.
  for (const x of ['f1', 'f2']) db.prepare("insert into chat_messages (id, chat_id, role, text, status, at) values (?, 'elsewhere', 'claude', '', 'writing', ?)").run(x, now());
  const r = await bulk(['t:1', 't:2', 't:3'], 'investigate') as any[];
  check('three queued in the order given', r.every(a => a.investigate === 'queued') && r[0].investigate_at < r[1].investigate_at && r[1].investigate_at < r[2].investigate_at);
  await sleep(1500);
  const w = getActivity('t:1')!;
  check('with two other answers being written, the first waits and says why', w.investigate === 'queued' && /^waiting for room: 2 chats running/.test(w.investigate_note ?? ''), w.investigate_note ?? '');
  const off = await bulk(['t:3'], 'investigate', false) as any[];
  check('taken off the queue', off[0].investigate === null);
  db.prepare("delete from chat_messages where chat_id = 'elsewhere'").run();
  let most = 0; const t0 = Date.now();
  for (;;) {
    const s = ['t:1', 't:2'].map(id => getActivity(id)!.investigate);
    most = Math.max(most, s.filter(x => x === 'running').length);
    if (s.every(x => x === 'done' || x === 'failed') || Date.now() - t0 > 12 * 60_000) break;
    await sleep(500);
  }
  check('one at a time', most === 1, `at most ${most} running`);
  for (const id of ['t:1', 't:2']) {
    const a = getActivity(id)!, msgs = a.chat_id ? chatView(a.chat_id).messages : [], you = msgs.find(m => m.role === 'you'), ans = msgs.at(-1) as any;
    check(`${id}: investigated, with its finding as the note`, a.investigate === 'done' && !!a.investigate_note, `${a.investigate}: ${a.investigate_note?.slice(0, 120)}`);
    check(`${id}: the tap reads as their message`, /^Investigate this in the code/.test(you?.text ?? ''));
    check(`${id}: the answer ends with buttons`, !!ans?.options, ans?.options ? JSON.parse(ans.options).map((o: any) => o.label).join(' / ') : 'none');
  }
  const a1 = getActivity('t:1')!, ans1 = chatView(a1.chat_id!).messages.at(-1)!;
  check('the cause found across projects (the frontend calls 4300; the API is on 4317, /v2/orders)', /4317|v2\/orders/.test(ans1.text), ans1.text.replace(/\s+/g, ' ').slice(0, 200));
  check('nothing changed in either project', clean2(FE) && clean2(API));
  check('the third never ran', getActivity('t:3')!.investigate === null && !getActivity('t:3')!.chat_id);
} finally { clean(); }
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
