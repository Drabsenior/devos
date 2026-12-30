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
export const GIT = String.raw`\bgit(?:\s+(?:-C|-c)\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+`;
// Anything that reaches beyond this Mac: pushing, deploying, releasing, publishing, copying or running on another machine.
const DEPLOY = new RegExp([
  String.raw`\bvercel\b(?!\s+(dev|env|login|logout|link|pull|whoami|ls|list|logs|inspect|build)\b)`, String.raw`\bsurge\b`,
  String.raw`\b(netlify|wrangler|serverless|sls)\b[^|;&]*(\b(deploy|publish)\b|--prod\b)`, String.raw`\b(firebase|fly|flyctl|railway|render|amplify|eb|cap)\s+deploy\b`,
  String.raw`\bgcloud\b[^|;&]*\b(deploy|submit)\b`, String.raw`\baws\b[^|;&]*\b(deploy|s3\s+(cp|sync)|update-function-code)\b`, String.raw`\bheroku\b`,
  String.raw`\bkubectl\s+(apply|create|delete|rollout|set|scale)\b`, String.raw`\bhelm\s+(install|upgrade|uninstall)\b`, String.raw`\bterraform\s+(apply|destroy)\b`,
  String.raw`\bdocker\s+(push|compose\s+push)\b`, String.raw`\beas\s+(submit|update|build)\b`, String.raw`\bfastlane\b`, String.raw`\bflutter\s+pub\s+publish\b`,
  String.raw`\bgh\s+(pr|release|repo)\s+(create|merge|edit|delete)\b`,
  // The project's own deploy scripts and commands (2026-12-22: taxi-pay-server deploys with ./deploy.sh on its server).
  // …when run (at the start, after ; & | ( or a newline, or by sh/bash/sudo), not when read or named (2026-12-22: `cat deploy.sh` asked).
  String.raw`(^|[;&|(\n'"]\s*|\b(sudo|sh|bash|zsh|exec|time)\s+)(\.?\.?\/|[\w.~-]+\/)*[\w.-]*(deploy|run-prod|release)[\w.-]*\.sh\b`, String.raw`\b(npm|yarn|pnpm|bun)\s+(run\s+)?(deploy|release)\b`,
  String.raw`\bmake\s+(deploy|release)\b`,
].join('|'));
// Running commands on another machine: logs and checks are fine at the Mac's rules; changing what a server runs is a deploy.
// Only where it is the command (start, after ; & | ( or a newline, or after sudo/time/timeout), not words in a message.
const REMOTE = /(^|[;&|(\n]\s*|\b(sudo|exec|time|timeout\s+\S+)\s+)((ssh|scp|sftp)(\s|$)|rsync\b[^|;&]*\S+:)/;
const REMOTE_CHANGE = /\b(docker(-compose)?\s+(compose\s+)?(up|down|build|restart|stop|start|rm|run|kill|pull)|pm2\s+(restart|reload|start|stop|delete)|systemctl\s+(restart|stop|start|reload|enable|disable)|service\s+\S+\s+(restart|stop|start|reload)|nginx\s+-s|git\s+(pull|checkout|reset|merge|switch)|npm\s+(i|install|ci)\b|deploy|run-prod|release)/;
export const OUTWARD = new Set(['pushes to a remote', 'publishes a package', 'deploys or releases something']);
export const REMOTE_WHY = 'runs commands on another machine';
/** Runs something on another machine, whatever else the command does. */
export const remote = (command: string) => REMOTE.test(withoutHeredocs(command));
/** A heredoc's body is text, not commands (2026-12-19: writing a file that mentions ssh was refused as a deploy). */
export const withoutHeredocs = (c: string) => c.replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\s*(?=\n|$)/g, '<<heredoc');

const PUSH = new RegExp(`${GIT}push\\b`), PUBLISH = /\bnpm\s+publish\b|\byarn\s+publish\b|\bpnpm\s+publish\b/;
// The first match is the reason given, so what reaches beyond this Mac comes first (2026-12-23: "git commit --amend &&
// git push" counted only as rewriting a commit, and with "Don't ask" on it pushed without asking).
const DANGER: [RegExp, string][] = [
  [PUSH, 'pushes to a remote'],
  [PUBLISH, 'publishes a package'],
  [DEPLOY, 'deploys or releases something'],
  [/--amend\b/, 'rewrites a commit'],
  [/\breset\s+--hard\b/, 'throws away changes'],
  [new RegExp(`${GIT}rebase\\b|${GIT}pull\\b[^|;&]*--rebase\\b`), 'rewrites history'],
  [/\bbranch\s+(-D|--delete\s+--force|-d\s+--force)\b/, 'deletes a branch'],
  [/\bconfig\s+--global\b/, 'changes your global git settings'],
  [/\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|-r\s+-f|-f\s+-r|--recursive\s+--force|--force\s+--recursive)\b/, 'deletes files recursively'],
  [/\bsudo\b/, 'runs as administrator'],
  [/\b(curl|wget)\b[^|]*\|\s*(ba|z)?sh\b/, 'runs a downloaded script'],
];

/** The command without what it leaves out: `grep -v "\.env"`, `--exclude=.env`, `find … -not -name ".env*"` name a secret
 *  file to skip it (2026-12-23: a build looking through a backend stopped to ask because of one). Only that one word
 *  goes: a file named after it ("grep -v x .env"), or a command inside it ("$(cat .env)"), still counts. */
const LEFT_OUT = new RegExp(String.raw`(\bgrep\s+-(?=[a-zA-Z]*v)[a-dg-zA-Z]+\s+|--exclude(?:-dir)?[=\s]|(?:-not|\\?!)\s+-i?(?:name|path)\s+)(?:"[^"$` + '`' + String.raw`]*"|'[^']*'|[^\s"'$` + '`' + String.raw`;|&<>()]+)`, 'g');
export const withoutExclusions = (command: string) => command.replace(LEFT_OUT, '$1');

/** Why a command is risky, or null. */
export function danger(full: string): string | null {
  const command = withoutHeredocs(full);
  if (REMOTE.test(command) && REMOTE_CHANGE.test(command)) return 'deploys or releases something';
  for (const [re, why] of DANGER) if (re.test(command)) return why;
  if (REMOTE.test(command)) return REMOTE_WHY;
  if (withoutExclusions(command).split(/[\s<>|;&()=]+/).some(t => SECRET.test(t.replace(/^['"]|['"]$/g, '')))) return 'touches a secrets file (.env, keys)';
  return null;
}

/** The button for a command that reaches beyond this Mac ("Deploy", "Push and deploy"), or null when it doesn't. */
export function outwardAction(full: string): string | null {
  const c = withoutHeredocs(full); const does: string[] = [];
  if (PUSH.test(c)) does.push(/\bpush\b[^|;&\n]*\s(--force\S*|-[a-zA-Z]*f[a-zA-Z]*|--delete|-d|--mirror|\+\S+|:\S+)(\s|$)/.test(c) ? 'Force push' : 'Push');
  if (PUBLISH.test(c) || /\bflutter\s+pub\s+publish\b/.test(c)) does.push('Publish');
  else if ((REMOTE.test(c) && REMOTE_CHANGE.test(c)) || DEPLOY.test(c)) does.push(/\bgh\s+(pr|release|repo)\s/.test(c) ? 'Go ahead' : /\bdocker\s+(compose\s+)?push\b/.test(c) ? 'Push' : 'Deploy');
  if (!does.length) return null;
  return [...new Set(does)].map((d, i) => i ? d.toLowerCase() : d).join(' and ');
}

/** PreToolUse hook: risky Bash commands always go to the phone, even when an allow rule matches. In an automatic run
 *  (milestone 7) or a real project (milestone 12), pushing, deploying and publishing are refused outright. */
export const guardFor = (strict: boolean) => async (input: any) => {
  const cmd = input?.tool_name === 'Bash' ? String(input?.tool_input?.command ?? '') : ''; let why = danger(cmd);
  if (!why) return {};
  if (strict && !OUTWARD.has(why) && remote(cmd)) why = REMOTE_WHY;   // "rm -rf x; ssh host …" too
  if (strict && (OUTWARD.has(why) || why === REMOTE_WHY)) return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const,
    permissionDecisionReason: `DevOS guard: this ${why}. Nobody is watching this automatic run, so DevOS never pushes, deploys, publishes or runs commands on other machines in it: leave it for the developer and say so in your summary.` } };
  if (why === REMOTE_WHY) return {};   // as at the Mac: the developer's permission rules (or auto mode) decide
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
