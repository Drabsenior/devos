// Tasks waiting for room on the Mac (ADR 0040).
import 'package:devos_phone/screens.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final fresh = {'status': 'queued', 'run_request': '{"kind":"new"}'}, message = {'status': 'queued', 'run_request': '{"kind":"resume","message":"x"}'};
  test('a task waiting for room says so, and is told apart from one queued for before you leave', () {
    expect(statusLabel(fresh), 'Waits for room on the Mac');
    expect(statusLabel({'status': 'queued', 'run_request': null}), 'Queued for before you leave');
    expect(statusLabel({'status': 'queued', 'auto_run': 1}), 'Waits for an automatic run');
    expect(waitsForRoom({'status': 'running', 'run_request': null}), isFalse);
    expect([followUpWaits(fresh), followUpWaits(message)], [false, true]);
    expect([canMoveTask(fresh), canMoveTask(message)], [true, false]);   // a waiting message is taken back first
  });

  testWidgets('the limit: what is working and waiting, and changing it', (tester) async {
    final picked = <int?>[];
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: CapacityTile(
      capacity: const {'active': 2, 'max': 2, 'waiting': 3, 'auto_max': 2, 'chosen': null, 'choices': 8, 'memory_gb': 16, 'cores': 10, 'memory': 'ok'},
      onPick: (n) async => picked.add(n)))));
    expect(find.text('2 of 2 tasks working · 3 waiting'), findsOneWidget);
    for (final option in ['1', 'Automatic (2)']) {
      await tester.tap(find.byType(ListTile));
      await tester.pumpAndSettle();
      await tester.tap(find.text(option));
      await tester.pumpAndSettle();
    }
    expect(picked, [1, null]);
  });
}
