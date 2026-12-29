// A build you stop stays in sight (2026-12-25: "I stopped it ... it just disappeared"): on Home, and on the Now page, under Stopped.
import 'package:devos_phone/home.dart';
import 'package:devos_phone/jobs_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

Json _task(String id, String status, Duration ago) {
  final at = DateTime.now().toUtc().subtract(ago).toIso8601String();
  return {'id': id, 'project': 'demo', 'status': status, 'prompt': 'Build $id', 'created_at': at, 'updated_at': at};
}

Store _store() {
  final s = Store()..synced = true;
  for (final t in [
    _task('fresh', 'interrupted', const Duration(minutes: 5)),
    _task('old', 'interrupted', const Duration(days: 5)),
    _task('ready', 'done', const Duration(hours: 2)),
  ]) {
    s.tasks[t['id'] as String] = t;
  }
  return s;
}

Future<void> _open(WidgetTester tester, Widget page) async {
  SharedPreferences.setMockInitialValues({});
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(411, 3000);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: page));
  await tester.pump(const Duration(milliseconds: 300));
}

void main() {
  testWidgets('Now lists every stopped build under Stopped, not under Recently finished', (tester) async {
    await _open(tester, JobsScreen(store: _store()));
    double y(String t) => tester.getTopLeft(find.text(t)).dy;
    expect(find.text('Build fresh'), findsOneWidget);
    expect(find.text('Build old'), findsOneWidget);
    expect(y('Build old'), lessThan(y('Recently finished')));
    expect(y('Build ready'), greaterThan(y('Recently finished')));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Home lists a stopped build among the sessions that ended, to continue', (tester) async {
    await _open(tester, HomeScreen(store: _store()));
    expect(find.text('Build fresh'), findsOneWidget);
    expect(find.textContaining('Stopped · 5 min ago · demo · open to continue'), findsOneWidget);
    expect(tester.getTopLeft(find.text('Build fresh')).dy, lessThan(tester.getTopLeft(find.text('Build ready')).dy));
  });

  testWidgets('Builds by project counts the stopped ones', (tester) async {
    await _open(tester, TasksScreen(store: _store()));
    expect(find.text('1 to review · 2 stopped'), findsOneWidget);
  });

  test('the word is Stopped', () => expect(statusLabel(_task('x', 'interrupted', Duration.zero)), 'Stopped'));
}
