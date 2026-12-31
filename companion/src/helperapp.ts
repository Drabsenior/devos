// The helper app for one person (ADR 0048): helper/ built once without anything in it, then for each session a copy with
// the invitation in it (the one-time Tailscale key and this Mac's address), signed. The key is in that file and nowhere
// else: not in the database, the log or the API. The file goes once the phone has joined, or the session ends.
import { execFile, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DATA, macEnv } from './config.ts';

const run = promisify(execFile);
const HERE = new URL('../', import.meta.url).pathname;
const BASE = process.env.DEVOS_HELPER_APK ?? `${HERE}bin/devos-helper.apk`;
const DIR = `${DATA}guest/`;
export type Invitation = { id: string; key: string; host: string; mac: string; control?: string };

/** The key as Tailscale's page gives it. Says what is wrong with another one, without repeating it. */
export function checkKey(key: unknown): string {
  const k = String(key ?? '').replace(/\s+/g, '');
  if (!k) throw new Error('paste the auth key first');
  if (/^tskey-(api|client|scim|webhook)-/.test(k)) throw new Error("that's another kind of Tailscale key: this needs an auth key (it starts with tskey-auth-)");
  if (!/^tskey-auth-[\w-]{8,200}$/.test(k)) throw new Error("that isn't a Tailscale auth key: it starts with tskey-auth-");
  return k;
}

const newest = (path: string): number => {
  let at = 0;
  try {
    if (!statSync(path).isDirectory()) return statSync(path).mtimeMs;
    for (const e of readdirSync(path)) if (!['build', '.gradle', '.kotlin', 'jniLibs'].includes(e)) at = Math.max(at, newest(join(path, e)));
  } catch {}
  return at;
};
/** Is it built, from the code as it is now? */
export function helperBuilt(): boolean {
  if (!existsSync(BASE)) return false;
  return !!process.env.DEVOS_HELPER_APK || statSync(BASE).mtimeMs >= Math.max(newest(join(HERE, '../helper')), newest(join(HERE, 'tailnet/guest')), newest(join(HERE, 'tailnet/go.mod')));
}

let building: Promise<void> | null = null;
function build(say: (line: string) => void): Promise<void> {
  return building ??= new Promise<void>((done, fail) => {
    const env = Object.fromEntries(Object.entries(macEnv()).filter(([k]) => !k.startsWith('DEVOS_')));
    const p = spawn('/bin/bash', [`${HERE}scripts/build-helper.sh`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const read = (b: Buffer) => { out = (out + b).slice(-20_000); const last = String(b).trim().split('\n').at(-1); if (last && !/^bin\//.test(last)) say(`${last} (the first time takes a few minutes)`); };
    p.stdout.on('data', read); p.stderr.on('data', read);
    const timer = setTimeout(() => p.kill('SIGTERM'), 20 * 60_000);
    p.on('error', fail);
    p.on('close', code => {
      clearTimeout(timer); if (code === 0) return done();
      const why = out.split('\n').find(l => /^e: |error:/i.test(l)) ?? out.trim().split('\n').at(-1) ?? '';
      fail(new Error(`the helper app couldn't be built: ${why.replace(/^error: /i, '').slice(0, 300)}`));
    });
  }).finally(() => { building = null; });
}

/** Android's signing tools need Java: Android Studio's own, or the one that is set. */
function tools() {
  const sdk = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, `${homedir()}/Library/Android/sdk`].find(d => d && existsSync(`${d}/build-tools`));
  const found = sdk && readdirSync(`${sdk}/build-tools`).filter(v => existsSync(`${sdk}/build-tools/${v}/apksigner`)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  if (!found) throw new Error("Android's build tools aren't installed on this Mac (Android Studio, SDK Manager)");
  const java = process.env.JAVA_HOME ?? '/Applications/Android Studio.app/Contents/jbr/Contents/Home';
  if (!existsSync(`${java}/bin/java`)) throw new Error('no Java on this Mac: install Android Studio');
  return { dir: `${sdk}/build-tools/${found}`, java, env: { ...process.env, JAVA_HOME: java, PATH: `${java}/bin:/usr/bin:/bin` } };
}

export const appOf = (id: string) => `${DIR}Phone-help-${id}.apk`;
export function dropApp(id?: string) {   // one session's, or every one's
  try { for (const f of readdirSync(DIR)) if (!id || f.includes(id)) rmSync(join(DIR, f), { recursive: true, force: true }); } catch {}
}

/** Build it when needed, put the invitation in and sign it. Returns its size. */
export async function makeApp(inv: Invitation, say: (line: string) => void): Promise<number> {
  if (!helperBuilt()) { say('Building the app (the first time takes a few minutes)'); await build(say); }
  say('Putting the invitation in');
  mkdirSync(DIR, { recursive: true, mode: 0o700 }); dropApp();   // one session at a time: an older file is of no use
  const { dir, java, env } = tools(), tmp = `${DIR}making-${inv.id}`, raw = `${tmp}/app.apk`, out = appOf(inv.id);
  try {
    mkdirSync(`${tmp}/assets`, { recursive: true, mode: 0o700 });
    copyFileSync(BASE, raw);
    writeFileSync(`${tmp}/assets/invite.json`, JSON.stringify(inv), { mode: 0o600 });
    await run('/usr/bin/zip', ['-q', '-X', 'app.apk', 'assets/invite.json'], { cwd: tmp });
    await run(`${dir}/zipalign`, ['-f', '-P', '16', '4', raw, `${tmp}/aligned.apk`]);
    // The same signature each time, so a new one installs over the last. The Mac's own Android key, as for the other apps.
    const ks = `${homedir()}/.android/debug.keystore`;
    if (!existsSync(ks)) { mkdirSync(`${homedir()}/.android`, { recursive: true }); await run(`${java}/bin/keytool`, ['-genkeypair', '-keystore', ks, '-storepass', 'android', '-keypass', 'android', '-alias', 'androiddebugkey', '-dname', 'CN=Android Debug,O=Android,C=US', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10950']); }
    await run(`${dir}/apksigner`, ['sign', '--ks', ks, '--ks-pass', 'pass:android', '--ks-key-alias', 'androiddebugkey', '--key-pass', 'pass:android', '--v4-signing-enabled', 'false', '--out', out, `${tmp}/aligned.apk`], { env });
    chmodSync(out, 0o600);
    return statSync(out).size;
  } catch (e) { rmSync(out, { force: true }); throw new Error(`the app couldn't be made: ${((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0].slice(0, 200)}`); }
  finally { rmSync(tmp, { recursive: true, force: true }); }
}
