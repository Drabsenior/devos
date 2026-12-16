// The ingestor with a stand-in source (no CRM, no Claude): pulling, changes, closing, priority, and marking done.
// Usage: npx tsx scripts/ingest-test.ts <scratch dir>
import { rmSync } from 'node:fs';
const root = process.argv[2]; if (!root) throw new Error('scratch dir required');
rmSync(root, { recursive: true, force: true }); process.env.DEVOS_DATA = `${root}/data/`;
const ing = await import('../src/ingest.ts');
const results: string[] = [];
const check = (name: string, ok: boolean, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);

const day = 86_400_000, iso = (ms: number) => new Date(Date.now() + ms).toISOString();
let items: any[] = [
  { externalId: 'a1', title: 'Overdue fix', description: 'x', type: 'Support', contact: 'Client', by: 'M', deadline: iso(-2 * day), open: true, notes: '', why: 'assigned' },
  { externalId: 'a2', title: 'Next week', description: 'y', type: 'Dev', contact: null, by: 'M', deadline: iso(6 * day), open: true, notes: '', why: 'assigned' },
  { externalId: 'a3', title: 'No deadline', description: 'z', type: 'Dev', contact: null, by: 'J', deadline: null, open: true, notes: '', why: 'mentioned' },
];
const doneThere: string[] = [];
ing.registerAdapter('fake', () => ({ pull: async () => items, markDone: async (id: string) => { doneThere.push(id); } }));
ing.upsertSource({ id: 'fake', kind: 'fake', name: 'Fake CRM', project: 'nowhere', config: {} });

let r = await ing.pull('fake');
check('first pull adds everything', r.added === 3 && r.changed === 0, JSON.stringify(r));
check('a second pull adds nothing', (await ing.pull('fake')).added === 0);
const get = (x: string) => ing.getActivity(`fake:${x}`)!;
check('overdue: priority 1', get('a1').priority === 1, get('a1').priority_why ?? '');
check('due in 6 days: priority 3', get('a2').priority === 3);
check('no deadline: no priority until assessed', get('a3').priority === null);
await new Promise(res => setTimeout(res, 300));   // the queue ran: a project with no code can't be assessed
check('a project without code: assessed with a reason, not stuck', get('a1').status === 'assessed' && /no code folder/.test(get('a1').assess_error ?? ''), get('a1').assess_error ?? '');

items[1] = { ...items[1], description: 'y, now with more detail' };
r = await ing.pull('fake');
check('a change there updates it here', r.changed === 1 && get('a2').description.includes('more detail'));
check('…and its assessment is redone', get('a2').assessment === null && ['new', 'assessing', 'assessed'].includes(get('a2').status));

items = items.filter(i => i.externalId !== 'a3');
r = await ing.pull('fake');
check('closed there: done here', r.closed === 1 && get('a3').status === 'done' && get('a3').crm_open === 0);

ing.markDone('fake:a2');
check('marked done in DevOS only', get('a2').status === 'done' && get('a2').crm_open === 1 && doneThere.length === 0);
await ing.markDoneThere('fake:a1');
check('marked done in the CRM too', doneThere.includes('a1') && get('a1').crm_open === 0 && get('a1').status === 'done');
check('the list puts open ones first', ing.listActivities('nowhere')[0].status !== 'done' || ing.listActivities('nowhere').every(a => a.status === 'done'));
check('deadline priority: today and soon', ing.deadlinePriority(iso(2 * 3_600_000))!.p === 1 && ing.deadlinePriority(iso(2 * day))!.p === 2 && ing.deadlinePriority(iso(30 * day))!.p === 4);

console.log(results.join('\n'));
const failed = results.filter(x => x.startsWith('FAIL')).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
