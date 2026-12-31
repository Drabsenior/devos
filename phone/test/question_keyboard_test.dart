// A build's question while you type your own answer (2026-12-23: "the one writing is being cut off"): on a phone-sized
// screen with the keyboard open, nothing overflows and the field you type in is wholly on screen, above the keyboard.
import 'package:devos_phone/activities_screen.dart';
import 'package:devos_phone/build_page.dart';
import 'package:devos_phone/busy.dart';
import 'package:devos_phone/notices.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _keyboard = 320.0, _width = 411.0, _height = 890.0;

Json _q(String header, String question, {int options = 3}) => {
      'header': header,
      'question': question,
      'multiSelect': false,
      'options': [
        for (var i = 1; i <= options; i++)
          {'label': '$header choice $i', 'description': 'What choosing number $i means for the build, in a sentence that wraps onto a second line.'},
      ],
    };

Store _asking(List<Json> questions, {List<Json> needs = const [], String status = 'waiting_approval'}) {
  final s = Store();
  s.tasks['t1'] = {
    'id': 't1', 'project': 'demo', 'status': status, 'created_at': '2026-12-23T08:00:00Z',
    'prompt': 'Add a settings page with a dark mode switch, and remember what was picked between launches of the app',
  };
  s.log['t1'] = [
    for (var i = 0; i < 12; i++) {'id': i, 'task_id': 't1', 'kind': 'text', 'at': '2026-12-23T08:00:${10 + i}Z', 'data': {'text': 'Step $i of the work'}},
  ];
  for (final n in needs) {
    s.needs[n['id'] as String] = n;
  }
  if (questions.isNotEmpty) s.approvals['a1'] = {'id': 'a1', 'task_id': 't1', 'status': 'pending', 'tool': 'AskUserQuestion', 'title': 'Claude asks', 'input': {'questions': questions}};
  return s;
}

Json _need(String id, {String status = 'open'}) => {
      'id': id, 'task_id': 't1', 'kind': 'do', 'status': status, 'title': 'Request $id', 'created_at': '2026-12-23T08:01:00Z',
      'steps': '1. Open Settings on the phone.\n2. Turn on wireless debugging.\n3. Come back here and tap Done.',
    };

Future<void> _open(WidgetTester tester, Widget page) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(_width, _height);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: page));
  await _settle(tester);
}

/// Tap the field, and the keyboard slides up.
Future<void> _type(WidgetTester tester, Finder field, String words) async {
  await tester.ensureVisible(field);
  await _settle(tester);
  await tester.tap(field);
  for (var i = 1; i <= 8; i++) {
    tester.view.viewInsets = FakeViewPadding(bottom: _keyboard * i / 8);
    await tester.pump(const Duration(milliseconds: 30));
  }
  await tester.enterText(field, words);
  await _settle(tester);
}

/// The keyboard slides away again.
Future<void> _closeKeyboard(WidgetTester tester) async {
  tester.view.viewInsets = FakeViewPadding.zero;
  await _settle(tester);
}

/// Let scrolling finish (not pumpAndSettle: a working build's spinner never settles).
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 10; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

/// The answers are folded into a slim bar on the build's own page: open it.
Future<void> _unfold(WidgetTester tester) async {
  await tester.tap(find.byType(AsksBar));
  await _settle(tester);
}

void _whollyVisible(WidgetTester tester, Finder field) {
  final r = tester.getRect(field);
  expect(r.top, greaterThanOrEqualTo(kToolbarHeight), reason: 'the field is under the title bar: $r');
  expect(r.bottom, lessThanOrEqualTo(_height - _keyboard), reason: 'the field is behind the keyboard: $r');
  expect(field.hitTestable(), findsOneWidget, reason: 'the field is covered: $r');
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  for (final (name, qs) in [
    ('one question', [_q('Theme', 'Where should the switch live?')]),
    ('three questions', [_q('Theme', 'Where should the switch live?'), _q('Storage', 'Where is the choice kept?'), _q('Default', 'What does a new user get?', options: 4)]),
  ]) {
    testWidgets("the build's page, $name: each answer can be typed and read", (tester) async {
      await _open(tester, TaskScreen(store: _asking(qs), taskId: 't1'));
      await _unfold(tester);
      expect(tester.takeException(), isNull, reason: 'before the keyboard');
      for (var i = 0; i < qs.length; i++) {
        final field = find.byType(TextField).at(i);
        await _type(tester, field, 'My own answer to number $i, long enough that it goes on to a second line of the box');
        expect(tester.takeException(), isNull, reason: 'keyboard open on field $i');
        _whollyVisible(tester, field);
      }
      // Send it without closing the keyboard: the last field brought its buttons along.
      _whollyVisible(tester, find.widgetWithText(BusyButton, 'Answer'));
      await _closeKeyboard(tester);
      expect(tester.takeException(), isNull, reason: 'keyboard closed again');
      expect(find.textContaining('Add a settings page'), findsOneWidget, reason: 'the page is back as it was');
      expect(find.textContaining('My own answer', skipOffstage: false), findsNWidgets(qs.length), reason: 'what you typed is still there');
    });
  }

  testWidgets("the build's page: a question and requests together, and a request's note", (tester) async {
    await _open(tester, TaskScreen(store: _asking([_q('Theme', 'Where should the switch live?')], needs: [_need('n0', status: 'done'), _need('n1'), _need('n2')]), taskId: 't1'));
    await _unfold(tester);
    expect(tester.takeException(), isNull);
    expect(find.text('Where should the switch live?').hitTestable(), findsOneWidget, reason: 'the question comes first');
    final field = find.descendant(of: find.byKey(const ValueKey('need-n1')), matching: find.byType(TextField));
    await _type(tester, field, 'It is on now');
    expect(tester.takeException(), isNull);
    _whollyVisible(tester, field);
    _whollyVisible(tester, find.descendant(of: find.byKey(const ValueKey('need-n1')), matching: find.widgetWithText(BusyButton, 'Done')));
  });

  testWidgets("the build's page: the follow-up box under an open request", (tester) async {
    await _open(tester, TaskScreen(store: _asking(const [], needs: [_need('n1'), _need('n2')], status: 'waiting_you'), taskId: 't1'));
    expect(tester.takeException(), isNull);
    final field = find.byType(TextField).last;
    await _type(tester, field, 'Go on without it');
    expect(tester.takeException(), isNull);
    _whollyVisible(tester, field);
  });

  testWidgets('the activity page, where chat and build share a timeline', (tester) async {
    final s = _asking([_q('Theme', 'Where should the switch live?'), _q('Default', 'What does a new user get?', options: 4)]);
    s.activities['x1'] = {'id': 'x1', 'title': 'Settings page', 'project': 'demo', 'status': 'building', 'task_id': 't1', 'priority': 2, 'description': 'A settings page.'};
    await _open(tester, ActivityScreen(store: s, id: 'x1'));
    expect(tester.takeException(), isNull);
    for (var i = 0; i < 2; i++) {
      final field = find.descendant(of: find.byType(ClaudeAsksCard), matching: find.byType(TextField)).at(i);
      await _type(tester, field, 'My own answer to number $i, long enough that it goes on to a second line of the box');
      expect(tester.takeException(), isNull, reason: 'keyboard open on field $i');
      _whollyVisible(tester, field);
    }
    _whollyVisible(tester, find.widgetWithText(BusyButton, 'Answer'));
  });

  testWidgets('scrolling up to read the build again keeps the answer you started', (tester) async {
    final s = _asking([_q('Theme', 'Where should the switch live?')]);
    s.log['t1'] = [
      for (var i = 0; i < 80; i++) {'id': i, 'task_id': 't1', 'kind': 'text', 'at': '2026-12-23T08:10:${(i % 60).toString().padLeft(2, '0')}Z', 'data': {'text': 'Step $i of the work'}},
    ];
    s.activities['x1'] = {'id': 'x1', 'title': 'Settings page', 'project': 'demo', 'status': 'building', 'task_id': 't1', 'priority': 2, 'description': 'A settings page.'};
    await _open(tester, ActivityScreen(store: s, id: 'x1'));
    // The build is folded by default now (one line); open it to see its steps, as the developer would.
    await tester.tap(find.textContaining('steps').first);
    await _settle(tester);
    final field = find.descendant(of: find.byType(ClaudeAsksCard), matching: find.byType(TextField));
    await _type(tester, field, 'In the side menu');
    FocusManager.instance.primaryFocus?.unfocus();
    await _closeKeyboard(tester);
    final list = find.byType(ListView).first;
    for (var i = 0; i < 6; i++) {
      await tester.drag(list, const Offset(0, 500));
      await _settle(tester);
    }
    expect(find.byType(ClaudeAsksCard).hitTestable(), findsNothing, reason: 'scrolled well away from it');
    for (var i = 0; i < 8; i++) {
      await tester.drag(list, const Offset(0, -500));
      await _settle(tester);
    }
    expect(find.text('In the side menu'), findsOneWidget);
  });

  testWidgets("the banner for a question stays off its own page, and still shows over others", (tester) async {
    final s = _asking([_q('Theme', 'Where should the switch live?')]);
    Json notice(int id, String task) => {'id': id, 'sound': 'loud', 'body': 'demo: a task is waiting for your approval', 'at': '2026-12-23T08:02:00Z', 'data': {'task_id': task}};
    final nav = GlobalKey<NavigatorState>();
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(_width, _height);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(
      navigatorKey: nav,
      builder: (_, child) => NoticePopup(store: s, navigator: nav, child: child!),
      home: const Scaffold(body: Text('Home')),
    ));
    final banner = find.text('Needs your permission').hitTestable();
    s.popup.value = notice(1, 't1');
    await _settle(tester);
    expect(banner, findsOneWidget, reason: 'on another page it shows');
    nav.currentState!.push(MaterialPageRoute(builder: (_) => TaskScreen(store: s, taskId: 't1')));
    await _settle(tester);
    expect(banner, findsNothing, reason: 'opening the page answers it');
    s.popup.value = notice(2, 't1');
    await _settle(tester);
    expect(banner, findsNothing, reason: 'already on the page');
    s.popup.value = notice(3, 't2');
    await _settle(tester);
    expect(banner, findsOneWidget, reason: "another task's question still shows");
    await tester.tap(find.byIcon(Icons.close));
    await _settle(tester);
    nav.currentState!.push(MaterialPageRoute(builder: (_) => const Scaffold(body: Text('Usage'))));
    await _settle(tester);
    s.popup.value = notice(4, 't1');
    await _settle(tester);
    expect(banner, findsOneWidget, reason: 'its page is under another one');
    nav.currentState!.pop();
    await _settle(tester);
    expect(banner, findsNothing, reason: 'back on its page');

    // The conversation's page: its question is there, a request to do something isn't, so that one still pops up.
    s.activities['x1'] = {'id': 'x1', 'title': 'Settings page', 'project': 'demo', 'status': 'building', 'task_id': 't1', 'priority': 2, 'description': 'A settings page.'};
    nav.currentState!.push(MaterialPageRoute(builder: (_) => ActivityScreen(store: s, id: 'x1')));
    await _settle(tester);
    s.popup.value = notice(5, 't1');
    await _settle(tester);
    expect(banner, findsNothing);
    s.approvals.clear();
    s.popup.value = {...notice(6, 't1'), 'body': 'Turn on wireless debugging'};
    await _settle(tester);
    expect(find.text('Turn on wireless debugging').hitTestable(), findsOneWidget);
  });
}
