import 'package:devos_phone/brief_screen.dart';
import 'package:devos_phone/day_screen.dart';
import 'package:devos_phone/notices.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  Future<void> show(WidgetTester t, Widget w) async {
    t.view.physicalSize = const Size(360, 800);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    await t.pumpWidget(MaterialApp(home: MediaQuery(data: const MediaQueryData(textScaler: TextScaler.linear(1.3)), child: w)));
    await t.pump();
  }

  Store withDay() {
    final s = Store();
    final thread = {'id': 'a1b2c3d4', 'title': 'Seat map', 'project': 'seeb', 'status': 'open', 'left': 'Test on a phone', 'last_at': DateTime.now().toIso8601String()};
    s.threads = [thread];
    s.daySummary = {'day': '2026-12-26', 'chat_id': 'c1', 'finished': 3, 'started': 1, 'other': 0, 'threads': [thread]};
    s.chats['c1'] = {'id': 'c1', 'title': 'Your day · Sat 26 Dec'};
    s.chatMessages['c1'] = [{'id': 'm1', 'chat_id': 'c1', 'role': 'claude', 'status': 'done', 'text': '**Finished** (3)', 'at': '2026-12-26T18:00:00Z'}];
    return s;
  }

  testWidgets('before 9 pm the card says when it comes and can write it now', (t) async {
    await show(t, Scaffold(body: DayCard(store: Store())));
    expect(find.textContaining('Comes at 9 pm'), findsOneWidget);
    expect(find.text('Write now'), findsOneWidget);
  });

  testWidgets('once written the card gives the counts and opens the chat', (t) async {
    await show(t, Scaffold(body: DayCard(store: withDay())));
    expect(find.text('3 finished · 1 not finished'), findsOneWidget);
    expect(find.text('Write now'), findsNothing);
    await t.tap(find.byType(ListTile));
    await t.pump();
    await t.pump(const Duration(seconds: 1));
    expect(find.text('Your day · Sat 26 Dec'), findsOneWidget);
    expect(find.text('Seat map'), findsOneWidget);   // not finished: a card to continue it from
    expect(find.byTooltip('Earlier days'), findsOneWidget);
  });

  testWidgets('earlier days are listed; the notification opens its summary', (t) async {
    final s = withDay();
    await show(t, DaysScreen(store: s, days: [s.daySummary!, {'day': '2026-12-21', 'chat_id': 'c0', 'finished': 0, 'started': 2, 'other': 5}]));
    expect(find.text('Mon 21 Dec'), findsOneWidget);
    expect(find.text('0 finished · 2 not finished · 5 other'), findsOneWidget);
    s.pairing = Pairing('127.0.0.1', 1, 'x');
    openNotice(t.state<NavigatorState>(find.byType(Navigator)), s, {'screen': 'day', 'chat_id': 'c1'});
    await t.pump();
    await t.pump(const Duration(seconds: 1));
    expect(t.widget<BriefScreen>(find.byType(BriefScreen)).day, isTrue);
  });
}
