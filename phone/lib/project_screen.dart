// One page per project (asked 2026-12-14): its tasks, grouped by what they need, and its notes, grouped by where they
// stand. Finished and dropped things are folded away.
import 'package:flutter/material.dart';

import 'ideas_screen.dart' show NoteTile, noteRank, projectLabel, statusLabels, general, swipeNote;
import 'screens.dart' as s show TaskScreen, statusLabel, taskStatusIcon, newTask, ConnectionChip;
import 'activities_screen.dart';
import 'store.dart';

void showProject(BuildContext context, Store store, String project) =>
    Navigator.push(context, MaterialPageRoute(builder: (_) => ProjectScreen(store: store, project: project)));

class ProjectScreen extends StatelessWidget {
  const ProjectScreen({super.key, required this.store, required this.project});
  final Store store;
  final String project;

  static const _taskGroups = [
    ('Needs you', {'waiting_approval', 'needs_you'}),
    ('Running', {'running', 'paused_offline'}),
    ('To review', {'done', 'failed', 'interrupted'}),
    ('Queued', {'queued'}),
  ];

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final tasks = store.sortedTasks.where((t) => t['project'] == project).toList();
          final notes = store.ideas.values.where((i) => i['project'] == project).toList()
            ..sort((a, b) => noteRank(a).compareTo(noteRank(b)));
          final finished = tasks.where((t) => const {'merged', 'discarded'}.contains(t['status'])).toList();
          final hasCode = store.projects.contains(project);
          final detail = store.projectDetails.where((p) => p['name'] == project).firstOrNull;
          final desc = detail?['description'] as String?;
          final folder = detail?['folder'] as String?;
          final works = detail?['works'] == true;

          Widget heading(String text, int n) => Padding(
                padding: const EdgeInsets.fromLTRB(4, 20, 4, 6),
                child: Text('$text · $n', style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
              );
          Widget task(Json t) => Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  title: Text(t['prompt'] as String, maxLines: 2, overflow: TextOverflow.ellipsis),
                  subtitle: Text(s.statusLabel(t)),
                  trailing: s.taskStatusIcon(t['status'] as String),
                  onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => s.TaskScreen(store: store, taskId: t['id'] as String))),
                ),
              );
          Widget note(Json i) => Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: swipeNote(context, store, i, radius: 20, Card(
                  margin: EdgeInsets.zero,
                  child: Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: NoteTile(store: store, idea: i, swipe: false)),
                )),
              );
          Widget folded(String title, List<Widget> children) => children.isEmpty
              ? const SizedBox.shrink()
              : Theme(
                  data: theme.copyWith(dividerColor: Colors.transparent),
                  child: ExpansionTile(tilePadding: const EdgeInsets.symmetric(horizontal: 4), title: Text('$title · ${children.length}'), children: children),
                );

          final openNoteGroups = project == general
              ? [('Open', notes.where((i) => const {'idea', 'building', 'built'}.contains(i['status'])).toList())]
              : [for (final st in const ['idea', 'building', 'built']) (statusLabels[st]!, notes.where((i) => i['status'] == st).toList())];

          return Scaffold(
            appBar: AppBar(title: Text(projectLabel(project)), actions: [s.ConnectionChip(store: store)]),
            floatingActionButton: hasCode && store.live
                ? FloatingActionButton.extended(
                    onPressed: () => s.newTask(context, store, project: project),
                    icon: const Icon(Icons.add),
                    label: const Text('New task'),
                  )
                : null,
            body: ListView(padding: const EdgeInsets.fromLTRB(12, 4, 12, 96), children: [
              if (desc != null && desc.isNotEmpty) Padding(padding: const EdgeInsets.fromLTRB(4, 8, 4, 0), child: Text(desc, style: theme.textTheme.bodyMedium)),
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 6, 4, 0),
                child: Text(works ? 'Your real project: each task works on its own branch. You merge on the phone; nothing is pushed.'
                    : hasCode ? 'Code here: DevOS can run tasks in it.' : 'Notes only: DevOS never runs tasks in it.', style: theme.textTheme.bodySmall),
              ),
              if ((!hasCode || works) && project != general) _FolderRow(store: store, project: project, folder: folder, works: works),
              // Work from other systems (CutCRM, …) that lands in this project.
              if (store.activitiesOf(project).isNotEmpty || store.sources.any((s) => s['project'] == project))
                Builder(builder: (context) {
                  final acts = store.activitiesOf(project);
                  final open = acts.where((a) => a['status'] != 'done').length;
                  final waiting = acts.where((a) => a['status'] == 'new' || a['status'] == 'assessing').length;
                  final urgent = acts.where((a) => a['status'] != 'done' && a['priority'] == 1).length;
                  return Card(
                    margin: const EdgeInsets.only(top: 12),
                    child: ListTile(
                      leading: const Icon(Icons.inbox_outlined),
                      title: Text('Activities · $open open'),
                      subtitle: Text([
                        store.sources.where((s) => s['project'] == project).map((s) => s['name']).join(', '),
                        if (urgent > 0) '$urgent urgent',
                        if (waiting > 0) '$waiting to assess',
                      ].where((x) => x.isNotEmpty).join(' · ')),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ActivitiesScreen(store: store, project: project))),
                    ),
                  );
                }),
              Padding(padding: const EdgeInsets.fromLTRB(4, 20, 4, 0), child: Text('Tasks', style: theme.textTheme.titleLarge)),
              if (tasks.length == finished.length)
                Padding(padding: const EdgeInsets.all(8), child: Text('Nothing open.', style: theme.textTheme.bodyMedium)),
              for (final (name, set) in _taskGroups)
                if (tasks.any((t) => set.contains(t['status']))) ...[
                  heading(name, tasks.where((t) => set.contains(t['status'])).length),
                  for (final t in tasks.where((t) => set.contains(t['status']))) task(t),
                ],
              folded('Finished', [for (final t in finished) task(t)]),
              Padding(padding: const EdgeInsets.fromLTRB(4, 24, 4, 0), child: Text('Notes', style: theme.textTheme.titleLarge)),
              if (notes.every((i) => const {'deployed', 'dropped'}.contains(i['status'])))
                Padding(padding: const EdgeInsets.all(8), child: Text('No open notes.', style: theme.textTheme.bodyMedium)),
              for (final (name, list) in openNoteGroups)
                if (list.isNotEmpty) ...[heading(name, list.length), for (final i in list) note(i)],
              folded(project == general ? 'Done' : 'Deployed', [for (final i in notes.where((i) => i['status'] == 'deployed')) note(i)]),
              folded('Dropped', [for (final i in notes.where((i) => i['status'] == 'dropped')) note(i)]),
            ]),
          );
        },
      );
}

/// The project's folder on the Mac, so "Look in the code" can read it (read-only, never secret files).
class _FolderRow extends StatelessWidget {
  const _FolderRow({required this.store, required this.project, required this.folder, required this.works});
  final Store store;
  final String project;
  final String? folder;
  final bool works;

  Future<void> _setWorks(BuildContext context, bool on) async {
    if (on) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(
          title: const Text('Let tasks work in this project?'),
          content: Text('Tasks for $project will change code in $folder.\n\n'
              'Each task works in its own copy on its own branch; your checkout changes only when you tap Merge. '
              'DevOS never pushes, deploys or reads .env files, and risky commands ask you first.'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Let tasks work here')),
          ],
        ),
      );
      if (ok != true) return;
    }
    try {
      await store.linkFolder(project, folder, work: on);
    } catch (e) {
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    }
  }

  @override
  Widget build(BuildContext context) => Card(
        margin: const EdgeInsets.only(top: 12),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(
          leading: const Icon(Icons.folder_open),
          title: Text(folder ?? 'Link its folder on the Mac'),
          subtitle: Text(folder == null
              ? 'Lets Claude read the code to answer ("is it built? deployed?"). Read-only, never .env or key files.'
              : works ? 'Tasks work here, each on its own branch. Claude may also read it.' : 'Claude may read it when you turn on "Look in the code". Read-only.'),
          trailing: Text(folder == null ? 'Link' : 'Change', style: TextStyle(color: Theme.of(context).colorScheme.primary)),
          onTap: () => showModalBottomSheet(
            context: context,
            isScrollControlled: true,
            showDragHandle: true,
            builder: (_) => _FolderPicker(store: store, project: project, linked: folder != null),
          ),
          ),
          if (folder != null)
            SwitchListTile(
              title: const Text('Tasks can work here'),
              subtitle: const Text('Own branch per task, merge on the phone, never pushed'),
              value: works,
              onChanged: (v) => _setWorks(context, v),
            ),
          if (folder != null && works) _BypassSwitch(store: store, project: project),
        ]),
      );
}

/// "Don't ask" (asked 2026-12-17): this project's tasks stop asking permission for ordinary commands and edits, like
/// Claude Code's bypass. Turning it on is confirmed, with what still asks and what's still refused.
class _BypassSwitch extends StatefulWidget {
  const _BypassSwitch({required this.store, required this.project});
  final Store store;
  final String project;
  @override
  State<_BypassSwitch> createState() => _BypassSwitchState();
}

class _BypassSwitchState extends State<_BypassSwitch> {
  bool _busy = false;

  Future<void> _set(bool on) async {
    final m = ScaffoldMessenger.of(context);
    if (on) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text("Don't ask for this project?"),
          content: const Text('Its tasks run commands and edit files without asking you, each in its own copy of the project '
              'on its own branch: nothing reaches your code until you Merge.\n\n'
              'Still asks you: risky commands (deleting folders, git reset --hard, rewriting history), anything touching '
              '.env or keys, and writing outside the task\'s copy.\n\nStill refused: pushing, deploying, publishing.'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text("Don't ask")),
          ],
        ),
      );
      if (ok != true) return;
    }
    setState(() => _busy = true);
    try {
      await widget.store.setBypass(widget.project, on);
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text('$e'.replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final on = widget.store.projectDetails.any((p) => p['name'] == widget.project && p['bypass'] == true);
    return SwitchListTile(
      title: const Text("Don't ask"),
      subtitle: Text(on
          ? 'Tasks just work. Risky commands and secrets still ask; push and deploy are refused.'
          : 'Tasks ask you before each command and edit outside their copy'),
      secondary: _busy ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : null,
      value: on,
      onChanged: _busy ? null : _set,
    );
  }
}

class _FolderPicker extends StatefulWidget {
  const _FolderPicker({required this.store, required this.project, required this.linked});
  final Store store;
  final String project;
  final bool linked;
  @override
  State<_FolderPicker> createState() => _FolderPickerState();
}

class _FolderPickerState extends State<_FolderPicker> {
  List<Json>? _all;
  String _q = '';
  String? _error;

  @override
  void initState() {
    super.initState();
    widget.store.macFolders().then((f) {
      if (!mounted) return;
      // The likeliest match first: a folder named like the project.
      final n = widget.project.toLowerCase();
      f.sort((a, b) => ((b['name'] as String).toLowerCase().contains(n) ? 1 : 0) - ((a['name'] as String).toLowerCase().contains(n) ? 1 : 0));
      setState(() => _all = f);
    }).catchError((Object e) {
      if (mounted) setState(() => _error = '$e');
    });
  }

  Future<void> _pick(String? path) async {
    try {
      await widget.store.linkFolder(widget.project, path);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final shown = (_all ?? const <Json>[]).where((f) => '${f['path']}'.toLowerCase().contains(_q.toLowerCase())).toList();
    return SizedBox(
      height: MediaQuery.of(context).size.height * 0.75,
      child: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('Folder for ${widget.project}', style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 4),
            Text('Project folders (git repositories) found on your Mac.', style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 8),
            TextField(
              decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Search', isDense: true),
              onChanged: (v) => setState(() => _q = v),
            ),
            if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
          ]),
        ),
        Expanded(
          child: _all == null && _error == null
              ? const Center(child: CircularProgressIndicator())
              : ListView(children: [
                  if (widget.linked)
                    ListTile(leading: const Icon(Icons.link_off), title: const Text('Unlink'), onTap: () => _pick(null)),
                  for (final f in shown)
                    ListTile(
                      leading: const Icon(Icons.folder_outlined),
                      title: Text(f['name'] as String),
                      subtitle: Text(f['path'] as String),
                      onTap: () => _pick(f['path'] as String),
                    ),
                ]),
        ),
      ]),
    );
  }
}
