import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'autorun_screen.dart';
import 'batch_screen.dart' show BatchCard, BatchScreen, batchLine, inRunningBatch;
import 'compose.dart';
import 'reminders_screen.dart';
import 'ideas_screen.dart'
    show NotesScreen, NoteTile, addedLabel, ProjectsListScreen, noteRank, projectLabel, swipeNote, priorityIcons, onList;
import 'note_screen.dart' show showNote;
import 'phone_notes.dart';
import 'phone_run_screen.dart';
import 'preview_screen.dart';
import 'prompts_screen.dart';
import 'run_status.dart';
import 'screens.dart';
import 'store.dart';
import 'needs_card.dart';
import 'next_step.dart' show NextStepCard, nextStepOf;
import 'choices.dart' show askerTitle;
import 'notices.dart' show openAsker;
import 'terminal_screen.dart';
import 'usage_screen.dart';
import 'waiting.dart' show WaitingBanner, WaitingScreen, waitingCount;
import 'threads_screen.dart';
import 'live_screen.dart';
import 'activities_screen.dart';
import 'due_screen.dart' show DueCard, DueScreen;
import 'jobs_screen.dart';
import 'talking.dart';

/// The phone's two tabs (asked 2026-12-28: "a separate place where what's recently been going on shows up"): Home, and
/// Now (jobs_screen.dart). Back on Now goes to Home.
class PhoneShell extends StatefulWidget {
  const PhoneShell({super.key, required this.store});
  final Store store;

  @override
  State<PhoneShell> createState() => _PhoneShellState();
}

class _PhoneShellState extends State<PhoneShell> {
  int _at = 0;

  @override
  Widget build(BuildContext context) {
    final tabs = ListenableBuilder(
      listenable: widget.store,
      builder: (context, _) {
        final needs = needsYouCount(widget.store);
        return NavigationBar(
          selectedIndex: _at,
          onDestinationSelected: (i) => setState(() => _at = i),
          destinations: [
            const NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home), label: 'Home'),
            NavigationDestination(
              icon: Badge(isLabelVisible: needs > 0, label: Text('$needs'), child: const Icon(Icons.bolt_outlined)),
              selectedIcon: Badge(isLabelVisible: needs > 0, label: Text('$needs'), child: const Icon(Icons.bolt)),
              label: 'Now',
            ),
          ],
        );
      },
    );
    final talk = widget.store.talk;
    // A voice memo that goes on while you browse sits just above the tabs.
    final bar = Column(mainAxisSize: MainAxisSize.min, children: [
      TalkingCard(talk: talk, docked: true, open: () => openTalk(context, widget.store)),
      tabs,
    ]);
    return ListenableBuilder(
      listenable: talk,
      // While a voice memo records, Back on Home only leaves the app: closing it would end the memo.
      builder: (context, tabs) => PopScope(
        canPop: _at == 0 && !talk.recording,
        onPopInvokedWithResult: (popped, _) {
          if (popped) return;
          if (_at != 0) return setState(() => _at = 0);
          const MethodChannel('devos/run').invokeMethod<void>('toBack').ignore();
        },
        child: tabs!,
      ),
      // Both kept, so each stays where you scrolled it.
      child: IndexedStack(index: _at, children: [
        HeroMode(enabled: _at == 0, child: HomeScreen(store: widget.store, bottomBar: bar)),
        HeroMode(enabled: _at == 1, child: JobsScreen(store: widget.store, bottomBar: bar)),
      ]),
    );
  }
}

/// The dashboard: status tiles (connection, Mac, session, week, tasks, automatic runs), then only what's due.
/// The "+" adds a note or a task; everything else is in the menu. Home until 2026-12-29; since then the app opens on the
/// manager (manager_screen.dart), and this is "Overview" in its menu.
class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key, required this.store, this.bottomBar});
  final Store store;
  /// The phone's tabs, when this is one of them.
  final Widget? bottomBar;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: store,
    builder: (context, _) {
      final theme = Theme.of(context);
      // Notes you put on your Today list, in your order.
      final todayNotes = store.ideas.values.where((i) => i['priority'] == 'today' && onList(i)).toList()
        ..sort((a, b) => ((a['priority_rank'] as num?) ?? 1e9).compareTo((b['priority_rank'] as num?) ?? 1e9));
      void go(Widget w) =>
          Navigator.push(context, MaterialPageRoute(builder: (_) => w));
      final tasks = store.sortedTasks;
      int count(bool Function(String) f) =>
          tasks.where((t) => f(t['status'] as String)).length;
      final running = count((s) => s == 'running' || s == 'paused_offline' || s == 'waiting_approval' || s == 'waiting_you');
      final review = count(
        (s) => const {'done', 'failed'}.contains(s),
      );
      final stopped = count((s) => s == 'interrupted');
      final queued = count((s) => s == 'queued');
      final approvals = store.pending();
      final stuck = tasks.where((t) => t['status'] == 'needs_you').toList();
      final asked = store.openNeeds;   // what Claude asked you for while it works
      final dueNotes =
          store.ideas.values.where((i) => i['due'] == true).toList()
            ..sort((a, b) => noteRank(a).compareTo(noteRank(b)));
      final decide = store.inboxItems
          .where((i) => ['new', 'note'].contains(i['status']))
          .length;
      final dueCount =
          approvals.length +
          asked.length +
          stuck.length +
          dueNotes.length +
          (store.remindersDue > 0 ? 1 : 0) +
          waitingCount(store) +
          (decide > 0 ? 1 : 0) +
          keptOnPhone(store).where((k) => k.$1 > 0).length;

      final ws = (store.usage?['windows'] as List?)?.cast<Json>() ?? const [];
      Json? w(String n) => ws.where((x) => x['window'] == n).firstOrNull;
      final m = store.mac;
      final a = store.autorun;
      final waiting = ((a?['waiting'] as List?) ?? const []).length;

      final (connColor, connWord) = store.live
          ? (Colors.green, 'Live')
          : (store.lostSince != null
                ? (Colors.red, 'Offline')
                : (Colors.amber, 'Connecting'));
      final tiles = [
        _Tile(
          icon: store.live ? (m?['power'] == 'ac' ? Icons.power : Icons.battery_std) : Icons.circle,
          iconColor: store.live ? null : connColor,
          label: 'Mac',
          value: !store.live
              ? connWord
              : m == null
              ? '–'
              : (m['power'] == 'ac'
                    ? 'On power'
                    : 'Battery ${m['battery'] ?? ''}%'),
          sub: !store.live
              ? (store.lostSince != null ? 'Since ${_hm(store.lostSince!)}' : 'Reaching your Mac…')
              : m == null
              ? 'No word yet'
              : m['online'] == false
              ? 'No internet'
              : m['away'] == true
              ? 'Away mode on'
              : m['keeping_awake'] == true
              ? 'Keeping awake'
              : 'Idle',
          warn:
              m != null &&
              (m['online'] == false ||
                  ((m['missing_tools'] as List?)?.isNotEmpty ?? false)),
          onTap: () => store.live
              ? showModalBottomSheet(
                  context: context,
                  showDragHandle: true,
                  isScrollControlled: true,
                  builder: (_) => MacSheet(store: store),
                )
              : showConnection(context, store),
        ),
        _usageTile(
          context,
          'Session',
          w('five_hour'),
          () => go(UsageScreen(store: store)),
        ),
        _usageTile(
          context,
          'Week',
          w('seven_day'),
          () => go(UsageScreen(store: store)),
        ),
        _Tile(
          icon: Icons.task_alt,
          label: 'Tasks',
          value: running > 0
              ? '$running running'
              : (review > 0 ? '$review to review' : (stopped > 0 ? '$stopped stopped' : 'None')),
          sub:
              [
                    if (approvals.isNotEmpty) '${approvals.length} need you',
                    if (running > 0 && review > 0) '$review to review',
                    if (queued > 0) '$queued queued',
                    if (stopped > 0 && running + review > 0) '$stopped stopped',
                    if (waiting > 0) '$waiting automatic',
                  ]
                  .join(' · ')
                  .ifEmpty(
                    running + review + stopped > 0 ? 'By project' : 'Nothing open',
                  ),
          warn: approvals.isNotEmpty,
          onTap: () => go(TasksScreen(store: store)),
        ),
      ];

      // The parts of Home: on the phone one list under the tiles; on the desktop, columns side by side.
      final needs = FoldedSection(
              total: dueNotes.length,
              builder: (open) => [
                const SizedBox(height: 24),
                Semantics(container: true, child: Row(
                  children: [
                    // What needs you now (approvals, stuck tasks, reminders that went off). Dates are in the Due card below.
                    Text('Needs you', style: theme.textTheme.titleLarge),
                    const SizedBox(width: 8),
                    if (dueCount > 0)
                      Badge(label: ExcludeSemantics(child: Text('$dueCount'))),
                  ],
                )),
                const SizedBox(height: 8),
                // Finished work that still needs a step from you, and a new DevOS to install (asked 2026-12-28).
                WaitingBanner(store: store, rounded: true, open: () => go(WaitingScreen(store: store))),
                if (waitingCount(store) > 0) const SizedBox(height: 8),
                if (dueCount == 0)
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(20),
                      child: Row(
                        children: [
                          Icon(
                            Icons.check_circle_outline,
                            color: theme.colorScheme.primary,
                          ),
                          const SizedBox(width: 12),
                          const Expanded(child: Text('Nothing needs you right now.')),
                        ],
                      ),
                    ),
                  ),
                for (final (n, title, sub) in keptOnPhone(store))
                  if (n > 0)
                    _DueCard(
                      icon: Icons.phone_android,
                      title: title,
                      sub: sub,
                      onTap: () => go(PhoneNotesScreen(store: store)),
                    ),
                // What Claude asked you for while it works: do it now, answer here (never folded away).
                for (final n in asked)
                  NeedCard(
                    key: ValueKey('home-need-${n['id']}'),
                    store: store,
                    need: n,
                    header: InkWell(
                      onTap: () => go(TaskScreen(store: store, taskId: n['task_id'] as String)),
                      child: Row(children: [
                        Icon(n['kind'] == 'env' ? Icons.key : n['kind'] == 'info' ? Icons.help_outline : Icons.handyman, size: 18),
                        const SizedBox(width: 8),
                        Expanded(child: Text('Claude needs you · ${n['project'] ?? store.tasks[n['task_id']]?['project'] ?? 'a task'}', style: theme.textTheme.labelLarge)),
                        const Icon(Icons.chevron_right, size: 18),
                      ]),
                    ),
                  ),
                // A task waiting for your permission needs you now: answer it right here (or open the task).
                for (final ap in approvals)
                  ApprovalCard(
                    key: ValueKey('home-approval-${ap['id']}'),
                    store: store,
                    approval: ap,
                    header: InkWell(
                      onTap: () => openAsker(Navigator.of(context), store, ap),
                      child: Row(children: [
                        const Icon(Icons.front_hand, size: 18),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            askerTitle(store, ap),
                            style: theme.textTheme.titleSmall,
                          ),
                        ),
                        const Text('Open'),
                        const Icon(Icons.chevron_right, size: 18),
                      ]),
                    ),
                  ),
                for (final t in stuck)
                  _DueCard(
                    icon: Icons.report,
                    title: t['prompt'] as String,
                    sub: '${t['project']} · ${statusLabel(t)}',
                    onTap: () =>
                        go(TaskScreen(store: store, taskId: t['id'] as String)),
                  ),
                if (decide > 0)
                  _DueCard(
                    icon: Icons.help_outline,
                    title:
                        '$decide note${decide == 1 ? '' : 's'} waiting for your decision',
                    sub: 'Notes',
                    onTap: () => go(NotesScreen(store: store)),
                  ),
                if (store.remindersDue > 0)
                  _DueCard(
                    icon: Icons.notifications_active_outlined,
                    title: '${store.remindersDue} reminder${store.remindersDue == 1 ? '' : 's'} to look at',
                    sub: 'Reminders',
                    onTap: () => go(RemindersScreen(store: store)),
                  ),
                // Reminders that went off: the first few, the rest behind Show more. What waits for an answer is never folded.
                for (final i in open ? dueNotes : dueNotes.take(FoldedSection.first))
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    // One whose build has ended says what it needs you for, with the buttons for it (asked 2026-12-28).
                    child: swipeNote(context, store, i, radius: 20, nextStepOf(i) != null ? NextStepCard(store: store, idea: i, onHome: true) : Card(
                      margin: EdgeInsets.zero,
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        child: NoteTile(store: store, idea: i, showProject: true, swipe: false),
                      ),
                    )),
                  ),
              ],
            );
      final today = <Widget>[
            // Today: your own list for today (notes you marked), this morning's brief and its picks, then every thread.
            if (store.threads.isNotEmpty || store.brief != null || todayNotes.isNotEmpty || (store.due?['items'] as List? ?? const []).isNotEmpty) ...[
              const SizedBox(height: 24),
              Row(children: [
                Text('Today', style: theme.textTheme.titleLarge),
                const Spacer(),
                TextButton(
                  onPressed: () => go(ThreadsScreen(store: store)),
                  // Open and moving (not the ones untouched for two weeks: those wait for a keep-or-drop on the Threads page).
                  child: Text('All threads · ${store.threads.where((t) => t['status'] == 'open' && t['stale'] != true).length} open'),
                ),
              ]),
              const SizedBox(height: 4),
              DueCard(store: store),
              if (todayNotes.isNotEmpty)
                Card(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 10, 8, 6),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      Row(children: [
                        Icon(priorityIcons['today'], size: 18, color: theme.colorScheme.primary),
                        const SizedBox(width: 8),
                        Expanded(child: Text('Your list for today', style: theme.textTheme.titleSmall)),
                        TextButton(onPressed: () => go(NotesScreen(store: store)), child: const Text('Priorities')),
                      ]),
                      for (final (n, i) in todayNotes.take(5).indexed)
                        NoteTile(store: store, idea: i, showProject: true, number: n + 1, swipe: false, trailing: const SizedBox.shrink()),
                      if (todayNotes.length > 5)
                        Padding(padding: const EdgeInsets.only(bottom: 6), child: Text('and ${todayNotes.length - 5} more', style: theme.textTheme.bodySmall)),
                    ]),
                  ),
                ),
              BriefCard(store: store),
            ],
      ];
      return Scaffold(
        appBar: AppBar(
          title: const Text('Overview'),
          actions: [
            // On the desktop: Claude usage up here (no tiles), and the companion's state only when it isn't answering.
            if (onMac) ...[
              _usageChip(context, 'Session', w('five_hour'), () => go(UsageScreen(store: store))),
              const SizedBox(width: 8),
              _usageChip(context, 'Week', w('seven_day'), () => go(UsageScreen(store: store))),
              const SizedBox(width: 12),
            ],
            ConnectionChip(store: store),
          ],
        ),
        drawer: onMac ? null : AppMenu(store: store),
        bottomNavigationBar: bottomBar,
        floatingActionButton: onMac ? null : AddFab(store: store),
        // Until the first sync after opening, one steady "Syncing" (not empty tiles that fill in one by one).
        body: !store.synced
            ? Center(
                child: Padding(
                  padding: const EdgeInsets.all(32),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    const SizedBox(width: 28, height: 28, child: CircularProgressIndicator(strokeWidth: 3)),
                    const SizedBox(height: 16),
                    Text(store.live ? 'Syncing with your Mac…' : 'Waiting for your Mac…', style: Theme.of(context).textTheme.titleMedium),
                    if (!store.live && !onMac) ...[
                      const SizedBox(height: 6),
                      Text('You can still type or record a note with +. It is saved on this phone and goes to your Mac when it answers.',
                          textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodySmall),
                      const SizedBox(height: 8),
                      TextButton(
                        onPressed: () => go(PhoneNotesScreen(store: store)),
                        child: Text(store.waiting().isNotEmpty ? 'Notes on this phone (${store.waiting().length})' : 'Notes on this phone'),
                      ),
                    ],
                  ]),
                ),
              )
            : onMac
            ? _columns([BatchCard(store: store), needs], [..._active(context, store), ..._recent(context, store)], today)
            : ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 120),
          children: [
            // Four tiles at full size (asked 2026-12-16): the Mac (with the connection), this session's and this week's
            // usage, and tasks. The connection's details and automatic runs are a tap away (the chip, the menu).
            GridView.count(
              crossAxisCount: 2,
              padding: EdgeInsets.zero,   // not the system bars' padding: it left a gap under the tiles
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              mainAxisSpacing: 12,
              crossAxisSpacing: 12,
              childAspectRatio: 1.45,
              children: tiles,
            ),
            BatchCard(store: store),
            needs,
            ..._active(context, store),
            ..._recent(context, store),
            ...today,
          ],
        ),
      );
    },
  );

  /// The builds stopped in the last day, the latest two.
  static List<Json> _justStopped(Store store) => stoppedBuilds(store).where((t) {
        final at = DateTime.tryParse('${t['updated_at'] ?? t['created_at']}');
        return at != null && DateTime.now().difference(at) < const Duration(days: 1);
      }).take(2).toList();

  /// Work in progress, to open and carry on from the phone: Claude Code sessions open on the Mac now, running tasks,
  /// conversations from the last day, and projects you used Claude Code in on the Mac in the last 12 hours.
  List<Widget> _active(BuildContext context, Store store) {
    final theme = Theme.of(context);
    void go(Widget w) => Navigator.push(context, MaterialPageRoute(builder: (_) => w));
    final now = DateTime.now();
    bool within(Object? iso, Duration d) {
      final t = iso is String ? DateTime.tryParse(iso)?.toLocal() : null;
      return t != null && now.difference(t) < d;
    }

    // Only the most recent few of each kind (asked 2026-12-16): the rest are on their own pages.
    // Waiting for you first, then working, then queued.
    const order = ['waiting_approval', 'waiting_you', 'running', 'paused_offline', 'queued'];   // waiting_you: done its part, waits for what it asked you
    // A running batch's builds are in its own card.
    final allRunning = store.sortedTasks.where((t) => order.contains(t['status']) && !inRunningBatch(store, t['id'] as String)).toList()
      ..sort((a, b) => order.indexOf(a['status'] as String).compareTo(order.indexOf(b['status'] as String)));
    final running = allRunning.take(3).toList();
    // Builds stopped in the last day stay in sight (asked 2026-12-25); older ones are in Jobs, Stopped.
    final stopped = _justStopped(store);
    final allTalks = store.ideas.values.where((i) => i['chat_id'] != null && within(i['touched_at'], const Duration(days: 1))).toList()
      ..sort((a, b) => '${b['touched_at']}'.compareTo('${a['touched_at']}'));
    final talks = allTalks.take(2).toList();
    // Claude Code sessions open on the Mac right now; a project already shown by one isn't repeated as "used recently".
    // Idle ones (an editor tab left open, quiet for half an hour) aren't shown here: they're under Unfinished work.
    final live = store.liveSessions.where(liveActive).take(3).toList();
    final liveFolders = store.liveSessions.map((l) => '${l['folder']}'.split('/').last).toSet();
    final mac = (store.promptProjects ?? const <Json>[])
        .where((p) => within(p['last_at'], const Duration(hours: 12)) && !liveFolders.contains(p['name'])).take(2).toList();
    final shown = running.length, total = allRunning.length;
    // Notes DevOS reads as a task or a fix, in a project with code: one tap from starting (nothing starts by itself).
    final ready = store.ideas.values
        .where((i) => const {'task', 'fix'}.contains(i['kind']) && i['status'] == 'idea' && i['has_code'] == true)
        .toList()
      ..sort((a, b) => noteRank(a).compareTo(noteRank(b)));
    // Investigations (asked 2026-12-24: "I don't know where it went"): the one working, how many are in line, and those
    // finished that wait for your word.
    final investigating = store.activities.values.where((a) => a['investigate'] == 'running').toList();
    final inLine = investigationQueue(store);
    final word = store.activities.values.where(waitsForWord).length;
    if (running.isEmpty && stopped.isEmpty && live.isEmpty && talks.isEmpty && mac.isEmpty && ready.isEmpty && investigating.isEmpty && inLine.isEmpty && word == 0) return const [];
    Widget row(IconData icon, String title, String sub, VoidCallback onTap, {Widget? trailing}) => Card(
          margin: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            leading: Icon(icon, color: theme.colorScheme.primary),
            title: Text(title, maxLines: 2, overflow: TextOverflow.ellipsis),
            subtitle: Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis),
            trailing: trailing ?? const Icon(Icons.chevron_right),
            onTap: onTap,
          ),
        );
    return [
      ActiveSection(
        // DevOS's own tasks first (waiting for you, then working), then Claude Code sessions open on the Mac.
        rows: [
          for (final t in running)
            row(Icons.play_circle_outline, t['prompt'] as String, '${t['project']} · ${statusLabel(t)}',
                () => go(TaskScreen(store: store, taskId: t['id'] as String)), trailing: taskStatusIcon(t['status'] as String)),
          for (final t in stopped)
            row(Icons.play_circle_outline, t['prompt'] as String, '${projectLabel(t['project'])} · ${statusLabel(t)} ${ago(t['updated_at'] as String?)} · open to continue',
                () => go(TaskScreen(store: store, taskId: t['id'] as String)), trailing: taskStatusIcon('interrupted')),
          for (final a in investigating)
            row(Icons.manage_search, 'Investigating: ${a['title']}',
                '${projectLabel(a['project'])}${inLine.isNotEmpty ? ' · ${inLine.length} more in line' : ''} · answers in its conversation',
                () => go(ActivityScreen(store: store, id: a['id'] as String)),
                trailing: const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))),
          if (investigating.isEmpty && inLine.isNotEmpty)
            row(Icons.hourglass_top, '${inLine.length} investigation${inLine.length == 1 ? '' : 's'} in line',
                '${inLine.first['title']} is next${'${inLine.first['investigate_note'] ?? ''}'.startsWith('waiting for room') ? ' · ${'${inLine.first['investigate_note']}'.replaceFirst('waiting for room: ', 'waiting while ')}' : ''}',
                () => go(JobsScreen(store: store))),
          if (word > 0)
            row(Icons.mark_chat_unread_outlined, '$word investigated, waiting for your word', 'Activities · read what Claude found, then build, answer or leave it',
                () => go(ActivitiesScreen(store: store, show: 'word'))),
          for (final l in live) LiveRow(store: store, session: l),
          for (final i in talks)
            row(Icons.forum_outlined, i['title'] as String, '${projectLabel(i['project'])} · conversation · ${ago(i['touched_at'] as String?)}',
                () => showNote(context, store, i['id'] as String)),
          for (final p in mac)
            row(Icons.terminal, '${p['last_text']}', 'Claude Code on the Mac · ${p['name']} · ${ago(p['last_at'] as String?)}',
                () => go(ProjectPromptsScreen(store: store, project: p['name'] as String))),
        ],
        ready: [
          for (final i in ready.take(2))
            row(i['kind'] == 'fix' ? Icons.build_outlined : Icons.task_alt, i['title'] as String,
                [addedLabel(i['created_at'] as String?), projectLabel(i['project']), '${i['kind']}', 'open to start it'].where((x) => x.isNotEmpty).join(' · '), () => showNote(context, store, i['id'] as String)),
        ],
        readyTotal: ready.length,
        onAllTasks: shown < total ? () => go(JobsScreen(store: store)) : null,
        onAllReady: () => go(NotesScreen(store: store)),
      ),
    ];
  }

  /// Recent (asked 2026-12-23: "after I build something, when I go back to say the issue is not resolved or do more fix,
  /// I couldn't find it"): what you last worked on, whatever state it's in (finished and merged builds, Claude Code
  /// sessions that answered, conversations), newest first, each opening where you carry on. What Active shows isn't repeated.
  List<Widget> _recent(BuildContext context, Store store) {
    final theme = Theme.of(context);
    void go(Widget w) => Navigator.push(context, MaterialPageRoute(builder: (_) => w));
    const inActive = {'waiting_approval', 'waiting_you', 'running', 'paused_offline', 'queued', 'discarded'};
    final now = DateTime.now();
    bool today(Object? iso) {
      final t = iso is String ? DateTime.tryParse(iso)?.toLocal() : null;
      return t != null && now.difference(t) < const Duration(days: 1);
    }

    final stoppedInActive = _justStopped(store).map((t) => t['id']).toSet();
    // Active shows the two conversations touched most recently in the last day.
    final talksInActive = (store.ideas.values.where((i) => i['chat_id'] != null && today(i['touched_at'])).toList()
          ..sort((a, b) => '${b['touched_at']}'.compareTo('${a['touched_at']}')))
        .take(2)
        .map((i) => i['id'])
        .toSet();
    Widget row(IconData icon, String title, String sub, VoidCallback onTap, {Widget? trailing}) => Card(
          margin: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            leading: Icon(icon, color: theme.colorScheme.primary),
            title: Text(title, maxLines: 2, overflow: TextOverflow.ellipsis),
            subtitle: Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis),
            trailing: trailing ?? const Icon(Icons.chevron_right),
            onTap: onTap,
          ),
        );
    final items = <(String, Widget)>[
      for (final t in store.tasks.values.where((t) => !inActive.contains(t['status']) && !stoppedInActive.contains(t['id'])))
        (
          '${t['updated_at'] ?? t['created_at']}',
          row(Icons.play_circle_outline, '${t['prompt']}',
              '${projectLabel(t['project'])} · ${statusLabel(t)} · ${ago(t['updated_at'] as String?)}${t['status'] == 'merged' ? ' · open to follow up' : ''}',
              () => go(TaskScreen(store: store, taskId: t['id'] as String)), trailing: taskStatusIcon(t['status'] as String))
        ),
      for (final l in store.liveSessions.where((l) => !liveActive(l))) ('${l['last_at']}', LiveRow(store: store, session: l)),
      // Activities you talked about or had investigated, opening their conversation.
      for (final a in store.activities.values.where((a) => a['chat_id'] != null && a['investigate'] != 'running' && a['investigate'] != 'queued'))
        (
          '${a['investigated_at'] ?? a['updated_at']}',
          row(const ['done', 'failed'].contains(a['investigate']) ? Icons.manage_search : Icons.inbox_outlined, '${a['title']}',
              '${projectLabel(a['project'])} · ${activityState(a)} · ${ago((a['investigated_at'] ?? a['updated_at']) as String?)}',
              () => go(ActivityScreen(store: store, id: a['id'] as String)))
        ),
      for (final i in store.ideas.values.where((i) => i['chat_id'] != null && !talksInActive.contains(i['id'])))
        (
          '${i['touched_at']}',
          row(Icons.forum_outlined, '${i['title']}', '${projectLabel(i['project'])} · conversation · ${ago(i['touched_at'] as String?)}',
              () => showNote(context, store, i['id'] as String))
        ),
    ]..sort((a, b) => b.$1.compareTo(a.$1));
    final rows = items.take(20).map((e) => e.$2).toList();
    if (rows.isEmpty) return const [];
    return [
      FoldedSection(
        total: rows.length,
        builder: (open) => [
          const SizedBox(height: 24),
          Semantics(container: true, child: Row(children: [
            Text('Recent', style: theme.textTheme.titleLarge),
            const Spacer(),
            TextButton(onPressed: () => go(JobsScreen(store: store)), child: const Text('See all')),
          ])),
          const SizedBox(height: 8),
          ...(open ? rows : rows.take(FoldedSection.first)),
        ],
      ),
    ];
  }

  /// The desktop's Overview: what needs you, what's working, and today, side by side when the window is wide.
  Widget _columns(List<Widget> a, List<Widget> b, List<Widget> c) => LayoutBuilder(builder: (context, box) {
        Widget col(List<Widget> kids) => ListView(padding: const EdgeInsets.fromLTRB(20, 0, 20, 40), children: kids);
        if (box.maxWidth >= 1100) {
          return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(child: col(a)),
            Expanded(child: col(b)),
            Expanded(child: col(c)),
          ]);
        }
        if (box.maxWidth >= 720) {
          return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Expanded(child: col([...a, ...b])), Expanded(child: col(c))]);
        }
        return col([...a, ...b, ...c]);
      });

  Widget _usageChip(BuildContext context, String label, Json? w, VoidCallback onTap) {
    final pct = w?['utilization'] as num?;
    final at = DateTime.tryParse(w?['resets_at'] as String? ?? '')?.toLocal();
    final when = at == null
        ? ''
        : at.difference(DateTime.now()).inHours >= 20
        ? ' · resets ${const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][at.weekday - 1]} ${_hm(at)}'
        : ' · resets ${_hm(at)}';
    return ActionChip(
      avatar: Icon(Icons.speed, size: 18, color: usageColor(pct, context)),
      label: Text('$label ${pct == null ? '–' : '${pct.round()}%'}$when'),
      onPressed: onTap,
    );
  }

  Widget _usageTile(
    BuildContext context,
    String label,
    Json? w,
    VoidCallback onTap,
  ) {
    final pct = w?['utilization'] as num?;
    final at = DateTime.tryParse(w?['resets_at'] as String? ?? '')?.toLocal();
    final when = at == null
        ? 'reset time unknown'
        : at.difference(DateTime.now()).inHours >= 20
        ? 'resets ${const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][at.weekday - 1]} ${_hm(at)}'
        : 'resets ${_hm(at)}';
    return _Tile(
      icon: Icons.speed,
      iconColor: usageColor(pct, context),
      label: label,
      value: pct == null ? '–' : '${pct.round()}%',
      sub: when,
      progress: pct == null ? null : (pct / 100).clamp(0, 1).toDouble(),
      progressColor: usageColor(pct, context),
      onTap: onTap,
    );
  }
}

extension on String {
  String ifEmpty(String other) => isEmpty ? other : this;
}

String _hm(DateTime t) =>
    '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

class _Tile extends StatelessWidget {
  const _Tile({
    required this.icon,
    required this.label,
    required this.value,
    required this.sub,
    required this.onTap,
    this.iconColor,
    this.progress,
    this.progressColor,
    this.warn = false,
  });
  final IconData icon;
  final String label, value, sub;
  final VoidCallback onTap;
  final Color? iconColor, progressColor;
  final double? progress;
  final bool warn;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      margin: EdgeInsets.zero,
      color: warn
          ? theme.colorScheme.tertiaryContainer
          : theme.colorScheme.surfaceContainerHigh,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(
                    icon,
                    size: icon == Icons.circle ? 12 : 18,
                    color: iconColor ?? theme.colorScheme.primary,
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      label,
                      style: theme.textTheme.labelLarge,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
              ),
              const Spacer(),
              FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Text(
                  value,
                  style: theme.textTheme.titleLarge?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                  maxLines: 1,
                ),
              ),
              if (progress != null) ...[
                const SizedBox(height: 6),
                ExcludeSemantics(
                  // the tile already says the percent
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(4),
                    child: LinearProgressIndicator(
                      value: progress,
                      minHeight: 6,
                      color: progressColor,
                      backgroundColor:
                          theme.colorScheme.surfaceContainerHighest,
                    ),
                  ),
                ),
              ],
              const SizedBox(height: 4),
              Text(
                sub,
                style: theme.textTheme.bodySmall,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DueCard extends StatelessWidget {
  const _DueCard({
    required this.icon,
    required this.title,
    required this.sub,
    required this.onTap,
  });
  final IconData icon;
  final String title, sub;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Card(
    margin: const EdgeInsets.only(bottom: 8),
    color: Theme.of(context).colorScheme.tertiaryContainer,
    child: ListTile(
      leading: Icon(icon),
      title: Text(title, maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis),
      trailing: const Icon(Icons.chevron_right),
      onTap: onTap,
    ),
  );
}

/// A long list on Home (asked 2026-12-22): only its first few items, so it doesn't push the rest of the page down.
/// "Show more" opens all of it, "Show less" folds it again. Folded each time the app opens.
class FoldedSection extends StatefulWidget {
  const FoldedSection({super.key, required this.total, required this.builder});
  /// How many items the whole list has; the button shows when that's more than [first].
  final int total;
  /// The section's widgets, header included: everything when open, else the first [first] items.
  final List<Widget> Function(bool open) builder;

  static const first = 3;

  @override
  State<FoldedSection> createState() => _FoldedSectionState();
}

class _FoldedSectionState extends State<FoldedSection> with AutomaticKeepAliveClientMixin {
  bool _open = false;

  @override
  bool get wantKeepAlive => _open;   // scrolling away from an open list doesn't fold it

  void _toggle() {
    setState(() => _open = !_open);
    updateKeepAlive();
    // Folding a long list: back to its top, not somewhere further down the page.
    if (!_open) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) {
          Scrollable.ensureVisible(context,
              duration: const Duration(milliseconds: 200), alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtStart);
        }
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final hidden = widget.total - FoldedSection.first;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      ...widget.builder(_open),
      if (hidden > 0)
        Center(
          child: TextButton.icon(
            onPressed: _toggle,
            icon: Icon(_open ? Icons.expand_less : Icons.expand_more),
            label: Text(_open ? 'Show less' : 'Show more ($hidden)'),
          ),
        ),
    ]);
  }
}

/// Active on Home: work in progress, then "Ready to start" in what's left of the first few.
class ActiveSection extends StatelessWidget {
  const ActiveSection({super.key, required this.rows, required this.ready, required this.readyTotal, this.onAllTasks, required this.onAllReady});
  final List<Widget> rows, ready;
  final int readyTotal;
  final VoidCallback? onAllTasks;
  final VoidCallback onAllReady;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return FoldedSection(
      total: rows.length + ready.length,
      builder: (open) {
        final a = open ? rows : rows.take(FoldedSection.first).toList();
        final r = open ? ready : ready.take(FoldedSection.first - a.length).toList();
        return [
          const SizedBox(height: 24),
          Semantics(container: true, child: Row(children: [
            Text('Active', style: theme.textTheme.titleLarge),
            const Spacer(),
            if (onAllTasks != null) TextButton(onPressed: onAllTasks, child: const Text('All tasks')),
          ])),
          const SizedBox(height: 8),
          ...a,
          if (r.isNotEmpty) ...[
            if (a.isNotEmpty) const SizedBox(height: 16),
            Row(children: [
              Text('Ready to start', style: theme.textTheme.titleMedium),
              const Spacer(),
              if (readyTotal > ready.length) TextButton(onPressed: onAllReady, child: Text('See all $readyTotal')),
            ]),
            const SizedBox(height: 8),
            ...r,
          ],
        ];
      },
    );
  }
}

/// The menu (☰): every place in the app, with a short line about each.
class AppMenu extends StatelessWidget {
  const AppMenu({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    void go(Widget w) {
      Navigator.pop(context);
      Navigator.push(context, MaterialPageRoute(builder: (_) => w));
    }

    Widget item(
      IconData icon,
      String title,
      String sub,
      VoidCallback onTap, {
      int badge = 0,
    }) => Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      child: ListTile(
        leading: Badge(
          isLabelVisible: badge > 0,
          label: ExcludeSemantics(child: Text('$badge')),
          child: Icon(icon),
        ),
        title: Text(title),
        subtitle: Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis),
        onTap: onTap,
      ),
    );
    return NavigationDrawer(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(28, 16, 16, 8),
          child: Text('DevOS', style: Theme.of(context).textTheme.titleLarge),
        ),
        item(
          Icons.notes,
          'Notes',
          'Ideas and plans, by project',
          () => go(NotesScreen(store: store)),
          badge: store.ideasDue + store.inboxWaiting,
        ),
        item(
          Icons.playlist_play,
          'Batch run',
          store.batch == null ? 'Build several notes in one go' : batchLine(store.batch!),
          () => go(BatchScreen(store: store)),
        ),
        item(
          Icons.checklist,
          'Reminders',
          'Things to not forget',
          () => go(RemindersScreen(store: store)),
          badge: store.remindersDue,
        ),
        item(
          Icons.inbox_outlined,
          'Activities',
          store.activities.isEmpty
              ? 'Work from your CRM and other systems'
              : '${store.activities.values.where((a) => a['status'] != 'done').length} open · ${store.sources.map((s) => s['name']).toSet().join(', ')}',
          () => go(ActivitiesScreen(store: store)),
          // Built and waiting for your review and merge.
          badge: store.activities.values.where((a) => a['status'] == 'built').length,
        ),
        item(
          Icons.account_tree_outlined,
          'Threads',
          "What you started, what's left, what you finished",
          () => go(ThreadsScreen(store: store)),
          // Today's picks not done yet.
          badge: ((store.brief?['picks'] as List?) ?? const [])
              .where((p) => store.threads.firstWhere((t) => t['id'] == (p as Json)['id'], orElse: () => p as Json)['status'] == 'open')
              .length,
        ),
        item(
          Icons.history,
          'Claude sessions',
          'Your Claude Code sessions on the Mac, and your prompts',
          () => go(PromptsScreen(store: store)),
        ),
        item(
          Icons.alarm,
          'Due',
          'Dates for threads, notes and CRM activities',
          () => go(DueScreen(store: store)),
          // Late or due today.
          badge: (((store.due?['counts'] as Json?)?['late'] as num?) ?? 0).toInt() + (((store.due?['counts'] as Json?)?['today'] as num?) ?? 0).toInt(),
        ),
        item(
          Icons.web,
          'Preview',
          "Your Mac's web apps in the phone's browser",
          () => go(PreviewScreen(store: store)),
        ),
        if (!onMac)
          item(
            Icons.phone_android,
            'Run on phone',
            'Your Flutter apps on this phone, with hot reload',
            () => go(RunOnPhoneScreen(store: store)),
          ),
        item(
          Icons.tune,
          'Claude for builds',
          store.claude == null
              ? 'Model and effort'
              : '${modelLabel(store.claude!['model'] as String?)}${store.claude!['effort'] != null ? ' · ${store.claude!['effort']}' : ''}'
                  '${store.claude!['model_from'] == 'mac' && store.claude!['effort_from'] != 'phone' ? ' (same as your Mac)' : ''}',
          () {
            final nav = Navigator.of(context);
            nav.pop();
            showClaudePicker(nav.context, store);
          },
        ),
        // What the Mac doesn't have yet, typed or recorded; and the phone's own speech model, for when it's out of reach.
        item(
          Icons.phone_android,
          'Notes on this phone',
          store.waiting().isNotEmpty
              ? '${store.waiting().length} waiting for your Mac'
              : store.speechReady ? 'Speech model on this phone: ready' : 'Get the speech model for when the Mac is out of reach',
          () => go(PhoneNotesScreen(store: store)),
          badge: store.waiting().length,
        ),
        const Divider(indent: 28, endIndent: 28),
        item(
          Icons.speed,
          'Claude usage',
          'Session, week, notifications',
          () => go(UsageScreen(store: store)),
        ),
        item(
          Icons.schedule,
          'Automatic runs',
          'Queued work before usage resets',
          () => go(AutoRunScreen(store: store)),
        ),
        item(Icons.laptop_mac, 'Your Mac', 'Power, internet, Away mode', () {
          Navigator.pop(context);
          showModalBottomSheet(
            context: context,
            showDragHandle: true,
            builder: (_) => MacSheet(store: store),
          );
        }),
        item(
          Icons.terminal,
          'Terminals',
          'A shell on the Mac',
          () => go(TerminalsScreen(store: store)),
        ),
        item(
          Icons.folder_outlined,
          'Projects',
          'Names and descriptions',
          () => go(ProjectsListScreen(store: store)),
        ),
        const Divider(indent: 28, endIndent: 28),
        item(
          Icons.link_off,
          'Unpair this phone',
          'You will need the pairing link again',
          () async {
            final nav = Navigator.of(context);
            final ok = await showDialog<bool>(
              context: context,
              builder: (ctx) => AlertDialog(
                title: const Text('Unpair this phone?'),
                content: const Text(
                  'You will need the pairing link from the Mac to connect again.',
                ),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.pop(ctx),
                    child: const Text('Cancel'),
                  ),
                  FilledButton(
                    onPressed: () => Navigator.pop(ctx, true),
                    child: const Text('Unpair'),
                  ),
                ],
              ),
            );
            if (ok == true) {
              nav.pop();
              store.unpair();
            }
          },
        ),
      ],
    );
  }
}

/// What's only on this phone, for the list of what needs you: how many, and what to say about it.
List<(int, String, String)> keptOnPhone(Store store) {
  final n = store.waiting().length, refused = store.waiting().where((k) => k.refused).length, found = store.keeper.found.length;
  return [
    (n, '$n thing${n == 1 ? '' : 's'} you sent ${n == 1 ? 'is' : 'are'} still on your phone',
        refused > 0 ? "Your Mac didn't take $refused of them: tap to see why" : '${store.live ? 'On the way to your Mac' : 'Your Mac gets ${n == 1 ? 'it' : 'them'} when it answers'} · tap to see or send now'),
    (found, '$found older recording${found == 1 ? '' : 's'} found on your phone', 'From before DevOS kept track of every one · tap to listen, send or delete'),
  ];
}
