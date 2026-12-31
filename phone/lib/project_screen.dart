// One page per project (asked 2026-12-14): its tasks, grouped by what they need, and its notes, grouped by where they
// stand. Finished and dropped things are folded away.
import 'package:flutter/material.dart';

import 'files.dart' show plainFiles;
import 'ideas_screen.dart' show NoteTile, byRecent, projectLabel, projectsOf, statusLabels, general, swipeNote, inDone, onList, bringBackButton;
import 'screens.dart' as s show TaskScreen, statusLabel, taskTrailing, taskWorksIn, newTask, ConnectionChip, DontAskSwitch, EnvSwitch;
import 'activities_screen.dart';
import 'done.dart' show taskOpen;
import 'git_card.dart';
import 'look.dart';
import 'store.dart';

void showProject(BuildContext context, Store store, String project) =>
    Navigator.push(context, MaterialPageRoute(builder: (_) => ProjectScreen(store: store, project: project)));

class ProjectScreen extends StatelessWidget {
  const ProjectScreen({super.key, required this.store, required this.project});
  final Store store;
  final String project;

  static const _taskGroups = [
    ('Needs you', {'waiting_approval', 'waiting_you', 'needs_you'}),
    ('Running', {'running', 'paused_offline', 'paused'}),
    ('Stopped', {'interrupted'}),
    ('To review', {'done', 'failed'}),
    ('Queued', {'queued'}),
  ];

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final tasks = store.sortedTasks.where((t) => s.taskWorksIn(t, project)).toList();
          final notes = store.ideas.values.where((i) => projectsOf(i).contains(project)).toList()
            ..sort(byRecent);
          final finished = tasks.where((t) => !taskOpen(t)).toList();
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
                margin: spaced(context, const EdgeInsets.only(bottom: 8)),
                child: ListTile(
                  title: Text(plainFiles(t['prompt'] as String), maxLines: 2, overflow: TextOverflow.ellipsis),
                  subtitle: Text(s.statusLabel(t)),
                  trailing: s.taskTrailing(store, t),
                  onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => s.TaskScreen(store: store, taskId: t['id'] as String))),
                ),
              );
          Widget note(Json i) => Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: swipeNote(context, store, i, radius: 20, Card(
                  margin: EdgeInsets.zero,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    child: NoteTile(store: store, idea: i, swipe: false, trailing: inDone(i) ? bringBackButton(store, i) : null),
                  ),
                )),
              );
          Widget folded(String title, List<Widget> children) => children.isEmpty
              ? const SizedBox.shrink()
              : Theme(
                  data: theme.copyWith(dividerColor: Colors.transparent),
                  child: ExpansionTile(tilePadding: const EdgeInsets.symmetric(horizontal: 4), title: Text('$title · ${children.length}'), children: children),
                );

          final openNotes = notes.where(onList).toList();
          final openNoteGroups = project == general
              ? [('Open', openNotes)]
              : [for (final st in const ['idea', 'building', 'built', 'deployed']) (statusLabels[st]!, openNotes.where((i) => i['status'] == st).toList())];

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
                child: Text(works ? 'Your real project: each task works on its own branch. You merge on the phone; a push asks you first.'
                    : hasCode ? 'Code here: DevOS can run tasks in it.' : 'Notes only: DevOS never runs tasks in it.', style: theme.textTheme.bodySmall),
              ),
              if ((!hasCode || works) && project != general) _FolderRow(store: store, project: project, folder: folder, works: works),
              if (project != general && store.live)
                GitCard(key: ValueKey('git $folder'), load: () => store.projectGit(project), onLink: (f) => store.linkFolder(project, f)),
              // Work from other systems (CutCRM, …) that lands in this project.
              if (store.activitiesOf(project).isNotEmpty || store.sources.any((s) => s['project'] == project))
                Builder(builder: (context) {
                  final acts = store.activitiesOf(project);
                  final open = acts.where((a) => a['status'] != 'done').length;
                  final waiting = acts.where((a) => a['status'] == 'new' || a['status'] == 'assessing').length;
                  final urgent = acts.where((a) => a['status'] != 'done' && a['priority'] == 1).length;
                  return Card(
                    margin: spaced(context, const EdgeInsets.only(top: 12)),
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
                if (tasks.any((t) => taskOpen(t) && set.contains(t['status']))) ...[
                  heading(name, tasks.where((t) => taskOpen(t) && set.contains(t['status'])).length),
                  for (final t in tasks.where((t) => taskOpen(t) && set.contains(t['status']))) task(t),
                ],
              folded('Finished', [for (final t in finished) task(t)]),
              Padding(padding: const EdgeInsets.fromLTRB(4, 24, 4, 0), child: Text('Notes', style: theme.textTheme.titleLarge)),
              if (openNotes.isEmpty)
                Padding(padding: const EdgeInsets.all(8), child: Text('No open notes.', style: theme.textTheme.bodyMedium)),
              for (final (name, list) in openNoteGroups)
                if (list.isNotEmpty) ...[heading(name, list.length), for (final i in list) note(i)],
              folded('Done', [for (final i in notes.where((i) => !onList(i) && i['status'] != 'dropped')) note(i)]),
              folded('Dropped', [for (final i in notes.where((i) => i['status'] == 'dropped')) note(i)]),
            ]),
          );
        },
      );
}

/// The project's folder on the Mac, where its chats ("Full access") and tasks work.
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
              'It asks you before each push or deploy, and before risky commands.'),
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
        margin: spaced(context, const EdgeInsets.only(top: 12)),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(
          leading: const Icon(Icons.folder_open),
          title: Text(folder ?? 'Link its folder on the Mac'),
          subtitle: Text(folder == null
              ? 'Where Claude works for this project, as at the Mac.'
              : works ? 'Tasks work here, each on its own branch. Claude may read it from any project.' : 'Chats with "Full access" work here; tasks don\'t yet.'),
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
          if (folder != null && works) s.DontAskSwitch(store: store, project: project, dense: false),
          if (folder != null && works) s.EnvSwitch(store: store, project: project, dense: false),
        ]),
      );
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
