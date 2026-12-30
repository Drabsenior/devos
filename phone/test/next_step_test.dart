// A finished build under "Needs you" says what it needs you for, with the button that does it (asked 2026-12-28).
import 'package:devos_phone/home.dart';
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/next_step.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Store extends Store {
  final did = <String>[];
  Json merges = {'merge': 'clean', 'conflicts': []};
  @override
  Future<Json> updateIdea(String id, Json changes) async {
    did.add('$id $changes');
    return ideas[id]!;
  }

  @override
  Sent taskSay(String taskId, String message, {bool choice = false, bool fresh = false}) {
    did.add('$taskId: $message${choice ? ' (picked)' : ''}${fresh ? ' (fresh)' : ''}');
    return Sent(Kept(cid: newCid(), at: DateTime.now(), to: 'task:$taskId', where: '', path: '/', text: message), Future.value(const Went(reply: {})));
  }

  @override
  Future<Json> changes(String taskId, {String view = 'all'}) async => {'task_id': taskId, 'branch': 'devos/t1', 'base': 'main', 'commits': 1, 'files': [], ...merges};
  @override
  Future<void> loadTaskLog(String taskId) async {}
}

_Store _with(Json? next, {String status = 'building', bool due = true}) {
  final s = _Store()..synced = true;
  s.ideas['n1'] = {
    'id': 'n1', 'title': 'New footer', 'text': 'Change it', 'project': 'widget', 'status': status, 'build': 'review', 'task_id': 't1', 'due': due,
    'has_code': true, 'urgency': 'week', 'reminders': 1, 'next': next, 'created_at': '2026-12-20T10:00:00Z',
  };
  return s;
}

Json _next({String stage = 'review', String? merge = 'ready', String todo = '', String ask = '', List<Json> options = const [], List<String> conflicts = const []}) =>
    {'stage': stage, 'at': '2026-12-27T10:00:00Z', 'did': 'The footer is new.', 'todo': todo, 'ask': ask, 'options': options, 'merge': ?merge, 'base': 'main', 'conflicts': conflicts};

Future<void> _open(WidgetTester tester, Widget page) async {
  SharedPreferences.setMockInitialValues({});
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(411, 2400);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: page));
  await tester.pump(const Duration(milliseconds: 300));
}

void main() {
  testWidgets('says to review and merge, and what Claude left for you', (tester) async {
    await _open(tester, HomeScreen(store: _with(_next(todo: '- Try it on a real phone.\n- Two\n- Three\n- Four'))));
    expect(find.text('Built. Review it, then merge'), findsOneWidget);
    expect(find.text('For you to do or check'), findsOneWidget);
    expect(find.textContaining('Try it on a real phone', findRichText: true), findsOneWidget);
    expect(find.text('1 more'), findsOneWidget);
    await tester.tap(find.text('Review and merge'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    expect(find.byType(ChangesScreen), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a question shows its answers', (tester) async {
    final s = _with(_next(ask: 'Should I deploy it?', options: [{'label': 'Yes, deploy', 'send': 'Yes, deploy it'}, {'label': 'Not now'}]));
    await _open(tester, HomeScreen(store: s));
    expect(find.text('Built. Claude has a question for you'), findsOneWidget);
    expect(find.text('Answer'), findsNothing);
    await tester.tap(find.text('Yes, deploy'));   // one tap sends (ADR 0031)
    await tester.pump(const Duration(milliseconds: 100));
    expect(s.did, ['t1: Yes, deploy it (picked)']);   // so another can be picked on the build's page
  });

  testWidgets('a clash has a way forward, here and on the review page', (tester) async {
    final s = _with(_next(merge: 'conflict', conflicts: ['lib/home.dart']))..merges = {'merge': 'conflict', 'conflicts': ['lib/home.dart']};
    await _open(tester, HomeScreen(store: s));
    expect(find.text('Built, but it clashes with newer work in main'), findsOneWidget);
    expect(find.text('In home.dart'), findsOneWidget);
    expect(find.text('Review and merge'), findsNothing);
    await tester.tap(find.text('Have Claude fix the clash'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(s.did.single, allOf(startsWith('t1: Your branch no longer merges cleanly into main.'), endsWith('(fresh)')));
    expect(find.text('Sent to Claude to fix the clash. Merge when it has finished.'), findsOneWidget);
    tester.state<ScaffoldMessengerState>(find.byType(ScaffoldMessenger)).removeCurrentSnackBar();   // it lies over the next button
    await _open(tester, ChangesScreen(store: s, taskId: 't1'));
    await tester.pump();
    expect(find.text('Merge'), findsNothing);
    await tester.tap(find.text('Have Claude fix it'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(s.did.length, 2);
  });

  testWidgets('nothing to merge, merged, and stopped each have their own button', (tester) async {
    var s = _with(_next(merge: 'nothing'));
    await _open(tester, HomeScreen(store: s));
    expect(find.textContaining('The footer is new', findRichText: true), findsOneWidget);
    await tester.tap(find.text('Close the note'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(s.did, ['n1 {status: dropped}']);

    s = _with(_next(stage: 'merged', merge: null), status: 'built');
    await _open(tester, HomeScreen(key: UniqueKey(), store: s));
    expect(find.text('Built. Is it live yet?'), findsOneWidget);
    await tester.tap(find.text('Not yet'));
    await tester.pump(const Duration(milliseconds: 100));
    await tester.tap(find.text("Yes, it's live"));
    await tester.pump(const Duration(milliseconds: 100));
    expect(s.did, ['n1 {snooze_days: 1}', 'n1 {status: deployed}']);

    await _open(tester, HomeScreen(key: UniqueKey(), store: _with(_next(stage: 'stopped', merge: null))));
    expect(find.text('Continue the build'), findsOneWidget);
  });

  testWidgets("the note's own page says it too; a note without a build stays a plain row", (tester) async {
    await _open(tester, NoteScreen(store: _with(_next(todo: '- One\n- Two\n- Three\n- Four'), due: false), ideaId: 'n1'));
    expect(find.text('Built. Review it, then merge'), findsOneWidget);
    expect(find.textContaining('Four', findRichText: true), findsOneWidget);
    expect(find.text('Tomorrow'), findsNothing);
    expect(tester.takeException(), isNull);

    await _open(tester, HomeScreen(key: UniqueKey(), store: _with(null, status: 'idea')));
    expect(find.byType(NextStepCard), findsNothing);
    expect(find.text('New footer'), findsWidgets);
  });
}
