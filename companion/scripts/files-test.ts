// Files attached on the phone (ADR 0045), the Mac's side: a file comes in pieces and goes on after a drop, and every message
// that names it carries its path here instead. A real companion server on its own port and data folder. No Claude calls
// (sorting fails at once: DEVOS_CLAUDE is /usr/bin/false); --claude instead sends a picture to a general chat and to a build
// for real (two short Haiku runs, and the note's sorting).
// Usage: npx tsx scripts/files-test.ts <scratch dir> [--claude]
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

if (!process.argv[2]) throw new Error('scratch dir required');
const scratch = resolve(process.argv[2]), real = process.argv.includes('--claude'), TOKEN = 'files-test-token-0123456789', PORT = real ? 8783 : 8784;
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects/demo`, { recursive: true });
Object.assign(process.env, { DEVOS_DATA: `${scratch}/data/`, DEVOS_PROJECTS: `${scratch}/projects`, DEVOS_CLAUDE: real ? `${homedir()}/.local/bin/claude` : '/usr/bin/false', DEVOS_STT: 'off', DEVOS_QUIET: '0-24', DEVOS_CHECKS: '0', DEVOS_MODEL: 'haiku' });
for (const a of [['init', '-q', '-b', 'main'], ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', ['-C', `${scratch}/projects/demo`, ...a]);
const { makeServer } = await import('../src/server.ts');
const { splitFiles, withFiles } = await import('../src/files.ts');
const { closedToAssess } = await import('../src/folders.ts');
const { db } = await import('../src/db.ts');
const server = makeServer(TOKEN); await new Promise<void>(r => server.listen(PORT, '127.0.0.1', r));

let failed = 0; const check = (n: string, ok: boolean, d: unknown = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && d ? ` (${typeof d === 'string' ? d : JSON.stringify(d)})` : ''}`); };
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}` }, body: body === undefined ? undefined : body instanceof Buffer ? new Uint8Array(body) : JSON.stringify(body) });
  const b = Buffer.from(await r.arrayBuffer()); let j: any = null; try { j = JSON.parse(b.toString()); } catch {}
  return { status: r.status, j, b, type: r.headers.get('content-type') };
};
const newId = () => randomBytes(8).toString('hex');
/** As the phone does it: piece by piece, going on from what the Mac says it has. */
const bring = async (name: string, bytes: Buffer, piece = 1 << 20) => {
  const id = newId(); let at = 0;
  for (;;) { const r = await call('POST', `/api/files/${id}/${encodeURIComponent(name)}?at=${at}&size=${bytes.length}`, bytes.subarray(at, at + piece)); if (r.j.received === id) return { id, line: `📎 ${id}/${name}` }; at = r.j.have; }
};
const files = `${scratch}/data/files`;

if (!real) {
  // In pieces
  const big = randomBytes(2_500_000), id = newId(), url = (at: number, size = big.length) => `/api/files/${id}/log-ñ.bin?at=${at}&size=${size}`;
  let r = await call('POST', url(0), big.subarray(0, 1_000_000));
  check('a first piece: it says how much it has, and not that it has it all', r.j.have === 1_000_000 && !r.j.received, r.j);
  r = await call('POST', url(2_000_000), big.subarray(2_000_000));
  check("a piece that doesn't follow isn't used", r.j.have === 1_000_000, r.j);
  r = await call('POST', url(0), big.subarray(0, 1_000_000));
  check('the first piece again (its answer was lost) is not added twice', r.j.have === 1_000_000, r.j);
  check('a message sent before its file is whole is refused, so the phone keeps it', (await call('POST', '/api/inbox', { text: `Look\n\n📎 ${id}/log-ñ.bin` })).status === 400);
  r = await call('POST', url(1_000_000), big.subarray(1_000_000));
  check('the rest: received, and the same as was sent', r.j.received === id && readFileSync(`${files}/${id}/log-ñ.bin`).equals(big), r.j);
  check('sent again: received at once', (await call('POST', url(0), Buffer.alloc(0))).j.received === id);
  const got = await call('GET', `/api/files/${id}/${encodeURIComponent('log-ñ.bin')}`);
  check('the phone can fetch it back', got.b.equals(big));
  check('not without the token', (await fetch(`http://127.0.0.1:${PORT}/api/files/${id}/x`)).status === 403);
  for (const bad of ['..%2F..%2Ftoken', '.part', 'a%20b', 'a%2Fb']) check(`a name like ${bad} is refused`, (await call('POST', `/api/files/${newId()}/${bad}?at=0&size=1`, Buffer.from('x'))).status === 404 && (await call('GET', `/api/files/${id}/${bad}`)).status === 404);
  check('over 2 GB is refused, in words', /2 GB/.test((await call('POST', `/api/files/${newId()}/a.mp4?at=0&size=${3 * 1024 ** 3}`, Buffer.from('x'))).j.error ?? ''));
  check('an empty file is a file too', existsSync(`${files}/${(await bring('empty.txt', Buffer.alloc(0))).id}/empty.txt`));

  // In every kind of message
  const a = await bring('notes.txt', Buffer.from('hello')), path = `📎 ${files}/${a.id}/notes.txt`;
  const it = (await call('POST', '/api/inbox', { text: `What is in this?\n\n${a.line}` })).j.item;
  check('a note: the line has the path on this Mac', it.text === `What is in this?\n\n${path}`, it.text);
  const edited = (await call('POST', `/api/inbox/${it.id}/edit`, { text: `And in this one?\n\n${path}`, route: false }));
  check('its words corrected, with the file as the Mac wrote it: unchanged', edited.j.item?.text === `And in this one?\n\n${path}`, edited.j);
  const only = (await call('POST', '/api/ideas', { kind: 'reminder', text: a.line, urgency: 'week' })).j.idea;
  check('only a file: named after it, not after its path', only?.title === 'notes.txt' && only.text === path, only);
  const task = (await call('POST', '/api/tasks', { project: 'demo', prompt: `Use it\n\n${a.line}`, queue: true })).j.task;
  check('a task', task?.prompt === `Use it\n\n${path}`, task);
  const two = await bring('b.txt', Buffer.from('b'));
  const chat = (await call('POST', '/api/chats', { text: `${a.line}\n${two.line}` })).j;
  check('a chat with only files: named after them', chat.chat?.title === 'notes.txt, b.txt', chat);
  const answers = await withFiles({ decision: 'allow', answers: { 'Which logo?': `This one\n\n${a.line}` }, comments: [{ line: 3, text: a.line }] });
  check("inside answers to Claude's questions and line comments too", answers.answers['Which logo?'] === `This one\n\n${path}` && answers.comments[0].text === path && answers.comments[0].line === 3, answers);
  check('a file that never came: refused, in words', /Attach it again/.test((await call('POST', '/api/inbox', { text: `x\n\n📎 ${newId()}/gone.jpg` })).j.error ?? ''));
  check('words that only look like it stay as typed', (await call('POST', '/api/inbox', { text: 'I like 📎 paper/clips' })).j.item?.text === 'I like 📎 paper/clips');

  // What Claude can't open as it is
  execFileSync('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=10', '-pix_fmt', 'yuv420p', `${scratch}/clip.mp4`]);
  const v = await bring('clip.mp4', readFileSync(`${scratch}/clip.mp4`));
  const vt: string = (await call('POST', '/api/inbox', { text: `See\n\n${v.line}` })).j.item.text;
  check('a video: its line names its stills, and they are there', vt.includes(`(a video, 4 s; 4 stills from it, in order: ${files}/${v.id}/stills/01.jpg to 04.jpg)`) && existsSync(`${files}/${v.id}/stills/04.jpg`), vt);
  check('…and it is still seen as one file', splitFiles(vt).names[0] === 'clip.mp4' && splitFiles(vt).words === 'See', splitFiles(vt));
  const broken = await bring('broken.mov', Buffer.from('not a video'));
  check('a video nothing can be made of still goes, and says so', /no stills could be made/.test((await call('POST', '/api/inbox', { text: broken.line })).j.item?.text ?? ''));
  execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', `${files}/${v.id}/stills/01.jpg`, '--out', `${scratch}/p.heic`], { stdio: 'ignore' });
  const h = await bring('IMG_1.heic', readFileSync(`${scratch}/p.heic`));
  const ht: string = (await call('POST', '/api/inbox', { text: h.line })).j.item.text;
  check('an iPhone photo (HEIC): a JPEG of it', ht === `📎 ${files}/${h.id}/IMG_1.jpg` && existsSync(`${files}/${h.id}/IMG_1.jpg`), ht);
  check("the assessments may read what was attached, still nothing else of DevOS's own", closedToAssess(scratch, `${files}/${a.id}/notes.txt`) === null && closedToAssess(scratch, `${scratch}/data/token`) !== null && closedToAssess(scratch, `${files}/../token`) !== null);
} else {
  // A picture with a number only seeing it tells.
  execFileSync('/usr/bin/swift', ['-e', `import AppKit
let i = NSImage(size: NSSize(width: 500, height: 200)); i.lockFocus(); NSColor.white.setFill(); NSRect(x: 0, y: 0, width: 500, height: 200).fill()
("7341" as NSString).draw(at: NSPoint(x: 90, y: 40), withAttributes: [.font: NSFont.boldSystemFont(ofSize: 110), .foregroundColor: NSColor.black]); i.unlockFocus()
try! NSBitmapImageRep(data: i.tiffRepresentation!)!.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "${scratch}/n.png"))`]);
  const p = await bring('number.png', readFileSync(`${scratch}/n.png`));
  const wait = async (f: () => any) => { for (let i = 0; i < 90; i++) { const v = f(); if (v) return v; await new Promise(r => setTimeout(r, 1000)); } return null; };
  const inChat = async () => {
    const c = (await call('POST', '/api/chats', { text: `Which number is in this picture? Just the number.\n\n${p.line}`, pick: { model: 'haiku' } })).j;
    const m = await wait(() => db.prepare("select text, status, error from chat_messages where chat_id = ? and role = 'claude' and status != 'writing'").get(c.chat.id));
    check('a general chat sees the picture', /7341/.test(m?.text ?? ''), m);
  };
  const inBuild = async () => {
    const t = (await call('POST', '/api/tasks', { project: 'demo', prompt: `Write the number in this picture to number.txt. Nothing else.\n\n${p.line}`, pick: { model: 'haiku' } })).j.task;
    await wait(() => !['running', 'queued'].includes((db.prepare('select status from tasks where id = ?').get(t.id) as any).status));
    const row = db.prepare('select status, worktree, result from tasks where id = ?').get(t.id) as any;
    const asked = db.prepare("select title from approvals where task_id = ? and tool = 'Read'").all(t.id);
    check('a build sees the picture, without asking on the phone', existsSync(`${row.worktree}/number.txt`) && /7341/.test(readFileSync(`${row.worktree}/number.txt`, 'utf8')) && !asked.length, { ...row, asked });
  };
  await Promise.all([inChat(), inBuild()]);
}
console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
