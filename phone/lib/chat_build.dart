// Chat | Build (asked 2026-12-18): an activity or a note that has a build is two pages, the conversation and the build's
// live work. A switch at the top of both goes from one to the other in place (the page is swapped, so Back still
// leads where you came from), however you got there: Home, a notification, the task list.
import 'package:flutter/material.dart';

import 'activities_screen.dart' show ActivityScreen;
import 'note_screen.dart' show NoteScreen;
import 'screens.dart' show TaskScreen;
import 'store.dart';

/// The conversation that goes with a build: its activity, else its note.
({String? activityId, String? ideaId}) chatOf(Store store, String taskId) {
  final a = store.activities.values.where((x) => x['task_id'] == taskId).firstOrNull;
  if (a != null) return (activityId: a['id'] as String, ideaId: null);
  final i = store.ideas.values.where((x) => x['task_id'] == taskId).firstOrNull;
  return (activityId: null, ideaId: i?['id'] as String?);
}

/// The bar under the title, or null when there's nothing to switch to.
PreferredSizeWidget? chatBuildBar(BuildContext context, Store store, {required bool onBuild, String? taskId, String? activityId, String? ideaId}) {
  if (onBuild) {
    if (taskId == null) return null;
    final c = chatOf(store, taskId);
    if (c.activityId == null && c.ideaId == null) return null;
    activityId = c.activityId;
    ideaId = c.ideaId;
  } else {
    final Json? owner = activityId != null ? store.activities[activityId] : store.ideas[ideaId];
    taskId = owner == null ? null : owner['task_id'] as String?;
    if (taskId == null) return null;
  }
  void go(Widget page) => Navigator.of(context).pushReplacement(PageRouteBuilder(
        pageBuilder: (_, _, _) => page,
        transitionDuration: const Duration(milliseconds: 180),
        transitionsBuilder: (_, anim, _, child) => FadeTransition(opacity: anim, child: child),
      ));
  final running = const ['running', 'waiting_approval', 'queued', 'paused_offline'].contains(store.tasks[taskId]?['status']);
  return PreferredSize(
    preferredSize: const Size.fromHeight(52),
    child: Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      child: SegmentedButton<bool>(
        showSelectedIcon: false,
        segments: [
          const ButtonSegment(value: false, icon: Icon(Icons.forum_outlined, size: 18), label: Text('Chat')),
          ButtonSegment(
            value: true,
            icon: running ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.build_outlined, size: 18),
            label: Text(store.pending(taskId).isNotEmpty ? 'Build · needs you' : 'Build'),
          ),
        ],
        selected: {onBuild},
        onSelectionChanged: (v) {
          if (v.first == onBuild) return;
          if (v.first) {
            go(TaskScreen(store: store, taskId: taskId!));
          } else if (activityId != null) {
            go(ActivityScreen(store: store, id: activityId));
          } else {
            go(NoteScreen(store: store, ideaId: ideaId));
          }
        },
      ),
    ),
  );
}
