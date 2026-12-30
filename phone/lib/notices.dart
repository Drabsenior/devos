// Notifications inside the app (asked 2026-12-16): a bell beside the connection chip with what the Mac notified (task
// finished, waiting for your Allow, reminders, usage, power), and the newest popping up at the top while the app is
// open. Tapping one opens what it's about, the same as tapping the phone's notification.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'clock.dart';
import 'activities_screen.dart';
import 'batch_screen.dart' show BatchScreen;
import 'busy.dart';
import 'sounds.dart';
import 'ideas_screen.dart';
import 'manager_screen.dart';
import 'note_screen.dart' show NoteScreen;
import 'screens.dart';
import 'store.dart';
import 'swipe.dart';
import 'usage_screen.dart';
import 'brief_screen.dart';
import 'day_screen.dart';
import 'threads_screen.dart';
import 'due_screen.dart' show DueScreen;
import 'look.dart';
import 'reminders_screen.dart';
import 'waiting.dart' show WaitingScreen;
import 'windows.dart';

/// Where a notification leads: its task, Notes, a project's manager, the morning brief, the end-of-day summary, Threads, usage, or
/// nowhere (Home).
void openNotice(NavigatorState nav, Store store, Json data) {
  if (store.pairing == null) return;
  if (data['screen'] == 'manager' && data['project'] is String) {
    store.pickManager(data['project'] as String);
    if (!onMac) return nav.popUntil((r) => r.isFirst);   // the manager is Home
  }
  final Widget? page = switch (data['screen']) {
    'ideas' => NotesScreen(store: store, when: 'any'), // a due note may be older than today
    'brief' => data['chat_id'] is String ? BriefScreen(store: store, chatId: data['chat_id'] as String) : ThreadsScreen(store: store),
    'day' => data['chat_id'] is String ? BriefScreen(store: store, chatId: data['chat_id'] as String, day: true) : DaysScreen(store: store),
    'work' || 'threads' => ThreadsScreen(store: store),
    'due' => DueScreen(store: store),
    'waiting' => WaitingScreen(store: store),
    'reminders' => RemindersScreen(store: store),
    'usage' => UsageScreen(store: store),
    'batch' => BatchScreen(store: store),
    'manager' => ManagerScreen(store: store),
    'activities' => ActivitiesScreen(store: store, project: data['project'] as String?, show: data['show'] as String? ?? 'open'),
    'activity' => data['activity_id'] is String ? ActivityScreen(store: store, id: data['activity_id'] as String) : null,
    _ => data['task_id'] is String
        ? TaskScreen(store: store, taskId: data['task_id'] as String)
        : data['idea_id'] is String   // a chat that holds a push or deploy for you
            ? NoteScreen(store: store, ideaId: data['idea_id'] as String)
            : null,
  };
  if (page != null) nav.push(MaterialPageRoute(builder: (_) => page));
}

IconData noticeIcon(Json n) => switch (n['sound']) {
      'done' => Icons.task_alt,
      'loud' => Icons.front_hand_outlined,
      _ => (n['data'] as Json?)?['screen'] == 'usage' ? Icons.speed : Icons.notifications_none,
    };

String _when(String? at) {
  final t = DateTime.tryParse(at ?? '')?.toLocal();
  if (t == null) return '';
  final d = DateTime.now().difference(t);
  if (d.inMinutes < 1) return 'just now';
  if (d.inHours < 1) return '${d.inMinutes} min ago';
  if (d.inDays < 1) return '${d.inHours} h ago';
  return '${t.day}/${t.month} ${clock(t)}';
}

/// The bell: a badge with how many arrived since you last looked.
class NoticeBell extends StatelessWidget {
  const NoticeBell({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final n = store.unseenNotices;
    return IconButton(
      tooltip: 'Notifications',
      visualDensity: VisualDensity.compact,
      onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => NoticesScreen(store: store))),
      icon: Badge(
        isLabelVisible: n > 0,
        label: Text(n > 99 ? '99+' : '$n'),
        child: Icon(n > 0 ? Icons.notifications : Icons.notifications_none),
      ),
    );
  }
}

class NoticesScreen extends StatefulWidget {
  const NoticesScreen({super.key, required this.store});
  final Store store;

  @override
  State<NoticesScreen> createState() => _NoticesScreenState();
}

class _NoticesScreenState extends State<NoticesScreen> {
  late final int _seenBefore = widget.store.seenNotice;   // what was new when the page opened stays marked

  @override
  void initState() {
    super.initState();
    widget.store.refreshNotices().catchError((_) {}).whenComplete(widget.store.markNoticesSeen);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final list = widget.store.notices;
          return Scaffold(
            appBar: AppBar(title: const Text('Notifications'), actions: [
              const HomeButton(),
              if (list.isNotEmpty)
                BusyButton.text(
                  onPressed: () async {
                    final ok = await showDialog<bool>(
                      context: context,
                      builder: (ctx) => AlertDialog(
                        title: const Text('Clear all notifications?'),
                        content: Text('All ${list.length} are removed from the list on your phone and your Mac.'),
                        actions: [
                          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
                          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Clear all')),
                        ],
                      ),
                    );
                    if (ok != true || !context.mounted) return;
                    final m = ScaffoldMessenger.of(context);
                    await widget.store.clearNotices().catchError((e) => m.showSnackBar(SnackBar(content: Text('$e'.replaceFirst('Exception: ', '')))));
                  },
                  label: const Text('Clear all'),
                ),
            ]),
            body: list.isEmpty
                ? const Center(child: Text('Nothing yet.'))
                : RefreshIndicator(
                    onRefresh: widget.store.refreshNotices,
                    child: ListView.separated(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      itemCount: list.length,
                      separatorBuilder: (_, _) => const Divider(height: 1, indent: 72),
                      itemBuilder: (context, i) {
                        final n = list[i];
                        final fresh = (n['id'] as int) > _seenBefore;
                        // Swipe left to remove it (no question: a notification is a copy of what happened).
                        return SwipeToDelete(
                          key: ValueKey('notice-${n['id']}'),
                          radius: 0,
                          label: 'Remove',
                          onDelete: () => widget.store.removeNotice(n['id'] as int).catchError((_) {}),
                          child: ListTile(
                          leading: CircleAvatar(
                            backgroundColor: fresh ? theme.colorScheme.primaryContainer : theme.colorScheme.surfaceContainerHighest,
                            child: Icon(noticeIcon(n), size: 20),
                          ),
                          title: Text(n['body'] as String, style: fresh ? const TextStyle(fontWeight: FontWeight.w600) : null),
                          subtitle: Text('${n['title'] == 'DevOS' ? '' : '${n['title']} · '}${_when(n['at'] as String?)}'),
                          onTap: () => openNotice(Navigator.of(context), widget.store, (n['data'] as Json?) ?? const {}),
                        ));
                      },
                    ),
                  ),
          );
        },
      );
}

/// A page that shows a task with its questions: while it's on top, the task's "needs you" popup stays away (2026-12-23:
/// it covered the question you were answering, and stayed there while you typed).
mixin ShowsTask<T extends StatefulWidget> on State<T> {
  Store get store;
  String? get shownTask;
  bool _onTop = false;
  int _view = 0;   // the window it's in
  late final Store _registered;

  String? _page() => _onTop && windows.inFront(_view) ? shownTask : null;

  @override
  void initState() {
    super.initState();
    _registered = store..taskPages.add(_page);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _view = View.of(context).viewId;
    // Runs again when another page covers this one or goes away, and when its tab goes behind another (tabs.dart).
    _onTop = (ModalRoute.isCurrentOf(context) ?? true) && TickerMode.valuesOf(context).enabled;
    WidgetsBinding.instance.addPostFrameCallback((_) => _registered.taskPagesChanged.value++);
  }

  @override
  void dispose() {
    _registered.taskPages.remove(_page);
    super.dispose();
  }
}

/// For a conversation's page: it shows the build's questions, but not what Claude asked you to do (that's on the build's
/// own page), so those must still pop up over it.
String? askingTask(Store store, String? taskId) => taskId != null && store.pending(taskId).isNotEmpty ? taskId : null;

/// The same for the conversation itself: its card (a push or deploy to tap) is on the page already.
String? askingChat(Store store, String? chatId) => store.pendingChat(chatId).isNotEmpty ? chatId : null;

/// Open the page a request belongs to: the build's, or the conversation's.
void openAsker(NavigatorState nav, Store store, Json a) => openNotice(nav, store, {
      if (a['chat_id'] == null) 'task_id': a['task_id'],
      'chat_id': ?a['chat_id'],
      'idea_id': ?a['idea_id'],
      if (a['activity_id'] != null) ...{'screen': 'activity', 'activity_id': a['activity_id']},
      if (a['manager'] == true) ...{'screen': 'manager', 'project': a['project']},
    });

/// The newest notification, popping up at the top over whatever page is open for a few seconds. Tap to open it,
/// swipe it up to hide it.
class NoticePopup extends StatefulWidget {
  const NoticePopup({super.key, required this.store, required this.navigator, required this.child});
  final Store store;
  final GlobalKey<NavigatorState> navigator;
  final Widget child;

  @override
  State<NoticePopup> createState() => _NoticePopupState();
}

class _NoticePopupState extends State<NoticePopup> {
  Json? _shown;
  bool _visible = false;
  Timer? _hide;

  @override
  void initState() {
    super.initState();
    widget.store.popup.addListener(_arrived);
    widget.store.taskPagesChanged.addListener(_pageOpened);
  }

  @override
  void dispose() {
    widget.store.popup.removeListener(_arrived);
    widget.store.taskPagesChanged.removeListener(_pageOpened);
    _hide?.cancel();
    super.dispose();
  }

  void _arrived() {
    final n = widget.store.popup.value;
    if (n == null) return;
    // With its sound, also when you're on its page (2026-12-26: "yes, always"). Before looking at which window this is:
    // the sound is the notification's, once, whichever window shows it.
    NoticeSound.arrived(n['id'], n['sound'] as String?);
    if (!windows.inFront(View.of(context).viewId)) return;   // the window you're in shows it
    if (_inFront(n)) {   // you're looking at it: no pop-up over it
      HapticFeedback.heavyImpact();
      return;
    }
    setState(() {
      _shown = n;
      _visible = true;
    });
    _hide?.cancel();
    // A question for you (permission, a task that can't go on) stays until you tap or swipe it; others go after 7 s.
    if (n['sound'] == 'loud') {
      HapticFeedback.heavyImpact();
    } else {
      _hide = Timer(const Duration(seconds: 7), _close);
    }
  }

  /// Something that needs you, on the page you're already on.
  bool _inFront(Json? n) => n?['sound'] == 'loud' && (widget.store.isOnScreen((n?['data'] as Json?)?['task_id']) || widget.store.isOnScreen((n?['data'] as Json?)?['chat_id']));

  void _pageOpened() {
    if (_visible && _inFront(_shown)) _close();
  }

  /// In its own window if it has one, else in the main window.
  void _open(Json data) {
    final key = switch (data) {
      {'screen': 'activity', 'activity_id': final String id} => 'activity:$id',
      {'screen': String _} => null,
      {'task_id': final String id} => 'task:$id',
      {'idea_id': final String id} => 'note:$id',
      _ => null,
    };
    if (key != null && windows.isOpen(key)) {
      windows.open(key);
      return;
    }
    final nav = widget.navigator.currentState;
    if (nav == null) return;
    windows.showMain();
    openNotice(nav, widget.store, data);
  }

  void _close() {
    if (mounted) setState(() => _visible = false);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final n = _shown;
    return Stack(children: [
      widget.child,
      if (n != null)
        AnimatedPositioned(
          duration: const Duration(milliseconds: 280),
          curve: Curves.easeOutCubic,
          left: 12,
          right: 12,
          top: _visible ? MediaQuery.paddingOf(context).top + 8 : -200,
          child: AnimatedScale(
            scale: _visible ? 1 : 0.85,
            duration: const Duration(milliseconds: 420),
            curve: Curves.easeOutBack,
            child: AnimatedOpacity(
            opacity: _visible ? 1 : 0,
            duration: const Duration(milliseconds: 220),
            child: GestureDetector(
            onVerticalDragEnd: (d) => (d.primaryVelocity ?? 0) < 0 ? _close() : null,
            onTap: () {
              _close();
              _open((n['data'] as Json?) ?? const {});
              widget.store.markNoticesSeen();
            },
            child: Builder(builder: (context) {
              final urgent = n['sound'] == 'loud';
              // Solid, bright colours that stand out over any page (2026-12-17: the muted container tones looked faded).
              final bg = urgent ? const Color(0xFFFFB300) : theme.colorScheme.primary;
              final fg = urgent ? Colors.black : theme.colorScheme.onPrimary;
              final head = switch (n['sound']) {
                'loud' => (n['body'] as String).contains('approval') ? 'Needs your permission' : 'Needs you',
                'done' => 'Task update',
                _ => 'DevOS',
              };
              return Material(
                elevation: 10,
                shadowColor: Colors.black54,
                color: bg,
                borderRadius: rounded(context, 24),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    CircleAvatar(radius: 20, backgroundColor: fg.withValues(alpha: 0.12), child: Icon(noticeIcon(n), color: fg)),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(head, style: theme.textTheme.titleMedium?.copyWith(color: fg, fontWeight: FontWeight.w700)),
                        const SizedBox(height: 2),
                        Text(n['body'] as String, maxLines: 3, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyMedium?.copyWith(color: fg)),
                        const SizedBox(height: 6),
                        Text(urgent ? 'Tap to answer · swipe up to hide' : 'Tap to open', style: theme.textTheme.labelSmall?.copyWith(color: fg.withValues(alpha: 0.7))),
                      ]),
                    ),
                    IconButton(visualDensity: VisualDensity.compact, onPressed: _close, icon: Icon(Icons.close, size: 18, color: fg)),
                  ]),
                ),
              );
            }),
          ),
          ),
          ),
        ),
    ]);
  }
}
