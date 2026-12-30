// The desktop workspace, laid out like an editor (asked 2026-12-23: "like Cursor"): your projects and a project's
// chats on the left; the chat in the middle, Ask (talk it through, nothing changes) or Agent (Claude Code in the
// project's folder, as in your terminal); on the right what needs you, the project's threads, notes and due dates, what
// changed, and what's running everywhere; a terminal in the project's folder at the bottom (⌃`).

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'activities_screen.dart' show ActivityScreen, ActivitiesScreen;
import 'ideas_screen.dart' show openStatuses, priorityIcons, projectLabel;
import 'jobs_screen.dart' show investigationQueue;
import 'kept.dart' show Sent;
import 'memo.dart';
import 'phone_notes.dart' show WaitingLines, tellSent;
import 'live_screen.dart' show LiveSessionScreen, liveActive, liveStatus;
import 'needs_card.dart';
import 'choices.dart' show askerTitle;
import 'diff_comments.dart';
import 'folded.dart';
import 'notices.dart' show openAsker;
import 'note_screen.dart' show NoteScreen;
import 'prompts_screen.dart' show ago;
import 'screens.dart' show TaskScreen, ApprovalCard, ChangesScreen, taskStatusIcon, statusLabel;
import 'store.dart';
import 'terminal_panel.dart';
import 'threads_screen.dart' show showThread;
import 'usage_screen.dart' show usageColor;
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
  String? _project;
  /// The chat in the middle: `task:ID` (Agent), `note:ID` (Ask), `live:ID` (a session you ran on the Mac); null: a new chat.
  String? _open;
  GlobalKey<NavigatorState> _nav = GlobalKey();
  bool _terminal = false, _right = true;
  double _termHeight = 260;

  @override
  void initState() {
    super.initState();
    _loadProjects();
    store.refreshSessions().catchError((_) {});
    store.refreshDue().catchError((_) {});
  }

  Future<void> _loadProjects() async {
    try {
      final l = await store.projectsToPick();
      if (!mounted) return;
      setState(() {
        _projects = l;
        if (_project == null) {
          _project = _sorted().firstOrNull?['name'] as String?;
          _nav = GlobalKey();   // the middle was built before the projects came: build it again for this one
        }
      });
    } catch (_) {}
  }

  // ---- what the shell's shortcuts call ----
  void toggleTerminal() => setState(() => _terminal = !_terminal);
  void newChat() => _select(null);

  Json? get _proj => _projects.where((p) => p['name'] == _project).firstOrNull;
  bool get _hasCode => _proj?['folder'] != null;

  void _pickProject(String name) {
    if (name == _project) return;
    setState(() {
      _project = name;
      _open = null;
      _nav = GlobalKey();
    });
  }

  void _select(String? open, {String? project}) => setState(() {
        if (project != null && project != _project) _project = project;
        _open = open;
        _nav = GlobalKey();
      });

  /// Push a page into the middle (a thread, a note, a diff), above the chat; Back returns to it.
  void _push(Widget page) => _nav.currentState?.push(MaterialPageRoute(builder: (_) => page));
  BuildContext? get _centerContext => _nav.currentContext;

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
      for (final t in store.tasks.values.where((t) => t['project'] == p))
        _Chat('task:${t['id']}', t['prompt'] as String? ?? 'Task', (t['updated_at'] ?? t['created_at']) as String?,
            taskStatusIcon(t['status'] as String), 'Agent · ${statusLabel(t)}'),
      for (final i in store.ideas.values.where((i) => i['project'] == p && i['chat_id'] != null))
        _Chat('note:${i['id']}', i['title'] as String? ?? 'Conversation', i['touched_at'] as String?, const Icon(Icons.forum_outlined, size: 18), 'Ask'),
      for (final s in (store.recentSessions ?? const <Json>[]).where((s) => s['project'] == p))
        _Chat('live:${s['id']}', (s['title'] ?? s['last'] ?? 'Session') as String, s['last_at'] as String?,
            Icon(Icons.terminal, size: 18, color: liveActive(s) ? Colors.green : null),
            'Claude Code${liveActive(s) || s['status'] == 'replied' ? ' · ${liveStatus(s['status']).toLowerCase()}' : ''}'
                '${s['where'] == 'Editor' ? ' in Cursor' : ' in Terminal'}'),
    ]..sort((a, b) => (b.at ?? '').compareTo(a.at ?? ''));
    return rows;
  }

  Widget _center() {
    final o = _open;
    final Widget page = o == null
        ? _NewChat(
            key: ValueKey('new-$_project'),
            store: store,
            project: _project,
            folder: _proj?['folder'] as String?,
            canAgent: _hasCode,
            onStarted: (open) => _select(open),
          )
        : o.startsWith('task:')
            ? TaskScreen(store: store, taskId: o.substring(5))
            : o.startsWith('note:')
                ? NoteScreen(store: store, ideaId: o.substring(5))
                : LiveSessionScreen(store: store, id: o.substring(5));
    return Navigator(key: _nav, onGenerateRoute: (_) => MaterialPageRoute(builder: (_) => page));
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final p = _project;
          return Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            SizedBox(width: 264, child: _left(theme)),
            const VerticalDivider(width: 1),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                _toolbar(theme),
                const Divider(height: 1),
                Expanded(child: _center()),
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
        },
      );

  Widget _toolbar(ThemeData theme) {
    final folder = (_proj?['folder'] as String?)?.replaceFirst(RegExp(r'^/Users/[^/]+'), '~');
    return SizedBox(
      height: 44,
      child: Row(children: [
        const SizedBox(width: 16),
        Flexible(child: Text(_project == null ? 'Pick a project' : projectLabel(_project), style: theme.textTheme.titleSmall, overflow: TextOverflow.ellipsis)),
        if (folder != null) ...[
          const SizedBox(width: 10),
          Flexible(child: Text(folder, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline), overflow: TextOverflow.ellipsis)),
        ],
        const Spacer(),
        IconButton(tooltip: 'New chat (⌘L)', icon: const Icon(Icons.add_comment_outlined, size: 20), onPressed: _project == null ? null : newChat),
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
              ? Padding(padding: const EdgeInsets.all(16), child: Text('No chats in this project yet.', style: theme.textTheme.bodySmall))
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

  // ---- right: needs you, this project, changes, running everywhere ----
  Widget _rightPanel(ThemeData theme) {
    final p = _project;
    final needs = store.openNeeds, approvals = store.pending();
    final stuck = store.tasks.values.where((t) => t['status'] == 'needs_you').toList();
    final reminders = store.ideas.values.where((i) => i['due'] == true).toList();
    final threads = p == null ? const <Json>[] : store.threads.where((t) => t['project'] == p && t['status'] == 'open').toList();
    final notes = p == null
        ? const <Json>[]
        : (store.ideas.values.where((i) => i['project'] == p && openStatuses.contains(i['status'])).toList()
          ..sort((a, b) => _prio(a).compareTo(_prio(b))));
    final due = p == null ? const <Json>[] : ((store.due?['items'] as List?) ?? const []).cast<Json>().where((i) => i['project'] == p).toList();
    final running = store.tasks.values.where((t) => const {'running', 'waiting_approval', 'waiting_you', 'paused_offline'}.contains(t['status'])).toList();
    final investigating = store.activities.values.where((a) => a['investigate'] == 'running').toList(), inLine = investigationQueue(store);
    final ws = (store.usage?['windows'] as List?)?.cast<Json>() ?? const [];
    Json? w(String n) => ws.where((x) => x['window'] == n).firstOrNull;
    final openTask = _open != null && _open!.startsWith('task:') ? store.tasks[_open!.substring(5)] : null;
    final taskStates = store.tasks.values.where((t) => t['project'] == p).map((t) => '${t['id']}${t['status']}').join();
    final needCount = needs.length + approvals.length + stuck.length + reminders.length;
    return ListView(padding: const EdgeInsets.only(bottom: 24), children: [
      _Fold(
        title: 'Needs you',
        count: needCount,
        children: [
          if (needCount == 0) const _Quiet('Nothing needs you right now.'),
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
            _Line(Icons.report, t['prompt'] as String, '${t['project']} · ${statusLabel(t)}', () => _select('task:${t['id']}', project: t['project'] as String?)),
          for (final i in reminders)
            _Line(Icons.notifications_active_outlined, i['title'] as String, '${projectLabel(i['project'])} · reminder',
                () => _select('note:${i['id']}', project: i['project'] as String?)),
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
            const _Sub('Notes'),
            if (notes.isEmpty) const _Quiet('No open notes.'),
            for (final i in notes.take(12))
              _Line(priorityIcons[i['priority']] ?? Icons.notes, i['title'] as String,
                  [if (i['priority'] != null) '${i['priority']}', if (i['due'] == true) 'reminder'].join(' · '), () => _push(NoteScreen(store: store, ideaId: i['id'] as String))),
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
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 6),
            child: Wrap(spacing: 6, runSpacing: 6, children: [
              for (final (label, key) in const [('Session', 'five_hour'), ('Week', 'seven_day')])
                Chip(
                  visualDensity: VisualDensity.compact,
                  avatar: Icon(Icons.speed, size: 16, color: usageColor(w(key)?['utilization'] as num?, context)),
                  label: Text('$label ${(w(key)?['utilization'] as num?)?.round() ?? '–'}%'),
                ),
            ]),
          ),
          if (running.isEmpty && !store.liveSessions.any(liveActive) && investigating.isEmpty && inLine.isEmpty) const _Quiet('Nothing running.'),
          for (final a in investigating)
            _Line(Icons.manage_search, 'Investigating: ${a['title']}', '${a['project']} · answers in its conversation', () => _push(ActivityScreen(store: store, id: a['id'] as String)), window: 'activity:${a['id']}'),
          if (inLine.isNotEmpty)
            _Line(Icons.hourglass_top, '${inLine.length} investigation${inLine.length == 1 ? '' : 's'} in line', 'next: ${inLine.first['title']}',
                () => _push(ActivitiesScreen(store: store))),
          for (final t in running)
            _Line(Icons.play_circle_outline, t['prompt'] as String, '${t['project']} · ${statusLabel(t)}', () => _select('task:${t['id']}', project: t['project'] as String?),
                window: 'task:${t['id']}'),
          for (final l in store.liveSessions.where(liveActive))
            _Line(Icons.terminal, (l['title'] ?? l['last'] ?? 'Session') as String, '${l['project'] ?? ''} · ${liveStatus(l['status'])}',
                () => _select('live:${l['id']}', project: l['project'] as String?), window: 'live:${l['id']}'),
        ],
      ),
    ]);
  }

  static int _prio(Json i) => switch (i['priority']) { 'today' => 0, 'next' => 1, 'planning' => 2, _ => 3 };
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
  final String? project, folder;
  final bool canAgent;   // the project has code: Claude can build it
  final void Function(String open) onStarted;

  @override
  State<_NewChat> createState() => _NewChatState();
}

class _NewChatState extends State<_NewChat> {
  late final _text = widget.store.draftText('new-chat:${widget.project ?? ''}');   // kept as you type
  late final _rec = MemoRecorder(widget.store);
  bool _busy = false, _recording = false, _hearing = false;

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
    return path == null ? null : dictate(store, path, box);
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
    final words = _text.text.trim(), p = widget.project;
    if (words.isEmpty || p == null || _busy) return;
    final m = ScaffoldMessenger.of(context);
    try {
      // No Ask/Agent switch (asked 2026-12-23): Claude answers a question, and starts the build when told to build.
      final Sent s = widget.store.chatSay(null, words, project: p);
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
            Text(p == null ? 'Pick a project on the left' : 'New chat in ${projectLabel(p)}', style: theme.textTheme.headlineSmall),
            const SizedBox(height: 16),
            Text(
              widget.canAgent
                  ? 'Ask anything, or tell Claude what to build or fix: it answers, or starts the build itself. It works as at your Mac, in ${folder ?? 'the project'}; deploys and pushes ask you first.'
                  : 'Ask anything about ${projectLabel(p ?? '')}. This project has no code on this Mac, so nothing is built from here.',
              style: theme.textTheme.bodySmall,
            ),
            const SizedBox(height: 14),
            CallbackShortcuts(
              bindings: {
                const SingleActivator(LogicalKeyboardKey.enter, meta: true): _send,
                const SingleActivator(LogicalKeyboardKey.keyD, meta: true, shift: true): _mic,
              },
              child: TextField(
                controller: _text,
                autofocus: true,
                enabled: p != null && !_busy,
                minLines: 4,
                maxLines: 12,
                decoration: InputDecoration(
                  hintText: _recording
                      ? 'Listening… click stop (or ⌘⇧D) when done'
                      : _hearing
                          ? 'Turning it into text…'
                          : 'Ask, or say what to build…',
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                  contentPadding: const EdgeInsets.all(16),
                ),
              ),
            ),
            WaitingLines(store: widget.store, to: 'new-chat'),
            const SizedBox(height: 10),
            Row(children: [
              ClaudeChip(store: widget.store, ask: true, project: p),
              const SizedBox(width: 10),
              Text('⌘↵ to send · ⌘⇧D to talk', style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline)),
              const Spacer(),
              IconButton(
                tooltip: _recording ? 'Stop and turn it into text (⌘⇧D)' : 'Say it (⌘⇧D)',
                onPressed: p == null || _busy || _hearing ? null : _mic,
                style: _recording ? IconButton.styleFrom(backgroundColor: theme.colorScheme.errorContainer) : null,
                icon: _hearing
                    ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                    : Icon(_recording ? Icons.stop : Icons.mic_none),
              ),
              const SizedBox(width: 6),
              FilledButton.icon(
                onPressed: p == null || _busy || _recording || _hearing ? null : _send,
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
        borderRadius: BorderRadius.circular(8),
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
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
  const _Fold({required this.title, required this.children, this.count = 0, this.trailing});
  final String title;
  final List<Widget> children;
  final int count;
  final Widget? trailing;

  @override
  State<_Fold> createState() => _FoldState();
}

class _FoldState extends State<_Fold> {
  bool _open = true;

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
