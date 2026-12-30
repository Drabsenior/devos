// A note filed under a project without code (2026-12-24: a memo about the DevOS desktop app's icon went to
// "devos-spikes", and "fix it" typed under it did nothing): Claude moves it to the project it is about, then builds.
// Throwaway projects in the sandbox; Haiku; the build is stopped as soon as it starts.
// Usage: npx tsx scripts/move-build-test.ts <scratch dir>
import { makeRepos, linkRepos } from './access-repos.ts';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const { FE, API, clean } = makeRepos(scratch, `move-build-test-${process.pid}`);
await linkRepos(FE, API);
(await import('../src/claude.ts')).setClaudeChoice('haiku', 'low', 'chat');
const { createIdea, getIdea, addIdeaProject } = await import('../src/ideas.ts');
const { chatView, noteSay } = await import('../src/chat.ts');
const { stop } = await import('../src/agent.ts');
const { getTask } = await import('../src/db.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const reply = async (id: string) => {
  let m: any; for (let i = 0; i < 1800; i++) { const c = getIdea(id)?.chat_id; m = c ? chatView(c).messages.at(-1) : null; if (m?.role === 'claude' && m.status !== 'writing') break; await sleep(100); }
  return m;
};
try {
  addIdeaProject('shop-ideas', 'Loose ideas about the shop');   // notes only: no folder
  const id = (createIdea({ project: 'shop-ideas', title: 'Orders port', text: "The shop website's orders call goes to the wrong port: it should use 4317, from ORDERS_PORT.", urgency: 'week' }) as any).id;
  check('the note starts under a project without code', getIdea(id)!.has_code === false);
  noteSay(id, 'What is wrong here?', false);
  let m = await reply(id);
  check('a question is answered, the note stays put', getIdea(id)!.project === 'shop-ideas' && !getIdea(id)!.task_id, m?.text?.replace(/\s+/g, ' ').slice(0, 110));
  noteSay(id, 'Fix it.', false);
  m = await reply(id);
  const n = getIdea(id)!;
  check('"fix it": the note is moved to the project with the code', n.project === 'shop-frontend', `${n.project}; ${m?.text?.replace(/\s+/g, ' ').slice(0, 140)}`);
  check('…and the build started there', !!n.task_id && getTask(n.task_id)!.project === 'shop-frontend', n.task_id ? getTask(n.task_id)!.status : 'no build');
  if (n.task_id) { for (let i = 0; i < 60 && getTask(n.task_id)!.status === 'queued'; i++) await sleep(500); try { stop(n.task_id); } catch {} for (let i = 0; i < 40 && ['running', 'waiting_approval'].includes(getTask(n.task_id)!.status); i++) await sleep(500); }
} finally { clean(); }
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
