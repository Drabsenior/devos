// "Install" for the developer's other Flutter apps (asked 2026-12-31: all of them, not only DevOS; ADR 0029): the app is
// built from its folder, or from a build's copy of it, and put on the phone over wireless debugging (phoneput.ts), over the
// one that is there. When the Mac can't reach the phone, the phone can fetch it and Android asks. One app at a time.
import { createHash, randomBytes } from 'node:crypto';
import { constants, copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DIR, PHONE_APP, flutterBuild, phoneAbi } from './apps.ts';
import { now } from './db.ts';
import { notify } from './push.ts';
import { MINE, device, flutterFolder, packageOf, phoneRun } from './phonerun.ts';
import { linkedAbi, putOnPhone } from './phoneput.ts';

/** queued, building, installing, then: done, ready (the phone can fetch it; `message` says why the Mac couldn't), failed. */
export type AppInstall = { id: string; project: string | null; task_id: string | null; folder: string; package: string; state: 'queued' | 'building' | 'installing' | 'done' | 'ready' | 'failed';
  message: string | null; size: number | null; at: string; guest?: string | null };   // guest: onto somebody else's phone (guest.ts), whose
type Job = AppInstall & { sha256?: string };
let jobs: Job[] = [], working = false;   // the newest first; one for each folder
const KEEP = 5;
const fileOf = (j: { id: string }) => `${DIR}app-${j.id}.apk`;
const over = (j: Job) => ['done', 'ready', 'failed'].includes(j.state);
export const appInstalls = (): AppInstall[] => jobs.map(({ sha256: _, ...j }) => j);

// Their list is in memory: files from before a restart have nothing that offers them.
try { for (const f of readdirSync(DIR)) if (/^app-[0-9a-f]{8}\.apk$/.test(f)) rmSync(join(DIR, f), { force: true }); } catch {}

/** Build it and put it on the phone. Returns at once: `appInstalls` says how it goes. */
export function installApp(o: { project?: string; task_id?: string; folder?: string; guest?: boolean }): AppInstall {
  const guest = o.guest ? device(true).name : null;
  const { folder, project, task_id } = flutterFolder(o);
  const pkg = packageOf(folder);
  if (!pkg) throw new Error("DevOS can't tell which app that is: its build.gradle has no applicationId");
  if (pkg === PHONE_APP) throw new Error("that's DevOS's own phone app: it's installed from Waiting for you");
  const run = phoneRun();
  if (run?.package === pkg && !!run.guest === !!guest && !['stopped', 'failed'].includes(run.state)) throw new Error('it runs from here with hot reload now: stop it first');
  const was = jobs.find(j => j.folder === folder && !!j.guest === !!guest);
  if (was?.state === 'queued') return was;   // its turn is still to come, with the code as it is then
  if (was && over(was)) drop(was);
  const j: Job = { id: randomBytes(4).toString('hex'), project, task_id, folder, package: pkg, state: 'queued', message: null, size: null, at: now(), guest };
  jobs = [j, ...jobs];
  for (const old of jobs.filter(over).slice(KEEP)) drop(old);
  void work();
  return j;
}
function drop(j: Job) { jobs = jobs.filter(x => x !== j); rmSync(fileOf(j), { force: true }); }

async function work() {
  if (working) return;
  working = true;
  try { for (let j; (j = jobs.findLast(x => x.state === 'queued'));) await one(j); } finally { working = false; }
}

async function one(j: Job) {
  const name = j.project ?? 'app';
  const set = (state: Job['state'], message: string | null = null) => { j.state = state; j.message = message; j.at = now(); };
  for (const old of jobs.filter(x => x !== j && x.folder === j.folder && !!x.guest === !!j.guest && over(x))) drop(old);
  try {
    set('building');
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    const abi = j.guest ? await linkedAbi(device(true)) : await linkedAbi() ?? phoneAbi(), from = Date.now();
    await flutterBuild(j.folder, ['build', 'apk', '--release', ...(abi ? [`--target-platform=${abi}`] : [])], `${DIR}app.log`, l => { j.message = l; });
    const made = join(j.folder, 'build/app/outputs/flutter-apk/app-release.apk');
    // Not one left from an earlier build: this one may have made another file (flavours).
    if (!existsSync(made) || statSync(made).mtimeMs < from - 2000) throw new Error('the build made no app-release.apk');
    copyFileSync(made, fileOf(j), constants.COPYFILE_FICLONE);   // a later build in the folder must not change what is being sent
    const h = createHash('sha256'); for await (const c of createReadStream(fileOf(j))) h.update(c as Buffer);
    j.sha256 = h.digest('hex'); j.size = statSync(fileOf(j)).size;
  } catch (e) { set('failed', `It couldn't be built: ${(e as Error).message}`); return tell(`The new ${name} couldn't be built.`, true); }
  await put(j);
}

async function put(j: Job) {
  const name = j.project ?? 'app';
  j.state = 'installing'; j.message = null;
  let on = MINE; if (j.guest) try { on = device(true); } catch (e) { j.state = 'failed'; j.message = (e as Error).message; return; }
  const r = await putOnPhone({ path: fileOf(j), size: j.size!, sha256: j.sha256! }, j.package, line => { j.message = line; }, on);
  j.at = now();
  if (r.ok) { j.state = 'done'; j.message = null; rmSync(fileOf(j), { force: true }); return tell(`The new ${name} is on ${on.name}.`); }
  if (j.guest) { j.state = 'failed'; j.message = `Built, but not installed: ${r.why}`; return tell(`${name} isn't on ${on.name}: ${r.why}.`, true); }
  j.state = r.download ? 'ready' : 'failed'; j.message = r.why;
  tell(r.download ? `The new ${name} is ready: get it in Run on phone (${r.why}).` : `The new ${name} isn't on your phone: ${r.why}.`, true);
}
const tell = (text: string, needed = false) => void notify('DevOS', text, { screen: 'phone-run' }, 'phone-run', needed ? 'done' : 'quiet').catch(() => {});

/** "Try again" on one that is built: wireless debugging is on now, say. */
export function putAppAgain(id: string): AppInstall {
  const j = jobs.find(x => x.id === id); if (j?.state !== 'ready') throw new Error("that app isn't ready to install any more");
  j.state = 'installing'; j.message = null;
  void put(j);
  return j;
}

/** What the phone fetches itself. */
export function appFile(id: string) {
  const j = jobs.find(x => x.id === id); if (!j?.sha256 || !['ready', 'installing'].includes(j.state) || !existsSync(fileOf(j))) throw new Error("that app isn't there any more: install it again");
  return { path: fileOf(j), size: j.size!, sha256: j.sha256, build: j.sha256.slice(0, 16) };
}
