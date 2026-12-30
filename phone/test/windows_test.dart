// Windows of their own on the Mac (ADR 0028): what can be checked without macOS. The real windows: companion/scripts/windows-serve.ts.
import 'package:devos_phone/notices.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/windows.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

Json task(String id, String status, [String prompt = 'Fix the total']) =>
    {'id': id, 'project': 'shop', 'prompt': prompt, 'status': status, 'created_at': '2026-12-28T10:00:00Z', 'updated_at': '2026-12-28T10:00:00Z'};

void main() {
  test("a window's title says what its task is doing", () {
    final s = Store();
    String title(String status, [String prompt = 'Fix the total']) {
      s.tasks['a1'] = task('a1', status, prompt);
      return windowName(s, 'task:a1').$1;
    }
    expect(title('running'), '● Fix the total');
    expect(title('waiting_approval'), '✋ Fix the total');
    expect(title('done'), '✓ Fix the total');
    expect(title('failed'), '✕ Fix the total');
    expect(title('running', '- One\n- two  three'), '● One - two three');
    expect(title('running', 'x' * 200).characters.length, 62);
    expect(title('running', ''), '● Task');
    expect(windowName(s, 'task:gone'), ('Task', ''));
    expect(windowName(s, 'live:gone').$1, 'Claude Code session');
  });

  test('"each in its own window" takes what runs or waits for you, not what is finished', () {
    final s = Store();
    for (final (id, st) in [('a1', 'running'), ('a2', 'done'), ('a3', 'waiting_you'), ('a4', 'queued'), ('a5', 'interrupted')]) {
      s.tasks[id] = task(id, st);
    }
    s.activities['b1'] = {'id': 'b1', 'investigate': 'running'};
    s.activities['b2'] = {'id': 'b2', 'investigate': 'done'};
    s.liveSessions = [{'id': 'c1', 'status': 'working'}, {'id': 'c2', 'status': 'idle'}];
    expect(runningWindows(s).toSet(), {'task:a1', 'task:a3', 'activity:b1', 'live:c1'});
  });

  testWidgets('with one window (the phone) nothing offers another', (t) async {
    final s = Store()..tasks['a1'] = task('a1', 'running')..tasks['a2'] = task('a2', 'running');
    await t.pumpWidget(MaterialApp(home: Column(children: [const OwnWindowButton('task:a1'), AllInWindowsButton(store: s)])));
    expect(find.byType(IconButton), findsNothing);
    expect(find.byType(TextButton), findsNothing);
    expect(windows.inFront(7), isTrue);
  });

  testWidgets('opening, the window in front, and closing', (t) async {
    const mac = MethodChannel('devos/windows');
    final asked = <String>[];
    var next = 5;
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(mac, (c) async {
      asked.add('${c.method} ${(c.arguments as Map?)?['key'] ?? ''}'.trim());
      return switch (c.method) { 'main' => t.view.viewId, 'open' => next++, _ => null };
    });
    Future<void> fromMac(String m, Object a) async {
      t.binding.defaultBinaryMessenger.handlePlatformMessage('devos/windows', const StandardMethodCodec().encodeMethodCall(MethodCall(m, a)), (_) {});
      await t.pump();
      await t.pump();
    }
    final s = Store()..tasks['a1'] = task('a1', 'running')..tasks['a2'] = task('a2', 'running');
    final nav = GlobalKey<NavigatorState>();
    await windows.start(s);
    await t.pumpWidget(MaterialApp(
      navigatorKey: nav,
      builder: (_, child) => NoticePopup(store: s, navigator: nav, child: child!),
      home: TaskScreen(store: s, taskId: 'a1'),
    ));
    expect(s.isOnScreen('a1'), isTrue);

    await t.tap(find.byTooltip('Open in its own window'));
    await t.pump();
    expect(windows.views, {'task:a1': 5});
    expect(find.byTooltip('Go to its window'), findsOneWidget);

    // Another window in front: this page doesn't count as looked at, and the popup isn't shown here.
    await fromMac('front', 5);
    expect(s.isOnScreen('a1'), isFalse);
    s.popup.value = {'id': 1, 'title': 'DevOS', 'body': 'Task finished', 'sound': 'done', 'data': {'task_id': 'a1'}};
    await t.pump();
    expect(find.text('Task finished'), findsNothing);

    // Back here: it is shown, and leads to the task's window.
    await fromMac('front', t.view.viewId);
    expect(s.isOnScreen('a1'), isTrue);
    s.popup.value = {'id': 2, 'title': 'DevOS', 'body': 'Task finished', 'sound': 'done', 'data': {'task_id': 'a1'}};
    await t.pump(const Duration(milliseconds: 10));
    await t.pump(const Duration(milliseconds: 500));
    asked.clear();
    await t.tap(find.text('Task finished'));
    await t.pump(const Duration(milliseconds: 500));
    expect(asked, contains('open task:a1'));

    // A status change renames the window, once.
    s.tasks['a1'] = task('a1', 'done');
    asked.clear();
    s.notifyListeners();
    s.notifyListeners();
    expect(asked, ['name task:a1']);

    await fromMac('closed', 'task:a1');
    expect(windows.isOpen('task:a1'), isFalse);
    await t.pump(const Duration(seconds: 8));   // the popup's own timer
  });
}
