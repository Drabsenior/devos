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

  Future<void> settle(WidgetTester t) async {
    for (var i = 0; i < 6; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
  }

  Future<void> tap(WidgetTester t, Finder f) async {
    await t.tap(f);
    await settle(t);
  }

  Future<void> sheet(WidgetTester t) => tap(t, find.byTooltip('View and filter'));
  Future<void> closeSheet(WidgetTester t) async {
    await t.tapAt(const Offset(10, 10));
    await settle(t);
  }

  Finder chip(String label) => find.widgetWithText(ChoiceChip, label);

  testWidgets('Notes opens on today, has yesterday, and a view clears the filter', (t) async {
    final s = store();
    s.ideas['d'] = {...s.ideas['a']!, 'id': 'd', 'title': 'Dropped today', 'status': 'dropped'};
    await open(t, NotesScreen(store: s));
    expect(find.text('Said today'), findsOneWidget);
    expect(find.text('Said yesterday'), findsNothing);
    expect(find.text('Dropped today'), findsNothing);
    expect(find.text('Today: 1'), findsOneWidget);

    await sheet(t);
    await tap(t, chip('Yesterday'));
    await closeSheet(t);
    expect(find.text('Yesterday: 1'), findsOneWidget);
    expect(find.text('Said yesterday'), findsOneWidget);
    expect(find.text('Said today'), findsNothing);
    expect(find.text('Said last week'), findsNothing);

    await sheet(t);
    await tap(t, find.text('Priorities'));
    expect(find.textContaining('Not sorted'), findsOneWidget);
    expect(find.text('Said last week'), findsOneWidget);
  });

  testWidgets('Clear, or the Recent view, leads from today to every note', (t) async {
    await open(t, NotesScreen(store: store()));
    await sheet(t);
    await tap(t, find.text('Recent'));
    expect(find.text('Said last week'), findsOneWidget);
    expect(find.text('Today: 1'), findsNothing);
  });

  testWidgets('a search looks past today, unless you picked the date', (t) async {
    await open(t, NotesScreen(store: store()));
    await sheet(t);
    await t.enterText(find.byType(TextField), 'last week');
    await settle(t);
    await closeSheet(t);
    expect(find.text('Said last week'), findsOneWidget);

    await sheet(t);
    await tap(t, chip('Today'));
    await closeSheet(t);
    expect(find.text('Said last week'), findsNothing);
    expect(find.text('No notes match.'), findsOneWidget);
  });

  testWidgets('picking notes for a batch from the today view offers older notes too', (t) async {
    await open(t, NotesScreen(store: store()));
    await tap(t, find.byTooltip('Build several notes in one go'));
    expect(find.text('Pick notes for a batch'), findsOneWidget);
    expect(find.text('Said last week'), findsOneWidget);
  });

  testWidgets('asked for any time, it shows every note, on the lists if asked for them', (t) async {
    await open(t, NotesScreen(store: store(), when: 'any'));
    expect(find.text('Said last week'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
    await open(t, NotesScreen(store: store(), when: 'any', tab: 'lists'));
    expect(find.textContaining('Not sorted'), findsOneWidget);
    expect(find.text('Said yesterday'), findsOneWidget);
  });
}
