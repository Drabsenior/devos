import 'package:devos_phone/git_card.dart';
import 'package:devos_phone/store.dart' show Json;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Json _where({String? folder, bool linked = false, String? blocked, String? why, String? fix, Json? git}) =>
    {'folder': folder, 'linked': linked, 'blocked': blocked, 'why': why, 'fix': fix, 'git': git};

void main() {
  final linkedTo = <String>[];
  Future<void> show(WidgetTester t, Future<Json> Function() load) async {
    // A narrow phone, with large text: nothing may overflow (an overflow fails the test).
    t.view.physicalSize = const Size(360, 800);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    await t.pumpWidget(MaterialApp(
      home: MediaQuery(
        data: const MediaQueryData(size: Size(360, 800), textScaler: TextScaler.linear(1.3)),
        child: Scaffold(body: ListView(children: [GitCard(load: load, onLink: (f) async => linkedTo.add(f))])),
      ),
    ));
    await t.pumpAndSettle();
  }

  testWidgets('says what is uncommitted and not pushed, and lists it when opened', (t) async {
    await show(t, () async => _where(folder: '~/shop-server', linked: true, git: {
      'branch': 'seats', 'changed': 2, 'behind': 0, 'remote': true, 'stashes': 1, 'last_commit': '2 hours ago: Seat map redesign',
      'files': [' M a.js', '?? a/very/long/path/that/goes/on/and/on/for/the/whole/width/of/the/phone/and/more.js'], 'unpushed_total': 14,
      'unpushed': [{'hash': 'c55a6d6', 'when': '2 hours ago', 'branch': 'release/1.2', 'subject': 'Refund button for riders'}],
    }));
    expect(find.text('2 uncommitted · 14 not pushed'), findsOneWidget);
    expect(find.textContaining('On seats'), findsOneWidget);
    await t.tap(find.text('2 uncommitted · 14 not pushed'));
    await t.pumpAndSettle();
    expect(find.text(' M a.js'), findsOneWidget);
    expect(find.text('Refund button for riders'), findsOneWidget);
    expect(find.text('…and 13 more'), findsOneWidget);
    expect(find.text('1 stash · pushed as of the last fetch'), findsOneWidget);
  });

  testWidgets('in ~/Downloads: says why and gives the command, and no button that cannot work', (t) async {
    await show(t, () async => _where(folder: '~/Downloads/split/rider-app', blocked: 'guarded', why: 'Its code is in ~/Downloads/split/rider-app. macOS keeps …', fix: 'mv ~/Downloads/split/rider-app ~/rider-app'));
    expect(find.text('mv ~/Downloads/split/rider-app ~/rider-app'), findsOneWidget);
    expect(find.byTooltip('Copy the command'), findsOneWidget);
    expect(find.textContaining('Link ~'), findsNothing);
  });

  testWidgets('a folder DevOS found but nobody linked: one tap links it', (t) async {
    await show(t, () async => _where(folder: '~/rider_flutter', blocked: 'no_git', why: "~/rider_flutter isn't a git repository …"));
    await t.tap(find.text('Link ~/rider_flutter'));
    await t.pumpAndSettle();
    expect(linkedTo, ['~/rider_flutter']);
  });

  testWidgets('nothing known: no card; a failure can be tried again', (t) async {
    await show(t, () async => _where());
    expect(find.byType(Card), findsNothing);
    await t.pumpWidget(const SizedBox());
    var fail = true;
    await show(t, () async => fail ? throw Exception('HTTP 404') : _where(folder: '~/x', linked: true, git: {
      'branch': 'main', 'changed': 0, 'behind': 0, 'remote': false, 'stashes': 0, 'last_commit': null, 'files': [], 'unpushed_total': 3, 'unpushed': [],
    }));
    expect(find.text('HTTP 404'), findsOneWidget);
    fail = false;
    await t.tap(find.byTooltip('Try again'));
    await t.pumpAndSettle();
    expect(find.text('Nothing uncommitted · never pushed (no remote)'), findsOneWidget);
  });
}
