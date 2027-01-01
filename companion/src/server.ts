// The phone's way in: a small HTTP API plus one WebSocket for live events. Bound only to the Tailscale address
// (or 127.0.0.1), and every request needs the token (ADR 0010). Liveness comes from heartbeats, and the phone
// catches up from its last event id after any reconnect.
import { sessionBuild, addNext, actOnNext } from './session.ts';
import { listSources, upsertSource, pull, listActivities, getActivity, bulk, reassess, startBuild, setBackground, markDone, markDoneThere, activitySay, buildAgreed } from './ingest.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { FolderBusy, listProjects, startTask, startInFolder, resume, startFresh, stop, pause, keepWaiting, continueSession, runStates, whyNotContinue, continuedFrom } from './agent.ts';
import { status as macStatus, setAway, powerAction, publish as publishMac } from './power.ts';
import { db, listTasks, pendingApprovals } from './db.ts';
import { projectGit } from './git.ts';
import { findRepos, linkFolder, linkAll, browseFolders, addFolder, reach, setBypass, setEnvOn, setEnvAll, setBypassAll } from './folders.ts';
import { listWork, scan, actOnWork } from './sessions.ts';
import { listThreads, threadDetail, setThread, moveThread, setThreads, buildThread, answerThread, makeBrief, scan as readThreads } from './threads.ts';
import { listSummaries, makeSummary, todaysSummary } from './daysummary.ts';
import { liveSessions, sessionActivity, recentSessions } from './live.ts';
import { changes, merge, discard, folderChanges, commentsMessage, commentPoint, markCommented } from './review.ts';
import { done, undone, sweep, cleanupStatus } from './cleanup.ts';
import { projectFolder } from './context.ts';
import { leaveCheck, approveLeave } from './leave.ts';
import { addToken, notify, pushConfigured, listNotices, removeNotice, clearNotices, alertsSeen } from './push.ts';
import { ensureCopy, fitToBase, startQueued, cancelWaiting } from './agent.ts';
import { setMaxTasks } from './capacity.ts';
import { autoStatus, setAutoSettings, setAutoRun } from './autorun.ts';
import { recentPrompts, promptProjects, promptsOf } from './prompts.ts';
import { changeAnswer, pickForBuild } from './takeback.ts';
import { chatPrefs, setChatPrefs, chatView, deleteChat, keepAsNote, listChats, say, setChatProject, noteSay, askNote, stopReply, managerSay } from './chat.ts';
import { managerView } from './manager.ts';
import { addVoiceMemo, transcribe, geminiKey, speechToText, MAX_AUDIO } from './voice.ts';
import { forgetFix, learn, learnFromEdit, learnFromMessage, listFixes, spokenNames } from './heard.ts';
import { startLive, addPcm, endLive } from './voicelive.ts';
import { usageStatus, poll as pollUsage, setNotifySettings } from './usage.ts';
import { answer, approvalView } from './asks.ts';
import { switchAccount } from './accounts.ts';
import { listNeeds, answerNeed } from './needs.ts';
import { moveTask } from './movetask.ts';
import { addThought, editThought, act, changeThought, route, listInbox, routerStats, projectsWithDescriptions, projectsToPick, setProjectDescription, releaseHeld } from './inbox.ts';
import { clientId, once, receipt } from './receipts.ts';
import { FILE_PATH, MAX_PIECE, storedFile, takePiece, withFiles } from './files.ts';
import { eventsSince, lastEventId, subscribe, taskEvents, emit } from './events.ts';
import { phoneModel } from './phonemodel.ts';
import { devServers, startable, startDev, stopDev, devLog, openPreview, PREVIEW_PORTS } from './preview.ts';
import { listTunings, openTuning, tuningView, getTuning } from './tune.ts';
import { claudeInfo, setClaudeChoice, setOwnPick } from './claude.ts';
import { phoneLink, linkPhone, flutterProjects, phoneRun, runLog, startRun, reload, stopRun, setReloadOnSave, logForClaude } from './phonerun.ts';
import { listIdeas, createIdea, updateIdea, ideaToTask, placeIdea, addIdeaProject, checkReminders, mergeIdea, addToIdea, deleteIdea, orderIdeas, GENERAL, REMINDER } from './ideas.ts';
import { addToBatch, batchView, mergeBatch, noteAction, setShutdown, startBatch, stopBatch } from './batch.ts';
import { listPlans, scanPlans, mergePlan, mergeNotes, dismissPlan, unmergePlan } from './plans.ts';
import { dueView, answerDue } from './due.ts';
import { checkSoon, notDone } from './donecheck.ts';
import { keep, putOff, waitingView, refresh as lookAgain } from './waiting.ts';
import { apk, have, install, phoneHere, putAgain, reopenMac, report } from './apps.ts';
import { appFile, appInstalls, installApp, putAppAgain } from './phoneapps.ts';
import { answerCheck, checksView } from './checker.ts';
import { openTerminal, listTerminals, closeTerminal, screenText, attachViewer } from './terminal.ts';
import { readFileSync, createReadStream } from 'node:fs';

// The terminal page and xterm.js files (ADR 0011). The page is re-read per request, so page fixes need only a reload.
const NM = new URL('../node_modules/', import.meta.url).pathname;
const TERM_FILES: Record<string, [string, string]> = {
  '/term/xterm.js': [`${NM}@xterm/xterm/lib/xterm.js`, 'text/javascript'],
  '/term/xterm.css': [`${NM}@xterm/xterm/css/xterm.css`, 'text/css'],
  '/term/fit.js': [`${NM}@xterm/addon-fit/lib/addon-fit.js`, 'text/javascript'],
};
const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

const HEARTBEAT_MS = 5000;

export function makeServer(token: string) {
  const ok = (given: string | null) => !!given && given.length === token.length && timingSafeEqual(Buffer.from(given), Buffer.from(token));
  const tokenOf = (req: IncomingMessage, url: URL) => (req.headers.authorization ?? '').replace(/^Bearer /, '') || url.searchParams.get('t');

  // 256 KiB of headers: a voice note's corrected words travel in one (x-devos-text, as long as a note, in any script).
  const server = createServer({ maxHeaderSize: 256 << 10 }, async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!ok(tokenOf(req, url))) return send(res, 403, { error: 'forbidden' });
    const cid = clientId(req, url);   // the phone keeps this until it hears it was received (receipts.ts)
    if (!cid) return handle(req, res, url);
    const before = await once(cid, url.pathname, res, () => handle(req, res, url));
    if (before) { req.resume(); send(res, 200, before); }
  });

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    try {
      if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, last_event_id: lastEventId() });
      if (req.method === 'GET' && url.pathname === '/api/status') return send(res, 200, macStatus());
      // Which Claude builds and chats run on: the Mac's model and effort unless the phone picked others (claude.ts).
      if (req.method === 'GET' && url.pathname === '/api/claude') return send(res, 200, claudeInfo());
      // Run on phone (ADR 0017): flutter run onto the phone, over the tailnet (phonerun.ts).
      if (url.pathname.startsWith('/api/phone-run')) {
        const r = url.pathname.slice('/api/phone-run'.length);
        try {
          if (req.method === 'GET' && r === '') return send(res, 200, { link: phoneLink(), run: phoneRun(), installs: appInstalls(), projects: url.searchParams.get('projects') === '1' ? flutterProjects() : undefined });
          if (req.method === 'GET' && r === '/app.apk') return sendFile(req, res, appFile(String(url.searchParams.get('id') ?? '')));
          if (req.method === 'GET' && r === '/log') return send(res, 200, runLog(Number(url.searchParams.get('since') ?? 0)));
          if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
          const b = await body(req);
          if (r === '/link') return send(res, 200, { link: await linkPhone(b.host == null ? undefined : String(b.host), b.port == null ? undefined : Number(b.port)) });
          if (r === '/here') { phoneHere(b.host, b.port); return send(res, 200, { ok: true }); }   // where its wireless debugging is; port null: off
          if (r === '/start' || r === '/install') ensureCopy(b.task_id);
          if (r === '/install') return send(res, 200, { install: b.id ? putAppAgain(String(b.id)) : installApp({ project: b.project ? String(b.project) : undefined, task_id: b.task_id ? String(b.task_id) : undefined, folder: b.folder ? String(b.folder) : undefined }) });
          if (r === '/start') return send(res, 200, { run: await startRun({ project: b.project ? String(b.project) : undefined, task_id: b.task_id ? String(b.task_id) : undefined, folder: b.folder ? String(b.folder) : undefined }) });
          if (r === '/reload') return send(res, 200, { result: await reload(b.full === true), run: phoneRun() });
          if (r === '/stop') { await stopRun(); return send(res, 200, { run: phoneRun() }); }
          if (r === '/settings') return send(res, 200, { run: setReloadOnSave(b.reload_on_save !== false) });
          if (r === '/ask') {   // the task's own run: its log goes to Claude as a follow-up
            const pr = phoneRun(); if (!pr?.task_id) return send(res, 422, { error: "only a task's run can be sent to its Claude" });
            const text = String(b.text ?? '').trim() || 'Look at the errors in this log and fix them.';
            return send(res, 200, { task: resume(pr.task_id, `The app is running on my phone (DevOS Run on phone, flutter run). Its recent log:\n\n\`\`\`\n${logForClaude()}\n\`\`\`\n\n${text}`) });
          }
          return send(res, 404, { error: 'not found' });
        } catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      // Preview (2026-12-18): dev servers on the Mac, opened on the phone through DevOS's tailnet machine (preview.ts).
      if (req.method === 'GET' && url.pathname === '/api/previews')
        return send(res, 200, { servers: await devServers(1500), projects: url.searchParams.get('projects') === '1' ? startable() : undefined, ports: PREVIEW_PORTS });
      if (req.method === 'POST' && url.pathname === '/api/previews/start') {
        const b = await body(req);
        try { ensureCopy(b.task_id); return send(res, 200, { server: await startDev({ project: b.project, task_id: b.task_id, host: String(b.host ?? '') }) }); }
        catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      if (req.method === 'POST' && url.pathname === '/api/previews/open') {
        try { return send(res, 200, await openPreview(Number((await body(req)).port))); } catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      if (req.method === 'POST' && url.pathname === '/api/previews/stop') {
        try { return send(res, 200, stopDev(String((await body(req)).id ?? ''))); } catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      // Tuning (ADR 0039): what Claude offered them to pick by seeing or hearing it, and opening it on a preview port.
      if (req.method === 'GET' && url.pathname === '/api/tunings') return send(res, 200, { tunings: listTunings() });
      const tn = url.pathname.match(/^\/api\/tunings\/([0-9a-f]{8})(\/open)?$/);
      if (tn && req.method === 'GET' && !tn[2]) { const t = getTuning(tn[1]); return t ? send(res, 200, { tuning: tuningView(t) }) : send(res, 404, { error: 'this tuning is gone' }); }
      if (tn && req.method === 'POST' && tn[2]) {
        const b = await body(req);
        try { return send(res, 200, await openTuning(tn[1], { host: String(b.host ?? ''), dark: b.dark === true })); } catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      const pl = url.pathname.match(/^\/api\/previews\/([0-9a-f]{8})\/log$/);
      if (req.method === 'GET' && pl) return send(res, 200, { lines: devLog(pl[1]) });
      if (req.method === 'POST' && url.pathname === '/api/claude') { const b = await body(req);
        if (b.scope !== undefined) return send(res, 200, setOwnPick(String(b.scope), b));   // for one chat or build
        return send(res, 200, setClaudeChoice(String(b.model ?? ''), String(b.effort ?? ''), b.kind === 'chat' ? 'chat' : 'agent')); }
      if (req.method === 'POST' && url.pathname === '/api/away') {
        const b = await body(req); setAway(b.on === true, b.on === true ? 'turned on from the phone' : 'turned off from the phone');
        return send(res, 200, macStatus());
      }
      if (req.method === 'POST' && url.pathname === '/api/capacity') {   // tasks at once; null: as many as suit this Mac
        try { setMaxTasks((await body(req)).max ?? null); } catch (e) { return send(res, 422, { error: (e as Error).message }); }
        publishMac(); return send(res, 200, macStatus());
      }
      if (req.method === 'POST' && url.pathname === '/api/power') {   // sleep or shut down the Mac from the phone
        const what = String((await body(req)).what ?? '');
        if (what !== 'sleep' && what !== 'shutdown') return send(res, 400, { error: 'what must be sleep or shutdown' });
        return send(res, 200, await powerAction(what));
      }
      if (req.method === 'POST' && url.pathname === '/api/push-token') { const b = await body(req); addToken(String(b.token ?? ''), Number.isInteger(b.channels) && b.channels > 0 ? b.channels : 0); return send(res, 200, { ok: true, configured: pushConfigured() }); }
      if (req.method === 'POST' && url.pathname === '/api/push-test') {
        if (!pushConfigured()) return send(res, 400, { error: 'push is not set up on the Mac (no Firebase key)' });
        const b = await body(req); const tid = String(b.task_id ?? '');   // optional: a task the notification opens when tapped
        const sound = (['quiet', 'loud', 'done', 'silent'] as const).find(x => x === b.sound) ?? 'quiet';   // try each channel's sound
        return send(res, 200, { sent: await notify('DevOS', sound === 'done' ? 'Test: this is how a finished task sounds.' : 'Test notification: push works.',
          /^[0-9a-f]{8}$/.test(tid) ? { task_id: tid } : {}, 'test', sound) });
      }
      if (req.method === 'GET' && url.pathname === '/api/projects') return send(res, 200, { projects: listProjects(), details: projectsWithDescriptions() });
      if (req.method === 'GET' && url.pathname === '/api/projects/pick') return send(res, 200, { projects: projectsToPick() });
      // What Claude asked the developer for while it works (needs.ts). An env value in the body is written to .env, never kept.
      if (req.method === 'GET' && url.pathname === '/api/needs') return send(res, 200, { needs: listNeeds() });
      const need = url.pathname.match(/^\/api\/needs\/([0-9a-f]{8})$/);
      if (need && req.method === 'POST') { try { return send(res, 200, answerNeed(need[1], await body(req))); } catch (e) { return send(res, 422, { error: (e as Error).message }); } }
      const pm = url.pathname.match(/^\/api\/projects\/([\w.-]+)$/);
      if (req.method === 'POST' && pm) { setProjectDescription(pm[1], String((await body(req)).description ?? '')); return send(res, 200, { details: projectsWithDescriptions() }); }
      if (req.method === 'GET' && url.pathname === '/api/usage') return send(res, 200, usageStatus());
      if (req.method === 'POST' && url.pathname === '/api/usage/refresh') { await pollUsage(); return send(res, 200, usageStatus()); }
      if (req.method === 'POST' && url.pathname === '/api/accounts/switch') {
        try { await switchAccount((await body(req)).id); } catch (e) { return send(res, 422, { error: (e as Error).message }); }
        await Promise.race([pollUsage(), new Promise(r => setTimeout(r, 8000))]);   // the switch is done; a slow reading follows by itself
        return send(res, 200, usageStatus());
      }
      if (req.method === 'POST' && url.pathname === '/api/usage/notify') return send(res, 200, setNotifySettings(await body(req)));
      if (req.method === 'GET' && url.pathname === '/api/ideas') return send(res, 200, { ideas: listIdeas(), projects: projectsWithDescriptions() });
      if (req.method === 'POST' && url.pathname === '/api/ideas') { const b = await body(req);
        return send(res, 200, { idea: createIdea({ project: b.kind === REMINDER ? GENERAL : String(b.project || GENERAL), text: String(b.text ?? ''), urgency: b.urgency ?? 'month',
          kind: b.kind === REMINDER ? REMINDER : null, due_at: b.due_at }) }); }
      if (req.method === 'POST' && url.pathname === '/api/ideas/check') return send(res, 200, { due: await checkReminders() });
      // Several notes built as one batch (batch.ts): pick them, start now or at a time, shut the Mac down after it, and the report of this or an earlier
      // one (?id=). `merge`: one project's finished notes, all of them. Their questions are answered like any other: POST /api/approvals/<id>.
      if (url.pathname === '/api/batch' && req.method === 'GET') return send(res, 200, batchView(url.searchParams.get('id') ?? undefined));
      const bm = url.pathname.match(/^\/api\/batch(?:\/(note|start|stop|shutdown|merge))?$/);
      if (bm && req.method === 'POST') {
        const b = await body(req);
        try {
          return send(res, 200, bm[1] === 'note' ? noteAction(b.batch, String(b.note ?? ''), String(b.action ?? ''))
            : bm[1] === 'start' ? startBatch(b.batch, b.at) : bm[1] === 'stop' ? stopBatch(b.batch) : bm[1] === 'shutdown' ? await setShutdown(b.batch, b.on === true) : bm[1] === 'merge' ? await mergeBatch(b.batch, b.project) : addToBatch(b.ids));
        } catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      // Your priority lists: the order within one (top to bottom); and plans DevOS found to merge.
      if (req.method === 'POST' && url.pathname === '/api/ideas/order') { const b = await body(req); return send(res, 200, orderIdeas(b.priority, b.ids)); }
      if (req.method === 'GET' && url.pathname === '/api/plans') return send(res, 200, listPlans());
      // Due and overdue across threads, notes and CRM activities; your word on a date (right / no deadline / your own).
      if (req.method === 'GET' && url.pathname === '/api/due') { checkSoon(); return send(res, 200, dueView()); }
      // Their "not done" on something DevOS found in the code and marked done (donecheck.ts).
      const undo = url.pathname.match(/^\/api\/due\/(thread|note|activity)\/([^/]{4,90})\/not-done$/);
      if (undo && req.method === 'POST') { notDone(undo[1], decodeURIComponent(undo[2])); return send(res, 200, dueView()); }
      const du = url.pathname.match(/^\/api\/due\/(thread|note|activity)\/([^/]{4,90})$/);
      if (du && req.method === 'POST') { const b = await body(req); return send(res, 200, answerDue(du[1], decodeURIComponent(du[2]), String(b.answer ?? ''), b.date)); }
      // Finished work that needs a step from you (waiting.ts), and DevOS's own apps: what each runs, building, the phone's file.
      if (req.method === 'GET' && url.pathname === '/api/waiting') return send(res, 200, waitingView());
      const wt = url.pathname.match(/^\/api\/waiting\/(?:task:([0-9a-f]+)\/keep|(install|task:[0-9a-f]+)\/later)$/);
      if (wt && req.method === 'POST') {
        try { return send(res, 200, wt[2] ? putOff(wt[2]) : await keep(wt[1], (await body(req)).install)); }
        catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      if (url.pathname.startsWith('/api/apps')) {
        const what = url.pathname.slice('/api/apps'.length);
        try {
          if (req.method === 'GET' && what === '/phone.apk') return sendFile(req, res, apk());
          if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
          const b = await body(req);
          if (what === '/report') { report(b.app, b.build, b.abi); return send(res, 200, { ok: true }); }
          if (what === '/install') { const apps = install(); void lookAgain(); return send(res, 200, { installing: apps, ...waitingView() }); }
          if (what === '/put') { putAgain(); return send(res, 200, waitingView()); }
          if (what === '/have') { have(b.app); return send(res, 200, waitingView()); }
          if (what === '/reopen-mac') { reopenMac(b.pid); return send(res, 200, { ok: true }); }
          return send(res, 404, { error: 'not found' });
        } catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      // What DevOS found out itself: closed because the code shows it done (undo), and the steps only they can do.
      if (req.method === 'GET' && url.pathname === '/api/checks') return send(res, 200, checksView());
      const ck = url.pathname.match(/^\/api\/checks\/(thread|note|activity)\/([^/]{4,90})$/);
      if (ck && req.method === 'POST') { const b = await body(req); return send(res, 200, answerCheck(ck[1], decodeURIComponent(ck[2]), String(b.answer ?? ''), b.way)); }
      if (req.method === 'POST' && url.pathname === '/api/plans/scan') { await scanPlans(true); return send(res, 200, listPlans()); }
      if (req.method === 'POST' && url.pathname === '/api/plans/merge') {   // notes they picked themselves
        try { return send(res, 200, await mergeNotes((await body(req)).ids)); } catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      const plm = url.pathname.match(/^\/api\/plans\/([0-9a-f]{8})\/(merge|dismiss)$/);
      if (plm && req.method === 'POST') return send(res, 200, plm[2] === 'merge' ? await mergePlan(plm[1], (await body(req)).ids) : dismissPlan(plm[1]));
      // A note's conversation: talk (typed or spoken), or have Claude answer the note itself.
      const nm = url.pathname.match(/^\/api\/ideas\/([0-9a-f]{8})\/(say|voice|ask|add)$/);
      if (nm && req.method === 'POST' && nm[2] === 'add') return send(res, 200, { idea: addToIdea(nm[1], String((await body(req)).text ?? '')) });
      if (nm && req.method === 'POST' && nm[2] === 'say') { const b = await body(req); learnFromMessage(String(b.text ?? '')); return send(res, 200, noteSay(nm[1], String(b.text ?? ''), b.code === true, b.late === true, b.of ? String(b.of) : undefined)); }
      if (nm && req.method === 'POST' && nm[2] === 'ask') return send(res, 200, askNote(nm[1], (await body(req)).code === true));
      if (nm && req.method === 'POST' && nm[2] === 'voice') {
        if (!db.prepare('select 1 from ideas where id = ?').get(nm[1])) return send(res, 404, { error: 'that note was deleted' });
        const r = await speechToText(await raw(req, MAX_AUDIO), String(url.searchParams.get('ext') ?? 'wav'));
        if ('error' in r) return send(res, 422, { error: r.error });
        // add=1: the words go into the note itself (still writing it); otherwise they're a message in its conversation
        const out = url.searchParams.get('add') === '1' ? { idea: addToIdea(nm[1], r.text) } : noteSay(nm[1], r.text, url.searchParams.get('code') === '1', url.searchParams.get('late') === '1');
        return send(res, 200, out);
      }
      const dm = url.pathname.match(/^\/api\/ideas\/([0-9a-f]{8})(\/task|\/merge|\/delete|\/unmerge)?$/);
      if (dm && req.method === 'POST' && dm[2] === '/delete') { deleteIdea(dm[1]); return send(res, 200, { ok: true }); }
      if (dm && req.method === 'POST' && dm[2] === '/unmerge') return send(res, 200, unmergePlan(dm[1]));
      if (dm && req.method === 'POST' && dm[2] === '/merge') { const b = await body(req); return send(res, 200, { idea: mergeIdea(dm[1], String(b.into ?? '')) }); }
      if (dm && req.method === 'POST' && dm[2]) { const b = await body(req); placeIdea(dm[1], b); return send(res, 200, ideaToTask(dm[1], !!b.queue, !!b.auto, b.when === 'reset' ? 'reset' : 'leftover')); }
      if (req.method === 'POST' && url.pathname === '/api/transcribe') {   // words only: a spoken task goes into the field for you to check
        const r = await speechToText(await raw(req, MAX_AUDIO), String(url.searchParams.get('ext') ?? 'wav'));
        return 'error' in r ? send(res, 422, { error: r.error }) : send(res, 200, { text: r.text });
      }
      if (url.pathname === '/api/voice-words') {   // their names as spoken, and the mishearings learned from corrections
        if (req.method === 'POST') { const b = await body(req); if (b.forget) forgetFix(String(b.forget)); else if (!learn(String(b.heard ?? ''), String(b.meant ?? ''), 'added')) return send(res, 400, { error: 'both what was heard and what you meant' }); }
        if (req.method === 'GET' || req.method === 'POST') return send(res, 200, { names: spokenNames(), fixes: listFixes() });
      }
      if (url.pathname === '/api/chat-prefs') {   // how answers are written, and by Claude or Gemini
        if (req.method === 'GET') return send(res, 200, chatPrefs(url.searchParams.get('project')));
        if (req.method === 'POST') return send(res, 200, setChatPrefs(await body(req)));
      }
      // The manager (manager.ts): a project's one ongoing conversation, and where everything in the project stands.
      if (url.pathname === '/api/manager' && req.method === 'GET') return send(res, 200, managerView(String(url.searchParams.get('project') ?? ''), url.searchParams.has('lists')));
      if (url.pathname === '/api/manager/say' && req.method === 'POST') {
        const b = await body(req); learnFromMessage(String(b.text ?? ''));
        return send(res, 200, managerSay(String(b.project ?? ''), String(b.text ?? ''), b.late === true, b.of ? String(b.of) : undefined));
      }
      const cm = url.pathname.match(/^\/api\/chats(?:\/([0-9a-f]{8}))?(?:\/(say|voice|keep|project|delete|stop))?$/);
      if (cm) {
        const [, cid, op] = cm;
        if (req.method === 'GET' && !cid) return send(res, 200, { chats: listChats() });
        if (req.method === 'GET' && cid && !op) return send(res, 200, chatView(cid));
        if (req.method === 'POST' && (op === 'say' || (!cid && !op))) {
          const b = await body(req); learnFromMessage(String(b.text ?? '')); return send(res, 200, say(cid ?? null, String(b.text ?? ''), b.project ? String(b.project) : null, null, false, null, { pick: b.pick, late: b.late === true, of: b.of ? String(b.of) : undefined }));
        }
        if (req.method === 'POST' && op === 'voice') {   // talk instead of typing: the words become your message
          const r = await speechToText(await raw(req, MAX_AUDIO), String(url.searchParams.get('ext') ?? 'wav'));
          if ('error' in r) return send(res, 422, { error: r.error });
          return send(res, 200, say(cid ?? null, r.text, url.searchParams.get('project')));
        }
        if (req.method === 'POST' && cid && op === 'keep') return send(res, 200, await keepAsNote(cid, (await body(req)).message_id ?? null));
        if (req.method === 'POST' && cid && op === 'project') return send(res, 200, { chat: setChatProject(cid, (await body(req)).project ?? null) });
        if (req.method === 'POST' && cid && op === 'stop') return send(res, 200, stopReply(cid, (await body(req)).message_id ?? null));
        if (req.method === 'POST' && cid && op === 'delete') { deleteChat(cid); return send(res, 200, { ok: true }); }
      }
      // Claude Code sessions running on the Mac now, and one session's activity (read-only).
      if (req.method === 'GET' && url.pathname === '/api/live') return send(res, 200, { sessions: liveSessions() });
      if (req.method === 'GET' && url.pathname === '/api/sessions') return send(res, 200, { sessions: await recentSessions(Math.min(100, Number(url.searchParams.get('limit')) || 40)) });
      const lm = url.pathname.match(/^\/api\/live\/([0-9a-f-]{36})$/);
      if (req.method === 'GET' && lm) {   // with whether it can be continued from the phone, and where it already was
        const a = await sessionActivity(lm[1]);
        return send(res, 200, { ...a, continue_blocked: whyNotContinue(a.cwd, a.folder), continued: continuedFrom(lm[1]) });
      }
      const lc = url.pathname.match(/^\/api\/live\/([0-9a-f-]{36})\/continue$/);   // continue that session from the phone
      if (req.method === 'POST' && lc) return send(res, 200, { task: await continueSession(lc[1], String((await body(req)).message ?? '')) });
      // Threads (threads.ts): every piece of work from the developer's own Claude Code sessions, and the morning brief.
      if (req.method === 'GET' && url.pathname === '/api/threads') return send(res, 200, { ...listThreads(), summary: todaysSummary() });
      if (req.method === 'POST' && url.pathname === '/api/threads/scan') return send(res, 200, { read: await readThreads(Number((await body(req)).max) || undefined) });
      if (req.method === 'POST' && url.pathname === '/api/brief') {
        try { return send(res, 200, { brief: await makeBrief((await body(req)).again === true) }); } catch (e) { return send(res, 502, { error: (e as Error).message }); }
      }
      // The end-of-day summaries (daysummary.ts): the days so far, and writing today's now.
      if (req.method === 'GET' && url.pathname === '/api/days') return send(res, 200, { days: listSummaries() });
      if (req.method === 'POST' && url.pathname === '/api/day') {
        try { return send(res, 200, { summary: await makeSummary() }); } catch (e) { return send(res, 502, { error: (e as Error).message }); }
      }
      if (req.method === 'POST' && url.pathname === '/api/threads/bulk') {
        const b = await body(req);
        try { return send(res, 200, setThreads(Array.isArray(b.ids) ? b.ids.map(String) : [], String(b.action ?? ''))); } catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      const th = url.pathname.match(/^\/api\/threads\/([0-9a-f]{8})(\/build|\/answer)?$/);
      if (th && req.method === 'GET' && !th[2]) return send(res, 200, await threadDetail(th[1]));
      if (th && req.method === 'POST') {
        const b = await body(req);
        try {
          if (th[2] === '/answer') return send(res, 200, await answerThread(th[1], String(b.answer ?? ''), String(b.text ?? '')));
          if (th[2]) return send(res, 200, buildThread(th[1], String(b.instructions ?? '')));
          if (typeof b.project === 'string') return send(res, 200, moveThread(th[1], b.project));
          return send(res, 200, setThread(th[1], String(b.action ?? ''), String(b.note ?? '')));
        } catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      // Unfinished work (the first version, before threads): kept for older phone builds.
      if (req.method === 'GET' && url.pathname === '/api/work') return send(res, 200, { items: await listWork() });
      if (req.method === 'POST' && url.pathname === '/api/work/scan') return send(res, 200, { summed_up: await scan() });
      const wm = url.pathname.match(/^\/api\/work\/([0-9a-f-]{8,40}\.\d{1,3})$/);
      if (req.method === 'POST' && wm) { const b = await body(req); return send(res, 200, actOnWork(wm[1], String(b.action ?? ''))); }
      if (req.method === 'GET' && url.pathname === '/api/prompts') {
        const p = url.searchParams.get('project');
        return send(res, 200, p ? { prompts: promptsOf(p) } : { projects: promptProjects(), recent: recentPrompts() });
      }
      if (url.pathname === '/api/autorun') {
        if (req.method === 'GET') return send(res, 200, autoStatus());
        if (req.method === 'POST') return send(res, 200, setAutoSettings(await body(req)));
      }
      if (dm && req.method === 'POST') {
        const b = await body(req);
        const was = b.text === undefined ? undefined : db.prepare("select i.text from ideas i join inbox b on b.id = i.inbox_id where i.id = ? and b.source = 'voice'").get(dm[1]) as { text: string } | undefined;
        // An edit that waited on the phone never overwrites what was added here since: the phone keeps it, and says why.
        if (b.late === true && typeof b.was === 'string' && b.text !== undefined && (db.prepare('select text from ideas where id = ?').get(dm[1]) as { text: string } | undefined)?.text !== b.was)
          throw new Error('this note has changed on your Mac since you edited it. Copy your words, open the note and add them');
        const idea = updateIdea(dm[1], b); if (was) learnFromEdit(was.text, String(b.text));   // a memo's words, corrected in its note
        return send(res, 200, { idea });
      }
      // Real project folders for "Look in the code" (read-only): the git repositories found, and linking one.
      if (req.method === 'GET' && url.pathname === '/api/folders') return send(res, 200, { folders: await findRepos(url.searchParams.get('fresh') === '1') });
      if (req.method === 'GET' && url.pathname === '/api/folders/browse') { try { return send(res, 200, await browseFolders(url.searchParams.get('path') ?? '')); } catch (e) { return send(res, 422, { error: (e as Error).message }); } }
      if (req.method === 'POST' && url.pathname === '/api/folders/add') { try { return send(res, 200, { ...await addFolder(String((await body(req)).path ?? '')), projects: listProjects(), details: projectsWithDescriptions() }); } catch (e) { return send(res, 422, { error: (e as Error).message }); } }
      if (req.method === 'POST' && url.pathname === '/api/folders/link-all') return send(res, 200, { linked: await linkAll(), projects: listProjects(), details: projectsWithDescriptions() });
      if (req.method === 'POST' && url.pathname === '/api/projects-bypass') { setBypassAll((await body(req)).on === true); emit(null, 'projects', {}); return send(res, 200, { projects: listProjects(), details: projectsWithDescriptions() }); }
      if (req.method === 'POST' && url.pathname === '/api/projects-env') { setEnvAll((await body(req)).on === true); emit(null, 'projects', {}); return send(res, 200, { projects: listProjects(), details: projectsWithDescriptions() }); }
      const ev = url.pathname.match(/^\/api\/projects\/([a-z0-9-]{1,40})\/env$/);   // "Builds get your .env"
      if (ev && req.method === 'POST') { setEnvOn(ev[1], (await body(req)).on === true); emit(null, 'projects', {}); return send(res, 200, { projects: listProjects(), details: projectsWithDescriptions() }); }
      const bp = url.pathname.match(/^\/api\/projects\/([a-z0-9-]{1,40})\/bypass$/);   // "Don't ask" for this project's tasks
      if (bp && req.method === 'POST') { setBypass(bp[1], (await body(req)).on === true); emit(null, 'projects', {}); return send(res, 200, { projects: listProjects(), details: projectsWithDescriptions() }); }
      // Git on the project's page: where its code is, what's uncommitted and not pushed, or what's in the way.
      const gm = url.pathname.match(/^\/api\/projects\/([a-z0-9-]{1,40})\/git$/);
      if (gm && req.method === 'GET') return send(res, 200, await projectGit(gm[1]));
      const fm = url.pathname.match(/^\/api\/projects\/([a-z0-9-]{1,40})\/folder$/);
      if (fm && req.method === 'POST') { const b = await body(req);
        if (b.path) await reach(String(b.path)).catch(() => {});   // one macOS guards is asked for first; linkFolder says what's wrong
        return send(res, 200, { folder: linkFolder(fm[1], b.path ? String(b.path) : null, b.work === true), projects: listProjects(), details: projectsWithDescriptions() }); }
      if (req.method === 'POST' && url.pathname === '/api/projects') { const b = await body(req);
        addIdeaProject(String(b.name ?? ''), String(b.description ?? '')); return send(res, 200, { projects: listProjects(), details: projectsWithDescriptions() }); }
      if (req.method === 'GET' && url.pathname === '/api/terminals') return send(res, 200, { terminals: listTerminals() });
      // What's uncommitted in a project's folder (the desktop's Changes panel for a session in your folder).
      const fc = url.pathname.match(/^\/api\/projects\/([^/]+)\/changes$/);
      if (fc && req.method === 'GET') {
        const dir = projectFolder(decodeURIComponent(fc[1]));
        if (!dir) return send(res, 404, { error: 'this project has no folder on this Mac' });
        try { return send(res, 200, folderChanges(dir)); } catch (e) { return send(res, 422, { error: (e as Error).message }); }
      }
      if (req.method === 'POST' && url.pathname === '/api/terminals') {
        const b = await body(req);
        ensureCopy(b.task_id);
        return send(res, 200, { terminal: openTerminal({ project: b.project ? String(b.project) : undefined, task_id: b.task_id ? String(b.task_id) : undefined }) });
      }
      const xm = url.pathname.match(/^\/api\/terminals\/([0-9a-f]{8})\/(close|screen)$/);
      if (xm && req.method === 'POST' && xm[2] === 'close') return send(res, 200, { closed: closeTerminal(xm[1]) });
      if (xm && req.method === 'GET' && xm[2] === 'screen') { const s = screenText(xm[1]); return s ? send(res, 200, s) : send(res, 404, { error: 'no such terminal' }); }
      if (req.method === 'GET' && url.pathname === '/term') {
        const id = String(url.searchParams.get('id') ?? ''), t = listTerminals().find(x => x.id === id);
        if (!t) return send(res, 404, { error: 'no such terminal' });
        const page = readFileSync(new URL('./term-page.html', import.meta.url), 'utf8')
          .replaceAll('__T__', String(tokenOf(req, url))).replaceAll('__ID__', id).replaceAll('__LABEL__', esc(t.label));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end(page);
        return;
      }
      const tf = req.method === 'GET' ? TERM_FILES[url.pathname] : undefined;
      if (tf) { res.writeHead(200, { 'content-type': tf[1], 'cache-control': 'no-store' }).end(readFileSync(tf[0])); return; }
      // A file attached to a message (files.ts): a piece of it (?at= of ?size= bytes), and the file, to show it on the phone.
      if (url.pathname.startsWith('/api/files/')) {
        let p = url.pathname; try { p = decodeURIComponent(p); } catch {}
        const f = p.match(FILE_PATH);
        if (f && req.method === 'POST') return send(res, 200, await takePiece(f[1], f[2], Number(url.searchParams.get('at') ?? NaN), Number(url.searchParams.get('size') ?? NaN), await raw(req, MAX_PIECE)));
        const file = f && req.method === 'GET' ? storedFile(f[1], f[2]) : null;
        if (!file) return send(res, 404, { error: 'no such file' });
        res.writeHead(200, { 'content-type': file.type, 'content-length': String(file.size), 'cache-control': 'private, max-age=31536000' });
        const s = createReadStream(file.path); s.on('error', () => res.destroy()); res.on('close', () => s.destroy()); s.pipe(res); return;
      }
      if (req.method === 'GET' && url.pathname === '/api/inbox') return send(res, 200, { items: listInbox(), stats: routerStats() });
      if (req.method === 'POST' && url.pathname === '/api/inbox') { const b = await body(req); return send(res, 200, { item: addThought(String(b.text ?? ''), 'typed', b.ask === true, b.hold === true, clientId(req, url)) }); }
      if (req.method === 'POST' && url.pathname === '/api/inbox/voice') {
        const audio = await raw(req, MAX_AUDIO);
        // x-devos-text: the words the phone made of it offline (base64 of UTF-8); x-devos-text-edited: 1 when you corrected them there.
        const pt = req.headers['x-devos-text']; const phoneText = typeof pt === 'string' && pt ? await withFiles(Buffer.from(pt, 'base64').toString('utf8')) : null;
        const edited = req.headers['x-devos-text-edited'] === '1';
        try { return send(res, 200, { item: addVoiceMemo(audio, String(url.searchParams.get('ext') ?? 'wav'), url.searchParams.get('ask') === '1', url.searchParams.get('cid'), url.searchParams.get('hold') === '1', phoneText, edited) }); }
        catch (e) { return send(res, 422, { error: (e as Error).message }); }   // empty, too long, wrong type: retrying won't help
      }
      // A memo streamed while you talk (voicelive.ts): start, pieces of raw PCM in order, end.
      if (req.method === 'POST' && url.pathname === '/api/voice/live') {
        const cid = String(url.searchParams.get('cid') ?? '');
        if (!/^[0-9a-z]{6,40}$/.test(cid)) return send(res, 400, { error: 'cid needed' });
        return send(res, 200, { item: startLive(cid, url.searchParams.get('hold') === '1', url.searchParams.get('ask') === '1') });
      }
      const vl = url.pathname.match(/^\/api\/voice\/live\/([0-9a-f]{8})\/(pcm|end)$/);
      if (req.method === 'POST' && vl) {
        if (vl[2] === 'pcm') {
          const r = addPcm(vl[1], Number(url.searchParams.get('seq')), await raw(req, 1 << 20));
          return 'error' in r ? send(res, r.status, { error: r.error }) : send(res, 200, r);
        }
        const r = endLive(vl[1], Number(url.searchParams.get('pieces')));
        return 'error' in r ? send(res, r.status, { error: r.error }) : send(res, 200, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/voice') return send(res, 200, { gemini_key: !!geminiKey() });
      // The phone's own Whisper model, for voice notes while the Mac can't be reached (2026-12-18): sent from here, so
      // the phone never downloads from the internet. Fetched once from Hugging Face onto the Mac when first asked for.
      if (req.method === 'GET' && url.pathname === '/api/voice/phone-model') {
        try { const m = await phoneModel(); res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(m.size), 'x-sha256': m.sha256, 'x-model': m.name });
          createReadStream(m.path).pipe(res); return; }
        catch (e) { return send(res, 503, { error: (e as Error).message }); }
      }
      const rh = url.pathname.match(/^\/api\/inbox\/([0-9a-f]{8})\/release$/);
      if (req.method === 'POST' && rh) return send(res, 200, { item: await releaseHeld(rh[1]) });
      const im = url.pathname.match(/^\/api\/inbox\/([0-9a-f]{8})\/(act|route|transcribe|edit)$/);
      if (req.method === 'POST' && im) {
        if (im[2] === 'route') { void route(im[1]); return send(res, 200, { ok: true }); }
        if (im[2] === 'edit') { const b = await body(req); return send(res, 200, { item: editThought(im[1], String(b.text ?? ''), b.route !== false) }); }
        if (im[2] === 'transcribe') {   // a retry skips the silence check
          const it = db.prepare('select audio from inbox where id = ?').get(im[1]) as { audio: string | null } | undefined;
          if (!it?.audio) return send(res, 422, { error: "There's no recording of this memo on the Mac to transcribe: it never fully arrived." });
          void transcribe(im[1], true); return send(res, 200, { ok: true });
        }
        const b = await body(req);
        return send(res, 200, { item: b.change === true ? await changeThought(im[1], b) : act(im[1], b) });
      }
      // The phone's whole picture of tasks after a reconnect (it can't rely on replayed events alone: the replay holds the
      // latest 2,000, and a task removed here never sends one).
      if (req.method === 'POST' && url.pathname === '/api/notices/clear') { clearNotices(); return send(res, 200, { ok: true }); }
      if (req.method === 'POST' && url.pathname === '/api/notices/seen') { alertsSeen(); return send(res, 200, { ok: true }); }   // the phone app is on screen
      const nd = url.pathname.match(/^\/api\/notices\/(\d+)\/remove$/);
      if (req.method === 'POST' && nd) { removeNotice(Number(nd[1])); return send(res, 200, { ok: true }); }
      // The ingestor (ingest.ts): sources like CutCRM, and the activities they bring into a project.
      if (req.method === 'GET' && url.pathname === '/api/sources') return send(res, 200, { sources: listSources() });
      if (req.method === 'POST' && url.pathname === '/api/sources') { const b = await body(req);
        return send(res, 200, { source: upsertSource({ id: String(b.id ?? ''), kind: String(b.kind ?? ''), name: String(b.name ?? ''), project: String(b.project ?? ''),
          config: b.config ?? {}, every_hours: Number(b.every_hours ?? 4), enabled: b.enabled !== false }) }); }
      const sp = url.pathname.match(/^\/api\/sources\/([a-z0-9-]+)\/pull$/);
      if (req.method === 'POST' && sp) { try { return send(res, 200, await pull(sp[1])); } catch (e) { return send(res, 502, { error: (e as Error).message }); } }
      if (req.method === 'GET' && url.pathname === '/api/activities') return send(res, 200, { activities: listActivities(url.searchParams.get('project') ?? undefined), sources: listSources() });
      if (req.method === 'POST' && url.pathname === '/api/activities/bulk') { const b = await body(req);
        return send(res, 200, { results: await bulk((b.ids as string[] ?? []).map(String), String(b.action ?? ''), b.on !== false) }); }
      // An activity's id has a colon (source:id), which the phone sends encoded (%3A): match on the decoded path.
      let apath = url.pathname; try { apath = decodeURIComponent(apath); } catch {}
      // The one box's "Build" (session.ts), for an activity or a note.
      { let sp = url.pathname; try { sp = decodeURIComponent(sp); } catch {}
        const sb = sp.match(/^\/api\/session\/(activity|note)\/([a-z0-9-]+(?::[0-9a-zA-Z-]+)?)\/build$/);
        if (sb && req.method === 'POST') { try { const b = await body(req); if (sb[1] === 'note' && String(b.text ?? '').trim()) placeIdea(sb[2], b); return send(res, 200, sessionBuild(sb[1], sb[2], String(b.text ?? ''))); } catch (e) { return send(res, 400, { error: (e as Error).message }); } } }
      const am = apath.match(/^\/api\/activities\/([a-z0-9-]+:[0-9a-zA-Z-]+)(?:\/(assess|build|build-agreed|background|done|crm-done|say))?$/);
      if (am && req.method === 'GET' && !am[2]) { const a = getActivity(am[1]); return a ? send(res, 200, { activity: a }) : send(res, 404, { error: 'no such activity' }); }
      if (am && req.method === 'POST' && am[2]) {
        const b = await body(req); const id = am[1];
        if (am[2] === 'assess') return send(res, 200, { activity: reassess(id) });
        if (am[2] === 'build-agreed') return send(res, 200, { activity: buildAgreed(id) });
        if (am[2] === 'say') { const r = activitySay(id, String(b.text ?? ''), b.late === true, b.of ? String(b.of) : undefined); return send(res, 200, { ...r, activity: getActivity(id) }); }
        if (am[2] === 'build') return send(res, 200, { activity: startBuild(id, b.background === true) });
        if (am[2] === 'background') return send(res, 200, { activity: setBackground(id, b.on !== false) });
        if (am[2] === 'done') return send(res, 200, { activity: markDone(id, b.on !== false) });
        try { return send(res, 200, { activity: await markDoneThere(id) }); } catch (e) { return send(res, 502, { error: (e as Error).message }); }
      }
      if (req.method === 'GET' && url.pathname === '/api/notices') return send(res, 200, { notices: listNotices(Number(url.searchParams.get('limit') ?? 100)) });
      if (req.method === 'GET' && url.pathname === '/api/tasks') return send(res, 200, { tasks: listTasks(Number(url.searchParams.get('limit') ?? 50)), approvals: pendingApprovals().map(approvalView), runs: runStates(), last_event_id: lastEventId() });
      const te = url.pathname.match(/^\/api\/tasks\/([0-9a-f]+)\/events$/);   // one task's whole log, for opening an older task
      if (req.method === 'GET' && te) return send(res, 200, { events: taskEvents(te[1]) });
      if (req.method === 'POST' && url.pathname === '/api/tasks') {
        const b = await body(req);
        // "Your folder": a session in the developer's own checkout, like the Mac; otherwise a build in its own copy.
        learnFromMessage(String(b.prompt ?? ''));   // spoken, then corrected before it started
        if (b.where === 'folder' && b.queue !== true) return send(res, 201, { task: startInFolder(String(b.project ?? ''), String(b.prompt ?? ''), b.pick) });
        return send(res, 201, { task: startTask(String(b.project ?? ''), String(b.prompt ?? ''), b.queue === true, [], b.pick) });
      }
      // Done, on a note or a build: { how } once the phone has asked what to do with unmerged work; { on: false } undoes it.
      const dn = url.pathname.match(/^\/api\/(ideas|tasks)\/([0-9a-f]{8})\/done$/);
      if (dn && req.method === 'POST') {
        const b = await body(req); const w = dn[1] === 'ideas' ? { idea: dn[2] } : { task: dn[2] };
        return send(res, 200, b.on === false ? undone(w) : await done(w, b.how));
      }
      if (url.pathname === '/api/cleanup') {
        if (req.method === 'POST') await sweep();
        if (req.method === 'GET' || req.method === 'POST') return send(res, 200, await cleanupStatus());
      }
      if (url.pathname === '/api/leave-check') {
        if (req.method === 'GET') return send(res, 200, await leaveCheck());
        if (req.method === 'POST') return send(res, 200, await approveLeave(await body(req)));
      }
      const mv = url.pathname.match(/^\/api\/tasks\/([0-9a-f]+)\/move$/);   // started in the wrong project
      if (mv && req.method === 'POST') { const b = await body(req); return send(res, 200, await moveTask(mv[1], String(b.project ?? ''), b.where ? String(b.where) : undefined)); }
      // Up next (session.ts, ADR 0033): said or typed while a build works, done after it. The words are made before the
      // answer goes out, so a recording leaves the phone only once they're kept here.
      const nx = url.pathname.match(/^\/api\/tasks\/([0-9a-f]+)\/next(?:\/(voice)|\/([0-9a-f]{8})\/(remove|start))?$/);
      if (nx && req.method === 'POST') {
        if (nx[3]) return send(res, 200, { task: actOnNext(nx[1], nx[3], nx[4] as 'remove' | 'start') });
        if (!nx[2]) { const b = await body(req); learnFromMessage(String(b.text ?? '')); return send(res, 200, { task: addNext(nx[1], String(b.text ?? '')) }); }
        const audio = await raw(req, MAX_AUDIO), h = req.headers['x-devos-text'];
        const phone = typeof h === 'string' ? (await withFiles(Buffer.from(h, 'base64').toString('utf8'))).trim() : '';   // the phone's own words: used when you corrected them, or when the Mac can't make any
        const r = phone && req.headers['x-devos-text-edited'] === '1' ? { text: phone } : await speechToText(audio, String(url.searchParams.get('ext') ?? 'wav')).catch(e => ({ error: (e as Error).message }));
        if ('error' in r && !phone) return send(res, 422, { error: r.error });
        return send(res, 200, { task: addNext(nx[1], 'error' in r ? phone : r.text, true) });
      }
      const tm = url.pathname.match(/^\/api\/tasks\/([0-9a-f]+)\/(changes|comments|merge|discard|fit|resume|pause|stop|keep-waiting|start|autorun)$/);
      if (tm && req.method === 'GET' && tm[2] === 'changes') {
        const view = url.searchParams.get('since');   // 'comments' or 'auto': only what changed since your line comments
        return send(res, 200, changes(tm[1], view === 'comments' || view === 'auto' ? view : 'all'));
      }
      if (tm && req.method === 'POST' && tm[2] === 'comments') {   // line comments on the diff, one follow-up to the same build
        const { message, comments } = commentsMessage((await body(req)).comments);
        ensureCopy(tm[1]);   // a finished build's copy may have been cleaned up (cleanup.ts)
        const commit = commentPoint(tm[1]);
        for (const c of comments) learnFromMessage(c.text);
        const task = resume(tm[1], message);
        markCommented(tm[1], commit);
        return send(res, 200, { task });
      }
      if (tm && req.method === 'POST' && tm[2] === 'merge') return send(res, 200, { task: await merge(tm[1]) });
      if (tm && req.method === 'POST' && tm[2] === 'fit') return send(res, 200, { task: fitToBase(tm[1]) });
      if (tm && req.method === 'POST' && tm[2] === 'discard') return send(res, 200, { task: cancelWaiting(tm[1]) ?? await discard(tm[1]) });
      if (tm && req.method === 'POST' && tm[2] === 'resume') { const b = await body(req); learnFromMessage(String(b.message ?? '')); // choice: picked from the buttons under its question; another pick replaces it (takeback.ts).
        if (b.fresh === true && b.message) return send(res, 200, { task: startFresh(tm[1], String(b.message)) });   // a clash to fix: not in the old conversation
        return send(res, 200, { task: b.choice === true && b.message ? await pickForBuild(tm[1], String(b.message)) : resume(tm[1], b.message ? String(b.message) : 'continue') }); }
      if (tm && req.method === 'POST' && tm[2] === 'start') return send(res, 200, { task: startQueued(tm[1], [], null, true) });
      if (tm && req.method === 'POST' && tm[2] === 'autorun') { const b = await body(req); return send(res, 200, { task: setAutoRun(tm[1], !!b.on, b.when === 'reset' ? 'reset' : 'leftover') }); }
      if (tm && req.method === 'POST' && tm[2] === 'pause') return send(res, 200, { task: pause(tm[1]) });   // after the step it's on (ADR 0047)
      if (tm && req.method === 'POST' && tm[2] === 'stop') return send(res, 200, { ok: true, ...stop(tm[1]) });
      if (tm && req.method === 'POST' && tm[2] === 'keep-waiting') { keepWaiting(tm[1]); return send(res, 200, { ok: true }); }
      const ch = url.pathname.match(/^\/api\/approvals\/([0-9a-f]+)\/change$/);   // another answer, after it went on with one
      if (req.method === 'POST' && ch) return send(res, 200, { approval: await changeAnswer(ch[1], (await body(req)).answers ?? {}) });
      const m = url.pathname.match(/^\/api\/approvals\/([0-9a-f]+)$/);
      if (req.method === 'POST' && m) {
        const b = await body(req);
        if (b.decision !== 'allow' && b.decision !== 'deny') return send(res, 400, { error: 'decision must be allow or deny' });
        return send(res, 200, { approval: answer(m[1], b.decision, b.message ? String(b.message) : undefined, b.answers && typeof b.answers === 'object' ? b.answers : undefined) });
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) { return send(res, 400, { error: (e as Error).message, ...(e instanceof FolderBusy ? { code: e.code } : {}) }); }
  }

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, sock, head) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!['/ws', '/term/ws'].includes(url.pathname) || !ok(tokenOf(req, url))) { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    if (url.pathname === '/term/ws') {
      const n = (k: string) => Number(url.searchParams.get(k) ?? 0) || 0;
      wss.handleUpgrade(req, sock, head, ws => attachViewer(ws, String(url.searchParams.get('id') ?? ''), n('since'), n('cols'), n('rows')));
      return;
    }
    wss.handleUpgrade(req, sock, head, ws => {
      const since = Number(url.searchParams.get('since') ?? 0);
      // Subscribe first, then replay, so nothing falls between the two; the phone ignores ids it has already seen.
      const unsub = subscribe(e => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'event', event: e })));
      // since < 0: a phone that has nothing yet (a cold start) loads the current state over HTTP instead of replaying the
      // stored history, which it would draw step by step (2026-12-18: old data flashing for seconds on opening).
      if (since >= 0) for (const e of eventsSince(since)) ws.send(JSON.stringify({ type: 'event', event: e }));
      ws.send(JSON.stringify({ type: 'caught_up', last_event_id: lastEventId() }));
      let missed = 0; ws.on('pong', () => { missed = 0; });
      const hb = setInterval(() => {
        if (++missed > 3) { ws.terminate(); return; }   // spike 08: don't wait minutes for TCP to notice a dead phone
        ws.ping(); ws.send(JSON.stringify({ type: 'hb', at: Date.now() }));
      }, HEARTBEAT_MS);
      ws.on('close', () => { clearInterval(hb); unsub(); });
      ws.on('error', () => {});
    });
  });
  return server;
}

function send(res: ServerResponse, status: number, data: unknown) {
  data = receipt(res, status, data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(data));
}

/** A file the phone fetches in one go or in parts: after a drop it asks for the rest (Range), so a slow link gets there. */
function sendFile(req: IncomingMessage, res: ServerResponse, f: { path: string; size: number; sha256: string; build: string }) {
  const from = Number(String(req.headers.range ?? '').match(/^bytes=(\d+)-$/)?.[1] ?? 0);
  if (from >= f.size) { res.writeHead(416, { 'content-range': `bytes */${f.size}` }).end(); return; }
  res.writeHead(from ? 206 : 200, { 'content-type': 'application/vnd.android.package-archive', 'content-length': String(f.size - from), 'accept-ranges': 'bytes',
    ...(from ? { 'content-range': `bytes ${from}-${f.size - 1}/${f.size}` } : {}), 'x-sha256': f.sha256, 'x-build': f.build });
  const s = createReadStream(f.path, { start: from });
  s.on('error', () => res.destroy()); res.on('close', () => s.destroy()); s.pipe(res);
}

/** A binary upload (a voice memo), capped. */
async function raw(req: IncomingMessage, max: number): Promise<Buffer> {
  const parts: Buffer[] = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) throw new Error('upload too large'); parts.push(c as Buffer); }
  return Buffer.concat(parts);
}

async function body(req: IncomingMessage): Promise<any> {
  let s = ''; for await (const c of req) { s += c; if (s.length > 100_000) throw new Error('body too large'); }
  return s ? withFiles(JSON.parse(s)) : {};   // a file sent with it: its place on this Mac
}
