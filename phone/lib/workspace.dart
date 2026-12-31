// The desktop workspace, laid out like an editor (asked 2026-12-23: "like Cursor"): your projects and a project's
// chats on the left; in the middle a note box (no project is opened by itself, asked 2026-12-28), or the chat, Ask (talk it through, nothing changes) or Agent (Claude Code in the
// project's folder, as in your terminal), with tabs above it for the builds, chats and sessions you have open (tabs.dart);
// on the right your notes (the picked project's), the project's threads and due dates, what changed, and what's running
// everywhere; a terminal in the project's folder at the bottom (⌃`). Over all of it, always, the stats (stats_bar.dart).

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'activities_screen.dart' show ActivityScreen, ActivitiesScreen;
import 'compose.dart' show NoteBox;
import 'ideas_screen.dart' show DoneScreen, addedLabel, byRecent, inDone, lastActive, onList, priorityIcons, projectLabel, statusLabel;
import 'jobs_screen.dart' show investigationQueue;
import 'kept.dart' show Sent;
import 'memo.dart';
import 'phone_notes.dart' show WaitingLines, tellSent;
import 'live_screen.dart' show liveActive, liveStatus;
import 'needs_card.dart';
import 'next_step.dart' show nextStepLine, nextStepOf;
import 'choices.dart' show askerTitle;
import 'diff_comments.dart';
import 'files.dart';
import 'folded.dart';
import 'look.dart';
import 'note_screen.dart' show NoteScreen;
import 'send_key.dart';
import 'notices.dart' show openAsker;
import 'preview_screen.dart';
import 'prompts_screen.dart' show ago;
import 'screens.dart' as screens show statusLabel;
import 'screens.dart' show ApprovalCard, ChangesScreen, taskStatusIcon;
import 'stats_bar.dart';
import 'store.dart';
import 'tabs.dart';
import 'terminal_panel.dart';
import 'threads_screen.dart' show showThread;
import 'waiting.dart' show WaitingBanner, WaitingScreen;
import 'run_status.dart' show ClaudeChip;
import 'windows.dart';

class Workspace extends StatefulWidget {
  const Workspace({super.key, required this.store});
  final Store store;

  @override
  State<Workspace> createState() => WorkspaceState();
}

class WorkspaceState extends State<Workspace> {
  Store get store => widget.store;
  List<Json> _projects = const [];
  String _filter = '';
  /// The project the first tab is for; null: it is the note box.
  String? _home;
  GlobalKey<NavigatorState> _homeNav = GlobalKey();
  late final _tabs = WorkTabs(store);
  final _focus = FocusNode(debugLabel: 'workspace', skipTraversal: true);
  String? _notesKept;
  bool _terminal = false, _right = true;
  double _termHeight = 260;
  final _rightScroll = ScrollController();
  final _needsFold = GlobalKey<_FoldState>();

  /// The tab you're on: `task:ID` (Agent), `note:ID` (Ask), `activity:ID` (an investigation), `live:ID` (a session you
  /// ran on the Mac); null: the first one.
  String? get _open => _tabs.selected;

  /// The project of what's in the middle: the side panels, the terminal and the title follow it.
  String? get _project => _open == null ? _home : _tabs.projectOf(_open!);

  /// Whose notes are listed: the same, except that opening one of them leaves the list as it was.
  String? get _notesProject => _open?.startsWith('note:') == true ? _notesKept : _project;

  @override
  void initState() {
    super.initState();
    _tabs.sync();
    store.addListener(_sync);
    _loadProjects();
    store.refreshSessions().catchError((_) {});
    store.refreshDue().catchError((_) {});
  }

  @override
  void dispose() {
    store.removeListener(_sync);
    _focus.dispose();
    _rightScroll.dispose();
    super.dispose();
  }

  /// A build that started running gets its tab (without taking you off what you're doing).
  void _sync() {
    if (_tabs.sync() && mounted) setState(() {});
  }

  /// From the stats: the side panel at its top, with "Needs you" unfolded.
  Future<void> _showNeeds() async {
    setState(() => _right = true);
    await WidgetsBinding.instance.endOfFrame;
    if (_rightScroll.hasClients) _rightScroll.jumpTo(0);
    await WidgetsBinding.instance.endOfFrame;
    _needsFold.currentState?.open();
  }

  Future<void> _loadProjects() async {
    try {
      final l = await store.projectsToPick();
      if (!mounted) return;
      setState(() => _projects = l);
    } catch (_) {}
  }

  // ---- what the shell's shortcuts call ----
  void toggleTerminal() => setState(() => _terminal = !_terminal);
  void newChat() {
    if (_project == null && _open == null) return;   // the note box is there already
    _goHome(_project);
  }

  /// Back to how it starts: the note box. Tabs stay open.
  void home() {
    if (_home == null && _open == null) return;
    _goHome(null);
  }

  void closeTab() {
    if (_open != null) _close(_open!);
  }

  /// ⌃Tab and ⌃⇧Tab.
  void nextTab(int by) => _show(_tabs.along(by));

  // ---- moving between tabs ----
  /// Everything that changes which tab is in front goes through here.
  void _move(VoidCallback change) {
    if (_open?.startsWith('note:') != true) _notesKept = _project;
    setState(change);
    // Keys go to what's in front now, not to the page that was, and the shortcuts keep working.
    _focus.requestFocus();
  }

  void _show(String? key) => _move(() => _tabs.selected = key);

  void _close(String key) => _open == key ? _move(() => _tabs.close(key)) : setState(() => _tabs.close(key));

  /// The first tab, for [project]. Kept as it was if that's what it showed already: a rebuild would end a recording.
  void _goHome(String? project) => _move(() {
        if (project != _home) {
          _home = project;
          _homeNav = GlobalKey();
        } else {
          _homeNav.currentState?.popUntil((r) => r.isFirst);
        }
        _tabs.selected = null;
      });

  Json? _projectNamed(String? name) => _projects.where((p) => p['name'] == name).firstOrNull;
  Json? get _proj => _projectNamed(_project);
  bool get _hasCode => _proj?['folder'] != null;

  void _pickProject(String name) {
    if (name == _home && _open == null) return;
    _goHome(name);
  }

  /// Picked in a list: its tab, on its own page (not on a diff left open above it).
  void _select(String key, {String? project}) =>
      _move(() => _tabs.open(key, project: project).nav.currentState?.popUntil((r) => r.isFirst));

  /// A build, conversation or session opened from inside a tab gets (or goes to) a tab of its own. From a tab you've
  /// left since (something slow that finished), its tab is made but you stay where you are.
  bool _take(WorkTab? from, Widget page, bool replacing) {
    final key = tabKeyOf(page);
    if (key == null) return false;
    final front = _tabs.tab(_open), left = from != front;
    _move(() {
      replacing && from != null
          ? _tabs.replace(from, key, page)
          : _tabs.open(key, page: page).nav.currentState?.popUntil((r) => r.isFirst);
      if (left) _tabs.selected = front?.key;
    });
    return true;
  }

  GlobalKey<NavigatorState> get _nav => _tabs.tab(_open)?.nav ?? _homeNav;

  /// Push a page into the middle (a thread, a diff), above what's in front; Back returns to it.
  void _push(Widget page) => _nav.currentState?.push(MaterialPageRoute(builder: (_) => page));
  BuildContext? get _centerContext => _nav.currentContext;

  /// The built notes, off the list on the right: in the middle too.
  void _openDone(String? project) {
    _nav.currentState?.popUntil((r) => r.isFirst);
    _push(DoneScreen(store: store, project: project));
  }

  // ---- projects, most recently used first ----
  Map<String, String> _lastUsed() {
    final m = <String, String>{};
    void see(Object? p, Object? at) {
      if (p is! String || at is! String) return;
      if ((m[p] ?? '').compareTo(at) < 0) m[p] = at;
    }
    for (final t in store.tasks.values) {
      see(t['project'], t['updated_at'] ?? t['created_at']);
    }
    for (final s in store.recentSessions ?? const <Json>[]) {
      see(s['project'], s['last_at']);
    }
    for (final i in store.ideas.values) {
      if (i['chat_id'] != null) see(i['project'], i['touched_at']);
    }
    return m;
  }

  List<Json> _sorted() {
    final last = _lastUsed();
    final l = _projects.where((p) => p['kind'] != 'general').toList()
      ..sort((a, b) {
        final x = last[a['name']] ?? '', y = last[b['name']] ?? '';
        return x != y ? y.compareTo(x) : (a['name'] as String).compareTo(b['name'] as String);
      });
    return l;
  }

  // ---- a project's chats: Agent sessions, Ask conversations, and Claude Code sessions you ran on the Mac ----
  List<_Chat> _chats(String p) {
    final rows = <_Chat>[
      for (final t in store.tasks.values.where((t) => t['project'] == p && (t['done_at'] == null || _open == 'task:${t['id']}')))
        _Chat('task:${t['id']}', plainFiles(t['prompt'] as String? ?? 'Task'), (t['updated_at'] ?? t['created_at']) as String?,
            taskStatusIcon(t['status'] as String), 'Agent · ${screens.statusLabel(t)}'),
      for (final i in store.ideas.values.where((i) => i['project'] == p && i['chat_id'] != null && (i['status'] != 'done' || _open == 'note:${i['id']}')))
        _Chat('note:${i['id']}', i['title'] as String? ?? 'Conversation', i['touched_at'] as String?, const Icon(Icons.forum_outlined, size: 18), 'Ask'),
      for (final s in (store.recentSessions ?? const <Json>[]).where((s) => s['project'] == p))
        _Chat('live:${s['id']}', (s['title'] ?? s['last'] ?? 'Session') as String, s['last_at'] as String?,
            Icon(Icons.terminal, size: 18, color: liveActive(s) ? Colors.green : null),
            'Claude Code${liveActive(s) || s['status'] == 'replied' ? ' · ${liveStatus(s['status']).toLowerCase()}' : ''}'
                '${s['where'] == 'Editor' ? ' in Cursor' : ' in Terminal'}'),
    ]..sort((a, b) => (b.at ?? '').compareTo(a.at ?? ''));
    return rows;
  }

  /// The first tab and each one you've looked at, all kept as you left them; only the one in front is live.
  Widget _center() {
    final home = _home;
    final Widget first = home == null
        ? NoteBox(store: store)
        : _NewChat(
            key: ValueKey('new-$home'),
            store: store,
            project: home,
            folder: _projectNamed(home)?['folder'] as String?,
            canAgent: _projectNamed(home)?['folder'] != null,
            // Sent, then off to another tab before Claude answered: it's in the chats, and you stay where you are.
            onStarted: (open) {
              if (_open == null) _select(open, project: home);
            },
          );
    final current = _tabs.tab(_open);
    current?.seen = true;
    Widget place(Key key, bool front, Widget child) =>
        TickerMode(key: key, enabled: front, child: ExcludeFocus(excluding: !front, child: child));
    return IndexedStack(
      index: current == null ? 0 : 1 + _tabs.tabs.indexOf(current),
      sizing: StackFit.expand,
      children: [
        place(
          const ValueKey('first'),
          current == null,
          TabNavigator(key: _homeNav, take: (page, replacing) => _take(null, page, replacing), onGenerateRoute: (_) => MaterialPageRoute(builder: (_) => first)),
        ),
        for (final t in _tabs.tabs)
          place(
            ObjectKey(t),
            t == current,
            !t.seen
                ? const SizedBox.shrink()
                : TabNavigator(
                    key: t.nav,
                    take: (page, replacing) => _take(t, page, replacing),
                    onEmpty: () => _close(t.key),
                    onGenerateRoute: (_) => MaterialPageRoute(builder: (_) => t.page(store)),
                  ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final p = _project;
          final panes = Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            SizedBox(width: 264, child: _left(theme)),
            const VerticalDivider(width: 1),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                _toolbar(theme),
                const Divider(height: 1),
                WaitingBanner(store: store, open: () => _push(WaitingScreen(store: store))),
                if (_tabs.tabs.isNotEmpty) ...[
                  TabStrip(
                    tabs: _tabs,
                    first: _home == null ? 'New note' : 'New chat',
                    firstIcon: _home == null ? Icons.edit_note : Icons.add_comment_outlined,
                    onPick: _show,
                    onClose: _close,
                  ),
                  const Divider(height: 1),
                ],
                Expanded(key: const ValueKey('middle'), child: _center()),
                if (_terminal && p != null) ...[
                  MouseRegion(
                    cursor: SystemMouseCursors.resizeRow,
                    child: GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onVerticalDragUpdate: (d) => setState(() => _termHeight = (_termHeight - d.delta.dy).clamp(120, 640)),
                      child: Container(height: 5, color: theme.colorScheme.outlineVariant),
                    ),
                  ),
                  SizedBox(
                    height: _termHeight,
                    child: TerminalPanel(key: ValueKey('term-$p'), store: store, project: p, onClose: () => setState(() => _terminal = false)),
                  ),
                ],
              ]),
            ),
            if (_right) ...[
              const VerticalDivider(width: 1),
              SizedBox(width: 340, child: _rightPanel(theme)),
            ],
          ]);
          return Focus(
            focusNode: _focus,
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              StatsBar(store: store, open: _push, onNeeds: _showNeeds),
              const Divider(height: 1),
              Expanded(child: panes),
            ]),
          );
        },
      );

  Widget _toolbar(ThemeData theme) {
    final folder = (_proj?['folder'] as String?)?.replaceFirst(RegExp(r'^/Users/[^/]+'), '~');
    return SizedBox(
      height: 44,
      child: Row(children: [
        const SizedBox(width: 16),
        Flexible(child: Text(_project != null ? projectLabel(_project) : _open == null ? 'New note' : '', style: theme.textTheme.titleSmall, overflow: TextOverflow.ellipsis)),
        if (folder != null) ...[
          const SizedBox(width: 10),
          Flexible(child: Text(folder, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline), overflow: TextOverflow.ellipsis)),
        ],
        const Spacer(),
        IconButton(tooltip: 'New chat (⌘L)', icon: const Icon(Icons.add_comment_outlined, size: 20), onPressed: _project == null ? null : newChat),
        IconButton(
          tooltip: _hasCode ? "Preview: this project's web app" : 'No folder for this project on the Mac',
          icon: const Icon(Icons.web, size: 20),
          onPressed: _hasCode ? () => _push(PreviewScreen(store: store, project: _project)) : null,
        ),
        IconButton(
          tooltip: _hasCode ? 'Terminal in this folder (⌃`)' : 'No folder for this project on the Mac',
          isSelected: _terminal,
          icon: const Icon(Icons.terminal, size: 20),
          onPressed: _hasCode ? toggleTerminal : null,
        ),
        IconButton(
          tooltip: _right ? 'Hide the side panel' : 'Show the side panel',
          isSelected: _right,
          icon: const Icon(Icons.view_sidebar_outlined, size: 20),
          onPressed: () => setState(() => _right = !_right),
        ),
        const SizedBox(width: 6),
      ]),
    );
  }

  // ---- left: projects, then the picked project's chats ----
  Widget _left(ThemeData theme) {
    final f = _filter.toLowerCase();
    final projects = _sorted().where((p) => f.isEmpty || '${p['name']} ${p['folder'] ?? ''}'.toLowerCase().contains(f)).toList();
    final chats = _project == null ? const <_Chat>[] : _chats(_project!);
    return ColoredBox(
      color: theme.colorScheme.surfaceContainerLow,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 6),
          child: TextField(
            decoration: const InputDecoration(isDense: true, prefixIcon: Icon(Icons.search, size: 18), hintText: 'Projects', contentPadding: EdgeInsets.symmetric(vertical: 8)),
            onChanged: (v) => setState(() => _filter = v),
          ),
        ),
        _Head('PROJECTS', trailing: IconButton(tooltip: 'Reload the list', iconSize: 16, visualDensity: VisualDensity.compact, icon: const Icon(Icons.refresh), onPressed: _loadProjects)),
        Expanded(
          flex: 4,
          child: ListView(padding: const EdgeInsets.only(bottom: 8), children: [
            for (final p in projects)
              _Row(
                selected: p['name'] == _project,
                leading: Icon(
                  p['kind'] == 'ideas' ? Icons.lightbulb_outline : p['kind'] == 'sessions' ? Icons.terminal : Icons.folder_outlined,
                  size: 18,
                ),
                title: p['name'] as String,
                sub: (p['folder'] as String?)?.replaceFirst(RegExp(r'^/Users/[^/]+'), '~'),
                onTap: () => _pickProject(p['name'] as String),
              ),
          ]),
        ),
        const Divider(height: 1),
        _Head(
          _project == null ? 'CHATS' : 'CHATS · ${projectLabel(_project)}',
          trailing: IconButton(tooltip: 'New chat (⌘L)', iconSize: 16, visualDensity: VisualDensity.compact, icon: const Icon(Icons.add), onPressed: _project == null ? null : newChat),
        ),
        Expanded(
          flex: 5,
          child: chats.isEmpty
              ? Padding(padding: const EdgeInsets.all(16), child: Text(_project == null ? 'Pick a project to see its chats.' : 'No chats in this project yet.', style: theme.textTheme.bodySmall))
              : ListView(padding: const EdgeInsets.only(bottom: 8), children: [
                  for (final c in chats.take(60))
                    _Row(
                      selected: c.key == _open,
                      leading: SizedBox(width: 18, child: c.icon),
                      title: c.title,
                      sub: '${c.sub} · ${ago(c.at)}',
                      onTap: () => _select(c.key),
                    ),
                ]),
        ),
      ]),
    );
  }

  // ---- right: notes, this project, changes, running everywhere ----
  Widget _rightPanel(ThemeData theme) {
    final p = _project, np = _notesProject;
    final needs = store.openNeeds, approvals = store.pending();
    final stuck = store.sortedTasks.where((t) => t['status'] == 'needs_you').toList();
    final threads = p == null ? const <Json>[] : store.threads.where((t) => t['project'] == p && t['status'] == 'open').toList();
    // Every open note, or the picked project's.
    final notes = store.ideas.values.where((i) => (np == null || i['project'] == np) && (i['due'] == true || onList(i))).toList();
    // Written, but not a note yet: being sorted, or waiting for your pick (2026-12-30: DevOS closed before the pick, and the
    // note was nowhere here).
    final unfiled = store.inboxItems.where((i) => _unfiled.containsKey(i['status']) && (np == null || _guess(i) == np)).toList();
    // In one list, the most recent on top whatever it is (asked 2026-12-30): neither those nor due reminders are moved up.
    final rows = [...unfiled, ...notes]..sort(byRecent);
    final waitsHere = {for (final i in unfiled) i['id']};
    final doneNotes = store.ideas.values.where((i) => (np == null || i['project'] == np) && inDone(i)).length;
    final due = p == null ? const <Json>[] : ((store.due?['items'] as List?) ?? const []).cast<Json>().where((i) => i['project'] == p).toList();
    final running = store.sortedTasks.where((t) => runningStatuses.contains(t['status'])).toList();
    final investigating = store.activities.values.where((a) => a['investigate'] == 'running').toList(), inLine = investigationQueue(store);
    final openTask = _open != null && _open!.startsWith('task:') ? store.tasks[_open!.substring(5)] : null;
    final taskStates = store.tasks.values.where((t) => t['project'] == p).map((t) => '${t['id']}${t['status']}').join();
    final needCount = needs.length + approvals.length + stuck.length;
    return ListView(controller: _rightScroll, padding: const EdgeInsets.only(bottom: 24), children: [
      // Only while something waits for your tap, folded to one line: the notes are what's here (asked 2026-12-28).
      if (needCount > 0) _Fold(
        key: _needsFold,
        title: 'Needs you',
        count: needCount,
        folded: true,
        children: [
          for (final n in needs)
            NeedCard(
              key: ValueKey('ws-need-${n['id']}'),
              store: store,
              need: n,
              header: _OpenLine('${n['project'] ?? 'a task'} · Claude needs you', () => _select('task:${n['task_id']}', project: n['project'] as String?)),
            ),
          for (final a in approvals)
            ApprovalCard(
              key: ValueKey('ws-approval-${a['id']}'),
              store: store,
              approval: a,
              header: _OpenLine(
                  askerTitle(store, a),
                  () => a['idea_id'] != null
                      ? _select('note:${a['idea_id']}', project: a['project'] as String?)
                      : a['chat_id'] != null
                          ? openAsker(Navigator.of(context), store, a)
                          : _select('task:${a['task_id']}', project: (a['project'] ?? store.tasks[a['task_id']]?['project']) as String?)),
            ),
          for (final t in stuck)
            _Line(Icons.report, plainFiles(t['prompt'] as String), '${t['project']} · ${screens.statusLabel(t)}', () => _select('task:${t['id']}', project: t['project'] as String?)),
        ],
      ),
      _Fold(
        title: 'Notes',
        count: rows.length,
        children: [
          Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: WaitingLines(store: store, to: 'notes')),
          if (rows.isEmpty) const _Quiet('No open notes.'),
          for (final i in rows)
            if (waitsHere.contains(i['id'])) _Line(
              i['source'] == 'voice' ? Icons.mic_none : Icons.edit_note,
              '${i['text'] ?? ''}'.trim().isEmpty ? 'Voice memo' : (i['text'] as String).trim(),
              [
                if (_guess(i) case final p? when np == null) projectLabel(p),
                if (i['status'] == 'new' && i['error'] != null) 'needs a look' else _unfiled[i['status']]!,
                addedLabel(i['created_at'] as String?),
              ].where((x) => x.isNotEmpty).join(' · '),
              () => _push(NoteScreen(store: store, inboxId: i['id'] as String)),
            )
            else _Line(
              i['due'] == true ? Icons.notifications_active_outlined : priorityIcons[i['priority']] ?? Icons.notes,
              i['title'] as String? ?? 'Note',
              [
                if (np == null) projectLabel(i['project']),
                if (nextStepOf(i) case final n?) nextStepLine(n) else if (i['due'] == true) 'reminder' else if (i['status'] != 'idea') statusLabel(i),
                if (addedLabel(lastActive(i)) case final at when at.isNotEmpty) at,
              ].join(' · '),
              () => _select('note:${i['id']}'),
            ),
          if (doneNotes > 0) _Line(Icons.task_alt, 'Done', '$doneNotes built', () => _openDone(np)),
        ],
      ),
      if (p != null)
        _Fold(
          title: projectLabel(p),
          count: threads.length,
          children: [
            const _Sub('Threads'),
            if (threads.isEmpty) const _Quiet('No open threads.'),
            for (final t in threads.take(12))
              _Line(Icons.account_tree_outlined, t['title'] as String, (t['left_text'] ?? t['next_step'] ?? '') as String, () {
                final c = _centerContext;
                if (c != null) showThread(c, store, t);
              }),
            FoldedSection(
              key: ValueKey('ws-due-$p'),
              total: due.length,
              limit: FoldedSection.firstDue,
              builder: (open) => [
                const _Sub('Due'),
                if (due.isEmpty) const _Quiet('Nothing due.'),
                for (final d in open ? due : due.take(FoldedSection.firstDue))
                  _Line(Icons.alarm, d['title'] as String, _dueWord((d['days'] as num).toInt()), null, late: (d['days'] as num) < 0),
              ],
            ),
          ],
        ),
      if (p != null)
        _Changes(
          key: ValueKey('changes-$p-${openTask?['worktree'] != null ? openTask!['id'] : 'folder'}'),
          store: store,
          project: p,
          task: openTask?['worktree'] != null ? openTask : null,
          version: taskStates,
          hasCode: _hasCode,
          open: _push,
        ),
      _Fold(
        title: 'Running everywhere',
        count: running.length + store.liveSessions.where(liveActive).length + investigating.length + inLine.length,
        trailing: AllInWindowsButton(store: store, small: true),
        children: [
          if (running.isEmpty && !store.liveSessions.any(liveActive) && investigating.isEmpty && inLine.isEmpty) const _Quiet('Nothing running.'),
          for (final a in investigating)
            _Line(Icons.manage_search, 'Investigating: ${a['title']}', '${a['project']} · answers in its conversation', () => _push(ActivityScreen(store: store, id: a['id'] as String)), window: 'activity:${a['id']}'),
          if (inLine.isNotEmpty)
            _Line(Icons.hourglass_top, '${inLine.length} investigation${inLine.length == 1 ? '' : 's'} in line', 'next: ${inLine.first['title']}',
                () => _push(ActivitiesScreen(store: store))),
          for (final t in running)
            _Line(Icons.play_circle_outline, plainFiles(t['prompt'] as String), '${t['project']} · ${screens.statusLabel(t)}', () => _select('task:${t['id']}', project: t['project'] as String?),
                window: 'task:${t['id']}'),
          for (final l in store.liveSessions.where(liveActive))
            _Line(Icons.terminal, (l['title'] ?? l['last'] ?? 'Session') as String, '${l['project'] ?? ''} · ${liveStatus(l['status'])}',
                () => _select('live:${l['id']}', project: l['project'] as String?), window: 'live:${l['id']}'),
        ],
      ),
    ]);
  }

  /// Where what you wrote is, before it's a note.
  static const _unfiled = {'recording': 'recording…', 'transcribing': 'turning speech into text…', 'routing': 'being sorted…', 'new': 'waiting for your pick', 'note': 'waiting for your pick'};
  /// The project DevOS thinks it's about; null while it doesn't know.
  static String? _guess(Json item) => item['suggestion'] is String ? Store.decode(item['suggestion'] as String)['project'] as String? : null;

  static String _dueWord(int days) => days < 0
      ? '${-days} day${days == -1 ? '' : 's'} late'
      : days == 0
          ? 'today'
          : days == 1
              ? 'tomorrow'
              : 'in $days days';
}

class _Chat {
  _Chat(this.key, this.title, this.at, this.icon, this.sub);
  final String key, title, sub;
  final String? at;
  final Widget icon;
}

/// A new chat in the project: Ask (talk it through; nothing is changed) or Agent (Claude Code in the folder).
class _NewChat extends StatefulWidget {
  const _NewChat({
    super.key,
    required this.store,
    required this.project,
    required this.folder,
    required this.canAgent,
    required this.onStarted,
  });
  final Store store;
  final String project;
  final String? folder;
  final bool canAgent;   // the project has code: Claude can build it
  final void Function(String open) onStarted;

  @override
  State<_NewChat> createState() => _NewChatState();
}

class _NewChatState extends State<_NewChat> {
  late final _text = widget.store.draftText('new-chat:${widget.project}');   // kept as you type
  late final _rec = MemoRecorder(widget.store);
  bool _busy = false, _recording = false, _hearing = false;
  Json _pick = const {};   // the model and effort for this chat

  @override
  void dispose() {
    // Left while recording: what you said still ends up in the box, there when you come back.
    _rec.recording ? _heard().whenComplete(_rec.dispose).ignore() : _rec.dispose();
    _text.dispose();
    super.dispose();
  }

  Future<String?> _heard() async {
    final store = widget.store, box = _text, path = await _rec.stop();
    if (mounted) {
      setState(() {
        _recording = false;
        _hearing = path != null;
      });
    }
    return path == null ? null : dictate(store, path, () => box, cut: _rec.cut);
  }

  /// Say it instead of typing (asked 2026-12-23: "an option for an audio memo on the Claude chat on the PC"): click to
  /// record, click again (or ⌘⇧D) to stop; the Mac turns it into words in the box, to read over and send.
  Future<void> _mic() async {
    final m = ScaffoldMessenger.of(context);
    if (_hearing) return;
    try {
      if (_recording) {
        final said = await _heard();
        if (said != null) m.showSnackBar(SnackBar(content: Text(said)));
        return;
      }
      if (!await _rec.hasPermission()) throw Exception('DevOS needs the microphone: allow it in System Settings → Privacy & Security → Microphone.');
      await _rec.start();
      if (!mounted) return _rec.cancel();
      setState(() => _recording = true);
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _hearing = false);
    }
  }

  Future<void> _send() async {
    final words = _text.all.trim(), p = widget.project;
    if (words.isEmpty || _busy) return;
    final m = ScaffoldMessenger.of(context);
    try {
      // No Ask/Agent switch (asked 2026-12-23): Claude answers a question, and starts the build when told to build.
      final Sent s = widget.store.chatSay(null, words, project: p, pick: _pick);
      _pick = const {};   // the next new chat starts from the default
      _text.done();
      setState(() => _busy = true);
      final reply = await tellSent(context, widget.store, s);
      final note = (reply?['chat'] as Json?)?['idea_id'] as String?;
      if (note != null && mounted) widget.onStarted('note:$note');
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final p = widget.project;
    final folder = widget.folder?.replaceFirst(RegExp(r'^/Users/[^/]+'), '~');
    return Scaffold(
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 720),
          child: ListView(shrinkWrap: true, padding: const EdgeInsets.all(28), children: [
            Text('New chat in ${projectLabel(p)}', style: theme.textTheme.headlineSmall),
            const SizedBox(height: 16),
            Text(
              widget.canAgent
                  ? 'Ask anything, or tell Claude what to build or fix: it answers, or starts the build itself. It works as at your Mac, in ${folder ?? 'the project'}; deploys and pushes ask you first.'
                  : 'Ask anything about ${projectLabel(p)}. This project has no code on this Mac, so nothing is built from here.',
              style: theme.textTheme.bodySmall,
            ),
            const SizedBox(height: 14),
            SendKey(onSend: _busy || _recording || _hearing ? null : _send, child: CallbackShortcuts(
              bindings: {
                const SingleActivator(LogicalKeyboardKey.keyD, meta: true, shift: true): _mic,
              },
              child: WithFiles(store: widget.store, box: _text, child: TextField(
                controller: _text,
                autofocus: true,
                enabled: !_busy,
                minLines: 4,
                maxLines: 12,
                decoration: InputDecoration(
                  hintText: _recording
                      ? 'Listening… click stop (or ⌘⇧D) when done'
                      : _hearing
                          ? 'Turning it into text…'
                          : 'Ask, or say what to build…',
                  border: OutlineInputBorder(borderRadius: rounded(context, 14)),
                  contentPadding: const EdgeInsets.all(16),
                  suffixIcon: AttachButton(store: widget.store, box: _text, enabled: !_busy),
                ),
              )),
            )),
            WaitingLines(store: widget.store, to: 'new-chat'),
            const SizedBox(height: 10),
            Row(children: [
              ClaudeChip(store: widget.store, chat: true, project: p, draft: _pick, onDraft: (x) => setState(() => _pick = x)),
              const SizedBox(width: 10),
              Text('⇧↵ to send · ⌘⇧D to talk', style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline)),
              const Spacer(),
              IconButton(
                tooltip: _recording ? 'Stop and turn it into text (⌘⇧D)' : 'Say it (⌘⇧D)',
                onPressed: _busy || _hearing ? null : _mic,
                style: _recording ? IconButton.styleFrom(backgroundColor: theme.colorScheme.errorContainer) : null,
                icon: _hearing
                    ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                    : Icon(_recording ? Icons.stop : Icons.mic_none),
              ),
              const SizedBox(width: 6),
              FilledButton.icon(
                onPressed: _busy || _recording || _hearing ? null : _send,
                icon: _busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.send),
                label: const Text('Send'),
              ),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// What changed: for a build in its own copy, its branch; otherwise what's uncommitted in the project's folder.
class _Changes extends StatefulWidget {
  const _Changes({super.key, required this.store, required this.project, required this.task, required this.version, required this.hasCode, required this.open});
  final Store store;
  final String project;
  final Json? task;
  final String version;
  final bool hasCode;
  final void Function(Widget) open;

  @override
  State<_Changes> createState() => _ChangesState();
}

class _ChangesState extends State<_Changes> {
  Json? _data;
  String? _error;
  bool _loading = false;
  String _view = 'auto';   // after line comments: what changed since them, or everything

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(_Changes old) {
    super.didUpdateWidget(old);
    if (old.version != widget.version) _load();   // a task here started, stopped or finished: look again
  }

  Future<void> _load() async {
    if (!widget.hasCode) return;
    setState(() => _loading = true);
    try {
      final d = widget.task != null
          ? await widget.store.changes(widget.task!['id'] as String, view: _view)
          : await widget.store.projectChanges(widget.project);
      if (mounted) setState(() => (_data = d, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final files = ((_data?['files'] as List?) ?? const []).cast<Json>();
    final t = widget.task;
    return _Fold(
      title: 'Changes',
      count: files.length,
      trailing: IconButton(
        tooltip: 'Look again',
        iconSize: 16,
        visualDensity: VisualDensity.compact,
        icon: _loading ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.refresh),
        onPressed: _load,
      ),
      children: [
        if (!widget.hasCode)
          const _Quiet('This project has no folder on the Mac.')
        else if (_error != null)
          _Quiet(_error!)
        else if (_data != null) ...[
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 12, 4),
            child: Text(
              t != null
                  ? 'This build, on its branch ${_data!['branch']} (${_data!['commits']} commit${_data!['commits'] == 1 ? '' : 's'})'
                  : [
                      'Uncommitted in your folder',
                      if (_data!['branch'] != null) 'on ${_data!['branch']}',
                      if ((_data!['unpushed'] as num?) != null && _data!['unpushed'] != 0) '${_data!['unpushed']} commit(s) not pushed',
                    ].join(' · '),
              style: theme.textTheme.bodySmall,
            ),
          ),
          if (t != null && _data!['comments_sent'] != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 12, 4),
              child: SinceChoice(changes: _data!, onView: (v) {
                _view = v;
                _load();
              }),
            ),
          if (files.isEmpty) _Quiet(_data!['since_comments'] == true ? 'Nothing changed since your comments.' : 'Nothing changed.'),
          for (final f in files.take(60))
            InkWell(
              onTap: f['secret'] == true
                  ? null
                  : () => widget.open(_DiffPage(file: f, store: widget.store, taskId: takesComments(t) ? t!['id'] as String : null)),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 5),
                child: Row(children: [
                  SizedBox(
                    width: 16,
                    child: Text('${f['status']}',
                        style: theme.textTheme.labelMedium?.copyWith(
                            color: f['status'] == 'A' ? Colors.green : f['status'] == 'D' ? Colors.red : Colors.orange, fontWeight: FontWeight.bold)),
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text('${f['path']}${f['secret'] == true ? ' (secret: not shown)' : ''}',
                        style: theme.textTheme.bodySmall, maxLines: 1, overflow: TextOverflow.ellipsis),
                  ),
                  if (t != null)
                    ListenableBuilder(
                      listenable: widget.store.diffComments,
                      builder: (context, _) {
                        final n = widget.store.diffComments.of(t['id'] as String).where((c) => c.path == f['path']).length;
                        return n == 0
                            ? const SizedBox.shrink()
                            : Padding(
                                padding: const EdgeInsets.only(right: 6),
                                child: Row(mainAxisSize: MainAxisSize.min, children: [
                                  const Icon(Icons.mode_comment_outlined, size: 13),
                                  const SizedBox(width: 2),
                                  Text('$n', style: theme.textTheme.labelSmall),
                                ]),
                              );
                      },
                    ),
                  if (f['additions'] != null) Text('+${f['additions']}', style: theme.textTheme.labelSmall?.copyWith(color: Colors.green)),
                  if ((f['deletions'] ?? 0) != 0) ...[
                    const SizedBox(width: 4),
                    Text('−${f['deletions']}', style: theme.textTheme.labelSmall?.copyWith(color: Colors.red)),
                  ],
                ]),
              ),
            ),
          if (t != null) SendCommentsBar(store: widget.store, taskId: t['id'] as String),
          if (t != null)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(
                onPressed: () => widget.open(ChangesScreen(store: widget.store, taskId: t['id'] as String)),
                child: const Text('Review, merge or discard'),
              ),
            ),
        ],
      ],
    );
  }
}

/// One file's diff, in the middle.
class _DiffPage extends StatelessWidget {
  const _DiffPage({required this.file, required this.store, required this.taskId});
  final Json file;
  final Store store;
  /// Null: uncommitted work in your folder, or a build that takes no line comments.
  final String? taskId;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final lines = parseDiff(file['patch'] as String? ?? '');
    const mono = TextStyle(fontFamily: 'Menlo', fontSize: 12.5, height: 1.4);
    Widget paint(DiffLine d) {
      final l = d.raw;
      final color = l.startsWith('@@')
          ? theme.colorScheme.primary.withValues(alpha: 0.12)
          : l.startsWith('+')
              ? Colors.green.withValues(alpha: 0.14)
              : l.startsWith('-')
                  ? Colors.red.withValues(alpha: 0.14)
                  : null;
      return Container(width: double.infinity, color: color, padding: const EdgeInsets.symmetric(horizontal: 14), child: Text(l, style: mono));
    }

    return Scaffold(
      appBar: AppBar(title: Text('${file['path']}', style: theme.textTheme.titleSmall)),
      body: Column(children: [
        Expanded(
          child: SelectionArea(
            child: ListenableBuilder(
              listenable: store.diffComments,
              builder: (context, _) {
                final rows = [
                  ...commentableLines(context, store: store, taskId: taskId, path: file['path'] as String, lines: lines, paint: paint),
                  if ((file['truncated_lines'] ?? 0) > 0) Padding(padding: const EdgeInsets.all(12), child: Text('… ${file['truncated_lines']} more lines not shown')),
                ];
                return ListView.builder(padding: const EdgeInsets.symmetric(vertical: 8), itemCount: rows.length, itemBuilder: (context, i) => rows[i]);
              },
            ),
          ),
        ),
        if (taskId != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: SendCommentsBar(store: store, taskId: taskId!, onSent: () {
              if (context.mounted) Navigator.of(context).pop();
            }),
          ),
      ]),
    );
  }
}

// ---- small pieces ----

class _Head extends StatelessWidget {
  const _Head(this.text, {this.trailing});
  final String text;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 6, 6, 2),
        child: Row(children: [
          Expanded(
            child: Text(text,
                style: Theme.of(context).textTheme.labelSmall?.copyWith(letterSpacing: 0.8, color: Theme.of(context).colorScheme.outline),
                overflow: TextOverflow.ellipsis),
          ),
          ?trailing,
        ]),
      );
}

class _Row extends StatelessWidget {
  const _Row({required this.selected, required this.leading, required this.title, this.sub, required this.onTap});
  final bool selected;
  final Widget leading;
  final String title;
  final String? sub;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
      child: Material(
        color: selected ? theme.colorScheme.secondaryContainer : Colors.transparent,
        borderRadius: rounded(context, 8),
        child: InkWell(
          borderRadius: rounded(context, 8),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            child: Row(children: [
              leading,
              const SizedBox(width: 10),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyMedium?.copyWith(fontWeight: selected ? FontWeight.w600 : null)),
                  if (sub != null && sub!.isNotEmpty)
                    Text(sub!, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline)),
                ]),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}

/// A section of the side panel that folds away.
class _Fold extends StatefulWidget {
  const _Fold({super.key, required this.title, required this.children, this.count = 0, this.trailing, this.folded = false});
  final String title;
  final List<Widget> children;
  final int count;
  final Widget? trailing;
  final bool folded;   // starts closed

  @override
  State<_Fold> createState() => _FoldState();
}

class _FoldState extends State<_Fold> {
  late bool _open = !widget.folded;
  void open() => setState(() => _open = true);

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      InkWell(
        onTap: () => setState(() => _open = !_open),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(10, 10, 6, 6),
          child: Row(children: [
            Icon(_open ? Icons.expand_more : Icons.chevron_right, size: 18),
            const SizedBox(width: 4),
            Expanded(
              child: Row(children: [
                Flexible(child: Text(widget.title.toUpperCase(), overflow: TextOverflow.ellipsis, style: theme.textTheme.labelMedium?.copyWith(letterSpacing: 0.8))),
                if (widget.count > 0) ...[const SizedBox(width: 8), Badge(label: Text('${widget.count}'))],
              ]),
            ),
            ?widget.trailing,
          ]),
        ),
      ),
      if (_open) ...widget.children,
      const Divider(height: 12),
    ]);
  }
}

class _Sub extends StatelessWidget {
  const _Sub(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 2),
        child: Text(text, style: Theme.of(context).textTheme.labelMedium?.copyWith(color: Theme.of(context).colorScheme.primary)),
      );
}

class _Quiet extends StatelessWidget {
  const _Quiet(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 2, 16, 6),
        child: Text(text, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Theme.of(context).colorScheme.outline)),
      );
}

class _Line extends StatelessWidget {
  const _Line(this.icon, this.title, this.sub, this.onTap, {this.late = false, this.window});
  final IconData icon;
  final String title, sub;
  final VoidCallback? onTap;
  final bool late;
  final String? window;   // it can open in a window of its own (windows.dart)

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 5),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(padding: const EdgeInsets.only(top: 2), child: Icon(icon, size: 16, color: theme.colorScheme.onSurfaceVariant)),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyMedium),
              if (sub.isNotEmpty)
                Text(sub, maxLines: 2, overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.bodySmall?.copyWith(color: late ? Colors.red : theme.colorScheme.outline)),
            ]),
          ),
          if (window != null) OwnWindowButton(window!, small: true),
        ]),
      ),
    );
  }
}

class _OpenLine extends StatelessWidget {
  const _OpenLine(this.text, this.onTap);
  final String text;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => InkWell(
        onTap: onTap,
        child: Row(children: [
          Expanded(child: Text(text, style: Theme.of(context).textTheme.labelLarge, overflow: TextOverflow.ellipsis)),
          const Icon(Icons.chevron_right, size: 18),
        ]),
      );
}
