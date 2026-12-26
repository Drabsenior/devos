// Notes built overnight as one batch (2026-12-26, ADR 0021): picking notes, answering their questions (a tap picks, Send
// sends, what isn't sent is kept), starting, and the report in the morning.
import 'dart:convert';

import 'package:devos_phone/batch_screen.dart';
import 'package:devos_phone/busy.dart';
import 'package:devos_phone/home.dart';
import 'package:devos_phone/ideas_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Answers instead of a Mac.
class _Store extends Store {
  final calls = <String>[];
  Object? fails;
  @override
  Future<void> batchCall(String path, Json body) async {
    if (fails != null) throw fails!;
    calls.add('$path ${jsonEncode({...body}..remove('batch'))}');
    if (path == '/answer') {   // the Mac keeps them and says how the batch stands
      final b = jsonDecode(jsonEncode(batch)) as Json, n = batchNotes(b).firstWhere((x) => x['id'] == body['note']);
      for (final q in (n['questions'] as List).cast<Json>()) {
        if ((body['answers'] as Json).containsKey(q['id'])) q['answer'] = body['answers'][q['id']];
      }
      if (body['extra'] != null) n['extra'] = body['extra'];
      setBatch({'batch': b, 'previous': lastBatch});
    }
  }
}

Json _q(String id, String question, {String kind = 'choice', List<String> options = const [], bool multi = false, List<String> rules = const [], Json? answer}) => {
      'id': id, 'kind': kind, 'header': '', 'question': question, 'multi': multi, 'rules': rules, 'answer': answer,
      'options': [for (final o in options) {'label': o, 'description': kind == 'choice' ? 'What $o means' : ''}],
    };
Json _note(String id, String state, {List<Json> questions = const [], Json more = const {}}) => {
      'id': id, 'title': 'Note $id', 'project': 'demo', 'state': state, 'understood': null, 'warning': null, 'extra': null, 'why': null,
      'questions': questions, 'task_id': null, 'task_status': null, 'needs': [], 'report': null, 'unasked': [], ...more,
    };
Json _batch(String status, List<Json> notes, [Json more = const {}]) => {
      'id': 'b1', 'status': status, 'created_at': '2026-12-26T20:00:00Z', 'started_at': status == 'draft' ? null : '2026-12-26T20:10:00Z',
      'ended_at': status == 'done' ? DateTime.now().toUtc().toIso8601String() : null, 'stopped': false, 'at_once': 2, 'hold': null, 'waits': [], 'notes': notes, ...more,
    };
_Store _with(Json? batch, {String power = 'ac'}) => _Store()
  ..mac = {'power': power}
  ..synced = true
  ..setBatch({'batch': batch, 'previous': null});

Future<void> _open(WidgetTester tester, Widget page, {double height = 2400}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = Size(411, height);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: page));
  await _settle(tester);
}

/// Not pumpAndSettle: spinners never settle.
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

Future<void> _tap(WidgetTester tester, Finder f) async {
  await tester.ensureVisible(f);
  await tester.tap(f);
  await _settle(tester);
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));
  final questions = [
    _q('q1', 'Which format?', options: ['Day first', 'Month first']),
    _q('q2', 'Which pages?', options: ['Home', 'Settings', 'Help'], multi: true),
    _q('q3', 'May it add a package?', kind: 'permission', options: ['Allow it', "Don't"], rules: ['Run: npm install date-fns']),
  ];

  testWidgets('a tap only picks: Send sends them all, once, and they can be changed after', (tester) async {
    final s = _with(_batch('draft', [_note('a', 'ready', questions: questions)]));
    await _open(tester, BatchScreen(store: s));
    expect(find.textContaining('3 open questions'), findsOneWidget);
    expect(find.text('Run: npm install date-fns'), findsOneWidget);
    expect(find.widgetWithText(BusyButton, 'Send'), findsNothing);
    await _tap(tester, find.text('Month first'));
    await _tap(tester, find.text('Day first'));   // pick one: the other goes
    await _tap(tester, find.text('Help'));
    await _tap(tester, find.text('Home'));
    await _tap(tester, find.text('Allow it'));
    expect(s.calls, isEmpty);
    await _tap(tester, find.widgetWithText(BusyButton, 'Send'));
    expect(s.calls.single, '/answer ${jsonEncode({'note': 'a', 'answers': {
          'q1': {'picked': ['Day first'], 'text': '', 'skipped': false},
          'q2': {'picked': ['Home', 'Help'], 'text': '', 'skipped': false},
          'q3': {'picked': ['Allow it'], 'text': '', 'skipped': false},
        }})}');
    expect(find.textContaining('all answered'), findsOneWidget);
    expect(find.widgetWithText(BusyButton, 'Send'), findsNothing);
    await _tap(tester, find.text('Day first'));   // taken back
    await _tap(tester, find.widgetWithText(BusyButton, 'Send'));
    expect(s.calls.last, contains('"q1":null'));
    expect(tester.takeException(), isNull);
  });

  testWidgets('what is picked and not sent is kept when you leave, also when the app is closed', (tester) async {
    final batch = _batch('draft', [_note('a', 'ready', questions: questions)]);
    final s = _with(batch);
    await _open(tester, BatchScreen(store: s));
    await _tap(tester, find.text('Settings'));
    final kept = (await SharedPreferences.getInstance()).getString('batch_drafts')!;
    SharedPreferences.setMockInitialValues({'batch_drafts': kept});
    final again = _Store()..mac = {'power': 'ac'};
    await again.load();
    again.setBatch({'batch': batch, 'previous': null});
    await _open(tester, BatchScreen(key: UniqueKey(), store: again));
    expect(tester.widget<FilterChip>(find.widgetWithText(FilterChip, 'Settings')).selected, isTrue);
    // A question that is no longer there takes its unsent answer with it.
    again.setBatch({'batch': _batch('draft', [_note('a', 'reading')]), 'previous': null});
    expect(again.batchDrafts, isEmpty);
  });

  testWidgets('your own words, by keyboard, go with the pick; a failed Send keeps everything', (tester) async {
    final s = _with(_batch('draft', [_note('a', 'ready', questions: [questions.first])]));
    await _open(tester, BatchScreen(store: s), height: 890);
    await _tap(tester, find.text('Say or write it'));
    await tester.enterText(find.byType(TextField), 'with the time');
    await _tap(tester, find.text('Done'));
    expect(find.text('Your words: "with the time"'), findsOneWidget);
    s.fails = Exception('The Mac is away');
    await _tap(tester, find.widgetWithText(BusyButton, 'Send'));
    expect(find.text('The Mac is away'), findsOneWidget);
    expect(find.text('Your words: "with the time"'), findsOneWidget);
    s.fails = null;
    await _tap(tester, find.widgetWithText(BusyButton, 'Send'));
    expect(s.calls.single, contains('"text":"with the time"'));
  });

  testWidgets('starting: unsent answers go first; open questions and the battery are said before', (tester) async {
    final s = _with(_batch('draft', [_note('a', 'ready', questions: questions), _note('b', 'blocked', more: {'why': "Tasks can't work in demo yet"})]), power: 'battery');
    await _open(tester, BatchScreen(store: s));
    expect(find.text("Tasks can't work in demo yet"), findsOneWidget);
    expect(find.text('Move to a project'), findsOneWidget);
    await _tap(tester, find.text('Day first'));
    expect(find.text('2 questions without an answer · the Mac is on battery'), findsOneWidget);
    await _tap(tester, find.text('Start batch (1)'));
    expect(find.textContaining('Plug it in'), findsOneWidget);
    expect(find.textContaining("1 note can't run and is left out"), findsOneWidget);
    expect(s.calls, isEmpty);
    await _tap(tester, find.text('Not yet'));
    expect(s.calls, isEmpty);
    await _tap(tester, find.text('Start batch (1)'));
    await _tap(tester, find.widgetWithText(FilledButton, 'Start batch'));
    expect(s.calls.map((c) => c.split(' ').first), ['/answer', '/start']);
  });

  testWidgets('no start while notes are still being read', (tester) async {
    final s = _with(_batch('draft', [_note('a', 'ready'), _note('b', 'reading')]));
    await _open(tester, BatchScreen(store: s));
    expect(find.textContaining('1 of 2 done'), findsOneWidget);
    expect(tester.widget<BusyButton>(find.widgetWithText(BusyButton, 'Reading the notes…')).onPressed, isNull);
  });

  testWidgets('picking on the Notes page: only notes that can be built, then Prepare', (tester) async {
    final s = _with(null);
    for (final (id, status) in [('a', 'idea'), ('b', 'idea'), ('c', 'built')]) {
      s.ideas[id] = {'id': id, 'title': 'Note $id', 'text': '', 'project': 'demo', 'status': status, 'urgency': 'week', 'created_at': '2026-12-26T10:00:00Z', 'priority': id == 'a' ? 'today' : null, 'priority_rank': 1};
    }
    await _open(tester, NotesScreen(store: s));
    expect(find.text('Note c'), findsOneWidget);
    await _tap(tester, find.byTooltip('Build several notes overnight'));
    expect(find.text('Pick notes for tonight'), findsOneWidget);
    expect(find.text('Note c'), findsNothing);
    await _tap(tester, find.text('Note a'));
    await _tap(tester, find.text('Note b'));
    await _tap(tester, find.text('Note b'));
    expect(find.text('1 note picked'), findsOneWidget);
    await _tap(tester, find.widgetWithText(BusyButton, 'Prepare'));
    expect(s.calls.single, ' {"ids":["a"]}');
    expect(find.byType(BatchScreen), findsOneWidget);
    expect(s.picking, isNull);
  });

  testWidgets('running: each note with its state, and what it waits for', (tester) async {
    final s = _with(_batch('running', [_note('a', 'running', more: {'task_id': 't1'}), _note('b', 'waiting_on', more: {'task_id': 't2'}), _note('c', 'queued')],
        {'hold': {'kind': 'limit', 'why': 'Your session limit is reached', 'until': DateTime.now().add(const Duration(hours: 1)).toUtc().toIso8601String()}}));
    await _open(tester, BatchScreen(store: s));
    expect(find.text('1 building · 1 paused · 1 waiting'), findsOneWidget);
    expect(find.textContaining('Your session limit is reached. It goes on at'), findsOneWidget);
    await _tap(tester, find.text('Stop the batch'));
    expect(s.calls, isEmpty);
    await _tap(tester, find.text('Stop it'));
    expect(s.calls.single, startsWith('/stop'));
    expect(inRunningBatch(s, 't1'), isTrue);
    expect(inRunningBatch(s, 't9'), isFalse);
  });

  testWidgets('the report: what needs you first, the assumptions, and a tap opens the build', (tester) async {
    final report = {'finished': 'yes', 'summary': 'The date shows.', 'assumptions': ['Kept the old colours'], 'left': ''};
    final s = _with(_batch('done', [
      _note('a', 'done', more: {'task_id': 't1', 'report': report}),
      _note('b', 'failed', more: {'task_id': 't2', 'why': 'The tests do not pass'}),
      _note('c', 'needs_you', more: {'task_id': 't3', 'needs': ['Create the shop account'], 'report': {...report, 'finished': 'partly', 'assumptions': [], 'left': 'The account'}}),
      _note('d', 'not_started', more: {'why': 'Your weekly usage ran out.'}),
    ], {'waits': [{'kind': 'limit', 'from': '2026-12-26T22:00:00Z', 'to': '2026-12-26T23:00:00Z', 'why': 'Your session limit is reached'}]}));
    s.tasks['t1'] = {'id': 't1', 'project': 'demo', 'prompt': 'Note a', 'status': 'done', 'created_at': '2026-12-26T21:00:00Z', 'branch': 'devos/t1'};
    await _open(tester, BatchScreen(store: s));
    expect(find.text('1 done · 1 needs you · 1 failed · 1 not started'), findsOneWidget);
    expect(find.textContaining('Your session limit is reached: waited from'), findsOneWidget);
    double y(String t) => tester.getTopLeft(find.text(t)).dy;
    expect(y('Note c') < y('Note b') && y('Note b') < y('Note a') && y('Note a') < y('Note d'), isTrue);
    expect(find.text('• Kept the old colours'), findsOneWidget);
    expect(find.text('It asks you: Create the shop account'), findsOneWidget);
    expect(find.text('Your weekly usage ran out.'), findsOneWidget);
    await _tap(tester, find.text('Review'));
    expect(find.byType(TaskScreen), findsOneWidget);
  });

  testWidgets('on Home: one card for the batch, and its builds are not listed again', (tester) async {
    final s = _with(_batch('running', [_note('a', 'running', more: {'task_id': 't1'})]));
    for (final id in ['t1', 't2']) {
      s.tasks[id] = {'id': id, 'project': 'demo', 'prompt': 'Build $id', 'status': 'running', 'created_at': '2026-12-26T21:00:00Z'};
    }
    await _open(tester, HomeScreen(store: s));
    expect(find.text('Your batch is running'), findsOneWidget);
    expect(find.text('Build t2'), findsOneWidget);
    expect(find.text('Build t1'), findsNothing);
  });
}
