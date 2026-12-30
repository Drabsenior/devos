// Tuning and the embedded preview (2026-12-25, ADR 0039): the card in a conversation and on a build, the page opened
// inside the app, "Keep this" coming back from it, and what happens when a page can't open.

import 'package:devos_phone/preview_screen.dart';
import 'package:devos_phone/screens.dart';
import 'package:devos_phone/session.dart';
import 'package:devos_phone/store.dart';
import 'package:devos_phone/tune.dart';
import 'package:devos_phone/web_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

/// A web view that only notes what it was told.
class _Web extends WebViewPlatform {
  static late _View last;
  @override
  PlatformWebViewController createPlatformWebViewController(PlatformWebViewControllerCreationParams params) => last = _View(params);
  @override
  PlatformNavigationDelegate createPlatformNavigationDelegate(PlatformNavigationDelegateCreationParams params) => _Nav(params);
  @override
  PlatformWebViewWidget createPlatformWebViewWidget(PlatformWebViewWidgetCreationParams params) => _Box(params);
}

class _View extends PlatformWebViewController {
  _View(super.params) : super.implementation();
  final loaded = <String>[];
  final channels = <String, JavaScriptChannelParams>{};
  late _Nav nav;
  int history = 0, reloads = 0;
  String title = 'Driver';
  Future<bool> Function(JavaScriptConfirmDialogRequest)? confirm;
  @override
  Future<void> loadRequest(LoadRequestParams params) async => loaded.add('${params.uri}');
  @override
  Future<void> setJavaScriptMode(JavaScriptMode m) async {}
  @override
  Future<void> setPlatformNavigationDelegate(PlatformNavigationDelegate d) async => nav = d as _Nav;
  @override
  Future<void> addJavaScriptChannel(JavaScriptChannelParams p) async => channels[p.name] = p;
  @override
  Future<void> setOnJavaScriptAlertDialog(Future<void> Function(JavaScriptAlertDialogRequest) f) async {}
  @override
  Future<void> setOnJavaScriptConfirmDialog(Future<bool> Function(JavaScriptConfirmDialogRequest) f) async => confirm = f;
  @override
  Future<void> setOnJavaScriptTextInputDialog(Future<String> Function(JavaScriptTextInputDialogRequest) f) async {}
  @override
  Future<bool> canGoBack() async => history > 0;
  @override
  Future<void> goBack() async => history--;
  @override
  Future<void> reload() async => reloads++;
  @override
  Future<String?> getTitle() async => title;
}

class _Nav extends PlatformNavigationDelegate {
  _Nav(super.params) : super.implementation();
  late PageEventCallback started, finished;
  late WebResourceErrorCallback error;
  late NavigationRequestCallback link;
  @override
  Future<void> setOnNavigationRequest(NavigationRequestCallback f) async => link = f;
  @override
  Future<void> setOnPageStarted(PageEventCallback f) async => started = f;
  @override
  Future<void> setOnPageFinished(PageEventCallback f) async => finished = f;
  @override
  Future<void> setOnWebResourceError(WebResourceErrorCallback f) async => error = f;
}

class _Box extends PlatformWebViewWidget {
  _Box(super.params) : super.implementation();
  @override
  Widget build(BuildContext context) => const SizedBox.expand(key: ValueKey('web'));
}

/// Answers instead of a Mac.
class _Store extends Store {
  int opened = 0;
  Object? fails;
  bool stillStarting = false;
  @override
  Future<Uri> tuningUrl(String id, {required bool dark, void Function(String)? waiting}) async {
    waiting?.call('npm run dev');
    while (stillStarting) {
      await Future<void>.delayed(const Duration(seconds: 1));
      waiting?.call('npm run dev');
    }
    if (fails != null) throw fails!;
    return Uri.parse('http://mac:8791/__devos/enter?c=${++opened}');
  }

  @override
  Future<Uri> previewUrl(int port) async => Uri.parse('http://mac:8791/__devos/enter?c=${++opened}');
  @override
  Future<Json> previews({bool projects = false}) async => {
        'servers': [
          {'id': 's1', 'project': 'driver-web', 'folder': '/Users/me/driver-web', 'kind': 'vite', 'port': 5173, 'frontend': true, 'status': 'running', 'by': 'mac',
            'calls': [{'port': 3000, 'running': true}]},
        ],
        if (projects) 'projects': <Json>[],
      };
}

Json _tuning({String status = 'open', List<Json>? kept, String? chat = 'c1', String? task}) => {
      'id': 'aaaa1111', 'chat_id': chat, 'task_id': task, 'project': 'driver-web', 'title': 'Driver page', 'page': '/driver', 'status': status, 'kept': kept,
      'controls': [{'label': 'Main color', 'kind': 'color'}, {'label': 'Corners', 'kind': 'size'}, {'label': 'New trip sound', 'kind': 'pick'}, {'label': 'Sections', 'kind': 'order'}],
      'started': false, 'created_at': '2026-12-25T10:00:02Z', 'kept_at': null,
    };

_Store _chat(Json tuning) {
  final s = _Store();
  s.chats['c1'] = {'id': 'c1', 'project': 'driver-web', 'title': 'Driver page'};
  s.chatMessages['c1'] = [
    {'id': 'm1', 'chat_id': 'c1', 'role': 'you', 'text': 'Let me tune the driver page', 'status': 'done', 'at': '2026-12-25T10:00:00Z'},
    {'id': 'm2', 'chat_id': 'c1', 'role': 'claude', 'text': 'It is ready.', 'status': 'done', 'at': '2026-12-25T10:00:01Z', 'options': '[{"label":"Also the menu","send":"Also the menu"}]'},
  ];
  s.tunings['aaaa1111'] = tuning;
  return s;
}

Widget _timeline(Store s) => ListenableBuilder(
    listenable: s, builder: (context, _) => ListView(children: sessionTimeline(context, s, chatId: 'c1', onSay: (_, {of}) async {})));

Future<void> _show(WidgetTester t, Widget page, {double width = 360, double scale = 1.3}) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = Size(width, 800);
  addTearDown(t.view.reset);
  await t.pumpWidget(MaterialApp(
    builder: (c, child) => MediaQuery(data: MediaQuery.of(c).copyWith(textScaler: TextScaler.linear(scale)), child: child!),
    home: Scaffold(body: page),
  ));
  await _settle(t);
}

Future<void> _settle(WidgetTester t) async {   // not pumpAndSettle: a loading bar never settles
  for (var i = 0; i < 8; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    WebViewPlatform.instance = _Web();
  });

  testWidgets('the card says what can be tuned, opens the page inside the app, and "Keep this" comes back', (t) async {
    final s = _chat(_tuning());
    await _show(t, _timeline(s));
    for (final x in ['Tune: Driver page', 'Main color', 'Corners', 'New trip sound', 'Sections']) {
      expect(find.text(x), findsOneWidget);
    }
    expect(find.text('Also the menu'), findsOneWidget, reason: "the reply's own buttons stay under it");
    await t.tap(find.text('Tune it'));
    await _settle(t);
    expect(_Web.last.loaded, ['http://mac:8791/__devos/enter?c=1']);
    expect(find.byKey(const ValueKey('web')), findsOneWidget);
    expect(find.byTooltip('Open in browser'), findsOneWidget);
    _Web.last.channels['DevOS']!.onMessageReceived(const JavaScriptMessage(message: 'kept'));
    s.tunings['aaaa1111'] = _tuning(status: 'kept', kept: [{'label': 'Main color', 'value': '#0d9488'}, {'label': 'Sections', 'value': 'Rating, Earnings, Trips'}]);
    s.notifyListeners();
    await _settle(t);
    expect(find.byType(WebPage), findsNothing);
    expect(find.text('Sent to Claude, with the exact values'), findsOneWidget);
    expect(find.text('You tuned: Driver page'), findsOneWidget);
    expect(find.textContaining('#0d9488', findRichText: true), findsOneWidget);
    expect(find.text('Tune again'), findsOneWidget);
  });

  testWidgets('what only Claude needs is folded out of your message', (t) async {
    final s = _chat(_tuning());
    s.chatMessages['c1']!.add({'id': 'm3', 'chat_id': 'c1', 'role': 'you', 'status': 'done', 'at': '2026-12-25T10:01:00Z',
        'text': 'Keep these from the tuning "Driver page" (/driver):\n- Corners: 17px, was 8px\n\n(For Claude, how the tuning page showed it; put the values where…:\nCorners: .card { border-radius: 17px })'});
    await _show(t, _timeline(s));
    expect(find.textContaining('Corners: 17px, was 8px'), findsOneWidget);
    expect(find.textContaining('border-radius'), findsNothing);
  });

  testWidgets('a build shows the card in its log, where it was offered', (t) async {
    final s = _Store();
    s.tasks['t1'] = {'id': 't1', 'project': 'driver-web', 'prompt': 'Let me tune it', 'status': 'done', 'created_at': '2026-12-25T10:00:00Z', 'worktree': '/w'};
    s.tunings['aaaa1111'] = _tuning(chat: null, task: 't1');
    final log = [
      {'kind': 'text', 'at': '2026-12-25T10:00:01Z', 'data': {'text': 'Looking'}},
      {'kind': 'tuning', 'at': '2026-12-25T10:00:02Z', 'data': _tuning(chat: null, task: 't1')},
      {'kind': 'result', 'at': '2026-12-25T10:00:03Z', 'data': {'ok': true, 'text': 'Ready'}},
    ];
    final merged = withTunings(withoutRepeat(log), s.tuningsFor(taskId: 't1'));
    expect(merged.map((e) => e['kind']), ['text', 'tuning', 'result']);
    expect(s.tuningsFor(chatId: 'c1'), isEmpty);
  });

  testWidgets('a web app that is still starting: says so, and closing stops asking', (t) async {
    final s = _chat(_tuning())..stillStarting = true;
    await _show(t, _timeline(s));
    await t.tap(find.text('Tune it'));
    await _settle(t);
    expect(find.textContaining('npm run dev'), findsOneWidget);
    await t.tap(find.byTooltip('Close'));
    await _settle(t);
    expect(find.byType(WebPage), findsNothing);
    await t.pump(const Duration(seconds: 2));   // the next ask ends it: no timer is left, which would fail the test
  });

  testWidgets("it can't open: says why, and Try again opens it", (t) async {
    final s = _chat(_tuning())..fails = Exception('the web app didn\'t start (exit 1)');
    await _show(t, _timeline(s));
    await t.tap(find.text('Tune it'));
    await _settle(t);
    expect(find.text("the web app didn't start (exit 1)"), findsOneWidget);
    s.fails = null;
    await t.tap(find.text('Try again'));
    await _settle(t);
    expect(find.byKey(const ValueKey('web')), findsOneWidget);
    // The Mac went away while it was open.
    _Web.last.nav.error(const WebResourceError(errorCode: -2, description: 'net::ERR_ADDRESS_UNREACHABLE', isForMainFrame: true));
    await _settle(t);
    expect(find.textContaining('Is your Mac on and connected?'), findsOneWidget);
    // An image that didn't load isn't an error of the page.
    await t.tap(find.text('Try again'));
    await _settle(t);
    _Web.last.nav.error(const WebResourceError(errorCode: -2, description: 'net::ERR_FAILED', isForMainFrame: false));
    await _settle(t);
    expect(find.byKey(const ValueKey('web')), findsOneWidget);
  });

  testWidgets('Preview opens inside DevOS: back goes back in the page first, its questions work, no channel for it', (t) async {
    final s = _Store();
    await _show(t, PreviewScreen(store: s));
    expect(find.text('In browser'), findsOneWidget);
    expect(find.textContaining('Calls its backend'), findsNothing, reason: 'its running backend works here too');
    await t.tap(find.text('Open'));
    await _settle(t);
    final web = _Web.last;
    expect(web.loaded, hasLength(1));
    expect(web.channels, isEmpty, reason: 'a previewed app must not be able to talk to DevOS');
    web.history = 1;
    await t.binding.handlePopRoute();
    await _settle(t);
    expect(web.history, 0);
    expect(find.byType(WebPage), findsOneWidget);
    final asked = web.confirm!(const JavaScriptConfirmDialogRequest(message: 'Delete the trip?', url: 'x'));
    await _settle(t);
    await t.tap(find.text('OK'));
    await _settle(t);
    expect(await asked, isTrue);
    expect(await web.nav.link(const NavigationRequest(url: 'intent://x', isMainFrame: true)), NavigationDecision.prevent);
    // DevOS restarted on the Mac: the page says it isn't logged in, and a new link logs it in.
    web.title = 'DevOS: not logged in';
    web.nav.finished('http://mac:8791/');
    await _settle(t);
    expect(web.loaded, hasLength(2));
    web.nav.finished('http://mac:8791/');   // and not again and again
    await _settle(t);
    expect(web.loaded, hasLength(2));
    await t.binding.handlePopRoute();
    await _settle(t);
    expect(find.byType(WebPage), findsNothing);
  });

  testWidgets('a wide window can show it as wide as a phone', (t) async {
    await _show(t, PreviewScreen(store: _Store()), width: 1300, scale: 1);
    await t.tap(find.text('Open'));
    await _settle(t);
    expect(t.getSize(find.byKey(const ValueKey('web'))).width, 1300);
    await t.tap(find.byTooltip('As wide as a phone'));
    await _settle(t);
    expect(t.getSize(find.byKey(const ValueKey('web'))).width, 390);
  });

  test('your words, without the part for Claude', () {
    expect(yourWords('Do it\n\n(What the developer discussed: a b)'), 'Do it');
    expect(yourWords('Do it'), 'Do it');
  });
}
