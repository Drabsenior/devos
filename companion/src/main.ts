// DevOS companion. Starts the phone server on the Tailscale address once the interface has it, retrying until then.
import { PORT, bindHost, token } from './config.ts';
import { markInterrupted } from './db.ts';
import { makeServer } from './server.ts';
import { startWatchdog } from './agent.ts';
import { startPowerMonitor, publish, setOnline } from './power.ts';
import { canReachApi } from './net.ts';

markInterrupted();
startPowerMonitor();
startWatchdog();
void canReachApi().then(ok => { setOnline(ok); publish(); });
const tok = token();
const server = makeServer(tok);

function listen() {
  const host = bindHost();
  if (!host) { console.log('waiting for Tailscale (no 100.x address yet); retrying in 5 s'); setTimeout(listen, 5000); return; }
  server.once('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRNOTAVAIL') { console.log(`${host} not ready yet; retrying in 5 s`); setTimeout(listen, 5000); return; }
    throw e;
  });
  server.listen(PORT, host, () => {
    console.log(`DevOS companion listening on http://${host}:${PORT}`);
    console.log(`Pair the phone with:  devos://pair?host=${host}&port=${PORT}&token=${tok}`);
  });
}
listen();
const stop = () => { console.log('stopping'); server.close(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
