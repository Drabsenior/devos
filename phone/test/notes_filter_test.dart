import 'package:devos_phone/ideas_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  Store store() {
    final s = Store();
    final now = DateTime.now();
    void note(String id, String title, DateTime at) => s.ideas[id] = {
      'id': id, 'title': title, 'text': title, 'project': 'general', 'status': 'idea', 'urgency': 'week',
      'created_at': at.toUtc().toIso8601String(),
    };
    note('a', 'Said today', now);
    note('b', 'Said yesterday', DateTime(now.year, now.month, now.day - 1, 23, 59));
    note('c', 'Said last week', DateTime(now.year, now.month, now.day - 6, 12));
    return s;
  }

  Future<void> open(WidgetTester t, Widget screen) async {
    SharedPreferences.setMockInitialValues({});
    t.view.physicalSize = const Size(360, 1600);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    await t.pumpWidget(MaterialApp(home: screen));
    await t.pump();
  }

  testWidgets('Notes opens on today, has yesterday, and a view tab clears the filter', (t) async {
    await open(t, NotesScreen(store: store()));
    expect(find.text('Said today'), findsOneWidget);
    expect(find.text('Said yesterday'), findsNothing);

    await t.tap(find.widgetWithText(ChoiceChip, 'Yesterday'));
    await t.pump();
    expect(find.text('Said yesterday'), findsOneWidget);
    expect(find.text('Said today'), findsNothing);
    expect(find.text('Said last week'), findsNothing);

    await t.tap(find.text('Priorities'));
    await t.pumpAndSettle();
    expect(find.textContaining('Not sorted'), findsOneWidget);
    expect(find.text('Said last week'), findsOneWidget);
  });

  testWidgets('a search looks past today, unless you picked the date', (t) async {
    await open(t, NotesScreen(store: store()));
    await t.enterText(find.byType(TextField), 'last week');
    await t.pump();
    expect(find.text('Said last week'), findsOneWidget);

    await t.tap(find.widgetWithText(ChoiceChip, 'Today'));
    await t.pump();
    expect(find.text('Said last week'), findsNothing);
    expect(find.text('No notes match.'), findsOneWidget);
  });

  testWidgets('asked for any time, it opens on the priority lists', (t) async {
    await open(t, NotesScreen(store: store(), when: 'any'));
    expect(find.textContaining('Not sorted'), findsOneWidget);
    expect(find.text('Said yesterday'), findsOneWidget);
  });
}
