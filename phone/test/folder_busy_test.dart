// Another session works in the project's folder (2026-12-28: "I want to run multiple tasks on the same project"): one tap
// starts this one in its own copy, instead of an error.
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/phone_notes.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/start_where.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _why = 'A session from the phone is already working in this folder.';

class _Mac extends Store {
  final did = <Json>[];
  int copies = 0;
  @override
  Future<void> loadTaskLog(String taskId) async {}
  @override
  Future<void> refreshProjects() async {}
  @override
  Sent startTask(String project, String prompt, {bool queue = false, bool inFolder = false, Map<String, dynamic>? pick}) {
    final k = Kept(cid: 'busy0001', at: DateTime.now(), to: 'new-task', where: 'New task in $project', path: '/api/tasks', text: prompt)
      ..refused = true
      ..folderBusy = true
      ..error = _why;
    keeper.items.add(k);
    return Sent(k, Future.value(const Went(refused: _why)));
  }
  @override
  Sent startInCopy(Kept k) {
    copies++;
    keeper.items.remove(k);
    k.folderBusy = false;
    final at = DateTime.now().toUtc().toIso8601String();
    tasks['new1'] = {'id': 'new1', 'project': 'demo', 'status': 'running', 'prompt': k.text, 'created_at': at, 'updated_at': at};
    return Sent(k, Future.value(Went(reply: {'task': tasks['new1']})));
  }
  @override
  Future<void> actOnThought(String id, Json choice) async {
    did.add(choice);
    if (choice['where'] != 'copy') throw FolderBusy(_why);
  }
}

Future<_Mac> _show(WidgetTester tester, void Function(BuildContext, _Mac) go) async {
  SharedPreferences.setMockInitialValues({});
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(384, 832);
  addTearDown(tester.view.reset);
  final s = _Mac()
    ..synced = true
    ..projects = ['demo'];
  await tester.pumpWidget(MaterialApp(home: Scaffold(body: Builder(builder: (c) => TextButton(onPressed: () => go(c, s), child: const Text('go'))))));
  await tester.tap(find.text('go'));
  await _settle(tester);
  return s;
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  Future<_Mac> newTaskRefused(WidgetTester tester) async {
    lastInFolder = true;
    final s = await _show(tester, (c, s) => newTask(c, s, project: 'demo'));
    await tester.enterText(find.byType(TextField), 'add a footer');
    await tester.tap(find.text('Start now'));
    await _settle(tester);
    expect(find.text('Your folder is busy'), findsOneWidget);
    return s;
  }

  testWidgets('New task: one tap starts it in its own copy and opens it', (tester) async {
    final s = await newTaskRefused(tester);
    expect(find.textContaining("didn't take it"), findsNothing);   // no error beside the offer
    await tester.tap(find.text('Start in its own copy'));
    await _settle(tester);
    expect(s.copies, 1);
    expect(tester.widget<TaskScreen>(find.byType(TaskScreen)).taskId, 'new1');
    expect(lastInFolder, isTrue);   // your usual choice is untouched
    expect(tester.takeException(), isNull);
  });

  testWidgets('Not now: nothing starts, the words stay on the phone, with the same button there', (tester) async {
    final s = await newTaskRefused(tester);
    await tester.tap(find.text('Not now'));
    await _settle(tester);
    expect(s.copies, 0);
    expect(s.waiting().single.text, 'add a footer');
    expect(find.byType(TaskScreen), findsNothing);
    await tester.pumpWidget(MaterialApp(home: PhoneNotesScreen(store: s)));
    await _settle(tester);
    await tester.tap(find.text('Start in its own copy'));
    await _settle(tester);
    expect(s.copies, 1);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a memo: the same choice again, in its own copy; Not now does nothing', (tester) async {
    final got = <bool>[];
    Future<void> go(BuildContext c, _Mac s) async => got.add(await actOrCopy(c, s, 'aaaa0002', {'action': 'start', 'project': 'demo'}));
    var s = await _show(tester, go);
    await tester.tap(find.text('Start in its own copy'));
    await _settle(tester);
    expect(s.did.last, {'action': 'start', 'project': 'demo', 'where': 'copy'});
    s = await _show(tester, go);
    await tester.tap(find.text('Not now'));
    await _settle(tester);
    expect(s.did, hasLength(1));
    expect(got, [true, false]);
  });
}
