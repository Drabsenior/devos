// Long lists on Home fold: the first few, "Show more" for the rest (asked 2026-12-22).
import 'package:devos_phone/folded.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _row(String t) => Card(margin: const EdgeInsets.only(bottom: 8), child: ListTile(title: Text(t), subtitle: const Text('x')));

Future<void> _show(WidgetTester tester, int rows, {int first = FoldedSection.first, double below = 600}) => tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: ListView(children: [
          const SizedBox(height: 200, child: Text('tiles')),
          FoldedSection(total: rows, limit: first, builder: (open) => [const Text('Head'), for (var i = 1; i <= (open || rows < first ? rows : first); i++) _row('row $i')]),
          SizedBox(height: below, child: const Text('Today')),
        ]),
      ),
    ));

void main() {
  testWidgets('a long list shows three rows; Show more opens it all, Show less folds it', (tester) async {
    tester.view.physicalSize = const Size(1080, 6000);
    addTearDown(tester.view.reset);
    await _show(tester, 11);
    expect(find.textContaining('row '), findsNWidgets(3));
    await tester.tap(find.text('Show more (8)'));
    await tester.pumpAndSettle();
    expect(find.textContaining('row '), findsNWidgets(11));
    await tester.tap(find.text('Show less'));
    await tester.pumpAndSettle();
    expect(find.textContaining('row '), findsNWidgets(3));
  });

  testWidgets('a section can show more of its own; none hidden: no button', (tester) async {
    tester.view.physicalSize = const Size(1080, 6000);
    addTearDown(tester.view.reset);
    await _show(tester, 6, first: 5);
    expect(find.textContaining('row '), findsNWidgets(5));
    expect(find.text('Show more (1)'), findsOneWidget);
    await _show(tester, 5, first: 5);
    expect(find.textContaining('Show'), findsNothing);
  });

  testWidgets('an open list stays open when scrolled away, and folding goes back to its top', (tester) async {
    await _show(tester, 12, below: 3000);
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
    expect(find.text('Head').hitTestable(), findsOneWidget);
    expect(find.text('Show more (9)').hitTestable(), findsOneWidget);
  });
}
