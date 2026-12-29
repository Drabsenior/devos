import 'package:devos_phone/due_screen.dart';
import 'package:devos_phone/reminders_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  testWidgets('lists open reminders, dated first, with the done ones folded and dated work under them', (t) async {
    SharedPreferences.setMockInitialValues({});
    t.view.physicalSize = const Size(360, 800);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final s = Store();
    s.reminders['a'] = {'id': 'a', 'title': 'Call the bank', 'status': 'idea', 'urgency': 'week', 'created_at': '2026-12-01'};
    s.reminders['b'] = {'id': 'b', 'title': 'Apply to Last Mile Health before the referral window closes', 'status': 'idea', 'urgency': 'month', 'due_at': '2027-01-04', 'created_at': '2026-12-01'};
    s.reminders['c'] = {'id': 'c', 'title': 'Old thing', 'status': 'deployed', 'urgency': 'week', 'created_at': '2026-11-01'};
    s.due = {'items': [{'source': 'thread', 'id': 't1', 'project': 'seeb', 'title': 'Seat map', 'what': 'Ship the seat map', 'due': '2026-12-25', 'days': 1, 'sure': true}]};
    await t.pumpWidget(MaterialApp(home: MediaQuery(data: const MediaQueryData(textScaler: TextScaler.linear(1.3)), child: RemindersScreen(store: s))));
    await t.pump();
    expect(t.getTopLeft(find.textContaining('Last Mile')).dy, lessThan(t.getTopLeft(find.text('Call the bank')).dy));
    expect(find.text('Old thing'), findsNothing);
    expect(find.text('Done (1)'), findsOneWidget);
    expect(find.text('Ship the seat map'), findsOneWidget);
  });

  testWidgets('what DevOS found in the code says why, on Reminders and under Due, with "Not done"', (t) async {
    SharedPreferences.setMockInitialValues({});
    t.view.physicalSize = const Size(360, 800);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final s = Store();
    s.reminders['c'] = {'id': 'c', 'title': 'Add the CSV export', 'status': 'deployed', 'done_why': 'The export is there. (commit 1a2b3c4d)', 'created_at': '2026-11-01'};
    s.due = {'items': [], 'checked': [
      {'source': 'note', 'kind': 'reminder', 'id': 'c', 'project': 'general', 'title': 'Add the CSV export', 'why': 'The export is there. (commit 1a2b3c4d)', 'at': '2026-12-28'},
      {'source': 'thread', 'id': 't1', 'project': 'seeb', 'title': 'Seat map', 'why': 'The seat map is on main. (commit 9f8e7d6c)', 'at': '2026-12-28'},
    ]};
    Widget at(Widget page) => MaterialApp(home: MediaQuery(data: const MediaQueryData(textScaler: TextScaler.linear(1.3)), child: page));

    await t.pumpWidget(at(RemindersScreen(store: s)));
    await t.pump();
    expect(find.text('1 found done in the code: see why'), findsOneWidget);
    await t.tap(find.text('Done (1) · 1 found in the code'));
    await t.pumpAndSettle();
    expect(find.textContaining('The export is there.'), findsOneWidget);

    await t.pumpWidget(at(DueScreen(store: s)));
    await t.pumpAndSettle();
    expect(find.text('Found done in the code · 2'), findsOneWidget);
    expect(find.textContaining('The seat map is on main.'), findsOneWidget);
    expect(find.text('Not done'), findsNWidgets(2));
    expect(find.text('Nothing is due.'), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
