// A tap on anything that goes to the Mac shows at once (asked 2026-12-29: "some indication that the tap registered and
// that something is loading"), and "Have Claude fix it" says it was sent, since its card goes away.
import 'dart:async';

import 'package:devos_phone/busy.dart';
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/waiting.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class _Mac extends Store {
  final said = <String>[];
  final reply = Completer<Went>();
  @override
  Sent taskSay(String taskId, String message, {bool choice = false, bool fresh = false}) {
    said.add(taskId);
    return Sent(Kept(cid: 'c1', at: DateTime(2026, 12, 29), to: 'task:$taskId', where: '', path: '', body: {}), reply.future);
  }
}

void main() {
  testWidgets('a busy button keeps its colour, spins, and takes one tap', (t) async {
    var taps = 0;
    final done = Completer<void>();
    var off = false;
    late StateSetter set;
    await t.pumpWidget(MaterialApp(
      home: Scaffold(
        body: StatefulBuilder(builder: (context, s) {
          set = s;
          return BusyButton(
            onPressed: off ? null : () { taps++; return done.future; },
            label: const Text('Go'),
            busyLabel: const Text('Going…'),
          );
        }),
      ),
    ));
    await t.tap(find.text('Go'));
    set(() => off = true);   // as a screen does that turns its buttons off while one works
    await t.pump();
    expect(find.text('Going…'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    expect(t.widget<FilledButton>(find.byType(FilledButton)).enabled, isTrue);   // not greyed out
    await t.tap(find.text('Going…'));
    expect(taps, 1);
    done.complete();
    await t.pump();
    expect(find.byType(CircularProgressIndicator), findsNothing);
    expect(t.widget<FilledButton>(find.byType(FilledButton)).enabled, isFalse);
  });

  testWidgets('Have Claude fix it: sending, then that it was sent', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(400, 900);
    addTearDown(t.view.reset);
    final s = _Mac()
      ..waits = {
        'steps': [{'key': 'task:a1', 'task_id': 'a1', 'project': 'shop', 'title': 'Bigger buttons', 'merge': 'conflict', 'base': 'main', 'conflicts': ['lib/a.dart']}],
        'install': null, 'count': 1,
      };
    await t.pumpWidget(MaterialApp(home: WaitingScreen(store: s)));
    await t.tap(find.text('Have Claude fix it'));
    await t.pump();
    expect(find.text('Sending to Claude…'), findsOneWidget);
    expect(s.said, ['a1']);
    s.waits = {'steps': <Json>[], 'install': null, 'count': 0};   // the card goes before the answer is back
    s.notifyListeners();
    await t.pump();
    s.reply.complete(const Went(reply: {}));
    await t.pumpAndSettle();
    expect(find.text('Sent to Claude to fix the clash. Merge when it has finished.'), findsOneWidget);
    expect(find.text('Watch'), findsOneWidget);
  });

  testWidgets('while Claude fixes the clash the card stays, with the button off', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(400, 900);
    addTearDown(t.view.reset);
    Json step({bool fixing = false, String merge = 'conflict'}) => {
          'steps': [{'key': 'task:a1', 'task_id': 'a1', 'project': 'shop', 'title': 'Bigger buttons', 'merge': merge, 'base': 'main', 'conflicts': ['lib/a.dart'], 'fixing': fixing}],
          'install': null, 'count': 1,
        };
    final s = _Mac()..waits = step();
    await t.pumpWidget(MaterialApp(home: WaitingScreen(store: s)));
    s.tasks['a1'] = {'id': 'a1', 'status': 'running'};   // the Mac has it, before its new list is here
    s.notifyListeners();
    await t.pump();
    expect(find.text('Have Claude fix it'), findsNothing);
    expect(find.text('Claude is working on it…'), findsOneWidget);
    s.waits = step(fixing: true);
    s.notifyListeners();
    await t.pump();
    expect(find.text('Claude is fixing the clash…'), findsOneWidget);
    expect(t.widget<ButtonStyleButton>(find.ancestor(of: find.text('Claude is fixing the clash…'), matching: find.bySubtype<ButtonStyleButton>())).enabled, isFalse);
    expect(find.text('Tomorrow'), findsNothing);
    s.tasks['a1'] = {'id': 'a1', 'status': 'done'};
    s.waits = step(merge: 'ready');
    s.notifyListeners();
    await t.pump();
    expect(find.text('Keep'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsNothing);
  });
}
