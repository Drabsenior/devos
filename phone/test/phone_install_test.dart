// New apps the Mac installs on this phone itself (ADR 0029): what the phone shows while it happens, why it didn't when it
// couldn't, and the download then; Install for the other Flutter apps. `SHOTS=<folder> flutter test --update-goldens
// test/phone_install_test.dart` saves pictures.
import 'dart:io';

import 'package:devos_phone/phone_run_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/waiting.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Mac extends Store {
  final did = <String>[];
  List<Json> installs = [];
  String? not;
  @override
  Future<void> putAgain() async => did.add('put again');
  @override
  Future<void> installUpdate() async => did.add('download');
  @override
  Future<void> keepBuild(String taskId) async => did.add('keep $taskId');
  @override
  Future<String?> keepAndInstall(String taskId) async {
    did.add('keep and install $taskId');
    return not;
  }

  @override
  Future<void> tellWhere() async => did.add('where');
  @override
  Future<void> fetchApp(String id) async => did.add('get $id');
  @override
  Future<Json> installApp({String? project, String? taskId, String? folder, String? id}) async {
    did.add('install ${project ?? taskId ?? folder ?? id}');
    return {};
  }

  @override
  Future<String?> tailnetIp() async => '100.64.0.9';
  @override
  Future<int?> adbPort() async => 41000;
  @override
  Future<Json> linkPhone(String host, int port) async => {'state': 'linked', 'port': port};
  @override
  Future<void> runNotification({required bool show, String? title, String? text}) async {}
  @override
  Future<Json> phoneRun({bool projects = false}) async => {
        'link': {'state': 'linked', 'port': 41000},
        'run': null,
        'installs': installs,
        if (projects)
          'projects': [
            {'project': 'taxi-pay-passenger-flutter', 'folder': '~/taxi_pay_passenger_flutter', 'path': '/x/a', 'package': 'com.shop.passenger', 'linked': true},
            {'project': 'gym', 'folder': '~/gym', 'path': '/x/gym', 'package': 'com.gym', 'linked': false},
          ],
      };
}

Json _app(String state, {String? put}) => {'app': 'phone', 'state': state, 'unknown': false, 'error': null, 'size': state == 'ready' ? 42000000 : null, 'put': put};
Json _waits({List<Json> steps = const [], List<Json> apps = const [], Json? building}) => {
      'steps': steps,
      'install': apps.isEmpty ? null : {'key': 'install', 'project': 'devos-app', 'apps': apps, 'building': building, 'service': false, 'since': null, 'later': false},
      'count': steps.length + (apps.isEmpty ? 0 : 1),
    };
Json _install(String state, {String? message}) =>
    {'id': 'i1', 'project': 'shop', 'task_id': null, 'folder': '/x/shop', 'package': 'com.shop', 'state': state, 'message': message, 'size': 30000000, 'at': '2026-12-31T10:00:00Z'};

void main() {
  setUpAll(() async {
    if (Platform.environment['SHOTS'] == null) return;
    final root = File(Platform.resolvedExecutable).parent.parent.parent.parent.parent.path;   // flutter/bin/cache/…
    final fonts = [for (final p in [root, '${Platform.environment['HOME']}/Development/flutter/bin/cache']) Directory('$p/artifacts/material_fonts')].firstWhere((d) => d.existsSync());
    Future<ByteData> read(String f) async => ByteData.sublistView(File('${fonts.path}/$f').readAsBytesSync());
    await (FontLoader('Roboto')..addFont(read('Roboto-Regular.ttf'))..addFont(read('Roboto-Medium.ttf'))).load();
    await (FontLoader('MaterialIcons')..addFont(read('MaterialIcons-Regular.otf'))).load();
  });

  Future<void> open(WidgetTester t, _Mac s, Widget page) async {
    SharedPreferences.setMockInitialValues({});
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
    onMac = false;
    t.view.physicalSize = const Size(360, 800);
    t.view.devicePixelRatio = 1;
    addTearDown(() {
      onMac = true;
      t.view.reset();
    });
    await t.pumpWidget(MaterialApp(theme: ThemeData(colorSchemeSeed: Colors.indigo, brightness: Brightness.dark, fontFamily: 'Roboto'), home: page));
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
    expect(t.takeException(), isNull);
  }

  Future<void> shot(String name) async {
    final dir = Platform.environment['SHOTS'];
    if (dir != null) await expectLater(find.byType(MaterialApp), matchesGoldenFile('$dir/$name.png'));
  }

  testWidgets('while the Mac installs it: it says the app closes, and offers nothing to tap', (t) async {
    final s = _Mac()..waits = _waits(apps: [_app('building')], building: {'app': 'phone', 'line': 'Sending it to your phone: 40%', 'since': null, 'putting': true});
    await open(t, s, WaitingScreen(store: s));
    expect(find.text('Installing the new DevOS on this phone. It closes and opens again by itself.'), findsOneWidget);
    expect(find.text('Sending it to your phone: 40%'), findsOneWidget);
    expect(find.text('Phone app: Built, being installed'), findsOneWidget);
    expect(find.text('Install on this phone'), findsNothing);
    await shot('installing');
  });

  testWidgets("the Mac couldn't: why, the download, and another try", (t) async {
    final s = _Mac()..waits = _waits(apps: [_app('ready', put: 'wireless debugging is off on your phone')]);
    await open(t, s, WaitingScreen(store: s));
    expect(find.text("Your Mac didn't install it: wireless debugging is off on your phone."), findsOneWidget);
    await shot('couldnt');
    await t.tap(find.text('Install on this phone'));
    await t.pump();
    await t.tap(find.text('Let the Mac try again'));
    await t.pump();
    expect(s.did, ['download', 'put again']);
  });

  testWidgets('a finished build of another Flutter app: Keep and install, or only Keep', (t) async {
    final s = _Mac()
      ..not = 'merged into main, but its folder is on mine: nothing was installed'
      ..waits = _waits(steps: [
        {'key': 'task:a1', 'task_id': 'a1', 'project': 'shop', 'title': 'Fix the total', 'at': '2026-12-31T10:00:00Z', 'devos': false, 'phone_app': true, 'later': false, 'merge': 'ready', 'base': 'main', 'conflicts': <String>[]},
      ]);
    await open(t, s, WaitingScreen(store: s));
    await shot('keep');
    await t.tap(find.text('Keep'));
    await t.pump();
    await t.tap(find.text('Keep and install'));
    await t.pump();
    await t.pump(const Duration(seconds: 1));
    expect(s.did, ['keep a1', 'keep and install a1']);
    expect(find.textContaining('nothing was installed'), findsOneWidget);
  });

  testWidgets('Run on phone: Install beside Run, for linked and other apps', (t) async {
    final s = _Mac()..installs = [_install('building', message: "Running Gradle task 'assembleRelease'...")];
    await open(t, s, RunOnPhoneScreen(store: s));
    expect(find.text('Building on your Mac…'), findsOneWidget);
    await shot('run');
    await t.tap(find.text('Install').first);
    await t.pump();
    await t.tap(find.text('Install').last);
    await t.pump();
    expect(s.did, ['install taxi-pay-passenger-flutter', 'install /x/gym']);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets("one the Mac couldn't install can be fetched, or tried again", (t) async {
    final s = _Mac()..installs = [_install('ready', message: "your Mac couldn't reach your phone over wireless debugging (it kept dropping)")];
    await open(t, s, RunOnPhoneScreen(store: s));
    await shot('run-ready');
    await t.tap(find.text('Get it on this phone'));
    await t.pump();
    await t.tap(find.text('Let the Mac try again'));
    await t.pump();
    await t.pump();
    expect(s.did, ['get i1', 'where', 'install i1']);
    await t.pumpWidget(const SizedBox());
  });
}
