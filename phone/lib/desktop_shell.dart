// The desktop app on the Mac: the same screens as the phone, laid out for a big window, like an editor. An icon bar
// on the far left, which widens to show names and the day's numbers (asked 2026-12-30); first the projects' managers, then the workspace (projects, the chat, side panels, a terminal:
// workspace.dart), then lists with what you open in them beside the list, and an Overview in columns. What only the phone
// needs (the Mac's power and internet, Run on phone, offline voice notes, pairing) isn't here.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'activities_screen.dart';
import 'autorun_screen.dart';
import 'busy.dart';
import 'compose.dart';
import 'checked.dart' show ChecksScreen;
import 'due_screen.dart' show DueScreen;
import 'reminders_screen.dart';
import 'ideas_screen.dart';
import 'jobs_screen.dart';
import 'look.dart';
import 'manager_screen.dart';
import 'notices.dart';
import 'overview.dart';
import 'prompts_screen.dart';
import 'run_status.dart' show modelLabel, showClaudePicker;
import 'stats_bar.dart' show Num, otherNumbers;
import 'store.dart';
import 'threads_screen.dart';
import 'usage_screen.dart';
import 'waiting.dart';
import 'workspace.dart';

class _Section {
  const _Section(this.icon, this.label, this.page, {this.split = true, this.empty = '', this.more = false});
  final IconData icon;
  final String label;
  final Widget Function(Store) page;
  /// A list, with what you open in it shown beside it.
  final bool split;
  /// What the empty side says before you pick something.
  final String empty;
  /// Below the line: settings-like pages.
  final bool more;
}

final _sections = <_Section>[
  // First, and what the app opens on (asked 2026-12-28): one manager per project (ADR 0034).
  _Section(Icons.support_agent, 'Manager', (s) => ManagerScreen(store: s), split: false),
  _Section(Icons.code, 'Workspace', (s) => Workspace(store: s), split: false),
  // Near the top (asked 2026-12-29: "where I navigate most").
  _Section(Icons.notes, 'Notes', (s) => NotesScreen(store: s), empty: 'Pick a note'),
  _Section(Icons.dashboard_outlined, 'Overview', (s) => OverviewScreen(store: s), split: false),
  // What needs you, what's working, and what finished lately (asked 2026-12-24, and again 2026-12-28).
  _Section(Icons.bolt_outlined, 'Now', (s) => JobsScreen(store: s), empty: 'Pick something to see it'),
  _Section(Icons.account_tree_outlined, 'Threads', (s) => ThreadsScreen(store: s), empty: 'Pick a thread to see where it stands'),
  _Section(Icons.checklist, 'Reminders', (s) => RemindersScreen(store: s), split: false),
  _Section(Icons.alarm, 'Due', (s) => DueScreen(store: s), empty: 'Pick something due'),
  _Section(Icons.verified_outlined, 'Checked', (s) => ChecksScreen(store: s), empty: 'Pick an item'),
  _Section(Icons.inbox_outlined, 'Activities', (s) => ActivitiesScreen(store: s), empty: 'Pick an activity'),
  _Section(Icons.history, 'Claude sessions', (s) => PromptsScreen(store: s), empty: 'Pick a session or a project'),
  _Section(Icons.notifications_none, 'Notifications', (s) => NoticesScreen(store: s), empty: 'Pick a notification'),
  // Finished work that still needs a step from you (asked 2026-12-28): builds to keep, a new DevOS to install.
  _Section(Icons.system_update_alt, 'Waiting for you', (s) => WaitingScreen(store: s), split: false),
  _Section(Icons.folder_outlined, 'Projects', (s) => ProjectsListScreen(store: s), empty: 'Pick a project', more: true),
  _Section(Icons.speed, 'Claude usage', (s) => UsageScreen(store: s), split: false, more: true),
  _Section(Icons.schedule, 'Automatic runs', (s) => AutoRunScreen(store: s), split: false, more: true),
];

final _workspaceAt = _sections.indexWhere((s) => s.label == 'Workspace');

class DesktopShell extends StatefulWidget {
  const DesktopShell({super.key, required this.store});
  final Store store;

  @override
  State<DesktopShell> createState() => _DesktopShellState();
}

class _DesktopShellState extends State<DesktopShell> {
  int _at = 0;
  // A section is built the first time you open it (the notifications page marks them seen when it opens), then kept
  // with its place, like tabs.
  final _opened = <int>{0};
  final _navs = List.generate(_sections.length, (_) => GlobalKey<NavigatorState>());
  final _splits = List.generate(_sections.length, (_) => GlobalKey<_SplitPaneState>());
  final _workspace = GlobalKey<WorkspaceState>();
  final _keys = FocusNode(debugLabel: 'shell');
  // The left bar with names, and the numbers unfolded on it: kept on this Mac.
  bool _wide = false, _numbers = false;
  /// In a window too small for the wide bar beside a page, it lies over the page until you pick something.
  bool _peek = false;
  static const _roomForWide = 1180.0;

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((p) {
      if (!mounted) return;
      setState(() {
        _wide = p.getBool('rail_wide') ?? false;
        _numbers = p.getBool('rail_numbers') ?? false;
      });
    }).ignore();
  }

  void _setBar({bool? wide, bool? numbers, required bool small}) {
    setState(() {
      if (small) {
        _peek = wide ?? _peek;
      } else {
        _wide = wide ?? _wide;
      }
      _numbers = numbers ?? _numbers;
    });
    SharedPreferences.getInstance().then((p) async {
      await p.setBool('rail_wide', _wide);
      await p.setBool('rail_numbers', _numbers);
    }).ignore();
  }

  /// A number on the left bar: the page it's about.
  void _openNumber(Num n) => switch (n) {
        Num.tokens => _show('Claude usage'),
        Num.working || Num.review => _show('Now'),
        Num.needs => _inWorkspace((w) => w.showNeeds()),
        Num.due => _show('Due'),
      };

  void _show(String label) {
    final i = _sections.indexWhere((s) => s.label == label);
    if (i != _at) _go(i);
  }

  Widget _rail({required bool wide, required bool small}) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) => _Rail(
          store: widget.store,
          at: _at,
          wide: wide,
          numbers: _numbers,
          onPick: _go,
          onNumber: (n) {
            if (_peek) setState(() => _peek = false);
            _openNumber(n);
          },
          onWide: () => _setBar(wide: !wide, small: small),
          // From the icons alone they open with the names: there is no room for them otherwise.
          onNumbers: () => wide ? _setBar(numbers: !_numbers, small: small) : _setBar(wide: true, numbers: true, small: small),
        ),
      );

  @override
  void dispose() {
    _keys.dispose();
    super.dispose();
  }

  void _go(int i) {
    if (_peek) setState(() => _peek = false);
    if (i == _at) {
      // Again: back to the section's start.
      _navs[i].currentState?.popUntil((r) => r.isFirst);
      _splits[i].currentState?.clear();
      if (i == _workspaceAt) _workspace.currentState?.home();
      return;
    }
    setState(() {
      _at = i;
      _opened.add(i);
    });
    // Leaving a section drops the focus its page had, to above the shortcuts: take it back, or ⌘1, ⌘W and ⌃Tab do
    // nothing until you click into something. After the frame and the focus changes it made.
    WidgetsBinding.instance.addPostFrameCallback((_) => scheduleMicrotask(() {
          if (mounted && !_keys.hasFocus) _keys.requestFocus();
        }));
  }

  void _inWorkspace(void Function(WorkspaceState) f) {
    if (_at != _workspaceAt) _go(_workspaceAt);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final w = _workspace.currentState;
      if (w != null) f(w);
    });
  }

  /// The workspace's tabs, only while you're on it.
  void _tab(void Function(WorkspaceState) f) {
    final w = _workspace.currentState;
    if (_at == _workspaceAt && w != null) f(w);
  }

  @override
  Widget build(BuildContext context) {
    final store = widget.store;
    return CallbackShortcuts(
      bindings: {
        for (var i = 0; i < 9 && i < _sections.length; i++)
          SingleActivator(LogicalKeyboardKey(LogicalKeyboardKey.digit1.keyId + i), meta: true): () => _go(i),
        const SingleActivator(LogicalKeyboardKey.keyN, meta: true): () => showCompose(context, store),
        const SingleActivator(LogicalKeyboardKey.keyL, meta: true): () => _inWorkspace((w) => w.newChat()),
        const SingleActivator(LogicalKeyboardKey.backquote, control: true): () => _inWorkspace((w) => w.toggleTerminal()),
        const SingleActivator(LogicalKeyboardKey.keyW, meta: true): () => _tab((w) => w.closeTab()),
        const SingleActivator(LogicalKeyboardKey.tab, control: true): () => _tab((w) => w.nextTab(1)),
        const SingleActivator(LogicalKeyboardKey.tab, control: true, shift: true): () => _tab((w) => w.nextTab(-1)),
      },
      child: Focus(
        focusNode: _keys,
        autofocus: true,
        child: Scaffold(
          body: LayoutBuilder(builder: (context, box) {
            final small = box.maxWidth < _roomForWide, over = small && _peek;
            return Stack(children: [
              Positioned.fill(
                child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  _rail(wide: _wide && !small, small: small),
                  const VerticalDivider(width: 1),
                  Expanded(
                    child: ListenableBuilder(
                      listenable: store,
                      builder: (context, _) => IndexedStack(
                        // Nothing loaded and no answer: say so instead of empty lists. The pages stay behind it, as you left them.
                        index: store.unreached ? _sections.length : _at,
                        children: [
                          for (final (i, s) in _sections.indexed)
                            !_opened.contains(i)
                                ? const SizedBox.shrink()
                                : i == _workspaceAt
                                    ? Workspace(key: _workspace, store: store)
                                    : s.split
                                        ? SplitPane(key: _splits[i], list: s.page(store), empty: s.empty, listKey: _navs[i])
                                        : Navigator(key: _navs[i], onGenerateRoute: (_) => MaterialPageRoute(builder: (_) => s.page(store))),
                          store.unreached ? _Unreached(store: store) : const SizedBox.shrink(),
                        ],
                      ),
                    ),
                  ),
                ]),
              ),
              if (over) ...[
                Positioned.fill(child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: () => setState(() => _peek = false))),
                Positioned(left: 0, top: 0, bottom: 0, child: Material(elevation: 8, child: _rail(wide: true, small: true))),
              ],
            ]);
          }),
        ),
      ),
    );
  }
}

/// In place of empty pages, while the companion on this Mac hasn't answered since the app opened (asked 2026-12-29).
class _Unreached extends StatelessWidget {
  const _Unreached({required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), refused = store.refused;
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 460),
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Icon(refused ? Icons.link_off : Icons.cloud_off, size: 40, color: theme.colorScheme.outline),
            const SizedBox(height: 16),
            Text(refused ? "This app isn't paired with DevOS any more" : "Can't reach DevOS on this Mac",
                textAlign: TextAlign.center, style: theme.textTheme.titleLarge),
            const SizedBox(height: 8),
            Text(
              refused
                  ? 'DevOS is running, but its pairing link has changed. Run "npm run -s pair" in its companion folder, then paste the new link here.'
                  : 'Your projects, notes and tasks come from the DevOS companion, which isn\'t answering. This app keeps trying by itself. '
                      'If it stays like this, run "npm run agent:restart" in the companion folder.',
              textAlign: TextAlign.center,
              style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
            ),
            const SizedBox(height: 20),
            Wrap(spacing: 8, runSpacing: 8, alignment: WrapAlignment.center, children: [
              BusyButton(
                icon: Icons.refresh,
                onPressed: () async {
                  if (!await store.reconnect()) throw Exception("Still can't reach DevOS on this Mac.");
                },
                label: const Text('Try again'),
              ),
              if (refused) OutlinedButton(onPressed: store.unpair, child: const Text('Paste a new link')),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// The far-left bar, as in an editor: the workspace, your other pages, and a few settings. Icons; [wide]: with
/// their names, and with [numbers] the ones the workspace's stats fold away (stats_bar.dart).
class _Rail extends StatelessWidget {
  const _Rail({required this.store, required this.at, required this.wide, required this.numbers, required this.onPick, required this.onNumber, required this.onWide, required this.onNumbers});
  final Store store;
  final int at;
  final bool wide, numbers;
  final void Function(int) onPick;
  final void Function(Num) onNumber;
  final VoidCallback onWide, onNumbers;

  int _badge(String label) => switch (label) {
        'Overview' => store.pending().length + store.openNeeds.length,
        'Notifications' => store.unseenNotices,
        'Now' => needsYouCount(store),
        // Investigated and waiting for your word, and builds to review.
        'Activities' => store.activities.values.where((a) => waitsForWord(a) || a['status'] == 'built').length,
        'Waiting for you' => waitingCount(store),
        _ => 0,
      };

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) => _bar(context, box.maxHeight));

  Widget _bar(BuildContext context, double height) {
    final theme = Theme.of(context);
    // In a low window the icons sit closer together, so that all of them show: the sections, the names, "+", the numbers,
    // Claude for builds and Design; 65 is the rest of the bar (its line, the dot, the space at both ends), and the numbers
    // unfolded take 30 each. In the lowest window with those it scrolls.
    final unfolded = wide && numbers;
    final each = ((height - 65 - (unfolded ? 30 * Num.values.length : 0)) / (_sections.length + 5)).clamp(27.0, 46.0);
    final quiet = theme.colorScheme.onSurfaceVariant;
    Widget item(IconData icon, String name, String tip, bool on, VoidCallback onTap, {int badge = 0, Widget? end}) {
      final color = on ? theme.colorScheme.onSecondaryContainer : quiet;
      return Tooltip(
        message: tip,
        waitDuration: const Duration(milliseconds: 300),
        child: Padding(
          padding: EdgeInsets.symmetric(horizontal: 8, vertical: each < 40 ? 1 : 3),
          child: Material(
            color: on ? theme.colorScheme.secondaryContainer : Colors.transparent,
            borderRadius: rounded(context, 10),
            child: InkWell(
              borderRadius: rounded(context, 10),
              onTap: onTap,
              child: SizedBox(
                width: wide ? null : 44,
                height: each - (each < 40 ? 2 : 6),
                child: wide
                    ? Row(children: [
                        const SizedBox(width: 11),
                        Icon(icon, size: 22, color: color),
                        const SizedBox(width: 12),
                        Expanded(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyMedium?.copyWith(color: color))),
                        if (badge > 0) Badge(label: Text('$badge')),
                        ?end,
                        const SizedBox(width: 10),
                      ])
                    : Center(
                        child: Badge(
                          isLabelVisible: badge > 0,
                          label: Text('$badge'),
                          child: Icon(icon, size: 22, color: color),
                        ),
                      ),
              ),
            ),
          ),
        ),
      );
    }

    Widget section(int i) {
      final s = _sections[i];
      return item(s.icon, s.label, i < 9 ? '${s.label}   ⌘${i + 1}' : s.label, i == at, () => onPick(i), badge: _badge(s.label));
    }

    final claude = store.claude;
    return ColoredBox(
      color: theme.colorScheme.surfaceContainerLow,
      child: SizedBox(
        width: wide ? 208 : 61,
        child: SingleChildScrollView(
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: height),
            child: Column(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              Column(children: [
                const SizedBox(height: 10),
                item(wide ? Icons.menu_open : Icons.menu, 'Hide names', wide ? 'Only the icons' : 'Show names', false, onWide),
                item(Icons.add, 'New note or task', 'New note or task   ⌘N', false, () => showCompose(context, store)),
                const Padding(padding: EdgeInsets.symmetric(horizontal: 14, vertical: 6), child: Divider(height: 1)),
                for (var i = 0; i < _sections.length; i++)
                  if (!_sections[i].more) section(i),
              ]),
              Column(children: [
                item(Icons.bar_chart, 'Numbers', 'Tokens today, working, needs you, to review, due', false, onNumbers,
                    end: Icon(unfolded ? Icons.expand_less : Icons.expand_more, size: 18, color: quiet)),
                if (unfolded)
                  for (final n in otherNumbers(store))
                    InkWell(
                      onTap: () => onNumber(n.of),
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(53, 5, 18, 5),
                        child: Row(children: [
                          Expanded(child: Text(n.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall?.copyWith(color: quiet))),
                          Text(n.value, style: theme.textTheme.labelLarge?.copyWith(color: n.color)),
                        ]),
                      ),
                    ),
                for (var i = 0; i < _sections.length; i++)
                  if (_sections[i].more) section(i),
                item(
                  Icons.tune,
                  'Claude for builds',
                  claude == null ? 'Claude for builds' : 'Claude for builds: ${modelLabel(claude['model'] as String?)}${claude['effort'] != null ? ' · ${claude['effort']}' : ''}',
                  false,
                  () => showClaudePicker(context, store),
                ),
                item(Icons.palette_outlined, 'Design', 'Design: corners, colors, text, spacing, sections', false, looks.show),
                // Only when the companion isn't answering: on the Mac itself there's nothing else to know about the connection.
                if (!store.live)
                  Tooltip(
                    message: store.lostSince != null ? "DevOS's companion isn't answering" : 'Connecting…',
                    child: Padding(
                      padding: const EdgeInsets.all(10),
                      child: Icon(Icons.circle, size: 10, color: store.lostSince != null ? Colors.red : Colors.amber),
                    ),
                  ),
                const SizedBox(height: 10),
              ]),
            ]),
          ),
        ),
      ),
    );
  }
}

/// A list on the left; what you open from it on the right. Any page the list opens goes to the right side, which
/// keeps its own Back (a task opened from a project, then its changes); dialogs and sheets stay where they are.
class SplitPane extends StatefulWidget {
  const SplitPane({super.key, required this.list, required this.empty, required this.listKey});
  final Widget list;
  final String empty;
  final GlobalKey<NavigatorState> listKey;

  @override
  State<SplitPane> createState() => _SplitPaneState();
}

class _SplitPaneState extends State<SplitPane> {
  final _detail = GlobalKey<NavigatorState>();

  void clear() => _detail.currentState?.popUntil((r) => r.isFirst);

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) {
        final listWidth = box.maxWidth >= 1100 ? 420.0 : 360.0;
        return Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          SizedBox(
            width: listWidth,
            child: _ListNavigator(
              key: widget.listKey,
              detail: _detail,
              onGenerateRoute: (_) => MaterialPageRoute(builder: (_) => widget.list),
            ),
          ),
          const VerticalDivider(width: 1),
          Expanded(
            child: Navigator(
              key: _detail,
              onGenerateRoute: (_) => PageRouteBuilder(pageBuilder: (context, _, _) => _Empty(text: widget.empty)),
            ),
          ),
        ]);
      });
}

class _Empty extends StatelessWidget {
  const _Empty({required this.text});
  final String text;

  @override
  Widget build(BuildContext context) => Scaffold(
        body: Center(
          child: Text(text, style: Theme.of(context).textTheme.titleMedium?.copyWith(color: Theme.of(context).colorScheme.outline)),
        ),
      );
}

/// The list's own Navigator: a page it opens goes to the pane beside it instead (replacing what was there);
/// sheets and dialogs open over the list as before.
class _ListNavigator extends Navigator {
  const _ListNavigator({super.key, required this.detail, super.onGenerateRoute});
  final GlobalKey<NavigatorState> detail;

  @override
  NavigatorState createState() => _ListNavigatorState();
}

class _ListNavigatorState extends NavigatorState {
  @override
  Future<T?> push<T extends Object?>(Route<T> route) {
    final d = (widget as _ListNavigator).detail.currentState;
    if (route is PageRoute && d != null) {
      d.popUntil((r) => r.isFirst);
      return d.push(route);
    }
    return super.push(route);
  }
}
