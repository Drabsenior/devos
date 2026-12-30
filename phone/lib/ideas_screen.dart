import 'package:flutter/material.dart';

import 'batch_screen.dart' show BatchButton, PickBar, PrepareButton, justPicking, pickNote, pickable, stopPicking;
import 'busy.dart';
import 'due_screen.dart' show dueDay, daysUntil;
import 'note_screen.dart' show NoteScreen, showNote;
import 'project_screen.dart' show showProject;
import 'compose.dart' show AddFab;
import 'inbox_screen.dart' show ThoughtCard, showError;
import 'screens.dart';
import 'store.dart';
import 'checked.dart' show CheckLine;
import 'swipe.dart';

/// Notes (milestone 6; "ideas" in the code and API): type or talk one at the bottom and keep going. DevOS files it
/// under a project and guesses how urgent it is (marked "guessed" until you change it). Notes are grouped by project
/// with where each stands (not built, building, built but not deployed, deployed); reminders come as push notifications.
const urgencies = ['today', 'week', 'month', 'someday'];
const urgencyLabels = {'today': 'Today', 'week': 'This week', 'month': 'This month', 'someday': 'Someday'};
const statuses = ['idea', 'building', 'built', 'deployed', 'done', 'dropped'];
const statusLabels = {'idea': 'Not built', 'building': 'Building', 'built': 'Built, not deployed', 'deployed': 'Deployed', 'done': 'Done', 'dropped': 'Dropped'};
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
  final canMerge = idea['status'] == 'idea' && context.findAncestorWidgetOfExactType<NotesScreen>() != null;
  final picked = await showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (c) => SafeArea(
      child: SingleChildScrollView(child: Column(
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
          if (canMerge) ...[
            const Divider(height: 1),
            ListTile(
              leading: const Icon(Icons.merge_type),
              title: const Text('Merge with other notes…'),
              onTap: () => Navigator.pop(c, 'merge'),
            ),
          ],
        ],
      )),
    ),
  );
  if (picked == 'merge') return store.setPicking({idea['id'] as String}, merge: true);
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

/// A note's project, and for one merged across projects the others too: its build works in each.
List<String> projectsOf(Json i) => ['${i['project']}', ...((i['also_projects'] as List?) ?? const []).map((p) => '$p')];
String projectsLabel(Json i) => projectsOf(i).map(projectLabel).join(' + ');

/// A note's state in words; "general" notes are just open or done. A build's real state, from the Mac: "Building"
/// only while it runs (2026-12-23: notes said Building for days after their builds had ended).
String statusLabel(Json n) => n['project'] == general
    ? switch (n['status']) {
        'deployed' || 'done' => 'Done',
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
    : statusLabels[n['status']] ?? '${n['status']}';
List<String> statusesFor(Json n) => n['project'] == general ? const ['idea', 'done', 'dropped'] : statuses;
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

/// When a note was made: the time if today, else "Yesterday", "Monday" or "Dec 12".
String madeLabel(String? iso) {
  final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  if (t == null) return '';
  final now = DateTime.now();
  final days = DateTime.utc(now.year, now.month, now.day).difference(DateTime.utc(t.year, t.month, t.day)).inDays;
  const wd = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const mo = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (days <= 0) return '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
  if (days == 1) return 'Yesterday';
  if (days < 7) return wd[t.weekday - 1];
  return '${mo[t.month - 1]} ${t.day}${t.year != now.year ? ', ${t.year}' : ''}';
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
  const NotesScreen({super.key, required this.store, this.when = 'today', this.tab = 'recent'});

  /// The date filter it opens on. 'any' for the ways in that lead to a list or a due note, not to today's notes.
  final String when;

  /// The view under the filters: recent, lists or projects.
  final String tab;
  final Store store;
  @override
  State<NotesScreen> createState() => _NotesScreenState();
}

class _NotesScreenState extends State<NotesScreen> {
  final _list = ScrollController();
  // The newest notes come first (asked 2026-12-24); the other views and the filters are behind the app bar's button.
  late String _tab = widget.tab; // recent, lists (your priority lists), projects
  bool _allUnsorted = false;
  // Filters (asked 2026-12-23: "an option to filter things … notes i had today … not clear where they are").
  final _q = TextEditingController();
  late String _when = widget.when; // today (on by default), yesterday, week (7 days), month (30 days), any
  String? _proj;
  bool _voice = false;
  bool _datePicked = false;
  /// Today is only what it opens on: unless you picked the date, a search, a project, Voice or picking notes for a
  /// batch looks through every note.
  String get _date => !_datePicked && (widget.store.picking != null || _q.text.trim().isNotEmpty || _proj != null || _voice) ? 'any' : _when;
  bool get _filtering => _q.text.trim().isNotEmpty || _date != 'any' || _proj != null || _voice;

  @override
  void dispose() {
    if (widget.store.picking != null) Future.microtask(() => widget.store.setPicking(null));   // a page under this one may show it too
    _list.dispose();
    _q.dispose();
    super.dispose();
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
      if (_proj != null && !projectsOf(i).contains(_proj)) return false;
      if (_voice && (i['transcript'] == null || '${i['transcript']}'.isEmpty)) return false;
      final at = DateTime.tryParse('${i['created_at'] ?? ''}')?.toLocal();
      if (from != null && (at == null || at.isBefore(from))) return false;
      if (to != null && !at!.isBefore(to)) return false;
      if (q.isNotEmpty && !'${i['title']} ${i['text']} ${projectsLabel(i)}'.toLowerCase().contains(q)) return false;
      return true;
    }).toList()..sort((a, b) => '${b['created_at']}'.compareTo('${a['created_at']}'));
  }

  Widget _filters(BuildContext context, List<Json> all, void Function(VoidCallback) change) {
    final theme = Theme.of(context);
    final projects = {for (final i in all) ...projectsOf(i)}.toList()..sort((a, b) => projectLabel(a).compareTo(projectLabel(b)));
    Widget when(String v, String label) =>
        ChoiceChip(
          label: Text(label),
          selected: _date == v,
          visualDensity: VisualDensity.compact,
          onSelected: (_) => change(() {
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
            onChanged: (_) => change(() {}),
            decoration: InputDecoration(
              isDense: true,
              prefixIcon: const Icon(Icons.search, size: 20),
              hintText: 'Search notes',
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(24)),
              suffixIcon: _q.text.isEmpty ? null : IconButton(icon: const Icon(Icons.close, size: 18), onPressed: () => change(_q.clear)),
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
                onSelected: (v) => change(() => _voice = v),
              ),
              PopupMenuButton<String>(
                tooltip: 'Only one project',
                onSelected: (v) => change(() => _proj = v.isEmpty ? null : v),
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
                  onPressed: () => change(_clearFilters),
                  child: const Text('Clear'),
                ),
            ],
          ),
        ],
      ),
    );
  }

  void _clearFilters() {
    _q.clear();
    _when = 'any';
    _proj = null;
    _voice = false;
  }

  /// The other views and the filters, from the bottom of the screen: the page itself starts with your notes.
  Future<void> _viewAndFilter(BuildContext context, List<Json> all) => showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (c) => StatefulBuilder(
      builder: (c, sheet) {
        void change(VoidCallback f) {
          setState(f);
          sheet(() {});
        }

        return SafeArea(
          child: SingleChildScrollView(
            padding: EdgeInsets.fromLTRB(16, 0, 16, 16 + MediaQuery.viewInsetsOf(c).bottom),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SegmentedButton<String>(
                  segments: [
                    const ButtonSegment(value: 'recent', icon: Icon(Icons.history), label: Text('Recent')),
                    const ButtonSegment(value: 'lists', icon: Icon(Icons.low_priority), label: Text('Priorities')),
                    // Picking notes for a batch ticks notes, not projects.
                    if (widget.store.picking == null) const ButtonSegment(value: 'projects', icon: Icon(Icons.folder_outlined), label: Text('By project')),
                  ],
                  // Nothing is picked while a filter is on, so that any view can be tapped to clear it.
                  selected: _filtering ? const {} : {_tab},
                  emptySelectionAllowed: true,
                  showSelectedIcon: false,
                  onSelectionChanged: (v) {
                    if (v.isEmpty) return;
                    setState(() {
                      _clearFilters(); // a view shows everything; filters are their own list
                      _tab = v.first;
                    });
                    Navigator.pop(c);
                  },
                ),
                _filters(c, all, change),
              ],
            ),
          ),
        );
      },
    ),
  );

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
      if (store.planMerges.isNotEmpty && store.picking == null) ...[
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
        final picking = store.picking != null;   // notes for a batch or a merge: only those that can still be built
        if (picking && _tab == 'projects') _tab = 'recent';
        final merging = store.pickingToMerge;
        final all = store.ideas.values.where((i) => !picking || (merging ? i['status'] == 'idea' : pickable(store, i))).toList();
        final byProject = <String, List<Json>>{};
        for (final i in all) {
          for (final p in projectsOf(i)) {
            byProject.putIfAbsent(p, () => []).add(i);
          }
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
        // The view it opens on leaves out dropped notes, as Recent does; a filter you set shows any state.
        final matching = !_filtering ? const <Json>[] : _matching(all).where((i) => _datePicked || _date != 'today' || i['status'] != 'dropped').toList();
        // Under a filter only today's view keeps what's still arriving or waiting for you: it is what opens first.
        final justToday = _date == 'today' && _proj == null && !_voice && _q.text.trim().isEmpty;
        final waiting = <Widget>[
          if (!picking && (!_filtering || justToday)) ...[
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
            leading: picking ? CloseButton(onPressed: () => stopPicking(context, store)) : null,
            title: Text(!picking ? 'Notes' : merging ? 'Merge notes' : justPicking(context) ? 'Pick notes for a batch' : 'Pick notes'),
            actions: [
              if (!picking) BatchButton(store: store),
              IconButton(
                tooltip: 'View and filter',
                icon: Badge(isLabelVisible: _filtering, smallSize: 8, child: const Icon(Icons.tune)),
                onPressed: () => _viewAndFilter(context, all),
              ),
              ConnectionChip(store: store, home: false),
            ],
          ),
          floatingActionButton: picking ? null : AddFab(store: store),
          bottomNavigationBar: !picking
              ? null
              : justPicking(context)
              ? PickBar(store: store)
              : MergeBar(store: store, orBatch: !merging),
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
                      ...waiting,
                      if (_filtering) ...[
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                '${justToday ? 'Today' : _date == 'yesterday' ? 'Yesterday' : 'Filtered'}: ${matching.length}',
                                style: theme.textTheme.bodySmall,
                              ),
                            ),
                            TextButton(onPressed: () => setState(_clearFilters), child: const Text('Clear')),
                          ],
                        ),
                        for (final i in matching) NoteTile(store: store, idea: i, showProject: true, showMade: true),
                        if (matching.isEmpty && !nothingYet)
                          Padding(
                            padding: const EdgeInsets.all(24),
                            child: Text(
                              !justToday ? 'No notes match.' : 'Nothing noted today yet. Tap Clear to see your other notes.',
                              textAlign: TextAlign.center,
                              style: theme.textTheme.bodyMedium,
                            ),
                          ),
                      ] else ...[
                        if (_tab == 'lists') ..._lists(context, store, all, header),
                        if (_tab == 'recent')
                          for (final i in _matching(all))
                            if (i['status'] != 'dropped') NoteTile(store: store, idea: i, showProject: true, showMade: true),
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

/// Under the list while picking: how many, and Merge. Claude writes one note from them, built as one task. From the
/// Notes page's picking button ([orBatch]) they can be built as a batch instead: each note its own build.
class MergeBar extends StatefulWidget {
  const MergeBar({super.key, required this.store, this.orBatch = false});
  final Store store;
  final bool orBatch;
  @override
  State<MergeBar> createState() => _MergeBarState();
}

class _MergeBarState extends State<MergeBar> {
  bool _busy = false;

  Future<void> _merge(List<String> ids) async {
    final nav = Navigator.of(context), m = ScaffoldMessenger.of(context), store = widget.store;
    setState(() => _busy = true);
    try {
      final idea = await store.mergeNotes(ids);
      m.showSnackBar(const SnackBar(content: Text('Merged into one note. "Unmerge" on it brings them back.')));
      if (!mounted) return;   // they closed the picking meanwhile: leave them where they are
      store.setPicking(null);
      nav.push(MaterialPageRoute(builder: (_) => NoteScreen(store: store, ideaId: idea['id'] as String)));
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(busyError(e, "Couldn't merge"))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final picked = [
      for (final id in widget.store.picking ?? const <String>{})
        if (widget.store.ideas[id]?['status'] == 'idea') widget.store.ideas[id]!,
    ];
    final projects = {for (final i in picked) ...projectsOf(i)}..remove(general);
    final n = picked.length;
    final words = Text(_busy
        ? 'Claude is writing one note from them…'
        : n == 0
            ? (widget.orBatch ? 'Tick notes to merge into one task, or to build each in a batch.' : 'Tick the notes to build together as one task.')
            : n == 1
                ? '1 note picked'
                : projects.length > 1
                    ? '$n notes from ${projects.length} projects'
                    : '$n notes picked');
    final merge = FilledButton.icon(
      onPressed: _busy || n < 2 ? null : () => _merge([for (final i in picked) i['id'] as String]),
      icon: _busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.merge_type, size: 18),
      label: const Text('Merge into one'),
    );
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
        child: widget.orBatch
            ? Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                words,
                const SizedBox(height: 8),
                Wrap(alignment: WrapAlignment.end, spacing: 8, runSpacing: 4, children: [
                  if (!_busy) PrepareButton(store: widget.store, label: 'Prepare batch', kind: BusyKind.tonal),
                  merge,
                ]),
              ])
            : Row(children: [Expanded(child: words), const SizedBox(width: 12), merge]),
      ),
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
  final done = n('deployed') + n('done');
  if (project == general) return n('idea') > 0 ? '${n('idea')} open' : 'Nothing open';
  final parts = [
    if (n('idea') > 0) '${n('idea')} not built',
    if (n('building') > 0) '${n('building')} building',
    if (n('built') > 0) '${n('built')} built, not deployed',
    if (done > 0) '$done done',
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

  bool _shown(Json i) => _filter == 'open'
      ? openStatuses.contains(i['status'])
      : i['status'] == _filter || (widget.project == general && _filter == 'done' && i['status'] == 'deployed');

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.store,
    builder: (context, _) {
      final store = widget.store;
      final ideas = store.ideas.values.where((i) => projectsOf(i).contains(widget.project)).toList();
      final shown = ideas.where(_shown).toList()..sort((a, b) => noteRank(a).compareTo(noteRank(b)));
      final filters = [
        'open',
        ...(widget.project == general ? const ['done', 'dropped'] : statuses.where((s) => s != 'idea')),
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
  const NoteTile({super.key, required this.store, required this.idea, this.showProject = false, this.swipe = true, this.number, this.trailing, this.showMade = false});
  final Store store;
  final Json idea;
  final bool showProject;

  /// Its place in a priority list (shown instead of the urgency dot).
  final int? number;
  final Widget? trailing;

  /// Say when it was made (in lists ordered newest first).
  final bool showMade;

  /// What DevOS found in the code, on its own line under the rest.
  Widget _under(Widget words) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [words, CheckLine(idea)]);

  /// Swipe left to delete it (off when the row sits in a card that swipes as a whole: see [swipeNote]).
  final bool swipe;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final u = idea['urgency'] as String?;
    final status = idea['status'] as String;
    // Picking notes for a batch, on the Notes page: a tap ticks it.
    final pick = store.picking != null && context.findAncestorWidgetOfExactType<NotesScreen>() != null;
    final id = idea['id'] as String;
    final tile = Semantics(
      container: true,
      child: ListTile(
        // its own item for screen readers, not merged into the project card
        contentPadding: EdgeInsets.zero,
        dense: true,
        leading: pick
            ? Checkbox(value: store.picking!.contains(id), onChanged: (_) => pickNote(store, id))
            : number != null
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
        subtitle: _under(Text(
          [
            if (showMade) madeLabel(idea['created_at'] as String?),
            if (showProject) projectsLabel(idea),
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
        )),
        onLongPress: openStatuses.contains(status) && !pick ? () => showPriorityPicker(context, store, idea) : null,
        trailing: pick
            ? null
            : trailing ??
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
        onTap: pick ? () => pickNote(store, id) : () => showNote(context, store, id),
      ),
    );
    return swipe && !pick ? swipeNote(context, store, idea, tile) : tile;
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
