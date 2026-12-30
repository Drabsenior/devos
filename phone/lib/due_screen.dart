import 'package:flutter/material.dart';

import 'activities_screen.dart' show ActivityScreen;
import 'busy.dart';
import 'folded.dart';
import 'ideas_screen.dart' show addedText, projectLabel;
import 'inbox_screen.dart' show showError;
import 'note_screen.dart' show showNote;
import 'reminders_screen.dart' show RemindersScreen;
import 'store.dart';
import 'checked.dart' show CheckLine;
import 'threads_screen.dart' show showThread;

/// Due and overdue (asked 2026-12-22): one list across threads, notes and CRM activities. A date DevOS found in your
/// words ("closes Jan 10", "by Friday") waits for your word: Right, No deadline, or Change date. Your own date stands.
/// CRM deadlines come from the CRM and are changed there. What DevOS finds already in a project's main code leaves the
/// list, and is shown under it with why (ADR 0032).
const _days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/// "Tue 24 Dec" for "2026-12-24" (the year too when it isn't this one).
String dueDay(String? d) {
  final t = d == null ? null : DateTime.tryParse(d);
  if (t == null) return '';
  return '${_days[t.weekday - 1]} ${t.day} ${_months[t.month - 1]}${t.year != DateTime.now().year ? ' ${t.year}' : ''}';
}

String dueWhen(int days) => days < -1
    ? '${-days} days late'
    : days == -1
    ? '1 day late'
    : days == 0
    ? 'Today'
    : days == 1
    ? 'Tomorrow'
    : 'in $days days';

Color? dueColor(int days) => days < 0 ? Colors.red.shade400 : days == 0 ? Colors.orange.shade700 : null;

/// Days from today to a YYYY-MM-DD date (negative: late).
int daysUntil(String d) {
  final t = DateTime.tryParse(d);
  if (t == null) return 0;
  final n = DateTime.now();
  return DateTime(t.year, t.month, t.day).difference(DateTime(n.year, n.month, n.day)).inDays;
}

String _ymd(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

Future<String?> pickDueDate(BuildContext context, String? current) async {
  final now = DateTime.now();
  final first = now.subtract(const Duration(days: 365)), last = now.add(const Duration(days: 730));
  var init = (current == null ? null : DateTime.tryParse(current)) ?? now.add(const Duration(days: 1));
  if (init.isBefore(first) || init.isAfter(last)) init = now;
  final d = await showDatePicker(context: context, initialDate: init, firstDate: first, lastDate: last, helpText: 'Due by');
  return d == null ? null : _ymd(d);
}

IconData _icon(String? source) => switch (source) {
  'thread' => Icons.alt_route,
  'note' => Icons.sticky_note_2_outlined,
  _ => Icons.work_outline,
};

/// Open what a due item is: the thread's sheet, the note, or the activity.
Future<void> openDue(BuildContext context, Store store, Json i) async {
  switch (i['source']) {
    case 'thread':
      final t = store.threads.where((x) => x['id'] == i['id']).firstOrNull;
      try {
        final th = t ?? await store.threadDetail(i['id'] as String);
        if (context.mounted) await showThread(context, store, th);
      } catch (e) {
        if (context.mounted) showError(context, e);
      }
    case 'note' when i['kind'] == 'reminder':
      Navigator.push(context, MaterialPageRoute(builder: (_) => RemindersScreen(store: store)));
    case 'note':
      showNote(context, store, i['id'] as String);
    default:
      Navigator.push(context, MaterialPageRoute(builder: (_) => ActivityScreen(store: store, id: i['id'] as String)));
  }
}

/// Right / Change date / No deadline for a thread's or a note's date (or "Add a due date" when it has none).
class DueButtons extends StatelessWidget {
  const DueButtons({super.key, required this.store, required this.source, required this.id, required this.due, required this.sure});
  final Store store;
  final String source, id;
  final String? due;
  final bool sure;

  @override
  Widget build(BuildContext context) {
    Future<void> pick() async {
      final d = await pickDueDate(context, due);
      if (d != null) await store.answerDue(source, id, 'date', date: d);
    }

    if (due == null) return BusyButton.text(onPressed: pick, icon: Icons.event, label: const Text('Add a due date'));
    return Wrap(spacing: 4, children: [
      if (!sure) BusyButton.tonal(onPressed: () => store.answerDue(source, id, 'yes'), label: const Text('Right')),
      BusyButton.text(onPressed: pick, label: const Text('Change date')),
      BusyButton.text(onPressed: () => store.answerDue(source, id, 'no'), label: const Text('No deadline')),
    ]);
  }
}

/// Why DevOS marked something done (it looked in the main code), and the way to say it isn't.
class DoneWhy extends StatelessWidget {
  const DoneWhy({super.key, required this.store, required this.source, required this.id, required this.why});
  final Store store;
  final String source, id, why;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Padding(
        padding: const EdgeInsets.only(top: 8),
        child: Text('Found done in the code: $why', style: theme.textTheme.bodySmall),
      ),
      BusyButton.text(onPressed: () => store.notDone(source, id), icon: Icons.undo, label: const Text('Not done')),
    ]);
  }
}

/// What DevOS marked done in the last two weeks: each with why, and "Not done".
class DoneByCheck extends StatelessWidget {
  const DoneByCheck({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final done = (store.due?['checked'] as List? ?? const []).cast<Json>();
    if (done.isEmpty) return const SizedBox.shrink();
    return Theme(
      data: theme.copyWith(dividerColor: Colors.transparent),
      child: ExpansionTile(
        tilePadding: const EdgeInsets.symmetric(horizontal: 4),
        childrenPadding: const EdgeInsets.symmetric(horizontal: 4),
        expandedCrossAxisAlignment: CrossAxisAlignment.start,
        initiallyExpanded: done.length <= 5,
        title: Text('Found done in the code · ${done.length}', style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
        children: [
          for (final i in done) ...[
            ListTile(
              contentPadding: EdgeInsets.zero,
              dense: true,
              leading: Icon(Icons.check_circle_outline, color: theme.colorScheme.primary),
              minLeadingWidth: 20,
              title: Text('${i['title']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyLarge),
              subtitle: Text('${i['kind'] == 'reminder' ? 'Reminder' : projectLabel(i['project'])} · ${i['why']}'),
              onTap: () => openDue(context, store, i),
            ),
            Padding(
              padding: const EdgeInsets.only(left: 36, bottom: 4),
              child: BusyButton.text(onPressed: () => store.notDone(i['source'] as String, i['id'] as String), icon: Icons.undo, label: const Text('Not done')),
            ),
          ],
        ],
      ),
    );
  }
}

/// One due item: what, where, when; and the three buttons while a date found in your words waits for your word.
class DueRow extends StatelessWidget {
  const DueRow({super.key, required this.store, required this.item});
  final Store store;
  final Json item;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final days = (item['days'] as num).toInt();
    final sure = item['sure'] == true;
    final what = '${item['what'] ?? ''}';
    // A note says when it was added (a thread or a CRM activity isn't something you added here).
    final added = item['source'] == 'note' ? addedText((store.ideas[item['id']] ?? store.reminders[item['id']])?['created_at'] as String?) : '';
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      ListTile(
        contentPadding: EdgeInsets.zero,
        dense: true,
        leading: Icon(_icon(item['source'] as String?), color: theme.colorScheme.primary),
        minLeadingWidth: 20,
        title: Text(what.isNotEmpty ? what : '${item['title']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyLarge),
        subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(
            [
              item['kind'] == 'reminder' ? 'Reminder' : projectLabel(item['project']),
              if (added.isNotEmpty) added,
              if (what.isNotEmpty) '${item['title']}',
              '${dueDay(item['due'] as String?)}${sure ? '' : ' (found in your words)'}',
            ].join(' · '),
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
          ),
          CheckLine(item),
        ]),
        trailing: Text(dueWhen(days), style: theme.textTheme.labelLarge?.copyWith(color: dueColor(days))),
        onTap: () => openDue(context, store, item),
      ),
      if (!sure && item['source'] != 'activity')
        Padding(
          padding: const EdgeInsets.only(left: 36, bottom: 4),
          child: DueButtons(store: store, source: item['source'] as String, id: item['id'] as String, due: item['due'] as String?, sure: false),
        ),
    ]);
  }
}

/// A thread's or a note's due date, on its own page: the date and whose it is, with its buttons.
class DueEditor extends StatelessWidget {
  const DueEditor({super.key, required this.store, required this.source, required this.id, required this.fallback});
  final Store store;
  final String source, id;
  final Json fallback;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: store,
    builder: (context, _) {
      final theme = Theme.of(context);
      final live = (source == 'thread' ? store.threads.where((x) => x['id'] == id).firstOrNull : store.ideas[id]) ?? fallback;
      final due = live['due_at'] as String?;
      final sure = live['due_sure'] == true;
      final what = '${live['due_text'] ?? ''}';
      if (due == null) {
        return Align(alignment: Alignment.centerLeft, child: DueButtons(store: store, source: source, id: id, due: null, sure: true));
      }
      final days = daysUntil(due);
      return Padding(
        padding: const EdgeInsets.only(top: 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(Icons.event, size: 18, color: dueColor(days) ?? theme.colorScheme.primary),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                'Due ${dueDay(due)} · ${dueWhen(days).toLowerCase()}${what.isNotEmpty ? ' · $what' : ''}${sure ? '' : '\nFound in your words: is that right?'}',
                style: theme.textTheme.bodyMedium,
              ),
            ),
          ]),
          DueButtons(store: store, source: source, id: id, due: due, sure: sure),
        ]),
      );
    },
  );
}

/// Late, today, tomorrow and this week, on Home. Nothing when nothing's due within a week.
class DueCard extends StatelessWidget {
  const DueCard({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final items = (store.due?['items'] as List? ?? const []).cast<Json>().where((i) => (i['days'] as num) <= 7).toList();
    if (items.isEmpty) return const SizedBox.shrink();
    final crmLate = items.where((i) => i['source'] == 'activity' && (i['days'] as num) < 0).length;
    final urgent = items.where((i) => !(i['source'] == 'activity' && (i['days'] as num) < 0) && (i['days'] as num) <= 1).toList();
    final late = items.where((i) => (i['days'] as num) < 0).length, today = items.where((i) => i['days'] == 0).length;
    final week = items.where((i) => (i['days'] as num) > 0).length;
    void all() => Navigator.push(context, MaterialPageRoute(builder: (_) => DueScreen(store: store)));
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 10, 8, 6),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            Icon(Icons.alarm, size: 18, color: late > 0 ? Colors.red.shade400 : theme.colorScheme.primary),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                ['Due', if (late > 0) '$late late', if (today > 0) '$today today', if (week > 0) '$week this week'].join(' · '),
                style: theme.textTheme.titleSmall,
              ),
            ),
            TextButton(onPressed: all, child: const Text('All')),
          ]),
          FoldedSection(
            total: urgent.length,
            limit: FoldedSection.firstDue,
            builder: (open) => [for (final i in open ? urgent : urgent.take(FoldedSection.firstDue)) DueRow(store: store, item: i)],
          ),
          if (crmLate > 0)
            ListTile(
              contentPadding: EdgeInsets.zero,
              dense: true,
              leading: Icon(Icons.work_outline, color: Colors.red.shade400),
              minLeadingWidth: 20,
              title: Text('$crmLate CRM ${crmLate == 1 ? 'activity' : 'activities'} past the deadline'),
              trailing: const Icon(Icons.chevron_right),
              onTap: all,
            ),
          if (urgent.isEmpty && crmLate == 0)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text('Nothing late, today or tomorrow. ${items.length} due later this week.', style: theme.textTheme.bodySmall),
            ),
        ]),
      ),
    );
  }
}

class DueScreen extends StatefulWidget {
  const DueScreen({super.key, required this.store});
  final Store store;
  @override
  State<DueScreen> createState() => _DueScreenState();
}

class _DueScreenState extends State<DueScreen> {
  @override
  void initState() {
    super.initState();
    widget.store.refreshDue().catchError((_) {});
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.store,
    builder: (context, _) {
      final theme = Theme.of(context);
      final store = widget.store;
      final items = (store.due?['items'] as List? ?? const []).cast<Json>();
      // Built, waiting for you to merge: not work still to do. And how many DevOS is looking at before listing them.
      final review = (store.due?['review'] as List? ?? const []).cast<Json>();
      final checking = (store.due?['checking'] as num?)?.toInt() ?? 0;
      int d(Json i) => (i['days'] as num).toInt();
      final unsure = items.where((i) => i['sure'] != true).length;
      Widget header(String t, int n, [Color? c]) => Padding(
        padding: const EdgeInsets.fromLTRB(4, 16, 4, 2),
        child: Text('$t · $n', style: theme.textTheme.titleSmall?.copyWith(color: c ?? theme.colorScheme.primary)),
      );
      List<Widget> group(String t, List<Json> xs, [Color? c]) {
        if (xs.isEmpty) return const [];
        final crm = xs.where((i) => i['source'] == 'activity').toList();
        final mine = xs.where((i) => i['source'] != 'activity').toList();
        // Many CRM ones together fold into one row of their own (they have their own page).
        final grouped = crm.length > 3;
        final rows = [...mine, if (!grouped) ...crm];
        return [
          FoldedSection(
            key: ValueKey('due-$t'),
            total: rows.length,
            limit: FoldedSection.firstDue,
            builder: (open) => [
              header(t, xs.length, c),
              for (final i in open ? rows : rows.take(FoldedSection.firstDue)) DueRow(store: store, item: i),
            ],
          ),
          if (grouped)
            Theme(
              data: theme.copyWith(dividerColor: Colors.transparent),
              child: ExpansionTile(
                tilePadding: EdgeInsets.zero,
                leading: Icon(Icons.work_outline, color: theme.colorScheme.primary),
                title: Text('${crm.length} CRM activities'),
                children: [for (final i in crm) DueRow(store: store, item: i)],
              ),
            ),
        ];
      }

      return Scaffold(
        appBar: AppBar(title: const Text('Due')),
        body: RefreshIndicator(
          onRefresh: store.refreshDue,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 32),
            children: [
              if (unsure > 0)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Text(
                    '$unsure date${unsure == 1 ? ' was' : 's were'} found in your words. Check ${unsure == 1 ? 'it' : 'them'}: Right, Change date or No deadline.',
                    style: theme.textTheme.bodySmall,
                  ),
                ),
              ...group('Late', items.where((i) => d(i) < 0).toList(), Colors.red.shade400),
              ...group('Today', items.where((i) => d(i) == 0).toList(), Colors.orange.shade700),
              ...group('Tomorrow', items.where((i) => d(i) == 1).toList()),
              ...group('This week', items.where((i) => d(i) > 1 && d(i) <= 7).toList()),
              ...group('Later', items.where((i) => d(i) > 7).toList()),
              ...group('Built, waiting for your review', review),
              if (checking > 0)
                Padding(
                  padding: const EdgeInsets.fromLTRB(4, 16, 4, 0),
                  child: Text('DevOS is checking $checking more: ${checking == 1 ? 'it shows' : 'they show'} here only if not done yet.', style: theme.textTheme.bodySmall),
                ),
              if (items.isEmpty && review.isEmpty && checking == 0)
                Padding(
                  padding: const EdgeInsets.all(24),
                  child: Text(
                    (store.due?['checked'] as List?)?.isNotEmpty ?? false
                        ? 'Nothing is due.'
                        : 'Nothing has a due date yet. DevOS finds dates in your sessions and notes ("by Friday", "closes Jan 10") and asks you to check them. You can add one on any thread or note.',
                    style: theme.textTheme.bodyMedium,
                    textAlign: TextAlign.center,
                  ),
                ),
              DoneByCheck(store: store),
            ],
          ),
        ),
      );
    },
  );
}
