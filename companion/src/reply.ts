// How Claude writes to the developer, in chats and builds alike (asked 2026-12-24: "the responses are often very long and
// hard to understand", their choice: "short, plain words", ADR 0026). Builds had no rule at all: their summaries ran to
// 1,000 to 1,900 characters. It is about what they read, never about how thoroughly the work is done.
// The developer's own answer style (the app's "How answers are written") comes on top and wins, now in builds too.
import { db } from './db.ts';
import { FILES_RULE } from './files.ts';

export const REPLY_RULE = `How to write to the developer. They read on a phone, between other things, and found replies too long and too hard to follow:
- The first sentence is the answer: what they asked, or whether what they wanted works now. No preamble.
- Then only what they need to act or decide. Most replies fit in 80 words, a finished build's in 120. Go longer only when
  they ask for detail or a plan, or when something shorter would mislead them. They can always ask for more.
- Everyday words, short sentences, one idea in each. Say what it means for them, not how the code does it. Name a file,
  a function or a command only when they have to open it, type it or decide about it.
- A list only for things that really are several, at most five short lines. No headings or tables in a short reply.
- Leave out: the steps you took, each check that passed ("tests pass" is enough), what they already know, and side
  findings that change nothing for them.
- Never leave out, however short: what doesn't work or wasn't checked, what they must do next, a choice you made for them,
  and any risk to their data, money or users. One plain line each.
- When you see a next step really worth taking, offer that one, in one line.
A message that asks for a format of its own gets that format. All this is about what you write to them, not about the work:
read, think, build and check as well as ever, and keep code, plans and documents they ask for complete.`;

// ---- The developer's own style: everywhere, plus per project (asked 2026-12-14). ----
db.exec('create table if not exists settings (key text primary key, value text not null)');

/** Ready-made answer styles; any mix, plus their own words. */
export const STYLES: Record<string, string> = {
  'Short': 'Keep it even shorter: the answer, and only what they cannot do without.',
  'Plain language': 'Explain in plain, everyday words; avoid jargon, or explain a term in a few words when it is needed.',
  'Step by step': 'Lay out reasoning or instructions as numbered steps.',
  'With examples': 'Give a concrete example for each main point.',
  'Technical': 'Go into technical detail: names, APIs, trade-offs and edge cases.',
  'Challenge me': 'Push back on weak ideas and point out risks they may be missing.',
};
export type Style = { presets: string[]; text: string };
export function readStyle(key: string): Style | null {
  const v = (db.prepare('select value from settings where key = ?').get(key) as { value: string } | undefined)?.value; if (!v) return null;
  try { const j = JSON.parse(v); return { presets: (j.presets ?? []).filter((p: string) => p in STYLES), text: String(j.text ?? '') }; } catch { return null; }
}

/** What a chat or a build in this project is told about its replies: the rule, then the developer's own style on top. */
export function replyRule(project: string | null): string {
  const own = [readStyle('chat_style'), project && project !== 'general' ? readStyle(`chat_style:${project}`) : null]
    .flatMap(s => s ? [...s.presets.map(p => STYLES[p]), ...(s.text ? [s.text] : [])] : []);
  const rule = `${REPLY_RULE}\n\n${FILES_RULE}`;
  return own.length ? `${rule}\nThey also chose this for how you write; where it differs from the above, it wins:\n${own.map(p => `- ${p}`).join('\n')}` : rule;
}
