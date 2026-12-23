// Git status of projects from the phone (git.ts): where a project's code is, what git says there, and what chats and the
// project's page are told. A made-up home folder with throwaway repos: never the developer's folders or sessions.
// Without --claude: no Claude at all. With --claude: three short Haiku replies in quick chats (no access to the code).
// Usage: npx tsx scripts/git-test.ts <scratch dir> [--claude]
import { rmSync, mkdirSync, writeFileSync, chmodSync, renameSync, existsSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
if (!process.argv[2]) throw new Error('scratch dir required');
const withClaude = process.argv.includes('--claude');
mkdirSync(process.argv[2], { recursive: true }); const scratch = realpathSync(process.argv[2]);
if (existsSync(`${scratch}/home/Downloads`)) chmodSync(`${scratch}/home/Downloads`, 0o755);
rmSync(`${scratch}/home`, { recursive: true, force: true }); rmSync(`${scratch}/data`, { recursive: true, force: true });
const realHome = homedir(), home = `${scratch}/home`; mkdirSync(`${home}/sandbox`, { recursive: true });
process.env.DEVOS_CLAUDE ??= `${realHome}/.local/bin/claude`;
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${home}/sandbox`;
process.env.HOME = home;   // the modules below take this as the home folder; put back before Claude runs (its login needs the real one)

const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const commit = (dir: string, file: string, msg: string) => { writeFileSync(`${dir}/${file}`, `${msg}\n`); git(dir, 'add', file); git(dir, 'commit', '-qm', msg); };
const repo = (dir: string) => { mkdirSync(dir, { recursive: true }); git(dir, 'init', '-q', '-b', 'main'); commit(dir, 'a.js', 'start'); return dir; };

// shop-server: pushed to a remote, then two commits that weren't, on two branches; one more by a DevOS build
const shop = repo(`${home}/shop-server`), remote = `${home}/remote.git`;
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
git(shop, 'remote', 'add', 'origin', remote); git(shop, 'push', '-q', '-u', 'origin', 'main');
git(shop, 'checkout', '-q', '-b', 'release/1.2'); commit(shop, 'b.js', 'Refund button for riders');
git(shop, 'checkout', '-q', '-b', 'devos/abcd1234', 'main'); commit(shop, 'x.js', 'devos: a build');
git(shop, 'checkout', '-q', '-b', 'seats', 'main'); git(shop, 'push', '-q', '-u', 'origin', 'seats'); git(shop, 'push', '-q', 'origin', '--delete', 'seats');   // its remote branch is gone
commit(shop, 'c.js', 'Seat map redesign');
writeFileSync(`${shop}/a.js`, 'changed\n'); writeFileSync(`${shop}/new.js`, 'new\n');
// rider-app: in ~/Downloads, closed to DevOS. rider_flutter: no git. notes-app: linked nowhere, no remote.
repo(`${home}/Downloads/split 2/rider-app`); repo(`${home}/Downloads/split/rider-app`);
mkdirSync(`${home}/rider_flutter/lib`, { recursive: true }); writeFileSync(`${home}/rider_flutter/lib/next_stop.dart`, '// the next stop button\n');
repo(`${home}/Code/notes-app`);
chmodSync(`${home}/Downloads`, 0o000);   // anything that tries to read there fails, as under macOS

const { db } = await import('../src/db.ts');
await import('../src/threads.ts');
const { linkFolder } = await import('../src/folders.ts');
const { gitState, parseStatus } = await import('../src/sessions.ts');
const { whereIs, projectGit, namedIn, withGit, gitNote, readGit } = await import('../src/git.ts');
const { addIdeaProject, createIdea, getIdea } = await import('../src/ideas.ts');
const { noteSay, chatView, howToBuild } = await import('../src/chat.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const refused = (f: () => unknown) => { try { f(); return ''; } catch (e) { return (e as Error).message; } };
const thread = (id: string, project: string, cwd: string, at: string) => db.prepare("insert into threads (id, project, cwd, title, status, first_at, last_at) values (?, ?, ?, 't', 'open', ?, ?)").run(id, project, cwd, at, at);

for (const p of ['shop-server', 'rider-app', 'rider-flutter', 'notes-app', 'lost-app']) addIdeaProject(p);
thread('t1', 'rider-app', `${home}/Downloads/split 2/rider-app`, '2026-12-01T10:00:00Z');
thread('t2', 'rider-app', `${home}/Downloads/split/rider-app/dist`, '2026-12-20T10:00:00Z');
thread('t3', 'rider-flutter', `${home}/rider_flutter/lib`, '2026-12-15T10:00:00Z');
linkFolder('shop-server', shop, true);

// ---- Reading git ----
check('a branch with dots keeps its name', parseStatus('## release/1.2...origin/release/1.2 [ahead 1, behind 2]\n M a').branch === 'release/1.2' && parseStatus('## release/1.2...origin/release/1.2 [ahead 1, behind 2]').behind === 2);
check('a detached HEAD and a new repo are read', parseStatus('## HEAD (no branch)').branch === 'HEAD' && parseStatus('## No commits yet on main').branch === 'main');
{ const g = await gitState(shop); check('the threads\' git state still works', g?.branch === 'seats' && g.changed === 2 && g.root === shop, JSON.stringify(g)); }
const g = (await readGit(shop))!;
check('uncommitted files', g.changed === 2 && g.files.includes(' M a.js') && g.files.includes('?? new.js'), g.files.join(', '));
check('commits on no remote, on every branch, even when the remote branch is gone', g.unpushed_total === 2 && g.unpushed.some(c => c.branch === 'release/1.2' && c.subject === 'Refund button for riders') && g.unpushed.some(c => c.branch === 'seats' && c.subject === 'Seat map redesign'), JSON.stringify(g.unpushed));
check("a DevOS build's own branch isn't counted", !g.unpushed.some(c => /devos/.test(c.branch + c.subject)));
{ const e = `${home}/empty`; mkdirSync(e); git(e, 'init', '-q', '-b', 'main'); const x = await readGit(e); check('a repository with no commits yet', x?.branch === 'main' && x.unpushed_total === 0 && x.last_commit === null, JSON.stringify(x)); }

// ---- Where the code is ----
check('a linked project: its folder', whereIs('shop-server')?.folder === shop && whereIs('shop-server')?.blocked === null);
check('in ~/Downloads: known from the newest session, never opened', JSON.stringify(whereIs('rider-app')) === JSON.stringify({ folder: `${home}/Downloads/split/rider-app`, linked: false, blocked: 'guarded' }), JSON.stringify(whereIs('rider-app')));
check('a folder without git is found and said so', whereIs('rider-flutter')?.folder === `${home}/rider_flutter` && whereIs('rider-flutter')?.blocked === 'no_git');
check('a folder with its name in ~/Code is found', whereIs('notes-app')?.folder === `${home}/Code/notes-app` && whereIs('notes-app')?.blocked === null);
check('no idea: null', whereIs('lost-app') === null && whereIs('general') === null);

// ---- The project's page ----
{ const p = await projectGit('shop-server'); check('page: git of a linked project', p.linked && p.git?.branch === 'seats' && p.why === null); }
{ const p = await projectGit('rider-app'); check('page: why ~/Downloads can\'t be read, and the command that moves it out', p.git === null && /macOS keeps/.test(p.why!) && p.fix === 'mv ~/Downloads/split/rider-app ~/rider-app', `${p.why} → ${p.fix}`); }
{ const p = await projectGit('notes-app'); check('page: git of a folder that isn\'t linked yet', !p.linked && p.git?.remote === false && /not linked yet/.test(p.why!), p.why!); }
check('page: nothing known', JSON.stringify(await projectGit('lost-app')) === JSON.stringify({ folder: null, linked: false, blocked: null, why: null, fix: null, git: null }));

// ---- Linking a folder without git ----
check('tasks can\'t work without git', /isn't a git repository/.test(refused(() => linkFolder('rider-flutter', '~/rider_flutter', true))));
check('…but Claude can read it once linked', linkFolder('rider-flutter', '~/rider_flutter') === '~/rider_flutter' && whereIs('rider-flutter')?.linked === true);
check('~/Downloads is still refused', /macOS guards ~\/Downloads/.test(refused(() => linkFolder('rider-app', '~/Downloads/split/rider-app'))));

// ---- What chats are told ----
check('projects are recognised as said, longest first', JSON.stringify(namedIn('is the shop server pushed? and rider_flutter')) === JSON.stringify(['rider-flutter', 'shop-server']), JSON.stringify(namedIn('is the shop server pushed? and rider_flutter')));
const told = (project: string | null, said: string, names = true) => withGit(project, [said], async () => gitNote(names));
{ const t = await told('shop-server', "what haven't I pushed?"); console.log(t); check('a chat gets its project\'s git', /on seats, 2 uncommitted files, 2 commits not pushed/.test(t) && /Seat map redesign/.test(t)); }
check('a chat about no project gets the ones it names', /Refund button/.test(await told(null, 'check git status in shop server')));
check('…and nothing when it names none', await told(null, 'good morning') === '');
{ const t = await told('rider-app', 'git status, and match the button in rider-flutter'); console.log(t); check('in ~/Downloads: where it is and how to move it; the other project too', /mv ~\/Downloads\/split\/rider-app ~\/rider-app/.test(t) && /rider_flutter isn't a git repository/.test(t)); }
{ const t = await told('shop-server', 'pushed?', false); check('for Gemini: counts, no file names or commit titles', /2 commits not pushed/.test(t) && !/Seat map|a\.js/.test(t)); }
check('two chats at once don\'t mix', (await Promise.all([told('shop-server', 'x'), told('notes-app', 'x')])).every((t, i) => /shop-server/.test(t) === (i === 0) && /notes-app/.test(t) === (i === 1)));
{ const i = createIdea({ project: 'rider-app', text: 'Seat design', urgency: 'week' }); const h = howToBuild(getIdea(i.id), undefined); check('"build it" there says why it can\'t, not "no code on this Mac"', /can't be built from here yet/.test(h) && /~\/Downloads\/split\/rider-app/.test(h) && !/no code/.test(h), h); }

if (withClaude) {
  process.env.HOME = realHome;
  db.prepare("insert into settings (key, value) values ('claude_model', 'haiku')").run();
  const ask = async (project: string, text: string) => {
    const i = createIdea({ project, text, urgency: 'week' }), t0 = Date.now(); noteSay(i.id, text);
    for (let k = 0; k < 900; k++) { const m = chatView(getIdea(i.id)!.chat_id!).messages.at(-1)!; if (m.role === 'claude' && m.status !== 'writing') { console.log(`  → (${Date.now() - t0} ms) ${JSON.stringify(m.text)}`); return m.text; } await new Promise(r => setTimeout(r, 100)); }
    throw new Error('no answer in 90 s');
  };
  { const t0 = Date.now(); await told('shop-server', 'x'); console.log(`  reading git before a reply: ${Date.now() - t0} ms`); }
  const [a, b, c] = await Promise.all([ask('shop-server', 'Which features have I built here that I haven\'t pushed yet?'),
    ask('rider-app', 'Check the git status for me.'), ask('general', 'Is everything in the shop server committed?')]);
  check('Claude: a quick chat says what isn\'t pushed', /seat/i.test(a) && /refund/i.test(a) && !/can't (check|see|read)[^.]{0,40}\bgit\b/i.test(a));   // "can't see what's in a.js" is true there
  check('Claude: in ~/Downloads, it says where the code is and how to move it', /Downloads/.test(b) && /mv |move/i.test(b) && !/no code on/i.test(b));
  check('Claude: a chat in "general" answers for the project it names', /uncommitted|not committed|2 files|a\.js/i.test(c));
}

chmodSync(`${home}/Downloads`, 0o755);
mkdirSync(`${home}/moved`); renameSync(`${home}/Downloads/split/rider-app`, `${home}/rider-app`);
check('moved out of ~/Downloads: found in its new place at once', whereIs('rider-app')?.folder === `${home}/rider-app` && whereIs('rider-app')?.blocked === null);
rmSync(home, { recursive: true, force: true });
const passed = checks.filter(c => c.startsWith('PASS')).length;
console.log(`${passed}/${checks.length} passed`); process.exit(passed === checks.length ? 0 : 1);
