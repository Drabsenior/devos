// "Auto" model and effort (asked 2026-12-23: "automatically switch between models and effort smartly, understanding the
// level of intelligence needed, so it won't waste advanced model tokens on meaningless tasks, or take too long for no
// reason"). Claude Code has no such setting (its docs, 2.1.357: fixed models, "opusplan" for plan vs. execution, and
// adaptive thinking inside one model), so DevOS picks, per job, the cheapest model and effort that should do it well:
// - a build: Haiku reads the job and picks (5 to 7 s and about $0.0005, measured 2026-12-23: nothing next to a build);
// - a chat message: rules, instantly (a Haiku pick would add those seconds to every answer). Real work in a chat becomes
//   a build, and the build is picked for.
// A plainly simple request (asked 2026-12-24: "a simple request … takes forever") goes further down: a small model, low
// effort and only the check that covers it (LIGHT_RULE), and the plainest ones start at once, without asking Haiku (ADR 0026).
// A build that only resumes by itself (after the Mac was offline) keeps the model it had.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { CLAUDE_BIN, DATA, agentEnv } from './config.ts';
import { macChoice, type Effort } from './claude.ts';

/** simple: a small, clear job, done with light checks (LIGHT_RULE). */
export type Pick = { model: 'haiku' | 'sonnet' | 'opus'; effort: Effort; why: string; simple?: boolean };

/** Told to a build whose job is simple. The developer's choice (2026-12-26): "lighter model and checks". */
export const LIGHT_RULE = `DevOS reads this as a simple request, and the developer wants those done quickly:
- Open only the files it touches, make the change, run the one check that covers it (the nearest test, or the type check),
  and finish. Where the project's instructions list more checks, run only the ones that cover what you changed.
  When nothing was worth running, say in a few words that you ran no test.
- No plan, no subagents, no look around the rest of the project. No new tests or documents for a change of text, looks or
  a value; new logic still gets its test.
- The code itself is held to the same standard as always.
- If it turns out bigger or riskier than it looked, or a check fails and you don't see why at once, forget this note, do it
  properly, and say so in one line.`;

const COLOR = 'red|green|blue|yellow|orange|purple|pink|black|white|gr[ae]y|teal|bold';
const EDIT = new RegExp(`^(change|replace|rename|make|set)\\b.*(\\b(text|label|title|heading|wording|placeholder|typo|colou?r|font|padding|margin|${COLOR})\\b|["“'][^"”']+["”'] (to|with|by) ["“'])|^fix (the|a|this) typo\\b`, 'i');
const COMMAND = /^(open|launch|restart|reopen) [\w\s.'-]+$/i;
const NOT_SIMPLE = /\b(and|then|also|but|every|all|each|everywhere|whole|across|when(ever)?|if|unless|database|schema|api|server|prod(uction)?|live|env|key|token|password|price|amount|fee|delete|remove|drop|app|site|theme|mode|styles?)\b|[\n;?]|[.!]\s+\S/i;
/** A job so plainly simple that no model needs to read it (reading it takes seconds, before anything starts): one short
 *  sentence that changes a text or a look, or opens or restarts something. Anything less plain: null. */
export function quickPick(prompt: string): Pick | null {
  const t = prompt.trim().replace(/^(please|now|ok(ay)?|can you|could you)[\s,]+/i, '');
  const outside = t.replace(/["“][^"”]*["”]/g, '""');   // the words being written into the app say nothing about the job
  if (t.length > 160 || NOT_SIMPLE.test(outside) || HARD.test(outside) || THINK.test(outside.replace(/^fix (the|a|this) typo\b/i, ''))) return null;
  if (EDIT.test(t)) return { model: 'haiku', effort: 'low', why: 'a small change of text or looks', simple: true };
  if (COMMAND.test(t)) return { model: 'haiku', effort: 'low', why: 'one thing to run', simple: true };
  return null;
}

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

// "Is the payments page live?", "which branch has the migration?": a fact to look up, whatever it is about.
const LOOKUP = /^\W*(is|are|was|were|did|does|do we|has|have|what('s| is| are| was)?|which|where('s)?|when|who|show|list)\b/i;
const JUDGE = /\b(should|could|would|best|better|recommend\w*|risk\w*|safe|secure|enough|architect\w*|redesign|trade-?offs?|root cause|race condition|deadlock|refactor\w*|strategy|compare|review|investigate)\b/i;

/** A chat message: instantly, from what is asked. `full`: the chat reads and runs things on the Mac. */
export function chatPick(text: string, full: boolean): Pick {
  const t = text.trim(), long = t.length > 600, short = t.length < 160;
  const lookup = short && LOOKUP.test(t) && !JUDGE.test(t);
  if ((HARD.test(t) && !lookup) || (long && THINK.test(t))) return full
    ? { model: 'opus', effort: 'high', why: 'design, investigation or something risky' }
    : { model: 'sonnet', effort: 'medium', why: 'a question that needs thought' };
  if (THINK.test(t) || long) return { model: 'sonnet', effort: full ? 'medium' : 'low', why: 'a question that needs some thought' };
  if (short) return { model: 'haiku', effort: 'low', why: 'a quick question' };
  return { model: 'sonnet', effort: 'low', why: 'an ordinary question' };
}

const SCHEMA = { type: 'object', additionalProperties: false, required: ['simple', 'model', 'effort', 'why'], properties: {
  simple: { type: 'boolean', description: 'A small, clear job in one place, nothing to investigate, nothing risky' },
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
- A follow-up is picked by what it asks now, not by how big the job before it was: a small addition to a big build is a
  small job. Only one saying the earlier run failed or left something broken ("still not working", "it didn't fix it") goes
  at least one step above what that run used. Asking how to use or start what was built is a question, not a failure.
simple: true when the job is small and clear, in one place or a few lines, with no cause to find out and nothing that
could hurt data, money or how sign-in and access work: it then gets haiku or sonnet, at most medium, and only the check that covers it.
Having to find the file first doesn't count against it, and neither does a field's length, focus or looks on a sign-in,
sign-up or payment screen, as long as the rules behind it stay. The developer is waiting for those, so don't pick more for them "to be safe". Never for a repeat of something that failed.
Answer with the pick and one short line why, naming the job's own terms.`;

/** Simple and big contradict each other: a simple job never waits on more than a medium effort, and one that needs Opus isn't simple. */
export const settle = (p: Pick): Pick => !p.simple ? p : p.model === 'opus' ? { ...p, simple: false }
  : { ...p, effort: p.effort === 'low' ? 'low' : 'medium' };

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
    return settle({ model: o.model, effort: o.effort, why: String(o.why ?? '').slice(0, 200), simple: o.simple === true });
  } catch (e) {
    console.log(`[auto] couldn't pick, using Sonnet · high: ${(e as Error).message.slice(0, 160)}`);
    return { model: 'sonnet', effort: 'high', why: "the automatic pick didn't answer, so a safe middle" };
  } finally { clearTimeout(timer); }
}
