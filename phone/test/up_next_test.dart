// Up next (ADR 0033): while a build works, its page records or takes what you want after it, and shows what waits. SHOTS=<folder>
// also saves pictures of the page.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:devos_phone/look.dart' show Look, lookTheme;
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/session.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/talking.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Mac extends Store {
  final typed = <String>[], recorded = <int>[], did = <String>[];
  Sent _took(String text) => Sent(Kept(cid: 'x', at: DateTime.now(), to: 'task:b1', where: '', path: '', text: text), Future.value(const Went(reply: {})));
  @override
  Future<void> loadTaskLog(String taskId) async {}
  @override
  Sent sayNext(String taskId, String text) {
    typed.add(text);
    return _took(text);
  }
  @override
  Sent recordNext(String taskId, String path) {
    recorded.add(File(path).lengthSync());
    return _took('');
  }
  @override
  Future<void> actOnNext(String taskId, String id, String action) async => did.add('$action $id');
  void put(Json change) {
    tasks['b1'] = {...tasks['b1']!, ...change};
    notifyListeners();
  }
}

String _upNext(List<String> texts, {String? held}) =>
    jsonEncode({'items': [for (final (i, t) in texts.indexed) {'id': 'n$i', 'text': t, 'at': '2026-12-29T10:00:00Z', 'voice': i == 0}], 'held': held});

const _two = ['Then put the total at the top of the cart, with the tax written out below it in small letters', 'And a coupon field'];

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 5)));
    await tester.pump(const Duration(milliseconds: 100));
  }
}

Future<_Mac> _open(WidgetTester tester, {String status = 'running', String? upNext, Size size = const Size(384, 832)}) async {
  SharedPreferences.setMockInitialValues({});
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = size;   // the developer's phone (1080 × 2340 at 450 dpi)
  addTearDown(tester.view.reset);
  final s = _Mac()..synced = true;
  await tester.runAsync(() async => s.keeper = Keeper(await Store.home()));
  s.tasks['b1'] = {'id': 'b1', 'project': 'card-api', 'status': status, 'prompt': 'Add a cart to the shop, with a page of its own', 'session_id': 's', 'branch': 'devos/b1', 'worktree': '/w',
    'run_model': 'claude-opus-5-5', 'created_at': '2026-12-29T10:00:00Z', 'updated_at': '2026-12-29T10:00:00Z', 'up_next': upNext};
  s.log['b1'] = [for (var i = 0; i < 14; i++) {'id': i, 'task_id': 'b1', 'kind': 'text', 'at': '2026-12-29T10:00:${10 + i}Z', 'data': {'text': 'Step $i of the work'}}];
  await tester.pumpWidget(RepaintBoundary(child: MaterialApp(debugShowCheckedModeBanner: false, theme: lookTheme(const Look(), Brightness.light), home: TaskScreen(store: s, taskId: 'b1'))));
  await _settle(tester);
  return s;
}

/// The recorder has one lock for the whole app: a page still open when its test ends would keep it from the next one.
Future<void> _close(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await _settle(tester);
}

Future<void> _shot(WidgetTester tester, String name) async {
  final dir = Platform.environment['SHOTS'];
  if (dir == null) return;
  await tester.runAsync(() async {
    final image = await tester.firstRenderObject<RenderRepaintBoundary>(find.byType(RepaintBoundary).first).toImage(pixelRatio: 2);
    File('$dir/$name.png').writeAsBytesSync((await image.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List());
  });
}

/// A microphone that hears a second of sound as soon as it's on. (Not MockStreamHandler: a channel nobody listens to then
/// keeps the test from ending.)
void _microphone() {
  final m = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  m.setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (c) async {
    final id = (c.arguments as Map)['recorderId'], sound = 'com.llfbandit.record/eventsRecord/$id';
    if (c.method == 'create') {
      m.setMockMethodCallHandler(MethodChannel('com.llfbandit.record/events/$id'), (_) async => null);
      m.setMockMethodCallHandler(MethodChannel(sound), (l) async {
        if (l.method == 'listen') Timer(const Duration(milliseconds: 50), () => m.handlePlatformMessage(sound, const StandardMethodCodec().encodeSuccessEnvelope(Uint8List(32000)), (_) {}));
        return null;
      });
    }
    if (c.method == 'stop') m.handlePlatformMessage(sound, null, (_) {}).ignore();   // the end of the sound
    return c.method == 'hasPermission' ? true : null;
  });
}

void main() {
  setUpAll(() async {
    final fonts = '${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts';
    for (final (family, file) in [('Roboto', 'Roboto-Regular.ttf'), ('MaterialIcons', 'MaterialIcons-Regular.otf')]) {
      await (FontLoader(family)..addFont(Future.value(ByteData.sublistView(File('$fonts/$file').readAsBytesSync())))).load();
    }
  });
  setUp(_microphone);

  testWidgets('a build at work: record, Stop and send, and it is on its way', (tester) async {
    final s = await _open(tester);
    await _shot(tester, 'working');
    await tester.tap(find.byTooltip('Record a voice memo'));
    await _settle(tester);
    expect(find.textContaining('Recording'), findsOneWidget);
    await _shot(tester, 'recording');
    await tester.tap(find.text('Stop and send'));
    await _settle(tester);
    expect(s.recorded, [44 + 32000]);
    expect(find.byTooltip('Record a voice memo'), findsOneWidget);   // ready for the one after
    expect(tester.takeException(), isNull);
    await _close(tester);
  });

  testWidgets('Cancel sends nothing', (tester) async {
    final s = await _open(tester);
    await tester.tap(find.byTooltip('Record a voice memo'));
    await _settle(tester);
    await tester.tap(find.text('Cancel'));
    await _settle(tester);
    expect(s.recorded, isEmpty);
    await _close(tester);
  });

  testWidgets('the build finishes while you are still talking: the microphone stays on until you are done', (tester) async {
    final s = await _open(tester);
    await tester.tap(find.byTooltip('Record a voice memo'));
    await _settle(tester);
    s.put({'status': 'done'});
    await _settle(tester);
    expect(find.text('Stop and send'), findsOneWidget);
    expect(s.recorded, isEmpty);
    await tester.tap(find.text('Stop and send'));
    await _settle(tester);
    expect(s.recorded, hasLength(1));
    expect(find.text('Ask for a follow-up…'), findsOneWidget);   // then the finished build's own box
    expect(tester.takeException(), isNull);
    await _close(tester);
  });

  testWidgets('the page is closed while you talk: what you said still goes', (tester) async {
    final s = await _open(tester);
    await tester.tap(find.byTooltip('Record a voice memo'));
    await _settle(tester);
    await _close(tester);
    expect(s.recorded, hasLength(1));
    expect(tester.takeException(), isNull);
  });

  group('on the phone, where a memo goes on across pages', () {
    setUp(() {
      keepsTalking = true;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(memoNotice, (_) async => null);
    });
    tearDown(() => keepsTalking = false);

    testWidgets('the page is left and the build finishes: it keeps recording, and Stop sends it up next', (tester) async {
      final s = await _open(tester);
      await tester.tap(find.byTooltip('Record a voice memo'));
      await _settle(tester);
      await tester.pumpWidget(const SizedBox());
      await _settle(tester);
      s.put({'status': 'done'});
      expect(s.talk.recording, isTrue);
      expect(s.recorded, isEmpty);
      s.talk.stop();
      await _settle(tester);
      expect(s.recorded, hasLength(1));
      expect(tester.takeException(), isNull);
    });

    testWidgets('a follow-up being said when the build starts again keeps its Stop button', (tester) async {
      final s = await _open(tester, status: 'done');
      await tester.tap(find.byTooltip('Say it'));
      await _settle(tester);
      s.put({'status': 'running'});
      await _settle(tester);
      expect(find.byTooltip('Stop'), findsOneWidget);
      await tester.runAsync(() => s.talk.cancel());
      await _settle(tester);
      expect(find.byTooltip('Record a voice memo'), findsOneWidget);   // then the box for what comes next
      await _close(tester);
    });
  });

  testWidgets('typed works too', (tester) async {
    final s = await _open(tester);
    await tester.enterText(find.byType(TextField), 'Then a coupon field');
    await _settle(tester);
    await tester.tap(find.byTooltip('Send'));
    await _settle(tester);
    expect(s.typed, ['Then a coupon field']);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, isEmpty);
    await _close(tester);
  });

  testWidgets('half typed when the build finishes, also the second time: the words are in the follow-up box', (tester) async {
    final s = await _open(tester, status: 'done');
    s.put({'status': 'running'});
    await _settle(tester);
    await tester.enterText(find.byType(TextField), 'And then the');
    await _settle(tester);
    s.put({'status': 'done'});
    await _settle(tester);
    expect(find.text('Ask for a follow-up…'), findsOneWidget);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, 'And then the');
    expect(s.keeper.draft('task:b1'), 'And then the');
    await _close(tester);
  });

  testWidgets('what waits shows in order; one is removed after a question', (tester) async {
    final s = await _open(tester, upNext: _upNext(_two));
    expect(find.text('Up next · 2'), findsOneWidget);
    expect(find.textContaining('Starts by itself when this build finishes'), findsOneWidget);
    expect(find.text('Start now'), findsNothing);
    await _shot(tester, 'up-next');
    await tester.tap(find.byTooltip('Remove').last);
    await _settle(tester);
    await tester.tap(find.text('Keep'));
    await _settle(tester);
    expect(s.did, isEmpty);
    await tester.tap(find.byTooltip('Remove').last);
    await _settle(tester);
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    await _settle(tester);
    expect(s.did, ['remove n1']);
    await _close(tester);
  });

  testWidgets('the build failed: it says why they wait, and one tap starts the first', (tester) async {
    final s = await _open(tester, status: 'failed', upNext: _upNext(_two, held: "The build didn't finish."));
    expect(find.textContaining("The build didn't finish."), findsOneWidget);
    await _shot(tester, 'held');
    await tester.tap(find.text('Start now'));
    await _settle(tester);
    expect(s.did, ['start n0']);
    expect(tester.takeException(), isNull);
    await _close(tester);
  });

  testWidgets('a small phone, eight long thoughts, the keyboard up: nothing runs off the page', (tester) async {
    await _open(tester, size: const Size(360, 640), upNext: _upNext(List.filled(8, _two.first)));
    expect(tester.takeException(), isNull);
    await tester.tap(find.byType(TextField));
    tester.view.viewInsets = const FakeViewPadding(bottom: 280);
    await _settle(tester);
    expect(find.text('Up next · 8'), findsOneWidget);
    expect(tester.getRect(find.byType(TextField)).bottom, lessThanOrEqualTo(640 - 280));
    expect(tester.takeException(), isNull);
    await _close(tester);
  });

  testWidgets("a note's page shows them in its build's timeline", (tester) async {
    final s = await _open(tester, upNext: _upNext(_two));
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Builder(builder: (c) => ListView(children: sessionTimeline(c, s, taskId: 'b1'))))));
    await tester.pump();
    await tester.scrollUntilVisible(find.text('Up next · 2'), 200, scrollable: find.byType(Scrollable).first);
    expect(find.text('And a coupon field'), findsOneWidget);
    await _close(tester);
  });

  test('on its way to the Mac: the right address, with its own id', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    SharedPreferences.setMockInitialValues({});
    final was = HttpOverrides.current;
    HttpOverrides.global = null;
    final asked = <String>[];
    final mac = await HttpServer.bind('127.0.0.1', 0);
    mac.listen((q) async {
      final n = await q.fold(0, (int a, b) => a + b.length), cid = q.headers.value('x-devos-cid');
      if (q.method == 'POST') asked.add('${q.uri} $n');
      q.response.headers.contentType = ContentType.json;
      q.response.write(jsonEncode(q.method == 'GET' ? {'receipts': true} : {'received': cid}));
      await q.response.close();
    });
    try {
      final s = Store();
      await s.load();
      s.pairing = Pairing('127.0.0.1', mac.port, 'x' * 20);
      final f = File('${s.keeper.recordings.path}/${newCid()}.aac')..writeAsBytesSync(List.filled(5000, 7));
      expect((await s.recordNext('b1', f.path).went).reply, isNotNull);
      expect((await s.sayNext('b1', 'typed').went).reply, isNotNull);
      expect(asked, ['/api/tasks/b1/next/voice?ext=aac 5000', '/api/tasks/b1/next ${jsonEncode({'text': 'typed'}).length}']);
      expect(f.existsSync(), isFalse);   // the Mac has it
    } finally {
      HttpOverrides.global = was;
      await mac.close(force: true);
    }
  });
}
