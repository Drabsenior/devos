// Preview (asked 2026-12-18): web apps running on the Mac, opened in the phone's browser as if on localhost, with
// their backend. Only your own devices reach them (DevOS's tailnet machine), and only after the app logs the browser in.
// Dev servers you started on the Mac are listed too; DevOS starts and stops only its own.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import 'busy.dart';
import 'inbox_screen.dart' show showError;
import 'look.dart';
import 'store.dart';

class PreviewScreen extends StatefulWidget {
  const PreviewScreen({super.key, required this.store, this.project, this.taskId});
  final Store store;
  /// Opened from a project's session or task: that project first.
  final String? project;
  /// Opened from a task: preview its copy of the project (its change, before merging).
  final String? taskId;
  @override
  State<PreviewScreen> createState() => _PreviewScreenState();
}

class _PreviewScreenState extends State<PreviewScreen> {
  Json? _data;
  List<Json>? _projects;
  String? _error;
  Timer? _timer;
  bool _showAll = false;
  /// A dev server just started from here, to open as soon as it has a port.
  String? _openWhenReady;
  Store get store => widget.store;

  @override
  void initState() {
    super.initState();
    _load(projects: true);
    _timer = Timer.periodic(const Duration(seconds: 3), (_) => _load());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load({bool projects = false}) async {
    try {
      final j = await store.previews(projects: projects);
      if (!mounted) return;
      setState(() {
        _data = j;
        if (j['projects'] != null) _projects = List<Json>.from(j['projects'] as List);
        _error = null;
      });
      final w = _openWhenReady;
      if (w != null) {
        final s = _servers.where((x) => x['id'] == w).firstOrNull;
        if (s?['port'] != null) {
          _openWhenReady = null;
          // A frontend opens in the browser; a backend just runs, for the frontends that call it.
          if (s!['frontend'] == true) {
            await _open(s['port'] as int);
          } else if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('${s['project']} is running on :${s['port']}')));
          }
        } else if (s?['status'] == 'exited') {
          _openWhenReady = null;
        }
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  List<Json> get _servers => List<Json>.from((_data?['servers'] ?? const []) as List);

  Future<void> _open(int port) async {
    try {
      final u = await store.previewUrl(port);
      await launchUrl(u, mode: LaunchMode.externalApplication);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _start({String? project, String? taskId}) async {
    try {
      final s = await store.startPreview(project: project, taskId: taskId);
      _openWhenReady = s['port'] == null ? s['id'] as String : null;
      if (s['port'] != null && s['frontend'] == true) await _open(s['port'] as int);
      await _load();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _log(Json s) async {
    final lines = await store.previewLog(s['id'] as String);
    if (!mounted) return;
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: SizedBox(
          height: MediaQuery.of(ctx).size.height * 0.6,
          child: ListView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 16), reverse: true, children: [
            SelectableText(lines.isEmpty ? '(nothing yet)' : lines.join('\n'), style: const TextStyle(fontFamily: 'monospace', fontSize: 12)),
          ]),
        ),
      ),
    );
  }

  String _short(String? f) => (f ?? '').replaceFirst(RegExp(r'^/Users/[^/]+'), '~');

  Widget _server(BuildContext context, Json s) {
    final theme = Theme.of(context);
    final mine = s['by'] == 'devos';
    final calls = List<Json>.from((s['calls'] ?? const []) as List);
    final status = s['status'] as String;
    final title = '${s['project'] ?? 'Dev server'}${s['port'] != null ? ' · ${s['kind']} · :${s['port']}' : ''}';
    final where = [
      mine ? 'Started from the phone' : 'Started by you on the Mac',
      if (s['task_id'] != null) "the task's copy (its change)" else _short(s['folder'] as String?),
    ].join(' · ');
    final notes = <String>[
      if (status == 'starting') 'Starting… ${s['command']}',
      if (status == 'exited') 'Ended: ${s['exit'] ?? ''}',
      for (final c in calls)
        if (c['running'] != true)
          'Calls its backend at localhost:${c['port']}, which isn\'t running. Start it below.'
        else if (!mine)
          'Calls its backend at localhost:${c['port']}: on the phone that works in a copy started from here (Start below).',
    ];
    return Card(
      margin: spaced(context, const EdgeInsets.only(bottom: 8)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(s['frontend'] == true ? Icons.web : Icons.dns_outlined, size: 20, color: theme.colorScheme.primary),
            const SizedBox(width: 8),
            Expanded(child: Text(title, style: theme.textTheme.titleSmall)),
            if (status == 'starting') const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
          ]),
          const SizedBox(height: 2),
          Text(where, style: theme.textTheme.bodySmall),
          for (final n in notes) Padding(padding: const EdgeInsets.only(top: 4), child: Text(n, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.tertiary))),
          Wrap(spacing: 4, children: [
            if (s['port'] != null) BusyButton.tonal(onPressed: () => _open(s['port'] as int), icon: Icons.open_in_browser, label: const Text('Open')),
            if (mine) TextButton(onPressed: () => _log(s), child: const Text('Log')),
            if (mine)
              BusyButton.text(
                onPressed: () async {
                  await store.stopPreview(s['id'] as String);
                  await _load();
                },
                label: Text(status == 'exited' ? 'Dismiss' : 'Stop'),
              ),
          ]),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final servers = _servers..sort((a, b) => (b['frontend'] == true ? 1 : 0).compareTo(a['frontend'] == true ? 1 : 0));
    final running = servers.where((s) => s['folder'] != null).toList();
    final projects = (_projects ?? const <Json>[]).toList()
      ..sort((a, b) => (b['project'] == widget.project ? 1 : 0).compareTo(a['project'] == widget.project ? 1 : 0));
    final shown = _showAll || widget.project == null ? projects : projects.where((p) => p['project'] == widget.project).toList();
    final taskCopy = widget.taskId == null ? null : servers.where((s) => s['task_id'] == widget.taskId && s['status'] != 'exited').firstOrNull;
    return Scaffold(
      appBar: AppBar(title: const Text('Preview')),
      body: RefreshIndicator(
        onRefresh: () => _load(projects: true),
        child: ListView(padding: const EdgeInsets.all(16), children: [
          Text("Web apps running on your Mac, opened in your phone's browser as on localhost, with their backend. "
              'Only your devices can reach them.', style: theme.textTheme.bodySmall),
          const SizedBox(height: 12),
          if (_error != null) Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
          if (widget.taskId != null && taskCopy == null)
            Card(
              child: ListTile(
                leading: const Icon(Icons.difference_outlined),
                title: const Text("See this task's change"),
                subtitle: const Text("Starts the dev server in the task's copy of the project, before you merge it."),
                trailing: BusyButton.tonal(onPressed: () => _start(taskId: widget.taskId), icon: Icons.play_arrow, label: const Text('Start')),
              ),
            ),
          if (_data == null && _error == null) const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator())),
          if (_data != null) ...[
            Text('Running on your Mac', style: theme.textTheme.titleSmall),
            const SizedBox(height: 8),
            if (running.isEmpty) Text('No dev server is running. Start one below.', style: theme.textTheme.bodyMedium),
            for (final s in running) _server(context, s),
            const SizedBox(height: 16),
            Text('Start a dev server', style: theme.textTheme.titleSmall),
            const SizedBox(height: 4),
            Text('Runs the project\'s dev script on the Mac. A frontend that calls its backend at localhost is pointed at it here.',
                style: theme.textTheme.bodySmall),
            const SizedBox(height: 4),
            if (_projects == null) const Padding(padding: EdgeInsets.all(12), child: LinearProgressIndicator()),
            for (final p in shown)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(p['project'] as String),
                subtitle: Text('${p['command']} · ${p['folder']}', maxLines: 1, overflow: TextOverflow.ellipsis),
                trailing: BusyButton.text(onPressed: () => _start(project: p['project'] as String), icon: Icons.play_arrow, label: const Text('Start')),
              ),
            if (!_showAll && widget.project != null && projects.length > shown.length)
              TextButton(onPressed: () => setState(() => _showAll = true), child: Text('All projects (${projects.length})')),
          ],
        ]),
      ),
    );
  }
}
