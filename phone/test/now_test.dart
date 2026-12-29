// The Now page: what needs you, what's working, what finished lately (asked 2026-12-28).
import 'package:devos_phone/jobs_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

Json _task(String id, String status, Duration ago) {
  final at = DateTime.now().toUtc().subtract(ago).toIso8601String();
  return {'id': id, 'project': 'demo', 'status': status, 'prompt': 'Build $id', 'created_at': at, 'updated_at': at};
}

void main() {
  testWidgets('the Now page: each under its heading', (tester) async {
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
    await tester.pumpWidget(MaterialApp(home: JobsScreen(store: store)));
    await tester.pump(const Duration(milliseconds: 300));
    double y(String t) => tester.getTopLeft(find.text(t)).dy;
    expect(y('Needs you · 1'), lessThan(y('Build stuck')));
    expect(y('Build stuck'), lessThan(y('Working now · 1')));
    expect(y('Working now · 1'), lessThan(y('Build busy')));
    expect(y('Build busy'), lessThan(y('Recently finished')));
    expect(y('Recently finished'), lessThan(y('Build ready')));
    expect(find.text('Build lastmonth'), findsNothing);

    expect(tester.takeException(), isNull);
  });
}
