// Prints the phone's pairing link. Kept out of the companion's log so the token isn't written to disk twice.
// Usage: npm run -s pair
import { PORT, bindHost, token } from '../src/config.ts';
const host = bindHost();
if (!host) { console.error('Tailscale is not connected on this Mac (no 100.x address).'); process.exit(1); }
console.log(`devos://pair?host=${host}&port=${PORT}&token=${token()}`);
