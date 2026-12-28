// Jobs (asked 2026-12-24 on the desktop: "I'm not seeing active jobs going on, e.g. my activity I asked to investigate,
// I don't know where it went; does it show where it finished its job"): everything DevOS runs, in one place. Now: builds
// waiting for you or working, investigations (running, then those in line), Claude Code sessions working on the Mac.
// Stopped: builds you stopped, until you carry on with them (asked 2026-12-25: "it just disappeared").
// Finished: builds and investigations, newest first. Each opens where you carry on.
import 'package:flutter/material.dart';

import 'activities_screen.dart';
import 'ideas_screen.dart' show projectLabel;
import 'live_screen.dart';
import 'look.dart';
import 'prompts_screen.dart' show ago;
import 'screens.dart';
import 'store.dart';
import 'windows.dart';

/// Builds that aren't finished, waiting for you first, then working, then in line.
const jobOrder = ['waiting_approval', 'waiting_you', 'needs_you', 'running', 'paused_offline', 'queued'];

/// Builds stopped before they finished, the latest first. They stay listed until continued or discarded.
List<Json> stoppedBuilds(Store store) => store.tasks.values.where((t) => t['status'] == 'interrupted').toList()
  ..sort((a, b) => '${b['updated_at'] ?? b['created_at']}'.compareTo('${a['updated_at'] ?? a['created_at']}'));

/// Investigations in line, oldest first.
List<Json> investigationQueue(Store store) => store.activities.values.where((a) => a['investigate'] == 'queued').toList()
  ..sort((x, y) => '${x['investigate_at']}'.compareTo('${y['investigate_at']}'));

/// Jobs working right now (for a badge): builds running and investigations running.
int jobsWorking(Store store) =>
    store.tasks.values.where((t) => t['status'] == 'running').length + store.activities.values.where((a) => a['investigate'] == 'running').length;

class JobsScreen extends StatefulWidget {
  const JobsScreen({super.key, required this.store});
  final Store store;

  @override
  State<JobsScreen> createState() => _JobsScreenState();
}

class _JobsScreenState extends State<JobsScreen> {
  String _show = 'now';
  Store get store => widget.store;

  void _go(Widget w) => Navigator.push(context, MaterialPageRoute(builder: (_) => w));

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final builds = store.sortedTasks.where((t) => jobOrder.contains(t['status'])).toList()
            ..sort((a, b) => jobOrder.indexOf(a['status'] as String).compareTo(jobOrder.indexOf(b['status'] as String)));
          final investigating = store.activities.values.where((a) => a['investigate'] == 'running').toList();
          final queued = investigationQueue(store);
          final stopped = stoppedBuilds(store);
          final live = store.liveSessions.where(liveActive).toList();
          final word = store.activities.values.where(waitsForWord).length;
          final nowCount = builds.length + investigating.length + queued.length + live.length;

          // Finished: builds and investigations, newest first.
          final finished = <(String, Widget)>[
            for (final t in store.tasks.values.where((t) => !jobOrder.contains(t['status']) && !const {'discarded', 'interrupted'}.contains(t['status'])))
              (
                '${t['updated_at'] ?? t['created_at']}',
                _Row(
                  icon: Icons.play_circle_outline,
                  title: '${t['prompt']}',
                  sub: ['Build', projectLabel(t['project']), statusLabel(t), ago(t['updated_at'] as String?)].join(' · '),
                  trailing: taskStatusIcon(t['status'] as String),
                  onTap: () => _go(TaskScreen(store: store, taskId: t['id'] as String)),
                )
              ),
            for (final a in store.activities.values.where((a) => const ['done', 'failed'].contains(a['investigate']) && a['investigated_at'] != null))
              (
                '${a['investigated_at']}',
                _Row(
                  icon: a['investigate'] == 'failed' ? Icons.error_outline : Icons.manage_search,
                  title: '${a['title']}',
                  sub: ['Investigation', projectLabel(a['project']), activityState(a), ago(a['investigated_at'] as String?)].join(' · '),
                  note: a['investigate_note'] as String?,
                  failed: a['investigate'] == 'failed',
                  onTap: () => _go(ActivityScreen(store: store, id: a['id'] as String)),
                )
              ),
          ]..sort((a, b) => b.$1.compareTo(a.$1));

          return Scaffold(
            appBar: AppBar(title: const Text('Jobs'), actions: [
              // On the phone an icon: in words it reached over Back while the bar says "connecting", or with large text.
              if (!onMac)
                IconButton(tooltip: 'Builds by project', onPressed: () => _go(TasksScreen(store: store)), icon: const Icon(Icons.folder_outlined))
              else
                TextButton(onPressed: () => _go(TasksScreen(store: store)), child: const Text('Builds by project')),
              IconButton(tooltip: 'New task', onPressed: store.live ? () => newTask(context, store) : null, icon: const Icon(Icons.add)),
              ConnectionChip(store: store),
            ]),
            body: ListView(padding: const EdgeInsets.fromLTRB(12, 4, 12, 24), children: [
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: SegmentedButton<String>(
                  showSelectedIcon: false,
                  segments: [
                    ButtonSegment(value: 'now', label: Text('Now $nowCount')),
                    ButtonSegment(value: 'stopped', label: Text('Stopped ${stopped.length}')),
                    ButtonSegment(value: 'finished', label: Text('Finished ${finished.length}')),
                  ],
                  selected: {_show},
                  onSelectionChanged: (v) => setState(() => _show = v.first),
                ),
              ),
              if (word > 0)
                Card(
                  margin: spaced(context, const EdgeInsets.only(bottom: 8)),
                  color: theme.colorScheme.tertiaryContainer,
                  child: ListTile(
                    leading: const Icon(Icons.manage_search),
                    title: Text('$word investigated, waiting for your word'),
                    subtitle: const Text('Read what Claude found, then build the fix, answer its question, or leave it'),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => _go(ActivitiesScreen(store: store, show: 'word')),
                  ),
                ),
              if (_show == 'now') ...[
                AllInWindowsButton(store: store),
                if (nowCount == 0) const Padding(padding: EdgeInsets.all(24), child: Text('Nothing running or waiting.', textAlign: TextAlign.center)),
                for (final t in builds)
                  _Row(
                    icon: Icons.play_circle_outline,
                    title: '${t['prompt']}',
                    sub: ['Build', projectLabel(t['project']), statusLabel(t)].join(' · '),
                    windowKey: 'task:${t['id']}',
                    trailing: taskStatusIcon(t['status'] as String),
                    onTap: () => _go(TaskScreen(store: store, taskId: t['id'] as String)),
                  ),
                for (final a in investigating)
                  _Row(
                    icon: Icons.manage_search,
                    title: '${a['title']}',
                    sub: ['Investigating', projectLabel(a['project']), 'reads the code, answers in its conversation'].join(' · '),
                    trailing: const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
                    windowKey: 'activity:${a['id']}',
                    onTap: () => _go(ActivityScreen(store: store, id: a['id'] as String)),
                  ),
                for (final (i, a) in queued.take(5).indexed)
                  _Row(
                    icon: Icons.hourglass_top,
                    title: '${a['title']}',
                    sub: [
                      'Investigation, ${i == 0 ? 'next' : '${i + 1}${const ['st', 'nd', 'rd'].elementAtOrNull(i) ?? 'th'} in line'}',
                      projectLabel(a['project']),
                      if (i == 0 && '${a['investigate_note'] ?? ''}'.startsWith('waiting for room')) '${a['investigate_note']}'.replaceFirst('waiting for room: ', 'waiting while '),
                    ].join(' · '),
                    onTap: () => _go(ActivityScreen(store: store, id: a['id'] as String)),
                  ),
                if (queued.length > 5)
                  TextButton(
                    onPressed: () => _go(ActivitiesScreen(store: store)),
                    child: Text('and ${queued.length - 5} more investigations in line'),
                  ),
                for (final l in live) LiveRow(store: store, session: l),
              ] else if (_show == 'stopped') ...[
                if (stopped.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('Nothing stopped.', textAlign: TextAlign.center)),
                for (final t in stopped)
                  _Row(
                    icon: Icons.play_circle_outline,
                    title: '${t['prompt']}',
                    sub: [projectLabel(t['project']), statusLabel(t), ago(t['updated_at'] as String?), 'open to continue'].join(' · '),
                    trailing: taskStatusIcon('interrupted'),
                    onTap: () => _go(TaskScreen(store: store, taskId: t['id'] as String)),
                  ),
              ] else ...[
                if (finished.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('Nothing finished yet.', textAlign: TextAlign.center)),
                for (final f in finished.take(60)) f.$2,
              ],
            ]),
          );
        },
      );
}

class _Row extends StatelessWidget {
  const _Row({required this.icon, required this.title, required this.sub, required this.onTap, this.trailing, this.note, this.failed = false, this.windowKey});
  final IconData icon;
  final String title, sub;
  final String? note;
  final bool failed;
  final Widget? trailing;
  /// On the Mac it can open in a window of its own.
  final String? windowKey;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      margin: spaced(context, const EdgeInsets.only(bottom: 8)),
      child: ListTile(
        leading: Icon(icon, color: failed ? theme.colorScheme.error : theme.colorScheme.primary),
        title: Text(title, maxLines: 2, overflow: TextOverflow.ellipsis),
        subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis),
          if (note != null && note!.isNotEmpty)
            Text(note!, maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall?.copyWith(color: failed ? theme.colorScheme.error : null)),
        ]),
        trailing: windowKey == null
            ? trailing ?? const Icon(Icons.chevron_right)
            : Row(mainAxisSize: MainAxisSize.min, children: [?trailing, OwnWindowButton(windowKey!)]),
        onTap: onTap,
      ),
    );
  }
}
