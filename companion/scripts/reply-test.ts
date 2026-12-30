// Replies that are short and in plain words, in chats and builds alike, and simple requests that finish fast (ADR 0026).
// No model calls by default: which rules a chat and a build are given (a build's through a stand-in for Claude Code), the
// developer's own answer style on top, and what counts as a simple request.
// Usage: npx tsx scripts/reply-test.ts <scratch dir>
// `--claude` instead: three questions and two small builds for real, with Auto on, in a throwaway project: how long each
// took and how long its reply is (about $0.30).
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { makeRepos, linkRepos } from './access-repos.ts';
const scratch = process.argv[2]; if (!scratch || scratch.startsWith('--')) throw new Error('scratch dir required');
const real = process.argv.includes('--claude');
const { FE, API, git, clean } = makeRepos(scratch, `reply-test-${process.pid}`);
mkdirSync(`${FE}/test`, { recursive: true });
writeFileSync(`${FE}/src/page.js`, `import { loadOrders } from './orders.js';
export const title = 'Your orders';
export const page = orders => \`<h1>\${title}</h1><ul>\${orders.map(o => \`<li>\${o.id}: \${o.total} birr</li>\`).join('')}</ul>\`;
export const show = async el => { try { el.innerHTML = page(await loadOrders()); } catch { el.innerHTML = page([]); } };
`);
writeFileSync(`${FE}/src/order-form.js`, `export const fields = [{ name: 'item', label: 'Item', maxLength: 80 }, { name: 'note', label: 'Note', maxLength: 200 }];
export const clean = (name, value) => value.slice(0, fields.find(f => f.name === name).maxLength);
`);
writeFileSync(`${FE}/test/page.test.js`, `import test from 'node:test'; import assert from 'node:assert';
import { page } from '../src/page.js'; import { clean } from '../src/order-form.js';
test('lists the orders', () => assert.match(page([{ id: 1, total: 20 }]), /<li>1: 20 birr/));
test('cuts a long note', () => assert.equal(clean('note', 'x'.repeat(300)).length, 200));
`);
writeFileSync(`${FE}/package.json`, '{ "name": "shop-frontend", "type": "module", "scripts": { "test": "node --test" } }\n');
git(FE, 'add', '.'); git(FE, 'commit', '-qm', 'pages');
// The stand-in for Claude Code: writes down what it was started with, picks as the job says, and answers "Done".
if (!real) {
  writeFileSync(`${scratch}/claude`, `#!${process.execPath}
const fs = require('fs'), say = o => process.stdout.write(JSON.stringify(o) + '\\n'), arg = n => { const i = process.argv.findIndex(a => a === n || a.startsWith(n + '=')); return i < 0 ? null : process.argv[i] === n ? process.argv[i + 1] : process.argv[i].slice(n.length + 1); };
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
let init = {}, buf = '';
process.stdin.on('end', () => process.exit(0)).on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) on(JSON.parse(l)); } });
function on(m) {
  if (m.type === 'control_request') { if (m.request.subtype === 'initialize') init = m.request;
    return say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [], models: [], agents: [], output_style: 'default', available_output_styles: [], account: {} } } }); }
  if (m.type !== 'user') return;
  const c = m.message.content, prompt = typeof c === 'string' ? c : c.map(b => b.text || '').join(''), pick = !!arg('--json-schema') || !!init.jsonSchema;
  fs.appendFileSync(${JSON.stringify(`${scratch}/log.jsonl`)}, JSON.stringify({ pick, prompt, model: arg('--model'), effort: arg('--effort'), system: process.argv.join(' ') + JSON.stringify(init) }) + '\\n');
  const fails = prompt.includes('BREAKS') && !pick, session_id = 's' + process.pid;
  say({ type: 'system', subtype: 'init', session_id, model: 'claude-stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
  say({ type: 'result', subtype: 'success', is_error: fails, result: fails ? 'The test fails' : 'Done', num_turns: 1, total_cost_usd: 0, session_id,
    ...(pick ? { structured_output: { simple: !prompt.includes('BIG'), model: prompt.includes('BIG') ? 'opus' : 'sonnet', effort: 'high', why: 'as the job says' } } : {}) });
}
`); chmodSync(`${scratch}/claude`, 0o755); process.env.DEVOS_CLAUDE = `${scratch}/claude`;
}
await linkRepos(FE, API);
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const until = async (f: () => boolean, ms: number) => { const end = Date.now() + ms; while (Date.now() < end && !f()) await new Promise(r => setTimeout(r, 100)); return f(); };
const { setClaudeChoice } = await import('../src/claude.ts');
const { startTask, resume } = await import('../src/agent.ts');
const { getTask, db } = await import('../src/db.ts');
const { createIdea } = await import('../src/ideas.ts');
const { chatView, askNote, setChatPrefs } = await import('../src/chat.ts');
const { quickPick, chatPick, settle } = await import('../src/auto.ts');

async function measure() {
  setClaudeChoice('auto', ''); setClaudeChoice('', '', 'chat');
  await Promise.all(['What port does src/orders.js call?', 'Is the order form finished, or is something missing?', 'Why does the orders page stay empty when the backend is running?'].map(async q => {
    const t0 = Date.now(), id = (createIdea({ project: 'shop-frontend', title: q.slice(0, 40), text: q, urgency: 'week' }) as any).id, cid = (askNote(id, true) as any).chat.id;
    await until(() => { const m = chatView(cid).messages.at(-1) as any; return m?.role === 'claude' && m.status !== 'writing'; }, 240_000);
    const m = chatView(cid).messages.at(-1) as any;
    check(`chat: ${q}`, m.status === 'done', `${((Date.now() - t0) / 1000).toFixed(1)} s, ${m.text.length} characters, ${m.engine}`); console.log(m.text.replace(/^/gm, '    │ '));
  }).concat(
  ['Change the text "Your orders" to "My orders" on the orders page.', 'Add a phone field to the order form: digits only, at most 9.'].map(async job => {
    const t0 = Date.now(), t = startTask('shop-frontend', job);
    await until(() => !['queued', 'running', 'waiting_approval'].includes(getTask(t.id)!.status), 400_000);
    const r = getTask(t.id)!, ev = db.prepare('select kind, data, at from events where task_id = ? order by id').all(t.id) as { kind: string; data: string; at: string }[];
    const s = (k: string) => { const e = ev.find(x => x.kind === k); return e ? ((Date.parse(e.at) - t0) / 1000).toFixed(1) : '?'; };
    check(`build: ${job}`, r.status === 'done', `Claude started after ${s('session')} s, done after ${s('result')} s, ${ev.filter(e => e.kind === 'tool').length} steps, ${(r.result ?? '').length} characters, ${r.run_model} ${r.run_effort}`);
    console.log((r.result ?? '').replace(/^/gm, '    │ ')); console.log(git(r.worktree!, 'diff', '--stat', r.base_commit!).trim().replace(/^/gm, '    ± '));
  })));
}

type Start = { pick: boolean; prompt: string; model: string; effort: string; system: string };
const log = (): Start[] => existsSync(`${scratch}/log.jsonl`) ? readFileSync(`${scratch}/log.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
const RULE = 'How to write to the developer', LIGHT = 'DevOS reads this as a simple request', busy = (id: string) => ['queued', 'running', 'waiting_approval'].includes(getTask(id)!.status);
/** Run a build (or a follow-up) and say what Claude Code was started with, and whether Haiku was asked first. */
async function start(go: () => { id: string }) {
  const n = log().length, t = go(); await until(() => !busy(t.id), 20_000); await new Promise(r => setTimeout(r, 50));
  const now = log().slice(n); return { id: t.id, ran: now.find(x => !x.pick)!, asked: now.some(x => x.pick) };
}

async function rules() {
  // What counts as plainly simple: started without a model reading it first. When in doubt it isn't.
  for (const t of ['Change the footer text from "Powered by Ecalls AI" to "Powered by CBI".', 'Make the login button blue.', 'please rename the label "Fee and tax" to "Total"', 'Fix the typo in the heading', 'Open Lekfel Agent on my phone.', 'restart the companion'])
    check(`simple: ${t}`, quickPick(t)?.simple === true && quickPick(t)!.model === 'haiku');
  for (const t of ['Rebuild the phoning app.', 'Change the price text on the live server', 'Make the login button blue and fix the crash after it', 'test on the phone', 'Make the whole app black', 'Change how the title is loaded from the database',
    'Fix the double charge', 'Make the dashboard faster', 'yes', 'continue', 'Change the color. Then deploy it.', 'Make the button blue?', 'Restart the payment job', 'It is still not working, the button is still grey'])
    check(`not plainly simple: ${t}`, quickPick(t) === null, JSON.stringify(quickPick(t) ?? ''));
  check('a simple job never waits on a high effort', settle({ model: 'sonnet', effort: 'xhigh', why: '', simple: true }).effort === 'medium');
  check('one that needs Opus is not simple', settle({ model: 'opus', effort: 'high', why: '', simple: true }).simple === false);
  const c = (t: string) => { const p = chatPick(t, true); return `${p.model} ${p.effort}`; };
  for (const [t, want] of [['Is the payments page live?', 'haiku low'], ['Which branch has the migration?', 'haiku low'], ['What port does it use?', 'haiku low'], ['Is the auth flow secure?', 'opus high'],
    ['What is the best design for the refresh token?', 'opus high'], ['How should we design payments?', 'opus high'], ['Review the auth code', 'opus high'], ['Why does the checkout crash?', 'sonnet medium']]) check(`chat: ${t}`, c(t) === want, c(t));

  // Builds: every one gets the reply rule; only simple ones the light checks.
  setClaudeChoice('auto', ''); setClaudeChoice('', '', 'chat');
  const plain = await start(() => startTask('shop-frontend', 'Make the title blue'));
  check('a plainly simple build starts without asking Haiku, on Haiku at low', !plain.asked && plain.ran.model === 'haiku' && plain.ran.effort === 'low', `${plain.ran.model} ${plain.ran.effort}`);
  check('…told to write short and to check lightly', plain.ran.system.includes(RULE) && plain.ran.system.includes(LIGHT));
  const read = await start(() => startTask('shop-frontend', 'A phone field, at most 9 digits'));
  check('a job Haiku reads as simple: at most medium, light checks', read.asked && read.ran.model === 'sonnet' && read.ran.effort === 'medium' && read.ran.system.includes(LIGHT), `${read.ran.model} ${read.ran.effort}`);
  const note = (db.prepare("select data from events where task_id = ? and data like '%Auto picked%'").get(read.id) as { data: string } | undefined)?.data ?? '';
  check('…and the build says so', /simple request: quick checks/.test(note));
  const big = await start(() => startTask('shop-frontend', 'BIG: rework the payments, BREAKS'));
  check('a big job: Opus, full checks, still written short', big.ran.model === 'opus' && big.ran.effort === 'high' && !big.ran.system.includes(LIGHT) && big.ran.system.includes(RULE), `${big.ran.model} ${big.ran.effort}`);
  const after = await start(() => resume(big.id, 'Make the title blue'));
  check('after a run that failed, Haiku reads even a small follow-up', after.asked && getTask(big.id)!.status === 'done', getTask(big.id)!.status);
  const small = await start(() => resume(big.id, 'Make the title blue'));
  check('after one that worked, a small follow-up starts at once', !small.asked && small.ran.model === 'haiku');
  setClaudeChoice('opus', 'xhigh');
  const own = await start(() => startTask('shop-frontend', 'Make the title blue'));
  check('a model they chose themselves stays; a simple job is still checked lightly', own.ran.model === 'opus' && own.ran.effort === 'xhigh' && own.ran.system.includes(LIGHT), `${own.ran.model} ${own.ran.effort}`);

  // Chats: the same rule, with their own style on top, in builds too.
  setChatPrefs({ scope: 'everywhere', presets: ['Technical'], text: 'use birr for money' });
  const n = log().length, id = (createIdea({ project: 'shop-frontend', title: 'Port', text: 'What port?', urgency: 'week' }) as any).id; askNote(id, false);
  await until(() => log().slice(n).some(x => x.system.includes(RULE)), 10_000);
  const chat = log().slice(n).find(x => x.system.includes(RULE));
  check('a chat gets the rule and their own style on top', !!chat && /it wins:.*technical detail.*use birr for money/.test(chat.system));
  const styled = await start(() => startTask('shop-frontend', 'Make the title blue'));
  check('a build follows their style too', /it wins:.*technical detail.*use birr for money/.test(styled.ran.system));
}
try { if (real) await measure(); else await rules(); } finally { clean(); }
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
