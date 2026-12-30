// Tuning (asked 2026-12-25: "configuring and picking things to see what I like and what I don't like and pick it"): in
// the conversation, a card for the page Claude made ready to tune; behind it, the real page with its controls beside it,
// embedded. The controls themselves are drawn by the page (companion/src/tune-page.html), so a new kind of control
// needs no new app. "Keep this" there sends the exact values to Claude. ADR 0039.
import 'package:flutter/material.dart';

import 'store.dart';
import 'web_page.dart';

/// Your part of a message to Claude: what follows these marks is only for Claude (tune.ts, and a note's conversation).
String yourWords(String s) => s.split('\n\n(What the developer discussed').first.split('\n\n(For Claude, how the tuning page showed it').first;

Future<void> openTuning(BuildContext context, Store store, String id) async {
  final m = ScaffoldMessenger.maybeOf(context), dark = Theme.of(context).brightness == Brightness.dark;
  final kept = await showWebPage<bool>(
    context,
    Builder(
      builder: (c) => WebPage(
        title: 'Tune: ${store.tunings[id]?['title'] ?? ''}',
        open: (say) => store.tuningUrl(id, dark: dark, waiting: (command) => say('Starting the web app on your Mac…\n$command')),
        onSaid: (s) {
          if (s == 'kept' && c.mounted) Navigator.of(c).pop(true);
        },
      ),
    ),
  );
  if (kept == true) m?.showSnackBar(const SnackBar(content: Text('Sent to Claude, with the exact values')));
}

const _icons = {'color': Icons.palette_outlined, 'size': Icons.tune, 'pick': Icons.style_outlined, 'order': Icons.swap_vert};

class TuneCard extends StatelessWidget {
  const TuneCard({super.key, required this.store, required this.tuning});
  final Store store;
  final Json tuning;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), t = tuning;
    final kept = t['status'] == 'kept';
    final controls = List<Json>.from((t['controls'] ?? const []) as List), values = List<Json>.from((t['kept'] ?? const []) as List);
    void open() => openTuning(context, store, t['id'] as String);
    return Card(
      margin: const EdgeInsets.symmetric(vertical: 6),
      color: kept ? theme.colorScheme.surfaceContainerHigh : theme.colorScheme.secondaryContainer,
      child: InkWell(
        onTap: open,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 12, 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Icon(kept ? Icons.check_circle : Icons.tune, size: 20, color: kept ? Colors.green : theme.colorScheme.onSecondaryContainer),
              const SizedBox(width: 10),
              Expanded(child: Text('${kept ? 'You tuned' : 'Tune'}: ${t['title']}', style: theme.textTheme.titleSmall)),
            ]),
            const SizedBox(height: 8),
            if (kept && values.isEmpty) Text('Kept as it was.', style: theme.textTheme.bodyMedium),
            if (kept)
              for (final v in values)
                Padding(
                  padding: const EdgeInsets.only(bottom: 4),
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    if (_color(v['value']) case final c?)
                      Container(width: 14, height: 14, margin: const EdgeInsets.only(top: 3, right: 8), decoration: BoxDecoration(color: c, shape: BoxShape.circle, border: Border.all(color: theme.colorScheme.outlineVariant))),
                    Expanded(child: Text.rich(TextSpan(children: [TextSpan(text: '${v['label']}  ', style: const TextStyle(fontWeight: FontWeight.w600)), TextSpan(text: '${v['value']}')]), style: theme.textTheme.bodyMedium)),
                  ]),
                )
            else
              Wrap(spacing: 14, runSpacing: 6, children: [
                for (final c in controls)
                  Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(_icons[c['kind']] ?? Icons.tune, size: 16, color: theme.colorScheme.onSecondaryContainer),
                    const SizedBox(width: 5),
                    Flexible(child: Text('${c['label']}', style: theme.textTheme.bodyMedium)),
                  ]),
              ]),
            Align(
              alignment: Alignment.centerRight,
              child: kept
                  ? TextButton(onPressed: open, child: const Text('Tune again'))
                  : FilledButton.icon(onPressed: open, icon: const Icon(Icons.tune, size: 18), label: Text(t['started'] == true ? 'Go on tuning' : 'Tune it')),
            ),
          ]),
        ),
      ),
    );
  }

  static Color? _color(Object? v) => RegExp(r'^#[0-9a-f]{6}$').hasMatch('$v') ? Color(0xFF000000 | int.parse('$v'.substring(1), radix: 16)) : null;
}
