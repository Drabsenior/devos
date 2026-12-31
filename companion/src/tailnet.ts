// The companion's own Tailscale machine (ADR 0014). Runs bin/devos-tailnet, which joins the developer's tailnet as
// "devos" (Tailscale's tsnet library) and forwards tailnet :PORT to this server on 127.0.0.1:PORT, so the Mac needs
// no Tailscale app and the connection lives exactly as long as the companion. While the Tailscale app still runs on
// this Mac its address is bridged too: phones paired to it keep working and move to the new address by themselves
// (they read `tailnet.host` from the Mac status).
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { createServer, connect, type Server } from 'node:net';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { DATA, PORT, TAILNET_BIN, tailscaleAddress } from './config.ts';
import { notify } from './push.ts';
import { PREVIEW_PORTS } from './preview.ts';

export type Tailnet = { state: string; host: string | null; dns: string | null; login_url: string | null;
  since: string; error: string | null; bridge: string | null };
let tn: Tailnet = { state: 'Starting', host: null, dns: null, login_url: null, since: new Date().toISOString(), error: null, bridge: null };
export const tailnet = () => tn;
/** The part the phone sees (no sign-in link: it can't use it, and it's a way into the developer's tailnet). */
export const tailnetBrief = () => ({ state: tn.state, host: tn.host, dns: tn.dns });

let onChange: () => void = () => {};
const STATE_FILE = `${DATA}tailnet.json`;   // read by `npm run -s pair`

function set(p: Partial<Tailnet>) {
  const before = JSON.stringify(tailnetBrief());
  if (p.state && p.state !== tn.state) p.since = new Date().toISOString();
  tn = { ...tn, ...p };
  writeFileSync(STATE_FILE, JSON.stringify(tn, null, 1) + '\n', { mode: 0o600 });
  if (JSON.stringify(tailnetBrief()) !== before) onChange();
}

let backoff = 2000, openedAt = 0, pushedLogin = false;
type Ev = { kind: string; state?: string; ip?: string; dns?: string; auth_url?: string; msg?: string; id?: string; local?: string; guests?: GuestDevice[]; open?: boolean };

/** Phones of people the developer helps (guest.ts), on the tailnet now. `open`: Tailscale's access rules would let them
 *  reach this Mac (the helper refuses them all the same). Null: not known yet, or by an older helper. */
export type GuestDevice = { host: string; ip: string; online: boolean };
let guests: { devices: GuestDevice[]; open: boolean } | null = null, guestsChanged: () => void = () => {};
export const tailnetGuests = () => guests;
export const onGuests = (f: () => void) => { guestsChanged = f; };

// Links out to devices on the tailnet (ADR 0017: adb to the phone for flutter run): the helper listens on
// 127.0.0.1 and pipes each connection to the device. Lost when the helper restarts: callers dial again.
let helper: ChildProcess | null = null;
const dialWaits = new Map<string, (e: Ev) => void>();
export function dialOut(id: string, remote: string, port = 0): Promise<string> {
  if (!helper?.stdin?.writable) return Promise.reject(new Error("DevOS's Tailscale isn't running"));
  return new Promise((res, rej) => {
    const t = setTimeout(() => { dialWaits.delete(id); rej(new Error('no answer from the Tailscale helper')); }, 10_000);
    dialWaits.set(id, e => { clearTimeout(t); dialWaits.delete(id); e.local ? res(e.local) : rej(new Error(e.msg ?? 'dial failed')); });
    helper!.stdin!.write(JSON.stringify({ cmd: 'dial', id, remote, port }) + '\n');
  });
}
export function undial(id: string) { helper?.stdin?.write(JSON.stringify({ cmd: 'undial', id }) + '\n'); }

function on(e: Ev) {
  if (e.kind === 'dial') { dialWaits.get(e.id ?? '')?.(e); return; }
  if (e.kind === 'guests') { guests = { devices: e.guests ?? [], open: !!e.open }; guestsChanged(); return; }
  if (e.kind === 'error') { console.log(`[tailnet] ${e.msg}`); set({ error: e.msg ?? 'error' }); return; }
  if (e.kind === 'log') { if (!/^tsnet (running state path|starting with hostname)|^To start this tsnet server/.test(e.msg ?? '')) console.log(`[tailnet] ${e.msg}`); return; }
  if (e.kind !== 'state' || !e.state) return;
  if (e.state === 'Running') {
    backoff = 2000; pushedLogin = false;
    if (tn.state !== 'Running') console.log(`Tailscale (built in) connected: ${e.dns || 'devos'} ${e.ip}`);
    set({ state: 'Running', host: e.ip ?? tn.host, dns: e.dns ?? tn.dns, login_url: null, error: null });
    return;
  }
  set({ state: e.state, login_url: e.auth_url || null });
  if (e.state === 'NeedsLogin' && e.auth_url) {
    console.log(`Tailscale needs you to sign in once for DevOS: ${e.auth_url}`);
    // Open the sign-in page on the Mac (at most hourly), and tell the phone, which can't reach the Mac until then.
    if (Date.now() - openedAt > 3600_000) { openedAt = Date.now(); execFile('open', [e.auth_url], () => {}); }
    if (!pushedLogin) { pushedLogin = true; void notify('DevOS', 'Sign in to Tailscale on your Mac so your phone can reach it (the page is open there).'); }
  }
}

function run() {
  const c = spawn(TAILNET_BIN, [], { stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, DEVOS_NET_DIR: `${DATA}tailnet`, DEVOS_NET_PORT: String(PORT), DEVOS_NET_TARGET: `127.0.0.1:${PORT}`,
      DEVOS_NET_EXTRA_PORTS: PREVIEW_PORTS.join(','),   // previews (preview.ts): tailnet :P to 127.0.0.1:P
      TS_NO_LOGS_NO_SUPPORT: 'true' } });   // no log upload to Tailscale
  helper = c;
  createInterface({ input: c.stdout! }).on('line', line => {
    let e: Ev; try { e = JSON.parse(line); } catch { if (line.trim()) console.log(`[tailnet] ${line.slice(0, 300)}`); return; }
    on(e);
  });
  createInterface({ input: c.stderr! }).on('line', l => { if (l.trim()) console.log(`[tailnet] ${l.slice(0, 300)}`); });
  c.on('error', err => console.log(`[tailnet] could not start ${TAILNET_BIN}: ${err.message}`));
  c.on('exit', (code, sig) => {
    set({ state: 'Stopped', error: `helper exited (${code ?? sig})` }); guests = null;
    console.log(`[tailnet] helper exited (${code ?? sig}); restarting in ${backoff / 1000} s`);
    setTimeout(run, backoff); backoff = Math.min(backoff * 2, 60_000);
  });
}

// The Tailscale app's address, while the app runs: same API, same token, forwarded to 127.0.0.1.
let bridge: Server | null = null, bridgeHost: string | null = null, previewBridges: Server[] = [];
const pipeTo = (port: number) => createServer(c => {
  const t = connect(port, '127.0.0.1');
  c.pipe(t); t.pipe(c);
  const end = () => { c.destroy(); t.destroy(); };
  c.on('error', end); t.on('error', end); c.on('close', end); t.on('close', end);
});
function checkBridge() {
  const a = tailscaleAddress();
  if (a === bridgeHost) return;
  bridge?.close(); bridge = null; bridgeHost = null;
  for (const b of previewBridges) b.close(); previewBridges = [];
  if (!a) { if (tn.bridge) set({ bridge: null }); return; }
  const s = pipeTo(PORT);
  s.once('error', e => console.log(`[tailnet] bridge on ${a} failed: ${e.message}`));
  s.listen(PORT, a, () => { bridge = s; bridgeHost = a; set({ bridge: a }); console.log(`Also reachable through the Tailscale app at ${a}:${PORT}`); });
  for (const p of PREVIEW_PORTS) { const b = pipeTo(p); b.once('error', () => {}); b.listen(p, a); previewBridges.push(b); }   // previews, the same way
}

export function startTailnet(changed: () => void) {
  onChange = changed;
  run();
  checkBridge();
  setInterval(checkBridge, 30_000);
}
