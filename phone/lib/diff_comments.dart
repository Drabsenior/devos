// Line comments on a build's changes (asked 2026-12-26): tap a line in a diff, type or say what's wrong, and send all
// the comments to the same build as one follow-up. Unsent ones are kept on this phone. Both diff views (the Changes
// screen and the desktop's one-file page) use what's here.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'busy.dart';
import 'files.dart';
import 'memo.dart';
import 'phone_notes.dart' show tellSent;
import 'send_key.dart';
import 'store.dart';

/// One line of a file's diff, with its number in the old and the new version of the file.
class DiffLine {
  const DiffLine(this.raw, {this.oldLine, this.newLine});
  final String raw;
  final int? oldLine, newLine;

  /// Headers (`@@`) and "no newline" notes are not lines of the file.
  bool get commentable => oldLine != null || newLine != null;

  /// A removed line is numbered in the old version; everything else in the new one.
  String get side => newLine == null ? 'old' : 'new';
  int? get line => newLine ?? oldLine;

  /// The line itself, without the diff's +, - or space.
  String get code => raw.isEmpty ? '' : raw.substring(1).replaceAll('\r', '');
}

final _hunk = RegExp(r'^@@+ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@');

/// A file's patch (from its first `@@`) as numbered lines.
List<DiffLine> parseDiff(String patch) {
  if (patch.isEmpty) return const [];
  final lines = patch.split('\n');
  if (lines.last.isEmpty) lines.removeLast();
  var oldAt = 0, newAt = 0, inHunk = false;
  return [
    for (final l in lines)
      if (_hunk.firstMatch(l) case final m?)
        () {
          oldAt = int.parse(m[1]!);
          newAt = int.parse(m[2]!);
          inHunk = true;
          return DiffLine(l);
        }()
      else if (!inHunk || l.startsWith('\\'))
        DiffLine(l)
      else if (l.startsWith('+'))
        DiffLine(l, newLine: newAt++)
      else if (l.startsWith('-'))
        DiffLine(l, oldLine: oldAt++)
      else
        DiffLine(l, oldLine: oldAt++, newLine: newAt++),
  ];
}

/// What you said about one line.
class DiffComment {
  const DiffComment({required this.path, required this.line, required this.side, required this.code, required this.text});
  DiffComment.on(this.path, DiffLine l, this.text)
      : line = l.line,
        side = l.side,
        code = l.code;
  DiffComment.fromJson(Json j)
      : path = j['path'] as String,
        line = j['line'] as int?,
        side = j['side'] as String,
        code = j['code'] as String,
        text = j['text'] as String;

  final String path, side, code, text;
  final int? line;

  Json toJson() => {'path': path, 'line': line, 'side': side, 'code': code, 'text': text};

  /// The same place in the same file: one comment per line.
  bool sameLine(DiffComment o) => o.path == path && o.side == side && o.line == line && o.code == code;

  /// Is it about this line of this file? The number and the text both have to match, so a comment never moves to
  /// another line after the file has changed.
  bool isOn(String file, DiffLine l) => l.commentable && file == path && l.side == side && l.line == line && l.code == code;

  String get where => '$path${line == null ? '' : ':$line'}${side == 'old' ? ' (removed)' : ''}';
}

/// Unsent comments by build, kept on this phone. Its own notifier: the Mac's events don't redraw long diffs.
class DiffComments extends ChangeNotifier {
  static const _key = 'diff_comments';
  final Map<String, List<DiffComment>> _by = {};

  List<DiffComment> of(String taskId) => _by[taskId] ?? const [];

  void load(SharedPreferences prefs) {
    try {
      for (final e in (jsonDecode(prefs.getString(_key) ?? '{}') as Json).entries) {
        _by[e.key] = [for (final c in e.value as List) DiffComment.fromJson(c as Json)];
      }
    } catch (_) {}
  }

  Future<void> _save() async => (await SharedPreferences.getInstance())
      .setString(_key, jsonEncode({for (final e in _by.entries) e.key: [for (final c in e.value) c.toJson()]}));

  /// Add or replace the comment on a line; empty text removes it. `notify: false` while it's being typed, so the diff
  /// behind the box isn't redrawn at every letter ([changed] redraws it).
  void put(String taskId, DiffComment c, {bool notify = true}) {
    final list = [...of(taskId)];
    final at = list.indexWhere(c.sameLine);
    if (c.text.trim().isEmpty) {
      if (at >= 0) list.removeAt(at);
    } else if (at >= 0) {
      list[at] = c;
    } else {
      list.add(c);
    }
    list.isEmpty ? _by.remove(taskId) : _by[taskId] = list;
    _save();
    if (notify) notifyListeners();
  }

  void remove(String taskId, DiffComment c) => put(taskId, DiffComment(path: c.path, line: c.line, side: c.side, code: c.code, text: ''));

  /// The Mac has these: they're not waiting any more. One edited meanwhile stays.
  void sent(String taskId, List<DiffComment> gone) {
    final list = [for (final c in of(taskId)) if (!gone.any((g) => g.sameLine(c) && g.text == c.text)) c];
    list.isEmpty ? _by.remove(taskId) : _by[taskId] = list;
    _save();
    notifyListeners();
  }

  void clear(String taskId) {
    if (_by.remove(taskId) == null) return;
    _save();
    notifyListeners();
  }

  void changed() => notifyListeners();
}

/// In file order, the way they're sent and listed.
List<DiffComment> inOrder(List<DiffComment> l) => [...l]..sort((a, b) {
      final p = a.path.compareTo(b.path);
      return p != 0 ? p : (a.line ?? 0).compareTo(b.line ?? 0);
    });

/// Can this build be given comments at all (it has a branch with changes to talk about)?
bool takesComments(Json? t) => t != null && t['branch'] != null && !const ['merged', 'discarded', 'queued'].contains(t['status']);

/// Why the comments can't go right now, or null when they can.
String? whyNotSend(Json? t) => switch (t?['status']) {
      'done' || 'failed' || 'interrupted' || 'needs_you' || 'waiting_you' || 'paused' => null,
      'running' || 'waiting_approval' => 'The build is still working: send them when it finishes.',
      _ => 'The build can\'t take them yet: send them when it has finished.',
    };

/// The lines of one file's diff, each one tappable, with its comment under it. Wrap in a [ListenableBuilder] of the
/// store's comments. `paint` draws one line the way the view it's in does.
List<Widget> commentableLines(BuildContext context, {
  required Store store,
  required String? taskId,
  required String path,
  required List<DiffLine> lines,
  required Widget Function(DiffLine) paint,
}) {
  if (taskId == null) return [for (final l in lines) paint(l)];
  final mine = store.diffComments.of(taskId).where((c) => c.path == path).toList();
  final shown = <DiffComment>{};
  return [
    for (final l in lines)
      if (!l.commentable)
        paint(l)
      else
        () {
          final c = mine.where((c) => c.isOn(path, l)).firstOrNull;
          if (c != null) shown.add(c);
          void open() => showCommentBox(context, store, taskId, c ?? DiffComment.on(path, l, ''));
          final row = InkWell(onTap: open, child: paint(l));
          return c == null
              ? row
              : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [row, CommentBubble(comment: c, onTap: open)]);
        }(),
    // Their line isn't in this view (the file changed since, or only the newest changes are shown).
    for (final c in mine.where((c) => !shown.contains(c)))
      CommentBubble(comment: c, quote: true, onTap: () => showCommentBox(context, store, taskId, c)),
  ];
}

/// A comment as it sits under its line. `quote`: its line isn't shown, so it says which it was.
class CommentBubble extends StatelessWidget {
  const CommentBubble({super.key, required this.comment, required this.onTap, this.quote = false});
  final DiffComment comment;
  final VoidCallback onTap;
  final bool quote;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 2, 8, 6),
      child: Material(
        color: theme.colorScheme.tertiaryContainer,
        borderRadius: BorderRadius.circular(10),
        child: InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(10),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Icon(Icons.mode_comment_outlined, size: 16, color: theme.colorScheme.onTertiaryContainer),
              const SizedBox(width: 8),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  if (quote)
                    Text('${comment.line == null ? 'On' : 'Line ${comment.line}:'} ${comment.code.trim()}',
                        maxLines: 1, overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodySmall?.copyWith(fontFamily: 'monospace', color: theme.colorScheme.onTertiaryContainer)),
                  Text(plainFiles(comment.text), style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onTertiaryContainer)),
                ]),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}

/// Write or change the comment on a line. What's in the box is saved as you go, so nothing is lost by closing it or
/// switching apps; Cancel puts back what was there before.
Future<void> showCommentBox(BuildContext context, Store store, String taskId, DiffComment comment) async {
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    enableDrag: false,   // a swipe would close it in the middle of a recording
    showDragHandle: false,
    builder: (ctx) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(ctx).bottom),
      child: CommentBox(store: store, taskId: taskId, comment: comment),
    ),
  );
  store.diffComments.changed();
}

class CommentBox extends StatefulWidget {
  const CommentBox({super.key, required this.store, required this.taskId, required this.comment});
  final Store store;
  final String taskId;
  final DiffComment comment;

  @override
  State<CommentBox> createState() => _CommentBoxState();
}

class _CommentBoxState extends State<CommentBox> {
  late final _text = FileText(all: widget.comment.text);
  // The DevOS mic, as for a follow-up: the words land in the box to check.
  MemoRecorder? _rec;   // made at the first tap of the mic
  bool _recording = false, _hearing = false;
  bool _cancelled = false;   // Cancel: what's being recorded or turned into words is thrown away with the rest
  late String _last = widget.comment.text;   // what's in the box, also once it's closed
  String? _error;

  @override
  void initState() {
    super.initState();
    // Every change, a file you attached included, is kept.
    _text.addListener(() => _keep(_text.all));
  }

  bool get _had => widget.comment.text.isNotEmpty;

  void _keep(String text) {
    if (text == _last) return;
    _last = text;
    final c = widget.comment;
    widget.store.diffComments
        .put(widget.taskId, DiffComment(path: c.path, line: c.line, side: c.side, code: c.code, text: text.trim()), notify: false);
  }

  void _close(String keep) {
    _keep(keep);
    Navigator.pop(context);
  }

  @override
  void dispose() {
    final rec = _rec;
    if (rec != null) {
      // Closed while recording: thrown away if you said Cancel; otherwise what you said still ends up in the comment.
      (_cancelled ? rec.cancel() : _heard()).whenComplete(rec.dispose).ignore();
    }
    _text.dispose();
    super.dispose();
  }

  void _add(String words) {
    if (_cancelled) return;
    final had = splitFiles(_last);
    final all = [had.words.trim(), words.trim()].where((x) => x.isNotEmpty).join(' ');
    _keep(joinFiles(all, had.files));
    if (mounted) {
      _text.text = all;
    } else {
      widget.store.diffComments.changed();
    }
  }

  /// Stop, and put what was said into the box. Returns what to tell you when it couldn't be turned into words (the
  /// recording is then kept as a voice note, as everywhere).
  Future<String?> _heard() async {
    final path = await _rec!.stop();
    if (mounted) {
      setState(() {
        _recording = false;
        _hearing = path != null;
      });
    }
    return path == null ? null : dictateInto(widget.store, path, _add, cut: _rec!.cut);
  }

  Future<void> _mic() async {
    setState(() => _error = null);
    try {
      final rec = _rec ??= MemoRecorder(widget.store);
      if (_recording) {
        final said = await _heard();
        if (said != null && mounted) setState(() => _error = said);
        return;
      }
      if (!await rec.hasPermission()) throw Exception('DevOS needs the microphone. Allow it in Settings → Apps → DevOS.');
      await rec.start();
      if (!mounted) return rec.cancel();
      setState(() => _recording = true);
    } catch (e) {
      if (mounted) setState(() => _error = busyError(e));
    } finally {
      if (mounted) setState(() => _hearing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final c = widget.comment;
    final busy = _recording || _hearing;
    return PopScope(
      canPop: !busy,
      child: SafeArea(
        top: false,
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 12),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(c.where, style: theme.textTheme.labelMedium, maxLines: 2, overflow: TextOverflow.ellipsis),
            const SizedBox(height: 4),
            Text(c.code.trim().isEmpty ? '(empty line)' : c.code.trim(),
                maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall?.copyWith(fontFamily: 'monospace')),
            const SizedBox(height: 12),
            Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
              Expanded(
                child: SendKey(onSend: busy ? null : () => _close(_text.all), child: WithFiles(store: widget.store, box: _text, child: TextField(
                  controller: _text,
                  autofocus: !_had,
                  minLines: 1,
                  maxLines: 6,
                  textCapitalization: TextCapitalization.sentences,
                  decoration: InputDecoration(
                    border: const OutlineInputBorder(),
                    hintText: _recording ? 'Listening… tap stop when done' : _hearing ? 'Turning it into text…' : "What's wrong here?",
                    suffixIcon: AttachButton(store: widget.store, box: _text),
                  ),
                ))),
              ),
              const SizedBox(width: 4),
              IconButton(
                tooltip: _recording ? 'Stop' : 'Say it',
                onPressed: _hearing ? null : _mic,
                style: _recording ? IconButton.styleFrom(backgroundColor: theme.colorScheme.errorContainer) : null,
                icon: _hearing
                    ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                    : Icon(_recording ? Icons.stop : Icons.mic_none),
              ),
            ]),
            if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
            const SizedBox(height: 8),
            Row(children: [
              if (_had)
                IconButton(tooltip: 'Delete comment', onPressed: busy ? null : () => _close(''), icon: const Icon(Icons.delete_outline)),
              const Spacer(),
              TextButton(
                onPressed: () {
                  _cancelled = true;
                  _close(c.text);
                },
                child: const Text('Cancel'),
              ),
              const SizedBox(width: 8),
              FilledButton(onPressed: busy ? null : () => _close(_text.all), child: const Text('Save')),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// "Send 3 comments", under a diff. Nothing while there are none. `onSent`: after the Mac took them.
class SendCommentsBar extends StatelessWidget {
  const SendCommentsBar({super.key, required this.store, required this.taskId, this.onSent});
  final Store store;
  final String taskId;
  final VoidCallback? onSent;

  Future<void> _send(BuildContext context) async {
    final messenger = ScaffoldMessenger.of(context);
    final n = store.diffComments.of(taskId).length;
    try {
      final sent = store.sendComments(taskId);   // saved on this phone when this returns; throws when it couldn't be
      if (sent == null) return;
      // Says where they are when the Mac doesn't have them yet; they then wait on the build's page.
      if (await tellSent(context, store, sent) != null) {
        messenger.showSnackBar(SnackBar(content: Text('Sent ${n == 1 ? 'your comment' : '$n comments'}. The build is working on ${n == 1 ? 'it' : 'them'}.')));
      }
      onSent?.call();
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(busyError(e, "Couldn't send them (they're still here)"))));
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: Listenable.merge([store, store.diffComments]),
        builder: (context, _) {
          final n = store.diffComments.of(taskId).length;
          final t = store.tasks[taskId];
          if (n == 0 || !takesComments(t)) return const SizedBox.shrink();
          final why = whyNotSend(t);
          return Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(children: [
                IconButton(
                  tooltip: 'See your comments',
                  onPressed: () => showAllComments(context, store, taskId),
                  icon: const Icon(Icons.format_list_bulleted),
                ),
                const SizedBox(width: 4),
                Expanded(
                  child: BusyButton(
                    onPressed: why != null ? null : () => _send(context),
                    icon: Icons.send,
                    label: Text('Send $n comment${n == 1 ? '' : 's'}'),
                  ),
                ),
              ]),
              if (why != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(why, textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodySmall)),
            ]),
          );
        },
      );
}

/// Every unsent comment of a build, also ones whose line isn't on screen. Tap one to change it.
Future<void> showAllComments(BuildContext context, Store store, String taskId) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (context) => ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.75),
        child: ListenableBuilder(
          listenable: store.diffComments,
          builder: (context, _) {
            final list = inOrder(store.diffComments.of(taskId));
            return SafeArea(
              top: false,
              child: ListView(shrinkWrap: true, padding: const EdgeInsets.symmetric(vertical: 8), children: [
                if (list.isEmpty) const Padding(padding: EdgeInsets.all(16), child: Text('No comments left.')),
                for (final c in list)
                  ListTile(
                    title: Text(c.text),
                    subtitle: Text('${c.where}\n${c.code.trim()}', maxLines: 2, overflow: TextOverflow.ellipsis),
                    onTap: () => showCommentBox(context, store, taskId, c),
                    trailing: IconButton(tooltip: 'Delete comment', icon: const Icon(Icons.delete_outline), onPressed: () => store.diffComments.remove(taskId, c)),
                  ),
              ]),
            );
          },
        ),
      ),
    );

/// "Since your comments" or "All changes": shown once comments have been sent to a build.
class SinceChoice extends StatelessWidget {
  const SinceChoice({super.key, required this.changes, required this.onView});
  final Json changes;
  final ValueChanged<String> onView;

  @override
  Widget build(BuildContext context) {
    if (changes['comments_sent'] == null) return const SizedBox.shrink();
    final since = changes['since_comments'] == true;
    return Wrap(spacing: 8, runSpacing: 4, children: [
      ChoiceChip(label: const Text('Since your comments'), selected: since, onSelected: (_) => onView('comments')),
      ChoiceChip(label: const Text('All changes'), selected: !since, onSelected: (_) => onView('all')),
    ]);
  }
}
