// Nothing typed or recorded on the phone is lost (ADR 0024): it stays on the phone until the Mac answers that it has it. The
// Mac here is a small real server that can be off, refuse, break off halfway, or answer something that only looks right; it
// takes an item once by its id, as the companion does (companion/scripts/kept-test.ts checks that side).
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:devos_phone/compose.dart';
import 'package:devos_phone/inbox_screen.dart';
import 'package:devos_phone/memo.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/phone_notes.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/talking.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// What the Mac does with the next requests.
enum Does { take, takeThenBreakOff, breakOff, refuse, folderBusy, html, okWithoutReceipt, otherReceipt, error500, forbid, old }

class FakeMac {
  HttpServer? _s;
  int port = 0;
  Does does = Does.take;
  Duration slow = Duration.zero;
  String words = 'the words you said';
  final taken = <String, Map<String, dynamic>>{};   // by the phone's id: what it holds
  final asked = <String>[];   // every request that brought something
  Iterable<String> get texts => taken.values.map((t) => '${t['text'] ?? t['message']}');

  Future<void> on() async {
    final s = _s = await HttpServer.bind('127.0.0.1', port);
    port = s.port;
    s.listen(_answer);
  }
  Future<void> off() async => _s?.close(force: true);

  Future<void> _answer(HttpRequest q) async {
    final path = q.uri.path, res = q.response;
    void say(int status, Object body) => res..statusCode = status..headers.contentType = ContentType.json..write(body is String ? body : jsonEncode(body))..close().ignore();
    if (q.method != 'POST') return say(200, path == '/api/status' ? {'receipts': does != Does.old} : {});
    final bytes = await q.fold(<int>[], (List<int> a, b) => a..addAll(b)), cid = q.headers.value('x-devos-cid');
    if (path == '/api/transcribe') return words.isEmpty ? say(422, {'error': "Didn't catch any words"}) : say(200, {'text': words});
    if (cid == null) return say(200, {});
    asked.add('$path $cid');
    await Future<void>.delayed(slow);
    void take() => taken.putIfAbsent(cid, () => path.endsWith('/voice') ? {'path': '${q.uri}', 'text': 'audio', 'bytes': bytes.length} : {'path': path, ...jsonDecode(utf8.decode(bytes)) as Json});
    Future<void> breakOff() async => (await res.detachSocket(writeHeaders: false)).destroy();
    switch (does) {
      case Does.take || Does.old:
        take();
        final edit = path.endsWith('/edit') ? taken[cid]! : null;   // corrected words: the item as it is with them
        say(200, {
          'item': {'id': edit == null ? 'i-$cid' : path.split('/')[3], 'text': edit?['text'] ?? '', 'status': edit == null ? 'routing' : 'new', 'created_at': '2026-12-27T10:00:00Z'},
          'received': cid,
        });
      case Does.takeThenBreakOff:
        take();
        await breakOff();
      case Does.breakOff:
        await breakOff();
      case Does.refuse:
        say(400, {'error': 'no such chat'});
      case Does.folderBusy:   // another session works in your folder: only a copy is taken
        if ((jsonDecode(utf8.decode(bytes)) as Json)['where'] == 'folder') return say(400, {'error': 'already working in this folder', 'code': 'folder_busy'});
        take();
        say(201, {'task': {'id': 'cc01', 'project': 'demo', 'status': 'running', 'prompt': 'x'}, 'received': cid});
      case Does.html:   // a page of a hotel's Wi-Fi, say
        say(200, '<html>Please log in</html>');
      case Does.okWithoutReceipt:
        say(200, {'item': {'id': 'x'}});
      case Does.otherReceipt:
        say(200, {'item': {'id': 'x'}, 'received': 'someoneelses'});
      case Does.error500:
        say(500, {'error': 'oops'});
      case Does.forbid:
        say(403, {'error': 'forbidden'});
    }
  }
}

late Directory home;
late FakeMac mac;

/// The app as it starts: whatever is on the phone is all it knows.
Future<Store> start() async {
  Store.home = () async => home;
  final s = Store();
  await s.load();
  return s..pairing = Pairing('127.0.0.1', mac.port, 'x' * 20);
}

List<String> onDisk([String dir = 'kept']) => Directory('${home.path}/$dir').listSync().map((f) => f.uri.pathSegments.last).toList();
File sound(String name, {int seconds = 2, String dir = 'voice-recording', bool finished = true}) {
  final n = seconds * 32000;
  return File('${home.path}/$dir/$name')..parent.createSync(recursive: true)..writeAsBytesSync([...(name.endsWith('.wav') ? wavHeader(finished ? n : 0) : const []), ...List.filled(n, 7)]);
}

void main() {
  HttpOverrides? was;
  setUp(() async {
    onMac = false;   // the phone's words, wherever this runs
    was = HttpOverrides.current;
    HttpOverrides.global = null;   // a real network, to the server above
    TestWidgetsFlutterBinding.ensureInitialized();
    SharedPreferences.setMockInitialValues({});
    home = Directory.systemTemp.createTempSync('devos-kept-');
    mac = FakeMac();
    await HttpOverrides.runZoned(() => mac.on());
  });
  tearDown(() async {
    onMac = Platform.isMacOS;
    HttpOverrides.global = was;
    await mac.off();
    home.deleteSync(recursive: true);
  });

  /// Past the test framework, which answers every request with an error.
  Future<void> real(Future<void> Function() f) => HttpOverrides.runWithHttpOverrides(f, _Real());

  group('sending', () {
    test('the Mac is off: it is on the phone before anything is tried, and still there after', () => real(() async {
          final s = await start();
          await mac.off();
          final sent = s.addThought('written on the train');
          expect(onDisk(), ['${sent.kept.cid}.json']);   // at once: before the first moment of waiting
          final w = await sent.went;
          expect(w.reply, isNull);
          expect(w.refused, isNull);
          expect(s.waiting().single.text, 'written on the train');
          expect(keptState(s.waiting().single), contains('goes to your Mac when it answers'));
          expect(onDisk(), hasLength(1));
        }));

    test('it goes when the Mac answers again, once, and only then leaves the phone', () => real(() async {
          final s = await start();
          await mac.off();
          await s.addThought('one').went;
          await s.addThought('two').went;
          await mac.on();
          await s.sendKept();
          expect(mac.texts, ['one', 'two']);
          expect(s.waiting(), isEmpty);
          expect(onDisk(), isEmpty);
        }));

    for (final d in [Does.breakOff, Does.html, Does.okWithoutReceipt, Does.otherReceipt, Does.error500, Does.forbid]) {
      test('an answer that is not a clear yes keeps it: ${d.name}', () => real(() async {
            final s = await start();
            mac.does = d;
            final w = await s.addThought('kept through ${d.name}').went;
            expect((w.reply, w.refused), (null, null));
            expect(s.waiting().single.refused, isFalse);
            expect(onDisk(), hasLength(1));
            mac.does = Does.take;
            await s.sendKept();
            expect(mac.texts, ['kept through ${d.name}']);
            expect(onDisk(), isEmpty);
          }));
    }

    test('the Mac took it but the answer was lost: sent again, with the same id, it is there once', () => real(() async {
          final s = await start();
          mac.does = Does.takeThenBreakOff;
          final sent = s.addThought('only once');
          expect((await sent.went).reply, isNull);
          expect(s.waiting(), hasLength(1));
          mac.does = Does.take;
          await s.sendKept();
          expect(mac.asked, ['/api/inbox ${sent.kept.cid}', '/api/inbox ${sent.kept.cid}']);
          expect(mac.taken, hasLength(1));
          expect(s.waiting(), isEmpty);
        }));

    test('Send now while it is already being sent: one request', () => real(() async {
          final s = await start();
          mac.slow = const Duration(milliseconds: 150);
          final sent = s.addThought('no hurry');
          await Future.wait([sent.went, s.sendKept(), s.sendKept(only: sent.kept)]);
          expect(mac.taken, hasLength(1));
          expect(s.waiting(), isEmpty);
        }));
    test("what Android's recorder puts before the sound is left out: macOS wouldn't open the recording", () {
      final setup = [0xff, 0xf9, 0x60, 0x40, 0x01, 0x3f, 0xfc, 0x14, 0x08], sound = [0xff, 0xf9, 0x60, 0x40, 0x20, 0xff, 0xfc, ...List.filled(256, 0x2d)];
      expect(withoutSetup(Uint8List.fromList(setup)), isEmpty);
      expect(withoutSetup(Uint8List.fromList([...setup, ...sound])), sound);
      expect(withoutSetup(Uint8List.fromList(sound)), sound);
      expect(withoutSetup(Uint8List.fromList([1, 2, 3])), [1, 2, 3]);
    });


    test('the app is closed and opened again: everything is still there, and goes', () => real(() async {
          await mac.off();
          final s = await start();
          await s.noteSay('0a0a0a0a', 'fix the login', code: true).went;
          await s.startTask('demo', 'add a footer').went;
          await s.addReminder('renew the domain', due: '2027-02-01').went;
          await s.sayAnswers('ff00', {'Which one?': 'The blue one'}).went;
          await mac.on();
          final again = await start();
          expect(again.waiting().map((k) => k.text), ['fix the login', 'add a footer', 'renew the domain', 'The blue one']);
          await again.sendKept();
          expect(mac.taken.values.map((t) => t['path']), unorderedEquals(['/api/ideas/0a0a0a0a/say', '/api/tasks', '/api/ideas', '/api/approvals/ff00']));
          expect(mac.taken.values.map((t) => t['late']), everyElement(true));   // said earlier: a "yes" in it approves nothing new
          expect(mac.taken.values.firstWhere((t) => t['path'] == '/api/ideas')['due_at'], '2027-02-01');
          expect(again.waiting(), isEmpty);
          expect((await start()).waiting(), isEmpty);
        }));

    test('closed in the middle of sending: sent again after the restart, there once', () => real(() async {
          final s = await start();
          mac.slow = const Duration(milliseconds: 200);
          final sent = s.addThought('halfway');
          await Future<void>.delayed(const Duration(milliseconds: 80));   // the Mac has the request, the phone no answer
          final again = await start();
          expect(again.waiting().single.text, 'halfway');
          await Future.wait([again.sendKept(), sent.went]);
          expect(mac.taken, hasLength(1));
          expect(again.waiting(), isEmpty);
        }));

    test('refused: kept with the reason, not tried over and over, and it can go as a new note', () => real(() async {
          final s = await start();
          mac.does = Does.refuse;
          final w = await s.chatSay('c1', 'to a chat that is gone').went;
          expect(w.refused, 'no such chat');
          final k = s.waiting().single;
          expect(keptState(k), "Still on your phone. Your Mac didn't take it: no such chat");
          await s.sendKept();   // the first round after a start tries it once more
          final n = mac.asked.length;
          await s.sendKept();
          expect(mac.asked, hasLength(n));
          mac.does = Does.take;
          await s.sendAsNote(k).went;
          expect(mac.texts, ['to a chat that is gone']);
          expect(mac.taken.values.single['path'], '/api/inbox');
          expect(onDisk(), isEmpty);
        }));

    test('your folder is busy: the task waits here, also after a restart, and goes to its own copy', () => real(() async {
          final s = await start();
          mac.does = Does.folderBusy;
          final w = await s.startTask('demo', 'a second task', inFolder: true).went;
          expect(w.refused, contains('already working'));
          expect(s.waiting().single.folderBusy, isTrue);
          final again = await start();
          final k = again.waiting().single;
          expect(k.folderBusy, isTrue);
          final copy = await again.startInCopy(k).went;
          expect((copy.reply!['task'] as Json)['id'], 'cc01');
          expect(again.tasks['cc01'], isNotNull);   // its page can open right away
          expect(mac.taken.values.single['prompt'], 'a second task');
          expect(mac.taken.values.single.containsKey('where'), isFalse);
          expect(again.waiting(), isEmpty);
          expect(onDisk(), isEmpty);
        }));

    test('messages to one place arrive in order; one refused does not hold up the next', () => real(() async {
          final s = await start();
          await mac.off();
          await s.chatSay('c1', 'first').went;
          await s.chatSay('c1', 'second').went;
          await mac.on();
          await s.chatSay('c1', 'third').went;
          expect(mac.texts, ['first', 'second', 'third']);
          mac.does = Does.refuse;
          await s.chatSay('c1', 'refused').went;
          mac.does = Does.take;
          await s.chatSay('c1', 'fourth').went;
          expect(mac.texts.last, 'fourth');
          expect(s.waiting().single.text, 'refused');
        }));

    test('a Mac whose DevOS is too old to know what it has: nothing goes, nothing is lost', () => real(() async {
          final s = await start();
          mac.does = Does.old;
          await s.addThought('patience').went;
          expect(mac.asked, isEmpty);
          expect(s.waiting().single.error, contains('older than this app'));
        }));

    test('unpaired: it stays, and goes once paired again', () => real(() async {
          final s = await start();
          s.pairing = null;
          await s.addThought('no Mac at all').went;
          expect(s.waiting(), hasLength(1));
          s.pairing = Pairing('127.0.0.1', mac.port, 'x' * 20);
          await s.sendKept();
          expect(mac.texts, ['no Mac at all']);
        }));

    test('a phone that cannot write says so, and nothing is sent', () => real(() async {
          final s = await start();
          Directory('${home.path}/kept').deleteSync(recursive: true);
          expect(() => s.addThought('no room'), throwsA(predicate((e) => '$e'.contains("couldn't save it"))));
          expect(s.waiting(), isEmpty);
          expect(mac.asked, isEmpty);
          Directory('${home.path}/kept').createSync();
        }));
  });

  group('recordings', () {
    test('a voice note: the file goes whole, and leaves the phone only after the yes', () => real(() async {
          final s = await start();
          final f = sound('1766800000000aa.wav');
          mac.does = Does.breakOff;
          await s.sendRecording(f.path).went;
          expect(f.existsSync(), isTrue);
          mac.does = Does.take;
          await s.sendKept();
          expect(mac.taken['1766800000000aa']!['bytes'], 64044);
          expect(f.existsSync(), isFalse);
          expect(onDisk(), isEmpty);
        }));

    test('said into a chat: no words heard keeps the recording; later its words go, once', () => real(() async {
          final s = await start();
          final f = sound('1766800000001bb.aac');
          mac.words = '';
          expect((await s.chatSay('c1', '', audio: f.path).went).refused, "Didn't catch any words");
          expect(f.existsSync(), isTrue);
          mac.words = 'heard this time';
          await s.sendKept(all: true);
          expect(mac.taken['1766800000001bb'], containsPair('text', 'heard this time'));
          expect(f.existsSync(), isFalse);
        }));

    test('the app was closed while recording: what was said until then is found and sent, once', () => real(() async {
          await start();   // the first start of this version has been
          sound('1766800000002cc.wav', finished: false);   // its length was never written
          sound('1766800000003dd.aac', seconds: 1);
          sound('1766800000004ee.wav', seconds: 0);   // a slip of the finger
          final s = await start();
          expect(s.waiting().map((k) => k.cid), ['1766800000002cc', '1766800000003dd']);
          final wav = File('${home.path}/voice-recording/1766800000002cc.wav').readAsBytesSync();
          expect(ByteData.sublistView(wav).getUint32(40, Endian.little), 64000);   // playable again
          await s.sendKept();
          expect(mac.taken.keys, ['1766800000002cc', '1766800000003dd']);
          expect((await start()).waiting(), isEmpty);
        }));

    test('what waited in the old outbox goes on waiting, with its words; older leftovers are put aside, not sent', () => real(() async {
          sound('1766800000005ff.note.hold.m4a', dir: 'voice-outbox');
          sound('1766800000006aa.0b0b0b0b.code.m4a', dir: 'voice-outbox');
          File('${home.path}/voice-outbox/1766800000005ff.txt').writeAsStringSync('as I corrected it');
          File('${home.path}/voice-outbox/1766800000005ff.edited').writeAsStringSync('1');
          sound('1766700000000bb.m4a');   // left in voice-recording by the version before
          final s = await start();
          expect(s.waiting().map((k) => (k.cid, k.text, k.edited)), [('1766800000005ff', 'as I corrected it', true), ('1766800000006aa', '', false)]);
          expect(s.keeper.found, hasLength(1));
          await s.sendKept();
          expect(mac.taken.values.map((t) => t['path']), unorderedEquals([
            '/api/inbox/voice?ext=m4a&cid=1766800000005ff&late=1', '/api/ideas/0b0b0b0b/voice?ext=m4a&cid=1766800000006aa&code=1&late=1',
          ]));
          expect(onDisk('voice-outbox'), isEmpty);
          final again = await start();
          expect(again.waiting(), isEmpty);
          expect(again.keeper.found, hasLength(1));   // still there to look at
          await again.sendFound(again.keeper.found.single).went;
          expect(mac.taken.keys, contains('1766700000000bb'));
          expect(again.keeper.found, isEmpty);
        }));

    test('said into a box: the words land in it; without the Mac the recording becomes a voice note', () => real(() async {
          final s = await start();
          final box = s.draftText('task:t1')..text = 'Also';
          var f = sound('1766800000007cc.aac');
          expect(await dictate(s, f.path, () => box), isNull);
          expect(box.text, 'Also the words you said');
          expect(f.existsSync(), isTrue);   // until the Mac has them, not only this box
          box.dispose();   // left the page while the Mac was still listening: still in the box when it's opened again
          f = sound('1766800000008dd.aac');
          await dictate(s, f.path, () => box);
          expect(s.draftText('task:t1').text, 'Also the words you said the words you said');
          await mac.off();
          f = sound('1766800000009ee.aac');
          expect(await dictate(s, f.path, () => box), contains('kept as a voice note'));
          expect(f.existsSync(), isTrue);
          expect(s.waiting().single.cid, '1766800000009ee');
        }));
  });

  // Asked 2026-12-29: what you say into a text box is kept until the Mac has the text.
  group('said into a box', () {
    test('the recording stays with the box, then with what is sent, and goes when the Mac has the words', () => real(() async {
          var s = await start();
          final f = sound('1766800000010aa.aac'), g = sound('1766800000011bb.aac');
          var box = s.draftText('task:t1');
          await dictate(s, f.path, () => box);
          await dictate(s, g.path, () => box);
          s = await start();   // closed and opened: not taken for recordings that were cut off
          expect(s.waiting(), isEmpty);
          expect(s.keeper.drafts.single.audio, hasLength(2));
          box = s.draftText('task:t1');
          await mac.off();
          final sent = s.taskSay('t1', box.text);
          box.done(sent);
          await sent.went;
          expect(s.keeper.drafts, isEmpty);
          expect((f.existsSync(), g.existsSync()), (true, true));
          s = await start();
          expect(s.waiting().single.heard, hasLength(2));
          mac.does = Does.error500;
          await mac.on();
          await s.sendKept();
          expect((f.existsSync(), g.existsSync()), (true, true));
          mac.does = Does.take;
          await s.sendKept();
          expect(mac.texts, ['the words you said the words you said']);
          expect((f.existsSync(), g.existsSync()), (false, false));
          expect(onDisk(), isEmpty);
          expect((await start()).waiting(), isEmpty);
        }));

    test('the words erased: the recording is still here, to send or to delete; the next message takes it along', () => real(() async {
          final s = await start(), f = sound('1766800000012cc.aac'), g = sound('1766800000013dd.aac');
          final box = s.draftText('task:t1');
          await dictate(s, f.path, () => box);
          box.text = '';
          box.done();
          expect(s.keeper.drafts.single.text, isEmpty);
          expect(f.existsSync(), isTrue);
          s.sendSaid(s.keeper.drafts.single);
          expect(s.keeper.drafts, isEmpty);
          expect(s.waiting().single.upload, isTrue);
          while (s.waiting().isNotEmpty) {
            await Future<void>.delayed(const Duration(milliseconds: 10));
          }
          expect(mac.taken.keys, ['1766800000012cc']);
          expect(f.existsSync(), isFalse);
          await dictate(s, g.path, () => box);
          box.text = '';
          s.keeper.deleteDraft(s.keeper.drafts.single);
          expect(g.existsSync(), isFalse);
          expect((await start()).waiting(), isEmpty);
        }));

    test('the page was left while it recorded: the words and the recording are in its box when it is opened again', () => real(() async {
          var s = await start();
          final f = sound('1766800000020ee.aac');
          final r = await s.talk.intoBox('task:t1', f.path, cut: true);
          expect((r.error, r.elsewhere), (kCutShort, true));
          expect(f.existsSync(), isTrue);
          s = await start();   // closed and opened meanwhile
          final box = s.draftText('task:t1');
          expect(box.text, 'the words you said');
          s.talk.attach('task:t1', box);
          final g = sound('1766800000021ff.aac');
          expect((await s.talk.intoBox('task:t1', g.path)).elsewhere, isFalse);
          expect(box.text, 'the words you said the words you said');
          final sent = s.taskSay('t1', box.text);
          box.done(sent);
          await sent.went;
          expect((f.existsSync(), g.existsSync()), (false, false));
        }));

    test('refused, then sent as a note: the recording goes along', () => real(() async {
          final s = await start(), f = sound('1766800000014ee.aac'), box = s.draftText('task:t1');
          await dictate(s, f.path, () => box);
          mac.does = Does.refuse;
          final sent = s.taskSay('t1', box.text);
          box.done(sent);
          await sent.went;
          mac.does = Does.breakOff;
          final n = s.sendAsNote(sent.kept);
          await n.went;
          expect(f.existsSync(), isTrue);
          expect(s.waiting().single.heard, hasLength(1));
          mac.does = Does.take;
          await s.sendKept();
          expect(f.existsSync(), isFalse);
        }));

    test("in a question's microphone sheet: it goes with the answer to that question", () => real(() async {
          final s = await start(), f = sound('1766800000015ff.aac'), box = s.draftText('say:Which colour?');
          await dictate(s, f.path, () => box);
          box.done();   // Done: the words are in the question's own box
          expect(f.existsSync(), isTrue);
          await s.sayAnswers('ff00', {'Which colour?': 'Blue'}).went;
          expect(f.existsSync(), isFalse);
          expect(s.keeper.drafts, isEmpty);
        }));
  });

  group('a full phone, a damaged file', () {
    test('a recording sent as a note after a refusal keeps the words you corrected', () => real(() async {
          final s = await start();
          mac.does = Does.refuse;
          final sent = s.sendRecording(sound('1766800000016aa.aac').path, toNote: '0a0a0a0a');
          await sent.went;
          s.setPhoneText(sent.kept, 'as I corrected it', edited: true);
          mac.does = Does.breakOff;
          await s.sendAsNote(sent.kept).went;
          final k = (await start()).waiting().single;
          expect((k.to, k.text, k.edited), ('notes', 'as I corrected it', true));
        }));

    test('no room for its entry: a recording is sent all the same, and removed only then', () => real(() async {
          final s = await start(), f = sound('1766800000017bb.aac');
          Directory('${home.path}/kept').deleteSync(recursive: true);
          mac.does = Does.breakOff;
          await s.sendRecording(f.path).went;
          expect(f.existsSync(), isTrue);
          mac.does = Does.take;
          await s.sendKept();
          expect(mac.taken.keys, ['1766800000017bb']);
          expect(f.existsSync(), isFalse);
          expect(s.waiting(), isEmpty);
        }));

    test('no room while recording: what waits in memory is written when there is some, and it says when there never was', () {
      final d = _Disk()..room = 5;
      var m = MemoFile.on(d, wav: false)..add(Uint8List.fromList([1, 2, 3]))..add(Uint8List.fromList([4, 5, 6]));
      expect(d.bytes, [1, 2, 3]);   // not half a piece
      d.room = 100;
      m.add(Uint8List.fromList([7]));
      expect(d.bytes, [1, 2, 3, 4, 5, 6, 7]);
      expect(m.finish(), isTrue);
      final full = _Disk()..room = 2;
      m = MemoFile.on(full, wav: false)..add(Uint8List.fromList([1, 2]))..add(Uint8List.fromList([3]));
      expect(m.finish(), isFalse);
      expect(full.bytes, [1, 2]);
    });

    test('an entry that cannot be read is shown as it is, and does not hide the others', () => real(() async {
          await mac.off();
          var s = await start();
          await s.addThought('fine').went;
          File('${home.path}/kept/1766800000018cc.json').writeAsStringSync('{"text":"half of an ent');
          sound('1766800000018cc.aac');
          s = await start();
          expect(s.waiting().map((k) => k.text), unorderedEquals(['fine', '']));
          s = await start();   // its recording has an entry of its own by now; the damaged one is still there
          expect(s.waiting(), hasLength(2));
          expect(s.keeper.unreadable.single.readAsStringSync(), contains('half of an ent'));
        }));

    test('words typed are made sure of on the disk once you pause', () => real(() async {
          final s = await start(), box = s.draftText('compose')..text = 'half a thought';
          s.didChangeAppLifecycleState(AppLifecycleState.paused);
          expect((await start()).draftText('compose').text, 'half a thought');
          box.text = '';
          s.keeper.settle(now: true);
          expect(onDisk('drafts'), isEmpty);
        }));
  });

  test("a batch's question is gone: your own words for it stay on the phone; sent ones don't come back", () => real(() async {
        final s = await start();
        Map<String, dynamic> batch(List<String> qs) => {'batch': {'id': 'b1', 'status': 'draft', 'notes': [{'id': 'n1', 'asks': [{'id': 'a1', 'status': 'pending', 'tool': 'AskUserQuestion', 'input': {'questions': [for (final q in qs) {'question': q}]}}]}]}};
        s.setBatch(batch(['Which date?', 'Which colour?', 'Which size?']));
        s.setBatchDraft('n1', 'Which date?', {'picked': <String>[], 'text': 'Year first'});
        s.setBatchDraft('n1', 'Which colour?', {'picked': ['Blue'], 'text': ''});
        s.setBatchDraft('n1', 'Which size?', {'picked': <String>[], 'text': 'Large', 'sent': true});
        s.setBatch(batch([]));
        expect(s.batchDrafts, isEmpty);
        expect(s.keeper.drafts.map((d) => (d.where, d.text)), [('Answer to "Which date?"', 'Year first')]);
      }));

  group('on screen', () {
    setUp(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
    });

    Future<Store> open(WidgetTester tester, Widget Function(Store s) page) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(411, 890);
      addTearDown(tester.view.reset);
      final s = (await tester.runAsync(start))!;
      await tester.pumpWidget(MaterialApp(home: page(s)));
      await tester.pumpAndSettle();
      return s;
    }

    Future<void> settle(WidgetTester tester) async {
      for (var i = 0; i < 8; i++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
        await tester.pump(const Duration(milliseconds: 100));
      }
    }

    /// A microphone that says what the test tells it to: call what's returned for two seconds of sound.
    Future<void> Function() microphone() {
      final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      String? sound;
      messenger.setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (call) async {
        if (call.method == 'create') {
          final id = (call.arguments as Map)['recorderId'];
          messenger.setMockMethodCallHandler(MethodChannel('com.llfbandit.record/events/$id'), (_) async => null);
          messenger.setMockMethodCallHandler(MethodChannel(sound = 'com.llfbandit.record/eventsRecord/$id'), (_) async => null);
        }
        return call.method == 'hasPermission' ? true : null;
      });
      return () => messenger.handlePlatformMessage(sound!, const StandardMethodCodec().encodeSuccessEnvelope(Uint8List(64000)), (_) {});
    }

    // As it happened on 2026-12-27: the Mac off, Send, the keyboard goes, and the next touch closes the sheet.
    testWidgets('the + sheet, Mac off: Send saves it on the phone and says so, also when a touch closes the sheet', (tester) async {
      mac.port = 1;   // nothing answers
      final s = await open(tester, (s) => Scaffold(floatingActionButton: AddFab(store: s)));
      await tester.tap(find.byTooltip('Add'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'the note that vanished');
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Send'));
      await tester.pump();
      expect(s.waiting().single.text, 'the note that vanished');
      expect(onDisk(), hasLength(1));
      expect(find.text('the note that vanished'), findsOneWidget);
      expect(find.textContaining('Saved on your phone'), findsOneWidget);
      await tester.tapAt(const Offset(200, 60));   // beside the sheet
      await settle(tester);
      expect(tester.takeException(), isNull);
      expect(find.byType(AddFab), findsOneWidget);   // the page underneath is still there
      expect(find.byType(TextField), findsNothing);
      expect(find.textContaining("Saved on your phone. Your Mac isn't answering"), findsOneWidget);
      expect(s.waiting().single.text, 'the note that vanished');
      await tester.tap(find.text('See it'));
      await tester.pumpAndSettle();
      expect(find.text('the note that vanished'), findsOneWidget);
      expect(find.text('Send now'), findsOneWidget);
    });

    testWidgets('sent from the box: held for your pick; what arrives late is filed by itself', (tester) async {
      final s = await open(tester, (s) => Scaffold(floatingActionButton: AddFab(store: s)));
      await tester.runAsync(() => real(() async {
            await s.addThought('now', hold: true).went;
            await mac.off();
            await s.addThought('from the train', hold: true).went;
            await mac.on();
            await s.sendKept();
          }));
      expect(mac.taken.values.map((t) => (t['text'], t['hold'])), [('now', true), ('from the train', false)]);
    });

    testWidgets('the + sheet minimized: it records on while you go through pages; the bar stops it and opens it', (tester) async {
      keepsTalking = true;
      addTearDown(() => keepsTalking = false);
      // A microphone that says what the test tells it to.
      final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      String? sound;
      messenger.setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (call) async {
        if (call.method == 'create') {
          final id = (call.arguments as Map)['recorderId'];
          messenger.setMockMethodCallHandler(MethodChannel('com.llfbandit.record/events/$id'), (_) async => null);
          messenger.setMockMethodCallHandler(MethodChannel(sound = 'com.llfbandit.record/eventsRecord/$id'), (_) async => null);
        }
        return call.method == 'hasPermission' ? true : null;
      });
      Future<void> say() => messenger.handlePlatformMessage(sound!, const StandardMethodCodec().encodeSuccessEnvelope(Uint8List(32000)), (_) {});

      final nav = GlobalKey<NavigatorState>();
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(411, 890);
      addTearDown(tester.view.reset);
      mac.port = 1;   // nothing answers
      final s = (await tester.runAsync(start))!;
      await tester.pumpWidget(MaterialApp(
        navigatorKey: nav,
        builder: (_, child) => TalkingBar(talk: s.talk, open: () => openTalk(nav.currentState!.overlay!.context, s), child: child!),
        home: Scaffold(
          appBar: AppBar(title: const Text('Home')),
          floatingActionButton: AddFab(store: s),
          // As on the phone's tabs: the mini player is part of the page.
          bottomNavigationBar: Builder(builder: (c) => TalkingCard(talk: s.talk, docked: true, open: () => openTalk(c, s))),
        ),
      ));
      Future<void> record() async {
        await tester.tap(find.byTooltip('Add'));
        await tester.pumpAndSettle();
        await tester.tap(find.byTooltip('Record'));
        await settle(tester);
        await say();
        await settle(tester);
      }

      await record();
      expect(s.talk.recording, isTrue);
      expect(find.byKey(const ValueKey('talk-pill')), findsNothing);   // the sheet shows it: no pill
      await tester.tap(find.text('Minimize'));
      await settle(tester);
      expect(find.byTooltip('Stop'), findsNothing);
      expect(s.talk.recording, isTrue);
      expect(s.talk.onPage, isTrue);
      expect(find.byKey(const ValueKey('talk-pill')), findsOneWidget);
      final semantics = tester.ensureSemantics();
      expect(find.semantics.byLabel('Stop'), findsOne);   // a screen reader reaches the bar too
      semantics.dispose();

      // Another page, with a mic of its own: the bar is over it too, and that mic waits.
      nav.currentState!.push(MaterialPageRoute<void>(builder: (_) => Scaffold(body: CaptureBar(store: s, to: 'notes'))));
      await settle(tester);
      expect(find.byKey(const ValueKey('talk-pill')), findsOneWidget);
      await tester.tap(find.byTooltip('Record a voice memo'));
      await settle(tester);
      expect(find.textContaining('already recording'), findsOneWidget);
      expect(s.talk.recording, isTrue);

      // Stop on the bar: the box comes back with the memo, to say what it becomes.
      await tester.tap(find.byKey(const ValueKey('talk-stop')));
      await settle(tester);
      expect(s.talk.recording, isFalse);
      expect(find.byKey(const ValueKey('talk-pill')), findsNothing);
      expect(find.text('Memo ready'), findsNothing);
      expect(s.waiting(), hasLength(1));   // the Mac is off: the whole memo waits on the phone
      expect(onDisk('voice-recording'), hasLength(1));
      nav.currentState!.popUntil((r) => r.isFirst);
      await settle(tester);

      // Back or a touch beside the sheet minimizes too; + finds it still going; only Cancel throws it away.
      await record();
      await tester.tapAt(const Offset(200, 100));
      await settle(tester);
      expect(find.byKey(const ValueKey('talk-pill')), findsOneWidget);
      await tester.tap(find.byTooltip('Add'));
      await settle(tester);
      expect(find.byTooltip('Stop'), findsOneWidget);
      expect(find.byKey(const ValueKey('talk-pill')), findsNothing);
      await tester.tap(find.text('Cancel'));
      await settle(tester);
      expect(s.talk.recording, isFalse);
      expect(onDisk('voice-recording'), hasLength(1));   // the first one's, still waiting; the cancelled one is gone
      expect(s.waiting(), hasLength(1));
      expect(tester.takeException(), isNull);
    });

    testWidgets('a mic on a page: leaving the page keeps it on; the pill opens it from anywhere, and Done sends it there', (tester) async {
      keepsTalking = true;
      addTearDown(() => keepsTalking = false);
      final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      String? sound;
      messenger.setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (call) async {
        if (call.method == 'create') {
          final id = (call.arguments as Map)['recorderId'];
          messenger.setMockMethodCallHandler(MethodChannel('com.llfbandit.record/events/$id'), (_) async => null);
          messenger.setMockMethodCallHandler(MethodChannel(sound = 'com.llfbandit.record/eventsRecord/$id'), (_) async => null);
        }
        return call.method == 'hasPermission' ? true : null;
      });
      final nav = GlobalKey<NavigatorState>();
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(411, 890);
      addTearDown(tester.view.reset);
      mac.port = 1;
      final s = (await tester.runAsync(start))!;
      await tester.pumpWidget(MaterialApp(
        navigatorKey: nav,
        builder: (_, child) => TalkingBar(talk: s.talk, open: () => openTalk(nav.currentState!.overlay!.context, s), child: child!),
        home: const Scaffold(body: Text('home')),
      ));
      final sent = <String>[];
      nav.currentState!.push(MaterialPageRoute<void>(
          builder: (_) => Scaffold(body: CaptureBar(store: s, to: 'note:n1', hint: 'Ask about this note…', onVoice: (path) {
                sent.add(path);
                return s.sendRecording(path, toNote: 'n1');
              }))));
      await settle(tester);
      await tester.tap(find.byTooltip('Record a voice memo'));
      await settle(tester);
      await messenger.handlePlatformMessage(sound!, const StandardMethodCodec().encodeSuccessEnvelope(Uint8List(32000)), (_) {});
      await settle(tester);
      expect(s.talk.recording, isTrue);
      expect(find.byKey(const ValueKey('talk-pill')), findsNothing);   // its own box shows it

      nav.currentState!.pop();   // off to look at something else
      await settle(tester);
      expect(s.talk.recording, isTrue);
      expect(find.byKey(const ValueKey('talk-pill')), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('talk-pill')));
      await settle(tester);
      expect(find.text('For: Ask about this note'), findsOneWidget);
      expect(find.byKey(const ValueKey('talk-pill')), findsNothing);
      await tester.tap(find.text('Done'));
      await settle(tester);
      expect(s.talk.recording, isFalse);
      expect(sent, hasLength(1));
      expect(s.waiting('note:n1'), hasLength(1));
      expect(find.text('For: Ask about this note'), findsNothing);
      expect(find.byKey(const ValueKey('talk-pill')), findsNothing);
      expect(tester.takeException(), isNull);
    });

    testWidgets('a memo just stopped can be continued by voice, also when the sheet is closed while saying more', (tester) async {
      keepsTalking = true;
      addTearDown(() => keepsTalking = false);
      final say = microphone();
      final nav = GlobalKey<NavigatorState>();
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(411, 890);
      addTearDown(tester.view.reset);
      final s = (await tester.runAsync(start))!;
      await tester.pumpWidget(MaterialApp(
        navigatorKey: nav,
        builder: (_, child) => TalkingBar(talk: s.talk, open: () => openTalk(nav.currentState!.overlay!.context, s), child: child!),
        home: Scaffold(floatingActionButton: AddFab(store: s)),
      ));
      Future<void> wait() async {
        for (var i = 0; i < 5; i++) {
          await settle(tester);
        }
      }

      await tester.tap(find.byTooltip('Add'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Record'));
      await settle(tester);
      await say();
      await settle(tester);
      await tester.tap(find.text('Done'));
      await wait();
      // The Mac has turned it into words.
      final id = s.inbox.keys.single;
      s.inbox[id] = {...s.inbox[id]!, 'status': 'new', 'text': 'first part'};
      s.notifyListeners();
      await settle(tester);

      await tester.tap(find.text('Continue by voice'));
      await settle(tester);
      await say();
      await settle(tester);
      expect(s.talk.recording, isTrue);
      expect(find.byKey(const ValueKey('talk-pill')), findsNothing);   // the sheet shows it
      expect(find.text('Keep as note'), findsNothing);   // nothing is done with half a note
      await tester.tap(find.text('Done'));
      await wait();
      expect(mac.texts, contains('first part the words you said'));
      expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, 'first part the words you said');
      expect(mac.taken.values.last['route'], isTrue);   // checked again what it is
      expect(find.text('Keep as note'), findsOneWidget);

      mac.words = 'and one more thing';
      await tester.tap(find.text('Continue by voice'));
      await settle(tester);
      await say();
      await settle(tester);
      await tester.tapAt(const Offset(200, 30));   // the sheet is closed, the mic goes on
      await settle(tester);
      expect(s.talk.recording, isTrue);
      await tester.tap(find.byKey(const ValueKey('talk-stop')));
      await wait();
      expect(mac.texts.last, 'first part the words you said and one more thing');
      expect(mac.taken.values.last['route'], isFalse);
      expect(s.waiting(), isEmpty);
      expect(tester.takeException(), isNull);
    });

    testWidgets('a saved note can be continued by voice: the words go into the note, not to Claude', (tester) async {
      final say = microphone();
      mac.does = Does.breakOff;   // it stays on the phone, to look at
      final s = await open(tester, (s) {
        s.ideas['0c0c0c0c'] = {'id': '0c0c0c0c', 'title': 'A note', 'text': 'what was there', 'status': 'idea', 'project': 'general'};
        return NoteScreen(store: s, ideaId: '0c0c0c0c');
      });
      await tester.tap(find.text('Continue by voice'));
      await settle(tester);
      await say();
      await settle(tester);
      await tester.tap(find.text('Done'));
      for (var i = 0; i < 5; i++) {
        await settle(tester);
      }
      expect(s.waiting('note:0c0c0c0c').single.path, allOf(startsWith('/api/ideas/0c0c0c0c/voice'), contains('&add=1')));
      expect(tester.takeException(), isNull);
    });

    testWidgets('typed and not sent: there again after the sheet was closed, and after the app was', (tester) async {
      final s = await open(tester, (s) => Scaffold(floatingActionButton: AddFab(store: s)));
      await tester.tap(find.byTooltip('Add'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'half a thou');
      await tester.tapAt(const Offset(200, 60));
      await tester.pumpAndSettle();
      expect(find.byType(TextField), findsNothing);
      expect(s.waiting(), isEmpty);
      await tester.tap(find.byTooltip('Add'));
      await tester.pumpAndSettle();
      expect(find.text('half a thou'), findsOneWidget);
      final again = (await tester.runAsync(start))!;
      expect(again.draftText('compose').text, 'half a thou');
      expect(again.keeper.drafts.single.where, 'New note');
    });

    testWidgets('a box in a conversation: it empties at once, shows what waits above it, and keeps each place apart', (tester) async {
      mac.port = 1;
      final to = ValueNotifier('note:n1');
      final s = await open(tester, (s) => Scaffold(body: ValueListenableBuilder(valueListenable: to, builder: (_, t, _) => CaptureBar(store: s, to: t, onText: (x) => s.noteSay(t.substring(5), x)))));
      await tester.enterText(find.byType(TextField), 'about the first');
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Send'));
      await settle(tester);
      expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, isEmpty);
      expect(find.text('about the first'), findsOneWidget);
      expect(find.textContaining('goes to your Mac when it answers'), findsOneWidget);
      await tester.enterText(find.byType(TextField), 'not finished');
      to.value = 'note:n2';
      await tester.pumpAndSettle();
      expect(find.text('about the first'), findsNothing);
      expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, isEmpty);
      to.value = 'note:n1';
      await tester.pumpAndSettle();
      expect(find.text('not finished'), findsOneWidget);
      expect(s.waiting('note:n1'), hasLength(1));
    });

    testWidgets('the page of notes on this phone: what waits, what was never sent, older recordings; Delete asks first', (tester) async {
      sound('1766700000000bb.m4a');
      mac.port = 1;
      late File said;
      final s = (await tester.runAsync(() async {
        final s = await start();
        await s.addThought('waiting').went;
        s.keeper.setDraft('reminder', 'never sent', 'Reminder');
        said = sound('1766800000019dd.aac');
        s.keeper.heardInto('task:t1', said.path, 'Message to a task');
        return s;
      }))!;
      tester.view.physicalSize = const Size(411, 1600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(home: PhoneNotesScreen(store: s)));
      await tester.pumpAndSettle();
      expect(find.text('waiting'), findsOneWidget);
      expect(find.text('never sent'), findsOneWidget);
      expect(find.text('Send as a voice note'), findsOneWidget);
      expect(find.textContaining('You said this into the box'), findsOneWidget);
      expect(find.text('Send the recording'), findsOneWidget);
      await tester.tap(find.descendant(of: find.byKey(const ValueKey('draft-task:t1')), matching: find.text('Delete')));
      await tester.pumpAndSettle();
      expect(said.existsSync(), isTrue);   // asks first
      await tester.tap(find.widgetWithText(FilledButton, 'Delete'));
      await tester.pumpAndSettle();
      expect(said.existsSync(), isFalse);
      await tester.tap(find.descendant(of: find.byKey(ValueKey('kept-${s.waiting().single.cid}')), matching: find.text('Delete')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(s.waiting(), hasLength(1));
      await tester.tap(find.descendant(of: find.byKey(ValueKey('kept-${s.waiting().single.cid}')), matching: find.text('Delete')));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Delete'));
      await tester.pumpAndSettle();
      expect(s.waiting(), isEmpty);
      expect(find.text('Nothing waiting: your Mac has everything you sent.'), findsOneWidget);
    });
  });
}

class _Real extends HttpOverrides {}

/// A file on a phone with [room] for so many bytes.
class _Disk implements RandomAccessFile {
  List<int> bytes = [];
  int room = 0, at = 0;
  @override
  int positionSync() => at;
  @override
  void setPositionSync(int p) => at = p;
  @override
  void truncateSync(int n) => bytes = bytes.sublist(0, n);
  @override
  void writeFromSync(List<int> b, [int start = 0, int? end]) {
    final fits = b.take(room - bytes.length).toList();
    bytes = [...bytes, ...fits];
    at = bytes.length;
    if (fits.length < b.length) throw const FileSystemException('No space left on device');
  }
  @override
  void flushSync() {}
  @override
  void closeSync() {}
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}
