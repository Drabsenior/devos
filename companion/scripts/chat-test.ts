// Talking to notes: every conversation belongs to a note. A note that asks something is answered by itself; "Ask Claude"
// starts answering before the note is filed and joins it once filed; any note can be talked through later; a reply
// or a summary is added to the note; a reminder can be a date and time you pick.
// About 3 short Haiku sorter calls, 4 short Sonnet replies and 1 Haiku summary.
// Usage: npx tsx scripts/chat-test.ts <scratch dir>
import { rmSync, mkdirSync } from 'node:fs';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
const { chatView, keepAsNote, noteSay } = await import('../src/chat.ts');
const { addIdeaProject, createIdea, getIdea, updateIdea } = await import('../src/ideas.ts');
const { setProjectDescription, addThought } = await import('../src/inbox.ts');
const { db } = await import('../src/db.ts');
const { subscribe } = await import('../src/events.ts');

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const firstDelta = new Map<string, number>();
subscribe(e => { if (e.kind === 'chat_delta' && !firstDelta.has((e.data as any).id)) firstDelta.set((e.data as any).id, Date.now()); });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const inbox = (id: string) => db.prepare('select * from inbox where id = ?').get(id) as any;
async function filed(id: string) {
  for (let i = 0; i < 300; i++) { const it = inbox(id); if (it.status !== 'routing') return it; await sleep(100); }
  throw new Error('not filed in 30 s');
}
async function answered(cid: string) {
  for (let i = 0; i < 600; i++) { const ms = chatView(cid).messages; const last = ms.at(-1)!; if (last.role === 'claude' && last.status !== 'writing') return last; await sleep(100); }
  throw new Error('no answer in 60 s');
}

addIdeaProject('gym-app', ''); setProjectDescription('gym-app', 'Flutter app that logs workouts and sets');
createIdea({ project: 'gym-app', text: 'Add a rest timer between sets', urgency: 'week' });

// 1. A note that asks something is answered by itself, in the note's own conversation
const q = addThought('For the gym app, should the workout log be stored in SQLite or Hive? Two sentences.');
const fq = await filed(q.id);
const nq = getIdea(fq.idea_id)!;
check('a question is filed as a note under its project', nq.project === 'gym-app', `${nq.project}: ${nq.title}`);
check('…and gets an answer by itself, in its own conversation', !!nq.chat_id);
const aq = nq.chat_id ? await answered(nq.chat_id) : null;
check('the answer is about the question', !!aq && aq.status === 'done' && /sqlite|hive/i.test(aq.text), JSON.stringify(aq?.text.slice(0, 90)));

// 2. A plain idea is not answered
const p = addThought('streak counter in the gym app would be cool someday');
const fp = await filed(p.id);
check('a plain idea is not answered (no conversation)', !getIdea(fp.idea_id)!.chat_id, getIdea(fp.idea_id)?.title);

// 3. "Ask Claude": the answer starts before the note is filed, and the conversation joins the note
let t0 = Date.now();
const a = addThought('Give me three short name ideas for a coffee shop landing page. One line.', 'typed', true);
let cid: string | null = null;
for (let i = 0; i < 50 && !cid; i++) { cid = inbox(a.id).chat_id; if (!cid) await sleep(100); }
check('"Ask Claude" starts a conversation at once', !!cid);
const aa = cid ? await answered(cid) : null;
const first = aa ? (firstDelta.get(aa.id) ?? Date.now()) - t0 : -1;
check('…the answer streams, first words within 5 s', !!aa && aa.status === 'done' && first < 5000, `${first} ms to first words: ${JSON.stringify(aa?.text.slice(0, 80))}`);
const fa = await filed(a.id);
const na = getIdea(fa.idea_id)!;
check('…and joins the note once it is filed', na.chat_id === cid && chatView(cid!).chat.idea_id === na.id, `${na.project}: ${na.title}`);

// 4. Talk any note through later; the reply knows the note
const n = createIdea({ project: 'gym-app', text: 'Add a weekly summary screen with total volume per muscle group', urgency: 'month' });
t0 = Date.now();
noteSay(n.id, 'What would I need to store for this? One short sentence.');
const ln = await answered(getIdea(n.id)!.chat_id!);
check('any note can be talked through; the reply knows the note', /volume|muscle|set|rep|weight/i.test(ln.text), JSON.stringify(ln.text.slice(0, 90)));
check('the note shows how many replies it has', getIdea(n.id)!.replies === 1);

// 5. A reply, or a summary, is added to the note
const k = await keepAsNote(getIdea(n.id)!.chat_id!, ln.id);
check('a reply can be added to its note', k.idea.id === n.id && k.idea.text.includes(ln.text.slice(0, 30)));
const s = await keepAsNote(cid!, null);
check('a summary of the conversation is added to its note', s.idea.id === na.id && s.idea.text.length > na.text.length, JSON.stringify(s.idea.text.slice(na.text.length, na.text.length + 90)));

// 6. A reminder at a date and time you pick
const when = new Date(Date.now() + 3 * 86_400_000); when.setHours(9, 15, 0, 0);
const r = updateIdea(n.id, { remind_at: when.toISOString() });
check('a reminder can be a date and time you pick', r.remind_at === when.toISOString() && r.remind_by === 'you');
let err = ''; try { updateIdea(n.id, { remind_at: new Date(Date.now() - 86_400_000).toISOString() }); } catch (e) { err = (e as Error).message; }
check('…but not in the past', /future/.test(err), err);
check('changing the urgency goes back to the usual reminders', updateIdea(n.id, { urgency: 'week' }).remind_by === null);

const cost = (db.prepare('select sum(cost_usd) c from chat_messages').get() as { c: number }).c + (db.prepare('select sum(cost_usd) c from inbox').get() as { c: number }).c;
console.log(`model calls cost ≈ $${cost.toFixed(4)} at API prices (an estimate; it counts toward your plan's usage)`);
const passed = checks.filter(c => c.startsWith('PASS')).length;
console.log(`${passed}/${checks.length} passed`); process.exit(passed === checks.length ? 0 : 1);
