import 'package:flutter/material.dart';

import 'autorun_screen.dart';
import 'compose.dart';
import 'ideas_screen.dart'
    show NotesScreen, NoteTile, ProjectsListScreen, noteRank, projectLabel, swipeNote, priorityIcons, openStatuses;
import 'note_screen.dart' show showNote;
import 'phone_notes.dart';
import 'phone_run_screen.dart';
import 'preview_screen.dart';
import 'prompts_screen.dart';
import 'run_status.dart';
import 'screens.dart';
import 'store.dart';
import 'terminal_screen.dart';
import 'usage_screen.dart';
import 'threads_screen.dart';
import 'live_screen.dart';
import 'activities_screen.dart';
import 'due_screen.dart' show DueCard;

/// The dashboard: status tiles (connection, Mac, session, week, tasks, automatic runs), then only what's due.
/// The "+" adds a note or a task; everything else is in the menu.
class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: store,
    builder: (context, _) {
      final theme = Theme.of(context);
      // Notes you put on your Today list, in your order.
      final todayNotes = store.ideas.values.where((i) => i['priority'] == 'today' && openStatuses.contains(i['status'])).toList()
        ..sort((a, b) => ((a['priority_rank'] as num?) ?? 1e9).compareTo((b['priority_rank'] as num?) ?? 1e9));
      void go(Widget w) =>
          Navigator.push(context, MaterialPageRoute(builder: (_) => w));
      final tasks = store.sortedTasks;
      int count(bool Function(String) f) =>
          tasks.where((t) => f(t['status'] as String)).length;
      final running = count((s) => s == 'running' || s == 'paused_offline' || s == 'waiting_approval');
      final review = count(
        (s) => const {'done', 'failed', 'interrupted'}.contains(s),
      );
      final queued = count((s) => s == 'queued');
      final approvals = store.pending();
      final stuck = tasks.where((t) => t['status'] == 'needs_you').toList();
      final dueNotes =
          store.ideas.values.where((i) => i['due'] == true).toList()
            ..sort((a, b) => noteRank(a).compareTo(noteRank(b)));
      final decide = store.inboxItems
          .where((i) => ['new', 'note'].contains(i['status']))
          .length;
      final dueCount =
          approvals.length +
          stuck.length +
          dueNotes.length +
          (decide > 0 ? 1 : 0) +
          (store.voicePending > 0 ? 1 : 0);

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
              : (review > 0 ? '$review to review' : 'None'),
          sub:
              [
                    if (approvals.isNotEmpty) '${approvals.length} need you',
                    if (running > 0 && review > 0) '$review to review',
                    if (queued > 0) '$queued queued',
                    if (waiting > 0) '$waiting automatic',
                  ]
                  .join(' · ')
                  .ifEmpty(
                    running + review > 0 ? 'By project' : 'Nothing open',
                  ),
          warn: approvals.isNotEmpty,
          onTap: () => go(TasksScreen(store: store)),
        ),
      ];

      return Scaffold(
        appBar: AppBar(
          title: const Text('DevOS'),
          actions: [ConnectionChip(store: store)],
        ),
        drawer: AppMenu(store: store),
        floatingActionButton: AddFab(store: store),
        // Until the first sync after opening, one steady "Syncing" (not empty tiles that fill in one by one).
        body: !store.synced
            ? Center(
                child: Padding(
                  padding: const EdgeInsets.all(32),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    const SizedBox(width: 28, height: 28, child: CircularProgressIndicator(strokeWidth: 3)),
                    const SizedBox(height: 16),
                    Text(store.live ? 'Syncing with your Mac…' : 'Waiting for your Mac…', style: Theme.of(context).textTheme.titleMedium),
                    if (!store.live) ...[
                      const SizedBox(height: 6),
                      Text('You can still record a note with +. It waits on this phone until the Mac answers.',
                          textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodySmall),
                      const SizedBox(height: 8),
                      TextButton(
                        onPressed: () => go(PhoneNotesScreen(store: store)),
                        child: Text(store.voicePending > 0 ? 'Notes on this phone (${store.voicePending})' : 'Notes on this phone'),
                      ),
                    ],
                  ]),
                ),
              )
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
            const SizedBox(height: 24),
            Row(
              children: [
                Text('Due', style: theme.textTheme.titleLarge),
                const SizedBox(width: 8),
                if (dueCount > 0)
                  Badge(label: ExcludeSemantics(child: Text('$dueCount'))),
              ],
            ),
            const SizedBox(height: 8),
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
                      const Expanded(child: Text('Nothing due right now.')),
                    ],
                  ),
                ),
              ),
            if (store.voicePending > 0)
              _DueCard(
                icon: Icons.cloud_upload_outlined,
                title:
                    '${store.voicePending} voice note${store.voicePending == 1 ? '' : 's'} not sent yet · tap to send now',
                sub: 'Kept on your phone until the Mac has it${store.voiceError == null ? '' : ' · last try: ${store.voiceError}'}',
                onTap: () => go(PhoneNotesScreen(store: store)),
              ),
            // A task waiting for your permission needs you now: answer it right here (or open the task).
            for (final ap in approvals)
              ApprovalCard(
                key: ValueKey('home-approval-${ap['id']}'),
                store: store,
                approval: ap,
                header: InkWell(
                  onTap: () => go(TaskScreen(store: store, taskId: ap['task_id'] as String)),
                  child: Row(children: [
                    const Icon(Icons.front_hand, size: 18),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        '${store.tasks[ap['task_id']]?['project'] ?? 'A task'} needs your permission',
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
            for (final i in dueNotes)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: swipeNote(context, store, i, radius: 20, Card(
                  margin: EdgeInsets.zero,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    child: NoteTile(store: store, idea: i, showProject: true, swipe: false),
                  ),
                )),
              ),
            ..._active(context, store),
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
          ],
        ),
      );
    },
  );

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
    final allRunning = store.sortedTasks.where((t) => const {'waiting_approval', 'running', 'paused_offline', 'queued'}.contains(t['status'])).toList()
      ..sort((a, b) => const ['waiting_approval', 'running', 'paused_offline', 'queued'].indexOf(a['status'] as String)
          .compareTo(const ['waiting_approval', 'running', 'paused_offline', 'queued'].indexOf(b['status'] as String)));
    final running = allRunning.take(3).toList();
    final allTalks = store.ideas.values.where((i) => i['chat_id'] != null && within(i['touched_at'], const Duration(days: 1))).toList()
      ..sort((a, b) => '${b['touched_at']}'.compareTo('${a['touched_at']}'));
    final talks = allTalks.take(2).toList();
    // Claude Code sessions open on the Mac right now; a project already shown by one isn't repeated as "used recently".
    // Idle ones (an editor tab left open, quiet for half an hour) aren't shown here: they're under Unfinished work.
    final live = store.liveSessions.where((l) => l['status'] != 'idle').take(3).toList();
    final liveFolders = store.liveSessions.map((l) => '${l['folder']}'.split('/').last).toSet();
    final mac = (store.promptProjects ?? const <Json>[])
        .where((p) => within(p['last_at'], const Duration(hours: 12)) && !liveFolders.contains(p['name'])).take(2).toList();
    final shown = running.length, total = allRunning.length;
    // Notes DevOS reads as a task or a fix, in a project with code: one tap from starting (nothing starts by itself).
    final ready = store.ideas.values
        .where((i) => const {'task', 'fix'}.contains(i['kind']) && i['status'] == 'idea' && i['has_code'] == true)
        .toList()
      ..sort((a, b) => noteRank(a).compareTo(noteRank(b)));
    if (running.isEmpty && live.isEmpty && talks.isEmpty && mac.isEmpty && ready.isEmpty) return const [];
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
      const SizedBox(height: 24),
      Row(children: [
        Text('Active', style: theme.textTheme.titleLarge),
        const Spacer(),
        if (shown < total) TextButton(onPressed: () => go(TasksScreen(store: store)), child: const Text('All tasks')),
      ]),
      const SizedBox(height: 8),
      // DevOS's own tasks first (waiting for you, then working), then Claude Code sessions open on the Mac.
      for (final t in running)
        row(Icons.play_circle_outline, t['prompt'] as String, '${t['project']} · ${statusLabel(t)}',
            () => go(TaskScreen(store: store, taskId: t['id'] as String)), trailing: taskStatusIcon(t['status'] as String)),
      for (final l in live) LiveRow(store: store, session: l),
      for (final i in talks)
        row(Icons.forum_outlined, i['title'] as String, '${projectLabel(i['project'])} · conversation · ${ago(i['touched_at'] as String?)}',
            () => showNote(context, store, i['id'] as String)),
      for (final p in mac)
        row(Icons.terminal, '${p['last_text']}', 'Claude Code on the Mac · ${p['name']} · ${ago(p['last_at'] as String?)}',
            () => go(ProjectPromptsScreen(store: store, project: p['name'] as String))),
      if (ready.isNotEmpty) ...[
        const SizedBox(height: 16),
        Row(children: [
          Text('Ready to start', style: theme.textTheme.titleMedium),
          const Spacer(),
          if (ready.length > 2) TextButton(onPressed: () => go(NotesScreen(store: store)), child: Text('See all ${ready.length}')),
        ]),
        const SizedBox(height: 8),
        for (final i in ready.take(2))
          row(i['kind'] == 'fix' ? Icons.build_outlined : Icons.task_alt, i['title'] as String,
              '${projectLabel(i['project'])} · ${i['kind']} · open to start it', () => showNote(context, store, i['id'] as String)),
      ],
    ];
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
          Icons.task_alt,
          'Tasks',
          'By project',
          () => go(TasksScreen(store: store)),
          badge: store.pending().length,
        ),
        item(
          Icons.notes,
          'Notes',
          'Ideas and plans, by project',
          () => go(NotesScreen(store: store)),
          badge: store.ideasDue + store.inboxWaiting,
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
          Icons.web,
          'Preview',
          "Your Mac's web apps in the phone's browser",
          () => go(PreviewScreen(store: store)),
        ),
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
        // Voice notes while the Mac can't be reached: the phone's own speech model, and notes waiting here (2026-12-18).
        item(
          Icons.mic_off_outlined,
          'Voice notes offline',
          store.voicePending > 0
              ? '${store.voicePending} waiting on this phone'
              : store.speechReady ? 'Speech model on this phone: ready' : 'Get the speech model for when the Mac is out of reach',
          () => go(PhoneNotesScreen(store: store)),
          badge: store.voicePending,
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
