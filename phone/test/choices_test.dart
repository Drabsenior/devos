// Buttons instead of typing (2026-12-23, ADR 0019): a held push or deploy shows its whole command and its own button, in
// a chat and on a build; the question a reply or a build ends with has its answers as buttons. Picking them only selects;
// Send sends (ADR 0020). A reply being written has a Stop button.
import 'dart:convert';

import 'package:devos_phone/busy.dart';
import 'package:devos_phone/choices.dart';
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/needs_card.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/session.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _command = "ssh prod 'cd /var/www/widget && git checkout -- dist && git pull --ff-only origin main && npm run build && chown -R www-data:www-data dist' && curl -sI https://chat.example.com/embed.js | head -1 && echo deployed-and-checked";

/// Answers instead of a Mac.
class _Store extends Store {
  final sent = <String>[];
  Object? fails;
  @override
  Future<void> answer(String approvalId, String decision, {Map<String, String>? answers}) async => sent.add('$approvalId $decision');
  @override
  Sent noteSay(String ideaId, String text, {bool code = false}) => _say('chat', text);
  @override
  Sent taskSay(String taskId, String message) => _say('build', message);
  Sent _say(String to, String text) {
    if (fails != null) throw fails!;   // it couldn't be saved on the phone
    sent.add('$to: $text');
    return Sent(Kept(cid: newCid(), at: DateTime.now(), to: to, where: to, path: '/', text: text), Future.value(const Went(reply: {})));
  }
  @override
  Sent sayNeed(String id, String action, String note) => _say('$id $action', note);
}

FilledButton _send(WidgetTester tester) => tester.widget<FilledButton>(find.ancestor(of: find.text('Send'), matching: find.bySubtype<FilledButton>()));
bool _picked(WidgetTester tester, String label) => tester.widget<FilterChip>(find.widgetWithText(FilterChip, label)).selected;

Future<void> _tap(WidgetTester tester, String label) async {
  await tester.tap(find.text(label), warnIfMissed: false);
  await tester.pump();
}

Json _ask({String? chat, String task = '', String action = 'Deploy', String command = _command}) => {
      'id': 'a1', 'task_id': task, 'chat_id': chat, 'idea_id': chat == null ? null : 'n1', 'project': 'widget', 'status': 'pending', 'tool': 'Bash',
      'title': 'Run: ssh prod', 'action': action, 'reason': 'DevOS guard: this deploys or releases something, so it always asks you.',
      'input': jsonEncode({'command': command, 'description': 'Build the new footer on the live widget server'}),
    };

_Store _chat({List<Json>? options, String status = 'done'}) {
  final s = _Store();
  s.ideas['n1'] = {'id': 'n1', 'title': 'New footer', 'text': 'Change the footer', 'project': 'widget', 'status': 'idea', 'has_code': true, 'chat_id': 'c1', 'urgency': 'week', 'reminders': 0};
  s.chats['c1'] = {'id': 'c1', 'project': 'widget', 'title': 'New footer'};
  s.chatMessages['c1'] = [
    {'id': 'm1', 'chat_id': 'c1', 'role': 'you', 'text': 'Deploy it', 'status': 'done', 'at': '2026-12-23T19:00:00Z'},
    {'id': 'm2', 'chat_id': 'c1', 'role': 'claude', 'text': 'Which site first?', 'status': status, 'at': '2026-12-23T19:00:01Z', 'options': ?(options == null ? null : jsonEncode(options))},
  ];
  return s;
}

Future<void> _open(WidgetTester tester, Widget page, {double width = 411}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = Size(width, 890);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: Scaffold(body: page)));
  for (var i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

Widget _timeline(Store s) => Builder(
    builder: (context) => ListView(children: sessionTimeline(context, s, chatId: 'c1', taskId: s.tasks.keys.firstOrNull, onSay: (t) async => s.noteSay('n1', t))));

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets('a deploy held in a chat: one button that says Deploy, and the whole command can be read', (tester) async {
    final s = _chat(status: 'writing')..approvals['a1'] = _ask(chat: 'c1');
    await _open(tester, _timeline(s));
    expect(tester.takeException(), isNull);
    expect(find.text('Ready to deploy'), findsOneWidget);
    expect(find.text('Build the new footer on the live widget server'), findsOneWidget);
    expect(find.text('Allow'), findsNothing);
    expect(tester.widget<Text>(find.text(_command)).maxLines, 4);
    await tester.tap(find.text('Show the whole command'));
    await tester.pump();
    expect(tester.widget<Text>(find.text(_command)).maxLines, isNull);
    await tester.tap(find.widgetWithText(BusyButton, 'Deploy'));
    await tester.pump();
    expect(s.sent, ['a1 allow']);
  });

  testWidgets('Not now says no; another chat does not show the card', (tester) async {
    final s = _chat()..approvals['a1'] = _ask(chat: 'c1');
    expect(s.pendingChat('c2'), isEmpty);
    expect(s.pendingChat(null), isEmpty);
    await _open(tester, _timeline(s));
    await tester.tap(find.text('Not now'));
    await tester.pump();
    expect(s.sent, ['a1 deny']);
  });

  testWidgets("a build's push has the same card, without the don't-ask link it wouldn't honour", (tester) async {
    final s = _Store()..tasks['t1'] = {'id': 't1', 'project': 'widget', 'status': 'waiting_approval', 'prompt': 'Fix the footer', 'created_at': '2026-12-23T19:00:00Z'};
    s.log['t1'] = [];
    s.approvals['a1'] = _ask(task: 't1', action: 'Push', command: 'git push origin main');
    await _open(tester, TaskScreen(store: s, taskId: 't1'));
    expect(find.text('Ready to push'), findsOneWidget);
    expect(find.textContaining("don't ask again"), findsNothing);
    expect(find.text('Show the whole command'), findsNothing);
    await tester.tap(find.widgetWithText(BusyButton, 'Push'));
    await tester.pump();
    expect(s.sent, ['a1 allow']);
  });

  testWidgets("a reply's answers: a tap only selects, Send is off until something is picked", (tester) async {
    final s = _chat(options: [{'label': 'Dental site', 'send': 'Start with the dental site'}, {'label': 'Not now', 'send': 'Not now'}]);
    await _open(tester, _timeline(s));
    expect(_send(tester).onPressed, isNull);
    await _tap(tester, 'Dental site');
    expect(_picked(tester, 'Dental site'), isTrue);
    expect(_picked(tester, 'Not now'), isFalse);
    expect(_send(tester).onPressed, isNotNull);
    expect(s.sent, isEmpty);
    await _tap(tester, 'Dental site');   // changed their mind
    expect(_picked(tester, 'Dental site'), isFalse);
    expect(_send(tester).onPressed, isNull);
    await _tap(tester, 'Send');
    expect(s.sent, isEmpty);
  });

  testWidgets('several can be picked and one unpicked; Send sends them in the order shown, once, then all is locked', (tester) async {
    final s = _chat(options: [{'label': 'One', 'send': 'Do one'}, {'label': 'Two', 'send': 'Do two'}, {'label': 'Three'}]);
    await _open(tester, _timeline(s));
    for (final label in ['Three', 'Two', 'One', 'Two']) {
      await _tap(tester, label);
    }
    await _tap(tester, 'Send');
    expect(s.sent, ['chat: Do one\nThree']);
    await _tap(tester, 'Two');
    await _tap(tester, 'Send');
    expect(s.sent, hasLength(1));
    expect(_send(tester).onPressed, isNull);
    expect(tester.widget<FilterChip>(find.widgetWithText(FilterChip, 'Two')).onSelected, isNull);
    expect(_picked(tester, 'One'), isTrue);
  });

  testWidgets('a single choice still needs Send', (tester) async {
    final s = _chat(options: [{'label': 'Go on', 'send': 'Go on'}]);
    await _open(tester, _timeline(s));
    await _tap(tester, 'Go on');
    expect(s.sent, isEmpty);
    await _tap(tester, 'Send');
    expect(s.sent, ['chat: Go on']);
  });

  testWidgets('if the Mac is not reached, what was picked stays and Send can be tapped again', (tester) async {
    final s = _chat(options: [{'label': 'Yes', 'send': 'Yes, do it'}, {'label': 'No', 'send': 'No'}])..fails = Exception('offline');
    await _open(tester, _timeline(s));
    await _tap(tester, 'Yes');
    await _tap(tester, 'Send');
    expect(_picked(tester, 'Yes'), isTrue);
    s.fails = null;
    await _tap(tester, 'Send');
    expect(s.sent, ['chat: Yes, do it']);
  });

  testWidgets('a reply being written has a Stop; it goes when the reply ends', (tester) async {
    final s = _chat(status: 'writing');
    for (final m in s.chatMessages['c1']!) {
      m['chat_id'] = 'c1';
    }
    final posts = <String>[];
    var reachable = false;
    s.pairing = Pairing('mac', 1, 'token');
    final mac = MockClient((r) async {
      if (!reachable) throw http.ClientException('offline');
      posts.add('${r.url.path} ${r.body}');
      return http.Response(jsonEncode({'state': 'stopped', 'chat': s.chats['c1'],
        'message': {...s.chatMessages['c1']!.last, 'status': 'done', 'text': 'Start with\n\n> Stopped.'}}), 200);
    });
    await http.runWithClient(() async {
      await _open(tester, ListenableBuilder(listenable: s, builder: (_, _) => _timeline(s)));
      expect(find.widgetWithText(BusyButton, 'Stop'), findsOneWidget);
      await _tap(tester, 'Stop');
      expect(find.textContaining('Stop is waiting for your Mac'), findsOneWidget);   // kept until the Mac has it
      expect(s.stopState, {'c1/m2': 'pending'});
      reachable = true;
      await s.stop('c1/m2');   // what a reconnect does
      for (var i = 0; i < 4; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(posts, ['/api/chats/c1/stop {"message_id":"m2"}']);
      expect(s.stopState, isEmpty);
      expect(s.chatMessages['c1']!.last['status'], 'done');
      expect(find.text('Stop'), findsNothing);
      expect(find.textContaining('Stopped.'), findsOneWidget);
    }, () => mac);
  });

  testWidgets('the buttons go once something newer is said', (tester) async {
    final s = _chat(options: [{'label': 'Yes', 'send': 'Yes'}, {'label': 'No', 'send': 'No'}]);
    s.chatMessages['c1']!.add({'id': 'm3', 'chat_id': 'c1', 'role': 'you', 'text': 'Actually, wait', 'status': 'done', 'at': '2026-12-23T19:05:00Z'});
    await _open(tester, _timeline(s));
    expect(find.byType(OptionButtons), findsNothing);
  });

  testWidgets("a finished build's question: a tap goes back to the build; none while it works or once merged", (tester) async {
    final s = _Store()..tasks['t1'] = {'id': 't1', 'project': 'widget', 'status': 'done', 'prompt': 'Fix the footer', 'created_at': '2026-12-23T19:00:00Z', 'branch': 'devos/t1'};
    s.log['t1'] = [
      {'id': 1, 'task_id': 't1', 'kind': 'options', 'at': '2026-12-23T19:01:00Z', 'data': {'options': [{'label': 'Add it', 'send': 'Add .env to the .gitignore'}, {'label': 'Leave it', 'send': 'Leave it'}]}},
      {'id': 2, 'task_id': 't1', 'kind': 'result', 'at': '2026-12-23T19:01:05Z', 'data': {'ok': true, 'status': 'done', 'text': 'Done. Add .env to the .gitignore?'}},
    ];
    await _open(tester, TaskScreen(store: s, taskId: 't1'));
    expect(tester.takeException(), isNull);
    expect(find.text('options'), findsNothing, reason: 'the event itself is not a line in the log');
    await _tap(tester, 'Add it');
    s.log['t1']!.add({'id': 9, 'task_id': 't1', 'kind': 'stuck_cleared', 'at': '2026-12-23T19:01:06Z', 'data': <String, dynamic>{}});
    s.notifyListeners();
    await tester.pump();
    expect(_picked(tester, 'Add it'), isTrue, reason: 'another line in the log keeps what was picked');
    expect(s.sent, isEmpty);
    await _tap(tester, 'Send');
    expect(s.sent, ['build: Add .env to the .gitignore']);
    s.log['t1']!.removeLast();
    s.tasks['t1']!['status'] = 'merged';
    expect(buildOptions(s, 't1'), isEmpty);
    s.tasks['t1']!['status'] = 'done';
    s.log['t1']!.add({'id': 3, 'task_id': 't1', 'kind': 'resumed', 'at': '2026-12-23T19:02:00Z', 'data': {'message': 'x'}});
    expect(buildOptions(s, 't1'), isEmpty);
  });

  const two = [
    {'label': 'Top', 'send': 'Put it at the top', 'question': 'Where does the date go?'},
    {'label': 'Bottom', 'send': 'Put it at the bottom', 'question': 'Where does the date go?'},
    {'label': 'Yes', 'send': 'Yes, on old receipts too', 'question': 'Old receipts too?'},
    {'label': 'No', 'send': 'Only on new ones', 'question': 'Old receipts too?'},
  ];

  testWidgets('a build that ends with two questions: buttons under each, one Send, each answer under its question', (tester) async {
    final s = _Store()..tasks['t1'] = {'id': 't1', 'project': 'widget', 'status': 'done', 'prompt': 'Date on the receipt', 'created_at': '2026-12-26T19:00:00Z', 'branch': 'devos/t1'};
    s.log['t1'] = [
      {'id': 1, 'task_id': 't1', 'kind': 'result', 'at': '2026-12-26T19:01:00Z', 'data': {'ok': true, 'status': 'done', 'text': 'Done, with two things to decide.'}},
    ];
    await _open(tester, TaskScreen(store: s, taskId: 't1'));
    expect(find.byType(OptionButtons), findsNothing);
    // DevOS adds forgotten buttons a moment after the build ended.
    s.log['t1']!.add({'id': 2, 'task_id': 't1', 'kind': 'options', 'at': '2026-12-26T19:01:04Z', 'data': {'options': two}});
    s.notifyListeners();
    await tester.pump();
    expect(tester.takeException(), isNull);
    expect(tester.getTopLeft(find.text('Where does the date go?')).dy, lessThan(tester.getTopLeft(find.text('Top')).dy));
    expect(tester.getTopLeft(find.text('Top')).dy, lessThan(tester.getTopLeft(find.text('Old receipts too?')).dy));
    expect(find.text('Send'), findsOneWidget);
    await _tap(tester, 'No');
    await _tap(tester, 'Top');
    await _tap(tester, 'Send');
    expect(s.sent, ['build: Where does the date go?\nPut it at the top\n\nOld receipts too?\nOnly on new ones']);
  });

  test('a question left open is said to be open; a single question is not repeated', () {
    expect(pickedAnswers(two, {1}), 'Where does the date go?\nPut it at the bottom\n\nOld receipts too?\n(not answered yet)');
    expect(pickedAnswers(two.sublist(0, 2), {0}), 'Put it at the top');
  });

  testWidgets('a request for information with answers: pick and send; own words still work, together or alone', (tester) async {
    Json need(List<Json> options) => {'id': 'n1', 'task_id': 't1', 'kind': 'info', 'status': 'open', 'title': 'Which test account?', 'steps': '', 'created_at': '2026-12-26T19:00:00Z', 'options': options};
    final s = _Store();
    await _open(tester, NeedCard(store: s, need: need(const [])));
    expect(find.byType(FilterChip), findsNothing);
    await tester.enterText(find.byType(TextField), 'the one with orders');
    await _open(tester, NeedCard(store: s, need: need([{'label': 'Shop owner', 'send': 'Use the shop owner account'}, {'label': 'Customer', 'send': 'Use the customer account'}])));
    expect(find.text('the one with orders'), findsOneWidget, reason: 'buttons that come a moment later keep what was typed');
    await _tap(tester, 'Customer');
    await _tap(tester, 'Send');
    expect(s.sent, ['n1 answer: Use the customer account\nthe one with orders']);
    await tester.pump(const Duration(seconds: 1));
    // Saved on the phone to go to the Mac: the box and the picks are empty again, so nothing goes twice.
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, isEmpty);
    expect(_picked(tester, 'Customer'), isFalse);
    await _tap(tester, 'Shop owner');
    await _tap(tester, 'Send');
    expect(s.sent.last, 'n1 answer: Use the shop owner account');
  });

  testWidgets("what a build asked for shows in its conversation too", (tester) async {
    final s = _chat()..tasks['t1'] = {'id': 't1', 'project': 'widget', 'status': 'waiting_you', 'prompt': 'x', 'created_at': '2026-12-26T19:00:00Z'};
    s.log['t1'] = [];
    s.needs['n1'] = {'id': 'n1', 'task_id': 't1', 'kind': 'info', 'status': 'open', 'title': 'Which test account?', 'steps': '', 'created_at': '2026-12-26T19:00:00Z', 'options': [{'label': 'Shop owner', 'send': 'Shop owner'}, {'label': 'Customer', 'send': 'Customer'}]};
    s.needs['n2'] = {...s.needs['n1']!, 'id': 'n2', 'status': 'done', 'title': 'Answered before'};
    await _open(tester, _timeline(s));
    expect(find.widgetWithText(FilterChip, 'Customer'), findsOneWidget);
    expect(find.text('Answered before'), findsNothing);
  });

  testWidgets("the note's page with a held deploy: the card shows and nothing overflows", (tester) async {
    final s = _chat(status: 'writing')..approvals['a1'] = _ask(chat: 'c1');
    await _open(tester, NoteScreen(store: s, ideaId: 'n1'), width: 600);   // the test font is wide: the answer-style row needs it
    expect(tester.takeException(), isNull);
    expect(find.byType(GoAheadCard, skipOffstage: false), findsOneWidget);
    expect(askerTitle(s, s.approvals['a1']!), 'widget · ready to deploy');
  });
}
