// Capturing notes (milestones 3 and 6): type or talk; DevOS cleans a memo up, files it under a project with a guessed
// urgency, and only asks when it sounds like work to start now (nothing starts until you tap).
import 'dart:async';

import 'package:flutter/material.dart';

import 'folder_browser.dart';
import 'ideas_screen.dart';
import 'screens.dart';
import 'send_key.dart';
import 'note_screen.dart' show showNote, NoteScreen;
import 'busy.dart';
import 'choices.dart' show confirmTakeBack;
import 'files.dart';
import 'kept.dart';
import 'look.dart';
import 'memo.dart' show kCutShort;
import 'talking.dart';
import 'phone_notes.dart' show WaitingLines, tellSent;
import 'start_where.dart';
import 'store.dart';

/// Tasks a thought can be sent to as a follow-up (the companion's resumable statuses).
const _followable = {'done', 'failed', 'interrupted', 'needs_you', 'paused_offline', 'paused'};

/// Type or talk, at the bottom of a screen: a note by default, or a message in the conversation it's under. Sent, it's saved
/// on this phone first (the box empties at once), and shown above the box until the Mac has it.
class CaptureBar extends StatefulWidget {
  const CaptureBar({super.key, required this.store, this.to = 'notes', this.hint = 'Jot a note…', this.onText, this.onVoice, this.onWent, this.talk, this.padding = const EdgeInsets.fromLTRB(12, 4, 12, 12)});
  final Store store;
  /// Where it sends (Store.whereOf): what you type is kept for that place, and what still waits to go there shows here.
  final String to;
  final String hint;
  /// What sending does; a note by default.
  final Sent Function(String text)? onText;
  /// What a finished recording does; a new voice note by default.
  final Sent Function(String path)? onVoice;
  /// The Mac has it, and answered this (only while this is still on screen).
  final void Function(Json reply)? onWent;
  /// The page's own recorder, when it has to know this bar is recording (and stops it when the page closes).
  final Talking? talk;
  final EdgeInsets padding;

  @override
  State<CaptureBar> createState() => _CaptureBarState();
}

class _CaptureBarState extends State<CaptureBar> {
  late DraftText _text = _box();
  final _focus = FocusNode();
  DraftText _box() => widget.store.draftText(widget.to)..addListener(() => setState(() {}));
  /// Typing (the keyboard is up, or there are words): the mic slides away and Send takes its place.
  bool _typing(BuildContext context) =>
      (_focus.hasFocus && MediaQuery.viewInsetsOf(context).bottom > 0) || _text.all.trim().isNotEmpty;

  @override
  void initState() {
    super.initState();
    _focus.addListener(() => setState(() {}));
  }

  @override
  void didUpdateWidget(CaptureBar old) {
    super.didUpdateWidget(old);
    if (old.to == widget.to && old.store == widget.store) return;
    _text.dispose();   // another conversation in the same place on the screen: its own words
    _text = _box();
    if (!keepsTalking && widget.talk == null) _talk.stop();   // what you were saying goes where you were saying it
  }

  late final _talk = widget.talk ?? (keepsTalking ? widget.store.talk : Talking(widget.store));
  String get _key => 'capture:${widget.to}';
  String get _sayKey => 'words:${widget.to}';
  bool get _adding => _talk.recordingFor(_sayKey) || _talk.hearing(_sayKey);

  Future<void> _record() async {
    // Taken now: by the time it stops you may be on another page.
    final save = widget.onVoice ?? widget.store.sendRecording, went = widget.onWent, to = widget.to, talk = _talk, key = _key;
    final m = ScaffoldMessenger.of(context);
    try {
      await talk.record(key, label: widget.hint.replaceAll('…', ''), done: (path, cut) async {
        try {
          final s = save(path);
          s.went.then((w) {
            if (mounted && widget.to == to && w.reply != null) went?.call(w.reply!);
          }).ignore();
          if ((cut || !mounted) && m.mounted) m.showSnackBar(SnackBar(content: Text(cut ? kCutShort : 'Voice memo sent')));
        } catch (e) {
          if (m.mounted) m.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
        }
      });
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  void _send(Sent Function() save, void Function(Json)? went) {
    try {
      save().went.then((w) {
        if (mounted && w.reply != null) went?.call(w.reply!);
      });
    } catch (e) {   // it couldn't be saved: the words are still in the box, a recording is still in its file
      if (mounted) showError(context, e);
    }
  }

  void _add() {
    final t = _text.all.trim();
    if (t.isEmpty || _adding) return;
    _send(() {
      final s = (widget.onText ?? widget.store.addThought)(t);
      _text.done();   // only now that it's saved
      return s;
    }, widget.onWent);
  }

  @override
  void dispose() {
    if (!keepsTalking && widget.talk == null) _talk.stop();   // the Mac: left while recording, it's sent as if Stop
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SendKey(onSend: _add, child: MicShown(talk: _talk, owner: _key, child: ListenableBuilder(listenable: _talk, builder: (context, _) => _bar(context))));

  Widget _bar(BuildContext context) {
    final typing = _typing(context);
    return SafeArea(
      top: false,
      child: Padding(
        padding: widget.padding,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          WaitingLines(store: widget.store, to: widget.to),
          _talk.recordingFor(_key)
            ? Row(
                children: [
                  Icon(Icons.fiber_manual_record, color: Colors.red.shade400),
                  const SizedBox(width: 8),
                  Expanded(
                    flex: 2,
                    child: Text(
                      'Recording ${_talk.clock}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                  ),
                  TextButton(onPressed: _talk.cancel, child: const Text('Cancel')),
                  const SizedBox(width: 4),
                  Flexible(flex: 3, child: FilledButton.icon(onPressed: _talk.stop, icon: const Icon(Icons.stop), label: const Text('Stop and send', maxLines: 1, overflow: TextOverflow.ellipsis))),
                ],
              )
            : Row(
                children: [
                  Expanded(
                    child: WithFiles(store: widget.store, box: _text, child: TextField(
                      controller: _text,
                      focusNode: _focus,
                      minLines: 1,
                      maxLines: 4,
                      keyboardType: writingKeyboard,   // wraps long lines; Enter sends on the phone, Shift+Enter on the Mac
                      textInputAction: writingAction(TextInputAction.send),
                      onSubmitted: (_) => _add(),
                      textCapitalization: TextCapitalization.sentences,
                      decoration: InputDecoration(hintText: widget.hint, suffixIcon: AttachButton(store: widget.store, box: _text)),
                    )),
                  ),
                  const SizedBox(width: 8),
                  // Mic when idle; Send while typing. The one leaving slides out sideways, the other slides in.
                  AnimatedSwitcher(
                    duration: const Duration(milliseconds: 240),
                    switchInCurve: Curves.easeOutBack,
                    switchOutCurve: Curves.easeIn,
                    transitionBuilder: (child, anim) => SlideTransition(
                      position: Tween(begin: Offset(child.key == const ValueKey('send') ? 1.2 : -1.2, 0), end: Offset.zero).animate(anim),
                      child: FadeTransition(opacity: anim, child: ScaleTransition(scale: anim, child: child)),
                    ),
                    child: typing
                        ? IconButton.filled(key: const ValueKey('send'), tooltip: 'Send', onPressed: _add, icon: const Icon(Icons.send))
                        : IconButton.filledTonal(key: const ValueKey('mic'), tooltip: 'Record a voice memo', onPressed: _record, icon: const Icon(Icons.mic_none)),
                  ),
                ],
              ),
          // With files attached, what you say goes into the box, to send with them.
          if (_text.files.isNotEmpty && !_talk.recordingFor(_key))
            ContinueByVoice(
              talk: _talk,
              owner: _sayKey,
              label: 'Say it',
              heard: sayInto(widget.store, _text.key, () {
                final here = _text;
                return () => mounted && identical(here, _text) ? here : _talk.boxFor(here.key);
              }(), ScaffoldMessenger.maybeOf(context)),
              onError: (e) => showError(context, e),
            ),
        ]),
      ),
    );
  }
}

void showError(BuildContext context, Object e) =>
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));

/// A note on its way: being transcribed or sorted, just filed, or a request for work that waits for a tap.
class ThoughtCard extends StatefulWidget {
  const ThoughtCard({super.key, required this.store, required this.item});
  final Store store;
  final Json item;

  @override
  State<ThoughtCard> createState() => _ThoughtCardState();
}

class _ThoughtCardState extends State<ThoughtCard> {
  bool _busy = false;
  bool _full = false;

  /// True when the Mac did it.
  Future<bool> _act(Json choice, {bool open = false}) async {
    setState(() => _busy = true);
    try {
      if (!await actOrCopy(context, widget.store, widget.item['id'] as String, choice)) return false;
      final taskId = widget.store.inbox[widget.item['id']]?['task_id'] as String?;
      if (open && taskId != null && mounted) {
        Navigator.push(
          context,
          MaterialPageRoute(
            builder: (_) => TaskScreen(store: widget.store, taskId: taskId),
          ),
        );
      }
      return true;
    } catch (e) {
      if (mounted) showError(context, e);
      return false;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _editText() async {
    final id = widget.item['id'] as String, c = widget.store.draftText('memo:$id', original: widget.item['text'] as String);
    final heard = widget.item['transcript'] as String?;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => SendKey(onSend: () => Navigator.pop(ctx, true), child: AlertDialog(
        title: const Text('Edit'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            WithFiles(
              store: widget.store,
              box: c,
              child: TextField(controller: c, autofocus: true, minLines: 2, maxLines: 6, textCapitalization: TextCapitalization.sentences, decoration: InputDecoration(suffixIcon: AttachButton(store: widget.store, box: c))),
            ),
            if (heard != null && heard != widget.item['text']) ...[
              const SizedBox(height: 10),
              Text('Heard: "$heard"', style: Theme.of(ctx).textTheme.bodySmall),
            ],
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Save and sort again')),
        ],
      )),
    );
    final text = c.all.trim(), changed = text.isNotEmpty && c.changed;
    if (ok == true && changed && mounted) {
      setState(() => _busy = true);
      try {
        final s = widget.store.editThought(id, text);
        c.done();
        await tellSent(context, widget.store, s);
      } catch (e) {
        if (mounted) showError(context, e);
      } finally {
        if (mounted) setState(() => _busy = false);
      }
    } else if (ok != null) {
      c.done();   // Cancel; closed any other way, the words stay for next time
    }
    c.dispose();
  }

  void _choose() => showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => ChooseSheet(
      store: widget.store,
      item: widget.item,
      // The sheet stays open, its button spinning, until the Mac has done it; then it closes (and opens the task).
      onChoice: (c, open) async {
        final sheet = Navigator.of(context);
        final ok = await _act(c);
        if (!mounted) return;
        sheet.pop();
        final taskId = widget.store.inbox[widget.item['id']]?['task_id'] as String?;
        if (ok && open && taskId != null) {
          Navigator.push(context, MaterialPageRoute(builder: (_) => TaskScreen(store: widget.store, taskId: taskId)));
        }
      },
    ),
  );

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final theme = Theme.of(context);
    final status = item['status'] as String;
    final s = item['suggestion'] == null ? null : Store.decode(item['suggestion'] as String);
    final small = theme.textTheme.bodySmall;
    return Card(
      margin: spaced(context, const EdgeInsets.only(bottom: 10)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if ((item['text'] as String).isNotEmpty)
              GestureDetector(   // long notes show 3 lines; tap to read all
                onTap: () => setState(() => _full = !_full),
                child: Text(plainFiles(item['text'] as String),
                    style: theme.textTheme.bodyLarge, maxLines: _full ? null : 3, overflow: _full ? null : TextOverflow.ellipsis),
              ),
            if ((item['text'] as String).isEmpty)
              Text('Voice memo', style: theme.textTheme.bodyLarge?.copyWith(fontStyle: FontStyle.italic)),
            if (item['transcript'] != null && item['transcript'] != item['text'])
              Theme(
                data: theme.copyWith(dividerColor: Colors.transparent),
                child: ExpansionTile(
                  dense: true,
                  tilePadding: EdgeInsets.zero,
                  childrenPadding: const EdgeInsets.only(bottom: 6),
                  expandedAlignment: Alignment.centerLeft,
                  title: Text('What you said', style: theme.textTheme.bodySmall),
                  children: [Text('"${item['transcript']}"', style: theme.textTheme.bodySmall?.copyWith(fontStyle: FontStyle.italic))],
                ),
              ),
            const SizedBox(height: 2),
            Text(
              '${item['source'] == 'voice' ? 'spoken' : 'typed'} · ${addedLabel(item['created_at'] as String)}${item['partial'] == 1 ? ' · only part of it arrived' : ''}'
              '${item['transcript'] == null || item['transcript'] == item['text']
                  ? ''
                  : item['clean'] == item['text']
                  ? ' · cleaned up'
                  : ' · edited'}',
              style: small,
            ),
            const SizedBox(height: 8),
            if (_busy)
              const LinearProgressIndicator()
            else if (status == 'transcribing' || status == 'recording')
              Row(
                children: [
                  const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
                  const SizedBox(width: 8),
                  Text('Turning speech into text…', style: small),
                ],
              )
            else if (status == 'routing')
              Row(
                children: [
                  const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
                  const SizedBox(width: 8),
                  Text('Working out where this goes…', style: small),
                ],
              )
            else if (status == 'new' && s == null) ...[
              Text(
                (item['error'] as String?) ?? "Couldn't sort this automatically.",
                style: small?.copyWith(color: theme.colorScheme.error),
              ),
              Wrap(
                spacing: 8,
                children: [
                  // Try again needs something to work from: the words, or the recording. A memo that never arrived has
                  // neither, so it only offers Dismiss.
                  if ((item['text'] as String).isNotEmpty || item['audio'] != null)
                    BusyButton.text(
                      onPressed: () => (item['text'] as String).isEmpty
                          ? widget.store.retranscribe(item['id'] as String)
                          : widget.store.resortThought(item['id'] as String),
                      label: const Text('Try again'),
                    ),
                  if ((item['text'] as String).isNotEmpty) OutlinedButton(onPressed: _choose, child: const Text('Choose…')),
                  if ((item['text'] as String).isEmpty)
                    BusyButton.text(onPressed: () => _act({'action': 'dismiss'}), label: const Text('Dismiss')),
                ],
              ),
            ] else if (status == 'new') ...[
              _Suggestion(store: widget.store, s: s!),
              const SizedBox(height: 4),
              Wrap(
                spacing: 8,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  ..._primary(s),
                  // Talk it through first: say what it's really about (the project, what you meant), then decide.
                  BusyButton.tonal(
                    icon: Icons.forum_outlined,
                    onPressed: () async {
                      final nav = Navigator.of(context);
                      if (!await _act({'action': 'chat'})) return;
                      final iid = widget.store.inbox[widget.item['id']]?['idea_id'] as String?;
                      if (iid != null) nav.push(MaterialPageRoute(builder: (_) => NoteScreen(store: widget.store, ideaId: iid)));
                    },
                    label: const Text('Chat'),
                  ),
                  if (s['decision'] != 'idea')
                    BusyButton.text(
                      onPressed: () => _act({'action': 'idea', 'project': _noteProject(s)}),
                      label: const Text('Just keep it as a note'),
                    ),
                  TextButton(onPressed: _choose, child: const Text('Something else…')),
                  BusyButton.text(onPressed: _editText, label: const Text('Edit text')),
                ],
              ),
            ] else if (status == 'sent')
              Row(
                children: [
                  Icon(Icons.check_circle, size: 18, color: Colors.green.shade400),
                  const SizedBox(width: 6),
                  Expanded(child: Text('Sent to ${widget.store.tasks[item['task_id']]?['project'] ?? 'a task'}', style: small)),
                  if (item['chosen'] != null && !const [null, 'merged', 'discarded'].contains(widget.store.tasks[item['task_id']]?['status']))
                    TextButton(onPressed: () => changePick(context, widget.store, item), child: const Text('Change')),
                  TextButton(
                    onPressed: () => Navigator.push(
                      context,
                      MaterialPageRoute(
                        builder: (_) => TaskScreen(store: widget.store, taskId: item['task_id'] as String),
                      ),
                    ),
                    child: const Text('Open task'),
                  ),
                ],
              )
            else if (status == 'filed')
              _FiledRow(store: widget.store, ideaId: item['idea_id'] as String?)
            else if (status == 'note') // kept as a plain note before notes were filed by themselves
              Wrap(
                spacing: 8,
                children: [
                  BusyButton(onPressed: () => _act({'action': 'idea'}), label: const Text('File it')),
                  TextButton(onPressed: _choose, child: const Text('Something else…')),
                  BusyButton.text(onPressed: () => _act({'action': 'dismiss'}), label: const Text('Dismiss')),
                ],
              ),
          ],
        ),
      ),
    );
  }

  /// Where a work request goes if kept as a note: its project when DevOS knows it, otherwise "general".
  String? _noteProject(Json s) => widget.store.allProjects.contains(s['project']) ? s['project'] as String : null;

  /// The buttons that take the router's suggestion as it is.
  List<Widget> _primary(Json s) {
    final project = s['project'] as String? ?? '';
    switch (s['decision']) {
      case 'idea': // sorted before notes were filed by themselves
        return [
          BusyButton(onPressed: () => _act({'action': 'idea'}), label: const Text('File it')),
        ];
      case 'new_task':
        return [
          if (unsureWhere(s))
            BusyButton(
              onPressed: () async {
                final c = await askWhere(context, widget.store, guess: project, newName: newNameOf(s), basedOn: basedOnOf(s));
                if (c != null && mounted) await _act(c, open: true);
              },
              label: const Text('Start…'),
            )
          else
            BusyButton(onPressed: () => _act({'action': 'start', 'project': project}, open: true), label: Text(lastInFolder ? 'Start in your folder' : 'Start in a copy')),
          BusyButton.outlined(onPressed: () => _act({'action': 'queue', 'project': project}), label: const Text('Queue')),
        ];
      case 'follow_up':
        return [
          BusyButton(
            onPressed: () => _act({'action': 'follow_up', 'project': project, 'task_id': s['task_id']}, open: true),
            label: const Text('Send as follow-up'),
          ),
        ];
      case 'new_project':
        return [
          BusyButton(
            onPressed: () async {
              final c = await askNewProject(context, widget.store, name: project, basedOn: basedOnOf(s));
              if (c != null && mounted) await _act(c, open: true);
            },
            label: Text('${newProjectLabel(s)}…'),
          ),
        ];
      default:
        return [
          BusyButton(onPressed: () => _act({'action': 'idea'}), label: const Text('File it')),
          BusyButton.outlined(onPressed: () => _act({'action': 'dismiss'}), label: const Text('Dismiss')),
        ];
    }
  }
}

/// "New task in project-a · fairly sure", then the router's reason.
class _Suggestion extends StatelessWidget {
  const _Suggestion({required this.store, required this.s});
  final Store store;
  final Json s;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final c = (s['confidence'] as num?)?.toDouble() ?? 0;
    final (sure, color) = c >= 0.8
        ? ('sure', Colors.green.shade400)
        : c >= 0.5
        ? ('fairly sure', Colors.amber.shade600)
        : ('not sure, check this', Colors.orange.shade700);
    final project = s['project'] as String? ?? '';
    final dup = s['duplicate_of'] as String?;
    final known = store.allProjects.contains(project);
    final (IconData icon, String what) = switch (s['decision']) {
      'idea' when dup != null && dup.isNotEmpty && store.ideas.containsKey(dup) => (
        Icons.notes,
        'Like your note "${store.ideas[dup]!['title']}" ($project)',
      ),
      'idea' => (Icons.notes, 'Note for $project${known ? '' : ' (new project, notes only)'}'),
      'new_task' => (Icons.play_circle_outline, 'New task in $project'),
      'follow_up' => (Icons.reply, 'Follow-up to: ${_short(store.tasks[s['task_id']]?['prompt'] as String? ?? s['task_id'] as String)}'),
      'new_project' => (Icons.create_new_folder_outlined, 'New project: $project'),
      _ => (Icons.notes, 'A note, not about a project'),
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, size: 20, color: theme.colorScheme.primary),
            const SizedBox(width: 8),
            Expanded(child: Text(what, style: theme.textTheme.titleSmall)),
          ],
        ),
        const SizedBox(height: 2),
        Padding(
          padding: const EdgeInsets.only(left: 28),
          child: Text.rich(
            TextSpan(
              children: [
                TextSpan(
                  text: 'DevOS is $sure. ',
                  style: TextStyle(color: color, fontWeight: FontWeight.w600),
                ),
                TextSpan(text: s['reason'] as String? ?? ''),
              ],
            ),
            style: theme.textTheme.bodySmall,
          ),
        ),
      ],
    );
  }
}

String _short(String s) => s.length > 60 ? '${s.substring(0, 60)}…' : s;

/// What was picked for a thought, in a few words: "Fix it · widget".
String pickedLabel(Json item) {
  final c = item['chosen'] == null ? const <String, dynamic>{} : Store.decode(item['chosen'] as String);
  final s = item['suggestion'] == null ? null : Store.decode(item['suggestion'] as String);
  final project = c['project'] == null ? '' : ' · ${projectLabel(c['project'] as String)}';
  return switch (c['action']) {
    'start' => '${s?['kind'] == 'fix' ? 'Fix it' : 'Start task'}$project',
    'queue' => 'Queue$project',
    'follow_up' => 'Continue task$project',
    'new_project' => 'New project$project',
    'idea' => 'Keep as note$project',
    'chat' => 'Chat',
    'dismiss' => 'Discard',
    _ => 'Something else',
  };
}

/// The thought behind a task or a note, when you picked where it went and can still pick something else.
Json? pickedThought(Store store, {String? taskId, String? ideaId}) {
  if (taskId != null && const [null, 'merged', 'discarded'].contains(store.tasks[taskId]?['status'])) return null;
  if (ideaId != null && store.ideas[ideaId]?['task_id'] != null) return null;
  return store.inbox.values
      .where((i) => i['chosen'] != null && (taskId != null ? i['status'] == 'sent' && i['task_id'] == taskId : i['status'] == 'filed' && i['idea_id'] == ideaId))
      .lastOrNull;
}

/// "You picked: Fix it. Change" (ADR 0031).
class PickedLine extends StatelessWidget {
  const PickedLine({super.key, required this.store, required this.item, this.replace = true});
  final Store store;
  final Json item;
  /// It's on the page of what was picked: what comes next takes its place.
  final bool replace;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 12, 0),
        child: Row(children: [
          Expanded(child: Text('You picked: ${pickedLabel(item)}', maxLines: 1, overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.bodySmall)),
          TextButton(onPressed: () => changePick(context, store, item, replace: replace), child: const Text('Change')),
        ]),
      );
}

/// Pick something else for a thought that already went somewhere: the first is stopped and taken back, then this one
/// starts from the beginning.
void changePick(BuildContext context, Store store, Json item, {bool replace = false}) {
  final nav = Navigator.of(context), id = item['id'] as String;
  showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (sheet) => ChooseSheet(
      store: store,
      item: item,
      onChoice: (c, open) async {
        final status = store.tasks[item['task_id']]?['status'];
        if (const ['done', 'failed', 'interrupted', 'waiting_you', 'needs_you'].contains(status) && !await confirmTakeBack(sheet, 'Instead of: ${pickedLabel(item)}')) return;
        if (!sheet.mounted) return;
        try {
          if (!await actOrCopy(sheet, store, id, {...c, 'change': true})) return;
        } catch (e) {
          if (sheet.mounted) showError(sheet, e);
          return;
        }
        if (sheet.mounted) Navigator.pop(sheet);
        final now = store.inbox[id], taskId = now?['task_id'] as String?, ideaId = now?['idea_id'] as String?;
        final Widget? page = open && taskId != null ? TaskScreen(store: store, taskId: taskId) : ideaId != null ? NoteScreen(store: store, ideaId: ideaId) : null;
        if (replace && nav.canPop()) nav.pop();
        if (page != null) nav.push(MaterialPageRoute(builder: (_) => page));
      },
    ),
  );
}

/// Every other place a thought can go.
class ChooseSheet extends StatefulWidget {
  const ChooseSheet({super.key, required this.store, required this.item, required this.onChoice});
  final Store store;
  final Json item;
  final Future<void> Function(Json choice, bool open) onChoice;

  @override
  State<ChooseSheet> createState() => _ChooseSheetState();
}

class _ChooseSheetState extends State<ChooseSheet> {
  String? _project;
  String? _ideaProject;
  Json? _s;

  @override
  void initState() {
    super.initState();
    final s = widget.item['suggestion'] == null ? null : Store.decode(widget.item['suggestion'] as String);
    final p = s?['project'] as String?;
    _project = widget.store.projects.contains(p) ? p : (widget.store.projects.isEmpty ? null : widget.store.projects.first);
    _s = s;
    final all = widget.store.allProjects;
    _ideaProject = all.contains(p) ? p : (all.isEmpty ? null : all.first);
  }

  @override
  Widget build(BuildContext context) {
    final store = widget.store;
    final theme = Theme.of(context);
    final recent = store.sortedTasks.where((t) => t['done_at'] == null && _followable.contains(t['status']) && t['id'] != widget.item['task_id']).take(5).toList();
    final pad = MediaQuery.of(context);
    return Padding(
      padding: EdgeInsets.fromLTRB(
        16,
        0,
        16,
        (pad.viewInsets.bottom > pad.viewPadding.bottom ? pad.viewInsets.bottom : pad.viewPadding.bottom) + 16,
      ),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Keep it as a note in', style: theme.textTheme.titleSmall),
            Row(
              children: [
                Expanded(
                  child: DropdownButton<String>(
                    isExpanded: true,
                    value: _ideaProject,
                    items: [for (final p in store.allProjects) DropdownMenuItem(value: p, child: Text(projectLabel(p)))],
                    onChanged: (v) => setState(() => _ideaProject = v),
                  ),
                ),
                IconButton(
                  tooltip: 'Folder on your Mac',
                  icon: const Icon(Icons.folder_open),
                  onPressed: () async {
                    final n = await pickFolder(context, store);
                    if (n != null && mounted) setState(() => _ideaProject = n);
                  },
                ),
                BusyButton(
                  onPressed: () => widget.onChoice({'action': 'idea', if (_ideaProject != null) 'project': _ideaProject}, false),
                  label: const Text('File it'),
                ),
              ],
            ),
            const Divider(height: 24),
            Text('New task in a project', style: theme.textTheme.titleSmall),
            // The picker on a line of its own: beside both buttons there was no room for it on a phone.
            Row(children: [
              Expanded(
                child: DropdownButton<String>(
                  isExpanded: true,
                  value: _project,
                  items: [for (final p in store.projects) DropdownMenuItem(value: p, child: Text(p, overflow: TextOverflow.ellipsis))],
                  onChanged: (v) => setState(() => _project = v),
                ),
              ),
              IconButton(
                tooltip: 'Folder on your Mac',
                icon: const Icon(Icons.folder_open),
                onPressed: () async {
                  final n = await pickFolder(context, store, needsCode: true);
                  if (n != null && mounted) setState(() => _project = n);
                },
              ),
            ]),
            Wrap(spacing: 8, runSpacing: 4, children: [
              BusyButton(
                onPressed: _project == null ? null : () => widget.onChoice({'action': 'start', 'project': _project}, true),
                label: Text(lastInFolder ? 'Start in your folder' : 'Start in a copy'),
              ),
              BusyButton.outlined(
                onPressed: _project == null ? null : () => widget.onChoice({'action': 'queue', 'project': _project}, false),
                label: const Text('Queue'),
              ),
            ]),
            if (recent.isNotEmpty) ...[
              const Divider(height: 24),
              Text('Follow up on a task', style: theme.textTheme.titleSmall),
              for (final t in recent)
                ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.reply),
                  title: Text(_short(t['prompt'] as String)),
                  subtitle: Text(t['project'] as String),
                  onTap: () => widget.onChoice({'action': 'follow_up', 'project': t['project'], 'task_id': t['id']}, true),
                ),
            ],
            const Divider(height: 24),
            BusyButton.tonal(
              onPressed: () async {
                final c = await askNewProject(context, store, name: newNameOf(_s), basedOn: basedOnOf(_s));
                if (c != null && mounted) await widget.onChoice(c, true);
              },
              icon: Icons.create_new_folder_outlined,
              label: Text('${newProjectLabel(_s)}…'),
            ),
            const Divider(height: 24),
            Wrap(spacing: 8, children: [
              BusyButton.text(onPressed: () => widget.onChoice({'action': 'chat'}, false), label: const Text('Chat about it')),
              BusyButton.text(onPressed: () => widget.onChoice({'action': 'dismiss'}, false), label: const Text('Dismiss')),
            ]),
          ],
        ),
      ),
    );
  }
}

/// "Filed in pay-server · This week (guessed)", with the note one tap away.
class _FiledRow extends StatelessWidget {
  const _FiledRow({required this.store, required this.ideaId});
  final Store store;
  final String? ideaId;

  @override
  Widget build(BuildContext context) {
    final n = store.ideas[ideaId];
    final small = Theme.of(context).textTheme.bodySmall;
    return Row(
      children: [
        Icon(Icons.check_circle, size: 18, color: Colors.green.shade400),
        const SizedBox(width: 6),
        Expanded(
          child: Text(
            n == null
                ? 'Filed'
                : 'Filed in ${projectLabel(n['project'])}${n['project_by'] == 'ai' ? ' (guessed)' : ''} · '
                      '${urgencyLabels[n['urgency']]}${n['urgency_by'] == 'ai' ? ' (guessed)' : ''}',
            style: small,
          ),
        ),
        if (n != null)
          TextButton(
            onPressed: () => showNote(context, store, ideaId!),
            child: const Text('Change'),
          ),
      ],
    );
  }
}
