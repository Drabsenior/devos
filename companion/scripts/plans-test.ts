// Note priorities (ideas.ts) and plans in notes (plans.ts). Made-up notes in a throwaway database, never the real ones.
// Without --claude: no Claude at all. With --claude: one Haiku reading of the notes and one Sonnet merge.
// Usage: npx tsx scripts/plans-test.ts <scratch dir> [--claude]
import { rmSync, mkdirSync } from 'node:fs';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
const withClaude = process.argv.includes('--claude');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
process.env.DEVOS_CLAUDE_PROJECTS = `${scratch}/claude-projects`;

const { createIdea, updateIdea, orderIdeas, listIdeas, getIdea, checkReminders } = await import('../src/ideas.ts');
const { applyFound, listPlans, dismissPlan, mergePlan, unmergePlan, scanPlans } = await import('../src/plans.ts');
const { briefContext } = await import('../src/threads.ts');
const { db } = await import('../src/db.ts');
await import('../src/inbox.ts');   // its table, as in the running companion
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const row = (id: string) => db.prepare('select * from ideas where id = ?').get(id) as any;
const P = 'plan-test-shop';
const note = (text: string, extra: any = {}) => createIdea({ project: P, text, urgency: 'month', by: { project: 'ai', urgency: 'ai' }, ...extra });

// ---- Priority lists, by hand ----
const a = note('Fix the receipt total rounding'), b = note('Reply to the courier about pickup times'), c = note('Dark mode for the shop app');
const t1 = updateIdea(a.id, { priority: 'today' }), t2 = updateIdea(b.id, { priority: 'today' });
check('marking a note for Today puts it on the list, at the bottom', t1.priority === 'today' && t2.priority === 'today' && (t2.priority_rank ?? 0) > (t1.priority_rank ?? 0));
check('…and it comes back daily (their choice, not a guess)', t1.urgency === 'today' && t1.urgency_by === 'you');
orderIdeas('today', [b.id, a.id]);
check('they can reorder a list', row(b.id).priority_rank < row(a.id).priority_rank);
const pl = updateIdea(c.id, { priority: 'planning' });
check('Planning comes back weekly', pl.priority === 'planning' && pl.urgency === 'month');
const back = updateIdea(c.id, { priority: null });
check('"Not sorted" takes it off the lists', back.priority === null && back.priority_rank === null);
let bad = ''; try { updateIdea(c.id, { priority: 'urgent' }); } catch (e) { bad = (e as Error).message; }
check('only today, next or planning', bad.includes('today, next or planning'));
const ctx = briefContext(new Date(Date.now() - 86_400_000).toISOString());
check('the morning brief gets their Today list in their order', /Today: \n1\. plan-test-shop · Reply to the courier[^\n]*\n2\. plan-test-shop · Fix the receipt/.test(ctx), ctx.split('\n').filter(l => /^(Today|Next|Planning|\d\.)/.test(l)).join(' | '));

// ---- Plans: suggestions, only by their choice ----
const v1 = note('Voice announcements for driver app updates, played when a new version is out', { kind: 'idea' });
const v2 = note('The update voice sounds robotic: try a better voice model');
const v3 = note('Make the announcements louder, they are hard to hear in the car', { kind: 'question' });
const other = note('Investor page with admin sign-in');
const gen1 = createIdea({ project: 'general', text: 'Plan the trip', urgency: 'month' }), gen2 = createIdea({ project: 'general', text: 'Book the trip', urgency: 'month' });
updateIdea(v3.id, { priority: 'next' });
const ns = db.prepare("select * from ideas where status = 'idea' and merged_into is null").all() as any[];
const n1 = applyFound(ns, { plans: [v1.id, 'nope'], groups: [
  { ids: [v1.id, v2.id, v3.id], title: 'Driver voice announcements', why: 'All about the update voice' },
  { ids: [v2.id, other.id], title: 'Reused note', why: 'x' },                      // v2 is already in a group
  { ids: [gen1.id, gen2.id], title: 'Trip', why: 'x' },                           // no project
  { ids: [a.id, 'nope'], title: 'One real note', why: 'x' }] });
check('a plan note is marked as a plan', row(v1.id).kind === 'plan');
check('one suggestion: a project\'s parts of one plan (no reused note, no "general", no lone note)', n1 === 1 && listPlans().plans[0]?.notes.length === 3, `${n1}`);
const s1 = listPlans().plans[0];
dismissPlan(s1.id);
applyFound(ns, { plans: [], groups: [{ ids: [v1.id, v2.id], title: 'Again', why: 'x' }] });
check('"keep separate" isn\'t suggested again (nor a part of it)', listPlans().plans.length === 0);

if (withClaude) {
  // A fresh set the developer hasn't seen yet, then a real reading and a real merge.
  db.prepare("delete from plan_merges").run();
  db.prepare('delete from plan_scans').run();
  const found = await scanPlans(true);
  const ps = listPlans().plans;
  console.log(`   found ${found}: ${ps.map(p => `${p.title} [${p.notes.map(n => n.title).join(' + ')}]`).join('; ')}`);
  console.log(`   kinds: ${listIdeas().map(i => `${i.title.slice(0, 30)}=${i.kind}`).join(', ')}`);
  const voice = ps.find(p => p.notes.some(n => n.id === v2.id));
  check('Claude finds the voice notes are one plan, and leaves unrelated notes apart', !!voice && voice.notes.length >= 2 && !voice.notes.some(n => [a.id, b.id, other.id].includes(n.id)));
  if (voice) {
    // They untick nothing here; the merge picks every note offered.
    const { idea } = await mergePlan(voice.id, voice.notes.map(n => n.id));
    console.log(`   merged: ${idea.title}\n${idea.text.split('\n').map((l: string) => `     ${l}`).join('\n')}`);
    check('the merged plan is one note, a plan, keeping the details', idea.kind === 'plan' && /robotic|voice model/i.test(idea.text) && /loud|hear|car/i.test(idea.text));
    check('it keeps the highest priority of its notes', idea.priority === 'next');
    check('the notes it came from are hidden, not deleted', !listIdeas().some(i => voice.notes.some(n => n.id === i.id)) && voice.notes.every(n => row(n.id)?.merged_into === idea.id));
    check('the plan shows what it was merged from', (getIdea(idea.id) as any).merged_from?.length === voice.notes.length);
    db.prepare('update ideas set remind_at = ? where merged_into = ?').run(new Date(Date.now() - 1000).toISOString(), idea.id);
    const due = await checkReminders();
    check('hidden notes send no reminders', !due.some(id => voice.notes.some(n => n.id === id)));
    unmergePlan(idea.id);
    check('"Unmerge" brings them back as they were, and the plan goes', voice.notes.every(n => listIdeas().some(i => i.id === n.id)) && !row(idea.id));
  }
}

const failed = checks.filter(c => c.startsWith('FAIL')).length;
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
