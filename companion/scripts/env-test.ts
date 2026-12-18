// "Builds get your .env": copied into a build's copy, kept out of its commits, taken out when the switch is off.
// Usage: npx tsx scripts/env-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const root = process.argv[2]; if (!root) throw new Error('scratch dir required');
rmSync(root, { recursive: true, force: true }); mkdirSync(root, { recursive: true });
process.env.DEVOS_DATA = `${root}/data/`; process.env.DEVOS_PROJECTS = `${root}/sandbox`;
const repo = `${root}/sandbox/envdemo`; mkdirSync(repo, { recursive: true });
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
git(repo, 'init', '-q', '-b', 'main'); writeFileSync(`${repo}/app.js`, 'x'); writeFileSync(`${repo}/.env`, 'DB_CONN=secret'); writeFileSync(`${repo}/.env.example`, 'DB_CONN=');
mkdirSync(`${repo}/phone/android/app`, { recursive: true }); writeFileSync(`${repo}/phone/android/app/google-services.json`, '{"key":"x"}');
writeFileSync(`${repo}/.gitignore`, '.env\ngoogle-services.json\n'); git(repo, 'add', '.gitignore');
git(repo, 'add', 'app.js', '.env.example'); git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
const { db } = await import('../src/db.ts');
const { syncEnv, REAL, REAL_WITH_ENV, showsSecret } = await import('../src/agent.ts');
const { setEnvOn, envOn, setEnvAll } = await import('../src/folders.ts');
db.prepare("insert or replace into projects (name, description, updated_at, kind) values ('envdemo', '', '2026', 'repo')").run();
const wt = `${root}/wt`; git(repo, 'worktree', 'add', '-q', '-b', 'devos/t1', wt);
const results: string[] = []; const check = (n: string, ok: boolean, d = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`);

syncEnv('envdemo', wt);
check('off by default: no .env in the build', !envOn('envdemo') && !existsSync(`${wt}/.env`));
setEnvOn('envdemo', true); syncEnv('envdemo', wt);
check('on: the .env is copied in', existsSync(`${wt}/.env`));
check('…readable by this user only', (statSync(`${wt}/.env`).mode & 0o777) === 0o600);
check('untracked config deeper in the project comes too (google-services.json)', existsSync(`${wt}/phone/android/app/google-services.json`));
check('using it passes (copy, build)', !showsSecret('cp phone/android/app/google-services.json build/') && !showsSecret('flutter build apk --release'));
check('showing it still asks (cat, grep)', showsSecret('cat .env') && showsSecret('grep KEY google-services.json'));
git(wt, 'add', '-A');
check('…and never committed', !git(wt, 'diff', '--cached', '--name-only').includes('.env'), git(wt, 'diff', '--cached', '--name-only').trim());
check('the build is told it has the .env and must not write to production unasked', REAL_WITH_ENV !== REAL && REAL_WITH_ENV.includes('explicit') && !REAL_WITH_ENV.includes('are not in\n  this copy'));
setEnvOn('envdemo', false); syncEnv('envdemo', wt);
check('off again: the copies are removed', !existsSync(`${wt}/.env`) && !existsSync(`${wt}/phone/android/app/google-services.json`));
setEnvAll(true);
check('"all projects" makes it the default', envOn('envdemo') && envOn('a-project-linked-later'));
setEnvOn('envdemo', false);
check("…and a project's own switch still turns it off", !envOn('envdemo') && envOn('a-project-linked-later'));
setEnvAll(false);
check('all off again', !envOn('envdemo') && !envOn('a-project-linked-later'));

console.log(results.join('\n')); const failed = results.filter(x => x.startsWith('FAIL')).length;
console.log(`\n${results.length - failed}/${results.length} passed`); process.exit(failed ? 1 : 0);
