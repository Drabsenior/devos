// DevOS companion. Starts the phone server on the Tailscale address once the interface has it, retrying until then.
import { startRefs } from './refs.ts';
import { startIngest } from './ingest.ts';
import { startSessions } from './session.ts';
import { startManager } from './manager.ts';
import { PORT, bindHost, embeddedTailnet, token } from './config.ts';
import { startTailnet } from './tailnet.ts';
import { markInterrupted } from './db.ts';
import { makeServer } from './server.ts';
import { startLine, startWatchdog } from './agent.ts';
import { startMemguard, stopMemguard } from './memguard.ts';
import { startPowerMonitor, publish, setOnline } from './power.ts';
import { canReachApi } from './net.ts';
import { startPush } from './push.ts';
import { startAudioCleanup } from './voice.ts';
import { recoverUnfinished, saveLives } from './voicelive.ts';
import { startHeard } from './heard.ts';
import { startUsage } from './usage.ts';
import { startTerminals } from './terminal.ts';
import { startIdeas } from './ideas.ts';
import { reconcileMerged } from './review.ts';
import { startCleanup } from './cleanup.ts';
import { startAutorun } from './autorun.ts';
import { startBatches } from './batch.ts';
import { startPrompts } from './prompts.ts';
import { startThreads } from './threads.ts';
import { startDaySummary } from './daysummary.ts';
import { startPlans } from './plans.ts';
import { startDue } from './due.ts';
import { startDoneCheck } from './donecheck.ts';
import { startWaiting } from './waiting.ts';
import { startChecker } from './checker.ts';
import { startLive } from './live.ts';
import { startPreview, stopAllDev } from './preview.ts';
import { startLocalhost } from './localhost.ts';
import { startTune } from './tune.ts';
import { killRun, restoreRun } from './phonerun.ts';

markInterrupted();
console.log(`${new Date().toISOString()} DevOS companion starting (pid ${process.pid})`);
startPowerMonitor();
startWatchdog();
startMemguard();   // pauses test runs before the Mac runs out of memory (ADR 0041)
startLine();       // tasks waiting for room on the Mac
startPush();
startAudioCleanup();
void recoverUnfinished().catch(e => console.error('[voice] unfinished memos:', e));   // what a restart cut off
startHeard();   // how their project names sound, and mishearings they corrected
startUsage();
startTerminals();
startIdeas();   // its listener first, so a build found merged by hand also marks its note built
const merged = () => { try { const f = reconcileMerged(); if (f.length) console.log(`[review] merged outside DevOS: ${f.join(', ')}`); } catch (e) { console.error('[review] reconcile:', e); } };
setTimeout(merged, 20_000).unref(); setInterval(merged, 30 * 60_000).unref();
startCleanup();   // copies of builds that are done with, and other leftovers
startAutorun();
startBatches();   // several notes built as one batch (ADR 0023): goes on where a restart cut it off
startPrompts();
startThreads();   // replaces Unfinished work (sessions.ts) and its daily push
startDaySummary();   // at 9 pm: what was finished, started and else done that day (ADR 0043)
startPlans();     // finds plans in notes and suggests merging a project's parts of one plan
startDue();       // due and overdue across threads, notes and CRM activities; pushes the day before and the day of
startDoneCheck(); // before something is shown as due, looks for it in the main code; found there, it's marked done (ADR 0032)
startWaiting();   // finished work that still needs a step from you: builds to keep, DevOS's own apps to install (ADR 0029)
startRefs();      // what each note refers to: files, memory notes, threads (refs.ts)
startIngest();
startChecker();   // looks in the code whether open items are already done (ADR 0027)
startSessions();
startManager();   // says in a project's manager chat when a build it started ends
startLive();
startPreview(); startLocalhost();
startTune();      // the tuning pages, on the preview ports (ADR 0039)
restoreRun();
void canReachApi().then(ok => { setOnline(ok); publish(); });
const tok = token();
const server = makeServer(tok);

function listen() {
  const host = bindHost();
  if (!host) { console.log('waiting for Tailscale (no 100.x address yet); retrying in 5 s'); setTimeout(listen, 5000); return; }
  const builtIn = embeddedTailnet();
  server.once('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRNOTAVAIL') { console.log(`${host} not ready yet; retrying in 5 s`); setTimeout(listen, 5000); return; }
    throw e;
  });
  server.listen(PORT, host, () => {
    console.log(`DevOS companion listening on http://${host}:${PORT}${builtIn ? ' (the phone reaches it through built-in Tailscale)' : ''}`);
    if (builtIn) startTailnet(publish);
    // Only show the token on a terminal: under launchd stdout is a log file (`npm run -s pair` prints it).
    if (process.stdout.isTTY && !builtIn) console.log(`Pair the phone with:  devos://pair?host=${host}&port=${PORT}&token=${tok}`);
    else console.log('Pairing link: run `npm run -s pair` in companion/');
  });
}
listen();
const stop = () => { console.log('stopping'); stopMemguard(); try { saveLives(); } catch (e) { console.error('[voice] saving a memo:', e); } stopAllDev(); killRun(); server.close(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
