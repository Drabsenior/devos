// Puts an app on the developer's phone over wireless debugging (asked 2026-12-31: "I thought you're gonna install it …
// instead of just sending the app and manually installing it", ADR 0029). Through the link Run on phone uses (ADR 0017).
// Always over the app that is there, so its data stays: nothing here uninstalls or clears anything. Installs over adb kept
// dropping partway, so the file goes over first and goes on where it stopped; the install itself then takes seconds. It
// closes the app, so it waits while that is recording or being typed in, and opens it again when it was on screen.
import { execFile, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { promisify } from 'node:util';
import { ADB, MINE, sleep, type Device } from './phonerun.ts';

export type AppFile = { path: string; size: number; sha256: string };
/** why: in a sentence without its full stop. download: the phone fetching it itself could still work. */
export type Put = { ok: true } | { ok: false; why: string; download: boolean };

const ms = (name: string, or: number) => Number(process.env[name] ?? or);
const STALL_MS = ms('DEVOS_PUT_STALL_MS', 30_000);     // a link that is up but carries nothing
const PAUSE_MS = ms('DEVOS_PUT_PAUSE_MS', 3_000);      // before trying a dropped link again
const LOOK_MS = ms('DEVOS_PUT_LOOK_MS', 5_000);        // between looks whether the app is still being used
const BUSY_MS = ms('DEVOS_PUT_BUSY_MS', 10 * 60_000);  // how long to wait for that
const TRIES = 4;   // in a row that bring nothing

class Dropped extends Error {}
class Refused extends Error { constructor(m: string, public download: boolean) { super(m); } }

const run = promisify(execFile);
const GONE = /device .*(not found|offline|unauthorized)|no devices|error: closed|protocol fault|connection reset|broken pipe/i;
async function shell(on: Device, cmd: string, timeout = 20_000): Promise<{ ok: boolean; out: string }> {
  try { const r = await run(ADB, ['-s', on.serial, 'shell', cmd], { timeout, maxBuffer: 8 << 20 }); return { ok: true, out: `${r.stdout}${r.stderr}`.trim() }; }
  catch (e) {
    const x = e as { killed?: boolean; stdout?: string; stderr?: string; message: string }, out = `${x.stdout ?? ''}${x.stderr ?? ''}`.trim();
    if (x.killed || GONE.test(out)) throw new Dropped(out || 'no answer');
    return { ok: false, out };
  }
}

/** The processor of the phone that is linked, as Flutter names it. Null: no phone is linked now. */
export async function linkedAbi(on = MINE): Promise<string | null> {
  const abi = await shell(on, 'getprop ro.product.cpu.abi', 5000).then(r => r.out, () => '');
  return ({ 'arm64-v8a': 'android-arm64', 'armeabi-v7a': 'android-arm', x86_64: 'android-x64' } as Record<string, string>)[abi] ?? null;
}

const TMP = '/data/local/tmp';
async function sizeThere(on: Device, file: string) { const r = await shell(on, `stat -c %s ${file} 2>/dev/null || echo 0`); return Number(r.out.split('\n').at(-1)) || 0; }
async function sumOf(on: Device, file: string) { return (await shell(on, `sha256sum ${file}`, 60_000)).out.split(/\s/)[0]; }
/** Is this very file what the phone has installed? */
async function installed(on: Device, pkg: string, f: AppFile) {
  const at = (await shell(on, `pm path ${pkg}`)).out.match(/^package:(\/\S+\/base\.apk)$/m)?.[1];
  return !!at && await sumOf(on, at) === f.sha256;
}

/** Send what is missing of it. Resolves when adb ends: how much arrived is asked afterwards. */
function sendRest(on: Device, f: AppFile, there: string, from: number, at: (bytes: number) => void): Promise<void> {
  return new Promise(done => {
    const p = spawn(ADB, ['-s', on.serial, 'shell', '-T', `cat >> ${there}`], { stdio: ['pipe', 'ignore', 'ignore'] });
    const file = createReadStream(f.path, { start: from }); let sent = from;
    let timer = setTimeout(() => p.kill('SIGKILL'), STALL_MS);
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => p.kill('SIGKILL'), STALL_MS); };
    const end = () => { clearTimeout(timer); file.destroy(); done(); };
    file.on('data', c => { alive(); sent += c.length; at(sent); });
    file.on('error', () => p.kill('SIGKILL'));
    p.stdin!.on('error', () => {});   // adb ended first
    p.on('error', end); p.on('close', end);
    file.pipe(p.stdin!);
  });
}

async function transfer(on: Device, f: AppFile, say: (line: string) => void): Promise<string> {
  const there = `${TMP}/devos-${f.sha256.slice(0, 16)}.apk`;
  await reached(on, () => shell(on, `for f in ${TMP}/devos-*.apk; do [ "$f" = ${there} ] || rm -f "$f"; done`));   // of versions before this one
  for (let idle = 0, damaged = false, have = await reached(on, () => sizeThere(on, there)); ;) {
    if (have >= f.size) {
      if (await reached(on, () => sumOf(on, there)) === f.sha256) return there;
      await reached(on, () => shell(on, `rm -f ${there}`));
      if (damaged) throw new Dropped('it arrived damaged');
      damaged = true; have = 0;
    }
    const before = have; let shown = -1;
    await sendRest(on, f, there, have, n => { const pc = Math.floor(n / f.size * 100); if (pc !== shown) { shown = pc; say(`Sending it to ${on.name}: ${pc}%`); } });
    have = await reached(on, () => sizeThere(on, there));
    idle = have > before ? 0 : idle + 1;
    if (idle >= TRIES) throw new Dropped('it kept dropping');
  }
}

/** Do this on the phone; when the link drops, link again and do it again. */
async function reached<T>(on: Device, f: () => Promise<T>, tries = TRIES): Promise<T> {
  for (let i = 1; ; i++) {
    const no = await on.reach();
    if (!no) try { return await f(); } catch (e) { if (!(e instanceof Dropped) || i >= tries) throw e; }
    else if (i >= tries || on.off()) throw new Dropped(no);
    await sleep(PAUSE_MS);
  }
}

type Use = { front: boolean; doing: 'typing' | 'working' | null };
const UNTIL = { typing: 'you stop typing in it', working: 'it has finished what it is doing (a recording, say)' };
const WAS = { typing: 'you were typing in it', working: 'it was in the middle of something (a recording, say)' };
/** Is the app on screen, and doing something that closing it would cut off: the keyboard is up in it, or it runs in the
 *  foreground, as DevOS does while it records a memo. */
async function use(on: Device, pkg: string): Promise<Use> {
  const { out } = await shell(on, `dumpsys activity activities 2>/dev/null | grep ResumedActivity; echo =; dumpsys input_method 2>/dev/null | grep mInputShown=; echo =; dumpsys activity services ${pkg} 2>/dev/null | grep isForeground=true; echo =`);
  const [top = '', keys = '', service = ''] = out.split(/^=$/m);
  const front = top.includes(` ${pkg}/`);
  return { front, doing: service.includes('isForeground=true') ? 'working' : front && keys.includes('mInputShown=true') ? 'typing' : null };
}

/** What Android said, in words. */
function refusal(out: string, on: Device): Refused {
  const code = out.match(/INSTALL_[A-Z_]+/)?.[0] ?? '';
  const [why, download] = /UPDATE_INCOMPATIBLE|SHARED_USER_INCOMPATIBLE/.test(code) ? [`the one on ${on.name} is signed differently (from a store, or another kind of build), and replacing it would erase its data. DevOS left it as it is`, false]
    : /VERSION_DOWNGRADE/.test(code) ? [`${on.name} has a newer version of it`, false]
    : /INSUFFICIENT_STORAGE/.test(code) ? [`there isn't enough free space on ${on.name}`, false]
    : /OLDER_SDK/.test(code) ? [`the Android on ${on.name} is too old for it`, false]
    : /NO_MATCHING_ABIS/.test(code) ? ["it was built for another kind of processor", false]
    : /USER_RESTRICTED|ABORTED|VERIFICATION/.test(code) ? [`${on.name} didn't allow an install from the Mac (${code})`, true]
    : [`Android refused it: ${(code || out.split('\n').at(-1) || 'no reason given').slice(0, 200)}`, true];
  return new Refused(why as string, download as boolean);
}

async function put(on: Device, f: AppFile, pkg: string, say: (line: string) => void): Promise<void> {
  say(`Reaching ${on.name}`);
  if (await reached(on, () => installed(on, pkg, f), 2)) return;   // not there at all: say so soon, the phone can fetch it
  const there = await transfer(on, f, say);
  const end = Date.now() + BUSY_MS;
  let u: Use;
  while ((u = await reached(on, () => use(on, pkg))).doing) {
    if (Date.now() > end) throw new Refused(WAS[u.doing!], true);
    say(`Waiting until ${UNTIL[u.doing!]}`);
    await sleep(LOOK_MS);
  }
  say(`Installing it on ${on.name}`);
  let r: { ok: boolean; out: string } | null = null;
  try { r = await shell(on, `pm install -r ${there}`, ms('DEVOS_PUT_INSTALL_MS', 180_000)); } catch (e) { if (!(e instanceof Dropped)) throw e; }
  // The link went while Android was at it: what the phone has now tells how it ended.
  if (r ? !/^Success/m.test(r.out) : !await reached(on, async () => { await sleep(PAUSE_MS); return installed(on, pkg, f); })) throw r ? refusal(r.out, on) : new Dropped('the connection dropped during the install');
  // It is installed: neither of these may turn that into a failure.
  await shell(on, `rm -f ${there}`).catch(() => {});
  if (u.front) await shell(on, `am start -n "$(cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${pkg} | tail -1)"`).catch(() => {});
}

let line: Promise<unknown> = Promise.resolve();
/** Install this file over the app on the phone. One at a time. Never throws: `why` says what stood in the way. */
export function putOnPhone(f: AppFile, pkg: string, say: (line: string) => void, on = MINE): Promise<Put> {
  const p = line.then(async (): Promise<Put> => {
    try { await put(on, f, pkg, say); return { ok: true }; }
    catch (e) {
      const said = (e as Error).message;
      console.log(`[phone] ${pkg}: ${said}`);
      if (e instanceof Refused) return { ok: false, why: said, download: e.download };
      return { ok: false, why: on.off() ? `wireless debugging is off on ${on.name}` : `your Mac couldn't reach ${on.name} over wireless debugging (${said})`, download: true };
    }
  });
  line = p;
  return p;
}
