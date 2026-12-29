// Tries "Keep and install" for real (ADR 0029), away from the developer's own data and apps: a companion on 127.0.0.1:8798
// that builds DevOS's apps from this checkout, with one finished build waiting in a made-up project. No Claude calls.
// The Mac app: change PRODUCT_BUNDLE_IDENTIFIER to dev.devos.desktop.test in phone/macos/Runner/Configs/AppInfo.xcconfig for
// that try only (not PRODUCT_NAME), or it opens as the DevOS you use. The phone app: an emulator, paired with 10.0.2.2.
// Usage: npx tsx scripts/apps-serve.ts <scratch dir>     prints the pairing links; Ctrl-C stops it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

if (!process.argv[2]) throw new Error('scratch dir required');
mkdirSync(process.argv[2], { recursive: true });
const root = `${realpathSync(resolve(process.argv[2]))}/apps`, shop = `${root}/projects/shop`; mkdirSync(shop, { recursive: true });
Object.assign(process.env, { DEVOS_DATA: `${root}/data/`, DEVOS_PROJECTS: `${root}/projects`, DEVOS_PORT: '8798', DEVOS_CLAUDE: '/usr/bin/false', DEVOS_STT: 'off', DEVOS_QUIET: '24-0', DEVOS_SETTLE_MS: '5000' });
const { db, now } = await import('../src/db.ts');
const { token, WORKTREES_DIR } = await import('../src/config.ts');
const { makeServer } = await import('../src/server.ts');
const { ROOT } = await import('../src/apps.ts');
const { startWaiting, waitingView } = await import('../src/waiting.ts');
const { subscribe } = await import('../src/events.ts');

db.prepare("insert or ignore into projects (name, description, updated_at, folder, works) values ('devos-app', '', ?, ?, 1)").run(now(), ROOT);
if (!db.prepare('select 1 from tasks').get()) {
  const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', ...a], { stdio: 'ignore' });
  sh(shop, 'init', '-q', '-b', 'main'); writeFileSync(`${shop}/a.txt`, 'one\n'); sh(shop, 'add', '-A'); sh(shop, 'commit', '-qm', 'init');
  const wt = `${WORKTREES_DIR}/shop-aa0001`; mkdirSync(WORKTREES_DIR, { recursive: true });
  sh(shop, 'worktree', 'add', '-q', '-b', 'devos/aa0001', wt); writeFileSync(`${wt}/a.txt`, 'one\ntwo\n');
  db.prepare("insert into tasks (id, project, prompt, status, branch, worktree, base_branch, created_at, updated_at) values ('aa0001', 'shop', 'Fix the checkout total when a coupon is used', 'done', 'devos/aa0001', ?, 'main', ?, ?)").run(wt, now(), now());
}
startWaiting();
let last = '';
subscribe(() => { const i = waitingView().install, s = i ? i.apps.map(a => `${a.app}: ${a.state}${a.error ? ` (${a.error})` : ''}`).join(', ') : 'nothing to install'; if (s !== last) { last = s; console.log(`${now().slice(11, 19)} ${s}`); } });
makeServer(token()).listen(8798, '127.0.0.1', () => console.log(`up. Mac: devos://pair?host=127.0.0.1&port=8798&token=${token()}\nemulator: devos://pair?host=10.0.2.2&port=8798&token=${token()}`));
