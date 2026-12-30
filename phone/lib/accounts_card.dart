// The two Claude accounts on the Mac and the switch between them (asked 2026-12-29, ADR 0036): which one DevOS uses, how
// much each has used, and what still runs on the other. The developer switches; nothing here does it for them.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'store.dart';
import 'usage_screen.dart' show usageColor;

class AccountsCard extends StatefulWidget {
  const AccountsCard({super.key, required this.store});
  final Store store;

  @override
  State<AccountsCard> createState() => _AccountsCardState();
}

class _AccountsCardState extends State<AccountsCard> {
  String? _switching;

  void _say(String s) => ScaffoldMessenger.of(context)
    ..clearSnackBars()
    ..showSnackBar(SnackBar(content: Text(s)));

  Future<void> _use(Json a) async {
    setState(() => _switching = a['id'] as String);
    try {
      await widget.store.switchAccount(a['id'] as String);
      if (mounted) _say('DevOS now uses ${_name(a)}. What is already running finishes on the other account.');
    } catch (e) {
      if (mounted) _say(e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _switching = null);
    }
  }

  static String _name(Json a) => a['email'] as String? ?? (a['id'] == 'second' ? 'the second account' : "the Mac's account");

  @override
  Widget build(BuildContext context) {
    final accounts = (widget.store.usage?['accounts'] as List?)?.cast<Json>() ?? const [];
    if (accounts.isEmpty) return const SizedBox.shrink();   // a companion from before the switch
    final theme = Theme.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text('Claude account', style: theme.textTheme.titleMedium),
      const SizedBox(height: 4),
      Text("What DevOS runs on. The Mac's terminal and editors keep their own.", style: theme.textTheme.bodySmall),
      const SizedBox(height: 8),
      for (final a in accounts) _row(context, a),
      const Divider(height: 32),
    ]);
  }

  Widget _row(BuildContext context, Json a) {
    final theme = Theme.of(context), small = theme.textTheme.bodySmall;
    final active = a['active'] == true, out = a['signed_in'] == false, same = a['same'] == true;
    final running = (a['running'] as num?)?.toInt() ?? 0;
    final windows = (a['windows'] as List?)?.cast<Json>() ?? const [];
    Widget pct(String label, String window) {
      final w = windows.where((w) => w['window'] == window).firstOrNull;
      final p = w?['utilization'] as num?;
      return Text('$label ${p == null ? '–' : '${p.round()}%'}',
          style: small?.copyWith(color: w?['stale'] == true ? theme.disabledColor : usageColor(p, context), fontWeight: FontWeight.w600));
    }

    final name = a['email'] as String? ?? (a['id'] == 'second' ? 'Second account' : "The Mac's account");
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      color: active ? theme.colorScheme.secondaryContainer : null,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
        child: Row(children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.titleSmall),
              const SizedBox(height: 4),
              if (out) ...[
                Text('Not signed in. On the Mac, in Terminal:', style: small),
                InkWell(
                  onTap: () {
                    Clipboard.setData(ClipboardData(text: '${a['sign_in']}'));
                    _say('Copied');
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 6),
                    child: Text('${a['sign_in']}', style: small?.copyWith(fontFamily: 'monospace')),
                  ),
                ),
              ] else if (same)
                Text('This is the same account as the one above. Sign in to the other one on the Mac.', style: small?.copyWith(color: theme.colorScheme.error))
              else
                Wrap(spacing: 12, children: [
                  pct('Session', 'five_hour'),
                  pct('Week', 'seven_day'),
                  if (running > 0) Text('$running running', style: small),
                ]),
            ]),
          ),
          const SizedBox(width: 8),
          if (active)
            Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.check_circle, size: 18, color: theme.colorScheme.primary),
              const SizedBox(width: 4),
              Text('In use', style: theme.textTheme.labelLarge),
            ])
          else if (!out && !same)
            FilledButton.tonal(
              onPressed: _switching != null ? null : () => _use(a),
              child: _switching == a['id']
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Text('Switch'),
            ),
        ]),
      ),
    );
  }
}
