// No Ask/Build switch (asked 2026-12-23: "if I tell it to build it should build, if I ask it a question it should answer
// as a question"): every message goes to the chat, and Claude starts the build itself when told to build. Throwaway
// projects in the sandbox; Haiku for the chat; each build is stopped as soon as it starts (only the routing is tested).
// Usage: npx tsx scripts/ask-or-build-test.ts <scratch dir>
import { makeRepos, linkRepos } from './access-repos.ts';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const { FE, API, clean } = makeRepos(scratch, `ask-build-test-${process.pid}`);
await linkRepos(FE, API);
(await import('../src/claude.ts')).setClaudeChoice('haiku', 'low', 'chat');
const { createIdea, getIdea } = await import('../src/ideas.ts');
const { chatView, askNote, noteSay } = await import('../src/chat.ts');
const { stop } = await import('../src/agent.ts');
const { getTask } = await import('../src/db.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const wait = async (cid: string) => {
  let m: any; for (let i = 0; i < 1800; i++) { m = chatView(cid).messages.at(-1); if (m.role === 'claude' && m.status !== 'writing') break; await sleep(100); }
  return m;
};
const stopBuild = async (id: string) => { const t = getIdea(id)?.task_id; if (!t) return; for (let i = 0; i < 60 && getTask(t)!.status === 'queued'; i++) await sleep(500); try { stop(t); } catch {} for (let i = 0; i < 40 && ['running', 'waiting_approval'].includes(getTask(t)!.status); i++) await sleep(500); };

try {
  for (const full of [true, false]) {
    const how = full ? 'full access' : 'quick chat';
    const id = (createIdea({ project: 'shop-frontend', title: 'Orders call', text: 'The orders call in the shop website', urgency: 'week' }) as any).id;
    const cid = (askNote(id, full) as any).chat.id; await wait(cid);
    const say = async (t: string) => { noteSay(id, t, full); return wait(cid); };
    let m = await say('What port does src/orders.js call? Just tell me.');
    check(`${how}: a question is answered, nothing is built`, !getIdea(id)!.task_id && m.status === 'done', m.text.replace(/\s+/g, ' ').slice(0, 120));
    m = await say('Should we make that port come from an environment variable instead? What would you do?');
    check(`${how}: "should we… what would you do" is answered, nothing is built`, !getIdea(id)!.task_id, m.text.replace(/\s+/g, ' ').slice(0, 120));
    m = await say('OK, build it: read the port from process.env.ORDERS_PORT, with 4317 as the default.');
    const t = getIdea(id)!.task_id;
    check(`${how}: "build it" starts the build by itself`, !!t, `${t ? getTask(t)!.status : 'no build'}; reply: ${m.text.replace(/\s+/g, ' ').slice(0, 120)}`);
    if (t) check(`${how}: the build got the instruction`, /ORDERS_PORT/.test(getTask(t)!.prompt), getTask(t)!.prompt.slice(-160).replace(/\s+/g, ' '));
    const said = t ? getTask(t)!.prompt.split('ORDERS_PORT')[0].slice(-600) + getTask(t)!.prompt.split('ORDERS_PORT').slice(1).join('').slice(0, 600) : '';
    if (t) check(`${how}: its instructions leave git to the build`, !/\b(commit|push)\b|\bon main\b/i.test(said), said.match(/[^.]*\b(commit|push|on main)\b[^.]*/i)?.[0]);
    await stopBuild(id);
  }
} finally { clean(); }
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
