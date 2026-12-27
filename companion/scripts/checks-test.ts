// Does DevOS find out by itself what is already done (checks.ts, checker.ts, ADR 0027)? A throwaway repo, made-up threads,
// notes, reminders and client activities, and a stand-in for the models: no Claude calls, nothing of the developer's.
// Checked: nothing due is listed or pushed before it was looked at; done (on main or in the checkout) closes, with its
// evidence and Undo; a branch waits for review; partly says what's left; a step by hand is asked about; a claim that
// can't be proven or is refuted closes nothing; looked at again only when its words or the project's git changed.
// Usage: npx tsx scripts/checks-test.ts <scratch dir>
// `--claude` instead: four made-up items checked by the real models (one sort, one look, one confirmation; under a minute), read-only.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
if (!process.argv[2] || process.argv[2].startsWith('--')) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]), real = process.argv.includes('--claude');
// In the sandbox like real projects, not the temp folder: DevOS looks for git repositories in the home folder only.
const home = `${homedir()}/devos-spike-sandbox/checks-test-${process.pid}`; process.on('exit', () => rmSync(home, { recursive: true, force: true }));
rmSync(scratch, { recursive: true, force: true });
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: home, DEVOS_CLAUDE_PROJECTS: `${scratch}/sessions`, DEVOS_QUIET: '24-0', DEVOS_CHECKS: '1', DEVOS_CHECKS_DAILY: '60' });

// ---- The shop: coupons on main, a wishlist not committed yet, gift cards on a DevOS branch ----
const P = 'shop', repo = `${home}/${P}`;
const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
const put = (file: string, text: string) => { mkdirSync(`${repo}/${file}`.replace(/\/[^/]*$/, ''), { recursive: true }); writeFileSync(`${repo}/${file}`, text); };
const commit = (msg: string, ...files: string[]) => { git('add', ...files); git('commit', '-qm', msg); return git('rev-parse', 'HEAD'); };
mkdirSync(repo, { recursive: true }); git('init', '-q', '-b', 'main');
put('.gitignore', '.env\n'); put('.env', 'SHOP_KEY=kumquat-5521\n'); put('src/checkout.js', 'export const total = items => items.reduce((n, i) => n + i.price, 0);\n'); commit('Start the shop', '.gitignore', 'src/checkout.js');
put('src/checkout.js', `export const COUPONS = { WELCOME10: 0.1 };
export const total = (items, coupon) => items.reduce((n, i) => n + i.price, 0) * (1 - (COUPONS[coupon] ?? 0));
export const couponField = () => '<input name="coupon" placeholder="Coupon code">';
`);
const coupons = commit('Add coupon codes at checkout', 'src/checkout.js');
git('checkout', '-qb', 'devos/gift'); put('src/checkout.js', `export const COUPONS = { WELCOME10: 0.1 };
const cards = new Map();
export const buyGiftCard = (items, amount) => { const code = crypto.randomUUID(); cards.set(code, amount); items.push({ name: 'Gift card', code, price: amount }); return code; };
export const total = (items, coupon, giftCard) => Math.max(0, items.reduce((n, i) => n + i.price, 0) * (1 - (COUPONS[coupon] ?? 0)) - (cards.get(giftCard) ?? 0));
export const couponField = () => '<input name="coupon" placeholder="Coupon code"><input name="giftCard" placeholder="Gift card code">';
`);
const gift = commit('Gift cards: buy one and redeem it at checkout', 'src/checkout.js'); git('checkout', '-q', 'main');
put('src/wishlist.js', "const saved = new Set();\nexport const saveToWishlist = id => saved.add(id);\nexport const removeFromWishlist = id => saved.delete(id);\nexport const wishlist = () => [...saved];\n");

const { db, getTask } = await import('../src/db.ts');
const { createIdea, updateIdea, getIdea, checkReminders, addIdeaProject } = await import('../src/ideas.ts');
const { linkFolder } = await import('../src/folders.ts');
const { getActivity } = await import('../src/ingest.ts');
const { applyReading, listThreads, briefContext, answerThread } = await import('../src/threads.ts');
const { dueView, dueTick } = await import('../src/due.ts');
const { setReadings } = await import('../src/capacity.ts');
const { getCheck, askable } = await import('../src/checks.ts');
const { records } = await import('../src/knowledge.ts');
const { startChecker, sweep, setModels, answerCheck, checksView, paused } = await import('../src/checker.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d: unknown = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d !== '' && !ok ? ` (${(typeof d === 'string' ? d : JSON.stringify(d))?.slice(0, 500)})` : ''}`); console.log(checks.at(-1)); };
setReadings(() => ({ pressure: 1, free_pct: 80, segments_pct: 5, load: 1 }));

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA'), ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const insert = (table: string, r: any) => db.prepare(`insert into ${table} (${Object.keys(r).join(', ')}) values (${Object.keys(r).map(() => '?').join(', ')})`).run(...Object.values(r) as any[]);
let n = 0; const hex = () => (0xa0000000 + ++n).toString(16);
const thread = (title: string, o: any = {}) => { const id = hex(); insert('threads', { id, project: P, cwd: repo, title, status: 'open', first_at: ago(60), last_at: ago(48), sessions: '["s"]', ask: '', due_seen: ago(1), ...o }); return id; };
const note = (title: string, o: any = {}, text = title) => { const i = createIdea({ project: o.project ?? P, title, text, urgency: 'week', kind: o.kind }); db.prepare('update ideas set created_at = ?, due_at = ?, due_ok = ?, due_seen = ? where id = ?').run(ago(50), o.due_at ?? null, 'yes', ago(1), i.id); return i.id; };
const activity = (title: string, assessment: any, o: any = {}) => { const id = `crm:${++n}`; insert('activities', { id, source: 'crm', external_id: String(n), project: P, title, description: title, status: 'assessed', deadline: `${day(-9)}T09:00:00`, assessment: JSON.stringify(assessment), assessed_at: ago(40), created_at: ago(100), updated_at: ago(40), ...o }); return id; };
const row = (t: string, id: string) => db.prepare(`select * from ${t} where id = ?`).get(id) as any;
const settled = async () => { for (let k = 0; k < 8 && await sweep(20); k++); };

if (real) {
  const t = thread('Coupon codes at checkout', { due_at: day(0), left_text: 'Add the coupon field and apply the discount to the total.' });
  const g = note('Gift cards', {}, 'Let shoppers buy a gift card and redeem it at checkout.');
  const p = thread('Coupon discount, tried on a real phone', { left_text: 'Write the coupon codes and the discount, then try a coupon by hand on a real phone.' });
  const b = note('Pay the electricity bill', { project: 'general', kind: 'reminder' });
  startChecker(); await settled();
  for (const c of db.prepare('select * from checks').all() as any[]) console.log(`\n${c.key} → ${c.outcome}\n  says: ${c.says}\n  left: ${c.left_text}  branch: ${c.branch}  evidence: ${c.evidence}\n  step: ${c.step} (${c.step_kind}) ask: ${c.ask}\n  ways: ${c.ways}`);
  console.log('\n', db.prepare('select kind, model, items, round(cost_usd, 4) usd from check_runs').all());
  const of = (k: string) => getCheck(k)?.outcome;
  check('coupons are on main: closed', row('threads', t).status === 'done' && of(`thread:${t}`) === 'done');
  check('gift cards are on a branch: waiting for review', of(`note:${g}`) === 'review' && getCheck(`note:${g}`)?.branch === 'devos/gift', getCheck(`note:${g}`));
  check('trying it on a phone is asked about, with ways, not closed', of(`thread:${p}`) === 'step' && row('threads', p).status === 'open' && JSON.parse(getCheck(`thread:${p}`)!.ways).length > 1, getCheck(`thread:${p}`));
  check('a bill is left alone', of(`note:${b}`) === 'not_code');
  finish();
}

// ---- The stand-in: what each job answers, by the item's title ----
const calls: { job: string; model: string; titles: string[]; prompt: string; root: string | null }[] = [];
const say: Record<string, any> = {
  'Coupon codes': { verdict: 'done', says: 'Coupon codes work at checkout.', evidence: [{ commit: coupons.slice(0, 9) }, { file: 'src/checkout.js', quote: 'WELCOME10: 0.1' }] },
  'Gift cards': { verdict: 'done', says: 'Gift cards are built.', branch: 'devos/gift', evidence: [{ commit: gift.slice(0, 9) }] },
  'Wishlist page': { verdict: 'done', says: 'The wishlist saves and removes products.', evidence: [{ file: 'src/wishlist.js', quote: 'saveToWishlist = id => saved.add(id)' }] },
  'Refund button': { verdict: 'partly', says: 'The API is there.', left: 'the button for support staff', evidence: [{ file: 'src/checkout.js', quote: 'export const total' }] },
  'Region fix': { verdict: 'done', says: 'The fix is on main.', evidence: [{ commit: coupons.slice(0, 9) }], step: 'try it on a real phone', step_kind: 'test', ask: 'Did it work on your phone?',
    ways: [{ label: 'On my phone', by: 'you', how: 'Open the app abroad and check the region.' }, { label: 'Claude tests it', by: 'claude', how: 'Run the app in the emulator with another region.' }] },
  'Upload the app': { verdict: 'done', says: 'The release is built.', evidence: [{ commit: coupons.slice(0, 9) }], step: 'upload it to Play', step_kind: 'deploy', ask: 'Did you upload it to Play?', ways: [{ label: 'x', by: 'you', how: 'y' }] },
  'Invoice PDF': { verdict: 'done', says: 'Invoices are made.', evidence: [{ commit: 'deadbeef1' }, { file: 'src/invoice.js', quote: 'makeInvoice = order' }] },
  'Shop key': { verdict: 'done', says: 'The key is set.', evidence: [{ file: '.env', quote: 'SHOP_KEY=kumquat' }] },
  'Loyalty points': { verdict: 'done', says: 'Points are counted.', evidence: [{ commit: coupons.slice(0, 9) }] },
  'Vague idea': { verdict: 'unsure', says: "Can't tell.", evidence: [] },
};
const refute: Record<string, any> = { 'Loyalty points': { verdict: 'not_done', says: 'That commit is about coupons.', evidence: [] },
  'Upload the app': { verdict: 'done', says: 'The release is all there.', evidence: [{ commit: coupons.slice(0, 9) }], step: '' } };
let affected: string[] = [], failing = '';
setModels(async o => {
  const items = [...o.prompt.slice(o.prompt.lastIndexOf('The items')).matchAll(/^\[(\w+:[^\]]+)\] \([^)]*\) \S+ · (.+)$/gm)].map(m => ({ id: m[1], title: m[2] }));
  calls.push({ job: o.job, model: o.model, titles: items.map(i => i.title), prompt: o.prompt, root: o.root });
  if (failing) throw new Error(failing);
  return { usd: 0.01, out: o.job === 'sort' ? items.map(i => ({ id: i.id, code: !/bill|call/i.test(i.title), project: /^general/.test(i.title) ? '' : P }))
    : o.job === 'moved' ? items.filter(i => affected.includes(i.title)).map(i => ({ id: i.id })) : items.map(i => ({ id: i.id, ...((o.job === 'confirm' && refute[i.title]) || say[i.title] || { verdict: 'not_done', says: 'Nothing of it in the code.', evidence: [] }) })) };
});
const looked = (title: string) => calls.filter(c => ['look', 'confirm'].includes(c.job) && c.titles.includes(title)).length;

const T = { coupon: thread('Coupon codes', { due_at: day(0), due_by: 'you', ask: 'Did you merge the coupon codes?' }), region: thread('Region fix', { due_at: day(1), due_by: 'you', ask: 'Did you publish the region fix on Play?' }),
  call: thread('Call the courier', { ask: 'Did you call the courier?' }), open: thread('Rewrite the search', { due_at: day(2), due_by: 'you' }) };
const N = { gift: note('Gift cards', { due_at: day(-1) }), wish: note('Wishlist page'), invoice: note('Invoice PDF'), key: note('Shop key'), loyalty: note('Loyalty points'), vague: note('Vague idea'), upload: note('Upload the app'), bill: note('Pay the electricity bill', { project: 'general', kind: 'reminder', due_at: day(0) }) };
const A = { refund: activity('Refund button', { built: 'partly', state: 'API only', code_work: true }), tax: activity('Tax line', { built: 'no', state: 'No tax in the code.', code_work: true }), meet: activity('Meet the client', { built: 'unclear', state: '-', code_work: false }) };
const fresh = createIdea({ project: P, text: 'Something I just said', urgency: 'today' });
const listed = (id: string) => dueView().items.find(i => i.id === id), out = (k: string) => getCheck(k)?.outcome;

// ---- Before it has looked ----
check('without the checker nothing is held back', !!listed(T.coupon) && dueView().checking === 0);
check('a question about whether code is merged is never asked', listThreads().threads.find(t => t.id === T.coupon)!.ask === null && !askable({ id: 'x', ask: 'Did you commit and push the fix?' }) && askable({ id: 'x', ask: 'Did you publish it on Play?' }));
startChecker();
const pushed = await dueTick();
check('a push waits for the look: what is done is not in it', row('threads', T.coupon).status === 'done' && !db.prepare("select 1 from due_pushes where key like ?").get(`thread:${T.coupon}:%`), { pushed, status: row('threads', T.coupon).status });
check('…and what is still to do is', pushed === 2 && !!db.prepare('select 1 from due_pushes where key like ?').get(`note:${N.bill}:%`) && !!db.prepare('select 1 from due_pushes where key like ?').get(`thread:${T.region}:%`), db.prepare('select key from due_pushes').all());
check('only what the push needed was looked at', !looked('Wishlist page') || calls.filter(c => c.job === 'look').length === 1, calls.map(c => [c.job, c.titles]));
check('the rest waits, is not listed as due yet, and is counted', !listed(A.refund) && dueView().checking > 0 && listThreads().threads.find(t => t.id === T.call)!.ask !== undefined, dueView());
await settled();

// ---- What it found ----
check('done on main: closed, with the commit and the line as evidence', out(`thread:${T.coupon}`) === 'done' && /Add coupon codes at checkout/.test(getCheck(`thread:${T.coupon}`)!.evidence) && /WELCOME10/.test(getCheck(`thread:${T.coupon}`)!.evidence), getCheck(`thread:${T.coupon}`));
check('done in the checkout, not committed: closed too', row('ideas', N.wish).status === 'done' && row('ideas', N.wish).remind_at === null, getCheck(`note:${N.wish}`));
check('a stronger model had to agree first', calls.filter(c => c.job === 'confirm').every(c => c.model === 'sonnet') && calls.some(c => c.job === 'confirm' && c.titles.includes('Wishlist page')) && calls.filter(c => c.job !== 'confirm').every(c => c.model === 'haiku'));
check('it disagreed: stays on the list', row('ideas', N.loyalty).status === 'idea' && out(`note:${N.loyalty}`) === 'open', getCheck(`note:${N.loyalty}`));
check('on a branch only: waits for review, not in what is still to do', out(`note:${N.gift}`) === 'review' && getCheck(`note:${N.gift}`)!.branch === 'devos/gift' && !listed(N.gift) && dueView().review.some(i => i.id === N.gift) && !looked('x'), getCheck(`note:${N.gift}`));
check('partly: stays, saying what is left', listed(A.refund)?.check?.line === 'Partly done. Left: the button for support staff' && row('activities', A.refund).status === 'assessed', listed(A.refund));
check('evidence that is not there proves nothing', out(`note:${N.invoice}`) === 'unsure' && row('ideas', N.invoice).status === 'idea' && getCheck(`note:${N.invoice}`)!.evidence === '[]', getCheck(`note:${N.invoice}`));
check('…and a secret file is never evidence', out(`note:${N.key}`) === 'unsure' && !(db.prepare('select evidence, says from checks').all() as any[]).some(c => /kumquat/.test(c.evidence + c.says)));
check('unsure: stays', row('ideas', N.vague).status === 'idea' && getCheck(`note:${N.vague}`)?.outcome === 'unsure');
check("a bill or a call isn't looked for in the code, and stays", out(`note:${N.bill}`) === 'not_code' && !!listed(N.bill) && !looked('Pay the electricity bill') && listThreads().threads.find(t => t.id === T.call)!.ask === 'Did you call the courier?');
check('what an assessment already settled costs no new look', out(`activity:${A.tax}`) === 'open' && out(`activity:${A.meet}`) === 'not_code' && !looked('Tax line') && !looked('Meet the client'));
check('something just said is left alone', !getCheck(`note:${fresh.id}`));
check('a look reads in the project folder; the sorting has no folder', calls.filter(c => ['look', 'confirm'].includes(c.job)).every(c => c.root === repo) && calls.filter(c => c.job === 'sort').every(c => c.root === null));

// ---- The step by hand ----
const region = () => listThreads().threads.find(t => t.id === T.region)! as any;
check('code done, testing left: open, asking about that only, with ways to test', region().status === 'open' && region().ask === 'Did it work on your phone?' && region().check.ways.length === 2 && region().check.line === 'Code done. Left for you: try it on a real phone', region());
check('a deploy is a yes or no, without ways', (getIdea(N.upload) as any).check.ask === 'Did you upload it to Play?' && (getIdea(N.upload) as any).check.ways.length === 0);
check('the second look answers for the code: the step the first one found is still asked about', getIdea(N.upload)!.status !== 'done' && getCheck(`note:${N.upload}`)!.step === 'upload it to Play' && getCheck(`note:${N.upload}`)!.says === 'The release is all there.', getCheck(`note:${N.upload}`));
check('both are on the "only you" list', checksView().steps.length === 2);
answerCheck('thread', T.region, 'way', 0);
check('they picked a way to test: kept, still to be answered', region().check.way === 0 && region().check.ask !== null);
answerCheck('note', N.upload, 'no');
check('"not yet": asked again in three days', (getIdea(N.upload) as any).check.ask === null && (getIdea(N.upload) as any).check.state === 'step' && Date.parse(getCheck(`note:${N.upload}`)!.ask_after!) > Date.now() + 2.9 * 86_400_000);
await answerThread(T.region, 'yes');
check('"yes" finishes it', row('threads', T.region).status === 'done' && row('threads', T.region).set_by === 'you');
answerCheck('note', N.upload, 'yes');
check('an uploaded note is deployed', row('ideas', N.upload).status === 'deployed');

// ---- What everyone else is told ----
const rec = (id: string) => records().find(r => r.id === id)!;
check('chats and builds see it too', /DevOS found it finished in the code/.test(rec(`thread:${T.coupon}`).says) && rec(`note:${N.wish}`).state === 'done' && rec(`note:${N.gift}`).state === 'to_review' && /left: the button/.test(rec(`activity:${A.refund}`).says), [rec(`thread:${T.coupon}`).says, rec(`note:${N.gift}`).says]);
const ctx = briefContext(ago(24));
check('the brief knows what was closed, and what was found', /Closed by DevOS itself in that time.*\(2;/.test(ctx) && ctx.includes('shop · Wishlist page: The wishlist saves'), ctx.slice(0, 900));

// ---- Again only when something changed ----
let before = calls.length; await settled();
check('nothing changed: no model is asked', calls.length === before, calls.slice(before).map(c => [c.job, c.titles]));
const later = () => db.prepare('update checks set git_at = ?').run(ago(5));   // the project's git is compared every few hours
affected = ['Vague idea'];
put('src/vague.js', 'export const vague = true;\n'); const vague = commit('Do the vague thing', 'src/vague.js'); say['Vague idea'] = { verdict: 'done', says: 'It is there now.', evidence: [{ commit: vague.slice(0, 9) }] };
await new Promise(r => setTimeout(r, 10)); later();
const { stale } = { stale: Date.now }; Date.now = () => stale() + 61_000;   // git was read less than a minute ago
before = calls.length; await settled();
const since = calls.slice(before);
check('new commits: a small question which items they touch, and only those are looked at', since[0]?.job === 'moved' && since[0].prompt.includes('Do the vague thing') && since.filter(c => c.job === 'look').flatMap(c => c.titles).join() === 'Vague idea' && row('ideas', N.vague).status === 'done', since.map(c => [c.job, c.titles]));
git('merge', '-q', '--no-ff', '-m', 'Merge gift cards', 'devos/gift'); affected = []; later(); Date.now = () => stale() + 122_000;
await settled();
check('its branch was merged: closed without asking', row('ideas', N.gift).status === 'done', getCheck(`note:${N.gift}`));

// ---- Undo ----
answerCheck('note', N.wish, 'undo');
check('Undo puts it back, reminding again', row('ideas', N.wish).status === 'idea' && !!row('ideas', N.wish).remind_at && !checksView().closed.some(c => c.id === N.wish));
affected = ['Wishlist page', 'Coupon codes']; put('src/more.js', 'export const more = 1;\n'); commit('More', 'src/more.js'); later(); Date.now = () => stale() + 183_000; before = calls.length; await settled();
check('…and it is not closed again by a check', row('ideas', N.wish).status === 'idea' && !calls.slice(before).some(c => c.titles.includes('Wishlist page')));
updateIdea(N.wish, { text: 'Wishlist page, with a remove button' }); await settled();
check('…until its words change', row('ideas', N.wish).status === 'done');
answerCheck('thread', T.coupon, 'undo');
check('a thread goes back too', row('threads', T.coupon).status === 'open' && row('threads', T.coupon).set_by === 'you' && checksView().closed.every(c => c.id !== T.coupon));

// ---- Sessions and the client's system go on ----
const turns = (h: number) => [{ at: ago(h), prompt: 'x', reply: '' }], reading = (h: number, id: string) => applyReading({ project: P, cwd: repo, sessionId: 's', turns: turns(h), known: [row('threads', id)], threads: [{ match: id, title: 'x', status: 'open', done: 'a', left: 'b', next: '', ask: '', due: '', due_what: '', kind: 'work', first_turn: 1, last_turn: 1 }] });
const shipped = thread('Coupon codes'); await settled();
reading(30, shipped); check("closed by a check: an older session doesn't reopen it", row('threads', shipped).status === 'done' && row('threads', shipped).set_by === 'check');
reading(-1, shipped); check('…work on it after that does', row('threads', shipped).status === 'open');
const refund = A.refund; say['Refund button'] = { verdict: 'done', says: 'The button is there.', evidence: [{ commit: vague.slice(0, 9) }] }; affected = ['Refund button']; put('src/refund.js', 'export const refund = 1;\n'); commit('Refund button', 'src/refund.js'); later(); Date.now = () => stale() + 244_000; await settled();
check('a client activity is closed here only', getActivity(refund)!.status === 'done' && getActivity(refund)!.crm_open === 1 && getActivity(refund)!.crm_done_at === null);
db.prepare("update activities set notes = 'Client: it still does not work' where id = ?").run(refund);
db.prepare("update activities set project = 'nowhere' where id = ?").run(refund);   // so its new assessment ends at once, without a model
await sweep(1);
check('…and opens again when the client writes on it', getActivity(refund)!.status !== 'done' && !checksView().closed.some(c => c.id === refund), getActivity(refund));

// ---- A folder without git ----
mkdirSync(`${home}/plain/src`, { recursive: true }); writeFileSync(`${home}/plain/src/app.js`, 'export const darkMode = on => document.body.classList.toggle("dark", on);\n');
addIdeaProject('plain', 'No git here'); linkFolder('plain', `${home}/plain`);
say['Dark mode'] = { verdict: 'done', says: 'There is a dark mode.', evidence: [{ file: 'src/app.js', quote: 'darkMode = on => document' }] };
const dark = note('Dark mode', { project: 'plain' }), other = note('Sound effects', { project: 'plain' }); await settled();
check('no git: its files are read all the same', row('ideas', dark).status === 'done' && out(`note:${other}`) === 'open' && /has no git/.test(calls.filter(c => c.titles.includes('Dark mode') && c.job === 'look')[0]?.prompt ?? ''), getCheck(`note:${dark}`));
affected = ['Sound effects']; say['Sound effects'] = { verdict: 'done', says: 'Sounds play.', evidence: [{ file: 'src/sound.js', quote: 'play = name => new Audio' }] };
later(); writeFileSync(`${home}/plain/src/sound.js`, 'export const play = name => new Audio(name).play();\n'); Date.now = () => stale() + 305_000; await settled();
check('…and again when a file changed', row('ideas', other).status === 'done' && calls.some(c => c.job === 'moved' && /since \(the folder has no git\): src\/sound\.js/.test(c.prompt)), getCheck(`note:${other}`));

// ---- A reminder with a time they picked: looked at just before, never late ----
say['Newsletter signup'] = { verdict: 'done', says: 'The signup form is there.', evidence: [{ commit: coupons.slice(0, 9) }] };
const timed = note('Newsletter signup', { kind: 'reminder' }), errand = note('Pay the water bill', { project: 'general', kind: 'reminder' });
for (const id of [timed, errand]) db.prepare("update ideas set remind_at = ?, remind_by = 'you' where id = ?").run(new Date(Date.now() + 4 * 60_000).toISOString(), id);
const early = await checkReminders(); for (let i = 0; i < 100 && (row('ideas', timed).status !== 'done' || !out(`note:${errand}`)); i++) await new Promise(r => setTimeout(r, 50));
check('a reminder at a time they picked is looked at before that time', !early.includes(timed) && row('ideas', timed).status === 'done' && looked('Newsletter signup') > 0, getCheck(`note:${timed}`));
const rung = await checkReminders(Date.now() + 5 * 60_000);
check('…done: it does not go off; an errand does', !rung.includes(timed) && rung.includes(errand), rung);

// ---- When it can't ----
note('Another one'); db.prepare("update ideas set created_at = ? where title = 'Another one'").run(ago(5));
failing = 'getaddrinfo ENOTFOUND api.anthropic.com'; await sweep(5);
check('no internet: it rests, and what is due shows as before', paused() === 'no connection to Claude' && calls.at(-1)!.titles.includes('Another one') && getCheck(`note:${(db.prepare("select id from ideas where title = 'Another one'").get() as any).id}`)!.fails === 0, paused());
const due = createIdea({ project: P, text: 'Due today, not looked at', urgency: 'today' }); db.prepare('update ideas set created_at = ?, due_at = ?, due_ok = ? where id = ?').run(new Date(stale() - 5 * 3_600_000).toISOString(), day(0), 'yes', due.id);
check('…and its push still goes', await dueTick(Date.now()) >= 1 && !!db.prepare('select 1 from due_pushes where key like ?').get(`note:${due.id}:%`));
Date.now = () => stale() + 40 * 60_000; failing = '';
setReadings(() => ({ pressure: 4, free_pct: 3, segments_pct: 80, load: 1 })); Date.now = () => stale() + 41 * 60_000;
check("no checks while the Mac's memory is full", /memory/.test(paused() ?? '') && await sweep(5) === 0);
setReadings(() => ({ pressure: 1, free_pct: 80, segments_pct: 5, load: 1 })); Date.now = () => stale() + 42 * 60_000; const free = paused();
db.prepare("insert into check_runs (at, kind, model, items, cost_usd) values (?, 'confirm', 'sonnet', 1, 2)").run(new Date().toISOString());
check("no more than a day's share: in the background it stops, a push may still have its items checked", free === null && /tomorrow/.test(paused() ?? '') && paused(true) === null, [free, paused(), paused(true)]);
Date.now = stale;
check('reminders come back only for what is open', (await checkReminders(Date.now() + 40 * 86_400_000)).every(id => !['done', 'deployed'].includes(row('ideas', id).status)));
void getTask; finish();

function finish(): never {
  const bad = checks.filter(c => c.startsWith('FAIL')).length;
  console.log(`\n${checks.length - bad}/${checks.length} passed`); process.exit(bad ? 1 : 0);
}
