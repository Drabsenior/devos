// What a build is told, and may ask, when it runs in a batch while the developer sleeps (batch.ts, ADR 0021). Nobody can
// answer before the morning, so nothing may wait for them: a question gets "decide, and say what you assumed" or "ask for it
// and end your turn", a permission is refused, and the build says how it went with batch_report.
import { tool, type PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { emit } from './events.ts';
import { describe } from './asks.ts';

export const REPORT_TOOL = 'mcp__devos__batch_report';
/** How a build says it went. finished 'partly' or 'no': the note needs the developer. */
export type Report = { finished: 'yes' | 'partly' | 'no'; summary: string; assumptions: string[]; left: string };

export const OVERNIGHT = `This task is one of a batch of notes the developer started before going to sleep. What they answered beforehand is in the
task. Nobody can answer you or allow anything before the morning. These rules win over any others you were given:
- Do not push, deploy, release or publish anything, and don't run commands on other machines. DevOS refuses those.
- Do nothing that can't be undone, even where a key or login would let you: no deleting or bulk-changing real data, no messages,
  calls or charges to real people, no changes to production settings or services.
- Change files only in this folder; you may read the developer's other projects. Don't merge or switch branches: your changes stay
  on this branch for them to review.
- Something unclear, and a reasonable choice is safe and easy to change later: make it, go on, and list it under assumptions
  in batch_report. Don't use AskUserQuestion.
- Something you can't decide or do without them (a wrong guess would do harm or waste the work, an account, a key, a permission
  that was refused): ask with request_from_developer, finish everything that doesn't depend on it, then end your turn. The next
  note starts, and you carry on when they answer in the morning.
- Finish the task properly, with tests where the project has them. Run test suites one at a time with few workers: other builds
  share this Mac. Stop the servers and background commands you started before you end.
- As your last step call batch_report, then write your summary. Never report unfinished work as finished.`;

export const reportTool = (taskId: string) => tool('batch_report',
  'Say how this note went, for the report the developer reads in the morning. Call it once, as your last step before the final summary, '
  + 'also when you could not finish.',
  { finished: z.enum(['yes', 'partly', 'no']).describe('"yes" only when everything the note asks for is done and checked'),
    summary: z.string().describe('What you did and how to see it, in one to three plain sentences'),
    assumptions: z.array(z.string()).describe('Each thing you decided without them, one short sentence each, e.g. "Kept the old colours in dark mode". Empty when there were none'),
    left: z.string().describe('What is not done and why, or what they must do. Empty when nothing is') },
  async a => {
    const r: Report = { finished: a.finished, summary: a.summary.trim().slice(0, 1200), left: a.left.trim().slice(0, 1200),
      assumptions: a.assumptions.map(s => s.trim().slice(0, 400)).filter(Boolean).slice(0, 12) };
    emit(taskId, 'batch_report', r);
    return { content: [{ type: 'text' as const, text: 'Noted. Now end with your summary.' }] };
  }, { alwaysLoad: true });

/** A question or a permission request in the night: answered at once, never waited for. Shown in the build's log. */
export function answerForSleeper(taskId: string, toolName: string, input: Record<string, unknown>, cwd: string): PermissionResult {
  if (toolName === 'AskUserQuestion') {
    const asked = ((input.questions as { question?: string }[] | undefined) ?? []).map(q => String(q.question ?? '').trim()).filter(Boolean);
    emit(taskId, 'batch_unasked', { questions: asked });
    return { behavior: 'deny', message: "The developer is asleep, so this can't be answered now. If a reasonable choice is safe and easy to change later, make it, go on, "
      + 'and list it under assumptions in batch_report. If a wrong choice would do harm or waste the work, ask with request_from_developer (kind "info"), '
      + "finish what doesn't depend on it, and end your turn." };
  }
  const title = describe(toolName, input, cwd);
  emit(taskId, 'note', { text: `Not allowed while you were away: ${title}` });
  return { behavior: 'deny', message: "The developer is asleep and hasn't allowed this, so it can't run. Don't get the same thing done another way. If the task can be finished properly without it, "
    + 'go on and mention it under left in batch_report. If not, ask for it with request_from_developer (kind "do"), saying exactly what you want to run and why, '
    + "finish what doesn't depend on it, and end your turn." };
}
