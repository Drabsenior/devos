import 'package:flutter/material.dart';

import 'clock.dart';
import 'busy.dart';
import 'files.dart' show plainFiles;
import 'ideas_screen.dart' show addedLabel, byRecent, lastActive, urgencyColor, urgencyLabels;
import 'inbox_screen.dart' show showError;
import 'note_screen.dart' show pickAutoList;
import 'screens.dart';
import 'store.dart';

/// Automatic runs: two lists you fill. "When the session resets": as soon as your 5-hour session has room (tasks cut
/// off by the limit join it by themselves). "Before usage resets": allowance that would otherwise go unused. Any
/// unfinished task or open note can go in. One at a time; never pushes, deploys or publishes; work waits for review.
class AutoRunScreen extends StatefulWidget {
  const AutoRunScreen({super.key, required this.store});
  final Store store;
  @override
  State<AutoRunScreen> createState() => _AutoRunScreenState();
}

String whenText(String? iso) {
  final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  if (t == null) return '';
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  final hm = clock(t);
  final d = t.difference(DateTime.now());
  if (d.inHours < 20 && t.day == DateTime.now().day) return 'today $hm';
  return '${days[t.weekday - 1]} $hm';
}

class _AutoRunScreenState extends State<AutoRunScreen> {
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    widget.store.refreshAutorun().catchError((_) {});
  }

  Future<void> _do(Future<void> Function() f) async {
    setState(() => _busy = true);
    try {
      await f();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Add an unfinished task or an open note to a list.
  Future<void> _add() async {
    final store = widget.store;
    final picked = await showModalBottomSheet<(String, String)>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _AddSheet(store: store),
    );
    if (picked == null || !mounted) return;
    final (kind, id) = picked;
    final when = await pickAutoList(context);
    if (when == null) return;
    await _do(() async {
      if (kind == 'task') {
        await store.setTaskAutoRun(id, true, when: when);
      } else {
        await store.ideaToTask(id, queue: true, auto: true, when: when);
        await store.refreshAutorun();
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store,
      builder: (context, _) {
        final store = widget.store;
        final a = store.autorun;
        final theme = Theme.of(context);
        final s = (a?['settings'] as Json?) ?? const {};
        final d = (a?['decision'] as Json?) ?? const {};
        final rd = (a?['reset_decision'] as Json?) ?? const {};
        final waiting = ((a?['waiting'] as List?) ?? const []).cast<Json>();
        final onReset = waiting.where((t) => t['auto_when'] == 'reset').toList();
        final leftover = waiting.where((t) => t['auto_when'] != 'reset').toList();
        final running = a?['running'] as Json?;
        String next(Json dec) => dec['go'] == true
            ? 'Can run now'
            : dec['opens_at'] != null
            ? 'Next: ${whenText(dec['opens_at'] as String?)}'
            : 'Not now';
        Widget row(Json t) => _TaskRow(
          store: store,
          t: t,
          trailing: BusyIconButton(
            tooltip: 'Take it out of the list',
            icon: const Icon(Icons.remove_circle_outline),
            onPressed: () => _do(() => store.setTaskAutoRun(t['id'] as String, false)),
          ),
        );
        return Scaffold(
          appBar: AppBar(title: const Text('Automatic runs'), actions: [ConnectionChip(store: store)]),
          floatingActionButton: a == null
              ? null
              : FloatingActionButton.extended(onPressed: _busy ? null : _add, icon: const Icon(Icons.add), label: const Text('Add')),
          body: a == null
              ? const Center(child: CircularProgressIndicator())
              : ListView(
                  padding: const EdgeInsets.fromLTRB(12, 8, 12, 96),
                  children: [
                    if (_busy) const LinearProgressIndicator(),
                    if (running != null) ...[
                      Text('Running now', style: theme.textTheme.titleMedium),
                      _TaskRow(store: store, t: running, trailing: const Icon(Icons.chevron_right)),
                      const SizedBox(height: 8),
                    ],
                    Card(
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Row(children: [
                            Icon(Icons.restart_alt, color: theme.colorScheme.primary),
                            const SizedBox(width: 8),
                            Expanded(child: Text('When the session resets (${onReset.length})', style: theme.textTheme.titleMedium)),
                          ]),
                          Padding(
                            padding: const EdgeInsets.only(top: 4, right: 8),
                            child: Text('${next(rd)}. ${rd['why'] ?? ''}', style: theme.textTheme.bodySmall),
                          ),
                          if (onReset.isEmpty)
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 8),
                              child: Text('Tasks you can\'t wait for: they start as soon as your session has room.', style: theme.textTheme.bodySmall),
                            ),
                          for (final t in onReset) row(t),
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('Continue tasks stopped by the limit'),
                            subtitle: const Text('A task cut off by your session limit joins this list by itself.'),
                            value: s['after_limit'] != false,
                            onChanged: (v) => _do(() => store.setAutorunSettings({'after_limit': v})),
                          ),
                        ]),
                      ),
                    ),
                    const SizedBox(height: 8),
                    Card(
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Row(children: [
                            Icon(Icons.hourglass_bottom, color: theme.colorScheme.primary),
                            const SizedBox(width: 8),
                            Expanded(child: Text('Before usage resets (${leftover.length})', style: theme.textTheme.titleMedium)),
                          ]),
                          Padding(
                            padding: const EdgeInsets.only(top: 4, right: 8),
                            child: Text('${next(d)}. ${d['why'] ?? ''}', style: theme.textTheme.bodySmall),
                          ),
                          if (leftover.isEmpty)
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 8),
                              child: Text('Uses allowance that would otherwise go unused.', style: theme.textTheme.bodySmall),
                            ),
                          for (final t in leftover) row(t),
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('Last day before the week resets'),
                            subtitle: const Text('If the week is under 90% used.'),
                            value: s['week'] == true,
                            onChanged: (v) => _do(() => store.setAutorunSettings({'week': v})),
                          ),
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('Last hour of each 5-hour session'),
                            subtitle: const Text('If the session is under 80% used.'),
                            value: s['five_hour'] == true,
                            onChanged: (v) => _do(() => store.setAutorunSettings({'five_hour': v})),
                          ),
                        ]),
                      ),
                    ),
                    const SizedBox(height: 16),
                    Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Icon(Icons.shield_outlined, size: 18, color: theme.colorScheme.primary),
                      const SizedBox(width: 8),
                      Expanded(child: Text(a['rules'] as String? ?? '', style: theme.textTheme.bodySmall)),
                    ]),
                  ],
                ),
        );
      },
    );
  }
}

/// Pick something not done yet: a task that is queued, stopped or failed, or an open note in a project with code.
class _AddSheet extends StatelessWidget {
  const _AddSheet({required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    const unfinished = {'queued', 'interrupted', 'failed', 'needs_you'};
    final tasks = store.sortedTasks
        .where((t) => t['done_at'] == null && unfinished.contains(t['status']) && t['auto_run'] != 1 && !waitsForRoom(t) && (t['status'] == 'queued' || t['session_id'] != null))
        .toList();
    final notes = store.ideas.values.where((i) => i['status'] == 'idea' && i['has_code'] == true).toList()
      ..sort(byRecent);
    String taskState(Json t) => switch (t['status']) {
      'queued' => 'queued',
      'interrupted' => 'stopped, continues where it left off',
      'needs_you' => 'paused, continues where it left off',
      _ => 'failed, continues where it left off',
    };
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.7,
      maxChildSize: 0.92,
      builder: (context, scroll) => ListView(
        controller: scroll,
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
        children: [
          Text('Add to an automatic run', style: theme.textTheme.titleLarge),
          const SizedBox(height: 12),
          Text('Tasks not done (${tasks.length})', style: theme.textTheme.titleSmall),
          if (tasks.isEmpty) Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text('None.', style: theme.textTheme.bodySmall)),
          for (final t in tasks)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.task_alt),
              title: Text(plainFiles(t['prompt'] as String), maxLines: 2, overflow: TextOverflow.ellipsis),
              subtitle: Text('${t['project']} · ${taskState(t)}'),
              onTap: () => Navigator.pop(context, ('task', t['id'] as String)),
            ),
          const SizedBox(height: 12),
          Text('Open notes (${notes.length})', style: theme.textTheme.titleSmall),
          if (notes.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text('None in projects DevOS has code for.', style: theme.textTheme.bodySmall),
            ),
          for (final n in notes)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: CircleAvatar(radius: 6, backgroundColor: urgencyColor(n['urgency'] as String?)),
              minLeadingWidth: 12,
              title: Text(n['title'] as String, maxLines: 2, overflow: TextOverflow.ellipsis),
              subtitle: Text([addedLabel(lastActive(n)), '${n['project']}', urgencyLabels[n['urgency']] ?? '', 'becomes a task'].where((x) => x.isNotEmpty).join(' · ')),
              onTap: () => Navigator.pop(context, ('note', n['id'] as String)),
            ),
        ],
      ),
    );
  }
}

class _TaskRow extends StatelessWidget {
  const _TaskRow({required this.store, required this.t, required this.trailing});
  final Store store;
  final Json t;
  final Widget trailing;

  @override
  Widget build(BuildContext context) => ListTile(
    contentPadding: EdgeInsets.zero,
    title: Text(plainFiles(t['prompt'] as String), maxLines: 2, overflow: TextOverflow.ellipsis),
    subtitle: Text(t['project'] as String),
    trailing: trailing,
    onTap: () => Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => TaskScreen(store: store, taskId: t['id'] as String),
      ),
    ),
  );
}
