import 'dart:convert';

import 'package:flutter/material.dart';

import 'ideas_screen.dart';
import 'inbox_screen.dart' show CaptureBar, showError;
import 'screens.dart' show TaskScreen;
import 'store.dart';

/// Open a note: its words, its reminder, where it stands, and its conversation with Claude.
void showNote(BuildContext context, Store store, String ideaId) =>
    Navigator.push(context, MaterialPageRoute(builder: (_) => NoteScreen(store: store, ideaId: ideaId)));

/// One note, and everything said about it. Opened with a note's id, or with a just-jotted thought's id ("Chat" after
/// sending it): then it shows the thought while DevOS files it, and the note once it's filed. With [ask], Claude
/// answers the note as soon as it's filed (unless it already did, for a question).
class NoteScreen extends StatefulWidget {
  const NoteScreen({super.key, required this.store, this.ideaId, this.inboxId, this.ask = false});
  final Store store;
  final String? ideaId, inboxId;
  final bool ask;
  @override
  State<NoteScreen> createState() => _NoteScreenState();
}

class _NoteScreenState extends State<NoteScreen> {
  bool _busy = false;
  bool _asked = false;    // "Chat" was tapped: ask once the note exists
  bool _details = false;  // reminder and where it stands: one line until opened
  bool _fullText = false; // long notes show their first lines until opened
  bool? _codeChoice;      // "Look in the code": on by default for notes in a project with code

  bool get _canCode => _idea?['has_code'] == true;
  bool get _code => _canCode && (_codeChoice ?? true);
  String? _loadedChat;
  final _scroll = ScrollController();
  int _lastCount = 0, _lastLen = 0;

  Store get store => widget.store;

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  Json? get _item => widget.inboxId == null ? null : store.inbox[widget.inboxId];
  String? get _ideaId => widget.ideaId ?? _item?['idea_id'] as String?;
  Json? get _idea => _ideaId == null ? null : store.ideas[_ideaId];
  String? get _chatId => (_idea?['chat_id'] as String?) ?? _item?['chat_id'] as String?;

  /// Load a conversation's earlier messages once (new ones arrive as events).
  void _loadChat(String? id) {
    if (id == null || id == _loadedChat) return;
    _loadedChat = id;
    if ((store.chatMessages[id] ?? const []).isNotEmpty) return;
    store.openChat(id).catchError((Object e) {
      if (mounted) showError(context, e);
    });
  }

  /// Keep the newest words in view while Claude writes.
  void _follow(List<Json> msgs) {
    final len = msgs.isEmpty ? 0 : (msgs.last['text'] as String).length;
    if (msgs.length == _lastCount && len == _lastLen) return;
    final grew = msgs.length > _lastCount;
    _lastCount = msgs.length;
    _lastLen = len;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scroll.hasClients) return;
      final p = _scroll.position;
      if (grew || p.maxScrollExtent - p.pixels < 200) _scroll.animateTo(p.maxScrollExtent, duration: const Duration(milliseconds: 200), curve: Curves.easeOut);
    });
  }

  Future<void> _do(Future<void> Function() f) async {
    setState(() => _busy = true);
    try {
      await f();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _change(Json c) => _do(() => store.updateIdea(_ideaId!, c));

  /// A reminder at a date and time you pick: calendar, then clock.
  Future<void> _pickDate(Json idea) async {
    final now = DateTime.now();
    final current = DateTime.tryParse(idea['remind_at'] as String? ?? '')?.toLocal();
    final start = current != null && current.isAfter(now) ? current : now.add(const Duration(days: 1));
    final day = await showDatePicker(
      context: context,
      initialDate: start,
      firstDate: DateTime(now.year, now.month, now.day),
      lastDate: now.add(const Duration(days: 730)),
      helpText: 'Remind me on',
    );
    if (day == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(current ?? DateTime(now.year, now.month, now.day, 9)),
      helpText: 'At',
    );
    if (time == null) return;
    final when = DateTime(day.year, day.month, day.day, time.hour, time.minute);
    await _change({'remind_at': when.toUtc().toIso8601String()});
  }

  Future<void> _edit(Json idea) async {
    final title = TextEditingController(text: idea['title'] as String);
    final text = TextEditingController(text: idea['text'] as String);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Edit note'),
        content: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            TextField(controller: title, decoration: const InputDecoration(labelText: 'Title')),
            const SizedBox(height: 8),
            TextField(controller: text, minLines: 3, maxLines: 10, decoration: const InputDecoration(labelText: 'Note')),
          ]),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Save')),
        ],
      ),
    );
    if (ok == true) await _change({'title': title.text, 'text': text.text});
    title.dispose();
    text.dispose();
  }

  Future<void> _move(Json idea) async {
    final to = await showDialog<String>(
      context: context,
      builder: (ctx) => SimpleDialog(title: const Text('Move to project'), children: [
        for (final p in store.allProjects)
          if (p != idea['project']) SimpleDialogOption(onPressed: () => Navigator.pop(ctx, p), child: Text(projectLabel(p))),
      ]),
    );
    if (to != null) await _change({'project': to});
  }

  Future<void> _merge(String into) async {
    final nav = Navigator.of(context);
    await _do(() async {
      await store.mergeIdea(_ideaId!, into);
      nav.pop();
    });
  }

  Future<void> _build({bool queue = false, String? auto}) async {
    final nav = Navigator.of(context);
    await _do(() async {
      final taskId = await store.ideaToTask(_ideaId!, queue: queue || auto != null, auto: auto != null, when: auto ?? 'leftover');
      if (!queue && auto == null) nav.push(MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: taskId)));
      if (auto != null && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text(auto == 'reset' ? 'It runs as soon as your session has room.' : 'It runs before your usage resets.'),
        ));
      }
    });
  }

  Future<void> _addToNote(String? messageId) async {
    final messenger = ScaffoldMessenger.of(context);
    messenger.showSnackBar(SnackBar(content: Text(messageId == null ? 'Summing up the conversation…' : 'Adding it…'), duration: const Duration(seconds: 2)));
    try {
      await store.keepChat(_chatId!, messageId: messageId);
      messenger.showSnackBar(const SnackBar(content: Text('Added to the note')));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text('$e'.replaceFirst('Exception: ', ''))));
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: store,
    builder: (context, _) {
      final theme = Theme.of(context);
      final idea = _idea;
      final item = _item;
      final chatId = _chatId;
      _loadChat(chatId);
      final msgs = chatId == null ? const <Json>[] : (store.chatMessages[chatId] ?? const <Json>[]);
      _follow(msgs);
      if (idea == null && item == null) {
        return Scaffold(appBar: AppBar(), body: const Center(child: Text('This note is gone (merged or removed).')));
      }
      final writing = msgs.isNotEmpty && msgs.last['status'] == 'writing';
      if (widget.ask && !_asked && idea != null) {
        _asked = true;
        if (chatId == null) WidgetsBinding.instance.addPostFrameCallback((_) => _do(() => store.noteAsk(_ideaId!, code: _code)));
      }
      return Scaffold(
        appBar: AppBar(
          title: Text(idea == null ? 'Filing…' : '${projectLabel(idea['project'])}${guessed(idea, 'project')}'),
          actions: [
            if (idea != null)
              PopupMenuButton<String>(
                tooltip: 'More',
                onSelected: (v) => switch (v) {
                  'edit' => _edit(idea),
                  'move' => _move(idea),
                  'sum' => _addToNote(null),
                  'build' => _build(),
                  'queue' => _build(queue: true),
                  'auto' => pickAutoList(context).then((w) => w == null ? null : _build(auto: w)),
                  _ => null,
                },
                itemBuilder: (_) => [
                  if (idea['has_code'] == true && idea['status'] == 'idea') ...[
                    const PopupMenuItem(value: 'build', child: Text('Build it now')),
                    const PopupMenuItem(value: 'queue', child: Text('Queue it')),
                    const PopupMenuItem(value: 'auto', child: Text('Run automatically')),
                  ],
                  const PopupMenuItem(value: 'edit', child: Text('Edit')),
                  const PopupMenuItem(value: 'move', child: Text('Move to another project')),
                  if (chatId != null && msgs.length > 1) const PopupMenuItem(value: 'sum', child: Text('Add a summary to the note')),
                ],
              ),
          ],
        ),
        body: Column(children: [
          if (_busy) const LinearProgressIndicator(),
          Expanded(
            child: ListView(
              controller: _scroll,
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
              children: [
                if (idea == null) ..._filing(theme, item!) else ..._note(theme, idea),
                if (chatId != null || idea != null) ...[
                  const Divider(height: 28),
                  if (msgs.isEmpty && chatId == null)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: OutlinedButton.icon(
                        onPressed: _busy || idea == null ? null : () => _do(() => store.noteAsk(_ideaId!, code: _code)),
                        icon: const Icon(Icons.forum_outlined),
                        label: const Text('Chat about this'),
                      ),
                    )
                  else if (msgs.isEmpty)
                    Row(children: [
                      const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
                      const SizedBox(width: 8),
                      Text('Claude is reading your note…', style: theme.textTheme.bodySmall),
                    ])
                  else
                    Text('Talking it through', style: theme.textTheme.titleSmall),
                  for (final m in msgs) ChatBubble(m: m, onKeep: idea == null ? null : (id) => _addToNote(id)),
                ],
              ],
            ),
          ),
          if (idea != null && _canCode)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 4, 12, 0),
              child: Align(
                alignment: Alignment.centerLeft,
                child: FilterChip(
                  avatar: const Icon(Icons.code, size: 18),
                  label: const Text('Look in the code'),
                  tooltip: 'Claude reads ${projectLabel(idea['project'])} (read-only) to answer: slower, more thorough',
                  selected: _code,
                  onSelected: (v) => setState(() => _codeChoice = v),
                ),
              ),
            ),
          if (idea != null)
            CaptureBar(
              store: store,
              hint: writing ? 'Claude is writing…' : _code ? 'Ask about this, Claude can look in the code…' : 'Talk about this note…',
              onText: (t) => store.noteSay(_ideaId!, t, code: _code),
              onVoice: (wav) => store.noteVoice(_ideaId!, wav, code: _code),
            ),
        ]),
      );
    },
  );

  /// Just jotted with "Ask Claude": the words, while DevOS files them.
  List<Widget> _filing(ThemeData theme, Json item) => [
    Text(
      (item['text'] as String).isEmpty ? 'Turning speech into text…' : item['text'] as String,
      style: theme.textTheme.bodyLarge,
    ),
    const SizedBox(height: 8),
    Row(children: [
      const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
      const SizedBox(width: 8),
      Text(widget.ask ? 'Filing it, then Claude answers…' : 'Filing it under a project…', style: theme.textTheme.bodySmall),
    ]),
  ];

  List<Widget> _note(ThemeData theme, Json idea) {
    final status = idea['status'] as String;
    final similar = store.ideas[idea['similar_to']];
    final open = openStatuses.contains(status);
    final picked = idea['remind_by'] == 'you';
    final text = idea['text'] as String;
    final long = text.length > 280 || '\n'.allMatches(text).length > 5;
    return [
      Text(idea['title'] as String, style: theme.textTheme.titleLarge),
      const SizedBox(height: 6),
      if (long && !_fullText) ...[
        Text(text, maxLines: 5, overflow: TextOverflow.fade, style: theme.textTheme.bodyMedium),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(
            style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: EdgeInsets.zero),
            onPressed: () => setState(() => _fullText = true),
            child: const Text('Show all'),
          ),
        ),
      ] else
        SelectableText(text, style: theme.textTheme.bodyMedium),
      if (idea['transcript'] != null)
        Theme(
          data: theme.copyWith(dividerColor: Colors.transparent),
          child: ExpansionTile(
            dense: true,
            tilePadding: EdgeInsets.zero,
            expandedAlignment: Alignment.centerLeft,
            title: Text('What you said', style: theme.textTheme.bodySmall),
            children: [Text('"${idea['transcript']}"', style: theme.textTheme.bodySmall?.copyWith(fontStyle: FontStyle.italic))],
          ),
        ),
      if (similar != null) ...[
        const SizedBox(height: 12),
        Card(
          margin: EdgeInsets.zero,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 8, 4),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Looks like your note "${similar['title']}" (${projectLabel(similar['project'])})', style: theme.textTheme.bodyMedium),
              Wrap(spacing: 8, children: [
                TextButton(onPressed: () => _merge(similar['id'] as String), child: const Text('Merge into it')),
                TextButton(onPressed: () => _change({'keep_separate': true}), child: const Text('Keep both')),
              ]),
            ]),
          ),
        ),
      ],
      const SizedBox(height: 12),
      _detailsCard(theme, idea, status, open, picked),
    ];
  }

  /// Reminder and where it stands: one line ("This month (guessed) · reminds in 3 d · Not built"); tap for the controls.
  Widget _detailsCard(ThemeData theme, Json idea, String status, bool open, bool picked) {
    final u = idea['urgency'] as String?;
    final when = !open
        ? 'no reminders'
        : idea['due'] == true
        ? 'due now'
        : picked
        ? dateLabel(idea['remind_at'] as String?)
        : whenLabel(idea['remind_at'] as String?);
    final line = [
      if (!picked) '${urgencyLabels[u] ?? 'No urgency'}${guessed(idea, 'urgency')}',
      when,
      statusLabel(idea),
    ].join(' · ');
    return Material(
      color: theme.colorScheme.surfaceContainerHigh,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      clipBehavior: Clip.antiAlias,
      child: AnimatedSize(
        duration: const Duration(milliseconds: 180),
        alignment: Alignment.topCenter,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          InkWell(
            onTap: () => setState(() => _details = !_details),
            child: Semantics(
              label: 'Note details',
              button: true,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
                child: Row(children: [
                  if (picked) const Icon(Icons.event, size: 16) else CircleAvatar(radius: 5, backgroundColor: urgencyColor(u)),
                  const SizedBox(width: 10),
                  Expanded(child: Text(line, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyMedium)),
                  Icon(_details ? Icons.expand_less : Icons.expand_more, size: 20),
                ]),
              ),
            ),
          ),
          if (_details)
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 0, 14, 14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: _controls(theme, idea, status, open, picked)),
            ),
        ]),
      ),
    );
  }

  List<Widget> _controls(ThemeData theme, Json idea, String status, bool open, bool picked) => [
    Text(idea['urgency_by'] == 'ai' ? 'Remind me (DevOS guessed)' : 'Remind me', style: theme.textTheme.titleSmall),
    const SizedBox(height: 4),
    UrgencyButtons(selected: picked ? null : idea['urgency'] as String?, onPick: (u) => _change({'urgency': u})),
    const SizedBox(height: 4),
    Wrap(spacing: 6, runSpacing: 4, children: [
      ChoiceChip(
        avatar: const Icon(Icons.event, size: 18),
        label: Text(picked ? dateLabel(idea['remind_at'] as String?) : 'Pick a date'),
        tooltip: 'Pick a date and time',
        selected: picked,
        onSelected: open ? (_) => _pickDate(idea) : null,
      ),
      if (open)
        ActionChip(
          avatar: const Icon(Icons.snooze, size: 18),
          label: const Text('Tomorrow'),
          onPressed: () => _change({'snooze_days': 1}),
        ),
    ]),
    const SizedBox(height: 6),
    Text(
      open
          ? '${idea['due'] == true ? 'Due now' : picked ? 'Reminds you ${dateLabel(idea['remind_at'] as String?)}' : whenLabel(idea['remind_at'] as String?)}'
                ' · reminded ${idea['reminders']} times'
          : 'No reminders while ${statusLabel(idea).toLowerCase()}',
      style: theme.textTheme.bodySmall,
    ),
    const SizedBox(height: 14),
    Text('Where it stands', style: theme.textTheme.titleSmall),
    const SizedBox(height: 4),
    Wrap(spacing: 6, runSpacing: 4, children: [
      for (final s in statusesFor(idea))
        ChoiceChip(label: Text(statusLabel({...idea, 'status': s})), selected: status == s, onSelected: (_) => _change({'status': s})),
    ]),
    if ((idea['has_code'] == true && status == 'idea') || (idea['task_id'] != null && store.tasks.containsKey(idea['task_id']))) ...[
      const SizedBox(height: 14),
      Wrap(spacing: 8, runSpacing: 4, children: [
        if (idea['has_code'] == true && status == 'idea') ...[
          FilledButton.icon(onPressed: _busy ? null : () => _build(), icon: const Icon(Icons.play_arrow), label: const Text('Build it now')),
          OutlinedButton(onPressed: _busy ? null : () => _build(queue: true), child: const Text('Queue it')),
          OutlinedButton.icon(
            onPressed: _busy ? null : () async {
              final when = await pickAutoList(context);
              if (when != null) await _build(auto: when);
            },
            icon: const Icon(Icons.schedule),
            label: const Text('Run automatically'),
          ),
        ],
        if (idea['task_id'] != null && store.tasks.containsKey(idea['task_id']))
          TextButton(
            onPressed: () => Navigator.push(
              context,
              MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: idea['task_id'] as String)),
            ),
            child: const Text('Open task'),
          ),
      ]),
    ],
  ];
}

/// Which automatic-run list: as soon as the session resets, or before usage resets. Null if cancelled.
Future<String?> pickAutoList(BuildContext context) => showDialog<String>(
  context: context,
  builder: (ctx) => SimpleDialog(title: const Text('Run it automatically'), children: [
    SimpleDialogOption(
      onPressed: () => Navigator.pop(ctx, 'reset'),
      child: const ListTile(
        leading: Icon(Icons.restart_alt),
        title: Text('When my session resets'),
        subtitle: Text('Right away if the session has room, otherwise as soon as it resets.'),
      ),
    ),
    SimpleDialogOption(
      onPressed: () => Navigator.pop(ctx, 'leftover'),
      child: const ListTile(
        leading: Icon(Icons.hourglass_bottom),
        title: Text('Before usage resets'),
        subtitle: Text('Uses allowance that would otherwise go unused.'),
      ),
    ),
  ]),
);

/// "fees.js, rides.js · 2 searches · git": what a code-mode answer looked at.
String _looked(Json m) {
  final raw = m['looked'];
  if (raw is! String || raw.isEmpty) return '';
  final List<String> l;
  try {
    l = List<String>.from(jsonDecode(raw) as List);
  } catch (_) {
    return '';
  }
  final files = l.where((x) => !x.startsWith('search:') && !x.startsWith('git ')).map((x) => x.split('/').last).toSet().toList();
  final searches = l.where((x) => x.startsWith('search:')).length;
  final git = l.any((x) => x.startsWith('git '));
  return [
    if (files.isNotEmpty) files.join(', '),
    if (searches > 0) '$searches search${searches == 1 ? '' : 'es'}',
    if (git) 'git history',
  ].join(' · ');
}

/// One message of a conversation; Claude's finished replies can be added to the note.
class ChatBubble extends StatelessWidget {
  const ChatBubble({super.key, required this.m, this.onKeep});
  final Json m;
  final void Function(String id)? onKeep;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final you = m['role'] == 'you';
    final writing = m['status'] == 'writing';
    final text = m['text'] as String;
    return Align(
      alignment: you ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.85),
        margin: const EdgeInsets.symmetric(vertical: 4),
        padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
        decoration: BoxDecoration(
          color: you ? theme.colorScheme.primaryContainer : theme.colorScheme.surfaceContainerHigh,
          borderRadius: BorderRadius.circular(20),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (writing && (m['doing'] as String? ?? '').isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                const SizedBox(width: 12, height: 12, child: CircularProgressIndicator(strokeWidth: 1.5)),
                const SizedBox(width: 8),
                Flexible(child: Text('${m['doing']}…', maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall)),
              ]),
            ),
          if (text.isEmpty && writing)
            const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
          else if (text.isNotEmpty)
            SelectableText(text, style: theme.textTheme.bodyLarge),
          if (!you && m['status'] == 'done' && _looked(m).isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text('Looked in the code: ${_looked(m)}', maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall),
            ),
          if (m['status'] == 'error')
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text("Couldn't answer: ${m['error']}", style: TextStyle(color: theme.colorScheme.error)),
            ),
          if (!you && m['status'] == 'done' && onKeep != null)
            Align(
              alignment: Alignment.centerRight,
              child: TextButton.icon(
                style: TextButton.styleFrom(visualDensity: VisualDensity.compact),
                onPressed: () => onKeep!(m['id'] as String),
                icon: const Icon(Icons.note_add_outlined, size: 18),
                label: const Text('Add to note'),
              ),
            ),
        ]),
      ),
    );
  }
}
