// Start asks where when DevOS only guessed (2026-12-25), and a new project can be based on an existing one.
import 'package:devos_phone/start_where.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Json? _got;

Future<void> _ask(WidgetTester tester, Future<Json?> Function(BuildContext, Store) ask) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(411, 890);
  addTearDown(tester.view.reset);
  _got = null;
  final store = Store()..projects = ['agent-portal', 'pay-server', 'driver-app'];
  await tester.pumpWidget(MaterialApp(
    home: Scaffold(body: Builder(builder: (c) => TextButton(onPressed: () async => _got = await ask(c, store), child: const Text('go')))),
  ));
  await tester.tap(find.text('go'));
  await tester.pumpAndSettle();
}

Future<Json?> _where(BuildContext c, Store s) => askWhere(c, s, guess: 'agent-portal', newName: 'agent-app', basedOn: 'agent-portal');

void main() {
  test('asks for an app of its own or an unsure guess, not for a sure one', () {
    expect(unsureWhere({'confidence': 0.9, 'new_name': 'agent-app'}), isTrue);
    expect(unsureWhere({'confidence': 0.5}), isTrue);
    expect(unsureWhere({'confidence': 0.7, 'new_name': ''}), isFalse);
    expect(newProjectLabel({'based_on': 'agent-portal'}), 'New project based on agent-portal');
  });

  testWidgets('the new project, with its reference filled in', (tester) async {
    await _ask(tester, _where);
    expect(find.text("DevOS's guess: work inside this project"), findsOneWidget);
    await tester.tap(find.text('New project: agent-app'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Create and start'));
    await tester.pumpAndSettle();
    expect(_got, {'action': 'new_project', 'project': 'agent-app', 'based_on': 'agent-portal'});
    expect(tester.takeException(), isNull);
  });

  testWidgets('the guess, or closing it to start nothing', (tester) async {
    await _ask(tester, _where);
    await tester.tap(find.text('agent-portal'));
    await tester.pumpAndSettle();
    expect(_got, {'action': 'start', 'project': 'agent-portal'});
    await _ask(tester, _where);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(_got, isNull);
  });

  testWidgets('a name already taken, or not a folder name, cannot be created', (tester) async {
    await _ask(tester, (c, s) => askNewProject(c, s));
    Future<bool> ok(String name) async {
      await tester.enterText(find.byType(TextField).first, name);
      await tester.pump();
      return tester.widget<FilledButton>(find.byType(FilledButton)).onPressed != null;
    }

    expect(await ok('pay-server'), isFalse);
    expect(await ok('Agent App'), isFalse);
    expect(await ok('agent-app'), isTrue);
  });
}
