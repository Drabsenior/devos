// DevOS's sound with the app open: played for every notification, once, also on the page it's about, and left to Android
// when the app isn't on screen.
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
    heard.clear();
    TestWidgetsFlutterBinding.ensureInitialized();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      heard.add(call.arguments as String);
      return true;
    });
  });
  tearDown(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, null));

  testWidgets('every kind sounds with its pop-up, also on the page it is about', (tester) async {
    final s = Store();
    final nav = GlobalKey<NavigatorState>();
    await tester.pumpWidget(MaterialApp(
      navigatorKey: nav,
      builder: (_, child) => NoticePopup(store: s, navigator: nav, child: child!),
      home: const Scaffold(body: Text('Home')),
    ));
    Json notice(int id, String sound) => {'id': id, 'sound': sound, 'title': 'DevOS', 'body': 'demo: a task', 'data': {'task_id': 't1'}};
    for (final (i, sound) in ['loud', 'done', 'quiet'].indexed) {
      s.popup.value = notice(100 + i, sound);
      await tester.pump();
    }
    expect(heard, ['loud', 'done', 'quiet']);
    s.taskPages.add(() => 't1');   // looking at that task
    s.popup.value = notice(110, 'loud');
    await tester.pump();
    expect(heard.length, 4);
    await tester.pump(const Duration(seconds: 8));   // the pop-up's timer
  });

  testWidgets('once per notification, whichever way it came', (tester) async {
    NoticeSound.arrived(200, 'done');
    NoticeSound.pushed({'notice_id': '200', 'sound': 'done'});
    expect(heard, ['done']);
    NoticeSound.pushed({'notice_id': '201', 'sound': 'loud'});   // the live connection was away
    NoticeSound.arrived(201, 'loud');
    expect(heard, ['done', 'loud']);
    NoticeSound.pushed({'task_id': 't1'});   // from an older companion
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

  testWidgets('no error where there are no such sounds (the Mac)', (tester) async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, null);
    NoticeSound.arrived(400, 'done');
    await tester.pump();
    expect(tester.takeException(), isNull);
  });
}
