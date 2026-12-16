import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:record/record.dart';

import 'inbox_screen.dart' show kMemoConfig;
import 'screens.dart' show TaskScreen;
import 'note_screen.dart';
import 'store.dart';

/// The one "+" button. Tapped, it shows two choices beside it, Note and Task; each opens [showCompose].
/// With `noteOnly`, it opens a note straight away (the Notes page).
/// The + button: one box to type or talk into. What it becomes (a task, a chat, a note) comes after (2026-12-14).
class AddFab extends StatelessWidget {
  const AddFab({super.key, required this.store, this.noteOnly = false});
  final Store store;
  final bool noteOnly;

  @override
  Widget build(BuildContext context) =>
      FloatingActionButton(heroTag: 'add', tooltip: 'Add', onPressed: () => showCompose(context, store, 'note'), child: const Icon(Icons.add));
}

Future<void> showCompose(BuildContext context, Store store, String kind) => showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,   // the card below draws its own rounded shape
      elevation: 0,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(8, 0, 8, 8 + MediaQuery.of(ctx).viewInsets.bottom),
        child: Material(
          color: Theme.of(ctx).colorScheme.surfaceContainerLow,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(28)),
          clipBehavior: Clip.antiAlias,
          child: Padding(padding: const EdgeInsets.only(top: 16), child: _Compose(store: store, kind: kind)),
        ),
      ),
    );

String? _lastProject;   // a task goes to the project used last time, until you pick another

class _Compose extends StatefulWidget {
  const _Compose({required this.store, required this.kind});
  final Store store;
  final String kind;
  @override
  State<_Compose> createState() => _ComposeState();
}

class _ComposeState extends State<_Compose> {
  final _text = TextEditingController();
  final _rec = AudioRecorder();
  DateTime? _recStart;
  Timer? _tick;

  bool _busy = false;
  String? _error;
  late String? _project = widget.store.projects.contains(_lastProject) ? _lastProject : widget.store.projects.firstOrNull;
  bool get _task => widget.kind == 'task';

  @override
  void dispose() {
    _tick?.cancel();
    _rec.dispose();
    _text.dispose();
    super.dispose();
  }

  Future<void> _record() async {
    final focus = FocusScope.of(context);
    if (!await _rec.hasPermission()) {
      setState(() => _error = 'DevOS needs the microphone. Allow it in Settings → Apps → DevOS.');
      return;
    }
    focus.unfocus();
    await _rec.start(kMemoConfig, path: await widget.store.recordingPath());
    setState(() {
      _recStart = DateTime.now();
      _error = null;
    });
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      if (DateTime.now().difference(_recStart!) >= const Duration(minutes: 5)) {
        _stop();
      } else {
        setState(() {});
      }
    });
  }

  Future<void> _stop({bool cancel = false}) async {
    _tick?.cancel();
    final path = await _rec.stop();
    setState(() => _recStart = null);
    if (path == null) return;
    if (cancel) {
      try {
        File(path).deleteSync();
      } catch (_) {}
      return;
    }
    setState(() => _busy = true);
    try {
      if (_task) {
        String? words;
        try {
          words = await widget.store.transcribe(path);
          File(path).deleteSync();
        } catch (_) {
          // Couldn't turn it into words now: nothing is lost, it becomes a voice note instead.
          final id = await widget.store.sendRecording(path);
          if (mounted) {
            _done(id == null
                ? "Couldn't reach the Mac, so this is saved on your phone as a voice note. DevOS sends it as soon as the Mac answers."
                : "Couldn't turn it into text right now, so it's kept as a voice note instead.", chat: id);
          }
          return;
        }
        _text.text = [_text.text.trim(), words].where((s) => s.isNotEmpty).join(' ');
      } else {
        final id = await widget.store.sendRecording(path);
        if (!mounted) return;
        if (id == null) {
          _done('Saved on your phone. DevOS sends it as soon as the Mac answers.');
        } else {
          _open(id);
        }
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _send() async {
    final t = _text.text.trim();
    if (t.isEmpty || _busy) return;
    setState(() => _busy = true);
    try {
      if (_task) {
        if (_project == null) throw Exception('Pick a project first');
        _lastProject = _project;
        final id = await widget.store.startTask(_project!, t);
        if (!mounted) return;
        final nav = Navigator.of(context);
        nav.pop();
        nav.push(MaterialPageRoute(builder: (_) => TaskScreen(store: widget.store, taskId: id)));
      } else {
        final id = await widget.store.addThought(t);
        if (mounted) _open(id);
      }
    } catch (e) {
      setState(() {
        _busy = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  /// The note stays open after you add it: keep adding to it, chat about it, or start it as a task.
  void _open(String inboxId) {
    final nav = Navigator.of(context);
    final store = widget.store;
    nav.pop();
    nav.push(MaterialPageRoute(builder: (_) => NoteScreen(store: store, inboxId: inboxId)));
  }

  /// Close and confirm. A note offers "Chat": it opens the note and has Claude answer it, once it's filed.
  void _done(String msg, {String? chat}) {
    final m = ScaffoldMessenger.of(context);
    final nav = Navigator.of(context);
    final store = widget.store;
    nav.pop();
    m.showSnackBar(SnackBar(
      content: Text(msg),
      duration: const Duration(seconds: 6),
      action: chat == null
          ? null
          : SnackBarAction(label: 'Chat', onPressed: () => nav.push(MaterialPageRoute(builder: (_) => NoteScreen(store: store, inboxId: chat, ask: true)))),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final rec = _recStart != null;
    final d = rec ? DateTime.now().difference(_recStart!) : Duration.zero;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
      child: SafeArea(
        top: false,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (_task) ...[
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(children: [
                for (final p in widget.store.projects)
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(label: Text(p), selected: _project == p, onSelected: (_) => setState(() => _project = p)),
                  ),
              ]),
            ),
            const SizedBox(height: 12),
          ],
          Row(children: [
            Expanded(
              child: rec
                  ? Container(
                      height: 52,
                      padding: const EdgeInsets.symmetric(horizontal: 20),
                      decoration: BoxDecoration(color: theme.colorScheme.errorContainer, borderRadius: BorderRadius.circular(28)),
                      child: Row(children: [
                        Icon(Icons.fiber_manual_record, color: Colors.red.shade400, size: 18),
                        const SizedBox(width: 8),
                        Text('Recording ${d.inMinutes}:${(d.inSeconds % 60).toString().padLeft(2, '0')}', style: theme.textTheme.titleMedium),
                        const Spacer(),
                        TextButton(onPressed: () => _stop(cancel: true), child: const Text('Cancel')),
                      ]),
                    )
                  : TextField(
                      controller: _text,
                      minLines: 1,
                      maxLines: 6,
                      enabled: !_busy,
                      keyboardType: TextInputType.text,   // wraps long lines; Enter sends instead of a new line
                      textInputAction: _task ? TextInputAction.go : TextInputAction.send,
                      onSubmitted: (_) => _send(),
                      textCapitalization: TextCapitalization.sentences,
                      decoration: InputDecoration(hintText: _task ? 'Task' : 'Type or talk…'),
                    ),
            ),
            const SizedBox(width: 8),
            IconButton.filledTonal(
              tooltip: rec ? (_task ? 'Stop' : 'Stop and send') : 'Record',
              iconSize: 26,
              onPressed: _busy ? null : (rec ? _stop : _record),
              icon: _busy
                  ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                  : Icon(rec ? Icons.stop : Icons.mic_none),
            ),
          ]),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 8, left: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
        ]),
      ),
    );
  }
}
