// On the Mac, Shift+Enter sends from every box you write in and Enter is a new line (asked 2026-12-30); the phone's
// keyboard is as it was.
import 'dart:async';

import 'package:devos_phone/compose.dart';
import 'package:devos_phone/inbox_screen.dart';
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/needs_card.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/send_key.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/workspace.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Mac extends Store {
  final said = <String>[];
  Sent _took(String what) {
    said.add(what);
    return Sent(Kept(cid: 'c${said.length}', at: DateTime.now(), to: 'x', where: 'x', path: '/x', text: what), Future.value(Went(reply: const {})));
  }

  @override
  Sent addThought(String text, {bool hold = false}) => _took('note: $text');
  @override
  Sent chatSay(String? id, String text, {String? project, String? audio, String? of, Json? pick}) => _took('chat: $text');
  @override
  Sent startTask(String project, String prompt, {bool queue = false, bool inFolder = false, Json? pick}) => _took('task${queue ? ' (queued)' : ''}: $prompt');
  @override
  Sent sayNeed(String id, String action, String note) => _took('$action: $note');
  @override
  Future<List<Json>> projectsToPick() async => [{'name': 'demo', 'folder': '/Users/x/demo', 'kind': 'linked'}];
  @override
  Future<void> refreshSessions() async {}
  @override
  Future<void> refreshDue() async {}
}

Future<void> _press(WidgetTester t, LogicalKeyboardKey key, {LogicalKeyboardKey? holding, int repeats = 0}) async {
  if (holding != null) await t.sendKeyDownEvent(holding);
  await t.sendKeyDownEvent(key);
  for (var i = 0; i < repeats; i++) {
    await t.sendKeyRepeatEvent(key);
  }
  await t.sendKeyUpEvent(key);
  if (holding != null) await t.sendKeyUpEvent(holding);
  for (var i = 0; i < 4; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

Future<void> _shiftEnter(WidgetTester t, {int repeats = 0}) => _press(t, LogicalKeyboardKey.enter, holding: LogicalKeyboardKey.shiftLeft, repeats: repeats);

Future<_Mac> _open(WidgetTester t, Widget Function(_Mac) page) async {
  SharedPreferences.setMockInitialValues({});
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(1400, 900);
  addTearDown(t.view.reset);
  final s = _Mac()
    ..synced = true
    ..projects = ['demo'];
  await t.pumpWidget(MaterialApp(home: Scaffold(body: page(s))));
  await t.pump(const Duration(milliseconds: 300));
  return s;
}

void main() {
  testWidgets('a message box: Enter, ⌘Enter and the like do not send; Shift+Enter does, once', (t) async {
    final s = await _open(t, (s) => CaptureBar(store: s));
    await t.enterText(find.byType(TextField), 'fix the footer');
    await _press(t, LogicalKeyboardKey.enter);
    await _press(t, LogicalKeyboardKey.enter, holding: LogicalKeyboardKey.metaLeft);
    await _press(t, LogicalKeyboardKey.enter, holding: LogicalKeyboardKey.controlLeft);
    expect(s.said, isEmpty);
    final box = t.widget<TextField>(find.byType(TextField));
    expect((box.keyboardType, box.textInputAction), (TextInputType.multiline, TextInputAction.newline));   // Enter is a new line
    await _shiftEnter(t, repeats: 5);
    expect(s.said, ['note: fix the footer']);
    expect(t.widget<TextField>(find.byType(TextField)).controller!.text, '');
    await _shiftEnter(t);   // empty: nothing
    expect(s.said, hasLength(1));
  });

  testWidgets('the Send button still works', (t) async {
    final s = await _open(t, (s) => CaptureBar(store: s));
    await t.enterText(find.byType(TextField), 'by hand');
    await t.pumpAndSettle();   // Send slides in where the mic was
    await t.tap(find.byTooltip('Send'));
    await t.pump();
    expect(s.said, ['note: by hand']);
  });

  testWidgets("the phone's keyboard is as it was: its own Send key", (t) async {
    onMac = false;
    addTearDown(() => onMac = true);
    final s = await _open(t, (s) => CaptureBar(store: s));
    await t.enterText(find.byType(TextField), 'from the phone');
    await _shiftEnter(t);
    expect(s.said, isEmpty);
    expect(t.widget<TextField>(find.byType(TextField)).textInputAction, TextInputAction.send);
    await t.testTextInput.receiveAction(TextInputAction.send);
    await t.pump();
    expect(s.said, ['note: from the phone']);
  });

  testWidgets('the note box and a new chat on the desktop', (t) async {
    final s = await _open(t, (s) => NoteBox(store: s));
    await t.enterText(find.byType(TextField), 'a thought');
    await _press(t, LogicalKeyboardKey.enter);
    expect(s.said, isEmpty);
    await _shiftEnter(t);
    expect(s.said, ['note: a thought']);

    await t.pumpWidget(const SizedBox());
    final w = await _open(t, (s) => Workspace(store: s));
    await t.tap(find.text('demo'));
    await t.pump(const Duration(milliseconds: 500));
    expect(find.textContaining('⇧↵ to send'), findsOneWidget);
    await t.enterText(find.widgetWithText(TextField, 'Ask, or say what to build…'), 'why is it slow?');
    await _press(t, LogicalKeyboardKey.enter, holding: LogicalKeyboardKey.metaLeft);
    expect(w.said, isEmpty);
    await _shiftEnter(t);
    expect(w.said, ['chat: why is it slow?']);
  });

  testWidgets('New task: starts it, not queued', (t) async {
    final s = await _open(t, (s) => NewTaskSheet(store: s, project: 'demo'));
    await t.enterText(find.widgetWithText(TextField, 'What should the agent do?'), 'add a dark mode');
    await _press(t, LogicalKeyboardKey.enter);
    expect(s.said, isEmpty);
    await _shiftEnter(t);
    expect(s.said, ['task: add a dark mode']);
  });

  testWidgets('an answer Claude waits for; with nothing written it says so', (t) async {
    final s = await _open(t, (s) => NeedCard(store: s, need: const {'id': 'n1', 'task_id': 't1', 'kind': 'info', 'status': 'open', 'title': 'Which account?', 'steps': ''}));
    await t.tap(find.byType(TextField));
    await _shiftEnter(t);
    expect(s.said, isEmpty);
    expect(find.text('Type your answer first'), findsOneWidget);
    await t.enterText(find.byType(TextField), 'the test one');
    await _shiftEnter(t);
    expect(s.said, ['answer: the test one']);
  });

  testWidgets('while the button is off the keys do nothing, and one send goes at a time', (t) async {
    final slow = Completer<void>();
    var sent = 0;
    await _open(t, (_) => const SendKey(onSend: null, child: TextField(maxLines: 3, autofocus: true)));
    await _shiftEnter(t);
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox());
    await _open(t, (_) => SendKey(onSend: () {
          sent++;
          return slow.future;
        }, child: const TextField(maxLines: 3, autofocus: true)));
    await _shiftEnter(t);
    await _shiftEnter(t);
    expect(sent, 1);
    slow.complete();
    await t.pump();
    await _shiftEnter(t);
    expect(sent, 2);
  });
}
