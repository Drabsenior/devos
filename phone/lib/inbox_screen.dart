// The thought inbox (milestone 3, ADR 0012): jot anything; DevOS suggests where it goes; nothing starts until you pick.
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:record/record.dart';

import 'screens.dart';
import 'store.dart';

/// Tasks a thought can be sent to as a follow-up (the companion's resumable statuses).
const _followable = {'done', 'failed', 'interrupted', 'needs_you', 'paused_offline'};

class InboxScreen extends StatefulWidget {
  const InboxScreen({super.key, required this.store});
  final Store store;

  @override
  State<InboxScreen> createState() => _InboxScreenState();
}

class _InboxScreenState extends State<InboxScreen> {
  final _text = TextEditingController();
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
    final path = '${Directory.systemTemp.path}/devos-memo.wav';
    // 16 kHz mono WAV: plain speech quality, about 2 MB a minute, and every speech service reads it.
    await _rec.start(
        const RecordConfig(encoder: AudioEncoder.wav, sampleRate: 16000, numChannels: 1, autoGain: true, noiseSuppress: true),
        path: path);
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
    if (!send || path == null) return;
    setState(() => _sending = true);
    try {
      await widget.store.addVoiceMemo(await File(path).readAsBytes(), 'wav');
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      try {
        File(path).deleteSync();
      } catch (_) {}
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  void initState() {
    super.initState();
    widget.store.refreshProjects();
  }

  @override
  void dispose() {
    _recTick?.cancel();
    _rec.dispose();
    _text.dispose();
    super.dispose();
  }

  Future<void> _add() async {
    final t = _text.text.trim();
    if (t.isEmpty || _sending) return;
    setState(() => _sending = true);
    try {
      await widget.store.addThought(t);
      _text.clear();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final store = widget.store;
    return AnimatedBuilder(
      animation: store,
      builder: (context, _) {
        final items = store.inboxItems;
        return Scaffold(
          appBar: AppBar(title: const Text('Inbox'), actions: [
            IconButton(
              tooltip: 'Project descriptions',
              icon: const Icon(Icons.folder_outlined),
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ProjectsScreen(store: store))),
            ),
            ConnectionChip(store: store),
          ]),
          body: Column(children: [
            Expanded(
              child: items.isEmpty
                  ? const Center(
                      child: Padding(
                        padding: EdgeInsets.all(32),
                        child: Text(
                          'Jot down anything: a fix, an idea, a question.\n\nDevOS suggests where it goes. Nothing starts until you choose.',
                          textAlign: TextAlign.center,
                        ),
                      ),
                    )
                  : ListView(
                      padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
                      children: [for (final i in items) _ThoughtCard(store: store, item: i)],
                    ),
            ),
            SafeArea(
              top: false,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 4, 12, 12),
                child: _recStart != null
                    ? Row(children: [
                        Icon(Icons.fiber_manual_record, color: Colors.red.shade400),
                        const SizedBox(width: 8),
                        Expanded(child: Text('Recording ${_clock(DateTime.now().difference(_recStart!))}', style: Theme.of(context).textTheme.titleMedium)),
                        TextButton(onPressed: () => _stop(send: false), child: const Text('Cancel')),
                        const SizedBox(width: 4),
                        FilledButton.icon(onPressed: () => _stop(send: true), icon: const Icon(Icons.stop), label: const Text('Stop and send')),
                      ])
                    : Row(children: [
                  Expanded(
                    child: TextField(
                      controller: _text,
                      minLines: 1,
                      maxLines: 4,
                      textCapitalization: TextCapitalization.sentences,
                      decoration: const InputDecoration(hintText: 'Jot a thought…', border: OutlineInputBorder()),
                    ),
                  ),
                  const SizedBox(width: 4),
                  IconButton(tooltip: 'Record a voice memo', onPressed: _sending ? null : _record, icon: const Icon(Icons.mic_none)),
                  IconButton.filled(
                    tooltip: 'Add to inbox',
                    onPressed: _sending ? null : _add,
                    icon: _sending
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.send),
                  ),
                ]),
              ),
            ),
          ]),
        );
      },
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

class _ThoughtCard extends StatefulWidget {
  const _ThoughtCard({required this.store, required this.item});
  final Store store;
  final Json item;

  @override
  State<_ThoughtCard> createState() => _ThoughtCardState();
}

class _ThoughtCardState extends State<_ThoughtCard> {
  bool _busy = false;

  Future<void> _act(Json choice, {bool open = false}) async {
    setState(() => _busy = true);
    try {
      await widget.store.actOnThought(widget.item['id'] as String, choice);
      final taskId = widget.store.inbox[widget.item['id']]?['task_id'] as String?;
      if (open && taskId != null && mounted) {
        Navigator.push(context, MaterialPageRoute(builder: (_) => TaskScreen(store: widget.store, taskId: taskId)));
      }
    } catch (e) {
      if (mounted) showError(context, e);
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
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          TextField(controller: c, autofocus: true, minLines: 2, maxLines: 6, textCapitalization: TextCapitalization.sentences),
          if (heard != null && heard != widget.item['text']) ...[
            const SizedBox(height: 10),
            Text('Heard: "$heard"', style: Theme.of(ctx).textTheme.bodySmall),
          ],
        ]),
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
        builder: (_) => _ChooseSheet(store: widget.store, item: widget.item, onChoice: (c, open) {
          Navigator.pop(context);
          _act(c, open: open);
        }),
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
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if ((item['text'] as String).isNotEmpty) Text(item['text'] as String, style: theme.textTheme.bodyLarge),
          if ((item['text'] as String).isEmpty) Text('Voice memo', style: theme.textTheme.bodyLarge?.copyWith(fontStyle: FontStyle.italic)),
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
            '${item['source'] == 'voice' ? 'spoken' : 'typed'} · ${_ago(item['created_at'] as String)}'
            '${item['transcript'] == null || item['transcript'] == item['text'] ? '' : item['clean'] == item['text'] ? ' · cleaned up' : ' · edited'}',
            style: small,
          ),
          const SizedBox(height: 8),
          if (_busy)
            const LinearProgressIndicator()
          else if (status == 'transcribing')
            Row(children: [
              const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
              const SizedBox(width: 8),
              Text('Turning speech into text…', style: small),
            ])
          else if (status == 'routing')
            Row(children: [
              const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
              const SizedBox(width: 8),
              Text('Working out where this goes…', style: small),
            ])
          else if (status == 'new' && s == null) ...[
            Text((item['error'] as String?) ?? "Couldn't sort this automatically.", style: small?.copyWith(color: theme.colorScheme.error)),
            Wrap(spacing: 8, children: [
              TextButton(
                onPressed: () => (item['text'] as String).isEmpty
                    ? widget.store.retranscribe(item['id'] as String)
                    : widget.store.resortThought(item['id'] as String),
                child: const Text('Try again'),
              ),
              if ((item['text'] as String).isNotEmpty) OutlinedButton(onPressed: _choose, child: const Text('Choose…')),
              if ((item['text'] as String).isEmpty)
                TextButton(onPressed: () => _act({'action': 'dismiss'}), child: const Text('Dismiss')),
            ]),
          ] else if (status == 'new') ...[
            _Suggestion(store: widget.store, s: s!),
            const SizedBox(height: 4),
            Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
              ..._primary(s),
              TextButton(onPressed: _choose, child: const Text('Something else…')),
              TextButton(onPressed: _editText, child: const Text('Edit text')),
            ]),
          ] else if (status == 'sent')
            Row(children: [
              Icon(Icons.check_circle, size: 18, color: Colors.green.shade400),
              const SizedBox(width: 6),
              Expanded(child: Text('Sent to ${widget.store.tasks[item['task_id']]?['project'] ?? 'a task'}', style: small)),
              TextButton(
                onPressed: () => Navigator.push(
                    context, MaterialPageRoute(builder: (_) => TaskScreen(store: widget.store, taskId: item['task_id'] as String))),
                child: const Text('Open task'),
              ),
            ])
          else if (status == 'note')
            Row(children: [
              const Icon(Icons.sticky_note_2_outlined, size: 18),
              const SizedBox(width: 6),
              Expanded(child: Text('Kept as a note', style: small)),
              TextButton(onPressed: _choose, child: const Text('Make it a task…')),
              TextButton(onPressed: () => _act({'action': 'dismiss'}), child: const Text('Dismiss')),
            ]),
        ]),
      ),
    );
  }

  /// The buttons that take the router's suggestion as it is.
  List<Widget> _primary(Json s) {
    final project = s['project'] as String? ?? '';
    switch (s['decision']) {
      case 'new_task':
        return [
          FilledButton(onPressed: () => _act({'action': 'start', 'project': project}, open: true), child: const Text('Start')),
          OutlinedButton(onPressed: () => _act({'action': 'queue', 'project': project}), child: const Text('Queue')),
        ];
      case 'follow_up':
        return [
          FilledButton(
            onPressed: () => _act({'action': 'follow_up', 'project': project, 'task_id': s['task_id']}, open: true),
            child: const Text('Send as follow-up'),
          ),
        ];
      case 'new_project':
        return [
          FilledButton(onPressed: () => _act({'action': 'new_project', 'project': project}, open: true), child: const Text('Create and start')),
        ];
      default:
        return [
          FilledButton(onPressed: () => _act({'action': 'note'}), child: const Text('Keep as note')),
          OutlinedButton(onPressed: () => _act({'action': 'dismiss'}), child: const Text('Dismiss')),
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
    final (IconData icon, String what) = switch (s['decision']) {
      'new_task' => (Icons.play_circle_outline, 'New task in $project'),
      'follow_up' => (Icons.reply, 'Follow-up to: ${_short(store.tasks[s['task_id']]?['prompt'] as String? ?? s['task_id'] as String)}'),
      'new_project' => (Icons.create_new_folder_outlined, 'New project: $project'),
      _ => (Icons.sticky_note_2_outlined, 'Just a note, not a task'),
    };
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(icon, size: 20, color: theme.colorScheme.primary),
        const SizedBox(width: 8),
        Expanded(child: Text(what, style: theme.textTheme.titleSmall)),
      ]),
      const SizedBox(height: 2),
      Padding(
        padding: const EdgeInsets.only(left: 28),
        child: Text.rich(TextSpan(children: [
          TextSpan(text: 'DevOS is $sure. ', style: TextStyle(color: color, fontWeight: FontWeight.w600)),
          TextSpan(text: s['reason'] as String? ?? ''),
        ]), style: theme.textTheme.bodySmall),
      ),
    ]);
  }
}

String _short(String s) => s.length > 60 ? '${s.substring(0, 60)}…' : s;

/// Every other place a thought can go.
class _ChooseSheet extends StatefulWidget {
  const _ChooseSheet({required this.store, required this.item, required this.onChoice});
  final Store store;
  final Json item;
  final void Function(Json choice, bool open) onChoice;

  @override
  State<_ChooseSheet> createState() => _ChooseSheetState();
}

class _ChooseSheetState extends State<_ChooseSheet> {
  String? _project;
  late final TextEditingController _name;

  @override
  void initState() {
    super.initState();
    final s = widget.item['suggestion'] == null ? null : Store.decode(widget.item['suggestion'] as String);
    final p = s?['project'] as String?;
    _project = widget.store.projects.contains(p) ? p : (widget.store.projects.isEmpty ? null : widget.store.projects.first);
    _name = TextEditingController(text: s?['decision'] == 'new_project' ? p : '');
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
    final recent = store.sortedTasks.where((t) => _followable.contains(t['status'])).take(5).toList();
    final name = _name.text.trim();
    final nameOk = RegExp(r'^[a-z0-9][a-z0-9-]{1,39}$').hasMatch(name) && !store.projects.contains(name);
    final pad = MediaQuery.of(context);
    return Padding(
      padding: EdgeInsets.fromLTRB(16, 0, 16, (pad.viewInsets.bottom > pad.viewPadding.bottom ? pad.viewInsets.bottom : pad.viewPadding.bottom) + 16),
      child: SingleChildScrollView(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('New task in a project', style: theme.textTheme.titleSmall),
          Row(children: [
            Expanded(
              child: DropdownButton<String>(
                isExpanded: true,
                value: _project,
                items: [for (final p in store.projects) DropdownMenuItem(value: p, child: Text(p))],
                onChanged: (v) => setState(() => _project = v),
              ),
            ),
            const SizedBox(width: 8),
            FilledButton(
              onPressed: _project == null ? null : () => widget.onChoice({'action': 'start', 'project': _project}, true),
              child: const Text('Start'),
            ),
            const SizedBox(width: 6),
            OutlinedButton(
              onPressed: _project == null ? null : () => widget.onChoice({'action': 'queue', 'project': _project}, false),
              child: const Text('Queue'),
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
          Text('New project', style: theme.textTheme.titleSmall),
          Row(children: [
            Expanded(
              child: TextField(
                controller: _name,
                onChanged: (_) => setState(() {}),
                decoration: const InputDecoration(hintText: 'folder-name', helperText: 'lowercase letters, digits and dashes'),
              ),
            ),
            const SizedBox(width: 8),
            FilledButton(
              onPressed: nameOk ? () => widget.onChoice({'action': 'new_project', 'project': name}, true) : null,
              child: const Text('Create and start'),
            ),
          ]),
          const Divider(height: 24),
          Wrap(spacing: 8, children: [
            OutlinedButton.icon(
              onPressed: () => widget.onChoice({'action': 'note'}, false),
              icon: const Icon(Icons.sticky_note_2_outlined),
              label: const Text('Keep as note'),
            ),
            TextButton(onPressed: () => widget.onChoice({'action': 'dismiss'}, false), child: const Text('Dismiss')),
          ]),
        ]),
      ),
    );
  }
}

/// The one-line descriptions the router reads. Better descriptions, better suggestions.
class ProjectsScreen extends StatefulWidget {
  const ProjectsScreen({super.key, required this.store});
  final Store store;

  @override
  State<ProjectsScreen> createState() => _ProjectsScreenState();
}

class _ProjectsScreenState extends State<ProjectsScreen> {
  @override
  void initState() {
    super.initState();
    widget.store.refreshProjects();
  }

  Future<void> _edit(Json p) async {
    final c = TextEditingController(text: p['own'] == true ? p['description'] as String : '');
    final text = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(p['name'] as String),
        content: TextField(
          controller: c,
          autofocus: true,
          minLines: 2,
          maxLines: 4,
          decoration: const InputDecoration(hintText: 'What this project is, in one line'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, c.text), child: const Text('Save')),
        ],
      ),
    );
    c.dispose();
    if (text == null || text.trim().isEmpty) return;
    try {
      await widget.store.setProjectDescription(p['name'] as String, text);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AnimatedBuilder(
      animation: widget.store,
      builder: (context, _) => Scaffold(
        appBar: AppBar(title: const Text('Projects')),
        body: ListView(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
            child: Text('DevOS reads these lines to suggest where a thought goes. Tap one to describe it in your own words.',
                style: theme.textTheme.bodySmall),
          ),
          for (final p in widget.store.projectDetails)
            ListTile(
              title: Text(p['name'] as String),
              subtitle: Text(
                p['own'] == true ? p['description'] as String : 'Guessed: ${p['description']}',
                style: p['own'] == true ? null : TextStyle(fontStyle: FontStyle.italic, color: theme.hintColor),
              ),
              trailing: const Icon(Icons.edit_outlined),
              onTap: () => _edit(p),
            ),
        ]),
      ),
    );
  }
}
