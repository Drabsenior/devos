// What DevOS found out itself (ADR 0027): what it closed and why, with Undo; a step only they can do, and how they want to
// test it; built and waiting for review kept apart from what's due. SHOTS=1 writes pictures to build/shots (to look at).
import 'dart:io';
import 'dart:ui' as ui;

import 'package:devos_phone/checked.dart';
import 'package:devos_phone/due_screen.dart';
import 'package:devos_phone/reminders_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/threads_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class FakeStore extends Store {
  final said = <String>[];
  @override
  Future<void> checkAct(String kind, String id, String answer, {int? way}) async => said.add('$kind $id $answer${way == null ? '' : ' $way'}');
  @override
  Future<void> refreshChecks() async {}
  @override
  Future<void> refreshDue() async {}
}

final shot = GlobalKey();
Future<void> show(WidgetTester t, Widget child, {double text = 1.3}) async {
  SharedPreferences.setMockInitialValues({});
  t.view.physicalSize = const Size(360, 800);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  if (Platform.environment['SHOTS'] == '1') {
    await t.runAsync(() async {
      final root = Platform.environment['FLUTTER_ROOT']!;
      for (final (family, file) in [('Roboto', 'Roboto-Regular.ttf'), ('MaterialIcons', 'MaterialIcons-Regular.otf')]) {
        final bytes = await File('$root/bin/cache/artifacts/material_fonts/$file').readAsBytes();
        await ui.loadFontFromList(bytes, fontFamily: family);
      }
    });
  }
  await t.pumpWidget(RepaintBoundary(
    key: shot,
    child: MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(colorSchemeSeed: Colors.indigo, brightness: Brightness.dark),
      home: MediaQuery(data: MediaQueryData(size: const Size(360, 800), textScaler: TextScaler.linear(text)), child: child),
    ),
  ));
  await t.pump();
}

Future<void> picture(WidgetTester t, String name) async {
  if (Platform.environment['SHOTS'] != '1') return;
  await t.runAsync(() async {
    final image = await (shot.currentContext!.findRenderObject()! as RenderRepaintBoundary).toImage(pixelRatio: 2);
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    File('build/shots/$name.png')
      ..createSync(recursive: true)
      ..writeAsBytesSync(bytes!.buffer.asUint8List());
  });
}

const now = '2026-12-27T08:00:00.000Z';
Json step({int? way}) => {
  'key': 'thread:t1', 'state': 'step', 'line': 'Code done. Left for you: try a coupon on a real phone', 'says': 'Coupons are on main.', 'left': '', 'step': 'try a coupon on a real phone', 'step_kind': 'test',
  'ask': 'Did the coupon work on your phone?', 'way': way, 'evidence': <String>[], 'closed': false, 'at': now,
  'ways': [
    {'label': 'On my phone', 'by': 'you', 'how': 'Open checkout, type WELCOME10, and see the total drop by 10%.'},
    {'label': 'Check the maths', 'by': 'claude', 'how': 'Run the checkout with and without the coupon and compare the totals.'},
  ],
};
final closed = <String, dynamic>{
  'key': 'note:n1', 'state': 'done', 'line': 'Already done: closed by DevOS', 'says': 'The wishlist saves and removes products.', 'left': '', 'step': '', 'ask': null, 'ways': <Json>[], 'way': null,
  'evidence': ['4a1b2c3 Add the wishlist (2026-12-20)', 'src/wishlist.js: saveToWishlist = id =>'], 'closed': true, 'at': now,
};
FakeStore full({int? way}) => FakeStore()
  ..checks = {
    'on': true, 'paused': null, 'checking': 12, 'last_at': now,
    'steps': [{'kind': 'thread', 'id': 't1', 'project': 'shop', 'title': 'Coupon codes at checkout', 'reminder': false, 'check': step(way: way)}],
    'review': [{'kind': 'note', 'id': 'n2', 'project': 'shop', 'title': 'Gift cards', 'reminder': false, 'check': {'state': 'review', 'branch': 'devos/gift', 'task_id': null}}],
    'closed': [{'kind': 'note', 'id': 'n1', 'project': 'shop', 'title': 'Wishlist page', 'reminder': false, 'check': closed, 'closed_at': DateTime.now().toUtc().toIso8601String()}],
  };

void main() {
  testWidgets('the page: your steps, what waits for review, what was closed and why', (t) async {
    final s = full();
    await show(t, ChecksScreen(store: s), text: 1);
    await picture(t, 'checked');
    expect(find.text('How do you want to test it?'), findsOneWidget);
    expect(find.textContaining('12 still to check'), findsOneWidget);
    expect(find.text('Built, waiting for your review · 1'), findsOneWidget);
    await t.tap(find.text('On my phone'));
    await t.pump();
    expect(s.said, ['thread t1 way 0']);
    await t.scrollUntilVisible(find.text('Undo: not done'), 200);
    await t.ensureVisible(find.text('Undo: not done'));
    await t.pump();
    expect(find.text('4a1b2c3 Add the wishlist (2026-12-20)'), findsOneWidget);
    await t.tap(find.text('Undo: not done'));
    await t.pump();
    expect(s.said.last, 'note n1 undo');
    expect(t.takeException(), isNull);
  });

  testWidgets('a way was picked: its steps, then did it work', (t) async {
    final s = full(way: 0);
    await show(t, ChecksScreen(store: s));
    await picture(t, 'picked');
    expect(find.text('Did the coupon work on your phone?'), findsOneWidget);
    expect(find.textContaining('type WELCOME10'), findsOneWidget);
    expect(find.text('Check the maths'), findsNothing);
    await t.tap(find.text('Yes, it works'));
    await t.pump();
    expect(s.said, ['thread t1 yes']);
  });

  testWidgets('Home: one card for both, nothing when there is nothing', (t) async {
    await show(t, Scaffold(body: ChecksCard(store: full())));
    expect(find.text('One thing only you can do'), findsOneWidget);
    expect(find.text('DevOS closed 1 finished item today'), findsOneWidget);
    await show(t, Scaffold(body: ChecksCard(store: FakeStore())));
    expect(find.byType(Card), findsNothing);
  });

  testWidgets('Due: waiting for review is apart, partly says what is left, and what is still being checked is counted', (t) async {
    Json item(String id, String title, int days, Json? check) => {'source': 'thread', 'id': id, 'project': 'shop', 'title': title, 'what': '', 'due': '2026-12-27', 'days': days, 'sure': true, 'check': check};
    final s = FakeStore()
      ..due = {
        'items': [item('a', 'Refund button', 0, {'state': 'partly', 'line': 'Partly done. Left: the button for support staff'})],
        'review': [item('b', 'Gift cards', 0, {'state': 'review', 'line': 'Built, waiting for your review'})],
        'checking': 3,
      };
    await show(t, DueScreen(store: s));
    await picture(t, 'due');
    expect(find.text('Partly done. Left: the button for support staff'), findsOneWidget);
    expect(find.text('Today · 1'), findsOneWidget);
    expect(find.text('Built, waiting for your review · 1'), findsOneWidget);
    expect(find.textContaining('DevOS is checking 3 more'), findsOneWidget);
    expect(t.getTopLeft(find.text('Gift cards')).dy, greaterThan(t.getTopLeft(find.text('Refund button')).dy));
  });

  testWidgets('a thread: the step with its ways instead of the old question; closed ones say why, with Undo', (t) async {
    final s = full();
    final open = <String, dynamic>{'id': 't1', 'project': 'shop', 'title': 'Coupon codes at checkout', 'status': 'open', 'left': 'Test it', 'ask': 'Did the coupon work on your phone?', 'check': step(), 'last_at': now};
    await show(t, Scaffold(body: ListView(children: [QuestionCard(store: s, thread: open), ThreadRow(store: s, thread: open)])));
    expect(find.text('How do you want to test it?'), findsOneWidget);
    expect(find.text('Something else'), findsNothing);
    expect(find.text('Code done. Left for you: try a coupon on a real phone'), findsOneWidget);
    await show(t, Scaffold(body: CheckCard(store: s, kind: 'note', item: {'id': 'n1', 'check': closed})));
    await picture(t, 'closed');
    expect(find.text('DevOS closed this: it is already done'), findsOneWidget);
    await t.tap(find.text('Undo: not done'));
    await t.pump();
    expect(s.said, ['note n1 undo']);
  });

  testWidgets('a reminder closed by a check is under Done', (t) async {
    final s = FakeStore();
    s.reminders['r'] = {'id': 'r', 'title': 'Push the exercise guides', 'status': 'done', 'urgency': 'week', 'created_at': '2026-12-01', 'check': closed};
    s.reminders['q'] = {'id': 'q', 'title': 'Pay the bill', 'status': 'idea', 'urgency': 'week', 'created_at': '2026-12-01', 'check': null};
    await show(t, RemindersScreen(store: s));
    expect(find.text('Push the exercise guides'), findsNothing);
    await t.tap(find.text('Done (1)'));
    await t.pumpAndSettle();
    expect(find.text('Already done: closed by DevOS'), findsOneWidget);
  });
}
