// Notes merged by hand (ADR 0038): picking them on the Notes page (the picking button, or a long press), one Merge, the
// merged note saying which projects it is one task for, and a build and its review naming them.
import 'package:devos_phone/ideas_screen.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Answers instead of a Mac.
class _Store extends Store {
  final merged = <List<String>>[];
  Object? fails;

  @override
  Future<Json> mergeNotes(List<String> ids) async {
    if (fails != null) throw fails!;
    merged.add(ids);
    final also = {for (final id in ids) '${ideas[id]!['project']}'}..remove('shop-web');
    for (final id in ids) {
      ideas.remove(id);
    }
    final plan = _note('plan', 'shop-web', more: {'title': 'Round totals', 'also_projects': also.toList(), 'merged_from': [
      for (final id in ids) {'id': id, 'project': id == 'a' ? 'shop-web' : 'shop-app', 'title': 'Note $id', 'text': 'words of $id'},
    ]});
    ideas['plan'] = plan;
    notifyListeners();
    return plan;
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

Json _note(String id, String project, {String status = 'idea', Json more = const {}}) => {
      'id': id, 'project': project, 'title': 'Note $id', 'text': 'words of $id', 'status': status, 'urgency': 'month', 'replies': 0,
      'created_at': DateTime.now().toUtc().toIso8601String(), ...more,
    };

_Store _with() {
  final s = _Store()..synced = true;
  for (final n in [_note('a', 'shop-web'), _note('b', 'shop-app'), _note('c', 'shop-app'), _note('done', 'shop-web', status: 'built')]) {
    s.ideas[n['id'] as String] = n;
  }
  return s;
}

Future<void> _open(WidgetTester tester, Widget page, {double width = 411}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = Size(width, 1600);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: page));
  await tester.pump();
}

FilledButton _button(WidgetTester tester) => tester.widget<FilledButton>(
    find.ancestor(of: find.text('Merge into one'), matching: find.byWidgetPredicate((w) => w is FilledButton)));

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets('pick notes of two projects and merge them into one', (tester) async {
    final store = _with();
    await _open(tester, NotesScreen(store: store));
    await tester.tap(find.byTooltip('Merge or build several notes'));
    await tester.pumpAndSettle();
    expect(find.text('Pick notes'), findsOneWidget);
    expect(find.text('Note done'), findsNothing);   // only what can still be built
    expect(_button(tester).onPressed, isNull);
    await tester.tap(find.text('Note a'));
    await tester.pump();
    expect(find.text('1 note picked'), findsOneWidget);   // a batch of one is fine, a merge of one isn't
    expect(_button(tester).onPressed, isNull);
    await tester.tap(find.text('Note b'));
    await tester.pump();
    expect(find.text('2 notes from 2 projects'), findsOneWidget);
    expect(find.text('Prepare batch'), findsOneWidget);
    await tester.tap(find.text('Merge into one'));
    await tester.pumpAndSettle();
    expect(store.merged, [['a', 'b']]);
    expect(store.picking, isNull);
    expect(store.pickingToMerge, isFalse);
    expect(find.byType(NoteScreen), findsOneWidget);
    expect(find.text('One task for shop-web and shop-app'), findsOneWidget);
    await tester.tap(find.text('Merged from 2 notes'));
    await tester.pumpAndSettle();
    expect(find.text('Note b · shop-app'), findsOneWidget);
  });

  testWidgets('a long press starts a merge from that note; a failure keeps the picks', (tester) async {
    final store = _with()..fails = Exception('"Note c" was merged already: pull to refresh.');
    await _open(tester, NotesScreen(store: store));
    await tester.longPress(find.text('Note b'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Merge with other notes…'));
    await tester.pumpAndSettle();
    expect(store.picking, {'b'});
    expect(store.pickingToMerge, isTrue);
    expect(find.text('Merge notes'), findsOneWidget);
    expect(find.text('Prepare batch'), findsNothing);   // they asked to merge
    await tester.tap(find.text('Note c'));
    await tester.pump();
    expect(find.text('2 notes picked'), findsOneWidget);
    await tester.tap(find.text('Merge into one'));
    await tester.pumpAndSettle();
    expect(find.textContaining("Couldn't merge: \"Note c\" was merged already"), findsOneWidget);
    expect(store.picking, {'b', 'c'});
    await tester.tap(find.byType(CloseButton));
    await tester.pump();
    expect(store.picking, isNull);
    expect(find.text('Notes'), findsOneWidget);
  });

  testWidgets("narrow the notes being ticked to one project: what's ticked stays ticked", (tester) async {
    final store = _with();
    await _open(tester, NotesScreen(store: store));
    expect(find.byType(DropdownButton<String>), findsNothing);   // only while picking
    await tester.tap(find.byTooltip('Merge or build several notes'));
    await tester.pumpAndSettle();
    Future<void> choose(String project) async {
      await tester.tap(find.byType(DropdownButton<String>));
      await tester.pumpAndSettle();
      await tester.tap(find.text(project).last);
      await tester.pumpAndSettle();
    }

    await tester.tap(find.text('Note a'));
    await tester.pump();
    await choose('shop-app');
    expect(find.text('Note a'), findsNothing);
    expect(find.text('Note b'), findsOneWidget);
    expect(find.text('Note c'), findsOneWidget);
    await tester.tap(find.text('Note b'));
    await tester.pump();
    expect(find.text('2 notes from 2 projects'), findsOneWidget);   // the hidden one counts
    await choose('shop-web');
    expect(find.text('Note a'), findsOneWidget);
    expect(find.text('Note b'), findsNothing);
    await choose('All projects');
    expect(find.text('Note c'), findsOneWidget);
    expect(store.picking, {'a', 'b'});

    // Closing the picking leaves the Notes page as it was.
    await choose('shop-app');
    await tester.tap(find.byType(CloseButton));
    await tester.pumpAndSettle();
    expect(find.byType(DropdownButton<String>), findsNothing);
    expect(find.text('Note a'), findsOneWidget);
    expect(find.textContaining('Filtered'), findsNothing);
  });

  testWidgets('a merged note shows both projects, and is under each', (tester) async {
    final store = _with();
    store.ideas['m'] = _note('m', 'shop-web', more: {'also_projects': ['shop-app']});
    await _open(tester, NotesScreen(store: store));
    expect(find.textContaining('shop-web + shop-app'), findsOneWidget);
    await _open(tester, ProjectNotesScreen(store: store, project: 'shop-app'));
    expect(find.text('Note m'), findsOneWidget);
    expect(find.text('Note a'), findsNothing);
  });

  test('a build made from them names every project', () {
    final t = {'project': 'shop-web', 'also': '[{"project":"shop-app","worktree":"/x"}]'};
    expect(taskProjects(t), 'shop-web + shop-app');
    expect(taskWorksIn(t, 'shop-app'), isTrue);
    expect(taskProjects({'project': 'shop-web', 'also': null}), 'shop-web');
  });
}
