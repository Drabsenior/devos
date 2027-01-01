// Tabs in the middle of the Mac's workspace, as in an editor (asked 2026-12-29: "like we have on editors like Cursor or
// Visual Studio Code... so I can switch between different builds and see what's going on", ADR 0037). A tab is a build,
// a conversation, an investigation or a Claude Code session; its key is the one its own window would have (windows.dart).
// Running builds get one by themselves. The first tab is the note box and can't be closed. A tab is filled with the
// colour of how it is doing (asked 2026-12-31, made solid and bright 2027-01-01): needs you, running, or finished, failed
// or stopped until you've looked. The one you're on stands taller than the others, outlined.

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import 'activities_screen.dart' show ActivityScreen;
import 'live_screen.dart' show LiveSessionScreen, liveActive;
import 'look.dart' show rounded;
import 'note_screen.dart' show NoteScreen;
import 'screens.dart' show TaskScreen;
import 'store.dart';
import 'windows.dart' show windowName, windowPage;

/// A build that is going on: it gets a tab by itself, and is listed under "Running everywhere".
const runningStatuses = {'running', 'waiting_approval', 'waiting_you', 'paused_offline'};

/// The tab a page would be in; null: the page has none (a diff, a list), and opens above the one you're on.
String? tabKeyOf(Widget page) => switch (page) {
      TaskScreen p => 'task:${p.taskId}',
      NoteScreen(ideaId: final String id) => 'note:$id',
      ActivityScreen p => 'activity:${p.id}',
      LiveSessionScreen p => 'live:${p.id}',
      _ => null,
    };

/// How a tab is doing, as its colour says it. The last three are over: their colour goes once you've looked.
enum TabState {
  needsYou(Color(0xFFFFC400), Colors.black),
  running(Color(0xFF2962FF), Colors.white),
  finished(Color(0xFF00C853), Colors.black),
  failed(Color(0xFFD50000), Colors.white),
  stopped(Color(0xFFAA00FF), Colors.white);

  const TabState(this.color, this.ink);
  /// What fills the tab, and what is written on it. Fixed, so they stay bright whatever the look (look.dart) is.
  final Color color, ink;
  bool get over => index >= finished.index;
}

/// Null: nothing to say (queued, paused, a conversation that isn't waiting for you).
TabState? tabState(Store store, String key) {
  final id = key.substring(key.indexOf(':') + 1);
  switch (key.substring(0, key.indexOf(':'))) {
    case 'task':
      final status = store.tasks[id]?['status'];
      if (const {'waiting_approval', 'waiting_you', 'needs_you'}.contains(status) ||
          store.pending(id).isNotEmpty ||
          store.openNeeds.any((n) => n['task_id'] == id)) {
        return TabState.needsYou;
      }
      return switch (status) {
        'running' => TabState.running,
        'done' || 'merged' => TabState.finished,
        'failed' => TabState.failed,
        'interrupted' => TabState.stopped,
        _ => null,
      };
    case 'activity':
      final a = store.activities[id];
      if (store.pendingChat(a?['chat_id'] as String?).isNotEmpty) return TabState.needsYou;
      return switch (a?['investigate']) { 'running' => TabState.running, 'done' => TabState.finished, 'failed' => TabState.failed, _ => null };
    case 'note':
      final waits = store.pendingChat(store.ideas[id]?['chat_id'] as String?).isNotEmpty ||
          store.approvals.values.any((a) => a['status'] == 'pending' && a['idea_id'] == id);
      return waits ? TabState.needsYou : null;
    default:
      final l = store.liveSessions.where((x) => x['id'] == id).firstOrNull ?? store.recentSessions?.where((x) => x['id'] == id).firstOrNull;
      if (l?['status'] == 'waiting' && liveActive(l)) return TabState.needsYou;
      if (liveActive(l)) return TabState.running;
      return l?['status'] == 'replied' ? TabState.finished : null;
  }
}

class WorkTab {
  WorkTab(this.key, {Widget? page, this.project}) : _page = page;
  String key;
  Widget? _page;
  /// What to fall back on while the Mac hasn't said which project it is.
  String? project;
  /// Its own pages (a diff opened from a build stays in that build's tab).
  GlobalKey<NavigatorState> nav = GlobalKey();
  /// Built the first time you look at it, then kept as you left it.
  bool seen = false;
  /// You've had it in front of you since it was over.
  bool looked = false;

  Widget page(Store store) => _page ??= windowPage(store, key);
}

class WorkTabs {
  WorkTabs(this.store);
  final Store store;
  final List<WorkTab> tabs = [];
  /// The tab you're on; null: the first one (the note box).
  String? selected;
  /// Running builds whose tab you closed: not opened again while they go on.
  final _closed = <String>{};

  WorkTab? tab(String? key) => tabs.where((t) => t.key == key).firstOrNull;

  Json? _task(String key) => key.startsWith('task:') ? store.tasks[key.substring(5)] : null;
  bool _running(String key) => runningStatuses.contains(_task(key)?['status']);

  String? projectOf(String key) {
    final id = key.substring(key.indexOf(':') + 1);
    final item = switch (key.substring(0, key.indexOf(':'))) {
      'task' => store.tasks[id],
      'note' => store.ideas[id] ?? store.reminders[id],
      'activity' => store.activities[id],
      _ => store.liveSessions.where((x) => x['id'] == id).firstOrNull ?? store.recentSessions?.where((x) => x['id'] == id).firstOrNull,
    };
    return item?['project'] as String? ?? tab(key)?.project;
  }

  /// Gives every running build a tab, at the end, without moving you off the one you're on. True when one was added.
  bool sync() {
    _closed.removeWhere((k) => _task(k) != null && !_running(k));   // over: if it runs again, its tab comes back
    var added = false;
    for (final t in store.sortedTasks.reversed) {
      final key = 'task:${t['id']}';
      if (!runningStatuses.contains(t['status']) || _closed.contains(key) || tab(key) != null) continue;
      tabs.add(WorkTab(key));
      added = true;
    }
    return added;
  }

  /// Keeps what you've looked at: the tab in front, while [watching]. One that goes again is news when it ends.
  void look({required bool watching}) {
    for (final t in tabs) {
      final state = tabState(store, t.key);
      if (state == null || !state.over) {
        t.looked = false;
      } else if (watching && t.key == selected) {
        t.looked = true;
      }
    }
  }

  /// Goes to its tab, making one beside the tab you're on if there is none.
  WorkTab open(String key, {Widget? page, String? project}) {
    var t = tab(key);
    if (t == null) {
      t = WorkTab(key, page: page, project: project);
      final at = tabs.indexWhere((x) => x.key == selected);
      tabs.insert(at < 0 ? tabs.length : at + 1, t);
    }
    _closed.remove(key);
    selected = key;
    return t;
  }

  /// The page of one tab turned into another's (a session continued as a build, a build moved to another project): the
  /// new one takes its place. A running build stays where it is when what follows is its conversation.
  void replace(WorkTab from, String key, Widget page) {
    final at = tabs.indexOf(from);
    final keep = at < 0 || (_running(from.key) && !key.startsWith('task:'));
    if (key == from.key || keep || tab(key) != null) {
      if (key != from.key && !keep) _remove(from.key);
      open(key, page: page);
      return;
    }
    _closed.add(from.key);
    from
      ..looked = false
      ..key = key
      .._page = page
      ..project = null
      ..nav = GlobalKey();
    selected = key;
  }

  /// Closes it; the one to its right (else its left, else the first tab) comes forward if you were on it.
  void close(String key) {
    final at = tabs.indexWhere((t) => t.key == key);
    if (at < 0) return;
    _remove(key);
    if (selected == key) selected = tabs.isEmpty ? null : tabs[at.clamp(0, tabs.length - 1)].key;
  }

  void _remove(String key) {
    if (_running(key)) _closed.add(key);
    tabs.removeWhere((t) => t.key == key);
  }

  /// The tab [by] places along from the one you're on, going round.
  String? along(int by) {
    final keys = [null, for (final t in tabs) t.key];
    return keys[(keys.indexOf(selected) + by) % keys.length];
  }
}

/// A tab's own Navigator. A build, conversation or session opened from inside it gets a tab of its own ([take] says it
/// did); anything else opens above, with Back. [onEmpty]: its only page closed itself (a note merged away).
class TabNavigator extends Navigator {
  const TabNavigator({super.key, required this.take, this.onEmpty, super.onGenerateRoute});
  final bool Function(Widget page, bool replacing) take;
  final VoidCallback? onEmpty;

  @override
  NavigatorState createState() => _TabNavigatorState();
}

class _TabNavigatorState extends NavigatorState {
  TabNavigator get _tab => widget as TabNavigator;

  bool _taken(Route<Object?> route, {bool replacing = false}) =>
      route is MaterialPageRoute && _tab.take(route.builder(context), replacing);

  @override
  Future<T?> push<T extends Object?>(Route<T> route) => _taken(route) ? Future<T?>.value() : super.push(route);

  @override
  Future<T?> pushReplacement<T extends Object?, TO extends Object?>(Route<T> newRoute, {TO? result}) {
    final above = canPop();   // replacing a page opened above the tab's own: that one just closes
    if (!_taken(newRoute, replacing: !above)) return super.pushReplacement(newRoute, result: result);
    if (above) super.pop();
    return Future<T?>.value();
  }

  @override
  void pop<T extends Object?>([T? result]) {
    if (!canPop() && _tab.onEmpty != null) return _tab.onEmpty!();
    super.pop(result);
  }
}

const _icons = {'task': Icons.play_circle_outline, 'note': Icons.forum_outlined, 'activity': Icons.manage_search, 'live': Icons.terminal};

/// The row of tabs above the middle. Each title starts with how it is doing, as its own window's would: ● working,
/// ✋ waiting for you, ✓ finished, ■ stopped, ✕ failed, and the whole tab is filled to match ([TabState]). Close with ×, a
/// middle click or ⌘W; ⌃Tab goes round them.
class TabStrip extends StatefulWidget {
  const TabStrip({super.key, required this.tabs, required this.onPick, required this.onClose});
  final WorkTabs tabs;
  final void Function(String? key) onPick;
  final void Function(String key) onClose;

  @override
  State<TabStrip> createState() => _TabStripState();
}

class _TabStripState extends State<TabStrip> {
  final _scroll = ScrollController();
  final _keys = <String?, GlobalKey>{};
  String? _shown;

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  /// When you move to a tab that is off the end of the row, bring it into view.
  void _reveal() {
    final selected = widget.tabs.selected;
    if (selected == _shown) return;
    _shown = selected;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final c = _keys[selected]?.currentContext;
      if (c == null || !c.mounted) return;
      for (final edge in const [ScrollPositionAlignmentPolicy.keepVisibleAtEnd, ScrollPositionAlignmentPolicy.keepVisibleAtStart]) {
        Scrollable.ensureVisible(c, alignmentPolicy: edge);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    _reveal();
    final theme = Theme.of(context);
    final store = widget.tabs.store;
    Widget one(String? key, IconData icon, String label, String tip, [TabState? state]) {
      final on = key == widget.tabs.selected;
      final color = state?.ink ?? (on ? theme.colorScheme.onSurface : theme.colorScheme.onSurfaceVariant);
      return GestureDetector(
        key: _keys.putIfAbsent(key, GlobalKey.new),
        onTertiaryTapUp: key == null ? null : (_) => widget.onClose(key),
        child: Container(
          constraints: const BoxConstraints(maxWidth: 230),
          // The one you're on stands taller than the others, with an outline and a shadow under it.
          margin: EdgeInsets.fromLTRB(2, on ? 2 : 8, 2, 4),
          decoration: BoxDecoration(
            color: state?.color ?? (on ? theme.colorScheme.surface : null),
            borderRadius: rounded(context, 8),
            border: Border.all(
              width: on ? 3 : 1,
              color: on ? theme.colorScheme.onSurface : (state == null ? theme.colorScheme.outlineVariant : Colors.transparent),
            ),
            boxShadow: on ? const [BoxShadow(color: Color(0x80000000), blurRadius: 6, offset: Offset(0, 2))] : null,
          ),
          child: Tooltip(
            message: tip,
            waitDuration: const Duration(milliseconds: 600),
            child: Material(
              type: MaterialType.transparency,
              child: InkWell(
              borderRadius: rounded(context, 6),
              onTap: () => widget.onPick(key),
              child: Padding(
                // Less where the outline is thicker, so the outline itself moves nothing.
                padding: EdgeInsets.only(left: on ? 9 : 11, right: (key == null ? 13 : 3) - (on ? 2 : 0)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(icon, size: 15, color: on && state == null ? theme.colorScheme.primary : color),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodySmall?.copyWith(color: color, fontWeight: on ? FontWeight.w700 : null)),
                  ),
                  if (key != null) ...[
                    const SizedBox(width: 4),
                    IconButton(
                      tooltip: 'Close (⌘W)',
                      iconSize: 14,
                      color: color,
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(minWidth: 22, minHeight: 22),
                      style: IconButton.styleFrom(tapTargetSize: MaterialTapTargetSize.shrinkWrap),
                      icon: const Icon(Icons.close),
                      onPressed: () => widget.onClose(key),
                    ),
                  ],
                ]),
              ),
              ),
            ),
          ),
        ),
      );
    }

    TabState? shownState(WorkTab t) {
      final state = tabState(store, t.key);
      return state != null && state.over && t.looked ? null : state;
    }

    return Container(
      height: 42,
      color: theme.colorScheme.surfaceContainerLow,
      child: Listener(
        // A mouse wheel only goes up and down: here that moves along the row.
        onPointerSignal: (e) {
          if (e is! PointerScrollEvent || e.scrollDelta.dy.abs() <= e.scrollDelta.dx.abs() || !_scroll.hasClients) return;
          _scroll.jumpTo((_scroll.offset + e.scrollDelta.dy).clamp(0, _scroll.position.maxScrollExtent));
        },
        child: SingleChildScrollView(
          controller: _scroll,
          scrollDirection: Axis.horizontal,
          child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            one(null, Icons.edit_note, 'New note', 'New note'),
            for (final t in widget.tabs.tabs)
              () {
                final (title, subtitle) = windowName(store, t.key);
                return one(t.key, _icons[t.key.substring(0, t.key.indexOf(':'))]!, title, subtitle.isEmpty ? title : '$title\n$subtitle', shownState(t));
              }(),
          ]),
        ),
      ),
    );
  }
}
