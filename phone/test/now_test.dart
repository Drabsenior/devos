// The Now page and the phone's tabs: what needs you, what's working, what finished lately (asked 2026-12-28).
import 'package:devos_phone/home.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

Json _task(String id, String status, Duration ago) {
  final at = DateTime.now().toUtc().subtract(ago).toIso8601String();
  return {'id': id, 'project': 'demo', 'status': status, 'prompt': 'Build $id', 'created_at': at, 'updated_at': at};
}

void main() {
  testWidgets('the Now tab: each under its heading, a badge for what needs you, Back to Home', (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(411, 2400);
    addTearDown(tester.view.reset);
    final store = Store()..synced = true;
    for (final t in [
      _task('stuck', 'needs_you', const Duration(hours: 1)),
      _task('busy', 'running', const Duration(minutes: 1)),
      _task('ready', 'done', const Duration(hours: 2)),
      _task('lastmonth', 'merged', const Duration(days: 30)),
    ]) {
      store.tasks[t['id'] as String] = t;
    }
    await tester.pumpWidget(MaterialApp(home: PhoneShell(store: store)));
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.descendant(of: find.byType(NavigationBar), matching: find.text('1')), findsOneWidget);

    await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text('Now')));
    await tester.pump(const Duration(milliseconds: 300));
    double y(String t) => tester.getTopLeft(find.text(t)).dy;
    expect(y('Needs you · 1'), lessThan(y('Build stuck')));
    expect(y('Build stuck'), lessThan(y('Working now · 1')));
    expect(y('Working now · 1'), lessThan(y('Build busy')));
    expect(y('Build busy'), lessThan(y('Recently finished')));
    expect(y('Recently finished'), lessThan(y('Build ready')));
    expect(find.text('Build lastmonth'), findsNothing);

    await tester.binding.handlePopRoute();
    await tester.pump(const Duration(milliseconds: 300));
    expect(tester.widget<NavigationBar>(find.byType(NavigationBar)).selectedIndex, 0);
    expect(tester.takeException(), isNull);
  });
}
