// "Waiting for you" (ADR 0029): the line at the top, the list with its buttons, the phone's download of its own update, and
// what the Mac shows a notification for. Tests run on a Mac, so the desktop's side of each step is what shows.
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:devos_phone/app_update.dart';
import 'package:devos_phone/mac_attention.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/waiting.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

class _Mac extends Store {
  final did = <String>[];
  @override
  Future<void> keepBuild(String taskId) async => did.add('keep $taskId');
  @override
  Future<void> waitLater(String key) async => did.add('later $key');
  @override
  Future<void> installApps() async => did.add('install');
  @override
  Future<void> restartMac() async => did.add('restart');
  @override
  Future<void> haveApp(String app) async => did.add('have $app');
}

Json build(String id, {bool devos = false, bool later = false, String merge = 'ready', String title = 'Bigger buttons'}) => {
      'key': 'task:$id', 'task_id': id, 'project': devos ? 'devos-app' : 'shop', 'title': title, 'at': '2026-12-28T10:00:00Z', 'devos': devos,
      'later': later, 'merge': merge, 'base': 'main', 'conflicts': merge == 'conflict' ? ['lib/a.dart'] : <String>[],
    };
Json app(String name, String state, {bool unknown = false, String? error}) => {'app': name, 'state': state, 'unknown': unknown, 'error': error, 'size': null};
Json waits({List<Json> steps = const [], List<Json> apps = const [], Json? building, bool service = false, bool later = false}) => {
      'steps': steps,
      'install': apps.isEmpty && !service ? null : {'key': 'install', 'project': 'devos-app', 'apps': apps, 'building': building, 'service': service, 'since': null, 'later': later},
      'count': steps.where((s) => s['later'] != true).length + (apps.isEmpty || later ? 0 : 1),
    };

void main() {
  Future<_Mac> show(WidgetTester t, Json w, {bool banner = false, VoidCallback? open}) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(1000, 1000);
    addTearDown(t.view.reset);
    final s = _Mac()..waits = w;
    await t.pumpWidget(MaterialApp(home: banner ? Scaffold(body: Column(children: [WaitingBanner(store: s, open: open ?? () {})])) : WaitingScreen(store: s)));
    await t.pump();
    return s;
  }

  testWidgets('nothing waits: no line at the top', (t) async {
    await show(t, waits(), banner: true);
    expect(find.byType(InkWell), findsNothing);
    await show(t, waits(steps: [build('a1', later: true)]), banner: true);   // put off
    expect(find.byType(InkWell), findsNothing);
  });

  testWidgets('the line at the top asks for the next step', (t) async {
    var opened = 0;
    await show(t, waits(steps: [build('a1'), build('a2')]), banner: true, open: () => opened++);
    expect(find.text('2 finished builds wait for your next step.'), findsOneWidget);
    await t.tap(find.text('See them'));
    expect(opened, 1);

    final s = await show(t, waits(steps: [build('a1')], apps: [app('mac', 'old'), app('phone', 'old')]), banner: true);
    expect(find.text("DevOS has changes your Mac app and phone app don't have yet."), findsOneWidget);
    expect(find.text('See all (2)'), findsOneWidget);
    await t.tap(find.text('Install'));
    await t.pump();
    expect(s.did, ['install']);
  });

  testWidgets('while it builds, then a restart; the phone app is installed on the phone', (t) async {
    await show(t, waits(apps: [app('mac', 'building'), app('phone', 'building')], building: {'app': 'mac', 'line': 'Building macOS application...', 'since': null}), banner: true);
    expect(find.text('Building the new Mac app…'), findsOneWidget);
    expect(find.text('Install'), findsNothing);

    final s = await show(t, waits(apps: [app('mac', 'restart'), app('phone', 'ready')]), banner: true);
    await t.tap(find.text('Restart DevOS'));
    await t.pump();
    expect(s.did, ['restart']);

    await show(t, waits(apps: [app('phone', 'ready')]), banner: true);
    expect(find.text('The new phone app is ready. Open DevOS on your phone to install it.'), findsOneWidget);
  });

  testWidgets('the list: each finished build with its step', (t) async {
    final s = await show(t, waits(steps: [build('a1', devos: true), build('a2', title: 'Fix the total'), build('a3', merge: 'conflict', title: 'Clashing one'), build('a4', later: true, title: 'Another day')]));
    expect(find.text('Finished builds to keep (3)'), findsOneWidget);
    expect(find.text('Put off until tomorrow'), findsOneWidget);
    expect(find.text('Built, but not in DevOS yet.'), findsOneWidget);
    expect(find.text('It clashes with newer work in main: a.dart'), findsOneWidget);
    expect(find.text('Have Claude fix it'), findsOneWidget);
    await t.tap(find.text('Keep and install'));   // DevOS's own
    await t.pump();
    await t.tap(find.text('Keep').first);         // another project's
    await t.pump();
    await t.tap(find.text('Tomorrow').first);
    await t.pump();
    expect(s.did, ['keep a1', 'keep a2', 'later task:a1']);
  });

  testWidgets('the list: why a build failed, an app of an unknown version, the background service', (t) async {
    await show(t, waits(apps: [app('mac', 'failed', error: 'lib/main.dart:3:7: Error')], service: true));
    expect(find.textContaining('lib/main.dart:3:7: Error'), findsOneWidget);
    expect(find.text('Try again'), findsOneWidget);
    expect(find.text("DevOS's background service has changes too"), findsOneWidget);

    final s = await show(t, waits(apps: [app('phone', 'old', unknown: true)]));
    await t.tap(find.text("It's up to date"));
    await t.pump();
    expect(s.did, ['have phone']);
    expect(t.takeException(), isNull);
  });

  test('a macOS notification for what needs you or finished, not for updates', () {
    Json n(String sound, Json data) => {'id': 1, 'sound': sound, 'data': data};
    expect(wantsYou(n('loud', {'screen': 'waiting'})), isTrue);
    expect(wantsYou(n('done', {'task_id': 'a1'})), isTrue);
    expect(wantsYou(n('loud', {'chat_id': 'c1'})), isTrue);
    expect(wantsYou(n('quiet', {'task_id': 'a1'})), isFalse);
    expect(wantsYou(n('quiet', {'screen': 'usage'})), isFalse);
  });

  testWidgets('it goes to macOS once, with the number on the Dock icon', (t) async {
    final sent = <MethodCall>[];
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('devos/attention'), (c) async {
      sent.add(c);
      return c.method == 'ask' ? false : null;
    });
    final s = _Mac();
    MacAttention at = MacAttention()..start(s, GlobalKey());
    await t.pump();
    expect(at.denied, isTrue);
    s.waits = waits(steps: [build('a1')]);
    s.notifyListeners();
    s.notifyListeners();
    s.popup.value = {'id': 7, 'title': 'DevOS', 'body': 'x', 'sound': 'loud', 'data': {'screen': 'waiting'}};
    s.popup.value = {'id': 8, 'title': 'DevOS', 'body': 'y', 'sound': 'quiet', 'data': {'screen': 'usage'}};
    await t.pump();
    expect(sent.map((c) => c.method), ['ask', 'badge', 'notify']);
    expect(sent[1].arguments, 1);
    expect((sent[2].arguments as Map)['data'], {'screen': 'waiting'});
  });

  group('fetching the new phone app', () {
    final bytes = List<int>.generate(500000, (i) => i * 7 % 251), sum = sha256.convert(bytes).toString();
    late HttpServer server;
    late Directory dir;
    final asked = <String?>[];
    var version = 'aaaa';
    // Drops the connection after `upTo` bytes, the first `drops` times.
    var drops = 0, upTo = 0;
    var says = sum;
    setUp(() async {
      HttpOverrides.global = null;   // a real server, on this Mac
      asked.clear();
      version = 'aaaa';
      drops = upTo = 0;
      says = sum;
      dir = Directory.systemTemp.createTempSync('devos-update-');
      AppUpdate.folder = () async => dir;
      AppUpdate.pause = const Duration(milliseconds: 5);
      server = await HttpServer.bind('127.0.0.1', 0);
      server.listen((q) async {
        final range = q.headers.value('range');
        asked.add(range);
        final from = int.parse(range?.replaceAll(RegExp(r'\D'), '') ?? '0');
        final rest = bytes.sublist(from), cut = drops > 0;
        if (cut) drops--;
        final sock = await q.response.detachSocket(writeHeaders: false);
        sock.write('HTTP/1.1 ${from > 0 ? '206 Partial Content' : '200 OK'}\r\ncontent-length: ${rest.length}\r\nx-sha256: $says\r\nx-build: $version\r\nconnection: close\r\n\r\n');
        sock.add(cut ? rest.sublist(0, upTo) : rest);
        await sock.flush().catchError((_) {});
        await sock.close().catchError((_) {});
      });
    });
    tearDown(() async {
      await server.close(force: true);
      dir.deleteSync(recursive: true);
    });
    Future<File> fetch([void Function(double)? p]) => AppUpdate.fetch('http://127.0.0.1:${server.port}/x', const {}, p ?? (_) {});

    test('a link that keeps dropping: it goes on from where it stopped', () async {
      drops = 3;
      upTo = 100000;
      var last = 0.0;
      final f = await fetch((p) => last = p);
      expect(sha256.convert(f.readAsBytesSync()).toString(), sum);
      expect(asked, [null, 'bytes=100000-', 'bytes=200000-', 'bytes=300000-']);
      expect(last, 1);
      expect(f.path, endsWith('/update/aaaa.apk'));
      f.setLastModifiedSync(DateTime(2020));
      expect((await fetch()).lastModifiedSync(), DateTime(2020));   // turned down, then again: not fetched twice
      await AppUpdate.clean('aaaa');
      expect(f.existsSync(), isFalse);
    });

    test('a piece of an older version is thrown away', () async {
      File('${dir.path}/update/old.part')
        ..createSync(recursive: true)
        ..writeAsBytesSync([1, 2, 3]);
      final f = await fetch();
      expect(sha256.convert(f.readAsBytesSync()).toString(), sum);
      expect(Directory('${dir.path}/update').listSync().length, 1);
    });

    test('damaged: said, and nothing is installed', () async {
      says = 'f' * 64;
      await expectLater(fetch(), throwsA(predicate((e) => '$e'.contains('damaged'))));
      expect(Directory('${dir.path}/update').listSync(), isEmpty);
    });

    test('no answer at all: it gives up, and keeps the piece for the next try', () async {
      drops = 100;
      upTo = 1000;
      final first = fetch().catchError((e) => File('$e'));
      await Future.delayed(const Duration(milliseconds: 200));
      upTo = 0;
      expect((await first).path, contains('goes on from here'));
      drops = 0;
      final f = await fetch();
      expect(asked.last, isNot(null));
      expect(sha256.convert(f.readAsBytesSync()).toString(), sum);
    });
  });
}
