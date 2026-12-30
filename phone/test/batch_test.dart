// Several notes built as one batch, at any time (2026-12-26, ADR 0023): picking notes, answering what they ask on the cards
// every question and permission has (what isn't sent is kept), starting now or at a time, and the report, also of earlier ones.
import 'dart:convert';

import 'package:devos_phone/batch_screen.dart';
import 'package:devos_phone/busy.dart';
import 'package:devos_phone/clock.dart';
import 'package:devos_phone/home.dart';
import 'package:devos_phone/ideas_screen.dart';
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Answers instead of a Mac.
class _Store extends Store {
  final calls = <String>[];
  Object? fails;
  Json? earlier;   // the report of an earlier batch
  int _asked = 0;

  void _change(void Function(List<Json>) f) {
    final b = jsonDecode(jsonEncode(batch)) as Json;
    f(batchNotes(b));
    setBatch({'batch': b, 'earlier': batchEarlier});
  }

  @override
  Future<void> batchCall(String path, Json body) async {
    if (fails != null) throw fails!;
    calls.add('$path ${jsonEncode({...body}..remove('batch'))}');
    if (body['action'] == 'ask') {   // the Mac asks the same again, as new requests
      _change((ns) {
        for (final a in batchAsks(ns.firstWhere((n) => n['id'] == body['note']))) {
          a.addAll({'id': 'again${_asked++}', 'status': 'pending', 'message': null});
        }
      });
    }
  }

  @override
  Future<void> answer(String approvalId, String decision, {Map<String, String>? answers}) async {
    if (fails != null) throw fails!;
    calls.add('$approvalId $decision ${jsonEncode(answers)}');
    _change((ns) {
      for (final a in ns.expand(batchAsks).where((a) => a['id'] == approvalId)) {
        a['status'] = answers != null ? 'answered' : decision == 'allow' ? 'allowed' : 'denied';
        a['message'] = answers == null ? null : jsonEncode(answers);
      }
    });
  }

  @override
  Sent sayAnswers(String approvalId, Map<String, String> answers) {
    final no = fails == null ? null : '$fails'.replaceFirst('Exception: ', '');
    if (no == null) answer(approvalId, 'allow', answers: answers);
    return Sent(Kept(cid: newCid(), at: DateTime.now(), to: 'ask:$approvalId', where: '', path: '/'), Future.value(no == null ? const Went(reply: {}) : Went(refused: no)));
  }

  @override
  Future<Json?> batchReport(String id) async => earlier;

  @override
  Future<Json> batchMerge(String batchId, String project) async {
    calls.add('merge $batchId $project');
    return {'merged': ['Note a'], 'left': left};
  }
  List<Json> left = [];

  late Json shown;
  @override
  Future<Json> changes(String taskId, {String view = 'all'}) async => shown;
  @override
  Future<void> finish(String taskId, String action) async => calls.add('$taskId $action');

  int refreshed = 0;
  @override
  Future<void> refreshBatch() async => refreshed++;
}

Json _q(String question, List<String> options, {bool multi = false}) => {
      'header': '', 'question': question, 'multiSelect': multi, 'options': [for (final o in options) {'label': o, 'description': 'What $o means'}],
    };
/// As the companion sends an approval (its input is text).
Json _ask(String id, String tool, Json input, {String title = ''}) =>
    {'id': id, 'tool': tool, 'input': jsonEncode(input), 'title': title, 'status': 'pending', 'message': null, 'reason': null, 'action': null, 'note_id': 'a', 'project': 'demo'};
Json _note(String id, String state, {List<Json> asks = const [], Json more = const {}}) => {
      'id': id, 'title': 'Note $id', 'project': 'demo', 'state': state, 'understood': null, 'warning': null, 'why': null,
      'asks': asks, 'task_id': null, 'task_status': null, 'needs': [], 'report': null, 'unasked': [], ...more,
    };
Json _batch(String status, List<Json> notes, [Json more = const {}]) => {
      'id': 'b1', 'status': status, 'created_at': '2026-12-26T20:00:00Z', 'started_at': status == 'draft' ? null : '2026-12-26T20:10:00Z',
      'ended_at': status == 'done' ? DateTime.now().toUtc().toIso8601String() : null, 'stopped': false, 'at_once': 2, 'hold': null, 'room': null, 'start_at': null, 'waits': [], 'notes': notes, ...more,
    };
_Store _with(Json? batch, {String power = 'ac'}) => _Store()
  ..mac = {'power': power}
  ..synced = true
  ..setBatch({'batch': batch, 'earlier': []});

/// As the page writes a time that isn't today's.
String _day(String iso) {
  final t = DateTime.parse(iso).toLocal(), n = DateTime.now();
  return t.year == n.year && t.month == n.month && t.day == n.day ? '' : ' on ${t.day}/${t.month}';
}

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
  List<Json> asks() => [
        _ask('q', 'AskUserQuestion', {'questions': [_q('Which format?', ['Day first', 'Month first']), _q('Which pages?', ['Home', 'Settings', 'Help'], multi: true), _q('Which name?', [])]}),
        _ask('p', 'Bash', {'command': 'npm install date-fns'}, title: 'Run: npm install date-fns'),
      ];
  bool on(WidgetTester tester, String option) =>
      tester.widget<Icon>(find.descendant(of: find.ancestor(of: find.text(option), matching: find.byType(InkWell)).first, matching: find.byType(Icon))).icon ==
      (option == 'Day first' || option == 'Month first' ? Icons.radio_button_checked : Icons.check_box);

  testWidgets("questions and commands are answered on their usual cards; some may stay open, and all can be changed", (tester) async {
    final s = _with(_batch('draft', [_note('a', 'ready', asks: asks(), more: {'files': ['lib/receipt.dart', 'README.md']})]));
    await _open(tester, BatchScreen(store: s));
    expect(find.text('Will change: lib/receipt.dart, README.md'), findsOneWidget);
    expect(find.byType(ClaudeAsksCard), findsOneWidget);
    expect(find.byType(ApprovalCard), findsOneWidget);
    expect(find.text('demo · 4 still open'), findsOneWidget);
    expect(tester.widget<BusyButton>(find.widgetWithText(BusyButton, 'Answer')).onPressed, isNull);
    await _tap(tester, find.text('Month first'));
    await _tap(tester, find.text('Day first'));   // pick one: the other goes
    await _tap(tester, find.text('Home'));
    await _tap(tester, find.text('Help'));
    expect(s.calls, isEmpty);
    expect(find.text('demo · 2 still open'), findsOneWidget);
    await _tap(tester, find.widgetWithText(BusyButton, 'Answer'));
    expect(s.calls.single, 'q allow {"Which format?":"Day first","Which pages?":"Home, Help"}');
    expect(find.text('Which format? Day first'), findsOneWidget);
    expect(find.text('Which name? Claude decides'), findsOneWidget);
    await _tap(tester, find.widgetWithText(BusyButton, 'Allow'));
    expect(s.calls.last, 'p allow null');
    expect(find.text('Allowed: Run: npm install date-fns'), findsOneWidget);
    expect(find.textContaining('all answered'), findsOneWidget);
    await _tap(tester, find.text('Change answers'));
    expect(s.calls.last, '/note {"note":"a","action":"ask"}');
    expect([on(tester, 'Day first'), on(tester, 'Month first'), on(tester, 'Home'), on(tester, 'Settings'), on(tester, 'Help')], [true, false, true, false, true]);
    await _tap(tester, find.text('Month first'));
    await _tap(tester, find.widgetWithText(BusyButton, 'Answer'));
    expect(s.calls.last, contains('"Which format?":"Month first"'));
    expect(tester.takeException(), isNull);
  });

  testWidgets('what is picked or written and not sent is kept when you leave, also when the app is closed', (tester) async {
    final batch = _batch('draft', [_note('a', 'ready', asks: asks())]);
    final s = _with(batch);
    await _open(tester, BatchScreen(store: s));
    await _tap(tester, find.text('Settings'));
    await tester.enterText(find.byType(TextField).last, 'Receipt');
    await _settle(tester);
    final kept = (await SharedPreferences.getInstance()).getString('batch_drafts')!;
    SharedPreferences.setMockInitialValues({'batch_drafts': kept});
    final again = _Store()..mac = {'power': 'ac'};
    await again.load();
    again.setBatch({'batch': batch, 'earlier': []});
    await _open(tester, BatchScreen(key: UniqueKey(), store: again));
    expect(on(tester, 'Settings'), isTrue);
    expect(find.text('Receipt'), findsOneWidget);
    // A question that is no longer there takes its unsent answer with it.
    again.setBatch({'batch': _batch('draft', [_note('a', 'reading')]), 'earlier': []});
    expect(again.batchDrafts, isEmpty);
  });

  testWidgets('your own words, also through the microphone sheet; a failed Answer keeps everything', (tester) async {
    final s = _with(_batch('draft', [_note('a', 'ready', asks: [asks().first])]));
    await _open(tester, BatchScreen(store: s), height: 890);
    await _tap(tester, find.byTooltip('Say it').first);
    await tester.enterText(find.descendant(of: find.byType(BottomSheet), matching: find.byType(TextField)), 'Year first');
    await _tap(tester, find.text('Done'));
    expect(find.text('Year first'), findsOneWidget);
    s.fails = Exception('The Mac is away');
    await _tap(tester, find.widgetWithText(BusyButton, 'Answer'));
    expect(find.text('The Mac is away'), findsOneWidget);
    expect(find.text('Year first'), findsOneWidget);
    s.fails = null;
    await tester.pump(const Duration(seconds: 5));   // the message goes
    await _settle(tester);
    await _tap(tester, find.widgetWithText(BusyButton, 'Answer'));
    expect(s.calls.single, 'q allow {"Which format?":"Year first"}');
  });

  testWidgets('elsewhere, a question of Claude still wants every answer, and what a batch asks is not listed there', (tester) async {
    final s = _with(null), a = asks().first..['note_id'] = null;
    s.approvals.addAll({'q': a, 'p': asks().last});
    expect(s.pending().map((x) => x['id']), ['q']);
    await _open(tester, Scaffold(body: SingleChildScrollView(child: ApprovalCard(store: s, approval: a))));
    await _tap(tester, find.text('Day first'));
    expect(tester.widget<BusyButton>(find.widgetWithText(BusyButton, 'Answer')).onPressed, isNull);
    expect(find.byTooltip('Say it'), findsNothing);
  });

  testWidgets('starting now, at any time: unsent answers go first; what is open and the battery are said before', (tester) async {
    final s = _with(_batch('draft', [_note('a', 'ready', asks: asks()), _note('b', 'blocked', more: {'why': "Tasks can't work in demo yet"})]), power: 'battery');
    await _open(tester, BatchScreen(store: s));
    expect(find.text("Tasks can't work in demo yet"), findsOneWidget);
    expect(find.text('Move to a project'), findsOneWidget);
    await _tap(tester, find.text('Day first'));
    expect(find.text('3 still open · the Mac is on battery'), findsOneWidget);
    await _tap(tester, find.text('Start batch (1)'));
    expect(find.textContaining('Plug it in'), findsOneWidget);
    expect(find.textContaining("1 note can't run and is left out"), findsOneWidget);
    await _tap(tester, find.text('Not yet'));
    expect(s.calls, isEmpty);
    await _tap(tester, find.text('Start batch (1)'));
    await _tap(tester, find.widgetWithText(FilledButton, 'Start batch'));
    expect(s.calls, ['q allow {"Which format?":"Day first"}', '/start {}']);
  });

  testWidgets('a time to start at is only if you want one, and can be taken back', (tester) async {
    final s = _with(_batch('draft', [_note('a', 'ready')]));
    await _open(tester, BatchScreen(store: s), height: 890);
    await _tap(tester, find.text('Start at a time…'));
    await _tap(tester, find.text('OK'));
    expect(s.calls.single, startsWith('/start {"at":"20'));
    s.setBatch({'batch': _batch('draft', [_note('a', 'ready')], {'start_at': DateTime.now().add(const Duration(minutes: 1)).toUtc().toIso8601String()}), 'earlier': []});
    await _settle(tester);
    expect(find.textContaining('Starts by itself at'), findsOneWidget);
    expect(find.text('Start now instead (1)'), findsOneWidget);
    await _tap(tester, find.text("Don't start by itself"));
    expect(s.calls.last, '/start {"at":null}');
    final noon = DateTime(2026, 12, 31, 12);
    expect(nextAt(13, 5, noon), DateTime(2026, 12, 31, 13, 5));
    expect(nextAt(12, 0, noon), DateTime(2027, 1, 1, 12));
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
    await _open(tester, NotesScreen(store: s, when: 'any'));   // these notes are older than today, which Notes opens on
    expect(find.text('Note c'), findsOneWidget);
    await _tap(tester, find.byTooltip('Merge or build several notes'));
    expect(find.text('Pick notes'), findsOneWidget);
    expect(find.text('Note c'), findsNothing);
    await _tap(tester, find.text('Note a'));
    await _tap(tester, find.text('Note b'));
    await _tap(tester, find.text('Note b'));
    expect(find.text('1 note picked'), findsOneWidget);
    await _tap(tester, find.widgetWithText(BusyButton, 'Prepare batch'));
    expect(s.calls.single, ' {"ids":["a"]}');
    expect(find.byType(BatchScreen), findsOneWidget);
    expect(s.picking, isNull);
  });

  testWidgets('running: it says when the Mac has no room for the next note', (tester) async {
    final s = _with(_batch('running', [_note('a', 'queued')], {'room': "the Mac's memory is nearly full"}));
    await _open(tester, BatchScreen(store: s));
    expect(find.text("The next note waits: the Mac's memory is nearly full."), findsOneWidget);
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
      _note('a', 'done', more: {'task_id': 't1', 'report': report, 'unread': 'Tried twice. No answer'}),
      _note('b', 'failed', more: {'task_id': 't2', 'why': 'The tests do not pass'}),
      _note('c', 'needs_you', more: {'task_id': 't3', 'needs': ['Create the shop account'], 'report': {...report, 'finished': 'partly', 'assumptions': [], 'left': 'The account'}}),
      _note('d', 'not_started', more: {'why': 'Your weekly usage ran out.'}),
      _note('e', 'cut_off', more: {'task_id': 't5', 'why': 'Cut off by your weekly limit.'}),
    ], {'waits': [{'kind': 'limit', 'from': '2026-12-26T22:00:00Z', 'to': '2026-12-26T23:00:00Z', 'why': 'Your session limit is reached'}]}));
    s.tasks['t1'] = {'id': 't1', 'project': 'demo', 'prompt': 'Note a', 'status': 'done', 'created_at': '2026-12-26T21:00:00Z', 'branch': 'devos/t1'};
    await _open(tester, BatchScreen(store: s));
    expect(find.text('1 done · 1 needs you · 1 failed · 1 cut off by your limit · 1 not started'), findsOneWidget);
    expect(find.textContaining('Your session limit is reached: waited from'), findsOneWidget);
    expect(find.text("Built without questions, DevOS couldn't read it: Tried twice. No answer"), findsOneWidget);
    double y(String t) => tester.getTopLeft(find.text(t)).dy;
    expect(y('Note c') < y('Note b') && y('Note b') < y('Note e') && y('Note e') < y('Note a') && y('Note a') < y('Note d'), isTrue);
    expect(find.text('• Kept the old colours'), findsOneWidget);
    expect(find.text('It asks you: Create the shop account'), findsOneWidget);
    expect(find.text('Your weekly usage ran out.'), findsOneWidget);
    await _tap(tester, find.text('Review'));
    expect(find.byType(TaskScreen), findsOneWidget);
  });

  testWidgets('notes of one project: which goes after which, before the start and while it runs', (tester) async {
    final after = {'after': {'title': 'Note a', 'files': ['lib/home.dart']}};
    final s = _with(_batch('draft', [_note('a', 'ready'), _note('b', 'ready', more: after)]));
    await _open(tester, BatchScreen(store: s));
    expect(find.text('Built after "Note a", on top of it: both change lib/home.dart'), findsOneWidget);
    s.setBatch({'batch': _batch('running', [_note('a', 'running', more: {'task_id': 't1'}), _note('b', 'queued', more: after)]), 'earlier': []});
    await _settle(tester);
    expect(find.text('Built after "Note a", on top of it: both change lib/home.dart'), findsOneWidget);
  });

  testWidgets('a note added while it runs: its questions are answered there, or it is built without the rest', (tester) async {
    final s = _with(_batch('running', [_note('a', 'running', more: {'task_id': 't1'}), _note('b', 'ready', asks: asks())]));
    await _open(tester, BatchScreen(store: s));
    expect(find.text('1 building · 1 just added'), findsOneWidget);
    expect(find.text('Add notes'), findsOneWidget);
    await _tap(tester, find.text('Day first'));
    expect(s.batchDrafts, isNotEmpty);
    await _tap(tester, find.text('Build it, Claude decides the rest'));
    expect(s.calls, ['q allow {"Which format?":"Day first"}', '/note {"note":"b","action":"go"}']);
    expect(pickable(s, {'id': 'b', 'status': 'idea'}), isFalse);
    expect(pickable(s, {'id': 'c', 'status': 'idea'}), isTrue);
  });

  testWidgets('the report: one tap merges a project, after asking, and says what stayed out', (tester) async {
    Json done(String id, [Json more = const {}]) => _note(id, 'done', more: {'task_id': 't$id', 'fit': 'ok', ...more});
    final s = _with(_batch('done', [done('a'), done('b', {'builds_on': ['Note a']}), _note('c', 'done', more: {'project': 'shop', 'task_id': 'tc'})]))
      ..left = [{'title': 'Note b', 'why': 'conflicts with main in x.dart'}];
    await _open(tester, BatchScreen(store: s));
    expect(find.textContaining('They go together without conflicts'), findsOneWidget);   // not for shop, which has only one
    expect(find.text('Stands on "Note a": merged after it'), findsOneWidget);
    await _tap(tester, find.text('Merge all 2'));
    expect(find.text('• Note a\n• Note b\n\nTheir changes go into your project on the Mac. Nothing is pushed or deployed.'), findsOneWidget);
    expect(s.calls, isEmpty);
    await _tap(tester, find.text('Merge all'));
    expect(s.calls, ['merge b1 demo']);
    expect(find.text('Merged 1, 1 left'), findsOneWidget);
    expect(find.text('Note b: conflicts with main in x.dart'), findsOneWidget);
  });

  testWidgets('changes: one that stands on another waits for it; one with conflicts goes back to Claude', (tester) async {
    final s = _with(null);
    Json changes(String merge, List<Json> on) => {'merge': merge, 'base': 'main', 'branch': 'devos/t1', 'conflicts': ['x.dart'], 'files': <Json>[], 'builds_on': on};
    s.shown = changes('clean', [{'id': 't0', 'title': 'Note a'}]);
    await _open(tester, ChangesScreen(store: s, taskId: 't1'));
    expect(find.textContaining('Built on top of "Note a". Merge that first'), findsOneWidget);
    expect(tester.widget<BusyButton>(find.widgetWithText(BusyButton, 'Merge')).onPressed, isNull);
    s.shown = changes('conflict', []);
    await _open(tester, ChangesScreen(key: UniqueKey(), store: s, taskId: 't1'));
    expect(find.text('Have Claude fix it'), findsOneWidget);
  });


  Json off(bool on, [String? state, String? why, Duration at = const Duration(minutes: 5)]) =>
      {'on': on, 'state': state, 'at': state == null || state == 'waiting' ? null : DateTime.now().add(at).toUtc().toIso8601String(), 'why': why};
  Json estimate(String limit, [Json more = const {}]) =>
      {'minutes': 80, 'finish_at': '2026-12-29T23:20:00Z', 'guess': false, 'limit': limit, 'session_pct': null, 'pause_at': null, 'goes_on_at': null, 'left_out': 0, ...more};
  String hm(String iso) => clock(DateTime.parse(iso).toLocal());

  testWidgets('shutting the Mac down after it: off unless chosen, for this batch; what macOS refuses is said', (tester) async {
    final notes = [_note('a', 'ready')];
    final s = _with(_batch('draft', notes, {'shutdown': off(false), 'estimate': estimate('fits', {'session_pct': 55})}));
    await _open(tester, BatchScreen(store: s));
    expect(s.refreshed, 1);
    expect(find.textContaining('Takes about 1 h 20 min, until about'), findsOneWidget);
    expect(find.text('It should end before your usage limit (your session gets to about 55%).'), findsOneWidget);
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
    s.fails = Exception("macOS hasn't allowed it");
    await _tap(tester, find.byType(Switch));
    expect(find.textContaining("macOS hasn't allowed it"), findsOneWidget);
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
    s.fails = null;
    await _tap(tester, find.byType(Switch));
    expect(s.calls.single, '/shutdown {"on":true}');
    s.setBatch({'batch': _batch('draft', notes, {'shutdown': off(true)}), 'earlier': []});
    await _settle(tester);
    expect(find.textContaining('5 minutes before'), findsOneWidget);
    expect(find.text('The Mac shuts down after it'), findsOneWidget);   // beside Start batch
    // A companion that can't yet: no switch.
    s.setBatch({'batch': _batch('draft', notes), 'earlier': []});
    await _settle(tester);
    expect(find.byType(Switch), findsNothing);
    expect(tester.takeException(), isNull);
  });

  test('the estimate says when the usage limit comes first', () {
    expect(batchEstimate(_batch('running', [], {'estimate': estimate('session', {'pause_at': '2026-12-29T21:10:00Z', 'goes_on_at': '2026-12-29T22:30:00Z'})})).last,
        'Your session limit comes first, at about ${hm('2026-12-29T21:10:00Z')}${_day('2026-12-29T21:10:00Z')}. It waits until ${hm('2026-12-29T22:30:00Z')}${_day('2026-12-29T22:30:00Z')} and goes on by itself; that wait is counted.');
    final week = batchEstimate(_batch('running', [], {'estimate': estimate('week', {'pause_at': '2026-12-29T21:10:00Z', 'left_out': 3})}));
    expect(week.single, allOf(contains('weekly limit comes first'), contains('3 notes not finished')));
    expect(batchEstimate(_batch('running', [], {'estimate': estimate('unknown', {'guess': true})})), [contains('A first guess'), contains('too few builds')]);
    expect(batchEstimate(_batch('running', [])), isEmpty);
  });

  testWidgets('ended: when the Mac shuts down, and a button to keep it on', (tester) async {
    final notes = [_note('a', 'done')];
    final s = _with(_batch('done', notes, {'shutdown': off(true, 'warned')}));
    await _open(tester, BatchScreen(store: s), height: 890);
    expect(find.textContaining('The Mac shuts down at'), findsOneWidget);
    expect(batchLine(s.batch!), contains('the Mac shuts down at'));
    await _tap(tester, find.text('Keep the Mac on'));
    expect(s.calls.single, '/shutdown {"on":false}');
    Future<void> show(Json o) async {
      s.setBatch({'batch': _batch('done', notes, {'shutdown': o}), 'earlier': []});
      await _settle(tester);
    }

    await show(off(true, 'waiting', 'another build is still working'));
    expect(find.textContaining('nothing else is working on it: another build is still working'), findsOneWidget);
    expect(find.text('Keep the Mac on'), findsOneWidget);
    await show(off(true, 'kept_on', 'You kept it on.'));
    expect(find.text('The Mac stayed on. You kept it on.'), findsOneWidget);
    expect(find.text('Keep the Mac on'), findsNothing);
    await show(off(true, 'failed', 'An app with unsaved work may have stopped it.'));
    expect(find.textContaining("didn't shut down. An app"), findsOneWidget);
    await show(off(true, 'done', null, const Duration(hours: -8)));
    expect(find.textContaining('The Mac shut down after it, at'), findsOneWidget);
    await show(off(true, 'warned', null, const Duration(minutes: -1)));
    expect(find.textContaining('was to shut down at'), findsOneWidget);
    await show(off(false));
    expect(find.byIcon(Icons.power_settings_new), findsNothing);
  });

  testWidgets('on Home, an ended batch shows only while the Mac is still to shut down after it', (tester) async {
    final s = _with(null);
    Future<void> show(Json o) async {
      s.setBatch({'batch': _batch('done', [_note('a', 'done')], {'shutdown': o}), 'earlier': []});
      await _open(tester, Scaffold(body: BatchCard(key: UniqueKey(), store: s)));
    }

    await show(off(true, 'warned'));
    expect(find.textContaining('the Mac shuts down at'), findsOneWidget);
    await show(off(true, 'waiting', 'another build is still working'));
    expect(find.textContaining('shuts down after other work'), findsOneWidget);
    for (final o in [off(true, 'kept_on'), off(false), off(true, 'warned', null, const Duration(minutes: -1))]) {
      await show(o);
      expect(find.byType(Card), findsNothing);
    }
  });

  testWidgets('an earlier report opens at any time, also while the next batch is prepared', (tester) async {
    final s = _with(null)..earlier = _batch('done', [_note('z', 'failed', more: {'why': 'The tests do not pass'})]);
    s.setBatch({'batch': _batch('draft', [_note('a', 'ready')]), 'earlier': [{'id': 'b0', 'started_at': '2026-12-25T10:00:00Z', 'ended_at': '2026-12-25T11:00:00Z', 'counts': '1 failed'}]});
    await _open(tester, BatchScreen(store: s));
    await _tap(tester, find.text('Earlier batches (1)'));
    await _tap(tester, find.text('1 failed'));
    expect(find.text('An earlier batch'), findsOneWidget);
    expect(find.text('The tests do not pass'), findsOneWidget);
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
