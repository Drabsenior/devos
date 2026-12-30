// Line comments on a build's changes (asked 2026-12-26): tap a line in either diff view, write what's wrong, send them
// all to the same build. Unsent ones are kept on the phone; after sending, what changed since can be seen alone.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:devos_phone/diff_comments.dart';
import 'package:devos_phone/kept.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/workspace.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _patch = '@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n@@ -10,2 +10,3 @@ void main() {\n ten\n+added\n\\ No newline at end of file\n';

Json _task(String status) => {
      'id': 'abc', 'project': 'demo', 'status': status, 'prompt': 'Build it', 'branch': 'devos/abc', 'worktree': '/tmp/demo-abc',
      'created_at': '2026-12-26T10:00:00.000Z', 'updated_at': '2026-12-26T10:00:00.000Z',
    };

class _Store extends Store {
  _Store({this.commented = false, String status = 'done'}) {
    synced = true;
    tasks['abc'] = _task(status);
  }
  final bool commented;
  final views = <String>[];
  List<Json> sent = const [];
  bool macOff = false;
  /// What the Mac makes of a recording; null: it can't turn it into words.
  String? words = 'said out loud';
  final voiceNotes = <String>[];

  @override
  Future<String> transcribe(String path) async => words ?? (throw Exception('no words'));

  @override
  Sent sendRecording(String recPath, {String? toNote, bool code = false, bool hold = false, bool add = false, String text = '', bool edited = false}) {
    voiceNotes.add(recPath);
    final k = Kept(cid: 'voice', at: DateTime.now(), to: 'notes', where: 'Voice note', path: '/x');
    return Sent(k, Future.value(const Went()));
  }

  @override
  Future<Json> changes(String taskId, {String view = 'all'}) async {
    views.add(view);
    final since = commented && view != 'all';
    return {
      'task_id': taskId, 'branch': 'devos/abc', 'base': 'main', 'merge': 'fast-forward', 'conflicts': [], 'commits': 1,
      'comments_sent': commented ? '2026-12-26T11:00:00.000Z' : null, 'since_comments': since,
      'files': [
        {'path': 'lib/a.txt', 'status': 'M', 'additions': since ? 1 : 2, 'deletions': 1, 'patch': _patch, 'truncated_lines': 0},
      ],
    };
  }

  @override
  Sent? sendComments(String taskId) {
    sent = [for (final c in inOrder(diffComments.of(taskId))) c.toJson()];
    diffComments.sent(taskId, diffComments.of(taskId));
    final k = Kept(cid: 'c1', at: DateTime.now(), to: 'task:$taskId', where: 'Message to a task', path: '/x');
    return Sent(k, Future.value(macOff ? const Went() : const Went(reply: {})));
  }

  // What the desktop workspace and the task page ask the Mac for.
  @override
  Future<List<Json>> projectsToPick() async => [{'name': 'demo', 'folder': '~/demo'}];
  @override
  Future<void> refreshSessions() async {}
  @override
  Future<void> refreshDue() async {}
  @override
  Future<void> loadTaskLog(String taskId) async {}
}

/// Not pumpAndSettle: while Claude works on a build its button keeps moving.
Future<void> _settle(WidgetTester t) async {
  for (var i = 0; i < 8; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

Future<void> _show(WidgetTester t, Widget page, {Size size = const Size(400, 900), double text = 1}) async {
  SharedPreferences.setMockInitialValues({});
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = size;
  addTearDown(t.view.reset);
  await t.pumpWidget(MaterialApp(
    builder: (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(text)), child: child!),
    home: page,
  ));
  await _settle(t);
}

/// ChangesScreen as it is reached: pushed over another page, so sending can go back to it.
Future<void> _openChanges(WidgetTester t, _Store s, {double text = 1, Size size = const Size(400, 900)}) async {
  await _show(t, Builder(builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ChangesScreen(store: s, taskId: 'abc'))),
          child: const Text('the build'),
        ),
      )), text: text, size: size);
  await t.tap(find.text('the build'));
  await _settle(t);
}

final _box = find.descendant(of: find.byType(CommentBox), matching: find.byType(TextField));

Future<void> _comment(WidgetTester t, String line, String words) async {
  await t.tap(find.text(line));
  await _settle(t);
  await t.enterText(_box, words);
  await t.tap(find.text('Save'));
  await _settle(t);
}

void main() {
  test('every line of a diff gets its number; headers and notes take no comments', () {
    final l = parseDiff(_patch);
    expect([for (final d in l) d.commentable ? '${d.side} ${d.line} ${d.code}' : '-'],
        ['-', 'new 1 one', 'old 2 two', 'new 2 TWO', 'new 3 three', '-', 'new 10 ten', 'new 11 added', '-']);
    expect(parseDiff(''), isEmpty);
    // A removed line that starts with dashes is a line, not a header.
    expect(parseDiff('@@ -5 +5,0 @@\n--- old\n').last.code, '-- old');
  });

  test('a comment stays on its own line: the number and the words both have to match', () {
    final two = parseDiff(_patch)[3];
    final c = DiffComment.on('a', two, 'no');
    expect(c.isOn('a', two), isTrue);
    expect(c.isOn('b', two), isFalse);
    expect(c.isOn('a', const DiffLine('+TWO', newLine: 3)), isFalse);
    expect(c.isOn('a', const DiffLine('+other', newLine: 2)), isFalse);
  });

  test('unsent comments are still there after the app is closed', () async {
    SharedPreferences.setMockInitialValues({});
    final a = DiffComments();
    final line = parseDiff(_patch)[2];
    a.put('abc', DiffComment.on('lib/a.txt', line, 'why removed?'));
    a.put('abc', DiffComment.on('lib/a.txt', line, 'why was it removed?'));   // the same line: replaced
    await Future<void>.delayed(const Duration(milliseconds: 20));
    final b = DiffComments()..load(await SharedPreferences.getInstance());
    expect(b.of('abc').single.text, 'why was it removed?');
    expect(b.of('abc').single.side, 'old');
    b.put('abc', DiffComment.on('lib/a.txt', line, '  '));
    expect(b.of('abc'), isEmpty);
  });

  test('sending: kept on the phone until the Mac has them, then in file order', () async {
    SharedPreferences.setMockInitialValues({});
    TestWidgetsFlutterBinding.ensureInitialized();
    final was = HttpOverrides.current;
    HttpOverrides.global = null;   // a real (local) server: the widget tests' stand-in answers 400 to everything
    addTearDown(() => HttpOverrides.global = was);
    final bodies = <Json>[];
    final asked = <String>[];
    var refuse = true;
    final server = await HttpServer.bind('127.0.0.1', 0);
    server.listen((r) async {
      asked.add('${r.method} ${r.uri}');
      final body = await utf8.decoder.bind(r).join();
      void say(int status, Object answer) {
        r.response.statusCode = status;
        r.response.write(jsonEncode(answer));
        r.response.close();
      }
      if (r.method != 'POST') return say(200, r.uri.path == '/api/status' ? {'receipts': true} : {'files': []});
      if (refuse) return say(400, {'error': 'the build is still working'});
      bodies.add(jsonDecode(body) as Json);
      say(200, {'task': _task('running'), 'received': r.headers.value('x-devos-cid')});
    });
    addTearDown(() => server.close(force: true));
    final s = Store();
    await s.load();
    s.pairing = Pairing('127.0.0.1', server.port, 't' * 20);
    s.diffComments.put('abc', const DiffComment(path: 'b.txt', line: 4, side: 'new', code: 'x', text: 'second'));
    s.diffComments.put('abc', const DiffComment(path: 'a.txt', line: 9, side: 'new', code: 'y', text: 'first'));

    final sent = s.sendComments('abc')!;
    expect(s.diffComments.of('abc'), isEmpty, reason: 'they are in the outbox now');
    expect(s.waiting('task:abc').single.text, 'a.txt:9: first\n\nb.txt:4: second', reason: 'saved before the Mac is asked');
    expect((await sent.went).refused, contains('still working'));
    expect(s.waiting('task:abc'), hasLength(1), reason: 'kept: the Mac did not take them');

    refuse = false;
    await s.sendKept(all: true);
    expect(asked.where((a) => a.startsWith('POST')).last, 'POST /api/tasks/abc/comments');
    expect([for (final c in bodies.single['comments'] as List) (c as Json)['text']], ['first', 'second']);
    expect(s.waiting(), isEmpty);
    expect(s.sendComments('abc'), isNull, reason: 'none left');

    await s.changes('abc', view: 'auto');
    await s.changes('abc');
    final read = asked.where((a) => a.contains('/changes')).toList();   // the app asks for other things too
    expect(read.sublist(read.length - 2), ['GET /api/tasks/abc/changes?since=auto', 'GET /api/tasks/abc/changes']);
  });

  testWidgets('Changes: tap lines to comment, change or cancel one, send them all', (t) async {
    final s = _Store();
    await _openChanges(t, s);
    expect(find.textContaining('Send '), findsNothing);
    expect(find.text('Since your comments'), findsNothing);

    await _comment(t, '+TWO', 'should stay lowercase');
    expect(find.text('should stay lowercase'), findsOneWidget);
    expect(find.text('Send 1 comment'), findsOneWidget);
    await _comment(t, '-two', 'keep this line');
    expect(find.text('Send 2 comments'), findsOneWidget);

    // Cancel on a new line leaves nothing; on an old comment it leaves it as it was.
    await t.tap(find.text('+added'));
    await t.pumpAndSettle();
    await t.enterText(_box, 'never mind');
    await t.tap(find.text('Cancel'));
    await t.pumpAndSettle();
    await t.tap(find.text('should stay lowercase'));
    await t.pumpAndSettle();
    await t.enterText(_box, 'changed my mind');
    await t.tap(find.text('Cancel'));
    await t.pumpAndSettle();
    expect(find.text('Send 2 comments'), findsOneWidget);
    expect(find.text('should stay lowercase'), findsOneWidget);

    // Closed without a button (a tap outside): what was typed is kept.
    await t.tap(find.text('+added'));
    await t.pumpAndSettle();
    await t.enterText(_box, 'kept anyway');
    await t.tapAt(const Offset(200, 20));
    await t.pumpAndSettle();
    expect(find.text('Send 3 comments'), findsOneWidget);
    await t.tap(find.text('kept anyway'));
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Delete comment'));
    await t.pumpAndSettle();
    expect(find.text('Send 2 comments'), findsOneWidget);

    await t.tap(find.text('Merge'));
    await t.pump();   // the button spins while its dialog is open, so nothing "settles"
    await t.pump(const Duration(milliseconds: 400));
    expect(find.textContaining('Your 2 unsent comments will be dropped.'), findsOneWidget);
    await t.tap(find.text('Cancel'));
    await t.pumpAndSettle();

    await t.tap(find.text('Send 2 comments'));
    await t.pumpAndSettle();
    expect([for (final c in s.sent) '${c['side']} ${c['line']} ${c['code']}: ${c['text']}'],
        ['new 2 TWO: should stay lowercase', 'old 2 two: keep this line']);
    expect(find.text('the build'), findsOneWidget, reason: 'back where you came from');
    expect(find.textContaining('Sent 2 comments'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('the Mac out of reach: says the comments are saved on the phone', (t) async {
    onMac = false;   // the phone's own words for it
    addTearDown(() => onMac = Platform.isMacOS);
    final s = _Store()..macOff = true;
    await _openChanges(t, s);
    await _comment(t, '+TWO', 'on the train');
    await t.tap(find.text('Send 1 comment'));
    await t.pumpAndSettle();
    expect(find.textContaining('Saved on your phone'), findsOneWidget);
    expect(find.textContaining('Sent your comment'), findsNothing);
    expect(find.text('the build'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('dictating a comment: the words land in it; a recording that cannot be read is kept', (t) async {
    // The microphone, stood in for: it "hears" one second of sound, then stops.
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    const channel = MethodChannel('com.llfbandit.record/messages');
    // Its events are sent as plain channel messages: a mock stream handler would leave the test's cleanup waiting.
    void tell(String name, Uint8List? event) => messenger.handlePlatformMessage(name, event == null ? null : const StandardMethodCodec().encodeSuccessEnvelope(event), (_) {});
    var sound = '';
    messenger.setMockMethodCallHandler(channel, (call) async {
      final id = (call.arguments as Map?)?['recorderId'];
      if (call.method == 'create') {
        messenger.setMockMethodCallHandler(MethodChannel('com.llfbandit.record/events/$id'), (_) async => null);
        final name = 'com.llfbandit.record/eventsRecord/$id';
        messenger.setMockMethodCallHandler(MethodChannel(name), (c) async {
          if (c.method == 'listen') {
            sound = name;
            scheduleMicrotask(() => tell(name, Uint8List(32000)));
          }
          return null;
        });
      }
      if (call.method == 'stop') tell(sound, null);
      return call.method == 'hasPermission' ? true : null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final home = Directory.systemTemp.createTempSync('devos-comment-');
    addTearDown(() => home.deleteSync(recursive: true));
    final s = _Store()..keeper = Keeper(home);
    await _openChanges(t, s);

    Future<void> settle() async {
      for (var i = 0; i < 8; i++) {
        await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
        await t.pump(const Duration(milliseconds: 100));
      }
    }
    Future<void> say() async {
      await t.tap(find.byTooltip('Say it'));
      await settle();
      await t.tap(find.byTooltip('Stop'));
      await settle();
    }
    List<File> recordings() => s.keeper.recordings.listSync().whereType<File>().toList();

    await t.tap(find.text('+TWO'));
    await t.pumpAndSettle();
    await t.enterText(_box, 'typed,');
    await say();
    expect(s.diffComments.of('abc').single.text, 'typed, said out loud');
    expect(recordings(), isEmpty, reason: 'the words are kept, so the recording can go');

    s.words = null;
    await say();
    expect(find.textContaining('kept as a voice note'), findsOneWidget);
    expect(s.voiceNotes, hasLength(1));
    expect(File(s.voiceNotes.single).existsSync(), isTrue);

    // Cancel while recording: thrown away, and the comment is as it was before the box was opened.
    await t.tap(find.text('Save'));
    await t.pumpAndSettle();
    await t.tap(find.text('typed, said out loud'));
    await t.pumpAndSettle();
    File(s.voiceNotes.single).deleteSync();
    s.words = 'not this';
    await t.tap(find.byTooltip('Say it'));
    await settle();
    await t.tap(find.text('Cancel'));
    await settle();
    expect(s.diffComments.of('abc').single.text, 'typed, said out loud');
    expect(recordings(), isEmpty);
    expect(t.takeException(), isNull);
  });

  testWidgets('while the build works, comments can be written but not sent', (t) async {
    final s = _Store(status: 'running');
    await _openChanges(t, s);
    await _comment(t, '+TWO', 'later');
    expect(find.text('The build is still working: send them when it finishes.'), findsOneWidget);
    expect(t.widget<FilledButton>(find.ancestor(of: find.text('Send 1 comment'), matching: find.bySubtype<FilledButton>())).onPressed, isNull);
    // It finishes while you're on the page: the diff is read again and they can go.
    final before = s.views.length;
    s.tasks['abc'] = _task('done');
    s.notifyListeners();
    await _settle(t);
    expect(s.views.length, before + 1);
    expect(find.text('The build is still working: send them when it finishes.'), findsNothing);
  });

  testWidgets('after comments: what changed since them, or everything, on a narrow phone with large text', (t) async {
    final s = _Store(commented: true);
    // A comment whose line the file no longer has is still shown, with the line it was about.
    s.diffComments.put('abc', const DiffComment(path: 'lib/a.txt', line: 40, side: 'new', code: 'gone now', text: 'about an old line'));
    await _openChanges(t, s, text: 1.3, size: const Size(360, 800));
    expect(s.views, ['auto']);
    expect(find.textContaining('Since your comments: 1 file'), findsOneWidget);
    expect(find.text('about an old line'), findsOneWidget);
    expect(find.text('Line 40: gone now'), findsOneWidget);
    await t.tap(find.text('All changes'));
    await t.pumpAndSettle();
    expect(s.views.last, 'all');
    expect(find.textContaining('Since your comments: 1 file'), findsNothing);
    await t.tap(find.byTooltip('See your comments'));
    await t.pumpAndSettle();
    expect(find.textContaining('lib/a.txt:40'), findsOneWidget);
    await t.tap(find.byTooltip('Delete comment'));
    await t.pumpAndSettle();
    expect(find.text('No comments left.'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets("the desktop's one-file diff takes comments too", (t) async {
    final s = _Store(commented: true);
    await _show(t, Scaffold(body: Workspace(store: s)), size: const Size(1600, 1000));
    await t.tap(find.text('demo').first);   // its project: the chats in it are listed
    await t.pumpAndSettle();
    await t.tap(find.text('Build it').first);   // the build's chat: the side panel shows its changes
    await t.pumpAndSettle();
    expect(find.text('Since your comments'), findsOneWidget);
    await t.tap(find.text('lib/a.txt'));
    await t.pumpAndSettle();
    await _comment(t, '+TWO', 'from the desk');
    expect(find.text('from the desk'), findsOneWidget);
    expect(s.diffComments.of('abc').single.line, 2);
    // Both the page and the side panel offer to send.
    await t.tap(find.text('Send 1 comment').first);
    await t.pumpAndSettle();
    expect(s.sent.single['text'], 'from the desk');
    expect(find.textContaining('Send 1 comment'), findsNothing);
    expect(t.takeException(), isNull);
  });
}
