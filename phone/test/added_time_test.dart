import 'package:devos_phone/ideas_screen.dart';
import 'package:devos_phone/note_screen.dart';
import 'package:devos_phone/reminders_screen.dart';
import 'package:devos_phone/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

String before(Duration d) => DateTime.now().subtract(d).toUtc().toIso8601String();

Json note(String id, String created) => {
      'id': id, 'title': 'Note $id', 'text': 'Words', 'project': 'demo', 'status': 'idea', 'urgency': 'week', 'created_at': created, 'updated_at': created,
    };

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  void phoneSize(WidgetTester t) {
    t.view.physicalSize = const Size(360, 800);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
  }

  test('how long ago, short, and the date from a week on', () {
    expect(addedLabel(before(const Duration(seconds: 5))), 'just now');
    expect(addedLabel(before(const Duration(minutes: 2, seconds: 5))), '2 min ago');
    expect(addedLabel(before(const Duration(hours: 3, minutes: 1))), '3 h ago');
    expect(addedLabel(before(const Duration(days: 1, hours: 1))), '1 d ago');
    expect(addedLabel(before(const Duration(days: 6, hours: 1))), '6 d ago');
    final week = DateTime.now().subtract(const Duration(days: 8));
    expect(addedLabel(week.toUtc().toIso8601String()), matches('^[A-Z][a-z]{2} ${week.day}(, ${week.year})?\$'));
    expect(addedLabel('2020-03-05T12:00:00Z'), 'Mar 5, 2020');
    expect(addedLabel(null), '');
    expect(addedText(null), '');
    expect(addedText(before(const Duration(days: 2, hours: 1))), 'added 2 d ago');
  });

  testWidgets('a note row and the note\'s own page say when it was added', (t) async {
    phoneSize(t);
    final s = Store();
    s.ideas['a'] = note('a', before(const Duration(hours: 2, minutes: 1)));
    await t.pumpWidget(MaterialApp(home: Scaffold(body: NoteTile(store: s, idea: s.ideas['a']!))));
    expect(find.textContaining('2 h ago'), findsOneWidget);
    await t.pumpWidget(MaterialApp(home: NoteScreen(store: s, ideaId: 'a')));
    await t.pump();
    expect(find.text('Added 2 h ago'), findsOneWidget);
  });

  testWidgets('reminders say when they were added, done ones and the open sheet too', (t) async {
    phoneSize(t);
    final s = Store();
    s.reminders['a'] = {'id': 'a', 'title': 'Call the bank', 'text': 'Call the bank', 'status': 'idea', 'urgency': 'week', 'created_at': before(const Duration(days: 1, hours: 1))};
    s.reminders['b'] = {'id': 'b', 'title': 'Old thing', 'text': 'Old thing', 'status': 'deployed', 'urgency': 'week', 'created_at': '2020-03-05T12:00:00Z'};
    await t.pumpWidget(MaterialApp(home: RemindersScreen(store: s)));
    await t.pump();
    expect(find.text('Every 2 days · added 1 d ago'), findsOneWidget);
    await t.tap(find.text('Done (1)'));
    await t.pumpAndSettle();
    expect(find.text('added Mar 5, 2020'), findsOneWidget);
    await t.tap(find.text('Call the bank'));
    await t.pumpAndSettle();
    expect(find.text('Added 1 d ago'), findsOneWidget);
  });
}
