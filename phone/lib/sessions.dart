// Sessions, the first thing on Home (asked 2026-12-29: "up here just what I'm currently working … current session I started,
// current session that ended … if there is something I want to continue with I can find it right away up there"): what's going
// on now, all of it, waiting for you first; then what ended, newest first, whatever became of it. Each says in one coloured
// word where it stands and opens where you carry on. It replaced "Active" and "Recent", which were further down.
import 'dart:convert';

import 'package:flutter/material.dart';

import 'files.dart' show plainFiles;
import 'activities_screen.dart';
import 'batch_screen.dart' show inRunningBatch;
import 'busy.dart';
import 'folded.dart';
import 'ideas_screen.dart' show inDone, projectLabel;
import 'jobs_screen.dart' show JobsScreen, investigationQueue, jobOrder;
import 'live_screen.dart';
import 'look.dart';
import 'note_screen.dart' show showNote;
import 'prompts_screen.dart' show ProjectPromptsScreen, ago;
import 'screens.dart' show TaskScreen, followUpWaits, pauseContinues, pausedUnstarted, pausing, statusLabel, taskStatusIcon, waitsForRoom;
import 'store.dart';
import 'done.dart';

/// All the tokens in a task's `tokens` ({model: {in, out, cache_read, cache_write}}); a task row carries it as JSON text.
int tokenCount(Object? tokens) {
  final t = tokens is String ? jsonDecode(tokens) : tokens;
  if (t is! Map) return 0;
  return t.values.fold(0, (n, m) => n + (m as Map).values.fold<int>(0, (a, b) => a + (b as num).toInt()));
}

/// "950 tokens", "12k tokens", "2.3M tokens". Empty: not known (yet).
String tokenLabel(int n) => n <= 0
    ? ''
    : n < 1000
        ? '$n tokens'
        : n < 999500
            ? '${(n / 1000).toStringAsFixed(n < 9950 ? 1 : 0)}k tokens'
            : '${(n / 1000000).toStringAsFixed(1)}M tokens';

/// What Claude used for it. Tokens, not dollars: a subscription isn't billed per token (asked 2026-12-29).
String usedLabel(Json t) => tokenLabel(tokenCount(t['tokens']));

/// Built on its own branch, and not merged.
bool notMerged(Json t) => t['status'] == 'done' && t['worktree'] != null;

/// Where a build stands, in a word or three, and its colour.
(String, Color) sessionWord(BuildContext context, Json t) {
  final c = Theme.of(context).colorScheme, dark = c.brightness == Brightness.dark;
  final green = dark ? Colors.green.shade300 : Colors.green.shade800, amber = dark ? Colors.amber.shade300 : Colors.orange.shade900;
  if (pausing(t)) return ('Pausing after this step', amber);
  return switch (t['status']) {
    'waiting_approval' || 'waiting_you' || 'needs_you' => ('Needs you', amber),
    'running' => ('Running', c.primary),
    'paused' => ('Paused', c.onSurfaceVariant),
    'done' => (notMerged(t) ? 'Finished, not merged' : 'Finished', green),
    'merged' => ('Merged', green),
    'interrupted' => ('Stopped', amber),
    'failed' => (statusLabel(t), c.error),
    _ => (statusLabel(t), c.onSurfaceVariant),
  };
}

/// What holding a build's row does (asked 2026-12-31: "if I long press one of the sessions … pause and stop", ADR 0047).
/// Null when it has nothing to pause or stop: then holding does nothing.
VoidCallback? sessionActions(BuildContext context, Store store, Json t) {
  final id = t['id'] as String, status = t['status'];
  final paused = status == 'paused', unstarted = pausedUnstarted(t), inLine = waitsForRoom(t);
  if (!paused && !inLine && !const ['running', 'waiting_approval', 'paused_offline'].contains(status)) return null;
  return () async {
    final messenger = ScaffoldMessenger.of(context);
    Widget choice(BuildContext sheet, IconData icon, String title, String? sub, Future<void> Function() go) => ListTile(
          leading: Icon(icon),
          title: Text(title),
          subtitle: sub == null ? null : Text(sub),
          onTap: () => Navigator.pop(sheet, go),
        );
    final go = await showModalBottomSheet<Future<void> Function()>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (sheet) => SafeArea(
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Text(plainFiles('${t['prompt']}'), maxLines: 2, overflow: TextOverflow.ellipsis, style: Theme.of(sheet).textTheme.titleSmall),
            ),
            if (paused)
              choice(sheet, Icons.play_arrow, 'Continue', 'From where it left off', () => store.resume(id))
            else if (pausing(t))
              choice(sheet, Icons.play_arrow, 'Keep going', "Don't pause after all", () => store.resume(id))
            else
              choice(sheet, Icons.pause, 'Pause', status == 'running' || status == 'waiting_approval'
                  ? 'Stops after the current step. Continue it later, or it goes on when your session resets.'
                  : 'Continue it later, or it goes on when your session resets.', () => store.pause(id)),
            // One that hasn't started is taken out of the line, as on its page.
            if (inLine || unstarted)
              choice(sheet, Icons.close, followUpWaits(t) ? "Don't send" : 'Remove', null, () => inLine ? store.finish(id, 'discard') : store.stop(id))
            else
              choice(sheet, Icons.stop, 'Stop', 'Its changes are kept', () => store.stop(id)),
          ]),
        ),
      ),
    );
    if (go == null) return;
    try {
      await go();
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(busyError(e))));
    }
  };
}

class SessionRow extends StatelessWidget {
  const SessionRow({super.key, required this.leading, required this.title, required this.word, required this.color, required this.about, required this.onTap, this.trailing, this.onHold});
  final Widget leading;
  final String title, word;
  final Color color;
  /// Project, when, what it used.
  final List<String> about;
  final VoidCallback onTap;
  final Widget? trailing;
  /// Long press, or right click on the Mac.
  final VoidCallback? onHold;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final card = Card(
      margin: spaced(context, const EdgeInsets.only(bottom: 8)),
      child: ListTile(
        contentPadding: const EdgeInsets.fromLTRB(16, 2, 12, 2),
        minLeadingWidth: 24,
        leading: SizedBox(width: 24, child: Center(child: leading)),
        title: Text(title, maxLines: 2, overflow: TextOverflow.ellipsis),
        subtitle: Text.rich(
          TextSpan(children: [
            TextSpan(text: word, style: TextStyle(color: color, fontWeight: FontWeight.w600)),
            for (final a in about.where((a) => a.isNotEmpty)) TextSpan(text: ' · $a'),
          ]),
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: theme.textTheme.bodySmall,
        ),
        trailing: trailing ?? const Icon(Icons.chevron_right),
        onTap: onTap,
        onLongPress: onHold,
      ),
    );
    return onHold == null ? card : GestureDetector(onSecondaryTap: onHold, child: card);
  }
}

class SessionsSection extends StatelessWidget {
  const SessionsSection({super.key, required this.store, this.goingOnly = false});
  final Store store;
  /// Only what's going on now, as "Ongoing tasks" on the Mac's Overview: a running batch's builds too.
  final bool goingOnly;

  /// Ended ones shown before "Show more", and in all.
  static const first = 4, most = 20;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), scheme = theme.colorScheme;
    void go(Widget w) => Navigator.push(context, MaterialPageRoute(builder: (_) => w));
    final now = DateTime.now();
    bool within(Object? iso, Duration d) {
      final t = iso is String ? DateTime.tryParse(iso)?.toLocal() : null;
      return t != null && now.difference(t) < d;
    }

    Widget task(Json t) {
      final (word, color) = sessionWord(context, t);
      final going = jobOrder.contains(t['status']);
      // A Stop on its way to the Mac says so here too.
      final stopping = store.stopState.containsKey(t['id']);
      return SessionRow(
        key: ValueKey('session-${t['id']}'),
        leading: taskStatusIcon(t['status'] as String),
        title: plainFiles('${t['prompt']}'),
        word: stopping ? 'Stopping…' : word,
        color: color,
        about: [if (!going) ago((t['updated_at'] ?? t['created_at']) as String?), projectLabel(t['project']), pauseContinues(t) ?? '', usedLabel(t), if (t['status'] == 'interrupted') 'open to continue'],
        onTap: () => go(TaskScreen(store: store, taskId: t['id'] as String)),
        onHold: sessionActions(context, store, t),
        // Finished with: one tap takes it out of the lists (done.dart). Paused: one tap continues it.
        trailing: t['status'] == 'paused'
            ? BusyIconButton(tooltip: 'Continue', icon: const Icon(Icons.play_arrow), onPressed: () => store.resume(t['id'] as String))
            : !going && canFinish(t) ? DoneButton(store: store, task: t['id'] as String) : null,
      );
    }

    // A running batch's builds are in its own card.
    final builds = store.sortedTasks.where((t) => t['done_at'] == null && jobOrder.contains(t['status']) && (goingOnly || !inRunningBatch(store, t['id'] as String))).toList()
      ..sort((a, b) => jobOrder.indexOf(a['status'] as String).compareTo(jobOrder.indexOf(b['status'] as String)));
    final investigating = store.activities.values.where((a) => a['investigate'] == 'running').toList(), inLine = investigationQueue(store);
    final word = store.activities.values.where(waitsForWord).length;
    final live = store.liveSessions.where(liveActive).toList();
    final going = <Widget>[
      for (final t in builds) task(t),
      for (final l in live) LiveRow(store: store, session: l),
      for (final a in investigating)
        SessionRow(
          leading: const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
          title: '${a['title']}',
          word: 'Investigating',
          color: scheme.primary,
          about: [projectLabel(a['project']), if (inLine.isNotEmpty) '${inLine.length} more in line'],
          onTap: () => go(ActivityScreen(store: store, id: a['id'] as String)),
        ),
      if (investigating.isEmpty && inLine.isNotEmpty)
        SessionRow(
          leading: const Icon(Icons.hourglass_top),
          title: '${inLine.first['title']}',
          word: 'Investigation in line',
          color: scheme.onSurfaceVariant,
          about: [if (inLine.length > 1) '${inLine.length - 1} more after it'],
          onTap: () => go(JobsScreen(store: store)),
        ),
      if (word > 0)
        SessionRow(
          leading: Icon(Icons.mark_chat_unread_outlined, color: scheme.primary),
          title: '$word investigated, waiting for your word',
          word: 'Needs you',
          color: sessionWord(context, const {'status': 'needs_you'}).$2,
          about: const ['read what Claude found, then build, answer or leave it'],
          onTap: () => go(ActivitiesScreen(store: store, show: 'word')),
        ),
    ];

    // Newest first, whatever became of it.
    final open = {for (final l in store.liveSessions) l['id']};
    final closed = (store.recentSessions ?? const <Json>[]).where((s) => !open.contains(s['id'])).toList();
    final folders = {for (final l in store.liveSessions) '${l['folder']}'.split('/').last, for (final s in closed) '${s['project']}'};
    final ended = <(String, Widget Function())>[
      for (final t in store.tasks.values)
        if (t['done_at'] == null && !jobOrder.contains(t['status']) && t['status'] != 'discarded') ('${t['updated_at'] ?? t['created_at']}', () => task(t)),
      for (final l in store.liveSessions)
        if (!liveActive(l)) ('${l['last_at']}', () => LiveRow(store: store, session: l)),
      // Closed on the Mac: it stays here (asked 2026-12-24: "even finished, the session should be shown").
      for (final s in closed)
        (
          '${s['last_at']}',
          () => SessionRow(
                leading: Icon(s['where'] == 'Editor' ? Icons.code : Icons.terminal, color: scheme.primary),
                title: '${s['title'] ?? 'Claude Code session'}',
                word: 'Closed',
                color: scheme.onSurfaceVariant,
                about: [ago(s['last_at'] as String?), projectLabel(s['project'])],
                onTap: () => go(LiveSessionScreen(store: store, id: s['id'] as String, title: s['title'] as String?)),
              )
        ),
      for (final a in store.activities.values)
        if (a['chat_id'] != null && a['investigate'] != 'running' && a['investigate'] != 'queued')
          (
            '${a['investigated_at'] ?? a['updated_at']}',
            () => SessionRow(
                  leading: Icon(const ['done', 'failed'].contains(a['investigate']) ? Icons.manage_search : Icons.inbox_outlined, color: scheme.primary),
                  title: '${a['title']}',
                  word: activityState(a),
                  color: a['investigate'] == 'failed' ? scheme.error : scheme.onSurfaceVariant,
                  about: [ago((a['investigated_at'] ?? a['updated_at']) as String?), projectLabel(a['project'])],
                  onTap: () => go(ActivityScreen(store: store, id: a['id'] as String)),
                )
          ),
      for (final i in store.ideas.values)
        // One with a build is listed as that build.
        if (i['chat_id'] != null && !inDone(i) && !store.tasks.containsKey(i['task_id']))
          (
            '${i['touched_at']}',
            () => SessionRow(
                  leading: Icon(Icons.forum_outlined, color: scheme.primary),
                  title: '${i['title']}',
                  word: 'Conversation',
                  color: scheme.onSurfaceVariant,
                  about: [ago(i['touched_at'] as String?), projectLabel(i['project'])],
                  onTap: () => showNote(context, store, i['id'] as String),
                )
          ),
      // Projects you used Claude Code in on the Mac today, unless one of their sessions is listed.
      for (final p in (store.promptProjects ?? const <Json>[]).where((p) => within(p['last_at'], const Duration(hours: 12)) && !folders.contains(p['name'])).take(2))
        (
          '${p['last_at']}',
          () => SessionRow(
                leading: Icon(Icons.terminal, color: scheme.primary),
                title: '${p['last_text']}',
                word: 'On the Mac',
                color: scheme.onSurfaceVariant,
                about: [ago(p['last_at'] as String?), '${p['name']}'],
                onTap: () => go(ProjectPromptsScreen(store: store, project: p['name'] as String)),
              )
        ),
    ]..sort((a, b) => b.$1.compareTo(a.$1));
    final rows = ended.take(most).toList();

    Widget head(String t) => Padding(
          padding: const EdgeInsets.fromLTRB(4, 4, 4, 6),
          child: Text(t, style: theme.textTheme.titleSmall?.copyWith(color: scheme.onSurfaceVariant)),
        );
    if (goingOnly) {
      return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        SectionHead('Ongoing tasks', n: going.length, trailing: headLink('See all', () => go(JobsScreen(store: store)))),
        if (going.isEmpty) head('Nothing is running.'),
        ...going,
      ]);
    }
    return FoldedSection(
      total: rows.length,
      limit: first,
      builder: (open) => [
        SizedBox(height: 16 * LookSizes.of(context).spacing),
        Semantics(
          container: true,
          child: Row(children: [
            Text('Sessions', style: theme.textTheme.titleLarge),
            headLink('See all', () => go(JobsScreen(store: store))),
          ]),
        ),
        if (going.isNotEmpty) head('Going on now · ${going.length}'),
        ...going,
        if (going.isEmpty && rows.isEmpty) head('Nothing yet. What you start shows here, and stays when it ends.'),
        if (going.isEmpty && rows.isNotEmpty) head('Nothing is running. Last ones:'),
        if (going.isNotEmpty && rows.isNotEmpty) head('Ended'),
        for (final r in open ? rows : rows.take(first)) r.$2(),
      ],
    );
  }
}
