// Threads (2026-12-19): every piece of work the Mac read from your Claude Code sessions, whole: what's open, what you
// put off, what you finished (by day). Each one: where it stands, what's left, the next step, the folder's git state,
// and what to do with it (continue the session, build it, done, later, drop). This morning's brief sits on top.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'brief_screen.dart';
import 'day_screen.dart' show DayCard;
import 'busy.dart';
import 'ideas_screen.dart' show projectLabel;
import 'live_screen.dart' show LiveSessionScreen;
import 'prompts_screen.dart' show ago;
import 'screens.dart' show HomeButton, TaskScreen;
import 'due_screen.dart' show DoneWhy, DueEditor, dueDay, daysUntil;
import 'look.dart';
import 'phone_notes.dart' show WaitingLines, closeSheet, tellSent;
import 'project_picker.dart';
import 'send_key.dart';
import 'files.dart';
import 'checked.dart' show CheckCard, CheckLine, StepCard, checkLine, checkOf;
import 'store.dart';

const _status = {
  'open': ('Open', Icons.radio_button_unchecked),
  'later': ('Later', Icons.schedule),
  'done': ('Done', Icons.check_circle_outline),
  'dropped': ('Dropped', Icons.remove_circle_outline),
};
String threadStatus(Json t) => _status[t['status']]?.$1 ?? '${t['status']}';
IconData threadIcon(Json t) => _status[t['status']]?.$2 ?? Icons.radio_button_unchecked;

/// "main · 2 uncommitted · 3 not pushed", or null when the folder couldn't be read.
String? gitLine(Json? g) {
  if (g == null) return null;
  final changed = (g['changed'] as num?)?.toInt() ?? 0, ahead = (g['ahead'] as num?)?.toInt() ?? 0;
  return [
    if (g['branch'] != null) '${g['branch']}',
    if (changed > 0) '$changed uncommitted',
    if (g['upstream'] != true) 'never pushed' else if (ahead > 0) '$ahead not pushed' else 'pushed',
  ].join(' · ');
}

/// One thread: what it is, and what's left (or when it was finished).
class ThreadRow extends StatelessWidget {
  const ThreadRow({super.key, required this.store, required this.thread, this.showProject = true, this.number});
  final Store store;
  final Json thread;
  final bool showProject;
  final int? number;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final t = thread;
    final done = t['status'] == 'done';
    final building = t['task_id'] != null && const ['running', 'waiting_approval', 'queued', 'paused_offline', 'paused'].contains(store.tasks[t['task_id']]?['status']);
    final what = done ? '${t['done'] ?? ''}' : '${(t['left'] as String?)?.isNotEmpty == true ? t['left'] : t['next'] ?? ''}';
    return Card(
      margin: spaced(context, const EdgeInsets.only(bottom: 8)),
      child: ListTile(
        leading: number != null
            ? CircleAvatar(radius: 14, child: Text('$number', style: const TextStyle(fontSize: 13)))
            : Icon(building ? Icons.build_circle_outlined : threadIcon(t), color: done ? Colors.green : theme.colorScheme.primary),
        title: Text('${t['title']}', maxLines: 2, overflow: TextOverflow.ellipsis),
        subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(
          [
            [
              if (showProject) projectLabel(t['project']),
              if (building) 'building' else if (t['status'] == 'later') 'later',
              if (!done && t['due_at'] != null) '${daysUntil(t['due_at'] as String) < 0 ? 'late, ' : ''}due ${dueDay(t['due_at'] as String?)}${t['due_sure'] == true ? '' : '?'}',
              ago((done ? t['done_at'] : t['last_at']) as String?),
            ].join(' · '),
            // What the check found left replaces what the session said was left.
            if (what.isNotEmpty && checkOf(t)?['state'] != 'partly') what,
          ].join('\n'),
          maxLines: 3,
          overflow: TextOverflow.ellipsis,
        ), CheckLine(t)]),
        isThreeLine: what.isNotEmpty || checkLine(t) != null,
        onTap: () => showThread(context, store, t),
      ),
    );
  }
}

/// Where it stands, what's left, the git state, and what to do with it.
Future<void> showThread(BuildContext context, Store store, Json t) => onMac
    ? Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => Scaffold(
            appBar: AppBar(title: const Text('Thread')),
            body: Builder(builder: (page) => Padding(padding: const EdgeInsets.only(top: 8), child: _ThreadSheet(store: store, thread: t, outer: page))),
          ),
        ),
      )
    : showModalBottomSheet(
        context: context,
        isScrollControlled: true,
        showDragHandle: true,
        builder: (c) => _ThreadSheet(store: store, thread: t, outer: context),
      );

class _ThreadSheet extends StatefulWidget {
  const _ThreadSheet({required this.store, required this.thread, required this.outer});
  final Store store;
  final Json thread;
  final BuildContext outer;
  @override
  State<_ThreadSheet> createState() => _ThreadSheetState();
}

class _ThreadSheetState extends State<_ThreadSheet> {
  Json? _detail;
  String? _gitError;
  String? _project;   // after you moved it

  Future<void> _move(String current) async {
    final m = ScaffoldMessenger.of(widget.outer);
    final to = await pickProject(context, widget.store, current: current, more: widget.store.threads.map((x) => x['project'] as String));
    if (to == null) return;
    try {
      await widget.store.moveThread(widget.thread['id'] as String, to);
      if (mounted) setState(() => _project = to);
      m.showSnackBar(SnackBar(content: Text('Moved to ${projectLabel(to)}. Builds and Continue start there now.')));
    } catch (e) {
      if (!mounted) return;   // said here: a snackbar would be hidden behind this sheet
      await showDialog<void>(
        context: context,
        builder: (c) => AlertDialog(
          title: const Text("Couldn't move it"),
          content: Text(e.toString().replaceFirst('Exception: ', '')),
          actions: [TextButton(onPressed: () => Navigator.pop(c), child: const Text('OK'))],
        ),
      );
    }
  }

  @override
  void initState() {
    super.initState();
    widget.store.threadDetail(widget.thread['id'] as String).then((d) {
      if (mounted) setState(() => _detail = d);
    }).catchError((Object e) {
      if (mounted) setState(() => _gitError = '$e');
    });
  }

  Future<void> _act(String action, String said) async {
    final m = ScaffoldMessenger.of(widget.outer);
    try {
      await widget.store.threadAct(widget.thread['id'] as String, action);
      if (mounted) Navigator.pop(context);
      m.showSnackBar(SnackBar(content: Text(said)));
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    }
  }

  Future<void> _build() async {
    final nav = Navigator.of(widget.outer), m = ScaffoldMessenger.of(widget.outer);
    final id = widget.thread['id'] as String, words = widget.store.draftText('thread:$id/build');
    final go = await showDialog<bool>(
      context: context,
      builder: (d) => SendKey(onSend: () => Navigator.pop(d, true), child: AlertDialog(
        title: const Text('Build it now?'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('A build starts in ${projectLabel(widget.thread['project'])}, told where this stands and what\'s left.'),
          const SizedBox(height: 12),
          WithFiles(
            store: widget.store,
            box: words,
            child: TextField(controller: words, minLines: 1, maxLines: 4, decoration: InputDecoration(hintText: 'Anything to add (optional)', suffixIcon: AttachButton(store: widget.store, box: words))),
          ),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(d, true), child: const Text('Build')),
        ],
      )),
    );
    if (go == false) words.done();   // Cancel; closed any other way, the words stay for next time
    if (go != true || !mounted || !widget.outer.mounted) return words.dispose();
    try {
      final s = widget.store.buildThread(id, instructions: words.all);
      words.done();
      final reply = await tellSent(widget.outer, widget.store, s);
      if (mounted) closeSheet(context);
      if (reply != null) nav.push(MaterialPageRoute(builder: (_) => TaskScreen(store: widget.store, taskId: (reply['task'] as Json)['id'] as String)));
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally {
      words.dispose();
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final t = {...widget.thread, ...?_detail, if (_project != null) 'project': _project};
    final status = t['status'] as String;
    final git = gitLine(t['git'] as Json?);
    Widget section(String head, Object? body) => (body is String && body.isNotEmpty)
        ? Padding(
            padding: const EdgeInsets.only(top: 14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(head, style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
              const SizedBox(height: 4),
              Text(body),
            ]),
          )
        : const SizedBox.shrink();
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('${t['title']}', style: theme.textTheme.titleLarge),
          const SizedBox(height: 4),
          Align(
            alignment: Alignment.centerLeft,
            child: ProjectButton(
              label: projectLabel(t['project']),
              style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.primary),
              onTap: () => _move(t['project'] as String),
            ),
          ),
          Text(
            [
              threadStatus(t),
              if (t['set_by'] == 'you') 'set by you',
              'started ${ago(t['first_at'] as String?)}',
              if (status != 'done') 'last touched ${ago(t['last_at'] as String?)}' else 'done ${ago(t['done_at'] as String?)}',
            ].join(' · '),
            style: theme.textTheme.bodySmall,
          ),
          if (status != 'done' && status != 'dropped') DueEditor(store: widget.store, source: 'thread', id: t['id'] as String, fallback: t),
          if (status == 'done' && t['done_why'] != null) DoneWhy(store: widget.store, source: 'thread', id: t['id'] as String, why: t['done_why'] as String),
          ListenableBuilder(
            listenable: widget.store,
            builder: (_, _) => CheckCard(
              store: widget.store,
              kind: 'thread',
              item: widget.store.threads.where((x) => x['id'] == t['id']).firstOrNull ?? t,
              onDone: () {
                if (mounted) Navigator.pop(context);
              },
            ),
          ),
          if (t['ask'] != null && checkOf(t)?['ask'] == null) ...[
            const SizedBox(height: 12),
            QuestionCard(store: widget.store, thread: t, showThread: false, onAnswered: () {
              if (mounted) Navigator.pop(context);
              ScaffoldMessenger.of(widget.outer).showSnackBar(const SnackBar(content: Text('Thanks: updated')));
            }),
          ],
          section('Done so far', t['done']),
          if (status != 'done' && status != 'dropped') ...[section("What's left", t['left']), section('Next', t['next'])],
          if (t['folder'] != null)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.folder_outlined),
              title: Text('${t['folder']}'),
              subtitle: Text(git ?? (_detail == null && _gitError == null ? 'Reading git…' : 'Git state not available')),
            ),
          if (t['session_id'] != null) ...[
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.forum_outlined),
              title: Text(onMac ? 'Continue the session in DevOS' : 'Continue the session from the phone'),
              subtitle: Text((t['sessions'] as num? ?? 1) > 1 ? 'The latest of ${t['sessions']} sessions on it' : 'See it, then type or talk to carry on'),
              onTap: () {
                Navigator.pop(context);
                Navigator.push(widget.outer, MaterialPageRoute(builder: (_) => LiveSessionScreen(store: widget.store, id: t['session_id'] as String, title: t['title'] as String?)));
              },
            ),
            if (t['resume'] != null)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.terminal),
                title: const Text('Pick it up on the Mac'),
                subtitle: Text('${t['resume']}', style: const TextStyle(fontFamily: 'monospace', fontSize: 12)),
                trailing: const Icon(Icons.copy, size: 18),
                onTap: () {
                  Clipboard.setData(ClipboardData(text: t['resume'] as String));
                  ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied')));
                },
              ),
          ],
          if (t['task_id'] != null)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.build_outlined),
              title: const Text('The build of it'),
              subtitle: Text('${widget.store.tasks[t['task_id']]?['status'] ?? 'started'}'),
              onTap: () => Navigator.push(widget.outer, MaterialPageRoute(builder: (_) => TaskScreen(store: widget.store, taskId: t['task_id'] as String))),
            ),
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, children: [
            if (status == 'open' || status == 'later') ...[
              BusyButton(onPressed: () => _act('done', 'Marked done'), label: const Text('Done')),
              if (t['has_code'] == true) BusyButton.outlined(onPressed: _build, label: const Text('Build it')),
              if (status == 'open') BusyButton.outlined(onPressed: () => _act('later', 'Put off for later'), label: const Text('Later')),
              BusyButton.outlined(onPressed: () => _act('snooze', 'Back tomorrow'), label: const Text('Not today')),
              BusyButton.text(onPressed: () => _act('drop', 'Dropped'), label: const Text('Drop')),
            ] else
              BusyButton.outlined(onPressed: () => _act('open', 'Open again'), label: const Text('Open it again')),
          ]),
        ]),
      ),
    );
  }
}

/// This morning's brief: its picks and a way into the conversation (or a way to have it written now).
class BriefCard extends StatefulWidget {
  const BriefCard({super.key, required this.store});
  final Store store;
  @override
  State<BriefCard> createState() => _BriefCardState();
}

class _BriefCardState extends State<BriefCard> {
  bool _writing = false;

  Future<void> _write() async {
    final nav = Navigator.of(context), m = ScaffoldMessenger.of(context);
    setState(() => _writing = true);
    try {
      final id = await widget.store.makeBrief();
      if (id == null) {
        m.showSnackBar(const SnackBar(content: Text('Nothing open to brief you on.')));
      } else {
        nav.push(MaterialPageRoute(builder: (_) => BriefScreen(store: widget.store, chatId: id)));
      }
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _writing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final b = widget.store.brief;
    final picks = (b?['picks'] as List? ?? const []).cast<Json>();
    // Today's questions still waiting for an answer.
    final asks = (b?['questions'] as List? ?? const []).cast<Json>()
        .where((q) => widget.store.threads.firstWhere((x) => x['id'] == q['id'], orElse: () => q)['ask'] != null)
        .length;
    if (b == null) {
      return Card(
        child: ListTile(
          leading: const Icon(Icons.wb_sunny_outlined),
          title: const Text('Morning brief'),
          subtitle: const Text('Claude writes it each morning at 9: what you finished, what to pick up, what you forgot.'),
          trailing: _writing
              ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
              : TextButton(onPressed: _write, child: const Text('Write now')),
        ),
      );
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(children: [
        Text("Today's picks", style: theme.textTheme.titleMedium),
        Expanded(
          child: Align(
            alignment: Alignment.centerRight,
            child: TextButton.icon(
              icon: const Icon(Icons.forum_outlined, size: 18),
              label: const Text('Open the brief', maxLines: 1, overflow: TextOverflow.ellipsis),
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => BriefScreen(store: widget.store, chatId: b['chat_id'] as String))),
            ),
          ),
        ),
      ]),
      if (asks > 0)
        Card(
          child: ListTile(
            leading: const Icon(Icons.help_outline),
            title: Text('$asks quick question${asks > 1 ? 's' : ''}'),
            subtitle: const Text("Yes or no, so nothing's assumed"),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => BriefScreen(store: widget.store, chatId: b['chat_id'] as String))),
          ),
        ),
      for (final (i, t) in picks.indexed)
        ThreadRow(store: widget.store, thread: widget.store.threads.firstWhere((x) => x['id'] == t['id'], orElse: () => t), number: i + 1),
      if (picks.isEmpty) const Card(child: Padding(padding: EdgeInsets.all(16), child: Text('No picks today: open the brief to see why.'))),
    ]);
  }
}

/// Every thread: open and put off by project, finished by day.
class ThreadsScreen extends StatefulWidget {
  const ThreadsScreen({super.key, required this.store, this.tab = 'open'});
  final Store store;
  final String tab;
  @override
  State<ThreadsScreen> createState() => _ThreadsScreenState();
}

class _ThreadsScreenState extends State<ThreadsScreen> {
  String? _error;
  late String _tab = widget.tab;
  final _expanded = <String>{};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      await widget.store.refreshThreads();
      if (mounted) setState(() => _error = null);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  Future<void> _dropAll(List<Json> stale) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: Text('Drop ${stale.length} threads?'),
        content: const Text("They move out of Open. Nothing else changes; a session that picks one up again brings it back."),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(d, true), child: const Text('Drop them')),
        ],
      ),
    );
    if (ok == true) await widget.store.threadsBulk([for (final t in stale) t['id'] as String], 'drop');
  }

  String _day(String? iso) {
    final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
    if (t == null) return 'Earlier';
    final today = DateUtils.dateOnly(DateTime.now()), d = DateUtils.dateOnly(t);
    final n = today.difference(d).inDays;
    if (n == 0) return 'Today';
    if (n == 1) return 'Yesterday';
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return '${days[t.weekday - 1]} ${t.day} ${months[t.month - 1]}';
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final all = widget.store.threads;
          final of = {for (final s in ['open', 'later', 'done']) s: all.where((t) => t['status'] == s).toList()};
          final shown = of[_tab]!;
          // Open, but untouched for two weeks: kept apart at the bottom, to keep or drop in one go.
          final stale = _tab == 'open' ? shown.where((t) => t['stale'] == true).toList() : <Json>[];
          final groups = <String, List<Json>>{};
          if (_tab == 'done') {
            shown.sort((a, b) => '${b['done_at']}'.compareTo('${a['done_at']}'));
            for (final t in shown) {
              groups.putIfAbsent(_day(t['done_at'] as String?), () => []).add(t);
            }
          } else {
            for (final t in shown.where((t) => !stale.contains(t))) {
              groups.putIfAbsent(t['project'] as String, () => []).add(t);
            }
          }
          final reading = widget.store.threadsReading;
          // Things only you can confirm (published, deployed, replied…), newest work first; not the ones waiting for a keep-or-drop.
          final questions = all.where((t) => t['ask'] != null && t['stale'] != true).toList();
          return Scaffold(
            appBar: AppBar(title: const Text('Threads'), actions: const [HomeButton()]),
            body: RefreshIndicator(
              onRefresh: _load,
              child: ListView(padding: const EdgeInsets.fromLTRB(12, 4, 12, 40), children: [
                BriefCard(store: widget.store),
                DayCard(store: widget.store),
                if (questions.isNotEmpty) ...[
                  Padding(
                    padding: const EdgeInsets.fromLTRB(4, 16, 4, 6),
                    child: Text('Quick questions · ${questions.length}', style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
                  ),
                  for (final t in (_expanded.contains('~asks') ? questions : questions.take(3))) QuestionCard(store: widget.store, thread: t),
                  if (questions.length > 3 && !_expanded.contains('~asks'))
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton(onPressed: () => setState(() => _expanded.add('~asks')), child: Text('All ${questions.length} questions')),
                    ),
                ],
                const SizedBox(height: 12),
                SegmentedButton<String>(
                  showSelectedIcon: false,
                  segments: [
                    ButtonSegment(value: 'open', label: Text('Open ${of['open']!.where((t) => t['stale'] != true).length}')),
                    ButtonSegment(value: 'later', label: Text('Later ${of['later']!.length}')),
                    ButtonSegment(value: 'done', label: Text('Done ${of['done']!.length}')),
                  ],
                  selected: {_tab},
                  onSelectionChanged: (v) => setState(() => _tab = v.first),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
                  child: Text(
                    [
                      switch (_tab) { 'open' => 'Started and not finished, by project.', 'later' => 'What you put off.', _ => 'What you finished in the last two weeks.' },
                      if (reading != null) 'From ${reading['read']} of your Claude Code sessions on the Mac.',
                    ].join(' '),
                    style: theme.textTheme.bodySmall,
                  ),
                ),
                if (_error != null) Padding(padding: const EdgeInsets.all(8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
                if (shown.isEmpty && _error == null)
                  Card(child: Padding(padding: const EdgeInsets.all(20), child: Text(_tab == 'done' ? 'Nothing finished lately.' : 'Nothing here.'))),
                for (final e in groups.entries) ...[
                  Padding(
                    padding: const EdgeInsets.fromLTRB(4, 16, 4, 6),
                    child: Text(_tab == 'done' ? '${e.key} · ${e.value.length}' : '${projectLabel(e.key)} · ${e.value.length}',
                        style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
                  ),
                  for (final t in (_tab == 'done' || _expanded.contains(e.key) ? e.value : e.value.take(4)))
                    ThreadRow(store: widget.store, thread: t, showProject: _tab == 'done'),
                  if (_tab != 'done' && e.value.length > 4 && !_expanded.contains(e.key))
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton(onPressed: () => setState(() => _expanded.add(e.key)), child: Text('Show all ${e.value.length}')),
                    ),
                ],
                if (stale.isNotEmpty) ...[
                  const SizedBox(height: 20),
                  Card(
                    color: theme.colorScheme.surfaceContainerHighest,
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                        Text('Untouched for 2 weeks · ${stale.length}', style: theme.textTheme.titleSmall),
                        const SizedBox(height: 4),
                        Text('Still worth doing? Open one to keep it (Open it again) or drop it; or drop them all.', style: theme.textTheme.bodySmall),
                        Row(children: [
                          TextButton(
                            onPressed: () => setState(() => _expanded.contains('~stale') ? _expanded.remove('~stale') : _expanded.add('~stale')),
                            child: Text(_expanded.contains('~stale') ? 'Hide them' : 'Show them'),
                          ),
                          const Spacer(),
                          BusyButton.text(onPressed: () => _dropAll(stale), label: const Text('Drop all of these')),
                        ]),
                      ]),
                    ),
                  ),
                  if (_expanded.contains('~stale')) for (final t in stale) ThreadRow(store: widget.store, thread: t),
                ],
              ]),
            ),
          );
        },
      );
}

/// A quick question about a thread (asked 2026-12-20: "instead of just assuming … yes or no, or I specify the detail"):
/// Yes (it's finished), Not yet (asked again in a few days), or Something else in your own words.
class QuestionCard extends StatefulWidget {
  const QuestionCard({super.key, required this.store, required this.thread, this.showThread = true, this.onAnswered});
  final Store store;
  final Json thread;
  final bool showThread;
  final VoidCallback? onAnswered;
  @override
  State<QuestionCard> createState() => _QuestionCardState();
}

class _QuestionCardState extends State<QuestionCard> {
  bool _other = false, _busy = false;
  late final _words = widget.store.draftText('thread:${widget.thread['id']}');

  @override
  void dispose() {
    _words.dispose();
    super.dispose();
  }

  Future<void> _answer(String a) async {
    final m = ScaffoldMessenger.of(context);
    setState(() => _busy = true);
    try {
      final s = widget.store.answerThread(widget.thread['id'] as String, a, text: a == 'other' ? _words.all.trim() : '');
      if (a == 'other') _words.done();
      if (mounted) setState(() => _other = false);
      if ((await s.went).reply != null) widget.onAnswered?.call();   // otherwise it says so under the question
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final t = widget.thread;
    final about = Text('${projectLabel(t['project'])} · ${t['title']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall);
    // Answered: say what it did, so the list shows where you stand.
    if (t['ask'] == null && t['answered_at'] != null) {
      final a = t['answer'] as String?;
      final said = a == 'yes'
          ? 'Yes: marked done'
          : a == 'no'
              ? "Not yet: I'll ask again in a few days"
              : 'You said: "$a" · now ${threadStatus(t).toLowerCase()}';
      return Card(
        margin: spaced(context, const EdgeInsets.only(bottom: 8)),
        child: ListTile(
          leading: Icon(a == 'no' ? Icons.schedule : Icons.check_circle_outline, color: a == 'no' ? null : Colors.green),
          title: Text(said, maxLines: 3, overflow: TextOverflow.ellipsis),
          subtitle: widget.showThread ? about : null,
          onTap: () => showThread(context, widget.store, t),
        ),
      );
    }
    if (t['ask'] == null) return const SizedBox.shrink();   // settled meanwhile
    // The code is done and a step is left for them: that step, with the ways to test it.
    if (checkOf(t)?['ask'] != null) {
      return StepCard(store: widget.store, kind: 'thread', id: t['id'] as String, check: checkOf(t)!, about: widget.showThread ? about.data : null,
          onOpen: widget.showThread ? () => showThread(context, widget.store, t) : null, onDone: widget.onAnswered);
    }
    return Card(
      margin: spaced(context, const EdgeInsets.only(bottom: 8)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 12, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('${t['ask']}', style: theme.textTheme.titleMedium),
          if (widget.showThread) ...[const SizedBox(height: 2), about],
          const SizedBox(height: 8),
          if (_busy)
            const Padding(padding: EdgeInsets.all(8), child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))))
          else if (_other)
            Row(children: [
              Expanded(
                child: SendKey(onSend: () => _answer('other'), child: WithFiles(store: widget.store, box: _words, child: TextField(
                  controller: _words,
                  autofocus: true,
                  minLines: 1,
                  maxLines: 4,
                  textCapitalization: TextCapitalization.sentences,
                  decoration: InputDecoration(hintText: 'Where does it stand?', isDense: true, suffixIcon: AttachButton(store: widget.store, box: _words)),
                  onSubmitted: (_) => _answer('other'),
                ))),
              ),
              IconButton(icon: const Icon(Icons.send), tooltip: 'Send', onPressed: () => _answer('other')),
              // Changed your mind: back to Yes / Not yet.
              IconButton(icon: const Icon(Icons.close), tooltip: 'Back to yes or no', onPressed: () => setState(() => _other = false)),
            ])
          else
            Wrap(spacing: 8, children: [
              FilledButton.tonal(onPressed: () => _answer('yes'), child: const Text('Yes')),
              OutlinedButton(onPressed: () => _answer('no'), child: const Text('Not yet')),
              TextButton(onPressed: () => setState(() => _other = true), child: const Text('Something else')),
            ]),
          WaitingLines(store: widget.store, to: 'thread:${t['id']}'),
        ]),
      ),
    );
  }
}
