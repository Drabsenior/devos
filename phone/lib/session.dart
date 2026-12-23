// One page per activity or note (asked 2026-12-18), like an agent chat in Cursor: the conversation and the build in one
// timeline, in order: your messages, Claude's answers, and the build's work as blocks (open while it runs, folded to
// one line once it's done). One box at the bottom with Ask (talk, nothing changes) or Build (the build does it).
// The project's switches live in a settings sheet, out of the way.
import 'package:flutter/material.dart';

import 'inbox_screen.dart' show CaptureBar;
import 'note_screen.dart' show ChatBubble;
import 'run_status.dart';
import 'screens.dart' show TaskEntry, ApprovalCard, workingLine, withoutRepeat, DontAskSwitch, EnvSwitch, ChangesScreen, TaskScreen;
import 'store.dart';

const _working = ['running', 'waiting_approval', 'queued', 'paused_offline'];

/// The timeline's widgets, to put in the page's list: messages and build blocks in the order they happened.
List<Widget> sessionTimeline(BuildContext context, Store store, {String? chatId, String? taskId, Future<void> Function(String id)? onKeep}) {
  final msgs = chatId == null ? const <Json>[] : (store.chatMessages[chatId] ?? const <Json>[]);
  final t = taskId == null ? null : store.tasks[taskId];
  // The build's log comes from the Mac when first shown (an app just opened gets no replay of old events).
  if (taskId != null && store.log[taskId] == null) WidgetsBinding.instance.addPostFrameCallback((_) => store.loadTaskLog(taskId));
  final log = taskId == null
      ? const <Json>[]
      : withoutRepeat((store.log[taskId] ?? const <Json>[]).where((e) => !const ['preapproved', 'stuck_cleared'].contains(e['kind'])).toList());
  // One stream, oldest first: messages, the build's start, and its events.
  final items = <(String, String, Json)>[
    for (final m in msgs) ('${m['at']}', 'msg', m),
    if (t != null) ('${t['created_at']}', 'start', t),
    for (final e in log) ('${e['at']}', 'ev', e),
  ]..sort((a, b) => a.$1.compareTo(b.$1));

  final out = <Widget>[];
  var block = <Json>[];
  var blocks = 0;
  void flush({bool last = false}) {
    if (block.isEmpty) return;
    out.add(_BuildBlock(key: ValueKey('block-$taskId-${blocks++}'), store: store, task: t, entries: block, live: last && _working.contains(t?['status'])));
    block = [];
  }

  for (final (i, (_, kind, x)) in items.indexed) {
    if (kind == 'msg') {
      flush();
      out.add(ChatBubble(m: x, onKeep: onKeep));
    } else if (kind == 'start') {
      flush();
      out.add(_YouToBuild(text: 'Build started', small: true));
    } else if (x['kind'] == 'resumed') {
      flush();
      final d = x['data'] as Json;
      out.add(_YouToBuild(text: d['auto'] == true ? 'Resumed automatically' : '${d['message']}'.split('\n\n(What the developer discussed').first));
    } else {
      block.add(x);
    }
    if (i == items.length - 1) flush(last: true);
  }
  flush(last: true);

  // Waiting to be sent when the build finishes; and its questions, at the end where you're looking.
  if (t?['next_message'] != null) out.add(_YouToBuild(text: '${t!['next_message']}', waiting: true));
  if (taskId != null) {
    for (final ap in store.pending(taskId)) {
      out.add(Padding(padding: const EdgeInsets.only(top: 6), child: ApprovalCard(key: ValueKey('s-approval-${ap['id']}'), store: store, approval: ap)));
    }
  }
  return out;
}

/// A message you sent to the build (not to the chat).
class _YouToBuild extends StatelessWidget {
  const _YouToBuild({required this.text, this.small = false, this.waiting = false});
  final String text;
  final bool small, waiting;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Align(
      alignment: small ? Alignment.center : Alignment.centerRight,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: small
            ? Text('— $text —', style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.outline))
            : Container(
                constraints: const BoxConstraints(maxWidth: 320),
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
                decoration: BoxDecoration(
                  color: waiting ? theme.colorScheme.surfaceContainerHighest : theme.colorScheme.tertiaryContainer,
                  borderRadius: BorderRadius.circular(16),
                ),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(Icons.build_outlined, size: 14, color: theme.colorScheme.onTertiaryContainer),
                    const SizedBox(width: 4),
                    Text(waiting ? 'To the build, when it finishes' : 'To the build', style: theme.textTheme.labelSmall),
                  ]),
                  const SizedBox(height: 4),
                  Text(text, maxLines: 6, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyMedium),
                ]),
              ),
      ),
    );
  }
}

/// A run of the build's work: open while it runs, folded to one line once done (tap to open).
class _BuildBlock extends StatefulWidget {
  const _BuildBlock({super.key, required this.store, required this.task, required this.entries, required this.live});
  final Store store;
  final Json? task;
  final List<Json> entries;
  final bool live;
  @override
  State<_BuildBlock> createState() => _BuildBlockState();
}

class _BuildBlockState extends State<_BuildBlock> {
  bool? _open;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final steps = widget.entries.where((e) => e['kind'] == 'tool').length;
    final result = widget.entries.lastWhere((e) => e['kind'] == 'result', orElse: () => const {});
    final ok = result.isNotEmpty && (result['data'] as Json)['ok'] == true;
    final open = _open ?? widget.live;
    final taskId = widget.task?['id'] as String?;
    final bg = taskId != null && widget.store.background[taskId]?.isNotEmpty == true;
    final status = widget.live
        ? (widget.task?['status'] == 'waiting_approval' ? 'needs your permission' : bg ? 'answered · background still running' : 'working…')
        : result.isEmpty
        ? 'stopped'
        : ok
        ? 'finished'
        : 'didn\'t finish';
    // Folded, the summary still shows: the build's last words are what you read.
    final summary = result.isEmpty ? null : '${(result['data'] as Json)['text'] ?? ''}';
    return Card(
      margin: const EdgeInsets.symmetric(vertical: 6),
      color: theme.colorScheme.surfaceContainerHigh,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        InkWell(
          onTap: () => setState(() => _open = !open),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
            child: Row(children: [
              if (widget.live)
                const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
              else
                Icon(ok ? Icons.check_circle : Icons.build_outlined, size: 18, color: ok ? Colors.green : theme.colorScheme.outline),
              const SizedBox(width: 10),
              Expanded(child: Text('Build · $steps step${steps == 1 ? '' : 's'} · $status', style: theme.textTheme.titleSmall)),
              Icon(open ? Icons.expand_less : Icons.expand_more),
            ]),
          ),
        ),
        if (open)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              for (final e in widget.entries) TaskEntry(e: e),
              if (widget.live && widget.task?['status'] == 'running') bg ? BackgroundNote(store: widget.store, taskId: taskId) : workingLine(widget.entries),
              if (widget.live && taskId != null && const ['running', 'waiting_approval'].contains(widget.task?['status']))
                Align(alignment: Alignment.centerLeft, child: StopControl(store: widget.store, taskId: taskId, compact: true)),
            ]),
          )
        else if (summary != null && summary.isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
            child: Text(summary.replaceAll(RegExp(r'[*`#]'), ''), maxLines: 4, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyMedium),
          ),
      ]),
    );
  }
}

/// The one box: Ask (talk; with full access Claude also does things, in the project's folder) or Build (the build does it).
class SessionComposer extends StatefulWidget {
  const SessionComposer({super.key, required this.store, required this.onAsk, required this.onBuild, required this.writing, required this.buildWorking, this.full = true});
  final Store store;
  final bool full;   // Ask has full access (activities always do; a note has a switch)
  final Future<void> Function(String text) onAsk;
  final Future<void> Function(String text) onBuild;
  final bool writing, buildWorking;
  @override
  State<SessionComposer> createState() => _SessionComposerState();
}

class _SessionComposerState extends State<SessionComposer> {
  bool _build = false;

  Future<void> _send(String text) => _build ? widget.onBuild(text) : widget.onAsk(text);

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(mainAxisSize: MainAxisSize.min, children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
        child: Row(children: [
          SegmentedButton<bool>(
            showSelectedIcon: false,
            style: const ButtonStyle(visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap),
            segments: const [
              ButtonSegment(value: false, icon: Icon(Icons.forum_outlined, size: 16), label: Text('Ask')),
              ButtonSegment(value: true, icon: Icon(Icons.build_outlined, size: 16), label: Text('Build')),
            ],
            selected: {_build},
            onSelectionChanged: (v) => setState(() => _build = v.first),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              _build
                  ? (widget.buildWorking ? 'It gets this when it finishes' : 'Changes code, on its own branch')
                  : widget.full ? 'As on your Mac, in your folder' : 'A quick answer, changes nothing',
              style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.outline),
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ]),
      ),
      CaptureBar(
        store: widget.store,
        hint: widget.writing && !_build ? 'Claude is writing…' : _build ? 'Tell the build what to do…' : 'Ask, add detail, or push back…',
        onText: _send,
        onVoice: (path) async {
          await _send(await widget.store.transcribe(path));
          return '';
        },
      ),
    ]);
  }
}

/// The project's switches and the build's page, in a sheet from the settings button (not in the conversation).
void showSessionSettings(BuildContext context, Store store, {required String project, String? taskId, Widget? extra}) {
  final t = taskId == null ? null : store.tasks[taskId];
  store.refreshClaude().catchError((_) {});
  showModalBottomSheet(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (ctx) => ListenableBuilder(
      listenable: store,
      builder: (ctx, _) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            ClaudePicker(store: store),
            const Divider(height: 24),
            Text('Builds in $project', style: Theme.of(ctx).textTheme.titleMedium),
            DontAskSwitch(store: store, project: project),
            EnvSwitch(store: store, project: project),
            ?extra,
            if (t != null) ...[
              const Divider(height: 24),
              Wrap(spacing: 8, runSpacing: 8, children: [
                if (t['branch'] != null)
                  OutlinedButton.icon(
                    onPressed: () => Navigator.push(ctx, MaterialPageRoute(builder: (_) => ChangesScreen(store: store, taskId: taskId!))),
                    icon: const Icon(Icons.difference, size: 18),
                    label: const Text('Review changes'),
                  ),
                OutlinedButton.icon(
                  onPressed: () => Navigator.push(ctx, MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: taskId!))),
                  icon: const Icon(Icons.terminal, size: 18),
                  label: const Text("The build's own page"),
                ),
                if (const ['running', 'waiting_approval'].contains(t['status'])) StopControl(store: store, taskId: taskId!, compact: true),
              ]),
            ],
          ]),
        ),
      ),
    ),
  );
}
