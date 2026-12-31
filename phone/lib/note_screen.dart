import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import 'busy.dart';
import 'done.dart';
import 'due_screen.dart' show DoneWhy, DueEditor;
import 'ideas_screen.dart';
import 'inbox_screen.dart' show CaptureBar, ThoughtCard, showError, PickedLine, pickedThought;
import 'look.dart';
import 'session.dart';
import 'screens.dart' show TaskScreen, HomeButton;
import 'notices.dart' show ShowsTask, askingTask, askingChat;
import 'kept.dart' show Sent;
import 'memo.dart' show kCutShort;
import 'store.dart';
import 'tune.dart' show yourWords;
import 'windows.dart' show OwnWindowButton;
import 'threads_screen.dart' show showThread;
import 'next_step.dart' show NextStepCard;
import 'phone_notes.dart' show tellSent;
import 'project_picker.dart';
import 'scroll_down.dart';
import 'send_key.dart';
import 'files.dart';
import 'start_where.dart' show askWhere;
import 'checked.dart' show CheckCard;
import 'run_status.dart' show ClaudeChips, StopControl;
import 'talking.dart';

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

class _NoteScreenState extends State<NoteScreen> with ShowsTask {
  bool _busy = false;
  bool _asked = false;    // "Chat" was tapped: ask once the note exists
  bool _details = false;  // reminder and where it stands: one line until opened
  bool _fullText = false; // long notes show their first lines until opened
  bool? _codeChoice;      // "Full access": Claude as at the Mac. On by default for notes in a project with code

  bool get _code => _idea != null && (_codeChoice ?? (_idea?['can_read'] == true || _idea?['has_code'] == true));
  String? _loadedChat;
  final _scroll = ScrollController();

  @override
  Store get store => widget.store;
  @override
  String? get shownTask => askingTask(store, _idea?['task_id'] as String?) ?? askingChat(store, _chatId);

  /// The mic of "Continue by voice".
  late final _talk = keepsTalking ? widget.store.talk : Talking(widget.store);

  /// What you say goes into the note itself, not to Claude. The recording waits on the phone while the Mac can't be reached.
  Future<void> Function(String path, bool cut) _moreOfNote(String id) {
    final store = widget.store, messenger = ScaffoldMessenger.maybeOf(context);
    return (path, cut) async {
      store.sendRecording(path, toNote: id, add: true);
      if (cut) messenger?.showSnackBar(const SnackBar(content: Text(kCutShort)));
      if (mounted) setState(() => _fullText = true);   // what was added is at the end
    };
  }

  @override
  void dispose() {
    if (!keepsTalking) _talk.stop();   // the Mac: left while recording, it's added as if Done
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
    final id = idea['id'];   // kept as you type, for when this closes without Save
    final title = store.draftText('edit:$id/title', original: idea['title'] as String);
    final text = store.draftText('edit:$id', original: idea['text'] as String);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => SendKey(onSend: () => Navigator.pop(ctx, true), child: AlertDialog(
        title: const Text('Edit note'),
        content: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            TextField(controller: title, decoration: const InputDecoration(labelText: 'Title')),
            const SizedBox(height: 8),
            WithFiles(
              store: store,
              box: text,
              child: TextField(controller: text, minLines: 3, maxLines: 10, decoration: InputDecoration(labelText: 'Note', suffixIcon: AttachButton(store: store, box: text))),
            ),
          ]),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Save')),
        ],
      )),
    );
    if (ok == true && mounted) {
      await _do(() async {
        final s = store.editNote(idea, title: title.text, text: text.all);
        title.done();
        text.done();
        await tellSent(context, store, s);
      });
    } else if (ok == false) {   // Cancel
      title.done();
      text.done();
    }
    title.dispose();
    text.dispose();
  }

  /// Move the note to the project it belongs to. On the Mac its chat, links, merged notes and plan suggestions follow.
  Future<void> _move(Json idea) async {
    final m = ScaffoldMessenger.of(context);
    final to = await pickProject(context, store, current: idea['project'] as String? ?? general);
    if (to == null) return;
    await _change({'project': to});
    if (mounted) m.showSnackBar(SnackBar(content: Text('Moved to ${projectLabel(to)}. Its chat and links now use that project.')));
  }

  Future<void> _merge(String into) async {
    final nav = Navigator.of(context);
    await _do(() async {
      await store.mergeIdea(_ideaId!, into);
      nav.pop();
    });
  }

  /// Undo a merge: the notes it came from come back as they were; this plan note goes (with what was added to it since).
  Future<void> _unmerge(int n) async {
    final nav = Navigator.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Unmerge this plan?'),
        content: Text('Your $n notes come back as they were. This plan note is removed, with anything added to it since the merge.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Unmerge')),
        ],
      ),
    );
    if (ok != true) return;
    await _do(() async {
      await store.unmergeIdea(_ideaId!);
      nav.pop();
    });
  }

  /// Where the note's first build starts. Asked once, when DevOS only guessed the project and wasn't sure, or the note
  /// reads like an app of its own (2026-12-25). Null: they closed the question, so nothing starts.
  Future<Json?> _where() async {
    final idea = store.ideas[_ideaId];
    final hint = idea?['start_hint'] as Json?;
    if (hint?['unsure'] != true || idea?['task_id'] != null) return const {};
    final c = await askWhere(context, store, guess: idea?['project'] as String?, newName: '${hint!['new_name'] ?? ''}', basedOn: '${hint['based_on'] ?? ''}', where: false);
    if (c == null) return null;
    return c['action'] == 'new_project' ? {'new_project': c['project'], 'based_on': c['based_on']} : {'project': c['project']};
  }

  Future<void> _build({bool queue = false, String? auto}) async {
    final nav = Navigator.of(context);
    final where = await _where();
    if (where == null || !mounted) return;
    await _do(() async {
      final taskId = await store.ideaToTask(_ideaId!, queue: queue || auto != null, auto: auto != null, when: auto ?? 'leftover', where: where);
      // Built from a conversation: stay in it and watch the work below the messages (asked 2026-12-16).
      // Without one, the task's own page.
      if (!queue && auto == null && _chatId == null) nav.push(MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: taskId)));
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
      messenger.showSnackBar(const SnackBar(content: Text('Saved to the note')));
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
      final buildId = idea?['task_id'] as String?;
      // Cards and the build's steps are part of the conversation: the newest of it all stays in view.
      final log = store.log[buildId] ?? const <Json>[];
      final more = store.pendingChat(chatId).length + (buildId == null ? 0 : store.pending(buildId).length + (store.tasks[buildId]?['status'] == 'running' ? 0 : 1));
      if (idea == null && item == null) {
        return Scaffold(appBar: AppBar(actions: const [HomeButton()]), body: const Center(child: Text('This note is gone (merged or removed).')));
      }
      final writing = msgs.isNotEmpty && msgs.last['status'] == 'writing';
      if (widget.ask && !_asked && idea != null) {
        _asked = true;
        if (chatId == null) WidgetsBinding.instance.addPostFrameCallback((_) => _do(() => store.noteAsk(_ideaId!, code: _code)));
      }
      return Scaffold(
        appBar: AppBar(
          title: idea == null ? const Text('Filing…') : null,
          actions: [
            if (idea != null && openStatuses.contains(idea['status']))
              BusyButton.tonal(
                style: FilledButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 14)),
                label: const Text('Mark done'),
                onPressed: () async {
                  final nav = Navigator.of(context);
                  if (await markDone(context, store, note: _ideaId!) && mounted && nav.canPop()) nav.pop();
                },
              ),
            const HomeButton(),
            if (idea != null) OwnWindowButton('note:$_ideaId'),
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
          // On a line of its own, as on the task page: beside the bar's buttons it was cut to "devos-app (gues…" (2026-12-27).
          if (idea != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Align(
                alignment: Alignment.centerLeft,
                child: ProjectButton(
                  label: projectLabel(idea['project']),
                  after: guessed(idea, 'project'),
                  style: theme.textTheme.titleLarge,
                  onTap: () => _move(idea),
                ),
              ),
            ),
          if (idea != null)
            if (pickedThought(store, ideaId: _ideaId) case final i?) PickedLine(store: store, item: i),
          ScrollDownExpanded(
            controller: _scroll,
            grows: msgs.isEmpty && log.isEmpty && more == 0 ? null : (grownTo(msgs), grownTo(log), more),   // nobody talked about it yet: its top
            mine: lastSaid(msgs),
            child: ListView(
              controller: _scroll,
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
              children: [
                if (idea == null) ..._filing(theme, item!) else ..._note(theme, idea),
                if (chatId != null || idea != null) ...[
                  const Divider(height: 28),
                  if (msgs.isEmpty && chatId == null)
                    // What next, once you've said it: chat about it, or start it as a task. Or nothing: it's kept.
                    Wrap(spacing: 8, runSpacing: 8, children: [
                      BusyButton.tonal(
                        onPressed: _busy || idea == null ? null : () => _do(() => store.noteAsk(_ideaId!, code: _code)),
                        icon: Icons.forum_outlined,
                        label: const Text('Chat'),
                      ),
                      if (idea?['has_code'] == true && idea?['status'] == 'idea')
                        BusyButton.outlined(
                          onPressed: _busy ? null : () => _build(),
                          icon: Icons.play_arrow,
                          label: const Text('Start as task'),
                        ),
                    ])
                  else if (msgs.isEmpty)
                    Row(children: [
                      const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
                      const SizedBox(width: 8),
                      Text('Claude is reading your note…', style: theme.textTheme.bodySmall),
                    ])
                  else
                    Text('Talking it through', style: theme.textTheme.titleSmall),
                  // One timeline (asked 2026-12-18): the conversation and the build's work, in order.
                  ...sessionTimeline(context, store, chatId: chatId, taskId: idea?['task_id'] as String?, onKeep: idea == null ? null : (id) => _addToNote(id),
                      onSay: idea == null ? null : (t, {of}) async => store.noteSay(_ideaId!, t, code: _code, of: of)),
                ],
              ],
            ),
          ),
          if (idea != null && (chatId != null || idea['has_code'] == true))
            Align(
              alignment: Alignment.centerLeft,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 4, 12, 0),
                child: ClaudeChips(store: store, owner: 'note:$_ideaId', chatId: chatId, taskId: idea['task_id'] as String?, builds: idea['has_code'] == true),
              ),
            ),
          if (idea != null && chatId != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 0, 12, 0),
              child: Row(children: [
                FilterChip(
                  avatar: const Icon(Icons.laptop_mac, size: 18),
                  label: const Text('Full access'),
                  tooltip: 'On: Claude works as at the Mac, in every project, and can change and run things. Off: a quick answer from your notes and the web.',
                  selected: _code,
                  onSelected: (v) => setState(() => _codeChoice = v),
                ),
                const SizedBox(width: 8),
                Expanded(child: StyleLine(store: store, project: idea['project'] as String?, code: _code)),
              ]),
            ),
          // The box always talks to Claude, even before a conversation (2026-12-24: "fix it" typed under a new note was only
          // added to its text, and nothing happened). Claude answers, or builds; a note filed under a project without code
          // is moved to the right one first (chat.ts).
          if (idea != null && idea['has_code'] == true)
            // One box: Ask talks about it, Build does it (starts the build, or tells the one there is).
            SessionComposer(
              store: store,
              to: 'note:$_ideaId',
              full: _code,
              writing: writing,
              held: store.pendingChat(chatId).isNotEmpty,
              buildWorking: const ['running', 'waiting_approval', 'queued', 'paused_offline', 'paused'].contains(store.tasks[idea['task_id']]?['status']),
              onAsk: (t) => store.noteSay(_ideaId!, t, code: _code),
              onVoice: _voice(store, _ideaId!, _code),
              onBuild: (t) async {
                final m = ScaffoldMessenger.of(context);
                final how = await store.sessionBuild('note', _ideaId!, t);
                if (how == 'queued') m.showSnackBar(const SnackBar(content: Text('The build is still working: it gets this the moment it finishes.')));
              },
            )
          else if (idea != null)
            CaptureBar(
              store: store,
              to: 'note:$_ideaId',
              hint: store.pendingChat(chatId).isNotEmpty ? 'Tap a button above, or say something else…' : writing ? 'Claude is writing…' : 'Ask, or say what to fix or build…',
              onText: (t) => store.noteSay(_ideaId!, t, code: _code),
              onVoice: _voice(store, _ideaId!, _code),
            ),
        ]),
      );
    },
  );

  /// Just added: the words while DevOS files them. If it reads as work to start now, it isn't filed: the suggestion
  /// (Start, Queue, or keep it as a note) is shown here instead.
  List<Widget> _filing(ThemeData theme, Json item) => item['status'] != 'routing' && item['status'] != 'transcribing' && item['status'] != 'recording'
      ? [ThoughtCard(store: store, item: item)]
      : [
    Text(
      (item['text'] as String).isEmpty ? 'Turning speech into text…' : plainFiles(item['text'] as String),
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
    final found = store.ideas[idea['similar_to']];
    final similar = found != null && inDone(found) ? null : found;   // merging into a note in Done would hide this one
    final done = inDone(idea);
    final open = openStatuses.contains(status) && !done;
    final picked = idea['remind_by'] == 'you';
    final text = idea['text'] as String;
    final long = text.length > 280 || '\n'.allMatches(text).length > 5;
    final kind = idea['kind'] as String?;
    return [
      Text(idea['title'] as String, style: theme.textTheme.titleLarge),
      if (idea['created_at'] != null)
        Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Text('Added ${addedLabel(idea['created_at'] as String?)}', style: theme.textTheme.bodySmall),
        ),
      if (kind != null)
        Padding(
          padding: const EdgeInsets.only(top: 6),
          child: Align(alignment: Alignment.centerLeft, child: KindChip(kind: kind)),
        ),
      CheckCard(store: store, kind: 'note', item: idea),
      if (done) ...[
        const SizedBox(height: 8),
        Row(children: [
          Icon(Icons.task_alt, size: 18, color: theme.colorScheme.primary),
          const SizedBox(width: 8),
          Expanded(child: Text('In Done: off your notes lists', style: theme.textTheme.bodyMedium)),
          BusyButton.text(onPressed: () => bringBack(context, store, idea['id'] as String), label: const Text('Bring back')),
        ]),
        if (notMerged(idea)) const Align(alignment: Alignment.centerLeft, child: NotMergedLabel()),
      ] else if (idea['back_at'] != null) ...[
        const SizedBox(height: 8),
        Align(
          alignment: Alignment.centerLeft,
          child: BusyButton.text(onPressed: () => _change({'in_done': true}), label: const Text('Move to Done')),
        ),
      ],
      // Also in Done while it isn't merged: what it needs (review and merge, a question) is still here.
      if (open || (done && idea['status'] == 'building')) NextStepCard(store: store, idea: idea),
      if (open) ...[
        const SizedBox(height: 8),
        PriorityChips(store: store, idea: idea),
        DueEditor(store: store, source: 'note', id: idea['id'] as String, fallback: idea),
      ],
      if (idea['done_why'] != null && idea['status'] == 'deployed')
        DoneWhy(store: store, source: 'note', id: idea['id'] as String, why: idea['done_why'] as String),
      const SizedBox(height: 6),
      if (long && !_fullText) ...[
        Text(splitFiles(text).words, maxLines: 5, overflow: TextOverflow.fade, style: theme.textTheme.bodyMedium),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(
            style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: EdgeInsets.zero),
            onPressed: () => setState(() => _fullText = true),
            child: const Text('Show all'),
          ),
        ),
      ] else
        SelectableText(splitFiles(text).words, style: theme.textTheme.bodyMedium),
      FilesOf(store: store, text: text),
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
      if (!done && status == 'idea')
        ContinueByVoice(
          talk: _talk,
          owner: 'note-add:${idea['id']}',
          heard: _moreOfNote(idea['id'] as String),
          onError: (e) => showError(context, e),
        ),
      // What the note refers to, found by the Mac from its words (refs.ts): files, Claude's memory notes, threads.
      // Builds and chats started from this note get the same list.
      if ((idea['refs'] as List?)?.isNotEmpty ?? false) ...[
        const SizedBox(height: 4),
        Theme(
          data: theme.copyWith(dividerColor: Colors.transparent),
          child: ExpansionTile(
            dense: true,
            tilePadding: EdgeInsets.zero,
            initiallyExpanded: true,
            expandedAlignment: Alignment.centerLeft,
            title: Text('Related (${(idea['refs'] as List).length})', style: theme.textTheme.bodySmall),
            children: [
              for (final r in (idea['refs'] as List).cast<Json>())
                ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  visualDensity: VisualDensity.compact,
                  leading: Icon(
                      switch (r['kind']) { 'file' => Icons.description_outlined, 'memory' => Icons.psychology_outlined, _ => Icons.account_tree_outlined },
                      size: 18),
                  title: Text(r['kind'] == 'file' ? r['ref'] as String : r['title'] as String? ?? '',
                      style: r['kind'] == 'file' ? theme.textTheme.bodySmall?.copyWith(fontFamily: 'monospace') : theme.textTheme.bodyMedium),
                  subtitle: Text(r['why'] as String? ?? '', style: theme.textTheme.bodySmall),
                  onTap: r['kind'] == 'thread' && widget.store.threads.any((t) => t['id'] == r['ref'])
                      ? () => showThread(context, widget.store, widget.store.threads.firstWhere((t) => t['id'] == r['ref']))
                      : null,
                ),
            ],
          ),
        ),
      ],
      if (idea['merged_from'] is List) ...[
        const SizedBox(height: 8),
        Theme(
          data: theme.copyWith(dividerColor: Colors.transparent),
          child: ExpansionTile(
            dense: true,
            tilePadding: EdgeInsets.zero,
            expandedAlignment: Alignment.centerLeft,
            expandedCrossAxisAlignment: CrossAxisAlignment.start,
            leading: const Icon(Icons.merge_type, size: 20),
            title: Text('Merged from ${(idea['merged_from'] as List).length} notes', style: theme.textTheme.bodyMedium),
            subtitle: projectsOf(idea).length > 1
                ? Text('One task for ${projectsOf(idea).map(projectLabel).join(' and ')}', style: theme.textTheme.bodySmall)
                : null,
            children: [
              for (final n in (idea['merged_from'] as List).cast<Json>())
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(n['project'] == null || n['project'] == idea['project'] ? '${n['title']}' : '${n['title']} · ${projectLabel(n['project'])}',
                        style: theme.textTheme.titleSmall),
                    Text('${n['text']}', style: theme.textTheme.bodySmall),
                  ]),
                ),
              if (status == 'idea')
                BusyButton.text(onPressed: () => _unmerge((idea['merged_from'] as List).length), label: const Text('Unmerge')),
            ],
          ),
        ),
      ],
      if (similar != null) ...[
        const SizedBox(height: 12),
        Card(
          margin: EdgeInsets.zero,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 8, 4),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Looks like your note "${similar['title']}" (${projectLabel(similar['project'])})', style: theme.textTheme.bodyMedium),
              Wrap(spacing: 8, children: [
                BusyButton.text(onPressed: () => _merge(similar['id'] as String), label: const Text('Merge into it')),
                BusyButton.text(onPressed: () => _change({'keep_separate': true}), label: const Text('Keep both')),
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
        ? 'reminding now'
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
      shape: RoundedRectangleBorder(borderRadius: rounded(context, 20)),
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
    if (inDone(idea))
      Text('No reminders while it is in Done', style: theme.textTheme.bodySmall)
    else ...[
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
    ],
    const SizedBox(height: 14),
    Text('Where it stands', style: theme.textTheme.titleSmall),
    const SizedBox(height: 4),
    Wrap(spacing: 6, runSpacing: 4, children: [
      for (final s in statusesFor(idea))
        ChoiceChip(label: Text(statusLabel({...idea, 'status': s})), selected: status == s || (s == 'done' && idea['project'] == general && status == 'deployed'),
            onSelected: (_) => s == 'done' && open ? markDone(context, store, note: idea['id'] as String) : _change({'status': s})),
    ]),
    if ((idea['has_code'] == true && status == 'idea') || (idea['task_id'] != null && store.tasks.containsKey(idea['task_id']))) ...[
      const SizedBox(height: 14),
      Wrap(spacing: 8, runSpacing: 4, children: [
        if (idea['has_code'] == true && status == 'idea') ...[
          BusyButton(onPressed: _busy ? null : () => _build(), icon: Icons.play_arrow, label: const Text('Build it now')),
          BusyButton.outlined(onPressed: _busy ? null : () => _build(queue: true), label: const Text('Queue it')),
          BusyButton.outlined(
            onPressed: _busy ? null : () async {
              final when = await pickAutoList(context);
              if (when != null) await _build(auto: when);
            },
            icon: Icons.schedule,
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

/// Who wrote a reply, as the line under it says.
String _byLabel(String? engine) => switch (engine) {
      'gemini' => 'Gemini',
      'claude' => 'Claude',
      null || '' => '',
      _ => engine[0].toUpperCase() + engine.substring(1),   // "claude (Gemini was busy)"
    };

/// How replies look: readable body text, the key words and headings in the app's colour, code on a tinted background.
MarkdownStyleSheet replyStyle(ThemeData theme) {
  final cs = theme.colorScheme, body = theme.textTheme.bodyLarge!;
  return MarkdownStyleSheet.fromTheme(theme).copyWith(
    p: body,
    pPadding: const EdgeInsets.only(bottom: 2),
    strong: body.copyWith(fontWeight: FontWeight.w700, color: cs.primary),
    em: body.copyWith(fontStyle: FontStyle.italic),
    h1: theme.textTheme.titleLarge?.copyWith(color: cs.primary, fontWeight: FontWeight.w700),
    h2: theme.textTheme.titleMedium?.copyWith(color: cs.primary, fontWeight: FontWeight.w700),
    h3: theme.textTheme.titleSmall?.copyWith(color: cs.primary, fontWeight: FontWeight.w700),
    listBullet: body.copyWith(color: cs.primary),
    blockSpacing: 10,
    listIndent: 20,
    code: body.copyWith(fontFamily: 'monospace', fontSize: (body.fontSize ?? 16) * 0.88, backgroundColor: cs.secondaryContainer, color: cs.onSecondaryContainer),
    codeblockPadding: const EdgeInsets.all(12),
    codeblockDecoration: BoxDecoration(
        color: cs.surfaceContainerHighest, borderRadius: BorderRadius.circular((theme.extension<LookSizes>() ?? const LookSizes()).corner(14))),
    blockquoteDecoration: BoxDecoration(border: Border(left: BorderSide(color: cs.primary, width: 3))),
    blockquotePadding: const EdgeInsets.only(left: 12),
    a: body.copyWith(color: cs.primary, decoration: TextDecoration.underline),
    tableBorder: TableBorder.all(color: cs.outlineVariant),
  );
}

/// "Changed orders.js · Read server.js · 2 searches · ran 1 command": what Claude did for an answer.
String _looked(Json m) {
  final raw = m['looked'];
  if (raw is! String || raw.isEmpty) return '';
  final List<String> l;
  try {
    l = List<String>.from(jsonDecode(raw) as List);
  } catch (_) {
    return '';
  }
  List<String> of(String kind) => l.where((x) => x.startsWith('$kind: ')).map((x) => x.substring(kind.length + 2)).toList();
  String names(List<String> paths) => paths.map((x) => x.split('/').last).toSet().join(', ');
  final changed = of('changed'), ran = of('ran').length, searches = of('search').length, web = of('web');
  final read = l.where((x) => !x.startsWith('git ') && !RegExp(r'^(changed|ran|search|web|memory|marked|added|build started)\b.*?: ').hasMatch(x)).toList() + of('memory');
  return [
    if (changed.isNotEmpty) 'Changed ${names(changed)}',
    if (read.isNotEmpty) 'Read ${names(read)}',
    if (searches > 0) '$searches search${searches == 1 ? '' : 'es'}',
    if (ran > 0) 'ran $ran command${ran == 1 ? '' : 's'}',
    if (l.any((x) => x.startsWith('git '))) 'git history',
    if (web.isNotEmpty) 'Web: ${web.join(' · ')}',
  ].join(' · ');
}

/// One message of a conversation; Claude's finished replies can be added to the note.
class ChatBubble extends StatelessWidget {
  const ChatBubble({super.key, required this.m, this.store, this.onKeep});
  final Json m;
  final Future<void> Function(String id)? onKeep;
  /// With it, a reply being written has a Stop button.
  final Store? store;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final you = m['role'] == 'you';
    final writing = m['status'] == 'writing';
    final text = you ? yourWords(m['text'] as String) : m['text'] as String;
    return Align(
      alignment: you ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.85),
        margin: const EdgeInsets.symmetric(vertical: 4),
        padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
        decoration: BoxDecoration(
          color: you ? theme.colorScheme.primaryContainer : theme.colorScheme.surfaceContainerHigh,
          borderRadius: rounded(context, 20),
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
          else if (text.isNotEmpty && you)
            store == null || !text.contains('📎 ')
                ? SelectableText(plainFiles(text), style: theme.textTheme.bodyLarge)
                : Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                    if (splitFiles(text).words.isNotEmpty) SelectableText(splitFiles(text).words, style: theme.textTheme.bodyLarge),
                    FilesOf(store: store!, text: text),
                  ])
          else if (text.isNotEmpty)
            // Replies are Markdown: the bold answer line, lists, steps, code, headings, in the app's colours.
            MarkdownBody(
              data: text,
              selectable: true,
              styleSheet: replyStyle(theme),
              onTapLink: (_, href, _) {
                final u = href == null ? null : Uri.tryParse(href);
                if (u != null) launchUrl(u, mode: LaunchMode.externalApplication);
              },
            ),
          if (!you && writing && store != null)
            StopControl(store: store!, taskId: Store.replyKey('${m['chat_id']}', '${m['id']}'), compact: true),
          if (!you && m['status'] == 'done' && (_looked(m).isNotEmpty || '${m['engine'] ?? ''}'.isNotEmpty))
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                [
                  _byLabel(m['engine'] as String?),
                  if (_looked(m).isNotEmpty) _looked(m),
                ].where((s) => s.isNotEmpty).join(' · '),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
            ),
          if (m['status'] == 'error')
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text("Couldn't answer: ${m['error']}", style: TextStyle(color: theme.colorScheme.error)),
            ),
          if (!you && m['status'] == 'done' && onKeep != null)
            Align(
              alignment: Alignment.centerRight,
              child: BusyButton.text(
                style: TextButton.styleFrom(visualDensity: VisualDensity.compact),
                onPressed: () => onKeep!(m['id'] as String),
                icon: Icons.note_add_outlined,
                label: const Text('Save to note'),
              ),
            ),
        ]),
      ),
    );
  }
}

/// One compact line: who answers and the style in use. Tap for the full settings.
class StyleLine extends StatefulWidget {
  const StyleLine({super.key, required this.store, required this.project, this.code = false});
  final Store store;
  final String? project;
  final bool code;

  @override
  State<StyleLine> createState() => _StyleLineState();
}

class _StyleLineState extends State<StyleLine> {
  @override
  void initState() {
    super.initState();
    widget.store.loadChatPrefs(_project).catchError((_) => <String, dynamic>{});
  }

  String? get _project => widget.project == null || widget.project == 'general' ? null : widget.project;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final p = widget.store.chatPrefs[_project ?? ''];
          final theme = Theme.of(context);
          final by = widget.code ? 'Claude (code)' : 'Claude';   // a note's chat is always Claude (chat.ts)
          List<String> pick(Json? s) => [...List<String>.from(s?['presets'] ?? const []), if ('${s?['text'] ?? ''}'.isNotEmpty) 'your words'];
          final styles = [...pick(p?['everywhere'] as Json?), ...pick(p?['project'] as Json?)];
          return InkWell(
            borderRadius: rounded(context, 16),
            onTap: () => showModalBottomSheet(
              context: context,
              isScrollControlled: true,
              showDragHandle: true,
              builder: (_) => ChatPrefsSheet(store: widget.store, project: _project),
            ),
            child: Semantics(
              label: 'Answer style',
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 8),
                child: Row(children: [
                  Icon(Icons.tune, size: 16, color: theme.colorScheme.primary),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      '$by · ${styles.isEmpty ? 'short, plain words' : styles.take(2).join(', ') + (styles.length > 2 ? ' +${styles.length - 2}' : '')}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodySmall,
                    ),
                  ),
                  Icon(Icons.expand_more, size: 18, color: theme.colorScheme.onSurfaceVariant),
                ]),
              ),
            ),
          );
        },
      );
}

/// Who answers, and how: a style everywhere, plus one for this project on top.
class ChatPrefsSheet extends StatefulWidget {
  const ChatPrefsSheet({super.key, required this.store, required this.project});
  final Store store;
  final String? project;

  @override
  State<ChatPrefsSheet> createState() => _ChatPrefsSheetState();
}

class _ChatPrefsSheetState extends State<ChatPrefsSheet> {
  late Json p = widget.store.chatPrefs[widget.project ?? ''] ?? {};
  late final _every = TextEditingController(text: '${(p['everywhere'] as Json?)?['text'] ?? ''}');
  late final _proj = TextEditingController(text: '${(p['project'] as Json?)?['text'] ?? ''}');
  String? _error;

  Future<void> _save(Json change) async {
    try {
      final j = await widget.store.saveChatPrefs(widget.project, change);
      setState(() {
        p = j;
        _error = null;
      });
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  Widget _styles(String scope, Json? s, TextEditingController words) {
    final on = List<String>.from(s?['presets'] ?? const []);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Wrap(spacing: 8, runSpacing: 4, children: [
        for (final name in List<String>.from(p['styles'] ?? const []))
          FilterChip(
            label: Text(name),
            selected: on.contains(name),
            onSelected: (v) => _save({'scope': scope, 'presets': v ? [...on, name] : on.where((x) => x != name).toList(), 'text': words.text}),
          ),
      ]),
      const SizedBox(height: 8),
      SendKey(onSend: () => _save({'scope': scope, 'presets': on, 'text': words.text}), child: TextField(
        controller: words,
        minLines: 1,
        maxLines: 3,
        textInputAction: writingAction(TextInputAction.done),
        decoration: const InputDecoration(hintText: 'In your own words, e.g. "use birr for money examples"', isDense: true),
        onSubmitted: (t) => _save({'scope': scope, 'presets': on, 'text': t}),
        onTapOutside: (_) {
          if (words.text != '${s?['text'] ?? ''}') _save({'scope': scope, 'presets': on, 'text': words.text});
        },
      )),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final gemini = p['engine'] == 'gemini';
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.of(context).viewInsets.bottom + MediaQuery.of(context).padding.bottom),
      child: SingleChildScrollView(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('How answers are written', style: theme.textTheme.titleLarge),
          const SizedBox(height: 16),
          Text('Answered by', style: theme.textTheme.titleSmall),
          const SizedBox(height: 8),
          SegmentedButton<String>(
            segments: [
              ButtonSegment(value: 'claude', label: Text('Claude ${p['claude_model'] ?? ''}'.trim())),
              ButtonSegment(value: 'gemini', label: const Text('Gemini'), enabled: p['gemini_ready'] == true),
            ],
            selected: {gemini ? 'gemini' : 'claude'},
            onSelectionChanged: (v) => _save({'engine': v.first}),
          ),
          const SizedBox(height: 6),
          Text(
            gemini
                ? '${p['gemini_model'] ?? 'Gemini'}${p['gemini_search'] == true ? ', with Google Search' : ', without web search (your Gemini key was refused Google Search)'}. '
                    'If Gemini is busy, Claude answers instead. "Full access" always uses Claude.'
                : 'Searches the web when a question needs recent facts.',
            style: theme.textTheme.bodySmall,
          ),
          const SizedBox(height: 20),
          Text('Everywhere', style: theme.textTheme.titleSmall),
          Text('Short and in plain words unless you pick otherwise. Builds follow this too.', style: theme.textTheme.bodySmall),
          const SizedBox(height: 8),
          _styles('everywhere', p['everywhere'] as Json?, _every),
          if (widget.project != null) ...[
            const SizedBox(height: 20),
            Text('Also in ${widget.project}', style: theme.textTheme.titleSmall),
            Text('Added on top of "Everywhere".', style: theme.textTheme.bodySmall),
            const SizedBox(height: 8),
            _styles('project', p['project'] as Json?, _proj),
          ],
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
        ]),
      ),
    );
  }
}

/// What a note is, as DevOS reads it: brainstorm, idea, plan, task, fix or question.
class KindChip extends StatelessWidget {
  const KindChip({super.key, required this.kind});
  final String kind;

  static const _icons = {
    'brainstorm': Icons.bubble_chart_outlined,
    'idea': Icons.lightbulb_outline,
    'plan': Icons.architecture,
    'task': Icons.task_alt,
    'fix': Icons.build_outlined,
    'question': Icons.help_outline,
  };

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final (bg, fg) = switch (kind) {
      'fix' => (cs.errorContainer, cs.onErrorContainer),
      'task' => (cs.primaryContainer, cs.onPrimaryContainer),
      'question' => (cs.tertiaryContainer, cs.onTertiaryContainer),
      _ => (cs.secondaryContainer, cs.onSecondaryContainer),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
      decoration: BoxDecoration(color: bg, borderRadius: rounded(context, 12)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(_icons[kind] ?? Icons.notes, size: 14, color: fg),
        const SizedBox(width: 4),
        Text(kind[0].toUpperCase() + kind.substring(1), style: Theme.of(context).textTheme.labelMedium?.copyWith(color: fg)),
      ]),
    );
  }
}

/// Holds what it needs itself: a memo can be stopped after its page is gone.
Sent Function(String path) _voice(Store store, String note, bool code) => (path) => store.sendRecording(path, toNote: note, code: code);
