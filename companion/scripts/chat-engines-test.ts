// The chat after the 2026-12-14 feedback: formatted answers that start with the answer (no talk about itself), recent
// facts from the web, the developer's own recent activity, their answer style (everywhere, plus per project), and a
// choice of Claude or Gemini. About 4 Sonnet replies (2 with web search) and 2 Gemini replies.
// Usage: npx tsx scripts/chat-engines-test.ts <scratch dir>
import { rmSync, mkdirSync } from 'node:fs';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
const { chatView, noteSay, setChatPrefs, chatPrefs } = await import('../src/chat.ts');
const { addIdeaProject, createIdea, getIdea } = await import('../src/ideas.ts');
const { setProjectDescription } = await import('../src/inbox.ts');

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function ask(ideaId: string, text: string) {
  const t0 = Date.now(); noteSay(ideaId, text);
  const cid = getIdea(ideaId)!.chat_id!;
  for (let i = 0; i < 1200; i++) {
    const last = chatView(cid).messages.at(-1)!;
    if (last.role === 'claude' && last.status !== 'writing') return { ...last, secs: (Date.now() - t0) / 1000 } as any;
    await sleep(100);
  }
  throw new Error('no answer in 120 s');
}
const show = (m: any) => `${m.secs.toFixed(1)} s, ${m.engine ?? '?'}${m.looked ? `, looked: ${m.looked.slice(0, 120)}` : ''}${m.error ? `, error: ${m.error}` : ''}`;
const meta = /^(i'?m reading|i can'?t see|i don'?t (know|have) (exactly|access)|as an ai|probably, but i can'?t)/i;

addIdeaProject('taxi-pay-server', ''); setProjectDescription('taxi-pay-server', 'Payment backend for a taxi app: driver wallets, fees, withdrawals');
// Something they did this morning, for "recent activity"
createIdea({ project: 'taxi-pay-server', text: 'Send an SMS for critical events like withdrawals, not just push notifications', urgency: 'week' });
const note = createIdea({ project: 'general', text: 'Thinking about AI assistant apps', urgency: 'month' });

for (const engine of ['claude', 'gemini'] as const) {
  setChatPrefs({ engine });
  check(`${engine}: chosen`, chatPrefs(null).engine === engine);
  // 1. Recent facts: needs the web
  const w = await ask(note.id, 'What is the newest stable Flutter release, and roughly when did it come out? Two lines.');
  console.log(`  → ${JSON.stringify(w.text.slice(0, 200))}\n    ${show(w)}`);
  const by = String(w.engine ?? '');
  check(`${engine}: answered${engine === 'gemini' ? ' (by Gemini, or by Claude when Gemini is busy)' : ''}`, w.status === 'done' && by.startsWith(engine === 'gemini' && by.startsWith('claude') ? 'claude' : engine), by);
  if (by === engine || engine === 'claude') check(`${engine}: searched the web for it`, /web:/.test(w.looked ?? '') || (engine === 'gemini' && !chatPrefs(null).gemini_search), chatPrefs(null).gemini_search ? '' : 'Google Search refused on this key');
  check(`${engine}: starts with the answer, no talk about itself`, !meta.test(w.text.trim()));
  check(`${engine}: formatted (bold or a list)`, /\*\*[^*]+\*\*|^\s*[-*\d.]+\s/m.test(w.text));
  // 2. Their own recent activity
  const r = await ask(note.id, 'What did I note today about withdrawals? One line.');
  console.log(`  → ${JSON.stringify(r.text.slice(0, 200))}\n    ${show(r)}`);
  check(`${engine}: knows what they noted recently`, /sms/i.test(r.text));
}

// 3. Answer style: everywhere, plus the project's on top
setChatPrefs({ engine: 'claude', scope: 'everywhere', presets: ['Short', 'Plain language'] });
setChatPrefs({ scope: 'project', project: 'taxi-pay-server', presets: ['With examples'], text: 'Use Ethiopian birr for money examples' });
const p = chatPrefs('taxi-pay-server');
check('style saved everywhere and for the project', p.everywhere.presets.join() === 'Short,Plain language' && p.project?.presets.join() === 'With examples' && /birr/.test(p.project?.text ?? ''));
const tn = createIdea({ project: 'taxi-pay-server', text: 'Driver service fee switch', urgency: 'week' });
const st = await ask(tn.id, 'How should a 5% driver service fee be taken from a fare?');
console.log(`  → ${JSON.stringify(st.text.slice(0, 260))}\n    ${show(st)}`);
check('the project style is followed (an example in birr)', /birr|ETB/i.test(st.text));

const passed = checks.filter(c => c.startsWith('PASS')).length;
console.log(`${passed}/${checks.length} passed`); process.exit(passed === checks.length ? 0 : 1);
