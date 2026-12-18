// A build that belongs to an activity or a note leads back to its conversation (the one page where chat and build
// share a timeline: session.dart), however you got to the build: Home, a notification, the task list.
import 'package:flutter/material.dart';

import 'activities_screen.dart' show ActivityScreen;
import 'note_screen.dart' show NoteScreen;
import 'store.dart';

/// The conversation that goes with a build: its activity, else its note.
({String? activityId, String? ideaId}) chatOf(Store store, String taskId) {
  final a = store.activities.values.where((x) => x['task_id'] == taskId).firstOrNull;
  if (a != null) return (activityId: a['id'] as String, ideaId: null);
  final i = store.ideas.values.where((x) => x['task_id'] == taskId).firstOrNull;
  return (activityId: null, ideaId: i?['id'] as String?);
}

/// On a build's own page: the way back to its conversation (the activity or note page, where chat and build are one
/// timeline). Null when the build has no conversation.
PreferredSizeWidget? chatBuildBar(BuildContext context, Store store, {required bool onBuild, String? taskId, String? activityId, String? ideaId}) {
  if (!onBuild || taskId == null) return null;
  final c = chatOf(store, taskId);
  if (c.activityId == null && c.ideaId == null) return null;
  return PreferredSize(
    preferredSize: const Size.fromHeight(48),
    child: Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      child: FilledButton.tonalIcon(
        onPressed: () => Navigator.of(context).pushReplacement(MaterialPageRoute(
            builder: (_) => c.activityId != null ? ActivityScreen(store: store, id: c.activityId!) : NoteScreen(store: store, ideaId: c.ideaId))),
        icon: const Icon(Icons.forum_outlined, size: 18),
        label: const Text('Open the conversation'),
      ),
    ),
  );
}
