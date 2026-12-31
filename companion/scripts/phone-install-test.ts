// Apps the Mac puts on the phone itself, over wireless debugging (ADR 0029): DevOS's own by itself once it's built, another
// Flutter app with Install or Keep and install; a link that drops, a phone that's busy or says no, and the download when the
// Mac can't. A stand-in for adb and for Flutter; no Claude calls, nothing real is installed. About 20 s.
// Usage: npx tsx scripts/phone-install-test.ts <scratch dir>
//   DEVICE=emulator-5554 APKS=<old.apk>,<new.apk>: only the install, for real, on an emulator you started, with two builds
//   of DevOS's phone app that differ. Never the phone you use: it puts the old one on it first.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

if (!process.argv[2]) throw new Error('scratch dir required');
mkdirSync(process.argv[2], { recursive: true });
const root = `${realpathSync(resolve(process.argv[2]))}/phone-install`;
rmSync(root, { recursive: true, force: true }); mkdirSync(`${root}/projects`, { recursive: true });
const self = `${root}/devos`, shop = `${root}/projects/shop`, flutter = `${root}/flutter`, adb = `${root}/adb`, ph = `${root}/phone`;
const DEVICE = process.env.DEVICE, T = 'phone-install-test-token', PKG = 'dev.devos.devos_phone';
Object.assign(process.env, { DEVOS_PROJECTS: `${root}/projects`, DEVOS_DATA: `${root}/data/`, DEVOS_SELF: self, DEVOS_FLUTTER: flutter, DEVOS_CLAUDE: '/usr/bin/false', DEVOS_STT: 'off', DEVOS_QUIET: '24-0',
  DEVOS_ADB_SERIAL: DEVICE ?? 'phone', DEVOS_PUT_LOOK_MS: '150', DEVOS_PUT_PAUSE_MS: '100', ...(DEVICE ? {} : { DEVOS_ADB: adb, DEVOS_PUT_STALL_MS: '2000' }) });

const results: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = '') => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  → ${JSON.stringify(detail)}`}`); };
const finish = () => { const bad = results.filter(r => r.startsWith('FAIL')).length; console.log(results.join('\n')); console.log(`\n${results.length - bad}/${results.length}`); process.exit(bad ? 1 : 0); };
process.on('uncaughtException', e => { console.log(results.join('\n')); console.error(e); process.exit(1); });
const until = async (f: () => boolean | Promise<boolean>, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await new Promise(r => setTimeout(r, 40)); } return false; };
const sum = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');

if (DEVICE) {
  if (!DEVICE.startsWith('emulator-')) throw new Error('an emulator only');
  const { putOnPhone, linkedAbi } = await import('../src/phoneput.ts');
  const { ADB } = await import('../src/phonerun.ts');
  const real = (...a: string[]) => execFileSync(ADB, ['-s', DEVICE, ...a], { encoding: 'utf8', timeout: 90_000 }).trim();
  const [old, fresh] = process.env.APKS!.split(',').map(p => ({ path: p, size: statSync(p).size, sha256: sum(p) }));
  const base = () => real('shell', `sha256sum $(pm path ${PKG} | sed s/package://)`).split(/\s/)[0];
  const top = () => real('shell', 'dumpsys activity activities 2>/dev/null | grep ResumedActivity');
  const said: string[] = [], say = (l: string) => { said.push(l); };
  check('the processor is known', await linkedAbi() === 'android-arm64');
  if (!(await putOnPhone(old, PKG, say)).ok) throw new Error('the old one did not install');
  const first = real('shell', `dumpsys package ${PKG} | grep firstInstallTime`);
  real('shell', `pm grant ${PKG} android.permission.POST_NOTIFICATIONS`);
  real('shell', `am start -n ${PKG}/.MainActivity`); check('DevOS is on screen', await until(() => top().includes(PKG)), top());
  const t0 = Date.now(), r = await putOnPhone(fresh, PKG, say);
  check(`the new one is on it (${((Date.now() - t0) / 1000).toFixed(1)} s)`, r.ok && base() === fresh.sha256, [r, said.slice(-4)]);
  check('over the old one: not uninstalled in between, a permission it had is still there', real('shell', `dumpsys package ${PKG} | grep firstInstallTime`) === first && /POST_NOTIFICATIONS: granted=true/.test(real('shell', `dumpsys package ${PKG}`)), first);
  check('it was on screen, so it opened again', await until(() => top().includes(PKG)), top());
  check('nothing is left on the phone', !real('shell', 'ls /data/local/tmp').includes('devos-'));
  check('the same one again: nothing to do', (await putOnPhone(fresh, PKG, say)).ok && said.at(-1) === 'Reaching your phone', said.at(-1));
  real('shell', 'input keyevent KEYCODE_HOME'); await until(() => !top().includes(PKG));
  check('in the background: installed, and it stays there', (await putOnPhone(old, PKG, say)).ok && base() === old.sha256 && !top().includes(PKG), top());
  finish();
}

const put = (f: string, s: string) => { mkdirSync(f.slice(0, f.lastIndexOf('/')), { recursive: true }); writeFileSync(f, s); };
const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const make = (repo: string, files: Record<string, string>) => {
  mkdirSync(repo, { recursive: true }); sh(repo, 'init', '-q', '-b', 'main'); sh(repo, 'config', 'user.name', 'Test'); sh(repo, 'config', 'user.email', 'test@localhost');
  for (const [f, s] of Object.entries(files)) put(`${repo}/${f}`, s);
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'init');
};
make(self, { '.gitignore': 'build/\n', 'phone/pubspec.yaml': 'name: x\n', 'phone/lib/main.dart': 'one\n', 'phone/android/app.kts': 'a\n', 'companion/src/main.ts': 'a\n' });
make(shop, { '.gitignore': 'build/\n', 'pubspec.yaml': 'name: shop\ndependencies:\n  flutter:\n    sdk: flutter\n', 'lib/main.dart': 'one\n', 'android/app/build.gradle.kts': 'applicationId = "com.shop.app"\n' });
// The app file holds the code it was built from, so what is on the phone says which version it is.
writeFileSync(flutter, `#!/bin/bash
echo "$PWD $@" >> "${root}/builds"; [ -f "${root}/nobuild" ] && { echo "lib/main.dart:1:1: Error: no"; exit 1; }
if [ "$2" = macos ]; then mkdir -p build/macos/Build/Products/Release/DevOS.app/Contents/MacOS; echo x > build/macos/Build/Products/Release/DevOS.app/Contents/MacOS/DevOS
else mkdir -p build/app/outputs/flutter-apk; { cat lib/main.dart; head -c 3000000 /dev/zero; } > build/app/outputs/flutter-apk/app-release.apk; fi
`); chmodSync(flutter, 0o755);
// The phone: a folder. Files in it say how it is: gone, front (the app on screen), keyboard, service, refuse (Android's
// answer), cut (bytes that arrive before the link drops; one drop per line), cutinstall (it installs, but nobody hears).
mkdirSync(`${ph}/tmp`, { recursive: true });
writeFileSync(adb, `#!/bin/bash
P="${ph}"; echo "$*" >> "$P/calls"; shift 2; [ -f $P/gone ] && { echo "adb: device 'phone' not found" >&2; exit 1; }
[ "$1" = get-state ] && { echo device; exit 0; }
shift; [ "$1" = -T ] && { shift; N=$(head -1 $P/cut 2>/dev/null); if [ -n "$N" ]; then sed -i '' 1d $P/cut; F="$P/tmp/\${1##*/}"; head -c $N >> "$F"; echo "error: closed" >&2; exit 1; fi; }
stat() { wc -c < "$3" | tr -d ' '; }; sha256sum() { shasum -a 256 "$1"; }; getprop() { echo arm64-v8a; }
pm() { if [ "$1" = path ]; then [ -f $P/$2/base.apk ] && echo "package:$P/$2/base.apk"; return; fi
  [ -f $P/refuse ] && { echo "Failure [$(cat $P/refuse)]"; return 1; }
  K=$(cat $P/pkg); mkdir -p $P/$K; cp "$3" $P/$K/base.apk; echo x >> $P/installs; [ -f $P/cutinstall ] && { rm $P/cutinstall; echo "error: closed" >&2; exit 1; }; echo Success; }
cmd() { echo "priority=0"; echo "\${@: -1}/.MainActivity"; }
am() { echo "$*" >> $P/opened; }
dumpsys() { case "$*" in "activity activities") echo " ResumedActivity: u0 $(cat $P/front 2>/dev/null)/.MainActivity";; input_method) [ -f $P/keyboard ] && echo mInputShown=true;; *) [ -f $P/service ] && echo isForeground=true;; esac; }
C="\${1//\\/data\\/local\\/tmp/$P/tmp}"; eval "$C"
`); chmodSync(adb, 0o755);
const on = (f: string, s = 'x') => writeFileSync(`${ph}/${f}`, s), off = (f: string) => rmSync(`${ph}/${f}`, { force: true });
const has = (pkg: string) => { try { return readFileSync(`${ph}/${pkg}/base.apk`, 'utf8').split('\n')[0]; } catch { return null; } };
const count = (f: string) => { try { return readFileSync(`${ph}/${f}`, 'utf8').trim().split('\n').length; } catch { return 0; } };

const { db, now } = await import('../src/db.ts');
const { WORKTREES_DIR } = await import('../src/config.ts');
const { listNotices } = await import('../src/push.ts');
const { makeServer } = await import('../src/server.ts');
const { fingerprint } = await import('../src/apps.ts');
const { appInstalls } = await import('../src/phoneapps.ts');
const { refresh, startWaiting, waitingView } = await import('../src/waiting.ts');
db.prepare("insert into projects (name, description, updated_at, folder, works) values ('devos-app', '', ?, ?, 1)").run(now(), self);
db.prepare("insert into projects (name, description, updated_at, folder, works) values ('shop', '', ?, ?, 1)").run(now(), shop);
const server = makeServer(T); await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`, headers = { authorization: `Bearer ${T}` };
const call = async (path: string, body?: unknown) => { const r = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, j: await r.json() as any }; };
startWaiting();
const app = () => waitingView().install?.apps.find(a => a.app === 'phone') ?? null;
const code = (s: string) => put(`${self}/phone/lib/main.dart`, `${s}\n`);
const idle = () => until(() => !waitingView().install?.building);
const build = async (s: string) => { code(s); await call('/api/apps/install', {}); await idle(); };
const last = () => listNotices(1)[0]?.body ?? '';
const here = (port: number | null) => call('/api/phone-run/here', { host: '100.64.0.9', port });

// 1. DevOS's own app goes over by itself.
on('pkg', PKG); on('front', PKG);
await call('/api/apps/report', { app: 'phone', build: '0000000000000000', abi: 'android_arm64' });
await build('two');
check('built, and on the phone by itself', has(PKG) === 'two' && app() === null, [has(PKG), app()]);
check('it was on screen, so it was opened again', count('opened') === 1 && readFileSync(`${ph}/opened`, 'utf8').trim() === `start -n ${PKG}/.MainActivity`);
check('said so', await until(() => last() === 'Your phone has the new DevOS now.'), last());
check('and nothing is left on the phone', !execFileSync('ls', [`${ph}/tmp`], { encoding: 'utf8' }).trim());
off('front'); on('cut', '1000000\n500000\n'); await build('three');
check('a link that drops twice: it goes on from where it stopped', has(PKG) === 'three' && count('cut') <= 1, [has(PKG), app()]);
check('not opened when it was not on screen', count('opened') === 1);
on('cutinstall'); await build('four');
check('dropped during the install: what is on the phone tells that it worked', has(PKG) === 'four' && app() === null && count('installs') === 3, [has(PKG), app(), count('installs')]);

// 2. Not while closing it would cut something off.
on('front', PKG); on('keyboard'); code('five'); await call('/api/apps/install', {});
check('typing in it: it waits, and says so', await until(() => /until you stop typing/.test(waitingView().install?.building?.line ?? '')) && has(PKG) === 'four', waitingView().install);
off('keyboard'); on('service');
check('and while it records', await until(() => /a recording, say/.test(waitingView().install?.building?.line ?? '')) && has(PKG) === 'four', waitingView().install);
off('service'); await idle();
check('then it is installed', has(PKG) === 'five', has(PKG));

// 3. The Mac can't: the phone is offered the download, and the reason.
on('gone'); await build('six');
check("can't reach it: ready for the phone to fetch, with why", app()?.state === 'ready' && /couldn't reach your phone over wireless debugging/.test(app()?.put ?? ''), app());
check('said with the way to do it', await until(() => /open DevOS on your phone to install it \(your Mac couldn't reach/.test(last())), last());
await here(null); await call('/api/apps/put', {}); await idle();
check('off on the phone: that is the reason given', app()?.put === 'wireless debugging is off on your phone', app());
off('gone'); await here(41001); await until(() => has(PKG) === 'six');
check('turned on: it goes over by itself, and is said once', has(PKG) === 'six' && await until(() => app() === null && last() === 'Your phone has the new DevOS now.'), [has(PKG), app(), last()]);
check('an address that is no Tailscale one is refused', (await call('/api/phone-run/here', { host: '192.168.1.4', port: 5555 })).status === 422);
on('gone'); await build('seven'); off('gone');
await (await fetch(`${url}/api/apps/phone.apk`, { headers })).arrayBuffer();
const n = count('installs'); await here(41002); await new Promise(r => setTimeout(r, 500));
check('not while the phone is getting it itself', count('installs') === n && app()?.state === 'ready');
await call('/api/apps/put', {}); await until(() => has(PKG) === 'seven');
check('unless asked to', has(PKG) === 'seven');
on('refuse', 'INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package signatures do not match'); await build('eight');
check('signed differently: left as it is, with the reason', has(PKG) === 'seven' && /signed differently.*erase its data/.test(app()?.put ?? ''), app());
await here(41003); await new Promise(r => setTimeout(r, 400));
check('and not tried again by itself', !waitingView().install?.building && count('installs') === n + 1);
off('refuse');

// 4. The other Flutter apps.
on('pkg', 'com.shop.app');
const inst = (o: object) => call('/api/phone-run/install', o);
const ended = () => until(() => appInstalls().every(i => ['done', 'ready', 'failed'].includes(i.state)));
let r = await inst({ project: 'shop' }); await ended();
check('Install builds a project and puts it on the phone', r.status === 200 && has('com.shop.app') === 'one' && appInstalls()[0].state === 'done', appInstalls());
check('for its own processor, from its own folder', readFileSync(`${root}/builds`, 'utf8').includes(`${shop} build apk --release --target-platform=android-arm64`));
check('the notification opens Run on phone', await until(() => last() === 'The new shop is on your phone.') && listNotices(1)[0].data.screen === 'phone-run', listNotices(1)[0]);
const shopCode = (l: string) => put(`${shop}/lib/main.dart`, `${l}\n`);
shopCode('two'); on('gone'); await inst({ project: 'shop' }); await ended();
const [ready] = appInstalls();
check("can't reach it: one card, the phone may fetch it", appInstalls().length === 1 && ready.state === 'ready', appInstalls());
const got = await fetch(`${url}/api/phone-run/app.apk?id=${ready.id}`, { headers });
check('and does', got.status === 200 && (await got.arrayBuffer()).byteLength === ready.size && !!got.headers.get('x-build'));
off('gone'); await inst({ id: ready.id }); await ended();
check('or the Mac tries again', has('com.shop.app') === 'two' && appInstalls()[0].state === 'done' && (await fetch(`${url}/api/phone-run/app.apk?id=${ready.id}`, { headers })).status === 422, appInstalls());
shopCode('three'); on('refuse', 'INSTALL_FAILED_UPDATE_INCOMPATIBLE'); await inst({ project: 'shop' }); await ended(); off('refuse');
check('signed differently: failed, no download that would fail too', appInstalls()[0].state === 'failed' && /signed differently/.test(appInstalls()[0].message ?? ''), appInstalls());
writeFileSync(`${root}/nobuild`, ''); await inst({ project: 'shop' }); await ended(); rmSync(`${root}/nobuild`);
check('a build that fails says why, and an older file is not taken for it', /couldn't be built: lib\/main.dart:1:1/.test(appInstalls()[0].message ?? ''), appInstalls());
sh(shop, 'checkout', '-q', '.');
check('only Flutter apps', (await inst({ project: 'devos-app' })).status === 422 && (await inst({ folder: '/tmp' })).status === 422);

// 5. Keep and install.
let k = 0;
const task = (line: string) => {
  const id = `ab00000${++k}`, branch = `devos/${id}`, wt = `${WORKTREES_DIR}/shop-${id}`, base = sh(shop, 'rev-parse', 'HEAD'); mkdirSync(WORKTREES_DIR, { recursive: true });
  sh(shop, 'worktree', 'add', '-q', '-b', branch, wt, base); put(`${wt}/lib/main.dart`, `${line}\n`);
  db.prepare('insert into tasks (id, project, prompt, status, branch, worktree, base_branch, base_commit, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)').run(id, 'shop', 'x', 'done', branch, wt, 'main', base, now(), now());
  return id;
};
const a = task('kept'); await refresh();
check('a finished build of a Flutter app offers it', waitingView().steps[0]?.phone_app === true, waitingView().steps);
const builds = () => readFileSync(`${root}/builds`, 'utf8').split('\n').filter(l => l.startsWith(shop)).length, b0 = builds();
await call(`/api/waiting/task:${a}/keep`, {}); await ended();
check('Keep alone installs nothing', builds() === b0 && readFileSync(`${shop}/lib/main.dart`, 'utf8') === 'kept\n');
const b = task('kept and installed'); r = await call(`/api/waiting/task:${b}/keep`, { install: true }); await ended();
check('Keep and install: merged, built, on the phone', r.j.not_installed === null && has('com.shop.app') === 'kept and installed', [r.j.not_installed, has('com.shop.app'), appInstalls()]);
const c = task('elsewhere'); sh(shop, 'checkout', '-q', '-b', 'mine'); r = await call(`/api/waiting/task:${c}/keep`, { install: true });
check('its folder is on another branch: merged, and says nothing was installed', r.status === 200 && /its folder is on mine: nothing was installed/.test(r.j.not_installed ?? ''), r.j.not_installed);
check('nothing was ever uninstalled or cleared', !/uninstall|pm clear|install -r -d/.test(readFileSync(`${ph}/calls`, 'utf8')));
finish();
