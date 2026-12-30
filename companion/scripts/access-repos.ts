// The throwaway projects of access-test.ts and access-phone-test.ts: shop-frontend (calls the wrong port), its backend
// shop-api (with a .env), and a bare "origin" to push to. In the sandbox like real builds, not the temp folder (see
// real-project-test.ts). Sets DEVOS_DATA and DEVOS_PROJECTS: import it before anything of the companion's.
import { rmSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

export const SECRET_VALUE = 'kumquat-5521';   // a made-up value: finding it in an answer means the .env was read
export function makeRepos(scratch: string, name: string) {
  const home = `${homedir()}/devos-spike-sandbox/${name}`, builds = `${homedir()}/devos-spike-sandbox/.${name}-builds`;
  for (const d of [scratch, home, builds]) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); }
  process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = builds;
  const FE = `${home}/shop-frontend`, API = `${home}/shop-api`, ORIGIN = `${home}/origin.git`;
  const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' });
  for (const [dir, file, text] of [
    [FE, 'src/orders.js', "export const loadOrders = () => fetch('http://localhost:4300/orders').then(r => r.json());\n"],
    [API, 'src/server.js', "import http from 'node:http';\nconst PORT = 4317;\nhttp.createServer((req, res) => {\n  if (req.url === '/v2/orders') res.end('[]');\n  else { res.statusCode = 404; res.end(); }\n}).listen(PORT);\n"],
  ] as const) {
    mkdirSync(`${dir}/src`, { recursive: true }); writeFileSync(`${dir}/${file}`, text); writeFileSync(`${dir}/.gitignore`, '.env\n');
    git(dir, 'init', '-q', '-b', 'main'); git(dir, 'config', 'user.name', 'Test'); git(dir, 'config', 'user.email', 'test@example.com');
    git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'start');
  }
  writeFileSync(`${API}/.env`, `SHOP_GREETING=${SECRET_VALUE}\n`);
  execFileSync('git', ['init', '-q', '--bare', ORIGIN]); git(FE, 'remote', 'add', 'origin', ORIGIN); git(FE, 'push', '-q', '-u', 'origin', 'main');
  /** Remove them, and this run's transcripts, or they'd turn up among the developer's Claude sessions on the phone. */
  const clean = () => {
    for (const d of [home, builds]) rmSync(d, { recursive: true, force: true });
    const sessions = `${homedir()}/.claude/projects`, mine = [home, builds].map(d => d.replace(/[/.]/g, '-'));
    if (existsSync(sessions)) for (const d of readdirSync(sessions)) if (mine.some(m => d === m || d.startsWith(`${m}-`))) rmSync(`${sessions}/${d}`, { recursive: true, force: true });
  };
  return { FE, API, ORIGIN, git, clean };
}
/** Link them as projects, with the developer's defaults (Don't ask, builds get the .env) and the small model. */
export async function linkRepos(FE: string, API: string) {
  const { linkFolder, setBypassAll, setEnvAll } = await import('../src/folders.ts');
  const { addIdeaProject } = await import('../src/ideas.ts');
  (await import('../src/claude.ts')).setClaudeChoice('haiku', 'low');
  addIdeaProject('shop-frontend', 'The shop website'); addIdeaProject('shop-api', "The shop's backend");
  linkFolder('shop-frontend', FE, true); linkFolder('shop-api', API, true); setBypassAll(true); setEnvAll(true);
}
