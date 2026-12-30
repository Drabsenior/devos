import 'dart:convert';
import 'dart:io';

import 'package:devos_phone/done.dart';
import 'package:devos_phone/home.dart';
import 'package:devos_phone/ideas_screen.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/project_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// The Mac's part, played here: a note whose build isn't merged asks first; everything else is done at once.
class FakeStore extends Store {
  final calls = <String>[];
  Json? ask;
  @override
  Future<Json?> finishWork(String what, {String? how}) async {
    calls.add('$what ${how ?? ''}'.trim());
    if (ask != null && how == null) return ask;
    final id = what.split('/').last, note = what.startsWith('ideas/') ? ideas[id]! : ideas.values.where((i) => i['task_id'] == id).firstOrNull;
    if (note != null) ideas[note['id'] as String] = {...note, 'status': 'done'};
    final task = what.startsWith('tasks/') ? id : note?['task_id'];
    if (task != null) tasks[task as String] = {...tasks[task]!, 'done_at': '2026-12-24T10:00:00Z'};
    notifyListeners();
    return null;
  }

  @override
  Future<void> undoWork(String what) async {
    calls.add('undo $what');
    final id = what.split('/').last;
    ideas[id] = {...ideas[id]!, 'status': 'idea'};
    notifyListeners();
  }
}

Json _note(String id, String title, {String status = 'idea', String? task, String project = 'shop', String? priority, String urgency = 'week'}) => {
      'id': id, 'project': project, 'title': title, 'text': title, 'status': status, 'urgency': urgency, 'urgency_by': 'you', 'project_by': 'you', 'task_id': task,
      'priority': priority, 'priority_rank': 1, 'build': task == null ? null : 'review', 'has_code': true, 'reminders': 0, 'replies': 0, 'due': false,
      'remind_at': DateTime.now().add(const Duration(days: 2)).toUtc().toIso8601String(), 'created_at': DateTime.now().toUtc().toIso8601String(), 'touched_at': DateTime.now().toUtc().toIso8601String(),
    };
Json _task(String id, String prompt, {String status = 'done', String? doneAt}) => {
      'id': id, 'project': 'shop', 'prompt': prompt, 'status': status, 'branch': 'devos/$id', 'worktree': '/x/$id', 'folder': null, 'done_at': doneAt, 'auto_run': 0,
      'session_id': 's', 'created_at': DateTime.now().toUtc().toIso8601String(), 'updated_at': DateTime.now().toUtc().toIso8601String(),
    };
const _ask = {'task_id': 't1', 'branch': 'devos/t1', 'base': 'main', 'merge': 'clean', 'conflicts': [], 'commits': 1, 'files': 3};

Future<FakeStore> _open(WidgetTester t, Widget Function(FakeStore) page, {Size size = const Size(360, 800)}) async {
  SharedPreferences.setMockInitialValues({});
  t.binding.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
  t.view.physicalSize = size;
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  final s = FakeStore()..synced = true;
  s.tasks['t1'] = _task('t1', 'Fix the coupon rounding at checkout');
  s.tasks['t2'] = _task('t2', 'Old build marked done', doneAt: '2026-12-20T10:00:00Z');
  s.ideas['a'] = _note('a', 'Fix the coupon rounding at checkout', status: 'building', task: 't1', priority: 'today', urgency: 'today');
  s.ideas['b'] = _note('b', 'Ask Sara about the new shipping rates');
  s.ideas['c'] = _note('c', 'Something finished last week', status: 'done');
  await t.pumpWidget(MaterialApp(
      theme: ThemeData(colorSchemeSeed: Colors.indigo, brightness: Brightness.dark),
      home: MediaQuery(data: MediaQueryData(size: size, textScaler: const TextScaler.linear(1.15)), child: page(s))));
  await t.pump(const Duration(milliseconds: 300));
  return s;
}

/// A spinner somewhere never settles: a second's worth of frames instead.
Future<void> _settle(WidgetTester t) async {
  for (var i = 0; i < 12; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

/// `SHOTS=<folder> flutter test …`: pictures of the pages, to look at.
Future<void> _shot(WidgetTester t, String name) async {
  final dir = Platform.environment['SHOTS'];
  if (dir == null) return;
  await expectLater(find.byType(MaterialApp), matchesGoldenFile('$dir/$name.png'));
}

void main() {
  setUpAll(() async {
    if (Platform.environment['SHOTS'] == null) return;
    final root = File(Platform.resolvedExecutable).parent.parent.parent.parent.parent.path;   // flutter/bin/cache/…
    final fonts = [for (final p in [root, '${Platform.environment['HOME']}/Development/flutter/bin/cache']) Directory('$p/artifacts/material_fonts')].firstWhere((d) => d.existsSync());
    Future<ByteData> read(String f) async => ByteData.sublistView(File('${fonts.path}/$f').readAsBytesSync());
    await (FontLoader('Roboto')..addFont(read('Roboto-Regular.ttf'))..addFont(read('Roboto-Medium.ttf'))).load();
    await (FontLoader('MaterialIcons')..addFont(read('MaterialIcons-Regular.otf'))).load();
  });

  testWidgets('one tap on a note: done, out of the list, with Undo', (t) async {
    final s = await _open(t, (s) => NotesScreen(store: s), size: const Size(360, 1600));
    expect(find.text('Something finished last week'), findsNothing);
    await _shot(t, 'notes');
    final row = find.ancestor(of: find.text('Ask Sara about the new shipping rates'), matching: find.byType(NoteTile));
    await t.ensureVisible(row);
    await t.tap(find.descendant(of: row, matching: find.byType(DoneTick)));
    await _settle(t);
    expect(s.calls, ['ideas/b']);
    expect(find.text('Ask Sara about the new shipping rates'), findsNothing);
    await t.tap(find.text('Undo'));
    await _settle(t);
    expect(s.calls.last, 'undo ideas/b');
    expect(find.text('Ask Sara about the new shipping rates'), findsOneWidget);
  });

  testWidgets('finished notes are found with the Done filter', (t) async {
    await _open(t, (s) => NotesScreen(store: s));
    await t.tap(find.byIcon(Icons.tune));
    await _settle(t);
    expect(find.text('Something finished last week'), findsNothing);
    await t.tap(find.widgetWithText(FilterChip, 'Done'));
    await _settle(t);
    expect(t.widget<FilterChip>(find.widgetWithText(FilterChip, 'Done')).selected, isTrue);
    expect(find.text('Something finished last week'), findsOneWidget);
    expect(find.text('Ask Sara about the new shipping rates'), findsNothing);
  });

  testWidgets('a build that is not merged asks; merging finishes the note', (t) async {
    final s = await _open(t, (s) => NoteScreen(store: s..ask = _ask, ideaId: 'a'));
    await _shot(t, 'note');
    await t.tap(find.widgetWithText(FilledButton, 'Done'));
    await _settle(t);
    expect(find.text("This build isn't merged yet"), findsOneWidget);
    expect(s.ideas['a']!['status'], 'building');
    await _shot(t, 'ask');
    await t.tap(find.text('Merge into main, then done'));
    await _settle(t);
    expect(s.calls, ['ideas/a', 'ideas/a merge']);
    expect(s.ideas['a']!['status'], 'done');
  });

  testWidgets('throwing changes away asks once more, and has no Undo', (t) async {
    final s = await _open(t, (s) => TaskScreen(store: s..ask = _ask, taskId: 't1'));
    await _shot(t, 'build');
    await t.tap(find.widgetWithText(FilledButton, 'Done'));
    await _settle(t);
    await t.tap(find.text('Done, throw the changes away'));
    await _settle(t);
    await t.tap(find.text('Cancel'));
    await _settle(t);
    expect(s.calls, ['tasks/t1']);
    await t.tap(find.text('Done, throw the changes away'));
    await _settle(t);
    await t.tap(find.text('Throw away'));
    await _settle(t);
    expect(s.calls.last, 'tasks/t1 discard');
    expect(find.text('Undo'), findsNothing);
  });

  testWidgets('a conflict offers no merge', (t) async {
    await _open(t, (s) => Scaffold(body: UnmergedSheet(ask: {..._ask, 'merge': 'conflict'})));
    expect(find.textContaining('Merge into'), findsNothing);
    expect(find.text('Done, keep the changes'), findsOneWidget);
  });

  testWidgets("the project's page: a done build is under Finished, not To review", (t) async {
    await _open(t, (s) => ProjectScreen(store: s, project: 'shop'));
    expect(find.text('To review · 1'), findsOneWidget);
    expect(find.text('Old build marked done'), findsNothing);
    await _shot(t, 'project');
  });

  testWidgets('Home leaves out what is done', (t) async {
    await _open(t, (s) => HomeScreen(store: s), size: const Size(2000, 900));   // tests run as the desktop app
    expect(find.textContaining('Fix the coupon'), findsWidgets);
    expect(find.text('Old build marked done'), findsNothing);
    await _shot(t, 'home');
  });

  testWidgets("the Mac's cleanup: what is left and why", (t) async {
    final asked = <bool>[];
    await _open(t, (s) => Scaffold(body: ListView(padding: const EdgeInsets.all(16), children: [
          CleanupCard(load: ({bool now = false}) async {
            asked.add(now);
            return jsonDecode('{"bytes": 1200000000, "total_bytes": 4300000000, "copy_days": 3, "copies": ['
                '{"task_id": "t1", "project": "shop", "what": "keep", "why": "finished recently", "bytes": 1200000000, "title": "Fix the coupon rounding"}]}') as Json;
          })
        ])));
    await _settle(t);
    expect(find.text('1 build copy, 1.2 GB · 4.3 GB freed so far'), findsOneWidget);
    await t.tap(find.text('Cleanup'));
    await _settle(t);
    await _shot(t, 'cleanup');
    await t.tap(find.text('Clean up now'));
    await _settle(t);
    expect(asked, [false, true]);
  });
}
