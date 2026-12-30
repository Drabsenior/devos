// A build you stop stays in sight (2026-12-25: "I stopped it ... it just disappeared"): on Home, and in Jobs, Stopped.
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
  testWidgets('Jobs lists every stopped build under Stopped, not under Finished', (tester) async {
    await _open(tester, JobsScreen(store: _store()));
    await tester.tap(find.text('Stopped 2'));
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Build fresh'), findsOneWidget);
    expect(find.text('Build old'), findsOneWidget);
    expect(find.text('Build ready'), findsNothing);
    await tester.tap(find.text('Finished 1'));
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Build ready'), findsOneWidget);
    expect(find.text('Build fresh'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('Home shows a build stopped today once, under Active', (tester) async {
    await _open(tester, HomeScreen(store: _store()));
    expect(find.text('Active'), findsOneWidget);
    expect(find.text('Build fresh'), findsOneWidget);
    expect(find.textContaining('open to continue'), findsOneWidget);
    expect(tester.getTopLeft(find.text('Build fresh')).dy, lessThan(tester.getTopLeft(find.text('Recent')).dy));
  });

  testWidgets('Builds by project counts the stopped ones', (tester) async {
    await _open(tester, TasksScreen(store: _store()));
    expect(find.text('1 to review · 2 stopped'), findsOneWidget);
  });

  test('the word is Stopped', () => expect(statusLabel(_task('x', 'interrupted', Duration.zero)), 'Stopped'));
}
