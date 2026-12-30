// A project of its own for work that isn't part of an existing one, based on one when it takes after it (ADR 0022, asked
// 2026-12-25: "an app version of the agent portal" was started inside the portal's own folder).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { PROJECTS_DIR } from './config.ts';
import { linkedFolder, repoDir } from './folders.ts';
import { identityEnv } from './review.ts';

/** Below this the router's guess of a place is a question, not an answer (ADR 0012: DevOS always asks under 0.7). */
export const SURE = 0.7;
export const NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;

export const codeOf = (project: string) => repoDir(project) ?? linkedFolder(project);

/** A new, empty git repo in the projects folder, so a new idea gets its own place (spike 11's "new folder"). */
export function createProject(name: string, title: string, basedOn?: string | null) {
  if (!NAME.test(name)) throw new Error('project names are lowercase letters, digits and dashes');
  const dir = `${PROJECTS_DIR}/${name}`;
  if (existsSync(dir) || codeOf(name)) throw new Error(`${name} already exists`);
  if (basedOn && !codeOf(basedOn)) throw new Error(`DevOS has no code for ${basedOn} on this Mac`);
  mkdirSync(dir);
  writeFileSync(`${dir}/README.md`, `# ${name}\n\n${title}${basedOn ? ` (based on ${basedOn})` : ''}\n`);
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', dir, 'add', 'README.md']);
  execFileSync('git', ['-C', dir, 'commit', '-q', '--no-verify', '-m', 'Start project (DevOS)'], { env: { ...process.env, ...identityEnv(dir) } });
}

/** What the first build is told about the project it takes after. */
export function basedOnText(basedOn: string | null | undefined): string {
  const dir = basedOn ? codeOf(basedOn) : null;
  return dir ? `\n\nThis is a new project of its own, based on ${basedOn} (its code: ${dir}). Read that project first, as the reference for `
    + `what it does, how it looks, its wording and the server calls it makes. Build only in this project's folder: don't change ${basedOn}.` : '';
}
