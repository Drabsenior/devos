// DevOS's own apps from a terminal (ADR 0029).
//   npm run apps:install            the running companion builds the Mac app and the phone's and puts that on the phone, and this shows how it goes
//   npm run -s apps:version phone   what the phone app's code is now, for --dart-define=DEVOS_BUILD=… (or mac)
import { PORT, token } from '../src/config.ts';

const [what, app] = process.argv.slice(2);
if (what === 'version') {
  const { fingerprint } = await import('../src/apps.ts');
  const fp = app === 'mac' || app === 'phone' ? fingerprint(app) : null;
  if (!fp) { console.error('mac or phone'); process.exit(1); }
  console.log(fp); process.exit(0);
}
if (what !== 'install') { console.error('install, or version mac|phone'); process.exit(1); }

const call = async (path: string, method = 'GET') => {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { authorization: `Bearer ${token()}` }, body: method === 'POST' ? '{}' : undefined });
  const j = await r.json() as any; if (!r.ok) throw new Error(r.status === 404 ? 'the running companion is older than this: npm run agent:restart first' : j.error ?? `HTTP ${r.status}`);
  return j;
};
try {
  let v = await call('/api/apps/install', 'POST'), said = '';
  const asked: string[] = v.installing;
  if (!asked.length) console.log('Nothing to build: both apps are up to date or built already.');
  while (v.install?.building) {
    const b = v.install.building, s = b.putting ? `${b.line}…` : `Building the ${b.app === 'mac' ? 'Mac' : 'phone'} app…`; if (s !== said) console.log(said = s);
    await new Promise(r => setTimeout(r, 2000)); v = await call('/api/waiting');
  }
  const words: Record<string, string> = { restart: 'ready: quit DevOS on the Mac and open it again', ready: 'ready: open DevOS on the phone, Install on this phone (a phone app from before this needs adb install -r once)', old: 'its code changed again meanwhile' };
  if (asked.includes('phone') && !v.install?.apps.some((a: any) => a.app === 'phone')) console.log('Phone app: installed on your phone');
  for (const a of v.install?.apps ?? []) console.log(`${a.app === 'mac' ? 'Mac app' : 'Phone app'}: ${a.error ? `couldn't be built: ${a.error}` : words[a.state] ?? a.state}${a.put ? ` (${a.put})` : ''}`);
  process.exit((v.install?.apps ?? []).some((a: any) => a.state === 'failed') ? 1 : 0);
} catch (e) { console.error((e as Error).message); process.exit(1); }
