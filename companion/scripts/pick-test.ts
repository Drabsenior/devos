// A model and effort picked for one chat or build (asked 2026-12-26, ADR 0042), and Auto's choice kept for the button. No
// Claude calls: a stand-in for Claude Code that writes down the model and effort it was started with, and answers as
// Auto's picker when asked to pick. On its own data and projects folder, through the real API.
// Usage: npx tsx scripts/pick-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = `${resolve(process.argv[2])}/pick-test`, repo = `${scratch}/projects/demo`;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(repo, { recursive: true });
writeFileSync(`${scratch}/settings.json`, JSON.stringify({ model: 'opus', effortLevel: 'xhigh' }));
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE: `${scratch}/claude`, DEVOS_CLAUDE_SETTINGS: `${scratch}/settings.json`, DEVOS_QUIET: '0-24' });
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' });
writeFileSync(`${repo}/README.md`, 'demo\n'); git('init', '-q', '-b', 'main'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'init');
execFileSync('git', ['clone', '-q', repo, `${scratch}/projects/other`], { stdio: 'pipe' });
writeFileSync(`${scratch}/claude`, `#!${process.execPath}
const fs = require('fs');
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const arg = n => { const i = process.argv.findIndex(a => a === n || a.startsWith(n + '=')); return i < 0 ? null : process.argv[i] === n ? process.argv[i + 1] : process.argv[i].slice(n.length + 1); };
const say = o => process.stdout.write(JSON.stringify(o) + '\\n');
const session = arg('--resume') || 's' + process.pid + Date.now(), model = arg('--model'), id = { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5' }[model] || model;
function turn(prompt) {
  const picking = !!arg('--json-schema') || prompt.includes('The job:');
  if (!picking) fs.appendFileSync(${JSON.stringify(scratch)} + '/ran.jsonl', JSON.stringify({ prompt, model, effort: arg('--effort') }) + '\\n');
  say({ type: 'system', subtype: 'init', session_id: session, model: id, permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
  const text = picking ? 'picked' : 'Done.';
  say({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text }] } });
  say({ type: 'result', subtype: 'success', is_error: false, result: text, num_turns: 1, total_cost_usd: 0, session_id: session,
    ...(picking ? { structured_output: { model: 'sonnet', effort: 'medium', why: 'a small feature' } } : {}) });
}
let buf = ''; process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) on(JSON.parse(line)); } });
process.stdin.on('end', () => process.exit(0));
function on(m) {
  if (m.type === 'control_request') say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: m.request.subtype === 'initialize' ? { commands: [], models: [], agents: [], output_style: 'default', available_output_styles: [], account: {} } : {} } });
  if (m.type === 'user') { const c = m.message.content; turn(typeof c === 'string' ? c : c.map(b => b.text || '').join('\\n')); }
}
`);
chmodSync(`${scratch}/claude`, 0o755);

const { claudeChoice, claudeInfo, ownPick } = await import('../src/claude.ts');
const { getTask, updateTask } = await import('../src/db.ts');
const { subscribe } = await import('../src/events.ts');
const { chatView } = await import('../src/chat.ts');
const ideas = await import('../src/ideas.ts');
const { makeServer } = await import('../src/server.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d: unknown = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d !== '' && !ok ? ` (${typeof d === 'string' ? d : JSON.stringify(d)})` : ''}`); console.log(checks.at(-1)); };
const until = async (f: () => boolean, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end && !f()) await new Promise(r => setTimeout(r, 100)); return f(); };
const TOKEN = 'a'.repeat(32), server = makeServer(TOKEN); await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const api = async (path: string, body?: object) => { const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${TOKEN}` }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json() as any) }; };
const pick = (scope: string, model = '', effort = '') => api('/api/claude', { scope, model, effort });
const ran = () => existsSync(`${scratch}/ran.jsonl`) ? readFileSync(`${scratch}/ran.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
const last = (words: string) => { const r = ran().filter(x => x.prompt.includes(words)).at(-1); return r ? `${r.model} ${r.effort}` : 'did not run'; };
const over = (id: string) => until(() => !['queued', 'running', 'waiting_approval'].includes(getTask(id)!.status));
const answered = (cid: string) => until(() => { const m = chatView(cid).messages.at(-1)!; return m.role === 'claude' && m.status !== 'writing'; });
const flashes: any[] = []; subscribe(e => { if (e.kind === 'claude' || e.kind === 'chat_delta' || e.kind === 'task') flashes.push(e); });

// 1. A build's own pick, over the default, and only for it.
const a = (await api('/api/tasks', { project: 'demo', prompt: 'BUILD-A', pick: { model: 'haiku', effort: 'low' } })).task;
const b = (await api('/api/tasks', { project: 'demo', prompt: 'BUILD-B' })).task;
await over(a.id); await over(b.id);
check('a build started with a pick runs on it', last('BUILD-A') === 'haiku low', last('BUILD-A'));
check('…and another build runs on the default', last('BUILD-B') === 'opus xhigh', last('BUILD-B'));
check('a build nobody picked for and Auto did not either has no Auto reason', getTask(b.id)!.run_why == null);
await api(`/api/tasks/${a.id}/resume`, { message: 'AGAIN-A' }); await over(a.id);
check('its follow-up keeps the pick', last('AGAIN-A') === 'haiku low', last('AGAIN-A'));
const r = await pick(`build:${a.id}`, 'sonnet', 'max');
check('the phone gets every pick back, and other open apps are told', r.picks[`build:${a.id}`]?.model === 'sonnet' && flashes.some(e => e.kind === 'claude' && e.data.picks[`build:${a.id}`]?.effort === 'max'));
await api(`/api/tasks/${a.id}/resume`, { message: 'THIRD-A' }); await over(a.id);
check('changed between two messages, the next one runs on it', last('THIRD-A') === 'sonnet max', last('THIRD-A'));
await pick(`build:${a.id}`);
check('nothing picked goes back to the default', !ownPick(`build:${a.id}`) && claudeChoice('agent', `build:${a.id}`).model === 'opus');
await pick(`build:${a.id}`, 'haiku');
check('a model without an effort gets that model\'s effort on the Mac', JSON.stringify(claudeChoice('agent', `build:${a.id}`)) === JSON.stringify({ model: 'haiku', effort: 'xhigh', model_from: 'phone', effort_from: 'mac' }), claudeChoice('agent', `build:${a.id}`));
await pick(`build:${a.id}`, '', 'low');
check('an effort without a model keeps the default model', claudeChoice('agent', `build:${a.id}`).model === 'opus' && claudeChoice('agent', `build:${a.id}`).effort === 'low');

// 2. Refused, with nothing started or changed.
const count = ran().length;
const bad = await Promise.all([api('/api/tasks', { project: 'demo', prompt: 'BAD', pick: { model: 'gpt' } }), pick(`build:${a.id}`, 'opus', 'huge'), pick('everything', 'opus'), api('/api/chats', { text: 'BAD', pick: { effort: 'huge' } })]);
check('an unknown model, effort or target is refused', bad.every(x => x.status === 400), bad.map(x => x.status));
check('…and nothing started or changed', ran().length === count && ownPick(`build:${a.id}`)?.effort === 'low' && (await api('/api/tasks')).tasks.every((t: any) => t.prompt !== 'BAD'));

// 3. A note: its chat and its build are picked apart, and the build takes over what was picked before it existed.
const n = (ideas.createIdea({ project: 'demo', title: 'Note', text: 'NOTE-WORDS', urgency: 'week' } as any) as any).id;
await pick(`chat:note:${n}`, 'sonnet', 'low'); await pick(`build:note:${n}`, 'opus', 'max');
const c = (await api(`/api/ideas/${n}/say`, { text: 'CHAT-1' })).chat.id; await answered(c);
check('the note\'s chat runs on the chat\'s pick', last('CHAT-1') === 'sonnet low', last('CHAT-1'));
const nb = (await api(`/api/ideas/${n}/task`, {})).task.id; await over(nb);
check('…its build on the build\'s', last('NOTE-WORDS') === 'opus max', last('NOTE-WORDS'));
check('…which is the build\'s own now', !ownPick(`build:note:${n}`) && ownPick(`build:${nb}`)?.effort === 'max');
ideas.deleteIdea(n);
check('deleting the note forgets its picks', !ownPick(`chat:note:${n}`));

// 4. A new chat, picked before its first message.
const nc = (await api('/api/chats', { text: 'NEW-CHAT', project: 'demo', pick: { model: 'haiku', effort: 'medium' } })).chat.id; await answered(nc);
check('a new chat runs on the pick sent with its first message', last('NEW-CHAT') === 'haiku medium', last('NEW-CHAT'));
await api(`/api/chats/${nc}/say`, { text: 'NEXT-WORDS' }); await answered(nc);
check('…and goes on with it', last('NEXT-WORDS') === 'haiku medium', last('NEXT-WORDS'));

// 5. Auto: what it picked is kept with the build and shown while a chat answers; a pick wins over it.
await api('/api/claude', { model: 'auto', effort: '' });
flashes.length = 0;
const auto = (await api('/api/tasks', { project: 'demo', prompt: 'AUTO-BUILD' })).task.id; await over(auto);
const t = getTask(auto)!;
check('Auto\'s build ran on what it picked, kept with why', last('AUTO-BUILD') === 'sonnet medium' && t.run_model === 'claude-sonnet-5-6' && t.run_effort === 'medium' && t.run_why === 'a small feature', { ran: last('AUTO-BUILD'), t });
const first = flashes.find(e => e.kind === 'task' && e.data.run_why)?.data;
check('…and the phone knows before Claude starts', first?.run_model === 'sonnet' && first?.status === 'running', first?.run_model);
await pick(`build:${auto}`, 'haiku', 'high'); await api(`/api/tasks/${auto}/resume`, { message: 'MINE-NOW' }); await over(auto);
check('a pick on that build wins over Auto, and it no longer says Auto', last('MINE-NOW') === 'haiku high' && getTask(auto)!.run_why === null, last('MINE-NOW'));
await pick(`build:${auto}`, '', 'max'); await api(`/api/tasks/${auto}/resume`, { message: 'EFFORT-ONLY' }); await over(auto);
check('only an effort picked: Auto still picks the model', last('EFFORT-ONLY') === 'sonnet max' && getTask(auto)!.run_effort === 'max' && !!getTask(auto)!.run_why, last('EFFORT-ONLY'));
flashes.length = 0;
const ac = (await api('/api/chats', { text: 'ok thanks', project: 'demo' })).chat.id; await answered(ac);
const engine = (chatView(ac).messages.at(-1) as any).engine;
check('a chat answer says what Auto picked and why', engine === 'Haiku 5.5 · low (auto: a quick question)', engine);
check('…already while it is written', flashes.some(e => e.kind === 'chat_delta' && /^Haiku.*\(auto: /.test(e.data.engine ?? '')));
await pick(`chat:${ac}`, 'opus', 'high'); await api(`/api/chats/${ac}/say`, { text: 'ok OPUS-CHAT' }); await answered(ac);
check('a pick on that chat wins over Auto', last('OPUS-CHAT') === 'opus high' && !/auto:/.test((chatView(ac).messages.at(-1) as any).engine), last('OPUS-CHAT'));
check('the default is still Auto for the rest', claudeInfo().model === 'auto' && claudeChoice('agent', 'build:ffffffff').model === 'auto');

// 6. A build moved to the right project keeps what was picked for it.
const wrong = (await api('/api/tasks', { project: 'demo', prompt: 'WRONG-PLACE', pick: { model: 'haiku', effort: 'max' } })).task.id; await over(wrong);
updateTask(wrong, { status: 'failed' });   // a finished build can't be moved; a failed one can
const answer = await api(`/api/tasks/${wrong}/move`, { project: 'other' }), moved = answer.task?.id;
if (moved) await over(moved);
check('a moved build keeps its pick', !!moved && ownPick(`build:${moved}`)?.model === 'haiku' && last('WRONG-PLACE') === 'haiku max', answer);

server.close();
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
