// The Mac's Overview (asked 2026-12-31, by voice: "on the left side, I want to see all the notes … below that, tasks that
// are done but are not merged … on the right side … the project … ongoing tasks … possibly done … recently done"). Two
// sides that scroll on their own. Left: your open notes, then finished builds that aren't merged, as one list. Right: your
// projects, the one you worked on last first; what needs you; what's going on; what's built and you haven't checked; what's
// done. No threads, brief or charts. A note is in one place, which says where it stands: open (Notes), built on its own
// branch (Not merged), in the project (Built, not checked), then Recently done.
import 'package:flutter/material.dart';

import 'batch_screen.dart' show BatchCard;
import 'clock.dart';
import 'done.dart';
import 'files.dart' show plainFiles;
import 'folded.dart';
import 'home.dart' show NeedsSection;
import 'ideas_screen.dart' show NoteTile, byRecent, general, lastActive, onList, projectLabel, projectsOf, statusLabel;
import 'look.dart';
import 'note_screen.dart' show showNote;
import 'project_screen.dart' show showProject;
import 'prompts_screen.dart' show ago;
import 'screens.dart' show ConnectionChip, TaskScreen;
import 'sessions.dart';
import 'store.dart';
import 'usage_screen.dart';
import 'waiting.dart' show BuildStepCard, InstallCard;

/// How far back "Recently done" goes, and builds without a note under "Built, not checked".
const _lately = Duration(days: 30);

bool _recent(Object? iso) => DateTime.tryParse('$iso')?.isAfter(DateTime.now().subtract(_lately)) ?? false;

List<Json> _steps(Store store) => List<Json>.from((store.waits?['steps'] as List?) ?? const []);

/// The note a build was started from, by the build.
Map<Object?, Json> _notesByTask(Store store) => {for (final i in store.ideas.values) if (i['task_id'] != null) i['task_id']: i};

typedef ProjectAt = ({String name, String at, int running, int unmerged, int notes});

/// Your projects, the one worked on last first: a build, a note, or a Claude Code session on the Mac.
List<ProjectAt> recentProjects(Store store) {
  final at = <String, String>{};
  void seen(Object? project, Object? iso) {
    final t = DateTime.tryParse('$iso'), last = DateTime.tryParse(at['$project'] ?? '');
    if (project == null || project == general || t == null) return;
    if (last == null || t.isAfter(last)) at['$project'] = '$iso';
  }

  for (final t in store.tasks.values) {
    seen(t['project'], t['updated_at'] ?? t['created_at']);
  }
  for (final i in store.ideas.values) {
    for (final p in projectsOf(i)) {
      seen(p, lastActive(i));
    }
  }
  for (final s in store.recentSessions ?? const <Json>[]) {
    seen(s['project'], s['last_at']);
  }
  for (final p in store.promptProjects ?? const <Json>[]) {
    seen(p['name'], p['last_at']);
  }
  for (final l in store.liveSessions) {
    seen('${l['folder']}'.split('/').last, l['last_at']);
  }
  // Only projects DevOS has: a session in some other folder has no page to open.
  final have = {for (final p in store.projectDetails) p['name']};
  final steps = _steps(store);
  return [
    for (final e in at.entries)
      if (have.isEmpty || have.contains(e.key))
        (
          name: e.key,
          at: e.value,
          running: store.tasks.values.where((t) => t['project'] == e.key && t['status'] == 'running').length,
          unmerged: steps.where((s) => s['project'] == e.key).length,
          notes: store.ideas.values.where((i) => onList(i) && i['status'] != 'dropped' && projectsOf(i).contains(e.key)).length,
        ),
  ]..sort((a, b) => DateTime.parse(b.at).compareTo(DateTime.parse(a.at)));
}

/// A finished thing on the right side: when, the note or the build it is.
typedef _Finished = ({String at, Json? note, Json? task});

/// In the project, and you haven't said it's done: built notes, and finished builds that came from none.
List<_Finished> _unchecked(Store store) {
  final noted = _notesByTask(store);
  return [
    for (final i in store.ideas.values)
      if (i['status'] == 'built' && i['back_at'] == null) (at: '${i['updated_at']}', note: i, task: null),
    for (final t in store.tasks.values)
      // Built on its own branch and not merged is under "Not merged"; here it's merged, or was made in your own folder.
      if ((t['status'] == 'merged' || (t['status'] == 'done' && t['worktree'] == null)) && t['done_at'] == null && !noted.containsKey(t['id']) && _recent(t['updated_at']))
        (at: '${t['updated_at']}', note: null, task: t),
  ]..sort((a, b) => b.at.compareTo(a.at));
}

/// Marked done or deployed, lately. A build the cleanup put away by itself isn't one.
List<_Finished> _done(Store store) {
  final noted = _notesByTask(store);
  return [
    for (final i in store.ideas.values)
      if (const {'done', 'deployed'}.contains(i['status']) && i['back_at'] == null && _recent(i['updated_at'])) (at: '${i['updated_at']}', note: i, task: null),
    for (final t in store.tasks.values)
      if (t['done_by'] != 'cleanup' && t['status'] != 'discarded' && !noted.containsKey(t['id']) && _recent(t['done_at'])) (at: '${t['done_at']}', note: null, task: t),
  ]..sort((a, b) => b.at.compareTo(a.at));
}

class OverviewScreen extends StatefulWidget {
  const OverviewScreen({super.key, required this.store});
  final Store store;

  @override
  State<OverviewScreen> createState() => _OverviewScreenState();
}

class _OverviewScreenState extends State<OverviewScreen> {
  /// Only this project's notes; null: all.
  String? _project;
  Store get store => widget.store;

  void _go(Widget w) => Navigator.push(context, MaterialPageRoute(builder: (_) => w));

  Widget _nothing(String words) => Padding(
        padding: const EdgeInsets.fromLTRB(4, 0, 4, 6),
        child: Text(words, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
      );

  /// A heading and its rows: the first [limit], the rest behind Show more.
  Widget _list(String id, {required String title, String? about, required List<Widget Function()> rows, required String empty, int limit = 5, Widget? trailing, List<Widget> first = const []}) =>
      FoldedSection(
        key: ValueKey('overview-$id'),
        total: rows.length,
        limit: limit,
        builder: (open) => [
          SectionHead(title, n: rows.length, about: about, trailing: trailing),
          ...first,
          if (rows.isEmpty && first.isEmpty) _nothing(empty),
          for (final r in open ? rows : rows.take(limit)) r(),
        ],
      );

  Widget _notes() {
    final open = store.ideas.values.where((i) => onList(i) && i['status'] != 'dropped').toList()..sort(byRecent);
    final projects = {for (final i in open) ...projectsOf(i), ?_project}.toList()..sort((a, b) => projectLabel(a).compareTo(projectLabel(b)));
    final shown = _project == null ? open : open.where((i) => projectsOf(i).contains(_project)).toList();
    return _list(
      'notes',
      title: 'Notes',
      about: "What isn't built yet, or is being built. Newest first.",
      limit: 6,
      empty: _project == null ? 'No open notes.' : 'No open notes in ${projectLabel(_project)}.',
      trailing: Expanded(
        child: Align(
          alignment: Alignment.centerRight,
          child: PopupMenuButton<String>(
            tooltip: 'Only one project',
            onSelected: (v) => setState(() => _project = v.isEmpty ? null : v),
            itemBuilder: (_) => [
              const PopupMenuItem(value: '', child: Text('All projects')),
              for (final p in projects) PopupMenuItem(value: p, child: Text(projectLabel(p))),
            ],
            child: Chip(
              avatar: const Icon(Icons.folder_outlined, size: 16),
              label: Text(_project == null ? 'All projects' : projectLabel(_project), overflow: TextOverflow.ellipsis),
              backgroundColor: _project == null ? null : Theme.of(context).colorScheme.secondaryContainer,
            ),
          ),
        ),
      ),
      rows: [
        for (final i in shown)
          () => Card(
                key: ValueKey('overview-note-${i['id']}'),
                margin: spaced(context, const EdgeInsets.only(bottom: 8)),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  child: NoteTile(store: store, idea: i, showProject: true, swipe: false),
                ),
              ),
      ],
    );
  }

  Widget _unmerged() {
    final steps = _steps(store), noted = _notesByTask(store);
    final install = store.waits?['install'] as Json?;
    final apps = install?['later'] != true && ((install?['apps'] as List?) ?? const []).isNotEmpty;
    return _list(
      'unmerged',
      title: 'Not merged',
      about: "Finished, but not in the project until you merge it.",
      empty: store.waits == null ? "DevOS hasn't sent this list yet." : 'Nothing waits to be merged.',
      // A new DevOS to install or restart into: what's merged isn't in your app until then.
      first: [if (apps) InstallCard(store: store, install: install!)],
      rows: [
        // Those put off until tomorrow last.
        for (final s in [...steps.where((s) => s['later'] != true), ...steps.where((s) => s['later'] == true)])
          () => BuildStepCard(
                key: ValueKey('overview-step-${s['task_id']}'),
                store: store,
                step: {...s, if (noted[s['task_id']] case final n?) 'title': n['title']},
              ),
      ],
    );
  }

  Widget _projects() {
    final all = recentProjects(store);
    return FoldedSection(
      key: const ValueKey('overview-projects'),
      total: all.length,
      limit: 5,
      builder: (open) => [
        const SectionHead('Projects', about: 'The one you worked on last is first.'),
        if (all.isEmpty)
          _nothing('No work in a project yet.')
        else
          Card(
            margin: EdgeInsets.zero,
            child: Column(children: [
              for (final p in open ? all : all.take(5))
                ListTile(
                  key: ValueKey('overview-project-${p.name}'),
                  dense: true,
                  leading: const Icon(Icons.folder_outlined),
                  title: Text(p.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                  subtitle: Text(
                    [
                      ago(p.at),
                      if (p.running > 0) '${p.running} running',
                      if (p.unmerged > 0) '${p.unmerged} not merged',
                      if (p.notes > 0) '${p.notes} open note${p.notes == 1 ? '' : 's'}',
                    ].join(' · '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => showProject(context, store, p.name),
                ),
            ]),
          ),
      ],
    );
  }

  /// A row of "Built, not checked" (with its Done button) or "Recently done".
  Widget _finished(_Finished f, {required bool check}) {
    final scheme = Theme.of(context).colorScheme;
    final note = f.note, task = f.task;
    final word = note != null
        ? (check ? 'Built' : statusLabel(note))
        : task!['status'] == 'merged'
            ? 'Merged'
            : check
                ? 'Built'
                : 'Done';
    return SessionRow(
      key: ValueKey('overview-${check ? 'check' : 'done'}-${note?['id'] ?? task!['id']}'),
      leading: Icon(check ? Icons.fact_check_outlined : Icons.task_alt, color: check ? scheme.primary : Colors.green),
      title: note != null ? '${note['title']}' : plainFiles('${task!['prompt']}'),
      word: word,
      color: scheme.onSurfaceVariant,
      about: [ago(f.at), projectLabel(note != null ? note['project'] : task!['project'])],
      onTap: () => note != null ? showNote(context, store, note['id'] as String) : _go(TaskScreen(store: store, taskId: task!['id'] as String)),
      trailing: check ? DoneButton(store: store, note: note?['id'] as String?, task: task?['id'] as String?) : null,
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: Listenable.merge([store, looks]),
        builder: (context, _) {
          final gaps = LookSizes.of(context).spacing;
          final ws = (store.usage?['windows'] as List?)?.cast<Json>() ?? const [];
          Json? w(String n) => ws.where((x) => x['window'] == n).firstOrNull;
          final parts = <String, Widget Function()>{
            'notes': _notes,
            'unmerged': _unmerged,
            'projects': _projects,
            'needs': () => NeedsSection(store: store),
            'ongoing': () => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [SessionsSection(store: store, goingOnly: true), BatchCard(store: store)]),
            'unchecked': () => _list(
                  'unchecked',
                  title: 'Built, not checked',
                  about: 'In the project. Try it, then tap Done.',
                  empty: 'Nothing left to check.',
                  rows: [for (final f in _unchecked(store)) () => _finished(f, check: true)],
                ),
            'recent': () => _list(
                  'recent',
                  title: 'Recently done',
                  empty: 'Nothing done in the last month.',
                  rows: [for (final f in _done(store)) () => _finished(f, check: false)],
                ),
          };
          final (left, right) = overviewSides(looks.now, waits: NeedsSection.claudeWaits(store));
          Widget side(String name, List<String> ids) => ListView(
                key: PageStorageKey('overview-$name'),
                padding: EdgeInsets.fromLTRB(20 * gaps, 0, 20 * gaps, 40),
                children: [for (final s in ids) parts[s]!()],
              );
          return Scaffold(
            appBar: AppBar(
              title: const Text('Overview'),
              actions: [
                // Claude usage up here, and the companion's state only when it isn't answering.
                _usageChip('Session', w('five_hour')),
                const SizedBox(width: 8),
                _usageChip('Week', w('seven_day')),
                const SizedBox(width: 12),
                ConnectionChip(store: store),
              ],
            ),
            // Until the first sync after opening, one steady "Syncing" (not sections that fill in one by one).
            body: !store.synced
                ? Center(
                    child: Column(mainAxisSize: MainAxisSize.min, children: [
                      const SizedBox(width: 28, height: 28, child: CircularProgressIndicator(strokeWidth: 3)),
                      const SizedBox(height: 16),
                      Text(store.live ? 'Syncing…' : "Waiting for DevOS's companion…", style: Theme.of(context).textTheme.titleMedium),
                    ]),
                  )
                : left.isEmpty && right.isEmpty
                    ? Center(
                        child: Column(mainAxisSize: MainAxisSize.min, children: [
                          const Text('Every section is hidden.'),
                          TextButton(onPressed: looks.show, child: const Text('Open Design to bring them back')),
                        ]),
                      )
                    : LayoutBuilder(builder: (context, box) {
                        // A narrow window: one column, the left side first.
                        if (box.maxWidth < 720 || left.isEmpty || right.isEmpty) return side('all', [...left, ...right]);
                        return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Expanded(child: side('left', left)),
                          Expanded(child: side('right', right)),
                        ]);
                      }),
          );
        },
      );

  Widget _usageChip(String label, Json? w) {
    final pct = w?['utilization'] as num?;
    final at = DateTime.tryParse(w?['resets_at'] as String? ?? '')?.toLocal();
    final when = at == null
        ? ''
        : at.difference(DateTime.now()).inHours >= 20
            ? ' · resets ${const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][at.weekday - 1]} ${clock(at)}'
            : ' · resets ${clock(at)}';
    return ActionChip(
      avatar: Icon(Icons.speed, size: 18, color: usageColor(pct, context)),
      label: Text('$label ${pct == null ? '–' : '${pct.round()}%'}$when'),
      onPressed: () => _go(UsageScreen(store: store)),
    );
  }
}
