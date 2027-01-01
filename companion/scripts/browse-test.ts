// "Folder on your Mac" (folders.ts): looking through folders, a typed path, and making a project of one, also inside
// Downloads. A made-up home folder, so macOS asks nothing and none of the developer's folders are touched. No Claude calls.
// Usage: npx tsx scripts/browse-test.ts <scratch dir>
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
if (process.argv[3] !== 'again') { rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/home`, { recursive: true }); mkdirSync(`${scratch}/projects`); }
const home = realpathSync(`${scratch}/home`);
process.env.HOME = home; process.env.DEVOS_DATA = `${realpathSync(scratch)}/data/`; process.env.DEVOS_PROJECTS = `${realpathSync(scratch)}/projects`;

const repo = (p: string) => { mkdirSync(`${home}/${p}`, { recursive: true }); execFileSync('git', ['-C', `${home}/${p}`, 'init', '-q']); };
if (process.argv[3] !== 'again') { repo('Downloads/split/rider-app'); repo('Downloads/split 2/rider-app'); repo('work/clients/acme/shop');
mkdirSync(`${home}/notes-only`); mkdirSync(`${home}/.ssh`); writeFileSync(`${home}/notes-only/a.txt`, 'a');
}

await import('../src/ideas.ts');   // it adds a column the projects table needs, as in the companion
const { browseFolders, addFolder, linkedFolder, closedToAssess, guardedTop } = await import('../src/folders.ts');
let failed = 0;
const check = (n: string, ok: boolean, d = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d && !ok ? ` (${d})` : ''}`); };
const refused = async (f: () => Promise<unknown>) => f().then(() => '', (e: Error) => e.message);

if (process.argv[3] !== 'again') {
  const top = await browseFolders('');
  check('the home folder lists its folders, not the hidden ones', top.folders.map(f => f.name).join() === 'Downloads,notes-only,work', top.folders.map(f => f.name).join());
  check('the home folder itself is not a project', !top.usable && top.parent === null);
  check('Downloads is closed until something in it is picked', guardedTop(`${home}/Downloads/split`) === 'Downloads');
  const dl = await browseFolders('~/Downloads');
  check('opening it lists what is in it', dl.folders.map(f => f.name).join() === 'split,split 2' && !dl.usable);
  check('a path pasted from a terminal', (await browseFolders(`${home}/Downloads/split\\ 2/rider-app`)).git);
  check('a quoted path', (await browseFolders("'~/Downloads/split 2'")).path === '~/Downloads/split 2');
  const one = await addFolder('~/Downloads/split/rider-app');
  check('a folder in Downloads becomes a project that takes tasks', one.project === 'rider-app' && one.works, JSON.stringify(one));
  const two = await addFolder('~/Downloads/split 2/rider-app');
  check('another folder of the same name gets its own project', two.project === 'rider-app-2', two.project);
  check('the same folder again is the same project', (await addFolder('~/Downloads/split/rider-app')).project === 'rider-app');
  check('a deep folder', (await addFolder('~/work/clients/acme/shop')).project === 'shop');
  const plain = await addFolder('~/notes-only');
  check('without git: a project, no tasks', plain.project === 'notes-only' && !plain.works);
  check("a project's folder in Downloads can be assessed", closedToAssess(home, '~/Downloads/split/rider-app/a.ts') === null);
  check('the rest of Downloads cannot', !!closedToAssess(home, '~/Downloads/other.txt'));
  check('outside the home folder is refused', /home folder/.test(await refused(() => browseFolders('/etc'))));
  check('hidden folders are refused', /hidden/.test(await refused(() => browseFolders('~/.ssh'))));
  check('a file is refused', /file/.test(await refused(() => browseFolders('~/notes-only/a.txt'))));
  check('a missing folder says so', /no folder/.test(await refused(() => browseFolders('~/nope'))));
  check('Downloads itself is not a project', /own folder/.test(await refused(() => addFolder('~/Downloads'))));
  mkdirSync(`${home}/Desktop/x`, { recursive: true }); chmodSync(`${home}/Desktop`, 0o000);
  check('refused by macOS: says where to allow it', /System Settings/.test(await refused(() => browseFolders('~/Desktop/x'))));
  chmodSync(`${home}/Desktop`, 0o755);
} else {
  check('after a restart the project in Downloads is still there', linkedFolder('rider-app') === `${home}/Downloads/split/rider-app`);
}
process.exit(failed ? 1 : 0);
