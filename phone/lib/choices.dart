// Buttons instead of typing an answer (asked 2026-12-23: "a button like deploy … instead of typing out everything … not
// just here, across the platform"): the card of a push or deploy, with the whole command and its own button, and the
// answers to the question a reply or a finished build ends with. Companion side: asks.ts and options.ts, ADR 0019. The
// manager's Build and Merge (manager.ts, ADR 0034) use the same card, with what it builds or merges in plain words.
import 'dart:convert';

import 'package:flutter/material.dart';

import 'busy.dart';
import 'ideas_screen.dart' show projectLabel;
import 'look.dart';
import 'screens.dart' show ChangesScreen;
import 'store.dart';

/// "Ready to deploy", from the button's word.
String readyTo(String action) => action == 'Go ahead' ? 'Needs your go-ahead' : 'Ready to ${action.toLowerCase()}';

/// Who asks, for a list of what needs you (Home): "seeb-app · ready to deploy".
String askerTitle(Store store, Json a) {
  final project = projectLabel(a['project'] ?? store.tasks[a['task_id']]?['project'] ?? 'general');
  final action = a['action'] as String?;
  return action == null ? '$project needs your permission' : '$project · ${readyTo(action).toLowerCase()}';
}

/// A push, deploy or publish, held until you tap: what it is in words, the whole command, and one button that does it.
class GoAheadCard extends StatefulWidget {
  const GoAheadCard({super.key, required this.store, required this.approval, this.header});
  final Store store;
  final Json approval;
  final Widget? header;

  @override
  State<GoAheadCard> createState() => _GoAheadCardState();
}

class _GoAheadCardState extends State<GoAheadCard> {
  bool _all = false, _busy = false;

  @override
  void didUpdateWidget(GoAheadCard old) {
    super.didUpdateWidget(old);
    if (old.approval['id'] != widget.approval['id']) _all = _busy = false;
  }

  Future<void> _send(String decision) async {
    setState(() => _busy = true);
    try {
      await widget.store.answer(widget.approval['id'] as String, decision);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final a = widget.approval, theme = Theme.of(context), cs = theme.colorScheme;
    final raw = a['input'];
    final input = raw is String ? jsonDecode(raw) as Json : (raw as Json? ?? const {});
    final action = a['action'] as String, command = '${input['command'] ?? a['title']}'.trim();
    final what = '${input['description'] ?? ''}'.trim();
    final force = action.toLowerCase().contains('force');
    final build = a['tool'] == 'mcp__devos__start_build', merge = a['tool'] == 'mcp__devos__merge_build';
    final lines = build || merge ? 12 : 4;   // instructions are read before the tap: most show whole
    final long = command.length > lines * 50 || '\n'.allMatches(command).length > lines - 1;
    final notes = [
      if (build) '${input['how'] ?? ''}',
      if (merge) '${input['files']} file${input['files'] == 1 ? '' : 's'} changed · +${input['additions']} −${input['deletions']}',
      if (merge) 'Nothing is pushed or deployed.',
    ].where((t) => t.isNotEmpty);
    return SafeArea(
      top: false,
      child: Card(
        margin: const EdgeInsets.all(12),
        color: cs.tertiaryContainer,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (widget.header != null) ...[widget.header!, const SizedBox(height: 6)],
            Row(children: [
              Icon(force ? Icons.warning_amber : build ? Icons.construction : merge ? Icons.merge : Icons.rocket_launch_outlined, size: 20, color: force ? cs.error : cs.onTertiaryContainer),
              const SizedBox(width: 8),
              Expanded(child: Text(readyTo(action), style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700))),
            ]),
            if (build || merge) ...[
              const SizedBox(height: 4),
              Text('${input['title']}', style: theme.textTheme.bodyLarge),
              Text(merge ? '${projectLabel(input['project'])} · into ${input['base']}' : 'In ${projectLabel(input['project'])}', style: theme.textTheme.titleSmall),
              for (final t in notes) Text(t, style: theme.textTheme.bodySmall),
              if (input['warning'] != null) Text('${input['warning']}', style: theme.textTheme.bodySmall?.copyWith(color: cs.error)),
            ] else if (what.isNotEmpty) ...[const SizedBox(height: 4), Text(what, style: theme.textTheme.bodyLarge)],
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(color: cs.surface.withValues(alpha: 0.6), borderRadius: rounded(context, 10)),
              child: Text(command,
                  maxLines: long && !_all ? lines : null,
                  overflow: long && !_all ? TextOverflow.ellipsis : null,
                  style: build ? theme.textTheme.bodyMedium : theme.textTheme.bodySmall?.copyWith(fontFamily: 'monospace')),
            ),
            if (long)
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(
                  style: TextButton.styleFrom(visualDensity: VisualDensity.compact),
                  onPressed: () => setState(() => _all = !_all),
                  child: Text(_all ? 'Show less' : build || merge ? 'Show all' : 'Show the whole command'),
                ),
              ),
            if (merge)
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  icon: const Icon(Icons.difference_outlined, size: 18),
                  label: const Text('See the changes'),
                  onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ChangesScreen(store: widget.store, taskId: '${input['task_id']}'))),
                ),
              ),
            const SizedBox(height: 10),
            Row(children: [
              Expanded(child: BusyButton.outlined(onPressed: _busy ? null : () => _send('deny'), label: const Text('Not now'))),
              const SizedBox(width: 12),
              Expanded(
                child: BusyButton(
                  style: force ? FilledButton.styleFrom(backgroundColor: cs.error, foregroundColor: cs.onError) : null,
                  onPressed: _busy ? null : () => _send('allow'),
                  label: Text(action, textAlign: TextAlign.center),
                ),
              ),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// The answers Claude offered with a chat reply.
List<Json> replyOptions(Json? m) {
  final raw = m?['options'];
  if (m?['role'] != 'claude' || m?['status'] != 'done' || raw is! String || raw.isEmpty) return const [];
  try {
    return (jsonDecode(raw) as List).cast<Json>();
  } catch (_) {
    return const [];
  }
}

/// The answers a build offered with the question it ended on: gone once it goes on, or is merged or discarded.
List<Json> buildOptions(Store store, String? taskId) {
  if (!const {'done', 'failed', 'interrupted', 'waiting_you'}.contains(store.tasks[taskId]?['status'])) return const [];
  for (final e in (store.log[taskId] ?? const <Json>[]).reversed) {
    if (e['kind'] == 'resumed') return const [];
    if (e['kind'] == 'options') return ((e['data'] as Json)['options'] as List).cast<Json>();
  }
  return const [];
}

/// The answers as buttons (ADR 0020, asked 2026-12-25: "select one or several, change my mind, then press Send"): a tap
/// only picks or unpicks, and nothing goes to the Mac until Send, which sends the picked ones as one message, once.
class OptionButtons extends StatefulWidget {
  const OptionButtons({super.key, required this.options, required this.onSend});
  final List<Json> options;
  final Future<void> Function(String text) onSend;

  @override
  State<OptionButtons> createState() => _OptionButtonsState();
}

class _OptionButtonsState extends State<OptionButtons> with AutomaticKeepAliveClientMixin {
  final _picked = <int>{};
  bool _sent = false;

  /// What's picked stays when the list scrolls them out of sight.
  @override
  bool get wantKeepAlive => _picked.isNotEmpty || _sent;

  @override
  void didUpdateWidget(OptionButtons old) {
    super.didUpdateWidget(old);
    if (jsonEncode(old.options) != jsonEncode(widget.options)) {
      _picked.clear();
      _sent = false;
      updateKeepAlive();
    }
  }

  Future<void> _send() async {
    if (_sent || _picked.isEmpty) return;
    // In the order shown, whatever the order they were tapped in.
    final text = [for (final (i, o) in widget.options.indexed) if (_picked.contains(i)) '${o['send'] ?? o['label']}'].join('\n');
    setState(() => _sent = true);
    updateKeepAlive();
    try {
      await widget.onSend(text);
    } catch (_) {
      if (mounted) setState(() => _sent = false);   // not sent: they can press Send again
      rethrow;
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Wrap(spacing: 8, runSpacing: 4, children: [
          for (final (i, o) in widget.options.indexed)
            FilterChip(   // all alike until picked: none is suggested by its looks
              label: Text('${o['label']}', softWrap: true),
              selected: _picked.contains(i),
              onSelected: _sent
                  ? null
                  : (on) {
                      setState(() => on ? _picked.add(i) : _picked.remove(i));
                      updateKeepAlive();
                    },
            ),
        ]),
        const SizedBox(height: 4),
        BusyButton(onPressed: _sent || _picked.isEmpty ? null : _send, icon: Icons.send, label: const Text('Send')),
      ]),
    );
  }
}
