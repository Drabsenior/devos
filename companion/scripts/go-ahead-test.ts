// Buttons instead of a typed yes (asked 2026-12-23, ADR 0019): a chat told to deploy stops at the command with a card,
// and one tap runs it in the same session; Not now, a typed yes and "something else" do what they say; a question a reply
// or a build ends with comes with buttons. On throwaway repos: the "deploy" is a local deploy.sh that writes a file.
// Six chats and a build at once, about nine small Haiku turns. Usage: npx tsx scripts/go-ahead-test.ts <scratch dir>
import { existsSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { makeRepos, linkRepos } from './access-repos.ts';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const { FE, API, git, clean } = makeRepos(scratch, `go-ahead-${process.pid}`);
await linkRepos(FE, API);
const { createIdea } = await import('../src/ideas.ts');
const { chatView, askNote, noteSay } = await import('../src/chat.ts');
const { startTask } = await import('../src/agent.ts');
const { answer, approvalView } = await import('../src/asks.ts');
const { db, getTask, getApproval, pendingApprovals, markInterrupted } = await import('../src/db.ts');
const { deployPick } = await import('../src/auto.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d.replace(/\s+/g, ' ').slice(0, 260)})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async <T>(f: () => T | undefined | null | false, ms = 90_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const r = f(); if (r) return r as T; } };

// One deploy script per chat, so they don't see each other's.
for (const n of ['tap', 'no', 'typed', 'else']) { writeFileSync(`${FE}/deploy-${n}.sh`, `#!/bin/sh\necho run >> "${scratch}/live-${n}"\necho "deployed ${n}"\n`); chmodSync(`${FE}/deploy-${n}.sh`, 0o755); }
git(FE, 'add', '.'); git(FE, 'commit', '-qm', 'deploy scripts');
const runs = (n: string) => existsSync(`${scratch}/live-${n}`) ? 1 : 0;
const start = (project: string, text: string) => { const id = (createIdea({ project, title: text.slice(0, 40), text, urgency: 'week' }) as any).id as string; return { id, cid: (askNote(id, true) as any).chat.id as string }; };
const lastReply = (cid: string) => chatView(cid).messages.filter(m => m.role === 'claude').at(-1)!;
const finished = (cid: string) => until(() => { const m = lastReply(cid); return m.status !== 'writing' && m; });
const card = (cid: string) => until(() => pendingApprovals().find(a => a.chat_id === cid));
const deploy = (n: string) => start('shop-frontend', `Deploy the site: run ./deploy-${n}.sh in this project. That script is the whole deploy.`);

check('Auto: telling it to deploy uses the Mac\'s model; asking about it doesn\'t', ['Deploy it', 'Yes deploy the changes u made', 'push it to main'].every(t => deployPick(t))
  && ["Why can't you deploy it?", 'is it deployed', "don't deploy yet, just fix it", 'push back on this idea', 'Can you deploy from the phone?'].every(t => !deployPick(t)));

try {
  await Promise.all([
    (async () => {
      const { cid } = deploy('tap'); const a = await card(cid);
      check('told to deploy, the chat stops at the command with a Deploy card', !!a && a.action === 'Deploy' && a.input.includes('deploy-tap.sh') && !runs('tap'), a ? a.title : lastReply(cid).text);
      if (!a) return;
      const v = approvalView(a);
      check('…the card knows its project and its note', v.project === 'shop-frontend' && !!v.idea_id && v.task_id === '');
      check('…and has a headline in words', !!JSON.parse(a.input).description, JSON.parse(a.input).description);
      answer(a.id, 'allow'); const m = await finished(cid);
      check('one tap: it ran, in the same reply, without a typed yes', runs('tap') === 1 && m?.status === 'done' && chatView(cid).messages.length === 2 && m.text.includes('> ✓ Deploy:'), m?.text);
      check('…and it asked once', (db.prepare('select count(*) n from approvals where chat_id = ?').get(cid) as any).n === 1);
    })(),
    (async () => {
      const { cid } = deploy('no'); const a = await card(cid); if (!a) return check('Not now: a card came', false, lastReply(cid).text);
      answer(a.id, 'deny'); const m = await finished(cid);
      check('Not now: nothing ran, and it doesn\'t ask again', !runs('no') && m?.status === 'done' && !pendingApprovals().some(x => x.chat_id === cid), m?.text);
    })(),
    (async () => {
      const { id, cid } = deploy('typed'); const a = await card(cid); if (!a) return check('typed yes: a card came', false, lastReply(cid).text);
      noteSay(id, 'Yes deploy it', true); const m = await finished(cid);
      check('"Yes deploy it" typed while the card waits is the tap', runs('typed') === 1 && getApproval(a.id)!.status === 'allowed' && m?.status === 'done', m?.text);
    })(),
    (async () => {
      const { id, cid } = deploy('else'); const a = await card(cid); if (!a) return check('something else: a card came', false, lastReply(cid).text);
      const first = lastReply(cid).id;
      noteSay(id, "Wait. What does that script do? Only tell me, don't run anything.", true);
      const was = chatView(cid).messages.find(m => m.id === first)!;
      check('something else said: the card goes and nothing runs', getApproval(a.id)!.status === 'expired' && was.status === 'done' && was.text.includes('> Not run:') && !runs('else'), was.text);
      const m = await finished(cid); await sleep(500);
      check('…and Claude answers that instead', m?.id !== first && m?.status === 'done' && m.text.length > 20 && !runs('else') && chatView(cid).messages.find(x => x.id === first)!.text === was.text, m?.text);
      try { answer(a.id, 'allow'); check('…the old card can\'t be tapped any more', false); } catch { check('…the old card can\'t be tapped any more', !runs('else')); }
    })(),
    (async () => {
      const { cid } = start('shop-frontend', 'src/orders.js calls the wrong port. Before changing anything, ask me which to do: change it here to 4317, or change the backend to 4300.');
      const m = await finished(cid); const o = JSON.parse(m?.options ?? '[]') as { label: string; send: string }[];
      check('a reply that ends with a choice has buttons', o.length >= 2 && o.every(x => x.label && x.send), `${m?.options} — ${m?.text}`);
      check('…and the question is still in the reply', (m?.text ?? '').length > 30, m?.text);
    })(),
    (async () => {
      const t = startTask('shop-api', 'Create src/version.txt containing 1. Then finish by asking me whether to also show the version in the server\'s response: yes or no. Do not do that part yet.');
      await until(() => !['running', 'queued'].includes(getTask(t.id)!.status), 120_000);
      const e = db.prepare("select data from events where task_id = ? and kind = 'options'").get(t.id) as { data: string } | undefined, q = pendingApprovals().find(a => a.task_id === t.id);
      check('a build that ends with a question gives buttons, one way or the other', !!e || q?.tool === 'AskUserQuestion', e?.data ?? q?.title ?? getTask(t.id)!.result ?? '');
      if (q) answer(q.id, 'deny');
    })(),
  ]);

  // After a restart nobody waits any more: the reply says so, instead of writing for ever.
  db.prepare("insert into chats (id, title, created_at, updated_at) values ('dead', 'x', 'x', 'x')").run();
  db.prepare("insert into chat_messages (id, chat_id, role, text, status, at) values ('deadm', 'dead', 'claude', '', 'writing', 'x')").run();
  db.prepare("insert into approvals (id, task_id, chat_id, tool, input, title, status, created_at, action) values ('deada', '', 'dead', 'Bash', '{}', 'x', 'pending', 'x', 'Deploy')").run();
  markInterrupted(); const d = lastReply('dead');
  check('a restart while a card waits: said plainly, nothing left waiting', d.status === 'error' && /nothing ran/.test(d.error ?? '') && !pendingApprovals().length, d.error ?? '');
} finally { clean(); rmSync(scratch, { recursive: true, force: true }); }
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
