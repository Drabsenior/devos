// What DevOS knows, for every session (knowledge.ts, ADR 0021): where each note, reminder, activity, build and thread
// stands, finding them, and what chats and builds are told. Throwaway projects in the sandbox and a throwaway database.
// Without --claude: no Claude at all. With --claude: five small Haiku turns at the same time (two quick chats, two with full access, a build).
// Usage: npx tsx scripts/knowledge-test.ts <scratch dir> [--claude]
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { makeRepos, linkRepos } from './access-repos.ts';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const withClaude = process.argv.includes('--claude');
const { FE, API, git, clean } = makeRepos(scratch, `knowledge-test-${process.pid}`);
await linkRepos(FE, API);
const { createIdea, updateIdea } = await import('../src/ideas.ts');
const { db, now, getTask } = await import('../src/db.ts');
await import('../src/ingest.ts'); await import('../src/threads.ts');
const { records, search, open, overview, matching } = await import('../src/knowledge.ts');
const { ownRecord } = await import('../src/needs.ts');
const { chatView } = await import('../src/chat.ts');
const { startTask, stop } = await import('../src/agent.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d.replace(/\s+/g, ' ').slice(0, 320)})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const P = 'shop-frontend';
const note = (title: string, text = title, o: any = {}) => (createIdea({ project: P, title, text, urgency: 'week', ...o }) as any).id as string;
const task = (id: string, status: string, f: any = {}) => { const t: any = { id, project: P, prompt: `Build ${id}`, status, created_at: now(), updated_at: now(), ...f };
  db.prepare(`insert into tasks (${Object.keys(t).join(', ')}) values (${Object.keys(t).map(() => '?').join(', ')})`).run(...Object.values(t) as any[]); return id; };
const building = (nid: string, tid: string) => db.prepare("update ideas set status = 'building', task_id = ? where id = ?").run(tid, nid);
const committed = (tid: string) => db.prepare("insert into events (task_id, kind, data, at) values (?, 'snapshot', '{}', ?)").run(tid, now());
const rec = (id: string) => records().find(r => r.id === id)!;
const base = git(FE, 'rev-parse', 'HEAD').trim();

try {
  // ---- Where each stands ----
  const coupons = note('Coupon codes at checkout', 'Let shoppers type a coupon code at checkout for a discount.');
  const loyalty = note('Loyalty points', 'A points programme: earn on each order, spend later.', { kind: 'plan' });
  const wishlist = note('Wishlist page', 'Shoppers save products for later.'); building(wishlist, task('t-review', 'done', { worktree: `${scratch}/gone`, branch: 'devos/x', result: 'Wishlist built, 4 tests pass.' })); committed('t-review');
  const search1 = note('Product search', 'Search products by name.'); building(search1, task('t-run', 'running', { worktree: FE }));
  const receipts = note('Email receipts', 'Send a receipt by email.'); building(receipts, task('t-stop', 'failed', { worktree: FE }));
  const port = note('Orders port question', 'Which port do orders use?'); building(port, task('t-none', 'done', { worktree: FE, base_commit: base, result: 'It uses 4300.' }));
  const banner = note('Sale banner'); updateIdea(banner, { status: 'built' });
  const footer = note('Footer links'); updateIdea(footer, { status: 'deployed' });
  const milk = note('Renew the shop domain', 'Renew the shop domain at the registrar', { kind: 'reminder', project: 'general' });
  task('t-own', 'done', { folder: FE, prompt: 'Tidy the header styles' }); task('t-merged', 'merged', { prompt: 'Dark mode toggle' });
  const st = (id: string) => rec(`note:${id}`).state, says = (id: string) => rec(`note:${id}`).says;
  check('a note is only a note', st(coupons) === 'not_started' && /^Only a note/.test(says(coupons)), says(coupons));
  check('a plan is in planning', st(loyalty) === 'planning' && /nothing built/.test(says(loyalty)), says(loyalty));
  check('its build finished, not merged: to review, not "building"', st(wishlist) === 'to_review' && /not merged/.test(says(wishlist)), says(wishlist));
  check('its build is running', st(search1) === 'in_progress' && /right now/.test(says(search1)), says(search1));
  check('its build stopped', st(receipts) === 'in_progress' && /stopped before finishing/.test(says(receipts)), says(receipts));
  check('its build changed no code: nothing built', st(port) === 'not_started' && /Nothing built/.test(says(port)), says(port));
  check('built, and deployed', st(banner) === 'built' && st(footer) === 'done', `${says(banner)} / ${says(footer)}`);
  check('a reminder is one, not a note', rec(`note:${milk}`).kind === 'reminder' && /not marked done/.test(says(milk)), says(milk));
  check("a session in their own checkout doesn't claim it's complete", /can't tell/.test(rec('build:t-own').says) && rec('build:t-own').state === 'in_progress', rec('build:t-own').says);
  check('merged is not deployed', rec('build:t-merged').state === 'built' && /no record of a deploy/.test(rec('build:t-merged').says));
  check("a note's build isn't a second record", !records().some(r => r.id === 'build:t-review'));
  const act = (id: string, f: any) => { const a: any = { id, source: 'crm', external_id: id, project: 'shop-api', title: id, description: '', status: 'assessed', crm_open: 1, created_at: now(), updated_at: now(), ...f };
    db.prepare(`insert into activities (${Object.keys(a).join(', ')}) values (${Object.keys(a).map(() => '?').join(', ')})`).run(...Object.values(a) as any[]); };
  act('crm:refunds', { title: 'Refund button for support', description: 'Support staff need to refund an order.', assessment: JSON.stringify({ summary: 'A refund button', built: 'partly', state: 'the API route exists, no button', fix: 'add the button', wrong: '' }), assessed_at: now() });
  act('crm:tax', { title: 'Tax line on invoices', status: 'done', crm_open: 0, done_at: now() });
  check('an assessed activity: asked for, no build, and what the assessment found', rec('activity:crm:refunds').state === 'not_started' && /part of it in the code/.test(rec('activity:crm:refunds').says), rec('activity:crm:refunds').says);
  check("closed by the client's system isn't built by DevOS", /DevOS didn't build it/.test(rec('activity:crm:tax').says), rec('activity:crm:tax').says);
  const thread = (id: string, f: any) => { const t: any = { id, project: P, title: id, status: 'open', first_at: now(), last_at: now(), ...f };
    db.prepare(`insert into threads (${Object.keys(t).join(', ')}) values (${Object.keys(t).map(() => '?').join(', ')})`).run(...Object.values(t) as any[]); };
  thread('th1', { title: 'Shipping rates by region', done_text: 'Rates table added.', left_text: 'Rates for islands are missing.' }); thread('th2', { title: 'Gift cards', left_text: 'Mentioned only.' });
  check('threads: started (with what is left), and only mentioned', rec('thread:th1').state === 'in_progress' && rec('thread:th2').state === 'not_started', `${rec('thread:th1').says} / ${rec('thread:th2').says}`);

  // ---- Finding them ----
  const first = (q: any) => search(q).match(/\[([^\]]+)\]/)?.[1];
  check('found by other forms of its words', first({ query: 'have we built the coupons for the checkout?' }) === `note:${coupons}`, first({ query: 'have we built the coupons for the checkout?' }));
  check('found by what only its build reported', first({ query: '4 tests pass wishlist' }) === `note:${wishlist}`);
  check('found by the assessment, whatever the project asked for', first({ query: 'refund button', project: P }) === 'activity:crm:refunds');
  check('reminders are found', first({ query: 'shop domain renewal' }) === `note:${milk}`);
  check('listed by standing and project', search({ project: 'Shop Frontend', state: 'to_review' }).includes(`note:${wishlist}`) && !search({ project: P, state: 'to_review' }).includes(coupons));
  check('nothing found says so, without claiming it was never done', /no record of it/.test(search({ query: 'zeppelin' })));
  check('opened: text, build and report; a bad id is refused', /devos\/x/.test(open(`note:${wishlist}`)) && /4 tests pass/.test(open(`note:${wishlist}`)) && /islands/.test(open('thread:th1')) && /no button/.test(open('activity:crm:refunds')) && (() => { try { open('note:nope'); return false; } catch { return true; } })());
  check("a build's own record is its note", ownRecord('t-review') === `note:${wishlist}` && ownRecord('t-own') === 'build:t-own' && !overview(P, `note:${wishlist}`).includes('Wishlist'));
  check('what the project has, in short', /Coupon codes at checkout: Only a note/.test(overview(P)) && /Wishlist page: Built on its own branch, not merged/.test(overview(P)), overview(P));
  check('a plain "yes" matches nothing', matching('yes go ahead', P) === '' && matching('is the wishlist page finished?', P).includes(wishlist));
  const before = db.prepare('select count(*) n from ideas').get() as any;
  search({ query: "x'; drop table ideas; --" }); check('looking changes nothing', (db.prepare('select count(*) n from ideas').get() as any).n === before.n);

  // ---- In real sessions ----
  if (withClaude) {
    (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low', 'chat');
    writeFileSync(`${FE}/src/banner.js`, 'export const banner = "SALE";\n'); execFileSync('git', ['-C', FE, 'add', '.']); execFileSync('git', ['-C', FE, 'commit', '-qm', 'Sale banner']);
    const wait = async (cid: string) => { for (let i = 0; i < 1800; i++) { const m = chatView(cid).messages.at(-1)!; if (m.role === 'claude' && m.status !== 'writing') return m; await sleep(100); } throw new Error('no reply'); };
    // Each in a conversation of its own about something else, all at the same time.
    const ask = async (q: string, full: boolean) => { const id = note('Talk about the shop', 'General questions about the shop'); const cid = (await import('../src/chat.ts')).say(null, q, P, id, full).chat.id; return wait(cid); };
    const chats = Promise.all([ask('Is the coupon codes feature done?', false), ask('The refund button that support asked for: where are we with that?', false),
      ask('Is the wishlist page finished?', true), ask('Did we ever do the zeppelin rental integration?', true)]);
    const t = startTask(P, 'Do not change any files. Using what DevOS has recorded, answer in one short line: is the loyalty points programme built, or where does it stand?');
    for (let i = 0; i < 1800 && ['queued', 'running'].includes(getTask(t.id)!.status); i++) await sleep(100);
    const done = getTask(t.id)!;
    check('a build knows too, without asking for permission', done.status === 'done' && /plan/i.test(done.result ?? '') && !(db.prepare('select count(*) n from approvals where task_id = ?').get(t.id) as any).n, `${done.status}: ${done.result}`);
    check('…and that build itself reads as "nothing built"', /Nothing built/.test(rec(`build:${t.id}`).says), rec(`build:${t.id}`).says);
    try { stop(t.id); } catch {}
    const [only, refund, wish, none] = await chats;
    check('quick chat: only a note', /note|written down/i.test(only.text) && !/\b(is|it's) (done|built|live)\b/i.test(only.text), only.text);
    check("quick chat: another project's activity, not started", /not (been )?(started|built)|no build|part/i.test(refund.text), refund.text);
    check('full access: built, not merged', /merge|review/i.test(wish.text), wish.text);
    check('full access: no record of it; it looked', /no (record|trace|mention|sign)|nothing|not found|n't find|don't have/i.test(none.text) && /DevOS records/.test(none.looked ?? ''), `${none.text} [${none.looked}]`);
  }
} finally { clean(); }
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
