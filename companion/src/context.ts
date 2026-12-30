// What Claude Code at the Mac knows about a project before anything is typed: the project's CLAUDE.md files and its
// auto-memory index (2026-12-22: phone chats ran with none of it, so they knew less than the laptop about the same project).
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { repoDir, linkedFolder, PROTECTED } from './folders.ts';
import { db } from './db.ts';

const ROOT = process.env.DEVOS_CLAUDE_PROJECTS ?? `${homedir()}/.claude/projects`;

/** Claude Code's memory folder for a project folder (worktrees of a repo share their main checkout's). */
export const memoryDirFor = (folder: string) => join(ROOT, folder.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');

/** The folder Claude Code works in for this project at the Mac, if any. */
export function projectFolder(project: string | null): string | null {
  if (!project || project === 'general') return null;
  return repoDir(project) ?? linkedFolder(project) ?? sessionFolders(project)[0] ?? null;
}

/** Where the developer ran Claude Code for a project DevOS has no link to (a folder that isn't a git repository, or one
 *  under Downloads): the folders of its threads, newest first, without the ones nested in another. Only read from the
 *  threads: the folders themselves aren't touched (macOS asks on the Mac's screen before anyone reads Downloads). */
export function sessionFolders(project: string | null): string[] {
  if (!project || project === 'general') return [];
  let cwds: string[] = [];
  try {
    cwds = (db.prepare(`select cwd, max(last_at) at from threads where project = ? and cwd is not null and moved_from is null
      group by cwd order by at desc`).all(project) as { cwd: string }[]).map(r => r.cwd);
  } catch { return []; }   // no threads yet
  return cwds.filter(c => !cwds.some(o => o !== c && c.startsWith(`${o}/`)));
}

const read = (p: string, max: number) => { try { const t = readFileSync(p, 'utf8').trim(); return t.length > max ? `${t.slice(0, max)}\n…(cut)` : t; } catch { return ''; } };

/** CLAUDE.md, .claude/CLAUDE.md and CLAUDE.local.md of the project, then its MEMORY.md index; '' when there is none.
 *  A folder under Desktop, Documents or Downloads isn't read (macOS would ask on the Mac's screen); its memory still is. */
export function projectKnowledge(project: string | null, max = 14_000): { text: string; memoryDir: string | null } {
  const folder = projectFolder(project);
  if (!folder) return { text: '', memoryDir: null };
  const top = folder.startsWith(homedir() + '/') ? folder.slice(homedir().length + 1).split('/')[0] : '';
  const parts: string[] = [];
  if (!PROTECTED.test(top)) for (const f of ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md']) {
    const t = read(join(folder, f), 5_000);
    if (t) parts.push(`--- ${f}\n${t}`);
  }
  const dir = memoryDirFor(folder);
  const index = read(join(dir, 'MEMORY.md'), Math.max(2_000, max - parts.join('\n').length));
  if (index) parts.push(`--- Claude's memory index (MEMORY.md; each line points to a note in ${dir}/)\n${index}`);
  return { text: parts.join('\n\n').slice(0, max), memoryDir: index && existsSync(dir) ? dir : null };
}

/** What a note refers to (refs.ts): its project's files, Claude's memory notes and the developer's threads. */
export type Ref = { kind: 'file' | 'memory' | 'thread'; ref: string; title: string; why: string };

/** For builds and chats from a note: what it refers to, in words. */
export function refsText(refs: Ref[] | null | undefined, folder: string | null): string {
  if (!refs?.length) return '';
  return refs.map(r => r.kind === 'file' ? `- file ${r.ref} (${r.why})`
    : r.kind === 'memory' ? `- Claude's memory note "${r.title}" (${folder ? join(memoryDirFor(folder), r.ref) : r.ref}): ${r.why}`
    : `- their thread "${r.title}": ${r.why}`).join('\n');
}
