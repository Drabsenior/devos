// How notifications sound (asked 2026-12-26: DevOS's chime, then a voice, for everything): each kind goes to its own
// channel, a phone whose app is older keeps the channels it has, and the app has every channel and clip named here.
// Google is a stand-in: nothing is sent. No Claude calls.
// Usage: npx tsx scripts/push-sound-test.ts <scratch dir>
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

const { notify, addToken, channelFor, listNotices } = await import('../src/push.ts');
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

const main = new URL('../../phone/android/app/src/main/', import.meta.url).pathname;
const kt = readFileSync(`${main}kotlin/dev/devos/devos_phone/Sounds.kt`, 'utf8');
const dart = readFileSync(new URL('../../phone/lib/sounds.dart', import.meta.url), 'utf8');
const version = Number(dart.match(/kSoundChannels = (\d+)/)?.[1]);
const kinds = (['loud', 'done', 'quiet', 'silent'] as const).map(s => [s, channelFor(s, version)] as const);
check('the app makes exactly these channels', kinds.every(([s, id]) => new RegExp(`"${s}" to Kind\\("${id}"`).test(kt)));
const clips = [...kt.matchAll(/"(devos_[a-z_]+)", NotificationManager/g)].map(m => m[1]);
check('every channel but the silent one has its clip in the app', clips.length === 3 && clips.every(c => existsSync(`${main}res/raw/${c}.ogg`)), clips.join(', '));
check("a push for a channel the app doesn't have falls back to DevOS's sound", readFileSync(`${main}AndroidManifest.xml`, 'utf8').includes(`android:value="${channelFor('quiet', version)}"`));

console.log(checks.join('\n'));
process.exit(checks.some(c => c.startsWith('FAIL')) ? 1 : 0);
