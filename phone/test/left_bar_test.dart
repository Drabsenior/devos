// The Mac app's left bar (asked 2026-12-30: "manager overview notes and things like that i want an option to expand them"):
// icons, or with their names; and the numbers the Workspace's stats fold away unfold there too.
// SHOTS=<folder> flutter test --update-goldens test/left_bar_test.dart saves pictures, with a pop-up in the corner.
import 'dart:io';

import 'package:devos_phone/desktop_shell.dart';
import 'package:devos_phone/due_screen.dart';
import 'package:devos_phone/look.dart';
import 'package:devos_phone/notices.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/usage_screen.dart';
import 'package:devos_phone/workspace.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Mac extends Store {
  @override
  Future<List<Json>> projectsToPick() async => [
        {'name': 'demo', 'folder': '/Users/x/demo', 'kind': 'linked'},
      ];
  @override
  Future<void> refreshSessions() async {}
  @override
  Future<void> refreshDue() async {}
  @override
  Future<void> refreshUsage({bool check = false}) async {}
  @override
  Future<void> refreshManager(String project) async {}
}

_Mac _store() {
  final s = _Mac()..synced = true;
  s.usage = {
    'windows': [
      {'window': 'five_hour', 'label': 'Session', 'utilization': 57.4, 'resets_at': DateTime.now().add(const Duration(hours: 2)).toUtc().toIso8601String()},
      {'window': 'seven_day', 'label': 'Week', 'utilization': 91, 'resets_at': DateTime.now().add(const Duration(days: 3)).toUtc().toIso8601String()},
    ],
    'today': {'tasks': 3, 'tasks_tokens': 2750000, 'thoughts': 4},
    'week': {'tasks': 9, 'tasks_tokens': 9750000, 'thoughts': 8},
  };
  s.due = {
    'items': [
      {'id': 'd1', 'title': 'Late one', 'days': -2, 'project': 'demo', 'source': 'thread'},
    ],
  };
  s.tasks['t1'] = {'id': 't1', 'project': 'demo', 'prompt': 'Stuck build', 'status': 'needs_you', 'created_at': '2026-12-20T10:00:00Z', 'updated_at': '2026-12-20T10:00:00Z'};
  s.ideas['n1'] = {'id': 'n1', 'title': 'A note to look at', 'project': 'demo', 'status': 'idea', 'created_at': '2026-12-20T10:00:00Z'};
  return s;
}

Future<void> _open(WidgetTester t, Store s, {Size size = const Size(1400, 900), Map<String, Object> kept = const {}, GlobalKey? key}) async {
  SharedPreferences.setMockInitialValues(kept);
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = size;
  addTearDown(t.view.reset);
  final nav = GlobalKey<NavigatorState>();
  await t.pumpWidget(MaterialApp(
    key: key,
    debugShowCheckedModeBanner: false,
    navigatorKey: nav,
    theme: lookTheme(const Look(), Brightness.dark),
    builder: (_, child) => NoticePopup(store: s, navigator: nav, child: child!),
    home: DesktopShell(store: s),
  ));
  await _settle(t);
}

/// Not pumpAndSettle: some page has a spinner.
Future<void> _settle(WidgetTester t) async {
  for (var i = 0; i < 8; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

Future<void> _tap(WidgetTester t, Finder f) async {
  await t.tap(f);
  await _settle(t);
}

Future<void> _shot(WidgetTester t, String name) async {
  final dir = Platform.environment['SHOTS'];
  if (dir == null) return;
  await expectLater(find.byType(MaterialApp), matchesGoldenFile('$dir/$name.png'));
}

/// On the bar, by its icon's row: the pages have some of the same words.
Finder _named(String name) => find.byWidgetPredicate((w) => w is Text && w.data == name && w.style?.fontSize == 14).hitTestable();

void main() {
  setUpAll(() async {
    if (Platform.environment['SHOTS'] == null) return;
    final root = File(Platform.resolvedExecutable).parent.parent.parent.parent.parent.path;   // flutter/bin/cache/…
    final fonts = [for (final p in [root, '${Platform.environment['HOME']}/Development/flutter/bin/cache']) Directory('$p/artifacts/material_fonts')].firstWhere((d) => d.existsSync());
    Future<ByteData> read(String f) async => ByteData.sublistView(File('${fonts.path}/$f').readAsBytesSync());
    await (FontLoader('Roboto')..addFont(read('Roboto-Regular.ttf'))..addFont(read('Roboto-Medium.ttf'))).load();
    await (FontLoader('MaterialIcons')..addFont(read('MaterialIcons-Regular.otf'))).load();
  });

  testWidgets('it widens to show the names, and stays that way', (t) async {
    await _open(t, _store());
    expect(_named('Reminders'), findsNothing);
    await _tap(t, find.byTooltip('Show names'));
    for (final name in ['Manager', 'Workspace', 'Notes', 'Overview', 'Reminders', 'Claude usage', 'Design']) {
      expect(_named(name), findsOneWidget, reason: name);
    }
    expect((await SharedPreferences.getInstance()).getBool('rail_wide'), isTrue);
    await _tap(t, _named('Workspace'));
    expect(find.byType(Workspace).hitTestable(), findsOneWidget);
    expect(_named('Reminders'), findsOneWidget);   // still wide
    await _shot(t, 'wide');
    await _tap(t, find.byTooltip('Only the icons'));
    expect(_named('Reminders'), findsNothing);
    await _shot(t, 'icons');
    expect(t.takeException(), isNull);
  });

  testWidgets('kept from last time', (t) async {
    await _open(t, _store(), kept: {'rail_wide': true, 'rail_numbers': true});
    expect(_named('Reminders'), findsOneWidget);
    expect(find.text('Tokens today'), findsOneWidget);
  });

  testWidgets('the numbers unfold there, and each leads to its page', (t) async {
    await _open(t, _store());
    expect(find.text('Tokens today'), findsNothing);
    await _tap(t, find.byIcon(Icons.bar_chart));   // from the icons alone: with the names
    for (final x in ['Tokens today', '2.8M', 'Working', 'Needs you', 'To review', 'Due']) {
      expect(find.text(x), findsWidgets, reason: x);
    }
    await _tap(t, find.text('Tokens today'));
    expect(find.byType(UsageScreen).hitTestable(), findsOneWidget);
    await _tap(t, find.text('Needs you').first);
    expect(find.byType(Workspace).hitTestable(), findsOneWidget);
    expect(find.text('Stuck build'), findsWidgets);   // unfolded in the side panel
    expect(_named('Design'), findsOneWidget);   // the rest of the bar still fits
    await _shot(t, 'numbers');
    await _tap(t, find.text('Due').last);
    expect(find.byType(DueScreen).hitTestable(), findsOneWidget);
    await _tap(t, find.byIcon(Icons.bar_chart));
    expect(find.text('Tokens today'), findsNothing);
    expect(_named('Reminders'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('in the smallest window it lies over the page, until you pick something', (t) async {
    await _open(t, _store(), size: const Size(1000, 640), kept: {'rail_wide': true});
    expect(_named('Reminders'), findsNothing);
    expect(find.byIcon(Icons.palette_outlined).hitTestable(), findsOneWidget);   // every icon fits
    await _tap(t, find.byIcon(Icons.code));
    final middle = t.getRect(find.byKey(const ValueKey('middle')));
    await _tap(t, find.byTooltip('Show names'));
    expect(_named('Reminders'), findsOneWidget);
    expect(t.getRect(find.byKey(const ValueKey('middle'))), middle);   // the page keeps its room
    await _shot(t, 'small');
    await _tap(t, _named('Reminders'));
    expect(_named('Reminders').evaluate().length, lessThan(2));
    expect(find.byTooltip('Only the icons'), findsNothing);
    await _tap(t, find.byTooltip('Show names'));
    await t.tapAt(const Offset(700, 400));   // beside it
    await _settle(t);
    expect(find.byTooltip('Only the icons'), findsNothing);
    expect((await SharedPreferences.getInstance()).getBool('rail_wide'), isTrue);   // for a bigger window
    expect(t.takeException(), isNull);
  });

  testWidgets('typed words stay when the bar widens or lies over the page', (t) async {
    await _open(t, _store());
    await _tap(t, find.byIcon(Icons.code));
    await t.enterText(find.widgetWithText(TextField, 'Type or talk…').hitTestable(), 'half a thought');
    await _tap(t, find.byTooltip('Show names'));
    expect(find.text('half a thought'), findsOneWidget);
    t.view.physicalSize = const Size(1000, 640);
    await _settle(t);
    await _tap(t, find.byTooltip('Show names'));
    expect(find.text('half a thought'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('a pop-up on the Mac is a small card in the corner', (t) async {
    final s = _store();
    await _open(t, s);
    await _tap(t, find.byIcon(Icons.code));
    s.popup.value = {'id': 900, 'sound': 'loud', 'title': 'DevOS', 'body': 'demo: a task is waiting for your approval', 'data': {'task_id': 'other'}};
    await _settle(t);
    expect(find.text('Needs your permission').hitTestable(), findsOneWidget);
    await _shot(t, 'card');
  });
}
