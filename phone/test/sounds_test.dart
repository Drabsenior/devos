// DevOS's sound with the app open: only for what needs you (asked 2026-12-30), once, also on the page it's about, and left
// to Android when the app isn't on screen. On the Mac it's the Mac's own alert, with a small card in the corner.
import 'package:devos_phone/notices.dart';
import 'package:devos_phone/sounds.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const channel = MethodChannel('devos/sounds');
  final heard = <String>[];

  setUp(() {
    onMac = false;
    heard.clear();
    TestWidgetsFlutterBinding.ensureInitialized();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      heard.add(call.arguments as String);
      return true;
    });
  });
  tearDown(() => onMac = true);
  tearDown(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, null));

  testWidgets('open: only what needs you sounds and pops up, the sound also on the page it is about', (tester) async {
    final s = Store();
    final nav = GlobalKey<NavigatorState>();
    await tester.pumpWidget(MaterialApp(
      navigatorKey: nav,
      builder: (_, child) => NoticePopup(store: s, navigator: nav, child: child!),
      home: const Scaffold(body: Text('Home')),
    ));
    Json notice(int id, String sound) => {'id': id, 'sound': sound, 'title': 'DevOS', 'body': 'demo: a task', 'data': {'task_id': 't1'}};
    final card = find.text('demo: a task').hitTestable();
    for (final (i, sound) in ['done', 'quiet', 'silent'].indexed) {
      s.popup.value = notice(100 + i, sound);
      await tester.pumpAndSettle();
    }
    for (final (i, screen) in ['due', 'work', 'waiting'].indexed) {   // lists that are on their pages already
      s.popup.value = {...notice(105 + i, 'loud'), 'data': {'screen': screen}};
      await tester.pumpAndSettle();
    }
    expect(heard, isEmpty);
    expect(card, findsNothing);
    s.popup.value = notice(109, 'loud');
    await tester.pumpAndSettle();
    expect(heard, ['loud']);
    expect(card, findsOneWidget);
    expect(tester.getSize(find.byType(AnimatedPositioned)).width, 800 - 24);   // the phone's: across the top
    await tester.pump(const Duration(seconds: 30));
    expect(card, findsOneWidget);   // until you tap it or put it away
    s.taskPages.add(() => 't1');   // looking at that task
    s.popup.value = notice(110, 'loud');
    await tester.pump();
    expect(heard.length, 2);
  });

  testWidgets('on the Mac: a small card in the top right corner, with the alert sound of the Mac', (tester) async {
    onMac = true;
    final alerts = <Object?>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (c) async {
      if (c.method == 'SystemSound.play') alerts.add(c.arguments);
      return null;
    });
    addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1400, 900);
    addTearDown(tester.view.reset);
    final s = Store(), nav = GlobalKey<NavigatorState>();
    await tester.pumpWidget(MaterialApp(
      navigatorKey: nav,
      builder: (_, child) => NoticePopup(store: s, navigator: nav, child: child!),
      home: const Scaffold(body: Text('Home')),
    ));
    s.popup.value = {'id': 500, 'sound': 'done', 'title': 'DevOS', 'body': 'demo: a task finished', 'data': {'task_id': 't1'}};
    await tester.pumpAndSettle();
    expect(alerts, isEmpty);
    expect(find.text('demo: a task finished'), findsNothing);
    s.popup.value = {'id': 501, 'sound': 'loud', 'title': 'DevOS', 'body': 'demo: a task is waiting for your approval', 'data': {'task_id': 't1'}};
    await tester.pumpAndSettle();
    expect(alerts, ['SystemSoundType.alert']);
    expect(heard, isEmpty);
    final card = tester.getRect(find.ancestor(of: find.text('Needs your permission'), matching: find.byType(Material)).first);
    expect(card.width, 340);
    expect(card.right, 1400 - 12);
    expect(card.top, 8);
    expect(card.height, lessThan(150));
    await tester.tap(find.byIcon(Icons.close));
    await tester.pumpAndSettle();
    expect(find.text('Needs your permission').hitTestable(), findsNothing);
  });

  testWidgets('once per notification, whichever way it came', (tester) async {
    NoticeSound.arrived(200, 'done');
    NoticeSound.pushed({'notice_id': '200', 'sound': 'done'});
    expect(heard, ['done']);
    NoticeSound.pushed({'notice_id': '201', 'sound': 'loud'});   // the live connection was away
    NoticeSound.arrived(201, 'loud');
    expect(heard, ['done', 'loud']);
    NoticeSound.pushed({'task_id': 't1'});   // from an older companion
    NoticeSound.pushed({'notice_id': '202', 'sound': 'done'});   // doesn't need you
    expect(heard.length, 2);
  });

  testWidgets("in the background it is Android's to play", (tester) async {
    for (final st in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      tester.binding.handleAppLifecycleStateChanged(st);
    }
    NoticeSound.arrived(300, 'done');
    expect(heard, isEmpty);
    for (final st in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      tester.binding.handleAppLifecycleStateChanged(st);
    }
  });

  testWidgets('no error where there are no such sounds', (tester) async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, null);
    NoticeSound.arrived(400, 'done');
    await tester.pump();
    expect(tester.takeException(), isNull);
  });
}
