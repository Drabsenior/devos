// Mobile parity fixes (2026-12-18): what can be checked without a phone or a Mac.
import 'package:devos_phone/offline_stt.dart';
import 'package:devos_phone/run_status.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  group('which Claude a build ran on (1.1)', () {
    test('model ids read as names', () {
      expect(modelLabel('claude-opus-5-5'), 'Opus 5.5');
      expect(modelLabel('claude-haiku-5-5-20261201'), 'Haiku 5.5');
      expect(modelLabel('claude-sonnet-5'), 'Sonnet 5');
      expect(modelLabel('opus'), 'Opus');
      expect(modelLabel(null), 'Claude');
    });
    test("a build's first line says model, effort, mode and where the choice came from", () {
      expect(sessionText({'model': 'claude-opus-5-5', 'effort': 'xhigh', 'permission_mode': 'auto', 'model_from': 'mac'}),
          'Claude: Opus 5.5 · effort xhigh · auto mode (same as your Mac)');
      expect(sessionText({'model': 'claude-haiku-5-5', 'permission_mode': 'default', 'model_from': 'phone'}),
          'Claude: Haiku 5.5 · asks first (picked on the phone)');
    });
  });

  group('offline voice notes (4.1)', () {
    test("whisper's silence and noise markers are not words", () {
      expect(OfflineSpeech.clean(' [BLANK_AUDIO] '), '');
      expect(OfflineSpeech.clean(' Add a retry  [MUSIC PLAYING] to the upload (music) '), 'Add a retry to the upload');
      expect(OfflineSpeech.clean('Keep [brackets] the developer said'), 'Keep [brackets] the developer said');
    });
  });

  group('Stop while the Mac is out of reach (3.1)', () {
    TestWidgetsFlutterBinding.ensureInitialized();
    test('stays pending, is kept across a restart, and is kept once however often it is pressed', () async {
      SharedPreferences.setMockInitialValues({});
      final s = Store();
      // Never connected, and every request fails (the test binding answers all HTTP with an error): the Mac is out of reach.
      s.pairing = Pairing.parse('devos://pair?host=127.0.0.1&port=1&token=0123456789abcdef0123456789abcdef');
      await s.stop('task0001');
      expect(s.stopState['task0001'], 'pending');
      expect((await SharedPreferences.getInstance()).getStringList('pending_stops'), ['task0001']);
      await s.stop('task0001');
      expect((await SharedPreferences.getInstance()).getStringList('pending_stops'), ['task0001']);

      final after = Store();   // the app restarted, unpaired so it doesn't connect
      await (await SharedPreferences.getInstance()).remove('pairing');
      await after.load();
      expect(after.stopState['task0001'], 'pending');
    });
  });
}
