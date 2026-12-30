// What a build runs on and what it's doing now (2026-12-18): which Claude (model, effort, permission mode: the Mac's
// unless picked here), a Stop that survives a dropped connection and says where it stands, and a build whose answer is
// in but whose background commands still run.
import 'dart:async';

import 'package:flutter/material.dart';

import 'busy.dart';
import 'store.dart';

/// "Opus 5.5" from "claude-opus-5-5" (or "Opus" from "opus").
String modelLabel(String? m) {
  if (m == null || m.isEmpty) return 'Claude';
  final x = RegExp(r'^claude-(\w+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$').firstMatch(m);
  if (x == null) return m[0].toUpperCase() + m.substring(1);
  final name = x.group(1)!;
  return '${name[0].toUpperCase()}${name.substring(1)} ${x.group(2)}${x.group(3) != null ? '.${x.group(3)}' : ''}';
}

String _mode(String? m) => switch (m) {
      'auto' => 'auto mode',
      'default' => 'asks first',
      'acceptEdits' => 'accepts edits',
      'plan' => 'plan mode',
      null || '' => '',
      _ => m,
    };

/// One line: which Claude this build ran on, e.g. "Opus 5.5 · effort xhigh · auto mode".
class RunLine extends StatelessWidget {
  const RunLine({super.key, required this.task});
  final Json task;
  @override
  Widget build(BuildContext context) {
    if (task['run_model'] == null) return const SizedBox.shrink();
    final parts = [
      modelLabel(task['run_model'] as String?),
      if (task['run_effort'] != null) 'effort ${task['run_effort']}',
      _mode(task['run_mode'] as String?),
    ].where((p) => p.isNotEmpty);
    return Text(parts.join(' · '), style: Theme.of(context).textTheme.labelSmall?.copyWith(color: Theme.of(context).colorScheme.outline));
  }
}

/// The 'session' event in a build's log: what this run started on.
String sessionText(Json d) {
  final from = d['model_from'] == 'phone' ? 'picked on the phone' : 'same as your Mac';
  return 'Claude: ${modelLabel(d['model'] as String?)}${d['effort'] != null ? ' · effort ${d['effort']}' : ''} · ${_mode(d['permission_mode'] as String?)} ($from)';
}

/// Stop, or where a Stop stands: waiting for the Mac, stopping, or slow to take effect (then Stop again).
class StopControl extends StatelessWidget {
  const StopControl({super.key, required this.store, required this.taskId, this.confirm, this.compact = false});
  final Store store;
  final String taskId;
  /// Asks before stopping (the task page); null stops at once.
  final Future<bool> Function()? confirm;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final st = store.stopState[taskId];
    final theme = Theme.of(context);
    Widget note(IconData icon, String text) => Row(children: [
          Icon(icon, size: 16, color: theme.colorScheme.outline),
          const SizedBox(width: 6),
          Flexible(child: Text(text, style: theme.textTheme.bodySmall)),
        ]);
    Future<void> go() async {
      if (confirm != null && !await confirm!()) return;
      await store.stop(taskId);
    }

    if (st == 'pending') return note(Icons.schedule_send, 'Stop is waiting for your Mac to answer. It goes as soon as it can.');
    if (st == 'sent' && !store.stopSlow(taskId)) {
      return Row(children: [
        const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
        const SizedBox(width: 8),
        Text('Stopping…', style: theme.textTheme.bodySmall),
      ]);
    }
    if (st == 'sent') {
      return Row(children: [
        Expanded(child: note(Icons.warning_amber, "Stop hasn't taken effect yet.")),
        BusyButton.text(onPressed: go, icon: Icons.stop, label: const Text('Stop again')),
      ]);
    }
    return compact
        ? BusyButton.text(onPressed: go, icon: Icons.stop, label: const Text('Stop'))
        : BusyButton.outlined(onPressed: go, icon: Icons.stop, label: const Text('Stop'));
  }
}

/// A build whose answer is in while background commands it started still run (the run stays up for them).
class BackgroundNote extends StatelessWidget {
  const BackgroundNote({super.key, required this.store, required this.taskId});
  final Store store;
  final String taskId;
  @override
  Widget build(BuildContext context) {
    final b = store.background[taskId];
    if (b == null || b.isEmpty) return const SizedBox.shrink();
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Answered. Still running in the background:', style: theme.textTheme.bodySmall?.copyWith(fontWeight: FontWeight.w600)),
        for (final t in b) Text('• ${t['description']}', style: theme.textTheme.bodySmall),
        Text('The build continues when they finish. A new message or Stop ends them.', style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline)),
      ]),
    );
  }
}

/// While a task runs, a live line under the log, so a long command doesn't look stuck. Ticks by itself (the rest of
/// the page isn't redrawn every second).
class WorkingLine extends StatefulWidget {
  const WorkingLine({super.key, required this.entries});
  final List<Json> entries;
  @override
  State<WorkingLine> createState() => _WorkingLineState();
}

class _WorkingLineState extends State<WorkingLine> {
  late final Timer _t;
  @override
  void initState() {
    super.initState();
    _t = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _t.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final last = widget.entries.isEmpty ? null : widget.entries.last;
    final since = last == null ? null : DateTime.tryParse(last['at'] as String? ?? '');
    final secs = since == null ? 0 : DateTime.now().difference(since).inSeconds.clamp(0, 1 << 30);
    final text = last?['kind'] == 'tool' ? 'Running for $secs s…' : (secs < 3 ? 'Working…' : 'Thinking… $secs s');
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(children: [
        const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
        const SizedBox(width: 10),
        Text(text, style: const TextStyle(color: Colors.grey, fontStyle: FontStyle.italic)),
      ]),
    );
  }
}

/// Which Claude builds and chats run on: the same model and effort as Claude Code on your Mac, or others picked here.
class ClaudePicker extends StatelessWidget {
  const ClaudePicker({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final c = store.claude;
    final theme = Theme.of(context);
    if (c == null) return const ListTile(title: Text('Claude'), subtitle: Text('Loading…'));
    final macLabel = '${c['mac_model_label']}${c['mac_effort'] != null ? ' · ${c['mac_effort']}' : ''}';
    final chat = c['chat'] as Json?;
    final def = onMac ? 'Claude Code default' : 'Same as Mac';
    Widget row(String kind, String model, String effort, String modelDefault, String effortDefault) {
      Future<void> set({String? m, String? e}) => store.setClaude(model: m ?? model, effort: e ?? effort, kind: kind);
      return Row(children: [
        Expanded(
          child: DropdownButtonFormField<String>(
            key: ValueKey('$kind-model-$model'),
            isExpanded: true,   // the label shortens instead of running under the arrow
            initialValue: model,
            decoration: const InputDecoration(labelText: 'Model', isDense: true, border: OutlineInputBorder()),
            items: [
              DropdownMenuItem(value: '', child: Text(modelDefault, overflow: TextOverflow.ellipsis)),
              for (final m in (c['models'] as List).cast<String>()) DropdownMenuItem(value: m, child: Text(modelLabel(m))),
            ],
            onChanged: (v) => set(m: v ?? ''),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: DropdownButtonFormField<String>(
            key: ValueKey('$kind-effort-$effort-$model'),
            isExpanded: true,
            initialValue: model == 'auto' ? '' : effort,
            decoration: const InputDecoration(labelText: 'Effort', isDense: true, border: OutlineInputBorder()),
            items: [
              DropdownMenuItem(value: '', child: Text(model == 'auto' ? 'Auto' : effortDefault, overflow: TextOverflow.ellipsis)),
              if (model != 'auto')
                for (final e in (c['efforts'] as List).cast<String>()) DropdownMenuItem(value: e, child: Text(e)),
            ],
            onChanged: model == 'auto' ? null : (v) => set(e: v ?? ''),
          ),
        ),
      ]);
    }

    final small = theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
      Text('Agent: builds and Claude Code sessions', style: theme.textTheme.titleSmall),
      const SizedBox(height: 2),
      Text('Now: ${c['model_label']}${c['effort'] != null ? ' · effort ${c['effort']}' : ''}. Your Mac: $macLabel.', style: small),
      const SizedBox(height: 8),
      row('agent', '${c['phone_model'] ?? ''}', '${c['phone_effort'] ?? ''}', '$def (${c['mac_model_label']})',
          '$def${c['mac_effort'] != null ? ' (${c['mac_effort']})' : ''}'),
      if (chat != null) ...[
        const SizedBox(height: 16),
        Text('Chat: Ask conversations', style: theme.textTheme.titleSmall),
        const SizedBox(height: 2),
        Text('Now: ${chat['model_label']}${chat['effort'] != null ? ' · effort ${chat['effort']}' : ''}. When Gemini answers a chat, this is used for "Look in the code" and when Gemini is busy.',
            style: small),
        const SizedBox(height: 8),
        row('chat', '${chat['pick_model'] ?? ''}', '${chat['pick_effort'] ?? ''}', 'Same as Agent (${c['model_label']})',
            'Same as Agent${c['effort'] != null ? ' (${c['effort']})' : ''}'),
      ],
      const SizedBox(height: 4),
      Text('Applies to the next message or build. Higher effort uses more of your plan. Auto picks both for each job: Haiku reads '
          'each build first (a few seconds); chat messages are judged instantly from what you ask.',
          style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.outline)),
    ]);
  }
}

void showClaudePicker(BuildContext context, Store store) {
  store.refreshClaude().catchError((_) {});
  showModalBottomSheet(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (ctx) => ListenableBuilder(
      listenable: store,
      builder: (ctx, _) => SafeArea(child: Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 16), child: ClaudePicker(store: store))),
    ),
  );
}

/// What the next message or build runs on, always in sight beside the box you type in, and changed right there
/// (asked 2026-12-23: "on agent or ask … always see what model and effort is being used and an option to configure
/// it"). Two choices, each from now on: Agent (builds and sessions; a running build keeps what it started with) and
/// Chat (Ask conversations, "a separate configuration"). `ask`: an Ask chat, which Gemini may answer instead (its
/// engine is picked here too). `code`: Ask with "Look in the code", which is always Claude.
class ClaudeChip extends StatefulWidget {
  const ClaudeChip({super.key, required this.store, this.ask = false, this.code = false, this.project});
  final Store store;
  final bool ask, code;
  final String? project;

  @override
  State<ClaudeChip> createState() => _ClaudeChipState();
}

class _ClaudeChipState extends State<ClaudeChip> {
  @override
  void initState() {
    super.initState();
    final s = widget.store;
    if (s.claude == null) s.refreshClaude().catchError((_) {});
    if (widget.ask && s.chatPrefs[widget.project ?? ''] == null) s.loadChatPrefs(widget.project).catchError((_) => <String, dynamic>{});
  }

  Future<void> _try(BuildContext context, Future<void> Function() f) async {
    try {
      await f();
    } catch (e) {
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Not changed: ${e.toString().replaceFirst('Exception: ', '')}')));
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final s = widget.store, c = s.claude, theme = Theme.of(context);
          final p = s.chatPrefs[widget.project ?? ''];
          final gemini = widget.ask && !widget.code && p?['engine'] == 'gemini';
          final Json? chat = widget.ask ? (c?['chat'] as Json?) : null;   // an older Mac has one choice for both
          final kind = chat != null ? 'chat' : 'agent';
          final now = chat ?? c;   // what answers here
          final def = chat != null ? 'Same as Agent' : onMac ? 'Claude Code default' : 'Same as Mac';
          final effort = now?['effort'] as String?;
          final label = c == null
              ? 'Claude'
              : gemini
                  ? 'Gemini · ${'${p?['gemini_model'] ?? ''}'.replaceFirst('gemini-', '')}'
                  : now?['model'] == 'auto'
                      ? '${chat != null ? 'Chat' : 'Agent'} · Auto'
                      : '${chat != null ? 'Chat' : 'Agent'} · ${now?['model_label']} · ${effort ?? 'default effort'}';
          Widget head(String t) => Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 2),
                child: Text(t, style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.outline)),
              );
          Widget item(String text, bool on, VoidCallback? go) => MenuItemButton(
                leadingIcon: Icon(on ? Icons.check : null, size: 18),
                onPressed: go,
                child: Text(text),
              );
          final Object? pickModel = chat != null ? chat['pick_model'] : (c?['phone_model']);
          final Object? pickEffort = chat != null ? chat['pick_effort'] : (c?['phone_effort']);
          final model = '${pickModel ?? ''}', eff = '${pickEffort ?? ''}';
          final Object? defModel = chat != null ? (c?['model_label']) : (c?['mac_model_label']);
          final Object? defEffort = chat != null ? (c?['effort']) : (c?['mac_effort']);
          Future<void> set({String? m, String? e}) => _try(context, () => s.setClaude(model: m ?? model, effort: e ?? eff, kind: kind));
          return MenuAnchor(
            menuChildren: c == null
                ? [head('Loading…')]
                : [
                    if (widget.ask && !widget.code) ...[
                      head('Answered by'),
                      item('Claude', !gemini, () => _try(context, () async => s.saveChatPrefs(widget.project, {'engine': 'claude'}))),
                      item('Gemini (${p?['gemini_model'] ?? 'Gemini'})', gemini,
                          p?['gemini_ready'] == true ? () => _try(context, () async => s.saveChatPrefs(widget.project, {'engine': 'gemini'})) : null),
                      const Divider(height: 8),
                    ],
                    head(gemini ? 'Chat model (code questions, or when Gemini is busy)' : chat != null ? 'Chat model' : 'Agent model'),
                    item('$def ($defModel)', model.isEmpty, () => set(m: '')),
                    for (final m in (c['models'] as List).cast<String>()) item(modelLabel(m), model == m, () => set(m: m)),
                    const Divider(height: 8),
                    head(model == 'auto' ? 'Effort: Auto picks it with the model' : 'Effort (higher uses more of your plan)'),
                    if (model != 'auto') ...[
                      item('$def${defEffort != null ? ' ($defEffort)' : ''}', eff.isEmpty, () => set(e: '')),
                      for (final e in (c['efforts'] as List).cast<String>()) item(e, eff == e, () => set(e: e)),
                    ],
                    head(chat != null ? 'For every Ask chat from now on (Agent is set apart)' : 'For every build and session from now on (Ask chats are set apart)'),
                  ],
            builder: (context, menu, _) => Tooltip(
              message: 'What answers here. Click to change the model and effort.',
              child: ActionChip(
                avatar: Icon(gemini ? Icons.auto_awesome_outlined : Icons.memory, size: 16),
                label: Text(label),
                labelStyle: theme.textTheme.labelMedium,
                visualDensity: VisualDensity.compact,
                onPressed: () => menu.isOpen ? menu.close() : menu.open(),
              ),
            ),
          );
        },
      );
}
