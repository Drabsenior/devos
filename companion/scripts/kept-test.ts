// Nothing typed or recorded on the phone is lost or doubled (ADR 0024), the Mac's side: the phone sends each item with its
// own id until the Mac answers "received". Checked against a real companion server in its own process and data folder: the
// same item twice, twice at once, an answer that never arrives, a connection cut halfway, the companion killed right after,
// refusals, a broken voice stream whose whole recording comes later, and an old "yes" that must not approve a push.
// No Claude calls: sorting and answering fail at once here (DEVOS_CLAUDE is /usr/bin/false), which loses nothing either.
// Usage: npx tsx scripts/kept-test.ts <scratch dir>
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const scratch = resolve(process.argv[2] ?? ''); if (!process.argv[2]) throw new Error('scratch dir required');
const PORT = 8797, TOKEN = 'kept-test-token-0123456789';
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE: '/usr/bin/false', DEVOS_STT: 'off', DEVOS_QUIET: '0-24' });
if (process.env.PHASE === 'server') {
  const { makeServer } = await import('../src/server.ts');
  makeServer(TOKEN).listen(PORT, '127.0.0.1', () => console.log('up'));
} else {
  rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects/demo`, { recursive: true });
  for (const a of [['init', '-q', '-b', 'main'], ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', ['-C', `${scratch}/projects/demo`, ...a]);
  let mac: ChildProcess;
  const on = async () => { mac = spawn('node_modules/.bin/tsx', ['scripts/kept-test.ts', scratch], { env: { ...process.env, PHASE: 'server', NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'pipe', 'inherit'], detached: true });
    await new Promise<void>(r => mac.stdout!.on('data', d => { if (/up/.test(String(d))) r(); })); };
  const kill = async () => { const gone = new Promise(r => mac.on('exit', r)); process.kill(-mac.pid!, 'SIGKILL'); await gone; };
  const post = async (path: string, body: unknown, cid?: string, raw?: Buffer) => {
    const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': raw ? 'application/octet-stream' : 'application/json', ...(cid ? { 'x-devos-cid': cid } : {}) }, body: raw ? new Uint8Array(raw) : JSON.stringify(body) });
    return { status: r.status, j: await r.json() as any };
  };
  /** A request the phone never hears the answer of: `part` of it is sent (all, or cut halfway), then the connection is gone. */
  const lost = (path: string, body: unknown, cid: string, part: 'all' | 'half') => new Promise<void>(r => {
    const b = Buffer.from(JSON.stringify(body)), s = connect(PORT, '127.0.0.1', () => {
      s.write(`POST ${path} HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${TOKEN}\r\ncontent-type: application/json\r\nx-devos-cid: ${cid}\r\ncontent-length: ${b.length}\r\n\r\n`);
      s.write(part === 'all' ? b : b.subarray(0, b.length >> 1), () => setTimeout(() => { s.destroy(); setTimeout(r, 300); }, 5));
    }); s.on('error', () => {});
  });
  const rows = (sql: string, ...a: string[]) => { const d = new DatabaseSync(`${scratch}/data/devos.sqlite`, { readOnly: true }); try { return d.prepare(sql).all(...a) as any[]; } finally { d.close(); } };
  const notes = (text: string) => rows('select * from inbox where text = ?', text);
  const out: string[] = []; const check = (n: string, ok: boolean, d = '') => { out.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(out.at(-1)); };
  const wav = (s: number) => { const n = s * 32000, h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(n, 40); return Buffer.concat([h, Buffer.alloc(n, 7)]); };

  await on();
  try {
    const st = await (await fetch(`http://127.0.0.1:${PORT}/api/status`, { headers: { authorization: `Bearer ${TOKEN}` } })).json() as any;
    check('the Mac says it answers "received"', st.receipts === true);

    // A typed note.
    let a = await post('/api/inbox', { text: 'one note' }, 'note0001'), b = await post('/api/inbox', { text: 'one note' }, 'note0001');
    check('a note is confirmed with its own id', a.status === 200 && a.j.received === 'note0001' && a.j.item.text === 'one note');
    check('sent again, it is still one note, with the same answer', b.j.received === 'note0001' && b.j.item.id === a.j.item.id && notes('one note').length === 1);
    const both = await Promise.all([1, 2, 3].map(() => post('/api/inbox', { text: 'three at once' }, 'note0002')));
    check('three tries at once: one note', both.every(r => r.j.received === 'note0002') && notes('three at once').length === 1);
    await lost('/api/inbox', { text: 'the answer never came' }, 'note0003', 'all');
    check('the Mac had it, the phone did not hear so', notes('the answer never came').length === 1);
    b = await post('/api/inbox', { text: 'the answer never came' }, 'note0003');
    check('…its next try is confirmed, and it is one note', b.j.received === 'note0003' && notes('the answer never came').length === 1);
    await lost('/api/inbox', { text: 'cut off halfway through sending' }, 'note0004', 'half');
    check('cut halfway: nothing half-written on the Mac', rows("select * from inbox where text like 'cut off%'").length === 0 && !rows("select * from receipts where cid = 'note0004'").length);
    b = await post('/api/inbox', { text: 'cut off halfway through sending' }, 'note0004');
    check('…the next try brings all of it', b.j.received === 'note0004' && notes('cut off halfway through sending').length === 1);

    // The companion dies the moment it has answered (no chance to tidy up), then comes back.
    b = await post('/api/inbox', { text: 'then the Mac went off' }, 'note0005'); await kill(); await on();
    check('confirmed, then killed: the note is there after the restart', b.j.received === 'note0005' && notes('then the Mac went off').length === 1);
    a = await post('/api/inbox', { text: 'then the Mac went off' }, 'note0005');
    check('…and sending it again after the restart adds nothing', a.j.received === 'note0005' && notes('then the Mac went off').length === 1);

    // Refused: no "received", so the phone keeps it; nothing is ever cut short.
    const long = 'word '.repeat(3000).trim(), over = 'x'.repeat(20_001);
    b = await post('/api/inbox', { text: long }, 'note0006');
    check('a 15,000 character note is kept whole', b.j.received === 'note0006' && notes(long).length === 1);
    b = await post('/api/inbox', { text: over }, 'note0007');
    check('one that is too long is refused with a reason, not cut', b.status === 400 && !b.j.received && /too long/.test(b.j.error) && !rows("select * from receipts where cid = 'note0007'").length);
    b = await post('/api/inbox', { text: 'shorter now' }, 'note0007');
    check('…and a refused id can still be taken later', b.j.received === 'note0007');

    // Everything else that is typed: chats, reminders, tasks.
    const say = () => post('/api/chats', { text: 'a question from the train' }, 'chat0001'); const c1 = await say(), c2 = await say();
    check('a chat message sent twice is said once', c2.j.chat.id === c1.j.chat.id && rows("select * from chat_messages where role = 'you' and text = 'a question from the train'").length === 1);
    for (let i = 0; i < 2; i++) b = await post('/api/ideas', { kind: 'reminder', text: 'renew the domain', urgency: 'week', due_at: '2027-02-01' }, 'remind01');
    const rem = rows("select * from ideas where text = 'renew the domain'");
    check('a reminder sent twice is one, with its date', rem.length === 1 && rem[0].due_at === '2027-02-01' && rem[0].kind === 'reminder' && b.j.received === 'remind01');
    for (let i = 0; i < 2; i++) b = await post('/api/tasks', { project: 'demo', prompt: 'a task from the train', queue: true }, 'task0001');
    check('a task sent twice is started once', rows("select * from tasks where prompt = 'a task from the train'").length === 1 && b.j.received === 'task0001' && !!b.j.task.id);
    b = await post('/api/chats/00000000/say', { text: 'to a chat that is gone' }, 'chat0002');
    check('a message to a deleted chat is refused, not swallowed', b.status === 400 && !b.j.received && /no such chat/.test(b.j.error));

    // Voice. A stream that broke: what arrived was filed (or dismissed) before the whole recording came.
    const audio = () => readdirSync(`${scratch}/data/audio`).filter(f => statSync(`${scratch}/data/audio/${f}`).size > 90_000).length;
    const edit = (sql: string) => { const d = new DatabaseSync(`${scratch}/data/devos.sqlite`); try { d.exec(`pragma busy_timeout = 3000; ${sql}`); } finally { d.close(); } };
    for (const [cid, status] of [['voice001', 'filed'], ['voice002', 'dismissed'], ['voice003', 'sent']]) {
      const l = await post(`/api/voice/live?cid=${cid}`, {}); edit(`update inbox set status = '${status}', partial = 1, audio = 'part.wav', text = 'only the start' where id = '${l.j.item.id}'`);
      const n = audio(), w = await post(`/api/inbox/voice?ext=wav&cid=${cid}`, null, undefined, wav(3)), again = await post(`/api/inbox/voice?ext=wav&cid=${cid}`, null, undefined, wav(3));
      check(`only the start was ${status}: the whole recording is still kept, once`, w.j.item.id !== l.j.item.id && audio() === n + 1 && again.j.item.id === w.j.item.id);
    }
    const v = await post('/api/inbox/voice?ext=wav&cid=voice004', null, undefined, wav(3));
    edit(`update inbox set status = 'new', text = 'rough words' where id = '${v.j.item.id}'`);
    const r = await fetch(`http://127.0.0.1:${PORT}/api/inbox/voice?ext=wav&cid=voice004`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'x-devos-text': Buffer.from('the words as corrected').toString('base64'), 'x-devos-text-edited': '1' }, body: new Uint8Array(wav(3)) });
    check('words corrected on the phone after a lost answer still count', r.status === 200 && rows('select text from inbox where id = ?', v.j.item.id)[0].text === 'the words as corrected');

    // Changes to what the Mac already has, that waited on the phone.
    for (let i = 0; i < 50 && rows("select 1 from inbox where status in ('routing', 'transcribing')").length; i++) await new Promise(r => setTimeout(r, 100));   // its own writes done, before ours
    edit(`update inbox set status = 'filed', text = 'as heard', idea_id = '${rem[0].id}' where id = '${v.j.item.id}'; update ideas set text = 'as heard' where id = '${rem[0].id}'`);
    const note = () => rows('select text from ideas where id = ?', rem[0].id)[0].text as string;
    b = await post(`/api/inbox/${v.j.item.id}/edit`, { text: 'as corrected', route: false, late: true }, 'edit0001');
    check('a correction that comes after the memo was filed goes into its note', b.j.received === 'edit0001' && note() === 'as corrected');
    b = await post(`/api/ideas/${rem[0].id}`, { text: 'my edit', title: 'mine', was: 'as heard', late: true }, 'edit0002');
    check('a late edit never overwrites what the note became since: refused, so the phone keeps it', b.status === 400 && !b.j.received && note() === 'as corrected', b.j.error);
    b = await post(`/api/ideas/${rem[0].id}`, { text: 'my edit', title: 'mine', was: 'as corrected', late: true }, 'edit0002');
    check('…and goes in when the note is as it was', b.j.received === 'edit0002' && note() === 'my edit');
  } finally { await kill().catch(() => {}); }

  // In this process: a first try still being worked on when the phone gives up and tries again; and an old "yes".
  const { once, receipt } = await import('../src/receipts.ts');
  let ran = 0; const slow = async (res: any) => { ran++; await new Promise(r => setTimeout(r, 200)); return receipt(res, 200, { answer: ran }); };
  const r1 = {} as any, r2 = {} as any;
  const [x, y] = await Promise.all([once('slow0001', '/t', r1, () => slow(r1)), once('slow0001', '/t', r2, () => slow(r2))]);
  check('tried again while the first is still under way: done once, same answer', ran === 1 && x === null && y?.received === 'slow0001' && y?.answer === 1);

  const chat = await import('../src/chat.ts'), { getApproval } = await import('../src/db.ts');
  const c = chat.say(null, 'hello').chat.id, abort = new AbortController();
  const { queueAsk, dropAsk } = await import('../src/asks.ts');
  const card = () => { const q = queueAsk({ chat_id: c }, 'Bash', { command: 'git push' }, null, { signal: abort.signal }); chat.holding.set(c, new Set([{ ask: q.id, end: () => dropAsk(q.id) }])); return q.id; };
  const old = card(); chat.say(c, 'yes', null, null, false, null, { late: true });
  check('a "yes" that waited on the phone does not approve a push', getApproval(old)?.status !== 'allowed', getApproval(old)?.status);
  const nowCard = card(); chat.say(c, 'yes');
  check('…a "yes" typed under the card still does', getApproval(nowCard)?.status === 'allowed');
  console.log(`\n${out.filter(l => l.startsWith('PASS')).length}/${out.length} passed`);
  process.exit(out.some(l => l.startsWith('FAIL')) ? 1 : 0);
}
