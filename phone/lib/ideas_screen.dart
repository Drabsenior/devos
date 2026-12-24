import 'package:flutter/material.dart';

import 'busy.dart';
import 'due_screen.dart' show dueDay, daysUntil;
import 'note_screen.dart' show NoteScreen, showNote;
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
const statusLabels = {'idea': 'Not built', 'building': 'Building', 'built': 'Built, not deployed', 'deployed': 'Deployed', 'dropped': 'Dropped'};
const openStatuses = ['idea', 'building', 'built'];

/// Your own priority lists (set by hand, asked 2026-12-22): Today (do it today), Next (ready, after today), Planning
/// (still being thought out). A note on none is "Not sorted". Marking one also sets how often it comes back.
const priorities = ['today', 'next', 'planning'];
const priorityLabels = {'today': 'Today', 'next': 'Next', 'planning': 'Planning'};
const priorityIcons = {'today': Icons.today, 'next': Icons.arrow_forward, 'planning': Icons.architecture};

/// Today, Next, Planning as chips; tapping the one it's on takes it off (Not sorted).
class PriorityChips extends StatelessWidget {
  const PriorityChips({super.key, required this.store, required this.idea});
  final Store store;
  final Json idea;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: 6,
    runSpacing: 4,
    children: [
      for (final p in priorities)
        ChoiceChip(
          avatar: Icon(priorityIcons[p], size: 18),
          label: Text(priorityLabels[p]!),
          selected: idea['priority'] == p,
          showCheckmark: false,
          onSelected: (_) => store.setPriority(idea['id'] as String, idea['priority'] == p ? null : p).catchError((Object e) {
            if (context.mounted) showError(context, e);
            return idea;
          }),
        ),
    ],
  );
}

/// Pick a list for a note (long-press a note, or its flag in "Not sorted").
Future<void> showPriorityPicker(BuildContext context, Store store, Json idea) async {
  final cur = idea['priority'] as String?;
  final picked = await showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    builder: (c) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
            child: Text(idea['title'] as String, maxLines: 2, overflow: TextOverflow.ellipsis, style: Theme.of(c).textTheme.titleMedium),
          ),
          for (final (p, what) in [
            ('today', 'Do it today'),
            ('next', 'Ready: after today'),
            ('planning', 'Still being thought out'),
            ('', 'Not sorted'),
          ])
            ListTile(
              leading: Icon(p.isEmpty ? Icons.inbox_outlined : priorityIcons[p]),
              title: Text(p.isEmpty ? 'Not sorted' : priorityLabels[p]!),
              subtitle: p.isEmpty ? null : Text(what),
              trailing: (cur ?? '') == p ? const Icon(Icons.check) : null,
              onTap: () => Navigator.pop(c, p),
            ),
        ],
      ),
    ),
  );
  if (picked == null || picked == (cur ?? '')) return;
  try {
    await store.setPriority(idea['id'] as String, picked.isEmpty ? null : picked);
  } catch (e) {
    if (context.mounted) showError(context, e);
  }
}

/// "since Mon" for a note left on Today from an earlier day.
String sinceLabel(String? iso) {
  final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  if (t == null) return '';
  final now = DateTime.now();
  if (t.year == now.year && t.month == now.month && t.day == now.day) return '';
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return now.difference(t).inDays < 6 ? 'since ${days[t.weekday - 1]}' : 'since ${t.day}/${t.month}';
}

const general = 'general'; // notes about no project: just open or done

/// "general" holds notes about no project; it reads "Unclassified".
String projectLabel(Object? p) => p == general ? 'Unclassified' : '$p';

/// A note's state in words; "general" notes are just open or done. A build's real state, from the Mac: "Building"
/// only while it runs (2026-12-23: notes said Building for days after their builds had ended).
String statusLabel(Json n) => n['project'] == general
    ? switch (n['status']) {
        'deployed' => 'Done',
        'dropped' => 'Dropped',
        _ => 'Open',
      }
    : n['status'] == 'building'
    ? switch (n['build']) {
        'running' => 'Building',
        'review' => 'Built, ready to review',
        'stopped' => 'Build stopped',
        _ => 'Built',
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
  const NotesScreen({super.key, required this.store, this.when = 'today'});

  /// The date filter it opens on. 'any' for the ways in that lead to a list or a due note, not to today's notes.
  final String when;
  final Store store;
  @override
  State<NotesScreen> createState() => _NotesScreenState();
}

class _NotesScreenState extends State<NotesScreen> {
  final _list = ScrollController();
  String _tab = 'lists'; // your priority lists, notes by day, or notes by project
  bool _allUnsorted = false;
  // Filters (asked 2026-12-23: "an option to filter things … notes i had today … not clear where they are").
  final _q = TextEditingController();
  late String _when = widget.when; // today (on by default), yesterday, week (7 days), month (30 days), any
  String? _proj;
  bool _voice = false;
  bool _datePicked = false;
  /// Today is only what it opens on: a search, a project or Voice looks through every note unless you picked the date.
  String get _date => !_datePicked && (_q.text.trim().isNotEmpty || _proj != null || _voice) ? 'any' : _when;
  bool get _filtering => _q.text.trim().isNotEmpty || _when != 'any' || _proj != null || _voice;

  @override
  void dispose() {
    _list.dispose();
    _q.dispose();
    super.dispose();
  }

  void _clearFilters() {
    _q.clear();
    _when = 'any';
    _proj = null;
    _voice = false;
  }

  /// Notes that match the filters: any state (done ones too), newest first.
  List<Json> _matching(List<Json> all) {
    final q = _q.text.trim().toLowerCase();
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final to = _date == 'yesterday' ? today : null;
    final from = switch (_date) {
      'today' => today,
      'yesterday' => DateTime(now.year, now.month, now.day - 1),
      'week' => now.subtract(const Duration(days: 7)),
      'month' => now.subtract(const Duration(days: 30)),
      _ => null,
    };
    return all.where((i) {
      if (_proj != null && i['project'] != _proj) return false;
      if (_voice && (i['transcript'] == null || '${i['transcript']}'.isEmpty)) return false;
      final at = DateTime.tryParse('${i['created_at'] ?? ''}')?.toLocal();
      if (from != null && (at == null || at.isBefore(from))) return false;
      if (to != null && !at!.isBefore(to)) return false;
      if (q.isNotEmpty && !'${i['title']} ${i['text']} ${projectLabel(i['project'])}'.toLowerCase().contains(q)) return false;
      return true;
    }).toList()..sort((a, b) => '${b['created_at']}'.compareTo('${a['created_at']}'));
  }

  /// "Today", "Yesterday", "Monday", or "Dec 12" for a note's day.
  static String dayLabel(DateTime d) {
    final now = DateTime.now();
    final days = DateTime(now.year, now.month, now.day).difference(DateTime(d.year, d.month, d.day)).inDays;
    const wd = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const mo = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    if (days <= 0) return 'Today';
    if (days == 1) return 'Yesterday';
    if (days < 7) return wd[d.weekday - 1];
    return '${mo[d.month - 1]} ${d.day}${d.year != now.year ? ', ${d.year}' : ''}';
  }

  /// Notes under the day they were made, newest first: what you said today, yesterday, and before.
  List<Widget> _byDay(Store store, List<Json> notes, Widget Function(String, [int?]) header) {
    final out = <Widget>[];
    String? day;
    final groups = <String, int>{};
    for (final i in notes) {
      final at = DateTime.tryParse('${i['created_at'] ?? ''}')?.toLocal();
      final d = at == null ? 'Unknown day' : dayLabel(at);
      groups[d] = (groups[d] ?? 0) + 1;
    }
    for (final i in notes) {
      final at = DateTime.tryParse('${i['created_at'] ?? ''}')?.toLocal();
      final d = at == null ? 'Unknown day' : dayLabel(at);
      if (d != day) {
        out.add(header(d, groups[d]));
        day = d;
      }
      out.add(NoteTile(store: store, idea: i, showProject: true));
    }
    return out;
  }

  Widget _filters(BuildContext context, Store store, List<Json> all) {
    final theme = Theme.of(context);
    final projects = {for (final i in all) i['project'] as String}.toList()..sort((a, b) => projectLabel(a).compareTo(projectLabel(b)));
    Widget when(String v, String label) =>
        ChoiceChip(
          label: Text(label),
          selected: _date == v,
          visualDensity: VisualDensity.compact,
          onSelected: (_) => setState(() {
            _when = v;
            _datePicked = true;
          }),
        );
    return Padding(
      padding: const EdgeInsets.only(top: 6, bottom: 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          TextField(
            controller: _q,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(
              isDense: true,
              prefixIcon: const Icon(Icons.search, size: 20),
              hintText: 'Search notes',
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(24)),
              suffixIcon: _q.text.isEmpty ? null : IconButton(icon: const Icon(Icons.close, size: 18), onPressed: () => setState(_q.clear)),
            ),
          ),
          const SizedBox(height: 6),
          Wrap(
            spacing: 6,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              when('today', 'Today'),
              when('yesterday', 'Yesterday'),
              when('week', '7 days'),
              when('month', '30 days'),
              when('any', 'Any time'),
              FilterChip(
                avatar: const Icon(Icons.mic_none, size: 16),
                label: const Text('Voice'),
                selected: _voice,
                visualDensity: VisualDensity.compact,
                onSelected: (v) => setState(() => _voice = v),
              ),
              PopupMenuButton<String>(
                tooltip: 'Only one project',
                onSelected: (v) => setState(() => _proj = v.isEmpty ? null : v),
                itemBuilder: (_) => [
                  const PopupMenuItem(value: '', child: Text('All projects')),
                  for (final p in projects) PopupMenuItem(value: p, child: Text(projectLabel(p))),
                ],
                child: Chip(
                  visualDensity: VisualDensity.compact,
                  avatar: const Icon(Icons.folder_outlined, size: 16),
                  label: Text(_proj == null ? 'All projects' : projectLabel(_proj)),
                  backgroundColor: _proj == null ? null : theme.colorScheme.secondaryContainer,
                ),
              ),
              if (_filtering)
                TextButton(
                  onPressed: () => setState(_clearFilters),
                  child: const Text('Clear'),
                ),
            ],
          ),
        ],
      ),
    );
  }

  @override
  void initState() {
    super.initState();
    widget.store.refreshIdeas().catchError((_) {});
    widget.store.refreshInbox().catchError((_) {});
    widget.store.refreshPlans().catchError((_) {});
    widget.store.refreshProjects();
  }

  /// Today, Next and Planning in your order (drag the handle), plans DevOS thinks belong together, then the rest.
  List<Widget> _lists(BuildContext context, Store store, List<Json> all, Widget Function(String, [int?]) header) {
    final theme = Theme.of(context);
    final open = all.where((i) => openStatuses.contains(i['status'])).toList();
    List<Json> inList(String p) =>
        open.where((i) => i['priority'] == p).toList()
          ..sort((a, b) => ((a['priority_rank'] as num?) ?? 1e9).compareTo((b['priority_rank'] as num?) ?? 1e9));
    final unsorted = open.where((i) => i['priority'] == null).toList()..sort((a, b) => noteRank(a).compareTo(noteRank(b)));
    const empty = {
      'today': 'Nothing for today yet. Tap the flag on a note below (or long-press any note) to put it here.',
      'next': 'Ready to do, after today.',
      'planning': 'Plans you are still thinking through.',
    };
    return [
      if (store.planMerges.isNotEmpty) ...[
        header('One plan?', store.planMerges.length),
        for (final m in store.planMerges) PlanMergeCard(key: ValueKey('plan-${m['id']}'), store: store, merge: m),
      ],
      for (final p in priorities) ...[
        header(priorityLabels[p]!, inList(p).length),
        if (inList(p).isEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 2, 4, 6),
            child: Text(empty[p]!, style: theme.textTheme.bodySmall),
          )
        else
          _ordered(store, p, inList(p)),
      ],
      header('Not sorted', unsorted.length),
      for (final i in (_allUnsorted ? unsorted : unsorted.take(8)))
        NoteTile(
          store: store,
          idea: i,
          showProject: true,
          trailing: IconButton(
            tooltip: 'Put on a list',
            icon: const Icon(Icons.outlined_flag),
            onPressed: () => showPriorityPicker(context, store, i),
          ),
        ),
      if (!_allUnsorted && unsorted.length > 8)
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(onPressed: () => setState(() => _allUnsorted = true), child: Text('Show all ${unsorted.length}')),
        ),
      const SizedBox(height: 8),
      Row(
        children: [
          Expanded(
            child: Text(
              "DevOS marks notes that are plans, and suggests merging a project's notes that are parts of one plan. You decide.",
              style: theme.textTheme.bodySmall,
            ),
          ),
          store.plansScanning
              ? const Padding(
                  padding: EdgeInsets.all(12),
                  child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
                )
              : TextButton(
                  onPressed: () => store.scanPlans().catchError((Object e) {
                    if (context.mounted) showError(context, e);
                  }),
                  child: const Text('Look now'),
                ),
        ],
      ),
    ];
  }

  /// One list in your order: drag the handle to move a note up or down.
  Widget _ordered(Store store, String p, List<Json> items) => ReorderableListView(
    shrinkWrap: true,
    physics: const NeverScrollableScrollPhysics(),
    buildDefaultDragHandles: false,
    padding: EdgeInsets.zero,
    onReorder: (from, to) {
      final ids = [for (final i in items) i['id'] as String];
      if (to > from) to -= 1;
      ids.insert(to, ids.removeAt(from));
      store.orderIdeas(p, ids).catchError((Object e) {
        if (mounted) showError(context, e);
      });
    },
    children: [
      for (final (n, i) in items.indexed)
        KeyedSubtree(
          key: ValueKey('$p-${i['id']}'),
          child: NoteTile(
            store: store,
            idea: i,
            showProject: true,
            number: n + 1,
            trailing: ReorderableDragStartListener(
              index: n,
              child: const Padding(padding: EdgeInsets.all(12), child: Icon(Icons.drag_handle)),
            ),
          ),
        ),
    ],
  );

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
        final matching = _filtering ? _matching(all) : const <Json>[];
        // Under a filter only today's view keeps what's still arriving or waiting for you: it is what opens first.
        final justToday = _when == 'today' && _proj == null && !_voice && _q.text.trim().isEmpty;
        final waiting = <Widget>[
          if (!_filtering || justToday) ...[
            for (final i in onTheWay) ThoughtCard(store: store, item: i),
            if (decide.isNotEmpty) ...[
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 16, 4, 2),
                child: Text('Needs a decision (${decide.length})', style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
              ),
              for (final i in decide) ThoughtCard(store: store, item: i),
            ],
          ],
        ];
        final nothingYet = all.isEmpty && decide.isEmpty && onTheWay.isEmpty;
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
                      Padding(
                        padding: const EdgeInsets.only(top: 4, bottom: 4),
                        child: SegmentedButton<String>(
                          segments: const [
                            ButtonSegment(value: 'lists', icon: Icon(Icons.low_priority), label: Text('Priorities')),
                            ButtonSegment(value: 'days', icon: Icon(Icons.history), label: Text('By day')),
                            ButtonSegment(value: 'projects', icon: Icon(Icons.folder_outlined), label: Text('By project')),
                          ],
                          // Nothing is picked while a filter is on; picking a view clears the filters.
                          selected: _filtering ? const {} : {_tab},
                          emptySelectionAllowed: true,
                          showSelectedIcon: false,
                          onSelectionChanged: (v) => setState(() {
                            if (v.isEmpty) return;
                            _tab = v.first;
                            _clearFilters();
                          }),
                        ),
                      ),
                      _filters(context, store, all),
                      if (_filtering) ...[
                        ...waiting,
                        ..._byDay(store, matching, header),
                        if (matching.isEmpty && !nothingYet)
                          Padding(
                            padding: const EdgeInsets.all(24),
                            child: Text(
                              !justToday ? 'No notes match.' : 'Nothing noted today yet. Your other notes are under Priorities, By day and By project.',
                              textAlign: TextAlign.center,
                              style: theme.textTheme.bodyMedium,
                            ),
                          ),
                      ] else ...[
                        ...waiting,
                        if (_tab == 'lists') ..._lists(context, store, all, header),
                        if (_tab == 'days') ..._byDay(store, _matching(all), header),
                        if (_tab == 'projects' && due.isNotEmpty) ...[
                          header('Reminders', due.length),
                          for (final i in due) NoteTile(store: store, idea: i, showProject: true),
                        ],
                        if (_tab == 'projects' && added.isNotEmpty) ...[
                          header('Added today'),
                          for (final i in added.take(6)) NoteTile(store: store, idea: i, showProject: true),
                        ],
                        if (_tab == 'projects' && names.isNotEmpty) header('By project'),
                        if (_tab == 'projects')
                          for (final p in names)
                            ListTile(
                              contentPadding: const EdgeInsets.symmetric(horizontal: 4),
                              leading: Icon(_projectIcon(store, p), color: theme.colorScheme.primary),
                              title: Text(projectLabel(p)),
                              subtitle: Text(noteCounts(p, byProject[p]!)),
                              trailing: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  if (byProject[p]!.any((i) => i['due'] == true))
                                    Icon(Icons.notifications_active, size: 18, color: Colors.red.shade300),
                                  const Icon(Icons.chevron_right),
                                ],
                              ),
                              onTap: () => showProject(context, store, p),
                            ),
                      ],
                      if (nothingYet)
                        Padding(
                          padding: const EdgeInsets.all(24),
                          child: Text(
                            'No notes yet. Tap + to type one, or tap its microphone and just talk.\n\nDevOS files each note under a project and guesses how urgent it is. You can change both later.',
                            style: theme.textTheme.bodyMedium,
                            textAlign: TextAlign.center,
                          ),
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
      final filters = [
        'open',
        ...(widget.project == general ? const ['deployed', 'dropped'] : statuses.where((s) => s != 'idea')),
      ];
      return Scaffold(
        appBar: AppBar(
          title: Text(projectLabel(widget.project)),
          actions: [ConnectionChip(store: store)],
        ),
        body: ListView(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 24),
          children: [
            Text(noteCounts(widget.project, ideas), style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 8),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final f in filters)
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: ChoiceChip(
                        label: Text(f == 'open' ? 'Open' : statusLabel({'project': widget.project, 'status': f})),
                        selected: _filter == f,
                        onSelected: (_) => setState(() => _filter = f),
                      ),
                    ),
                ],
              ),
            ),
            if (shown.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('Nothing here.')),
            for (final i in shown) NoteTile(store: store, idea: i),
          ],
        ),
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
        content: Text(
          '"${idea['title']}"'
          '${replies > 0 ? ' and its conversation ($replies ${replies == 1 ? 'reply' : 'replies'})' : ''} will be deleted for good.'
          '${idea['status'] == 'building' ? ' The task started from it stays.' : ''}',
        ),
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
  const NoteTile({super.key, required this.store, required this.idea, this.showProject = false, this.swipe = true, this.number, this.trailing});
  final Store store;
  final Json idea;
  final bool showProject;

  /// Its place in a priority list (shown instead of the urgency dot).
  final int? number;
  final Widget? trailing;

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
        leading: number != null
            ? SizedBox(
                width: 22,
                child: Text(
                  '$number',
                  textAlign: TextAlign.center,
                  style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary),
                ),
              )
            : CircleAvatar(radius: 6, backgroundColor: urgencyColor(u)),
        minLeadingWidth: 12,
        title: Text(idea['title'] as String, style: theme.textTheme.bodyLarge),
        subtitle: Text(
          [
            if (showProject) projectLabel(idea['project']),
            if (idea['kind'] == 'plan') 'Plan',
            if (idea['due_at'] != null && openStatuses.contains(status))
              '${daysUntil(idea['due_at'] as String) < 0 ? 'late, ' : ''}due ${dueDay(idea['due_at'] as String?)}${idea['due_sure'] == true ? '' : '?'}',
            if (idea['priority'] != null)
              number != null && idea['priority'] == 'today' && sinceLabel(idea['priority_at'] as String?).isNotEmpty
                  ? sinceLabel(idea['priority_at'] as String?)
                  : number == null
                  ? priorityLabels[idea['priority']] ?? ''
                  : ''
            else
              '${urgencyLabels[u] ?? 'No urgency'}${guessed(idea, 'urgency')}',
            statusLabel(idea),
            if (idea['similar_to'] != null && store.ideas.containsKey(idea['similar_to'])) 'like another note',
            if (idea['due'] == true)
              'reminder'
            else if (openStatuses.contains(status))
              idea['remind_by'] == 'you' ? dateLabel(idea['remind_at'] as String?) : whenLabel(idea['remind_at'] as String?),
          ].where((x) => x.isNotEmpty).join(' · '),
        ),
        onLongPress: openStatuses.contains(status) ? () => showPriorityPicker(context, store, idea) : null,
        trailing:
            trailing ??
            (idea['due'] == true
                ? Icon(Icons.notifications_active, color: Colors.red.shade300, size: 20)
                : (idea['replies'] as int? ?? 0) > 0
                ? Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.forum_outlined, size: 16, color: theme.colorScheme.primary),
                      const SizedBox(width: 2),
                      Text('${idea['replies']}', style: theme.textTheme.bodySmall),
                    ],
                  )
                : null),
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
          appBar: AppBar(
            title: const Text('Projects'),
            actions: [
              BusyIconButton(
                tooltip: 'Link all project folders on the Mac',
                icon: const Icon(Icons.create_new_folder_outlined),
                onPressed: () async {
                  final m = ScaffoldMessenger.of(context);
                  try {
                    final n = await store.linkAll();
                    m.showSnackBar(
                      SnackBar(
                        content: Text(
                          n == 0 ? 'Every project folder is already linked' : 'Linked $n project${n == 1 ? '' : 's'}: tasks can work there',
                        ),
                      ),
                    );
                  } catch (e) {
                    m.showSnackBar(SnackBar(content: Text('$e'.replaceFirst('Exception: ', ''))));
                  }
                },
              ),
            ],
          ),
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

/// DevOS thinks these notes are parts of one plan: untick any that aren't, then merge them (Claude writes the plan; the
/// notes are kept and come back on "Unmerge"), or keep them separate (not suggested again).
class PlanMergeCard extends StatefulWidget {
  const PlanMergeCard({super.key, required this.store, required this.merge});
  final Store store;
  final Json merge;
  @override
  State<PlanMergeCard> createState() => _PlanMergeCardState();
}

class _PlanMergeCardState extends State<PlanMergeCard> {
  late final Set<String> _ticked = {for (final n in (widget.merge['notes'] as List).cast<Json>()) n['id'] as String};
  bool _busy = false;

  Future<void> _merge() async {
    final nav = Navigator.of(context), m = ScaffoldMessenger.of(context);
    setState(() => _busy = true);
    try {
      final ids = [
        for (final n in (widget.merge['notes'] as List).cast<Json>())
          if (_ticked.contains(n['id'])) n['id'] as String,
      ];
      final idea = await widget.store.mergePlan(widget.merge['id'] as String, ids);
      m.showSnackBar(const SnackBar(content: Text('Merged into one plan. "Unmerge" on the plan brings the notes back.')));
      nav.push(
        MaterialPageRoute(
          builder: (_) => NoteScreen(store: widget.store, ideaId: idea['id'] as String),
        ),
      );
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final m = widget.merge;
    final notes = (m['notes'] as List).cast<Json>();
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 12, 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(Icons.merge_type, color: theme.colorScheme.primary),
                const SizedBox(width: 8),
                Expanded(child: Text('${m['title']}', style: theme.textTheme.titleMedium)),
              ],
            ),
            const SizedBox(height: 2),
            Text('${projectLabel(m['project'])} · ${notes.length} notes look like one plan. ${m['why']}', style: theme.textTheme.bodySmall),
            for (final n in notes)
              CheckboxListTile(
                dense: true,
                contentPadding: EdgeInsets.zero,
                controlAffinity: ListTileControlAffinity.leading,
                value: _ticked.contains(n['id']),
                title: Text('${n['title']}'),
                onChanged: _busy ? null : (v) => setState(() => v == true ? _ticked.add(n['id'] as String) : _ticked.remove(n['id'])),
              ),
            if (_busy)
              const Padding(
                padding: EdgeInsets.all(8),
                child: Row(
                  children: [
                    SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
                    SizedBox(width: 10),
                    Text('Claude is writing the plan…'),
                  ],
                ),
              )
            else
              Wrap(
                spacing: 8,
                children: [
                  FilledButton.tonal(
                    onPressed: _ticked.length >= 2 ? _merge : null,
                    child: Text(_ticked.length >= 2 ? 'Merge ${_ticked.length} into one plan' : 'Tick at least two'),
                  ),
                  TextButton(
                    onPressed: () => widget.store.dismissPlan(m['id'] as String).catchError((Object e) {
                      if (context.mounted) showError(context, e);
                    }),
                    child: const Text('Keep separate'),
                  ),
                ],
              ),
          ],
        ),
      ),
    );
  }
}
