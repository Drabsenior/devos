import 'package:flutter/material.dart';

import 'inbox_screen.dart' show CaptureBar, ThoughtCard, showError;
import 'screens.dart';
import 'store.dart';

/// Notes (milestone 6; "ideas" in the code and API): type or talk one at the bottom and keep going. DevOS files it
/// under a project and guesses how urgent it is (marked "guessed" until you change it). Notes are grouped by project
/// with where each stands (not built, building, built but not deployed, deployed); reminders come as push notifications.
const urgencies = ['today', 'week', 'month', 'someday'];
const urgencyLabels = {'today': 'Today', 'week': 'This week', 'month': 'This month', 'someday': 'Someday'};
const statuses = ['idea', 'building', 'built', 'deployed', 'dropped'];
const statusLabels = {
  'idea': 'Not built',
  'building': 'Building',
  'built': 'Built, not deployed',
  'deployed': 'Deployed',
  'dropped': 'Dropped',
};
const _open = ['idea', 'building', 'built'];
const general = 'general'; // notes about no project: just open or done

/// A note's state in words; "general" notes are just open or done.
String statusLabel(Json n) => n['project'] == general
    ? switch (n['status']) {
        'deployed' => 'Done',
        'dropped' => 'Dropped',
        _ => 'Open',
      }
    : statusLabels[n['status']]!;
List<String> statusesFor(Json n) => n['project'] == general ? const ['idea', 'deployed', 'dropped'] : statuses;
String guessed(Json n, String what) => n['${what}_by'] == 'ai' ? ' (guessed)' : '';

Color urgencyColor(String? u) => switch (u) {
  'today' => Colors.red.shade400,
  'week' => Colors.orange.shade400,
  'month' => Colors.blue.shade300,
  _ => Colors.grey.shade500,
};

/// "How urgent?" as four buttons.
class UrgencyButtons extends StatelessWidget {
  const UrgencyButtons({super.key, required this.onPick, this.selected});
  final void Function(String urgency) onPick;
  final String? selected;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: 6,
    runSpacing: 4,
    children: [
      for (final u in urgencies)
        ChoiceChip(
          label: Text(urgencyLabels[u]!),
          selected: selected == u,
          avatar: CircleAvatar(backgroundColor: urgencyColor(u), radius: 5),
          onSelected: (_) => onPick(u),
        ),
    ],
  );
}

String _when(String? iso) {
  if (iso == null) return '';
  final d = DateTime.parse(iso).toLocal().difference(DateTime.now());
  if (d.isNegative) return 'reminder due';
  if (d.inHours < 1) return 'reminds in ${d.inMinutes + 1} min';
  if (d.inHours < 24) return 'reminds in ${d.inHours} h';
  return 'reminds in ${d.inDays} d';
}

class NotesScreen extends StatefulWidget {
  const NotesScreen({super.key, required this.store});
  final Store store;
  @override
  State<NotesScreen> createState() => _NotesScreenState();
}

class _NotesScreenState extends State<NotesScreen> {
  String _filter = 'open';
  final _list = ScrollController();

  @override
  void dispose() {
    _list.dispose();
    super.dispose();
  }

  void _toTop() {
    if (_list.hasClients) _list.animateTo(0, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
  }

  @override
  void initState() {
    super.initState();
    widget.store.refreshIdeas().catchError((_) {});
    widget.store.refreshInbox().catchError((_) {});
    widget.store.refreshProjects();
  }

  bool _shown(Json i) => _filter == 'open' ? _open.contains(i['status']) : i['status'] == _filter;

  int _rank(Json i) => (i['due'] == true ? 0 : 10) + urgencies.indexOf(i['urgency'] as String? ?? 'someday');

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store,
      builder: (context, _) {
        final store = widget.store;
        final theme = Theme.of(context);
        final all = store.ideas.values.toList();
        final byProject = <String, List<Json>>{};
        for (final i in all) {
          byProject.putIfAbsent(i['project'] as String, () => []).add(i);
        }
        final names = byProject.keys.toList()
          ..sort((a, b) {
            int best(String p) => byProject[p]!.where(_shown).map(_rank).fold(99, (x, y) => x < y ? x : y);
            final c = best(a).compareTo(best(b));
            return c != 0 ? c : a.compareTo(b);
          });
        final due = all.where((i) => i['due'] == true).toList()..sort((a, b) => _rank(a).compareTo(_rank(b)));
        final captured = store.capturing;
        return Scaffold(
          appBar: AppBar(
            title: const Text('Notes'),
            actions: [
              IconButton(
                tooltip: 'Projects',
                icon: const Icon(Icons.folder_outlined),
                onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ProjectsListScreen(store: store))),
              ),
              ConnectionChip(store: store),
            ],
          ),
          body: Column(
            children: [
              Expanded(
                child: RefreshIndicator(
                  onRefresh: () async {
                    await store.refreshIdeas();
                    await store.refreshInbox();
                  },
                  child: ListView(
                    controller: _list,
                    padding: const EdgeInsets.fromLTRB(12, 8, 12, 16),
                    children: [
                      if (due.isNotEmpty && _filter == 'open') ...[
                        const SizedBox(height: 4),
                        Text('Due now', style: theme.textTheme.titleMedium?.copyWith(color: Colors.red.shade300)),
                        for (final i in due) _IdeaTile(store: store, idea: i, showProject: true),
                      ],
                      if (due.isNotEmpty && _filter == 'open') const SizedBox(height: 8),
                      for (final i in captured) ThoughtCard(store: store, item: i),
                      SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: Row(
                          children: [
                            for (final f in ['open', ...statuses])
                              Padding(
                                padding: const EdgeInsets.only(right: 6),
                                child: ChoiceChip(
                                  label: Text(f == 'open' ? 'Open' : statusLabels[f]!),
                                  selected: _filter == f,
                                  onSelected: (_) => setState(() => _filter = f),
                                ),
                              ),
                          ],
                        ),
                      ),
                      if (all.isEmpty)
                        Padding(
                          padding: const EdgeInsets.all(24),
                          child: Text(
                            'No notes yet. Type one below, or tap the microphone and just talk.\n\nDevOS files each note under a project and guesses how urgent it is. You can change both later.',
                            style: theme.textTheme.bodyMedium,
                            textAlign: TextAlign.center,
                          ),
                        ),
                      for (final p in names)
                        if (byProject[p]!.any(_shown))
                          _ProjectCard(store: store, project: p, ideas: byProject[p]!, shown: _shown, rank: _rank),
                    ],
                  ),
                ),
              ),
              CaptureBar(store: store, onSent: _toTop),
            ],
          ),
        );
      },
    );
  }
}

class _ProjectCard extends StatelessWidget {
  const _ProjectCard({required this.store, required this.project, required this.ideas, required this.shown, required this.rank});
  final Store store;
  final String project;
  final List<Json> ideas;
  final bool Function(Json) shown;
  final int Function(Json) rank;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    int n(String s) => ideas.where((i) => i['status'] == s).length;
    final counts = project == general
        ? (n('idea') > 0 ? '${n('idea')} open' : '')
        : [
            if (n('idea') > 0) '${n('idea')} not built',
            if (n('building') > 0) '${n('building')} building',
            if (n('built') > 0) '${n('built')} built, not deployed',
            if (n('deployed') > 0) '${n('deployed')} deployed',
          ].join(' · ');
    final list = ideas.where(shown).toList()..sort((a, b) => rank(a).compareTo(rank(b)));
    final code = store.projectDetails.firstWhere((p) => p['name'] == project, orElse: () => {})['has_code'] == true;
    return Card(
      margin: const EdgeInsets.only(top: 12),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  code
                      ? Icons.code
                      : project == general
                      ? Icons.inbox_outlined
                      : Icons.notes,
                  size: 18,
                  color: theme.colorScheme.primary,
                ),
                const SizedBox(width: 6),
                Expanded(child: Text(project, style: theme.textTheme.titleMedium)),
              ],
            ),
            if (counts.isNotEmpty) Text(counts, style: theme.textTheme.bodySmall),
            for (final i in list) _IdeaTile(store: store, idea: i),
          ],
        ),
      ),
    );
  }
}

class _IdeaTile extends StatelessWidget {
  const _IdeaTile({required this.store, required this.idea, this.showProject = false});
  final Store store;
  final Json idea;
  final bool showProject;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final u = idea['urgency'] as String?;
    final status = idea['status'] as String;
    return Semantics(
      container: true,
      child: ListTile(
        // its own item for screen readers, not merged into the project card
        contentPadding: EdgeInsets.zero,
        dense: true,
        leading: CircleAvatar(radius: 6, backgroundColor: urgencyColor(u)),
        minLeadingWidth: 12,
        title: Text(idea['title'] as String, style: theme.textTheme.bodyLarge),
        subtitle: Text(
          [
            if (showProject) idea['project'],
            '${urgencyLabels[u] ?? 'No urgency'}${guessed(idea, 'urgency')}',
            statusLabel(idea),
            if (idea['similar_to'] != null && store.ideas.containsKey(idea['similar_to'])) 'like another note',
            if (idea['due'] == true) 'due' else if (_open.contains(status)) _when(idea['remind_at'] as String?),
          ].join(' · '),
        ),
        trailing: idea['due'] == true ? Icon(Icons.notifications_active, color: Colors.red.shade300, size: 20) : null,
        onTap: () => showModalBottomSheet(
          context: context,
          isScrollControlled: true,
          showDragHandle: true,
          builder: (_) => IdeaSheet(store: store, id: idea['id'] as String),
        ),
      ),
    );
  }
}

/// One note: its words, how urgent, where it stands, and what to do with it.
class IdeaSheet extends StatefulWidget {
  const IdeaSheet({super.key, required this.store, required this.id});
  final Store store;
  final String id;
  @override
  State<IdeaSheet> createState() => _IdeaSheetState();
}

class _IdeaSheetState extends State<IdeaSheet> {
  bool _busy = false;

  Future<void> _change(Json c) async {
    setState(() => _busy = true);
    try {
      await widget.store.updateIdea(widget.id, c);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _edit(Json idea) async {
    final title = TextEditingController(text: idea['title'] as String);
    final text = TextEditingController(text: idea['text'] as String);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Edit note'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: title,
                decoration: const InputDecoration(labelText: 'Title'),
              ),
              const SizedBox(height: 8),
              TextField(
                controller: text,
                minLines: 3,
                maxLines: 10,
                decoration: const InputDecoration(labelText: 'Note'),
              ),
            ],
          ),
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
      builder: (ctx) => SimpleDialog(
        title: const Text('Move to project'),
        children: [
          for (final p in widget.store.allProjects)
            if (p != idea['project']) SimpleDialogOption(onPressed: () => Navigator.pop(ctx, p), child: Text(p)),
        ],
      ),
    );
    if (to != null) await _change({'project': to});
  }

  Future<void> _merge(String into) async {
    setState(() => _busy = true);
    try {
      await widget.store.mergeIdea(widget.id, into);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _build(bool queue, {bool auto = false}) async {
    setState(() => _busy = true);
    try {
      final nav = Navigator.of(context);
      final taskId = await widget.store.ideaToTask(widget.id, queue: queue, auto: auto);
      if (!mounted) return;
      nav.pop();
      if (!queue) {
        nav.push(MaterialPageRoute(builder: (_) => TaskScreen(store: widget.store, taskId: taskId)));
      }
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store,
      builder: (context, _) {
        final idea = widget.store.ideas[widget.id];
        if (idea == null) return const SizedBox(height: 120, child: Center(child: Text('This note is gone (merged or removed).')));
        final similar = widget.store.ideas[idea['similar_to']];
        final theme = Theme.of(context);
        final status = idea['status'] as String;
        final pad = MediaQuery.of(context);
        return Padding(
          padding: EdgeInsets.fromLTRB(16, 0, 16, pad.viewPadding.bottom + 16),
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '${idea['project']}${guessed(idea, 'project')}',
                  style: theme.textTheme.labelLarge?.copyWith(color: theme.colorScheme.primary),
                ),
                Text(idea['title'] as String, style: theme.textTheme.titleLarge),
                const SizedBox(height: 8),
                Text(idea['text'] as String, style: theme.textTheme.bodyMedium),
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
                if (_busy) const Padding(padding: EdgeInsets.only(top: 8), child: LinearProgressIndicator()),
                if (similar != null) ...[
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.fromLTRB(12, 8, 8, 4),
                    decoration: BoxDecoration(
                      border: Border.all(color: theme.colorScheme.outlineVariant),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Looks like your note "${similar['title']}" (${similar['project']})', style: theme.textTheme.bodyMedium),
                        Wrap(
                          spacing: 8,
                          children: [
                            TextButton(onPressed: () => _merge(similar['id'] as String), child: const Text('Merge into it')),
                            TextButton(onPressed: () => _change({'keep_separate': true}), child: const Text('Keep both')),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
                const SizedBox(height: 14),
                Text(idea['urgency_by'] == 'ai' ? 'How urgent? (DevOS guessed)' : 'How urgent?', style: theme.textTheme.titleSmall),
                const SizedBox(height: 4),
                UrgencyButtons(selected: idea['urgency'] as String?, onPick: (u) => _change({'urgency': u})),
                const SizedBox(height: 14),
                Text('Where it stands', style: theme.textTheme.titleSmall),
                const SizedBox(height: 4),
                Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  children: [
                    for (final s in statusesFor(idea))
                      ChoiceChip(
                        label: Text(statusLabel({...idea, 'status': s})),
                        selected: status == s,
                        onSelected: (_) => _change({'status': s}),
                      ),
                  ],
                ),
                const SizedBox(height: 10),
                Text(
                  _open.contains(status)
                      ? '${idea['due'] == true ? 'Due now' : _when(idea['remind_at'] as String?)} · reminded ${idea['reminders']} times'
                      : 'No reminders while ${statusLabel(idea).toLowerCase()}',
                  style: theme.textTheme.bodySmall,
                ),
                const Divider(height: 24),
                Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  children: [
                    if (_open.contains(status))
                      OutlinedButton.icon(
                        onPressed: () => _change({'snooze_days': 1}),
                        icon: const Icon(Icons.snooze),
                        label: const Text('Remind me tomorrow'),
                      ),
                    if (idea['has_code'] == true && status == 'idea') ...[
                      FilledButton.icon(
                        onPressed: () => _build(false),
                        icon: const Icon(Icons.play_arrow),
                        label: const Text('Build it now'),
                      ),
                      OutlinedButton(onPressed: () => _build(true), child: const Text('Queue it')),
                      OutlinedButton.icon(
                        onPressed: () => _build(true, auto: true),
                        icon: const Icon(Icons.schedule),
                        label: const Text('Run before usage resets'),
                      ),
                    ],
                    if (idea['task_id'] != null && widget.store.tasks.containsKey(idea['task_id']))
                      TextButton(
                        onPressed: () => Navigator.push(
                          context,
                          MaterialPageRoute(
                            builder: (_) => TaskScreen(store: widget.store, taskId: idea['task_id'] as String),
                          ),
                        ),
                        child: const Text('Open task'),
                      ),
                    TextButton(onPressed: () => _edit(idea), child: const Text('Edit')),
                    TextButton(onPressed: () => _move(idea), child: const Text('Move…')),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

/// Every project, with or without code here; notes-only projects can be added for anything you work on.
class ProjectsListScreen extends StatelessWidget {
  const ProjectsListScreen({super.key, required this.store});
  final Store store;

  Future<void> _add(BuildContext context) async {
    final name = TextEditingController();
    final desc = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Add a project'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: name,
              autofocus: true,
              decoration: const InputDecoration(labelText: 'Name', hintText: 'pay-server'),
            ),
            TextField(
              controller: desc,
              decoration: const InputDecoration(labelText: 'What it is, in one line'),
            ),
            const SizedBox(height: 8),
            const Text('Notes only: DevOS keeps notes for it and never touches its code.'),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Add')),
        ],
      ),
    );
    if (ok == true && name.text.trim().isNotEmpty) {
      try {
        await store.addProject(name.text, desc.text);
      } catch (e) {
        if (context.mounted) showError(context, e);
      }
    }
    name.dispose();
    desc.dispose();
  }

  Future<void> _describe(BuildContext context, Json p) async {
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
      await store.setProjectDescription(p['name'] as String, text);
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final theme = Theme.of(context);
        return Scaffold(
          appBar: AppBar(title: const Text('Projects')),
          floatingActionButton: FloatingActionButton.extended(
            onPressed: () => _add(context),
            icon: const Icon(Icons.add),
            label: const Text('Add project'),
          ),
          body: ListView(
            padding: const EdgeInsets.only(bottom: 96),
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
                child: Text(
                  'DevOS reads these lines to file your notes under the right project. Tap one to describe it.',
                  style: theme.textTheme.bodySmall,
                ),
              ),
              for (final p in store.projectDetails)
                ListTile(
                  leading: Icon(p['has_code'] == true ? Icons.code : Icons.notes),
                  title: Text(p['name'] as String),
                  subtitle: Text(
                    '${p['has_code'] == true ? 'Code here · ' : 'Notes only · '}'
                    '${p['own'] == true ? p['description'] : 'no description yet'}',
                  ),
                  trailing: const Icon(Icons.edit_outlined),
                  onTap: () => _describe(context, p),
                ),
            ],
          ),
        );
      },
    );
  }
}
