// Prints the phone's pairing link. Kept out of the companion's log so the token isn't written to disk twice.
// Usage: npm run -s pair
import { existsSync, readFileSync } from 'node:fs';
import { DATA, PORT, bindHost, embeddedTailnet, token } from '../src/config.ts';

let host = bindHost();
if (embeddedTailnet()) {   // built-in Tailscale (ADR 0014): the address of the companion's own machine
  const f = `${DATA}tailnet.json`;
  const t = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
  if (!t || t.state !== 'Running' || !t.host) {
    console.error(`Built-in Tailscale is not connected yet (${t?.state ?? 'companion not running'}).`
      + (t?.login_url ? `\nSign in once on this Mac: ${t.login_url}` : ''));
    process.exit(1);
  }
  host = t.host;
}
if (!host) { console.error('Tailscale is not connected on this Mac (no 100.x address).'); process.exit(1); }
console.log(`devos://pair?host=${host}&port=${PORT}&token=${token()}`);
