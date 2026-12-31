// One page per activity or note (asked 2026-12-18), like an agent chat in Cursor: the conversation and the build in one
// timeline, in order: your messages, Claude's answers, and the build's work as blocks (open while it runs, folded to
// one line once it's done). One box at the bottom with Ask (talk, nothing changes) or Build (the build does it).
// The project's switches live in a settings sheet, out of the way.
import 'package:flutter/material.dart';

import 'choices.dart';
import 'files.dart' show plainFiles;
import 'inbox_screen.dart' show CaptureBar;
import 'kept.dart' show Sent;
import 'needs_card.dart';
import 'look.dart';
import 'note_screen.dart' show ChatBubble;
import 'phone_notes.dart' show WaitingLines;
import 'run_status.dart';
import 'screens.dart' show AnsweredLine, answeredAsk, TaskEntry, ApprovalCard, workingLine, withoutRepeat, DontAskSwitch, EnvSwitch, ChangesScreen, TaskScreen;
import 'store.dart';
import 'up_next.dart';
import 'tune.dart';

const _working = ['running', 'waiting_approval', 'queued', 'paused_offline'];

/// The timeline's widgets, to put in the page's list: messages and build blocks in the order they happened.
/// [onSay] sends a message to the chat: what a reply's buttons do ([of]: the reply they're under).
List<Widget> sessionTimeline(BuildContext context, Store store,
    {String? chatId, String? taskId, Future<void> Function(String id)? onKeep, Future<void> Function(String text, {String? of})? onSay}) {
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
    for (final x in store.tuningsFor(chatId: chatId, taskId: taskId)) ('${x['created_at']}', 'tune', x),
  ]..sort((a, b) => a.$1.compareTo(b.$1));

  // Buttons under a reply: the newest reply's, and the ones you picked from while you can still pick another (ADR 0031).
  Widget buttons(Json m) => OptionButtons(
        key: ValueKey('options-${m['id']}'),
        options: replyOptions(m),
        picked: pickedIn(replyOptions(m), msgs.where((x) => x['choice_of'] == m['id']).lastOrNull?['text'] as String?),
        workDone: workDone(store, msgs, m),
        onSend: (t) => onSay!(t, of: m['id'] as String),
      );
  final last = items.where((x) => x.$2 != 'start' && x.$2 != 'tune').lastOrNull;
  final fresh = onSay != null && last?.$2 == 'msg' && replyOptions(last!.$3).isNotEmpty ? last.$3 : null;
  final earlier = onSay == null ? null : pickedReply(msgs);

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
      out.add(ChatBubble(m: x, store: store, onKeep: onKeep));
      // With newer buttons at the end, the earlier ones stay under their own reply.
      if (fresh != null && x['id'] == earlier?['id'] && x['id'] != fresh['id']) out.add(buttons(x));
    } else if (kind == 'tune') {
      flush();
      out.add(TuneCard(key: ValueKey('tune-${x['id']}'), store: store, tuning: x));
    } else if (kind == 'start') {
      flush();
      out.add(_YouToBuild(text: 'Build started', small: true));
    } else if (x['kind'] == 'resumed') {
      flush();
      final d = x['data'] as Json;
      out.add(_YouToBuild(text: d['auto'] == true ? 'Resumed automatically' : plainFiles(yourWords('${d['message']}'))));
    } else {
      block.add(x);
    }
    if (i == items.length - 1) flush(last: true);
  }
  flush(last: true);

  // Waiting to be sent when the build finishes; and its questions, at the end where you're looking.
  if (t?['next_message'] != null) out.add(_YouToBuild(text: plainFiles(yourWords('${t!['next_message']}')), waiting: true));
  if (t != null) out.add(UpNext(store: store, task: t));
  if (taskId != null) {
    for (final ap in store.pending(taskId)) {
      out.add(Padding(padding: const EdgeInsets.only(top: 6), child: ApprovalCard(key: ValueKey('s-approval-${ap['id']}'), store: store, approval: ap)));
    }
    // What the build asked you for: answered here too, not only on its own page and Home.
    for (final n in store.needsFor(taskId).where((n) => n['status'] == 'open')) {
      out.add(NeedCard(key: ValueKey('s-need-${n['id']}'), store: store, need: n));
    }
  }
  for (final ap in store.pendingChat(chatId)) {
    out.add(ApprovalCard(key: ValueKey('c-approval-${ap['id']}'), store: store, approval: ap));
  }
  final answered = taskId == null ? null : answeredAsk(store, taskId);
  if (answered != null) out.add(AnsweredLine(key: ValueKey('answered-${answered['id']}'), store: store, approval: answered));
  // The answers to the question at the very end: the chat's last reply, or the build when it was the last to speak.
  final choice = buildChoice(store, taskId);
  if (fresh != null) {
    out.add(buttons(fresh));
  } else if (earlier != null) {
    out.add(buttons(earlier));
  }
  if (fresh == null && choice.options.isNotEmpty && (last?.$2 == 'ev' || choice.pick != null)) {
    out.add(OptionButtons(
      key: ValueKey('options-$taskId'),
      options: choice.options,
      picked: pickedIn(choice.options, choice.pick),
      workDone: choice.pick != null && !_working.contains(t?['status']) && t?['status'] != 'paused',
      onSend: (s) async => store.taskSay(taskId!, s, choice: true),
    ));
  }
  if (taskId != null) out.add(WaitingLines(store: store, to: 'task:$taskId'));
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
                  borderRadius: rounded(context, 16),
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

/// A run of the build's work. What Claude says (its messages and its summary) always shows in full; the steps between
/// them (commands, edits, code) fold to one line each (asked 2026-12-23: "don't collapse the text part, only the build
/// codes and things like that"). While it works, its latest steps stay open.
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
  static const _words = {'text', 'result', 'error', 'merged', 'discarded'};
  // Auto's pick and why stays in sight too.
  static bool _isWords(Json e) => _words.contains(e['kind']) || (e['kind'] == 'note' && '${(e['data'] as Json?)?['text']}'.startsWith('Auto picked'));
  bool _open = false;   // the whole build shown (the header); folded by default
  bool? _all;   // every run of steps open or folded; null: the live run's latest steps open
  final _runs = <int, bool>{};   // one run of steps opened or folded by hand

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final steps = widget.entries.where((e) => e['kind'] == 'tool').length;
    final result = widget.entries.lastWhere((e) => e['kind'] == 'result', orElse: () => const {});
    final ok = result.isNotEmpty && (result['data'] as Json)['ok'] == true;
    final taskId = widget.task?['id'] as String?;
    final bg = taskId != null && widget.store.background[taskId]?.isNotEmpty == true;
    final status = widget.live
        ? (widget.task?['status'] == 'waiting_approval' ? 'needs your permission' : bg ? 'answered · background still running' : 'working…')
        : widget.task?['status'] == 'paused'
        ? 'paused'
        : result.isEmpty
        ? 'stopped'
        : ok
        ? 'finished'
        : 'didn\'t finish';

    // Words as they are; the steps between them, run by run.
    final parts = <(bool, List<Json>)>[];
    for (final e in widget.entries) {
      final words = _isWords(e);
      if (!words && parts.isNotEmpty && !parts.last.$1) {
        parts.last.$2.add(e);
      } else {
        parts.add((words, [e]));
      }
    }
    final lastRun = parts.lastIndexWhere((p) => !p.$1);
    final body = <Widget>[];
    for (final (i, (words, list)) in parts.indexed) {
      if (words) {
        body.addAll(list.map((e) => TaskEntry(e: e)));
        continue;
      }
      final open = _runs[i] ?? _all ?? (widget.live && i == lastRun);
      final tools = list.where((e) => e['kind'] == 'tool').length;
      body.add(InkWell(
        onTap: () => setState(() => _runs[i] = !open),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Row(children: [
            Icon(open ? Icons.expand_less : Icons.chevron_right, size: 18, color: theme.colorScheme.outline),
            const SizedBox(width: 4),
            Text(tools == 0 ? 'Details' : '$tools step${tools == 1 ? '' : 's'}',
                style: theme.textTheme.labelMedium?.copyWith(color: theme.colorScheme.outline)),
          ]),
        ),
      ));
      if (open) {
        body.add(Padding(
          padding: const EdgeInsets.only(left: 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [for (final e in list) TaskEntry(e: e)]),
        ));
      }
    }
    // Folded (the default, asked 2026-12-24: "the chat is very messy inside a task … I want the build collapsed by default,
    // just see what I said and the AI's response"): one line, and the build's answer once it has one. Open: all of it.
    final answer = widget.entries.lastWhere(
        (e) => (e['kind'] == 'result' && e['repeat'] != true && '${(e['data'] as Json?)?['text'] ?? ''}'.trim().isNotEmpty) || e['kind'] == 'text',
        orElse: () => const {});
    final failed = result.isNotEmpty && !ok ? result : null;
    final model = widget.task?['run_model'] as String?;
    return Card(
      margin: const EdgeInsets.symmetric(vertical: 6),
      color: theme.colorScheme.surfaceContainerHigh,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        InkWell(
          onTap: () => setState(() {
            _open = !_open;
            _all = null;
            _runs.clear();
          }),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
            child: Row(children: [
              if (widget.live)
                const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
              else
                Icon(ok ? Icons.check_circle : Icons.build_outlined, size: 18, color: ok ? Colors.green : theme.colorScheme.outline),
              const SizedBox(width: 10),
              Expanded(
                  child: Text(
                      [
                        'Build',
                        if (model != null) '${widget.task?['run_why'] != null ? 'Auto: ' : ''}${modelLabel(model)}${widget.task?['run_effort'] != null ? ' ${widget.task!['run_effort']}' : ''}',
                        '$steps step${steps == 1 ? '' : 's'}',
                        status,
                      ].join(' · '),
                      style: theme.textTheme.titleSmall)),
              Tooltip(message: _open ? 'Fold the build' : 'Show all of the build', child: Icon(_open ? Icons.expand_less : Icons.expand_more)),
            ]),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (_open)
              ...body
            else if (!widget.live) ...[
              if (answer.isNotEmpty) TaskEntry(e: answer),
              if (failed != null && !identical(failed, answer)) TaskEntry(e: failed),
            ],
            if (widget.live && widget.task?['status'] == 'running') bg ? BackgroundNote(store: widget.store, taskId: taskId) : workingLine(widget.entries),
            if (widget.live && taskId != null && const ['running', 'waiting_approval'].contains(widget.task?['status']))
              Align(alignment: Alignment.centerLeft, child: StopControl(store: widget.store, taskId: taskId, compact: true)),
          ]),
        ),
      ]),
    );
  }
}

/// The one box, with no Ask/Build switch (asked 2026-12-23: "if I tell it to build it should build, if I ask a question it
/// should answer"): everything goes to Claude, which answers a question and starts (or tells) the build when told to build.
class SessionComposer extends StatefulWidget {
  const SessionComposer({super.key, required this.store, required this.to, required this.onAsk, required this.onVoice, required this.onBuild, required this.writing, required this.buildWorking, this.full = true, this.held = false});
  final Store store;
  final bool full;   // Ask has full access (activities always do; a note has a switch)
  final String to;   // where it sends, as CaptureBar.to
  final Sent Function(String text) onAsk;
  final Sent Function(String path) onVoice;
  final Future<void> Function(String text) onBuild;
  final bool writing, buildWorking, held;   // held: a card in the conversation waits for a tap
  @override
  State<SessionComposer> createState() => _SessionComposerState();
}

class _SessionComposerState extends State<SessionComposer> {
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(mainAxisSize: MainAxisSize.min, children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
        child: Row(children: [
          Icon(Icons.auto_awesome_outlined, size: 14, color: theme.colorScheme.outline),
          const SizedBox(width: 6),
          Expanded(
            child: Text(
              widget.buildWorking
                  ? 'Ask anything. Tell it to change something and the build gets it when it finishes'
                  : 'Ask anything, or tell it to build or fix: Claude starts the build',
              style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.outline),
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ]),
      ),
      CaptureBar(
        store: widget.store,
        hint: widget.held ? 'Tap a button above, or say something else…' : widget.writing ? 'Claude is writing…' : 'Ask, or say what to build…',
        to: widget.to,
        onText: widget.onAsk,
        onVoice: widget.onVoice,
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
