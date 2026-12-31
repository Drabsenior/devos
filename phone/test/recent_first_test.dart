// Every list of notes has the most recent on top, by the last thing you did with a note, and shows that time (asked
// 2026-12-30: "the top one says five days, then the second one like 36 minutes"). Your own order of Today stays.
import 'package:devos_phone/ideas_screen.dart';
import 'package:devos_phone/project_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/workspace.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

String _ago(Duration d) => DateTime.now().subtract(d).toUtc().toIso8601String();

class _Mac extends Store {
  @override
  Future<List<Json>> projectsToPick() async => [{'name': 'demo', 'folder': '/Users/x/demo', 'kind': 'linked'}];
  @override
  Future<void> refreshSessions() async {}
  @override
  Future<void> refreshDue() async {}
}

/// Due 5 days ago; urgent 3 hours ago; plain 36 minutes ago; written 20 days ago and talked about a minute ago.
_Mac _store() {
  final s = _Mac()..synced = true;
  void note(String title, Duration made, {Duration? touched, Json more = const {}}) => s.ideas[title] = {
        'id': title, 'title': title, 'text': title, 'project': 'demo', 'status': 'idea', 'urgency': 'someday',
        'created_at': _ago(made), 'touched_at': _ago(touched ?? made), 'updated_at': _ago(touched ?? made), ...more,
      };
  note('Came due', const Duration(days: 5), more: {'due': true, 'urgency': 'today'});
  note('Urgent', const Duration(hours: 3), more: {'urgency': 'today'});
  note('Plain', const Duration(minutes: 36));
  note('Talked', const Duration(days: 20), touched: const Duration(minutes: 1));
  return s;
}

const _order = ['Talked', 'Plain', 'Urgent', 'Came due'];

void _inOrder(WidgetTester t, List<String> titles) {
  final at = [for (final x in titles) t.getTopLeft(find.text(x).first).dy];
  expect(at, [...at]..sort(), reason: '$titles from the top: $at');
}

Future<void> _open(WidgetTester t, Widget page, {Size size = const Size(420, 2400)}) async {
  SharedPreferences.setMockInitialValues({});
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = size;
  addTearDown(t.view.reset);
  await t.pumpWidget(MaterialApp(home: page));
  await t.pump(const Duration(milliseconds: 300));
}

void main() {
  testWidgets("the desktop's list: a due reminder and a memo waiting for a pick stay in their place by time", (t) async {
    final s = _store();
    s.inbox['m'] = {'id': 'm', 'text': 'Memo', 'source': 'voice', 'status': 'new', 'created_at': _ago(const Duration(days: 2))};
    await _open(t, Scaffold(body: Workspace(store: s)), size: const Size(1400, 1200));
    _inOrder(t, ['Talked', 'Plain', 'Urgent', 'Memo', 'Came due']);
    expect(find.textContaining('1 min ago'), findsOneWidget);   // the time it's sorted by, not when it was added
    expect(find.byIcon(Icons.notifications_active_outlined), findsOneWidget);   // the due one keeps its bell
  });

  testWidgets('Notes: recent, not sorted; Today keeps your order', (t) async {
    await _open(t, NotesScreen(store: _store(), when: 'any'));
    _inOrder(t, _order);
    expect(find.textContaining('added'), findsOneWidget);   // written on another day: it says when
    await t.pumpWidget(const SizedBox());

    final s = _store();
    s.ideas['Came due'] = {...s.ideas['Came due']!, 'priority': 'today', 'priority_rank': 1};
    s.ideas['Talked'] = {...s.ideas['Talked']!, 'priority': 'today', 'priority_rank': 2};
    await _open(t, NotesScreen(store: s, when: 'any', tab: 'lists'));
    _inOrder(t, ['Came due', 'Talked', 'Plain', 'Urgent']);
  });

  testWidgets("today's notes have one you worked on today, written earlier", (t) async {
    await _open(t, NotesScreen(store: _store()));
    expect(find.text('Talked'), findsOneWidget);
    expect(find.text('Came due'), findsNothing);
  });

  testWidgets("a project's notes, and its page", (t) async {
    await _open(t, ProjectNotesScreen(store: _store(), project: 'demo'));
    _inOrder(t, _order);
    await t.pumpWidget(const SizedBox());
    await _open(t, ProjectScreen(store: _store(), project: 'demo'));
    _inOrder(t, _order);
  });

  testWidgets('Done: by when each got there, and says that time', (t) async {
    final s = _store();
    for (final (id, d) in const [('Urgent', Duration(days: 4)), ('Came due', Duration(minutes: 5))]) {
      s.ideas[id] = {...s.ideas[id]!, 'status': 'built', 'in_done': true, 'due': false, 'updated_at': _ago(d)};
    }
    await _open(t, DoneScreen(store: s));
    _inOrder(t, ['Came due', 'Urgent']);
    expect(find.textContaining('5 min ago'), findsOneWidget);
  });
}
