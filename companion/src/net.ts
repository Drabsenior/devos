// Can the Mac reach the Anthropic API? A TCP connection to api.anthropic.com:443, through HTTPS_PROXY's CONNECT when
// one is set (agents inherit the same proxy, so both see the same network).
import { connect } from 'node:net';

const HOST = 'api.anthropic.com', TIMEOUT_MS = 5000;

export function canReachApi(): Promise<boolean> {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  return new Promise(resolve => {
    let done = false;
    const finish = (ok: boolean) => { if (!done) { done = true; sock.destroy(); resolve(ok); } };
    const target = proxy ? new URL(proxy) : null;
    const sock = connect({ host: target ? target.hostname : HOST, port: target ? Number(target.port || 80) : 443 });
    sock.setTimeout(TIMEOUT_MS, () => finish(false));
    sock.on('error', () => finish(false));
    sock.on('connect', () => {
      if (!target) return finish(true);
      sock.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`);
      sock.once('data', d => finish(/^HTTP\/1\.[01] 200/.test(d.toString())));
    });
  });
}

/** Does an error text look like the network, rather than the task, failing? */
export const looksOffline = (text: string) =>
  /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|Can't reach|Unable to connect|Connection error|network/i.test(text);
