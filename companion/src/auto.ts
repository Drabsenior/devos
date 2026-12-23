// "Auto" model and effort (asked 2026-12-23: "automatically switch between models and effort smartly, understanding the
// level of intelligence needed, so it won't waste advanced model tokens on meaningless tasks, or take too long for no
// reason"). Claude Code has no such setting (its docs, 2.1.357: fixed models, "opusplan" for plan vs. execution, and
// adaptive thinking inside one model), so DevOS picks, per job, the cheapest model and effort that should do it well:
// - a build: Haiku reads the job and picks (5 to 7 s and about $0.0005, measured 2026-12-23: nothing next to a build);
// - a chat message: rules, instantly (a Haiku pick would add those seconds to every answer). Real work in a chat becomes
//   a build, and the build is picked for.
// A build that only resumes by itself (after the Mac was offline) keeps the model it had.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { CLAUDE_BIN, DATA, agentEnv } from './config.ts';
import { macChoice, type Effort } from './claude.ts';

export type Pick = { model: 'haiku' | 'sonnet' | 'opus'; effort: Effort; why: string };

/** "Deploy it", "yes, push that to main": Auto uses the model they use at the Mac (asked 2026-12-23: "deploy with the model
 *  I usually use"; that day "Yes deploy it" went to Haiku, as a quick question). A question about deploying isn't one. */
export function deployPick(text: string): { model: string; effort: Effort | null; why: string } | null {
  const t = text.trim();
  if (t.length > 400 || /\?\s*$/.test(t) || /^\W*(why|is|are|was|did|does|do you|can|could|how|what|when|where|which|should|if)\b/i.test(t)) return null;
  if (!/\b(deploy|publish|ship|release|roll ?back)\b|\bpush (it|this|that|them|the|to|main|my|everything|and)\b|\bgo live\b/i.test(t) || /\b(don'?t|do not|never|without) (deploy|push|publish|ship|releas)/i.test(t)) return null;
  return { ...macChoice(), why: 'a deploy, so the model you use at the Mac' };
}

const HARD = /\b(architect\w*|design|redesign|plan|planning|trade-?offs?|root cause|security|auth\w*|payment\w*|migrat\w*|race condition|deadlock|performance|refactor\w*|strategy|compare|review|investigate)\b/i;
const THINK = /\b(why|debug\w*|error|bug|broken|fail\w*|crash\w*|not working|doesn'?t work|still|wrong|fix\w*|explain|how (do|does|should|would|can))\b/i;

/** A chat message: instantly, from what is asked. `full`: the chat reads and runs things on the Mac. */
export function chatPick(text: string, full: boolean): Pick {
  const t = text.trim(), long = t.length > 600, short = t.length < 160;
  if (HARD.test(t) || (long && THINK.test(t))) return full
    ? { model: 'opus', effort: 'high', why: 'design, investigation or something risky' }
    : { model: 'sonnet', effort: 'medium', why: 'a question that needs thought' };
  if (THINK.test(t) || long) return { model: 'sonnet', effort: full ? 'medium' : 'low', why: 'a question that needs some thought' };
  if (short) return { model: 'haiku', effort: full ? 'medium' : 'low', why: 'a quick question' };
  return { model: 'sonnet', effort: 'low', why: 'an ordinary question' };
}

const SCHEMA = { type: 'object', additionalProperties: false, required: ['model', 'effort', 'why'], properties: {
  model: { type: 'string', enum: ['haiku', 'sonnet', 'opus'] },
  effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh'] },
  why: { type: 'string', description: 'One short line, for the developer: what about the job led to this pick' } } };

const SYSTEM = `You pick the Claude model and effort for one coding job that Claude Code is about to run in a developer's
project. Pick the cheapest that will do it well: a pick too small fails and costs a second run; one too big wastes their
plan's usage and time.
- haiku, low or medium: mechanical, obvious edits: change a text, a color, a constant or a config value; rename; a
  one-file change whose place is clear; run a command and report.
- sonnet, medium or high: well-scoped features and fixes across a few files, a bug whose cause is clear, UI work with
  some logic, tests, a small deploy that follows the project's known steps.
- opus, high or xhigh: unclear bugs that need investigating, work across projects or the architecture, security,
  payments, auth, data migrations, production problems, and anything long or open-ended.
- A follow-up saying an earlier run failed or left it unfixed ("still not working", "it didn't fix it"): at least one step
  above what that run used.
Answer with the pick and one short line why, naming the job's own terms.`;

/** A build's model and effort, read from its job by Haiku. `previous`: the run before, for a follow-up. */
export async function buildPick(job: { prompt: string; project: string; previous?: { model: string | null; effort: string | null; status: string } }): Promise<Pick> {
  const p = job.prompt.length > 5000 ? `${job.prompt.slice(0, 1800)}\n…\n${job.prompt.slice(-3000)}` : job.prompt;
  const prev = job.previous ? `\nThis is a follow-up. The run before used ${job.previous.model ?? 'an unknown model'}${job.previous.effort ? ` at ${job.previous.effort}` : ''} and ended ${job.previous.status}.` : '';
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 30_000);
  try {
    let res: any = null;
    for await (const m of query({ prompt: `Project: ${job.project}${prev}\n\nThe job:\n${p}`, options: { model: 'haiku', effort: 'low', systemPrompt: SYSTEM,
      pathToClaudeCodeExecutable: CLAUDE_BIN, tools: [], settingSources: [], persistSession: false, maxTurns: 2, env: agentEnv(), cwd: DATA,
      abortController: ac, outputFormat: { type: 'json_schema', schema: SCHEMA } } as any })) if (m.type === 'result') res = m;
    const o = res?.structured_output;
    if (!o?.model || !o?.effort) throw new Error(String(res?.result ?? 'no answer').slice(0, 160));
    return { model: o.model, effort: o.effort, why: String(o.why ?? '').slice(0, 200) };
  } catch (e) {
    console.log(`[auto] couldn't pick, using Sonnet · high: ${(e as Error).message.slice(0, 160)}`);
    return { model: 'sonnet', effort: 'high', why: "the automatic pick didn't answer, so a safe middle" };
  } finally { clearTimeout(timer); }
}
