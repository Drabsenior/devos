// The manager (ADR 0034): one per project, the app's first page. Its chat with ready-made questions, where everything
// stands by status, and the Build and Merge cards.
import 'dart:convert';

import 'package:devos_phone/busy.dart';
import 'package:devos_phone/choices.dart';
import 'package:devos_phone/desktop_shell.dart';
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/manager_screen.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/phone_notes.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

Json _rec(String id, String title, String stands, {String? task}) =>
    {'id': id, 'kind': id.split(':').first, 'title': title, 'stands': stands, 'says': '$stands (29 Dec 2026)', 'at': DateTime.now().toUtc().toIso8601String(), 'task_id': task};
Json _section(String key, List<Json> items, [int? count]) => {'key': key, 'label': key, 'count': count ?? items.length, 'items': items};

/// Answers instead of a Mac.
class _Store extends Store {
  final sent = <String>[], asked = <String>[];
  Object? fails;
  List<Json> done = [];
  final picked = <String>[];   // the replies whose buttons were used
  @override
  Future<void> refreshManager(String project) async {
    asked.add(project);
    if (fails != null) throw fails!;
    showManager({
      'project': project, 'has_code': true, 'chat': project == 'demo' ? _chat : null, 'messages': project == 'demo' ? _messages : [],
      'sections': [
        _section('not_started', [if (project == 'demo') _rec('note:n1', 'Dark mode', 'Only a note')]),
        _section('in_progress', []),
        _section('to_merge', [if (project == 'demo') _rec('note:n2', 'New footer', 'Built on its own branch', task: 't2')], project == 'demo' ? 3 : 0),
        _section('done', done),
      ],
    });
  }

  @override
  Sent managerSay(String project, String text, {String? audio, String? of}) {
    sent.add('$project: $text');
    if (of != null) picked.add(of);
    return Sent(Kept(cid: newCid(), at: DateTime.now(), to: 'manager:$project', where: 'x', path: '/', text: text), Future.value(const Went(reply: {})));
  }

  @override
  Future<void> answer(String approvalId, String decision, {Map<String, String>? answers}) async => sent.add('$approvalId $decision');
  @override
  Future<List<Json>> projectsToPick() async => [];
  @override
  Future<void> refreshSessions() async {}
  @override
  Future<void> refreshDue() async {}
}

final _chat = {'id': 'c1', 'project': 'demo', 'title': 'Manager of demo', 'manager': 1};
List<Json> _messages = [];
Json _said(String id, String role, String text, {String status = 'done', String? options}) =>
    {'id': id, 'chat_id': 'c1', 'role': role, 'text': text, 'status': status, 'at': '2026-12-29T10:00:0${id.substring(1)}Z', 'options': options};

_Store _store() => _Store()
  ..synced = true
  ..projects = ['demo', 'shop']
  ..projectDetails = [{'name': 'demo', 'folder': '/x/demo'}, {'name': 'shop', 'folder': '/x/shop'}]
  ..tasks['t9'] = {'id': 't9', 'project': 'demo', 'prompt': 'x', 'status': 'merged', 'created_at': '2026-12-29T09:00:00Z', 'updated_at': '2026-12-29T09:00:00Z'}
  ..tasks['t2'] = {'id': 't2', 'project': 'demo', 'prompt': 'New footer', 'status': 'done', 'created_at': '2026-12-28T09:00:00Z', 'updated_at': '2026-12-28T09:00:00Z'}
  ..ideas['n1'] = {'id': 'n1', 'title': 'Dark mode', 'text': 'Dark', 'project': 'demo', 'status': 'idea', 'urgency': 'week', 'reminders': 0, 'has_code': true, 'created_at': '2026-12-20T10:00:00Z'};

Future<void> _open(WidgetTester tester, Widget page, {Size size = const Size(411, 900)}) async {
  SharedPreferences.setMockInitialValues({});
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = size;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: page));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 300));
}

Json _card(String tool, String action, Json input) => {
      'id': 'a1', 'task_id': '', 'chat_id': 'c1', 'project': 'demo', 'manager': true, 'status': 'pending', 'tool': 'mcp__devos__$tool', 'title': action, 'action': action, 'input': jsonEncode(input)};

void main() {
  testWidgets('merging all is one question; its card lists what goes in and what stays out, and one tap answers it', (tester) async {
    _messages = [_said('m1', 'you', 'Hello')];
    final s = _store();
    s.approvals['a1'] = _card('merge_build', 'Merge', {'project': 'demo', 'title': '2 builds', 'base': 'main', 'files': 3, 'additions': 4, 'deletions': 1, 'builds': 2,
      'description': '2 builds into main', 'command': '1. Add a cart\n2. Add search\n\nNot in this:\n- "New title": clashes with main in title.txt'});
    await _open(tester, ManagerScreen(store: s));
    expect(find.text('2 builds'), findsOneWidget);
    expect(find.textContaining('into main'), findsOneWidget);
    expect(find.textContaining('"New title": clashes'), findsOneWidget);
    expect(find.text('See the changes'), findsNothing);
    await tester.tap(find.widgetWithText(FilledButton, 'Merge'));
    await tester.pump();
    expect(s.sent, ['a1 allow']);
    s.sent.clear();
    await tester.ensureVisible(find.text('Merge all that can'));
    await tester.pump();
    await tester.tap(find.text('Merge all that can'));
    await tester.pump();
    expect(s.sent, ['demo: Merge all that can']);
    expect(tester.takeException(), isNull);
    await tester.pump(const Duration(seconds: 1));
  });

  setUp(() => _messages = [_said('m1', 'you', 'Hello'), _said('m2', 'claude', 'Two things wait to be merged.')]);

  testWidgets('opens on the chat of the project you worked in last, with its questions as buttons', (tester) async {
    final s = _store();
    await _open(tester, ManagerScreen(store: s));
    expect(find.text('demo'), findsOneWidget);
    expect(find.text('Two things wait to be merged.', findRichText: true), findsOneWidget);
    expect(find.text('Ask, or say what to build…'), findsOneWidget);
    await tester.tap(find.text("What isn't merged?"));
    await tester.pump();
    expect(s.sent, ["demo: What isn't merged?"]);
    await tester.enterText(find.byType(TextField), 'Build a map');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));   // the mic makes room for Send
    await tester.tap(find.byTooltip('Send'));
    await tester.pump(const Duration(milliseconds: 300));
    expect(s.sent.last, 'demo: Build a map');
    expect(tester.takeException(), isNull);
  });

  testWidgets('the list, by status with counts; each thing opens, and what waits to be merged has Review', (tester) async {
    await _open(tester, ManagerScreen(store: _store()));
    expect(find.text('Not started 1'), findsOneWidget);
    expect(find.text('In progress'), findsOneWidget);
    await tester.tap(find.text('Not started 1'));
    await tester.pumpAndSettle();
    expect(find.text('Dark mode'), findsOneWidget);
    expect(find.textContaining('Only a note'), findsOneWidget);
    await tester.tap(find.text('Dark mode'));
    await tester.pumpAndSettle();
    expect(find.byType(NoteScreen), findsOneWidget);
    Navigator.of(tester.element(find.byType(NoteScreen))).pop();
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('To merge 3'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('To merge 3'));
    await tester.pumpAndSettle();
    expect(find.text('New footer'), findsOneWidget);
    expect(find.text('and 2 more: ask in the chat'), findsOneWidget);
    await tester.tap(find.text('Review'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byType(ChangesScreen), findsOneWidget);
  });

  testWidgets('another project has its own chat and list, and is remembered', (tester) async {
    final s = _store();
    await _open(tester, ManagerScreen(store: s));
    await tester.tap(find.text('demo'));
    await tester.pumpAndSettle();
    expect(find.text('Which project?'), findsOneWidget);
    await tester.tap(find.text('shop').last);
    await tester.pumpAndSettle();
    expect(find.text('The manager of shop'), findsOneWidget);
    expect(find.text('Two things wait to be merged.', findRichText: true), findsNothing);
    expect(find.text('Not started'), findsOneWidget);
    await tester.tap(find.text("What isn't merged?"));
    expect(s.sent, ["shop: What isn't merged?"]);
    expect((await SharedPreferences.getInstance()).getString('manager_project'), 'shop');
  });

  testWidgets('a change on the Mac brings the lists again, once for a burst', (tester) async {
    final s = _store();
    await _open(tester, ManagerScreen(store: s));
    expect(s.asked, ['demo']);
    s.done = [_rec('note:n5', 'Old banner', 'Built and merged')];
    for (var i = 0; i < 5; i++) {
      s.recordsChanged++;
      s.showManager({'project': 'other', 'sections': const []});   // tells the page
      await tester.pump(const Duration(milliseconds: 50));
    }
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump();
    expect(s.asked, ['demo', 'demo']);
    expect(find.text('Done 1'), findsOneWidget);
  });

  testWidgets('Build: the card has the project and the whole instructions, and one button starts it', (tester) async {
    final s = _store();
    _messages = [_said('m1', 'you', 'Build a map'), _said('m2', 'claude', '', status: 'writing')];
    s.approvals['a1'] = _card('start_build', 'Build', {'title': 'Shop map', 'project': 'demo', 'how': 'A new build, on its own branch', 'command': 'Put a map of the shops on the start page.'});
    await _open(tester, ManagerScreen(store: s));
    expect(find.text('Ready to build'), findsOneWidget);
    expect(find.text('Shop map'), findsOneWidget);
    expect(find.text('In demo'), findsOneWidget);
    expect(find.text('Put a map of the shops on the start page.'), findsOneWidget);
    expect(find.text('A new build, on its own branch'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Build'));
    await tester.pump();
    expect(s.sent, ['a1 allow']);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Merge: the card says what it brings, opens the changes, and one button merges it', (tester) async {
    final s = _store();
    s.approvals['a1'] = _card('merge_build', 'Merge', {'title': 'New footer', 'project': 'demo', 'task_id': 't2', 'base': 'main', 'files': 2, 'additions': 10, 'deletions': 1, 'command': 'M lib/footer.dart  +10 −1', 'warning': 'This build stopped before it finished.'});
    await _open(tester, ManagerScreen(store: s));
    expect(find.text('Ready to merge'), findsOneWidget);
    expect(find.text('demo · into main'), findsOneWidget);
    expect(find.text('2 files changed · +10 −1'), findsOneWidget);
    expect(find.text('This build stopped before it finished.'), findsOneWidget);
    await tester.tap(find.widgetWithText(OutlinedButton, 'Not now'));
    await tester.pump();
    expect(s.sent, ['a1 deny']);
    await tester.tap(find.text('See the changes'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byType(ChangesScreen), findsOneWidget);
  });

  testWidgets('a card in the chat is flagged while you look at a list; what waits elsewhere is one line above the chat', (tester) async {
    final s = _store();
    s.approvals['a1'] = _card('start_build', 'Build', {'title': 'Shop map', 'project': 'demo', 'command': 'x'});
    s.approvals['a2'] = {'id': 'a2', 'task_id': 't2', 'project': 'demo', 'status': 'pending', 'tool': 'Bash', 'title': 'Run: npm i', 'input': '{"command":"npm i"}'};
    await _open(tester, ManagerScreen(store: s));
    expect(find.text('demo needs your permission'), findsOneWidget);
    await tester.tap(find.text('In progress'));
    await tester.pumpAndSettle();
    expect(find.text('Nothing is in progress.'), findsOneWidget);
    expect(tester.widget<Badge>(find.ancestor(of: find.text('Chat'), matching: find.byType(Badge))).isLabelVisible, isTrue);
  });

  testWidgets('the answers it offers are buttons, sent to the manager', (tester) async {
    final s = _store();
    _messages.add(_said('m3', 'claude', '"New footer" is built.', options: jsonEncode([{'label': 'Merge it', 'send': 'Merge "New footer"'}, {'label': 'What changed?', 'send': 'What changed?'}])));
    await _open(tester, ManagerScreen(store: s));
    await tester.tap(find.widgetWithText(FilterChip, 'Merge it'));   // one tap sends
    await tester.pump();
    expect(s.sent, ['demo: Merge "New footer"']);
    expect(s.picked, ['m3']);
    // It was said and answered: the buttons are still there, to pick the other one instead (ADR 0031).
    _messages.addAll([
      {..._said('m4', 'you', 'Merge "New footer"'), 'choice_of': 'm3'},
      _said('m5', 'claude', 'The card is below.'),
    ]);
    s.showManager({'project': 'demo', 'chat': _chat, 'messages': _messages, 'sections': const []});
    await tester.pump();
    expect(find.byType(OptionButtons), findsOneWidget);
    expect(tester.widget<FilterChip>(find.widgetWithText(FilterChip, 'Merge it')).selected, isTrue);
    await tester.tap(find.widgetWithText(FilterChip, 'What changed?'));
    await tester.pump();
    expect(s.sent, ['demo: Merge "New footer"', 'demo: What changed?']);
    expect(s.picked, ['m3', 'm3']);
  });

  testWidgets('a reply being written keeps its words when the lists come again', (tester) async {
    final s = _store();
    _messages = [_said('m1', 'you', 'Hi'), _said('m2', 'claude', '', status: 'writing')];
    s.showManager({'project': 'demo', 'chat': _chat, 'messages': _messages, 'sections': const []});
    s.chatMessages['c1']!.last.addAll({'text': 'So far', 'doing': 'Reading'});
    s.showManager({'project': 'demo', 'chat': _chat, 'messages': _messages, 'sections': const []});
    expect(s.chatMessages['c1']!.last['text'], 'So far');
    s.showManager({'project': 'demo', 'sections': const []});   // only the lists
    expect(s.chatMessages['c1'], hasLength(2));
  });

  testWidgets('the Mac not answering: it says so, and what you type can still be sent', (tester) async {
    final s = _store()..fails = Exception('no answer');
    await _open(tester, ManagerScreen(store: s));
    expect(find.text('Waiting for $theOther…'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'Build it later');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await tester.tap(find.byTooltip('Send'));
    await tester.pump(const Duration(milliseconds: 300));
    expect(s.sent, ['demo: Build it later']);
    s.fails = null;
    await tester.tap(find.text('Try again'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Two things wait to be merged.', findRichText: true), findsOneWidget);
  });

  // 2026-12-29: "it's saying it's trying to connect to the Mac, but the desktop app is on the Mac".
  testWidgets("not connected: the Mac app waits for DevOS's companion, the phone for your Mac", (tester) async {
    final was = onMac;
    addTearDown(() => onMac = was);
    for (final (mac, words, error) in [
      (true, "Waiting for DevOS's companion…", "Couldn't reach DevOS's companion."),
      (false, 'Waiting for your Mac…', "Couldn't reach your Mac."),
    ]) {
      onMac = mac;
      await _open(tester, ManagerScreen(key: ValueKey(mac), store: _store()..fails = Exception('no answer')));
      expect(find.text(words), findsOneWidget);
      expect(find.textContaining('your Mac'), mac ? findsNothing : findsOneWidget);
      expect(busyError(Exception('SocketException: Connection refused')), error);
    }
  });

  testWidgets("what you sent elsewhere and didn't get to the Mac is said on the first page", (tester) async {
    final s = _store();
    Kept kept(String to, {String? error}) => Kept(cid: newCid(), at: DateTime.now(), to: to, where: 'x', path: '/', text: 'x')..error = error;
    s.keeper.items.addAll([kept('notes', error: 'no answer'), kept('chat:c7'), kept('manager:demo')]);   // not live: all but this chat's own
    await _open(tester, ManagerScreen(store: s));
    expect(find.textContaining('2 things you sent are still on'), findsOneWidget);
    expect(find.byTooltip('Home'), findsNothing);
    await tester.tap(find.textContaining('2 things you sent are still on'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byType(PhoneNotesScreen), findsOneWidget);
  });

  testWidgets('the desktop opens on the manager, its list beside the chat; the workspace is behind it', (tester) async {
    await _open(tester, DesktopShell(store: _store()), size: const Size(1500, 950));
    expect(find.byType(ManagerScreen), findsOneWidget);
    expect(find.text('Two things wait to be merged.', findRichText: true), findsOneWidget);
    expect(find.text('Dark mode'), findsOneWidget);   // the list and the chat at once
    await tester.tap(find.byIcon(Icons.code));
    await tester.pumpAndSettle();
    expect(find.text('Type or talk…'), findsOneWidget);
    expect(tester.takeException(), isNull);
    tester.view.physicalSize = const Size(1000, 640);   // the smallest the window gets: every icon still fits
    await tester.tap(find.byIcon(Icons.support_agent));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.tune), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
