// Finished work that still needs a step (ADR 0029): builds to keep in any project, DevOS's own apps to install, and the
// reminders about both. Throwaway repos, made-up tasks, a stand-in for Flutter; no Claude calls, nothing is installed.
// Usage: npx tsx scripts/waiting-test.ts <scratch dir>
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

if (!process.argv[2]) throw new Error('scratch dir required');
mkdirSync(process.argv[2], { recursive: true });
const root = `${realpathSync(resolve(process.argv[2]))}/waiting`;
rmSync(root, { recursive: true, force: true }); mkdirSync(`${root}/projects`, { recursive: true });
const self = `${root}/devos`, shop = `${root}/projects/shop`, stub = `${root}/flutter`;
const T = 'waiting-test-token';
Object.assign(process.env, { DEVOS_PROJECTS: `${root}/projects`, DEVOS_DATA: `${root}/data/`, DEVOS_SELF: self, DEVOS_FLUTTER: stub, DEVOS_CLAUDE: '/usr/bin/false', DEVOS_STT: 'off',
  DEVOS_QUIET: '24-0', DEVOS_SETTLE_MS: '60000' });

const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (f: string, s: string) => { mkdirSync(f.slice(0, f.lastIndexOf('/')), { recursive: true }); writeFileSync(f, s); };
const make = (repo: string, files: Record<string, string>) => {
  mkdirSync(repo, { recursive: true }); sh(repo, 'init', '-q', '-b', 'main'); sh(repo, 'config', 'user.name', 'Test'); sh(repo, 'config', 'user.email', 'test@localhost');
  for (const [f, s] of Object.entries(files)) put(`${repo}/${f}`, s);
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'init');
};
make(self, { '.gitignore': 'build/\n', 'phone/pubspec.yaml': 'name: x\n', 'phone/lib/main.dart': 'one\n', 'phone/macos/Podfile.lock': 'a\n', 'phone/macos/Runner/App.swift': 'a\n',
  'phone/android/app.kts': 'a\n', 'phone/test/a_test.dart': 'a\n', 'companion/src/main.ts': 'a\n', 'docs/x.md': 'a\n' });
make(shop, { 'a.txt': 'one\ntwo\n' });
// Does what `flutter build` does to the folder: notes how it was called, writes the app, or fails when told to.
writeFileSync(stub, `#!/bin/bash
for a in "$@"; do case "$a" in --dart-define-from-file=*) cp "\${a#*=}" "${root}/defines-$2.json";; esac; done
echo "$@" >> "${root}/calls"; echo "Building $2..."
echo "changed by the build" > macos/Podfile.lock
if [ "$2" = macos ]; then D=build/macos/Build/Products/Release/DevOS.app/Contents/MacOS; mkdir -p "$D"; echo half > "$D/DevOS"; fi
if [ -f "${root}/fail" ]; then echo "lib/main.dart:3:7: Error: Expected ';' after this."; echo "Run with --stacktrace to get more."; exit 1; fi
if [ "$2" = macos ]; then cat lib/main.dart > "$D/DevOS"; else mkdir -p build/app/outputs/flutter-apk; head -c 300000 /dev/zero | tr '\\0' 'k' > build/app/outputs/flutter-apk/app-release.apk; fi
`); chmodSync(stub, 0o755);

const { db, now, updateTask } = await import('../src/db.ts');
const { WORKTREES_DIR } = await import('../src/config.ts');
const { emit } = await import('../src/events.ts');
const { listNotices } = await import('../src/push.ts');
const { makeServer } = await import('../src/server.ts');
const { fingerprint, buildError } = await import('../src/apps.ts');
const { refresh, remind, startWaiting, waitingView } = await import('../src/waiting.ts');
db.prepare("insert into projects (name, description, updated_at, folder, works) values ('devos-app', '', ?, ?, 1)").run(now(), self);
const server = makeServer(T); await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const PORT = (server.address() as { port: number }).port;
const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${T}`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, j: await r.json() as any };
};
const results: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = '') => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  → ${JSON.stringify(detail)}`}`); };
process.on('uncaughtException', e => { console.log(results.join('\n')); console.error(e); process.exit(1); });
const until = async (f: () => boolean | Promise<boolean>, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await new Promise(r => setTimeout(r, 40)); } return false; };
const H = 3_600_000;

let n = 0;
function task(project: string, repo: string, edit: (wt: string) => void, prompt = '- Fix the total', status = 'done') {
  const id = `aa${(++n).toString(16).padStart(6, '0')}`, branch = `devos/${id}`, wt = `${WORKTREES_DIR}/${project}-${id}`; mkdirSync(WORKTREES_DIR, { recursive: true });
  const base = sh(repo, 'rev-parse', 'HEAD'); sh(repo, 'worktree', 'add', '-q', '-b', branch, wt, base); edit(wt);
  db.prepare('insert into tasks (id, project, prompt, status, branch, worktree, base_branch, base_commit, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)')
    .run(id, project, prompt, status, branch, wt, 'main', base, now(), now());
  return id;
}

// 1. Which finished builds wait.
const t1 = task('shop', shop, wt => writeFileSync(`${wt}/a.txt`, 'one\ntwo\nthree\n'));
task('shop', shop, () => {});                                                     // changed nothing
task('shop', shop, wt => writeFileSync(`${wt}/b.txt`, 'b\n'), 'still going', 'running');
await refresh();
let v = waitingView();
check('a finished build with changes waits; one without changes, and a running one, do not', v.steps.length === 1 && v.steps[0].task_id === t1 && v.steps[0].merge === 'ready', v.steps);
check('its title is its first line, without the dash', v.steps[0]?.title === 'Fix the total', v.steps[0]);
const clash = task('shop', shop, wt => { writeFileSync(`${wt}/a.txt`, 'ONE\ntwo\n'); sh(wt, 'commit', '-qam', 'x'); });
sh(shop, 'commit', '-q', '--allow-empty', '-m', 'y'); writeFileSync(`${shop}/a.txt`, 'uno\ntwo\n'); sh(shop, 'commit', '-qam', 'z');
await refresh(); v = waitingView();
check('one that clashes says so, with the files', v.steps.find(s => s.task_id === clash)?.merge === 'conflict' && v.steps.find(s => s.task_id === clash)?.conflicts[0] === 'a.txt', v.steps);
check("keeping a clashing one is refused, with git's reason", (await call(`/api/waiting/task:${clash}/keep`, {})).status === 422);

// While its build is on the clash it was sent ("Have Claude fix it"), it stays on the list, saying so, and isn't counted.
const was = waitingView().count;
updateTask(clash, { status: 'running' });
emit(clash, 'resumed', { message: 'Your branch no longer merges cleanly into main. Merge main into this branch here.', auto: false });
await refresh(); v = waitingView();
check('one being fixed stays, marked, and is not counted', v.steps.find(s => s.task_id === clash)?.fixing === true && v.count === was - 1, v);
emit(clash, 'resumed', { message: 'continue', auto: true });
await refresh();
check('still the same job after a pause', waitingView().steps.find(s => s.task_id === clash)?.fixing === true, waitingView().steps);
emit(clash, 'resumed', { message: 'now add a footer', auto: false });
await refresh();
check('working on something else, it leaves the list', !waitingView().steps.some(s => s.task_id === clash), waitingView().steps);
updateTask(clash, { status: 'done' });
await refresh();

// 2. Reminders: an hour after it ended, then 4 hours, then daily, all in one notification.
db.prepare('delete from waiting').run();
const from = Date.now();
check('nothing in the first hour (the task said it finished)', await remind(from + H / 2) === null);
const first = await remind(from + H + 60_000);
check('one reminder for all of them, an hour on', !!first && /^"[^"]+" \(shop\) and "[^"]+" \(shop\) are built but not merged\.$/.test(first), first);
const texts = () => db.prepare("select m.role, m.text, m.options from chat_messages m join chats c on c.id = m.chat_id where c.manager = 1 and c.project = 'shop' order by m.at").all() as { role: string; text: string; options: string | null }[];
check("the project's manager says it in its chat, clash and all", texts().length === 1 && texts()[0].role === 'claude' && /"Fix the total" is built but not merged\./.test(texts()[0].text) && /clashes with newer work/.test(texts()[0].text) && /merge first/.test(texts()[0].options ?? ''), texts());
check('it opens the list', listNotices(1)[0].data.screen === 'waiting', listNotices(1)[0]);
check('not again before 4 hours', await remind(from + 4 * H) === null);
check('again after 4 hours', !!await remind(from + 5 * H + 120_000));
check('and its message is brought up to date, not repeated', texts().length === 1, texts());
check('then a day later', await remind(from + 20 * H) === null && !!await remind(from + 29 * H + 180_000));
await call(`/api/waiting/task:${clash}/later`, {});
check('put off: out of the count, still in the list', (v = waitingView()).count === 1 && v.steps.length === 2 && v.steps.find(s => s.task_id === clash)!.later, v);
db.prepare("update waiting set next_at = ?").run(new Date(from - H).toISOString());
check('and not reminded of meanwhile', /^"[^"]+" \(shop\) is built but not merged\.$/.test(await remind(from) ?? '') && /Merge it/.test(texts()[0].options ?? ''));
updateTask(t1, { status: 'discarded' }); updateTask(clash, { status: 'discarded' }); await refresh();
check('gone from the list and the reminders once dealt with', waitingView().count === 0 && !(db.prepare('select 1 from waiting').all()).length, waitingView());

// 3. DevOS's own apps.
const fp = () => fingerprint('mac', self);
const a = fp(); put(`${self}/phone/test/a_test.dart`, 'b\n'); put(`${self}/docs/x.md`, 'b\n'); put(`${self}/phone/macos/Podfile.lock`, 'b\n');
check("tests, docs and files a build writes don't make an app old", fp() === a);
put(`${self}/phone/lib/new.dart`, 'x\n'); const b = fp();
check('an uncommitted new file does', a !== b);
sh(self, 'add', '-A'); sh(self, 'commit', '-qm', 'c');
check('committing it changes nothing', fp() === b);
for (const app of ['mac', 'phone'] as const) await call('/api/apps/report', { app, build: fingerprint(app, self), abi: 'android_arm64' });
await refresh();
check('apps built from this code: nothing to do', waitingView().install === null && waitingView().count === 0, waitingView());
put(`${self}/phone/lib/main.dart`, 'two\n'); await refresh();
check("code still being changed isn't offered yet", waitingView().install === null, waitingView().install);

startWaiting();
const d1 = task('devos-app', self, wt => writeFileSync(`${wt}/phone/lib/kept.dart`, 'k\n'), 'Bigger buttons');
sh(self, 'commit', '-qam', 'mine'); await refresh();
check("a finished DevOS build is marked as DevOS's own", waitingView().steps[0]?.devos === true, waitingView().steps);
const k = await call(`/api/waiting/task:${d1}/keep`, {});
check('Keep and install: merged, and both apps start building', k.status === 200 && existsSync(`${self}/phone/lib/kept.dart`) && k.j.installing.join() === 'mac,phone' && k.j.install.building.app === 'mac', k);
check('both are built', await until(() => !waitingView().install?.building && existsSync(`${root}/data/apps/devos-phone.apk`)), waitingView());
const calls = readFileSync(`${root}/calls`, 'utf8'), def = JSON.parse(readFileSync(`${root}/defines-macos.json`, 'utf8'));
check('with their version, and the token not on the command line', def.DEVOS_BUILD === fp() && def.DEVOS_PAIR.includes('token=') && !calls.includes('token') && /build apk --release --target-platform=android-arm64/.test(calls), { calls, def });
check("and not in the phone's app", readFileSync(`${root}/defines-apk.json`, 'utf8').includes('DEVOS_BUILD') && !readFileSync(`${root}/defines-apk.json`, 'utf8').includes('PAIR'));
check('and the file with the token is gone', !existsSync(`${root}/data/apps/defines.json`));
v = waitingView();
check('the phone app waits for a tap on the phone; the Mac app was closed, so it needs nothing', v.install?.apps.length === 1 && v.install.apps[0].app === 'phone' && v.install.apps[0].state === 'ready' && v.install.apps[0].size === 300000, v.install);
check('and says so at once', await until(() => /phone app is ready/.test(listNotices(1)[0].body)), listNotices(1)[0]);

const whole = await fetch(`http://127.0.0.1:${PORT}/api/apps/phone.apk`, { headers: { authorization: `Bearer ${T}` } }); const all = Buffer.from(await whole.arrayBuffer());
const rest = await fetch(`http://127.0.0.1:${PORT}/api/apps/phone.apk`, { headers: { authorization: `Bearer ${T}`, range: 'bytes=299000-' } });
check('the phone fetches it, whole or the rest of it', whole.status === 200 && all.length === 300000 && rest.status === 206 && (await rest.arrayBuffer()).byteLength === 1000 && rest.headers.get('content-range') === 'bytes 299000-299999/300000', [whole.status, rest.status, rest.headers.get('content-range')]);
check('not without the token', (await fetch(`http://127.0.0.1:${PORT}/api/apps/phone.apk`)).status === 403);
await call('/api/apps/report', { app: 'phone', build: whole.headers.get('x-build') });
check('once the new phone app has connected, nothing waits', waitingView().install === null, waitingView().install);
await call('/api/apps/report', { app: 'mac', build: a });
check('an open Mac app that is still the old one needs a restart', waitingView().install?.apps[0]?.state === 'restart', waitingView().install);
await call('/api/apps/report', { app: 'mac', build: fp() });

// 4. A build that fails says why, and leaves the Mac app as it was.
const bundle = `${self}/phone/build/macos/Build/Products/Release/DevOS.app/Contents/MacOS/DevOS`, before = readFileSync(bundle, 'utf8');
writeFileSync(`${root}/fail`, ''); put(`${self}/phone/lib/main.dart`, 'three\n');
await call('/api/apps/install', {}); await until(() => !waitingView().install?.building);
v = waitingView();
check('a failed build says why', v.install?.apps.every(x => x.state === 'failed' && x.error === "lib/main.dart:3:7: Error: Expected ';' after this.") === true, v.install);
check('and the Mac app you had is put back', readFileSync(bundle, 'utf8') === before, readFileSync(bundle, 'utf8'));
rmSync(`${root}/fail`);
check('trying again builds it', (await call('/api/apps/install', {})).j.installing.length === 2 && await until(() => !waitingView().install?.building) && readFileSync(bundle, 'utf8') === 'three\n');
put(`${self}/phone/lib/main.dart`, 'four\n'); await call('/api/apps/install', {}); put(`${self}/phone/lib/main.dart`, 'five\n'); await call('/api/apps/install', {});
check('kept while another version was being built: built right after', await until(() => !waitingView().install?.building && readFileSync(bundle, 'utf8') === 'five\n' && waitingView().install?.apps.find(x => x.app === 'phone')?.state === 'ready'), waitingView().install);
check("an app built by hand (no version) can be marked as up to date", (await call('/api/apps/report', { app: 'phone', build: '' })).status === 200
  && (put(`${self}/phone/android/app.kts`, 'z\n'), (await call('/api/apps/have', { app: 'phone' })).status === 200) && !waitingView().install?.apps.some(x => x.app === 'phone'), waitingView().install);
check('a companion whose own code changed is mentioned, not restarted', (put(`${self}/companion/src/main.ts`, 'b\n'), await refresh(), waitingView().install?.service === true && waitingView().count === 0), waitingView());

// 5. Another project: kept, nothing to install; a batch keeps its own until it ends.
const s2 = task('shop', shop, wt => writeFileSync(`${wt}/c.txt`, 'c\n')); emit(s2, 'task', updateTask(s2, { status: 'done' }));
check('a build that ends shows up by itself', await until(() => waitingView().steps.some(s => s.task_id === s2)));
db.prepare("insert into batches (id, status, created_at, updated_at) values ('b1', 'running', ?, ?)").run(now(), now());
db.prepare("insert into batch_notes (batch_id, idea_id, position, title, project, state, task_id, quiet) values ('b1', 'i1', 0, 't', 'shop', 'building', ?, 1)").run(s2);
await refresh();
check('not while its batch is running', !waitingView().steps.length && (await call(`/api/waiting/task:${s2}/keep`, {})).status === 422);
db.prepare("update batches set status = 'done'").run(); await refresh();
const k2 = await call(`/api/waiting/task:${s2}/keep`, {});
check('kept in its own project; nothing is installed', k2.status === 200 && existsSync(`${shop}/c.txt`) && !k2.j.installing.length && !waitingView().steps.length, k2);
check("the build's error is the line that says it, not Gradle's advice", buildError('Running Gradle\ne: file:///x/Main.kt:12:5 Unresolved reference: foo\n* Try:\nRun with --info') === 'e: file:///x/Main.kt:12:5 Unresolved reference: foo');

console.log(results.join('\n'));
const bad = results.filter(r => r.startsWith('FAIL')).length;
console.log(`\n${results.length - bad}/${results.length}`);
process.exit(bad ? 1 : 0);
