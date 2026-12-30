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
}
