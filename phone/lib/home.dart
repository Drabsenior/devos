import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'files.dart' show plainFiles;
import 'clock.dart';
import 'autorun_screen.dart';
import 'batch_screen.dart' show BatchCard, BatchScreen, batchLine;
import 'compose.dart';
import 'reminders_screen.dart';
import 'ideas_screen.dart'
    show NotesScreen, NoteTile, addedLabel, ProjectsListScreen, byRecent, lastActive, projectLabel, swipeNote, priorityIcons, onList;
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
import 'waiting.dart' show WaitingBanner, WaitingScreen, installStep, waitingCount;
import 'threads_screen.dart';
import 'activities_screen.dart';
import 'day_screen.dart' show DayCard;
import 'due_screen.dart' show DueCard, DueScreen, daysUntil, dueWhen;
import 'folded.dart';
import 'checked.dart' show ChecksCard, ChecksScreen;
import 'jobs_screen.dart';
import 'look.dart';
import 'manager_screen.dart';
import 'sessions.dart';
import 'talking.dart';

/// The phone's tabs (asked 2026-12-29: Notes is "where I navigate most", what's built and not merged should be "somewhere
/// close", and the manager): Home, Notes, Waiting, Manager. Back on any other goes to Home. A tab is built when first
/// opened, then kept, so each stays where you scrolled it.
class PhoneShell extends StatefulWidget {
  const PhoneShell({super.key, required this.store});
  final Store store;

  @override
  State<PhoneShell> createState() => _PhoneShellState();
}

class _PhoneShellState extends State<PhoneShell> {
  int _at = 0;
  final _opened = <int>{0};

  void _go(int i) {
    if (i == _at) return;
    FocusManager.instance.primaryFocus?.unfocus();   // no keyboard from the tab you leave
    setState(() {
      _at = i;
      _opened.add(i);
    });
    WidgetsBinding.instance.addPostFrameCallback((_) => widget.store.taskPagesChanged.value++);   // the manager's chat came into sight, or left it
  }

  @override
  Widget build(BuildContext context) {
    final store = widget.store;
    final tabs = ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        NavigationDestination tab(IconData icon, IconData on, String label, int n) => NavigationDestination(
              icon: Badge(isLabelVisible: n > 0, label: Text('$n'), child: Icon(icon)),
              selectedIcon: Badge(isLabelVisible: n > 0, label: Text('$n'), child: Icon(on)),
              label: label,
            );
        return NavigationBar(
          selectedIndex: _at,
          onDestinationSelected: _go,
          destinations: [
            tab(Icons.home_outlined, Icons.home, 'Home', needsYouCount(store)),
            tab(Icons.sticky_note_2_outlined, Icons.sticky_note_2, 'Notes', store.inboxWaiting),
            tab(Icons.inventory_2_outlined, Icons.inventory_2, 'Waiting', waitingCount(store)),
            tab(Icons.support_agent_outlined, Icons.support_agent, 'Manager', 0),
          ],
        );
      },
    );
    final talk = store.talk;
    // A voice memo that goes on while you browse sits just above the tabs.
    final bar = Column(mainAxisSize: MainAxisSize.min, children: [
      TalkingCard(talk: talk, docked: true, open: () => openTalk(context, store)),
      tabs,
    ]);
    final pages = [
      () => HomeScreen(store: store, bottomBar: bar, onTab: _go),
      () => NotesScreen(store: store, bottomBar: bar),
      () => WaitingScreen(store: store, bottomBar: bar),
      () => ManagerScreen(store: store, bottomBar: bar, inSight: () => _at == 3),
    ];
    return ListenableBuilder(
      listenable: talk,
      // While a voice memo records, Back on Home only leaves the app: closing it would end the memo.
      builder: (context, tabs) => PopScope(
        canPop: _at == 0 && !talk.recording,
        onPopInvokedWithResult: (popped, _) {
          if (popped) return;
          if (_at != 0) return _go(0);
          const MethodChannel('devos/run').invokeMethod<void>('toBack').ignore();
        },
        child: tabs!,
      ),
      child: IndexedStack(index: _at, children: [
        for (final (i, page) in pages.indexed)
          _opened.contains(i) ? HeroMode(enabled: _at == i, child: TickerMode(enabled: _at == i, child: page())) : const SizedBox.shrink(),
      ]),
    );
  }
}

/// Home (rearranged 2026-12-29): one slim row for the Mac, the session and the week; the sessions, going on and ended; then
/// what waits for an answer, reminders, and today. The "+" adds a note or a task; everything else is in the menu.
class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key, required this.store, this.bottomBar, this.onTab});
  final Store store;
  /// The phone's tabs, when this is one of them.
  final Widget? bottomBar;
  /// To another of them, by its place.
  final void Function(int)? onTab;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([store, looks]),
    builder: (context, _) {
      final theme = Theme.of(context);
      final gaps = LookSizes.of(context).spacing;
      // Notes you put on your Today list, in your order.
      final todayNotes = store.ideas.values.where((i) => i['priority'] == 'today' && onList(i)).toList()
        ..sort((a, b) => ((a['priority_rank'] as num?) ?? 1e9).compareTo((b['priority_rank'] as num?) ?? 1e9));
      void go(Widget w) =>
          Navigator.push(context, MaterialPageRoute(builder: (_) => w));
      final approvals = store.pending();
      final stuck = stuckBuilds(store);
      final asked = store.openNeeds;   // what Claude asked you for while it works
      // Notes whose reminder went off. One whose build only waits to be merged is on the Waiting page, not here again.
      final onWaiting = {for (final w in (store.waits?['steps'] as List?) ?? const []) (w as Json)['task_id']};
      final dueNotes = store.ideas.values
          .where((i) => i['due'] == true && !(onWaiting.contains(i['task_id']) && '${nextStepOf(i)?['ask'] ?? ''}'.isEmpty))
          .toList();
      final dueReminders = store.reminders.values.where((r) => r['due'] == true).toList();
      final decide = store.inboxItems.where((i) => ['new', 'note'].contains(i['status'])).length;
      final kept = keptOnPhone(store).where((k) => k.$1 > 0).toList();
      final needCount = approvals.length + asked.length + stuck.length + (decide > 0 ? 1 : 0) + kept.length;

      final ws = (store.usage?['windows'] as List?)?.cast<Json>() ?? const [];
      Json? w(String n) => ws.where((x) => x['window'] == n).firstOrNull;
      final m = store.mac;
      final install = installStep(store);
      final glance = Row(children: [
        Expanded(
          child: _Glance(
            icon: Icons.laptop_mac,
            label: 'Mac',
            value: store.live ? 'Connected' : store.lostSince != null ? 'Offline' : 'Connecting',
            color: store.live ? null : store.lostSince != null ? theme.colorScheme.error : Colors.amber.shade800,
            dot: store.live ? Colors.green : store.lostSince != null ? Colors.red : Colors.amber,
            sub: !store.live
                ? (store.lostSince != null ? 'since ${clock(store.lostSince!)}' : 'reaching it…')
                : m == null
                ? ''
                : m['online'] == false
                ? 'No internet'
                : m['away'] == true
                ? 'Away mode on'
                : m['power'] == 'ac'
                ? 'On power'
                : 'Battery ${m['battery'] ?? ''}%',
            onTap: () => store.live
                ? showModalBottomSheet(context: context, showDragHandle: true, isScrollControlled: true, builder: (_) => MacSheet(store: store))
                : showConnection(context, store),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(child: _usageGlance(context, 'Session', w('five_hour'), () => go(UsageScreen(store: store)))),
        const SizedBox(width: 8),
        Expanded(child: _usageGlance(context, 'Week', w('seven_day'), () => go(UsageScreen(store: store)))),
      ]);

      // The parts of Home: on the phone one list under the tiles; on the desktop, columns side by side.
      Widget section(String title, int n, String about) => Padding(
            padding: spaced(context, const EdgeInsets.only(top: 24, bottom: 8)),
            child: Semantics(
              container: true,
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Text(title, style: theme.textTheme.titleLarge),
                  const SizedBox(width: 8),
                  Badge(label: ExcludeSemantics(child: Text('$n'))),
                ]),
                Text(about, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
              ]),
            ),
          );
      // What can't go on without you, and nothing else (asked 2026-12-29: "I don't know what that is"). Nothing: not shown.
      final needs = needCount == 0
          ? const SizedBox.shrink()
          : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                section('Needs you', needCount, 'These wait for your answer before they can go on.'),
                for (final (_, title, sub) in kept)
                  _DueCard(icon: Icons.phone_android, title: title, sub: sub, onTap: () => go(PhoneNotesScreen(store: store))),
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
                    title: plainFiles(t['prompt'] as String),
                    sub: '${projectLabel(t['project'])} · ${statusLabel(t)} · open to answer',
                    onTap: () =>
                        go(TaskScreen(store: store, taskId: t['id'] as String)),
                  ),
                if (decide > 0)
                  _DueCard(
                    icon: Icons.help_outline,
                    title:
                        '$decide note${decide == 1 ? '' : 's'} waiting for your decision',
                    sub: "DevOS wasn't sure what to do with ${decide == 1 ? 'it' : 'them'} · open Notes to say",
                    onTap: () => onTab != null ? onTab!(1) : go(NotesScreen(store: store)),
                  ),
              ]);
      // Notes and reminders that came back, by name, each saying where it stands: the first few, the rest behind Show more.
      final cameBack = [...dueReminders, ...dueNotes]..sort(byRecent);
      final back = cameBack.length;
      final reminders = back == 0
          ? const SizedBox.shrink()
          : FoldedSection(
              total: back,
              builder: (open) => [
                section('Reminders', back, 'Things you wrote down that DevOS brings back until they are done.'),
                ...[
                  for (final i in cameBack)
                    if (store.reminders.containsKey(i['id']))
                      _DueCard(
                        icon: Icons.notifications_active_outlined,
                        title: '${i['title']}',
                        sub: ['Your reminder', if (i['due_at'] != null) dueWhen(daysUntil(i['due_at'] as String)).toLowerCase(), addedLabel(lastActive(i))].join(' · '),
                        onTap: () => go(RemindersScreen(store: store)),
                      )
                    else Padding(
                      padding: spaced(context, const EdgeInsets.only(bottom: 8)),
                      // One whose build has ended says what it needs you for, with the buttons for it (asked 2026-12-28).
                      child: swipeNote(context, store, i, radius: 20, nextStepOf(i) != null ? NextStepCard(store: store, idea: i, onHome: true) : Card(
                        margin: EdgeInsets.zero,
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                          child: NoteTile(store: store, idea: i, showProject: true, swipe: false),
                        ),
                      )),
                    ),
                ].take(open ? back : FoldedSection.first),
              ],
            );
      // Finished work to merge or install: one line, the rest is the Waiting page.
      final waitingLine = WaitingBanner(store: store, rounded: true, open: () => onTab != null ? onTab!(2) : go(WaitingScreen(store: store)));
      // Notes DevOS reads as a task or a fix, in a project with code: one tap from starting (nothing starts by itself).
      final ready = store.ideas.values
          .where((i) => const {'task', 'fix'}.contains(i['kind']) && i['status'] == 'idea' && i['has_code'] == true && i['due'] != true)
          .toList()
        ..sort(byRecent);
      final readyToStart = ready.isEmpty
          ? const <Widget>[]
          : [
              SizedBox(height: 24 * gaps),
              Row(children: [
                Text('Ready to start', style: theme.textTheme.titleLarge),
                if (ready.length > 2) headLink('See all ${ready.length}', () => onTab != null ? onTab!(1) : go(NotesScreen(store: store))),
              ]),
              const SizedBox(height: 8),
              for (final i in ready.take(2))
                Card(
                  margin: spaced(context, const EdgeInsets.only(bottom: 8)),
                  child: ListTile(
                    leading: Icon(i['kind'] == 'fix' ? Icons.build_outlined : Icons.task_alt, color: theme.colorScheme.primary),
                    title: Text('${i['title']}', maxLines: 2, overflow: TextOverflow.ellipsis),
                    subtitle: Text([addedLabel(lastActive(i)), projectLabel(i['project']), 'open to start it'].where((x) => x.isNotEmpty).join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => showNote(context, store, i['id'] as String),
                  ),
                ),
            ];
      final today = <Widget>[
            // Today: your own list for today (notes you marked), this morning's brief and its picks, then every thread.
            if (store.threads.isNotEmpty || store.brief != null || store.daySummary != null || todayNotes.isNotEmpty || (store.due?['items'] as List? ?? const []).isNotEmpty || (store.checks?['steps'] as List? ?? const []).isNotEmpty) ...[
              SizedBox(height: 24 * gaps),
              Row(children: [
                Text('Today', style: theme.textTheme.titleLarge),
                // Open and moving (not the ones untouched for two weeks: those wait for a keep-or-drop on the Threads page).
                headLink('All threads · ${store.threads.where((t) => t['status'] == 'open' && t['stale'] != true).length} open', () => go(ThreadsScreen(store: store))),
              ]),
              const SizedBox(height: 4),
              DueCard(store: store),
              ChecksCard(store: store),
              if (todayNotes.isNotEmpty)
                Card(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 10, 8, 6),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      Row(children: [
                        Icon(priorityIcons['today'], size: 18, color: theme.colorScheme.primary),
                        const SizedBox(width: 8),
                        Expanded(child: Text('Your list for today', style: theme.textTheme.titleSmall)),
                        TextButton(onPressed: () => onTab != null ? onTab!(1) : go(NotesScreen(store: store, when: 'any', tab: 'lists')), child: const Text('Priorities')),
                      ]),
                      for (final (n, i) in todayNotes.take(5).indexed)
                        NoteTile(store: store, idea: i, showProject: true, number: n + 1, swipe: false, trailing: const SizedBox.shrink()),
                      if (todayNotes.length > 5)
                        Padding(padding: const EdgeInsets.only(bottom: 6), child: Text('and ${todayNotes.length - 5} more', style: theme.textTheme.bodySmall)),
                    ]),
                  ),
                ),
              // From 9 pm: what you did today. Before that it isn't here (Threads has "Write now").
              if (store.daySummary != null) DayCard(store: store),
              BriefCard(store: store),
            ],
      ];
      // A new DevOS for this phone comes before everything: until it's installed, nothing below looks as it should.
      final installFirst = !onMac && install?.button != null && (store.waits?['install'] as Json?)?['later'] != true;
      // In the order you gave them, without those you hid (look.dart).
      final parts = <String, List<Widget> Function()>{
        'glance': () => [glance],
        'batch': () => [BatchCard(store: store)],
        'sessions': () => [SessionsSection(store: store)],
        'waiting': () => [waitingLine],
        'needs': () => [needs],
        'reminders': () => [reminders],
        'today': () => today,
        'ready': () => readyToStart,
      };
      final order = shownSections(looks.now,
          waits: approvals.isNotEmpty || asked.isNotEmpty || stuck.isNotEmpty, install: installFirst);
      final page = [
        for (final s in order) ...parts[s]!(),
        if (order.isEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 48),
            child: Column(children: [
              const Text('Every section is hidden.', textAlign: TextAlign.center),
              TextButton(onPressed: looks.show, child: const Text('Open Design to bring them back')),
            ]),
          ),
      ];
      return Scaffold(
        appBar: AppBar(
          title: Text(onMac ? 'Overview' : 'DevOS'),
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
        drawer: onMac ? null : AppMenu(store: store, onTab: onTab),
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
            ? _columns(order.isEmpty ? [page] : [for (final c in columnsFor(looks.now, order)) [for (final s in c) ...parts[s]!()]])
            : ListView(padding: EdgeInsets.fromLTRB(16 * gaps, 8, 16 * gaps, 120), children: page),
      );
    },
  );

  /// The desktop's Overview: what needs you, what's working, and today, side by side when the window is wide.
  Widget _columns(List<List<Widget>> cols) => LayoutBuilder(builder: (context, box) {
        final gaps = LookSizes.of(context).spacing;
        Widget col(List<Widget> kids) => ListView(padding: EdgeInsets.fromLTRB(20 * gaps, 0, 20 * gaps, 40), children: kids);
        final fit = box.maxWidth >= 1100 ? 3 : box.maxWidth >= 720 ? 2 : 1;
        // Too narrow for all: the first ones in one column.
        final joined = cols.length <= fit ? cols : [[for (final c in cols.take(cols.length - fit + 1)) ...c], ...cols.skip(cols.length - fit + 1)];
        if (joined.length == 1) return col(joined.single);
        return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [for (final c in joined) Expanded(child: col(c))]);
      });

  Widget _usageChip(BuildContext context, String label, Json? w, VoidCallback onTap) {
    final pct = w?['utilization'] as num?;
    final at = DateTime.tryParse(w?['resets_at'] as String? ?? '')?.toLocal();
    final when = at == null
        ? ''
        : at.difference(DateTime.now()).inHours >= 20
        ? ' · resets ${const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][at.weekday - 1]} ${clock(at)}'
        : ' · resets ${clock(at)}';
    return ActionChip(
      avatar: Icon(Icons.speed, size: 18, color: usageColor(pct, context)),
      label: Text('$label ${pct == null ? '–' : '${pct.round()}%'}$when'),
      onPressed: onTap,
    );
  }

  Widget _usageGlance(BuildContext context, String label, Json? w, VoidCallback onTap) {
    final pct = w?['utilization'] as num?;
    final at = DateTime.tryParse(w?['resets_at'] as String? ?? '')?.toLocal();
    // The strip is narrow: a day when it's far off, else the time.
    final when = at == null ? '' : 'resets ${at.difference(DateTime.now()).inHours >= 20 ? const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][at.weekday - 1] : clock(at)}';
    return _Glance(
      icon: Icons.speed,
      label: label,
      value: pct == null ? '–' : '${pct.round()}% used',
      color: (pct ?? 0) >= 75 ? usageColor(pct, context) : null,
      sub: when,
      progress: pct == null ? null : (pct / 100).clamp(0, 1).toDouble(),
      progressColor: usageColor(pct, context),
      onTap: onTap,
    );
  }
}

/// A third of the strip at the top of Home.
class _Glance extends StatelessWidget {
  const _Glance({required this.icon, required this.label, required this.value, required this.sub, required this.onTap, this.color, this.dot, this.progress, this.progressColor});
  final IconData icon;
  final String label, value, sub;
  final VoidCallback onTap;
  final Color? color, dot, progressColor;
  final double? progress;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), quiet = theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant);
    return Card(
      margin: EdgeInsets.zero,
      color: theme.colorScheme.surfaceContainerHigh,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: spaced(context, const EdgeInsets.fromLTRB(12, 10, 10, 10)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              dot == null ? Icon(icon, size: 14, color: theme.colorScheme.onSurfaceVariant) : Icon(Icons.circle, size: 10, color: dot),
              const SizedBox(width: 5),
              Expanded(child: Text(label, style: quiet, maxLines: 1, overflow: TextOverflow.ellipsis)),
            ]),
            const SizedBox(height: 2),
            FittedBox(
              fit: BoxFit.scaleDown,
              alignment: Alignment.centerLeft,
              child: Text(value, maxLines: 1, style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600, color: color)),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: progress == null
                  ? const SizedBox(height: 4)
                  : ExcludeSemantics(   // it already says the percent
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(2),
                        child: LinearProgressIndicator(value: progress, minHeight: 4, color: progressColor, backgroundColor: theme.colorScheme.surfaceContainerHighest),
                      ),
                    ),
            ),
            FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Text(sub, style: quiet, maxLines: 1)),
          ]),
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
    margin: spaced(context, const EdgeInsets.only(bottom: 8)),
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

/// The menu (☰): every place in the app, with a short line about each.
class AppMenu extends StatelessWidget {
  const AppMenu({super.key, required this.store, this.onTab});
  final Store store;
  final void Function(int)? onTab;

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
          () {
            if (onTab == null) return go(NotesScreen(store: store));
            Navigator.pop(context);
            onTab!(1);
          },
          badge: store.ideasDue + store.inboxWaiting,
        ),
        item(
          Icons.bolt_outlined,
          'All sessions',
          "What's running, stopped and finished this week",
          () => go(JobsScreen(store: store)),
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
          Icons.verified_outlined,
          'Checked by DevOS',
          'What it closed as done, and your steps',
          () => go(ChecksScreen(store: store)),
          badge: (store.checks?['steps'] as List?)?.length ?? 0,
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
          "Your Mac's web apps, inside DevOS",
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
        item(
          Icons.palette_outlined,
          'Design',
          'Corners, colors, text, spacing, sections',
          () {
            Navigator.pop(context);
            looks.show();
          },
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
    (n, '$n thing${n == 1 ? '' : 's'} you sent ${n == 1 ? 'is' : 'are'} still on $thisDevice',
        refused > 0 ? "$theOtherUp didn't take $refused of them: tap to see why" : '${store.live ? 'On the way to $theOther' : '$theOtherUp gets ${n == 1 ? 'it' : 'them'} when it answers'} · tap to see or send now'),
    (found, '$found older recording${found == 1 ? '' : 's'} found on $thisDevice', 'From before DevOS kept track of every one · tap to listen, send or delete'),
  ];
}
