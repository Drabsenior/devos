// A typed note sent "on hold" (2026-12-29): it waits for a pick, and one whose box is closed is filed, also when that happens
// while it is still being sorted. The sorter is a small stand-in program. No Claude calls; about 10 s.
// Usage: npx tsx scripts/hold-test.ts <scratch dir>
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]);
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
// Answers after 0.7 s; words with "typo" come back fixed, words with "question" as a question about demo, "work" as work.
writeFileSync(`${scratch}/claude`, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const say = o => process.stdout.write(JSON.stringify(o) + '\\n'), id = 's' + process.pid;
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') return say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  if (m.type !== 'user') return;
  const t = JSON.stringify(m.message.content), said = (t.match(/The thought.*?clean_text\\): \\\\*"(.*?)\\\\*"/) || [])[1] || '';
  say({ type: 'system', subtype: 'init', session_id: id, model: 'stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
  setTimeout(() => { say({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1, total_cost_usd: 0, session_id: id, structured_output: {
    decision: 'idea', project: 'demo', task_id: '', title: 'T: ' + said, confidence: 0.9, reason: 'r', duplicate_of: '', urgency: 'week', kind: 'fix', answer_now: false, new_name: '', based_on: '', clean_text: said.replace('typo', 'fixed') } }); process.exit(0); }, 700);
});
`);
chmodSync(`${scratch}/claude`, 0o755);
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_CLAUDE_PROJECTS: `${scratch}/claude-projects`, DEVOS_STT: 'off', DEVOS_QUIET: '0-24' });
const { addThought, act, editThought, releaseHeld, listInbox } = await import('../src/inbox.ts');
const { createIdea, getIdea, listIdeas } = await import('../src/ideas.ts');
const { db } = await import('../src/db.ts');
await import('../src/threads.ts'); await import('../src/chat.ts');   // their tables

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const it = (id: string) => db.prepare('select * from inbox where id = ?').get(id) as any;
const until = async (id: string, s: string) => { const end = Date.now() + 15_000; while (Date.now() < end && it(id).status !== s) await new Promise(r => setTimeout(r, 50)); return it(id).status === s; };
createIdea({ project: 'demo', text: 'first', urgency: 'month' });

const a = addThought('has a typo', 'typed', false, true), b = addThought('closed at once', 'typed', false, true), c = addThought('sent by itself'), d = addThought('before', 'typed', false, true);
await releaseHeld(b.id);                 // its box closed while it's being sorted
check('closed while being sorted: not filed yet, still sorting', it(b.id).status === 'routing');
editThought(d.id, 'corrected meanwhile', false);
check('held: sorted, then it waits for a pick', await until(a.id, 'new') && !it(a.id).idea_id && it(a.id).text === 'has a fixed', it(a.id).error ?? '');
check('closed while being sorted: filed once sorted', await until(b.id, 'filed') && getIdea(it(b.id).idea_id)?.project === 'demo', it(b.id).status);
check('not held: filed by itself, as before', await until(c.id, 'filed'));
check('corrected while being sorted: the correction stays', await until(d.id, 'new') && it(d.id).text === 'corrected meanwhile', it(d.id).text);
await new Promise(r => setTimeout(r, 300));
check('…and the held ones still wait', it(a.id).status === 'new' && it(d.id).status === 'new' && listInbox().filter(x => x.status === 'new').length === 2);
const kept = getIdea(act(a.id, { action: 'idea' }).idea_id!)!;
check('Keep as note: in its project, with its words and what kind it is', kept.project === 'demo' && kept.text === 'has a fixed' && (kept as any).kind === 'fix' && kept.transcript === 'has a typo', JSON.stringify({ p: kept.project, k: (kept as any).kind }));
await releaseHeld(d.id);
check('closed once sorted: filed', it(d.id).status === 'filed' && getIdea(it(d.id).idea_id)?.text === 'corrected meanwhile');
const e = addThought('first words', 'typed'); await new Promise(r => setTimeout(r, 300)); editThought(e.id, 'second words');
await until(e.id, 'filed'); await new Promise(r => setTimeout(r, 1200));
check('corrected and sorted again: one note, with the later words', listIdeas().filter(i => /words$/.test(i.text)).map(i => i.text).join() === 'second words');
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
