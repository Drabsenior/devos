// What speech-to-text got wrong before: learned from "X not Y" and from corrected transcripts, applied to later memos;
// ordinary sentences teach nothing; a misheard memo doesn't add to the vocabulary. No model calls.
// Usage: npx tsx scripts/heard-test.ts <scratch dir>
import { rmSync, mkdirSync } from 'node:fs';
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(`${scratch}/projects`, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`; process.env.DEVOS_CLAUDE_PROJECTS = `${scratch}/claude`;

await import('../src/threads.ts'); await import('../src/voice.ts');
const { db, now } = await import('../src/db.ts');
const { addIdeaProject, createIdea } = await import('../src/ideas.ts');
const { context } = await import('../src/inbox.ts');
const { vocabulary } = await import('../src/vocab.ts');
const h = await import('../src/heard.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };

for (const p of ['seeb', 'seeb-chatbot-frontend', 'ecallsai-backend', 'taxi-pay-server', 'taxi-pay-admin', 'devos-app']) addIdeaProject(p, '');
check('before Haiku: names from the folders, parts dropped', h.spokenNames().some(n => n.name === 'Taxi Pay' && n.projects.length === 2), h.spokenNames().map(n => n.name).join(', '));
db.prepare("insert or replace into settings (key, value) values ('spoken_names', ?)").run(JSON.stringify({ of: 'test', names: [
  { name: 'Seeb AI', projects: ['seeb', 'seeb-chatbot-frontend'], sounds: ['CBI', 'see by'] }, { name: 'Ecalls AI', projects: ['ecallsai-backend'], sounds: ['equals AI'] },
  { name: 'TaxiPay', projects: ['taxi-pay-server', 'taxi-pay-admin'], sounds: [] }, { name: 'DevOS', projects: ['devos-app'], sounds: ['devil is'] }] }));

check('CBI sounds like Seeb AI', h.alike('CBI', 'Seeb AI') > 0.7, h.alike('CBI', 'Seeb AI').toFixed(2));
check('equals AI sounds like Ecalls AI', h.alike('equals AI', 'Ecalls AI') > 0.9);
check("Postgres doesn't sound like Redis", h.alike('Postgres', 'Redis') < 0.55, h.alike('Postgres', 'Redis').toFixed(2));

check('never corrected, but it can only be the name', h.applyFixes('my equals AI chatbot, or "seb-ai", or Sib AI') === 'my Ecalls AI chatbot, or "Seeb AI", or Seeb AI', h.applyFixes('my equals AI chatbot, or "seb-ai", or Sib AI'));
check('a lone acronym and ordinary words stay', h.applyFixes('the CBI, a tax pay form, seeb.ai and the AI') === 'the CBI, a tax pay form, seeb.ai and the AI', h.applyFixes('the CBI, a tax pay form, seeb.ai and the AI'));

// The memo of 2026-12-23, then what was typed in its chat.
const memo = 'It still says powered by equals AI. I want it to say powered by CBI, both of them. Use Postgres and the logout page.';
db.prepare("insert into inbox (id, text, source, status, transcript, created_at, updated_at) values ('aaaaaaaa', ?, 'voice', 'filed', ?, ?, ?)").run(memo, memo, now(), now());
const note = createIdea({ project: 'seeb', text: 'Change it to "Powered by CBI" everywhere, CBI in both.', title: 'Powered by CBI', inbox_id: 'aaaaaaaa', urgency: 'week' } as any);
createIdea({ project: 'seeb', text: 'Send the invoice with Stripe and Twilio. Then Stripe again with Twilio.', title: 'Bill with Stripe', urgency: 'week' } as any);
const v = vocabulary();
check("a misheard memo doesn't add to the vocabulary", !v.includes('CBI') && v.includes('Stripe'), v.slice(6).join(', '));

check('"No seeb ai not cbi" is learned, in their spelling', h.learnFromMessage('No seeb ai not cbi')[0]?.meant === 'Seeb AI');
check('the next memo is right', h.applyFixes('Use the CBI logo. Is CBI, or cbi.com, live?') === 'Use the Seeb AI logo. Is Seeb AI, or cbi.com, live?', h.applyFixes('Use the CBI logo. Is CBI, or cbi.com, live?'));
check('inside other words nothing changes', h.applyFixes('The CBIT exam') === 'The CBIT exam');
check('a correction said out loud keeps its words', h.applyFixes('Seeb AI, not CBI') === 'Seeb AI, not CBI');
check('"Use Redis, not Postgres" teaches nothing', h.learnFromMessage('Use Redis, not Postgres').length === 0);
check('"staging not production" teaches nothing', h.learnFromMessage('staging not production').length === 0);
check('something never heard teaches nothing', h.learnFromMessage('b2c not b2b').length === 0);
check('one real name for another teaches nothing', h.learnFromMessage('Ecalls AI not Seeb AI').length === 0 && h.listFixes().length === 1);

// A transcript corrected before it's sent, or in its note.
const box = 'Open the calls AI backend and check the login page'; h.heardNow(box, box);
check('corrected in the message box: learned', h.learnFromMessage('Open the Ecalls AI backend and check the login page')[0]?.heard === 'calls ai');
check('and applied', h.applyFixes('the calls AI chatbot') === 'the Ecalls AI chatbot', h.applyFixes('the calls AI chatbot'));
check('an ordinary word stays: "one equals two"', h.applyFixes('one equals two') === 'one equals two', h.applyFixes('one equals two'));
h.learnFromEdit('fix the login page on the server today', 'fix the logout page on the server today');
check('a change of mind (login, logout) is never applied', h.applyFixes('fix the login page') === 'fix the login page');
h.learnFromEdit('add a new future to the server', 'add a new feature to the server'); h.learnFromEdit('add one more future to the server', 'add one more feature to the server');
check('an ordinary word is only a hint', h.applyFixes('in the future') === 'in the future' && h.soundsText().includes('"future" was "feature"'));
check('a rewrite teaches nothing', h.learnFromEdit('some words about the taxi server that I said', 'Completely different: ship the new design on Monday please').length === 0);

const ctx = context('Change the footer', true);
check('the cleaner is told the sounds and the fixes', ctx.includes('may be written "CBI"') && ctx.includes('"cbi" was "Seeb AI"'));
h.learnFromMessage('CBI not Seeb AI');
db.prepare("update inbox set transcript = transcript || ' Seeb AI' where id = 'aaaaaaaa'").run(); h.learnFromMessage('CBI not Seeb AI');
check('the opposite correction forgets it', !h.listFixes().some(f => f.heard === 'cbi') && h.applyFixes('the CBI logo') === 'the CBI logo');
void note;
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(checks.every(c => c.startsWith('PASS')) ? 0 : 1);
