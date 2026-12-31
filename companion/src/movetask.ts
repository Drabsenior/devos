// A build started in the wrong project (2026-12-27: "I stopped the task on the wrong project … I tried to correct the
// project for that task. I couldn't"). Notes and threads could be moved; a build couldn't. A session belongs to the folder
// it ran in, so the build starts again in the right project, from the same words, and its note, activity, thread and memo
// go along. Nothing in the wrong project is undone or thrown away.
import { repoDir, whyNoTasks } from './folders.ts';
import { alsoOf, batchGoing, db, getTask, now, updateTask, type Task } from './db.ts';
import { emit } from './events.ts';
import { listProjects, startInFolder, startTask, whyNotContinue } from './agent.ts';
import { ownPick } from './claude.ts';
import { changes, discard } from './review.ts';
import { getIdea, updateIdea } from './ideas.ts';
import { getActivity } from './ingest.ts';
import { moveThread } from './threads.ts';
import { moveNext } from './session.ts';

/** What can be moved: stopped, or not started yet. A running one is stopped first. */
const MOVABLE = ['queued', 'interrupted', 'failed', 'needs_you'];

/** The build's words for the new project: what it was asked, and what was added since. Not the files its note pointed to:
 *  those are the old project's. */
function wordsOf(t: Task): string {
  // Nor what it was told about the batch's other notes in the old one (ADR 0025).
  const asked = t.prompt.replace(/\n\nOther notes of the same project are in this batch[\s\S]*?(?=\n\nThis note was merged from |$)/, '').replace(/\n\nWhat the note refers to \(found by DevOS[\s\S]*?(?=\n\nThe developer's instruction for this build: |$)/, '');
  const added = (db.prepare("select data from events where task_id = ? and kind = 'resumed' order by id").all(t.id) as { data: string }[])
    .map(r => JSON.parse(r.data) as { message?: string; auto?: boolean })
    .filter(d => !d.auto && d.message?.trim() && d.message.trim() !== 'continue').map(d => d.message!.trim());
  return added.length ? `${asked}\n\nThe developer added since (their latest word wins):\n\n${added.join('\n\n')}` : asked;
}

/** A build across several projects (ADR 0038): only the wrong one is replaced; the others stay. Moved to one of those, it
 *  is there once. */
const othersOf = (t: Task, project: string) => alsoOf(t).filter(c => c.project !== project && repoDir(c.project) !== repoDir(project));

/** …and the list of its projects in its words names the new one, with the new one's folder. */
function renamed(words: string, t: Task, project: string): string {
  const at = alsoOf(t).length ? words.indexOf('\n\nThis note was merged from notes in several projects') : -1; if (at < 0) return words;
  const old = `\n- ${t.project}`, dir = repoDir(project);
  return words.slice(0, at) + words.slice(at).split(/(?=\n)/).map(l => !l.startsWith(old) || !/^( \(|:|$)/.test(l.slice(old.length)) ? l
    : `\n- ${project}${dir ? ` (the developer's checkout: ${dir})` : ''}${l.slice(old.length).replace(/^ \(the developer's checkout: .*?\)(?=:|$)/, '')}`).join('');
}

/** Its note, activity, thread and memo follow it to the new project, and what waits to be done after it. */
function bringAlong(from: Task, to: Task) {
  moveNext(from.id, to.id);
  const ids = (table: string) => (db.prepare(`select id from ${table} where task_id = ?`).all(from.id) as { id: string }[]).map(r => r.id);
  for (const id of ids('ideas')) {
    db.prepare('update ideas set task_id = ? where id = ?').run(to.id, id);   // first: the note then knows its build is there already
    if (getIdea(id)!.project !== to.project) updateIdea(id, { project: to.project }); else emit(null, 'idea', getIdea(id));
  }
  for (const id of ids('activities')) {
    db.prepare('update activities set task_id = ?, project = ?, updated_at = ? where id = ?').run(to.id, to.project, now(), id);
    db.prepare('update chats set project = ? where activity_id = ?').run(to.project, id);
    emit(null, 'activity', getActivity(id));
  }
  for (const id of ids('threads')) {
    db.prepare('update threads set task_id = ? where id = ?').run(to.id, id);
    moveThread(id, to.project);
  }
  for (const id of ids('inbox')) {
    db.prepare('update inbox set task_id = ?, updated_at = ? where id = ?').run(to.id, now(), id);
    emit(null, 'inbox', db.prepare('select * from inbox where id = ?').get(id));
  }
}

/** Move a build to the project it belongs to. A queued one just changes project; a stopped one starts again there, in the
 *  developer's folder (`where` 'folder') or its own copy. The old one leaves the lists, unless its copy has work in it:
 *  then it stays, stopped, for the developer to keep or discard. Returns the build in the new project. */
export async function moveTask(id: string, project: string, where?: string): Promise<{ task: Task; kept: boolean }> {
  const t = getTask(id); if (!t) throw new Error('unknown task');
  if (t.moved_to) throw new Error(`it was already moved to ${t.moved_to}`);
  if (['running', 'waiting_approval', 'paused_offline', 'paused'].includes(t.status)) throw new Error('stop it first, then move it');
  if (!MOVABLE.includes(t.status)) throw new Error(`a build that is ${t.status} can't be moved`);
  if (batchGoing(id)) throw new Error("it's part of a batch that is still going: move it when the batch has ended");
  if (db.prepare("select 1 from events where task_id = ? and kind = 'continued' limit 1").get(id))
    throw new Error("it continues one of your Claude Code sessions, which belongs to that project's folder. Start a new task in the other project instead.");
  if (project === t.project) return { task: t, kept: false };
  if (!listProjects().includes(project)) throw new Error(whyNoTasks(project));

  if (t.status === 'queued') {
    // Waiting for room on the Mac (ADR 0041) with a message for a build that has its copy and conversation: not movable yet.
    const waits = t.run_request ? (JSON.parse(t.run_request) as { kind: string }).kind : null;
    if (waits === 'resume' || waits === 'fresh') throw new Error("a message is waiting to be sent to it: take that back first (Don't send), then move it");
    // No copy, no conversation yet. One that will work in the developer's folder takes the new project's folder.
    let folder = t.folder;
    if (folder) {
      folder = repoDir(project)!;
      const why = whyNotContinue(folder);
      if (why) throw new Error(why.replace('this session works', 'it is'));
      if (db.prepare("select 1 from tasks where folder = ? and status in ('running', 'waiting_approval', 'queued')").get(folder))
        throw new Error('A session from the phone is already working in that folder. Move it once that one has finished.');
    }
    const others = othersOf(t, project);
    const task = updateTask(id, { project, folder, prompt: renamed(t.prompt, t, project), also: others.length ? JSON.stringify(others) : null });
    bringAlong(task, task);
    emit(id, 'note', { text: `Moved here from ${t.project}.` });
    emit(id, 'task', task);
    return { task, kept: false };
  }

  const inFolder = where ? where === 'folder' : !!t.folder;
  if (inFolder && alsoOf(t).length) throw new Error('it works in several projects, so it needs its own copy of each: move it with "its own copy"');
  const words = renamed(wordsOf(t), t, project);
  const pick = ownPick(`build:${id}`) ?? null;   // the model and effort picked for it go along
  const started = inFolder ? startInFolder(project, words, pick) : startTask(project, words, false, othersOf(t, project).map(c => c.project), pick);   // throws before anything else changes
  let kept = false;
  if (t.branch) { try { kept = changes(id).files.length > 0; } catch { kept = !!t.worktree; } }
  // Marked before anything waits: tapped twice (or sent again on a bad connection), it doesn't start twice.
  updateTask(id, { moved_to: project, auto_run: 0 });
  bringAlong(t, started);
  emit(started.id, 'note', { text: `Moved here from ${t.project}: it starts from the beginning.` });
  emit(id, 'note', { text: `Moved to ${project}.${kept ? ' What this build had changed is still here, on its own branch: discard it if you don\'t need it.' : ''}` });
  if (t.branch && !kept) await discard(id).catch(() => { kept = true; });
  else if (!t.branch) updateTask(id, { status: 'discarded' });   // it worked in the developer's folder: nothing to clean up
  emit(id, 'task', getTask(id));
  return { task: getTask(started.id)!, kept };
}
