// Requests to the developer while a task works (needs.ts): what only they can do, a value for .env, a short answer.
// A throwaway database and a throwaway git repository. No Claude at all.
// Usage: npx tsx scripts/needs-test.ts <scratch dir>
import { rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true });
const repo = `${scratch}/projects/shop-api`; mkdirSync(repo, { recursive: true });
execFileSync('git', ['init', '-q', repo]);
writeFileSync(`${repo}/.env`, 'PORT=3000\nexport OLD_KEY=abc\n');
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
process.env.DEVOS_CLAUDE_PROJECTS = `${scratch}/claude-projects`;

const { addNeed, answerNeed, needsOf, openNeeds, undelivered, deliverHook, listNeeds } = await import('../src/needs.ts');
const { db, now } = await import('../src/db.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const throws = (f: () => unknown) => { try { f(); return ''; } catch (e) { return (e as Error).message; } };
const T = 'aaaa1111';   // a session in the developer's own folder, as the phone's "Your folder"
db.prepare(`insert into tasks (id, project, prompt, status, branch, created_at, updated_at, folder) values (?, 'shop-api', 'x', 'running', null, ?, ?, ?)`)
  .run(T, now(), now(), repo);

// ---- Claude asks ----
const phone = addNeed(T, { kind: 'do', title: 'Connect your phone for wireless debugging', steps: '1. Settings → Developer options → Wireless debugging: on' });
const db1 = addNeed(T, { kind: 'env', title: 'MongoDB connection string', steps: '1. Atlas → Connect → Drivers', env_name: 'MONGODB_URI' });
const who = addNeed(T, { kind: 'info', title: 'Which test account should I use?', steps: '' });
check('three requests are open, and the phone lists them', openNeeds(T).length === 3 && listNeeds().filter(n => n.task_id === T).length === 3);
check('asking for the same thing again is the same request', addNeed(T, { kind: 'do', title: 'connect your phone for wireless debugging', steps: '' }).id === phone.id
  && addNeed(T, { kind: 'env', title: 'Mongo URL', env_name: 'MONGODB_URI' }).id === db1.id);
check('a variable needs a proper name and a .env file at the top', /variable name/.test(throws(() => addNeed(T, { kind: 'env', title: 'x', env_name: 'BAD NAME' })))
  && /\.env file/.test(throws(() => addNeed(T, { kind: 'env', title: 'y', env_name: 'X', env_file: '../secrets' }))));
check('nothing to tell Claude yet', undelivered(T) === '');

// ---- The developer answers ----
answerNeed(phone.id, { action: 'done', note: 'paired, port 38493' });
const SECRET = 'mongodb+srv://shop:s3cr3t pass@cluster0.example.net/shop';
answerNeed(db1.id, { action: 'value', value: SECRET });
const env = readFileSync(`${repo}/.env`, 'utf8');
check('the value goes into .env, quoted, with the other lines kept', env.includes(`MONGODB_URI="${SECRET}"`) && env.includes('PORT=3000') && env.includes('export OLD_KEY=abc'));
let ignored = true; try { execFileSync('git', ['-C', repo, 'check-ignore', '-q', '.env']); } catch { ignored = false; }
check('…and git will never commit it (kept out locally, the project files untouched)', ignored && !existsSync(`${repo}/.gitignore`));
const stored = JSON.stringify(db.prepare('select * from task_needs').all()) + JSON.stringify(db.prepare('select * from events').all());
check('the value is stored nowhere else: not in the requests, not in the events', !stored.includes('s3cr3t'));
const hook = await deliverHook(T, 'PostToolUse')() as any;
const told = hook.hookSpecificOutput?.additionalContext ?? '';
check("Claude's next step tells it what's done", hook.hookSpecificOutput?.hookEventName === 'PostToolUse' && /done\. They said: "paired, port 38493"/.test(told)
  && /MONGODB_URI is now set in \.env/.test(told) && /1 of your requests still open/.test(told), told.split('\n')[1]);
check('…without the value', !told.includes('s3cr3t'));
check('…and only once', JSON.stringify(await deliverHook(T, 'Stop')()) === '{}');
check('a short answer needs words', /type your answer/.test(throws(() => answerNeed(who.id, { action: 'answer', note: ' ' }))));
answerNeed(who.id, { action: 'answer', note: 'qa@shop.test' });
const stop = await deliverHook(T, 'Stop')() as any;
check('an answer that comes while Claude is about to stop is given to it then', stop.hookSpecificOutput?.hookEventName === 'Stop' && /qa@shop\.test/.test(stop.hookSpecificOutput.additionalContext));
check('an answered request can\'t be answered again', /already answered/.test(throws(() => answerNeed(who.id, { action: 'answer', note: 'x' }))));

// ---- A variable they added themselves, and one they can't give ----
const key = addNeed(T, { kind: 'env', title: 'Maps API key', env_name: 'MAPS_KEY', env_file: '.env.local' });
check('"I added it" is checked: refused while it isn\'t there', /isn't in \.env\.local yet/.test(throws(() => answerNeed(key.id, { action: 'added' }))));
writeFileSync(`${repo}/.env.local`, 'MAPS_KEY=AIzaFAKE\n');
check('…and accepted once it is', answerNeed(key.id, { action: 'added' }).status === 'done');
const pay = addNeed(T, { kind: 'do', title: 'Create a Stripe test account', steps: '' });
answerNeed(pay.id, { action: 'skip', note: 'no Stripe here, use the mock' });
check("\"Can't\" tells Claude to work around it", /can't do this one\. They said: "no Stripe here, use the mock"/.test(undelivered(T)));

// ---- A build in its own copy: the value also goes to the project's checkout ----
const wt = `${scratch}/worktrees/shop-api-bbbb2222`;
execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init'], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'devos/bbbb2222', wt]);
db.prepare(`insert into tasks (id, project, prompt, status, branch, worktree, created_at, updated_at) values ('bbbb2222', 'shop-api', 'x', 'running', 'devos/bbbb2222', ?, ?, ?)`).run(wt, now(), now());
const redis = addNeed('bbbb2222', { kind: 'env', title: 'Redis URL', env_name: 'REDIS_URL' });
answerNeed(redis.id, { action: 'value', value: 'redis://localhost:6379' });
let wtIgnored = true; try { execFileSync('git', ['-C', wt, 'check-ignore', '-q', '.env']); } catch { wtIgnored = false; }
check("a build's value lands in its copy and in your checkout, kept out of git in both",
  /REDIS_URL=redis:\/\/localhost:6379/.test(readFileSync(`${wt}/.env`, 'utf8')) && /REDIS_URL=/.test(readFileSync(`${repo}/.env`, 'utf8')) && wtIgnored);
execFileSync('git', ['-C', wt, 'add', '-A']);
check('…so committing the build leaves it out', !execFileSync('git', ['-C', wt, 'status', '--porcelain'], { encoding: 'utf8' }).includes('.env'));

// ---- A run that finished while a request was still open ----
const W = 'cccc3333';
db.prepare(`insert into tasks (id, project, prompt, status, branch, created_at, updated_at, folder, session_id) values (?, 'shop-api', 'x', 'waiting_you', null, ?, ?, ?, 's-1')`).run(W, now(), now(), repo);
const a1 = addNeed(W, { kind: 'do', title: 'Seed the database', steps: '' }), a2 = addNeed(W, { kind: 'do', title: 'Turn on the emulator', steps: '' });
answerNeed(a1.id, { action: 'done' });
await new Promise(r => setTimeout(r, 300));
check('a waiting task stays waiting while something is still open', (db.prepare('select status from tasks where id = ?').get(W) as any).status === 'waiting_you');
console.log("(carrying on after the last answer is checked with Claude, through the companion)");

const failed = checks.filter(c => c.startsWith('FAIL')).length;
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
