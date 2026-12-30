// "Auto" model and effort (asked 2026-12-23): chat messages by rules (no model), builds picked by Haiku from the job,
// a follow-up after a failed run goes up, a build that resumes by itself keeps its model, and what ran is shown.
// Haiku picks (about $0.0005 each), one small Haiku-sized build and one chat message in a throwaway project.
// Usage: npx tsx scripts/auto-test.ts <scratch dir>   (ONLY=rules: no model calls)
import { makeRepos, linkRepos } from './access-repos.ts';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const { FE, API, clean } = makeRepos(scratch, `auto-test-${process.pid}`);
await linkRepos(FE, API);
const { chatPick, buildPick } = await import('../src/auto.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const rank = (m: string) => ['haiku', 'sonnet', 'opus'].indexOf(m.replace(/^claude-/, '').split('-')[0]);

try {
  // 1. Chats: instantly, by what is asked.
  const c = (t: string, full = true) => { const p = chatPick(t, full); return `${p.model} ${p.effort}`; };
  check('chat: a quick lookup is Haiku', c('What port does src/orders.js call?').startsWith('haiku'), c('What port does src/orders.js call?'));
  check('chat: "why does it crash" is Sonnet', c('Why does the checkout crash when the cart is empty?').startsWith('sonnet'), c('Why does the checkout crash when the cart is empty?'));
  check('chat: design or security with full access is Opus', c('How should we design the auth refresh-token flow across backend and apps?').startsWith('opus'));
  check('chat: the same without the code is Sonnet', c('How should we design the auth refresh-token flow across backend and apps?', false).startsWith('sonnet'));
  check('chat: "thanks, sounds good" is Haiku', c('ok thanks, sounds good').startsWith('haiku'));

  if (process.env.ONLY !== 'rules') {
    // 2. Builds: Haiku reads the job.
    const jobs: [string, string, (m: string) => boolean, boolean?][] = [   // the last: is it a simple request (light checks, ADR 0026)
      ['Change the footer text from "Powered by Ecalls AI" to "Powered by CBI".', 'Haiku for a text change', m => rank(m) === 0, true],
      ['Add a "Show more" button to the activities list on the dashboard: show 3 items, the rest when tapped.', 'Haiku or Sonnet for a small UI feature', m => rank(m) <= 1],
      ['Payments sometimes get charged twice when the driver app retries after a timeout. Find out why and fix it in the backend and the driver app.', 'Opus for a payment bug to investigate', m => rank(m) === 2, false],
      ['Limit the phone field on the sign-up form to 9 digits, and move to the next field when it is full.', 'a small form change is simple', m => rank(m) <= 1, true],
      ['Keep drivers signed in for 30 days instead of asking them again every day.', 'sign-in is never simple', () => true, false],
    ];
    await Promise.all(jobs.map(async ([job, name, ok, simple]) => { const p = await buildPick({ prompt: job, project: 'taxi-pay-server' });
      check(`build: ${name}`, ok(p.model) && (simple === undefined || !!p.simple === simple), `${p.model} ${p.effort}${p.simple ? ', simple' : ''}: ${p.why}`); }));
    const how = await buildPick({ prompt: 'still not clear how i start this batch jobs', project: 'devos-app', previous: { model: 'sonnet', effort: 'medium', status: 'finished' } });
    check('build: asking how to use what was built is not a failed run', rank(how.model) <= 1 && ['low', 'medium'].includes(how.effort), `${how.model} ${how.effort}: ${how.why}`);
    const easy = await buildPick({ prompt: 'Make the login button blue.', project: 'shop-frontend' });
    const again = await buildPick({ prompt: "It's still not working, the button is still grey on the login page. Fix it.", project: 'shop-frontend', previous: { model: easy.model, effort: easy.effort, status: 'finished' } });
    check('build: a follow-up saying it is still broken goes up a step', rank(again.model) * 10 + ['low', 'medium', 'high', 'xhigh'].indexOf(again.effort) > rank(easy.model) * 10 + ['low', 'medium', 'high', 'xhigh'].indexOf(easy.effort),
      `${easy.model} ${easy.effort} → ${again.model} ${again.effort}`);

    // 3. For real: a build and a chat message with Auto on.
    const { setClaudeChoice, claudeInfo } = await import('../src/claude.ts');
    setClaudeChoice('auto', 'high'); setClaudeChoice('', '', 'chat');
    check('Auto is a choice, and it picks the effort too', claudeInfo().model === 'auto' && claudeInfo().effort === null && claudeInfo().chat.model === 'auto' && (claudeInfo().models as string[]).includes('auto'));
    const { startTask } = await import('../src/agent.ts');
    const { getTask, db } = await import('../src/db.ts');
    const until = async (f: () => boolean, ms: number) => { const end = Date.now() + ms; while (Date.now() < end && !f()) await new Promise(r => setTimeout(r, 300)); return f(); };
    const t = startTask('shop-frontend', 'Change the text "localhost:4300" in src/orders.js to "localhost:4317". Nothing else.');
    await until(() => !['queued', 'running', 'waiting_approval'].includes(getTask(t.id)!.status), 240_000);
    const note = (db.prepare("select data from events where task_id = ? and kind = 'note' and data like '%Auto picked%'").get(t.id) as { data: string } | undefined)?.data;
    check('the build says what Auto picked and why', !!note, note ? JSON.parse(note).text : 'no note');
    check('…and ran on that model', !!getTask(t.id)!.run_model && !!note && JSON.parse(note).text.toLowerCase().includes(getTask(t.id)!.run_model!.split('-')[1]),
      `${getTask(t.id)!.run_model} ${getTask(t.id)!.run_effort}, ${getTask(t.id)!.status}`);
    const { createIdea } = await import('../src/ideas.ts');
    const { chatView, askNote } = await import('../src/chat.ts');
    const id = (createIdea({ project: 'shop-frontend', title: 'Port', text: 'What port does src/orders.js call?', urgency: 'week' }) as any).id;
    const cid = (askNote(id, true) as any).chat.id;
    await until(() => { const m = chatView(cid).messages.at(-1) as any; return m?.role === 'claude' && m.status !== 'writing'; }, 180_000);
    const m = chatView(cid).messages.at(-1) as any;
    check('a chat answer says which model and effort answered, and why', /Haiku/.test(m.engine ?? '') && /auto: a quick question/.test(m.engine ?? ''), m.engine);
  }
} finally { clean(); }
console.log(`\n${checks.filter(x => x.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(x => x.startsWith('PASS')) ? 0 : 1);
