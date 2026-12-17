import 'package:flutter/material.dart';

import 'busy.dart';
import 'note_screen.dart' show showNote;
import 'project_screen.dart' show showProject;
import 'compose.dart' show AddFab;
import 'inbox_screen.dart' show ThoughtCard, showError;
import 'screens.dart';
import 'store.dart';
import 'swipe.dart';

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
const openStatuses = ['idea', 'building', 'built'];
const general = 'general'; // notes about no project: just open or done

/// "general" holds notes about no project; it reads "Unclassified".
String projectLabel(Object? p) => p == general ? 'Unclassified' : '$p';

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

String whenLabel(String? iso) {
  if (iso == null) return '';
  final d = DateTime.parse(iso).toLocal().difference(DateTime.now());
  if (d.isNegative) return 'reminder due';
  if (d.inHours < 1) return 'reminds in ${d.inMinutes + 1} min';
  if (d.inHours < 24) return 'reminds in ${d.inHours} h';
  return 'reminds in ${d.inDays} d';
}

/// A reminder time as a date: "Tue 16 Dec, 09:15".
String dateLabel(String? iso) {
  final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  if (t == null) return '';
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${days[t.weekday - 1]} ${t.day} ${months[t.month - 1]}, ${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
}

class NotesScreen extends StatefulWidget {
  const NotesScreen({super.key, required this.store});
  final Store store;
  @override
  State<NotesScreen> createState() => _NotesScreenState();
}

class _NotesScreenState extends State<NotesScreen> {
  final _list = ScrollController();

  @override
  void dispose() {
    _list.dispose();
    super.dispose();
  }


  @override
  void initState() {
    super.initState();
    widget.store.refreshIdeas().catchError((_) {});
    widget.store.refreshInbox().catchError((_) {});
    widget.store.refreshProjects();
  }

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
        // Projects with something due or urgent first, then by name; "Unclassified" last.
        final names = byProject.keys.toList()
          ..sort((a, b) {
            if ((a == general) != (b == general)) return a == general ? 1 : -1;
            int best(String p) => byProject[p]!.where((i) => openStatuses.contains(i['status'])).map(noteRank).fold(99, (x, y) => x < y ? x : y);
            final c = best(a).compareTo(best(b));
            return c != 0 ? c : a.compareTo(b);
          });
        final due = all.where((i) => i['due'] == true).toList()..sort((a, b) => noteRank(a).compareTo(noteRank(b)));
        final dayAgo = DateTime.now().subtract(const Duration(hours: 24)).toUtc().toIso8601String();
        final added = all.where((i) => i['due'] != true && (i['created_at'] as String? ?? '').compareTo(dayAgo) > 0).toList()
          ..sort((a, b) => (b['created_at'] as String).compareTo(a['created_at'] as String));
        final decide = store.inboxItems.where((i) => ['new', 'note'].contains(i['status'])).toList();
        final onTheWay = store.inboxItems.where((i) => ['recording', 'transcribing', 'routing'].contains(i['status'])).toList();
        Widget header(String t, [int? n]) => Padding(
              padding: const EdgeInsets.fromLTRB(4, 16, 4, 2),
              child: Text(n == null ? t : '$t ($n)', style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
            );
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
          floatingActionButton: AddFab(store: store, noteOnly: true),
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
                    padding: const EdgeInsets.fromLTRB(12, 8, 12, 96),
                    children: [
                      for (final i in onTheWay) ThoughtCard(store: store, item: i),
                      if (decide.isNotEmpty) ...[
                        header('Needs a decision', decide.length),
                        for (final i in decide) ThoughtCard(store: store, item: i),
                      ],
                      if (due.isNotEmpty) ...[
                        header('Due now', due.length),
                        for (final i in due) NoteTile(store: store, idea: i, showProject: true),
                      ],
                      if (added.isNotEmpty) ...[
                        header('Added today'),
                        for (final i in added.take(6)) NoteTile(store: store, idea: i, showProject: true),
                      ],
                      if (all.isEmpty && decide.isEmpty && onTheWay.isEmpty)
                        Padding(
                          padding: const EdgeInsets.all(24),
                          child: Text(
                            'No notes yet. Tap + to type one, or tap its microphone and just talk.\n\nDevOS files each note under a project and guesses how urgent it is. You can change both later.',
                            style: theme.textTheme.bodyMedium,
                            textAlign: TextAlign.center,
                          ),
                        ),
                      if (names.isNotEmpty) header('By project'),
                      for (final p in names)
                        ListTile(
                          contentPadding: const EdgeInsets.symmetric(horizontal: 4),
                          leading: Icon(_projectIcon(store, p), color: theme.colorScheme.primary),
                          title: Text(projectLabel(p)),
                          subtitle: Text(noteCounts(p, byProject[p]!)),
                          trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                            if (byProject[p]!.any((i) => i['due'] == true)) Icon(Icons.notifications_active, size: 18, color: Colors.red.shade300),
                            const Icon(Icons.chevron_right),
                          ]),
                          onTap: () => showProject(context, store, p),
                        ),
                    ],
                  ),
                ),
              ),

            ],
          ),
        );
      },
    );
  }
}

int noteRank(Json i) => (i['due'] == true ? 0 : 10) + urgencies.indexOf(i['urgency'] as String? ?? 'someday');

IconData _projectIcon(Store store, String p) {
  if (p == general) return Icons.inbox_outlined;
  final code = store.projectDetails.firstWhere((x) => x['name'] == p, orElse: () => {})['has_code'] == true;
  return code ? Icons.code : Icons.notes;
}

String noteCounts(String project, List<Json> ideas) {
  int n(String s) => ideas.where((i) => i['status'] == s).length;
  if (project == general) return n('idea') > 0 ? '${n('idea')} open' : 'Nothing open';
  final parts = [
    if (n('idea') > 0) '${n('idea')} not built',
    if (n('building') > 0) '${n('building')} building',
    if (n('built') > 0) '${n('built')} built, not deployed',
    if (n('deployed') > 0) '${n('deployed')} deployed',
  ];
  return parts.isEmpty ? 'Nothing open' : parts.join(' · ');
}

/// One project's notes, with filters by state.
class ProjectNotesScreen extends StatefulWidget {
  const ProjectNotesScreen({super.key, required this.store, required this.project});
  final Store store;
  final String project;
  @override
  State<ProjectNotesScreen> createState() => _ProjectNotesScreenState();
}

class _ProjectNotesScreenState extends State<ProjectNotesScreen> {
  String _filter = 'open';

  bool _shown(Json i) => _filter == 'open' ? openStatuses.contains(i['status']) : i['status'] == _filter;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final store = widget.store;
          final ideas = store.ideas.values.where((i) => i['project'] == widget.project).toList();
          final shown = ideas.where(_shown).toList()..sort((a, b) => noteRank(a).compareTo(noteRank(b)));
          final filters = ['open', ...(widget.project == general ? const ['deployed', 'dropped'] : statuses.where((s) => s != 'idea'))];
          return Scaffold(
            appBar: AppBar(title: Text(projectLabel(widget.project)), actions: [ConnectionChip(store: store)]),
            body: ListView(padding: const EdgeInsets.fromLTRB(12, 8, 12, 24), children: [
              Text(noteCounts(widget.project, ideas), style: Theme.of(context).textTheme.bodySmall),
              const SizedBox(height: 8),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(children: [
                  for (final f in filters)
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: ChoiceChip(
                        label: Text(f == 'open' ? 'Open' : statusLabel({'project': widget.project, 'status': f})),
                        selected: _filter == f,
                        onSelected: (_) => setState(() => _filter = f),
                      ),
                    ),
                ]),
              ),
              if (shown.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('Nothing here.')),
              for (final i in shown) NoteTile(store: store, idea: i),
            ]),
          );
        },
      );
}

/// A note row (or a card holding one) that deletes the note on a swipe left, after asking: a note can matter.
Widget swipeNote(BuildContext context, Store store, Json idea, Widget child, {double radius = 16}) => SwipeToDelete(
      key: ValueKey('note-${idea['id']}'),
      radius: radius,
      confirm: () async {
        final replies = (idea['replies'] as num?)?.toInt() ?? 0;
        final ok = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('Delete this note?'),
            content: Text('"${idea['title']}"'
                '${replies > 0 ? ' and its conversation ($replies ${replies == 1 ? 'reply' : 'replies'})' : ''} will be deleted for good.'
                '${idea['status'] == 'building' ? ' The task started from it stays.' : ''}'),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep it')),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: Theme.of(ctx).colorScheme.error, foregroundColor: Theme.of(ctx).colorScheme.onError),
                onPressed: () => Navigator.pop(ctx, true),
                child: const Text('Delete'),
              ),
            ],
          ),
        );
        return ok == true;
      },
      onDelete: () async {
        final m = ScaffoldMessenger.of(context);
        try {
          await store.deleteIdea(idea['id'] as String);
          m.showSnackBar(const SnackBar(content: Text('Note deleted'), duration: Duration(seconds: 3)));
        } catch (e) {
          m.showSnackBar(SnackBar(content: Text('Couldn\'t delete it: ${'$e'.replaceFirst('Exception: ', '')}')));
        }
      },
      child: child,
    );

class NoteTile extends StatelessWidget {
  const NoteTile({super.key, required this.store, required this.idea, this.showProject = false, this.swipe = true});
  final Store store;
  final Json idea;
  final bool showProject;
  /// Swipe left to delete it (off when the row sits in a card that swipes as a whole: see [swipeNote]).
  final bool swipe;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final u = idea['urgency'] as String?;
    final status = idea['status'] as String;
    final tile = Semantics(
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
            if (showProject) projectLabel(idea['project']),
            '${urgencyLabels[u] ?? 'No urgency'}${guessed(idea, 'urgency')}',
            statusLabel(idea),
            if (idea['similar_to'] != null && store.ideas.containsKey(idea['similar_to'])) 'like another note',
            if (idea['due'] == true)
              'due'
            else if (openStatuses.contains(status))
              idea['remind_by'] == 'you' ? dateLabel(idea['remind_at'] as String?) : whenLabel(idea['remind_at'] as String?),
          ].join(' · '),
        ),
        trailing: idea['due'] == true
            ? Icon(Icons.notifications_active, color: Colors.red.shade300, size: 20)
            : (idea['replies'] as int? ?? 0) > 0
            ? Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.forum_outlined, size: 16, color: theme.colorScheme.primary),
                const SizedBox(width: 2),
                Text('${idea['replies']}', style: theme.textTheme.bodySmall),
              ])
            : null,
        onTap: () => showNote(context, store, idea['id'] as String),
      ),
    );
    return swipe ? swipeNote(context, store, idea, tile) : tile;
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
          appBar: AppBar(title: const Text('Projects'), actions: [
            BusyIconButton(
              tooltip: 'Link all project folders on the Mac',
              icon: const Icon(Icons.create_new_folder_outlined),
              onPressed: () async {
                final m = ScaffoldMessenger.of(context);
                try {
                  final n = await store.linkAll();
                  m.showSnackBar(SnackBar(content: Text(n == 0 ? 'Every project folder is already linked' : 'Linked $n project${n == 1 ? '' : 's'}: tasks can work there')));
                } catch (e) {
                  m.showSnackBar(SnackBar(content: Text('$e'.replaceFirst('Exception: ', ''))));
                }
              },
            ),
          ]),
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
                  'Tap a project to see its tasks and notes. DevOS reads the one-line descriptions to file your notes; the pencil changes one.',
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
                  trailing: BusyIconButton(tooltip: 'Describe', icon: const Icon(Icons.edit_outlined), onPressed: () => _describe(context, p)),
                  onTap: () => showProject(context, store, p['name'] as String),
                ),
            ],
          ),
        );
      },
    );
  }
}
