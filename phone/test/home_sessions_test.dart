import 'package:devos_phone/home.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Json _session(String id, String title) => {
  'id': id, 'title': title, 'project': 'shop', 'where': 'Terminal', 'status': 'replied', 'running': false,
  'last_at': DateTime.now().subtract(const Duration(minutes: 3)).toUtc().toIso8601String(),
};

void main() {
  testWidgets('a session closed on the Mac stays on Home; an open one is listed once', (t) async {
    t.view.physicalSize = const Size(1080, 6000);
    addTearDown(t.view.reset);
    final s = Store()
      ..synced = true
      ..recentSessions = [_session('a', 'Fix the footer'), _session('b', 'Seat map')]
      ..liveSessions = [{..._session('b', 'Seat map'), 'running': true}];
    await t.pumpWidget(MaterialApp(home: HomeScreen(store: s)));
    await t.pump();
    expect(find.text('Sessions'), findsOneWidget);
    expect(find.text('Fix the footer'), findsOneWidget);
    expect(find.textContaining('Closed · '), findsOneWidget);
    expect(find.textContaining('3 min ago · shop'), findsWidgets);
    expect(find.text('Seat map'), findsOneWidget);
  });
}
