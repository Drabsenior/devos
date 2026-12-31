// What a finished build needs from you (asked 2026-12-28: "it's already built, and I'm not seeing what it needs me for"):
// one line that says it, what Claude left for you or asked, and the buttons that do it. On Home under "Needs you", and at
// the top of the note's own page. The Mac works it out from the build's report and git (nextstep.ts).
import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import 'busy.dart';
import 'choices.dart' show OptionButtons;
import 'ideas_screen.dart' show projectLabel;
import 'note_screen.dart' show replyStyle, showNote;
import 'phone_notes.dart' show tellSent;
import 'prompts_screen.dart' show ago;
import 'screens.dart' show ChangesScreen, TaskScreen;
import 'store.dart';

/// Null: no build, or it's still running (or the Mac runs an older DevOS).
Json? nextStepOf(Json idea) => idea['next'] as Json?;

/// What it needs you for, in one line.
String nextStepLine(Json n) {
  final asks = '${n['ask'] ?? ''}'.isNotEmpty;
  return switch (n['stage']) {
    'stopped' => 'The build stopped before it finished',
    'merged' => asks ? 'Built. Claude has a question for you' : 'Built. Is it live yet?',
    _ => switch (n['merge']) {
        'nothing' => asks ? 'Finished, nothing to merge. Claude has a question for you' : 'Finished, with nothing to merge',
        'conflict' => asks ? 'Built. It has a question, and clashes with ${n['base']}' : 'Built, but it clashes with newer work in ${n['base']}',
        _ => asks ? 'Built. Claude has a question for you' : 'Built. Review it, then merge',
      },
  };
}

/// Sent to the build when its branch no longer merges.
String fixClash(Object? base) => 'Your branch no longer merges cleanly into $base. Merge $base into this branch here, resolve the conflicts so both '
    "sides' work is kept, run the tests, and commit the merge on this branch. Don't push, and don't change $base. Then say what clashed and how you resolved it.";

/// Has Claude clear the build's clash with [base], in a new session (the old conversation is long, and loading it again
/// is most of what a fix costs), and says that it was sent: the card or page the button was on goes once the
/// build runs again (2026-12-29: "you just wait for a second, then disappear"). Not sent: [tellSent] says it's kept.
Future<void> askClaudeToFix(BuildContext context, Store store, String taskId, Object? base) async {
  final m = ScaffoldMessenger.maybeOf(context), nav = Navigator.of(context);
  if (await tellSent(context, store, store.taskSay(taskId, fixClash(base), fresh: true)) == null) return;
  m?.showSnackBar(SnackBar(
    persist: false,
    duration: const Duration(seconds: 6),
    content: const Text('Sent to Claude to fix the clash. Merge when it has finished.'),
    action: SnackBarAction(label: 'Watch', onPressed: () => nav.push(MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: taskId)))),
  ));
}

/// Why a build's merge has to wait, while it does: it's on a clash, on something else, or your word is still on its way
/// to the Mac. Null: nothing in the way. [fixing]: the Mac says it's on the clash.
String? claudeBusy(Store store, String taskId, {bool fixing = false}) {
  if (fixing) return 'Claude is fixing the clash…';
  if (const ['running', 'waiting_approval', 'queued', 'paused_offline'].contains(store.tasks[taskId]?['status'])) return 'Claude is working on it…';
  if (store.tasks[taskId]?['status'] == 'paused') return 'The build is paused.';
  return store.waiting('task:$taskId').any((k) => !k.refused) ? 'Waiting to reach $theOther…' : null;
}

/// The button's place while [claudeBusy]: greyed, with a spinner.
class ClaudeBusyButton extends StatelessWidget {
  const ClaudeBusyButton(this.words, {super.key});
  final String words;

  @override
  Widget build(BuildContext context) => FilledButton.icon(
      onPressed: null,
      icon: const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
      label: Text(words, textAlign: TextAlign.center));
}

class NextStepCard extends StatelessWidget {
  const NextStepCard({super.key, required this.store, required this.idea, this.onHome = false});
  final Store store;
  final Json idea;

  /// On Home: with the note's title (a tap opens it).
  final bool onHome;

  @override
  Widget build(BuildContext context) => ListenableBuilder(listenable: store, builder: (context, _) => _card(context));

  Widget _card(BuildContext context) {
    final n = nextStepOf(idea);
    if (n == null) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final id = idea['id'] as String, taskId = idea['task_id'] as String;
    final stage = n['stage'], merge = n['merge'], base = n['base'];
    final ask = '${n['ask'] ?? ''}', todo = '${n['todo'] ?? ''}', did = '${n['did'] ?? ''}';
    // Home shows the first few; the note's page has them all.
    final lines = todo.split('\n'), more = onHome && lines.length > 3 ? lines.length - 3 : 0;
    final options = List<Json>.from((n['options'] as List?) ?? const []);
    void go(Widget w) => Navigator.push(context, MaterialPageRoute(builder: (_) => w));
    Widget words(String t) => MarkdownBody(data: t, styleSheet: replyStyle(theme));
    Widget label(String t) => Padding(padding: const EdgeInsets.only(top: 10, bottom: 2), child: Text(t, style: theme.textTheme.labelLarge));
    Future<void> change(Json c) async => store.updateIdea(id, c);
    Future<void> say(String t, {bool choice = false}) => tellSent(context, store, store.taskSay(taskId, t, choice: choice));

    final review = stage == 'review' && merge != 'nothing';
    final busy = review ? claudeBusy(store, taskId, fixing: n['fixing'] == true) : null;
    final buttons = <Widget>[
      if (busy != null) ...[
        ClaudeBusyButton(busy),
        TextButton(onPressed: () => go(TaskScreen(store: store, taskId: taskId)), child: const Text('Watch')),
      ],
      if (busy == null && review && merge == 'conflict') BusyButton(
          onPressed: () => askClaudeToFix(context, store, taskId, base),
          icon: Icons.build_outlined,
          label: const Text('Have Claude fix the clash'),
          busyLabel: const Text('Sending to Claude…'),
        ),
      if (review && busy == null)
        merge == 'conflict'
            ? OutlinedButton(onPressed: () => go(ChangesScreen(store: store, taskId: taskId)), child: const Text('See the changes'))
            : FilledButton.icon(
                onPressed: () => go(ChangesScreen(store: store, taskId: taskId)), icon: const Icon(Icons.difference, size: 18), label: const Text('Review and merge')),
      if (stage == 'review' && merge == 'nothing')
        BusyButton.tonal(onPressed: () => change({'status': 'dropped'}), icon: Icons.check, label: const Text('Close the note')),
      if (stage == 'merged') BusyButton(onPressed: () => change({'status': 'deployed'}), icon: Icons.check, label: const Text("Yes, it's live")),
      if (stage == 'stopped') BusyButton(onPressed: () => store.resume(taskId), icon: Icons.play_arrow, label: const Text('Continue the build')),
      if (ask.isNotEmpty && options.isEmpty)
        OutlinedButton.icon(onPressed: () => go(TaskScreen(store: store, taskId: taskId)), icon: const Icon(Icons.reply, size: 18), label: const Text('Answer')),
      if (idea['due'] == true)
        BusyButton.text(onPressed: () => change({'snooze_days': 1}), label: Text(stage == 'merged' ? 'Not yet' : 'Tomorrow')),
    ];

    return Card(
      margin: onHome ? EdgeInsets.zero : const EdgeInsets.only(top: 4, bottom: 8),
      color: onHome ? null : theme.colorScheme.tertiaryContainer,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (onHome)
            InkWell(
              onTap: () => showNote(context, store, id),
              child: Row(children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${idea['title']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyLarge),
                    Text('${projectLabel(idea['project'])} · ${ago(n['at'] as String?)}', style: theme.textTheme.bodySmall),
                  ]),
                ),
                const Icon(Icons.chevron_right),
              ]),
            ),
          if (onHome) const SizedBox(height: 8),
          Text(n['fixing'] == true ? 'Built. Merge when the clash is fixed' : nextStepLine(n), style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700)),
          if (merge == 'conflict' && (n['conflicts'] as List?)?.isNotEmpty == true)
            Text(_files((n['conflicts'] as List).cast<String>()), style: theme.textTheme.bodySmall),
          if (ask.isNotEmpty) ...[label('Claude asks'), words(ask)],
          if (options.isNotEmpty) OptionButtons(key: ValueKey('next-options-$taskId'), options: options, onSend: (t) => say(t, choice: true)),
          if (todo.isNotEmpty) ...[label('For you to do or check'), words(more > 0 ? lines.take(3).join('\n') : todo)],
          if (more > 0)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(onPressed: () => showNote(context, store, id), child: Text('$more more')),
            ),
          // Nothing asked or left: what it did, so you know what you're looking at.
          if (ask.isEmpty && todo.isEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: words(did.isEmpty ? 'It left no report. Open it to see what it did.' : did)),
          const SizedBox(height: 10),
          Wrap(spacing: 8, runSpacing: 4, children: buttons),
        ]),
      ),
    );
  }

  static String _files(List<String> f) => 'In ${f.take(3).map((p) => p.split('/').last).join(', ')}${f.length > 3 ? ' and ${f.length - 3} more' : ''}';
}
