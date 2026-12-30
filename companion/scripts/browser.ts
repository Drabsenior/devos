// A headless Chrome for tests, over its DevTools protocol (no packages): open a page at a size, touch and drag it, look.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function openChrome(dir: string) {
  rmSync(dir, { recursive: true, force: true });
  const c = spawn(CHROME, ['--headless=new', `--user-data-dir=${dir}`, '--remote-debugging-port=0', '--no-first-run', '--mute-audio', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  const f = `${dir}/DevToolsActivePort`; for (let i = 0; i < 100 && !existsSync(f); i++) await sleep(100);
  await sleep(100); const [port, path] = readFileSync(f, 'utf8').trim().split('\n');
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`); await new Promise(r => ws.addEventListener('open', r));
  let n = 0; const waits = new Map<number, (m: any) => void>(); const errors: string[] = [];
  ws.addEventListener('message', e => { const m = JSON.parse(String(e.data)); if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); });
  const send = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((res, rej) => { const id = ++n; waits.set(id, m => m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result)); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  async function page(width: number, height: number, touch: boolean, dark = false) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' }), { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const s = (m: string, p: object = {}) => send(m, p, sessionId);
    await s('Page.enable'); await s('Runtime.enable');
    await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: touch }); if (touch) await s('Emulation.setTouchEmulationEnabled', { enabled: true });
    if (dark) await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    const run = async (js: string) => { const r = await s('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(`${js.slice(0, 80)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`); return r.result.value; };
    const until = async (js: string, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) { const v = await run(js).catch(() => null); if (v) return v; } throw new Error(`never: ${js.slice(0, 160)}`); };
    const at = (type: 'Start' | 'Move' | 'End', x: number, y: number) => touch ? s('Input.dispatchTouchEvent', { type: `touch${type}`, touchPoints: type === 'End' ? [] : [{ x, y }] })
      : s('Input.dispatchMouseEvent', { type: { Start: 'mousePressed', Move: 'mouseMoved', End: 'mouseReleased' }[type], x, y, button: 'left', buttons: type === 'End' ? 0 : 1, clickCount: 1 });
    const drag = async (x1: number, y1: number, x2: number, y2: number) => { await at('Start', x1, y1); for (let i = 1; i <= 8; i++) { await at('Move', x1 + (x2 - x1) * i / 8, y1 + (y2 - y1) * i / 8); await sleep(16); } await at('End', x2, y2); await sleep(80); };
    /** The middle of what `js` finds, in the page's own coordinates; brought into view first. */
    const spot = (js: string): Promise<[number, number]> => run(`(() => { const e = ${js}; e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const tap = async (js: string) => { const [x, y] = await spot(js); await at('Start', x, y); await at('End', x, y); await sleep(120); };
    return { run, until, drag, spot, tap, goto: (url: string) => s('Page.navigate', { url }), shot: async (file: string) => writeFileSync(file, Buffer.from((await s('Page.captureScreenshot', { format: 'png' })).data, 'base64')), close: () => send('Target.closeTarget', { targetId }) };
  }
  return { page, errors, close: async () => { ws.close(); c.kill(); await sleep(300); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } };
}
