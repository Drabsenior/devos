// The switch between two Claude accounts on the Claude usage page (ADR 0036).
import 'package:devos_phone/store.dart';
import 'package:devos_phone/accounts_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class _Store extends Store {
  final switched = <String>[];
  Object? fails;
  @override
  Future<void> switchAccount(String id) async {
    switched.add(id);
    if (fails != null) throw fails!;
    for (final a in (usage!['accounts'] as List).cast<Json>()) {
      a['active'] = a['id'] == id;
    }
    notifyListeners();
  }
}

Json _account(String id, {bool active = false, bool signedIn = true, bool same = false, num five = 10, int running = 0}) => {
      'id': id, 'active': active, 'signed_in': signedIn, 'email': signedIn ? '$id@example.com' : null, 'same': same, 'running': running,
      'sign_in': 'claude auth login', 'windows': [{'window': 'five_hour', 'utilization': five, 'stale': false}, {'window': 'seven_day', 'utilization': 20, 'stale': false}],
    };

Future<_Store> _open(WidgetTester t, List<Json> accounts) async {
  final s = _Store()..usage = {'windows': [], if (accounts.isNotEmpty) 'accounts': accounts};
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(360, 800);
  addTearDown(t.view.reset);
  await t.pumpWidget(MaterialApp(home: Scaffold(body: ListView(children: [AnimatedBuilder(animation: s, builder: (_, _) => AccountsCard(store: s))]))));
  return s;
}

void main() {
  testWidgets('both accounts with their usage; one tap switches', (t) async {
    final s = await _open(t, [_account('main', active: true, five: 100, running: 2), _account('second', five: 5)]);
    expect(find.text('main@example.com'), findsOneWidget);
    expect(find.text('Session 100%'), findsOneWidget);
    expect(find.text('Session 5%'), findsOneWidget);
    expect(find.text('2 running'), findsOneWidget);
    expect(find.text('In use'), findsOneWidget);
    await t.tap(find.text('Switch'));
    await t.pump();
    expect(s.switched, ['second']);
    expect(find.textContaining('DevOS now uses second@example.com'), findsOneWidget);
  });

  testWidgets('not signed in: what to run on the Mac, and no switch', (t) async {
    await _open(t, [_account('main', active: true), _account('second', signedIn: false)]);
    expect(find.text('claude auth login'), findsOneWidget);
    expect(find.text('Switch'), findsNothing);
  });

  testWidgets('the same account twice is said, and can\'t be switched to', (t) async {
    await _open(t, [_account('main', active: true), _account('second', same: true)]);
    expect(find.textContaining('same account'), findsOneWidget);
    expect(find.text('Switch'), findsNothing);
  });

  testWidgets('a refused switch says why', (t) async {
    final s = await _open(t, [_account('main', active: true), _account('second')]);
    s.fails = Exception("Couldn't check that account's sign-in. Try again.");
    await t.tap(find.text('Switch'));
    await t.pump();
    expect(find.textContaining("Couldn't check"), findsOneWidget);
    expect(find.text('Switch'), findsOneWidget);
  });

  testWidgets('a companion without the switch shows nothing', (t) async {
    await _open(t, []);
    expect(find.text('Claude account'), findsNothing);
  });
}
