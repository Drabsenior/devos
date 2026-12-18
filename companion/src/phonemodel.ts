// The phone's own Whisper model (2026-12-18), for voice notes while the Mac can't be reached: a small multilingual one
// (base, 5-bit, about 60 MB), kept on the Mac and sent to the phone over the tailnet. The Mac fetches it once from
// whisper.cpp's model page on Hugging Face; the phone never downloads from the internet.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, renameSync, statSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { DATA } from './config.ts';

const NAME = 'ggml-base-q5_1.bin';
const URL_ = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${NAME}`;
const DIR = `${DATA}whisper/`;
const PATH = `${DIR}${NAME}`;
let fetching: Promise<void> | null = null;

async function fetchModel() {
  mkdirSync(DIR, { recursive: true });
  const r = await fetch(URL_);
  if (!r.ok || !r.body) throw new Error(`couldn't fetch the phone's speech model: HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 30e6) throw new Error('the phone speech model download was cut short');
  writeFileSync(`${PATH}.part`, buf); renameSync(`${PATH}.part`, PATH); rmSync(`${PATH}.sha256`, { force: true });
}

const sha256 = (p: string) => new Promise<string>((ok, no) => {
  const h = createHash('sha256'); createReadStream(p).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no);
});

export async function phoneModel(): Promise<{ path: string; size: number; sha256: string; name: string }> {
  if (!existsSync(PATH)) { fetching ??= fetchModel().finally(() => { fetching = null; }); await fetching; }
  let sum = existsSync(`${PATH}.sha256`) ? readFileSync(`${PATH}.sha256`, 'utf8').trim() : '';
  if (!sum) { sum = await sha256(PATH); writeFileSync(`${PATH}.sha256`, sum); }
  return { path: PATH, size: statSync(PATH).size, sha256: sum, name: NAME };
}
