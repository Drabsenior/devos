// Windows of their own on the Mac (asked 2026-12-28: "I want multiple windows open so I can switch between each task that's
// running", ADR 0028): any build, investigation, conversation or Claude Code session can be opened in one, beside the main
// window. They are real macOS windows: ⌘` goes round them, the Window menu lists them, "Merge All Windows" makes tabs.
// All of them draw from the one Store. The Mac's side is macos/Runner/MainFlutterWindow.swift.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'files.dart' show plainFiles;
import 'activities_screen.dart' show ActivityScreen, activityState;
import 'ideas_screen.dart' show projectLabel;
import 'live_screen.dart' show LiveSessionScreen, liveActive, liveStatus;
import 'note_screen.dart' show NoteScreen;
import 'screens.dart' show TaskScreen, statusLabel, taskProjects;
import 'store.dart';

final windows = TaskWindows();

class TaskWindows extends ChangeNotifier {
  static const _mac = MethodChannel('devos/windows');

  /// More than one window is possible: the desktop app, on a Flutter that can.
  bool on = false;
  int? _main, _front;
  /// What each window is for (`task:ID`, `activity:ID`, `note:ID`, `live:ID`), and the view it draws in.
  final _views = <String, int>{};
  final _names = <String, (String, String)>{};
  Store? _store;

  int? get mainView => _main;
  Map<String, int> get views => Map.unmodifiable(_views);
  bool isOpen(String key) => _views.containsKey(key);

  /// The window you're in, or were last in. With one window that is always it.
  bool inFront(int view) => !on || _front == null || _front == view;

  Future<void> start(Store store) async {
    on = true;
    _store = store..addListener(_rename);
    _mac.setMethodCallHandler(_fromMac);
    _main = await _mac.invokeMethod<int>('main');
    notifyListeners();
  }

  Future<void> _fromMac(MethodCall c) async {
    switch (c.method) {
      case 'front':
        _front = c.arguments as int;
        _store?.taskPagesChanged.value++;   // another task is the one you're looking at
      case 'closed':
        _views.remove(c.arguments);
        _names.remove(c.arguments);
        notifyListeners();
        // Answered once nothing draws there any more: only then does the Mac take the view away.
        await WidgetsBinding.instance.endOfFrame.timeout(const Duration(seconds: 1), onTimeout: () {});
    }
  }

  /// Opens it in its own window, or brings that window to the front.
  Future<void> open(String key) async {
    final store = _store;
    if (!on || store == null) return;
    final (title, subtitle) = _names[key] = windowName(store, key);
    final view = await _mac.invokeMethod<int>('open', {'key': key, 'title': title, 'subtitle': subtitle});
    if (view == null || _views[key] == view) return;
    _views[key] = view;
    notifyListeners();
  }

  /// Several at once, the first in front.
  Future<void> openAll(List<String> keys) async {
    for (final k in keys.reversed) {
      await open(k);
    }
  }

  Future<void> showMain() async => on ? _mac.invokeMethod('front') : null;

  /// Each window's title says what its task is doing, as it changes.
  void _rename() {
    for (final key in _views.keys) {
      final n = windowName(_store!, key);
      if (_names[key] == n) continue;
      _names[key] = n;
      _mac.invokeMethod('name', {'key': key, 'title': n.$1, 'subtitle': n.$2});
    }
  }
}

/// What is running or waiting for you now, each as the window it would have: builds, investigations, and Claude Code
/// sessions working on the Mac.
List<String> runningWindows(Store store) => [
      for (final t in store.sortedTasks)
        if (const {'waiting_approval', 'waiting_you', 'needs_you', 'running', 'paused_offline', 'paused'}.contains(t['status'])) 'task:${t['id']}',
      for (final a in store.activities.values)
        if (a['investigate'] == 'running') 'activity:${a['id']}',
      for (final l in store.liveSessions)
        if (liveActive(l)) 'live:${l['id']}',
    ];

/// A window's title and the line under it. The title starts with a mark, so the Window menu and tabs show how each one is
/// doing: ● working, ✋ waiting for you, ✓ finished, ■ stopped, ✕ failed.
(String, String) windowName(Store store, String key) {
  final id = key.substring(key.indexOf(':') + 1);
  String name(String mark, Object? words, String other) {
    final all = '${words ?? ''}'.replaceAll(RegExp(r'\s+'), ' ').replaceFirst(RegExp(r'^[-*•] '), '').trim(), w = all.characters;
    return '$mark${mark.isEmpty ? '' : ' '}${all.isEmpty ? other : w.length > 60 ? '${w.take(59)}…' : all}';
  }
  switch (key.substring(0, key.indexOf(':'))) {
    case 'task':
      final t = store.tasks[id];
      if (t == null) return ('Task', '');
      final mark = switch (t['status']) {
        'running' => '●',
        'waiting_approval' || 'waiting_you' || 'needs_you' => '✋',
        'done' || 'merged' => '✓',
        'interrupted' => '■',
        'failed' => '✕',
        _ => '',
      };
      return (name(mark, plainFiles('${t['prompt'] ?? ''}'), 'Task'), '${taskProjects(t)} · ${statusLabel(t)}');
    case 'activity':
      final a = store.activities[id];
      if (a == null) return ('Activity', '');
      final mark = switch (a['investigate']) { 'running' => '●', 'failed' => '✕', 'done' => '✓', _ => '' };
      return (name(mark, a['title'], 'Activity'), '${projectLabel(a['project'])} · ${a['investigate'] == 'running' ? 'Investigating' : activityState(a)}');
    case 'note':
      final n = store.ideas[id] ?? store.reminders[id];
      return (name('', n?['title'], 'Conversation'), n == null ? '' : projectLabel(n['project']));
    default:
      final l = store.liveSessions.where((x) => x['id'] == id).firstOrNull ?? store.recentSessions?.where((x) => x['id'] == id).firstOrNull;
      if (l == null) return ('Claude Code session', '');
      final mark = l['status'] == 'waiting' ? '✋' : liveActive(l) ? '●' : '';
      return (name(mark, l['title'] ?? l['last'], 'Claude Code session'), '${projectLabel(l['project'])} · Claude Code${l['status'] == null ? '' : ' · ${liveStatus(l['status']).toLowerCase()}'}');
  }
}

Widget windowPage(Store store, String key) {
  final id = key.substring(key.indexOf(':') + 1);
  return switch (key.substring(0, key.indexOf(':'))) {
    'task' => TaskScreen(store: store, taskId: id),
    'activity' => ActivityScreen(store: store, id: id),
    'note' => NoteScreen(store: store, ideaId: id),
    _ => LiveSessionScreen(store: store, id: id),
  };
}

/// Every window, each a tree of its own (its own pages, dialogs and menus) under one root. [app]: what a window shows.
class DesktopWindows extends StatefulWidget {
  const DesktopWindows({super.key, required this.app});
  /// The window's key; null: the main one.
  final Widget Function(String? key) app;

  @override
  State<DesktopWindows> createState() => _DesktopWindowsState();
}

class _DesktopWindowsState extends State<DesktopWindows> with WidgetsBindingObserver {
  final _d = WidgetsBinding.instance.platformDispatcher;
  Set<int> _known = {};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    windows.addListener(_changed);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    windows.removeListener(_changed);
    super.dispose();
  }

  void _changed() => setState(() {});

  /// Also called when a view is added or taken away.
  @override
  void didChangeMetrics() {
    final now = {for (final v in _d.views) v.viewId};
    if (now.length != _known.length || !now.containsAll(_known)) _changed();
  }

  @override
  Widget build(BuildContext context) {
    _known = {for (final v in _d.views) v.viewId};
    final main = windows.mainView;
    return ViewCollection(views: [
      for (final (String? key, int id) in [if (main != null) (null, main), for (final e in windows.views.entries) (e.key, e.value)])
        if (_d.view(id: id) case final view?) View(key: ValueKey(id), view: view, child: widget.app(key)),
    ]);
  }
}

/// "Open in its own window", for a page's bar or a row in a list. Nothing on the phone, or in that window itself.
class OwnWindowButton extends StatelessWidget {
  const OwnWindowButton(this.windowKey, {super.key, this.small = false});
  final String windowKey;
  final bool small;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: windows,
        builder: (context, _) {
          if (!windows.on || windows.views[windowKey] == View.of(context).viewId) return const SizedBox.shrink();
          return IconButton(
            tooltip: windows.isOpen(windowKey) ? 'Go to its window' : 'Open in its own window',
            iconSize: small ? 16 : 20,
            visualDensity: small ? VisualDensity.compact : null,
            icon: const Icon(Icons.open_in_new),
            onPressed: () => windows.open(windowKey),
          );
        },
      );
}

/// Everything running, each in its own window. Only when there is more than one.
class AllInWindowsButton extends StatelessWidget {
  const AllInWindowsButton({super.key, required this.store, this.small = false});
  final Store store;
  final bool small;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: windows,
        builder: (context, _) {
          final keys = windows.on ? runningWindows(store) : const <String>[];
          if (keys.length < 2) return const SizedBox.shrink();
          const words = 'Open each in its own window';
          return small
              ? IconButton(tooltip: words, iconSize: 16, visualDensity: VisualDensity.compact, icon: const Icon(Icons.filter_none), onPressed: () => windows.openAll(keys))
              : Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(onPressed: () => windows.openAll(keys), icon: const Icon(Icons.filter_none, size: 18), label: Text('$words (${keys.length})')),
                );
        },
      );
}
