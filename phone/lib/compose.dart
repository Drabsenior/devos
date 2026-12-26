import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:record/record.dart';

import 'busy.dart';
import 'ideas_screen.dart' show projectLabel;
import 'inbox_screen.dart' show kMemoConfig;
import 'run_status.dart' show ClaudeChip;
import 'screens.dart' show TaskScreen, WhereChoice;
import 'note_screen.dart';
import 'start_where.dart';
import 'live_memo.dart';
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
  final _focus = FocusNode();
  final _rec = AudioRecorder();
  LiveMemo? _live;
  Json _pick = const {};   // the model and effort for the task it starts
  /// A voice memo sent "on hold": the sheet stays open with its words and what DevOS thinks it is, until you pick.
  String? _held;
  bool _chose = false;   // a button on the held memo was used
  /// The memo's words, to correct before anything is done with them (asked 2026-12-18): the Mac's transcript of a held
  /// memo, or the phone's own of one the Mac couldn't take.
  final _words = TextEditingController();
  String? _loadedWords;   // what the transcript said when it was put in the box
  bool get _edited => _loadedWords != null && _words.text.trim() != _loadedWords!.trim();
  /// The Mac couldn't be reached: the memo waits on the phone, with its words made here.
  String? _offlineCid;
  bool _transcribingHere = false, _offlineDone = false;
  DateTime? _recStart;
  Timer? _tick;

  bool _busy = false;
  String? _error;
  late String? _project = widget.store.projects.contains(_lastProject) ? _lastProject : widget.store.projects.firstOrNull;
  bool get _task => widget.kind == 'task';

  @override
  void initState() {
    super.initState();
    _focus.addListener(() => setState(() {}));
    _text.addListener(() => setState(() {}));
    _words.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _tick?.cancel();
    _rec.dispose();
    // Closed while recording (Back, a swipe): what was said is kept and sent, as if Stop. Only Cancel throws it away.
    _live?.stop().catchError((_) => null);
    // Closed with a held memo and no choice made: it's filed as a note (with a chat if it asks something), not left
    // waiting in "Needs a decision".
    if (_held != null && !_chose) {
      final store = widget.store, id = _held!, text = _words.text.trim();
      (_edited && text.isNotEmpty ? store.editThought(id, text, route: false) : Future.value())
          .then((_) => store.releaseThought(id))
          .catchError((_) {});
    }
    // Closed with the phone's words not yet saved: they're kept with the memo.
    if (_offlineCid != null && !_offlineDone && _words.text.trim().isNotEmpty) widget.store.setPhoneText(_offlineCid!, _words.text, edited: _edited).catchError((_) {});
    _words.dispose();
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<void> _record() async {
    final focus = FocusScope.of(context);
    if (!await _rec.hasPermission()) {
      setState(() => _error = 'DevOS needs the microphone. Allow it in Settings → Apps → DevOS.');
      return;
    }
    focus.unfocus();
    if (_task) {
      await _rec.start(kMemoConfig, path: await widget.store.recordingPath());
    } else {
      _live = LiveMemo(widget.store);   // a note streams while you talk: the words come as you go
      await _live!.start();
    }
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
    final live = _live;
    if (live != null) {
      _live = null;
      setState(() {
        _recStart = null;
        _busy = !cancel;
      });
      try {
        if (cancel) {
          await live.cancel();
          return;
        }
        final id = await live.stop();
        if (!mounted) return;
        if (id == null) {
          await _offline(live.cid);
        } else {
          setState(() => _held = id);
        }
      } catch (e) {
        if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
      } finally {
        live.dispose();
        if (mounted) setState(() => _busy = false);
      }
      return;
    }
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
        // Stay here: the words come back, then what it looks like (a fix, a task, a question), and you pick.
        final id = await widget.store.sendRecording(path, hold: true);
        if (!mounted) return;
        if (id == null) {
          _done('Saved on your phone. DevOS sends it as soon as the Mac answers.');
        } else {
          setState(() => _held = id);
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
        final id = await widget.store.startTask(_project!, t, inFolder: lastInFolder, pick: _pick);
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

  /// The Mac didn't answer: the memo waits on the phone. With the speech model here, its words come now, to correct.
  Future<void> _offline(String cid) async {
    final store = widget.store;
    if (!store.speechReady) {
      _done('Saved on your phone. DevOS sends it as soon as the Mac answers. '
          '(To read and correct a note right away when the Mac is out of reach, get the speech model: Notes on this phone.)');
      return;
    }
    setState(() {
      _offlineCid = cid;
      _transcribingHere = true;
    });
    try {
      final words = await store.transcribeHere(cid);
      if (!mounted) return;
      _words.text = words;
      _loadedWords = words;
    } catch (e) {
      if (mounted) setState(() => _error = "Couldn't turn it into words on the phone (${e.toString().replaceFirst('Exception: ', '')}). It's saved; the Mac will.");
    } finally {
      if (mounted) setState(() => _transcribingHere = false);
    }
  }

  Future<void> _saveOffline() async {
    _offlineDone = true;
    await widget.store.setPhoneText(_offlineCid!, _words.text, edited: _edited);
    if (mounted) _done('Saved on your phone with its words. DevOS sends it when the Mac answers.');
  }

  Future<void> _discardOffline() async {
    _offlineDone = true;
    final nav = Navigator.of(context);
    final m = ScaffoldMessenger.of(context);
    await widget.store.deletePhoneNote(_offlineCid!);
    nav.pop();
    m.showSnackBar(const SnackBar(content: Text('Discarded')));
  }

  Widget _offlineView(ThemeData theme) => Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text("Your Mac can't be reached: this note waits on your phone and goes to the Mac when it answers.", style: theme.textTheme.bodySmall),
        const SizedBox(height: 10),
        if (_transcribingHere)
          Row(children: [
            const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
            const SizedBox(width: 8),
            Text('Turning speech into text on the phone…', style: theme.textTheme.bodySmall),
          ])
        else ...[
          TextField(
            controller: _words,
            minLines: 2,
            maxLines: 8,
            style: theme.textTheme.bodyLarge,
            decoration: const InputDecoration(border: OutlineInputBorder(), labelText: 'What you said: correct it if needed'),
          ),
          const SizedBox(height: 10),
          Wrap(spacing: 8, children: [
            BusyButton(onPressed: _words.text.trim().isEmpty ? null : _saveOffline, icon: Icons.save_alt, label: const Text('Save note')),
            BusyButton.text(onPressed: _discardOffline, label: const Text('Discard')),
          ]),
        ],
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
      ]);

  /// Check again what the memo is, with the corrected words.
  Future<void> _recheck() async {
    final text = _words.text.trim();
    if (text.isEmpty) return;
    try {
      await widget.store.editThought(_held!, text);
      setState(() => _loadedWords = text);
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  /// Act on the held memo: start or continue a task, chat about it, keep it as a note, or throw it away.
  Future<void> _act(Json choice) async {
    _chose = true;
    final store = widget.store;
    final nav = Navigator.of(context);
    final m = ScaffoldMessenger.of(context);
    setState(() => _busy = true);
    try {
      // Your corrections are what it becomes, whichever button.
      if (_edited && choice['action'] != 'dismiss' && _words.text.trim().isNotEmpty) await store.editThought(_held!, _words.text.trim(), route: false);
      await store.actOnThought(_held!, const {'start', 'queue', 'new_project'}.contains(choice['action']) ? {...choice, 'pick': _pick} : choice);
      final item = store.inbox[_held!] ?? const {};
      nav.pop();
      switch (choice['action']) {
        case 'start' || 'queue' || 'follow_up' || 'new_project':
          final tid = item['task_id'] as String?;
          if (tid != null && choice['action'] != 'queue') nav.push(MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: tid)));
          if (choice['action'] == 'queue') m.showSnackBar(const SnackBar(content: Text('Queued. It runs after your "before you leave" check.')));
        case 'chat':
          final iid = item['idea_id'] as String?;
          if (iid != null) nav.push(MaterialPageRoute(builder: (_) => NoteScreen(store: store, ideaId: iid)));
        case 'idea':
          final iid = item['idea_id'] as String?;
          m.showSnackBar(SnackBar(
            persist: false,   // with a button, a snack bar would otherwise stay until swiped (2026-12-17)
            content: const Text('Kept as a note'),
            action: iid == null ? null : SnackBarAction(label: 'Open', onPressed: () => nav.push(MaterialPageRoute(builder: (_) => NoteScreen(store: store, ideaId: iid)))),
          ));
        case 'dismiss':
          m.showSnackBar(const SnackBar(content: Text('Discarded')));
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _heldView(ThemeData theme) {
    final item = widget.store.inbox[_held!];
    final status = item?['status'] as String? ?? 'transcribing';
    final words = (item?['text'] as String?) ?? '';
    if (words.isNotEmpty && (_loadedWords == null || (!_edited && words != _loadedWords))) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || (_loadedWords != null && _edited)) return;
        _words.text = words;
        setState(() => _loadedWords = words);
      });
    }
    final s = item?['suggestion'] == null ? null : Store.decode(item!['suggestion'] as String);
    final waiting = status == 'transcribing' || status == 'routing' || status == 'recording';
    final small = theme.textTheme.bodySmall;
    final project = s?['project'] as String?;
    final kind = s?['kind'] as String?;
    final decision = s?['decision'] as String?;
    final chatFirst = s?['answer_now'] == true || kind == 'question';
    // The button for what it looks like comes first and filled; the others follow.
    final taskLabel = kind == 'fix' ? 'Fix it' : 'Start task';
    // A sure guess starts there; otherwise Start asks where (2026-12-25).
    final sure = !unsureWhere(s) && widget.store.projects.contains(project);
    final onProject = sure ? ' · ${projectLabel(project!)}' : '…';
    Future<void> start() async {
      final c = sure
          ? <String, dynamic>{'action': 'start', 'project': project}
          : await askWhere(context, widget.store, guess: project, newName: newNameOf(s), basedOn: basedOnOf(s));
      if (c != null && mounted) await _act(c);
    }
    Future<void> startNew() async {
      final c = await askNewProject(context, widget.store, name: newNameOf(s), basedOn: basedOnOf(s));
      if (c != null && mounted) await _act(c);
    }
    final buttons = <(String, IconData, Future<void> Function())>[
      if (decision == 'follow_up' && (s?['task_id'] as String? ?? '').isNotEmpty)
        ('Continue task', Icons.replay, () => _act({'action': 'follow_up', 'project': project, 'task_id': s!['task_id']})),
      if (decision == 'new_project') (newProjectLabel(s), Icons.create_new_folder_outlined, startNew),
      if (decision == 'new_task' && !chatFirst) ('$taskLabel$onProject', kind == 'fix' ? Icons.build_outlined : Icons.play_arrow, start),
      if (chatFirst) ('Chat', Icons.forum_outlined, () => _act({'action': 'chat'})),
      if (!chatFirst && decision != 'new_task' && decision != 'follow_up' && decision != 'new_project') ('Keep as note', Icons.sticky_note_2_outlined, () => _act({'action': 'idea'})),
    ];
    final labels = buttons.map((b) => b.$1).toSet();
    final more = <(String, IconData, Future<void> Function())>[
      if (newNameOf(s).isNotEmpty && decision != 'new_project') (newProjectLabel(s), Icons.create_new_folder_outlined, startNew),
      if (!labels.any((l) => l.startsWith('Start task') || l.startsWith('Fix it'))) ('$taskLabel$onProject', kind == 'fix' ? Icons.build_outlined : Icons.play_arrow, start),
      if (!labels.contains('Chat')) ('Chat', Icons.forum_outlined, () => _act({'action': 'chat'})),
      if (!labels.contains('Keep as note')) ('Keep as note', Icons.sticky_note_2_outlined, () => _act({'action': 'idea'})),
    ];
    return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (item?['partial'] == 1)
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Text('Only part of this memo reached the Mac: the end may be missing.', style: small?.copyWith(color: theme.colorScheme.error)),
        ),
      if (words.isNotEmpty) ...[
        TextField(
          controller: _words,
          minLines: 1,
          maxLines: 8,
          style: theme.textTheme.bodyLarge,
          decoration: InputDecoration(
            isDense: true,
            border: const OutlineInputBorder(),
            helperText: _edited ? 'Your corrected words are what it becomes' : 'Tap to correct anything misheard',
          ),
        ),
        if (_edited && !waiting)
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(onPressed: _busy ? null : _recheck, icon: const Icon(Icons.refresh, size: 18), label: const Text('Check again what it is')),
          ),
      ],
      const SizedBox(height: 10),
      if (waiting)
        Row(children: [
          const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
          const SizedBox(width: 8),
          Text(status != 'routing' ? 'Turning speech into text…' : 'Working out what it is…', style: small),
        ])
      else ...[
        if (item?['error'] != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(item!['error'] as String, style: small?.copyWith(color: theme.colorScheme.error))),
        if (s != null && s['reason'] != null) Padding(padding: const EdgeInsets.only(bottom: 10), child: Text(s['reason'] as String, style: small)),
        if (words.isEmpty && status == 'new')   // no words (silent, or it couldn't be transcribed): try again or throw away
          Wrap(spacing: 8, runSpacing: 8, children: [
            if (item?['audio'] != null)
              BusyButton.tonal(
                onPressed: _busy ? null : () => widget.store.retranscribe(_held!).catchError((e) => setState(() => _error = '$e')),
                icon: Icons.refresh,
                label: const Text('Try again'),
              ),
            BusyButton.text(onPressed: _busy ? null : () => _act({'action': 'dismiss'}), label: const Text('Discard')),
          ]),
        if (words.isNotEmpty)
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final (i, b) in buttons.indexed)
              i == 0
                  ? BusyButton(onPressed: _busy ? null : b.$3, icon: b.$2, label: Text(b.$1))
                  : BusyButton.tonal(onPressed: _busy ? null : b.$3, icon: b.$2, label: Text(b.$1)),
            for (final b in more) BusyButton.outlined(onPressed: _busy ? null : b.$3, icon: b.$2, label: Text(b.$1)),
            BusyButton.text(onPressed: _busy ? null : () => _act({'action': 'dismiss'}), label: const Text('Discard')),
          ]),
        // Where Start runs, when starting it is what this memo looks like.
        if (words.isNotEmpty && decision == 'new_task' && !chatFirst) ...[
          const SizedBox(height: 12),
          WhereChoice(onChanged: () => setState(() {})),
          const SizedBox(height: 4),
          ClaudeChip(store: widget.store, draft: _pick, onDraft: (p) => setState(() => _pick = p)),
        ],
      ],
      if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
    ]);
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
      persist: false,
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
    final typing = (_focus.hasFocus && MediaQuery.viewInsetsOf(context).bottom > 0) || _text.text.trim().isNotEmpty;
    if (_offlineCid != null) {
      return Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 16), child: SafeArea(top: false, child: _offlineView(theme)));
    }
    if (_held != null) {
      return ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) => Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: SafeArea(top: false, child: _heldView(theme)),
        ),
      );
    }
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
            const SizedBox(height: 8),
            WhereChoice(onChanged: () => setState(() {})),
            const SizedBox(height: 4),
            ClaudeChip(store: widget.store, draft: _pick, onDraft: (p) => setState(() => _pick = p)),
            const SizedBox(height: 8),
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
                      focusNode: _focus,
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
            // Mic when idle, Send while typing: the one leaving slides out sideways, the other slides in.
            AnimatedSwitcher(
              duration: const Duration(milliseconds: 240),
              switchInCurve: Curves.easeOutBack,
              switchOutCurve: Curves.easeIn,
              transitionBuilder: (child, anim) => SlideTransition(
                position: Tween(begin: Offset(child.key == const ValueKey('send') ? 1.2 : -1.2, 0), end: Offset.zero).animate(anim),
                child: FadeTransition(opacity: anim, child: ScaleTransition(scale: anim, child: child)),
              ),
              child: _busy
                  ? const SizedBox(key: ValueKey('busy'), width: 52, height: 52,
                      child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))))
                  : typing && !rec
                  ? IconButton.filled(key: const ValueKey('send'), tooltip: 'Send', iconSize: 24, onPressed: _send, icon: const Icon(Icons.send))
                  : IconButton.filledTonal(
                      key: ValueKey(rec ? 'stop' : 'mic'),
                      tooltip: rec ? (_task ? 'Stop' : 'Stop') : 'Record',
                      iconSize: 26,
                      onPressed: rec ? _stop : _record,
                      icon: Icon(rec ? Icons.stop : Icons.mic_none),
                    ),
            ),
          ]),
          if (rec && _live != null)
            ListenableBuilder(
              listenable: widget.store,
              builder: (context, _) {
                final words = (widget.store.inbox[_live?.id]?['text'] as String?) ?? '';
                return Padding(
                  padding: const EdgeInsets.only(top: 12, left: 8, right: 8),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxHeight: 160),
                    child: SingleChildScrollView(
                      reverse: true,
                      child: Text(words.isEmpty ? 'Your words show here as you talk…' : words,
                          style: words.isEmpty ? theme.textTheme.bodySmall : theme.textTheme.bodyLarge),
                    ),
                  ),
                );
              },
            ),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 8, left: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
        ]),
      ),
    );
  }
}
