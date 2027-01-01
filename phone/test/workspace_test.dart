// The desktop workspace starts on a note box, with no project opened by itself (asked 2026-12-28).
import 'dart:convert';

import 'package:devos_phone/compose.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/stats_bar.dart';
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
    expect(find.textContaining('New note in'), findsNothing);
    await tester.enterText(find.widgetWithText(TextField, 'Type or talk…'), 'remember this');
    await tester.pump();
    expect(tester.widget<FilledButton>(find.ancestor(of: find.text('Send'), matching: find.bySubtype<FilledButton>())).enabled, isTrue);

    await tester.tap(find.text('demo'));
    await tester.pumpAndSettle();
    // Still the note box, now for that project, with what you typed (asked 2026-12-31: no new chat here).
    expect(find.text('New note in demo'), findsOneWidget);
    expect(find.byType(NoteBox), findsOneWidget);
    expect(find.text('remember this'), findsOneWidget);
    expect(find.textContaining('New chat'), findsNothing);
    expect(find.text('Older note'), findsOneWidget);   // the picked project's notes only
    expect(find.text('Newer note'), findsNothing);

    key.currentState!.home();   // Workspace on the rail, clicked again
    await tester.pumpAndSettle();
    expect(find.textContaining('New note in'), findsNothing);
    expect(find.text('remember this'), findsOneWidget);   // what you typed is still there
    expect(tester.takeException(), isNull);
  });

  // 2026-12-30: DevOS on the Mac was closed before the pick, and the note was nowhere on the right.
  testWidgets('a note not filed yet is listed too, and opens', (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1400, 900);
    addTearDown(tester.view.reset);
    final store = _Mac()..synced = true;
    final now = DateTime.now().toUtc().toIso8601String();
    Json item(String id, String text, String status, {String? project}) => {
          'id': id, 'text': text, 'source': 'typed', 'status': status, 'created_at': now, 'updated_at': now,
          if (project != null) 'suggestion': jsonEncode({'decision': 'idea', 'project': project, 'title': text, 'confidence': 0.9, 'reason': 'r'}),
        };
    store.inbox['a'] = item('a', 'closed before the pick', 'new', project: 'other');
    store.inbox['b'] = item('b', 'just sent', 'routing');
    store.inbox['c'] = item('c', 'filed already', 'filed', project: 'other');
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Workspace(store: store))));
    await tester.pumpAndSettle();
    expect(find.text('closed before the pick'), findsOneWidget);
    expect(find.textContaining('waiting for your pick'), findsOneWidget);
    expect(find.text('just sent'), findsOneWidget);
    expect(find.text('filed already'), findsNothing);   // it's a note now
    expect(find.text('No open notes.'), findsNothing);
    await tester.tap(find.text('closed before the pick'));
    await tester.pumpAndSettle();
    expect(find.byType(NoteScreen), findsOneWidget);
    expect(tester.takeException(), isNull);
    Navigator.of(tester.element(find.byType(NoteScreen))).pop();
    await tester.pumpAndSettle();
    await tester.tap(find.text('demo'));   // another project: only its own
    await tester.pumpAndSettle();
    expect(find.text('closed before the pick'), findsNothing);
  });

  testWidgets('session and week stay under the chats, whatever is open; the arrow shows the rest, in a wide and in the smallest window', (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1400, 900);
    addTearDown(tester.view.reset);
    final store = _Mac()..synced = true;
    store.usage = {
      'windows': [
        {'window': 'five_hour', 'label': 'Session', 'utilization': 57.4, 'resets_at': DateTime.now().add(const Duration(hours: 2)).toUtc().toIso8601String()},
        {'window': 'seven_day', 'label': 'Week', 'utilization': 91, 'resets_at': DateTime.now().add(const Duration(days: 3)).toUtc().toIso8601String()},
      ],
      'today': {'tasks': 3, 'tasks_tokens': 2750000, 'thoughts': 4},
    };
    store.due = {
      'items': [
        {'id': 'd1', 'title': 'Late one', 'days': -2, 'project': 'demo', 'source': 'thread'},
        {'id': 'd2', 'title': 'Next week', 'days': 6, 'project': 'demo', 'source': 'thread'},
      ],
    };
    store.tasks['t1'] = {'id': 't1', 'project': 'demo', 'prompt': 'Stuck build', 'status': 'needs_you', 'created_at': '2026-12-20T10:00:00Z'};
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Workspace(store: store))));
    await tester.pumpAndSettle();

    Finder stat(String t) => find.descendant(of: find.byType(StatsBar), matching: find.text(t)).hitTestable();
    expect(stat('57%'), findsOneWidget);
    expect(stat('91%'), findsOneWidget);
    final bar = tester.getRect(find.byType(StatsBar));
    expect(bar.left, 0);
    expect(bar.bottom, 900);
    expect(bar.top, greaterThan(tester.getBottomLeft(find.text('CHATS')).dy));
    expect(stat('Tokens today'), findsNothing);
    expect(stat('Needs you'), findsNothing);
    await tester.tap(find.byTooltip('More numbers'));
    await tester.pumpAndSettle();
    expect((await SharedPreferences.getInstance()).getBool('stats_all'), isTrue);

    void shown() {
      for (final t in ['Claude session', '57%', 'Claude week', '91%', 'Tokens today', '2.8M', 'Working', 'Needs you', 'To review', 'incl. 1 late']) {
        expect(find.descendant(of: find.byType(StatsBar), matching: find.text(t)).hitTestable(), findsOneWidget, reason: t);
      }
      expect(tester.takeException(), isNull);
    }

    shown();
    expect(find.text('Stuck build'), findsNothing);   // folded
    await tester.tap(find.descendant(of: find.byType(StatsBar), matching: find.text('Needs you')));
    await tester.pumpAndSettle();
    expect(find.text('Stuck build'), findsOneWidget);
    await tester.tap(find.text('demo'));   // a project open
    await tester.pumpAndSettle();
    expect(find.text('New note in demo'), findsOneWidget);
    shown();
    // The smallest window, less the icon bar: everything still fits.
    tester.view.physicalSize = const Size(938, 640);
    await tester.pumpAndSettle();
    shown();   // unfolded still: it is kept
    await tester.tap(find.byTooltip('Only session and week'));
    await tester.pumpAndSettle();
    expect(stat('Due'), findsNothing);
    expect(stat('57%'), findsOneWidget);
  });

  testWidgets('the picked project is cleared by its ×, or by picking it again', (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1400, 900);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Workspace(store: _Mac()..synced = true))));
    await tester.pumpAndSettle();
    final clear = find.byTooltip('Clear the picked project');
    expect(clear, findsNothing);
    await tester.tap(find.text('demo'));
    await tester.pumpAndSettle();
    await tester.tap(clear);
    await tester.pumpAndSettle();
    expect(find.textContaining('New note in'), findsNothing);
    expect(clear, findsNothing);
    await tester.tap(find.text('demo'));
    await tester.pumpAndSettle();
    expect(find.text('New note in demo'), findsOneWidget);
    await tester.tap(find.text('demo'));
    await tester.pumpAndSettle();
    expect(find.textContaining('New note in'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('no header above the middle; the terminal and side panel buttons are in its bottom right corner', (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1400, 900);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Workspace(store: _Mac()..synced = true))));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.web), findsNothing);
    expect(find.byTooltip('New note (⌘L)'), findsOneWidget);   // the one over the chats
    final middle = tester.getRect(find.byKey(const ValueKey('middle')));
    final side = tester.getRect(find.byTooltip('Hide the side panel'));
    expect(side.top, greaterThanOrEqualTo(middle.bottom));   // covers nothing
    expect(side.bottom, greaterThan(890));
    expect(middle.right - side.right, lessThan(10));
    await tester.tap(find.byTooltip('Hide the side panel'));
    await tester.pumpAndSettle();
    expect(find.text('NOTES'), findsNothing);
    expect(tester.getRect(find.byTooltip('Show the side panel')).right, greaterThan(1380));
    await tester.tap(find.byTooltip('Show the side panel'));
    await tester.pumpAndSettle();
    expect(find.text('NOTES'), findsOneWidget);
    // The terminal needs a project's folder.
    expect(find.byTooltip('No folder for this project on the Mac'), findsOneWidget);
    await tester.tap(find.text('demo'));
    await tester.pumpAndSettle();
    expect(find.byTooltip('Terminal in this folder (⌃`)').hitTestable(), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
