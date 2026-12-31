// The Mac's Overview as asked on 2026-12-31: notes (by project) then what isn't merged on the left; projects (last worked
// on first), what's going on, what's built and not checked, and what's done on the right. No threads, no charts.
// SHOTS=<folder> flutter test --update-goldens test/overview_test.dart saves a picture of it.
import 'dart:io';

import 'package:devos_phone/look.dart';
import 'package:devos_phone/overview.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

String _ago(Duration d) => DateTime.now().toUtc().subtract(d).toIso8601String();

Json _task(String id, String project, String status, Duration ago, {String? worktree, Duration? done, String? doneBy}) => {
      'id': id, 'project': project, 'status': status, 'prompt': 'Build $id', 'created_at': _ago(ago), 'updated_at': _ago(ago),
      'worktree': worktree, 'done_at': done == null ? null : _ago(done), 'done_by': doneBy ?? (done == null ? null : 'you'),
    };

Json _note(String id, String project, Duration ago, {String status = 'idea', String? task, String? build}) => {
      'id': id, 'title': 'Note $id', 'text': 'Words', 'project': project, 'status': status, 'task_id': task, 'build': build,
      // As the Mac says it (ideas.ts): built notes are in Done.
      'in_done': status == 'built' || status == 'deployed' || status == 'done' || build == 'review',
      'created_at': _ago(ago), 'updated_at': _ago(ago),
    };

Store _store() {
  final s = Store()
    ..synced = true
    ..projectDetails = [for (final p in ['shop', 'pay', 'quiet']) {'name': p, 'has_code': true}];
  for (final t in [
    _task('going', 'pay', 'running', const Duration(minutes: 1)),
    _task('branch', 'shop', 'done', const Duration(hours: 1), worktree: '/w'),
    _task('loose', 'shop', 'merged', const Duration(hours: 2)),
    _task('kept', 'shop', 'merged', const Duration(hours: 3), done: const Duration(hours: 1)),
    _task('swept', 'shop', 'done', const Duration(days: 9), done: const Duration(days: 1), doneBy: 'cleanup'),
    _task('old', 'shop', 'merged', const Duration(days: 45)),
  ]) {
    s.tasks[t['id'] as String] = t;
  }
  for (final n in [
    _note('open', 'shop', const Duration(days: 3)),
    _note('money', 'pay', const Duration(days: 4)),
    _note('waits', 'shop', const Duration(days: 1), status: 'building', task: 'branch', build: 'review'),
    _note('try', 'shop', const Duration(days: 2), status: 'built'),
    _note('shipped', 'shop', const Duration(days: 2), status: 'deployed'),
  ]) {
    s.ideas[n['id'] as String] = n;
  }
  s.threads = [{'id': 'th', 'status': 'open', 'title': 'Some thread', 'project': 'shop'}];
  s.waits = {
    'steps': [{'key': 'task:branch', 'task_id': 'branch', 'project': 'shop', 'title': 'Build branch', 'at': _ago(const Duration(hours: 1)), 'merge': 'ready', 'base': 'main', 'later': false}],
    'install': null,
    'count': 1,
  };
  return s;
}

Future<void> _open(WidgetTester t, Store s, {Size size = const Size(1300, 2000)}) async {
  SharedPreferences.setMockInitialValues({});
  await looks.load();
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = size;
  addTearDown(t.view.reset);
  await t.pumpWidget(MaterialApp(theme: lookTheme(looks.now, Brightness.light), home: OverviewScreen(store: s)));
  await t.pump(const Duration(milliseconds: 300));
}

/// Real letters in the pictures, not the test font's blocks.
Future<void> _fonts() async {
  final sdk = Platform.environment['FLUTTER_ROOT'] ?? '';
  final from = '$sdk/bin/cache/artifacts/material_fonts';
  if (sdk.isEmpty || !Directory(from).existsSync()) return;
  for (final (family, files) in [
    ('Roboto', ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf']),
    ('MaterialIcons', ['MaterialIcons-Regular.otf']),
  ]) {
    final loader = FontLoader(family);
    for (final f in files) {
      final file = File('$from/$f');
      if (file.existsSync()) loader.addFont(file.readAsBytes().then((b) => ByteData.sublistView(b)));
    }
    await loader.load();
  }
}

void main() {
  testWidgets('two sides: notes over what is not merged; projects, ongoing, to check, done', (t) async {
    await _open(t, _store());
    Offset at(String x) => t.getTopLeft(find.text(x).first);
    for (final left in ['Notes', 'Not merged']) {
      expect(at(left).dx, lessThan(650), reason: left);
    }
    final right = ['Projects', 'Ongoing tasks', 'Built, not checked', 'Recently done'];
    for (final (i, x) in right.indexed) {
      expect(at(x).dx, greaterThan(650), reason: x);
      if (i > 0) expect(at(x).dy, greaterThan(at(right[i - 1]).dy), reason: x);
    }
    expect(at('Not merged').dy, greaterThan(at('Note money').dy));
    // Each note in one place: open ones on the left, newest first; the one on a branch by its name under Not merged.
    expect(at('Note open').dy, lessThan(at('Note money').dy));
    expect(find.text('Note waits'), findsOneWidget);
    expect(at('Note waits').dy, greaterThan(at('Not merged').dy));
    expect(find.text('Build branch'), findsNothing);
    expect(find.text('Keep'), findsOneWidget);
    // The one worked on last is first; a project with no work isn't listed.
    expect(at('pay').dy, lessThan(at('shop').dy));
    expect(find.text('quiet'), findsNothing);
    expect(find.text('Build going'), findsOneWidget);
    // In the project and not marked done, with its button. What you marked done or deployed is done.
    expect(at('Build loose').dy, lessThan(at('Recently done').dy));
    expect(at('Note try').dy, lessThan(at('Recently done').dy));
    expect(find.text('Done'), findsNWidgets(2));
    expect(at('Build kept').dy, greaterThan(at('Recently done').dy));
    expect(at('Note shipped').dy, greaterThan(at('Recently done').dy));
    expect(find.text('Build swept'), findsNothing);
    expect(find.text('Build old'), findsNothing);
    // Left out.
    for (final x in ['Today', 'Some thread', 'Sessions', 'Ready to start']) {
      expect(find.text(x), findsNothing, reason: x);
    }
    expect(find.textContaining('All threads'), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('the notes can be only one project\'s', (t) async {
    await _open(t, _store());
    await t.tap(find.text('All projects'));
    await t.pumpAndSettle(const Duration(milliseconds: 100), EnginePhase.sendSemanticsUpdate, const Duration(seconds: 2)).catchError((_) => 0);
    await t.tap(find.widgetWithText(PopupMenuItem<String>, 'pay'));
    await t.pump(const Duration(milliseconds: 500));
    expect(find.text('Note money'), findsOneWidget);
    expect(find.text('Note open'), findsNothing);
    expect(find.text('Note waits'), findsOneWidget);   // the other sections keep everything
  });

  testWidgets('a long list shows its first few, the rest behind Show more; a narrow window is one column', (t) async {
    final s = _store();
    for (var i = 0; i < 9; i++) {
      s.ideas['more$i'] = _note('more$i', 'shop', Duration(days: 10 + i));
    }
    await _open(t, s, size: const Size(600, 3000));
    expect(find.text('Note more0'), findsOneWidget);
    expect(find.text('Note more8'), findsNothing);
    expect(t.getTopLeft(find.text('Projects')).dy, greaterThan(t.getTopLeft(find.text('Not merged')).dy));
    await t.tap(find.text('Show more (5)'));
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Note more8'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('a picture of it', (t) async {
    await t.runAsync(_fonts);
    await _open(t, _store(), size: const Size(1300, 1200));
    await expectLater(find.byType(OverviewScreen), matchesGoldenFile('${Platform.environment['SHOTS']}/overview.png'));
  }, skip: Platform.environment['SHOTS'] == null);
}
