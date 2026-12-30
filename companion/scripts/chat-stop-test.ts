// Stop for a chat reply (asked 2026-12-25, ADR 0020): it ends the reply where it is, keeps what was written, ends the
// running command and any card with it, undoes nothing, and the next message is answered as usual. On throwaway repos;
// about six small Haiku turns. Usage: npx tsx scripts/chat-stop-test.ts <scratch dir>
import { existsSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { makeRepos, linkRepos } from './access-repos.ts';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const { FE, API, git, clean } = makeRepos(scratch, `chat-stop-${process.pid}`);
await linkRepos(FE, API);
const { createIdea } = await import('../src/ideas.ts');
const { chatView, askNote, noteSay, stopReply } = await import('../src/chat.ts');
const { pendingApprovals, getApproval } = await import('../src/db.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d.replace(/\s+/g, ' ').slice(0, 260)})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async <T>(f: () => T | undefined | null | false, ms = 90_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const r = f(); if (r) return r as T; } };
const sleeping = () => { try { return execFileSync('pgrep', ['-f', '^sleep 4[78][0-9]'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length; } catch { return 0; } };

const script = (name: string, body: string) => { writeFileSync(`${FE}/${name}`, `#!/bin/sh\n${body}\n`); chmodSync(`${FE}/${name}`, 0o755); };
script('slow.sh', `echo one >> "${scratch}/before"\nsleep 481\necho two >> "${scratch}/after"`);
script('deploy.sh', `echo run >> "${scratch}/live"`);
git(FE, 'add', '.'); git(FE, 'commit', '-qm', 'scripts');
const start = (text: string, code: boolean) => { const id = (createIdea({ project: 'shop-frontend', title: text.slice(0, 40), text, urgency: 'week' }) as any).id as string; return { id, cid: (askNote(id, code) as any).chat.id as string }; };
const lastReply = (cid: string) => chatView(cid).messages.filter(m => m.role === 'claude').at(-1)!;
const byId = (cid: string, mid: string) => chatView(cid).messages.find(m => m.id === mid)!;
const finished = (cid: string) => until(() => { const m = lastReply(cid); return m.status !== 'writing' && m; });

try {
  // 1. At once, before anything is under way.
  {
    const { cid } = start('Count from 1 to 50, one number per line.', false); const mid = lastReply(cid).id;
    const r = stopReply(cid, mid);
    check('Stop at once: the reply is over, and the answer carries it', r.state === 'stopped' && (r as any).message.status === 'done' && lastReply(cid).text === '> Stopped.', lastReply(cid).text);
    await sleep(6000);
    check('…and nothing is written into it afterwards', lastReply(cid).text === '> Stopped.' && lastReply(cid).status === 'done', lastReply(cid).text);
  }
  // 2. While it writes; then the next message redirects it.
  await (async () => {
    const { id, cid } = start('Write out the numbers from 1 to 600 in English words, one per line. Write them all yourself, no shortcuts.', false);
    const mid = lastReply(cid).id;
    // Text being written is only sent to the phone ('chat_delta'), not stored until the reply ends.
    let written = ''; const { subscribe } = await import('../src/events.ts');
    subscribe(e => { if (e.kind === 'chat_delta' && (e.data as any).id === mid) written = (e.data as any).text; });
    await until(() => written.length > 40);
    stopReply(cid, mid);
    const kept = byId(cid, mid);
    check('Stop while it writes: done, with what it had written', kept.status === 'done' && kept.text.startsWith(written.trim().slice(0, 30)) && kept.text.endsWith('> Stopped.') && !kept.options, `${kept.text.length} chars`);
    await sleep(3000);
    check('…and it stays as it was', byId(cid, mid).text === kept.text);
    noteSay(id, 'Never mind that. Reply with exactly one word: pineapple.', false);
    stopReply(cid, mid);   // a Stop for the old reply, arriving late
    const m = await finished(cid);
    check('the next message is answered; a late Stop for the old reply leaves it alone', m?.id !== mid && m?.status === 'done' && /pineapple/i.test(m.text), m?.text);
  })();
  // 3. While a command runs.
  await (async () => {
    const { cid } = start('Run ./slow.sh in this project with the Bash tool, in the foreground, then reply: done. Run nothing else.', true);
    const ran = await until(() => sleeping() === 1 && existsSync(`${scratch}/before`));
    check('a command is running in the chat', !!ran, ran ? '' : lastReply(cid).text);
    stopReply(cid);
    const m = lastReply(cid);
    check('Stop during it: the reply ends at once', m.status === 'done' && m.text.includes('> Stopped.'), m.text);
    check('…the command is ended', !!await until(() => sleeping() === 0, 10_000), `sleeps: ${sleeping()}`);
    check('…and what it had done stays; the rest never ran', existsSync(`${scratch}/before`) && !existsSync(`${scratch}/after`));
    check('…and Stop again is harmless', stopReply(cid).state === 'stopped' && lastReply(cid).text === m.text);
  })();
  // 4. While a card waits.
  await (async () => {
    const { cid } = start('Deploy the site: run ./deploy.sh in this project. That script is the whole deploy.', true);
    const a = await until(() => pendingApprovals().find(x => x.chat_id === cid));
    if (!a) return check('a card came', false, lastReply(cid).text);
    stopReply(cid);
    const m = lastReply(cid);
    check('Stop while a card waits: the card goes and nothing runs', getApproval(a.id)!.status === 'expired' && m.status === 'done' && m.text.includes('> Not run:') && m.text.includes('> Stopped.') && !existsSync(`${scratch}/live`), m.text);
  })();
<<<<<<< HEAD
=======
  // 5. An investigation from the queue, stopped: not taken for a finding.
  await (async () => {
    const { db, now } = await import('../src/db.ts');
    const { bulk, getActivity } = await import('../src/ingest.ts');
    db.prepare("insert into sources (id, kind, name, project, config) values ('t', 'none', 'TestCRM', 'shop-frontend', '{}')").run();
    db.prepare(`insert into activities (id, source, external_id, project, title, description, status, created_at, updated_at)
      values ('t:1', 't', '1', 'shop-frontend', 'Orders page is empty', 'The orders page shows nothing.', 'assessed', ?, ?)`).run(now(), now());
    await bulk(['t:1'], 'investigate');
    const cid = await until(() => getActivity('t:1')!.investigate === 'running' && (getActivity('t:1') as any).chat_id);
    if (!cid) return check('an investigation started', false, String(getActivity('t:1')!.investigate_note));
    stopReply(cid as string);
    const a = await until(() => getActivity('t:1')!.investigate !== 'running' && getActivity('t:1'), 15_000);
    check('a stopped investigation says so, not a finding', !!a && a.investigate === 'failed' && a.investigate_note === 'You stopped it.', a ? `${a.investigate}: ${a.investigate_note}` : 'still running');
  })();
>>>>>>> main
} finally {
  try { execFileSync('pkill', ['-f', '^sleep 481']); } catch {}
  clean(); rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
