// Due items and activities show their first four; the rest behind "Show more" (asked 2026-12-26).
import 'package:devos_phone/activities_screen.dart';
import 'package:devos_phone/due_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

Map<String, dynamic> _due(int i, int days, {String source = 'thread'}) => {
      'source': source,
      'id': '$source$i',
      'project': 'seeb',
      'title': '$source item $i',
      'what': '',
      'due': '2026-12-25',
      'days': days,
      'sure': true,
    };

Store _activities(int n) {
  final s = Store();
  for (var i = 1; i <= n; i++) {
    s.activities['a$i'] = {'id': 'a$i', 'title': 'activity $i', 'project': 'seeb', 'status': 'assessed'};
  }
  return s;
}

Future<void> _show(WidgetTester t, Widget home) async {
  SharedPreferences.setMockInitialValues({});
  t.view.physicalSize = const Size(1080, 12000);
  addTearDown(t.view.reset);
  await t.pumpWidget(MaterialApp(home: home));
  await t.pump();
}

Future<void> _tap(WidgetTester t, String text) async {
  await t.tap(find.text(text));
  await t.pumpAndSettle();
}

void main() {
  testWidgets('Activities: four, all after Show more, four again after Show less', (t) async {
    await _show(t, ActivitiesScreen(store: _activities(12)));
    expect(find.textContaining('activity '), findsNWidgets(4));
    await _tap(t, 'Show more (8)');
    expect(find.textContaining('activity '), findsNWidgets(12));
    await _tap(t, 'Show less');
    expect(find.textContaining('activity '), findsNWidgets(4));
  });

  testWidgets('Activities: selecting shows the whole list, so Select all hides nothing', (t) async {
    await _show(t, ActivitiesScreen(store: _activities(12)));
    await t.longPress(find.text('activity 2'));
    await t.pumpAndSettle();
    expect(find.textContaining('activity '), findsNWidgets(12));
    expect(find.textContaining('Show '), findsNothing);
    await _tap(t, 'Select all');
    expect(find.text('12 selected'), findsOneWidget);
    await t.tap(find.byIcon(Icons.close));
    await t.pumpAndSettle();
    expect(find.textContaining('activity '), findsNWidgets(4));
  });

  testWidgets('Activities: four or fewer have no button, and another filter starts folded', (t) async {
    final s = _activities(4);
    for (var i = 1; i <= 6; i++) {
      s.activities['d$i'] = {'id': 'd$i', 'title': 'finished $i', 'project': 'seeb', 'status': 'done'};
    }
    await _show(t, ActivitiesScreen(store: s));
    expect(find.textContaining('activity '), findsNWidgets(4));
    expect(find.textContaining('Show '), findsNothing);
    await _tap(t, 'All');
    await _tap(t, 'Show more (6)');
    await _tap(t, 'Done 6');
    expect(find.textContaining('finished '), findsNWidgets(4));
    expect(find.text('Show more (2)'), findsOneWidget);
  });

  testWidgets('Due page: four of each group, each opened on its own; CRM ones stay in their fold', (t) async {
    final s = Store();
    s.due = {
      'items': [
        for (var i = 1; i <= 6; i++) _due(i, -2),
        for (var i = 1; i <= 5; i++) _due(i, -2, source: 'activity'),
        for (var i = 7; i <= 12; i++) _due(i, 0),
      ],
    };
    await _show(t, DueScreen(store: s));
    expect(find.textContaining('thread item '), findsNWidgets(8));
    expect(find.textContaining('activity item '), findsNothing);
    expect(find.text('5 CRM activities'), findsOneWidget);
    expect(find.text('Show more (2)'), findsNWidgets(2));
    await t.tap(find.text('Show more (2)').first);
    await t.pumpAndSettle();
    expect(find.textContaining('thread item '), findsNWidgets(10));
    expect(find.text('Show less'), findsOneWidget);
    expect(find.text('Show more (2)'), findsOneWidget);
  });

  testWidgets('Due page: the built ones waiting for your review fold the same way', (t) async {
    final s = Store();
    s.due = {
      'items': <Map<String, dynamic>>[],
      'review': [for (var i = 1; i <= 7; i++) _due(i, -2)],
    };
    await _show(t, DueScreen(store: s));
    expect(find.text('Built, waiting for your review · 7'), findsOneWidget);
    expect(find.textContaining('thread item '), findsNWidgets(4));
    await _tap(t, 'Show more (3)');
    expect(find.textContaining('thread item '), findsNWidgets(7));
  });

  testWidgets('Due card on Home: four, the rest after Show more', (t) async {
    final s = Store();
    s.due = {
      'items': [for (var i = 1; i <= 12; i++) _due(i, 0)],
    };
    await _show(t, Scaffold(body: ListView(children: [DueCard(store: s)])));
    expect(find.textContaining('thread item '), findsNWidgets(4));
    await _tap(t, 'Show more (8)');
    expect(find.textContaining('thread item '), findsNWidgets(12));
    await _tap(t, 'Show less');
    expect(find.textContaining('thread item '), findsNWidgets(4));
  });
}
