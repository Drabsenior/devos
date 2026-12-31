// Now (asked 2026-12-28: "a clear page or tab where ongoing tasks show and also those recently finished or that need me"):
// one page for what's been going on: "All sessions" on the phone, from Home (ADR 0035), and on the Mac's icon bar. It grew out of Jobs (asked 2026-12-24:
// "I'm not seeing active jobs going on"). From the top: what needs you (answered right here where it can be, else the row
// says what to do), what's working, builds you stopped (they stay until continued or discarded, asked 2026-12-25), and
// what finished or was talked about in the last week, newest first. Each opens where you carry on.
import 'package:flutter/material.dart';

import 'activities_screen.dart';
import 'choices.dart' show askerTitle;
import 'files.dart' show plainFiles;
import 'folded.dart';
import 'ideas_screen.dart' show projectLabel;
import 'live_screen.dart';
import 'look.dart';
import 'needs_card.dart';
import 'note_screen.dart' show showNote;
import 'notices.dart' show openAsker;
import 'prompts_screen.dart' show ago;
import 'screens.dart';
import 'sessions.dart' show sessionActions, usedLabel;
import 'store.dart';
import 'windows.dart';

/// Builds that aren't finished, waiting for you first, then working, then in line.
const jobOrder = ['waiting_approval', 'waiting_you', 'needs_you', 'running', 'paused_offline', 'paused', 'queued'];

/// Builds stopped before they finished, the latest first. They stay listed until continued or discarded.
List<Json> stoppedBuilds(Store store) => store.tasks.values.where((t) => t['status'] == 'interrupted' && t['done_at'] == null).toList()
  ..sort((a, b) => '${b['updated_at'] ?? b['created_at']}'.compareTo('${a['updated_at'] ?? a['created_at']}'));

/// Investigations in line, oldest first.
List<Json> investigationQueue(Store store) => store.activities.values.where((a) => a['investigate'] == 'queued').toList()
  ..sort((x, y) => '${x['investigate_at']}'.compareTo('${y['investigate_at']}'));

/// Jobs working right now (for a badge): builds running and investigations running.
int jobsWorking(Store store) =>
    store.tasks.values.where((t) => t['status'] == 'running').length + store.activities.values.where((a) => a['investigate'] == 'running').length;

/// Tasks that can't go on without you and have no card of their own to answer on: stuck ones, and ones waiting for
/// something that isn't an open request.
List<Json> stuckBuilds(Store store) {
  final asking = {for (final n in store.openNeeds) n['task_id']};
  return store.sortedTasks.where((t) => t['status'] == 'needs_you' || (t['status'] == 'waiting_you' && !asking.contains(t['id']))).toList();
}

/// Claude Code sessions on the Mac held at a question.
List<Json> _liveWaiting(Store store) => store.liveSessions.where((l) => liveActive(l) && l['status'] == 'waiting').toList();

/// How much waits for you (the tab's badge, and the number beside "Needs you").
int needsYouCount(Store store) =>
    store.openNeeds.length +
    store.pending().length +
    stuckBuilds(store).length +
    _liveWaiting(store).length +
    store.activities.values.where(waitsForWord).length;

/// How far back "Recently finished" goes.
const _recently = Duration(days: 7);

class JobsScreen extends StatelessWidget {
  const JobsScreen({super.key, required this.store, this.bottomBar});
  final Store store;
  /// The phone's tabs, when this is one of them.
  final Widget? bottomBar;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final theme = Theme.of(context);
          void go(Widget w) => Navigator.push(context, MaterialPageRoute(builder: (_) => w));
          void task(Object? id) => go(TaskScreen(store: store, taskId: id as String));

          final asked = store.openNeeds;
          final approvals = store.pending();
          final stuck = stuckBuilds(store);
          final liveWaiting = _liveWaiting(store);
          final word = store.activities.values.where(waitsForWord).length;
          final needs = needsYouCount(store);

          // Working: one already asking for permission is above, with its buttons.
          final held = {for (final a in approvals) a['task_id']};
          final builds = store.sortedTasks
              .where((t) => t['done_at'] == null && (const {'running', 'paused_offline', 'paused', 'queued'}.contains(t['status']) || (t['status'] == 'waiting_approval' && !held.contains(t['id']))))
              .toList()
            ..sort((a, b) => jobOrder.indexOf(a['status'] as String).compareTo(jobOrder.indexOf(b['status'] as String)));
          final investigating = store.activities.values.where((a) => a['investigate'] == 'running').toList();
          final queued = investigationQueue(store);
          final live = store.liveSessions.where((l) => liveActive(l) && l['status'] != 'waiting').toList();
          final working = builds.length + investigating.length + queued.length + live.length;
          final stopped = stoppedBuilds(store);

          final since = DateTime.now().subtract(_recently);
          bool recent(Object? iso) => DateTime.tryParse('$iso')?.isAfter(since) ?? false;
          final finished = <(String, Widget)>[
            for (final t in store.tasks.values.where((t) => !jobOrder.contains(t['status']) && t['status'] != 'discarded' && (t['status'] != 'interrupted' || t['done_at'] != null)))
              if (recent(t['updated_at'] ?? t['created_at']))
                (
                  '${t['updated_at'] ?? t['created_at']}',
                  _Row(
                    icon: Icons.play_circle_outline,
                    title: plainFiles('${t['prompt']}'),
                    sub: [
                      projectLabel(t['project']),
                      statusLabel(t),
                      ago(t['updated_at'] as String?),
                      if (usedLabel(t).isNotEmpty) usedLabel(t),
                      if (t['status'] == 'done' && t['worktree'] != null) 'open to review and merge',
                    ].join(' · '),
                    trailing: taskStatusIcon(t['status'] as String),
                    onTap: () => task(t['id']),
                  )
                ),
            for (final a in store.activities.values)
              if (!waitsForWord(a) &&
                  !const ['running', 'queued'].contains(a['investigate']) &&
                  (a['chat_id'] != null || const ['done', 'failed'].contains(a['investigate'])) &&
                  recent(a['investigated_at'] ?? a['updated_at']))
                (
                  '${a['investigated_at'] ?? a['updated_at']}',
                  _Row(
                    icon: a['investigate'] == 'failed' ? Icons.error_outline : Icons.manage_search,
                    title: '${a['title']}',
                    sub: [projectLabel(a['project']), activityState(a), ago((a['investigated_at'] ?? a['updated_at']) as String?)].join(' · '),
                    note: a['investigate_note'] as String?,
                    failed: a['investigate'] == 'failed',
                    onTap: () => go(ActivityScreen(store: store, id: a['id'] as String)),
                  )
                ),
            for (final l in store.liveSessions.where((l) => !liveActive(l) && recent(l['last_at']))) ('${l['last_at']}', LiveRow(store: store, session: l)),
            for (final i in store.ideas.values.where((i) => i['chat_id'] != null && recent(i['touched_at'])))
              (
                '${i['touched_at']}',
                _Row(
                  icon: Icons.forum_outlined,
                  title: '${i['title']}',
                  sub: [projectLabel(i['project']), 'Conversation', ago(i['touched_at'] as String?)].join(' · '),
                  onTap: () => showNote(context, store, i['id'] as String),
                )
              ),
          ]..sort((a, b) => b.$1.compareTo(a.$1));

          Widget head(String title, {int count = 0}) => Padding(
                padding: const EdgeInsets.fromLTRB(4, 20, 4, 8),
                child: Semantics(
                  header: true,
                  child: Text(count > 0 ? '$title · $count' : title, style: theme.textTheme.titleLarge),
                ),
              );
          Widget quiet(String text) => Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: Text(text, style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
              );

          return Scaffold(
            appBar: AppBar(title: Text(onMac ? 'Now' : 'All sessions'), actions: [
              // On the phone an icon: in words it reached over Back while the bar says "connecting", or with large text.
              if (!onMac)
                IconButton(tooltip: 'All builds', onPressed: () => go(TasksScreen(store: store)), icon: const Icon(Icons.folder_outlined))
              else
                TextButton(onPressed: () => go(TasksScreen(store: store)), child: const Text('All builds')),
              IconButton(tooltip: 'New task', onPressed: store.live ? () => newTask(context, store) : null, icon: const Icon(Icons.add)),
              ConnectionChip(store: store),
            ]),
            bottomNavigationBar: bottomBar,
            body: ListView(padding: const EdgeInsets.fromLTRB(12, 0, 12, 24), children: [
              head('Needs you', count: needs),
              if (needs == 0) quiet('Nothing needs you right now.'),
              for (final n in asked)
                NeedCard(
                  key: ValueKey('now-need-${n['id']}'),
                  store: store,
                  need: n,
                  header: InkWell(
                    onTap: () => task(n['task_id']),
                    child: Row(children: [
                      Expanded(child: Text('Claude needs you · ${projectLabel(n['project'] ?? store.tasks[n['task_id']]?['project'] ?? 'a task')}', style: theme.textTheme.labelLarge)),
                      const Icon(Icons.chevron_right, size: 18),
                    ]),
                  ),
                ),
              for (final a in approvals)
                ApprovalCard(
                  key: ValueKey('now-approval-${a['id']}'),
                  store: store,
                  approval: a,
                  header: InkWell(
                    onTap: () => openAsker(Navigator.of(context), store, a),
                    child: Row(children: [
                      Expanded(child: Text(askerTitle(store, a), style: theme.textTheme.titleSmall)),
                      const Text('Open'),
                      const Icon(Icons.chevron_right, size: 18),
                    ]),
                  ),
                ),
              for (final t in stuck)
                _Row(
                  icon: Icons.report_outlined,
                  title: plainFiles('${t['prompt']}'),
                  sub: [projectLabel(t['project']), statusLabel(t), 'open to answer'].join(' · '),
                  trailing: taskStatusIcon(t['status'] as String),
                  onTap: () => task(t['id']),
                ),
              for (final l in liveWaiting) LiveRow(store: store, session: l),
              if (word > 0)
                Card(
                  margin: spaced(context, const EdgeInsets.only(bottom: 8)),
                  color: theme.colorScheme.tertiaryContainer,
                  child: ListTile(
                    leading: const Icon(Icons.manage_search),
                    title: Text('$word investigated, waiting for your word'),
                    subtitle: const Text('Read what Claude found, then build the fix, answer its question, or leave it'),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => go(ActivitiesScreen(store: store, show: 'word')),
                  ),
                ),

              head('Working now', count: working),
              if (working == 0) quiet('Nothing running.') else AllInWindowsButton(store: store),
              for (final t in builds)
                _Row(
                  icon: Icons.play_circle_outline,
                  title: plainFiles('${t['prompt']}'),
                  sub: [projectLabel(t['project']), statusLabel(t), ?pauseContinues(t), if (usedLabel(t).isNotEmpty) usedLabel(t)].join(' · '),
                  windowKey: 'task:${t['id']}',
                  trailing: taskStatusIcon(t['status'] as String),
                  onTap: () => task(t['id']),
                  // Pause, continue or stop it (ADR 0047).
                  onHold: sessionActions(context, store, t),
                ),
              for (final a in investigating)
                _Row(
                  icon: Icons.manage_search,
                  title: '${a['title']}',
                  sub: ['Investigating', projectLabel(a['project']), 'reads the code, answers in its conversation'].join(' · '),
                  trailing: const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
                  windowKey: 'activity:${a['id']}',
                  onTap: () => go(ActivityScreen(store: store, id: a['id'] as String)),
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
                  onTap: () => go(ActivityScreen(store: store, id: a['id'] as String)),
                ),
              if (queued.length > 5)
                TextButton(
                  onPressed: () => go(ActivitiesScreen(store: store)),
                  child: Text('and ${queued.length - 5} more investigations in line'),
                ),
              for (final l in live) LiveRow(store: store, session: l),

              if (stopped.isNotEmpty)
                FoldedSection(
                  total: stopped.length,
                  builder: (open) => [
                    head('Stopped', count: stopped.length),
                    for (final t in open ? stopped : stopped.take(FoldedSection.first))
                      _Row(
                        icon: Icons.play_circle_outline,
                        title: plainFiles('${t['prompt']}'),
                        sub: [projectLabel(t['project']), statusLabel(t), ago(t['updated_at'] as String?), 'open to continue'].join(' · '),
                        trailing: taskStatusIcon('interrupted'),
                        onTap: () => task(t['id']),
                      ),
                  ],
                ),

              head('Recently finished'),
              if (finished.isEmpty) quiet('Nothing in the last week.'),
              for (final f in finished.take(40)) f.$2,
            ]),
          );
        },
      );
}

class _Row extends StatelessWidget {
  const _Row({required this.icon, required this.title, required this.sub, required this.onTap, this.trailing, this.note, this.failed = false, this.windowKey, this.onHold});
  final IconData icon;
  final String title, sub;
  final String? note;
  final bool failed;
  final Widget? trailing;
  /// On the Mac it can open in a window of its own.
  final String? windowKey;
  final VoidCallback onTap;
  /// Long press, or right click on the Mac.
  final VoidCallback? onHold;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final card = Card(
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
        onLongPress: onHold,
      ),
    );
    return onHold == null ? card : GestureDetector(onSecondaryTap: onHold, child: card);
  }
}
