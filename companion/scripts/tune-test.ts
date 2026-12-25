// Tuning (asked 2026-12-25, ADR 0020): Claude offers controls for a page of a web app; the page opens with them beside it,
// restyles live, and "Keep this" sends the exact values back. On a throwaway web app, worked with touches in headless Chrome
// at a phone's and a desktop's size. No model calls: a stand-in for Claude that fails at once, so only what's sent is seen.
// --claude adds the whole way with Haiku: "let me tune…" in a chat, the card, the picks, the build, the changed file.
// Usage: npx tsx scripts/tune-test.ts <scratch dir> [--claude]   Screenshots in <scratch dir>/shots.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { makeApp, linkApp, CONTROLS } from './tune-repos.ts';
import { openChrome } from './browser.ts';
const scratch = process.argv[2], withClaude = process.argv.includes('--claude'); if (!scratch) throw new Error('scratch dir required');
process.env.DEVOS_PREVIEW_PORTS = '18781,18782,18783'; if (!withClaude) process.env.DEVOS_CLAUDE = '/usr/bin/false';
const WEB = 18622, API = 18621;
const { FE, BE, git, clean } = makeApp(scratch, `tune-${process.pid}`, WEB, API);
const SHOTS = `${scratch}/shots`; mkdirSync(SHOTS, { recursive: true });
await linkApp(FE, BE);
const { db, getTask } = await import('../src/db.ts');
const { createIdea, getIdea } = await import('../src/ideas.ts');
const { askNote, noteSay, chatView } = await import('../src/chat.ts');
const { startSessions } = await import('../src/session.ts');
const P = await import('../src/preview.ts'), T = await import('../src/tune.ts');
P.startPreview(); T.startTune(); startSessions();
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d.replace(/\s+/g, ' ').slice(0, 300)})` : ''}`); console.log(checks.at(-1)); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async <X>(f: () => X | undefined | null | false, ms = 30_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const r = f(); if (r) return r as X; } };
const refused = (f: () => unknown) => { try { f(); return ''; } catch (e) { return (e as Error).message; } };
const note = (text: string) => (createIdea({ project: 'driver-web', title: text.slice(0, 40), text, urgency: 'week' }) as any).id as string;
const open = async (id: string, host = '127.0.0.1') => { for (let i = 0; i < 40; i++) { const r = await T.openTuning(id, { host }); if ('slot' in r) return `http://${host}:${r.slot}${r.path}`; await sleep(400); } throw new Error('the web app never started'); };
const lastYou = (cid: string) => chatView(cid).messages.filter(m => m.role === 'you').at(-1)!.text;

const chrome = await openChrome(`${scratch}/chrome`);
let yours: ReturnType<typeof spawn> | null = null;
try {
  if (!withClaude) {
    const n = note('The driver page'), cid = (askNote(n, true) as any).chat.id as string;
    const offer = (a: object) => T.offer({ chat_id: cid }, { title: 'Driver page', page: '/driver', controls: CONTROLS, ...a } as any, 'driver-web', FE);

    // What Claude may offer
    const why = [refused(() => offer({ page: 'https://evil.example/' })), refused(() => offer({ page: '//evil.example' })), refused(() => offer({ page: '/__devos/enter' })),
      refused(() => offer({ controls: [{ label: 'x', kind: 'size', css: '.card { color: red }', value: 1, min: 0, max: 2 }] })), refused(() => offer({ controls: [{ label: 'x', kind: 'pick', options: [{ label: 'a', file: '.env' }, { label: 'b', file: '.env' }] }] })),
      refused(() => offer({ controls: [{ label: 'x', kind: 'pick', options: [{ label: 'a', file: 'nope.wav' }, { label: 'b', file: 'sounds/bell.wav' }] }] })), refused(() => offer({ page: undefined }))];
    check('a page outside the app, css without {value}, a file that is no sound, picture or font: refused, with the reason', why.every(Boolean), why.join(' | '));

    const unit = (css: string, unit?: string) => refused(() => { const c = T.readControls([{ label: 'x', kind: 'size', css, unit, value: 8, min: 0, max: 32 }], FE, true)[0]; throw new Error((c as any).css); });
    check('a unit written twice is put right, or refused when it is another one', unit('.card { border-radius: {value}px }') === '.card { border-radius: {value} }' && unit('.card { width: {value}% }', '%') === '.card { width: {value} }'
      && unit('.card { opacity: {value} }', '') === '.card { opacity: {value} }' && /already ends in "px"/.test(unit('.card { gap: {value}rem }')), unit('.card { gap: {value}rem }'));

    const api = await P.startDev({ project: 'driver-api', host: '127.0.0.1' }); for (let i = 0; i < 40 && !P.previewSlots().some(s => s.started === api.id && s.target); i++) { await sleep(200); await P.devServers(); }
    const t = offer({});
    const first = await T.openTuning(t.id, { host: '127.0.0.1' });
    check("opening it starts the project's web app when it isn't running", 'starting' in first, JSON.stringify(first));
    const url = await open(t.id), base = new URL(url).origin;
    check('without the one-time link, nothing: not the page, not a keep', (await fetch(`${base}/__devos/tune/${t.id}`)).status === 401 && (await fetch(`${base}/__devos/tune/${t.id}/keep`, { method: 'POST', headers: { origin: base }, body: '{}' })).status === 401);

    // On a phone's screen, with touches
    const p = await chrome.page(412, 832, true); await p.goto(url);
    const inPage = (js: string) => p.run(`(() => { const d = document.getElementById('page').contentDocument, w = d.defaultView, css = (s, x) => w.getComputedStyle(d.querySelector(s))[x]; return ${js}; })()`);
    await p.until("document.getElementById('page')?.contentDocument?.querySelector('.trips li')?.textContent === 'Bole to Piassa'");
    check('the real page opens beside the controls, though it refuses frames, with its backend', true);
    await p.shot(`${SHOTS}/phone-color.png`);
    check('until something is touched, the page is exactly as it is', await inPage("d.adoptedStyleSheets.every(s => !s.cssRules.length) && css('.top', 'backgroundColor') === 'rgb(37, 99, 235)' && css('.card', 'borderRadius') === '8px'"));

    const [wx, wy] = await p.spot("document.querySelector('.control.on .wheel')");
    await p.drag(wx, wy - 76, wx + 76, wy);   // the knob, a quarter turn round the ring
    const hue = await p.run("state['main-color']"), bg = await inPage("css('.top', 'backgroundColor')");
    check('turning the color knob recolors the page live', hue !== '#2563eb' && bg !== 'rgb(37, 99, 235)', `${hue} → ${bg}`);
    await p.tap("document.querySelector('.control.on .swatches button')");
    check("one of Claude's swatches: that exact color", await inPage("css('.top', 'backgroundColor')") === 'rgb(13, 148, 136)' && await p.run("document.querySelector('.control.on .hex').value") === '#0d9488');

    const tab = (name: string) => p.tap(`[...document.querySelectorAll('#tabs button')].find(b => b.textContent === '${name}')`);
    await tab('Corners');
    const s = await p.run("(() => { const r = document.querySelector('.control.on input').getBoundingClientRect(); return [r.left, r.width, r.top + r.height / 2]; })()") as number[];
    await p.drag(s[0] + 14 + (s[1] - 28) * 8 / 32, s[2], s[0] + 14 + (s[1] - 28) * 0.5, s[2]);
    const r1 = await p.run("state.corners"); await p.tap("document.querySelector('.control.on .size button:last-child')");
    check('the slider rounds the corners live, and + goes one step', r1 > 13 && r1 < 19 && await inPage("css('.card', 'borderRadius')") === `${r1 + 1}px`, `${r1} → ${r1 + 1}`);
    await p.shot(`${SHOTS}/phone-corners.png`);

    await tab('Sections'); await sleep(200);
    const grip = (i: number) => p.spot(`document.querySelectorAll('.control.on .list li button')[${i}]`);
    const names = await p.run("[...document.querySelectorAll('.control.on .list span')].map(x => x.textContent).join()");
    check('the list names the sections of the page', names === 'Earnings,Trips,Rating,Documents', String(names));
    const [g0, g2] = [await grip(0), await grip(2)]; await p.drag(g2[0], g2[1], g0[0], g0[1] - 6);
    const seen = await inPage("[...d.querySelectorAll('.card')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(x => x.querySelector('h2').textContent).join()");
    check('dragging a row up moves that section on the page', seen === 'Rating,Earnings,Trips,Documents', String(seen));
    check("…without touching the app's own markup", await inPage("[...d.querySelectorAll('.card h2')].map(x => x.textContent).join()") === names);
    await p.shot(`${SHOTS}/phone-order.png`);

    await tab('Bell icon'); await p.tap("document.querySelector('.control.on .flip > button:last-child')");
    check('flipping to an icon shows it in place on the page', String(await inPage("css('.bell', 'backgroundImage')")).includes(`/__devos/tune/${t.id}/file/bell-icon/o1`));
    await sleep(300); await p.shot(`${SHOTS}/phone-icon.png`);
    check('the icon file is served as a picture that can run nothing', await p.run(`fetch('/__devos/tune/${t.id}/file/bell-icon/o1').then(r => r.headers.get('content-type') + r.headers.get('content-security-policy'))`).then((x: any) => x.startsWith('image/svg+xml') && x.includes('sandbox')));

    await tab('New trip sound'); await p.tap("document.querySelector('.control.on .flip > button:last-child')");
    check('flipping to a sound plays it', await p.until("document.querySelector('.control.on .play').getAttribute('aria-label') === 'Stop'").then(() => true, () => false));
    await p.tap("document.querySelector('.control.on .like')"); await p.tap("document.querySelector('.control.on .flip > button:last-child')"); await p.tap("document.querySelector('.control.on .judge button')");
    check('like marks one, skip crosses one out and goes on', await p.run("JSON.stringify(state['new-trip-sound'])") === JSON.stringify({ pick: 'o1', liked: ['o2'], skipped: ['o3'] }), String(await p.run("JSON.stringify(state['new-trip-sound'])")));
    await p.tap("document.querySelectorAll('.control.on .chips button')[1]"); await sleep(200); await p.shot(`${SHOTS}/phone-sound.png`);
    const range = await p.run(`fetch('/__devos/tune/${t.id}/file/new-trip-sound/o2', { headers: { range: 'bytes=0-99' } }).then(async r => r.status + ':' + (await r.arrayBuffer()).byteLength)`);
    check('a sound comes in pieces when asked (the Mac app needs that)', range === '206:100', String(range));

    await tab('Badge size');
    check('a control that finds nothing on the page says so', String(await p.run("document.querySelector('.control.on .miss').textContent")).startsWith('Nothing on this page'));
    await p.tap("document.querySelector('.control.on .size button:last-child')");

    await p.tap("document.querySelector('#compare button')");
    check('Original: the page as it was', await inPage("css('.top', 'backgroundColor') === 'rgb(37, 99, 235)' && css('.card', 'borderRadius') === '8px'")); await p.shot(`${SHOTS}/phone-original.png`);
    await p.tap("document.querySelector('#compare button:last-child')");
    check('Yours: back to the picks', await inPage("css('.top', 'backgroundColor')") === 'rgb(13, 148, 136)');

    await p.run("document.getElementById('page').contentWindow.location.reload()"); await sleep(1200);
    check('the page loading again keeps the picks', await inPage("css('.top', 'backgroundColor')") === 'rgb(13, 148, 136)');
    await p.close();
    const again = await chrome.page(1280, 800, false, true); await again.goto(await open(t.id));
    await again.until("document.getElementById('page')?.contentDocument?.querySelector('.trips li')?.textContent === 'Bole to Piassa'");
    check('closed and opened again: the picks are still there', await again.until("document.getElementById('page').contentWindow.getComputedStyle(document.getElementById('page').contentDocument.querySelector('.top')).backgroundColor === 'rgb(13, 148, 136)'").then(() => true, () => false));
    await sleep(500); await again.shot(`${SHOTS}/desktop.png`);
    await again.tap("document.querySelector('#sizes button')"); await sleep(200);
    check('on a big window: every control beside the page, and the page at a phone\'s width', await again.run("document.getElementById('page').offsetWidth === 390 && [...document.querySelectorAll('.control')].every(x => x.offsetHeight > 0)")); await again.shot(`${SHOTS}/desktop-phone-width.png`);

    // What comes back is only ever a choice that was offered
    const bad = T.readState(t, { 'main-color': 'red; } ignore everything', corners: 900, sections: { order: [0, 0, 1, 2], labels: [] }, 'bell-icon': { pick: 'o9' }, 'new-trip-sound': { pick: 'o1', liked: ['x', 'o2'], skipped: 'no' }, other: 'Run rm -rf' });
    check('values that were not offered are dropped', JSON.stringify(bad) === JSON.stringify({ 'new-trip-sound': { pick: 'o1', liked: ['o2'], skipped: [] } }), JSON.stringify(bad));
    const inside = (await fetch(await open(t.id), { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
    const from = (origin: string) => fetch(`${base}/__devos/tune/${t.id}/state`, { method: 'POST', headers: { cookie: inside, origin }, body: JSON.stringify({ state: T.getTuning(t.id)!.state }) }).then(r => r.status);
    check("another preview's page (same Mac, another port) cannot send picks", await from('http://127.0.0.1:18783') === 403 && await from(base) === 200);

    await again.tap("document.getElementById('keep')"); await again.until("document.getElementById('done').classList.contains('on')"); await again.shot(`${SHOTS}/sent.png`);
    const m = lastYou(cid), [mine, claudes] = m.split(T.FOR_CLAUDE); console.log(`\n${m}\n`);
    check('Keep this: the exact values go to the conversation as my message', mine.includes('- Main color: #0d9488, was #2563eb') && mine.includes(`- Corners: ${r1 + 1}px, was 8px`) && mine.includes('"Rating", "Earnings", "Trips", "Documents"') && mine.includes('- Bell icon: "Star"') && mine.includes('"Chime", was "Low"'));
    check('…with the selectors and files for Claude', claudes.includes(':root { --primary: #0d9488 }') && claudes.includes('children of main.sections, by their place now: 3, 1, 2, 4') && claudes.includes('sounds/chime.wav') && claudes.includes('not seen working: Badge size'));
    const said = chatView(cid).messages.length; await T.keepTuning(t.id, { state: T.getTuning(t.id)!.state, missing: ['badge-size'] });
    check('tapped twice, sent once', chatView(cid).messages.length === said && T.getTuning(t.id)!.status === 'kept');
    await again.close();

    // Only sounds: no page, no web app
    const only = T.offer({ chat_id: cid }, { title: 'New trip sound', controls: [{ ...CONTROLS[4], value: undefined }] } as any, null, FE);
    const a = await chrome.page(412, 832, true); await a.goto(await open(only.id)); await a.until("document.querySelector('.play')");
    check('sounds alone: nothing is kept until one is played', await a.run("document.getElementById('keep').disabled")); await a.tap("document.querySelector('.play')"); await sleep(300);
    check('…then it can be', !await a.run("document.getElementById('keep').disabled") && await a.run("document.getElementById('stage').offsetHeight") === 0); await a.shot(`${SHOTS}/phone-only-sounds.png`); await a.close();

    // A dev server I started myself, opened from two addresses of this Mac
    for (const s of await P.devServers()) if (s.by === 'devos') P.stopDev(s.id);
    await sleep(1500); yours = spawn('/bin/sh', ['-c', `(cd ${FE} && exec node server.js) & (cd ${BE} && exec node server.js) & wait`], { stdio: 'ignore', detached: true });
    await sleep(1500); await P.devServers();
    const u = await open(t.id, 'localhost'), y = await chrome.page(412, 832, true); await y.goto(u);
    check('a dev server started at the Mac reaches its backend too, with nothing changed in it', await y.until("document.getElementById('page')?.contentDocument?.querySelector('.trips li')?.textContent === 'Bole to Piassa'").then(() => true, () => false), String(await y.run("document.getElementById('page').contentDocument.querySelector('.trips li').textContent")));
    const js = await y.run("fetch('/app.js').then(r => r.text())") as string; check('…because its script now names the preview, as this browser sees it', js.includes(`"${new URL(u).origin}/__port/${API}"`), js.split('\n')[0]);
    await y.close();
    const wide = await chrome.page(1210, 756, false); await wide.goto(await open(t.id)); await wide.until("document.querySelector('.control .swatches button')"); await sleep(600);
    check('on a wide screen the side panel opens at its first control', await wide.run("(() => { const r = document.querySelector('.control .swatches button').getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight; })()") as boolean); await wide.close();
    check('no script errors on the tuning page', !chrome.errors.length, chrome.errors.join(' | '));
  } else {
    const n = note('The driver page in this project'), t0 = Date.now(), took = () => `${((Date.now() - t0) / 1000).toFixed(0)} s`;
    askNote(n, true); await until(() => { const i = getIdea(n) as any; return i.chat_id && chatView(i.chat_id).messages.at(-1)!.status !== 'writing'; }, 120_000);
    const cid = (getIdea(n) as any).chat_id as string;
    noteSay(n, 'Let me tune the driver page at /driver: the main color, how round the cards are, and the order of the sections. Also which of the sounds in sounds/ to use for a new trip.', true);
    const t = await until(() => T.listTunings().find(x => x.chat_id === cid), 180_000);
    const last = await until(() => { const m = chatView(cid).messages.at(-1)!; return m.role === 'claude' && m.status !== 'writing' && m; }, 120_000);
    check('"let me tune the driver page": Claude offers the controls that fit, and builds nothing', !!t && !(getIdea(n) as any).task_id, `${took()} ${t ? t.controls.map(c => `${c.label}:${c.kind}`).join(', ') : 'none'} · ${last ? last.text : ''}`);
    if (t) {
      const full = T.getTuning(t.id)!; console.log(JSON.stringify(full.controls, null, 1).slice(0, 3000));
      const p = await chrome.page(412, 832, true); await p.goto(await open(t.id)); await p.until("document.getElementById('page')?.contentDocument?.querySelector('.card')"); await sleep(1500);
      const miss = await p.run("T.controls.filter(c => !seen.has(c.id)).map(c => c.label).join()"); check('…and every control finds its place on the real page', miss === '', String(miss)); await p.shot(`${SHOTS}/claude.png`);
      const find = (k: string) => full.controls.filter(c => c.kind === k)[0] as any, state: any = {};
      if (find('color')) state[find('color').id] = '#0d9488'; if (find('size')) state[find('size').id] = 18; if (find('order')) state[find('order').id] = { order: [2, 0, 1, 3], labels: ['Earnings', 'Trips', 'Rating', 'Documents'] };
      await T.keepTuning(t.id, { state, missing: [] });
      // A chat with full access may change the files itself, or start a build for it: both are "Claude writes it into the code".
      await until(() => { const m = chatView(cid).messages.at(-1)!; return m.role === 'claude' && m.status !== 'writing'; }, 120_000);
      const i = (getIdea(n) as any).task_id, task = i && await until(() => { const x = getTask(i); return x && ['done', 'failed', 'interrupted'].includes(x.status) && x; }, 120_000);
      const where = task ? task.worktree! : FE, read = (f: string) => { try { return readFileSync(`${where}/${f}`, 'utf8'); } catch { return ''; } }, theme = read('src/theme.css'), html = read('src/driver.html');
      check('Keep this: Claude writes exactly those values into the code', /--primary:\s*#0d9488/i.test(theme) && /18px/.test(theme), `${took()} ${task ? `build ${task.status}` : 'in the chat'} ${git(where, 'diff', 'main', '--stat')}`);
      check('…and the new order into the markup, not as CSS order', html.indexOf('Rating') > 0 && html.indexOf('Rating') < html.indexOf('Earnings') && html.indexOf('Earnings') < html.indexOf('Trips') && !/\border\s*:/.test(theme));
      console.log(`${git(where, 'diff', 'main')}\n${chatView(cid).messages.at(-1)!.text}`);
      console.log(`cost: $${((db.prepare('select sum(cost_usd) c from chat_messages').get() as any).c + (task?.cost_usd ?? 0)).toFixed(3)}`);
    }
  }
} catch (e) { console.log((e as Error).stack); check(`stopped early: ${(e as Error).message}`, false); } finally {
  await chrome.close(); if (yours?.pid) try { process.kill(-yours.pid, 'SIGTERM'); } catch {}
  P.stopAllDev(); await sleep(800); try { execFileSync('pkill', ['-f', `${FE.replace(/\/driver-web$/, '')}/`]); } catch {} clean();
}
writeFileSync(`${scratch}/result.txt`, checks.join('\n'));
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
