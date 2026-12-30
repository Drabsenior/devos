// Buttons instead of typing an answer (asked 2026-12-23: "a button like deploy … instead of typing out everything … not
// just here, across the platform"): the card of a push or deploy, with the whole command and its own button, and the
// answers to the question a reply or a finished build ends with. Companion side: asks.ts and options.ts, ADR 0019;
// buttons for each of several questions, ADR 0040. The manager's Build and Merge (manager.ts, ADR 0034) use the same
// card, with what it builds or merges in plain words.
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
            if (merge && input['task_id'] != null)   // several builds, or a branch: no one page has its changes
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

const _finished = ['done', 'failed', 'interrupted', 'waiting_you', 'needs_you'];

/// The answers a build offered with the question it ended on, and what you picked of them ([pick], null when nothing).
/// After a pick they stay, to pick something else instead (ADR 0031), until the build asks something new, you write to it,
/// or it is merged or discarded.
({List<Json> options, String? pick}) buildChoice(Store store, String? taskId) {
  const none = (options: <Json>[], pick: null);
  final status = store.tasks[taskId]?['status'];
  if (status == null || const ['merged', 'discarded', 'queued'].contains(status)) return none;
  if (store.tasks[taskId]?['done_at'] != null) return none;
  String? pick;
  for (final e in (store.log[taskId] ?? const <Json>[]).reversed) {
    if (e['kind'] == 'resumed') {
      final d = e['data'] as Json;
      if (d['auto'] == true && pick != null) continue;
      if (d['pick'] == null) return none;
      pick ??= d['pick'] as String;
    }
    if (e['kind'] == 'options') {
      if (pick == null && !_finished.contains(status)) return none;
      return (options: ((e['data'] as Json)['options'] as List).cast<Json>(), pick: pick);
    }
  }
  return none;
}

List<Json> buildOptions(Store store, String? taskId) => buildChoice(store, taskId).options;

/// The reply whose buttons you picked from, while nothing else has been said since: you can still pick another.
Json? pickedReply(List<Json> msgs) {
  for (var i = msgs.length - 1; i >= 0; i--) {
    if (replyOptions(msgs[i]).isEmpty) continue;
    final since = msgs.skip(i + 1).where((m) => m['role'] == 'you');
    if (since.isNotEmpty && since.every((m) => m['choice_of'] == msgs[i]['id'])) return msgs[i];
  }
  return null;
}

/// Whether what a pick started has already finished some work: then taking it back is asked about first.
bool workDone(Store store, List<Json> msgs, Json reply) {
  for (final m in msgs.skip(msgs.indexWhere((m) => m['id'] == reply['id']) + 1)) {
    final raw = m['built'];
    if (raw is! String || raw.isEmpty) continue;
    for (final b in (jsonDecode(raw) as List).cast<Json>()) {
      if (b['how'] != 'queued' && _finished.contains(store.tasks[b['task_id']]?['status'])) return true;
    }
  }
  return false;
}

/// The answers' questions, in order, each with the places of its answers in the list. One without a name when they came
/// without their question (an older companion, a request with its question above).
List<(String, List<int>)> optionQuestions(List<Json> options) {
  final out = <(String, List<int>)>[];
  for (final (i, o) in options.indexed) {
    final q = '${o['question'] ?? ''}';
    final at = out.indexWhere((x) => x.$1 == q);
    at < 0 ? out.add((q, [i])) : out[at].$2.add(i);
  }
  return out;
}

/// What the picked answers say, in the order shown, whatever the order they were tapped in. With several questions, each
/// answer stands under its question, and a question left open says so (ADR 0040).
String pickedAnswers(List<Json> options, Set<int> picked) {
  final questions = optionQuestions(options);
  String of(List<int> at) => [for (final i in at) if (picked.contains(i)) '${options[i]['send'] ?? options[i]['label']}'].join('\n');
  if (questions.length < 2) return of([for (final (_, at) in questions) ...at]);
  return [for (final (q, at) in questions) '$q\n${at.any(picked.contains) ? of(at) : '(not answered yet)'}'].join('\n\n');
}

/// Answers to pick from: a tap picks or unpicks. With several questions, each has its own buttons under it.
class AnswerChips extends StatelessWidget {
  const AnswerChips({super.key, required this.options, required this.picked, required this.onPick});
  final List<Json> options;
  final Set<int> picked;
  final void Function(int i, bool on)? onPick;   // null: locked

  @override
  Widget build(BuildContext context) {
    final questions = optionQuestions(options);
    return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
      for (final (n, (q, at)) in questions.indexed) ...[
        if (questions.length > 1)
          Padding(padding: EdgeInsets.only(top: n == 0 ? 0 : 10, bottom: 2), child: Text(q, style: Theme.of(context).textTheme.titleSmall)),
        Wrap(spacing: 8, runSpacing: 4, children: [
          for (final i in at)
            FilterChip(   // all alike until picked: none is suggested by its looks
              label: Text('${options[i]['label']}', softWrap: true),
              selected: picked.contains(i),
              onSelected: onPick == null ? null : (on) => onPick!(i, on),
            ),
        ]),
      ],
    ]);
  }
}

String _sends(Json o) => '${o['send'] ?? o['label']}';

/// What goes when you pick: one answer as it is; several, in the order shown, as one job to do in that order.
String pickedText(List<Json> options, Set<int> picked) {
  final list = [for (final (i, o) in options.indexed) if (picked.contains(i)) _sends(o)];
  return list.length == 1 ? list.single : 'Do these in this order, as one task:\n${[for (final (i, s) in list.indexed) '${i + 1}. $s'].join('\n')}';
}

/// Which of the answers a message of yours holds.
Set<int> pickedIn(List<Json> options, String? text) {
  if (text == null) return {};
  final lines = {for (final l in text.split('\n')) l.replaceFirst(RegExp(r'^\d+\. '), '').trim()};
  return {for (final (i, o) in options.indexed) if (text == _sends(o) || text.endsWith('\n${_sends(o)}') || lines.contains(_sends(o).trim())) i};
}

/// Before work that is already done is taken back for another choice.
Future<bool> confirmTakeBack(BuildContext context, String next) async =>
    await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Change your pick?'),
        content: Text('What was done for your first pick is taken back, then this starts:\n\n$next'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep the first')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Change')),
        ],
      ),
    ) ==
    true;

/// The answers as buttons (ADR 0031, asked 2026-12-29): one tap sends that answer. Holding one (or a right click) picks
/// several, which go with Send. Afterwards they stay: tapping another stops the first and does that one instead.
class OptionButtons extends StatefulWidget {
  const OptionButtons({super.key, required this.options, required this.onSend, this.picked = const {}, this.workDone = false});
  final List<Json> options;
  final Future<void> Function(String text) onSend;
  /// What was picked before, as far as the Mac knows.
  final Set<int> picked;
  /// The first pick has finished work: another one asks before taking it back.
  final bool workDone;

  @override
  State<OptionButtons> createState() => _OptionButtonsState();
}

class _OptionButtonsState extends State<OptionButtons> with AutomaticKeepAliveClientMixin {
  late Set<int> _sent = {...widget.picked};
  Set<int>? _several;   // picking several: nothing goes until Send
  bool _busy = false;

  /// What's picked stays when the list scrolls them out of sight.
  @override
  bool get wantKeepAlive => _sent.isNotEmpty || _several != null;

  @override
  void didUpdateWidget(OptionButtons old) {
    super.didUpdateWidget(old);
    if (jsonEncode(old.options) != jsonEncode(widget.options)) {
      _sent = {...widget.picked};
      _several = null;
    } else if (widget.picked.isNotEmpty && !_busy) {
      _sent = {...widget.picked};
    }
    updateKeepAlive();
  }

  Future<void> _send(Set<int> picked) async {
    if (_busy || picked.isEmpty || (picked.length == _sent.length && _sent.containsAll(picked))) return;
    final text = _many ? pickedAnswers(widget.options, picked) : pickedText(widget.options, picked), before = _sent;
    _busy = true;
    try {
      if (before.isNotEmpty && widget.workDone && !await confirmTakeBack(context, text)) return;
      if (!mounted) return;
      setState(() {
        _sent = picked;
        _several = null;
      });
      updateKeepAlive();
      await widget.onSend(text);
    } catch (e) {
      if (!mounted) return;
      setState(() => _sent = before);   // it couldn't be kept: they can tap again
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally {
      _busy = false;
    }
  }

  /// Several questions, each with its own answers (ADR 0040).
  bool get _many => optionQuestions(widget.options).length > 1;

  void _toggle(int i) {
    setState(() {
      final set = _several ??= _many ? {..._sent} : {};
      set.contains(i) ? set.remove(i) : set.add(i);
      if (set.isEmpty) _several = null;
    });
    updateKeepAlive();
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final theme = Theme.of(context);
    final shown = _several ?? _sent;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (_many)   // several questions: one tap can't answer them all, so they're picked and then sent
          AnswerChips(options: widget.options, picked: shown, onPick: (i, _) => _toggle(i))
        else
        Wrap(spacing: 8, runSpacing: 4, children: [
          for (final (i, o) in widget.options.indexed)
            GestureDetector(
              onLongPress: () => _toggle(i),
              onSecondaryTap: () => _toggle(i),
              child: FilterChip(   // all alike until picked: none is suggested by its looks
                label: Text('${o['label']}', softWrap: true),
                selected: shown.contains(i),
                onSelected: (_) => _several != null ? _toggle(i) : _send({i}),
              ),
            ),
        ]),
        const SizedBox(height: 4),
        if (_several != null || _many)
          BusyButton(onPressed: _several == null ? null : () => _send(_several!), icon: Icons.send, label: const Text('Send'))
        else
          Text(_sent.isEmpty ? 'Tap to send · hold to pick several' : 'Changed your mind? Tap another: the first one stops.',
              style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.outline)),
      ]),
    );
  }
}
