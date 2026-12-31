// Run on phone (ADR 0017, asked 2026-12-19): the developer's Flutter apps, run from the Mac onto this phone with
// `flutter run`, anywhere the phone has Wi-Fi: the Mac's adb reaches this phone's wireless debugging over Tailscale.
// Hot reload (also on save, as in the IDE), hot restart, the live log; a notification keeps the controls at hand
// while the app is in front. A task's run can send its log to the task's Claude.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'busy.dart';
import 'files.dart';
import 'inbox_screen.dart' show showError;
import 'look.dart';
import 'phone_notes.dart' show tellSent;
import 'scroll_down.dart';
import 'store.dart';

class RunOnPhoneScreen extends StatefulWidget {
  const RunOnPhoneScreen({super.key, required this.store, this.project, this.taskId});
  final Store store;
  final String? project;
  /// Opened from a task: run its copy of the project (its change, before merging).
  final String? taskId;
  @override
  State<RunOnPhoneScreen> createState() => _RunOnPhoneScreenState();
}

const _active = ['starting', 'building', 'installing', 'running', 'reloading', 'reconnecting'];

class _RunOnPhoneScreenState extends State<RunOnPhoneScreen> {
  Store get store => widget.store;
  Json? _data;
  List<Json>? _projects;
  final List<Json> _log = [];
  int _next = 0;
  String? _runId;
  Timer? _timer;
  bool _linking = false;
  String? _linkProblem;
  bool _adbOff = false;
  final _scroll = ScrollController();
  String _notified = '';

  @override
  void initState() {
    super.initState();
    _refresh(projects: true);
    _link();
    _timer = Timer.periodic(const Duration(milliseconds: 1500), (_) => _refresh());
  }

  @override
  void dispose() {
    _timer?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  Json? get _run => _data?['run'] as Json?;
  Json? get _linkState => _data?['link'] as Json?;

  /// Find this phone's Tailscale address and wireless-debugging port, and have the Mac link to them.
  Future<void> _link() async {
    setState(() {
      _linking = true;
      _linkProblem = null;
      _adbOff = false;
    });
    try {
      final ip = await store.tailnetIp();
      if (ip == null) {
        _linkProblem = "Tailscale isn't on on this phone: the Mac reaches it through Tailscale.";
        return;
      }
      final port = await store.adbPort();
      if (port == null) {
        _adbOff = true;
        _linkProblem = "Wireless debugging is off (or this phone isn't on Wi-Fi). Turn it on in Developer options → Wireless debugging, "
            'then come back here.';
        return;
      }
      final l = await store.linkPhone(ip, port);
      if (l['state'] != 'linked') _linkProblem = l['error'] as String? ?? "The Mac couldn't link to this phone.";
      await _refresh();
    } catch (e) {
      _linkProblem = e.toString().replaceFirst('Exception: ', '');
    } finally {
      if (mounted) setState(() => _linking = false);
    }
  }

  Future<void> _refresh({bool projects = false}) async {
    try {
      final j = await store.phoneRun(projects: projects);
      final run = j['run'] as Json?;
      if (run?['id'] != _runId) {
        _runId = run?['id'] as String?;
        _log.clear();
        _next = 0;
      }
      if (run != null) {
        final l = await store.runLog(_next);
        _log.addAll(List<Json>.from(l['lines'] as List));
        if (_log.length > 600) _log.removeRange(0, _log.length - 600);
        _next = (l['next'] as num).toInt();
      }
      if (!mounted) return;
      setState(() {
        _data = j;
        if (j['projects'] != null) _projects = List<Json>.from(j['projects'] as List);
      });
      _notify(run);
    } catch (_) {}
  }

  /// Keep the notification's text in step with the run (its buttons work without DevOS in front).
  void _notify(Json? run) {
    final active = run != null && _active.contains(run['state']);
    final key = active ? '${run['state']}|${_stateText(run)}' : 'off';
    if (key == _notified) return;
    _notified = key;
    store.runNotification(show: active, title: '${run?['project'] ?? 'Your app'} on this phone', text: active ? _stateText(run) : null).catchError((_) {});
  }

  String _stateText(Json run) {
    final r = run['last_reload'] as Json?;
    return switch (run['state']) {
      'starting' => 'Starting…',
      'building' => 'Building on your Mac…',
      'installing' => 'Installing on this phone…',
      'reloading' => 'Reloading…',
      'reconnecting' => 'Reconnecting to this phone…',
      'running' => r == null
          ? 'Running. Saved changes reload by themselves${run['reload_on_save'] == true ? '' : ' (off)'}.'
          : '${r['full'] == true ? 'Hot restart' : 'Hot reload'}: ${r['ok'] == true ? '${r['message']} (${((r['ms'] as num) / 1000).toStringAsFixed(1)} s)' : 'failed: ${r['message']}'}',
      'stopped' => run['message'] as String? ?? 'Stopped',
      'failed' => run['message'] as String? ?? 'Failed',
      _ => '${run['state']}',
    };
  }

  Future<void> _start({String? project, String? taskId, String? folder}) async {
    try {
      final run = await store.startRun(project: project, taskId: taskId, folder: folder);
      _notify(run);
      await _refresh();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  /// Build it and put it on this phone to stay, over the one that's there.
  Future<void> _install({String? project, String? taskId, String? folder, String? id}) async {
    await store.installApp(project: project, taskId: taskId, folder: folder, id: id);
    await _refresh();
  }

  Widget _installCard(ThemeData theme, Json i) {
    final state = i['state'], failed = state == 'failed', ready = state == 'ready';
    final got = store.appFetched?.id == i['id'] ? store.appFetched!.done : null;
    final busy = const ['building', 'installing'].contains(state) || got != null;
    final said = i['message'] as String?;
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(state == 'done' ? Icons.check_circle_outline : Icons.install_mobile, size: 20, color: failed ? theme.colorScheme.error : theme.colorScheme.primary),
            const SizedBox(width: 8),
            Expanded(child: Text('${i['project'] ?? 'App'}${i['task_id'] != null ? " · the task's copy" : ''}', style: theme.textTheme.titleSmall)),
            if (busy) const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
          ]),
          const SizedBox(height: 4),
          Text(
            got != null
                ? 'Getting it: ${(got * 100).round()}%'
                : switch (state) {
                    'queued' => 'Installs after the one before it',
                    'building' => 'Building on your Mac…',
                    'installing' => said ?? 'Installing on this phone…',
                    'done' => 'Installed on this phone. Its data is as it was.',
                    'ready' => "Built, but your Mac couldn't install it: $said.",
                    _ => said ?? "It couldn't be installed",
                  },
            style: theme.textTheme.bodyMedium?.copyWith(color: failed ? theme.colorScheme.error : null),
          ),
          if (state == 'building' && said != null) Text(said, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall),
          if (ready && got == null)
            Wrap(spacing: 4, children: [
              BusyButton.tonal(onPressed: () => store.fetchApp(i['id'] as String), icon: Icons.download, label: const Text('Get it on this phone')),
              BusyButton.text(
                onPressed: () async {
                  await store.tellWhere().catchError((_) {});
                  await _install(id: i['id'] as String);
                },
                label: const Text('Let the Mac try again'),
              ),
            ]),
          if (!busy && !ready) const SizedBox(height: 4),
        ]),
      ),
    );
  }

  Future<void> _ask() async {
    final c = store.draftText('run');
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Send the log to Claude'),
        content: WithFiles(
          store: store,
          box: c,
          child: TextField(controller: c, maxLines: 4, minLines: 2, decoration: InputDecoration(hintText: 'What to do (optional): "fix the overflow on the login screen"', suffixIcon: AttachButton(store: store, box: c))),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Send')),
        ],
      ),
    );
    if (ok == false) c.done();   // Cancel; closed any other way, the words stay for next time
    if (ok != true || !mounted) return c.dispose();
    try {
      final s = store.askAboutRun(c.all.trim());
      c.done();
      if (await tellSent(context, store, s) != null && mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Sent to the task's Claude. Its edits reload here when saved.")));
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      c.dispose();
    }
  }

  Widget _linkCard(ThemeData theme) {
    final l = _linkState;
    final linked = l?['state'] == 'linked' && _linkProblem == null;
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(linked ? Icons.link : Icons.link_off, color: linked ? theme.colorScheme.primary : theme.colorScheme.error, size: 20),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                _linking
                    ? 'Linking your Mac to this phone…'
                    : linked
                        ? 'Your Mac can run apps on this phone'
                        : 'Not linked yet',
                style: theme.textTheme.titleSmall,
              ),
            ),
            if (_linking) const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
          ]),
          const SizedBox(height: 4),
          Text(
            linked
                ? 'Over Tailscale, through wireless debugging (port ${l?['port']}). Works on any Wi-Fi.'
                : _linkProblem ?? (l?['error'] as String?) ?? 'Checking wireless debugging…',
            style: theme.textTheme.bodySmall,
          ),
          if (!_linking && !linked)
            Wrap(spacing: 4, children: [
              if (_adbOff) TextButton(onPressed: () => store.openDeveloperOptions(), child: const Text('Open Developer options')),
              TextButton(onPressed: _link, child: const Text('Check again')),
            ]),
        ]),
      ),
    );
  }

  Widget _runCard(ThemeData theme, Json run) {
    final active = _active.contains(run['state']);
    final ready = run['state'] == 'running' || run['state'] == 'reloading';
    final busy = !['running', 'stopped', 'failed'].contains(run['state']);
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(Icons.phone_android, size: 20, color: theme.colorScheme.primary),
            const SizedBox(width: 8),
            Expanded(
              child: Text('${run['project'] ?? 'App'}${run['task_id'] != null ? " · the task's copy" : ''}', style: theme.textTheme.titleSmall),
            ),
            if (busy) const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
          ]),
          const SizedBox(height: 4),
          Text(_stateText(run),
              style: theme.textTheme.bodyMedium?.copyWith(color: run['state'] == 'failed' ? theme.colorScheme.error : null)),
          const SizedBox(height: 4),
          Wrap(spacing: 4, runSpacing: 4, children: [
            if (active) ...[
              BusyButton.tonal(onPressed: ready ? () async { await store.reloadRun(); await _refresh(); } : null, icon: Icons.bolt, label: const Text('Hot reload')),
              BusyButton.text(onPressed: ready ? () async { await store.reloadRun(full: true); await _refresh(); } : null, icon: Icons.restart_alt, label: const Text('Hot restart')),
              BusyButton.text(onPressed: () async { await store.stopRun(); await _refresh(); }, icon: Icons.stop, label: const Text('Stop')),
            ] else
              BusyButton.tonal(
                onPressed: () => run['task_id'] != null
                    ? _start(taskId: run['task_id'] as String)
                    : (_projects ?? const <Json>[]).any((p) => p['linked'] == true && p['project'] == run['project'])
                        ? _start(project: run['project'] as String?)
                        : _start(folder: run['folder'] as String?),
                icon: Icons.play_arrow,
                label: const Text('Run again'),
              ),
          ]),
          if (active)
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              dense: true,
              title: const Text('Reload when files are saved'),
              subtitle: const Text("Yours or Claude's edits on the Mac, as in the IDE"),
              value: run['reload_on_save'] == true,
              onChanged: (v) async { await store.runReloadOnSave(v); await _refresh(); },
            ),
          Row(children: [
            Text('Log', style: theme.textTheme.labelLarge),
            const Spacer(),
            if (run['task_id'] != null)
              TextButton.icon(onPressed: _ask, icon: const Icon(Icons.auto_fix_high, size: 18), label: const Text('Send to Claude')),
            IconButton(
              tooltip: 'Copy log',
              icon: const Icon(Icons.copy, size: 18),
              onPressed: () {
                Clipboard.setData(ClipboardData(text: _log.map((l) => l['text']).join('\n')));
                ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Log copied')));
              },
            ),
          ]),
          Container(
            height: 300,
            decoration: BoxDecoration(color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.5), borderRadius: rounded(context, 8)),
            padding: const EdgeInsets.all(8),
            child: ScrollDown(
              controller: _scroll,
              grows: (_runId, _next),
              child: ListView.builder(
                controller: _scroll,
                itemCount: _log.length,
                itemBuilder: (_, i) {
                  final l = _log[i];
                  final color = l['kind'] == 'error' ? theme.colorScheme.error : l['kind'] == 'tool' ? theme.colorScheme.onSurfaceVariant : null;
                  return SelectableText(l['text'] as String, style: TextStyle(fontFamily: 'monospace', fontSize: 11.5, color: color));
                },
              ),
            ),
          ),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final run = _run;
    final projects = (_projects ?? const <Json>[]).toList()
      ..sort((a, b) => (b['project'] == widget.project ? 1 : 0).compareTo(a['project'] == widget.project ? 1 : 0));
    final taskRunning = widget.taskId != null && run?['task_id'] == widget.taskId && _active.contains(run?['state']);
    return Scaffold(
      appBar: AppBar(title: const Text('Run on phone')),
      body: RefreshIndicator(
        onRefresh: () async {
          await _link();
          await _refresh(projects: true);
        },
        child: ListView(padding: const EdgeInsets.all(16), children: [
          Text('Your Flutter apps, run from your Mac onto this phone, with hot reload and the live log: as with wireless debugging '
              'at home, on any Wi-Fi.', style: theme.textTheme.bodySmall),
          const SizedBox(height: 12),
          _linkCard(theme),
          if (widget.taskId != null && !taskRunning)
            Card(
              child: ListTile(
                leading: const Icon(Icons.difference_outlined),
                title: const Text("Run this task's change"),
                subtitle: const Text("Its copy of the project, before you merge it. The first build of a copy takes a few minutes."),
                trailing: BusyButton.tonal(onPressed: () => _start(taskId: widget.taskId), icon: Icons.play_arrow, label: const Text('Run')),
              ),
            ),
          if (run != null) _runCard(theme, run),
          for (final i in List<Json>.from((_data?['installs'] as List?) ?? const [])) _installCard(theme, i),
          const SizedBox(height: 12),
          Text('Flutter apps', style: theme.textTheme.titleSmall),
          Text('Run is for trying changes, with hot reload. Install builds the app to keep, over the one on this phone.', style: theme.textTheme.bodySmall),
          if (_projects == null) const Padding(padding: EdgeInsets.all(12), child: LinearProgressIndicator()),
          if (_projects != null && projects.isEmpty)
            Padding(padding: const EdgeInsets.only(top: 8), child: Text('No linked project is a Flutter app with an Android part.', style: theme.textTheme.bodyMedium)),
          for (final p in projects)
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(p['project'] as String),
              subtitle: Text('${p['folder']}${p['package'] != null ? ' · ${p['package']}' : ''}', maxLines: 2, overflow: TextOverflow.ellipsis),
              trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                BusyButton.text(
                  onPressed: () => p['linked'] == true ? _install(project: p['project'] as String) : _install(folder: p['path'] as String),
                  label: const Text('Install'),
                ),
                BusyButton.text(
                  onPressed: () => p['linked'] == true ? _start(project: p['project'] as String) : _start(folder: p['path'] as String),
                  label: const Text('Run'),
                ),
              ]),
            ),
        ]),
      ),
    );
  }
}
