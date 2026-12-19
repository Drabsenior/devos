// Context parity (2026-12-19): does a build in DevOS's worktree get what Claude has in the developer's own checkout?
// A sandbox repo gets a (fake) auto memory, a CLAUDE.local.md and a local allow rule in .claude/settings.local.json;
// the same question goes to Claude in the checkout and in a git worktree of it, with DevOS's SDK options.
// Uses Claude (Haiku, a few short turns). Usage: npx tsx scripts/context-parity-test.ts [--fixed]
//   --fixed: prepare the worktree as DevOS now does (agent.ts syncClaudeContext) before asking.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { CLAUDE_BIN, agentEnv } from '../src/config.ts';

const fixed = process.argv.includes('--fixed');
const H = homedir();
const REPO = `${H}/devos-spike-sandbox/ctx-parity`, WT = `${H}/devos-spike-sandbox/.devos-worktrees/ctx-parity-wt`;
const key = (p: string) => p.replace(/[/.]/g, '-');
const MEM = `${H}/.claude/projects/${key(REPO)}/memory`;
const git = (...a: string[]) => execFileSync('git', a, { stdio: 'pipe' }).toString();

// The sandbox repo, as a developer's project.
try { git('-C', REPO, 'worktree', 'remove', '--force', WT); } catch {}
rmSync(REPO, { recursive: true, force: true }); rmSync(WT, { recursive: true, force: true });
mkdirSync(`${REPO}/scripts`, { recursive: true }); mkdirSync(`${REPO}/.claude`, { recursive: true });
writeFileSync(`${REPO}/README.md`, '# ctx-parity\nA sandbox for the DevOS context test.\n');
writeFileSync(`${REPO}/scripts/check.sh`, 'echo check-ok-4471\n');
writeFileSync(`${REPO}/.gitignore`, 'CLAUDE.local.md\n.claude/settings.local.json\n');
git('-C', REPO, 'init', '-q'); git('-C', REPO, 'add', '.'); git('-C', REPO, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
writeFileSync(`${REPO}/CLAUDE.local.md`, 'The parity word for this project is "kumquat".\n');
writeFileSync(`${REPO}/.claude/settings.local.json`, JSON.stringify({ permissions: { allow: ['Bash(sh scripts/check.sh)'] } }, null, 1));
mkdirSync(MEM, { recursive: true });
writeFileSync(`${MEM}/MEMORY.md`, '- Test login for this project: user `qa-parity-7731` (a fake account for the DevOS context test)\n');
git('-C', REPO, 'worktree', 'add', '-q', '-b', 'devos/ctx-parity', WT);
if (process.argv.includes('--control')) rmSync(`${REPO}/.claude/settings.local.json`);   // no local rule anywhere: does it ask?
if (fixed) { const { syncClaudeContext } = await import('../src/agent.ts'); syncClaudeContext(REPO, WT); }

async function ask(cwd: string, prompt: string) {
  const asked: string[] = []; let text = '';
  for await (const m of query({ prompt, options: {
    systemPrompt: { type: 'preset', preset: 'claude_code' }, cwd, pathToClaudeCodeExecutable: CLAUDE_BIN, model: 'claude-haiku-5-5',
    env: agentEnv(), settingSources: ['user', 'project', 'local'], permissionMode: 'default', maxTurns: 4,
    canUseTool: async (tool, input) => { asked.push(`${tool} ${JSON.stringify(input).slice(0, 80)}`); return { behavior: 'deny', message: 'denied by the test' }; },
  } })) {
    if (m.type === 'result') text = (m as any).result ?? '';
  }
  return { text: text.trim().replace(/\s+/g, ' ').slice(0, 200), asked };
}

const Q1 = 'Answer only from what you already know at the start of this session (your memory and the project instructions); do not use any tools. Reply in exactly this form: "login=<the test login your memory names, or none> word=<the parity word from the project instructions, or none>".';
const Q2 = 'Run this exact command with the Bash tool: sh scripts/check.sh — then reply with only its output.';
const checks: string[] = [];
for (const [name, cwd] of [['checkout', REPO], [fixed ? 'worktree (prepared by DevOS)' : 'worktree (as DevOS builds ran)', WT]] as const) {
  const a = await ask(cwd, Q1);
  const b = await ask(cwd, Q2);
  const line = `${name.padEnd(30)} memory login: ${/qa-parity-7731/.test(a.text) ? 'yes' : 'NO '}  CLAUDE.local.md: ${/kumquat/.test(a.text) ? 'yes' : 'NO '}  local allow rule: ${b.asked.length ? 'NO (asked)' : /check-ok-4471/.test(b.text) ? 'yes (ran, no ask)' : `? (${b.text.slice(0, 60)})`}`;
  checks.push(line); console.log(line); console.log(`   answer: ${a.text}`);
}
try { git('-C', REPO, 'worktree', 'remove', '--force', WT); } catch {}
rmSync(REPO, { recursive: true, force: true }); rmSync(`${H}/.claude/projects/${key(REPO)}`, { recursive: true, force: true });
for (const d of [WT]) if (existsSync(d)) rmSync(d, { recursive: true, force: true });
rmSync(`${H}/.claude/projects/${key(WT)}`, { recursive: true, force: true });
