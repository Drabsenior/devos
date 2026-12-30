// The desktop app reaches the companion on the Mac it runs on, not through Tailscale, and says so when nothing answers
// (2026-12-29: paired to the companion's Tailscale address, which this Mac couldn't reach, it opened empty and said nothing).
import 'dart:convert';
import 'dart:io';

import 'package:devos_phone/desktop_shell.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

const token = '0123456789abcdef0123456789abcdef';
String link(int port) => 'devos://pair?host=100.64.0.1&port=$port&token=$token';

/// A companion on 127.0.0.1 only, as the real one: its status names the Tailscale address.
Future<HttpServer> companion(int port, {String takes = token, int ideasFail = 0}) async {
  final s = await HttpServer.bind('127.0.0.1', port);
  s.listen((q) async {
    final given = q.uri.queryParameters['t'] ?? q.headers.value('authorization')?.replaceFirst('Bearer ', '');
    if (given != takes) return (q.response..statusCode = 403..write('{"error":"forbidden"}')).close().ignore();
    if (q.uri.path == '/ws') {
      (await WebSocketTransformer.upgrade(q)).add(jsonEncode({'type': 'caught_up', 'last_event_id': 7}));
      return;
    }
    if (q.uri.path == '/api/ideas' && ideasFail-- > 0) return (q.response..write('half an ans')).close().ignore();
    final Object body = switch (q.uri.path) {
      '/api/status' => {'tailnet': {'state': 'Running', 'host': '100.64.0.1'}},
      '/api/ideas' => {'ideas': [{'id': 'n1', 'title': 'A note', 'project': 'demo', 'status': 'idea', 'created_at': '2026-12-01T10:00:00Z'}]},
      _ => {},
    };
    (q.response..headers.contentType = ContentType.json..write(jsonEncode(body))).close().ignore();
  });
  return s;
}

Future<void> until(bool Function() ok) async {
  for (var i = 0; i < 80 && !ok(); i++) {
    await Future<void>.delayed(const Duration(milliseconds: 100));
  }
  expect(ok(), isTrue);
}

class _Mac extends Store {
  int tries = 0;
  bool out = true;
  @override
  bool get unreached => out;
  @override
  Future<bool> reconnect() async {
    tries++;
    return false;
  }
  @override
  Future<List<Json>> projectsToPick() async => [];
  @override
  Future<void> refreshSessions() async {}
  @override
  Future<void> refreshDue() async {}
}

void main() {
  if (!onMac) return;   // what only the desktop app does
  TestWidgetsFlutterBinding.ensureInitialized();

  group('connecting', () {
    HttpOverrides? was;
    setUp(() {
      was = HttpOverrides.current;
      HttpOverrides.global = null;   // a real network, to the server above
    });
    tearDown(() => HttpOverrides.global = was);

    test('a saved Tailscale link loads from 127.0.0.1, stays there, and stays saved', () async {
      final mac = await companion(0);
      SharedPreferences.setMockInitialValues({'pairing': link(mac.port)});
      final s = Store();
      await s.load();
      await until(() => s.synced);
      expect(s.ideas.keys, ['n1']);
      expect(s.unreached, isFalse);
      // The Mac said where its Tailscale machine is: that's for the phone.
      expect(s.pairing!.base, 'http://127.0.0.1:${mac.port}');
      expect((await SharedPreferences.getInstance()).getString('pairing'), link(mac.port));
      await s.unpair();
      await mac.close(force: true);
    });

    test('notes that failed to load are asked for again, without a reconnect', () async {
      final mac = await companion(0, ideasFail: 1);
      SharedPreferences.setMockInitialValues({'pairing': link(mac.port)});
      final s = Store();
      await s.load();
      await until(() => s.synced);
      expect(s.ideas, isEmpty);
      await until(() => s.ideas.isNotEmpty);
      await s.unpair();
      await mac.close(force: true);
    });

    test('a companion that is off: said, and loaded once it is back', () async {
      final gone = await companion(0), port = gone.port;
      await gone.close(force: true);
      SharedPreferences.setMockInitialValues({'pairing': link(port)});
      final s = Store();
      await s.load();
      await until(() => s.unreached);
      expect(s.refused, isFalse);
      final mac = await companion(port);
      expect(await s.reconnect(), isTrue);
      expect(s.unreached, isFalse);
      await until(() => s.synced);
      expect(s.ideas.keys, ['n1']);
      await s.unpair();
      await mac.close(force: true);
    });

    test('a companion that no longer takes the token is told apart from one that is off', () async {
      final mac = await companion(0, takes: 'another');
      SharedPreferences.setMockInitialValues({'pairing': link(mac.port)});
      final s = Store();
      await s.load();
      await until(() => s.refused);
      expect(s.unreached, isTrue);
      await s.unpair();
      expect(s.refused, isFalse);
      await mac.close(force: true);
    });
  });

  testWidgets('the message stands in for the empty pages, and goes when DevOS answers', (t) async {
    SharedPreferences.setMockInitialValues({});
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(1400, 900);
    addTearDown(t.view.reset);
    final s = _Mac();
    await t.pumpWidget(MaterialApp(home: DesktopShell(store: s)));
    await t.pump();
    expect(find.text("Can't reach DevOS on this Mac"), findsOneWidget);
    expect(find.text('Paste a new link'), findsNothing);
    await t.tap(find.text('Try again'));
    await t.pump();
    expect(s.tries, 1);
    expect(find.textContaining("Still can't reach DevOS"), findsWidgets);

    s.refused = true;
    s.notifyListeners();
    await t.pump();
    expect(find.text('Paste a new link'), findsOneWidget);

    s.out = false;
    s.notifyListeners();
    await t.pump();
    expect(find.text('Try again'), findsNothing);
    await t.pump(const Duration(seconds: 10));
  });
}
