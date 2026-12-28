// The desktop workspace starts on a note box, with no project opened by itself (asked 2026-12-28).
import 'package:devos_phone/compose.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/workspace.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Mac extends Store {
  @override
  Future<List<Json>> projectsToPick() async => [
        {'name': 'demo', 'folder': '/Users/x/demo', 'kind': 'linked'},
      ];
  @override
  Future<void> refreshSessions() async {}
  @override
  Future<void> refreshDue() async {}
}

void main() {
  testWidgets('opens on the note box; a project only when you pick one', (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1400, 900);
    addTearDown(tester.view.reset);
    final store = _Mac()..synced = true;
    store.ideas['n1'] = {'id': 'n1', 'title': 'Older note', 'project': 'demo', 'status': 'idea', 'created_at': '2026-12-01T10:00:00Z'};
    store.ideas['n2'] = {'id': 'n2', 'title': 'Newer note', 'project': 'other', 'status': 'idea', 'created_at': '2026-12-20T10:00:00Z'};
    final key = GlobalKey<WorkspaceState>();
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Workspace(key: key, store: store))));
    await tester.pumpAndSettle();

    expect(find.byType(NoteBox), findsOneWidget);
    expect(find.text('Type or talk…'), findsOneWidget);
    expect(find.byTooltip('Record'), findsOneWidget);
    expect(find.text('Send'), findsOneWidget);
    expect(find.textContaining('Agent'), findsNothing);   // the pick says 'Claude' until the Mac has told which
    expect(find.text('Claude'), findsNWidgets(2));   // model and effort: for builds, and for chats
    expect(find.text('NEEDS YOU'), findsNothing);
    expect(find.text('NOTES'), findsOneWidget);
    expect(tester.getTopLeft(find.text('Newer note')).dy, lessThan(tester.getTopLeft(find.text('Older note')).dy));
    expect(find.text('demo'), findsOneWidget);   // listed on the left, not opened
    expect(find.textContaining('New chat in'), findsNothing);
    await tester.enterText(find.widgetWithText(TextField, 'Type or talk…'), 'remember this');
    await tester.pump();
    expect(tester.widget<FilledButton>(find.ancestor(of: find.text('Send'), matching: find.bySubtype<FilledButton>())).enabled, isTrue);

    await tester.tap(find.text('demo'));
    await tester.pumpAndSettle();
    expect(find.text('New chat in demo'), findsOneWidget);
    expect(find.byType(NoteBox), findsNothing);
    expect(find.text('Older note'), findsOneWidget);   // the picked project's notes only
    expect(find.text('Newer note'), findsNothing);

    key.currentState!.home();   // Workspace on the rail, clicked again
    await tester.pumpAndSettle();
    expect(find.byType(NoteBox), findsOneWidget);
    expect(find.text('remember this'), findsOneWidget);   // what you typed is still there
    expect(tester.takeException(), isNull);
  });
}
