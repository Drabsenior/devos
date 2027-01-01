// "Folder on your Mac" (folder_browser.dart): look through folders or type a path, and use one as the project.
import 'dart:io';

import 'package:devos_phone/folder_browser.dart';
import 'package:devos_phone/project_picker.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

Json _f(String path, {bool git = false, String? project}) => {'name': path.split('/').last, 'path': path, 'git': git, 'project': project};
final _tree = <String, Json>{
  '': {'path': '~', 'parent': null, 'usable': false, 'git': false, 'project': null, 'folders': [_f('~/Downloads'), _f('~/notes'), _f('~/taxi-pay-server', git: true, project: 'taxi-pay-server')]},
  '~/Downloads': {'path': '~/Downloads', 'parent': '~', 'usable': false, 'git': false, 'project': null, 'folders': [_f('~/Downloads/rider-app', git: true)]},
  '~/Downloads/rider-app': {'path': '~/Downloads/rider-app', 'parent': '~/Downloads', 'usable': true, 'git': true, 'project': null, 'folders': []},
  '~/notes': {'path': '~/notes', 'parent': '~', 'usable': true, 'git': false, 'project': null, 'folders': []},
};

class _Store extends Store {
  final added = <String>[];
  @override
  Future<List<Json>> projectsToPick() async => [];
  @override
  Future<Json> browseFolders(String path) async => _tree[path == '~' ? '' : path] ?? (throw Exception("there's no folder at $path"));
  @override
  Future<Json> addFolder(String path) async {
    added.add(path);
    final name = path.split('/').last;
    projects = [...projects, name];
    return {'project': name};
  }
}

String? _got;
Future<void> _open(WidgetTester tester, Future<String?> Function(BuildContext) sheet) async {
  SharedPreferences.setMockInitialValues({});
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(411, 900);
  addTearDown(tester.view.reset);
  _got = null;
  await tester.pumpWidget(MaterialApp(home: Scaffold(body: Builder(builder: (context) => TextButton(onPressed: () async => _got = await sheet(context), child: const Text('open'))))));
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

Future<void> _tap(WidgetTester tester, String text) async {
  await tester.tap(find.text(text));
  await tester.pumpAndSettle();
}

bool _canUse(WidgetTester tester) => tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Use this folder')).onPressed != null;

void main() {
  setUpAll(() async {
    final sdk = Platform.environment['FLUTTER_ROOT'];
    if (Platform.environment['SHOTS'] == null || sdk == null) return;
    for (final f in {'Roboto': 'Roboto-Regular.ttf', 'MaterialIcons': 'MaterialIcons-Regular.otf'}.entries) {
      await (FontLoader(f.key)..addFont(File('$sdk/bin/cache/artifacts/material_fonts/${f.value}').readAsBytes().then((b) => ByteData.sublistView(b)))).load();
    }
  });

  testWidgets('from the project list, into a folder, and use it', (tester) async {
    final s = _Store();
    await _open(tester, (c) => pickProject(c, s, current: 'general'));
    await _tap(tester, 'Folder on your Mac…');
    expect(_canUse(tester), isFalse);   // the home folder isn't a project
    final shots = Platform.environment['SHOTS'];
    if (shots != null) await expectLater(find.byType(MaterialApp), matchesGoldenFile('$shots/folders.png'));
    await _tap(tester, 'Downloads');
    await _tap(tester, 'rider-app');
    await _tap(tester, 'Use this folder');
    expect(s.added, ['~/Downloads/rider-app']);
    expect(_got, 'rider-app');
  });

  testWidgets('a typed path; one without git is not for a task', (tester) async {
    final s = _Store();
    await _open(tester, (c) => pickFolder(c, s, needsCode: true));
    await tester.enterText(find.byType(TextField), '~/nope');
    await tester.testTextInput.receiveAction(TextInputAction.go);
    await tester.pumpAndSettle();
    expect(find.text("there's no folder at ~/nope"), findsOneWidget);
    await tester.enterText(find.byType(TextField), '~/notes');
    await tester.testTextInput.receiveAction(TextInputAction.go);
    await tester.pumpAndSettle();
    expect(find.text('No git here, so tasks can\'t run in it.'), findsOneWidget);
    expect(_canUse(tester), isFalse);
  });
}
