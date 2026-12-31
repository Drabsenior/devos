// How DevOS looks, as you set it (ADR 0030): what a look changes, the looks you save, and the panel over the app.
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:devos_phone/activities_screen.dart';
import 'package:devos_phone/autorun_screen.dart';
import 'package:devos_phone/batch_screen.dart';
import 'package:devos_phone/design_panel.dart';
import 'package:devos_phone/due_screen.dart';
import 'package:devos_phone/home.dart';
import 'package:devos_phone/ideas_screen.dart';
import 'package:devos_phone/jobs_screen.dart';
import 'package:devos_phone/look.dart';
import 'package:devos_phone/overview.dart';
import 'package:devos_phone/main.dart';
import 'package:devos_phone/manager_screen.dart';
import 'package:devos_phone/prompts_screen.dart';
import 'package:devos_phone/reminders_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/threads_screen.dart';
import 'package:devos_phone/usage_screen.dart';
import 'package:devos_phone/waiting.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

Json _task(String id, String status, Duration ago) {
  final at = DateTime.now().toUtc().subtract(ago).toIso8601String();
  return {'id': id, 'project': 'shop', 'status': status, 'prompt': 'Build $id', 'created_at': at, 'updated_at': at};
}

Store _store() {
  final s = Store()
    ..synced = true
    ..loaded = true
    ..pairing = Pairing.parse('devos://pair?host=127.0.0.1&port=1&token=0123456789abcdef0123456789abcdef');
  for (final t in [
    _task('one', 'running', const Duration(minutes: 5)),
    _task('two', 'interrupted', const Duration(minutes: 9)),
    _task('three', 'done', const Duration(hours: 2)),
    _task('four', 'merged', const Duration(hours: 5)),
  ]) {
    s.tasks[t['id'] as String] = t;
  }
  s.threads = [for (var i = 0; i < 23; i++) {'id': 'th$i', 'status': 'open', 'title': 'Thread $i', 'project': 'shop'}];
  for (var i = 0; i < 12; i++) {
    s.ideas['n$i'] = {'id': 'n$i', 'title': 'Note $i', 'kind': 'task', 'status': 'idea', 'has_code': true, 'project': 'shop'};
  }
  return s;
}

/// The whole app as on the phone, with the panel open.
Future<Store> _phone(WidgetTester tester, {Size size = const Size(411, 890), bool open = true}) async {
  SharedPreferences.setMockInitialValues({});
  onMac = false;
  addTearDown(() => onMac = Platform.isMacOS);
  await looks.load();
  while (looks.canUndo) {
    looks.undo();
  }
  await looks.load();
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = size;
  addTearDown(tester.view.reset);
  addTearDown(looks.hide);
  final s = _store();
  await tester.pumpWidget(RepaintBoundary(key: const ValueKey('shot'), child: DevOSApp(store: s)));
  if (open) looks.show();
  await _settle(tester);
  return s;
}

/// A build that works has a spinner, so nothing ever "settles".
Future<void> _settle(WidgetTester tester) async {
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
}

double _corner(WidgetTester tester) {
  final card = tester.widget<Material>(find.descendant(of: find.byType(Card).first, matching: find.byType(Material)).first);
  return ((card.shape! as RoundedRectangleBorder).borderRadius as BorderRadius).topLeft.x;
}

double _y(WidgetTester tester, String heading) => tester.getTopLeft(find.descendant(of: find.byType(HomeScreen), matching: find.text(heading))).dy;

Future<void> _tap(WidgetTester tester, Finder f) async {
  await tester.ensureVisible(f);
  await tester.pump();
  await tester.tap(f);
  await _settle(tester);
}

Future<void> _tab(WidgetTester tester, String name) async {
  await _tap(tester, find.widgetWithText(ChoiceChip, name));
  await _settle(tester);
}

Future<void> _shot(WidgetTester tester, String name) async {
  final dir = Platform.environment['LOOK_SHOTS'];
  if (dir == null) return;
  debugDisableShadows = false;   // else drawn as solid black
  for (final e in tester.allRenderObjects) {
    e.markNeedsPaint();
  }
  await tester.pump();
  await tester.runAsync(() async {
    final image = await tester.renderObject<RenderRepaintBoundary>(find.byKey(const ValueKey('shot'))).toImage(pixelRatio: 1.5);
    File('$dir/$name.png').writeAsBytesSync((await image.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List());
  });
  debugDisableShadows = true;
}

void main() {
  // With the real letters: a test's own are twice as wide, and whether a row has room is what's tested here.
  // LOOK_SHOTS=<folder> also saves pictures of the pages, to look at.
  setUpAll(() async {
    final fonts = '${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts';
    for (final (family, files) in [('Roboto', ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf']), ('MaterialIcons', ['MaterialIcons-Regular.otf'])]) {
      final l = FontLoader(family);
      for (final f in files) {
        l.addFont(Future.value(ByteData.sublistView(File('$fonts/$f').readAsBytesSync())));
      }
      await l.load();
    }
  });

  group('a look', () {
    test("DevOS's own is what it looked like before", () {
      for (final b in Brightness.values) {
        final t = lookTheme(const Look(), b), before = ThemeData(colorSchemeSeed: Colors.teal, brightness: b, useMaterial3: true);
        expect(t.colorScheme, before.colorScheme);
        expect(t.textTheme, before.textTheme);
        expect(t.visualDensity, before.visualDensity);
        expect(t.scaffoldBackgroundColor, before.scaffoldBackgroundColor);
        expect(t.cardTheme.shape, RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)));
        expect(t.cardTheme.margin, isNull);
        expect(t.dialogTheme.shape, RoundedRectangleBorder(borderRadius: BorderRadius.circular(28)));
        expect(t.listTileTheme.contentPadding, isNull);
        expect(t.chipTheme.shape, const StadiumBorder());
        expect(t.filledButtonTheme.style!.backgroundColor, isNull);
      }
    });

    test('kept and read back; what this DevOS does not know is left out', () {
      const l = Look(id: 'a', name: 'Mine', corners: 4, text: 1.2, spacing: 0.7, color: 0xFF3F51B5, strength: 'vivid', mode: 'dark',
          buttons: 'outlined', cards: 'raised', sections: ['today', 'glance', 'batch', 'sessions', 'waiting', 'needs', 'reminders', 'ready'], hidden: {'ready'});
      final back = Look.fromJson(jsonDecode(jsonEncode(l.toJson())) as Json);
      expect(back.sameAs(l), isTrue);
      expect((back.id, back.name), ('a', 'Mine'));

      final odd = Look.fromJson({'corners': 900, 'text': 'big', 'cards': 'glass', 'sections': ['today', 'weather', 'glance', 'today'], 'hidden': ['weather', 'ready']});
      expect((odd.corners, odd.text, odd.cards), (36, 1, 'soft'));
      expect(odd.sections, unorderedEquals(homeSections.keys));
      expect(odd.sections.indexOf('today'), lessThan(odd.sections.indexOf('glance')));
      expect(odd.hidden, {'ready'});
    });

    test("text size goes on top of the device's own", () {
      expect(const LookTextScaler(TextScaler.linear(1.3), 1.2).scale(10), closeTo(15.6, 0.001));
    });

    test("the Overview's two sides: each in your order, and \"Needs you\" while Claude waits, hidden or not", () {
      expect(overviewSides(Looks.own).$1, ['notes', 'unmerged']);
      expect(overviewSides(Looks.own).$2, ['projects', 'needs', 'ongoing', 'unchecked', 'recent']);
      final moved = Looks.own.copyWith(overview: ['unmerged', 'recent', 'notes', 'projects', 'needs', 'ongoing', 'unchecked'], hidden: {'needs', 'projects'});
      expect(overviewSides(moved).$1, ['unmerged', 'notes']);
      expect(overviewSides(moved).$2, ['recent', 'ongoing', 'unchecked']);
      expect(overviewSides(moved, waits: true).$2, ['recent', 'needs', 'ongoing', 'unchecked']);
      final back = Look.fromJson(jsonDecode(jsonEncode(moved.toJson())) as Json);
      expect(back.overview, moved.overview);
      expect(back.hidden, moved.hidden);
      // A look kept before the Overview had its own sections.
      expect(Look.fromJson({'sections': ['today'], 'hidden': ['ready']}).overview, Looks.own.overview);
    });

    test('a new DevOS to install stays at the top, hidden or not', () {
      onMac = false;
      addTearDown(() => onMac = Platform.isMacOS);
      expect(shownSections(Looks.own, install: true).take(3), ['glance', 'waiting', 'batch']);
      expect(shownSections(Looks.own.copyWith(hidden: {'glance', 'waiting'}), install: true).first, 'waiting');
      expect(shownSections(Looks.own.copyWith(hidden: {'waiting'})), isNot(contains('waiting')));
    });
  });

  group('the looks you save', () {
    TestWidgetsFlutterBinding.ensureInitialized();
    late Looks l;
    setUp(() async {
      SharedPreferences.setMockInitialValues({});
      l = Looks();
      await l.load();
    });

    test('save, change, compare, update; and all of it is there after a restart', () async {
      l.change((x) => x.copyWith(corners: 6));
      expect(l.onDraft, isTrue);
      l.save('Sharp');
      expect((l.onDraft, l.now.name, l.now.corners), (false, 'Sharp', 6));
      l.change((x) => x.copyWith(spacing: 0.7));
      expect(l.base!.name, 'Sharp');
      l.pick('');   // DevOS's own, beside what isn't saved yet
      expect(l.now.sameAs(Looks.own), isTrue);
      expect(l.draft!.spacing, 0.7);

      await Future<void>.delayed(Duration.zero);
      final after = Looks();
      await after.load();
      expect(after.now.sameAs(Looks.own), isTrue);
      expect(after.saved.single.name, 'Sharp');
      after.pick(null);
      expect(after.now.spacing, 0.7);
      after.update();
      expect((after.onDraft, after.draft, after.saved.single.spacing), (false, null, 0.7));
    });

    test('changing it back by hand leaves nothing to save', () {
      l.change((x) => x.copyWith(corners: 6));
      l.change((x) => x.copyWith(corners: 20));
      expect((l.onDraft, l.draft), (false, null));
    });

    test('a whole drag is one undo; a drag that goes nowhere is none', () {
      l.slideStart();
      for (final c in [18.0, 12.0, 7.0]) {
        l.change((x) => x.copyWith(corners: c));
      }
      l.slideEnd();
      l.undo();
      expect((l.now.corners, l.canUndo), (20, false));
      l.slideStart();
      l.slideEnd();
      expect(l.canUndo, isFalse);
    });

    test('a deleted look comes back with undo', () {
      l.change((x) => x.copyWith(corners: 6));
      l.save('Sharp');
      l.remove(l.now.id);
      expect(l.saved, isEmpty);
      expect(l.now.corners, 20);
      l.undo();
      expect((l.saved.single.name, l.now.corners), ('Sharp', 6));
    });

    test("something unreadable is DevOS's own look", () async {
      SharedPreferences.setMockInitialValues({'looks': '{"saved": 4'});
      await l.load();
      expect(l.now.sameAs(Looks.own), isTrue);
    });
  });

  group('the panel, over the app', () {
    testWidgets('the menu opens it over Home; the corner slider moves the real cards while it is dragged', (tester) async {
      await _phone(tester, open: false);
      expect(find.byType(DesignPanel), findsNothing);
      await tester.tap(find.byTooltip('Open navigation menu'));
      await _settle(tester);
      await tester.scrollUntilVisible(find.text('Design'), 200, scrollable: find.descendant(of: find.byType(NavigationDrawer), matching: find.byType(Scrollable)));
      await tester.tap(find.text('Design'));
      await _settle(tester);
      expect(find.byType(DesignPanel), findsOneWidget);
      expect(find.byType(HomeScreen), findsOneWidget);
      expect(_corner(tester), 20);
      await _shot(tester, '1-open');

      final slider = find.byKey(const ValueKey('slide-Corners'));
      final at = tester.getTopLeft(slider);
      final drag = await tester.startGesture(tester.getCenter(slider));
      await drag.moveBy(const Offset(-100, 0));
      await tester.pump();
      expect(tester.widget<Slider>(slider).value, looks.now.corners);   // the slider itself follows
      expect(find.text('Save this look'), findsOneWidget);
      expect(tester.getTopLeft(slider), at);   // and stays under the finger
      final during = _corner(tester);
      expect(during, lessThan(12));
      await drag.moveBy(const Offset(-200, 0));
      await drag.up();
      await _settle(tester);
      expect(_corner(tester), 0);
      await _shot(tester, '2-square');
      await tester.tap(find.byTooltip('Undo'));
      await _settle(tester);
      expect(_corner(tester), 20);
      expect(tester.widget<Slider>(slider).value, 20);
      expect(tester.takeException(), isNull);
    });

    testWidgets('saved under a name, and one tap between looks', (tester) async {
      await _phone(tester);
      await _tap(tester, find.byKey(const ValueKey('Buttons-outlined')));
      await _tap(tester, find.byKey(const ValueKey('Cards-outlined')));
      expect((looks.now.buttons, looks.now.cards), ('outlined', 'outlined'));
      expect(find.text('DevOS, changed'), findsOneWidget);
      await _tab(tester, 'Colors');
      await tester.tap(find.byKey(const ValueKey('color-Indigo')));
      await _settle(tester);
      await _shot(tester, '3-indigo');
      await tester.tap(find.text('Save this look'));
      await _settle(tester);
      await tester.enterText(find.byType(TextField), 'Night shift');
      await tester.tap(find.text('Save'));
      await _settle(tester);
      expect(looks.saved.single.name, 'Night shift');
      await _shot(tester, '4-looks');
      await tester.tap(find.byKey(const ValueKey('look-DevOS')));
      await _settle(tester);
      expect(Theme.of(tester.element(find.byType(HomeScreen))).colorScheme.primary, lookTheme(const Look(), Brightness.light).colorScheme.primary);
      await tester.tap(find.byKey(const ValueKey('look-Night shift')));
      await _settle(tester);
      expect(looks.now.buttons, 'outlined');
      expect(tester.takeException(), isNull);
    });

    testWidgets('a section is dragged up, another hidden; Needs you comes back when Claude waits', (tester) async {
      final s = await _phone(tester, size: const Size(411, 2200));
      expect(_y(tester, 'Sessions'), lessThan(_y(tester, 'Today')));
      await _tab(tester, 'Sections');
      final row = find.byKey(const ValueKey('section-today'));
      final drag = await tester.startGesture(tester.getCenter(find.descendant(of: row, matching: find.byIcon(Icons.drag_handle))));
      await tester.pump(const Duration(milliseconds: 50));
      for (var i = 0; i < 24; i++) {
        await drag.moveBy(const Offset(0, -14));
        await tester.pump(const Duration(milliseconds: 50));
      }
      await drag.up();
      await _settle(tester);
      await _settle(tester);
      expect(looks.now.sections.indexOf('today'), lessThan(looks.now.sections.indexOf('sessions')));
      expect(_y(tester, 'Today'), lessThan(_y(tester, 'Sessions')));

      await tester.tap(find.byTooltip('Hide Sessions'));
      await tester.tap(find.byTooltip('Hide Needs you'));
      await _settle(tester);
      Finder home(String t) => find.descendant(of: find.byType(HomeScreen), matching: find.text(t));
      expect(home('Sessions'), findsNothing);
      await _shot(tester, '5-sections');
      s.tasks['stuck'] = _task('stuck', 'needs_you', Duration.zero);
      s.notifyListeners();
      await _settle(tester);
      expect(home('Needs you'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('everything hidden says so, and leads back', (tester) async {
      await _phone(tester, open: false);
      looks.change((l) => l.copyWith(hidden: homeSections.keys.toSet()));
      await _settle(tester);
      await tester.tap(find.text('Open Design to bring them back'));
      await _settle(tester);
      expect(find.byType(DesignPanel), findsOneWidget);
    });

    testWidgets('it can be moved off what is behind it, folded, and closed with Back; the app under it still works', (tester) async {
      await _phone(tester);
      final panel = find.byKey(const ValueKey('design-panel'));
      final low = tester.getTopLeft(panel).dy;
      await tester.drag(find.byKey(const ValueKey('design-bar')), const Offset(0, -900));
      await _settle(tester);
      expect(tester.getTopLeft(panel).dy, inInclusiveRange(0, 10));   // stopped at the top edge
      expect(low, greaterThan(300));
      await tester.tap(find.byTooltip('Fold'));
      await _settle(tester);
      expect(tester.getSize(panel).height, 56);
      await tester.drag(find.byKey(const ValueKey('design-bar')), const Offset(0, 900));
      await _settle(tester);
      // At its lowest it leaves the tabs free.
      expect(tester.getBottomLeft(panel).dy, lessThanOrEqualTo(tester.getTopLeft(find.byType(NavigationBar)).dy));
      await tester.tap(find.text('Waiting').last);
      await _settle(tester);
      expect(find.byType(WaitingScreen), findsOneWidget);
      await tester.tap(find.text('Home').last);
      await _settle(tester);
      final tiles = tester.getTopLeft(find.text('Session')).dy;
      await tester.drag(find.byType(HomeScreen), const Offset(0, -80));
      await _settle(tester);
      expect(tester.getTopLeft(find.text('Session')).dy, lessThan(tiles));
      expect(await tester.binding.handlePopRoute(), isTrue);
      await _settle(tester);
      expect(find.byType(DesignPanel), findsNothing);
      expect(tester.takeException(), isNull);
    });

    for (final (name, look, size) in [
      ('small and tight', const Look(corners: 0, text: 0.8, spacing: 0.5, buttons: 'soft', cards: 'flat', strength: 'muted'), const Size(360, 740)),
      ('large and wide', const Look(corners: 36, text: 1.4, spacing: 1.6, buttons: 'raised', cards: 'raised', strength: 'vivid', mode: 'dark', color: 0xFFD81B60), const Size(360, 740)),
    ]) {
      testWidgets('at the ends of every slider nothing runs over: $name', (tester) async {
        await _phone(tester, size: size);
        looks.change((_) => look);
        await _settle(tester);
        expect(tester.takeException(), isNull);
        await _shot(tester, '6-$name');
        for (final t in ['Looks', 'Colors', 'Sections', 'Shape']) {
          await _tab(tester, t);
          expect(tester.takeException(), isNull, reason: t);
        }
        looks.hide();
        await tester.pump();
        await tester.drag(find.byType(HomeScreen), const Offset(0, -500));
        await _settle(tester);
        expect(tester.takeException(), isNull);
        await _shot(tester, '7-$name');
      });
    }

    for (final (name, page) in <(String, Widget Function(Store))>[
      ('Jobs', (s) => JobsScreen(store: s)),
      ('Builds by project', (s) => TasksScreen(store: s)),
      ('a build', (s) => TaskScreen(store: s, taskId: 'three')),
      ('Notes', (s) => NotesScreen(store: s)),
      ('Reminders', (s) => RemindersScreen(store: s)),
      ('Due', (s) => DueScreen(store: s)),
      ('Activities', (s) => ActivitiesScreen(store: s)),
      ('Threads', (s) => ThreadsScreen(store: s)),
      ('Claude sessions', (s) => PromptsScreen(store: s)),
      ('Batch run', (s) => BatchScreen(store: s)),
      ('Automatic runs', (s) => AutoRunScreen(store: s)),
      ('Usage', (s) => UsageScreen(store: s)),
      ('Projects', (s) => ProjectsListScreen(store: s)),
      ('Waiting', (s) => WaitingScreen(store: s)),
      ('Manager', (s) => ManagerScreen(store: s)),
    ]) {
      testWidgets('the other pages at both ends: $name', (tester) async {
        final s = await _phone(tester, size: const Size(384, 830), open: false);
        navigatorKey.currentState!.push(MaterialPageRoute(builder: (_) => page(s)));
        await _settle(tester);
        for (final look in const [Look(corners: 36, text: 1.4, spacing: 1.6), Look(corners: 0, text: 0.8, spacing: 0.5, buttons: 'outlined', cards: 'outlined')]) {
          looks.change((_) => look);
          await _settle(tester);
          await _shot(tester, 'page-$name-${look.text}');
          expect(tester.takeException(), isNull, reason: '${look.text}');
          // Nothing in the page's bar lies over Back.
          final back = tester.getRect(find.byType(BackButton).last);
          for (final e in find.descendant(of: find.byType(AppBar).last, matching: find.byWidgetPredicate((w) => w is ButtonStyleButton || w is ActionChip)).evaluate()) {
            final r = tester.getRect(find.byWidget(e.widget));
            // Only what shares Back's row: a bar may have a second one under it (Waiting's two tabs).
            if (!back.contains(r.center) && r.top < back.bottom) expect(r.left, greaterThanOrEqualTo(back.right), reason: '${e.widget} at ${look.text}');
          }
        }
        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(seconds: 30));   // what a page still had going
      });
    }

    testWidgets('with the device\'s own text at its largest, the panel still fits', (tester) async {
      tester.platformDispatcher.textScaleFactorTestValue = 1.5;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await _phone(tester, size: const Size(360, 740));
      looks.change((l) => l.copyWith(text: 1.4));
      await _settle(tester);
      for (final t in ['Looks', 'Colors', 'Sections', 'Shape']) {
        await _tab(tester, t);
        expect(tester.takeException(), isNull, reason: t);
      }
      await _shot(tester, '8-large-device-text');
    });

    testWidgets('on the Mac: the Overview in your order, and no panel in a task\'s own window', (tester) async {
      await _phone(tester, size: const Size(1300, 900), open: false);
      onMac = true;
      looks.change((l) => l.copyWith(overview: ['unmerged', 'notes', 'ongoing', 'projects', 'needs', 'unchecked', 'recent'], hidden: {'recent'}));
      looks.show();
      await tester.pumpWidget(RepaintBoundary(
          key: const ValueKey('shot'),
          child: MaterialApp(theme: lookTheme(looks.now, Brightness.light), builder: (_, child) => DesignLayer(child: child!), home: OverviewScreen(store: _store()..synced = true))));
      await _settle(tester);
      Finder page(String x) => find.descendant(of: find.byType(OverviewScreen), matching: find.text(x));
      expect(tester.getTopLeft(page('Not merged')).dy, lessThan(tester.getTopLeft(page('Notes')).dy));
      expect(tester.getTopLeft(page('Ongoing tasks')).dy, lessThan(tester.getTopLeft(page('Projects')).dy));
      expect(page('Recently done'), findsNothing);
      // The panel lists the two sides, and a section is brought back from there.
      await _tab(tester, 'Sections');
      expect(find.text('Left side'), findsOneWidget);
      await _shot(tester, '9-mac');
      await _tap(tester, find.byTooltip('Show Recently done'));
      expect(looks.now.hidden, isEmpty);
      await tester.pumpWidget(const MaterialApp(home: DesignLayer(panel: false, child: Text('a task'))));
      expect(find.byType(DesignPanel), findsNothing);
      expect(tester.takeException(), isNull);
    });
  });
}
