// Activities from other systems (the ingestor, asked 2026-12-16): CutCRM's activities assigned to you, in the project
// they belong to. Each is assessed against the code (built? what's wrong? how to fix?), sorted by priority and
// deadline. Long-press to select several (or all) and assess, build, switch to the background or mark done at once.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import 'clock.dart';
import 'busy.dart';
import 'folded.dart';
import 'due_screen.dart' show DoneWhy;
import 'kept.dart' show Sent;
import 'look.dart';
import 'run_status.dart' show ClaudeChips;
import 'session.dart';
import 'note_screen.dart' show replyStyle;
import 'screens.dart' show ConnectionChip, HomeButton, ChangesScreen;
import 'notices.dart' show ShowsTask, askingTask, askingChat;
import 'store.dart';
import 'checked.dart' show CheckCard, CheckLine;
import 'windows.dart' show OwnWindowButton;
import 'scroll_down.dart';

const _built = {'yes': 'Built', 'partly': 'Partly built', 'no': 'Not built', 'unclear': 'Unclear'};

Color priorityColor(BuildContext context, Object? p) => switch (p) {
      1 => Colors.red.shade400,
      2 => Colors.orange.shade400,
      3 => Colors.amber.shade600,
      _ => Theme.of(context).colorScheme.outline,
    };

/// What's happening with it, in a few words.
String activityState(Json a) {
  final r = a['assessment'] as Json?;
  final inv = a['investigate'] as String?;
  if (inv != null && !const ['building', 'built', 'done'].contains(a['status'])) {
    return switch (inv) {
      'queued' => 'Queued to investigate',
      'running' => 'Investigating…',
      'done' => 'Investigated: your word',
      _ => 'Investigation failed',
    };
  }
  return switch (a['status']) {
    'new' => 'Waiting to be assessed',
    'assessing' => 'Assessing…',
    'building' => a['task_status'] == 'queued' && a['background'] != 1 ? 'Waits for room on the Mac' : a['task_status'] == 'queued' ? 'Queued to build${a['background'] == 1 ? ' (background)' : ''}' : 'Building',
    'built' => 'Built: review and merge',
    'done' => a['crm_open'] == 1 ? 'Done here (open in the CRM)' : 'Done',
    _ => a['assess_error'] != null ? 'Assessment failed' : (_built[r?['built']] ?? 'Assessed'),
  };
}

String _date(String? iso) {
  final t = DateTime.tryParse(iso ?? '')?.toLocal();
  if (t == null) return '';
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${m[t.month - 1]} ${t.day}';
}

/// Investigated, and nothing done about it yet: it waits for the developer's word.
bool waitsForWord(Json a) => a['investigate'] == 'done' && !const ['building', 'built', 'done'].contains(a['status']);

/// Can be investigated: open, no build on it, not investigated (or it failed), not in the queue.
bool _canInvestigate(Json a) =>
    !const ['building', 'built', 'done'].contains(a['status']) && (a['investigate'] == null || a['investigate'] == 'failed');

bool _overdue(String? iso) {
  final t = DateTime.tryParse(iso ?? '');
  return t != null && t.isBefore(DateTime.now());
}

class ActivitiesScreen extends StatefulWidget {
  const ActivitiesScreen({super.key, required this.store, this.project, this.show = 'open'});
  final Store store;
  /// The list it opens on: open, word (investigated, waiting for your word), done, all.
  final String show;
  /// One project's, or every project's (null: from the side menu).
  final String? project;

  @override
  State<ActivitiesScreen> createState() => _ActivitiesScreenState();
}

class _ActivitiesScreenState extends State<ActivitiesScreen> {
  final Set<String> _picked = {};
  late String _show = widget.show;   // open, word, done, all
  bool _busy = false;

  Store get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.refreshActivities().catchError((_) {});
  }

  Future<void> _bulk(String action, {bool on = true}) async {
    final m = ScaffoldMessenger.of(context);
    setState(() => _busy = true);
    try {
      final errors = await store.activitiesBulk(_picked.toList(), action, on: on);
      final n = _picked.length - errors.length;
      setState(_picked.clear);
      m.showSnackBar(SnackBar(
        content: Text(errors.isEmpty
            ? '$n ${n == 1 ? 'activity' : 'activities'}: ${{'investigate': on ? 'queued to investigate' : 'off the queue', 'assess': 'assessing again', 'build': 'building', 'background': on ? 'in the background' : 'out of the background', 'done': 'marked done'}[action]}'
            : '${errors.length} couldn\'t: ${errors.first}'),
        duration: const Duration(seconds: 5),
      ));
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text('$e'.replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// "Investigate all" (asked 2026-12-24): every open one not investigated yet, in the list's order.
  Future<void> _investigateAll(List<Json> todo) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Investigate ${todo.length} ${todo.length == 1 ? 'activity' : 'activities'}?'),
        content: const Text('Claude reads the code for each one, one at a time, and answers in its conversation: what\'s going on, '
            'the cause, the fix, and any question for you. It changes nothing. You give your word on each one afterwards.\n\n'
            'Your Mac stays light: it waits while another build or chat is running, or memory is low. With Auto, Sonnet does it.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Investigate')),
        ],
      ),
    );
    if (ok != true) return;
    _picked
      ..clear()
      ..addAll(todo.map((a) => a['id'] as String));
    await _bulk('investigate');
  }

  Future<void> _pull() async {
    final m = ScaffoldMessenger.of(context);
    setState(() => _busy = true);
    try {
      for (final s in store.sources.where((s) => widget.project == null || s['project'] == widget.project)) {
        final r = await store.pullSource(s['id'] as String);
        m.showSnackBar(SnackBar(content: Text('${s['name']}: ${r['added']} new, ${r['changed']} changed, ${r['closed']} closed')));
      }
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text('$e'.replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final all = store.activitiesOf(widget.project);
          final list = all
              .where((a) => switch (_show) {
                    'open' => a['status'] != 'done',
                    'done' => a['status'] == 'done',
                    'word' => waitsForWord(a),
                    _ => true,
                  })
              .toList();
          // The investigation queue: the one running, those waiting their turn (oldest first), and what holds them.
          final running = all.where((a) => a['investigate'] == 'running').toList();
          final queued = all.where((a) => a['investigate'] == 'queued').toList()
            ..sort((x, y) => '${x['investigate_at']}'.compareTo('${y['investigate_at']}'));
          final held = queued.isNotEmpty && '${queued.first['investigate_note'] ?? ''}'.startsWith('waiting for room') ? queued.first['investigate_note'] as String : null;
          final todo = all.where(_canInvestigate).toList();
          final selecting = _picked.isNotEmpty;
          final assessing = all.where((a) => a['status'] == 'new' || a['status'] == 'assessing').length;
          final srcs = store.sources.where((s) => widget.project == null || s['project'] == widget.project).toList();
          return Scaffold(
            appBar: selecting
                ? AppBar(
                    leading: IconButton(icon: const Icon(Icons.close), onPressed: () => setState(_picked.clear)),
                    title: Text('${_picked.length} selected'),
                    actions: [
                      TextButton(
                        onPressed: () => setState(() => _picked.addAll(list.map((a) => a['id'] as String))),
                        child: const Text('Select all'),
                      ),
                    ],
                  )
                : AppBar(title: const Text('Activities'), actions: [
                    BusyIconButton(tooltip: 'Pull now', onPressed: _busy ? null : _pull, icon: const Icon(Icons.sync)),
                    ConnectionChip(store: store),
                  ]),
            body: Column(children: [
              if (_busy) const LinearProgressIndicator(),
              Expanded(
                child: RefreshIndicator(
                  onRefresh: store.refreshActivities,
                  child: ListView(padding: const EdgeInsets.fromLTRB(12, 4, 12, 24), children: [
                    for (final s in srcs) _SourceLine(source: s, assessing: assessing),
                    if (running.isNotEmpty || queued.isNotEmpty)
                      Card(
                        margin: spaced(context, const EdgeInsets.only(top: 8)),
                        color: theme.colorScheme.secondaryContainer,
                        child: Padding(
                          padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
                          child: Row(children: [
                            running.isNotEmpty
                                ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                                : const Icon(Icons.hourglass_top, size: 18),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                Text(running.isNotEmpty ? 'Investigating: ${running.first['title']}' : 'Investigations waiting',
                                    style: theme.textTheme.titleSmall, maxLines: 1, overflow: TextOverflow.ellipsis),
                                Text(
                                    [
                                      if (queued.isNotEmpty) '${queued.length} more in line',
                                      'one at a time',
                                      if (held != null) held.replaceFirst('waiting for room: ', 'waiting while '),
                                    ].join(' · '),
                                    style: theme.textTheme.bodySmall),
                              ]),
                            ),
                            if (queued.isNotEmpty)
                              BusyButton.text(
                                onPressed: _busy
                                    ? null
                                    : () async {
                                        _picked
                                          ..clear()
                                          ..addAll(queued.map((a) => a['id'] as String));
                                        await _bulk('investigate', on: false);
                                      },
                                label: const Text('Stop the rest'),
                              ),
                          ]),
                        ),
                      ),
                    if (!selecting && todo.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 8),
                        child: Align(
                          alignment: Alignment.centerLeft,
                          child: BusyButton.outlined(
                            onPressed: _busy ? null : () => _investigateAll(todo),
                            icon: Icons.manage_search,
                            label: Text('Investigate all open (${todo.length})'),
                          ),
                        ),
                      ),
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      // Chips, not a segmented bar: they wrap in the desktop's narrow list column ("Investigated" broke in two).
                      child: Wrap(spacing: 6, runSpacing: 6, children: [
                        for (final (value, label) in [
                          ('open', 'Open ${all.where((a) => a['status'] != 'done').length}'),
                          ('word', 'Investigated ${all.where(waitsForWord).length}'),
                          ('done', 'Done ${all.where((a) => a['status'] == 'done').length}'),
                          ('all', 'All'),
                        ])
                          ChoiceChip(
                            label: Text(label),
                            selected: _show == value,
                            showCheckmark: false,
                            onSelected: (_) => setState(() => _show = value),
                          ),
                      ]),
                    ),
                    if (list.isEmpty)
                      Padding(
                          padding: const EdgeInsets.all(24),
                          child: Text(
                              all.isEmpty
                                  ? 'No activities yet.'
                                  : _show == 'word'
                                  ? 'None waiting for your word. Select some and tap Investigate, or investigate all open ones.'
                                  : 'Nothing here.',
                              textAlign: TextAlign.center)),
                    if (!selecting && list.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(left: 4, bottom: 6),
                        child: Text(Theme.of(context).platform == TargetPlatform.macOS ? 'Right-click to select several.' : 'Long-press to select several.',
                            style: theme.textTheme.bodySmall),
                      ),
                    // The first few; the rest behind Show more. All of them while selecting, so "Select all" hides nothing.
                    FoldedSection(
                      key: ValueKey('activities-$_show'),
                      total: list.length,
                      limit: FoldedSection.firstDue,
                      all: selecting,
                      builder: (open) => [
                        for (final a in open ? list : list.take(FoldedSection.firstDue))
                          _ActivityTile(
                            key: ValueKey(a['id']),
                            store: store,
                            a: a,
                            showProject: widget.project == null,
                            picked: _picked.contains(a['id']),
                            onTap: selecting
                                ? () => setState(() => _picked.contains(a['id']) ? _picked.remove(a['id']) : _picked.add(a['id'] as String))
                                : () => Navigator.push(context, MaterialPageRoute(builder: (_) => ActivityScreen(store: store, id: a['id'] as String))),
                            onLongPress: () => setState(() => _picked.add(a['id'] as String)),
                          ),
                      ],
                    ),
                  ]),
                ),
              ),
              if (selecting)
                SafeArea(
                  top: false,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
                    child: Wrap(spacing: 8, runSpacing: 8, alignment: WrapAlignment.center, children: [
                      BusyButton(onPressed: _busy ? null : () => _bulk('investigate'), icon: Icons.manage_search, label: const Text('Investigate')),
                      BusyButton.tonal(onPressed: _busy ? null : () => _bulk('build'), icon: Icons.play_arrow, label: const Text('Build')),
                      BusyButton.outlined(onPressed: _busy ? null : () => _bulk('background'), icon: Icons.nights_stay_outlined, label: const Text('Background')),
                      BusyButton.outlined(onPressed: _busy ? null : () => _bulk('done'), icon: Icons.check, label: const Text('Mark done')),
                    ]),
                  ),
                ),
            ]),
          );
        },
      );
}

class _SourceLine extends StatelessWidget {
  const _SourceLine({required this.source, required this.assessing});
  final Json source;
  final int assessing;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final err = source['last_error'] as String?;
    final last = DateTime.tryParse(source['last_ok'] as String? ?? '')?.toLocal();
    final next = DateTime.tryParse(source['next_run'] as String? ?? '')?.toLocal();
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
        child: Row(children: [
          Icon(err != null ? Icons.error_outline : Icons.cloud_download_outlined, color: err != null ? theme.colorScheme.error : theme.colorScheme.primary),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('${source['name']} · every ${(source['every_hours'] as num).toStringAsFixed(0)} h', style: theme.textTheme.titleSmall),
              Text(
                [
                  if (last != null) 'pulled ${clock(last)}',
                  if (next != null) 'next ${clock(next)}',
                  if (assessing > 0) '$assessing to assess',
                ].join(' · '),
                style: theme.textTheme.bodySmall,
              ),
              if (err != null) Text(err, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error), maxLines: 2, overflow: TextOverflow.ellipsis),
            ]),
          ),
        ]),
      ),
    );
  }
}

class _ActivityTile extends StatelessWidget {
  const _ActivityTile({super.key, required this.store, required this.a, required this.picked, required this.onTap, required this.onLongPress, this.showProject = false});
  final Store store;
  final Json a;
  final bool showProject;
  final bool picked;
  final VoidCallback onTap, onLongPress;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final r = a['assessment'] as Json?;
    final due = a['deadline'] as String?;
    final overdue = a['status'] != 'done' && _overdue(due);
    // What the investigation found (its first line), or why it failed.
    final finding = const ['done', 'failed'].contains(a['investigate']) ? a['investigate_note'] as String? : null;
    return Card(
      margin: spaced(context, const EdgeInsets.only(bottom: 8)),
      color: picked ? theme.colorScheme.secondaryContainer : null,
      child: InkWell(
        onTap: onTap,
        onLongPress: onLongPress,
        onSecondaryTap: onLongPress,   // right-click selects too, on the Mac
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: picked
                  ? Icon(Icons.check_circle, size: 18, color: theme.colorScheme.primary)
                  : Icon(Icons.circle, size: 12, color: priorityColor(context, a['priority'])),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(a['title'] as String, style: theme.textTheme.titleSmall, maxLines: 2, overflow: TextOverflow.ellipsis),
                if (finding != null || r?['summary'] != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Text(finding ?? r!['summary'] as String,
                        style: theme.textTheme.bodySmall?.copyWith(color: a['investigate'] == 'failed' ? theme.colorScheme.error : null),
                        maxLines: 2, overflow: TextOverflow.ellipsis),
                  ),
                CheckLine(a),
                const SizedBox(height: 4),
                Wrap(spacing: 6, runSpacing: 2, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  if (a['status'] == 'assessing' || a['investigate'] == 'running' || (a['status'] == 'building' && a['task_status'] == 'running'))
                    const SizedBox(width: 12, height: 12, child: CircularProgressIndicator(strokeWidth: 2)),
                  Text(activityState(a), style: theme.textTheme.labelMedium?.copyWith(color: theme.colorScheme.primary)),
                  if (due != null)
                    Text('· ${overdue ? 'overdue ' : 'due '}${_date(due)}',
                        style: theme.textTheme.labelMedium?.copyWith(color: overdue ? theme.colorScheme.error : null)),
                  if (a['type'] != null) Text('· ${(a['type'] as String).replaceFirst('Dev New feature/update', 'Feature')}', style: theme.textTheme.labelMedium),
                  if (showProject) Text('· ${a['project']}', style: theme.textTheme.labelMedium),
                  if (a['background'] == 1) const Icon(Icons.nights_stay_outlined, size: 14),
                ]),
              ]),
            ),
          ]),
        ),
      ),
    );
  }
}

/// One activity: what was asked, what the code says, and what to do about it.
class ActivityScreen extends StatefulWidget {
  const ActivityScreen({super.key, required this.store, required this.id});
  final Store store;
  final String id;

  @override
  State<ActivityScreen> createState() => _ActivityScreenState();
}

class _ActivityScreenState extends State<ActivityScreen> with ShowsTask {
  bool _busy = false;
  final _scroll = ScrollController();
  @override
  Store get store => widget.store;
  @override
  String? get shownTask => askingTask(store, store.activities[widget.id]?['task_id'] as String?) ?? askingChat(store, store.activities[widget.id]?['chat_id'] as String?);

  @override
  void initState() {
    super.initState();
    final a = store.activities[widget.id];
    final cid = a?['chat_id'] as String?;
    if (cid != null && (store.chatMessages[cid] ?? const []).isEmpty) store.openChat(cid).catchError((_) {});
    final tid = a?['task_id'] as String?;
    if (tid != null) store.loadTaskLog(tid);
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _toBottom() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
      });

  /// Holds what it needs itself: a memo can be stopped after this page is gone.
  Sent Function(String path) _voice(Store store, String id) => (path) {
        final s = store.activitySay(id, '', audio: path);
        if (mounted) _toBottom();
        return s;
      };

  Sent _ask(String text, {String? audio, String? of}) {
    final s = store.activitySay(widget.id, text, audio: audio, of: of);
    _toBottom();
    return s;
  }

  Future<void> _build(String text) async {
    final m = ScaffoldMessenger.of(context);
    final how = await store.sessionBuild('activity', widget.id, text);
    if (how == 'queued') m.showSnackBar(const SnackBar(content: Text('The build is still working: it gets this the moment it finishes.')));
    _toBottom();
  }

  Future<void> _do(String action, [Json? body]) async {
    final m = ScaffoldMessenger.of(context);
    setState(() => _busy = true);
    try {
      await store.activityAction(widget.id, action, body);
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text('$e'.replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _investigate() async {
    final m = ScaffoldMessenger.of(context);
    try {
      final errors = await store.activitiesBulk([widget.id], 'investigate');
      m.showSnackBar(SnackBar(content: Text(errors.isEmpty ? 'Queued: Claude reads the code and answers here.' : errors.first)));
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text('$e'.replaceFirst('Exception: ', ''))));
    }
  }

  Future<void> _crmDone(Json a) async {
    final name = a['source_name'] ?? 'the CRM';
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Mark it done in $name?'),
        content: Text('"${a['title']}" is marked completed in $name, for everyone who sees it there.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Mark done')),
        ],
      ),
    );
    if (ok == true) await _do('crm-done');
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final a = store.activities[widget.id];
          if (a == null) return Scaffold(appBar: AppBar(actions: const [HomeButton()]), body: const Center(child: Text('This activity is gone.')));
          final r = a['assessment'] as Json?;
          final taskId = a['task_id'] as String?;
          if (taskId != null && store.log[taskId] == null) store.loadTaskLog(taskId);
          final cid = a['chat_id'] as String?;
          final msgs = cid == null ? const <Json>[] : (store.chatMessages[cid] ?? const <Json>[]);
          final writing = msgs.isNotEmpty && msgs.last['status'] == 'writing';
          final ts = a['task_status'] as String?;
          final working = const ['running', 'waiting_approval', 'queued', 'paused_offline', 'paused'].contains(ts);
          final log = store.log[taskId] ?? const <Json>[];
          final talked = msgs.isNotEmpty || taskId != null;
          Widget section(String title, String? text) => text == null || text.trim().isEmpty
              ? const SizedBox.shrink()
              : Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(title, style: theme.textTheme.titleSmall),
                    const SizedBox(height: 4),
                    MarkdownBody(data: text, selectable: true, styleSheet: replyStyle(theme)),
                  ]),
                );
          return Scaffold(
            appBar: AppBar(
              title: Text(a['title'] as String, maxLines: 1, overflow: TextOverflow.ellipsis),
              actions: [
                const HomeButton(),
                OwnWindowButton('activity:${widget.id}'),
                IconButton(
                  tooltip: 'Build settings',
                  icon: const Icon(Icons.tune),
                  onPressed: () => showSessionSettings(
                    context,
                    store,
                    project: a['project'] as String,
                    taskId: taskId,
                    extra: SwitchListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: const Text('Work on it in the background'),
                      subtitle: const Text('Builds by itself when your usage has room, and asks you when it needs a decision'),
                      value: a['background'] == 1,
                      onChanged: a['status'] == 'done' ? null : (v) => _do('background', {'on': v}),
                    ),
                  ),
                ),
                PopupMenuButton<String>(
                  tooltip: 'More',
                  onSelected: (v) => switch (v) {
                    'done' => _do('done'),
                    'undone' => _do('done', {'on': false}),
                    'crm' => _crmDone(a),
                    'assess' => _do('assess'),
                    'investigate' => _investigate(),
                    _ => null,
                  },
                  itemBuilder: (_) => [
                    if (a['investigate'] != 'queued' && a['investigate'] != 'running')
                      const PopupMenuItem(value: 'investigate', child: Text('Investigate (reads the code, answers here)')),
                    if (a['status'] != 'done') const PopupMenuItem(value: 'done', child: Text('Mark done')) else const PopupMenuItem(value: 'undone', child: Text('Not done')),
                    if (a['crm_open'] == 1) PopupMenuItem(value: 'crm', child: Text('Mark done in ${a['source_name'] ?? 'the CRM'}')),
                    if (a['status'] != 'assessing' && a['status'] != 'new') const PopupMenuItem(value: 'assess', child: Text('Assess again (with the conversation)')),
                  ],
                ),
              ],
            ),
            body: Column(children: [
              if (_busy) const LinearProgressIndicator(),
              ScrollDownExpanded(
                controller: _scroll,
                // The newest message or build step stays in view, unless you scrolled up to read.
                grows: msgs.isEmpty && log.isEmpty ? null : (grownTo(msgs), grownTo(log), store.pendingChat(cid).length),
                mine: lastSaid(msgs),
                child: ListView(controller: _scroll, padding: const EdgeInsets.fromLTRB(16, 8, 16, 16), children: [
                  // What it is: one compact header; the request and the assessment fold away once you're working on it.
                  Wrap(spacing: 6, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
                    Chip(
                      visualDensity: VisualDensity.compact,
                      avatar: Icon(Icons.circle, size: 12, color: priorityColor(context, a['priority'])),
                      label: Text('P${a['priority'] ?? '–'}${a['priority_why'] != null ? ' · ${a['priority_why']}' : ''}'),
                    ),
                    Text(activityState(a), style: theme.textTheme.labelLarge?.copyWith(color: theme.colorScheme.primary)),
                  ]),
                  if (a['status'] == 'done' && a['done_why'] != null)
                    DoneWhy(store: widget.store, source: 'activity', id: a['id'] as String, why: a['done_why'] as String),
                  if (ts != 'done') CheckCard(store: store, kind: 'activity', item: a),
                  if (ts == 'done' || ts == 'merged')
                    Card(
                      margin: spaced(context, const EdgeInsets.only(top: 8)),
                      color: theme.colorScheme.secondaryContainer,
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
                        child: Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                          Text(ts == 'merged' ? 'Built and merged.' : 'Built: review, merge, mark done.', style: theme.textTheme.titleSmall),
                          if (ts == 'done')
                            TextButton.icon(
                              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ChangesScreen(store: store, taskId: taskId!))),
                              icon: const Icon(Icons.difference, size: 18),
                              label: const Text('Review changes'),
                            ),
                          if (a['status'] != 'done') BusyButton.text(onPressed: () => _do('done'), icon: Icons.check, label: const Text('Mark done')),
                          if (a['crm_open'] == 1)
                            BusyButton.text(onPressed: () => _crmDone(a), icon: Icons.task_alt, label: Text('Done in ${a['source_name'] ?? 'CRM'}')),
                        ]),
                      ),
                    ),
                  Theme(
                    data: theme.copyWith(dividerColor: Colors.transparent),
                    child: ExpansionTile(
                      key: PageStorageKey('details-${widget.id}'),
                      tilePadding: EdgeInsets.zero,
                      // Folded once there's a conversation, even before it loads (it opened over an investigation's answer).
                      initiallyExpanded: !talked && a['chat_id'] == null && a['investigate'] == null,
                      title: Text(r?['summary'] as String? ?? 'What was asked', style: theme.textTheme.titleSmall),
                      subtitle: Text(
                        [a['type'], if (a['assigned_by'] != null) 'from ${a['assigned_by']}', if (r != null) (const {'yes': 'built', 'partly': 'partly built', 'no': 'not built'}[r['built']] ?? r['built'])]
                            .whereType<String>()
                            .join(' · '),
                        style: theme.textTheme.bodySmall,
                      ),
                      expandedCrossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        section('What was asked', a['description'] as String?),
                        section('Notes in ${a['source_name'] ?? 'the CRM'}', a['notes'] as String?),
                        if (a['status'] == 'new' || a['status'] == 'assessing')
                          Padding(
                            padding: const EdgeInsets.only(top: 10),
                            child: Text(a['status'] == 'assessing' ? 'Claude is reading the code…' : 'Waiting its turn to be assessed', style: theme.textTheme.bodySmall),
                          ),
                        if (a['assess_error'] != null) Text(a['assess_error'] as String, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error)),
                        if (r != null) ...[
                          section('In the code today', r['state'] as String?),
                          section("What's wrong", r['wrong'] as String?),
                          section('How to do it', r['fix'] as String?),
                        ],
                        const SizedBox(height: 8),
                      ],
                    ),
                  ),
                  const Divider(height: 8),
                  if (!talked)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text('Ask about it, or tell Claude to build it: you decide the scope. ⋮ → Investigate: Claude reads the code and tells you what\'s going on.',
                          style: theme.textTheme.bodySmall),
                    ),
                  ...sessionTimeline(context, store, chatId: cid, taskId: taskId, onSay: (t, {of}) async => _ask(t, of: of)),
                ]),
              ),
              Align(
                alignment: Alignment.centerLeft,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 4, 12, 0),
                  child: ClaudeChips(store: store, owner: 'activity:${widget.id}', chatId: cid, taskId: taskId),
                ),
              ),
              SessionComposer(
                store: store,
                writing: writing,
                held: store.pendingChat(cid).isNotEmpty,
                buildWorking: working,
                to: 'activity:${widget.id}',
                onAsk: _ask,
                onVoice: _voice(widget.store, widget.id),
                onBuild: _build,
              ),
            ]),
          );
        },
      );
}
