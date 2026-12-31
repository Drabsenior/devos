// Photos, videos and files in a message (ADR 0045): they belong to the words they're sent with, are kept on this phone until
// the Mac has them, go there first and in pieces, and every writing box takes them. (The Mac's side: companion/scripts/files-test.ts.)
import 'dart:convert';
import 'dart:io';

import 'package:devos_phone/files.dart';
import 'package:devos_phone/inbox_screen.dart';
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/needs_card.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/reminders_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _a = '0123456789abcdef', _b = 'fedcba9876543210';

/// A Mac that takes files: as the companion does, by id and place. [cut]: breaks off after so many pieces, once.
class _Mac {
  HttpServer? _s;
  int port = 0;
  bool files = true;
  int? cut;
  final got = <String, List<int>>{};
  final asked = <String>[];
  Future<void> on() async {
    final s = _s = await HttpServer.bind('127.0.0.1', port);
    port = s.port;
    s.listen((q) async {
      final path = q.uri.path;
      void say(int status, Object body) => q.response..statusCode = status..headers.contentType = ContentType.json..write(jsonEncode(body))..close().ignore();
      if (q.method != 'POST') return say(200, path == '/api/status' ? {'receipts': true, if (files) 'files': true} : {});
      final bytes = await q.fold(<int>[], (List<int> a, b) => a..addAll(b));
      if (!path.startsWith('/api/files/')) {
        asked.add('$path ${utf8.decode(bytes)}');
        return say(200, {'received': q.headers.value('x-devos-cid')});
      }
      final id = q.uri.pathSegments[2], at = int.parse(q.uri.queryParameters['at']!), size = int.parse(q.uri.queryParameters['size']!), have = got.putIfAbsent(id, () => []);
      asked.add('file ${q.uri.pathSegments[3]} at $at');
      if (cut != null && cut! <= 0) {
        cut = null;
        return (await q.response.detachSocket(writeHeaders: false)).destroy();
      }
      if (cut != null) cut = cut! - 1;
      if (at == have.length) have.addAll(bytes);
      say(200, {'have': have.length, if (have.length == size) 'received': id});
    });
  }

  Future<void> off() async => _s?.close(force: true);
}

class _Real extends HttpOverrides {}

late Directory home;
late _Mac _mac;
Future<Store> _start() async {
  Store.home = () async => home;
  final s = Store();
  await s.load();
  return s..pairing = Pairing('127.0.0.1', _mac.port, 'x' * 20);
}

File _file(String name, int bytes) => File('${home.path}/picked/$name')..parent.createSync(recursive: true)..writeAsBytesSync(List.generate(bytes, (i) => i % 251));

/// Everything that would go to the Mac, without one.
class _Sent extends Store {
  final sent = <String>[];
  @override
  bool get live => true;
  @override
  Future<void> loadTaskLog(String id) async {}
  @override
  Future<void> openChat(String id) async {}
  @override
  Future<List<Json>> projectsToPick() async => [];
  Sent _said(String t) {
    sent.add(t);
    return Sent(Kept(cid: newCid(), at: DateTime.now(), to: 'x', where: 'x', path: '/x', text: t), Future.value(const Went(reply: {})));
  }

  @override
  Sent taskSay(String taskId, String message, {bool choice = false, bool fresh = false}) => _said(message);
  @override
  Sent sayNext(String taskId, String text) => _said(text);
  @override
  Sent startTask(String project, String prompt, {bool queue = false, bool inFolder = false, Json? pick}) => _said(prompt);
  @override
  Sent addThought(String text, {bool hold = false}) => _said(text);
  @override
  Sent noteSay(String ideaId, String text, {bool code = false, String? of}) => _said(text);
  @override
  Sent sayAnswers(String approvalId, Map<String, String> answers) => _said(answers.values.join('\n'));
  @override
  Sent sayNeed(String id, String action, String note) => _said(note);
  @override
  Sent addReminder(String text, {String urgency = 'week', String? due}) => _said(text);
}

void main() {
  group('the lines under the words', () {
    test('words and files apart, and together again', () {
      final f = AttachedFile.fresh(_a, 'shot.png');
      final all = joinFiles('Fix this', [f]);
      expect(all, 'Fix this\n\n📎 $_a/shot.png');
      expect(splitFiles(all).words, 'Fix this');
      expect(splitFiles(all).files.single.name, 'shot.png');
      final there = 'Fix this\n\n📎 /Users/x/data/files/$_a/shot.png\n📎 /Users/x/data/files/$_b/clip.mov (a video, 12 s; 2 stills: /x/1.jpg, /x/2.jpg)';
      expect(splitFiles(there).files.map((f) => f.name), ['shot.png', 'clip.mov']);
      expect(joinFiles(splitFiles(there).words, splitFiles(there).files), there, reason: 'editing the words keeps the lines as they were');
      expect(plainFiles(there), 'Fix this\n\n📎 shot.png\n📎 clip.mov');
      expect(filesToBring(jsonEncode({'text': all})).single.id, _a);
      expect(filesToBring(there), isEmpty, reason: 'the Mac has those');
      expect(plainFiles('a 📎 in a sentence'), 'a 📎 in a sentence');
    });
    test('a name fits in a line', () {
      expect(fileName('Screenshot 2026-12-30 at 09.15.png'), 'Screenshot-2026-12-30-at-09.15.png');
      expect(fileName('../../etc/passwd'), 'passwd');
      expect(fileName('a "b" (1).pdf'), 'a-b-1-.pdf');
      expect(fileName('${'x' * 200}.mp4').length, 80);
      expect(fileName('...'), 'file');
    });
    test('an answer: a pick goes with files, your own words win over it', () {
      final f = joinFiles('', [AttachedFile.fresh(_a, 'x.png')]);
      expect(answerWith('Blue', ''), 'Blue');
      expect(answerWith('Blue', f), 'Blue\n\n📎 $_a/x.png');
      expect(answerWith('Blue', 'Red $f'), startsWith('Red'));
      expect(answerWith('', f), f);
      expect(answerWith('', ' '), isNull);
    });
  });

  group('to the Mac', () {
    HttpOverrides? was;
    setUp(() async {
      was = HttpOverrides.current;
      HttpOverrides.global = null;
      TestWidgetsFlutterBinding.ensureInitialized();
      SharedPreferences.setMockInitialValues({});
      home = Directory.systemTemp.createTempSync('devos-files-');
      _mac = _Mac();
      await HttpOverrides.runZoned(() => _mac.on());
    });
    tearDown(() async {
      HttpOverrides.global = was;
      await _mac.off();
      home.deleteSync(recursive: true);
    });
    Future<void> real(Future<void> Function() f) => HttpOverrides.runWithHttpOverrides(f, _Real());

    test('the file first, in pieces, then the words that name it; then it is off the phone', () => real(() async {
          final s = await _start(), from = _file('My shot.png', 2500000), f = await s.keeper.takeFile(from.path, 'My shot.png');
          expect(f.name, 'My-shot.png');
          final w = await s.addThought(joinFiles('Look', [f])).went;
          expect(w.reply, isNotNull);
          expect(_mac.asked, ['file My-shot.png at 0', 'file My-shot.png at 1048576', 'file My-shot.png at 2097152', '/api/inbox ${jsonEncode({'text': 'Look\n\n📎 ${f.id}/My-shot.png'})}']);
          expect(_mac.got[f.id], from.readAsBytesSync());
          expect(s.keeper.fileOf(f), isNull);
          expect(from.existsSync(), isTrue, reason: 'yours is a copy');
          await s.addThought(joinFiles('Again', [f])).went;
          expect(_mac.asked.where((x) => x.startsWith('file')), hasLength(3), reason: 'the Mac has it');
        }));

    test('the connection drops halfway: both wait here, also when the app restarts, and the rest follows', () => real(() async {
          _mac.cut = 1;
          var s = await _start();
          final f = await s.keeper.takeFile(_file('clip.mov', 2500000).path, 'clip.mov');
          expect((await s.addThought(joinFiles('Look', [f])).went).reply, isNull);
          expect(_mac.got[f.id], hasLength(1048576));
          expect(_mac.asked.any((x) => x.startsWith('/api/inbox')), isFalse, reason: 'never the words without the file');
          s = await _start();
          expect(s.keeper.items.single.text, contains('clip.mov'));
          expect(s.keeper.fileOf(f), isNotNull);
          _mac.asked.clear();
          for (var i = 0; i < 100 && s.keeper.items.isNotEmpty; i++) {
            await s.sendKept();
            await Future<void>.delayed(const Duration(milliseconds: 20));
          }
          expect(s.keeper.items, isEmpty);
          expect(_mac.got[f.id], hasLength(2500000));
          expect(_mac.asked.last, startsWith('/api/inbox'));
        }));

    test('DevOS on the Mac is older: it waits, and says what to do', () => real(() async {
          _mac.files = false;
          final s = await _start(), f = await s.keeper.takeFile(_file('a.pdf', 10).path, 'a.pdf');
          final w = await s.addThought(joinFiles('Read it', [f])).went;
          expect(w.reply, isNull);
          expect(w.refused, isNull);
          expect(s.keeper.items.single.error, contains('older than this app'));
          expect(_mac.asked, isEmpty);
        }));

    test('a changed answer goes at once, and its file before it', () => real(() async {
          final s = await _start(), f = await s.keeper.takeFile(_file('a.pdf', 10).path, 'a.pdf');
          await s.changeAnswers('q1', {'Which?': joinFiles('This one', [f])});
          expect(_mac.asked.first, 'file a.pdf at 0');
          expect(_mac.asked.last, startsWith('/api/approvals/q1/change'));
        }));

    test('words not sent yet keep their files; a file nothing names goes after a day', () => real(() async {
          var s = await _start();
          final f = await s.keeper.takeFile(_file('a.pdf', 10).path, 'a.pdf'), loose = await s.keeper.takeFile(_file('b.pdf', 10).path, 'b.pdf');
          s.draftText('new-task')
            ..text = 'Read this'
            ..attach(f)
            ..dispose();
          for (final x in [f, loose]) {
            Process.runSync('touch', ['-t', '202601010000', '${home.path}/attached/${x.id}']);
          }
          s = await _start();
          final box = s.draftText('new-task');
          expect(box.text, 'Read this');
          expect(box.files.single.name, 'a.pdf');
          expect(s.keeper.fileOf(f), isNotNull);
          expect(s.keeper.fileOf(loose), isNull);
          box.dispose();
        }));
  });

  // Every place where you write to Claude or write something down: attach, see it, send it.
  group('every box', () {
    const at = '2026-12-30T09:00:00Z';
    final was = pickFiles;
    setUp(() {
      home = Directory.systemTemp.createTempSync('devos-files-');
      pickFiles = ({required media}) async => [(path: _file('plan of it.pdf', 20).path, name: 'plan of it.pdf')];
    });
    tearDown(() {
      pickFiles = was;
      home.deleteSync(recursive: true);
    });

    Json task(String status) => {'id': 't1', 'project': 'demo', 'status': status, 'prompt': 'x', 'created_at': at, 'updated_at': at, 'branch': 'devos/t1'};
    final question = {'id': 'a1', 'task_id': 't1', 'status': 'pending', 'tool': 'AskUserQuestion', 'title': 'Claude asks', 'input': {'questions': [{'question': 'Which?', 'options': [{'label': 'Blue'}, {'label': 'Red'}]}]}};
    final boxes = <String, (Widget Function(_Sent s), Finder send, String words)>{
      'a finished build': ((s) => TaskScreen(store: s..tasks['t1'] = task('done'), taskId: 't1'), find.byTooltip('Send follow-up'), 'Look at this'),
      'a working build': ((s) => TaskScreen(store: s..tasks['t1'] = task('running'), taskId: 't1'), find.byTooltip('Send'), 'Look at this'),
      'a new task': ((s) => Scaffold(body: SingleChildScrollView(child: NewTaskSheet(store: s, project: 'demo'))), find.text('Start now'), 'Look at this'),
      'a note': ((s) => Scaffold(body: CaptureBar(store: s)), find.byTooltip('Send'), 'Look at this'),
      "a note's chat": ((s) => NoteScreen(store: s..ideas['n1'] = {'id': 'n1', 'project': 'demo', 'title': 'A note', 'text': 'Words', 'status': 'idea', 'urgency': 'week', 'created_at': at, 'updated_at': at}, ideaId: 'n1'), find.byTooltip('Send'), 'Look at this'),
      "an answer to Claude's question": ((s) => Scaffold(body: ClaudeAsksCard(store: s, approval: question)), find.text('Answer'), 'Look at this'),
      'a request from a build': ((s) => Scaffold(body: NeedCard(store: s, need: const {'id': 'n1', 'task_id': 't1', 'kind': 'info', 'status': 'open', 'title': 'Which account?', 'steps': '', 'created_at': at})), find.text('Send'), 'Look at this'),
      'a reminder': ((s) => RemindersScreen(store: s), find.byTooltip('Add reminder'), 'Look at this'),
    };
    for (final MapEntry(key: name, value: (page, send, words)) in boxes.entries) {
      testWidgets(name, (t) async {
        SharedPreferences.setMockInitialValues({});
        t.view.devicePixelRatio = 1;
        t.view.physicalSize = const Size(400, 900);
        addTearDown(t.view.reset);
        final s = _Sent()
          ..synced = true
          ..projects = ['demo']
          ..projectDetails = [{'name': 'demo', 'folder': '/x/demo'}];
        await t.runAsync(() async {
          Store.home = () async => home;
          await s.load();
        });
        await t.pumpWidget(MaterialApp(home: page(s)));
        await t.pump(const Duration(milliseconds: 500));
        final box = find.ancestor(of: find.byType(AttachButton).last, matching: find.byType(TextField));
        await t.enterText(box, words);
        await t.pump();
        await t.runAsync(() async {
          await t.tap(find.byType(AttachButton).last);
          for (var i = 0; i < 50 && find.textContaining('plan-of-it').evaluate().isEmpty; i++) {
            await Future<void>.delayed(const Duration(milliseconds: 10));
            await t.pump();
          }
        });
        expect(find.text('plan-of-it.pdf'), findsOneWidget, reason: 'it shows above the box, by its name');
        expect(t.widget<TextField>(box).controller!.text, words, reason: 'the box has only your words');
        await t.pump(const Duration(milliseconds: 500));
        await t.tap(send.hitTestable().last);
        await t.pump(const Duration(milliseconds: 500));
        expect(s.sent, [matches(RegExp('^$words\n\n📎 [0-9a-f]{16}/plan-of-it\\.pdf\$'))]);
        expect(t.takeException(), isNull);
        await t.pumpWidget(const SizedBox());
        await t.pump(const Duration(seconds: 5));
      });
    }

    testWidgets('taken off again with its ×; a value for an environment variable takes no files', (t) async {
      final s = _Sent();
      await t.pumpWidget(MaterialApp(home: Scaffold(body: NeedCard(store: s, need: const {'id': 'n1', 'task_id': 't1', 'kind': 'env', 'env_name': 'KEY', 'status': 'open', 'title': 'A key', 'steps': '', 'created_at': at}))));
      expect(find.byType(AttachButton), findsNothing);
      final box = FileText(all: 'Hi\n\n📎 $_a/a.pdf\n📎 $_b/b.pdf');
      await t.pumpWidget(MaterialApp(home: Scaffold(body: WithFiles(store: s, box: box, child: TextField(controller: box)))));
      await t.tap(find.byTooltip('Remove a.pdf'));
      await t.pump();
      expect(box.all, 'Hi\n\n📎 $_b/b.pdf');
    });
  });
}
