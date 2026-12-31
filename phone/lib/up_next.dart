// Up next (ADR 0033; asked by voice: "while it's building, I wanna record and queue my next chain of thoughts … so when it's
// finished, it's gonna build it, the next one"): what waits on the Mac to be done after a build, in order. The Mac starts
// each one by itself; when the build didn't finish they wait, and this says why.
import 'dart:convert';

import 'package:flutter/material.dart';

import 'busy.dart';
import 'files.dart';
import 'store.dart';

class UpNext extends StatelessWidget {
  const UpNext({super.key, required this.store, required this.task, this.brief = false});
  final Store store;
  final Json task;
  /// Only the heading: the keyboard is up.
  final bool brief;

  Future<void> _remove(BuildContext context, Json n) async {
    final sure = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Remove this?'),
        content: SingleChildScrollView(child: Text(plainFiles('${n['text']}'))),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Remove')),
        ],
      ),
    );
    if (sure == true) await store.actOnNext(task['id'] as String, n['id'] as String, 'remove');
  }

  void _read(BuildContext context, Json n) => showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Up next'),
          content: SingleChildScrollView(child: SelectableText(plainFiles('${n['text']}'))),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Close'))],
        ),
      );

  @override
  Widget build(BuildContext context) {
    final raw = task['up_next'];
    if (raw is! String) return const SizedBox.shrink();
    final up = jsonDecode(raw) as Json, items = List<Json>.from(up['items'] as List), held = up['held'] as String?;
    if (items.isEmpty) return const SizedBox.shrink();
    final theme = Theme.of(context), id = task['id'] as String;
    final idle = store.background[id]?.isNotEmpty == true;
    return Card(
      margin: const EdgeInsets.only(top: 8),
      color: held == null ? null : theme.colorScheme.tertiaryContainer,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('Up next · ${items.length}', style: theme.textTheme.titleSmall),
          if (!brief) ...[
            Text(
              held != null
                  ? '$held Start this now, or let the build finish first.'
                  : idle
                  ? 'Starts when its background commands end (15 minutes at most), or when you tap Stop'
                  : 'Starts by itself when this build finishes${items.length == 1 ? '' : ', one after another'}',
              style: theme.textTheme.bodySmall,
            ),
            // Several long thoughts scroll in here: the build's log keeps its room.
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 168),
              child: SingleChildScrollView(
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  for (final (i, n) in items.indexed)
                    Row(key: ValueKey('next-${n['id']}'), children: [
                      Icon(n['voice'] == true ? Icons.mic_none : Icons.notes, size: 18, color: theme.colorScheme.outline),
                      const SizedBox(width: 8),
                      Expanded(
                        child: InkWell(
                          onTap: () => _read(context, n),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(vertical: 8),
                            child: Text(plainFiles('${n['text']}'), maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyMedium),
                          ),
                        ),
                      ),
                      if (held != null && i == 0) BusyButton.text(onPressed: () => store.actOnNext(id, n['id'] as String, 'start'), label: const Text('Start now')),
                      BusyIconButton(tooltip: 'Remove', icon: const Icon(Icons.close, size: 18), onPressed: () => _remove(context, n)),
                    ]),
                ]),
              ),
            ),
          ],
        ]),
      ),
    );
  }
}
