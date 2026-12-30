// What a build is told, and may ask, when it runs in a batch of notes (batch.ts, ADR 0023). The developer answered beforehand
// and may be anywhere now, so nothing waits for them: a question gets "decide, and say what you assumed" or "ask for it and end
// your turn", a permission is refused, and the build says how it went with batch_report.
import { tool, type PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { emit } from './events.ts';
import { describe } from './asks.ts';
import { GIT, withoutHeredocs } from './memory.ts';

export const REPORT_TOOL = 'mcp__devos__batch_report';
/** How a build says it went. finished 'partly' or 'no': the note needs the developer. */
export type Report = { finished: 'yes' | 'partly' | 'no'; summary: string; assumptions: string[]; left: string };

export const BATCH_RULES = `This task is one of a batch of notes the developer started together. What they answered beforehand is in the task. They
aren't watching: a question or a permission request in the middle of the work isn't answered. These rules win over any others
you were given:
- Do not push, deploy, release, publish or merge anything, and don't run commands on other machines. DevOS refuses those.
- Do nothing that can't be undone, even where a key or login would let you: no deleting or bulk-changing real data, no messages,
  calls or charges to real people, no changes to production settings or services.
- Change files only in this folder; you may read the developer's other projects. Don't switch branches: your changes stay on
  this branch for them to review.
- Something unclear, and a reasonable choice is safe and easy to change later: make it, go on, and list it under assumptions
  in batch_report. Don't use AskUserQuestion.
- Something you can't decide or do without them (a wrong guess would do harm or waste the work, an account, a key, a permission
  that was refused): ask with request_from_developer, finish everything that doesn't depend on it, then end your turn. The next
  note starts, and you carry on when they have answered.
- Finish the task properly, with tests where the project has them. Run test suites one at a time with few workers: other builds
  share this Mac. Stop the servers and background commands you started before you end.
- As your last step call batch_report, then write your summary. Never report unfinished work as finished.`;

// ---- Several notes of one project: their builds fit together (ADR 0025) ----

/** Do two notes plan to change the same place? The files or folders their readings named; a folder covers what is in it. */
export function sharedFiles(a: string[], b: string[]): string[] {
  const clean = (f: string) => f.trim().replace(/^\.?\/+/, '').replace(/\/?\*.*$/, '').replace(/\/+$/, '');
  const B = b.map(clean).filter(Boolean);
  return [...new Set(a.map(clean).filter(Boolean).flatMap(x => B.filter(y => x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)).map(y => x.length >= y.length ? x : y)))];
}

export type Other = { title: string; understood: string | null; files: string[]; where: 'in' | 'finished' | 'now' | 'later'; branch: string | null; copy: string | null };
/** What a build is told about the other notes of its project in the batch. Empty when there are none. */
export function alongside(others: Other[]): string {
  const of = (w: Other['where'], head: string, at: (o: Other) => string) => {
    const list = others.filter(o => o.where === w);
    return list.length ? `${head}\n${list.map(o => `- "${o.title}"${o.understood ? `: ${o.understood}` : ''}${o.files.length ? ` Files: ${o.files.join(', ')}.` : ''}${at(o)}`).join('\n')}` : '';
  };
  const parts = [
    of('in', 'Finished, and already in your copy. Build on it: use what it made, and don\'t undo or redo it:', () => ''),
    of('finished', 'Finished on its own branch, not in your copy (git show <branch>:<file> shows it):', o => ` Branch: ${o.branch}.`),
    of('now', "Being built right now in its own copy (read it there when your work touches the same subject; change nothing in it):", o => ` Copy: ${o.copy}.`),
    of('later', 'Built after yours. Leave that work to it:', () => ''),
  ].filter(Boolean);
  return parts.length ? `Other notes of the same project are in this batch, each built on its own branch, and all are to be merged together. Make yours fit: don't do their work, `
    + `keep to the same names and ways of doing things, and change nothing outside your own subject (no reformatting or renaming along the way), so the branches go together.\n\n${parts.join('\n\n')}` : '';
}

/** To a finished build whose work clashes with other finished work, which DevOS has just brought into its copy. */
export const fitMessage = (withs: string[], base: string | null, files: string[]) => `Your work is finished, but it doesn't go together with ${[...withs.map(w => `the finished note "${w}"`), ...(base ? [`what is on ${base} now`] : [])].join(' and ')}.
DevOS has brought that into your copy as a merge in progress. ${files.length ? `These files were changed by both, and have conflict marks (<<<<<<<, =======, >>>>>>>) or need a choice: ${files.join(', ')}.` : ''}
- Settle each one so that both do what they were made for. Keep the other's work: nothing of it may get lost. Where the two really contradict each other, change yours.
- Look past the marked lines too: names, numbered files (migrations, decision records) and callers that no longer match.
- Don't run git merge, reset, stash or commit: DevOS concludes the merge when you finish.
- Run the tests that cover both. If you have batch_report, call it again then, about the whole note as it is now: what you built, and in one sentence how it was fitted together.`;

export const reportTool = (taskId: string) => tool('batch_report',
  'Say how this note went, for the report of the batch. Call it once, as your last step before the final summary, '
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

/** A question or a permission request in the middle of a batch: answered at once, never waited for. Shown in the build's log. */
export function answerUnwatched(taskId: string, toolName: string, input: Record<string, unknown>, cwd: string): PermissionResult {
  if (toolName === 'AskUserQuestion') {
    const asked = ((input.questions as { question?: string }[] | undefined) ?? []).map(q => String(q.question ?? '').trim()).filter(Boolean);
    emit(taskId, 'batch_unasked', { questions: asked });
    return { behavior: 'deny', message: "This runs in a batch, so nobody answers questions now. If a reasonable choice is safe and easy to change later, make it, go on, "
      + 'and list it under assumptions in batch_report. If a wrong choice would do harm or waste the work, ask with request_from_developer (kind "info", the possible answers as options), '
      + "finish what doesn't depend on it, and end your turn." };
  }
  const title = describe(toolName, input, cwd);
  emit(taskId, 'note', { text: `Not allowed in the batch, because you hadn't allowed it before: ${title}` });
  return { behavior: 'deny', message: "The developer hasn't allowed this, and nobody answers now because it runs in a batch. Don't get the same thing done another way. If the task can be finished properly without it, "
    + 'go on and mention it under left in batch_report. If not, ask for it with request_from_developer (kind "do"), saying exactly what you want to run and why, '
    + "finish what doesn't depend on it, and end your turn." };
}

// Pushing and deploying are refused by the guard (memory.ts, guardFor(true)); in a batch, bringing branches together, here or on GitHub, is too.
const MERGES = new RegExp(`${GIT}(merge(?![\\w-])|pull\\b|update-ref\\b|branch\\s+(-f|-M|--force)\\b)|\\bgh\\s+(workflow\\s+run\\b|api\\b[^|;&]*(merge|dispatches))|\\bglab\\s+mr\\s+(merge|create)\\b`);
export const mergeGuard = async (input: any) => input?.tool_name === 'Bash' && MERGES.test(withoutHeredocs(String(input?.tool_input?.command ?? '')))
  ? { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const,
    permissionDecisionReason: 'DevOS guard: nothing is merged or released while a batch runs. Your changes stay on this branch for the developer to review.' } } : {};
