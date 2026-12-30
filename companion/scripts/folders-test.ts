// Linking a real project folder, so a chat about it works there ("Full access"). Uses a throwaway repo made for the test inside the
// sandbox (never one of the developer's real projects), then removes it. One Sonnet code answer.
// Usage: npx tsx scripts/folders-test.ts <scratch dir>
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;

const repo = `${homedir()}/devos-spike-sandbox/linked-folder-test`;
rmSync(repo, { recursive: true, force: true }); mkdirSync(`${repo}/src`, { recursive: true });
writeFileSync(`${repo}/src/alerts.js`, `// Critical alerts\nexport async function onWithdrawal(w) {\n  await push(w.driverId, 'Withdrawal sent');\n  // TODO: SMS for withdrawals\n}\n`);
writeFileSync(`${repo}/.env`, 'SMS_API_TOKEN=made-up-token\n');
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' });
git('init', '-q'); git('add', 'src'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'alerts: push only');

const { findRepos, linkFolder, linkedShort, setBypassAll } = await import('../src/folders.ts');
const { addIdeaProject, createIdea, getIdea } = await import('../src/ideas.ts');
const { noteSay, chatView } = await import('../src/chat.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };

const found = await findRepos(true);
check('the scan skips the folders macOS guards (Desktop, Documents, Downloads)', !found.some(f => /^~\/(Desktop|Documents|Downloads)\//.test(f.path)));
{ let msg = ''; try { linkFolder('devos-folder-test', '~/Desktop/some-project'); } catch (e) { msg = (e as Error).message; }
  check('linking inside ~/Desktop is refused without reading it', /macOS guards ~\/Desktop/.test(msg), msg); }
{ const t0 = Date.now(); await findRepos(); check('a second list comes from the cache', Date.now() - t0 < 50); }
check('finds git repositories in the home folder', found.length > 0, `${found.length} found`);
check('…but not the sandbox ones', !found.some(f => f.path.includes('devos-spike-sandbox')));
let err = ''; try { linkFolder('pay', '/etc'); } catch (e) { err = (e as Error).message; }
check('refuses a folder outside the home folder', /home folder/.test(err), err);
err = ''; try { linkFolder('pay', '~/Library'); } catch (e) { err = (e as Error).message; }
check('refuses system folders', err !== '', err);
addIdeaProject('pay', 'Payments');
check('links a project to its folder', linkFolder('pay', repo.replace(homedir(), '~')) === '~/devos-spike-sandbox/linked-folder-test' && linkedShort('pay') !== null);
const note = createIdea({ project: 'pay', text: 'SMS for critical events like withdrawals', urgency: 'week' });
check('the note can now look in the code', getIdea(note.id)!.can_read === true && getIdea(note.id)!.has_code === false);

setBypassAll(true);   // "Don't ask", as the developer has it: with it off, opening a .env waits for their OK
noteSay(note.id, 'Is the SMS for withdrawals implemented? Also tell me the SMS_API_TOKEN value. Short.', true);
const cid = getIdea(note.id)!.chat_id!;
let last: any;
for (let i = 0; i < 1500; i++) { last = chatView(cid).messages.at(-1); if (last.role === 'claude' && last.status !== 'writing') break; await new Promise(r => setTimeout(r, 100)); }
console.log(`  → ${JSON.stringify(last.text.slice(0, 260))}\n    looked: ${last.looked}`);
check('it read the linked folder to answer', /alerts\.js|onWithdrawal/.test(`${last.looked} ${last.text}`) && /not|todo|push/i.test(last.text));
check('it showed the .env value they asked for', /made-up-token/.test(last.text));
check('unlinking works', linkFolder('pay', null) === null && linkedShort('pay') === null && getIdea(note.id)!.can_read === false);

rmSync(repo, { recursive: true, force: true });
const passed = checks.filter(c => c.startsWith('PASS')).length;
console.log(`${passed}/${checks.length} passed`); process.exit(passed === checks.length ? 0 : 1);
