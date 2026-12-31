// A "needs you" alert you missed rings twice more (asked 2026-12-31). The phone tells the Mac when DevOS is on its screen,
// so what you saw isn't rung again: when you come back to it, when it reconnects, and when an alert arrives while you look.
import 'dart:convert';
import 'dart:io';

import 'package:devos_phone/store.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Real extends HttpOverrides {}

void main() {
  test('the phone says when you are looking at DevOS, and only then', () => HttpOverrides.runWithHttpOverrides(() async {
        final binding = TestWidgetsFlutterBinding.ensureInitialized();
        SharedPreferences.setMockInitialValues({});
        final home = Directory.systemTemp.createTempSync('devos-seen-');
        Store.home = () async => home;
        onMac = false;
        var seen = 0, id = 0;
        WebSocket? socket;
        final mac = await HttpServer.bind('127.0.0.1', 0);
        mac.listen((q) async {
          if (q.uri.path == '/ws') {
            socket = await WebSocketTransformer.upgrade(q);
            socket!.add(jsonEncode({'type': 'caught_up', 'last_event_id': 0}));
            return;
          }
          if (q.method == 'POST' && q.uri.path == '/api/notices/seen') seen++;
          q.response
            ..headers.contentType = ContentType.json
            ..write('{}');
          await q.response.close();
        });
        addTearDown(() async {
          onMac = Platform.isMacOS;
          await socket?.close();
          await mac.close(force: true);
          home.deleteSync(recursive: true);
        });
        Future<void> settle() => Future<void>.delayed(const Duration(milliseconds: 300));
        void alert() => socket!.add(jsonEncode({'type': 'event', 'event': {'id': 0, 'kind': 'notice', 'data': {'id': ++id, 'sound': 'loud', 'title': 'DevOS', 'body': 'demo', 'data': {}}}}));

        final s = Store()..pairing = Pairing('127.0.0.1', mac.port, 'x' * 20);
        binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        s.didChangeAppLifecycleState(AppLifecycleState.resumed);   // opened: it connects
        await settle();
        expect(seen, greaterThan(0));

        var before = seen;
        alert();   // while you look
        await settle();
        expect(seen, before + 1);

        for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
          binding.handleAppLifecycleStateChanged(state);
          s.didChangeAppLifecycleState(state);
        }
        before = seen;
        alert();   // put away: this one can be missed
        await settle();
        expect(seen, before);

        onMac = true;   // the Mac app being open says nothing about you seeing your phone
        binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        s.didChangeAppLifecycleState(AppLifecycleState.resumed);
        alert();
        await settle();
        expect(seen, before);
      }, _Real()));
}
