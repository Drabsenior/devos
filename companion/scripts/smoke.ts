// Smoke test for milestone 1 without the phone: start a task, approve its permission request through the API,
// wait for the result, then check catch-up from an event id. Uses one short Haiku task (subscription usage).
// Usage: DEVOS_URL=http://127.0.0.1:8791 DEVOS_TOKEN=... npx tsx scripts/smoke.ts [project]
import WebSocket from 'ws';

const URL_ = process.env.DEVOS_URL!, TOKEN = process.env.DEVOS_TOKEN!, PROJECT = process.argv[2] ?? 'project-a';
const api = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(URL_ + path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } });
  return { status: r.status, json: await r.json() as any };
};
const t0 = Date.now(); const say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);

say(`no token -> ${(await fetch(URL_ + '/api/health')).status}`);
say(`projects: ${JSON.stringify((await api('/api/projects')).json.projects)}`);
const start = (await api('/api/health')).json.last_event_id;
const ws = new WebSocket(`${URL_.replace('http', 'ws')}/ws?t=${TOKEN}&since=${start}`);
let taskId = '', seen = 0, done: (v: unknown) => void; const finished = new Promise(r => (done = r));
ws.on('message', async raw => {
  const m = JSON.parse(String(raw));
  if (m.type !== 'event') return;
  const e = m.event; seen = e.id;
  if (taskId && e.task_id !== taskId) return;
  const d = e.data;
  say(`event ${e.id} ${e.kind} ${e.kind === 'task' ? d.status : e.kind === 'approval' ? `${d.status} "${d.title}"` : JSON.stringify(d).slice(0, 120)}`);
  if (e.kind === 'approval' && d.status === 'pending') {
    const r = await api(`/api/approvals/${d.id}`, { method: 'POST', body: JSON.stringify({ decision: 'allow' }) });
    say(`  -> allow: ${r.status} ${r.json.approval?.status ?? r.json.error}`);
  }
  if (e.kind === 'task' && ['done', 'failed'].includes(d.status)) done(d);
});
await new Promise(r => ws.on('open', r));
const created = await api('/api/tasks', { method: 'POST', body: JSON.stringify({ project: PROJECT,
  prompt: 'Create a file NOTES.md containing the single line: hello from DevOS. Do nothing else, then reply "done".' }) });
taskId = created.json.task?.id; say(`created task ${taskId} (${created.status}) in ${created.json.task?.worktree}`);
const final: any = await finished; ws.close();
say(`final: ${final.status} | result ${JSON.stringify(final.result)} | cost estimate $${final.cost_usd}`);
// Catch-up: a "phone" that saw events only up to `start + 2` gets exactly the rest.
const ws2 = new WebSocket(`${URL_.replace('http', 'ws')}/ws?t=${TOKEN}&since=${start + 2}`); const ids: number[] = [];
await new Promise<void>(r => ws2.on('message', raw => { const m = JSON.parse(String(raw)); if (m.type === 'event') ids.push(m.event.id); if (m.type === 'caught_up') { ws2.close(); r(); } }));
say(`catch-up from ${start + 2}: got ids ${ids[0]}..${ids[ids.length - 1]} (${ids.length} events), last seen live ${seen}`);
