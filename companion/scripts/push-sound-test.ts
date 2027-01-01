// How notifications sound (a voice, with nothing before it, asked 2027-01-01): each kind goes to its own
// channel, a phone whose app is older keeps the channels it has, and the app has every channel and clip named here. And a
// "needs you" alert you missed rings twice more (asked 2026-12-31).
// Google is a stand-in: nothing is sent. No Claude calls.
// Usage: npx tsx scripts/push-sound-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/data`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`;
writeFileSync(`${scratch}/data/fcm-service-account.json`, JSON.stringify({ project_id: 'test', client_email: 'test@example.com',
  private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) }));

const sent: any[] = [];
globalThis.fetch = (async (url: any, init: any) => {
  if (String(url).includes('/token')) return new Response(JSON.stringify({ access_token: 'x', expires_in: 3600 }));
  if (!String(url).includes('/messages:send')) throw new Error(`unexpected request: ${url}`);
  sent.push(JSON.parse(init.body).message); return new Response('{}');
}) as typeof fetch;

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); };
const OLD = 'old-phone-token-000000000', NEW = 'new-phone-token-000000000';
// A database from before this change: its table has no channels column, and its phone keeps working.
const before = new DatabaseSync(`${scratch}/data/devos.sqlite`);
before.exec('create table push_tokens (token text primary key, created_at text not null, last_ok text, last_error text)');
before.prepare('insert into push_tokens (token, created_at) values (?, ?)').run(OLD, new Date().toISOString()); before.close();

const { notify, addToken, channelFor, listNotices, removeNotice, ringAgain, alertsSeen } = await import('../src/push.ts');
const { db } = await import('../src/db.ts');
const { addNeed } = await import('../src/needs.ts');
alertsSeen();
addToken(NEW, 1);
const channels = async (sound: any) => { sent.length = 0; await notify('DevOS', 'demo: test', { task_id: '00000000' }, 't', sound);
  const of = (t: string) => sent.find(m => m.token === t); return { old: of(OLD).android.notification.channel_id, now: of(NEW).android.notification.channel_id }; };

const loud = await channels('loud'), done = await channels('done'), quiet = await channels('quiet'), silent = await channels('silent');
check('each kind has its own channel', loud.now === 'devos_needs_you_1' && done.now === 'devos_task_1' && quiet.now === 'devos_updates_1' && silent.now === 'devos_silent_1', [loud, done, quiet, silent].map(c => c.now).join(', '));
check('a phone with the older app keeps the channels it has', loud.old === 'reminders' && done.old === 'task_done' && quiet.old === 'updates' && silent.old === 'updates');
check('true and false still mean loud and quiet', (await channels(true)).now === loud.now && (await channels(false)).now === quiet.now);
const n = listNotices(1)[0]; const last = sent.find(m => m.token === NEW);
check('the push says which notification it is, and its sound', last.data.notice_id === String(n.id) && last.data.sound === 'quiet' && last.data.task_id === '00000000');
check('those stay out of the stored notification', !('notice_id' in n.data));
addToken(OLD, 1);
check('once its app is updated, a phone gets the new ones', (await channels('done')).old === 'devos_task_1');
addToken(NEW, 3); addToken(OLD, 2);
const voice = [await channels('loud'), await channels('done'), await channels('quiet'), await channels('silent')];
check('the app with the voice alone gets its new channels', voice.map(c => c.now).join() === 'devos_needs_you_3,devos_task_2,devos_updates_2,devos_silent_1', voice.map(c => c.now).join(', '));
check('the app before it keeps its channels', voice.map(c => c.old).join() === 'devos_needs_you_2,devos_task_1,devos_updates_1,devos_silent_1', voice.map(c => c.old).join(', '));
addToken(OLD, 0);

// ---- Missed: it rings twice more ----
const MIN = 60_000;
const later = async (minutes: number) => { sent.length = 0; const n = await ringAgain(Date.now() + minutes * MIN); return { n, sent: [...sent] }; };
const task = (id: string, status: string) => db.prepare("insert or replace into tasks (id, project, prompt, status, created_at, updated_at) values (?, 'demo', 'p', ?, ?, ?)").run(id, status, new Date().toISOString(), new Date().toISOString());
alertsSeen();

await notify('Reminder', 'demo: call them', { screen: 'reminders' }, 'reminders', true);
const first = listNotices(1)[0];
check('not before 3 minutes', (await later(2)).n === 0);
const r1 = await later(3.1);
check('rings again after 3 minutes, on the new app only, same words and place', r1.n === 1 && r1.sent.length === 1 && r1.sent[0].token === NEW
  && r1.sent[0].android.notification.channel_id === 'devos_needs_you_3' && r1.sent[0].android.notification.tag === 'reminders'
  && r1.sent[0].notification.body === 'demo: call them' && r1.sent[0].data.notice_id === String(first.id));
check('and no second time at once', (await later(3.2)).n === 0);
check('a second time, 7 minutes on', (await later(10.2)).n === 1);
check('then no more', (await later(600)).n === 0);
check("ringing again adds nothing to the bell", listNotices(1)[0].id === first.id);

await notify('Reminder', 'demo: seen', { screen: 'reminders' }, 'reminders', true);
alertsSeen();
check('opening DevOS on the phone stops it', (await later(60)).n === 0);
await notify('Reminder', 'demo: swiped', { screen: 'reminders' }, 'reminders', true);
removeNotice(listNotices(1)[0].id);
check('taking it off the bell stops it', (await later(60)).n === 0);

for (const sound of ['done', 'quiet', 'silent'] as const) await notify('DevOS', 'demo: other', { task_id: 'aaaaaaaa' }, 'aaaaaaaa', sound);
for (const screen of ['due', 'work', 'waiting']) await notify('DevOS', 'demo: a list', { screen }, screen, true);
check('only "needs you" rings again, and not the lists DevOS repeats anyway', (await later(60)).n === 0);

task('bbbbbbbb', 'running');
const need = addNeed('bbbbbbbb', { kind: 'do', title: 'Plug the phone in' });
await new Promise(r => setTimeout(r, 50));
check('a request still open rings again', (await later(3.1)).n === 1);
db.prepare("update task_needs set status = 'done' where id = ?").run(need.id);
check('once answered, it stops', (await later(60)).n === 0);

task('cccccccc', 'waiting_approval');
db.prepare("insert into approvals (id, task_id, tool, input, title, status, created_at) values ('a1', 'cccccccc', 'Bash', '{}', 't', 'pending', ?)").run(new Date().toISOString());
await notify('DevOS', 'demo: waiting for approval', { task_id: 'cccccccc' }, 'cccccccc', 'loud');
await notify('DevOS', 'demo: the same build again', { task_id: 'cccccccc' }, 'cccccccc', 'loud');
const two = await later(3.1);
check('one build rings once, with its newest words', two.n === 1 && two.sent[0].notification.body === 'demo: the same build again');
db.prepare("update approvals set status = 'allowed' where id = 'a1'").run(); task('cccccccc', 'running');
check('allowed meanwhile: no second ring', (await later(60)).n === 0);

task('dddddddd', 'needs_you');
await notify('DevOS', "demo: couldn't go on", { task_id: 'dddddddd' }, 'dddddddd', 'loud');
db.prepare("insert into approvals (id, task_id, chat_id, tool, input, title, status, created_at) values ('a2', '', 'chat1', 'Bash', '{}', 't', 'pending', ?)").run(new Date().toISOString());
await notify('DevOS', 'demo: a chat asks', { chat_id: 'chat1' }, 'chat-chat1', 'loud');
check("a build that can't go on and a chat's question ring again too", (await later(3.1)).n === 2);

const main = new URL('../../phone/android/app/src/main/', import.meta.url).pathname;
const kt = readFileSync(`${main}kotlin/dev/devos/devos_phone/Sounds.kt`, 'utf8');
const dart = readFileSync(new URL('../../phone/lib/sounds.dart', import.meta.url), 'utf8');
const version = Number(dart.match(/kSoundChannels = (\d+)/)?.[1]);
const kinds = (['loud', 'done', 'quiet', 'silent'] as const).map(s => [s, channelFor(s, version)] as const);
check('the app makes exactly these channels', kinds.every(([s, id]) => new RegExp(`"${s}" to Kind\\("${id}"`).test(kt)));
const clips = [...kt.matchAll(/"(devos_[a-z_]+)", NotificationManager/g)].map(m => m[1]);
check('every channel but the silent one has its clip in the app', clips.length === 3 && clips.every(c => existsSync(`${main}res/raw/${c}.ogg`)), clips.join(', '));
const seconds = (c: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', `${main}res/raw/${c}.ogg`]).toString());
// The words alone take under 3 seconds: a chime or ring before them would show here.
check('each clip is only its words', clips.every(c => seconds(c) < 3), clips.map(c => `${c} ${seconds(c).toFixed(1)} s`).join(', '));
check("a push for a channel the app doesn't have falls back to DevOS's sound", readFileSync(`${main}AndroidManifest.xml`, 'utf8').includes(`android:value="${channelFor('quiet', version)}"`));

console.log(checks.join('\n'));
process.exit(checks.some(c => c.startsWith('FAIL')) ? 1 : 0);
