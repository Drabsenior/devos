// Pause and Stop from the sessions list (ADR 0047): hold a build's row. `SHOTS=<folder> flutter test --update-goldens
// test/pause_test.dart` saves pictures.
import 'dart:convert';
import 'dart:io';

import 'package:devos_phone/jobs_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/sessions.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// The Mac's part, played here.
class FakeStore extends Store {
  final calls = <String>[];
  void _set(String id, Json change) {
    tasks[id] = {...tasks[id]!, ...change};
    notifyListeners();
  }

  @override
  Future<void> pause(String taskId) async {
    calls.add('pause $taskId');
    _set(taskId, {'pause': jsonEncode({'at': _now(), 'until': null})});
  }

  @override
  Future<void> resume(String taskId) async {
    calls.add('resume $taskId');
    _set(taskId, {'status': 'running', 'pause': null});
  }

  @override
  Future<void> stop(String taskId) async {
    calls.add('stop $taskId');
    _set(taskId, {'status': 'interrupted', 'pause': null});
  }
}

String _now() => DateTime.now().toUtc().toIso8601String();
Json _task(String id, String prompt, String status, {Json? pause, Json? run}) => {
      'id': id, 'project': 'shop', 'prompt': prompt, 'status': status, 'branch': 'devos/$id', 'worktree': '/x/$id', 'folder': null, 'done_at': null, 'auto_run': 0,
      'session_id': 's', 'created_at': _now(), 'updated_at': _now(), 'pause': pause == null ? null : jsonEncode(pause), 'run_request': run == null ? null : jsonEncode(run),
    };

Future<FakeStore> _open(WidgetTester t, Widget Function(FakeStore) page, List<Json> tasks, {Size size = const Size(360, 800)}) async {
  SharedPreferences.setMockInitialValues({});
  t.binding.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
  t.view.physicalSize = size;
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  final s = FakeStore()..synced = true;
  for (final x in tasks) {
    s.tasks[x['id'] as String] = x;
  }
  await t.pumpWidget(MaterialApp(
      theme: ThemeData(colorSchemeSeed: Colors.indigo, brightness: Brightness.dark),
      home: ListenableBuilder(listenable: s, builder: (_, _) => page(s))));
  await t.pump(const Duration(milliseconds: 300));
  return s;
}

/// A spinner never settles: a second's worth of frames instead.
Future<void> _settle(WidgetTester t) async {
  for (var i = 0; i < 12; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

Future<void> _shot(WidgetTester t, String name) async {
  final dir = Platform.environment['SHOTS'];
  if (dir == null) return;
  await expectLater(find.byType(MaterialApp), matchesGoldenFile('$dir/$name.png'));
}

Widget _home(FakeStore s) => Scaffold(body: ListView(padding: const EdgeInsets.all(12), children: [SessionsSection(store: s)]));
Finder _row(String id) => find.byKey(ValueKey('session-$id'));

void main() {
  setUpAll(() async {
    if (Platform.environment['SHOTS'] == null) return;
    final root = File(Platform.resolvedExecutable).parent.parent.parent.parent.parent.path;   // flutter/bin/cache/…
    final fonts = [for (final p in [root, '${Platform.environment['HOME']}/Development/flutter/bin/cache']) Directory('$p/artifacts/material_fonts')].firstWhere((d) => d.existsSync());
    Future<ByteData> read(String f) async => ByteData.sublistView(File('${fonts.path}/$f').readAsBytesSync());
    await (FontLoader('Roboto')..addFont(read('Roboto-Regular.ttf'))..addFont(read('Roboto-Medium.ttf'))).load();
    await (FontLoader('MaterialIcons')..addFont(read('MaterialIcons-Regular.otf'))).load();
  });

  testWidgets('hold a running build: Pause, then Keep going', (t) async {
    final s = await _open(t, _home, [_task('t1', 'Fix the coupon rounding at checkout', 'running')]);
    await t.longPress(_row('t1'));
    await _settle(t);
    expect(find.text('Pause'), findsOneWidget);
    expect(find.text('Stop'), findsOneWidget);
    await _shot(t, 'pause-menu');
    await t.tap(find.text('Pause'));
    await _settle(t);
    expect(s.calls, ['pause t1']);
    expect(find.textContaining('Pausing after this step', findRichText: true), findsOneWidget);
    await t.longPress(_row('t1'));
    await _settle(t);
    await t.tap(find.text('Keep going'));
    await _settle(t);
    expect(s.calls, ['pause t1', 'resume t1']);
    expect(find.textContaining('Running', findRichText: true), findsOneWidget);
  });

  testWidgets('a paused build says when it goes on, and one tap continues it', (t) async {
    final until = DateTime.now().add(const Duration(minutes: 1)).toUtc().toIso8601String();
    final s = await _open(t, _home, [_task('t1', 'Fix the coupon rounding at checkout', 'paused', pause: {'at': _now(), 'until': until})]);
    expect(find.textContaining('Paused', findRichText: true), findsOneWidget);
    expect(find.textContaining('continues ', findRichText: true), findsOneWidget);
    await _shot(t, 'paused-row');
    await t.tap(find.byTooltip('Continue'));
    await _settle(t);
    expect(s.calls, ['resume t1']);
  });

  testWidgets('hold a paused build: Continue or Stop', (t) async {
    final s = await _open(t, _home, [_task('t1', 'Fix the coupon rounding at checkout', 'paused')]);
    await t.longPress(_row('t1'));
    await _settle(t);
    expect(find.text('Continue'), findsOneWidget);
    await t.tap(find.text('Stop'));
    await _settle(t);
    expect(s.calls, ['stop t1']);
    expect(find.textContaining('Stopped', findRichText: true), findsOneWidget);
  });

  testWidgets('right click on the Mac opens the same; a finished build has nothing', (t) async {
    await _open(t, _home, [_task('t1', 'Fix the coupon rounding at checkout', 'running'), _task('t2', 'Add a footer', 'done')]);
    await t.tap(_row('t1'), buttons: kSecondaryButton);
    await _settle(t);
    expect(find.text('Pause'), findsOneWidget);
    await t.tapAt(const Offset(10, 10));   // away from the menu
    await _settle(t);
    await t.longPress(_row('t2'));
    await _settle(t);
    expect(find.text('Pause'), findsNothing);
    expect(find.text('Stop'), findsNothing);
  });

  testWidgets('All sessions has the same on its builds', (t) async {
    final s = await _open(t, (s) => JobsScreen(store: s), [_task('t1', 'Fix the coupon rounding at checkout', 'running')]);
    await t.longPress(find.text('Fix the coupon rounding at checkout'));
    await _settle(t);
    await t.tap(find.text('Pause'));
    await _settle(t);
    expect(s.calls, ['pause t1']);
  });

  testWidgets("the build's page: paused, with Continue", (t) async {
    final s = await _open(t, (s) => TaskScreen(store: s, taskId: 't1'), [_task('t1', 'Fix the coupon rounding at checkout', 'paused')]);
    await _settle(t);
    expect(find.text('It waits until you continue it.'), findsOneWidget);
    await _shot(t, 'paused-page');
    await t.tap(find.widgetWithText(TextButton, 'Continue'));
    await _settle(t);
    expect(s.calls, ['resume t1']);
  });

  test('when it continues, in words', () {
    final at = DateTime(2026, 12, 31, 14, 0);
    String? of(DateTime until) => pauseContinues({'status': 'paused', 'pause': jsonEncode({'until': until.toUtc().toIso8601String()})}, at);
    expect(of(DateTime(2026, 12, 31, 15, 30)), 'continues at 3:30 PM');
    expect(of(DateTime(2027, 1, 1, 9, 5)), 'continues tomorrow at 9:05 AM');
    expect(of(DateTime(2027, 1, 4, 9, 0)), 'continues on Mon at 9:00 AM');
    expect(of(DateTime(2026, 12, 31, 13, 0)), 'continues soon');
  });
}
