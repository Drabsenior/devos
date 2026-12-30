// Built notes leave the notes lists for the Done list, and can be brought back (asked 2026-12-29).
import 'package:devos_phone/ideas_screen.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/project_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Stands in for the Mac: answers "bring back" and "move to Done" the way ideas.ts does.
class _Mac extends Store {
  final asked = <(String, Json)>[];
  @override
  Future<Json> updateIdea(String id, Json changes) async {
    asked.add((id, changes));
    final done = changes['in_done'] == true;
    ideas[id] = {...ideas[id]!, 'in_done': done, 'back_at': done ? null : '2026-12-29T10:00:00Z'};
    notifyListeners();
    return ideas[id]!;
  }

  @override
  Future<void> refreshIdeas() async {}
  @override
  Future<void> refreshInbox() async {}
  @override
  Future<void> refreshPlans() async {}
  @override
  Future<void> refreshProjects() async {}
}

Json _note(String id, String title, String status, {bool done = false}) => {
      'id': id, 'title': title, 'text': title, 'project': 'demo', 'status': status, 'in_done': done,
      'urgency': 'week', 'reminders': 0, 'created_at': '2026-12-20T10:00:00Z', 'updated_at': '2026-12-21T10:00:00Z',
    };

_Mac _store() {
  SharedPreferences.setMockInitialValues({});
  final s = _Mac()..synced = true;
  s.ideas['a'] = _note('a', 'Still to do', 'idea');
  s.ideas['b'] = _note('b', 'Already built', 'built', done: true);
  return s;
}

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 800);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
}

void main() {
  testWidgets('a built note is off the Notes page and in Done; bringing it back returns it, still built', (t) async {
    _phone(t);
    final s = _store();
    await t.pumpWidget(MaterialApp(home: NotesScreen(store: s, when: 'any')));
    await t.pumpAndSettle();
    expect(find.text('Still to do'), findsOneWidget);
    expect(find.text('Already built'), findsNothing);

    await t.tap(find.byTooltip('Done'));
    await t.pumpAndSettle();
    expect(find.text('Already built'), findsOneWidget);
    expect(find.text('Still to do'), findsNothing);
    expect(find.textContaining('reminds'), findsNothing);

    await t.tap(find.byTooltip('Bring back'));
    await t.pumpAndSettle();
    expect(s.asked.single.$1, 'b');
    expect(s.asked.single.$2, {'in_done': false});
    expect(find.text('Already built'), findsNothing);   // gone from Done
    expect(find.text('Back on your notes'), findsOneWidget);
    await t.pageBack();
    await t.pumpAndSettle();
    expect(find.text('Already built'), findsOneWidget);
    expect(find.textContaining('Built, not deployed'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('a finished build that is not merged is in Done, labelled, on its row and its page', (t) async {
    _phone(t);
    final s = _store();
    s.ideas['c'] = {..._note('c', 'Waiting for a merge', 'building', done: true), 'build': 'review'};
    await t.pumpWidget(MaterialApp(home: NotesScreen(store: s, when: 'any')));
    await t.pumpAndSettle();
    expect(find.text('Waiting for a merge'), findsNothing);
    await t.tap(find.byTooltip('Done'));
    await t.pumpAndSettle();
    expect(find.text('Waiting for a merge'), findsOneWidget);
    expect(find.text('Not merged'), findsOneWidget);   // the merged one has no label
    await t.pageBack();
    await t.pumpAndSettle();
    await t.pumpWidget(MaterialApp(home: NoteScreen(key: const ValueKey('note'), store: s, ideaId: 'c')));
    await t.pumpAndSettle();
    expect(find.text('In Done: off your notes lists'), findsOneWidget);
    expect(find.text('Not merged'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('a search still finds a note in Done, under its own heading', (t) async {
    _phone(t);
    final s = _store();
    await t.pumpWidget(MaterialApp(home: NotesScreen(store: s, when: 'any')));
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('View and filter'));
    await t.pumpAndSettle();
    await t.enterText(find.widgetWithText(TextField, 'Search notes'), 'built');
    await t.pumpAndSettle();
    await t.tapAt(const Offset(10, 10));   // close the sheet
    await t.pumpAndSettle();
    expect(find.text('In Done (1)'), findsOneWidget);
    expect(find.text('Already built'), findsOneWidget);
  });

  testWidgets('the project page folds it under Done; its own page offers to bring it back and to file it again', (t) async {
    _phone(t);
    final s = _store();
    await t.pumpWidget(MaterialApp(home: ProjectScreen(store: s, project: 'demo')));
    await t.pumpAndSettle();
    expect(find.text('Already built'), findsNothing);
    await t.scrollUntilVisible(find.text('Done · 1'), 200);
    await t.pumpAndSettle();
    await t.tap(find.text('Done · 1'));
    await t.pumpAndSettle();
    await t.scrollUntilVisible(find.byTooltip('Bring back'), 200);
    expect(find.text('Already built'), findsOneWidget);

    await t.pumpWidget(MaterialApp(home: NoteScreen(key: const ValueKey('note'), store: s, ideaId: 'b')));
    await t.pumpAndSettle();
    expect(find.text('In Done: off your notes lists'), findsOneWidget);
    await t.tap(find.text('Bring back'));
    await t.pumpAndSettle();
    expect(find.text('In Done: off your notes lists'), findsNothing);
    await t.tap(find.text('Move to Done'));
    await t.pumpAndSettle();
    expect(find.text('In Done: off your notes lists'), findsOneWidget);
    expect(s.asked.last.$2, {'in_done': true});
    expect(t.takeException(), isNull);
  });
}
