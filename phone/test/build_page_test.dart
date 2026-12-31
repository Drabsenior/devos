// A build's page leaves its room to the log (ADR 0046): one bar on top, what Claude waits for folded into a slim bar, both
// bars out of the way while you read, and the whole log on a page of its own. SHOTS=<folder> with --update-goldens saves
// pictures of the pages.
import 'dart:io';

import 'package:devos_phone/build_page.dart';
import 'package:devos_phone/busy.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/scroll_down.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Store extends Store {
  void changed() => notifyListeners();
  @override
  bool get live => true;
  @override
  Future<void> loadTaskLog(String id) async {}
}

const _t = '2026-12-30T09:00:00Z';
const _long = 'Make the content on the build page bigger. It is squeezed by the buttons at the bottom and by the names on the top, so there is hardly room to read what Claude writes.';

List<Json> _log(int n) => [
      for (var i = 0; i < n; i++)
        i % 5 == 4
            ? {'id': i, 'kind': 'text', 'at': _t, 'data': {'text': 'Step $i: the header is now one line, and the **buttons** moved into a menu, so the text has more room.'}}
            : {'id': i, 'kind': 'tool', 'at': _t, 'data': {'title': 'Read lib/file$i.dart'}},
    ];

final _ask = {
  'id': 'a1', 'task_id': 't1', 'status': 'pending', 'tool': 'AskUserQuestion', 'title': 'Claude asks',
  'input': {
    'questions': [
      {'question': 'Where should the switch live?', 'header': 'Switch', 'options': [{'label': 'In settings', 'description': 'With the other choices'}, {'label': 'On the page', 'description': 'Always in sight'}]},
    ],
  },
};

Future<_Store> _open(WidgetTester t, {String status = 'done', bool ask = false, int log = 120, Size size = const Size(384, 832)}) async {
  SharedPreferences.setMockInitialValues({});
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = size;
  t.view.padding = const FakeViewPadding(top: 32, bottom: 24);
  addTearDown(t.view.reset);
  final s = _Store()
    ..synced = true
    ..projects = ['devos-app']
    ..projectDetails = [{'name': 'devos-app', 'folder': '/x/demo', 'works': true}]
    ..tasks['t1'] = {'id': 't1', 'project': 'devos-app', 'prompt': _long, 'status': status, 'created_at': _t, 'updated_at': _t, 'branch': 'devos/t1', 'worktree': '/tmp/x', 'run_model': 'claude-opus-5-6'}
    ..log['t1'] = _log(log);
  if (ask) s.approvals['a1'] = _ask;
  await t.pumpWidget(MaterialApp(key: UniqueKey(), theme: ThemeData(colorSchemeSeed: Colors.indigo, brightness: Brightness.dark), home: const Scaffold(body: Text('Home'))));
  Navigator.of(t.element(find.text('Home'))).push(MaterialPageRoute<void>(builder: (_) => TaskScreen(store: s, taskId: 't1')));
  await _settle(t);
  return s;
}

Future<void> _settle(WidgetTester t) async {
  for (var i = 0; i < 25; i++) {
    await t.pump(const Duration(milliseconds: 40));
  }
}

Future<void> _shot(WidgetTester t, String name) async {
  final dir = Platform.environment['SHOTS'];
  if (dir == null) return;
  await expectLater(find.byType(MaterialApp), matchesGoldenFile('$dir/$name.png'));
}

ScrollPosition _at(WidgetTester t) => t.state<ScrollableState>(find.descendant(of: find.byType(ScrollDown), matching: find.byType(Scrollable)).first).position;
double _left(WidgetTester t) => _at(t).maxScrollExtent - _at(t).pixels;
final _bar = find.byType(BuildBar).hitTestable();
final _box = find.byType(TextField).hitTestable();

void main() {
  setUpAll(() async {
    if (Platform.environment['SHOTS'] == null) return;
    final root = File(Platform.resolvedExecutable).parent.parent.parent.parent.parent.path;   // flutter/bin/cache/…
    final fonts = [for (final p in [root, '${Platform.environment['HOME']}/Development/flutter/bin/cache']) Directory('$p/artifacts/material_fonts')].firstWhere((d) => d.existsSync());
    Future<ByteData> read(String f) async => ByteData.sublistView(File('${fonts.path}/$f').readAsBytesSync());
    await (FontLoader('Roboto')..addFont(read('Roboto-Regular.ttf'))..addFont(read('Roboto-Medium.ttf'))).load();
    await (FontLoader('MaterialIcons')..addFont(read('MaterialIcons-Regular.otf'))).load();
  });
  setUp(() => onMac = false);
  tearDown(() => onMac = Platform.isMacOS);

  testWidgets('the log has most of the page, with the request one tap away', (t) async {
    await _open(t);
    await _shot(t, 'done');
    expect(t.getSize(find.byType(BuildLog)).height, greaterThan(832 * 0.66));
    expect(find.byType(BuildDetails), findsNothing);
    await t.tap(find.textContaining('Make the content'));
    await _settle(t);
    await _shot(t, 'details');
    expect(find.text(_long), findsOneWidget);
    await t.tap(find.byTooltip('More'));
    await _settle(t);
    await _shot(t, 'menu');
    for (final x in ["Terminal in this task's copy", 'Build settings', 'Notifications', 'Home']) {
      expect(find.text(x), findsOneWidget, reason: x);
    }
    await t.tap(find.text('Home').last);
    await _settle(t);
    expect(find.byType(TaskScreen), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('what Claude asks is a slim bar: a tap opens it and closes it, and an answer you started stays', (t) async {
    final s = await _open(t, status: 'waiting_approval', ask: true);
    await _shot(t, 'asks-folded');
    expect(find.text('Claude asks: Where should the switch live?'), findsOneWidget);
    expect(t.getSize(find.byType(AsksBar)).height, lessThan(56));
    expect(find.text('In settings'), findsNothing);
    final tall = t.getSize(find.byType(BuildLog)).height;
    await t.tap(find.byType(AsksBar));
    await _settle(t);
    await _shot(t, 'asks-open');
    await t.tap(find.text('In settings'));
    await t.pump();
    await t.tap(find.byType(AsksBar));
    await _settle(t);
    expect(find.text('In settings'), findsNothing);
    expect(t.getSize(find.byType(BuildLog)).height, tall);
    await t.tap(find.byType(AsksBar));
    await _settle(t);
    expect(t.widget<BusyButton>(find.widgetWithText(BusyButton, 'Answer')).onPressed, isNotNull, reason: 'the pick is still there');
    // Answered: the bar goes, and the next question comes folded again.
    s.approvals.clear();
    s.changed();
    await _settle(t);
    expect(find.byType(AsksBar), findsNothing);
    s.approvals['a2'] = {..._ask, 'id': 'a2'};
    s.changed();
    await _settle(t);
    expect(find.byType(AsksBar), findsOneWidget);
    expect(find.text('In settings'), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('many answers open: a thin line on top and smaller answers leave the message its room', (t) async {
    final s = await _open(t);
    s.log['t1'] = [
      ...s.log['t1']!,
      {'id': 900, 'kind': 'options', 'at': _t, 'data': {'options': [for (var i = 0; i < 24; i++) {'label': 'Choice number $i for this', 'send': 'Do choice $i'}]}},
    ];
    s.changed();
    await _settle(t);
    final folded = t.getSize(find.byType(BuildLog)).height;
    expect(find.text('Review changes'), findsOneWidget);
    await t.tap(find.byType(AsksBar));
    await _settle(t);
    await _shot(t, 'choosing');
    expect(find.byType(BuildBar), findsNothing);
    expect(t.getSize(find.byType(BuildStrip)).height, lessThan(32 + 40), reason: 'the status bar and one thin line');
    expect(find.text('Review changes'), findsNothing);
    expect(t.getSize(find.byType(BuildLog)).height, greaterThan(832 * 0.34));
    // The message on the whole screen, and back to choose.
    await t.tap(find.byTooltip('Full screen'));
    await _settle(t);
    expect(find.byType(BuildLogScreen), findsOneWidget);
    await t.tap(find.byTooltip('Close full screen'));
    await _settle(t);
    // The line opens into the whole bar; folding the answers brings the page back as it was.
    await t.tap(find.byType(BuildStrip));
    await _settle(t);
    expect(find.byType(BuildBar), findsOneWidget);
    expect(find.byType(BuildStrip), findsNothing);
    await t.tap(find.byType(AsksBar));
    await _settle(t);
    expect(t.getSize(find.byType(BuildLog)).height, folded);
    expect(find.text('Review changes'), findsOneWidget);
    await t.tap(find.byType(AsksBar));
    await _settle(t);
    expect(find.byType(BuildStrip), findsOneWidget, reason: 'thin again the next time');
    expect(t.takeException(), isNull);
  });

  testWidgets('scrolling up to read hides both bars, not the question; back at the end they return', (t) async {
    await _open(t, status: 'waiting_approval', ask: true);
    expect(_bar, findsOneWidget);
    await t.drag(find.byType(BuildLog), const Offset(0, 120));   // a look at the lines just above
    await _settle(t);
    expect(_bar, findsOneWidget);
    await t.drag(find.byType(BuildLog), const Offset(0, 500));
    await _settle(t);
    await _shot(t, 'reading');
    expect(_bar, findsNothing);
    expect(_box, findsNothing);
    expect(find.byType(AsksBar).hitTestable(), findsOneWidget);
    expect(t.getSize(find.byType(BuildLog)).height, greaterThan(832 * 0.84));
    final at = _at(t).pixels;
    await _settle(t);
    expect(_at(t).pixels, at, reason: 'it stays where you read');
    await t.tap(find.byTooltip('To the bottom'));
    await _settle(t);
    expect(_bar, findsOneWidget);
    expect(_box, findsOneWidget);
    expect(_left(t), lessThan(1));
    expect(t.takeException(), isNull);
  });

  testWidgets('the words in the box are there again after reading; on a wide window the bars stay', (t) async {
    await _open(t);
    await t.enterText(find.byType(TextField), 'and make it blue');
    await t.drag(find.byType(BuildLog), const Offset(0, 700));
    await _settle(t);
    expect(_box, findsNothing);
    await t.tap(find.byTooltip('To the bottom'));
    await _settle(t);
    expect(find.text('and make it blue').hitTestable(), findsOneWidget);
    t.view.physicalSize = const Size(1000, 832);
    await _settle(t);
    await t.drag(find.byType(BuildLog), const Offset(0, 700));
    await _settle(t);
    expect(_bar, findsOneWidget);
    expect(_box, findsOneWidget);
  });

  testWidgets('full screen: only the log, from where you were reading, and back to where you left it', (t) async {
    final s = await _open(t, status: 'running');
    await t.tap(find.byTooltip('Full screen'));
    await _settle(t);
    await _shot(t, 'full');
    expect(find.byType(BuildLogScreen), findsOneWidget);
    expect(find.byType(TextField).hitTestable(), findsNothing);
    expect(_left(t), lessThan(1));
    s.log['t1'] = [...s.log['t1']!, ..._log(30)];   // it follows the build here too
    s.changed();
    await _settle(t);
    expect(_left(t), lessThan(1));
    await t.drag(find.byType(BuildLog), const Offset(0, 900));
    await _settle(t);
    final first = find.byType(TaskEntry).hitTestable().evaluate().first.widget as TaskEntry;
    await t.tap(find.byTooltip('Close full screen'));
    await _settle(t);
    expect(find.byType(BuildLogScreen), findsNothing);
    expect(find.byWidgetPredicate((w) => w is TaskEntry && w.e['data'] == first.e['data']), findsWidgets, reason: 'the same lines are in sight');
    expect(_left(t), greaterThan(300));
    // In again from the middle: the same place, not the end.
    await t.tap(find.byTooltip('To the bottom'));
    await _settle(t);
    await t.drag(find.byType(BuildLog), const Offset(0, 700));
    await _settle(t);
    final near = _left(t);
    expect(near, greaterThan(400));
    await t.tap(find.byTooltip('Full screen'));
    await _settle(t);
    expect(_left(t), greaterThan(0));
    await t.tap(find.byTooltip('Close full screen'));
    await _settle(t);
    expect(_left(t), closeTo(near, 1));
    expect(t.takeException(), isNull);
  });

  testWidgets('a small phone with large text: nothing runs off the page', (t) async {
    t.platformDispatcher.textScaleFactorTestValue = 1.5;
    addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
    for (final (status, ask) in [('done', false), ('waiting_approval', true), ('interrupted', false), ('queued', false)]) {
      await _open(t, status: status, ask: ask, size: const Size(340, 620));
      expect(t.takeException(), isNull, reason: status);
      if (ask) await t.tap(find.byType(AsksBar));
      await _settle(t);
      expect(t.takeException(), isNull, reason: '$status, open');
    }
  });
}
