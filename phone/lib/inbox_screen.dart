// Capturing notes (milestones 3 and 6): type or talk; DevOS cleans a memo up, files it under a project with a guessed
// urgency, and only asks when it sounds like work to start now (nothing starts until you tap).
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:record/record.dart';

import 'live_memo.dart' show kRecordService;

import 'ideas_screen.dart';
import 'screens.dart';
import 'note_screen.dart' show showNote, NoteScreen;
import 'busy.dart';
import 'store.dart';

/// How every memo is recorded: AAC at 32 kbit/s, 16 kHz mono. Clear speech at about 240 KB a minute (WAV was 2 MB),
/// so a long memo uploads in seconds over mobile data. The Mac converts it for Whisper.
const kMemoConfig = RecordConfig(encoder: AudioEncoder.aacLc, sampleRate: 16000, numChannels: 1, bitRate: 32000, autoGain: true, noiseSuppress: true,
    androidConfig: kRecordService);

/// Tasks a thought can be sent to as a follow-up (the companion's resumable statuses).
const _followable = {'done', 'failed', 'interrupted', 'needs_you', 'paused_offline'};

/// Type or talk a note at the bottom of the Notes screen. DevOS files it by itself: nothing to pick first.
class CaptureBar extends StatefulWidget {
  const CaptureBar({super.key, required this.store, this.onSent, this.hint = 'Jot a note…', this.onText, this.onVoice});
  final Store store;
  final VoidCallback? onSent;
  final String hint;
  /// What sending does; a note by default.
  final Future<void> Function(String text)? onText;
  /// What a finished recording does; a new voice note by default. Returns null when it stays on the phone for later.
  final Future<String?> Function(String path)? onVoice;

  @override
  State<CaptureBar> createState() => _CaptureBarState();
}

class _CaptureBarState extends State<CaptureBar> {
  final _text = TextEditingController();
  final _focus = FocusNode();
  /// Typing (the keyboard is up, or there are words): the mic slides away and Send takes its place.
  bool _typing(BuildContext context) =>
      (_focus.hasFocus && MediaQuery.viewInsetsOf(context).bottom > 0) || _text.text.trim().isNotEmpty;

  @override
  void initState() {
    super.initState();
    _focus.addListener(() => setState(() {}));
    _text.addListener(() => setState(() {}));
  }

  bool _sending = false;
  final _rec = AudioRecorder();
  DateTime? _recStart;
  Timer? _recTick;
  static const _maxMemo = Duration(minutes: 5);

  Future<void> _record() async {
    if (!await _rec.hasPermission()) {
      if (mounted) showError(context, 'DevOS needs the microphone to record memos. Allow it in Settings → Apps → DevOS.');
      return;
    }
    await _rec.start(kMemoConfig, path: await widget.store.recordingPath());
    setState(() => _recStart = DateTime.now());
    _recTick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      if (DateTime.now().difference(_recStart!) >= _maxMemo) {
        _stop(send: true);
      } else {
        setState(() {});
      }
    });
  }

  Future<void> _stop({required bool send}) async {
    _recTick?.cancel();
    final path = await _rec.stop();
    setState(() => _recStart = null);
    if (path == null) return;
    if (!send) {
      try {
        File(path).deleteSync();
      } catch (_) {}
      return;
    }
    setState(() => _sending = true);
    try {
      final id = await (widget.onVoice ?? widget.store.sendRecording)(path);
      if (id == null && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
            content: Text("Saved on your phone. DevOS sends it as soon as the Mac answers."), duration: Duration(seconds: 6)));
      }
      widget.onSent?.call();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _add() async {
    final t = _text.text.trim();
    if (t.isEmpty || _sending) return;
    setState(() => _sending = true);
    try {
      await (widget.onText ?? widget.store.addThought)(t);
      _text.clear();
      widget.onSent?.call();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  void dispose() {
    _recTick?.cancel();
    _rec.dispose();
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final typing = _typing(context);
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 4, 12, 12),
        child: _recStart != null
            ? Row(
                children: [
                  Icon(Icons.fiber_manual_record, color: Colors.red.shade400),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      'Recording ${_clock(DateTime.now().difference(_recStart!))}',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                  ),
                  TextButton(onPressed: () => _stop(send: false), child: const Text('Cancel')),
                  const SizedBox(width: 4),
                  FilledButton.icon(onPressed: () => _stop(send: true), icon: const Icon(Icons.stop), label: const Text('Stop and send')),
                ],
              )
            : Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _text,
                      focusNode: _focus,
                      minLines: 1,
                      maxLines: 4,
                      enabled: !_sending,
                      keyboardType: TextInputType.text,   // wraps long lines; Enter sends
                      textInputAction: TextInputAction.send,
                      onSubmitted: (_) => _add(),
                      textCapitalization: TextCapitalization.sentences,
                      decoration: InputDecoration(hintText: widget.hint),
                    ),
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
                    child: _sending
                        ? const SizedBox(key: ValueKey('busy'), width: 48, height: 48,
                            child: Center(child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))))
                        : typing
                        ? IconButton.filled(key: const ValueKey('send'), tooltip: 'Send', onPressed: _add, icon: const Icon(Icons.send))
                        : IconButton.filledTonal(key: const ValueKey('mic'), tooltip: 'Record a voice memo', onPressed: _record, icon: const Icon(Icons.mic_none)),
                  ),
                ],
              ),
      ),
    );
  }
}

String _clock(Duration d) => '${d.inMinutes}:${(d.inSeconds % 60).toString().padLeft(2, '0')}';

void showError(BuildContext context, Object e) =>
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));

String _ago(String iso) {
  final t = DateTime.tryParse(iso)?.toLocal();
  if (t == null) return '';
  final d = DateTime.now().difference(t);
  if (d.inMinutes < 1) return 'just now';
  if (d.inHours < 1) return '${d.inMinutes} min ago';
  if (d.inDays < 1) return '${d.inHours} h ago';
  return '${t.day}/${t.month}';
}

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
      await widget.store.actOnThought(widget.item['id'] as String, choice);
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
    final c = TextEditingController(text: widget.item['text'] as String);
    final heard = widget.item['transcript'] as String?;
    final text = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Edit'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            TextField(controller: c, autofocus: true, minLines: 2, maxLines: 6, textCapitalization: TextCapitalization.sentences),
            if (heard != null && heard != widget.item['text']) ...[
              const SizedBox(height: 10),
              Text('Heard: "$heard"', style: Theme.of(ctx).textTheme.bodySmall),
            ],
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, c.text), child: const Text('Save and sort again')),
        ],
      ),
    );
    c.dispose();
    if (text == null || text.trim().isEmpty || text.trim() == widget.item['text']) return;
    setState(() => _busy = true);
    try {
      await widget.store.editThought(widget.item['id'] as String, text);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _choose() => showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => _ChooseSheet(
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
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if ((item['text'] as String).isNotEmpty)
              GestureDetector(   // long notes show 3 lines; tap to read all
                onTap: () => setState(() => _full = !_full),
                child: Text(item['text'] as String,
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
              '${item['source'] == 'voice' ? 'spoken' : 'typed'} · ${_ago(item['created_at'] as String)}${item['partial'] == 1 ? ' · only part of it arrived' : ''}'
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
            onPressed: () => _act({'action': 'new_project', 'project': project}, open: true),
            label: const Text('Create and start'),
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

/// Every other place a thought can go.
class _ChooseSheet extends StatefulWidget {
  const _ChooseSheet({required this.store, required this.item, required this.onChoice});
  final Store store;
  final Json item;
  final Future<void> Function(Json choice, bool open) onChoice;

  @override
  State<_ChooseSheet> createState() => _ChooseSheetState();
}

class _ChooseSheetState extends State<_ChooseSheet> {
  String? _project;
  String? _ideaProject;
  late final TextEditingController _name;

  @override
  void initState() {
    super.initState();
    final s = widget.item['suggestion'] == null ? null : Store.decode(widget.item['suggestion'] as String);
    final p = s?['project'] as String?;
    _project = widget.store.projects.contains(p) ? p : (widget.store.projects.isEmpty ? null : widget.store.projects.first);
    _name = TextEditingController(text: s?['decision'] == 'new_project' ? p : '');
    final all = widget.store.allProjects;
    _ideaProject = all.contains(p) ? p : (all.isEmpty ? null : all.first);
  }

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final store = widget.store;
    final theme = Theme.of(context);
    final recent = store.sortedTasks.where((t) => t['done_at'] == null && _followable.contains(t['status'])).take(5).toList();
    final name = _name.text.trim();
    final nameOk = RegExp(r'^[a-z0-9][a-z0-9-]{1,39}$').hasMatch(name) && !store.projects.contains(name);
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
                const SizedBox(width: 8),
                BusyButton(
                  onPressed: () => widget.onChoice({'action': 'idea', if (_ideaProject != null) 'project': _ideaProject}, false),
                  label: const Text('File it'),
                ),
              ],
            ),
            const Divider(height: 24),
            Text('New task in a project', style: theme.textTheme.titleSmall),
            Row(
              children: [
                Expanded(
                  child: DropdownButton<String>(
                    isExpanded: true,
                    value: _project,
                    items: [for (final p in store.projects) DropdownMenuItem(value: p, child: Text(p))],
                    onChanged: (v) => setState(() => _project = v),
                  ),
                ),
                const SizedBox(width: 8),
                BusyButton(
                  onPressed: _project == null ? null : () => widget.onChoice({'action': 'start', 'project': _project}, true),
                  label: Text(lastInFolder ? 'Start in your folder' : 'Start in a copy'),
                ),
                const SizedBox(width: 6),
                BusyButton.outlined(
                  onPressed: _project == null ? null : () => widget.onChoice({'action': 'queue', 'project': _project}, false),
                  label: const Text('Queue'),
                ),
              ],
            ),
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
            Text('New project', style: theme.textTheme.titleSmall),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _name,
                    onChanged: (_) => setState(() {}),
                    decoration: const InputDecoration(hintText: 'folder-name', helperText: 'lowercase letters, digits and dashes'),
                  ),
                ),
                const SizedBox(width: 8),
                BusyButton(
                  onPressed: nameOk ? () => widget.onChoice({'action': 'new_project', 'project': name}, true) : null,
                  label: const Text('Create and start'),
                ),
              ],
            ),
            const Divider(height: 24),
            BusyButton.text(onPressed: () => widget.onChoice({'action': 'dismiss'}, false), label: const Text('Dismiss')),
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
