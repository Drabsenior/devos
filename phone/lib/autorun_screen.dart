import 'package:flutter/material.dart';

import 'inbox_screen.dart' show showError;
import 'screens.dart';
import 'store.dart';

/// Automatic runs (milestone 7): tasks you put in this list start by themselves when your plan has allowance left
/// that would otherwise go unused (by default in the last day before the weekly reset; optionally the last hour of each
/// 5-hour window). One at a time. They never push, deploy or publish, and their work waits for you to review.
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
  final hm = '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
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
        final waiting = ((a?['waiting'] as List?) ?? const []).cast<Json>();
        final running = a?['running'] as Json?;
        final queued = store.sortedTasks.where((t) => t['status'] == 'queued' && t['auto_run'] != 1).toList();
        return Scaffold(
          appBar: AppBar(
            title: const Text('Automatic runs'),
            actions: [ConnectionChip(store: store)],
          ),
          body: a == null
              ? const Center(child: CircularProgressIndicator())
              : ListView(
                  padding: const EdgeInsets.fromLTRB(12, 8, 12, 24),
                  children: [
                    if (_busy) const LinearProgressIndicator(),
                    Card(
                      child: Column(
                        children: [
                          SwitchListTile(
                            title: const Text('Before the weekly usage resets'),
                            subtitle: const Text('In the last day before your week resets, if it is under 90% used.'),
                            value: s['week'] == true,
                            onChanged: (v) => _do(() => store.setAutorunSettings({'week': v})),
                          ),
                          SwitchListTile(
                            title: const Text('Before each 5-hour window resets'),
                            subtitle: const Text('In the last hour of a 5-hour window, if it is under 80% used.'),
                            value: s['five_hour'] == true,
                            onChanged: (v) => _do(() => store.setAutorunSettings({'five_hour': v})),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 8),
                    ListTile(
                      leading: Icon(
                        d['go'] == true || running != null ? Icons.play_circle : Icons.schedule,
                        color: theme.colorScheme.primary,
                      ),
                      title: Text(
                        running != null
                            ? 'Running now'
                            : d['go'] == true
                            ? 'Can run now'
                            : d['opens_at'] != null
                            ? 'Next chance: ${whenText(d['opens_at'] as String?)}'
                            : 'Not now',
                      ),
                      subtitle: Text(d['why'] as String? ?? ''),
                    ),
                    if (running != null) _TaskRow(store: store, t: running, trailing: const Icon(Icons.chevron_right)),
                    const SizedBox(height: 8),
                    Text('Waiting to run (${waiting.length})', style: theme.textTheme.titleMedium),
                    if (waiting.isEmpty)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 8),
                        child: Text(
                          'Nothing yet. Add a queued task below, or open a note and tap "Run before usage resets".',
                          style: theme.textTheme.bodySmall,
                        ),
                      ),
                    for (final t in waiting)
                      _TaskRow(
                        store: store,
                        t: t,
                        trailing: IconButton(
                          tooltip: 'Take it out of the list',
                          icon: const Icon(Icons.remove_circle_outline),
                          onPressed: () => _do(() => store.setTaskAutoRun(t['id'] as String, false)),
                        ),
                      ),
                    if (queued.isNotEmpty) ...[
                      const SizedBox(height: 12),
                      Text('Other queued tasks', style: theme.textTheme.titleMedium),
                      for (final t in queued)
                        _TaskRow(
                          store: store,
                          t: t,
                          trailing: TextButton(
                            onPressed: () => _do(() => store.setTaskAutoRun(t['id'] as String, true)),
                            child: const Text('Add'),
                          ),
                        ),
                    ],
                    const SizedBox(height: 16),
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Icon(Icons.shield_outlined, size: 18, color: theme.colorScheme.primary),
                        const SizedBox(width: 8),
                        Expanded(child: Text(a['rules'] as String? ?? '', style: theme.textTheme.bodySmall)),
                      ],
                    ),
                  ],
                ),
        );
      },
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
    title: Text(t['prompt'] as String, maxLines: 2, overflow: TextOverflow.ellipsis),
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
