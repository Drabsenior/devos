// The manager, a tab on the phone and the Mac app's first page (asked 2026-12-28: "one senior-developer agent that manages my different tasks …
// one centralized place with a chat, a list of … what is built, what is not built, what is merged, and what is not", ADR
// 0033): one per project, picked at the top. The chat with its ready-made questions, and where everything in the project
// stands, by status: tabs on the phone, side by side on a wide window. It starts and merges builds after a tap on its
// card. Companion side: manager.ts.
import 'dart:async';

import 'package:flutter/material.dart';

import 'activities_screen.dart' show ActivityScreen;
import 'choices.dart';
import 'compose.dart' show showCompose;
import 'ideas_screen.dart' show ProjectsListScreen, general, projectLabel;
import 'inbox_screen.dart' show CaptureBar, showError;
import 'jobs_screen.dart' show JobsScreen;
import 'note_screen.dart' show ChatBubble, showNote;
import 'notices.dart' show ShowsTask, askingChat, openAsker;
import 'phone_notes.dart' show PhoneNotesScreen;
import 'project_picker.dart';
import 'prompts_screen.dart' show ago;
import 'reminders_screen.dart';
import 'screens.dart';
import 'store.dart';
import 'threads_screen.dart' show showThread;

/// Asked with a tap; the answer comes in the chat.
const managerQuestions = ["What isn't merged?", 'Merge all that can', "What isn't finished?", "What's built?", 'What did we finish lately?', 'What should I do next?'];

const _statuses = [('not_started', 'Not started'), ('in_progress', 'In progress'), ('to_merge', 'To merge'), ('done', 'Done')];

class ManagerScreen extends StatefulWidget {
  const ManagerScreen({super.key, required this.store, this.bottomBar, this.inSight});
  final Store store;
  /// The phone's tabs, when this is one of them, and whether it's the one showing.
  final Widget? bottomBar;
  final bool Function()? inSight;

  @override
  State<ManagerScreen> createState() => _ManagerScreenState();
}

class _ManagerScreenState extends State<ManagerScreen> with TickerProviderStateMixin, ShowsTask {
  late final _tabs = TabController(length: _statuses.length + 1, vsync: this)..addListener(_tabbed);
  late final _lists = TabController(length: _statuses.length, vsync: this);
  final _scroll = ScrollController();
  bool _wide = false;
  String? _read, _error;   // the project last asked for, and what went wrong
  int _asOf = -1;
  Timer? _soon;

  @override
  Store get store => widget.store;
  @override
  String? get shownTask => _onChat && _project != null ? askingChat(store, store.managerChat(_project!)) : null;
  bool get _onChat => (widget.inSight?.call() ?? true) && (_wide || _tabs.index == 0);

  /// The one picked last; before that, where you worked last.
  String? get _project {
    final names = {for (final p in store.projectDetails) '${p['name']}'};
    final had = store.managerProject;
    if (had != null && (names.isEmpty || names.contains(had) || had == general)) return had;
    final latest = [...store.tasks.values, ...store.ideas.values].where((x) => x['project'] != general && names.contains(x['project'])).toList()
      ..sort((a, b) => '${b['updated_at'] ?? b['created_at']}'.compareTo('${a['updated_at'] ?? a['created_at']}'));
    return latest.firstOrNull?['project'] as String? ?? store.projects.where(names.contains).firstOrNull ?? names.firstOrNull;
  }

  @override
  void initState() {
    super.initState();
    // Made now: with no project they aren't shown, and closing the page would be too late to make them.
    _tabs;
    _lists;
    store.addListener(_changed);
    WidgetsBinding.instance.addPostFrameCallback((_) => _changed());
  }

  @override
  void dispose() {
    store.removeListener(_changed);
    _soon?.cancel();
    _tabs.dispose();
    _lists.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _tabbed() {
    if (_tabs.indexIsChanging) return;
    setState(() {});
    store.taskPagesChanged.value++;   // the chat, and the card in it, came into sight or went out of it
  }

  /// Something in the lists may have changed, or another project was picked: ask the Mac, once for a burst of changes.
  void _changed() {
    final p = _project;
    if (!mounted || p == null || (p == _read && store.recordsChanged == _asOf)) return;
    final other = p != _read;
    _read = p;
    _asOf = store.recordsChanged;
    _soon?.cancel();
    if (other) return unawaited(_load(p));
    _soon = Timer(const Duration(milliseconds: 400), () => _load(p));
  }

  Future<void> _load(String project) async {
    String? error;
    try {
      await store.refreshManager(project);
    } catch (e) {
      error = '$e'.replaceFirst('Exception: ', '');
    }
    if (mounted && project == _read) setState(() => _error = error);
  }

  Future<void> _pick() async {
    final p = await pickProject(context, store, current: _project ?? '', only: [for (final d in store.projectDetails) '${d['name']}', general], title: 'Which project?');
    if (p == null || !mounted) return;
    store.pickManager(p);
  }

  void _say(String text, {String? of}) {
    final p = _project;
    if (p == null) return;
    store.managerSay(p, text, of: of);
    _toEnd();
  }

  void _toEnd() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) _scroll.animateTo(0, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
      });

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) => LayoutBuilder(builder: (context, box) {
          _wide = box.maxWidth >= 900;
          final p = _project, theme = Theme.of(context), chat = p == null ? null : store.managerChat(p);
          final asks = store.pendingChat(chat).isNotEmpty;
          Widget label(String key, String text) {
            final n = _section(p, key)?['count'] as num? ?? 0;
            return Tab(text: n > 0 ? '$text $n' : text);
          }

          return Scaffold(
            appBar: AppBar(
              title: p == null
                  ? const Text('DevOS')
                  : ProjectButton(label: projectLabel(p), onTap: _pick, style: theme.textTheme.titleLarge),
              actions: [
                if (!onMac) IconButton(tooltip: 'Add', icon: const Icon(Icons.add), visualDensity: VisualDensity.compact, onPressed: () => showCompose(context, store)),
                ConnectionChip(store: store, home: true),
              ],
              bottom: p == null || _wide
                  ? null
                  : TabBar(controller: _tabs, isScrollable: true, tabAlignment: TabAlignment.start, tabs: [
                      Tab(child: Badge(isLabelVisible: asks, child: const Text('Chat'))),
                      for (final (key, text) in _statuses) label(key, text),
                    ]),
            ),
            bottomNavigationBar: widget.bottomBar,
            body: p == null
                ? _nothing(context)
                : _wide
                    ? Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                        Expanded(child: _chat(context, p, chat)),
                        const VerticalDivider(width: 1),
                        SizedBox(
                          width: 420,
                          child: Column(children: [
                            TabBar(controller: _lists, isScrollable: true, tabAlignment: TabAlignment.start, tabs: [for (final (key, text) in _statuses) label(key, text)]),
                            Expanded(child: TabBarView(controller: _lists, children: [for (final (key, _) in _statuses) _list(context, p, key)])),
                          ]),
                        ),
                      ])
                    : TabBarView(controller: _tabs, children: [_chat(context, p, chat), for (final (key, _) in _statuses) _list(context, p, key)]),
          );
        }),
      );

  Json? _section(String? p, String key) =>
      ((store.managers[p]?['sections'] as List?) ?? const []).cast<Json>().where((s) => s['key'] == key).firstOrNull;

  /// What waits for you outside this chat: one opens itself, more open the page that lists them.
  Widget _needs(BuildContext context, String? chat) {
    final asks = store.pending().where((a) => a['chat_id'] == null || a['chat_id'] != chat).toList(), needs = store.openNeeds;
    final stuck = store.tasks.values.where((t) => t['status'] == 'needs_you').toList(), n = asks.length + needs.length + stuck.length;
    if (n == 0) return const SizedBox.shrink();
    final theme = Theme.of(context), nav = Navigator.of(context);
    void open(Widget w) => nav.push(MaterialPageRoute(builder: (_) => w));
    return Material(
      color: theme.colorScheme.tertiaryContainer,
      child: ListTile(
        dense: true,
        shape: const RoundedRectangleBorder(),
        leading: const Icon(Icons.front_hand_outlined),
        title: Text(n > 1 ? '$n things need you' : asks.isNotEmpty ? askerTitle(store, asks.first) : needs.isNotEmpty ? 'Claude needs you: ${needs.first['title']}' : '${stuck.first['prompt']}',
            maxLines: 1, overflow: TextOverflow.ellipsis),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => n > 1
            ? open(JobsScreen(store: store))
            : asks.isNotEmpty
                ? openAsker(nav, store, asks.first)
                : open(TaskScreen(store: store, taskId: '${needs.isNotEmpty ? needs.first['task_id'] : stuck.first['id']}')),
      ),
    );
  }

  /// What you sent from other places that didn't get to the Mac (ADR 0024): said on the first page, not only in the menu.
  /// This chat's own shows above its box; what is on its way right now isn't mentioned.
  Widget _kept(BuildContext context, String? p) {
    final n = store.waiting().where((k) => (p == null || k.to != 'manager:$p') && (!store.live || k.error != null)).length;
    if (n == 0) return const SizedBox.shrink();
    return ListTile(
      dense: true,
      leading: const Icon(Icons.phone_android),
      title: Text('$n thing${n == 1 ? '' : 's'} you sent ${n == 1 ? 'is' : 'are'} still on ${onMac ? 'this Mac, not in DevOS' : 'your phone'}'),
      trailing: const Icon(Icons.chevron_right),
      onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => PhoneNotesScreen(store: store))),
    );
  }

  Widget _chat(BuildContext context, String p, String? chat) {
    final msgs = store.chatMessages[chat] ?? const <Json>[], last = msgs.lastOrNull;
    final writing = msgs.any((m) => m['status'] == 'writing');
    // Buttons under a reply: the newest reply's, and the ones you picked from while you can still pick another (ADR 0031).
    Widget buttons(Json m) => OptionButtons(
          key: ValueKey('options-${m['id']}'),
          options: replyOptions(m),
          picked: pickedIn(replyOptions(m), msgs.where((x) => x['choice_of'] == m['id']).lastOrNull?['text'] as String?),
          workDone: workDone(store, msgs, m),
          onSend: (t) async => _say(t, of: m['id'] as String),
        );
    final fresh = replyOptions(last).isNotEmpty ? last : null, earlier = pickedReply(msgs);
    // Newest first: the list starts at the bottom and stays there as replies grow.
    final rows = <Widget>[
      if (fresh ?? earlier case final m?) buttons(m),
      for (final a in store.pendingChat(chat)) ApprovalCard(key: ValueKey('approval-${a['id']}'), store: store, approval: a),
      for (final m in msgs.reversed) ...[
        // With newer buttons at the end, the earlier ones stay under their own reply.
        if (fresh != null && m['id'] == earlier?['id'] && m['id'] != fresh['id']) buttons(m),
        ChatBubble(key: ValueKey(m['id']), m: m, store: store),
      ],
    ];
    return LayoutBuilder(
      builder: (context, box) => MediaQuery(
        // The bubbles take their width from the screen's: here, this column's.
        data: MediaQuery.of(context).copyWith(size: Size(box.maxWidth.clamp(0, 860), MediaQuery.sizeOf(context).height)),
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 860),
            child: Column(children: [
              _needs(context, chat),
              _kept(context, p),
              SizedBox(
                height: 52,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                  itemCount: managerQuestions.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 8),
                  itemBuilder: (_, i) => ActionChip(label: Text(managerQuestions[i]), onPressed: () {
                    try {
                      _say(managerQuestions[i]);
                    } catch (e) {   // it couldn't be saved on this phone, so it wasn't sent
                      showError(context, e);
                    }
                  }),
                ),
              ),
              Expanded(
                child: rows.isEmpty
                    ? _empty(context, p)
                    : ListView.builder(controller: _scroll, reverse: true, padding: const EdgeInsets.fromLTRB(12, 8, 12, 8), itemCount: rows.length, itemBuilder: (_, i) => rows[i]),
              ),
              CaptureBar(
                store: store,
                hint: writing ? 'Claude is writing…' : 'Ask, or say what to build…',
                to: 'manager:$p',
                onText: (t) => store.managerSay(p, t),
                onVoice: (path) => store.managerSay(p, '', audio: path),
                onWent: (_) => _toEnd(),
              ),
            ]),
          ),
        ),
      ),
    );
  }

  Widget _empty(BuildContext context, String p) {
    final theme = Theme.of(context), read = store.managers[p] != null;
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          if (!read && _error == null) ...[
            const SizedBox(width: 28, height: 28, child: CircularProgressIndicator(strokeWidth: 3)),
            const SizedBox(height: 16),
          ],
          Text(
            read
                ? p == general ? 'What belongs to no project' : 'The manager of $p'
                : !store.live ? 'Waiting for $theOther…' : _error != null ? "Couldn't load this" : 'Syncing with $theOther…',
            textAlign: TextAlign.center,
            style: theme.textTheme.titleMedium,
          ),
          const SizedBox(height: 6),
          Text(
            read
                ? 'Ask where anything stands, talk an idea through, or say what you want built. It shows you a card, and starts or merges only when you tap it.'
                : !store.live ? 'You can already type or talk. It is saved on this ${onMac ? 'Mac' : 'phone'} and goes there when it answers.' : _error ?? '',
            textAlign: TextAlign.center,
            style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
          if (!read && _error != null) TextButton(onPressed: () => _load(p), child: const Text('Try again')),
        ]),
      ),
    );
  }

  /// No project yet, or the Mac hasn't said which there are.
  Widget _nothing(BuildContext context) => Column(children: [
        _kept(context, null),
        Expanded(
          child: Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                Text(store.synced ? 'No projects yet' : store.live ? 'Syncing with $theOther…' : 'Waiting for $theOther…', style: Theme.of(context).textTheme.titleMedium),
                if (store.synced)
                  TextButton(
                    onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ProjectsListScreen(store: store))),
                    child: const Text('Add or link a project'),
                  ),
              ]),
            ),
          ),
        ),
        CaptureBar(store: store),
      ]);

  Widget _list(BuildContext context, String p, String key) {
    final s = _section(p, key), items = ((s?['items'] as List?) ?? const []).cast<Json>(), more = ((s?['count'] as num?) ?? 0).toInt() - items.length;
    final theme = Theme.of(context);
    if (items.isEmpty) {
      return RefreshIndicator(
        onRefresh: () => _load(p),
        child: ListView(padding: const EdgeInsets.all(32), children: [
          Text(
            s == null
                ? _error ?? (store.live ? 'Syncing with $theOther…' : 'Waiting for $theOther…')
                : switch (key) {
                    'not_started' => 'Nothing is waiting to be started.',
                    'in_progress' => 'Nothing is in progress.',
                    'to_merge' => 'Nothing is waiting to be merged.',
                    _ => 'Nothing done yet.',
                  },
            textAlign: TextAlign.center,
            style: theme.textTheme.bodyLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
        ]),
      );
    }
    return RefreshIndicator(
      onRefresh: () => _load(p),
      child: ListView.builder(
        key: PageStorageKey('manager-$p-$key'),
        padding: const EdgeInsets.symmetric(vertical: 8),
        itemCount: items.length + (more > 0 ? 1 : 0),
        itemBuilder: (context, i) => i == items.length
            ? Padding(padding: const EdgeInsets.all(16), child: Text('and $more more: ask in the chat', textAlign: TextAlign.center, style: theme.textTheme.bodySmall))
            : RecordTile(store: store, record: items[i], review: key == 'to_merge'),
      ),
    );
  }
}

/// One thing in the project, and where it stands. Tap: its own page.
class RecordTile extends StatelessWidget {
  const RecordTile({super.key, required this.store, required this.record, this.review = false});
  final Store store;
  final Json record;
  /// Built and not merged: straight to its changes, where Merge is.
  final bool review;

  static const _kinds = {
    'note': (Icons.notes, 'Note'),
    'reminder': (Icons.checklist, 'Reminder'),
    'activity': (Icons.inbox_outlined, 'Activity'),
    'build': (Icons.play_circle_outline, 'Build'),
    'thread': (Icons.account_tree_outlined, 'From a Claude session'),
  };

  void _open(BuildContext context) {
    final id = '${record['id']}', key = id.substring(id.indexOf(':') + 1), task = record['task_id'] as String?;
    void go(Widget w) => Navigator.push(context, MaterialPageRoute(builder: (_) => w));
    if (id.startsWith('note:') && store.reminders[key] != null) return go(RemindersScreen(store: store));
    if (id.startsWith('note:') && store.ideas[key] != null) return showNote(context, store, key);
    if (id.startsWith('activity:') && store.activities[key] != null) return go(ActivityScreen(store: store, id: key));
    final thread = id.startsWith('thread:') ? store.threads.where((t) => t['id'] == key).firstOrNull : null;
    if (thread != null) return unawaited(showThread(context, store, thread));
    if (task != null && store.tasks[task] != null) return go(TaskScreen(store: store, taskId: task));
    // Older than what the app keeps: what the Mac said about it.
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('${record['title']}'),
        content: Text('${record['says']}'),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Close'))],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final (icon, kind) = _kinds[record['kind']] ?? (Icons.circle_outlined, '');
    return ListTile(
      leading: Icon(icon, color: Theme.of(context).colorScheme.primary),
      title: Text('${record['title']}', maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Text('${review ? kind : record['stands']} · ${ago(record['at'] as String?)}', maxLines: 2, overflow: TextOverflow.ellipsis),
      trailing: review && record['task_id'] != null
          ? TextButton(
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ChangesScreen(store: store, taskId: '${record['task_id']}'))),
              child: const Text('Review'),
            )
          : null,
      onTap: () => _open(context),
    );
  }
}
