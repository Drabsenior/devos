// The model and effort button (2026-12-26, ADR 0024): a pick is for one chat or build, Auto's choice shows on it, and a
// note's page has one for its chat and one for its build.
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/run_status.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Answers instead of a Mac, as /api/claude does.
class _Store extends Store {
  final sent = <String>[];
  @override
  Future<void> pickClaude(String scope, {required String model, required String effort}) async {
    sent.add('$scope $model $effort'.trimRight());
    claude = {...claude!, 'picks': {...claude!['picks'] as Json, scope: {'model': model, 'effort': effort}}};
    notifyListeners();
  }

  @override
  Future<void> refreshClaude() async {}
  @override
  Future<Json> loadChatPrefs(String? project) async => {};
  @override
  Future<void> loadTaskLog(String id) async {}
  @override
  Future<void> openChat(String id) async {}
}

_Store _store({bool auto = true}) => _Store()
  ..claude = {
    'model': auto ? 'auto' : 'opus', 'model_label': auto ? 'Auto' : 'Opus 5.6', 'effort': auto ? null : 'xhigh', 'mac_model_label': 'Opus 5.6', 'mac_effort': 'xhigh',
    'models': ['auto', 'opus', 'sonnet', 'haiku'], 'efforts': ['low', 'medium', 'high', 'xhigh', 'max'],
    'known': {'opus': {'label': 'Opus 5.6', 'effort': 'xhigh'}, 'sonnet': {'label': 'Sonnet 5.6', 'effort': 'xhigh'}, 'haiku': {'label': 'Haiku 5.5', 'effort': null}},
    'picks': <String, dynamic>{},
    'chat': {'model': auto ? 'auto' : 'opus', 'model_label': auto ? 'Auto' : 'Opus 5.6', 'effort': auto ? null : 'xhigh'},
  };

Future<void> _open(WidgetTester tester, Widget page, {double width = 360}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = Size(width, 800);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: page));
  await tester.pump(const Duration(milliseconds: 300));
}

Future<void> _tap(WidgetTester tester, Finder f) async {
  await tester.ensureVisible(f);
  await tester.tap(f);
  await tester.pumpAndSettle();
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test("Auto's choice is read from a build and from a chat's latest answer, and only when Auto made it", () {
    expect(autoPickOfBuild({'run_model': 'claude-sonnet-5-6', 'run_effort': 'medium', 'run_why': 'a small feature'}), (what: 'Sonnet 5.6 · medium', why: 'a small feature'));
    expect(autoPickOfBuild({'run_model': 'claude-sonnet-5-6', 'run_effort': 'medium', 'run_why': null}), isNull);
    expect(autoPickOfBuild(null), isNull);
    Json m(String? engine) => {'role': 'claude', 'engine': engine};
    expect(autoPickOfChat([m('Haiku 5.5 · low (auto: a quick question)'), {'role': 'you'}, m(null)]), (what: 'Haiku 5.5 · low', why: 'a quick question'));
    expect(autoPickOfChat([m('Haiku 5.5 · low (auto: a quick question)'), m('Opus 5.6 · high')]), isNull);
    expect(autoPickOfChat(null), isNull);
  });

  testWidgets("a build on Auto shows what Auto picked and why; a model and effort picked are for that build only", (tester) async {
    final s = _store();
    await _open(tester, Scaffold(body: ClaudeChip(store: s, scope: 'build:t1', auto: (what: 'Sonnet 5.6 · medium', why: 'a small feature'))));
    await _tap(tester, find.text('Build · Auto: Sonnet 5.6 · medium'));
    expect(find.text('Auto picked Sonnet 5.6 · medium: a small feature'), findsOneWidget);
    await _tap(tester, find.text('Opus 5.6'));
    expect(s.sent, ['build:t1 opus']);
    expect(find.text('Build · Opus 5.6 · xhigh'), findsOneWidget);
    await _tap(tester, find.text('high'));   // the menu stayed open for the effort
    expect(s.sent.last, 'build:t1 opus high');
    expect(find.text('Build · Opus 5.6 · high'), findsOneWidget);
    expect(find.text('low'), findsNothing);
    await _tap(tester, find.text('Build · Opus 5.6 · high'));
    await _tap(tester, find.text('Auto (the default)'));
    expect(s.sent.last, 'build:t1');
    expect(find.text('Build · Auto: Sonnet 5.6 · medium'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('before a build exists the pick is kept to send with it', (tester) async {
    final s = _store(auto: false);
    var pick = <String, dynamic>{};
    await _open(tester, Scaffold(body: StatefulBuilder(builder: (_, set) => ClaudeChip(store: s, draft: pick, onDraft: (p) => set(() => pick = p)))));
    await _tap(tester, find.text('Build · Opus 5.6 · xhigh'));
    await _tap(tester, find.text('Auto'));
    expect(pick, {'model': 'auto', 'effort': ''});
    await _tap(tester, find.text('max'));
    expect(pick, {'model': 'auto', 'effort': 'max'});
    expect(find.text('Build · Auto · max'), findsOneWidget);
    expect(s.sent, isEmpty);
  });

  testWidgets('an older Mac, which picks only for everything, offers just that', (tester) async {
    final s = _store()..claude!.remove('picks');
    await _open(tester, Scaffold(body: ClaudeChip(store: s, scope: 'build:t1')));
    await _tap(tester, find.text('Build · Auto'));
    expect(find.text('Opus 5.6'), findsNothing);
    expect(find.text('Change the default for all…'), findsOneWidget);
  });

  testWidgets("a note's page: the chat's button and the build's, each its own, on a narrow phone", (tester) async {
    final s = _store();
    s.ideas['n1'] = {'id': 'n1', 'title': 'Footer', 'text': 'Change the footer', 'project': 'widget', 'status': 'building', 'has_code': true, 'chat_id': 'c1', 'task_id': 't1', 'urgency': 'week', 'reminders': 0};
    s.chats['c1'] = {'id': 'c1', 'project': 'widget', 'title': 'Footer'};
    s.chatMessages['c1'] = [{'id': 'm1', 'chat_id': 'c1', 'role': 'claude', 'text': 'Blue.', 'status': 'done', 'at': '2026-12-26T09:00:01Z', 'engine': 'Haiku 5.5 · low (auto: a quick question)'}];
    s.tasks['t1'] = {'id': 't1', 'project': 'widget', 'prompt': 'Footer', 'status': 'done', 'created_at': '2026-12-26T09:01:00Z', 'run_model': 'claude-opus-5-6', 'run_effort': 'high', 'run_why': 'a payment bug'};
    s.log['t1'] = [];
    await _open(tester, NoteScreen(store: s, ideaId: 'n1'));
    expect(tester.takeException(), isNull);
    expect(find.text('Chat · Auto: Haiku 5.5 · low'), findsOneWidget);
    expect(find.text('Build · Auto: Opus 5.6 · high'), findsOneWidget);
    await _tap(tester, find.text('Chat · Auto: Haiku 5.5 · low'));
    await _tap(tester, find.text('Sonnet 5.6'));
    expect(s.sent, ['chat:note:n1 sonnet']);
    expect(find.text('Chat · Sonnet 5.6 · xhigh'), findsOneWidget);
    expect(find.text('Build · Auto: Opus 5.6 · high'), findsOneWidget);
    s.tasks['t1'] = {...s.tasks['t1']!, 'status': 'discarded'};   // the next build is a new one
    s.pickClaude('build:note:n1', model: 'haiku', effort: 'low');
    await tester.pumpAndSettle();
    expect(find.text('Build · Haiku 5.5 · low'), findsOneWidget);
  });
}
