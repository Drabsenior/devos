// Home as asked on 2026-12-29: sessions first (going on, then ended), needs and reminders that say what they are, no ended
// batch, and Notes, Waiting and the manager one tap away.
import 'package:devos_phone/clock.dart';
import 'package:devos_phone/home.dart';
import 'package:devos_phone/ideas_screen.dart';
import 'package:devos_phone/manager_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/talking.dart';
import 'package:devos_phone/waiting.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

String _ago(Duration d) => DateTime.now().toUtc().subtract(d).toIso8601String();
Json _task(String id, String status, Duration ago, {String? worktree, int? tokens}) =>
    {'id': id, 'project': 'demo', 'status': status, 'prompt': 'Build $id', 'created_at': _ago(ago), 'updated_at': _ago(ago), 'worktree': worktree, 'tokens': tokens == null ? null : '{"m":{"in":$tokens,"out":0,"cache_read":0,"cache_write":0}}'};
Json _note(String id, Duration ago, {String? priority, String urgency = 'week', String by = 'ai', bool due = false}) => {
      'id': id, 'title': 'Note $id', 'text': 'Words', 'project': 'demo', 'status': 'idea', 'urgency': urgency, 'urgency_by': by, 'priority': priority, 'due': due,
      'created_at': _ago(ago), 'updated_at': _ago(ago),
    };

Future<void> _open(WidgetTester t, Widget page, {double height = 3000, double width = 411}) async {
  SharedPreferences.setMockInitialValues({});
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = Size(width, height);
  addTearDown(t.view.reset);
  await t.pumpWidget(MaterialApp(home: page));
  await t.pump(const Duration(milliseconds: 300));
}

class _Memo extends Talking {
  _Memo() : super(Store());
  int stops = 0;
  @override
  bool get recording => true;
  @override
  void stop() => stops++;
}

void main() {
  Store store(List<Json> tasks) => Store()
    ..synced = true
    ..tasks.addAll({for (final t in tasks) t['id'] as String: t});

  testWidgets('sessions are at the top: going on first, then ended, newest first, each with where it stands', (t) async {
    final s = store([
      _task('merged', 'merged', const Duration(hours: 3), tokens: 2500000),
      _task('ready', 'done', const Duration(minutes: 5), worktree: '/w', tokens: 12400),
      _task('busy', 'running', const Duration(minutes: 1)),
      _task('gone', 'discarded', const Duration(minutes: 2)),
    ]);
    s.reminders['r'] = {'id': 'r', 'title': 'Call the bank', 'status': 'idea', 'due': true, 'created_at': _ago(const Duration(days: 2))};
    await _open(t, HomeScreen(store: s));
    double y(String x) => t.getTopLeft(find.text(x)).dy;
    expect(y('Going on now · 1'), lessThan(y('Build busy')));
    expect(y('Build busy'), lessThan(y('Ended')));
    expect(y('Ended'), lessThan(y('Build ready')));
    expect(y('Build ready'), lessThan(y('Build merged')));
    expect(find.text('Build gone'), findsNothing);
    expect(find.text('Finished, not merged · 5 min ago · demo · 12k tokens'), findsOneWidget);
    expect(find.text('Merged · 3 h ago · demo · 2.5M tokens'), findsOneWidget);
    // A reminder says what it is; with nothing to answer there's no "Needs you".
    expect(y('Build merged'), lessThan(y('Reminders')));
    expect(find.text('Call the bank'), findsOneWidget);
    expect(find.text('Needs you'), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('a batch shows until it ends', (t) async {
    final s = store([])..batch = {'id': 'b', 'status': 'done', 'ended_at': _ago(const Duration(minutes: 5)), 'notes': const <Json>[]};
    await _open(t, HomeScreen(store: s));
    expect(find.textContaining('batch'), findsNothing);
  });

  testWidgets('a build that only waits to be merged is on the Waiting page, not under Reminders too', (t) async {
    final s = store([_task('t1', 'done', const Duration(hours: 1), worktree: '/w')]);
    s.ideas['n'] = {..._note('n', const Duration(days: 1), due: true), 'status': 'building', 'task_id': 't1', 'next': {'stage': 'review', 'merge': 'ready', 'base': 'main'}};
    s.waits = {'steps': [{'key': 'task:t1', 'task_id': 't1', 'project': 'demo', 'title': 'Build t1', 'at': _ago(const Duration(hours: 1)), 'merge': 'ready', 'base': 'main', 'later': false}], 'install': null, 'count': 1};
    await _open(t, HomeScreen(store: s));
    expect(find.text('Reminders'), findsNothing);
    expect(find.text('1 finished build waits for your next step.'), findsOneWidget);
  });

  testWidgets('the strip at the top: connected or not, and how much of the session and the week is used', (t) async {
    onMac = false;   // the phone's own top of Home
    addTearDown(() => onMac = true);
    final s = store([_task('busy', 'running', const Duration(minutes: 1))]);
    s.usage = {'windows': [for (final (w, pct) in [('five_hour', 42), ('seven_day', 100)]) {'window': w, 'utilization': pct, 'resets_at': DateTime.now().toUtc().add(const Duration(hours: 2)).toIso8601String()}]};
    s.lostSince = DateTime(2026, 12, 29, 12, 45);
    await _open(t, HomeScreen(store: s), width: 360);
    expect(find.text('Offline'), findsOneWidget);
    expect(find.text('since 12:45 PM'), findsOneWidget);
    expect(find.text('42% used'), findsOneWidget);
    expect(find.text('100% used'), findsOneWidget);
    expect(t.getTopLeft(find.text('Sessions')).dy, lessThan(260));   // the sessions start on the first screen, near the top
    expect(t.takeException(), isNull);
  });

  testWidgets('four tabs: Notes, Waiting and the manager are one tap away, and Back goes Home', (t) async {
    final s = store([_task('stuck', 'needs_you', const Duration(hours: 1))]);
    s.waits = {'steps': const <Json>[], 'install': null, 'count': 2};
    await _open(t, PhoneShell(store: s), height: 900, width: 360);
    final bar = find.byType(NavigationBar);
    Finder tab(String x) => find.descendant(of: bar.hitTestable(), matching: find.text(x));
    expect(tab('1'), findsOneWidget);   // needs you
    expect(tab('2'), findsOneWidget);   // waiting
    expect(find.byType(NotesScreen, skipOffstage: false), findsNothing);   // made when first opened
    for (final (name, page) in [('Notes', NotesScreen), ('Waiting', WaitingScreen), ('Manager', ManagerScreen)]) {
      await t.tap(tab(name));
      await t.pump(const Duration(milliseconds: 400));
      expect(find.byType(page), findsOneWidget);
      expect(t.takeException(), isNull);
    }
    await t.binding.handlePopRoute();
    await t.pump(const Duration(milliseconds: 400));
    expect(t.widget<NavigationBar>(bar.hitTestable()).selectedIndex, 0);
  });

  testWidgets("the recorder's Stop outside the app opens the memo, unless its own sheet is still there", (t) async {
    final talk = _Memo(), opened = <int>[];
    talk.listenOutside(() => opened.add(1));
    Future<void> tap(String m) => t.binding.defaultBinaryMessenger.handlePlatformMessage('devos/memo', const StandardMethodCodec().encodeMethodCall(MethodCall(m)), (_) {});
    talk.shown(null, true);
    await tap('open');
    await tap('stop');
    expect((opened.length, talk.stops), (0, 1));
    talk.shown(null, false);
    await tap('open');
    await tap('stop');
    expect((opened.length, talk.stops), (2, 2));
  });

  test('12-hour times', () {
    expect(clock(DateTime(2026, 12, 29, 0, 5)), '12:05 AM');
    expect(clock(DateTime(2026, 12, 29, 12)), '12:00 PM');
    expect(clock(DateTime(2026, 12, 29, 17, 29)), '5:29 PM');
    final now = DateTime(2026, 12, 29, 15);
    String line(DateTime t) => addedLine(t.toIso8601String(), at: now);
    expect(line(DateTime(2026, 12, 29, 14, 41)), '19 min ago · 2:41 PM');
    expect(line(DateTime(2026, 12, 29, 9)), '6 h ago · 9:00 AM');
    expect(line(DateTime(2026, 12, 28, 23, 10)), 'Yesterday, 11:10 PM');
    expect(line(DateTime(2026, 12, 25, 8)), 'Friday, 8:00 AM');
    expect(line(DateTime(2026, 12, 12, 8)), 'Dec 12');
    expect(line(DateTime(2025, 12, 12, 8)), 'Dec 12, 2025');
  });

  testWidgets('Notes: under their day, the time on its own line, and what matters marked', (t) async {
    final s = store([]);
    for (final n in [_note('new', const Duration(seconds: 5)), _note('flagged', const Duration(days: 10), priority: 'today'), _note('guess', const Duration(days: 10, minutes: 1), urgency: 'today')]) {
      s.ideas[n['id'] as String] = n;
    }
    await _open(t, NotesScreen(store: s, when: 'any'), width: 360);
    expect(find.text('Today'), findsNWidgets(2));   // the day, and the flagged one's list
    expect(find.textContaining('Just now · '), findsOneWidget);
    expect(find.byIcon(Icons.flag), findsNWidgets(2));   // only the one put on a list; "urgent" was a guess
    expect(find.byIcon(Icons.outlined_flag), findsNWidgets(2));
    expect(t.takeException(), isNull);
  });

  testWidgets('Waiting has what is done on its other side', (t) async {
    final s = store([_task('t1', 'merged', const Duration(hours: 2)), _task('old', 'merged', const Duration(days: 60))]);
    s.waits = {'steps': const <Json>[], 'install': null, 'count': 0};
    await _open(t, WaitingScreen(store: s), width: 360, height: 800);
    expect(find.text('Nothing finished is waiting for you.'), findsOneWidget);
    await t.tap(find.text('Done · 1'));
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Build t1'), findsOneWidget);
    expect(find.text('demo · merged 2 h ago'), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
