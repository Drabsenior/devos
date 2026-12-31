// Send on a typed note (asked 2026-12-29, from the Mac app: "I click send, it disappears. Where did it go?"): the words stay,
// with buttons for what they become, and whatever happens to them is said, with a button that opens it.
import 'dart:async';
import 'dart:convert';

import 'package:devos_phone/compose.dart';
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Mac extends Store {
  final did = <Json>[], released = <String>[];
  final sent = <(String, bool)>[];
  Completer<Went>? slow;
  Went get _took => Went(reply: {'item': inbox['t1']});

  @override
  Sent addThought(String text, {bool hold = false}) {
    sent.add((text, hold));
    inbox['t1'] = {'id': 't1', 'text': text, 'source': 'typed', 'status': 'routing', 'created_at': '2026-12-29T10:00:00Z'};
    return Sent(Kept(cid: 'c1', at: DateTime.now(), to: 'notes', where: 'Note', path: '/api/inbox', text: text), slow?.future ?? Future.value(_took));
  }

  void put(Json change) {
    inbox['t1'] = {...inbox['t1']!, ...change};
    notifyListeners();
  }

  void sorted(String decision, {String project = 'demo'}) =>
      put({'status': 'new', 'suggestion': jsonEncode({'decision': decision, 'project': project, 'confidence': 0.9, 'reason': 'About $project.', 'kind': 'idea'})});

  void _file(String project) {
    ideas['n1'] = {'id': 'n1', 'title': 'The note', 'text': 'x', 'project': project, 'status': 'idea', 'urgency': 'month', 'created_at': '2026-12-29T10:00:00Z'};
    put({'status': 'filed', 'idea_id': 'n1'});
  }

  @override
  Future<void> actOnThought(String id, Json choice) async {
    did.add(choice);
    choice['action'] == 'dismiss' ? inbox.remove(id) : _file(choice['project'] as String? ?? 'demo');
  }

  @override
  Future<void> releaseThought(String id) async {
    released.add(id);
    if (inbox[id]!['suggestion'] != null && Store.decode(inbox[id]!['suggestion'] as String)['decision'] == 'idea') _file('demo');
  }
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

Future<_Mac> _open(WidgetTester tester, {bool sheet = false, ValueNotifier<String?>? picked}) async {
  SharedPreferences.setMockInitialValues({});
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(1000, 800);
  addTearDown(tester.view.reset);
  final s = _Mac()
    ..synced = true
    ..projects = ['demo']
    ..projectDetails = [{'name': 'demo'}, {'name': 'general'}];
  await tester.pumpWidget(MaterialApp(home: sheet ? Scaffold(floatingActionButton: AddFab(store: s)) : NoteBox(store: s, project: picked)));
  if (sheet) {
    await tester.tap(find.byTooltip('Add'));
    await tester.pumpAndSettle();
  }
  return s;
}

Future<void> _send(WidgetTester tester, String text) async {
  await tester.enterText(find.byType(TextField), text);
  // Shift+Enter, as at the Mac.
  await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
  await tester.sendKeyEvent(LogicalKeyboardKey.enter);
  await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
  await _settle(tester);
}

void main() {
  testWidgets('a project picked beside the box: the note is for it, whatever DevOS guessed', (tester) async {
    final picked = ValueNotifier<String?>('shop');
    final s = await _open(tester, picked: picked);
    s.projects = ['demo', 'shop'];
    expect(find.text('New note in shop'), findsOneWidget);
    await _send(tester, 'a dark mode');
    s.sorted('idea');
    await _settle(tester);
    await tester.tap(find.text('Other…'));
    await _settle(tester);
    expect(find.text('Start task · shop'), findsOneWidget);
    await tester.tap(find.text('Keep as note'));
    await _settle(tester);
    expect(s.did, [{'action': 'idea', 'project': 'shop'}]);
    // Unpicked, DevOS's guess again.
    picked.value = null;
    await _settle(tester);
    expect(find.text('New note'), findsOneWidget);
  });

  testWidgets("the Mac's note box: the words stay, then the buttons; Keep as note says where, and opens it", (tester) async {
    final s = await _open(tester);
    await _send(tester, 'a dark mode');
    expect(s.sent, [('a dark mode', true)]);
    expect(find.text('a dark mode'), findsOneWidget);
    expect(find.text('Saved. Working out what it is…'), findsOneWidget);
    s.sorted('idea');
    await _settle(tester);
    expect(find.text('a dark mode'), findsOneWidget);
    expect(find.text('Discard'), findsNothing);   // few buttons at first (ADR 0031)
    await tester.tap(find.text('Other…'));
    await _settle(tester);
    for (final b in ['Keep as note', 'Start task · demo', 'Chat', 'Discard']) {
      expect(find.text(b), findsOneWidget, reason: b);
    }
    await tester.tap(find.text('Keep as note'));
    await _settle(tester);
    expect(s.did, [{'action': 'idea'}]);
    expect(find.text('Kept as a note in demo'), findsOneWidget);
    expect(find.text('Type or talk…'), findsOneWidget);   // the box, empty, for the next one
    expect(s.released, isEmpty);
    await tester.tap(find.text('Open'));
    await _settle(tester);
    expect(tester.widget<NoteScreen>(find.byType(NoteScreen)).ideaId, 'n1');
    expect(tester.takeException(), isNull);
  });

  testWidgets('it reads like work: kept as a note, it stays with its project', (tester) async {
    final s = await _open(tester);
    await _send(tester, 'add a footer');
    s.sorted('new_task');
    await _settle(tester);
    await tester.tap(find.text('Other…'));
    await _settle(tester);
    await tester.tap(find.text('Keep as note'));
    await _settle(tester);
    expect(s.did, [{'action': 'idea', 'project': 'demo'}]);
  });

  testWidgets('the sheet closed without a pick: filed, and you are told where', (tester) async {
    final s = await _open(tester, sheet: true);
    await _send(tester, 'a dark mode');
    s.sorted('idea');
    await _settle(tester);
    expect(find.text('Keep as note'), findsOneWidget);
    await tester.tapAt(const Offset(200, 60));
    await _settle(tester);
    expect(s.released, ['t1']);
    expect(find.text('Kept as a note in demo'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('closed while it is being sorted, or work not started: it says so', (tester) async {
    var s = await _open(tester, sheet: true);
    await _send(tester, 'a dark mode');
    await tester.tapAt(const Offset(200, 60));
    await _settle(tester);
    expect(s.released, ['t1']);
    expect(find.textContaining('still sorting it'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    s = await _open(tester, sheet: true);
    await _send(tester, 'add a footer');
    s.sorted('new_task');
    await _settle(tester);
    await tester.tapAt(const Offset(200, 60));
    await _settle(tester);
    expect(find.textContaining('nothing started: it waits in Notes'), findsOneWidget);
    expect(s.did, isEmpty);
  });

  testWidgets('the Mac takes long: the box empties and says so; once there it is filed, and that is said too', (tester) async {
    final s = await _open(tester);
    s.slow = Completer();
    await _send(tester, 'a dark mode');
    await tester.pump(const Duration(seconds: 6));
    await _settle(tester);
    expect(find.textContaining('Saved on '), findsOneWidget);
    expect(find.text('Type or talk…'), findsOneWidget);
    s.sorted('idea');
    s.slow!.complete(s._took);
    await tester.pump(const Duration(seconds: 9));
    await _settle(tester);
    expect(s.released, ['t1']);
    expect(find.text('Kept as a note in demo'), findsOneWidget);
  });

  testWidgets('filed by itself while the box stood open: it says where, not buttons that fail', (tester) async {
    final s = await _open(tester);
    await _send(tester, 'a dark mode');
    s.sorted('idea');
    await _settle(tester);
    s._file('demo');
    await _settle(tester);
    expect(find.text('Kept as a note in demo'), findsOneWidget);
    expect(find.text('Keep as note'), findsNothing);
    await tester.tap(find.text('Write another'));
    await _settle(tester);
    expect(find.text('Type or talk…'), findsOneWidget);
    expect(s.released, isEmpty);
  });

  test("the Mac app says this Mac, not your phone", () {
    final was = onMac;
    onMac = true;
    expect('$thisDevice, $theOther', "this Mac, DevOS's companion");
    onMac = false;
    expect('$thisDevice, $theOther', 'your phone, your Mac');
    onMac = was;
  });
}
