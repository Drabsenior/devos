// The permission memory (ADR 0008): every permission request answered on the phone, for the whole user across
// projects; the first part of the user-wide memory. From it, a task gets a pre-approval list before you leave.
// A guard hook makes risky commands always ask, whatever the list says (spike 06b: Claude Code's own suggested
// wildcards would allow `git commit --amend` and `git config --global`).
import { db, now } from './db.ts';
import { SECRET } from './folders.ts';

db.exec(`create table if not exists permission_memory (
  id integer primary key autoincrement, at text not null, project text not null, task_id text, tool text not null,
  input text not null, suggested text not null, answer text not null, source text not null)`);

/** Claude Code's suggested "always allow" rules, as rule strings like `Bash(npm test *)`. */
export function suggestedRules(suggestions: unknown): string[] {
  return ((suggestions as any[]) ?? []).filter(u => u?.type === 'addRules' && u.behavior !== 'deny')
    .flatMap(u => (u.rules ?? []).map((r: any) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)));
}

export function remember(e: { project: string; task_id: string | null; tool: string; input: unknown; suggested: string[]; answer: 'allow' | 'deny'; source: string }) {
  db.prepare('insert into permission_memory (at, project, task_id, tool, input, suggested, answer, source) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(now(), e.project, e.task_id, e.tool, JSON.stringify(e.input), JSON.stringify(e.suggested), e.answer, e.source);
}

// --- the guard (ADR 0008 decision 4)
// `git <options> <subcommand>`: match the subcommand itself, not words in a commit message (`-m "push it"`).
const GIT = String.raw`\bgit(?:\s+(?:-C|-c)\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+`;
// Anything that reaches beyond this Mac: pushing, deploying, releasing, publishing, copying or running on another machine.
const DEPLOY = new RegExp([
  String.raw`\bvercel\b(?!\s+(dev|env|login|logout|link|pull|whoami|ls|list|logs|inspect|build)\b)`, String.raw`\bsurge\b`,
  String.raw`\b(netlify|wrangler|serverless|sls)\b[^|;&]*(\b(deploy|publish)\b|--prod\b)`, String.raw`\b(firebase|fly|flyctl|railway|render|amplify|eb|cap)\s+deploy\b`,
  String.raw`\bgcloud\b[^|;&]*\b(deploy|submit)\b`, String.raw`\baws\b[^|;&]*\b(deploy|s3\s+(cp|sync)|update-function-code)\b`, String.raw`\bheroku\b`,
  String.raw`\bkubectl\s+(apply|create|delete|rollout|set|scale)\b`, String.raw`\bhelm\s+(install|upgrade|uninstall)\b`, String.raw`\bterraform\s+(apply|destroy)\b`,
  String.raw`\bdocker\s+(push|compose\s+push)\b`, String.raw`\beas\s+(submit|update|build)\b`, String.raw`\bfastlane\b`, String.raw`\bflutter\s+pub\s+publish\b`,
  String.raw`\bgh\s+(pr|release|repo)\s+(create|merge|edit|delete)\b`, String.raw`\b(ssh|scp|sftp)\s`, String.raw`\brsync\b[^|;&]*\S+:`,
].join('|'));
export const OUTWARD = new Set(['pushes to a remote', 'publishes a package', 'deploys or releases something']);

const DANGER: [RegExp, string][] = [
  [/--amend\b/, 'rewrites a commit'],
  [new RegExp(`${GIT}push\\b`), 'pushes to a remote'],
  [/\breset\s+--hard\b/, 'throws away changes'],
  [new RegExp(`${GIT}rebase\\b|${GIT}pull\\b[^|;&]*--rebase\\b`), 'rewrites history'],
  [/\bbranch\s+(-D|--delete\s+--force|-d\s+--force)\b/, 'deletes a branch'],
  [/\bconfig\s+--global\b/, 'changes your global git settings'],
  [/\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|-r\s+-f|-f\s+-r|--recursive\s+--force|--force\s+--recursive)\b/, 'deletes files recursively'],
  [/\bnpm\s+publish\b|\byarn\s+publish\b|\bpnpm\s+publish\b/, 'publishes a package'],
  [DEPLOY, 'deploys or releases something'],
  [/\bsudo\b/, 'runs as administrator'],
  [/\b(curl|wget)\b[^|]*\|\s*(ba|z)?sh\b/, 'runs a downloaded script'],
];

/** The command without what it leaves out: `grep -v "\.env"`, `--exclude=.env`, `find … -not -name ".env*"` name a secret
 *  file to skip it (2026-12-23: a build looking through a backend stopped to ask because of one). Only that one word
 *  goes: a file named after it ("grep -v x .env"), or a command inside it ("$(cat .env)"), still counts. */
const LEFT_OUT = new RegExp(String.raw`(\bgrep\s+-(?=[a-zA-Z]*v)[a-dg-zA-Z]+\s+|--exclude(?:-dir)?[=\s]|(?:-not|\\?!)\s+-i?(?:name|path)\s+)(?:"[^"$` + '`' + String.raw`]*"|'[^']*'|[^\s"'$` + '`' + String.raw`;|&<>()]+)`, 'g');
export const withoutExclusions = (command: string) => command.replace(LEFT_OUT, '$1');

/** Why a command is risky, or null. */
export function danger(command: string): string | null {
  for (const [re, why] of DANGER) if (re.test(command)) return why;
  if (withoutExclusions(command).split(/[\s<>|;&()=]+/).some(t => SECRET.test(t.replace(/^['"]|['"]$/g, '')))) return 'touches a secrets file (.env, keys)';
  return null;
}

/** PreToolUse hook: risky Bash commands always go to the phone, even when an allow rule matches. In an automatic run
 *  (milestone 7) or a real project (milestone 12), pushing, deploying and publishing are refused outright. */
export const guardFor = (strict: boolean) => async (input: any) => {
  const why = input?.tool_name === 'Bash' ? danger(String(input?.tool_input?.command ?? '')) : null;
  if (!why) return {};
  if (strict && OUTWARD.has(why)) return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const,
    permissionDecisionReason: `DevOS guard: this ${why}. DevOS never pushes, deploys or publishes here: leave it for the developer and say so in your summary.` } };
  return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'ask' as const,
    permissionDecisionReason: `DevOS guard: this ${why}, so it always asks you.` } };
};
export const guardHook = guardFor(false);

// --- the pre-approval list for a task (ADR 0008 decision 2)
export type Proposed = { rule: string; label: string; last_used: string };
export type Refused = { rule: string; label: string; denied_at: string };
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export function proposeRules(worktreeOrProjectDir: string): { allow: Proposed[]; denied_before: Refused[] } {
  const rows = db.prepare('select at, tool, suggested, answer from permission_memory order by id').all() as { at: string; tool: string; suggested: string; answer: string }[];
  const latest = new Map<string, { at: string; answer: string }>(); // rule -> latest answer (the latest wins)
  let editAllowedAt: string | null = null;
  for (const r of rows) {
    if (EDIT_TOOLS.has(r.tool)) { if (r.answer === 'allow') editAllowedAt = r.at; continue; }   // re-scoped below
    for (const rule of JSON.parse(r.suggested) as string[]) {
      if (/^Read\(/.test(rule)) continue;                         // reads of other projects are not carried over
      const cmd = rule.match(/^Bash\((.*)\)$/)?.[1];
      if (cmd !== undefined && danger(cmd)) continue;              // never pre-approve what the guard asks about
      latest.set(rule, { at: r.at, answer: r.answer });
    }
  }
  const allow: Proposed[] = [], denied_before: Refused[] = [];
  for (const [rule, e] of latest) (e.answer === 'allow' ? allow.push({ rule, label: label(rule), last_used: e.at }) : denied_before.push({ rule, label: label(rule), denied_at: e.at }));
  if (editAllowedAt) { const rule = `Edit(/${worktreeOrProjectDir}/**)`; allow.push({ rule, label: 'Edit files in its own copy of the project', last_used: editAllowedAt }); }
  return { allow, denied_before };
}

/** A rule in words, for the phone. */
export function label(rule: string): string {
  const m = rule.match(/^(\w+)(?:\((.*)\))?$/); if (!m) return rule;
  const [, tool, arg] = m;
  if (tool === 'Bash') return `Run: ${arg?.replace(/ \*$/, ' …').replace(/:\*$/, ' …')}`;
  if (tool === 'WebFetch') return `Fetch from ${arg?.replace(/^domain:/, '')}`;
  if (EDIT_TOOLS.has(tool)) return /\.devos-worktrees\//.test(arg ?? '') ? 'Edit files in its own copy of the project' : `Edit: ${arg}`;
  return arg ? `${tool}: ${arg}` : tool;
}
