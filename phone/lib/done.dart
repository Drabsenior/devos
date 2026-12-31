// The Done button (asked 2026-12-24: "a straightforward Done button … so it can be removed from the notes, and do a proper
// clean up"): on every open note, on a note's page and on a finished build. One tap: the note and its build leave the
// lists, reminders stop, and the Mac removes the build's copy. Only work that isn't merged yet makes it ask first.
import 'package:flutter/material.dart';

import 'busy.dart';
import 'screens.dart' show ChangesScreen;
import 'store.dart';

/// A task still in the lists: not merged or discarded, and not marked done.
bool taskOpen(Json t) => !const {'merged', 'discarded'}.contains(t['status']) && t['done_at'] == null;

/// A task you can mark done: its run is over, or it only waits for you.
bool canFinish(Json t) => t['done_at'] == null && const {'done', 'failed', 'interrupted', 'merged', 'needs_you', 'waiting_you'}.contains(t['status']);

/// Mark a note (or a build) done, asking about unmerged work. True once it's done.
Future<bool> markDone(BuildContext context, Store store, {String? note, String? task}) async {
  final m = ScaffoldMessenger.of(context);
  final what = note != null ? 'ideas/$note' : 'tasks/$task';
  void failed(Object e) => m.showSnackBar(SnackBar(content: Text(busyError(e))));
  try {
    var how = '';
    final ask = await store.finishWork(what);
    if (ask != null) {
      if (!context.mounted) return false;
      final picked = await showModalBottomSheet<String>(
        context: context,
        showDragHandle: true,
        isScrollControlled: true,
        builder: (_) => UnmergedSheet(ask: ask),
      );
      if (picked == null || !context.mounted) return false;
      if (picked == 'review') {
        Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChangesScreen(store: store, taskId: ask['task_id'] as String)));
        return false;
      }
      how = picked;
      await store.finishWork(what, how: how);
    }
    m.hideCurrentSnackBar();
    m.showSnackBar(SnackBar(
      content: Text(switch (how) {
        'merge' => 'Done, merged into ${ask!['base']}',
        'keep' => 'Done. The changes stay on ${ask!['branch']}',
        'discard' => 'Done, the changes are thrown away',
        _ => 'Done',
      }),
      // Thrown-away changes don't come back, so there's no Undo for them.
      action: how == 'discard' ? null : SnackBarAction(label: 'Undo', onPressed: () => store.undoWork(what).catchError(failed)),
    ));
    return true;
  } catch (e) {
    failed(e);
    return false;
  }
}

/// "Its changes aren't merged": what to do with them. Pops merge, keep, discard or review.
class UnmergedSheet extends StatelessWidget {
  const UnmergedSheet({super.key, required this.ask});
  final Json ask;

  Future<void> _discard(BuildContext context) async {
    final nav = Navigator.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Throw the changes away?'),
        content: Text("The build's copy and its branch ${ask['branch']} are deleted. This can't be undone."),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Theme.of(c).colorScheme.error, foregroundColor: Theme.of(c).colorScheme.onError),
            onPressed: () => Navigator.pop(c, true),
            child: const Text('Throw away'),
          ),
        ],
      ),
    );
    if (ok == true) nav.pop('discard');
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final files = (ask['files'] as num).toInt(), base = ask['base'];
    final clean = const {'fast-forward', 'clean'}.contains(ask['merge']);
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(8, 0, 8, 12),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 4),
            child: Text("This build isn't merged yet", style: theme.textTheme.titleLarge),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Text(
              clean
                  ? 'It changed $files file${files == 1 ? '' : 's'}. What should happen to them?'
                  : 'It changed $files file${files == 1 ? '' : 's'}, and they conflict with $base, so it can\'t be merged from here.',
              style: theme.textTheme.bodyMedium,
            ),
          ),
          if (clean)
            ListTile(
              leading: Icon(Icons.merge, color: theme.colorScheme.primary),
              title: Text('Merge into $base, then done'),
              onTap: () => Navigator.pop(context, 'merge'),
            ),
          ListTile(
            leading: const Icon(Icons.call_split),
            title: const Text('Done, keep the changes'),
            subtitle: Text('Not merged. They stay on the branch ${ask['branch']}'),
            onTap: () => Navigator.pop(context, 'keep'),
          ),
          ListTile(
            leading: Icon(Icons.delete_outline, color: theme.colorScheme.error),
            title: const Text('Done, throw the changes away'),
            onTap: () => _discard(context),
          ),
          ListTile(
            leading: const Icon(Icons.difference_outlined),
            title: const Text('Look at the changes first'),
            onTap: () => Navigator.pop(context, 'review'),
          ),
        ]),
      ),
    );
  }
}

/// The empty circle in front of an open note: tap it, and it's done.
class DoneTick extends StatelessWidget {
  const DoneTick({super.key, required this.store, required this.note, this.color});
  final Store store;
  final String note;
  final Color? color;

  @override
  Widget build(BuildContext context) => BusyIconButton(
        tooltip: 'Mark done',
        icon: Icon(Icons.radio_button_unchecked, color: color),
        onPressed: () => markDone(context, store, note: note),
      );
}

/// "Done" at the end of a finished build's row, or a built note's.
class DoneButton extends StatelessWidget {
  const DoneButton({super.key, required this.store, this.task, this.note});
  final Store store;
  final String? task, note;

  @override
  Widget build(BuildContext context) => BusyButton.tonal(
        style: FilledButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 14)),
        label: const Text('Done'),
        onPressed: () => markDone(context, store, note: note, task: task),
      );
}

String _size(num bytes) => bytes >= 1e9 ? '${(bytes / 1e9).toStringAsFixed(1)} GB' : '${(bytes / 1e6).round()} MB';

/// In the Mac's sheet: what the automatic cleanup freed, the copies of builds still on the Mac and why each stays.
class CleanupCard extends StatefulWidget {
  const CleanupCard({super.key, required this.load});
  final Future<Json> Function({bool now}) load;
  @override
  State<CleanupCard> createState() => _CleanupCardState();
}

class _CleanupCardState extends State<CleanupCard> {
  Json? _c;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load().catchError((Object e) {
      if (mounted) setState(() => _error = busyError(e));
    });
  }

  Future<void> _load({bool now = false}) async {
    final c = await widget.load(now: now);
    if (!mounted) return;
    setState(() {
      _c = c;
      _error = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final small = Theme.of(context).textTheme.bodySmall;
    final c = _c;
    final copies = (c?['copies'] as List? ?? const []).cast<Json>();
    final freed = (c?['total_bytes'] as num?) ?? 0;
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      shape: const Border(),
      expandedCrossAxisAlignment: CrossAxisAlignment.start,
      leading: const Icon(Icons.cleaning_services_outlined),
      title: const Text('Cleanup'),
      subtitle: Text(_error ??
          (c == null
              ? 'Looking…'
              : [
                  copies.isEmpty ? 'No build copies on the Mac' : '${copies.length} build cop${copies.length == 1 ? 'y' : 'ies'}, ${_size(c['bytes'] as num)}',
                  if (freed > 0) '${_size(freed)} freed so far',
                ].join(' · '))),
      children: [
        Text(
          'DevOS removes the copy of a build by itself once it\'s merged or done, or after ${c?['copy_days'] ?? 3} quiet days. '
          'Changes that aren\'t merged stay on their branch, and the copy comes back when you follow up.',
          style: small,
        ),
        for (final i in copies)
          ListTile(
            dense: true,
            contentPadding: EdgeInsets.zero,
            title: Text('${i['title']}', maxLines: 1, overflow: TextOverflow.ellipsis),
            subtitle: Text('${i['project']} · ${i['what'] == 'remove' ? 'goes with the next cleanup' : i['why']}'),
            trailing: Text(_size(i['bytes'] as num), style: small),
          ),
        BusyButton.outlined(icon: Icons.cleaning_services_outlined, label: const Text('Clean up now'), onPressed: c == null ? null : () => _load(now: true)),
        const SizedBox(height: 8),
      ],
    );
  }
}
