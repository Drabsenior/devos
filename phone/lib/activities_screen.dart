// Activities from other systems (the ingestor, asked 2026-12-16): CutCRM's activities assigned to you, in the project
// they belong to. Each is assessed against the code (built? what's wrong? how to fix?), sorted by priority and
// deadline. Long-press to select several (or all) and assess, build, switch to the background or mark done at once.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import 'busy.dart';
import 'chat_build.dart';
import 'inbox_screen.dart' show CaptureBar;
import 'note_screen.dart' show replyStyle, ChatBubble;
import 'screens.dart' show ConnectionChip, TaskProgress, HomeButton, ChangesScreen, ApprovalCard, TaskScreen;
import 'store.dart';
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
  return switch (a['status']) {
    'new' => 'Waiting to be assessed',
    'assessing' => 'Assessing…',
    'building' => a['task_status'] == 'queued' ? 'Queued to build${a['background'] == 1 ? ' (background)' : ''}' : 'Building',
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

bool _overdue(String? iso) {
  final t = DateTime.tryParse(iso ?? '');
  return t != null && t.isBefore(DateTime.now());
}

class ActivitiesScreen extends StatefulWidget {
  const ActivitiesScreen({super.key, required this.store, this.project});
  final Store store;
  /// One project's, or every project's (null: from the side menu).
  final String? project;

  @override
  State<ActivitiesScreen> createState() => _ActivitiesScreenState();
}

class _ActivitiesScreenState extends State<ActivitiesScreen> {
  final Set<String> _picked = {};
  String _show = 'open';   // open, done, all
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
            ? '$n ${n == 1 ? 'activity' : 'activities'}: ${{'assess': 'assessing again', 'build': 'building', 'background': on ? 'in the background' : 'out of the background', 'done': 'marked done'}[action]}'
            : '${errors.length} couldn\'t: ${errors.first}'),
        duration: const Duration(seconds: 5),
      ));
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text('$e'.replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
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
          final list = all.where((a) => _show == 'all' || (_show == 'done') == (a['status'] == 'done')).toList();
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
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: SegmentedButton<String>(
                        segments: [
                          ButtonSegment(value: 'open', label: Text('Open ${all.where((a) => a['status'] != 'done').length}')),
                          ButtonSegment(value: 'done', label: Text('Done ${all.where((a) => a['status'] == 'done').length}')),
                          const ButtonSegment(value: 'all', label: Text('All')),
                        ],
                        selected: {_show},
                        onSelectionChanged: (v) => setState(() => _show = v.first),
                      ),
                    ),
                    if (list.isEmpty)
                      Padding(padding: const EdgeInsets.all(24), child: Text(all.isEmpty ? 'No activities yet.' : 'Nothing here.', textAlign: TextAlign.center)),
                    if (!selecting && list.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(left: 4, bottom: 6),
                        child: Text('Long-press to select several.', style: theme.textTheme.bodySmall),
                      ),
                    for (final a in list)
                      _ActivityTile(
                        store: store,
                        a: a,
                        showProject: widget.project == null,
                        picked: _picked.contains(a['id']),
                        onTap: selecting
                            ? () => setState(() => _picked.contains(a['id']) ? _picked.remove(a['id']) : _picked.add(a['id'] as String))
                            : () => Navigator.push(context, MaterialPageRoute(builder: (_) => ActivityScreen(store: store, id: a['id'] as String))),
                        onLongPress: () => setState(() => _picked.add(a['id'] as String)),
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
                      BusyButton(onPressed: _busy ? null : () => _bulk('build'), icon: Icons.play_arrow, label: const Text('Build')),
                      BusyButton.tonal(onPressed: _busy ? null : () => _bulk('background'), icon: Icons.nights_stay_outlined, label: const Text('Background')),
                      BusyButton.outlined(onPressed: _busy ? null : () => _bulk('assess'), icon: Icons.manage_search, label: const Text('Assess again')),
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
    String hm(DateTime t) => '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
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
                  if (last != null) 'pulled ${hm(last)}',
                  if (next != null) 'next ${hm(next)}',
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
  const _ActivityTile({required this.store, required this.a, required this.picked, required this.onTap, required this.onLongPress, this.showProject = false});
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
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      color: picked ? theme.colorScheme.secondaryContainer : null,
      child: InkWell(
        onTap: onTap,
        onLongPress: onLongPress,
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
                if (r?['summary'] != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Text(r!['summary'] as String, style: theme.textTheme.bodySmall, maxLines: 2, overflow: TextOverflow.ellipsis),
                  ),
                const SizedBox(height: 4),
                Wrap(spacing: 6, runSpacing: 2, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  if (a['status'] == 'assessing' || (a['status'] == 'building' && a['task_status'] == 'running'))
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

class _ActivityScreenState extends State<ActivityScreen> {
  bool _busy = false;
  final _scroll = ScrollController();
  int _seen = -1;

  Widget _sessionBar(ThemeData theme, Json a, String? taskId, List<Json> msgs, bool writing) {
    final ts = a['task_status'] as String?;
    final working = taskId != null && const ['running', 'waiting_approval', 'queued', 'paused_offline'].contains(ts);
    if (working) {
      final log = store.log[taskId] ?? const <Json>[];
      final last = log.lastWhere((e) => e['kind'] == 'tool' || e['kind'] == 'text', orElse: () => const {});
      // How long the current step has run: a slow install looks alive, not stuck.
      final since = DateTime.tryParse(log.isEmpty ? '' : '${log.last['at']}');
      final mins = since == null ? 0 : DateTime.now().difference(since).inMinutes;
      final step = last.isEmpty
          ? ''
          : last['kind'] == 'tool'
          ? '${(last['data'] as Json)['title']}'
          : '${(last['data'] as Json)['text']}'.split('\n').first;
      final words = switch (ts) {
        'waiting_approval' => 'Waiting for your permission',
        'queued' => 'Queued: it starts when your usage has room',
        'paused_offline' => "Paused: the Mac lost its internet. It resumes by itself",
        _ => 'Building what you agreed',
      };
      return Card(
        margin: const EdgeInsets.only(top: 10),
        color: theme.colorScheme.secondaryContainer,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 10, 8, 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              if (ts == 'running') const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) else const Icon(Icons.front_hand_outlined, size: 18),
              const SizedBox(width: 10),
              Expanded(child: Text(words, style: theme.textTheme.titleSmall)),
              // The build's own page: the whole live log, its questions, a follow-up box. (Scrolling up to the card on this
              // page did nothing: a long list doesn't build what's far off screen.)
              TextButton(
                onPressed: () => Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: taskId))),
                child: const Text('Show progress'),
              ),
            ]),
            if (step.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 4, right: 8),
                child: Text(step, maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall?.copyWith(fontFamily: 'monospace')),
              ),
            if (ts == 'running' && mins >= 1)
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Text('Running for $mins min${mins >= 8 ? ' (installs and test runs can be slow)' : ''}', style: theme.textTheme.labelSmall),
              ),
            for (final ap in store.pending(taskId)) ApprovalCard(key: ValueKey('bar-approval-${ap['id']}'), store: store, approval: ap),
          ]),
        ),
      );
    }
    if (!msgs.any((m) => m['role'] == 'claude' && m['status'] == 'done') || writing) return const SizedBox.shrink();
    final again = taskId != null && !const ['merged', 'discarded'].contains(ts);
    // Offered again only when something new was said since the build last started (2026-12-18: after a build finished,
    // the same button sat there as if nothing had been built).
    if (again) {
      final log = store.log[taskId] ?? const <Json>[];
      // When the build last got its instructions: started, or the latest follow-up sent to it.
      final started = [
        '${store.tasks[taskId]?['created_at'] ?? ''}',
        for (final e in log)
          if (e['kind'] == 'resumed') '${e['at']}',
      ].reduce((x, y) => y.compareTo(x) > 0 ? y : x);
      final lastSaid = msgs.where((m) => m['role'] == 'you').map((m) => '${m['at']}').fold<String>('', (x, y) => y.compareTo(x) > 0 ? y : x);
      if (lastSaid.isEmpty || lastSaid.compareTo(started) <= 0) {
        return Padding(
          padding: const EdgeInsets.only(top: 10, left: 4),
          child: Text('The build has everything said here. Say more and "Build what we agreed" comes back.', style: theme.textTheme.bodySmall),
        );
      }
    }
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: BusyButton(
        onPressed: () async {
          await _do('build-agreed');
          // Follow it: the status card takes the button's place, just above the box.
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 300), curve: Curves.easeOut);
          });
        },
        icon: Icons.play_arrow,
        label: Text(again ? 'Build what we agreed (continues the build)' : 'Build what we agreed'),
      ),
    );
  }
  Store get store => widget.store;

  Timer? _tick;   // "running for N min" moves on even when the build is quiet (a long install)

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted) setState(() {});
    });
    final cid = store.activities[widget.id]?['chat_id'] as String?;
    if (cid != null && (store.chatMessages[cid] ?? const []).isEmpty) store.openChat(cid).catchError((_) {});
  }

  @override
  void dispose() {
    _tick?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  /// Keep the newest words in view while Claude answers (unless scrolled up to read).
  void _follow(int size) {
    if (size == _seen) return;
    final first = _seen < 0;
    _seen = size;
    if (first) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scroll.hasClients) return;
      final p = _scroll.position;
      if (p.maxScrollExtent - p.pixels < 600) _scroll.animateTo(p.maxScrollExtent, duration: const Duration(milliseconds: 200), curve: Curves.easeOut);
    });
  }

  Future<void> _say(String text) async {
    await store.activitySay(widget.id, text);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
    });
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
          final small = theme.textTheme.bodySmall;
          final taskId = a['task_id'] as String?;
          final canBuild = taskId == null && a['status'] != 'done' && a['status'] != 'assessing';
          final cid = a['chat_id'] as String?;
          final msgs = cid == null ? const <Json>[] : (store.chatMessages[cid] ?? const <Json>[]);
          final writing = msgs.isNotEmpty && msgs.last['status'] == 'writing';
          _follow(msgs.length * 100000 + (msgs.isEmpty ? 0 : (msgs.last['text'] as String).length));
          // Talked since it was last assessed: offer to assess again with what was said.
          final lastSaid = msgs.where((m) => m['role'] == 'you').map((m) => m['at'] as String).fold<String>('', (x, y) => y.compareTo(x) > 0 ? y : x);
          final stale = lastSaid.isNotEmpty && !writing && a['status'] == 'assessed' && lastSaid.compareTo(a['assessed_at'] as String? ?? '') > 0;
          Widget section(String title, String? text) => text == null || text.trim().isEmpty
              ? const SizedBox.shrink()
              : Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(title, style: theme.textTheme.titleSmall),
                    const SizedBox(height: 4),
                    MarkdownBody(data: text, selectable: true, styleSheet: replyStyle(theme)),
                  ]),
                );
          return Scaffold(
            appBar: AppBar(
              title: Text(a['source_name'] as String? ?? 'Activity'),
              actions: [ConnectionChip(store: store)],
              bottom: chatBuildBar(context, store, onBuild: false, activityId: widget.id),
            ),
            body: Column(children: [
              if (_busy) const LinearProgressIndicator(),
              ScrollDownExpanded(
                controller: _scroll,
                child: ListView(controller: _scroll, padding: const EdgeInsets.fromLTRB(16, 8, 16, 24), children: [
                  Text(a['title'] as String, style: theme.textTheme.titleLarge),
                  const SizedBox(height: 8),
                  Wrap(spacing: 6, runSpacing: 6, children: [
                    Chip(
                      avatar: Icon(Icons.circle, size: 12, color: priorityColor(context, a['priority'])),
                      label: Text('P${a['priority'] ?? '–'}${a['priority_why'] != null ? ' · ${a['priority_why']}' : ''}'),
                    ),
                    if (a['type'] != null) Chip(label: Text(a['type'] as String)),
                    if (a['assigned_by'] != null) Chip(label: Text('From ${a['assigned_by']}')),
                    if (a['contact'] != null) Chip(label: Text(a['contact'] as String)),
                  ]),
                  const SizedBox(height: 8),
                  Text(activityState(a), style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
                  // The build is finished: what to do next, at the top, not after the whole log (2026-12-17).
                  if (taskId != null && const ['done', 'merged', 'failed'].contains(a['task_status']))
                    Card(
                      margin: const EdgeInsets.only(top: 10),
                      color: theme.colorScheme.secondaryContainer,
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
                        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                          Text(
                            a['task_status'] == 'merged'
                                ? 'Built and merged.'
                                : a['task_status'] == 'failed'
                                ? "The build didn't finish: see the log below."
                                : 'Built: review the changes and merge them, then mark it done.',
                            style: theme.textTheme.titleSmall,
                          ),
                          const SizedBox(height: 8),
                          Wrap(spacing: 8, runSpacing: 8, children: [
                            if (a['task_status'] == 'done')
                              FilledButton.icon(
                                onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ChangesScreen(store: store, taskId: taskId))),
                                icon: const Icon(Icons.difference, size: 18),
                                label: const Text('Review changes'),
                              ),
                            if (a['status'] != 'done')
                              BusyButton.tonal(onPressed: () => _do('done'), icon: Icons.check, label: const Text('Mark done')),
                            if (a['crm_open'] == 1)
                              BusyButton.outlined(onPressed: () => _crmDone(a), icon: Icons.task_alt, label: Text('Done in ${a['source_name'] ?? 'CRM'}')),
                          ]),
                        ]),
                      ),
                    ),
                  section('What was asked', a['description'] as String?),
                  section('Notes in ${a['source_name'] ?? 'the CRM'}', a['notes'] as String?),
                  const Divider(height: 32),
                  if (a['status'] == 'new' || a['status'] == 'assessing')
                    Row(children: [
                      const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                      const SizedBox(width: 10),
                      Text(a['status'] == 'assessing' ? 'Claude is reading the code…' : 'Waiting its turn to be assessed', style: small),
                    ]),
                  if (a['assess_error'] != null) Text(a['assess_error'] as String, style: small?.copyWith(color: theme.colorScheme.error)),
                  if (r != null) ...[
                    Text('In the code', style: theme.textTheme.titleMedium),
                    const SizedBox(height: 6),
                    Wrap(spacing: 6, children: [
                      Chip(label: Text(_built[r['built']] ?? '${r['built']}')),
                      if (r['effort'] != null) Chip(label: Text('${r['effort']} job')),
                      if (r['code_work'] == false) const Chip(label: Text('No code change')),
                    ]),
                    section('Today', r['state'] as String?),
                    section('What\'s wrong', r['wrong'] as String?),
                    section('How to do it', r['fix'] as String?),
                    if ((r['notes'] as String? ?? '').isNotEmpty)
                      ExpansionTile(
                        tilePadding: EdgeInsets.zero,
                        title: Text('Full assessment', style: theme.textTheme.titleSmall),
                        children: [MarkdownBody(data: r['notes'] as String, selectable: true, styleSheet: replyStyle(theme))],
                      ),
                  ],
                  if (taskId != null) TaskProgress(store: store, taskId: taskId),
                  const SizedBox(height: 12),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('Work on it in the background'),
                    subtitle: const Text('It builds on its own when your usage has room, and asks you here when it needs a decision.'),
                    value: a['background'] == 1,
                    onChanged: _busy || a['status'] == 'done' ? null : (v) => _do('background', {'on': v}),
                  ),
                  const SizedBox(height: 8),
                  Wrap(spacing: 8, runSpacing: 8, alignment: WrapAlignment.center, children: [
                    if (canBuild) BusyButton(onPressed: _busy ? null : () => _do('build'), icon: Icons.play_arrow, label: const Text('Build now')),
                    if (a['status'] != 'done')
                      BusyButton.outlined(onPressed: _busy ? null : () => _do('done'), icon: Icons.check, label: const Text('Mark done'))
                    else
                      BusyButton.outlined(onPressed: _busy ? null : () => _do('done', {'on': false}), icon: Icons.undo, label: const Text('Not done')),
                    if (a['crm_open'] == 1)
                      BusyButton.outlined(onPressed: _busy ? null : () => _crmDone(a), icon: Icons.task_alt, label: Text('Done in ${a['source_name'] ?? 'CRM'}')),
                    if (a['status'] != 'assessing' && a['status'] != 'new' && !stale)
                      BusyButton.text(onPressed: _busy ? null : () => _do('assess'), label: const Text('Assess again')),
                  ]),
                  // The conversation last, right above the box: what you send and the reply show where you're looking
                  // (2026-12-17: above the build's log, a sent message appeared out of sight and looked lost).
                  // The conversation: add detail or push back on the assessment; the build gets all of it.
                  const Divider(height: 32),
                  Text('Talk it through', style: theme.textTheme.titleMedium),
                  if (msgs.isEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text('Add detail or push back on the assessment: what it should and shouldn\'t do. Claude can look in the code, '
                          'and the build follows what you settle here.', style: small),
                    ),
                  for (final m in msgs) ChatBubble(m: m),
                  // The session's bottom line, right above the box: the build working (with its questions), or the button
                  // to build what was settled (2026-12-17: the button vanished on tap and the build ran out of sight).
                  _sessionBar(theme, a, taskId, msgs, writing),
                  if (stale)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: BusyButton.tonal(
                        onPressed: _busy ? null : () => _do('assess'),
                        icon: Icons.manage_search,
                        label: const Text('Update the assessment with this'),
                      ),
                    ),
                ]),
              ),
              CaptureBar(
                store: store,
                hint: writing ? 'Claude is writing…' : 'Add detail, or push back…',
                onText: _say,
                onVoice: (path) async {
                  await _say(await store.transcribe(path));
                  return '';
                },
              ),
            ]),
          );
        },
      );
}
