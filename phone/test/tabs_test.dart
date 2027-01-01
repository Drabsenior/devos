// The tabs in the middle of the Mac's workspace (ADR 0037): running builds get one by themselves, chats and sessions
// when you open them.
// SHOTS=<folder> flutter test --update-goldens test/tabs_test.dart saves pictures of the row, dark and light.
import 'dart:io';

import 'package:devos_phone/compose.dart';
import 'package:devos_phone/desktop_shell.dart';
import 'package:devos_phone/live_screen.dart';
import 'package:devos_phone/look.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/tabs.dart';
import 'package:devos_phone/workspace.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Mac extends Store {
  int asked = 0;   // how often a session's activity was asked for
  @override
  Future<List<Json>> projectsToPick() async => [
        {'name': 'demo', 'folder': '/Users/x/demo', 'kind': 'linked'},
        {'name': 'shop', 'folder': '/Users/x/shop', 'kind': 'linked'},
      ];
  @override
  Future<void> refreshSessions() async {}
  @override
  Future<void> refreshDue() async {}
  @override
  Future<void> loadTaskLog(String taskId) async {}
  @override
  Future<Json> sessionActivity(String id) async {
    asked++;
    return {'id': id, 'project': 'demo', 'status': 'working', 'running': true, 'title': 'Terminal work', 'steps': [], 'last_at': '2026-12-28T10:00:00Z', 'where': 'Terminal'};
  }

  /// As an event from the Mac would.
  void task(String id, String status, {String? project, String? prompt}) {
    final old = tasks[id];
    tasks[id] = {
      'id': id,
      'project': project ?? old?['project'] ?? 'demo',
      'prompt': prompt ?? old?['prompt'] ?? 'Build $id',
      'status': status,
      'created_at': old?['created_at'] ?? '2026-12-2${tasks.length}T10:00:00Z',
      'updated_at': '2026-12-28T10:00:00Z',
    };
    notifyListeners();
  }
}

/// A tab's title in the row (the same words are also in the lists beside it).
Finder _tab(String title) => find.descendant(of: find.byType(TabStrip), matching: find.text(title));

/// The build page in front (the others are there, but behind).
String? _front(WidgetTester t) => t.widgetList<TaskScreen>(find.byType(TaskScreen)).map((s) => s.taskId).singleOrNull;

Future<(_Mac, GlobalKey<WorkspaceState>)> _open(WidgetTester t, void Function(_Mac) setUp) async {
  SharedPreferences.setMockInitialValues({});
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(1500, 900);
  addTearDown(t.view.reset);
  final store = _Mac()..synced = true;
  setUp(store);
  final key = GlobalKey<WorkspaceState>();
  await t.pumpWidget(MaterialApp(home: Scaffold(body: Workspace(key: key, store: store))));
  await _settle(t);
  return (store, key);
}

/// Not pumpAndSettle: a running build's page has a spinner.
Future<void> _settle(WidgetTester t) async {
  for (var i = 0; i < 6; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

/// A tab's own box (its colour, its outline).
Finder _box(String title) => find.ancestor(of: _tab(title), matching: find.byType(Container)).first;
BoxDecoration _decoration(WidgetTester t, String title) => t.widget<Container>(_box(title)).decoration as BoxDecoration;

/// The colour a tab is filled with; null: none.
Color? _tint(WidgetTester t, String title) => _decoration(t, title).color;

void main() {
  setUpAll(() async {
    if (Platform.environment['SHOTS'] == null) return;
    final root = File(Platform.resolvedExecutable).parent.parent.parent.parent.parent.path;   // flutter/bin/cache/…
    final fonts = [for (final p in [root, '${Platform.environment['HOME']}/Development/flutter/bin/cache']) Directory('$p/artifacts/material_fonts')].firstWhere((d) => d.existsSync());
    Future<ByteData> read(String f) async => ByteData.sublistView(File('${fonts.path}/$f').readAsBytesSync());
    await (FontLoader('Roboto')..addFont(read('Roboto-Regular.ttf'))..addFont(read('Roboto-Medium.ttf'))..addFont(read('Roboto-Bold.ttf'))).load();
    await (FontLoader('MaterialIcons')..addFont(read('MaterialIcons-Regular.otf'))).load();
  });

  testWidgets('each state has its own solid colour, and the tab you are on stands out', (t) async {
    final (store, _) = await _open(t, (s) {
      for (final (i, name) in ['Working', 'Done', 'Broke', 'Halted'].indexed) {
        s.task('a$i', 'running', prompt: name);
      }
      s.task('a4', 'waiting_you', prompt: 'Asks');
    });
    store.task('a1', 'done');
    store.task('a2', 'failed');
    store.task('a3', 'interrupted');
    await _settle(t);
    final titles = ['● Working', '✓ Done', '✕ Broke', '■ Halted', '✋ Asks'];
    expect([for (final x in titles) _tint(t, x)], [for (final s in [TabState.running, TabState.finished, TabState.failed, TabState.stopped, TabState.needsYou]) s.color]);

    // On a running one: still its colour, but taller than the others, outlined, with a shadow.
    await t.tap(_tab('● Working'));
    await _settle(t);
    final on = _decoration(t, '● Working'), off = _decoration(t, '✓ Done');
    expect(on.color, TabState.running.color);
    final dark = Theme.of(t.element(find.byType(Workspace))).colorScheme.onSurface;
    expect((on.border as Border).top, BorderSide(color: dark, width: 3));
    expect((off.border as Border).top.color, Colors.transparent);
    expect(on.boxShadow, isNotEmpty);
    expect(off.boxShadow, isNull);
    final plate = find.byType(DecoratedBox);
    double height(String title) => t.getSize(find.descendant(of: _box(title), matching: plate).first).height;
    expect(height('● Working'), greaterThan(height('✓ Done')));
    // The thicker outline takes no more room: picking a tab doesn't move the ones after it.
    final before = t.getTopLeft(_tab('✕ Broke'));
    await t.tap(_tab('✓ Done'));
    await _settle(t);
    expect(t.getTopLeft(_tab('✕ Broke')), before);
    expect(t.takeException(), isNull);
  });

  for (final brightness in Brightness.values) {
    testWidgets('picture of the row, ${brightness.name}', (t) async {
      final dir = Platform.environment['SHOTS'];
      SharedPreferences.setMockInitialValues({});
      t.view.devicePixelRatio = 2;
      t.view.physicalSize = const Size(3000, 1400);
      addTearDown(t.view.reset);
      final store = _Mac()..synced = true;
      for (final (i, name) in ['Working', 'Done', 'Broke', 'Halted'].indexed) {
        store.task('a$i', 'running', prompt: 'Build: $name');
      }
      store.task('a4', 'waiting_you', prompt: 'Build: Asks you');
      await t.pumpWidget(MaterialApp(debugShowCheckedModeBanner: false, theme: lookTheme(const Look(), brightness), home: Scaffold(body: Workspace(store: store))));
      await _settle(t);
      store.task('a1', 'done');
      store.task('a2', 'failed');
      store.task('a3', 'interrupted');
      await _settle(t);
      for (final (name, tab) in [('new', 'New note'), ('running', '● Build: Working')]) {
        await t.tap(_tab(tab));
        await _settle(t);
        if (dir != null) await expectLater(find.byType(MaterialApp), matchesGoldenFile('$dir/tabs-${brightness.name}-$name.png'));
      }
      expect(t.takeException(), isNull);
    });
  }

  testWidgets('a tab is filled with how it is doing; what is over stays so until you look', (t) async {
    final (store, key) = await _open(t, (s) {
      s.task('a1', 'running', prompt: 'One');
      s.task('a2', 'running', prompt: 'Two');
      s.task('a3', 'running', prompt: 'Three');
      s.task('a4', 'waiting_you', prompt: 'Asks');
    });
    final running = _tint(t, '● One'), needs = _tint(t, '✋ Asks');
    expect(running, isNotNull);
    expect(needs, isNotNull);
    expect(needs, isNot(running));

    store.task('a1', 'done');
    store.task('a2', 'failed');
    store.task('a3', 'interrupted');
    await _settle(t);
    final finished = _tint(t, '✓ One'), failed = _tint(t, '✕ Two'), stopped = _tint(t, '■ Three');
    expect({running, needs, finished, failed, stopped}, hasLength(5));

    // Looked at, then left: no colour any more. The others keep theirs.
    await t.tap(_tab('✓ One'));
    await _settle(t);
    await t.tap(_tab('New note'));
    await _settle(t);
    expect(_tint(t, '✓ One'), isNull);
    expect(_tint(t, '✕ Two'), failed);

    // It runs again and finishes while you're elsewhere: news again.
    store.task('a1', 'running');
    await _settle(t);
    expect(_tint(t, '● One'), running);
    store.task('a1', 'done');
    await _settle(t);
    expect(_tint(t, '✓ One'), finished);

    // Waiting for you isn't looked away.
    await t.tap(_tab('✋ Asks'));
    await _settle(t);
    await t.tap(_tab('New note'));
    await _settle(t);
    expect(_tint(t, '✋ Asks'), needs);

    // A running build that asks you something (a request DevOS holds) needs you too.
    store.task('a1', 'running');
    store.needs['r1'] = {'id': 'r1', 'task_id': 'a1', 'status': 'open', 'kind': 'info', 'title': 'Which account?', 'created_at': '2026-12-28T10:00:00Z'};
    store.task('a1', 'running');
    await _settle(t);
    expect(_tint(t, '● One'), needs);
    key.currentState!.nextTab(1);
    await _settle(t);
    expect(t.takeException(), isNull);
  });

  testWidgets('a build that finishes while you are on another page or in another app has not been looked at', (t) async {
    SharedPreferences.setMockInitialValues({});
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(1500, 900);
    addTearDown(t.view.reset);
    addTearDown(() => t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed));
    final store = _Mac()..synced = true;
    store.task('a1', 'running', prompt: 'One');
    final shown = ValueNotifier(0);
    await t.pumpWidget(MaterialApp(
      home: Scaffold(
        body: ValueListenableBuilder(
          valueListenable: shown,
          builder: (context, at, _) => IndexedStack(index: at, children: [Workspace(store: store), const SizedBox()]),
        ),
      ),
    ));
    await _settle(t);
    await t.tap(_tab('● One'));
    await _settle(t);

    shown.value = 1;   // another page of the app, the tab still in front on the workspace
    await _settle(t);
    store.task('a1', 'done');
    await _settle(t);
    Color? tint() => (t
            .widget<Container>(find.ancestor(of: find.text('✓ One', skipOffstage: false), matching: find.byType(Container, skipOffstage: false)).first)
            .decoration as BoxDecoration)
        .color;
    final plain = Theme.of(t.element(find.byType(Workspace, skipOffstage: false))).colorScheme.surface;
    expect(tint(), isNot(plain));
    shown.value = 0;   // back: you're looking at it
    await _settle(t);
    expect(tint(), plain);

    // The same with another app in front.
    store.task('a1', 'running');
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await _settle(t);
    store.task('a1', 'done');
    await _settle(t);
    expect(tint(), isNot(plain));
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await _settle(t);
    expect(tint(), plain);
    expect(t.takeException(), isNull);
  });

  testWidgets('running builds get tabs by themselves, without taking you off the note box', (t) async {
    final (store, _) = await _open(t, (s) {
      s.task('a1', 'running', prompt: 'Fix the total');
      s.task('a2', 'done', prompt: 'Old work');
      s.task('a3', 'waiting_you', prompt: 'Which colour', project: 'shop');
    });
    expect(_tab('● Fix the total'), findsOneWidget);
    expect(_tab('✋ Which colour'), findsOneWidget);
    expect(_tab('✓ Old work'), findsNothing);
    expect(_tab('New note'), findsOneWidget);
    expect(find.byType(NoteBox), findsOneWidget);
    expect(find.byType(TaskScreen), findsNothing);   // not even built until you look

    store.task('a4', 'running', prompt: 'Started later');
    await _settle(t);
    expect(_tab('● Started later'), findsOneWidget);
    expect(find.byType(NoteBox), findsOneWidget);

    // It finishes: the tab stays, and says so.
    store.task('a4', 'done');
    await _settle(t);
    expect(_tab('✓ Started later'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('no tabs, no row', (t) async {
    await _open(t, (s) => s.task('a1', 'done'));
    expect(find.byType(TabStrip), findsNothing);
  });

  testWidgets('switching shows each build as you left it; only the one in front counts as looked at', (t) async {
    final (store, _) = await _open(t, (s) {
      s.task('a1', 'done', prompt: 'First');
      s.task('a2', 'running', prompt: 'Second', project: 'shop');
      s.task('a3', 'running', prompt: 'Third');
    });
    await t.tap(_tab('● Second'));
    await _settle(t);
    expect(_front(t), 'a2');
    expect(store.isOnScreen('a2'), isTrue);
    // The side panels and the terminal follow the build's project.
    expect(find.text('CHATS · shop'), findsOneWidget);
    expect(find.text('~/shop'), findsOneWidget);   // in the list of projects; the middle has no header

    await t.tap(_tab('● Third'));
    await _settle(t);
    expect(_front(t), 'a3');
    expect(store.isOnScreen('a3'), isTrue);
    expect(store.isOnScreen('a2'), isFalse);
    expect(find.text('CHATS · demo'), findsOneWidget);
    await t.enterText(find.byType(TextField).last, 'half a sentence');

    await t.tap(_tab('New note'));
    await _settle(t);
    expect(find.byType(NoteBox), findsOneWidget);
    expect(find.byType(TaskScreen), findsNothing);
    expect(store.isOnScreen('a3'), isFalse);
    expect(find.text('CHATS'), findsOneWidget);

    await t.tap(_tab('● Third'));
    await _settle(t);
    expect(find.text('half a sentence'), findsOneWidget);
    // Built once and kept: the same page, not a new one.
    expect(find.byType(TaskScreen, skipOffstage: false), findsNWidgets(2));
    expect(t.takeException(), isNull);
  });

  testWidgets('closing: the next one comes forward, and a running build stays closed until it has ended', (t) async {
    final (store, key) = await _open(t, (s) {
      s.task('a1', 'running', prompt: 'First');
      s.task('a2', 'running', prompt: 'Second');
    });
    await t.tap(_tab('● First'));
    await _settle(t);
    await t.tap(find.descendant(of: find.byType(TabStrip), matching: find.byTooltip('Close (⌘W)')).first);
    await _settle(t);
    expect(_tab('● First'), findsNothing);
    expect(_front(t), 'a2');

    store.task('a1', 'running');   // still going: not opened again behind your back
    await _settle(t);
    expect(_tab('● First'), findsNothing);
    store.task('a1', 'done');
    await _settle(t);
    store.task('a1', 'running');   // it runs again: its tab is back
    await _settle(t);
    expect(_tab('● First'), findsOneWidget);
    expect(_front(t), 'a2');

    key.currentState!.closeTab();
    await _settle(t);
    expect(_front(t), 'a1');
    key.currentState!.closeTab();
    await _settle(t);
    expect(find.byType(NoteBox), findsOneWidget);
    expect(find.byType(TabStrip), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('a finished build, a note and a session from the lists open as tabs, once each', (t) async {
    final (store, _) = await _open(t, (s) {
      s.task('a1', 'done', prompt: 'Old work');
      s.ideas['n1'] = {'id': 'n1', 'title': 'A thought', 'text': 'A thought', 'project': 'demo', 'status': 'idea', 'created_at': '2026-12-20T10:00:00Z'};
      s.ideas['n2'] = {'id': 'n2', 'title': 'Elsewhere', 'text': 'Elsewhere', 'project': 'shop', 'status': 'idea', 'created_at': '2026-12-19T10:00:00Z'};
      s.liveSessions = [{'id': 'c1', 'status': 'working', 'running': true, 'title': 'Terminal work', 'project': 'demo', 'where': 'Terminal'}];
    });
    await t.tap(find.text('A thought'));   // the notes on the right
    await _settle(t);
    expect(_tab('A thought'), findsOneWidget);
    expect(find.byType(NoteScreen), findsOneWidget);
    expect(find.text('Elsewhere'), findsOneWidget);   // the list you picked from stays as it was

    await t.tap(find.text('demo').first);
    await _settle(t);
    expect(find.text('New note in demo'), findsOneWidget);
    await t.tap(find.text('Old work'));   // the project's chats on the left
    await _settle(t);
    expect(_front(t), 'a1');
    expect(_tab('✓ Old work'), findsOneWidget);
    await t.tap(_tab('New note'));
    await _settle(t);
    expect(find.text('New note in demo'), findsOneWidget);
    await _settle(t);
    await t.tap(find.text('Old work').first);
    await _settle(t);
    expect(_tab('✓ Old work'), findsOneWidget);

    await t.tap(find.text('Terminal work').last);   // running everywhere
    await _settle(t);
    expect(_tab('● Terminal work'), findsOneWidget);
    expect(find.byType(LiveSessionScreen), findsOneWidget);
    // A session behind another tab isn't asked about.
    final before = store.asked;
    await t.pump(const Duration(seconds: 7));
    expect(store.asked, greaterThan(before));
    await t.tap(_tab('A thought'));
    await _settle(t);
    final behind = store.asked;
    await t.pump(const Duration(seconds: 7));
    expect(store.asked, behind);
    await t.tap(_tab('● Terminal work'));
    await _settle(t);
    expect(store.asked, behind + 1);
    expect(t.takeException(), isNull);
  });

  testWidgets('the Done list is for the same project as the notes, and stays so from a note tab', (t) async {
    await _open(t, (s) {
      s.ideas['n1'] = {'id': 'n1', 'title': 'A thought', 'text': 'A thought', 'project': 'demo', 'status': 'idea', 'created_at': '2026-12-20T10:00:00Z'};
      s.ideas['n2'] = {'id': 'n2', 'title': 'Built one', 'text': 'Built one', 'project': 'shop', 'status': 'deployed', 'in_done': true, 'created_at': '2026-12-19T10:00:00Z', 'updated_at': '2026-12-21T10:00:00Z'};
    });
    await t.tap(find.text('A thought'));
    await _settle(t);
    expect(_tab('A thought'), findsOneWidget);
    expect(find.text('1 built'), findsOneWidget);   // every project's, as the list is
    await t.tap(find.text('1 built'));
    await _settle(t);
    await t.tap(find.text('Built one'));
    await _settle(t);
    expect(_tab('Built one'), findsOneWidget);
    expect(_tab('A thought'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('pages opened from a tab: a diff stays in it, a build or a conversation gets its own', (t) async {
    final (store, _) = await _open(t, (s) {
      s.ideas['n1'] = {'id': 'n1', 'title': 'The idea', 'text': 'The idea', 'project': 'demo', 'status': 'building', 'task_id': 'a1', 'created_at': '2026-12-20T10:00:00Z'};
      s.task('a1', 'running', prompt: 'Build it');
    });
    await t.tap(_tab('● Build it'));
    await _settle(t);
    // A running build stays when you open its conversation; that gets the tab beside it.
    await t.tap(find.byTooltip('More'));
    await _settle(t);
    await t.tap(find.text('Open the conversation'));
    await _settle(t);
    expect(_tab('● Build it'), findsOneWidget);
    expect(_tab('The idea'), findsOneWidget);
    expect(find.byType(NoteScreen), findsOneWidget);

    // A page with no tab of its own opens above, in the tab you're on.
    final nav = Navigator.of(t.element(find.byType(NoteScreen)));
    nav.push(MaterialPageRoute<void>(builder: (_) => const Scaffold(body: Text('a diff'))));
    await _settle(t);
    await t.tap(_tab('● Build it'));
    await _settle(t);
    expect(find.text('a diff'), findsNothing);
    await t.tap(_tab('The idea'));
    await _settle(t);
    expect(find.text('a diff'), findsOneWidget);
    nav.pop();
    await _settle(t);

    // Moved to another project: the new build takes the old one's place.
    await t.tap(_tab('● Build it'));
    await _settle(t);
    store.task('a2', 'queued', prompt: 'Moved', project: 'shop');
    Navigator.of(t.element(find.byType(TaskScreen))).pushReplacement(MaterialPageRoute<void>(builder: (_) => TaskScreen(store: store, taskId: 'a2')));
    await _settle(t);
    expect(_tab('● Build it'), findsNothing);
    expect(_tab('Moved'), findsOneWidget);
    expect(_front(t), 'a2');

    // Something slow in a tab you've left makes its tab without pulling you to it.
    final behind = Navigator.of(t.element(find.byType(TaskScreen)));
    await t.tap(_tab('New note'));
    await _settle(t);
    store.task('a3', 'done', prompt: 'Came later');
    behind.push(MaterialPageRoute<void>(builder: (_) => TaskScreen(store: store, taskId: 'a3')));
    await _settle(t);
    expect(_tab('✓ Came later'), findsOneWidget);
    expect(find.byType(NoteBox), findsOneWidget);

    // A note that closes its own page (merged away) takes its tab with it.
    await t.tap(_tab('The idea'));
    await _settle(t);
    Navigator.of(t.element(find.byType(NoteScreen))).pop();
    await _settle(t);
    expect(_tab('The idea'), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('⌃Tab goes round the tabs and ⌘W closes one', (t) async {
    SharedPreferences.setMockInitialValues({});
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(1500, 900);
    addTearDown(t.view.reset);
    final store = _Mac()..synced = true;
    store.task('a1', 'running', prompt: 'First');
    store.task('a2', 'running', prompt: 'Second');
    await t.pumpWidget(MaterialApp(home: DesktopShell(store: store)));
    await _settle(t);

    Future<void> keys(LogicalKeyboardKey held, LogicalKeyboardKey key) async {
      await t.sendKeyDownEvent(held);
      await t.sendKeyEvent(key);
      await t.sendKeyUpEvent(held);
      await _settle(t);
    }

    await keys(LogicalKeyboardKey.metaLeft, LogicalKeyboardKey.digit2);   // Workspace: the app opens on Manager
    await keys(LogicalKeyboardKey.controlLeft, LogicalKeyboardKey.tab);
    expect(_front(t), 'a1');
    // Elsewhere the shortcuts leave the tabs alone.
    await keys(LogicalKeyboardKey.metaLeft, LogicalKeyboardKey.digit1);
    await keys(LogicalKeyboardKey.metaLeft, LogicalKeyboardKey.keyW);
    await keys(LogicalKeyboardKey.controlLeft, LogicalKeyboardKey.tab);
    await keys(LogicalKeyboardKey.metaLeft, LogicalKeyboardKey.digit2);
    expect(_tab('● First'), findsOneWidget);
    expect(_front(t), 'a1');
    await keys(LogicalKeyboardKey.controlLeft, LogicalKeyboardKey.tab);
    expect(_front(t), 'a2');
    await keys(LogicalKeyboardKey.controlLeft, LogicalKeyboardKey.tab);
    expect(find.byType(NoteBox), findsOneWidget);
    await keys(LogicalKeyboardKey.controlLeft, LogicalKeyboardKey.tab);
    expect(_front(t), 'a1');
    await keys(LogicalKeyboardKey.metaLeft, LogicalKeyboardKey.keyW);
    expect(_tab('● First'), findsNothing);
    expect(_front(t), 'a2');
    await keys(LogicalKeyboardKey.metaLeft, LogicalKeyboardKey.keyW);
    expect(find.byType(TabStrip), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('many tabs: the one you go to is brought into view', (t) async {
    final (_, key) = await _open(t, (s) {
      for (var i = 0; i < 9; i++) {
        s.task('a$i', 'running', prompt: 'A build with a rather long name, number $i');
      }
    });
    for (var i = 0; i < 9; i++) {
      key.currentState!.nextTab(1);
      await _settle(t);
    }
    expect(_front(t), 'a8');
    final row = t.getRect(find.byType(TabStrip));
    final last = t.getRect(_tab('● A build with a rather long name, number 8'));
    expect(last.right, lessThanOrEqualTo(row.right));
    expect(last.left, greaterThanOrEqualTo(row.left));
    expect(t.takeException(), isNull);
  });
}
