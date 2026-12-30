import 'package:devos_phone/home.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _row(String t) => Card(margin: const EdgeInsets.only(bottom: 8), child: ListTile(title: Text(t), subtitle: const Text('x')));

Future<void> _show(WidgetTester tester, {required int rows, int ready = 0, double below = 600}) => tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: ListView(children: [
          const SizedBox(height: 200, child: Text('tiles')),
          ActiveSection(
            rows: [for (var i = 1; i <= rows; i++) _row('row $i')],
            ready: [for (var i = 1; i <= ready; i++) _row('ready $i')],
            readyTotal: ready,
            onAllReady: () {},
          ),
          SizedBox(height: below, child: const Text('Today')),
        ]),
      ),
    ));

void main() {
  testWidgets('Needs you: three reminders of eleven, all of them after Show more', (tester) async {
    tester.view.physicalSize = const Size(1080, 9000);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: ListView(children: [
          FoldedSection(
            total: 11,
            builder: (open) => [const Text('Needs you'), for (var i = 1; i <= (open ? 11 : FoldedSection.first); i++) _row('note $i')],
          ),
        ]),
      ),
    ));
    expect(find.textContaining('note '), findsNWidgets(3));
    await tester.tap(find.text('Show more (8)'));
    await tester.pumpAndSettle();
    expect(find.textContaining('note '), findsNWidgets(11));
  });

  testWidgets('a long list shows three rows; Show more opens it all, Show less folds it', (tester) async {
    tester.view.physicalSize = const Size(1080, 6000);
    addTearDown(tester.view.reset);
    await _show(tester, rows: 10, ready: 2);
    expect(find.textContaining('row '), findsNWidgets(3));
    expect(find.text('Ready to start'), findsNothing);
    await tester.tap(find.text('Show more (9)'));
    await tester.pumpAndSettle();
    expect(find.textContaining('row '), findsNWidgets(10));
    expect(find.text('Ready to start'), findsOneWidget);
    expect(find.text('ready 2'), findsOneWidget);
    await tester.tap(find.text('Show less'));
    await tester.pumpAndSettle();
    expect(find.textContaining('row '), findsNWidgets(3));
  });

  testWidgets('three or fewer: no button, and Ready to start fills the free rows', (tester) async {
    await _show(tester, rows: 1, ready: 2);
    expect(find.text('ready 2'), findsOneWidget);
    expect(find.textContaining('Show'), findsNothing);
  });

  testWidgets('an open list stays open when scrolled away, and folding goes back to its top', (tester) async {
    await _show(tester, rows: 12, below: 3000);
    await tester.tap(find.text('Show more (9)'));
    await tester.pumpAndSettle();
    final list = tester.state<ScrollableState>(find.byType(Scrollable).first).position;
    list.jumpTo(list.maxScrollExtent);
    await tester.pumpAndSettle();
    list.jumpTo(700);
    await tester.pumpAndSettle();
    expect(find.text('Show less'), findsOneWidget);
    await tester.tap(find.text('Show less'));
    await tester.pumpAndSettle();
    expect(find.text('Active').hitTestable(), findsOneWidget);
    expect(find.text('Show more (9)').hitTestable(), findsOneWidget);
  });
}
