// A build started in the wrong project can go to the right one (2026-12-27: "I tried to correct the project for that task.
// I couldn't").
import 'dart:io';

import 'package:devos_phone/project_picker.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Mac extends Store {
  final moves = <(String, String, bool)>[];
  @override
  Future<void> loadTaskLog(String taskId) async {}
  @override
  Future<void> refreshProjects() async {}
  @override
  Future<List<Json>> projectsToPick() async => [
        {'name': 'devos-app', 'folder': '/Users/x/devos', 'kind': 'linked'},
        {'name': 'loose-ideas', 'kind': 'ideas'},
      ];
  @override
  Future<({String id, bool kept})> moveTask(String taskId, String project, {required bool inFolder}) async {
    moves.add((taskId, project, inFolder));
    tasks['new1'] = _task('running', project: project, id: 'new1');
    return (id: 'new1', kept: false);
  }
}

Json _task(String status, {String project = 'card-api', String id = 'old1', String? movedTo}) {
  final at = DateTime.now().toUtc().toIso8601String();
  return {'id': id, 'project': project, 'status': status, 'prompt': 'Why can tasks not run?', 'folder': '/Users/x/$project', 'created_at': at, 'updated_at': at, 'moved_to': ?movedTo};
}

Future<_Mac> _open(WidgetTester tester, String status) async {
  SharedPreferences.setMockInitialValues({});
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(411, 890);
  addTearDown(tester.view.reset);
  final s = _Mac()
    ..synced = true
    ..projects = ['card-api', 'devos-app'];
  s.tasks['old1'] = _task(status);
  await tester.pumpWidget(MaterialApp(home: TaskScreen(store: s, taskId: 'old1')));
  await tester.pump(const Duration(milliseconds: 300));
  return s;
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  testWidgets('a stopped task: Change project, pick, Move and start, and its page opens', (tester) async {
    final s = await _open(tester, 'interrupted');
    lastInFolder = false;
    await tester.tap(find.text('Change project'));
    await _settle(tester);
    expect(find.text('loose-ideas'), findsNothing);   // tasks can't work there
    await tester.tap(find.text('devos-app').last);
    await _settle(tester);
    expect(find.text('Move to devos-app?'), findsOneWidget);
    await tester.tap(find.text('Move and start'));
    await _settle(tester);
    expect(s.moves, [('old1', 'devos-app', true)]);   // in the folder, as before
    expect(lastInFolder, false);   // your usual choice is untouched
    expect(tester.widget<TaskScreen>(find.byType(TaskScreen)).taskId, 'new1');
    expect(tester.takeException(), isNull);
  });

  testWidgets('Cancel moves nothing', (tester) async {
    final s = await _open(tester, 'interrupted');
    await tester.tap(find.byType(ProjectButton));   // the name at the top does it too
    await _settle(tester);
    await tester.tap(find.text('devos-app').last);
    await _settle(tester);
    await tester.tap(find.text('Cancel'));
    await _settle(tester);
    expect(s.moves, isEmpty);
  });

  testWidgets('a running task says to stop it first', (tester) async {
    await _open(tester, 'running');
    expect(find.text('Change project'), findsNothing);
    await tester.tap(find.byType(ProjectButton));
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('Stop it first'), findsOneWidget);
  });

  testWidgets('a long project name shows in full beside all the bar\'s buttons', (tester) async {
    // The phone's own font: the test one draws every letter as a wide square.
    final roboto = File('${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts/Roboto-Regular.ttf').readAsBytesSync();
    await (FontLoader('Roboto')..addFont(Future.value(ByteData.sublistView(roboto)))).load();
    const name = 'taxi-pay-driver-flutter';
    final s = await _open(tester, 'interrupted');
    s.tasks['old1'] = _task('interrupted', project: name)..['worktree'] = '/tmp/copy';
    s.projectDetails = [{'name': name, 'works': true}];
    s.notifyListeners();
    await _settle(tester);
    final shown = tester.renderObject<RenderParagraph>(find.descendant(of: find.byType(ProjectButton), matching: find.text(name)));
    expect(shown.didExceedMaxLines, isFalse);
    expect(tester.takeException(), isNull);
  });

  test('a moved task says where it went', () => expect(statusLabel(_task('discarded', movedTo: 'devos-app')), 'Moved to devos-app'));
}
