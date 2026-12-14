import 'package:flutter/material.dart';

import 'autorun_screen.dart';
import 'compose.dart';
import 'ideas_screen.dart'
    show NotesScreen, NoteTile, ProjectsListScreen, noteRank;
import 'prompts_screen.dart';
import 'screens.dart';
import 'store.dart';
import 'terminal_screen.dart';
import 'usage_screen.dart';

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
      void go(Widget w) =>
          Navigator.push(context, MaterialPageRoute(builder: (_) => w));
      final tasks = store.sortedTasks;
      int count(bool Function(String) f) =>
          tasks.where((t) => f(t['status'] as String)).length;
      final running = count((s) => s == 'running' || s == 'paused_offline');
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
          (decide > 0 ? 1 : 0);

      final ws = (store.usage?['windows'] as List?)?.cast<Json>() ?? const [];
      Json? w(String n) => ws.where((x) => x['window'] == n).firstOrNull;
      final m = store.mac;
      final a = store.autorun;
      final dec = (a?['decision'] as Json?) ?? const {};
      final waiting = ((a?['waiting'] as List?) ?? const []).length;

      final (connColor, connWord) = store.live
          ? (Colors.green, 'Live')
          : (store.lostSince != null
                ? (Colors.red, 'Offline')
                : (Colors.amber, 'Connecting'));
      final tiles = [
        _Tile(
          icon: Icons.circle,
          iconColor: connColor,
          label: 'Connection',
          value: connWord,
          sub: store.live
              ? 'Updates arrive live'
              : store.lostSince != null
              ? 'Since ${_hm(store.lostSince!)}'
              : 'Reaching your Mac…',
          onTap: () => showConnection(context, store),
        ),
        _Tile(
          icon: m?['power'] == 'ac' ? Icons.power : Icons.battery_std,
          label: 'Mac',
          value: m == null
              ? '–'
              : (m['power'] == 'ac'
                    ? 'On power'
                    : 'Battery ${m['battery'] ?? ''}%'),
          sub: m == null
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
          onTap: () => showModalBottomSheet(
            context: context,
            showDragHandle: true,
            builder: (_) => MacSheet(store: store),
          ),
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
              : (review > 0 ? '$review to review' : 'None running'),
          sub:
              [
                    if (approvals.isNotEmpty) '${approvals.length} need you',
                    if (running > 0 && review > 0) '$review to review',
                    if (queued > 0) '$queued queued',
                  ]
                  .join(' · ')
                  .ifEmpty(
                    running + review > 0 ? 'By project' : 'Nothing open',
                  ),
          warn: approvals.isNotEmpty,
          onTap: () => go(TasksScreen(store: store)),
        ),
        _Tile(
          icon: Icons.schedule,
          label: 'Automatic runs',
          value: a?['running'] != null ? 'Running' : '$waiting waiting',
          sub: dec['go'] == true
              ? 'Can run now'
              : dec['opens_at'] != null
              ? 'Next ${whenText(dec['opens_at'] as String?)}'
              : 'Before usage resets',
          onTap: () => go(AutoRunScreen(store: store)),
        ),
      ];

      return Scaffold(
        appBar: AppBar(
          title: const Text('DevOS'),
          actions: [ConnectionChip(store: store)],
        ),
        drawer: AppMenu(store: store),
        floatingActionButton: AddFab(store: store),
        body: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 120),
          children: [
            GridView.count(
              crossAxisCount: 2,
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
            for (final ap in approvals)
              _DueCard(
                icon: Icons.front_hand,
                title: ap['title'] as String,
                sub:
                    '${store.tasks[ap['task_id']]?['project'] ?? ''} · waiting for Allow or Deny',
                onTap: () => go(
                  TaskScreen(store: store, taskId: ap['task_id'] as String),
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
              Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  child: NoteTile(store: store, idea: i, showProject: true),
                ),
              ),
          ],
        ),
      );
    },
  );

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
              Text(
                value,
                style: theme.textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.w600,
                ),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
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
          Icons.history,
          'Claude prompts',
          'What you typed into Claude Code',
          () => go(PromptsScreen(store: store)),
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
