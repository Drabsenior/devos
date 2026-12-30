// Pages that grow at the end (a build's log, a note's or activity's chat) open at the end and stay there as they grow,
// until you scroll up to read (asked 2026-12-30: "it doesn't auto scroll to the bottom. I want it to do that").
import 'package:devos_phone/activities_screen.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/scroll_down.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Store extends Store {
  void changed() => notifyListeners();
  @override
  Future<void> loadTaskLog(String id) async {}
  @override
  Future<void> openChat(String id) async {}
  @override
  Future<List<Json>> projectsToPick() async => [];
  @override
  Future<void> refreshSessions() async {}
  @override
  Future<void> refreshDue() async {}
}

const _t = '2026-12-30T09:00:00Z';
int _n = 0;
Json _tool() => {'id': ++_n, 'kind': 'tool', 'data': {'title': 'Read file$_n.dart'}};
Json _text(int lines) => {'id': ++_n, 'kind': 'text', 'data': {'text': [for (var i = 0; i < lines; i++) 'Line $i of what Claude wrote.'].join('\n\n')}};
/// Short steps and long replies mixed, so the list's guess at its own length is off.
List<Json> _log(int n) => [for (var i = 0; i < n; i++) i % 9 == 8 ? _text(30) : _tool()];

_Store _store() => _Store()
  ..synced = true
  ..projects = ['demo']
  ..projectDetails = [{'name': 'demo', 'folder': '/x/demo'}]
  ..tasks['t1'] = {'id': 't1', 'project': 'demo', 'prompt': 'New footer', 'status': 'running', 'created_at': _t, 'updated_at': _t};

Future<void> _open(WidgetTester tester, Widget page, {double width = 411}) async {
  SharedPreferences.setMockInitialValues({});
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = Size(width, 900);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: page));
  await _settle(tester);
}

// A running build has a spinner, so nothing ever "settles".
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 25; i++) {
    await tester.pump(const Duration(milliseconds: 40));
  }
}

ScrollPosition _page(WidgetTester tester) =>
    tester.state<ScrollableState>(find.descendant(of: find.byType(ScrollDown), matching: find.byType(Scrollable)).first).position;
double _left(WidgetTester tester) => _page(tester).maxScrollExtent - _page(tester).pixels;

void main() {
  testWidgets("a build's page opens at the end, also when its log arrives after it", (tester) async {
    final s = _store();
    await _open(tester, TaskScreen(store: s, taskId: 't1'));
    s.log['t1'] = _log(200);
    s.changed();
    await _settle(tester);
    expect(_page(tester).maxScrollExtent, greaterThan(2000));
    expect(_left(tester), lessThan(1));
  });

  testWidgets('it follows what arrives, however long, and a reply that grows', (tester) async {
    final s = _store()..log['t1'] = _log(80);
    await _open(tester, TaskScreen(store: s, taskId: 't1'));
    expect(_left(tester), lessThan(1));
    s.log['t1'] = [...s.log['t1']!, _text(60)];   // several screens at once
    s.changed();
    await _settle(tester);
    expect(_left(tester), lessThan(1));
    s.log['t1'] = [...s.log['t1']!.take(80), _text(120)];   // as many entries, a longer last one
    s.changed();
    await _settle(tester);
    expect(_left(tester), lessThan(1));
  });

  testWidgets('scrolled up to read: it stays put, until you go back to the end', (tester) async {
    final s = _store()..log['t1'] = _log(80);
    await _open(tester, TaskScreen(store: s, taskId: 't1'));
    await tester.drag(find.descendant(of: find.byType(ScrollDown), matching: find.byType(Scrollable)).first, const Offset(0, 150));
    await _settle(tester);
    final at = _page(tester).pixels;
    s.log['t1'] = [...s.log['t1']!, ..._log(20)];
    s.changed();
    await _settle(tester);
    expect(_page(tester).pixels, closeTo(at, 1));
    await tester.tap(find.descendant(of: find.byType(ScrollDown), matching: find.byType(FloatingActionButton)));
    await _settle(tester);
    expect(_left(tester), lessThan(1));
    s.log['t1'] = [...s.log['t1']!, ..._log(20)];
    s.changed();
    await _settle(tester);
    expect(_left(tester), lessThan(1));
  });

  Json msg(int i, int lines) => {'id': 'm$i', 'chat_id': 'c1', 'role': i.isEven ? 'you' : 'claude', 'status': 'done', 'at': _t,
      'text': [for (var l = 0; l < lines; l++) 'Line $l of message $i.'].join('\n\n')};

  testWidgets("a note's chat opens at the end, and follows a long reply", (tester) async {
    final s = _store()
      ..ideas['n1'] = {'id': 'n1', 'title': 'Dark mode', 'text': 'Dark', 'project': 'demo', 'status': 'idea', 'urgency': 'week', 'reminders': 0, 'has_code': true, 'chat_id': 'c1', 'created_at': _t};
    await _open(tester, NoteScreen(store: s, ideaId: 'n1'), width: 700);   // the test font is wider than a phone's
    s.chatMessages['c1'] = [for (var i = 0; i < 12; i++) msg(i, 12)];
    s.changed();
    await _settle(tester);
    expect(_left(tester), lessThan(1));
    s.chatMessages['c1'] = [...s.chatMessages['c1']!, msg(12, 1), msg(13, 90)];
    s.changed();
    await _settle(tester);
    expect(_left(tester), lessThan(1));
  });

  testWidgets('a note nobody has talked about opens at its top', (tester) async {
    final s = _store()
      ..ideas['n1'] = {'id': 'n1', 'title': 'Dark mode', 'text': [for (var i = 0; i < 90; i++) 'Thought $i'].join('\n\n'), 'project': 'demo', 'status': 'idea', 'urgency': 'week', 'reminders': 0, 'has_code': true, 'created_at': _t};
    await _open(tester, NoteScreen(store: s, ideaId: 'n1'));
    expect(_page(tester).pixels, 0);
  });

  testWidgets("an activity's chat opens at the end when its messages arrive after it", (tester) async {
    final s = _store()
      ..activities['a1'] = {'id': 'a1', 'title': 'Refunds', 'project': 'demo', 'status': 'assessed', 'priority': 2, 'chat_id': 'c1', 'description': 'Refund a payment', 'created_at': _t, 'updated_at': _t};
    await _open(tester, ActivityScreen(store: s, id: 'a1'));
    s.chatMessages['c1'] = [for (var i = 0; i < 12; i++) msg(i, 12)];
    s.changed();
    await _settle(tester);
    expect(_left(tester), lessThan(1));
  });
}
