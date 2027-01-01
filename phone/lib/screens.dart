import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';


import 'clock.dart';
import 'busy.dart';
import 'done.dart';
import 'files.dart';
import 'kept.dart';
import 'talking.dart';
import 'phone_notes.dart' show PhoneNotesScreen, WaitingLines, closeSheet, tellSent;
import 'ideas_screen.dart' show projectLabel;
import 'inbox_screen.dart' show CaptureBar;
import 'note_screen.dart' show replyStyle;
import 'notices.dart' show NoticeBell, ShowsTask;

import 'project_screen.dart' show showProject;
import 'build_page.dart';
import 'run_status.dart';
import 'phone_run_screen.dart';
import 'folder_browser.dart';
import 'project_picker.dart' show pickProject;
import 'send_key.dart';
import 'preview_screen.dart';
import 'start_where.dart' show offerCopy;
import 'inbox_screen.dart' show PickedLine, pickedThought;
import 'diff_comments.dart';
import 'store.dart';
import 'up_next.dart';
import 'tune.dart';
import 'needs_card.dart';
import 'next_step.dart' show ClaudeBusyButton, askClaudeToFix, claudeBusy;
import 'choices.dart';
import 'look.dart';

class PairScreen extends StatefulWidget {
  const PairScreen({super.key, required this.store});
  final Store store;

  @override
  State<PairScreen> createState() => _PairScreenState();
}

class _PairScreenState extends State<PairScreen> {
  final _ctl = TextEditingController(text: Store.prefill);
  String? _error;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Pair with your Mac')),
      body: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('Paste the pairing link the DevOS companion printed on the Mac (devos://pair?…). '
              'Tailscale must be connected on this phone.'),
          const SizedBox(height: 12),
          TextField(controller: _ctl, maxLines: 3, decoration: InputDecoration(errorText: _error)),
          const SizedBox(height: 12),
          BusyButton(
            onPressed: () async {
              final p = Pairing.parse(_ctl.text);
              if (p == null) {
                setState(() => _error = "That isn't a DevOS pairing link.");
                return;
              }
              await widget.store.pair(p);
            },
            label: const Text('Pair'),
          ),
          if (widget.store.waiting().isNotEmpty || widget.store.keeper.drafts.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 16),
              child: TextButton(
                onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => PhoneNotesScreen(store: widget.store))),
                child: const Text('Notes on this phone: still here, and sent once you pair'),
              ),
            ),
        ]),
      ),
    );
  }
}

/// "live", "offline" or "connecting": one word in the top bar. Tap for what's going on and what to check.
class ConnectionChip extends StatelessWidget {
  const ConnectionChip({super.key, required this.store, this.home = true});
  final Store store;

  /// Off on Notes (asked 2026-12-24): Back is enough there. And on Home itself.
  final bool home;

  @override
  Widget build(BuildContext context) {
    // The desktop app: the sidebar has the bell, and it says when the companion isn't answering.
    if (onMac) return const SizedBox.shrink();
    final (color, word) = store.live ? (Colors.green, 'live') : (store.lostSince != null ? (Colors.red, 'offline') : (Colors.amber, 'connecting'));
    // The bell sits beside it on every page that shows the connection, and Home on every page but Home.
    // In a page's bar: large text stops growing here, so the page's name keeps its room.
    return MediaQuery.withClampedTextScaling(maxScaleFactor: 1.2, child: Row(mainAxisSize: MainAxisSize.min, children: [
      if (home && !(ModalRoute.of(context)?.isFirst ?? true)) const HomeButton(),   // not canPop(): Home takes Back while a memo records
      NoticeBell(store: store),
      Padding(
        padding: const EdgeInsets.only(right: 4),
        child: ActionChip(
          avatar: Icon(Icons.circle, size: 10, color: color),
          label: Text(word, style: const TextStyle(fontSize: 12)),
          visualDensity: VisualDensity.compact,
          onPressed: () => showConnection(context, store),
        ),
      ),
    ]));
  }
}

/// Straight back to Home, however many pages deep (Back alone can go round in circles: note → task → note).
class HomeButton extends StatelessWidget {
  const HomeButton({super.key});

  @override
  Widget build(BuildContext context) => onMac ? const SizedBox.shrink() : IconButton(
        tooltip: 'Home',
        visualDensity: VisualDensity.compact,
        icon: const Icon(Icons.home_outlined),
        onPressed: () => Navigator.of(context).popUntil((r) => r.isFirst),
      );
}

void showConnection(BuildContext context, Store store) => showDialog(context: context, builder: (_) => _ConnectionDialog(store: store));

class _ConnectionDialog extends StatelessWidget {
  const _ConnectionDialog({required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final since = store.lostSince?.toLocal();
          final p = store.pairing;
          return AlertDialog(
            title: Text(store.live ? 'Connected to your Mac' : since != null ? 'Mac not responding' : 'Connecting…'),
            content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (store.live) const Text('Updates arrive live.'),
              if (since != null) Text('No word from the Mac since ${clock(since)}.'),
              if (!store.live) ...[
                const SizedBox(height: 12),
                const Text('Check that:'),
                const Text('• Tailscale is connected on this phone'),
                const Text('• the Mac is awake (Away mode keeps it awake)'),
                const Text('• the DevOS companion is running on the Mac (it connects to Tailscale by itself)'),
              ],
              if (p != null) ...[
                const SizedBox(height: 12),
                Text('Mac: ${(store.mac?['tailnet'] as Map?)?['dns'] ?? p.host} (${p.host}:${p.port})',
                    style: Theme.of(context).textTheme.bodySmall),
              ],
            ]),
            actions: [
              if (!store.live)
                BusyButton.text(
                  onPressed: () async {
                    if (!await store.reconnect()) throw Exception("Still can't reach your Mac.");
                  },
                  label: const Text('Try again'),
                ),
              TextButton(onPressed: () => Navigator.pop(context), child: const Text('Close')),
            ],
          );
        },
      );
}


const _statusLabels = {
  'running': 'Running',
  'waiting_approval': 'Needs you',
  'done': 'Finished',
  'failed': 'Failed',
  'interrupted': 'Stopped',
  'merged': 'Merged',
  'discarded': 'Discarded',
  'queued': 'Queued for before you leave',
  'paused_offline': 'Paused: Mac offline',
  'paused': 'Paused',
  'needs_you': "Couldn't resume",
  'waiting_you': 'Waiting for you',
};

const _reviewable = {'done', 'failed'};

/// Queued because the Mac is at its limit (ADR 0041): it starts by itself, unlike one queued for before you leave.
bool waitsForRoom(Json t) => t['status'] == 'queued' && t['run_request'] != null;

/// What waits is a message to an existing build: removing it must read as "not sent", not as throwing the build away.
bool followUpWaits(Json t) => waitsForRoom(t) && (jsonDecode(t['run_request'] as String) as Json)['kind'] == 'resume';

// Paused by you (ADR 0047).
/// Still on a step, and pauses when that's over.
bool pausing(Json t) => t['pause'] != null && const {'running', 'waiting_approval'}.contains(t['status']);

/// Paused while it waited for room on the Mac, before it had started at all: there's nothing to say to it yet.
bool pausedUnstarted(Json t) =>
    t['status'] == 'paused' && t['run_request'] != null && const {'new', 'folder'}.contains((jsonDecode(t['run_request'] as String) as Json)['kind']);

/// "continues at 3:00 PM": when a paused build goes on by itself. Null when only a tap does it.
String? pauseContinues(Json t, [DateTime? at]) {
  final p = t['pause'];
  if (t['status'] != 'paused' || p is! String) return null;
  final until = DateTime.tryParse('${(jsonDecode(p) as Json)['until']}')?.toLocal(), now = at ?? DateTime.now();
  if (until == null) return null;
  if (!until.isAfter(now)) return 'continues soon';
  final days = DateTime.utc(until.year, until.month, until.day).difference(DateTime.utc(now.year, now.month, now.day)).inDays;
  final day = days == 0 ? '' : days == 1 ? 'tomorrow ' : 'on ${const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][until.weekday - 1]} ';
  return 'continues ${day}at ${clock(until)}';
}

/// A task's state in words; an automatic run says so (its work still waits for your review).
String statusLabel(Json t) {
  final s = t['status'] as String? ?? '';
  if (t['moved_to'] != null) return 'Moved to ${projectLabel(t['moved_to'] as String)}';
  if (waitsForRoom(t)) return 'Waits for room on the Mac';
  if (pausing(t)) return 'Pausing after this step';
  if (s == 'queued' && t['auto_run'] == 1) return 'Waits for an automatic run';
  if (t['done_at'] != null && t['done_by'] != 'cleanup' && !_finished.contains(s)) return 'Done';
  final label = _statusLabels[s] ?? s;
  return t['auto_started_at'] != null && s != 'merged' && s != 'discarded' ? '$label · ran automatically' : label;
}

/// Tasks tab: the Mac and plan in one line each, anything that needs you, then one row per project.
class TasksScreen extends StatelessWidget {
  const TasksScreen({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final tasks = store.sortedTasks;
    final waiting = store.pending();
    final leave = tasks.where((t) => t['status'] == 'queued' && t['auto_run'] != 1 && !waitsForRoom(t)).length;
    final groups = _byProject(tasks);
    return Scaffold(
      appBar: AppBar(title: const Text('Tasks'), actions: [ConnectionChip(store: store)]),
      body: ListView(padding: const EdgeInsets.only(bottom: 88), children: [
        if (waiting.isNotEmpty)
          Card(
            margin: const EdgeInsets.fromLTRB(12, 8, 12, 4),
            color: Theme.of(context).colorScheme.tertiaryContainer,
            child: ListTile(
              leading: const Icon(Icons.front_hand),
              title: Text('${waiting.length} request${waiting.length == 1 ? '' : 's'} waiting for you'),
              subtitle: Text(waiting.first['title'] as String, maxLines: 1, overflow: TextOverflow.ellipsis),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => _open(context, waiting.first['task_id'] as String),
            ),
          ),
        if (leave > 0)
          Card(
            margin: const EdgeInsets.fromLTRB(12, 8, 12, 4),
            color: Theme.of(context).colorScheme.secondaryContainer,
            child: ListTile(
              leading: const Icon(Icons.luggage),
              title: const Text('Before you leave'),
              subtitle: Text('$leave queued'),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => LeaveScreen(store: store))),
            ),
          ),
        const SizedBox(height: 8),
        if (tasks.isEmpty)
          const Padding(padding: EdgeInsets.all(32), child: Center(child: Text('No tasks yet. Start one with "New task".'))),
        for (final p in groups.entries)
          ListTile(
            leading: _ProjectIcon(tasks: p.value),
            title: Text(p.key),
            subtitle: Text(_counts(p.value)),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => showProject(context, store, p.key),
          ),
      ]),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: store.live ? () => newTask(context, store) : null,
        icon: const Icon(Icons.add),
        label: const Text('New task'),
      ),
    );
  }

  void _open(BuildContext context, String id) =>
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: id)));

  /// Tasks by project, in the order of each project's latest task (the list is already newest first).
  static Map<String, List<Json>> _byProject(List<Json> tasks) {
    final m = <String, List<Json>>{};
    for (final t in tasks) {
      m.putIfAbsent(t['project'] as String? ?? 'Unclassified', () => []).add(t);
    }
    return m;
  }

  static String _counts(List<Json> ts) {
    int n(bool Function(String) f) => ts.where((t) => taskOpen(t) && f(t['status'] as String)).length;
    final active = n((s) => _active.contains(s));
    final queued = n((s) => s == 'queued');
    final review = n((s) => _reviewable.contains(s));
    final stopped = n((s) => s == 'interrupted');
    final parts = [
      if (active > 0) '$active active',
      if (queued > 0) '$queued queued',
      if (review > 0) '$review to review',
      if (stopped > 0) '$stopped stopped',
    ];
    return parts.isEmpty ? 'Nothing open · ${ts.length} finished' : parts.join(' · ');
  }
}

const _active = {'running', 'waiting_approval', 'paused_offline', 'paused', 'needs_you', 'waiting_you'};
const _finished = {'merged', 'discarded'};

class _ProjectIcon extends StatelessWidget {
  const _ProjectIcon({required this.tasks});
  final List<Json> tasks;

  @override
  Widget build(BuildContext context) {
    final needs = tasks.where((t) => const {'waiting_approval', 'needs_you', 'waiting_you'}.contains(t['status'])).length;
    final busy = tasks.any((t) => t['status'] == 'running');
    return Badge(
      isLabelVisible: needs > 0,
      label: ExcludeSemantics(child: Text('$needs')),
      child: Icon(busy ? Icons.play_circle_outline : Icons.folder_outlined, color: busy ? Colors.green.shade400 : null),
    );
  }
}

/// Your folder / Own copy, with a line saying what that means. Sets [lastInFolder].
class WhereChoice extends StatelessWidget {
  const WhereChoice({super.key, required this.onChanged});
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      SegmentedButton<bool>(
        showSelectedIcon: false,
        segments: const [
          ButtonSegment(value: true, label: Text('Your folder'), icon: Icon(Icons.folder_outlined)),
          ButtonSegment(value: false, label: Text('Own copy'), icon: Icon(Icons.call_split)),
        ],
        selected: {lastInFolder},
        onSelectionChanged: (s) {
          lastInFolder = s.first;
          onChanged();
        },
      ),
      const SizedBox(height: 4),
      Text(
          lastInFolder
              ? 'Claude Code in your project folder, as at the Mac: your files, .env and servers. Deploys and pushes ask you first.'
              : 'A build on its own branch, in a copy of the project: you review and merge what it changed.',
          style: Theme.of(context).textTheme.bodySmall),
    ]);
  }
}

Future<void> newTask(BuildContext context, Store store, {String? project}) async {
  store.refreshProjects();
  final id = await showModalBottomSheet<String>(
      context: context, isScrollControlled: true, builder: (_) => NewTaskSheet(store: store, project: project));
  if (id != null && context.mounted) {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: id)));
  }
}

/// One project's tasks: what's open first; finished ones (merged, discarded) folded away.
class ProjectTasksScreen extends StatelessWidget {
  const ProjectTasksScreen({super.key, required this.store, required this.project});
  final Store store;
  final String project;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final all = store.sortedTasks.where((t) => taskWorksIn(t, project)).toList();
          final open = all.where(taskOpen).toList();
          final done = all.where((t) => !taskOpen(t)).toList();
          Widget row(Json t) => ListTile(
                title: Text(plainFiles(t['prompt'] as String), maxLines: 2, overflow: TextOverflow.ellipsis),
                subtitle: Text(statusLabel(t)),
                trailing: taskTrailing(store, t),
                onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: t['id'] as String))),
              );
          return Scaffold(
            appBar: AppBar(title: Text(project), actions: [ConnectionChip(store: store)]),
            body: ListView(padding: const EdgeInsets.only(bottom: 88), children: [
              if (open.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('Nothing open in this project.')),
              for (final t in open) row(t),
              if (done.isNotEmpty)
                ExpansionTile(
                  title: Text('Finished (${done.length})'),
                  subtitle: const Text('Done, merged or discarded'),
                  children: [for (final t in done) row(t)],
                ),
            ]),
            floatingActionButton: FloatingActionButton.extended(
              onPressed: store.live && store.projects.contains(project) ? () => newTask(context, store, project: project) : null,
              icon: const Icon(Icons.add),
              label: const Text('New task'),
            ),
          );
        },
      );
}

/// A task row's end: how it's going, or "Done" once its run is over (with the icon only when something went wrong).
Widget taskTrailing(Store store, Json t) => canFinish(t) && taskOpen(t)
    ? Row(mainAxisSize: MainAxisSize.min, spacing: 8, children: [
        if (!const {'done', 'interrupted'}.contains(t['status'])) taskStatusIcon(t['status'] as String),
        DoneButton(store: store, task: t['id'] as String),
      ])
    : taskStatusIcon(t['status'] as String);

Widget taskStatusIcon(String status) => switch (status) {
      'running' => const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
      'waiting_approval' => const Icon(Icons.front_hand, color: Colors.orange),
      'done' => const Icon(Icons.check_circle, color: Colors.green),
      'failed' => const Icon(Icons.error, color: Colors.red),
      'interrupted' => const Icon(Icons.stop_circle_outlined, color: Colors.orange),
      'merged' => const Icon(Icons.merge, color: Colors.green),
      'paused_offline' => const Icon(Icons.cloud_off, color: Colors.orange),
      'paused' => const Icon(Icons.pause_circle_outline, color: Colors.orange),
      'queued' => const Icon(Icons.schedule),
      'needs_you' => const Icon(Icons.report, color: Colors.orange),
      'waiting_you' => const Icon(Icons.pending_actions, color: Colors.orange),
      'discarded' => const Icon(Icons.delete_outline, color: Colors.grey),
      _ => const Icon(Icons.pause_circle),
    };

class NewTaskSheet extends StatefulWidget {
  const NewTaskSheet({super.key, required this.store, this.project});
  final Store store;
  final String? project;

  @override
  State<NewTaskSheet> createState() => _NewTaskSheetState();
}

/// Where the last session from the phone worked: your folder (as at the Mac) or its own copy.

class _NewTaskSheetState extends State<NewTaskSheet> {
  late final _prompt = widget.store.draftText('new-task');   // kept as you type
  bool get inFolder => lastInFolder;
  late String? _project = widget.project;
  String? _error;
  bool _busy = false;
  Json _pick = const {};   // the model and effort for this task

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store,
      builder: (context, _) {
        final projects = widget.store.projects;
        return Padding(
          // Stay above both the keyboard and Android's navigation bar (the Start button was half under it).
          padding: EdgeInsets.fromLTRB(16, 16, 16,
              16 + (MediaQuery.of(context).viewInsets.bottom > MediaQuery.of(context).viewPadding.bottom
                  ? MediaQuery.of(context).viewInsets.bottom
                  : MediaQuery.of(context).viewPadding.bottom)),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text('New task', style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 12),
            DropdownButtonFormField<String>(
              key: ValueKey(_project),   // shows one picked from a folder
              initialValue: _project,
              decoration: const InputDecoration(labelText: 'Project'),
              items: [for (final p in projects) DropdownMenuItem(value: p, child: Text(p))],
              onChanged: (v) => setState(() => _project = v),
            ),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                icon: const Icon(Icons.folder_open, size: 18),
                label: const Text('Folder on your Mac…'),
                onPressed: () async {
                  final n = await pickFolder(context, widget.store, needsCode: true);
                  if (n != null && mounted) setState(() => _project = n);
                },
              ),
            ),
            WhereChoice(onChanged: () => setState(() {})),
            const SizedBox(height: 12),
            SendKey(
              onSend: _busy || _project == null ? null : _start,
              child: WithFiles(
                store: widget.store,
                box: _prompt,
                child: TextField(
                  controller: _prompt,
                  minLines: 3,
                  maxLines: 8,
                  decoration: InputDecoration(labelText: 'What should the agent do?', errorText: _error, suffixIcon: AttachButton(store: widget.store, box: _prompt)),
                ),
              ),
            ),
            const SizedBox(height: 8),
            Align(alignment: Alignment.centerLeft, child: ClaudeChip(store: widget.store, draft: _pick, onDraft: (p) => setState(() => _pick = p))),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(
                child: BusyButton.outlined(
                  onPressed: _busy || _project == null || inFolder ? null : () => _start(queue: true),
                  label: const Text('Queue'),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: BusyButton(
                  onPressed: _busy || _project == null ? null : _start,
                  label: Text(_busy ? 'Starting…' : 'Start now'),
                ),
              ),
            ]),
            const SizedBox(height: 4),
            Text('Queue (own copy only): runs after your "before you leave" check, with the permissions you approve there.',
                style: Theme.of(context).textTheme.bodySmall),
          ]),
        );
      },
    );
  }

  @override
  void dispose() {
    _prompt.dispose();
    super.dispose();
  }

  Future<void> _start({bool queue = false}) async {
    try {
      if (_prompt.all.trim().isEmpty) throw Exception('Say what to do first.');
      final s = widget.store.startTask(_project!, _prompt.all, queue: queue, inFolder: inFolder && !queue, pick: _pick);
      _prompt.done();
      setState(() => _busy = true);
      final reply = await tellSent(context, widget.store, s);   // the Mac is off: the task starts when it answers
      if (mounted) closeSheet(context, (reply?['task'] as Json?)?['id'] as String?);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }
}

/// A build that can go to another project: stopped, or not started yet.
bool canMoveTask(Json t) => t['moved_to'] == null && t['done_at'] == null && !followUpWaits(t) && const {'queued', 'interrupted', 'failed', 'needs_you'}.contains(t['status']);

/// A build started in the wrong project (2026-12-27): pick the right one and it starts again there, with the same words.
/// Returns its id there, or null when nothing moved.
Future<String?> moveTask(BuildContext context, Store store, Json t) async {
  final m = ScaffoldMessenger.of(context), id = t['id'] as String, from = t['project'] as String;
  store.refreshProjects();   // one just opened to tasks
  final to = await pickProject(context, store, current: from, only: {...store.projects, from}, tasks: true);
  if (to == null || !context.mounted) return null;
  var inFolder = t['folder'] != null;   // where it worked before, unless changed here
  if (t['status'] != 'queued') {
    final worked = (store.log[id] ?? const []).any((e) => e['kind'] == 'tool');
    final where = await _askMove(context, to: to, from: from, inFolder: inFolder, worked: worked, several: t['also'] != null);
    if (where == null) return null;
    inFolder = where;
  }
  try {
    ({String id, bool kept}) r;
    try {
      r = await store.moveTask(id, to, inFolder: inFolder);
    } on FolderBusy {
      if (!context.mounted) rethrow;
      if (!await offerCopy(context)) return null;
      r = await store.moveTask(id, to, inFolder: false);
    }
    m.showSnackBar(SnackBar(content: Text(t['status'] == 'queued'
        ? 'Moved to ${projectLabel(to)}. Still queued.'
        : 'Started in ${projectLabel(to)}.${r.kept ? ' What it had changed in ${projectLabel(from)} is kept there, under Stopped.' : ''}')));
    return r.id;
  } catch (e) {
    m.showSnackBar(SnackBar(content: Text(busyError(e))));
    return null;
  }
}

/// Where it starts in the new project. True: your folder; false: its own copy; null: cancelled.
Future<bool?> _askMove(BuildContext context, {required String to, required String from, required bool inFolder, required bool worked, bool several = false}) {
  final before = lastInFolder;
  lastInFolder = inFolder;   // the choice shown; your usual one comes back after
  return showDialog<bool>(
    context: context,
    builder: (context) => StatefulBuilder(
      builder: (context, set) => AlertDialog(
        title: Text('Move to ${projectLabel(to)}?'),
        content: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('It starts again there from the beginning, with the same request.'
                '${worked && inFolder ? ' Anything it already changed in your ${projectLabel(from)} folder stays as it is.' : ''}'),
            // Across several projects it always works in its own copy of each.
            if (!several) ...[const SizedBox(height: 16), WhereChoice(onChanged: () => set(() {}))],
          ]),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, lastInFolder), child: const Text('Move and start')),
        ],
      ),
    ),
  ).whenComplete(() => lastInFolder = before);
}

class TaskScreen extends StatefulWidget {
  const TaskScreen({super.key, required this.store, required this.taskId});
  final Store store;
  final String taskId;

  @override
  State<TaskScreen> createState() => _TaskScreenState();
}

class _TaskScreenState extends State<TaskScreen> with ShowsTask {
  final _scroll = ScrollController(), _asksScroll = ScrollController();
  final _top = GlobalKey(), _bottom = GlobalKey();
  bool _details = false;   // all of the request, under the bar
  bool _open = false;      // what Claude is waiting for, out of its slim bar
  bool _inAsks = false;    // the cursor is in one of those cards
  bool _titleOpen = false; // while you choose an answer, the bar on top is a thin line until you tap it
  bool _reading = false;   // scrolled up: the bars step aside, and come back at the end
  bool _saying = false;    // the mic is on in the box below: that one stays
  String? _line;           // what the slim bar said last

  @override
  Store get store => widget.store;
  @override
  String get shownTask => taskId;
  String get taskId => widget.taskId;

  @override
  void initState() {
    super.initState();
    store.loadTaskLog(taskId);
  }

  @override
  void dispose() {
    _scroll.dispose();
    _asksScroll.dispose();
    super.dispose();
  }

  Future<void> _move(Json t) async {
    if (!canMoveTask(t)) return _toast(context, 'Stop it first, then you can move it to another project.');
    final nav = Navigator.of(context);
    final id = await moveTask(context, store, t);
    if (id != null && id != taskId && mounted) nav.pushReplacement(MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: id)));
  }

  void _read(bool v) {
    if (v == _reading) return;
    void go() {
      if (mounted && v != _reading) setState(() => _reading = v);
    }

    SchedulerBinding.instance.schedulerPhase == SchedulerPhase.persistentCallbacks ? WidgetsBinding.instance.addPostFrameCallback((_) => go()) : go();
  }

  /// Up through the log to read, or back at its end. Hiding the bars makes the log taller, which brings its end closer:
  /// only once you're further up than that, or they'd come right back.
  bool _scrolled(ScrollNotification n) {
    if (n.depth != 0) return false;   // something inside the log: a wide code block
    final left = n.metrics.maxScrollExtent - n.metrics.pixels;
    if (left < 40) {
      _read(false);
    } else if (n is ScrollUpdateNotification && (n.scrollDelta ?? 0) < 0 && left > 80 + _height(_top) + _height(_bottom)) {
      _read(true);
    }
    return false;
  }

  double _height(GlobalKey k) => k.currentContext?.size?.height ?? 0;

  /// The whole log on a page of its own, from where you were reading; coming back, this page is where you left that one.
  Future<void> _full() async {
    final p = _scroll.hasClients ? _scroll.position : null;
    var at = p?.pixels ?? 0, end = p == null || p.maxScrollExtent - p.pixels < 40;
    await Navigator.of(context).push(MaterialPageRoute<void>(
      fullscreenDialog: true,
      builder: (_) => BuildLogScreen(store: store, taskId: taskId, from: end ? null : at, onAt: (offset, atEnd) => (at, end) = (offset, atEnd)),
    ));
    if (!mounted || !_scroll.hasClients) return;
    final max = _scroll.position.maxScrollExtent;
    _scroll.jumpTo(end || at > max ? max : at);
  }

  /// A bar that slides off its own edge of the screen while you read, and back; [inset] is what the phone keeps there.
  /// What's in it is kept: the words you were typing, a card you had opened.
  Widget _away(GlobalKey key, bool hide, double inset, Alignment to, Widget child) => TweenAnimationBuilder<double>(
        tween: Tween(end: hide ? 0 : 1),
        duration: const Duration(milliseconds: 180),
        curve: Curves.easeOut,
        child: KeyedSubtree(key: key, child: child),
        builder: (_, there, child) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
          if (there < 1) SizedBox(height: inset * (1 - there)),
          Visibility(
            key: const ValueKey('bar'),
            visible: there > 0,
            maintainState: true,
            child: ClipRect(child: Align(alignment: to, heightFactor: there, child: child)),
          ),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final t = store.tasks[taskId];
        // Claude's questions first (the build waits for them), then what it asked you for: open ones, then answered.
        final needs = store.needsFor(taskId), answered = answeredAsk(store, taskId);
        final asks = <Widget>[
          for (final a in store.pending(taskId)) ApprovalCard(key: ValueKey('approval-${a['id']}'), store: store, approval: a),
          for (final open in [true, false])
            for (final n in needs.where((n) => (n['status'] == 'open') == open)) NeedCard(key: ValueKey('need-${n['id']}'), store: store, need: n),
          if (answered != null) AnsweredLine(key: ValueKey('answered-${answered['id']}'), store: store, approval: answered),
          if (buildChoice(store, taskId) case final c when c.options.isNotEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Align(
                alignment: Alignment.centerLeft,
                child: OptionButtons(
                  key: ValueKey('options-$taskId'),
                  options: c.options,
                  picked: pickedIn(c.options, c.pick),
                  workDone: c.pick != null && !const ['running', 'waiting_approval', 'paused_offline', 'paused'].contains(t?['status']),
                  onSend: (s) async => store.taskSay(taskId, s, choice: true),
                ),
              ),
            ),
        ];
        final line = waitingLine(store, taskId);
        if (line == null && asks.isEmpty) _open = false;
        if (line != _line) {   // the last one is answered: folded again, the log has its room back
          if (line == null) _open = false;
          _line = line;
        }
        final onlyAnswered = asks.length == 1 && answered != null;   // one slim line already
        final keyboard = MediaQuery.viewInsetsOf(context).bottom > 0;
        // Typing an answer: the keyboard takes half the screen, so the rest of the page steps aside for the card.
        final answering = asks.isNotEmpty && _open && _inAsks && keyboard;
        final narrow = !onMac && MediaQuery.sizeOf(context).width < kNarrow;
        final reading = _reading && !keyboard && MediaQuery.sizeOf(context).width < kNarrow;
        // The answers are open on a phone: everything around them gives its room to what the build says above (ADR 0046).
        final choosing = narrow && _open && asks.isNotEmpty;
        if (!choosing) _titleOpen = false;
        final slim = choosing && !_titleOpen;
        final canMove = t != null && (canMoveTask(t) || const {'running', 'waiting_approval'}.contains(t['status']));
        return Scaffold(
          body: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            _away(_top, reading, MediaQuery.paddingOf(context).top, Alignment.bottomCenter, Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (slim)
                BuildStrip(store: store, taskId: taskId, onTap: () => setState(() => _titleOpen = true))
              else
                BuildBar(
                  store: store,
                  taskId: taskId,
                  details: _details,
                  onDetails: () => setState(() => _details = !_details),
                  onFull: _full,
                  onMove: canMove ? () => _move(t) : null,
                ),
              if (t != null && _details && !keyboard && !slim) BuildDetails(store: store, task: t),
              if (pickedThought(store, taskId: taskId) case final i? when !answering) PickedLine(store: store, item: i),
            ])),
            // The log, and under it what Claude is waiting on, folded into a bar. Opened, the cards get at most the room
            // there really is and scroll inside it (2026-12-23: a question taller than that ran off the page, under the
            // keyboard while you typed).
            Expanded(
              child: LayoutBuilder(
                builder: (context, room) => Column(children: [
                  Expanded(
                    child: NotificationListener<ScrollNotification>(
                      onNotification: _scrolled,
                      // While the bars are away, the button that brings them back is always there.
                      child: Stack(children: [
                        BuildLog(store: store, taskId: taskId, controller: _scroll, near: reading ? 40 : 500),
                        // The bar with this button is away: it's here, where the full screen has the one to close it.
                        if (reading || slim) Positioned(top: 4, right: 8, child: FullScreenButton(onTap: _full)),
                      ]),
                    ),
                  ),
                  if (asks.isNotEmpty && !onlyAnswered && !answering) AsksBar(line: line, open: _open, onTap: () => setState(() => _open = !_open)),
                  if (asks.isNotEmpty)
                    Visibility(
                      visible: _open || onlyAnswered,
                      maintainState: true,   // folded in the middle of an answer: it's all still there
                      child: ConstrainedBox(
                        constraints: BoxConstraints(maxHeight: answering ? room.maxHeight : (room.maxHeight - 56).clamp(0, double.infinity) * (narrow ? 0.5 : 0.75)),
                        child: Focus(
                          canRequestFocus: false,
                          skipTraversal: true,
                          onFocusChange: (v) => setState(() => _inAsks = v),
                          child: Scrollbar(
                            controller: _asksScroll,
                            thumbVisibility: true,   // there may be more below: another question, the Answer button
                            child: SingleChildScrollView(
                              controller: _asksScroll,
                              // Smaller buttons, so more of them fit in less room.
                              child: Theme(
                                data: choosing ? Theme.of(context).copyWith(visualDensity: VisualDensity.compact, materialTapTargetSize: MaterialTapTargetSize.shrinkWrap) : Theme.of(context),
                                child: Column(children: asks),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                ]),
              ),
            ),
            if (t != null)
              Visibility(
                visible: !answering,
                maintainState: true,
                child: _away(
                  _bottom,
                  reading && !_saying,
                  MediaQuery.paddingOf(context).bottom,
                  Alignment.topCenter,
                  _TaskActions(store: store, task: t, onMove: () => _move(t), page: true, keyboard: keyboard, choosing: choosing, onSaying: (v) => setState(() => _saying = v)),
                ),
              ),
          ]),
        );
      },
    );
  }
}

class TaskEntry extends StatelessWidget {
  const TaskEntry({super.key, required this.e});
  final Json e;

  @override
  Widget build(BuildContext context) {
    final d = e['data'] as Json;
    const mono = TextStyle(fontFamily: 'monospace', fontSize: 12);
    final theme = Theme.of(context);
    // Claude writes Markdown (bold, lists, code): shown formatted, like the chat.
    Widget md(String t) => MarkdownBody(data: t, selectable: true, styleSheet: replyStyle(theme));
    final Widget child = switch (e['kind']) {
      'text' => md(d['text'] as String),
      // Like Claude Code in a terminal: ● the step, ⎿ what came back.
      'tool' => Text('● ${d['title']}', style: mono.copyWith(fontWeight: FontWeight.w600)),
      'tool_result' => Padding(
          padding: const EdgeInsets.only(left: 12),
          child: Text('⎿  ${(d['preview'] as String).trim()}', maxLines: 4, overflow: TextOverflow.ellipsis,
              style: mono.copyWith(color: d['is_error'] == true ? Colors.red : Colors.grey)),
        ),
      'approval' => Text(switch (d['status']) {
          'pending' => '✋ Asked: ${d['title']}',
          'allowed' => '✓ ${d['action'] ?? 'Allowed'}: tapped on the phone',
          'denied' => d['action'] != null ? '✗ Not now: it did not run' : '✗ Denied from the phone',
          _ => '… Request ${d['status']}',
        }, style: const TextStyle(fontStyle: FontStyle.italic)),
      'result' => switch (d['status']) {
          'paused_offline' => Text('Connection lost: ${d['text']}', style: const TextStyle(color: Colors.orange)),
          'interrupted' => const Text('■ Stopped', style: TextStyle(fontWeight: FontWeight.bold)),
          _ => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(d['ok'] == true ? '✔ Finished' : '✘ Failed',
                  style: TextStyle(fontWeight: FontWeight.bold, color: d['ok'] == true ? Colors.green : Colors.red)),
              if (!(e['repeat'] == true)) ...[const SizedBox(height: 4), md('${d['text']}')],
            ]),
        },
      'error' => Text('Error: ${d['message']}', style: const TextStyle(color: Colors.red)),
      'retry' => Text('Retrying… (attempt ${d['attempt']} of ${d['max']})',
          style: const TextStyle(fontSize: 12, color: Colors.grey, fontStyle: FontStyle.italic)),
      'pausing' => const Text('⏸ Pausing after this step…', style: TextStyle(fontWeight: FontWeight.w600)),
      'paused' => Text(
          d['reason'] == 'you'
              ? '⏸ Paused by you'
              : d['reason'] == 'offline'
              ? '⏸ Paused: the Mac lost its internet connection. It resumes by itself.'
              : d['reason'] == 'usage_limit'
              ? '⏸ Stopped by your session limit. It continues by itself when the session resets.'
              : "⏸ Couldn't resume after ${d['failures']} tries. Tap Resume once the Mac is online.",
          style: const TextStyle(color: Colors.orange, fontWeight: FontWeight.w600)),
      // A follow-up can carry a whole conversation: its first lines here, the build has all of it.
      'resumed' => Text(d['auto'] == true ? '↻ Resumed automatically' : '↻ You: ${plainFiles(yourWords('${d['message']}'))}',
          maxLines: 4, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
      'stuck' => Text('⚠ No activity for ${((d['idle_s'] as num) / 60).round()} min', style: const TextStyle(color: Colors.orange)),
      'session' => Text(sessionText(d), style: const TextStyle(fontSize: 12, color: Colors.grey)),
      'stopping' => const Text('■ Stopping…', style: TextStyle(fontWeight: FontWeight.w600)),
      'stopped' => const Text('■ Stopped from the phone', style: TextStyle(fontWeight: FontWeight.bold)),
      'background' => Text((d['tasks'] as List).isEmpty
          ? 'Background commands finished'
          : 'Still running in the background: ${(d['tasks'] as List).map((t) => t['description']).join(' · ')}',
          style: const TextStyle(fontSize: 12, color: Colors.grey, fontStyle: FontStyle.italic)),
      'background_stopped' => Text('Ended background commands so ${(d['why'] ?? 'your new message') == 'your new message' ? 'your new message could run' : '${d['why']}'}', style: const TextStyle(fontSize: 12, color: Colors.grey)),
      'note' => Text('${d['text'] ?? ''}', style: const TextStyle(fontSize: 12, color: Colors.grey)),
      // In a batch (ADR 0023): how it says it went, and what it would have asked you.
      'batch_report' => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(switch (d['finished']) { 'yes' => 'For your report: finished', 'partly' => 'For your report: partly finished', _ => 'For your report: not finished' },
              style: const TextStyle(fontWeight: FontWeight.w600)),
          for (final a in (d['assumptions'] as List? ?? const [])) Text('• Assumed: $a'),
          if ('${d['left'] ?? ''}'.isNotEmpty) Text('Left: ${d['left']}'),
        ]),
      'batch_unasked' => Text('Would have asked you, and decided by itself: ${(d['questions'] as List).join(' ')}',
          style: const TextStyle(fontStyle: FontStyle.italic)),
      'preapproved' => Text('Runs without asking: ${(d['labels'] as List).join(' · ')}',
          style: const TextStyle(fontSize: 12, color: Colors.grey)),
      'snapshot' => const Text('Saved the agent\'s changes to its branch', style: TextStyle(fontStyle: FontStyle.italic)),
      'merged' => Text('⇢ Merged into ${d['base']} (${d['files']} file${d['files'] == 1 ? '' : 's'})',
          style: const TextStyle(fontWeight: FontWeight.bold, color: Colors.green)),
      'discarded' => const Text('Discarded: its copy and branch were removed', style: TextStyle(fontStyle: FontStyle.italic)),
      _ => Text('${e['kind']}', style: mono),
    };
    return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: child);
  }
}

class ApprovalCard extends StatefulWidget {
  const ApprovalCard({super.key, required this.store, required this.approval, this.header});
  final Store store;
  final Json approval;
  /// Above the question, e.g. which task asks (on Home).
  final Widget? header;

  @override
  State<ApprovalCard> createState() => _ApprovalCardState();
}

class _ApprovalCardState extends State<ApprovalCard> {
  bool _busy = false;

  // A new question in the same place starts fresh (2026-12-17: after Allow, the next question reused this card with
  // its buttons still disabled, and looked like it hadn't come).
  @override
  void didUpdateWidget(ApprovalCard old) {
    super.didUpdateWidget(old);
    if (old.approval['id'] != widget.approval['id']) _busy = false;
  }

  @override
  Widget build(BuildContext context) {
    final a = widget.approval;
    if (a['action'] != null) return GoAheadCard(store: widget.store, approval: a, header: widget.header);
    if (a['tool'] == 'AskUserQuestion') return ClaudeAsksCard(store: widget.store, approval: a, header: widget.header);
    return SafeArea(
      top: false,
      child: Card(
        margin: const EdgeInsets.all(12),
        color: Theme.of(context).colorScheme.tertiaryContainer,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (widget.header != null) ...[widget.header!, const SizedBox(height: 6)],
            const Text('The agent wants to:', style: TextStyle(fontWeight: FontWeight.bold)),
            const SizedBox(height: 6),
            Text(a['title'] as String, style: const TextStyle(fontFamily: 'monospace')),
            if (a['reason'] != null) ...[
              const SizedBox(height: 6),
              Text(a['reason'] as String, style: const TextStyle(fontWeight: FontWeight.w600, color: Colors.orange)),
            ],
            const SizedBox(height: 10),
            Row(children: [
              Expanded(child: BusyButton.outlined(onPressed: _busy ? null : () => _send('deny'), label: const Text('Deny'))),
              const SizedBox(width: 12),
              Expanded(child: BusyButton(onPressed: _busy ? null : () => _send('allow'), label: const Text('Allow'))),
            ]),
            // The shortcut to "Don't ask" for the whole project, from the question that made you want it.
            if (_project != null && !_bypassed)
              Align(
                alignment: Alignment.center,
                child: BusyButton.text(
                  onPressed: _busy
                      ? null
                      : () async {
                          if (!await confirmBypass(context, _project!)) return;
                          await widget.store.setBypass(_project!, true);
                          await _send('allow');
                        },
                  label: Text("Allow, and don't ask again in $_project"),
                ),
              ),
          ]),
        ),
      ),
    );
  }

  String? get _project => (widget.approval['project'] ?? widget.store.tasks[widget.approval['task_id']]?['project']) as String?;
  bool get _bypassed => widget.store.projectDetails.any((p) => p['name'] == _project && p['bypass'] == true);

  Future<void> _send(String decision) async {
    setState(() => _busy = true);
    try {
      await widget.store.answer(widget.approval['id'] as String, decision);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      if (mounted) setState(() => _busy = false);
    }
  }
}

/// The question a build last went on with, while its answer can still be changed: nothing written to it since, and it
/// isn't merged or discarded.
Json? answeredAsk(Store store, String taskId) {
  final status = store.tasks[taskId]?['status'];
  if (status == null || status == 'merged' || status == 'discarded') return null;
  for (final e in (store.log[taskId] ?? const <Json>[]).reversed) {
    final d = e['data'] as Json;
    if (e['kind'] == 'resumed' && d['auto'] != true) return null;
    if (e['kind'] == 'approval' && d['tool'] == 'AskUserQuestion' && d['status'] == 'answered') return store.approvals[d['id']] ?? d;
  }
  return null;
}

/// The first thing Claude asks, in its words.
String firstQuestion(Json approval) {
  final raw = approval['input'], input = raw is String ? jsonDecode(raw) as Json : (raw as Json? ?? const {});
  return '${((input['questions'] as List?) ?? const []).cast<Json>().firstOrNull?['question'] ?? approval['title'] ?? ''}';
}

Json _answersOf(Json approval) {
  try {
    return jsonDecode('${approval['message']}') as Json;
  } catch (_) {
    return const {};
  }
}

/// "You answered: Stripe", with Change: the build stops, takes back what it did for that answer and goes on with the new one.
class AnsweredLine extends StatelessWidget {
  const AnsweredLine({super.key, required this.store, required this.approval});
  final Store store;
  final Json approval;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
        child: Row(children: [
          Expanded(child: Text('You answered: ${_answersOf(approval).values.map((a) => plainFiles('$a')).join(' · ')}', maxLines: 2, overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.bodySmall)),
          TextButton(
            onPressed: () => showModalBottomSheet(
              context: context,
              isScrollControlled: true,
              showDragHandle: true,
              builder: (ctx) => Padding(
                padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(ctx).bottom),
                child: SingleChildScrollView(child: ClaudeAsksCard(store: store, approval: approval, change: true, onChanged: () => Navigator.pop(ctx))),
              ),
            ),
            child: const Text('Change'),
          ),
        ]),
      );
}

/// Claude's question (AskUserQuestion), answered from the phone as at the Mac's terminal: pick an option (or several),
/// or write your own answer; Skip lets it choose and say which. Holding an option adds it to the pick even where one was
/// asked for (ADR 0031).
class ClaudeAsksCard extends StatefulWidget {
  const ClaudeAsksCard({super.key, required this.store, required this.approval, this.header, this.partial = false, this.draft, this.onDraft, this.say, this.change = false, this.onChanged});
  final Store store;
  final Json approval;
  final Widget? header;

  /// Answered already, and being answered again.
  final bool change;
  final VoidCallback? onChanged;

  // For a batch, where many are answered in one sitting (batch_screen.dart):
  /// Some may stay open: Claude decides those.
  final bool partial;
  /// What was started before, by question ({picked, text}), and where to keep it as it changes.
  final Json? Function(String question)? draft;
  final void Function(String question, Json? draft)? onDraft;
  /// Say an answer instead of typing it: the question and what is there, to the new words (null: unchanged).
  final Future<String?> Function(String question, String now)? say;

  @override
  State<ClaudeAsksCard> createState() => _ClaudeAsksCardState();
}

class _ClaudeAsksCardState extends State<ClaudeAsksCard> with AutomaticKeepAliveClientMixin {
  // In a long list (a conversation, Home), scrolling up to read must not throw away the answer you started.
  @override
  bool get wantKeepAlive => true;

  final _picked = <String, Set<String>>{};
  final _own = <String, FileText>{};
  bool _busy = false;

  List<Json> get _questions {
    final raw = widget.approval['input'];
    final input = raw is String ? (jsonDecode(raw) as Json) : (raw as Json? ?? const {});
    return ((input['questions'] as List?) ?? const []).cast<Json>();
  }

  /// Your own words: a batch keeps them with its picks; anywhere else the box keeps them itself.
  FileText _ownFor(String q) => _own.putIfAbsent(q, () => (widget.draft == null ? widget.store.draftText('$_place/$q') : FileText(all: '${widget.draft!(q)?['text'] ?? ''}'))
    ..addListener(() {
      setState(() {});
      _keep(q);
    }));

  @override
  void initState() {
    super.initState();
    if (widget.change) _fill();
    if (widget.draft == null) return;
    for (final q in _questions) {
      final text = q['question'] as String, d = widget.draft!(text);
      if (d != null) _picked[text] = {...(d['picked'] as List).cast<String>()};
    }
  }

  String get _place => '${widget.change ? 'change' : 'ask'}:${widget.approval['id']}';

  /// What was answered before, picked again (or written, when it was your own words).
  void _fill() {
    final had = _answersOf(widget.approval);
    for (final q in _questions) {
      final text = q['question'] as String, said = '${had[text] ?? ''}', files = splitFiles(said).files, was = splitFiles(said).words;
      final labels = [for (final o in ((q['options'] as List?) ?? const []).cast<Json>()) '${o['label']}'];
      final several = was.replaceFirst(' (in this order, as one task)', '').split(q['multiSelect'] == true ? ', ' : ', then ');
      if (labels.contains(was)) {
        _picked[text] = {was};
      } else if (several.every(labels.contains)) {
        _picked[text] = {...several};
      } else if (was.isNotEmpty) {
        _ownFor(text).text = was;
      }
      if (files.isNotEmpty) _ownFor(text).all = joinFiles(_own[text]!.text, files);
    }
  }

  void _keep(String q) {
    if (widget.onDraft == null) return;
    final picked = [...?_picked[q]], own = _own[q]?.all ?? '';
    widget.onDraft!(q, picked.isEmpty && own.trim().isEmpty ? null : {'picked': picked, 'text': own});
  }

  String? _answerOf(Json q) {
    final text = q['question'] as String;
    return answerWith(_picks(q, _picked[text] ?? const {}), _own[text]?.all ?? '');
  }

  String _picks(Json q, Set<String> picked) {
    if (picked.isEmpty) return '';
    final p = [for (final o in ((q['options'] as List?) ?? const []).cast<Json>()) if (picked.contains(o['label'])) '${o['label']}'];
    if (q['multiSelect'] == true) return p.join(', ');
    return p.length == 1 ? p.single : '${p.join(', then ')} (in this order, as one task)';
  }

  @override
  void dispose() {
    for (final c in _own.values) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final theme = Theme.of(context);
    final qs = _questions;
    // Answered, and that answer is still on its way to the Mac: shown below, not to be answered twice.
    final answered = widget.store.waiting(_place).any((k) => !k.refused), busy = _busy || answered;
    final ready = qs.isNotEmpty && (widget.partial ? qs.any((q) => _answerOf(q) != null) : qs.every((q) => _answerOf(q) != null));
    return SendKey(onSend: busy || !ready ? null : () => _send(true), child: SafeArea(
      top: false,
      child: Card(
        margin: const EdgeInsets.all(12),
        color: theme.colorScheme.tertiaryContainer,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (widget.header != null) ...[widget.header!, const SizedBox(height: 6)],
            Row(children: [
              Icon(Icons.help_outline, size: 18, color: theme.colorScheme.onTertiaryContainer),
              const SizedBox(width: 6),
              Text('Claude asks', style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.bold)),
            ]),
            for (final q in qs) ...[
              const SizedBox(height: 10),
              if ((q['header'] as String? ?? '').isNotEmpty)
                Text((q['header'] as String).toUpperCase(), style: theme.textTheme.labelSmall),
              Text(q['question'] as String? ?? '', style: theme.textTheme.bodyLarge),
              const SizedBox(height: 4),
              for (final o in ((q['options'] as List?) ?? const []).cast<Json>())
                _option(q, o, q['multiSelect'] == true),
              WithFiles(
                store: widget.store,
                box: _ownFor(q['question'] as String),
                child: TextField(
                  controller: _ownFor(q['question'] as String),
                  minLines: 1,
                  maxLines: 4,
                  textCapitalization: TextCapitalization.sentences,
                  scrollPadding: q == qs.last ? kAnswerScrollPadding : const EdgeInsets.all(20),
                  decoration: InputDecoration(
                    hintText: 'Or say something else…',
                    isDense: true,
                    suffixIcon: Row(mainAxisSize: MainAxisSize.min, children: [
                      AttachButton(store: widget.store, box: _ownFor(q['question'] as String)),
                      if (widget.say != null)
                        IconButton(
                          tooltip: 'Say it',
                          icon: const Icon(Icons.mic_none, size: 20),
                          onPressed: () async {
                            final c = _ownFor(q['question'] as String), t = await widget.say!(q['question'] as String, c.all);
                            if (t != null && mounted) c.all = t;
                          },
                        ),
                    ]),
                  ),
                ),
              ),
            ],
            const SizedBox(height: 10),
            Row(children: [
              if (!widget.change) ...[
                Expanded(child: BusyButton.outlined(onPressed: busy ? null : () => _send(false), label: const Text('Skip'))),
                const SizedBox(width: 12),
              ],
              Expanded(child: BusyButton(onPressed: busy || !ready ? null : () => _send(true), label: Text(widget.change ? 'Change answer' : 'Answer'))),
            ]),
            WaitingLines(store: widget.store, to: _place),
          ]),
        ),
      ),
    ));
  }

  Widget _option(Json q, Json o, bool multi) {
    final text = q['question'] as String, label = o['label'] as String? ?? '';
    final on = _picked[text]?.contains(label) ?? false;
    void tap([bool add = false]) => setState(() {
          final set = _picked.putIfAbsent(text, () => <String>{});
          if (multi || add) {
            on ? set.remove(label) : set.add(label);
          } else {
            set
              ..clear()
              ..add(label);
          }
          _own[text]?.clear();
          _keep(text);
        });
    // A batch keeps one pick per single question, as before.
    final hold = _busy || multi || widget.draft != null ? null : () => tap(true);
    return InkWell(
      onTap: _busy ? null : () => tap(),
      onLongPress: hold,
      onSecondaryTap: hold,
      borderRadius: rounded(context, 8),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(multi || (_picked[text]?.length ?? 0) > 1 ? (on ? Icons.check_box : Icons.check_box_outline_blank) : (on ? Icons.radio_button_checked : Icons.radio_button_off), size: 20),
          const SizedBox(width: 8),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(label, style: const TextStyle(fontWeight: FontWeight.w600)),
              if ((o['description'] as String? ?? '').isNotEmpty) Text(o['description'] as String, style: Theme.of(context).textTheme.bodySmall),
            ]),
          ),
        ]),
      ),
    );
  }

  Future<void> _send(bool answer) async {
    final answers = {for (final q in _questions) q['question'] as String: ?_answerOf(q)};
    final status = widget.store.tasks[widget.approval['task_id']]?['status'];
    if (widget.change && !const ['running', 'waiting_approval', 'paused_offline', 'paused'].contains(status) && !await confirmTakeBack(context, answers.values.join('\n'))) return;
    if (!mounted) return;
    setState(() => _busy = true);
    try {
      if (widget.change) {
        await widget.store.changeAnswers(widget.approval['id'] as String, answers);
      } else if (answer) {   // your words: kept on this phone until the Mac has them
        final s = widget.store.sayAnswers(widget.approval['id'] as String, {for (final q in _questions) q['question'] as String: ?_answerOf(q)});
        final w = await s.went;
        if (w.refused != null) throw Exception(w.refused);
      } else {
        await widget.store.answer(widget.approval['id'] as String, 'deny');
      }
      for (final c in _own.values.whereType<DraftText>()) {
        c.done();
      }
      if (answer) {   // sent: not to be kept as words that never went
        for (final q in _questions) {
          widget.onDraft?.call('${q['question']}', null);
        }
      }
      if (widget.change) widget.onChanged?.call();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      if (mounted) setState(() => _busy = false);
    }
  }
}

/// What a finished task changed, and the Merge / Discard decision (ADR 0005).
/// A build's project, or projects: one made from notes merged across them has a copy of each (`also`, JSON from the Mac).
String taskProjects(Json t) => _projectsIn(t).join(' + ');
bool taskWorksIn(Json t, String project) => _projectsIn(t).contains(project);
List<Object?> _projectsIn(Json t) => [
      t['project'],
      if (t['also'] is String) for (final c in (jsonDecode(t['also'] as String) as List)) (c as Map)['project'],
    ];

class ChangesScreen extends StatefulWidget {
  const ChangesScreen({super.key, required this.store, required this.taskId});
  final Store store;
  final String taskId;

  @override
  State<ChangesScreen> createState() => _ChangesScreenState();
}

class _ChangesScreenState extends State<ChangesScreen> {
  Json? _c;
  String? _error;
  bool _busy = false;
  bool _working = false;   // Claude is on this build: nothing to merge or discard until it ends
  /// After your line comments: only what changed since them, when there is something; you can switch to everything.
  String _view = 'auto';

  @override
  void initState() {
    super.initState();
    _working = claudeBusy(widget.store, widget.taskId) != null;
    widget.store.addListener(_follow);
    _load();
  }

  @override
  void dispose() {
    widget.store.removeListener(_follow);
    super.dispose();
  }

  /// It started or finished: what's shown is looked at again once it's done.
  void _follow() {
    final now = claudeBusy(widget.store, widget.taskId) != null;
    if (now == _working || !mounted) return;
    setState(() => _working = now);
    if (!now) _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final c = await widget.store.changes(widget.taskId, view: _view);
      if (mounted) setState(() => _c = c);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = _c;
    return Scaffold(
      appBar: AppBar(title: const Text('Changes'), actions: [const HomeButton(), BusyIconButton(tooltip: 'Refresh', onPressed: _load, icon: const Icon(Icons.refresh))]),
      body: _error != null
          ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center)))
          : c == null
              ? const Center(child: CircularProgressIndicator())
              : Column(children: [
                  _Summary(c: c),
                  if (c['comments_sent'] != null)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
                      child: Align(
                        alignment: Alignment.centerLeft,
                        child: SinceChoice(changes: c, onView: (v) {
                          _view = v;
                          _load();
                        }),
                      ),
                    ),
                  Expanded(
                    child: ListView(children: [
                      if (c['since_comments'] == true && (c['files'] as List).isEmpty)
                        const Padding(padding: EdgeInsets.all(16), child: Text('Nothing changed since your comments.')),
                      for (final f in (c['files'] as List).cast<Json>())
                        _FileDiff(
                          key: ValueKey('${c['since_comments']}/${f['path']}'),
                          f: f,
                          store: widget.store,
                          taskId: takesComments(widget.store.tasks[widget.taskId]) ? widget.taskId : null,
                        ),
                    ]),
                  ),
                  SendCommentsBar(store: widget.store, taskId: widget.taskId, onSent: () {
                    if (mounted) Navigator.of(context).pop();
                  }),
                  SafeArea(
                    top: false,
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Row(children: [
                        Expanded(
                          child: BusyButton.outlined(onPressed: _busy || _working ? null : () => _confirm('discard', c), label: const Text('Discard')),
                        ),
                        const SizedBox(width: 12),
                        // Conflicts: Claude merges the newer work into the build's own branch, then it can be merged here.
                        Expanded(
                          child: _working ? ClaudeBusyButton(claudeBusy(widget.store, widget.taskId) ?? 'Claude is working on it…') : c['merge'] == 'conflict' ? BusyButton(onPressed: _busy ? null : () => _fix(c), label: const Text('Have Claude fix it', textAlign: TextAlign.center), busyLabel: const Text('Sending to Claude…', textAlign: TextAlign.center)) : BusyButton(
                            onPressed: _busy || !const {'fast-forward', 'clean'}.contains(c['merge']) || _under(c).isNotEmpty ? null : () => _confirm('merge', c),
                            label: Text(_busy ? 'Working…' : 'Merge'),
                          ),
                        ),
                      ]),
                    ),
                  ),
                ]),
    );
  }

  Future<void> _fix(Json c) async {
    final nav = Navigator.of(context);
    setState(() => _busy = true);   // Discard too
    await askClaudeToFix(context, widget.store, widget.taskId, c['base']);
    if (mounted) nav.pop();
  }

  /// Said when the build spans several projects: all of them are merged or discarded together.
  String _in(Json c) => c['projects'] is List ? ', in ${(c['projects'] as List).join(' and ')}' : '';
  String _copies(Json c) => c['projects'] is List ? 'copies' : 'copy';

  Future<void> _confirm(String action, Json c) async {
    final merge = action == 'merge';
    final unsent = widget.store.diffComments.of(widget.taskId).length;
    final lost = unsent == 0 ? '' : '\n\nYour $unsent unsent comment${unsent == 1 ? '' : 's'} will be dropped.';
    final all = merge && c['since_comments'] == true ? ' All of the build\'s changes go, not only the ones shown.' : '';
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(merge ? 'Merge into ${c['base']}?' : 'Discard these changes?'),
        content: Text((merge
                ? 'The changes go into ${c['base']} on your Mac${_in(c)}. Then the task\'s ${_copies(c)} and its branch ${c['branch']} are removed.$all'
                : 'The task\'s ${_copies(c)} and its branch ${c['branch']} are deleted${_in(c)}. This can\'t be undone.') +
            lost),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(merge ? 'Merge' : 'Discard')),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _busy = true);
    try {
      await widget.store.finish(widget.taskId, action);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(merge ? 'Merged into ${c['base']}' : 'Discarded')));
      Navigator.of(context).pop();
    } catch (e) {
      if (!mounted) return;
      setState(() => _busy = false);
      showDialog<void>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(merge ? "Couldn't merge" : "Couldn't discard"),
          content: Text(e.toString().replaceFirst('Exception: ', '')),
          actions: [TextButton(onPressed: () => Navigator.pop(context), child: const Text('OK'))],
        ),
      );
    }
  }
}

/// Builds this one stands on that aren't merged yet (ADR 0025).
List<Json> _under(Json c) => ((c['builds_on'] as List?) ?? const []).cast<Json>();

class _Summary extends StatelessWidget {
  const _Summary({required this.c});
  final Json c;

  @override
  Widget build(BuildContext context) {
    final files = (c['files'] as List).cast<Json>();
    final adds = files.fold<int>(0, (s, f) => s + ((f['additions'] as int?) ?? 0));
    final dels = files.fold<int>(0, (s, f) => s + ((f['deletions'] as int?) ?? 0));
    final base = c['base'];
    final (IconData icon, Color color, String text) = switch (c['merge']) {
      'fast-forward' || 'clean' when _under(c).isNotEmpty => (Icons.layers_outlined, Colors.orange,
          'Built on top of ${_under(c).map((u) => '"${u['title']}"').join(' and ')}. Merge that first, then this one. Below is only what this one changed.'),
      'fast-forward' || 'clean' => (Icons.check_circle, Colors.green, 'Merges cleanly into $base'),
      'conflict' => (Icons.warning, Colors.orange,
          'Conflicts with $base in ${(c['conflicts'] as List).join(', ')}. Claude can fix it in the build\'s own copy; then you merge.'),
      _ => (Icons.info, Colors.grey, 'No changes. Nothing to merge.'),
    };
    return Card(
      margin: const EdgeInsets.all(12),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(icon, color: color, size: 20),
            const SizedBox(width: 8),
            Expanded(child: Text(text, style: const TextStyle(fontWeight: FontWeight.w600))),
          ]),
          const SizedBox(height: 6),
          Text('${c['since_comments'] == true ? 'Since your comments: ' : ''}${files.length} file${files.length == 1 ? '' : 's'} · +$adds −$dels · branch ${c['branch']}'
              '${c['projects'] is List ? ' · ${(c['projects'] as List).join(' and ')}, merged together' : ''}',
              style: Theme.of(context).textTheme.bodySmall),
        ]),
      ),
    );
  }
}

class _FileDiff extends StatelessWidget {
  const _FileDiff({super.key, required this.f, required this.store, required this.taskId});
  final Json f;
  final Store store;
  /// Null: this build takes no line comments.
  final String? taskId;

  static const _kinds = {'A': 'added', 'D': 'deleted', 'M': 'changed', 'R': 'renamed', 'C': 'copied', 'T': 'type changed'};

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final lines = parseDiff(f['patch'] as String);
    final adds = f['additions'], dels = f['deletions'];
    final path = f['path'] as String;
    Widget paint(DiffLine d) {
      final l = d.raw;
      return Container(
        width: double.infinity,
        color: l.startsWith('+')
            ? (dark ? const Color(0xFF12361F) : const Color(0xFFE6FFEC))
            : l.startsWith('-')
                ? (dark ? const Color(0xFF441A1E) : const Color(0xFFFFEBE9))
                : l.startsWith('@@')
                    ? (dark ? const Color(0xFF1C2B41) : const Color(0xFFDDF4FF))
                    : null,
        // A little taller where a line can be tapped for a comment: a thumb has to hit it.
        padding: EdgeInsets.symmetric(horizontal: 8, vertical: taskId != null && d.commentable ? 4 : 1),
        child: Text(l.isEmpty ? ' ' : l, style: const TextStyle(fontFamily: 'monospace', fontSize: 12.5, height: 1.3)),
      );
    }

    return ExpansionTile(
      initiallyExpanded: lines.length <= 60 || (taskId != null && store.diffComments.of(taskId!).any((c) => c.path == path)),
      title: Text(f['path'] as String, style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
      subtitle: Text('${_kinds[f['status']] ?? f['status']} · ${adds == null ? 'binary' : '+$adds −$dels'}'),
      childrenPadding: const EdgeInsets.only(bottom: 8),
      children: [
        if (lines.isEmpty) const Padding(padding: EdgeInsets.all(12), child: Text('No text diff (binary or empty file).')),
        ListenableBuilder(
          listenable: store.diffComments,
          builder: (context, _) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children:
              commentableLines(context, store: store, taskId: taskId, path: path, lines: lines, paint: paint)),
        ),
        if ((f['truncated_lines'] as int) > 0)
          Padding(padding: const EdgeInsets.all(8), child: Text('… ${f['truncated_lines']} more lines not shown')),
      ],
    );
  }
}

String _hhmm(String? iso) {
  if (iso == null) return '';
  final t = DateTime.parse(iso).toLocal();
  return clock(t);
}

void _toast(BuildContext context, Object e) =>
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));

/// The Mac's state: power, keep-awake, internet, last sleep, and the Away mode switch (ADR 0007).
/// The Mac in one line: power, and a warning sign when something needs a look. Tap for details and Away mode.
class MacLine extends StatelessWidget {
  const MacLine({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final m = store.mac;
    final small = Theme.of(context).textTheme.bodySmall;
    if (m == null || !store.live) {   // keep the line (so nothing below jumps), and say why there is nothing to show
      return Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 2),
        child: Row(children: [
          const Icon(Icons.laptop_mac, size: 16),
          const SizedBox(width: 6),
          Text('Mac', style: small),
          const SizedBox(width: 10),
          Text(store.lostSince != null ? 'not responding' : 'connecting…', style: small?.copyWith(color: Theme.of(context).hintColor)),
        ]),
      );
    }
    final ac = m['power'] == 'ac';
    final issues = _macIssues(m).length;
    return InkWell(
      onTap: () => showModalBottomSheet(context: context, showDragHandle: true, builder: (_) => MacSheet(store: store)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 2),
        child: Row(children: [
          Icon(ac ? Icons.power : Icons.battery_std, size: 16),
          const SizedBox(width: 6),
          Text('Mac', style: small),
          const SizedBox(width: 10),
          Text(ac ? 'on power' : 'battery${m['battery'] != null ? ' ${m['battery']}%' : ''}', style: small?.copyWith(fontWeight: FontWeight.w600)),
          if (m['away'] == true) ...[const SizedBox(width: 10), Text('Away mode', style: small?.copyWith(color: Colors.teal.shade300, fontWeight: FontWeight.w600))],
          if (issues > 0) ...[
            const SizedBox(width: 10),
            Icon(Icons.warning_amber, size: 16, color: Colors.orange.shade400),
            Text(' $issues', style: small?.copyWith(color: Colors.orange.shade400)),
          ],
          const Spacer(),
          Icon(Icons.chevron_right, size: 18, color: Theme.of(context).hintColor),
        ]),
      ),
    );
  }
}

List<String> _macIssues(Json m) => [
      if (m['online'] == false) 'The Mac has no internet: agents pause until it is back.',
      if ((m['capacity'] as Json?)?['memory'] case 'tight' || 'danger') 'The Mac is low on memory: new tasks wait, and test runs are slowed down.',
      if ((m['missing_tools'] as List?)?.isNotEmpty ?? false) 'Missing on the Mac: ${(m['missing_tools'] as List).join(', ')}. Agents can\'t run.',
    ];

/// How many tasks work at once on this Mac, and how many wait. Tapping changes the number.
class CapacityTile extends StatelessWidget {
  const CapacityTile({super.key, required this.capacity, required this.onPick});
  final Json capacity;

  /// null: as many as suit the Mac.
  final Future<void> Function(int? max) onPick;

  @override
  Widget build(BuildContext context) {
    final c = capacity;
    final waiting = c['waiting'] as int;
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: const Icon(Icons.speed),
      title: Text('${c['active']} of ${c['max']} tasks working${waiting > 0 ? ' · $waiting waiting' : ''}'),
      subtitle: Text(c['chosen'] == null
          ? 'Limit picked for this Mac (${c['memory_gb']} GB, ${c['cores']} cores). More wait their turn.'
          : 'Your limit. This Mac suits ${c['auto_max']}. More wait their turn.'),
      trailing: const Icon(Icons.chevron_right),
      onTap: () async {
        final v = await showDialog<int>(
          context: context,
          builder: (ctx) => SimpleDialog(title: const Text('Tasks at once'), children: [
            for (var n = 0; n <= (c['choices'] as int); n++)
              SimpleDialogOption(
                onPressed: () => Navigator.pop(ctx, n),
                child: Row(children: [
                  Expanded(child: Text(n == 0 ? 'Automatic (${c['auto_max']})' : n > (c['auto_max'] as int) ? '$n · may slow the Mac down' : '$n')),
                  if (n == (c['chosen'] ?? 0)) const Icon(Icons.check, size: 18),
                ]),
              ),
          ]),
        );
        if (v == null) return;
        try {
          await onPick(v == 0 ? null : v);
        } catch (e) {
          if (context.mounted) _toast(context, e);
        }
      },
    );
  }
}

/// The Mac's details and the Away mode switch.
class MacSheet extends StatelessWidget {
  const MacSheet({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final m = store.mac ?? const {};
          final ac = m['power'] == 'ac';
          final away = m['away'] == true;
          final sleep = m['last_sleep'] as Json?;
          final small = Theme.of(context).textTheme.bodySmall;
          final stopAt = m['away_stop_at'] ?? 20;
          return SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('Your Mac', style: Theme.of(context).textTheme.titleLarge),
                const SizedBox(height: 8),
                for (final i in _macIssues(m)) ListTile(contentPadding: EdgeInsets.zero, leading: Icon(Icons.warning_amber, color: Colors.orange.shade400), title: Text(i)),
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: Icon(ac ? Icons.power : Icons.battery_std),
                  title: Text(ac ? 'On power' : 'On battery${m['battery'] != null ? ' ${m['battery']}%' : ''}'),
                  subtitle: Text(ac
                      ? 'In Away mode it keeps working with the lid closed.'
                      : 'Away mode works on battery while the lid stays open, until $stopAt%. Closing the lid puts the Mac to sleep.'),
                ),
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.wifi),
                  title: Text(m['online'] == false ? 'No internet' : 'Internet OK'),
                  subtitle: Text(m['keeping_awake'] == true ? 'Keeping the Mac awake while agents work' : 'Agents idle'),
                ),
                if (m['capacity'] case final Json c) CapacityTile(capacity: c, onPick: store.setMaxTasks),
                if (sleep != null)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: const Icon(Icons.bedtime_outlined),
                    title: Text('Last asleep ${_hhmm(sleep['from'] as String)}–${_hhmm(sleep['to'] as String)}'),
                  ),
                const Divider(),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Away mode'),
                  subtitle: Text(away
                      ? ac
                          ? 'On since ${_hhmm(m['away_since'] as String?)}: the Mac stays awake, even with the lid closed. Don\'t put it in a bag.'
                          : 'On since ${_hhmm(m['away_since'] as String?)}, on battery: keep the lid open. It ends by itself at $stopAt% and tells you at ${(stopAt as num) + 10}%.'
                      : 'Keeps the Mac awake while you\'re out, so tasks from the phone start right away. Works on battery too, with the lid open.',
                      style: small),
                  value: away,
                  onChanged: (v) async {
                    try {
                      await store.setAway(v);
                    } catch (e) {
                      if (context.mounted) _toast(context, e);
                    }
                  },
                ),
                CleanupCard(load: store.cleanup),
                const Divider(),
                Row(children: [
                  Expanded(
                    child: BusyButton.outlined(
                      icon: Icons.bedtime_outlined,
                      label: const Text('Sleep'),
                      onPressed: () => _power(context, 'sleep'),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: BusyButton.outlined(
                      icon: Icons.power_settings_new,
                      label: const Text('Shut down'),
                      onPressed: () => _power(context, 'shutdown'),
                    ),
                  ),
                ]),
                const SizedBox(height: 4),
                Text('After either, your phone can\'t reach the Mac until you wake it or turn it on.', style: small),
              ]),
            ),
          );
        },
      );
}

extension on MacSheet {
  /// Sleep or shut down the Mac, after saying what that stops.
  Future<void> _power(BuildContext context, String what) async {
    final working = store.tasks.values.where((t) => const {'running', 'waiting_approval'}.contains(t['status'])).length;
    final sleep = what == 'sleep';
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(sleep ? 'Put the Mac to sleep?' : 'Shut down the Mac?'),
        content: Text([
          if (working > 0) '$working task${working == 1 ? ' is' : 's are'} working: ${sleep ? 'they pause until the Mac wakes' : 'they stop, and you can resume them later'}.',
          sleep
              ? 'Your phone can\'t reach the Mac until someone wakes it (open the lid or press a key).'
              : 'Your phone can\'t reach the Mac until someone turns it on. Apps with unsaved work may stop the shutdown.',
        ].join('\n\n')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(sleep ? 'Sleep' : 'Shut down')),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    try {
      await store.powerAction(what);
      if (context.mounted) {
        Navigator.pop(context);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(sleep ? 'The Mac goes to sleep in a few seconds' : 'The Mac shuts down in a few seconds')));
      }
    } catch (e) {
      if (context.mounted) _toast(context, e);
    }
  }
}

/// Stop, stuck, paused and follow-up controls for one task, plus Review changes.
class _TaskActions extends StatefulWidget {
  const _TaskActions({required this.store, required this.task, this.onMove, this.page = false, this.keyboard = false, this.choosing = false, this.onSaying});
  final Store store;
  final Json task;
  final Future<void> Function()? onMove;   // the build's own page goes on to the moved build
  final bool page, keyboard;   // on the build's own page; the keyboard is up, so there's little room
  final bool choosing;   // the answers are open above: only Stop stays of the row of buttons
  final void Function(bool on)? onSaying;   // the mic is on here, or not any more

  @override
  State<_TaskActions> createState() => _TaskActionsState();
}

class _TaskActionsState extends State<_TaskActions> {
  late final _msg = widget.store.draftText('task:${widget.task['id']}');   // kept as you type
  bool _busy = false;
  // Say the follow-up instead of typing it: the words land in the box to check, then Send.
  late final _talk = keepsTalking ? widget.store.talk : Talking(widget.store);
  String get _key => 'task:${widget.task['id']}';
  bool get _recording => _talk.recordingFor(_key);
  bool get _hearing => _talk.hearing(_key);
  // The box for the next thought records through the same [_talk]: the build may finish meanwhile, and it stays.
  bool get _sayingNext => _talk.recordingFor('capture:$_key');

  /// The box for the next thought and the one for a follow-up keep the same words: what you were typing when the build
  /// finished (or started again) is in the other one.
  void _sameWords() {
    final kept = widget.store.keeper.draft(_msg.key) ?? '';
    if (_msg.all != kept) _msg.all = kept;
  }

  @override
  void didUpdateWidget(_TaskActions old) {
    super.didUpdateWidget(old);
    if (old.task['status'] != widget.task['status']) _sameWords();
  }

  @override
  void initState() {
    super.initState();
    _talk
      ..attach(_key, _msg)
      ..addListener(_talked);
  }

  bool _said = false;
  void _talked() {
    if (!mounted) return;
    setState(() {});
    final on = _recording || _hearing || _sayingNext;
    if (on != _said) widget.onSaying?.call(_said = on);
  }

  @override
  void dispose() {
    _talk
      ..removeListener(_talked)
      ..detach(_key, _msg);
    if (!keepsTalking) _talk.stop();   // the Mac: what you said still ends up in the box
    _msg.dispose();
    super.dispose();
  }

  Future<void> _mic() async {
    if (_recording) return _talk.stop();
    final m = ScaffoldMessenger.of(context), talk = _talk, key = _key;
    final of = 'the follow-up box of the ${widget.task['project']} build';
    try {
      await talk.record(key, label: 'A follow-up on the ${widget.task['project']} build', done: (path, cut) async {
        final r = await talk.intoBox(key, path, cut: cut);
        final say = r.error ?? (r.elsewhere ? 'What you said is in $of.' : null);
        if (say != null && m.mounted) m.showSnackBar(SnackBar(content: Text(say)));
      });
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(busyError(e))));
    }
  }

  /// What's in the box, to the build; nothing written: go on with a stopped one.
  Future<void> _followUp(String status, bool finished) => _do(() async {
        final text = _msg.all.trim(), id = widget.task['id'] as String;
        if (text.isEmpty && finished) throw Exception(status == 'merged' ? "Say what's still wrong or what to do next." : 'Type a follow-up first.');
        Sent? s;
        text.isEmpty ? await widget.store.resume(id) : s = widget.store.taskSay(id, text);
        _msg.done(s);
        FocusManager.instance.primaryFocus?.unfocus(); // close the keyboard so the log has room
      });

  Future<void> _do(Future<void> Function() f) async {
    setState(() => _busy = true);
    try {
      await f();
    } catch (e) {
      if (mounted) _toast(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<bool> _confirmStop() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Stop this task?'),
        content: const Text('The agent stops where it is. Its changes so far are kept, and you can resume it later.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Stop')),
        ],
      ),
    );
    return ok == true;
  }

  Future<void> _automatic(Json t) async {
    final id = t['id'] as String, status = t['status'];
    final when = await showDialog<String>(
      context: context,
      builder: (ctx) => SimpleDialog(title: Text(status == 'queued' ? 'Run it automatically' : 'Continue it automatically'), children: [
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
        if (t['auto_run'] == 1)
          SimpleDialogOption(
            onPressed: () => Navigator.pop(ctx, 'off'),
            child: const ListTile(leading: Icon(Icons.block), title: Text("Don't run it automatically")),
          ),
      ]),
    );
    if (when == null) return;
    await _do(() => widget.store.setTaskAutoRun(id, when != 'off', when: when == 'off' ? 'leftover' : when));
  }

  @override
  Widget build(BuildContext context) => MicShown(talk: _talk, owner: _key, child: _actions(context));

  Widget _actions(BuildContext context) {
    final t = widget.task;
    final id = t['id'] as String;
    final status = t['status'] as String;
    final stuckFor = widget.store.stuck[id];
    final working = status == 'running' || status == 'waiting_approval';
    // A merged build too (2026-12-23): "it's still not fixed" continues the same conversation in a fresh copy of the merged code.
    final canFollowUp = const {'done', 'failed', 'interrupted', 'needs_you', 'waiting_you', 'merged', 'paused'}.contains(status) && !pausedUnstarted(t);
    final finished = status == 'done' || status == 'merged';
    // While it works: say or type the next thing, for when it finishes (ADR 0033).
    // A follow-up being said keeps its own box, also when the build starts again meanwhile.
    final next = widget.page && !_recording && !_hearing && (working || status == 'paused_offline' || _sayingNext);
    final banner = Theme.of(context).colorScheme.tertiaryContainer;
    final canAutomatic = t['folder'] == null && !waitsForRoom(t) && (status == 'queued' || (const {'interrupted', 'failed', 'needs_you'}.contains(status) && t['session_id'] != null));
    final chip = (canFollowUp || status == 'queued') && !next ? ClaudeChip(store: widget.store, scope: 'build:$id', auto: autoPickOfBuild(t)) : null;
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (stuckFor != null)
            Card(
              color: banner,
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Text('No activity for ${(stuckFor / 60).round()} min while the Mac was awake and online. The agent may be stuck.'),
                  const SizedBox(height: 8),
                  Row(children: [
                    Expanded(child: StopControl(store: widget.store, taskId: id, confirm: _confirmStop)),
                    const SizedBox(width: 12),
                    Expanded(
                      child: BusyButton(
                        onPressed: _busy ? null : () => _do(() => widget.store.keepWaiting(id)),
                        label: const Text('Keep waiting'),
                      ),
                    ),
                  ]),
                ]),
              ),
            )
          else if (working && !widget.page)
            StopControl(store: widget.store, taskId: id, confirm: _confirmStop),
          if (status == 'paused_offline')
            Card(
              color: banner,
              child: ListTile(
                leading: const Icon(Icons.cloud_off),
                title: const Text('Paused: the Mac is offline'),
                subtitle: const Text('It resumes by itself when the internet is back.'),
                trailing: BusyButton.text(
                  onPressed: _busy ? null : () => _do(() => widget.store.resume(id)),
                  label: const Text('Resume now'),
                ),
              ),
            ),
          if (pausing(t))
            Card(
              color: banner,
              child: ListTile(
                leading: const Icon(Icons.pause_circle_outline),
                title: const Text('Pausing after this step'),
                subtitle: const Text('Claude finishes what it is doing, then stops.'),
                trailing: BusyButton.text(
                  onPressed: _busy ? null : () => _do(() => widget.store.resume(id)),
                  label: const Text('Keep going'),
                ),
              ),
            ),
          if (status == 'paused')
            Card(
              color: banner,
              child: ListTile(
                leading: const Icon(Icons.pause_circle_outline),
                title: const Text('Paused'),
                subtitle: Text(switch (pauseContinues(t)) {
                  null => 'It waits until you continue it.',
                  final goes => 'It $goes by itself, or continue it now.',
                }),
                trailing: BusyButton.text(
                  onPressed: _busy ? null : () => _do(() => widget.store.resume(id)),
                  label: const Text('Continue'),
                ),
              ),
            ),
          if (waitsForRoom(t))
            Card(
              color: banner,
              child: ListTile(
                leading: const Icon(Icons.hourglass_empty),
                title: const Text('Waiting for room on the Mac'),
                subtitle: Text('Now: ${t['wait_reason'] ?? 'the Mac is busy'}. It starts by itself.'),
              ),
            ),
          if (canAutomatic && !widget.page)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(t['auto_run'] == 1 ? Icons.schedule : Icons.schedule_outlined, color: t['auto_run'] == 1 ? Theme.of(context).colorScheme.primary : null),
              title: Text(status == 'queued' ? 'Run automatically' : 'Continue automatically'),
              subtitle: Text(
                t['auto_run'] != 1
                    ? 'Off. Never pushes or deploys when it runs by itself.'
                    : t['auto_when'] == 'reset'
                    ? 'When your session resets'
                    : 'Before your usage resets',
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: _busy ? null : () => _automatic(t),
            ),
          if (status == 'queued')
            Row(children: [
              Expanded(
                child: BusyButton.outlined(
                  onPressed: _busy ? null : () => _do(() => widget.store.finish(id, 'discard')),
                  label: Text(followUpWaits(t) ? "Don't send" : 'Remove'),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: BusyButton(
                  onPressed: _busy ? null : () => _do(() => widget.store.startQueued(id)),
                  label: const Text('Start now'),
                ),
              ),
            ]),
          UpNext(store: widget.store, task: t, brief: widget.keyboard),
          // On the build's own page one row, over the box: the log has the room (ADR 0046).
          if (widget.page && (!widget.choosing || (working && stuckFor == null))) _buttons(context, t, status, chip: chip, canAutomatic: canAutomatic, stop: working && stuckFor == null),
          if (next)
            CaptureBar(
              key: const ValueKey('next'),
              store: widget.store,
              to: 'task:$id',
              hint: 'Next, when this finishes…',
              padding: const EdgeInsets.only(top: 8),
              onText: (s) => widget.store.sayNext(id, s),
              onVoice: (path) => widget.store.recordNext(id, path),
              talk: _talk,
            )
          else
            WaitingLines(store: widget.store, to: 'task:$id'),
          if (chip != null && !widget.page) Align(alignment: Alignment.centerLeft, child: Padding(padding: const EdgeInsets.only(top: 6), child: chip)),
          if ((canFollowUp || _recording || _hearing) && !next)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Row(children: [
                Expanded(
                  child: SendKey(onSend: _busy || _recording || _hearing ? null : () => _followUp(status, finished), child: WithFiles(store: widget.store, box: _msg, child: TextField(
                    controller: _msg,
                    minLines: 1,
                    maxLines: 4,
                    decoration: InputDecoration(
                      isDense: true,
                      hintText: _recording ? 'Listening… tap stop when done' : _hearing ? 'Turning it into text…'
                          : status == 'merged' ? 'Not fixed, or more to do? Say what…'
                          : status == 'done' ? 'Ask for a follow-up…' : status == 'paused' ? 'Add something, then continue' : 'Resume (sends "continue")',
                      helperText: status == 'merged' ? 'Continues this conversation in a fresh copy of your merged code' : null,
                      suffixIcon: AttachButton(store: widget.store, box: _msg, enabled: !_busy),
                    ),
                  ))),
                ),
                const SizedBox(width: 4),
                IconButton(
                  tooltip: _recording ? 'Stop' : 'Say it',
                  onPressed: _busy || _hearing ? null : _mic,
                  style: _recording ? IconButton.styleFrom(backgroundColor: Theme.of(context).colorScheme.errorContainer) : null,
                  icon: _hearing
                      ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                      : Icon(_recording ? Icons.stop : Icons.mic_none),
                ),
                BusyIconButton(
                  filled: true,
                  onPressed: _busy || _recording || _hearing
                      ? null
                      : () => _followUp(status, finished),
                  tooltip: finished ? 'Send follow-up' : 'Resume',
                  icon: Icon(finished ? Icons.send : Icons.play_arrow),
                ),
              ]),
            ),
          if (!widget.page) _buttons(context, t, status, chip: null, canAutomatic: false),
        ]),
      ),
    );
  }

  /// What you can do with the build. On its own page only what you need next is a button; the rest is under More.
  Widget _buttons(BuildContext context, Json t, String status, {required Widget? chip, required bool canAutomatic, bool stop = false}) {
    final id = t['id'] as String, page = widget.page;
    void open(Widget page) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => page));
    final copy = t['worktree'] != null ? id : null, code = t['worktree'] != null || t['folder'] != null;
    Future<void> move() => _do(() async => widget.onMove != null ? await widget.onMove!() : await moveTask(context, widget.store, t));
    final auto = '${status == 'queued' ? 'Run' : 'Continue'} automatically';
    final more = <(IconData, String, VoidCallback)>[
      if (t['done_at'] != null) (Icons.undo, 'Put it back', () => _do(() => widget.store.undoWork('tasks/$id'))),
      if (status == 'paused') (Icons.stop, 'Stop', () => _do(() => widget.store.stop(id))),
      if (canMoveTask(t)) (Icons.drive_file_move_outlined, 'Change project', move),
      // A Flutter app: run the task's copy (or the folder it works in) on this phone, with hot reload (ADR 0017).
      if (!onMac && code && widget.store.flutterProjects.contains(t['project']))
        (Icons.phone_android, 'Run on phone', () => open(RunOnPhoneScreen(store: widget.store, project: t['project'] as String?, taskId: copy))),
      // See the change running: the task's copy (or the folder it works in), inside DevOS.
      if (code) (Icons.web, 'Preview', () => open(PreviewScreen(store: widget.store, project: t['project'] as String?, taskId: copy))),
      if (canAutomatic && t['auto_run'] != 1) (Icons.schedule, auto, () => _automatic(t)),
    ];
    final buttons = [
      if (stop) StopControl(store: widget.store, taskId: id, confirm: _confirmStop, compact: true),
      ?chip,
      // Tested, or not needed any more: out of the lists, with its note, and its copy cleaned up.
      if (canFinish(t))
        BusyButton(
          icon: Icons.check,
          label: const Text('Done'),
          onPressed: _busy
              ? null
              : () async {
                  final nav = Navigator.of(context);
                  if (await markDone(context, widget.store, task: id) && mounted && nav.canPop()) nav.pop();
                },
        ),
      // A moved build whose copy was kept: look at what it had changed, or discard it.
      if ((_reviewable.contains(status) || (t['moved_to'] != null && status == 'interrupted')) && t['branch'] != null)
        FilledButton.tonalIcon(
          icon: const Icon(Icons.difference),
          label: const Text('Review changes'),
          onPressed: () => open(ChangesScreen(store: widget.store, taskId: id)),
        ),
      if (page && canAutomatic && t['auto_run'] == 1)
        TextButton.icon(
          icon: const Icon(Icons.schedule),
          label: Text(t['auto_when'] == 'reset' ? 'By itself when your session resets' : 'By itself before your usage resets'),
          onPressed: _busy ? null : () => _automatic(t),
        ),
      if (!page)
        for (final (icon, label, go) in more)
          if (!widget.keyboard || !const {'Run on phone', 'Preview'}.contains(label)) OutlinedButton.icon(icon: Icon(icon), label: Text(label), onPressed: _busy ? null : go),
      if (page && more.isNotEmpty)
        PopupMenuButton<VoidCallback>(
          tooltip: 'More for this build',
          enabled: !_busy,
          icon: const Icon(Icons.more_horiz),
          onSelected: (go) => go(),
          itemBuilder: (_) => [
            for (final (icon, label, go) in more) PopupMenuItem(value: go, child: Row(children: [Icon(icon, size: 20), const SizedBox(width: 12), Flexible(child: Text(label))])),
          ],
        ),
    ];
    if (buttons.isEmpty) return const SizedBox.shrink();
    final row = Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: buttons);
    if (!page) return Padding(padding: const EdgeInsets.only(top: 8), child: row);
    return Padding(
      padding: const EdgeInsets.only(top: 4),
      child: Theme(data: Theme.of(context).copyWith(visualDensity: VisualDensity.compact, materialTapTargetSize: MaterialTapTargetSize.shrinkWrap), child: row),
    );
  }
}

/// While a task runs, a live line under the log, so a long command doesn't look stuck.
Widget workingLine(List<Json> entries) => WorkingLine(entries: entries);

/// "Before you leave" (ADR 0006 decision 8, ADR 0008): the Mac's state and, for each queued task, what it may do
/// without asking. One approval starts them all.
class LeaveScreen extends StatefulWidget {
  const LeaveScreen({super.key, required this.store});
  final Store store;

  @override
  State<LeaveScreen> createState() => _LeaveScreenState();
}

class _LeaveScreenState extends State<LeaveScreen> {
  Json? _c;
  String? _error;
  bool _busy = false, _away = false;
  final Map<String, Set<String>> _ticked = {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final c = await widget.store.leaveCheck();
      if (!mounted) return;
      setState(() {
        _c = c;
        for (final t in (c['tasks'] as List).cast<Json>()) {
          _ticked.putIfAbsent((t['task'] as Json)['id'] as String,
              () => {for (final a in (t['allow'] as List).cast<Json>()) a['rule'] as String});
        }
      });
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = _c;
    final tasks = c == null ? <Json>[] : (c['tasks'] as List).cast<Json>();
    final onPower = c != null && (c['checks'] as List).cast<Json>().any((k) => k['id'] == 'power' && k['level'] == 'ok');
    return Scaffold(
      appBar: AppBar(title: const Text('Before you leave'), actions: [const HomeButton(), BusyIconButton(tooltip: 'Refresh', onPressed: _load, icon: const Icon(Icons.refresh))]),
      body: _error != null
          ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center)))
          : c == null
              ? const Center(child: CircularProgressIndicator())
              : Column(children: [
                  Expanded(
                    child: ListView(padding: const EdgeInsets.all(12), children: [
                      Text('Your Mac', style: Theme.of(context).textTheme.titleMedium),
                      for (final k in (c['checks'] as List).cast<Json>()) _CheckRow(k: k),
                      const Divider(height: 24),
                      if (tasks.isEmpty) const Text('Nothing is queued. Add tasks with New task → Queue.'),
                      for (final t in tasks) _taskCard(context, t),
                      const SizedBox(height: 8),
                      Text('Anything else asks on your phone. Risky commands (push, amend, reset --hard, rm -rf, sudo…) always ask.',
                          style: Theme.of(context).textTheme.bodySmall),
                      const Divider(height: 24),
                      SwitchListTile(
                        contentPadding: EdgeInsets.zero,
                        value: _away && onPower,
                        onChanged: onPower ? (v) => setState(() => _away = v) : null,
                        title: const Text('Away mode'),
                        subtitle: Text(onPower
                            ? 'Keeps the Mac awake while you\'re out, even with the lid closed. Don\'t put it in a bag.'
                            : 'Plug in the charger to use Away mode.'),
                      ),
                    ]),
                  ),
                  SafeArea(
                    top: false,
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: BusyButton(
                        onPressed: _busy || tasks.isEmpty ? null : _go,
                        label: Text(_busy ? 'Starting…' : 'Start ${tasks.length} task${tasks.length == 1 ? '' : 's'}'),
                      ),
                    ),
                  ),
                ]),
    );
  }

  Widget _taskCard(BuildContext context, Json t) {
    final task = t['task'] as Json;
    final id = task['id'] as String;
    final allow = (t['allow'] as List).cast<Json>();
    final denied = (t['denied_before'] as List).cast<Json>();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(plainFiles(task['prompt'] as String), style: const TextStyle(fontWeight: FontWeight.w600)),
          Text(task['project'] as String, style: Theme.of(context).textTheme.bodySmall),
          const SizedBox(height: 8),
          Text(allow.isEmpty ? 'Nothing you approved before applies: every request will ask.' : 'Runs without asking (you approved these before):'),
          for (final a in allow)
            CheckboxListTile(
              dense: true,
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
              value: _ticked[id]!.contains(a['rule']),
              onChanged: (v) => setState(() => v == true ? _ticked[id]!.add(a['rule'] as String) : _ticked[id]!.remove(a['rule'])),
              title: Text(a['label'] as String, style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
            ),
          if (denied.isNotEmpty) ...[
            const SizedBox(height: 4),
            const Text('You said no before, so these will ask:'),
            for (final d in denied)
              Padding(
                padding: const EdgeInsets.only(left: 8, top: 2),
                child: Text('✗ ${d['label']} (${_day(d['denied_at'] as String)})', style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
              ),
          ],
        ]),
      ),
    );
  }

  String _day(String iso) {
    final t = DateTime.parse(iso).toLocal();
    return '${t.day}/${t.month} ${_hhmm(iso)}';
  }

  Future<void> _go() async {
    setState(() => _busy = true);
    try {
      await widget.store.approveLeave({for (final e in _ticked.entries) e.key: e.value.toList()}, _away);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Started. Anything new will ask on your phone.')));
      Navigator.of(context).pop();
    } catch (e) {
      if (mounted) {
        setState(() => _busy = false);
        _toast(context, e);
      }
    }
  }
}

class _CheckRow extends StatelessWidget {
  const _CheckRow({required this.k});
  final Json k;

  @override
  Widget build(BuildContext context) {
    final (IconData icon, Color color) = switch (k['level']) {
      'ok' => (Icons.check_circle, Colors.green),
      'warn' => (Icons.warning_amber, Colors.orange),
      _ => (Icons.error, Colors.red),
    };
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(k['id'] == 'restart' ? Icons.info_outline : icon, size: 20, color: k['id'] == 'restart' ? null : color),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(k['title'] as String),
            if (k['detail'] != null) Text(k['detail'] as String, style: Theme.of(context).textTheme.bodySmall),
          ]),
        ),
      ]),
    );
  }
}

/// A task's progress as it happens, to show inside another page (a note's chat after "Build it"): the steps like
/// Claude Code shows them, questions to Allow or Deny, and Review / Merge once it's done. "Open" goes to the task.
class TaskProgress extends StatelessWidget {
  const TaskProgress({super.key, required this.store, required this.taskId});
  final Store store;
  final String taskId;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final t = store.tasks[taskId];
    if (t == null) return const SizedBox.shrink();
    WidgetsBinding.instance.addPostFrameCallback((_) => store.loadTaskLog(taskId));   // once per app run
    final entries = withoutRepeat((store.log[taskId] ?? const <Json>[]).where((e) => e['kind'] != 'preapproved').toList());
    final running = t['status'] == 'running';
    return Card(
      margin: spaced(context, const EdgeInsets.only(top: 12)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            taskStatusIcon(t['status'] as String),
            const SizedBox(width: 8),
            Expanded(child: Text('Building · ${statusLabel(t)}', style: theme.textTheme.titleSmall)),
            TextButton(
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: taskId))),
              child: const Text('Open'),
            ),
          ]),
          const Divider(height: 12),
          if (entries.isEmpty && running) const Text('Starting…', style: TextStyle(color: Colors.grey)),
          for (final e in entries) TaskEntry(e: e),
          if (running) store.background[taskId]?.isNotEmpty == true ? BackgroundNote(store: store, taskId: taskId) : workingLine(entries),
          for (final n in store.needsFor(taskId).where((n) => n['status'] == 'open')) NeedCard(key: ValueKey('need-${n['id']}'), store: store, need: n),
          for (final x in store.tuningsFor(taskId: taskId).where((x) => x['status'] == 'open')) TuneCard(key: ValueKey('tune-${x['id']}'), store: store, tuning: x),
          for (final a in store.pending(taskId)) ApprovalCard(key: ValueKey('approval-${a['id']}'), store: store, approval: a),
          if (!running) _TaskActions(store: store, task: t),
        ]),
      ),
    );
  }
}

/// The final summary is also Claude's last message: mark the result as a repeat so it's shown once.
List<Json> withoutRepeat(List<Json> entries) {
  final out = <Json>[];
  String? lastText;
  for (final e in entries) {
    if (e['kind'] == 'options' || e['kind'] == 'tuning') continue;   // shown as buttons, and as cards, where they can be tapped
    final text = (e['data'] as Json?)?['text'];
    if (e['kind'] == 'result' && text != null && text == lastText) {
      out.add({...e, 'repeat': true});
    } else {
      out.add(e);
    }
    if (e['kind'] == 'text') lastText = text as String?;
  }
  return out;
}

/// The build's log with the cards of what it made ready to tune, each where it was offered.
List<Json> withTunings(List<Json> entries, List<Json> tunings) {
  if (tunings.isEmpty) return entries;
  final out = [...entries];
  for (final t in tunings) {
    final i = out.indexWhere((e) => '${e['at']}'.compareTo('${t['created_at']}') > 0);
    out.insert(i < 0 ? out.length : i, {'kind': 'tuning', 'at': t['created_at'], 'data': t});
  }
  return out;
}

/// Confirm "Don't ask" for a project: what still asks, what's still refused.
Future<bool> confirmBypass(BuildContext context, String project) async =>
    await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text("Don't ask in $project?"),
        content: const Text('Its tasks run commands and edit files without asking you, each in its own copy of the project '
            'on its own branch: nothing reaches your code until you Merge.\n\n'
            'Like auto mode on the Mac: Claude uses .env files and keys when the work needs them.\n\n'
            'Still asks you: each push, deploy or publish, risky commands (deleting folders, git reset --hard, rewriting '
            'history), and writing outside the task\'s copy.\n\nWhen DevOS runs by itself, pushing and deploying are refused.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text("Don't ask")),
        ],
      ),
    ) ==
    true;

/// The project's "Don't ask" switch (on its page, and on its tasks).
class DontAskSwitch extends StatefulWidget {
  const DontAskSwitch({super.key, required this.store, required this.project, this.dense = true});
  final Store store;
  final String project;
  final bool dense;
  @override
  State<DontAskSwitch> createState() => _DontAskSwitchState();
}

class _DontAskSwitchState extends State<DontAskSwitch> {
  bool _busy = false;

  Future<void> _set(bool on) async {
    final m = ScaffoldMessenger.of(context);
    if (on && !await confirmBypass(context, widget.project)) return;
    setState(() => _busy = true);
    try {
      await widget.store.setBypass(widget.project, on);
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(busyError(e))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final on = widget.store.projectDetails.any((p) => p['name'] == widget.project && p['bypass'] == true);
    return SwitchListTile(
      dense: widget.dense,
      contentPadding: widget.dense ? EdgeInsets.zero : null,
      title: Text(widget.dense ? "Don't ask in ${widget.project}" : "Don't ask"),
      subtitle: Text(on
          ? 'Tasks just work. Each push or deploy, and risky commands, still ask.'
          : 'Tasks ask you before each command, and before edits outside their copy'),
      secondary: _busy ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : null,
      value: on,
      onChanged: _busy ? null : _set,
    );
  }
}

/// "Builds get your .env" (asked 2026-12-18): builds connect to the database like your own runs. Confirmed when turned
/// on, saying plainly that it's your real data.
class EnvSwitch extends StatefulWidget {
  const EnvSwitch({super.key, required this.store, required this.project, this.dense = true});
  final Store store;
  final String project;
  final bool dense;
  @override
  State<EnvSwitch> createState() => _EnvSwitchState();
}

class _EnvSwitchState extends State<EnvSwitch> {
  bool _busy = false;

  Future<void> _set(bool on) async {
    final m = ScaffoldMessenger.of(context);
    if (on) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text('Give builds your .env in ${widget.project}?'),
          content: const Text("A copy of the project's .env goes into each build, so its scripts and tests connect exactly like "
              "your own runs: to your real data.\n\n"
              "Claude can open the file, shows a value only when you ask for it, and never commits it. Builds are told to only read and do dry runs, "
              "and to ask you before writing to the database, messaging real people or charging money. That's an instruction, "
              "not a lock: a script it runs can write. With \"Don't ask\" on, it won't stop to ask first."),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Give builds the .env')),
          ],
        ),
      );
      if (ok != true) return;
    }
    setState(() => _busy = true);
    try {
      await widget.store.setEnvFiles(widget.project, on);
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(busyError(e))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final on = widget.store.projectDetails.any((p) => p['name'] == widget.project && p['env'] == true);
    return SwitchListTile(
      dense: widget.dense,
      contentPadding: widget.dense ? EdgeInsets.zero : null,
      title: const Text('Builds get your .env'),
      subtitle: Text(on
          ? "Builds connect to your real data like your own runs. Writes need your go-ahead (an instruction, not a lock)."
          : "Builds have no .env: they can't connect to your database"),
      secondary: _busy ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : null,
      value: on,
      onChanged: _busy ? null : _set,
    );
  }
}
