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
      if (task['run_why'] != null) 'picked by Auto',
      _mode(task['run_mode'] as String?),
    ].where((p) => p.isNotEmpty);
    return Text(parts.join(' · '), style: Theme.of(context).textTheme.labelSmall?.copyWith(color: Theme.of(context).colorScheme.outline));
  }
}

/// The 'session' event in a build's log: what this run started on.
String sessionText(Json d) {
  final from = switch (d['model_from']) { 'phone' => 'picked on the phone', 'auto' => 'picked by Auto', _ => 'same as your Mac' };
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

    if (st == 'pending') return note(Icons.schedule_send, 'Stop is waiting for $theOther to answer. It goes as soon as it can.');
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

/// Which Claude builds and chats run on unless one has its own pick ([ClaudeChip]): the same model and effort as Claude
/// Code on your Mac, or others picked here.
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
      Text('The default for every build and chat, from the next message on. To change just one, use the button beside its message box. Higher effort uses more of your plan. Auto picks both for each job: Haiku reads '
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

/// What Auto last picked here and why, e.g. (what: "Opus 5.6 · high", why: "a payment bug"). Null when Auto hasn't
/// picked yet, or didn't pick the latest.
typedef AutoPick = ({String what, String why});

/// For a build: what its latest run got from Auto (the Mac keeps Auto's reason only when Auto picked).
AutoPick? autoPickOfBuild(Json? task) {
  if (task?['run_why'] == null || task?['run_model'] == null) return null;
  final e = task!['run_effort'];
  return (what: '${modelLabel(task['run_model'] as String?)}${e != null ? ' · $e' : ''}', why: '${task['run_why']}');
}

/// For a chat: from its latest answer, which says "Sonnet 5.6 · low (auto: an ordinary question)".
AutoPick? autoPickOfChat(List<Json>? messages) {
  final m = (messages ?? const <Json>[]).where((m) => m['role'] == 'claude' && '${m['engine'] ?? ''}'.isNotEmpty).lastOrNull;
  final x = RegExp(r'^(.*?) \(auto: (.*)\)').firstMatch('${m?['engine'] ?? ''}');
  return x == null ? null : (what: x.group(1)!, why: x.group(2)!);
}

/// The model and effort of this chat or build, always in sight beside the box you type in, and changed right there
/// (asked 2026-12-23: "always see what model and effort is being used and an option to configure it"). A pick here is
/// for this chat or build only, and Auto's choice shows on the button (both asked 2026-12-26, ADR 0042). The defaults
/// for all of them are in [ClaudePicker], which the menu's last line opens.
/// `scope`: what it picks for, as the Mac names it (claude.ts), e.g. "build:1a2b3c4d" or "chat:note:1a2b3c4d". Without
/// one the chat or build doesn't exist yet: `draft` is the pick so far, and `onDraft` gets each change, to send along
/// when it starts. `chat`: a conversation, not a build. `auto`: what Auto last picked here.
class ClaudeChip extends StatefulWidget {
  const ClaudeChip({super.key, required this.store, this.scope, this.draft = const {}, this.onDraft, this.chat = false, this.project, this.auto})
      : assert(scope != null || onDraft != null);
  final Store store;
  final String? scope;
  final Json draft;
  final void Function(Json pick)? onDraft;
  final bool chat;
  final String? project;
  final AutoPick? auto;

  @override
  State<ClaudeChip> createState() => _ClaudeChipState();
}

class _ClaudeChipState extends State<ClaudeChip> {
  /// Gemini can answer only a conversation that isn't about a note or an activity: a new one.
  bool get _mayBeGemini => widget.chat && widget.scope == null;

  @override
  void initState() {
    super.initState();
    final s = widget.store;
    if (s.claude == null) s.refreshClaude().catchError((_) {});
    if (_mayBeGemini && s.chatPrefs[widget.project ?? ''] == null) s.loadChatPrefs(widget.project).catchError((_) => <String, dynamic>{});
  }

  Future<void> _try(Future<void> Function() f) async {
    final m = ScaffoldMessenger.maybeOf(context);
    try {
      await f();
    } catch (e) {
      m?.showSnackBar(SnackBar(content: Text('Not changed: ${e.toString().replaceFirst('Exception: ', '')}')));
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final s = widget.store, c = s.claude, theme = Theme.of(context);
          final word = widget.chat ? 'Chat' : 'Build', here = widget.chat ? 'this chat' : 'this build';
          final all = (widget.chat ? (c?['chat'] as Json?) : null) ?? c;   // the default (an older Mac has one for both)
          final picks = c?['picks'] as Json?;   // null: an older Mac, which can't pick for just one
          final own = (widget.scope == null ? widget.draft : (picks?[widget.scope] as Json?)) ?? const <String, dynamic>{};
          final model = '${own['model'] ?? ''}', eff = '${own['effort'] ?? ''}';
          final picked = model.isNotEmpty || eff.isNotEmpty;
          final known = c?['known'] as Json? ?? const {};
          String name(String m) => '${(known[m] as Json?)?['label'] ?? modelLabel(m)}';
          final running = model.isEmpty ? '${all?['model'] ?? ''}' : model;
          final auto = running == 'auto';
          // The effort when none is picked: the model's own on the Mac, or Auto's.
          final Json? from = model.isEmpty ? all : (known[model] as Json?);
          final byDefault = from?['effort'] as String?;
          final effort = eff.isEmpty ? byDefault : eff;
          final p = s.chatPrefs[widget.project ?? ''];
          final gemini = _mayBeGemini && !picked && p?['engine'] == 'gemini';
          final last = auto ? widget.auto : null;
          final modelName = model.isEmpty ? '${all?['model_label'] ?? 'Claude'}' : name(model);
          final label = c == null
              ? 'Claude'
              : gemini
                  ? 'Gemini · ${'${p?['gemini_model'] ?? ''}'.replaceFirst('gemini-', '')}'
                  : auto
                      ? '$word · Auto${last != null ? ': ${last.what}' : effort != null ? ' · $effort' : ''}'
                      : '$word · $modelName · ${effort ?? 'default effort'}';

          Widget head(String t) => ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 300),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 8, 12, 2),
                  child: Text(t, style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.outline)),
                ),
              );
          // A model leaves the menu open, for the effort that goes with it.
          Widget item(String text, bool on, VoidCallback? go, {bool stay = false}) => MenuItemButton(
                leadingIcon: Icon(on ? Icons.check : null, size: 18),
                closeOnActivate: !stay,
                onPressed: go,
                child: Text(text),
              );
          void set({String? m, String? e}) {
            final pick = <String, dynamic>{'model': m ?? model, 'effort': e ?? eff};
            if (widget.scope == null) {
              widget.onDraft!(pick);
            } else {
              _try(() => s.pickClaude(widget.scope!, model: pick['model'] as String, effort: pick['effort'] as String));
            }
          }

          final defaultAuto = all?['model'] == 'auto';
          return MenuAnchor(
            menuChildren: c == null
                ? [head('Loading…')]
                : [
                    if (_mayBeGemini) ...[
                      head('New chats are answered by'),
                      item('Claude', !gemini, () => _try(() async => s.saveChatPrefs(widget.project, {'engine': 'claude'}))),
                      item('Gemini (${p?['gemini_model'] ?? 'Gemini'})', gemini,
                          p?['gemini_ready'] == true
                              ? () {
                                  if (picked) set(m: '', e: '');
                                  _try(() async => s.saveChatPrefs(widget.project, {'engine': 'gemini'}));
                                }
                              : null),
                      const Divider(height: 8),
                    ],
                    if (last != null) ...[
                      head('Auto picked ${last.what}: ${last.why}'),
                      const Divider(height: 8),
                    ],
                    if (picks != null) ...[
                      head('Model for $here'),
                      item(defaultAuto ? 'Auto (the default)' : 'Default (${all?['model_label']})', !gemini && (model.isEmpty || (model == 'auto' && defaultAuto)),
                          () => set(m: '', e: '')),
                      for (final m in (c['models'] as List).cast<String>())
                        if (m != 'auto' || !defaultAuto) item(name(m), model == m, () => set(m: m), stay: true),
                      const Divider(height: 8),
                      head('Effort for $here (higher uses more of your plan)'),
                      item(auto ? 'Auto picks it too' : 'Default${byDefault != null ? ' ($byDefault)' : ''}', eff.isEmpty, () => set(e: '')),
                      for (final e in (c['efforts'] as List).cast<String>()) item(e, eff == e, () => set(e: e)),
                      const Divider(height: 8),
                      head('Only for $here, from its next message on.'),
                    ],
                    MenuItemButton(
                      leadingIcon: const Icon(Icons.tune, size: 18),
                      onPressed: () => showClaudePicker(this.context, s),
                      child: const Text('Change the default for all…'),
                    ),
                  ],
            builder: (context, menu, _) => Tooltip(
              message: 'The model and effort of $here${picked ? ', picked by you' : ''}. Tap to change them.',
              child: ActionChip(
                avatar: Icon(gemini ? Icons.auto_awesome_outlined : picked ? Icons.push_pin_outlined : Icons.memory, size: 16),
                label: Text(label, overflow: TextOverflow.ellipsis),
                labelStyle: theme.textTheme.labelMedium,
                visualDensity: VisualDensity.compact,
                onPressed: () => menu.isOpen ? menu.close() : menu.open(),
              ),
            ),
          );
        },
      );
}

/// A note's or an activity's page: the chat's model and the build's, each picked by itself. Before there is a build, the
/// pick waits on the note and goes with the build when it starts.
class ClaudeChips extends StatelessWidget {
  const ClaudeChips({super.key, required this.store, required this.owner, this.chatId, this.taskId, this.builds = true});
  final Store store;
  final String owner;   // "note:<id>" or "activity:<id>"
  final String? chatId, taskId;
  final bool builds;   // it can be built

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final t = store.tasks[taskId];
          final mine = taskId != null && t?['status'] != 'discarded';   // after a discarded build the next one is new
          return Wrap(spacing: 8, children: [
            ClaudeChip(store: store, chat: true, scope: 'chat:$owner', auto: autoPickOfChat(store.chatMessages[chatId])),
            if (builds) ClaudeChip(store: store, scope: mine ? 'build:$taskId' : 'build:$owner', auto: mine ? autoPickOfBuild(t) : null),
          ]);
        },
      );
}
