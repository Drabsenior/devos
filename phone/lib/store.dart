// App state, rebuilt from the companion's events. Liveness comes from heartbeats, and the app reconnects by
// itself (on resume and when heartbeats stop), catching up from the last event id it saw (ADR 0010, spike 08).
import 'dart:async';
import 'dart:convert';
import 'dart:ffi' show Abi;
import 'dart:io';
import 'dart:math';
import 'dart:ui' show AppExitType;

import 'package:flutter/foundation.dart' show kReleaseMode;
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'clock.dart';
import 'app_update.dart';
import 'diff_comments.dart';
import 'kept.dart';
import 'files.dart';
import 'talking.dart';
import 'offline_stt.dart';
import 'sounds.dart';

class Pairing {
  Pairing(this.host, this.port, this.token);
  final String host;
  final int port;
  final String token;

  String get base => 'http://$host:$port';
  String toLink() => 'devos://pair?host=$host&port=$port&token=$token';

  /// The same companion, reached from the Mac it runs on. The link's address is the companion's own Tailscale machine
  /// (ADR 0014), which this Mac can only reach while its Tailscale app is connected (2026-12-29: the desktop app stayed empty).
  Pairing get onThisMac => Pairing('127.0.0.1', port, token);

  /// Parses `devos://pair?host=100.x.y.z&port=8790&token=...`, as printed by the companion.
  static Pairing? parse(String text) {
    final u = Uri.tryParse(text.trim());
    if (u == null || u.scheme != 'devos' || u.host != 'pair') return null;
    final host = u.queryParameters['host'];
    final port = int.tryParse(u.queryParameters['port'] ?? '');
    final token = u.queryParameters['token'];
    if (host == null || host.isEmpty || port == null || token == null || token.length < 16) return null;
    return Pairing(host, port, token);
  }
}

typedef Json = Map<String, dynamic>;

/// The desktop app on the Mac itself (same code as the phone): no push, no Run on phone, the companion on 127.0.0.1.
bool onMac = Platform.isMacOS;   // a test (they run on a Mac) turns it off to see the phone's pages
/// This device, and what it sends to, in words: the Mac app isn't "your phone" (2026-12-29).
String get thisDevice => onMac ? 'this Mac' : 'your phone';
String get theOther => onMac ? "DevOS's companion" : 'your Mac';
String get theOtherUp => onMac ? "DevOS's companion" : 'Your Mac';

/// Where a task started from the phone runs: true, Claude Code in the project's own folder as at the Mac; false, a build in its own copy.
/// One choice for New task, the + box and a memo's Start; it lasts until the app closes.
bool lastInFolder = true;

class Store extends ChangeNotifier with WidgetsBindingObserver {
  static const _staleAfter = Duration(seconds: 12); // heartbeats come every 5 s
  static const prefill = String.fromEnvironment('DEVOS_PAIR'); // dev shortcut: flutter run --dart-define=DEVOS_PAIR=...

  bool loaded = false;
  Pairing? pairing;
  final Map<String, Json> tasks = {};
  /// Line comments on builds' diffs, waiting to be sent (diff_comments.dart).
  final diffComments = DiffComments();
  final Map<String, Json> approvals = {};
  /// What Claude asked you for while it works (needs.ts): open ones, and ones answered in the last day.
  final Map<String, Json> needs = {};
  /// What Claude made ready for you to tune (tune.ts): a page of a web app and its controls, by id.
  final Map<String, Json> tunings = {};
  final Map<String, List<Json>> log = {};
  List<String> projects = [];
  /// Projects with the one-line descriptions the router uses (ADR 0012 decision 4).
  List<Json> projectDetails = [];
  /// Ideas by id (milestone 6): every project's ideas, with urgency, status and reminders.
  final Map<String, Json> ideas = {};
  /// Reminders: kept like notes on the Mac, shown only on their own page (never among the notes).
  final Map<String, Json> reminders = {};
  void _putIdea(Json i) {
    final mine = i['kind'] == 'reminder', id = i['id'] as String;
    (mine ? reminders : ideas)[id] = i;
    (mine ? ideas : reminders).remove(id);
  }
  int get remindersDue => reminders.values.where((i) => i['due'] == true).length;
  /// The thought inbox (milestone 3): what you jotted, and where the router suggests it goes.
  final Map<String, Json> inbox = {};
  /// Claude plan usage and what DevOS spent (milestone 4).
  Json? usage;
  Json? autorun;   // automatic runs: settings, the list, and whether one may start now
  List<Json>? promptProjects;   // Claude Code prompts on the Mac, one row per project folder
  List<Json> recentPrompts = const [];   // the latest ones across every project, newest first
  List<Json>? recentSessions;            // your Claude Code sessions on the Mac, open or not, newest first
  List<Json> liveSessions = const [];    // Claude Code sessions running on the Mac now (terminal or editor)
  List<Json> threads = const [];         // every piece of work from your Claude Code sessions: open, later, done lately
  Json? brief;                           // this morning's brief: its chat and today's picks (null before it's written)
  Json? daySummary;                      // today's end-of-day summary: its chat, the counts and the unfinished threads (null until 9 pm)
  Json? threadsReading;                  // how many sessions the Mac has read for threads
  Json? waits;                           // finished work that needs a step from you: builds to keep, DevOS's apps to install (waiting.dart)
  Json? due;                             // due and overdue across threads, notes and CRM activities (items, counts)
  Json? checks;                          // what DevOS found out itself: closed as done, your steps, waiting for review (checked.dart)
  Timer? _dueTimer;
  List<Json> planMerges = const [];      // notes DevOS thinks are one plan, waiting for you to merge them or keep them apart
  bool plansScanning = false;
  final Map<String, Json> chats = {};              // quick chats with Claude, by id
  final Map<String, List<Json>> chatMessages = {}; // their messages, oldest first (loaded when a chat is opened)
  int lastId = 0;
  final _seenIds = <int>{};   // ids applied lately (a LinkedHashSet: oldest first)

  /// The Mac's power, keep-awake, away mode and network (from `mac` events).
  Json? mac;

  /// This phone's push token (Firebase), sent to the Mac on every connect.
  String? _pushToken;

  void setPushToken(String token) {
    _pushToken = token;
    _sendPushToken();
  }

  Future<void> _sendPushToken() async {
    final t = _pushToken;
    if (t == null || pairing == null || !live) return;
    try {
      await _post('/api/push-token', {'token': t, 'channels': kSoundChannels});
    } catch (_) {}
  }

  /// DevOS is on your phone's screen, so its alerts weren't missed: a "needs you" one rings twice more otherwise (push.ts).
  Future<void> _sawAlerts() async {
    final state = WidgetsBinding.instance.lifecycleState;
    if (onMac || pairing == null || (state != null && state != AppLifecycleState.resumed)) return;
    try {
      await _post('/api/notices/seen');
    } catch (_) {}   // said again when the connection is back
  }

  /// Tasks flagged as possibly stuck (no activity for minutes while the Mac was awake and online).
  final Map<String, int> stuck = {};

  /// Builds whose turn is over but whose background commands still run (the run stays up for them), by task id.
  final Map<String, List<Json>> background = {};

  /// Stop pressed (2026-12-18: a Stop lost to a dropped connection did nothing, and nothing said so): 'pending' until the
  /// Mac has it (kept on the phone and sent again when the Mac answers), then 'sent' until the build has ended.
  final Map<String, String> stopState = {};
  final Map<String, DateTime> _stopSentAt = {};
  /// A Stop the Mac took but that hasn't ended the build after 20 s.
  bool stopSlow(String taskId) => stopState[taskId] == 'sent' && DateTime.now().difference(_stopSentAt[taskId] ?? DateTime.now()) > const Duration(seconds: 20);

  /// Which Claude builds and chats run on (from /api/claude): the Mac's model and effort unless picked here.
  Json? claude;

  /// False until the first sync with the Mac after the app opened: screens show "Syncing" instead of empty lists.
  bool synced = false;

  WebSocketChannel? _ch;
  StreamSubscription<dynamic>? _sub;
  bool _open = false;
  bool _connecting = false;   // a handshake in flight: not cancelled by the next retry (a slow Tailscale wake-up needs it)
  int _failures = 0;          // failed tries in a row: the retry waits 1, 2, 4, 8, then 15 s
  String _shownStatus = '';
  DateTime _lastNotify = DateTime(2000);
  DateTime? _lastMsg, _lastTry, lostSince;
  Timer? _timer;

  // ---- Notifications (the bell, asked 2026-12-16): everything the Mac notified, newest first. The newest one also pops
  // up at the top while the app is open. "Seen" is kept on this phone. ----
  List<Json> notices = [];
  int seenNotice = 0;
  int get unseenNotices => notices.where((n) => (n['id'] as int) > seenNotice).length;
  /// The notification to pop up now (set when one arrives live, not from a reconnect's replay).
  final popup = ValueNotifier<Json?>(null);
  /// The open pages that show a task ([ShowsTask] in notices.dart): its id while the page is on top, null under another.
  final taskPages = <String? Function()>[];
  final taskPagesChanged = ValueNotifier<int>(0);
  bool isOnScreen(Object? taskId) => taskId != null && taskPages.any((page) => page() == taskId);
  bool _replaying = true;

  Future<void> refreshNotices() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/notices?limit=100'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    notices = List<Json>.from((jsonDecode(r.body) as Json)['notices'] as List);
    notifyListeners();
  }

  /// Swiped away: gone here at once, then on the Mac.
  Future<void> removeNotice(int id) async {
    notices = notices.where((n) => n['id'] != id).toList();
    notifyListeners();
    await _post('/api/notices/$id/remove');
  }

  Future<void> clearNotices() async {
    notices = [];
    notifyListeners();
    await _post('/api/notices/clear');
  }

  Future<void> markNoticesSeen() async {
    if (notices.isEmpty) return;
    seenNotice = notices.map((n) => n['id'] as int).reduce(max);
    notifyListeners();
    (await SharedPreferences.getInstance()).setInt('seen_notice', seenNotice);
  }

  Future<void> load() async {
    final prefs = await SharedPreferences.getInstance();
    pairing = Pairing.parse(prefs.getString('pairing') ?? '');
    // On the Mac the companion is right here: pair with the address this build was made for, no pasting.
    if (pairing == null && onMac) {
      final p = Pairing.parse(prefill);
      if (p != null) {
        pairing = p;
        prefs.setString('pairing', p.toLink());
      }
    }
    if (onMac) pairing = pairing?.onThisMac;   // what is saved stays the link as given
    seenNotice = prefs.getInt('seen_notice') ?? 0;
    managerProject = prefs.getString('manager_project');
    try {   // before any box is shown: what was left in it, and what the Mac doesn't have yet
      keeper = Keeper(await home());
    } catch (_) {}   // the boxes then say so, and keep their words
    checkSpeech().catchError((_) {});
    for (final id in prefs.getStringList('pending_stops') ?? const <String>[]) {
      stopState[id] = 'pending';
    }
    _loadBatchDrafts(prefs);
    diffComments.load(prefs);
    keeper.sweepFiles([for (final k in prefs.getKeys()) '${prefs.get(k)}'].join('\n'));   // other boxes keep their words there
    loaded = true;
    notifyListeners();
    if (pairing != null) _start();
  }

  Future<void> pair(Pairing p) async {
    (await SharedPreferences.getInstance()).setString('pairing', p.toLink());
    pairing = onMac ? p.onThisMac : p;
    _reset();
    _start();
  }

  Future<void> unpair() async {
    (await SharedPreferences.getInstance()).remove('pairing');
    pairing = null;
    _reset();
    notifyListeners();
  }

  void _reset() {
    _sub?.cancel();
    _ch?.sink.close();
    _ch = null;
    _open = false;
    _connecting = false;
    synced = false;
    tasks.clear();
    background.clear();
    stopState.clear();
    approvals.clear();
    log.clear();
    stuck.clear();
    inbox.clear();
    usage = null;
    waits = null;
    batch = null;
    batchEarlier = const [];
    managers.clear();
    _managerRead.clear();
    mac = null;
    lastId = 0;
    _seenIds.clear();
    lostSince = null;
    refused = false;
  }

  void _start() {
    WidgetsBinding.instance.removeObserver(this);
    WidgetsBinding.instance.addObserver(this);
    _timer ??= Timer.periodic(const Duration(seconds: 1), (_) => _tick());
    _connect();
  }

  Duration get _age => _lastMsg == null ? const Duration(days: 1) : DateTime.now().difference(_lastMsg!);
  bool get live => _open && _age < _staleAfter;

  /// The desktop app: nothing to show, because the companion on this Mac hasn't answered since the app opened.
  bool get unreached => onMac && !live && !synced && lostSince != null;
  /// The desktop app: the companion answers, but doesn't take this app's token.
  bool refused = false;

  /// Why a connection failed: a WebSocket doesn't say that the token was refused, a plain request does.
  Future<void> _checkRefused() async {
    final p = pairing;
    if (p == null) return;
    try {
      final r = await http.get(Uri.parse('${p.base}/api/status'), headers: _headers).timeout(const Duration(seconds: 5));
      if (pairing != p || refused == (r.statusCode == 403)) return;
      refused = r.statusCode == 403;
    } catch (_) {
      if (pairing != p || !refused) return;
      refused = false;   // not running at all
    }
    notifyListeners();
  }

  /// What the status chip says. Never a stale "live" (spike 08).
  String get status {
    if (live) return 'live';
    if (lostSince != null) {
      final t = lostSince!.toLocal();
      return 'Mac not responding since ${clock(t)}';
    }
    return 'connecting';
  }

  void _connect() {
    final p = pairing;
    if (p == null) return;
    _lastTry = DateTime.now();
    _sub?.cancel();
    _ch?.sink.close();
    _replaying = true;   // what arrives before "caught_up" happened while away: listed, not popped up
    _connecting = true;
    // A phone with nothing yet (just opened) asks for no replay and loads the current state instead: replaying the
    // stored history drew every old state in turn (2026-12-18: the dashboard flashed through days-old numbers on opening).
    final since = lastId == 0 ? -1 : lastId;
    final ch = WebSocketChannel.connect(Uri.parse('ws://${p.host}:${p.port}/ws?t=${p.token}&since=$since'));
    _ch = ch;
    void lost([Object? _]) {
      if (_ch != ch) return;
      if (_connecting) _failures++;
      _connecting = false;
      _open = false;
      lostSince ??= _lastMsg ?? DateTime.now();
      notifyListeners();
      if (unreached) _checkRefused();
    }

    ch.ready.then((_) {
      if (_ch != ch) return;
      _connecting = false;
      _failures = 0;
      _open = true;
      _lastMsg = DateTime.now();
      lostSince = null;
      refused = false;
      notifyListeners();
      refreshProjects();
      _sendPushToken();
      sendKept();
      _sendPendingStops();
    }, onError: lost);
    _sub = ch.stream.listen(_onMessage, onDone: lost, onError: lost);
  }

  /// Try to reach the Mac again now (the status dialog's "Try again").
  /// Try to reach the Mac now; true once it answers (up to 10 s).
  Future<bool> reconnect() async {
    _failures = 0;
    _connect();
    final until = DateTime.now().add(const Duration(seconds: 10));
    while (!live && DateTime.now().isBefore(until)) {
      await Future.delayed(const Duration(milliseconds: 250));
    }
    return live;
  }

  void _tick() {
    keeper.settle();
    if (pairing == null) return;
    final stale = !_open || _age > _staleAfter;
    if (stale && _open) lostSince ??= _lastMsg;
    final sinceTry = DateTime.now().difference(_lastTry ?? DateTime(2000));
    if (stale) {
      // A handshake in flight gets 10 s before it counts as failed; after a failure the next try waits 1, 2, 4, 8, then
      // 15 s (it used to retry every 5 s, cancelling a slow handshake that was about to succeed).
      if (_connecting && sinceTry > const Duration(seconds: 10)) {
        _connecting = false;
        _failures++;
        if (onMac) lostSince ??= DateTime.now();   // no answer at all is a failure too: the desktop app says so
      }
      final wait = Duration(seconds: [1, 2, 4, 8, 15][min(_failures, 4)]);
      if (!_connecting && sinceTry > wait) _connect();
    }
    if (keeper.items.isNotEmpty && live && DateTime.now().difference(_keptTried) > const Duration(seconds: 30)) sendKept();
    if (live && stopState.containsValue('pending')) _sendPendingStops();
    // Redraw when the status chip would change, and every 10 s for "x min ago" texts; never mid-replay (old states).
    if (_replaying && _open) return;
    final st = status;
    if (st != _shownStatus || DateTime.now().difference(_lastNotify) > const Duration(seconds: 10)) {
      _shownStatus = st;
      notifyListeners();
    }
  }

  @override
  void notifyListeners() {
    _lastNotify = DateTime.now();
    super.notifyListeners();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) keeper.settle(now: true);   // the phone may close the app from here on
    if (state == AppLifecycleState.resumed && (!_open || _age > const Duration(seconds: 6))) {
      _failures = 0;   // back in the app: try now, not after the backoff
      _connect();
    }
    if (state == AppLifecycleState.resumed) _sawAlerts();
    // Which Claude Code sessions are open is only sent when it changes: a change while the app slept may be missed.
    if (state == AppLifecycleState.resumed && _open && pairing != null) {
      refreshLive().catchError((_) {});
      refreshSessions().catchError((_) {});
      refreshTasks().catchError((_) {});
    }
  }

  void _onMessage(dynamic raw) {
    _lastMsg = DateTime.now();
    final m = jsonDecode(raw as String) as Json;
    if (m['type'] == 'event') _apply(m['event'] as Json);
    if (m['type'] == 'hb') {   // only the status chip can change
      if (status != _shownStatus && !_replaying) {
        _shownStatus = status;
        notifyListeners();
      }
      return;
    }
    // The replay of missed events is done: now ask for the current state, so an old replayed event (a note deleted
    // since, say) can't bring anything back.
    if (m['type'] == 'caught_up') {
      _replaying = false;
      final last = (m['last_event_id'] as num?)?.toInt() ?? 0;
      if (last > lastId) lastId = last;   // after a cold start (no replay): later reconnects replay only what's missed
      _sendPendingStops();
      _sawAlerts();
      _hydrate();
      notifyListeners();
      return;
    }
    // While a reconnect's replay arrives, the screen keeps what it showed and is redrawn once at "caught_up": drawing each
    // replayed event showed old states in turn.
    if (!_replaying) notifyListeners();
  }

  /// The current state of everything, after connecting (a cold start gets no replay; a reconnect's replay may be stale).
  Future<void> _hydrate() async {
    await Future.wait([
      refreshNotices(), refreshUsage(), _surely(refreshIdeas), _surely(refreshInbox), refreshAutorun(), refreshPrompts(), refreshChats(),
      refreshThreads(), refreshPlans(), refreshDue(), refreshChecks(), refreshLive(), refreshSessions(), refreshTasks(), refreshActivities(), refreshMac(), refreshClaude(), refreshFlutterProjects(), refreshBatch(),
      _reportBuild().then((_) => refreshWaits()),
    ].map((f) => f.catchError((_) {})));
    synced = true;
    unawaited(_tellWhereSometimes().catchError((_) {}));
    _managerRead.clear();
    recordsChanged++;
    notifyListeners();
  }

  /// Your notes: a try that fails is made again after 3, 10 and 30 s, not left at an old or empty list until the next
  /// reconnect (2026-12-30).
  Future<void> _surely(Future<void> Function() refresh, [int tries = 0]) async {
    final ch = _ch;
    try {
      await refresh();
    } catch (_) {
      if (tries == 3) return;
      Timer(Duration(seconds: const [3, 10, 30][tries]), () {
        if (_ch == ch && live) _surely(refresh, tries + 1);   // reconnected meanwhile: that asked for everything again
      });
    }
  }

  Future<void> refreshMac() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/status'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception(r.statusCode == 403 ? _unpaired : 'HTTP ${r.statusCode}');
    mac = jsonDecode(r.body) as Json;
    _followTailnet(mac!);
  }

  Future<void> refreshClaude() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/claude'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    claude = jsonDecode(r.body) as Json;
    notifyListeners();
  }

  /// Pick the model and effort for builds (kind 'agent', '' = the same as the Mac) or Ask chats ('chat', '' = the same
  /// as builds).
  Future<void> setClaude({required String model, required String effort, String kind = 'agent'}) async {
    claude = await _post('/api/claude', {'model': model, 'effort': effort, 'kind': kind});
    notifyListeners();
  }

  /// Pick the model and effort for one chat or build only (`scope`: claude.ts); both '' goes back to the default.
  Future<void> pickClaude(String scope, {required String model, required String effort}) async {
    claude = await _post('/api/claude', {'scope': scope, 'model': model, 'effort': effort});
    notifyListeners();
  }

  /// Stop a build: kept on the phone until the Mac has it, so a dropped connection doesn't lose it.
  Future<void> stop(String taskId) async {
    stopState[taskId] = 'pending';
    await _savePendingStops();
    notifyListeners();
    await _sendStop(taskId);
  }

  /// How a chat reply's Stop is kept beside the builds' (a task's id has no slash): the same button, the same wait for
  /// the Mac if the connection is down.
  static String replyKey(String chatId, String messageId) => '$chatId/$messageId';

  Future<void> _sendStop(String id) async {
    try {
      final slash = id.indexOf('/');
      final j = slash < 0
          ? await _post('/api/tasks/$id/stop')
          : await _post('/api/chats/${id.substring(0, slash)}/stop', {'message_id': id.substring(slash + 1)});
      if (j['message'] != null) _applyChat(j);   // the stopped reply, without waiting for the event
      if (j['state'] == 'stopping') {
        if (stopState[id] != 'sent') _stopSentAt[id] = DateTime.now();
        stopState[id] = 'sent';
      } else {
        stopState.remove(id);   // it had already ended
      }
      await _savePendingStops();
    } catch (_) {
      // Unreachable: stays pending, sent again when the Mac answers. Any other refusal ends here.
      if (live) stopState.remove(id);
    }
    notifyListeners();
  }

  bool _sendingStops = false;
  Future<void> _sendPendingStops() async {
    if (_sendingStops || pairing == null) return;
    _sendingStops = true;
    try {
      for (final id in stopState.entries.where((e) => e.value == 'pending').map((e) => e.key).toList()) {
        await _sendStop(id);
      }
    } finally {
      _sendingStops = false;
    }
  }

  Future<void> _savePendingStops() async =>
      (await SharedPreferences.getInstance()).setStringList('pending_stops', stopState.entries.where((e) => e.value == 'pending').map((e) => e.key).toList());

  void _ended(String taskId) {
    if (stopState.remove(taskId) == 'pending') _savePendingStops();
    _stopSentAt.remove(taskId);
    background.remove(taskId);
  }

  void _apply(Json e) {
    if (e['kind'] == 'chat_delta') {   // a reply being written: not stored on the Mac, so no id
      final d = e['data'] as Json;
      final m = chatMessages[d['chat_id']]?.where((x) => x['id'] == d['id']).firstOrNull;
      if (m != null && m['status'] == 'writing') {
        m['text'] = d['text'];
        m['doing'] = d['doing'];   // "Reading src/fees.js" while it looks in the code
        if (d['engine'] != null) m['engine'] = d['engine'];   // the model writing it, on the chat's button
      }
      return;
    }
    final id = e['id'] as int;
    // Stored events have an id: skip ones already seen (a replay overlaps live events). Passing ones (id 0: which Claude
    // Code sessions are open, and what they're doing) aren't stored or replayed: always apply them. (2026-12-16: they
    // were all dropped here, so a session's spinner only changed when the phone reconnected.)
    // Skip only events already applied: they can arrive out of order (2026-12-17: a notification raised while sending a
    // permission request went out first, and the request, numbered lower, was dropped as "already seen").
    if (id != 0) {
      if (!_seenIds.add(id)) return;
      if (_seenIds.length > 5000) _seenIds.remove(_seenIds.first);
      if (id > lastId) lastId = id;
    }
    final data = e['data'];
    final taskId = e['task_id'] as String?;
    if (const {'task', 'idea', 'idea_removed', 'threads', 'activity', 'batch'}.contains(e['kind'])) recordsChanged++;
    switch (e['kind']) {
      case 'usage':
        usage = data as Json;
      case 'autorun':
        autorun = data as Json;
      case 'prompts':
        promptProjects = List<Json>.from((data as Json)['projects'] as List);
        if (data['recent'] is List) recentPrompts = List<Json>.from(data['recent'] as List);
      case 'chat':
        _applyChat(data as Json);
      case 'chat_deleted':
        chats.remove((data as Json)['id']);
        chatMessages.remove(data['id']);
      case 'mac':
        mac = data as Json;
        _followTailnet(mac!);
      case 'away' || 'mac_slept':
        break;
      case 'stuck':
        stuck[taskId!] = ((data as Json)['idle_s'] as num).toInt();
        log.putIfAbsent(taskId, () => []).add(e);
      case 'stuck_cleared':
        stuck.remove(taskId);
      case 'task':
        tasks[(data as Json)['id'] as String] = data;
        if (data['status'] != 'running' && data['status'] != 'waiting_approval') {
          stuck.remove(data['id']);
          _ended(data['id'] as String);
        }
      case 'task_updated':   // marked done, or put back: not a run that ended
        tasks[(data as Json)['id'] as String] = data;
      case 'stopping':
        if (stopState[taskId!] != 'sent') _stopSentAt[taskId] = DateTime.now();
        stopState[taskId] = 'sent';
        log.putIfAbsent(taskId, () => []).add(e);
      case 'background':
        final b = List<Json>.from(((data as Json)['tasks'] ?? const []) as List);
        if (b.isEmpty) {
          background.remove(taskId);
        } else {
          background[taskId!] = b;
        }
      case 'idea':
        _putIdea(data as Json);
        _dueSoon();
      case 'idea_removed':
        ideas.remove((data as Json)['id']);
        reminders.remove(data['id']);
        _dueSoon();
      case 'due':
        _dueSoon();
      case 'checks':
        _checksSoon();
      case 'projects':
        refreshProjects();
      case 'claude':   // a model or effort picked, here or in the other app
        claude = data as Json;
      case 'threads':
        refreshThreads().catchError((_) {});
        _dueSoon();
      case 'batch':
        refreshBatch().catchError((_) {});
      case 'waiting':
        refreshWaits().catchError((_) {});
      case 'plans':
        refreshPlans().catchError((_) {});
      case 'notice':
        final n = data as Json;
        if (!notices.any((x) => x['id'] == n['id'])) notices = [n, ...notices].take(100).toList();
        if (!_replaying) popup.value = n;
        if (!_replaying) _sawAlerts();
      case 'activity':
        if (data is Json && data['id'] is String) activities[data['id'] as String] = data;
        _dueSoon();
      case 'sources':
        sources = List<Json>.from(((data as Json)['sources'] ?? const []) as List);
      case 'notice_removed':
        notices = notices.where((n) => n['id'] != (data as Json)['id']).toList();
      case 'notices_cleared':
        notices = [];
      case 'live':
        _setLive(List<Json>.from(((data as Json)['sessions'] ?? const []) as List));
      case 'inbox':
        final item = data as Json;
        if (item['status'] == 'dismissed') {
          inbox.remove(item['id']);
        } else {
          inbox[item['id'] as String] = item;
        }
      case 'approval':
        approvals[(data as Json)['id'] as String] = data;
        if (taskId != null) log.putIfAbsent(taskId, () => []).add(e);
      case 'need':
        needs[(data as Json)['id'] as String] = data;
      case 'tuning':
        tunings[(data as Json)['id'] as String] = data;
      default:
        if (taskId != null) log.putIfAbsent(taskId, () => []).add(e);
    }
  }

  List<Json> get sortedTasks => tasks.values.toList()..sort((a, b) => (b['created_at'] as String).compareTo(a['created_at'] as String));
  /// What a batch asks before it starts is answered on its own page, not one by one among the rest.
  List<Json> pending([String? taskId]) =>
      approvals.values.where((a) => a['status'] == 'pending' && a['note_id'] == null && (taskId == null || a['task_id'] == taskId)).toList();

  /// What a chat waits on: a push or deploy to tap, or a command Claude Code would stop to ask about.
  List<Json> pendingChat(String? chatId) =>
      chatId == null ? const [] : approvals.values.where((a) => a['status'] == 'pending' && a['chat_id'] == chatId).toList();

  Map<String, String> get _headers => {'authorization': 'Bearer ${pairing!.token}', 'content-type': 'application/json'};

  /// Git repositories on the Mac a project can be linked to, so Claude works there.
  Future<List<Json>> macFolders() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/folders'), headers: _headers).timeout(const Duration(seconds: 20));
    if (r.statusCode != 200) throw Exception('HTTP ${r.statusCode}');
    return List<Json>.from((jsonDecode(r.body) as Json)['folders'] as List);
  }

  /// Link a project to a folder on the Mac (null unlinks). With [work], tasks may also work there (each on its own
  /// branch); chats with full access work in it either way.
  Future<void> linkFolder(String project, String? path, {bool work = false}) async {
    final j = await _post('/api/projects/${Uri.encodeComponent(project)}/folder', {'path': path, 'work': work});
    projectDetails = List<Json>.from((j['details'] ?? []) as List);
    projects = List<String>.from((j['projects'] ?? projects) as List);
    await refreshIdeas();   // which notes can look in the code changed
    notifyListeners();
  }

  /// "Don't ask" for a project's tasks (like Claude Code's bypass permissions, inside DevOS's safety lines).
  Future<void> setBypass(String project, bool on) async {
    final j = await _post('/api/projects/${Uri.encodeComponent(project)}/bypass', {'on': on});
    projectDetails = List<Json>.from((j['details'] ?? []) as List);
    notifyListeners();
  }

  /// "Builds get your .env": a copy of the project's .env goes into each build, so it connects like your own runs.
  Future<void> setEnvFiles(String project, bool on) async {
    final j = await _post('/api/projects/${Uri.encodeComponent(project)}/env', {'on': on});
    projectDetails = List<Json>.from((j['details'] ?? []) as List);
    notifyListeners();
  }

  /// Where a project's code is on the Mac and what git says there (uncommitted, not pushed), or what's in the way.
  Future<Json> projectGit(String project) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/projects/${Uri.encodeComponent(project)}/git'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception('HTTP ${r.statusCode}');
    return jsonDecode(r.body) as Json;
  }

  Future<void> refreshProjects() async {
    try {
      final r = await http.get(Uri.parse('${pairing!.base}/api/projects'), headers: _headers).timeout(const Duration(seconds: 10));
      if (r.statusCode == 200) {
        final j = jsonDecode(r.body) as Json;
        projects = List<String>.from(j['projects'] as List);
        projectDetails = List<Json>.from((j['details'] ?? []) as List);
        notifyListeners();
      }
    } catch (_) {}
  }

  /// A task the Mac refused because another session works in your folder: the same one, in its own copy.
  Sent startInCopy(Kept k) {
    k
      ..body = ({...k.body}..remove('where'))
      ..refused = false
      ..folderBusy = false
      ..error = null
      ..tries = 0;   // a new request, not a late one
    keeper.save(k);
    return Sent(k, _send(k));
  }

  /// Start a task (the reply has it). `queue`: wait for "before you leave".
  /// `inFolder`: a Claude Code session in your own checkout, as at the Mac; otherwise a build in its own copy.
  /// `pick`: the model and effort for just this one.
  Sent startTask(String project, String prompt, {bool queue = false, bool inFolder = false, Json? pick}) =>
      _keep('new-task', '/api/tasks', {'project': project, 'prompt': prompt, 'queue': queue, if (inFolder && !queue) 'where': 'folder', 'pick': ?pick}, text: prompt, where: 'New task in $project');

  /// `view`: 'comments' for only what changed since your line comments, 'auto' for that when there is something there,
  /// otherwise everything the build changed.
  Future<Json> changes(String taskId, {String view = 'all'}) async {
    final r = await http
        .get(Uri.parse('${pairing!.base}/api/tasks/$taskId/changes${view == 'all' ? '' : '?since=$view'}'), headers: _headers)
        .timeout(const Duration(seconds: 30));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }

  /// `action` is merge, discard or fit (its build settles the conflicts). Returns the updated task.
  Future<void> finish(String taskId, String action) async {
    final r = await http.post(Uri.parse('${pairing!.base}/api/tasks/$taskId/$action'), headers: _headers).timeout(const Duration(seconds: 60));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    final task = j['task'] as Json;
    tasks[task['id'] as String] = task;
    diffComments.clear(taskId);   // merged or thrown away: nothing left to comment on
    notifyListeners();
  }

  /// Mark a note or a build done ([what]: ideas/ or tasks/ and its id). Null once it is; else what to ask first, because
  /// its build has changes that aren't merged (then call it again with [how]: merge, keep or discard).
  Future<Json?> finishWork(String what, {String? how}) async => _applyDone(await _postLong('/api/$what/done', {'how': ?how}, 90));
  /// Undo: back in the lists. What was merged stays merged.
  Future<void> undoWork(String what) async => _applyDone(await _post('/api/$what/done', {'on': false}));

  Json? _applyDone(Json j) {
    if (j['ask'] != null) return j['ask'] as Json;
    final t = j['task'] as Json?;
    if (t != null) tasks[t['id'] as String] = t;
    if (t != null && const ['merged', 'discarded'].contains(t['status'])) diffComments.clear(t['id'] as String);
    for (final i in (j['ideas'] as List).cast<Json>()) {
      _putIdea(i);
    }
    notifyListeners();
    return null;
  }

  /// The copies of builds on the Mac, and what the automatic cleanup did ([now]: clean up first).
  Future<Json> cleanup({bool now = false}) async {
    if (now) return _postLong('/api/cleanup', {}, 180);
    final r = await http.get(Uri.parse('${pairing!.base}/api/cleanup'), headers: _headers).timeout(const Duration(seconds: 60));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }

  /// Every unsent comment of a build, as one follow-up to it, kept like any other until the Mac has it (ADR 0024): they
  /// stop being drafts only once that's saved. Null: there were none.
  Sent? sendComments(String taskId) {
    final sending = inOrder(diffComments.of(taskId));
    if (sending.isEmpty) return null;
    final sent = _keep('task:$taskId', '/api/tasks/$taskId/comments', {'comments': [for (final c in sending) c.toJson()]},
        text: sending.map((c) => '${c.where}: ${c.text}').join('\n\n'));
    diffComments.sent(taskId, sending);
    return sent;
  }

  /// Move a stopped or queued build to the project it belongs to. A stopped one starts again there (`inFolder`: in your
  /// own checkout). Returns the build in the new project, and whether the old copy was kept because it has work in it.
  Future<({String id, bool kept})> moveTask(String taskId, String project, {required bool inFolder}) async {
    final j = await _post('/api/tasks/$taskId/move', {'project': project, 'where': inFolder ? 'folder' : 'copy'});
    final task = j['task'] as Json;
    tasks[task['id'] as String] = task;
    notifyListeners();
    return (id: task['id'] as String, kept: j['kept'] == true);
  }

  DateTime? _moveTried;

  /// Built-in Tailscale (ADR 0014): the Mac says where its own Tailscale machine is. Move there once it answers,
  /// keeping the token, so a phone paired to the old address (the Tailscale app on the Mac) follows by itself.
  Future<void> _followTailnet(Json m) async {
    if (onMac) return;   // the companion is right here (Pairing.onThisMac)
    final t = m['tailnet'] as Json?;
    final p = pairing;
    final host = t?['host'] as String?;
    if (p == null || t == null || t['state'] != 'Running' || host == null || host == p.host) return;
    if (_moveTried != null && DateTime.now().difference(_moveTried!) < const Duration(minutes: 1)) return;
    _moveTried = DateTime.now();
    final next = Pairing(host, p.port, p.token);
    try {
      final r = await http.get(Uri.parse('${next.base}/api/status'), headers: _headers).timeout(const Duration(seconds: 8));
      if (r.statusCode != 200 || pairing?.host != p.host) return;
    } catch (_) {
      return; // not reachable from here yet: stay on the old address and try again later
    }
    await pair(next);
  }

  Future<Json> _post(String path, [Json? body]) async {
    await _filesFirst(body);
    final r = await http
        .post(Uri.parse('${pairing!.base}$path'), headers: _headers, body: jsonEncode(body ?? {}))
        .timeout(const Duration(seconds: 30));
    final j = jsonDecode(r.body) as Json;
    if (j['code'] == 'folder_busy') throw FolderBusy('${j['error']}');
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }

  static Json decode(String s) => jsonDecode(s) as Json;

  // ---- How Claude answers: a style everywhere plus one per project, and Claude or Gemini. ----
  final Map<String, Json> chatPrefs = {};   // by project ('' for none)
  Future<Json> loadChatPrefs(String? project) async {
    final q = project == null ? '' : '?project=${Uri.encodeQueryComponent(project)}';
    final r = await http.get(Uri.parse('${pairing!.base}/api/chat-prefs$q'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception('HTTP ${r.statusCode}');
    final j = jsonDecode(r.body) as Json;
    chatPrefs[project ?? ''] = j;
    notifyListeners();
    return j;
  }

  Future<Json> saveChatPrefs(String? project, Json change) async {
    final j = await _post('/api/chat-prefs', {...change, 'project': ?project});
    chatPrefs[project ?? ''] = j;
    if (change.containsKey('engine')) chatPrefs.updateAll((_, v) => {...v, 'engine': j['engine']});
    notifyListeners();
    return j;
  }

  // Terminal fallback (ADR 0011): shells on the Mac, shown in an in-app web view served by the companion.
  Future<List<Json>> terminals() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/terminals'), headers: _headers).timeout(const Duration(seconds: 10));
    if (r.statusCode != 200) throw Exception('HTTP ${r.statusCode}');
    return List<Json>.from((jsonDecode(r.body) as Json)['terminals'] as List);
  }
  Future<Json> openTerminal({String? project, String? taskId}) async =>
      (await _post('/api/terminals', {'project': ?project, 'task_id': ?taskId}))['terminal'] as Json;
  Future<void> closeTerminal(String id) => _post('/api/terminals/$id/close');
  /// The desktop's terminal panel: the shell kept for each project, picked up again when the panel opens.
  final Map<String, String> projectTerminals = {};
  /// What's uncommitted in a project's own folder (the desktop's Changes panel, for a session in your folder).
  Future<Json> projectChanges(String project) async {
    final r = await http
        .get(Uri.parse('${pairing!.base}/api/projects/${Uri.encodeComponent(project)}/changes'), headers: _headers)
        .timeout(const Duration(seconds: 30));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }
  /// `pb`: the navigation bar's height, which the page keeps its key bar above (Android draws under that bar).
  Uri terminalUrl(String id, {int pb = 0}) => Uri.parse('${pairing!.base}/term?id=$id&t=${pairing!.token}&pb=$pb');

  List<Json> get inboxItems => inbox.values.toList()..sort((a, b) => (b['created_at'] as String).compareTo(a['created_at'] as String));
  int get inboxWaiting => inbox.values.where((i) => i['status'] == 'new' || i['status'] == 'routing').length;

  /// Notes on their way, shown at the top of Notes: being transcribed or sorted, waiting for a tap, or just filed or sent.
  List<Json> get capturing {
    final recent = DateTime.now().subtract(const Duration(minutes: 10));
    return inboxItems
        .where((i) =>
            ['recording', 'transcribing', 'routing', 'new', 'note'].contains(i['status']) ||
            (['filed', 'sent'].contains(i['status']) && (DateTime.tryParse(i['updated_at'] as String? ?? '')?.isAfter(recent) ?? false)))
        .toList();
  }

  void _upsertInbox(Json j) {
    final item = j['item'] as Json?;
    if (item == null) return;
    if (item['status'] == 'dismissed') {
      inbox.remove(item['id']);
    } else {
      inbox[item['id'] as String] = item;
    }
    notifyListeners();
  }

  /// Jot a note (the reply has its inbox item). [hold]: the box it came from asks what it becomes; otherwise the Mac files it.
  Sent addThought(String text, {bool hold = false}) => _keep('notes', '/api/inbox', {'text': text, if (hold) 'hold': true}, text: text);

  /// `choice`: {action: start|queue|follow_up|new_project|note|dismiss, project?, task_id?, queue?, where?: copy}
  /// Throws [FolderBusy] when it would start in your folder and another session works there.
  Future<void> actOnThought(String id, Json choice) async =>
      _upsertInbox(await _post('/api/inbox/$id/act', {...choice, if (choice['action'] == 'start' && choice['where'] == null && lastInFolder) 'where': 'folder'}));
  Future<void> resortThought(String id) => _post('/api/inbox/$id/route');
  Future<void> retranscribe(String id) => _post('/api/inbox/$id/transcribe');
  /// A memo held in the + sheet, closed without a choice: file it like any other.
  Future<void> releaseThought(String id) async => _upsertInbox(await _post('/api/inbox/$id/release'));
  // ---- Run on phone (ADR 0017): the developer's Flutter apps, run from the Mac onto this phone over Tailscale. ----
  static const _runChannel = MethodChannel('devos/run');
  /// Linked projects that are Flutter apps (for the Run on phone button on their tasks).
  Set<String> flutterProjects = {};
  Future<void> refreshFlutterProjects() async {
    final j = await phoneRun(projects: true);
    flutterProjects = {for (final p in (j['projects'] as List? ?? const [])) if ((p as Json)['linked'] == true) p['project'] as String};
  }

  Future<Json> phoneRun({bool projects = false}) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/phone-run${projects ? '?projects=1' : ''}'), headers: _headers).timeout(const Duration(seconds: 20));
    return jsonDecode(r.body) as Json;
  }

  Future<Json> runLog(int since) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/phone-run/log?since=$since'), headers: _headers).timeout(const Duration(seconds: 15));
    return jsonDecode(r.body) as Json;
  }

  /// This phone's address on the tailnet (Tailscale's 100.64.0.0/10), from its VPN interface.
  Future<String?> tailnetIp() async {
    for (final i in await NetworkInterface.list(type: InternetAddressType.IPv4)) {
      for (final a in i.addresses) {
        final b = a.rawAddress;
        if (b[0] == 100 && b[1] >= 64 && b[1] < 128) return a.address;
      }
    }
    return null;
  }

  /// This phone's own wireless-debugging port, or null when it's off (it changes each time it's turned on). Of the
  /// ports advertised (a stale one can linger in Android's mDNS cache), the one this phone listens on.
  Future<int?> adbPort() async {
    final ports = List<int>.from((await _runChannel.invokeMethod('adbPort')) as List? ?? const []);
    for (final p in ports.reversed) {
      try {
        (await Socket.connect('127.0.0.1', p, timeout: const Duration(milliseconds: 800))).destroy();
        return p;
      } catch (_) {}
    }
    return null;
  }
  Future<void> openDeveloperOptions() => _runChannel.invokeMethod('openDevSettings');
  Future<void> runNotification({required bool show, String? title, String? text}) =>
      _runChannel.invokeMethod('notify', {'show': show, 'title': title, 'text': text});

  Future<Json> _postLong(String path, Json body, int seconds) async {
    await _filesFirst(body);
    final r = await http.post(Uri.parse('${pairing!.base}$path'), headers: _headers, body: jsonEncode(body)).timeout(Duration(seconds: seconds));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }

  Future<Json> linkPhone(String host, int port) async => (await _postLong('/api/phone-run/link', {'host': host, 'port': port}, 60))['link'] as Json;
  Future<Json> startRun({String? project, String? taskId, String? folder}) async =>
      (await _postLong('/api/phone-run/start', {'project': ?project, 'task_id': ?taskId, 'folder': ?folder}, 90))['run'] as Json;
  /// Build an app and put it on the phone, over the one that's there. `id`: only try again to put it there.
  Future<Json> installApp({String? project, String? taskId, String? folder, String? id}) async =>
      (await _postLong('/api/phone-run/install', {'project': ?project, 'task_id': ?taskId, 'folder': ?folder, 'id': ?id}, 30))['install'] as Json;
  Future<Json> reloadRun({bool full = false}) async => (await _postLong('/api/phone-run/reload', {'full': full}, 130))['result'] as Json;
  Future<void> stopRun() async => _postLong('/api/phone-run/stop', {}, 30);
  Future<void> runReloadOnSave(bool on) async => _post('/api/phone-run/settings', {'reload_on_save': on});
  Sent askAboutRun(String text) => _keep('run', '/api/phone-run/ask', {'text': text}, text: text.isEmpty ? 'Look at the log' : text);

  // ---- Preview (2026-12-18): web apps running on the Mac, opened inside DevOS (or the browser) as on localhost. ----
  Future<Json> previews({bool projects = false}) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/previews${projects ? '?projects=1' : ''}'), headers: _headers).timeout(const Duration(seconds: 20));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }

  /// Start a project's dev server (or a task's copy of it). The Mac points the frontend's localhost backend addresses
  /// at the preview, using the address this phone reaches it at.
  Future<Json> startPreview({String? project, String? taskId}) async =>
      (await _post('/api/previews/start', {'project': ?project, 'task_id': ?taskId, 'host': pairing!.host}))['server'] as Json;
  Future<void> stopPreview(String id) async => _post('/api/previews/stop', {'id': id});
  Future<List<String>> previewLog(String id) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/previews/$id/log'), headers: _headers).timeout(const Duration(seconds: 15));
    return List<String>.from((jsonDecode(r.body) as Json)['lines'] as List);
  }

  /// The address to open: a preview port on the Mac and a one-time link that logs this view, or the browser, in.
  Future<Uri> previewUrl(int port) async {
    final j = await _post('/api/previews/open', {'port': port});
    return Uri.parse('http://${pairing!.host}:${j['slot']}${j['path']}');
  }

  /// Corrected words. `route` false: you pick what it becomes now, so no new suggestion is needed.
  Sent editThought(String id, String text, {bool route = true}) => _keep('memo:$id', '/api/inbox/$id/edit', {'text': text, 'route': route}, text: text);

  // ---- Everything you send is kept on this phone until the Mac has it (kept.dart, ADR 0024): a note, a message, an
  // answer, a task, a recording. Saved first, before the box is cleared and before any network; then sent, again and again
  // if need be, always with the same id, which the Mac takes once; removed only when the Mac answers that id "received". ----

  /// The app's own folder on this phone (a test gives its own).
  static Future<Directory> Function() home = getApplicationDocumentsDirectory;
  Keeper keeper = Keeper();
  /// The + sheet's voice memo, which goes on while the sheet is closed.
  late final talk = Talking(this);
  /// What the Mac doesn't have yet, oldest first; for one place only, with [to].
  List<Kept> waiting([String? to]) => to == null ? keeper.items : keeper.items.where((k) => k.to == to).toList();
  DateTime _keptTried = DateTime(2000), _refusedTried = DateTime(2000);
  final _due = <String>{};      // to try now, by id
  final _sendingTo = <String>{};   // places being sent to: one thing at a time each, so messages stay in order
  final _told = <String, Completer<Went>>{};
  static const _unpaired = "This phone isn't paired with your Mac any more. Pair it again and this goes by itself.";

  /// A box whose words are kept as you type (kept.dart). [key]: which box; the place it sends to, when it has one.
  DraftText draftText(String key, {String original = ''}) => DraftText(keeper, key, whereOf(key), original: original);

  /// A place things are sent to, or a box, in words.
  String whereOf(String to) {
    final i = to.indexOf(':'), kind = i < 0 ? to : to.substring(0, i), id = i < 0 ? '' : to.substring(i + 1).split('/').first;
    String named(String what, Object? name, String other) {
      final t = '${name ?? ''}'.trim().split('\n').first;
      return '$what ${t.isEmpty ? other : '"${t.length > 60 ? '${t.substring(0, 60)}…' : t}"'}';
    }
    return switch (kind) {
      'notes' => 'Note',
      'note' => named('Message about', ideas[id]?['title'], 'a note'),
      'activity' => named('Message about', activities[id]?['title'], 'an activity'),
      'chat' => named('Message in', chats[id]?['title'], 'a chat'),
      'manager' => id == 'general' ? 'To the manager' : 'To the manager of $id',
      'new-chat' => id.isEmpty ? 'New chat' : 'New chat in $id',
      'task' => named('Message to', tasks[id]?['prompt'], 'a task'),
      'new-task' => id.isEmpty ? 'New task' : 'New task in $id',
      'session' => 'To a Claude Code session',
      'run' => 'About the app running on this phone',
      'ask' => named('Answer to', to.contains('/') ? to.substring(to.indexOf('/') + 1) : null, 'Claude'),
      'need' => named('Answer to', needs[id]?['title'], 'Claude'),
      'thread' => named('About', threads.where((t) => t['id'] == id).firstOrNull?['title'], 'a thread'),
      'memo' => 'Corrected words of a voice note',
      'edit' => named('Edit of', (ideas[id] ?? reminders[id])?['title'], 'a note'),
      'say' => named('Answer to', to.substring(i + 1), 'Claude'),
      'reminder' => 'Reminder',
      'compose' => 'New note',
      _ => to,
    };
  }

  /// Save it on this phone, then send it. When this returns it's saved; it throws when it couldn't be (a full phone), and
  /// then the box it came from keeps it. [audio]: a recording to go with it; without [text], its words are made first.
  Sent _keep(String to, String path, Json body, {String text = '', String textKey = 'text', String? where, String? audio, bool upload = false, bool edited = false}) {
    final k = Kept(
      cid: audio == null ? newCid() : File(audio).uri.pathSegments.last.split('.').first, at: DateTime.now(), to: to, where: where ?? whereOf(to), path: path,
      body: body, text: text, textKey: textKey, audio: audio == null ? null : keeper.placeOf(audio), upload: upload, edited: edited,
    );
    keeper.add(k);
    return Sent(k, _send(k));
  }

  /// Send this now, after what already waits for the same place.
  Future<Went> _send(Kept k) {
    final told = _told.putIfAbsent(k.cid, Completer<Went>.new);
    _due.addAll([for (final x in waiting(k.to)) if (!x.refused || x == k) x.cid]);
    _sendTo(k.to);
    notifyListeners();
    return told.future;
  }

  /// Send everything that waits. By itself on every connect and every 30 s; what the Mac refused only once an hour, unless
  /// you ask ([all], or [only] one).
  Future<void> sendKept({bool all = false, Kept? only}) async {
    if (pairing == null) return;
    _keptTried = DateTime.now();
    if (!all && _keptTried.difference(_refusedTried) > const Duration(hours: 1)) {
      all = true;
      _refusedTried = _keptTried;
    }
    final go = keeper.items.where((k) => only != null ? k == only : all || !k.refused).toList();
    _due.addAll(go.map((k) => k.cid));
    await Future.wait(go.map((k) => k.to).toSet().map(_sendTo));
  }

  Future<void> _sendTo(String to) async {
    if (!_sendingTo.add(to)) return;   // the round under way takes it along
    try {
      for (;;) {
        final k = keeper.items.where((k) => k.to == to && _due.contains(k.cid) && !k.editing).firstOrNull;
        if (k == null) break;
        _due.remove(k.cid);
        final went = await _deliver(k);
        _told.remove(k.cid)?.complete(went);
        if (went.reply == null && went.refused == null) break;   // the Mac isn't answering: the rest would fail the same way
      }
    } finally {
      _sendingTo.remove(to);
      for (final k in waiting(to)) {
        _due.remove(k.cid);
        _told.remove(k.cid)?.complete(const Went());
      }
      notifyListeners();
    }
  }

  /// One try. The Mac has it only when it answers with this item's own id; anything else (no answer, half an answer,
  /// someone else's page, an error) leaves it here.
  Future<Went> _deliver(Kept k) async {
    final p = pairing;
    if (p == null) return const Went();
    k.sending = true;
    notifyListeners();
    final client = IOClient(HttpClient()..connectionTimeout = const Duration(seconds: 10));   // a Mac that's off doesn't answer at all
    String? refused;
    var folderBusy = false;
    try {
      final late = k.tries > 0 || DateTime.now().difference(k.at) > const Duration(seconds: 30);
      k.tries++;
      if (mac?['receipts'] != true) await refreshMac();
      if (mac?['receipts'] != true) throw Exception('DevOS on your Mac is older than this app: restart it there, and this goes by itself.');
      await _bringFiles(p, '${k.text}\n${jsonEncode(k.body)}', client, k: k);
      final audio = keeper.audioOf(k);
      if (audio != null && !k.upload && k.text.isEmpty) {   // its words first; saved, so they're made once
        k.text = await transcribe(audio.path);
        k.body = {...k.body, k.textKey: k.text};
        try {
          keeper.save(k);
        } catch (_) {}   // a full phone: they go now, or are made again
      }
      // "late": what it says was said earlier, so a "yes" doesn't approve something that came up since.
      final uri = Uri.parse('${p.base}${late ? k.path.replaceFirst('&hold=1', '') : k.path}${late && k.upload ? '&late=1' : ''}');
      final r = k.upload
          ? await client.post(uri, headers: {
              ..._headers, 'content-type': 'application/octet-stream', 'x-devos-cid': k.cid,
              if (k.text.isNotEmpty) 'x-devos-text': base64Encode(utf8.encode(k.text)),
              if (k.text.isNotEmpty && k.edited) 'x-devos-text-edited': '1',
            }, body: await audio!.readAsBytes()).timeout(const Duration(minutes: 5))
          : await client.post(uri, headers: {..._headers, 'x-devos-cid': k.cid}, body: jsonEncode({...k.body, if (late) 'late': true, if (late && k.body['hold'] == true) 'hold': false})).timeout(const Duration(seconds: 90));
      Json? j;
      try {
        j = jsonDecode(r.body) as Json;
      } catch (_) {}
      if (r.statusCode ~/ 100 == 2 && j?['received'] == k.cid) {
        keeper.remove(k);
        // An answer to a second try can be days old: ask for how things are now instead.
        try {
          k.tries > 1 ? _hydrate().ignore() : _show(j!);
        } catch (_) {}   // the Mac has it, whatever this screen makes of the answer
        return Went(reply: j);
      }
      if (r.statusCode == 403) throw Exception(_unpaired);
      if (r.statusCode ~/ 100 == 4 && j?['error'] is String) refused = j!['error'] as String;
      folderBusy = j?['code'] == 'folder_busy';
      if (refused == null) throw Exception("Your Mac's answer didn't say it has this (HTTP ${r.statusCode})");
      k.error = refused;
    } on _Refused catch (e) {
      k.error = refused = e.message;
    } catch (e) {
      final s = '$e'.replaceFirst('Exception: ', '');
      k.error = e is TimeoutException || e is SocketException || e is http.ClientException ? "$theOtherUp didn't answer" : s;
    } finally {
      client.close();
      k.sending = false;
      k.bringing = null;
    }
    k.refused = refused != null;
    k.folderBusy = folderBusy;
    try {
      keeper.save(k);
    } catch (_) {}   // it's still there as it was
    return Went(refused: refused);
  }

  /// The files a message names go first (files.dart), in pieces: after a drop the Mac says how much it has, and the rest
  /// follows. One that is there already isn't sent again.
  Future<void> _bringFiles(Pairing p, String message, http.Client client, {Kept? k}) async {
    final files = filesToBring(message).where((f) => !keeper.onMacAlready(f)).toList();
    if (files.isEmpty) return;
    if (mac?['files'] != true) await refreshMac();
    if (mac?['files'] != true) throw Exception("DevOS on your Mac is older than this app and can't take files yet: restart it there, and this goes by itself.");
    for (final f in files) {
      final file = keeper.fileOf(f);
      if (file == null) throw _Refused('"${f.name}" is no longer on $thisDevice. Copy the words and attach it again.');
      final size = file.lengthSync(), open = await file.open();
      try {
        var at = 0, again = 0, ask = k != null && k.tries > 1;   // a second try first asks how much is there
        for (;;) {
          k?.bringing = (f.name, size == 0 ? 1 : at / size);
          notifyListeners();
          await open.setPosition(at);
          final piece = ask ? Uint8List(0) : await open.read(1 << 20);
          final uri = Uri.parse('${p.base}/api/files/${f.id}/${Uri.encodeComponent(f.name)}?at=$at&size=$size');
          final r = await client.post(uri, headers: {..._headers, 'content-type': 'application/octet-stream'}, body: piece).timeout(const Duration(minutes: 2));
          if (r.statusCode == 403) throw Exception(_unpaired);
          Json? j;
          try {
            j = jsonDecode(r.body) as Json;
          } catch (_) {}
          if (r.statusCode ~/ 100 == 4 && j?['error'] is String) throw _Refused(j!['error'] as String);
          if (j?['received'] == f.id) break;
          final have = j?['have'];
          if (have is! int || have > size) throw Exception("Your Mac's answer didn't say it has this (HTTP ${r.statusCode})");
          if (!ask && have <= at && ++again > 3) throw Exception("Your Mac couldn't take \"${f.name}\"");
          ask = false;
          at = have;
        }
      } finally {
        await open.close();
      }
      keeper.brought(f);
    }
    k?.bringing = null;
    notifyListeners();
  }

  /// For what goes at once instead of being kept: a changed answer, a batch's answers.
  Future<void> _filesFirst(Object? body) async {
    final message = jsonEncode(body);
    if (filesToBring(message).isEmpty) return;
    final client = http.Client();
    try {
      await _bringFiles(pairing!, message, client);
    } finally {
      client.close();
    }
  }

  /// Where the Mac has a file, to show it.
  ({String url, Map<String, String> headers})? fileOnMac(AttachedFile f) =>
      pairing == null ? null : (url: '${pairing!.base}/api/files/${f.id}/${Uri.encodeComponent(f.name)}', headers: {'authorization': 'Bearer ${pairing!.token}'});

  /// What the Mac answered with, shown without waiting for its event.
  void _show(Json j) {
    if (j['item'] is Json) _upsertInbox(j);
    if (j['idea'] is Json) _putIdea(j['idea'] as Json);
    if (j['task'] is Json) tasks[(j['task'] as Json)['id'] as String] = j['task'] as Json;
    if (j['activity'] is Json) activities[(j['activity'] as Json)['id'] as String] = j['activity'] as Json;
    if (j['approval'] is Json) approvals[(j['approval'] as Json)['id'] as String] = j['approval'] as Json;
    _applyChat(j);
    notifyListeners();
  }

  /// Your word that it can go. The Mac never gets it.
  void deleteKept(Kept k) {
    keeper.remove(k);
    notifyListeners();
  }

  /// What the Mac wouldn't take where it was meant to go (a deleted chat, a task that's over): as a new note instead.
  Sent sendAsNote(Kept k) {
    final audio = keeper.audioOf(k);
    final n = audio == null ? addThought(k.text) : sendRecording(audio.path, text: k.text, edited: k.edited);
    if (audio != null) {
      keeper.items.remove(k);   // a recording keeps its id: the new entry is in place of the old
    } else if (keeper.give(k.heard, n.kept)) {
      k.heard.clear();
      keeper.remove(k);
    }
    notifyListeners();
    return n;
  }

  /// A finished recording: a voice note, or a message in a note's chat. `add`: its words go into that note instead.
  /// `hold`: the sheet it came from asks what to do with it. [text]: words made of it here before, [edited] when you corrected them.
  Sent sendRecording(String path, {String? toNote, bool code = false, bool hold = false, bool add = false, String text = '', bool edited = false}) =>
      _keep(toNote == null ? 'notes' : 'note:$toNote', voicePath(path, toNote: toNote, code: code, hold: hold, add: add), const {},
          where: toNote == null ? 'Voice note' : add ? 'More of a note' : null, audio: path, upload: true, text: text, edited: edited);

  /// A recording from before this app kept track of them (Keeper.found): its words, to see what it is, or to a voice note.
  Future<String> wordsOf(File f) => live ? transcribe(f.path) : OfflineSpeech.transcribe(f.path);
  Sent sendFound(File f) {
    final to = f.renameSync('${keeper.recordings.path}/${f.uri.pathSegments.last}');
    keeper.found.remove(f);
    return sendRecording(to.path);
  }

  /// What was said into a box, as voice notes (its words were wrong, or are gone).
  void sendSaid(Draft d) {
    for (final p in d.audio) {
      sendRecording('${keeper.home!.path}/$p');
    }
    keeper.letGo(d.key);
    notifyListeners();
  }

  void deleteUnreadable(File f) {
    f.deleteSync();
    keeper.unreadable.remove(f);
    notifyListeners();
  }

  void deleteFound(File f) {
    f.deleteSync();
    keeper.found.remove(f);
    notifyListeners();
  }

  // ---- Voice notes while the Mac can't be reached (2026-12-18): the phone's own speech model, and the words it made
  // of memos still waiting here (kept beside each recording as <cid>.txt, sent with it). ----
  bool speechReady = false;
  double? speechDownload;   // 0..1 while the model comes from the Mac
  String? speechError;

  Future<void> checkSpeech() async {
    speechReady = await OfflineSpeech.ready();
    notifyListeners();
  }

  Future<void> downloadSpeech() async {
    if (speechDownload != null || pairing == null) return;
    speechDownload = 0;
    speechError = null;
    notifyListeners();
    try {
      await OfflineSpeech.download(pairing!.base, {'authorization': 'Bearer ${pairing!.token}'}, (p) {
        speechDownload = p;
        notifyListeners();
      });
      speechReady = true;
    } catch (e) {
      speechError = e.toString().replaceFirst('Exception: ', '');
    } finally {
      speechDownload = null;
      notifyListeners();
    }
  }

  Future<void> removeSpeech() async {
    await OfflineSpeech.remove();
    speechReady = false;
    notifyListeners();
  }

  /// The words of a recording waiting on this phone, made here.
  Future<String> transcribeHere(Kept k) => OfflineSpeech.transcribe(keeper.audioOf(k)!.path);

  /// Keep these words with a recording waiting on this phone; they go with it.
  /// `edited`: you changed the words the phone made; the Mac then uses them as they are instead of making its own.
  void setPhoneText(Kept k, String text, {bool edited = false}) {
    k
      ..text = text.trim()
      ..edited = edited;
    keeper.save(k);
    notifyListeners();
  }

  /// The inbox as the Mac lists it now (filed thoughts drop off after an hour; live events only add and change).
  Future<void> refreshInbox() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/inbox'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    final items = (jsonDecode(r.body) as Json)['items'] as List;
    inbox
      ..clear()
      ..addEntries(items.map((i) => MapEntry((i as Json)['id'] as String, i)));
    notifyListeners();
  }

  // ---- Several notes built as one batch (ADR 0023) ----
  Json? batch;                          // the one being prepared or running, else the last one
  List<Json> batchEarlier = const [];   // earlier ones: {id, started_at, ended_at, counts}
  /// Notes being picked on the Notes page, for a batch or ([pickingToMerge]) to merge into one; null: not picking.
  Set<String>? picking;
  bool pickingToMerge = false;
  /// What was picked or written for a batch's questions and not sent yet ({picked, text}, by note and question): kept on this
  /// phone, also when the app is closed.
  final Map<String, Json> batchDrafts = {};
  String _draftKey(String noteId, String question) => '${batch?['id']}/$noteId/$question';

  /// [merge] left out: the picking stays what it was.
  void setPicking(Set<String>? ids, {bool? merge}) {
    picking = ids;
    pickingToMerge = ids != null && (merge ?? pickingToMerge);
    notifyListeners();
  }

  void _loadBatchDrafts(SharedPreferences prefs) {
    try {
      batchDrafts.addAll({for (final e in (jsonDecode(prefs.getString('batch_drafts') ?? '{}') as Json).entries) e.key: e.value as Json});
    } catch (_) {}
  }

  Future<void> _saveBatchDrafts() async => (await SharedPreferences.getInstance()).setString('batch_drafts', jsonEncode(batchDrafts));

  Json? batchDraft(String noteId, String question) => batchDrafts[_draftKey(noteId, question)];
  void setBatchDraft(String noteId, String question, Json? d) {
    final k = _draftKey(noteId, question);
    d == null ? batchDrafts.remove(k) : batchDrafts[k] = d;
    _saveBatchDrafts();
    notifyListeners();
  }

  void setBatch(Json j) {
    batch = j['batch'] as Json?;
    batchEarlier = List<Json>.from((j['earlier'] ?? const []) as List);
    // Answers to questions that are gone (the note was dropped or read again, the batch started) are of no use.
    final open = {
      for (final n in batchNotes(batch).where((n) => batch!['status'] == 'draft' || preparing(n))) for (final a in batchAsks(n)) for (final q in askedIn(a)) _draftKey('${n['id']}', '${q['question']}'),
    };
    final had = batchDrafts.length;
    batchDrafts.removeWhere((k, d) {
      if (open.contains(k)) return false;
      // Your own words that never went stay on this phone, under "Not sent".
      final words = '${d['text'] ?? ''}', to = 'ask:${k.replaceFirst('/', '-')}';
      if (d['sent'] != true && words.trim().isNotEmpty) keeper.setDraft(to, words, whereOf(to));
      return true;
    });
    if (batchDrafts.length != had) _saveBatchDrafts();
    notifyListeners();
  }

  Future<Json> _batch([String query = '']) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/batch$query'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception('HTTP ${r.statusCode}');
    return jsonDecode(r.body) as Json;
  }

  Future<void> refreshBatch() async => setBatch(await _batch());
  /// The report of an earlier batch.
  Future<Json?> batchReport(String id) async => (await _batch('?id=${Uri.encodeQueryComponent(id)}'))['batch'] as Json?;

  Future<void> batchCall(String path, Json body) async => setBatch(await _post('/api/batch$path', body));
  /// Put notes in the batch being prepared (a new one when there is none): DevOS reads them for questions.
  Future<void> batchAdd(Iterable<String> ids) => batchCall('', {'ids': ids.toList()});
  /// 'drop': take it out; 'read': read it again; 'ask': ask its questions again, to change an answer; 'go': into the line of the
  /// running batch with what is still open.
  Future<void> batchNote(String noteId, String action) => batchCall('/note', {'batch': batch?['id'], 'note': noteId, 'action': action});
  Future<void> batchStop() => batchCall('/stop', {'batch': batch?['id']});
  /// Shut the Mac down when this batch ends, or not. Off once it has ended: the Mac stays on.
  Future<void> batchShutdown(bool on) => batchCall('/shutdown', {'batch': batch?['id'], 'on': on});

  /// One tap for a project's finished notes. What it says: {merged: titles, left: [{title, why}]}.
  Future<Json> batchMerge(String batchId, String project) async {
    final shown = batch?['id'], r = await _postLong('/api/batch/merge', {'batch': batchId, 'project': project}, 120);
    if (batchId == shown) setBatch(r);   // else an earlier one's report, which loads itself again
    return r;
  }

  /// Start it now, or [at] a time. Answers picked but not sent go first.
  Future<void> batchStart({DateTime? at}) async {
    await _sendDrafts(batchNotes(batch));
    await batchCall('/start', {'batch': batch?['id'], if (at != null) 'at': at.toUtc().toIso8601String()});
  }

  /// A note added to a running batch goes in the line without waiting for the rest of its answers.
  Future<void> batchGo(Json note) async {
    await _sendDrafts([note]);
    await batchNote('${note['id']}', 'go');
  }

  Future<void> _sendDrafts(List<Json> notes) async {
    for (final n in notes) {
      for (final a in batchAsks(n).where((a) => a['status'] == 'pending')) {
        final id = '${n['id']}';
        final answers = {for (final q in askedIn(a)) '${q['question']}': ?draftAnswer(batchDraft(id, '${q['question']}'))};
        if (answers.isEmpty) continue;
        await answer('${a['id']}', 'allow', answers: answers);
        for (final q in answers.keys) {
          setBatchDraft(id, q, null);
          keeper.dropAudio('say:$q');   // the Mac has the words
        }
      }
    }
  }

  Future<void> batchCancelTime() => batchCall('/start', {'batch': batch?['id'], 'at': null});

  // ---- Ideas (milestone 6) ----
  /// Every project name, ideas-only ones included (tasks can only start in `projects`, the ones with code).
  List<String> get allProjects => projectDetails.map((p) => p['name'] as String).toList();
  int get ideasDue => ideas.values.where((i) => i['due'] == true).length;

  Future<void> refreshIdeas() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/ideas'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    final j = jsonDecode(r.body) as Json;
    ideas.clear();
    reminders.clear();
    for (final i in j['ideas'] as List) {
      _putIdea(i as Json);
    }
    projectDetails = List<Json>.from(j['projects'] as List);
    notifyListeners();
  }

  Json _upsertIdea(Json j) {
    final i = j['idea'] as Json;
    _putIdea(i);
    notifyListeners();
    return i;
  }

  Future<Json> addIdea(String project, String text, String urgency) async =>
      _upsertIdea(await _post('/api/ideas', {'project': project, 'text': text, 'urgency': urgency}));
  /// `urgency`: how often it comes back (today: daily, week: every 2 days, month: weekly, someday: monthly).
  Sent addReminder(String text, {String urgency = 'week', String? due}) =>
      _keep('reminder', '/api/ideas', {'kind': 'reminder', 'text': text, 'urgency': urgency, 'due_at': ?due}, text: text);
  /// New words for a note or reminder. An edit that has to wait never overwrites what the note became meanwhile (the Mac
  /// checks it against what it [was]).
  Sent editNote(Json idea, {required String title, required String text}) =>
      _keep('edit:${idea['id']}', '/api/ideas/${idea['id']}', {'title': title, 'text': text, 'was': idea['text']}, text: text);
  /// `changes`: any of urgency, status, project, title, text, snooze_days.
  Future<Json> updateIdea(String id, Json changes) async => _upsertIdea(await _post('/api/ideas/$id', changes));
  /// Delete a note for good (and its conversation). Gone here at once; put back if the Mac refuses.
  Future<void> deleteIdea(String id) async {
    final old = ideas.remove(id) ?? reminders.remove(id);
    notifyListeners();
    try {
      await _post('/api/ideas/$id/delete');
    } catch (e) {
      if (old != null) _putIdea(old);
      notifyListeners();
      rethrow;
    }
  }

  // ---- Due and overdue ----

  /// Several changes in a row (a note saved, a thread read) ask once.
  void _dueSoon() {
    _dueTimer?.cancel();
    _dueTimer = Timer(const Duration(milliseconds: 800), () => refreshDue().catchError((_) {}));
  }

  // ---- Finished work that needs a step from you, and DevOS's own apps (waiting.dart, ADR 0029) ----

  /// What this app was built from; empty when it was built without it (by hand).
  static const build = String.fromEnvironment('DEVOS_BUILD');

  /// Tell the Mac which version this is. Not from a debug run: that isn't the app you use.
  Future<void> _reportBuild() async {
    if (!kReleaseMode) return;
    if (!onMac) await AppUpdate.clean(build).catchError((_) {});
    await _post('/api/apps/report', {'app': onMac ? 'mac' : 'phone', 'build': build, 'abi': '${Abi.current()}'}).catchError((_) => <String, dynamic>{});
  }

  void _setWaits(Json j) {
    waits = j;
    notifyListeners();
    // A new app for this phone that the Mac couldn't put on it: is wireless debugging on, and where?
    final phone = [for (final a in ((j['install'] as Json?)?['apps'] as List?) ?? const []) if ((a as Json)['app'] == 'phone' && a['state'] == 'ready') a].firstOrNull;
    if (phone == null) {
      _toldFor = null;
    } else if ('${phone['size']} ${phone['put']}' != _toldFor) {
      _toldFor = '${phone['size']} ${phone['put']}';
      unawaited(tellWhere().catchError((_) {}));
    }
  }

  String? _toldFor;
  DateTime? _toldAt;

  /// Tell the Mac where this phone's wireless debugging is, or that it's off: it installs new apps through it (ADR 0029).
  Future<void> tellWhere() async {
    if (onMac || pairing == null) return;
    final ip = await tailnetIp();
    if (ip == null) return;
    final port = await adbPort();
    _toldAt = DateTime.now();
    await _post('/api/phone-run/here', {'host': ip, 'port': port});
  }

  /// After connecting: its port is another one each time it's turned on. Finding it takes 4 s, so not at every reconnect.
  Future<void> _tellWhereSometimes() async {
    if (kReleaseMode && (_toldAt == null || DateTime.now().difference(_toldAt!) > const Duration(minutes: 10))) await tellWhere();
  }

  Future<void> refreshWaits() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/waiting'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode == 200) _setWaits(jsonDecode(r.body) as Json);
  }

  /// Merge a finished build; for DevOS itself, also build and install its apps.
  Future<void> keepBuild(String taskId) async => _setWaits(await _postLong('/api/waiting/task:$taskId/keep', {}, 60));
  /// Not now: back tomorrow morning. [key]: `install`, or `task:ID`.
  Future<void> waitLater(String key) async => _setWaits(await _post('/api/waiting/$key/later'));
  /// The same for another Flutter app: merge it, build it and put it on the phone. Returns why it isn't installed, if so.
  Future<String?> keepAndInstall(String taskId) async {
    final j = await _postLong('/api/waiting/task:$taskId/keep', {'install': true}, 60);
    _setWaits(j);
    return j['not_installed'] as String?;
  }
  Future<void> installApps() async => _setWaits(await _post('/api/apps/install'));
  /// Have the Mac try once more to put the new app on the phone.
  Future<void> putAgain() async {
    await tellWhere().catchError((_) {});
    _setWaits(await _post('/api/apps/put'));
  }
  /// "It's up to date already", for an app built without its version.
  Future<void> haveApp(String app) async => _setWaits(await _post('/api/apps/have', {'app': app}));
  /// The Mac app quits, and the companion opens the new one once it has.
  Future<void> restartMac() async {
    await _post('/api/apps/reopen-mac', {'pid': pid});
    await ServicesBinding.instance.exitApplication(AppExitType.required);
  }

  /// The new phone app on its way here: 0..1, null when nothing is being fetched.
  double? updateFetched;
  Future<void> installUpdate() => _getAndInstall('/api/apps/phone.apk', (p) => updateFetched = p);

  /// Another Flutter app the Mac built (Run on phone), fetched the same way: which one, and how far.
  ({String id, double done})? appFetched;
  Future<void> fetchApp(String id) => _getAndInstall('/api/phone-run/app.apk?id=$id', (p) => appFetched = p == null ? null : (id: id, done: p));

  Future<void> _getAndInstall(String path, void Function(double?) at) async {
    if (updateFetched != null || appFetched != null) return;   // one at a time: they share a folder
    void show(double? p) {
      at(p);
      notifyListeners();
    }

    show(0);
    try {
      final f = await AppUpdate.fetch('${pairing!.base}$path', {'authorization': 'Bearer ${pairing!.token}'}, show);
      await _runChannel.invokeMethod('install', {'path': f.path});
    } finally {
      show(null);
    }
  }

  Timer? _checksTimer;
  void _checksSoon() {
    _checksTimer?.cancel();
    _checksTimer = Timer(const Duration(milliseconds: 800), () => refreshChecks().catchError((_) {}));
  }

  Future<void> refreshChecks() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/checks'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    checks = jsonDecode(r.body) as Json;
    notifyListeners();
  }

  /// 'undo' (put back what DevOS closed), 'yes' / 'no' (a step only you can do), 'way' with [way] (how to test it), or
  /// 'again' (look again). [kind]: thread, note or activity.
  Future<void> checkAct(String kind, String id, String answer, {int? way}) async {
    checks = await _post('/api/checks/$kind/${Uri.encodeComponent(id)}', {'answer': answer, 'way': ?way});
    notifyListeners();
    await (kind == 'thread' ? refreshThreads() : kind == 'note' ? refreshIdeas() : refreshActivities()).catchError((_) {});
  }

  Future<void> refreshDue() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/due'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    due = jsonDecode(r.body) as Json;
    notifyListeners();
  }

  /// Your word on a thread's or note's date: 'yes' (it's right), 'no' (no deadline) or 'date' with [date] (YYYY-MM-DD).
  Future<void> answerDue(String source, String id, String answer, {String? date}) async {
    due = await _post('/api/due/$source/${Uri.encodeComponent(id)}', {'answer': answer, 'date': ?date});
    notifyListeners();
    await (source == 'thread' ? refreshThreads() : refreshIdeas()).catchError((_) {});
  }

  /// DevOS found it in the code and marked it done; it isn't. It opens again and isn't marked again for the same words.
  Future<void> notDone(String source, String id) async {
    due = await _post('/api/due/$source/${Uri.encodeComponent(id)}/not-done');
    notifyListeners();
    await (source == 'thread' ? refreshThreads() : source == 'note' ? refreshIdeas() : refreshActivities()).catchError((_) {});
  }

  // ---- Your priority lists for notes, and plans to merge ----

  /// Put a note on a list ('today', 'next', 'planning'), or take it off (null): it goes to the bottom of the new list.
  Future<Json> setPriority(String id, String? priority) => updateIdea(id, {'priority': priority});

  /// The order within one list, top to bottom (after a drag). Shown at once; the Mac's ranks follow.
  Future<void> orderIdeas(String priority, List<String> ids) async {
    for (final (n, id) in ids.indexed) {
      final i = ideas[id];
      if (i != null) ideas[id] = {...i, 'priority_rank': n + 1};
    }
    notifyListeners();
    await _post('/api/ideas/order', {'priority': priority, 'ids': ids});
  }

  Future<void> refreshPlans() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/plans'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    final j = jsonDecode(r.body) as Json;
    planMerges = List<Json>.from(j['plans'] as List);
    plansScanning = j['scanning'] == true;
    notifyListeners();
  }

  /// Look through the notes for plans now (a small Claude call), not waiting for the Mac's next look.
  Future<void> scanPlans() async {
    plansScanning = true;
    notifyListeners();
    try {
      final j = await _postLong('/api/plans/scan', {}, 120);
      planMerges = List<Json>.from(j['plans'] as List);
    } finally {
      plansScanning = false;
      notifyListeners();
    }
  }

  /// Merge the ticked notes of a suggestion into one plan (Claude writes it). Returns the new plan note.
  Future<Json> mergePlan(String id, List<String> ids) async {
    final j = await _postLong('/api/plans/$id/merge', {'ids': ids}, 150);
    for (final n in ids) {
      ideas.remove(n);
    }
    planMerges = [for (final m in planMerges) if (m['id'] != id) m];
    return _upsertIdea(j);
  }

  /// Merge notes you picked yourself, from any projects, into one (Claude writes it). Returns the new note.
  Future<Json> mergeNotes(List<String> ids) async {
    final j = await _postLong('/api/plans/merge', {'ids': ids}, 150);
    for (final n in ids) {
      ideas.remove(n);
    }
    return _upsertIdea(j);
  }

  Future<void> dismissPlan(String id) async {
    planMerges = [for (final m in planMerges) if (m['id'] != id) m];
    notifyListeners();
    await _post('/api/plans/$id/dismiss');
  }

  /// Undo a merge: the notes come back as they were, and the plan note goes.
  Future<void> unmergeIdea(String id) async {
    final j = await _post('/api/ideas/$id/unmerge');
    ideas.remove(id);
    for (final i in (j['ideas'] as List).cast<Json>()) {
      ideas[i['id'] as String] = i;
    }
    notifyListeners();
  }

  Future<void> mergeIdea(String id, String into) async {
    _upsertIdea(await _post('/api/ideas/$id/merge', {'into': into}));
    ideas.remove(id);
    notifyListeners();
  }
  /// The Mac's current tasks and open questions, replacing what the phone has: the replayed events hold only the latest
  /// 2,000, and a task removed on the Mac never sends one. The logs stay; a task's whole log loads when it's opened.
  Future<void> refreshTasks() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/tasks?limit=300'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    final j = jsonDecode(r.body) as Json;
    tasks
      ..clear()
      ..addEntries((j['tasks'] as List).cast<Json>().map((t) => MapEntry(t['id'] as String, t)));
    approvals.removeWhere((_, a) => a['status'] == 'pending');   // answered while away: gone; still open: back below
    for (final a in (j['approvals'] as List).cast<Json>()) {
      approvals[a['id'] as String] = a;
    }
    refreshNeeds().catchError((_) {});
    refreshTunings().catchError((_) {});
    stuck.removeWhere((id, _) => tasks[id]?['status'] != 'running' && tasks[id]?['status'] != 'waiting_approval');
    // The live runs as the Mac has them: possibly stuck, stopping, or waiting on background commands.
    final runs = (j['runs'] as Json?) ?? const {};
    background.clear();
    runs.forEach((id, r) {
      final run = r as Json;
      if (run['stuck'] == true) stuck[id] = (run['idle_s'] as num).toInt();
      final b = List<Json>.from((run['background'] ?? const []) as List);
      if (run['turn_open'] == false && b.isNotEmpty) background[id] = b;
      if (run['stopping'] == true && stopState[id] != 'sent') {
        stopState[id] = 'sent';
        _stopSentAt[id] = DateTime.now();
      }
    });
    for (final id in stopState.keys.toList()) {
      if (stopState[id] == 'sent' && !runs.containsKey(id)) _ended(id);
    }
    notifyListeners();
  }

  /// A task's whole log from the Mac, once per run of the app: an older task's steps may be outside the replay.
  final Set<String> _logLoaded = {};
  Future<void> loadTaskLog(String taskId) async {
    if (pairing == null || !_logLoaded.add(taskId)) return;
    try {
      final r = await http.get(Uri.parse('${pairing!.base}/api/tasks/$taskId/events'), headers: _headers).timeout(const Duration(seconds: 15));
      if (r.statusCode != 200) throw Exception('HTTP ${r.statusCode}');
      final got = ((jsonDecode(r.body) as Json)['events'] as List).cast<Json>()
          .where((e) => !const {'task', 'stuck_cleared'}.contains(e['kind']));
      // Merged by event id with what arrived live meanwhile, in order.
      final byId = {for (final e in [...got, ...(log[taskId] ?? const <Json>[])]) e['id'] as int: e};
      log[taskId] = (byId.values.toList()..sort((a, b) => (a['id'] as int).compareTo(b['id'] as int)));
      notifyListeners();
    } catch (_) {
      _logLoaded.remove(taskId);   // try again next time it's opened
    }
  }

  // ---- The ingestor: sources (CutCRM, …) and the activities they bring into projects. ----
  final Map<String, Json> activities = {};
  List<Json> sources = [];

  Future<void> refreshActivities() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/activities'), headers: _headers).timeout(const Duration(seconds: 20));
    if (r.statusCode != 200) return;
    final j = jsonDecode(r.body) as Json;
    activities
      ..clear()
      ..addEntries((j['activities'] as List).cast<Json>().map((a) => MapEntry(a['id'] as String, a)));
    sources = List<Json>.from(j['sources'] as List);
    notifyListeners();
  }

  /// One project's activities, or every project's (null).
  List<Json> activitiesOf(String? project) => activities.values.where((a) => project == null || a['project'] == project).toList();

  Future<Json> activityAction(String id, String action, [Json? body]) async {
    final j = await _post('/api/activities/${Uri.encodeComponent(id)}/$action', body);
    final a = j['activity'] as Json;
    activities[a['id'] as String] = a;
    notifyListeners();
    return a;
  }

  /// Several at once: assess, build, background (on), done (on). Returns the errors, if any.
  Future<List<String>> activitiesBulk(List<String> ids, String action, {bool on = true}) async {
    final j = await _post('/api/activities/bulk', {'ids': ids, 'action': action, 'on': on});
    final errors = <String>[];
    for (final r in (j['results'] as List).cast<Json>()) {
      if (r['error'] != null) {
        errors.add('${activities[r['id']]?['title'] ?? r['id']}: ${r['error']}');
      } else {
        activities[r['id'] as String] = r;
      }
    }
    notifyListeners();
    return errors;
  }

  /// The one box's "Build" for an activity or a note: 'started', 'sent', or 'queued' (sent when the build finishes).
  Future<String> sessionBuild(String kind, String id, String text, {Json where = const {}}) async {
    final j = await _post('/api/session/$kind/${Uri.encodeComponent(id)}/build', {'text': text, ...where});
    return '${j['how']}';
  }

  Future<Json> pullSource(String id) => _post('/api/sources/$id/pull');

  /// Talk about an activity: more detail, or disagreeing with its assessment. Claude's answer streams in.
  /// [audio]: said, not typed.
  Sent activitySay(String id, String text, {String? audio, String? of}) {
    _dropPick('activity:$id', 'of', of);
    return _keep('activity:$id', '/api/activities/${Uri.encodeComponent(id)}/say', {'text': text, 'of': ?of}, text: text, audio: audio);
  }

  Future<void> refreshLive() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/live'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception('live: HTTP ${r.statusCode}');
    _setLive(List<Json>.from((jsonDecode(r.body) as Json)['sessions'] as List));
    notifyListeners();
  }

  /// The sessions open on the Mac. When one opens or closes, the list of all sessions is read again: a closed one stays
  /// on Home, under Recent.
  void _setLive(List<Json> open) {
    final before = {for (final s in liveSessions) s['id']}, after = {for (final s in open) s['id']};
    liveSessions = open;
    if (synced && (before.length != after.length || !before.containsAll(after))) refreshSessions().catchError((_) {});
  }

  /// Continue one of your Claude Code sessions from the phone: it runs as a task in that session's folder (the reply has it).
  Sent continueSession(String sessionId, String message, {String? audio}) =>
      _keep('session:$sessionId', '/api/live/$sessionId/continue', {'message': message}, text: message, textKey: 'message', audio: audio);

  /// Put the Mac to sleep or shut it down ('sleep' | 'shutdown'). The phone can't reach it afterwards.
  Future<void> powerAction(String what) => _post('/api/power', {'what': what});

  /// Link every project folder on the Mac at once. Returns how many were linked.
  Future<int> linkAll() async {
    final j = await _post('/api/folders/link-all');
    await refreshProjects();
    return (j['linked'] as List).length;
  }

  /// The folders inside one on the Mac ('' is the home folder), to pick a project's.
  Future<Json> browseFolders(String path) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/folders/browse?path=${Uri.encodeQueryComponent(path)}'), headers: _headers).timeout(const Duration(seconds: 15));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }

  /// The project for a folder picked on the Mac: the one it has, else a new one.
  Future<Json> addFolder(String path) async {
    final j = await _post('/api/folders/add', {'path': path});
    projectDetails = List<Json>.from(j['details'] as List);
    projects = List<String>.from(j['projects'] as List);
    notifyListeners();
    return j;
  }

  /// One Claude Code session's recent activity: your prompts, Claude's answers, its tool calls and their results.
  Future<Json> sessionActivity(String id) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/live/$id'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception(r.statusCode == 404 ? 'session not found' : 'HTTP ${r.statusCode}');
    return jsonDecode(r.body) as Json;
  }

  /// Threads: every piece of work the Mac read from your Claude Code sessions (open, put off, finished lately), and
  /// this morning's brief.
  Future<void> refreshThreads() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/threads'), headers: _headers).timeout(const Duration(seconds: 20));
    if (r.statusCode != 200) throw Exception('threads: HTTP ${r.statusCode}');
    final j = jsonDecode(r.body) as Json;
    threads = List<Json>.from(j['threads'] as List);
    brief = j['brief'] as Json?;
    daySummary = j['summary'] as Json?;
    threadsReading = j['reading'] as Json?;
    notifyListeners();
  }

  /// One thread with its folder's git state, read now.
  Future<Json> threadDetail(String id) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/threads/$id'), headers: _headers).timeout(const Duration(seconds: 20));
    if (r.statusCode != 200) throw Exception('thread: HTTP ${r.statusCode}');
    return jsonDecode(r.body) as Json;
  }

  Future<void> refreshNeeds() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/needs'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    needs
      ..clear()
      ..addEntries(((jsonDecode(r.body) as Json)['needs'] as List).cast<Json>().map((n) => MapEntry(n['id'] as String, n)));
    notifyListeners();
  }

  Future<void> refreshTunings() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/tunings'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    tunings
      ..clear()
      ..addEntries(((jsonDecode(r.body) as Json)['tunings'] as List).cast<Json>().map((t) => MapEntry(t['id'] as String, t)));
    notifyListeners();
  }

  /// The ones offered in this chat, or by this build.
  List<Json> tuningsFor({String? chatId, String? taskId}) => tunings.values
      .where((t) => (chatId != null && t['chat_id'] == chatId) || (taskId != null && t['task_id'] == taskId)).toList()
    ..sort((a, b) => (a['created_at'] as String).compareTo(b['created_at'] as String));

  /// Where to open one: a preview port on the Mac and a one-time link. Its web app is started first when it isn't
  /// running; [waiting] hears what's being started.
  Future<Uri> tuningUrl(String id, {required bool dark, void Function(String command)? waiting}) async {
    for (final until = DateTime.now().add(const Duration(minutes: 2)); DateTime.now().isBefore(until);) {
      final j = await _post('/api/tunings/$id/open', {'host': pairing!.host, 'dark': dark});
      if (j['path'] != null) return Uri.parse('http://${pairing!.host}:${j['slot']}${j['path']}');
      waiting?.call('${j['starting'] ?? ''}');
      await Future<void>.delayed(const Duration(milliseconds: 1500));
    }
    throw Exception('the web app is still starting on your Mac. Try again in a moment.');
  }

  List<Json> needsFor(String taskId) =>
      needs.values.where((n) => n['task_id'] == taskId).toList()..sort((a, b) => (a['created_at'] as String).compareTo(b['created_at'] as String));
  List<Json> get openNeeds =>
      needs.values.where((n) => n['status'] == 'open').toList()..sort((a, b) => (a['created_at'] as String).compareTo(b['created_at'] as String));

  /// Answer one: 'done' (with a note), 'skip' (can't; a note says why), 'value' (a variable's value: written into the
  /// project's .env on the Mac, never kept), 'added' (you put it in the file yourself) or 'answer' (a short answer).
  Future<void> answerNeed(String id, String action, {String? note, String? value}) async {
    final n = await _post('/api/needs/$id', {'action': action, 'note': ?note, 'value': ?value});
    needs[id] = {...?needs[id], ...n};
    notifyListeners();
  }
  /// The same in your words, kept on this phone until the Mac has them. Never a variable's value: that isn't stored here.
  Sent sayNeed(String id, String action, String note) => _keep('need:$id', '/api/needs/$id', {'action': action, 'note': note}, text: note);

  /// Every project to move a note or thread to: linked ones, ones only known from your Claude Code sessions (with the
  /// folder they ran in) and ideas-only ones. Each: name, folder, kind (linked, sessions, ideas, general), more.
  Future<List<Json>> projectsToPick() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/projects/pick'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception('projects: HTTP ${r.statusCode}');
    return List<Json>.from((jsonDecode(r.body) as Json)['projects'] as List);
  }

  /// Move a thread to another project: builds and Continue start there; sessions where it was found still update it.
  Future<Json> moveThread(String id, String project) async {
    final t = await _post('/api/threads/$id', {'project': project});
    threads = [for (final x in threads) if (x['id'] == id) t else x];
    notifyListeners();
    refreshThreads().catchError((_) {});
    return t;
  }

  /// done, later, drop, open (again) or snooze (back tomorrow morning).
  Future<void> threadAct(String id, String action, {String note = ''}) async {
    final t = await _post('/api/threads/$id', {'action': action, 'note': note});
    threads = [for (final x in threads) if (x['id'] == id) t else x];
    notifyListeners();
    refreshThreads().catchError((_) {});
  }

  /// Answer a thread's quick question: 'yes' (finished), 'no' (not yet; asked again in a few days) or 'other' with
  /// [text], your own words (the Mac reads them and updates where it stands).
  Sent answerThread(String id, String answer, {String text = ''}) =>
      _keep('thread:$id', '/api/threads/$id/answer', {'answer': answer, 'text': text}, text: answer == 'other' ? text : answer == 'yes' ? 'Yes, finished' : 'Not yet');

  /// The same action on several threads (drop all the old ones).
  Future<void> threadsBulk(List<String> ids, String action) async {
    await _post('/api/threads/bulk', {'ids': ids, 'action': action});
    await refreshThreads();
  }

  /// Start a build of a thread in its project (the reply has the task).
  Sent buildThread(String id, {String instructions = ''}) =>
      _keep('thread:$id', '/api/threads/$id/build', {'instructions': instructions}, text: instructions.trim().isEmpty ? 'Build it' : 'Build it: $instructions');

  /// Write this morning's brief now (or [again]: another one). Returns its chat id, or null when there's nothing open.
  Future<String?> makeBrief({bool again = false}) async {
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/brief'), headers: _headers, body: jsonEncode({'again': again}))
        .timeout(const Duration(seconds: 150));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    brief = j['brief'] as Json?;
    await refreshChats().catchError((_) {});
    notifyListeners();
    return brief?['chat_id'] as String?;
  }

  /// Write today's end-of-day summary now (the Mac writes it by itself at 9 pm). Returns its chat id, or null when
  /// nothing is recorded today.
  Future<String?> makeDaySummary() async {
    final r = await http.post(Uri.parse('${pairing!.base}/api/day'), headers: _headers, body: '{}').timeout(const Duration(seconds: 240));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    daySummary = j['summary'] as Json?;
    await refreshChats().catchError((_) {});
    notifyListeners();
    return daySummary?['chat_id'] as String?;
  }

  /// The end-of-day summaries so far, newest first.
  Future<List<Json>> days() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/days'), headers: _headers).timeout(const Duration(seconds: 20));
    if (r.statusCode != 200) throw Exception('HTTP ${r.statusCode}');
    return List<Json>.from((jsonDecode(r.body) as Json)['days'] as List);
  }

  Future<void> refreshPrompts() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/prompts'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception('prompts: HTTP ${r.statusCode}');
    final j = jsonDecode(r.body) as Json;
    promptProjects = List<Json>.from(j['projects'] as List);
    recentPrompts = List<Json>.from((j['recent'] as List?) ?? const []);
    notifyListeners();
  }

  Future<void> refreshSessions() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/sessions?limit=60'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception('sessions: HTTP ${r.statusCode}');
    recentSessions = List<Json>.from((jsonDecode(r.body) as Json)['sessions'] as List);
    notifyListeners();
  }

  Future<List<Json>> promptsOf(String project) async {
    final r = await http
        .get(Uri.parse('${pairing!.base}/api/prompts?project=${Uri.encodeQueryComponent(project)}'), headers: _headers)
        .timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception('prompts: HTTP ${r.statusCode}');
    return List<Json>.from((jsonDecode(r.body) as Json)['prompts'] as List);
  }

  // ---- Quick chat with Claude ----
  List<Json> get sortedChats => chats.values.toList()..sort((a, b) => (b['updated_at'] as String).compareTo(a['updated_at'] as String));

  /// A chat, and a message of it if there is one: {chat, message} from an event, or {chat, messages} from a request.
  void _applyChat(Json j) {
    final c = j['chat'] as Json?;
    if (c == null) return;
    final id = c['id'] as String;
    final old = chats[id];
    chats[id] = {...c, 'last': old?['last'] ?? c['last']};
    for (final m in [if (j['message'] != null) j['message'] as Json, ...((j['messages'] as List?)?.cast<Json>() ?? const <Json>[])]) {
      final l = chatMessages.putIfAbsent(id, () => []);
      final i = l.indexWhere((x) => x['id'] == m['id']);
      if (i >= 0) {
        l[i] = {...m};
      } else {
        l.add({...m});
      }
      if ((m['text'] as String).isNotEmpty) chats[id]!['last'] = {'role': m['role'], 'text': m['text']};
      if (m['status'] != 'writing') _ended(replyKey(id, '${m['id']}'));   // its Stop has nothing left to do
    }
  }

  Future<void> refreshChats() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/chats'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    chats
      ..clear()
      ..addEntries(((jsonDecode(r.body) as Json)['chats'] as List).map((c) => MapEntry((c as Json)['id'] as String, c)));
    notifyListeners();
  }

  Future<void> openChat(String id) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/chats/$id'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception('chat: HTTP ${r.statusCode}');
    final j = jsonDecode(r.body) as Json;
    chatMessages[id] = [];
    _applyChat(j);
    notifyListeners();
  }

  /// Talk about a note (its conversation starts on first use); Claude's answer streams in.
  /// [code]: full access, Claude as at the Mac.
  /// [of]: picked from the buttons under that reply.
  Sent noteSay(String ideaId, String text, {bool code = false, String? of}) {
    _dropPick('note:$ideaId', 'of', of);
    return _keep('note:$ideaId', '/api/ideas/$ideaId/say', {'text': text, 'code': code, 'of': ?of}, text: text);
  }

  /// Another pick while the first still waits for the Mac: only the new one goes.
  void _dropPick(String to, String key, Object? value) {
    if (value == null) return;
    for (final k in keeper.items.where((k) => k.to == to && k.body[key] == value && !k.sending).toList()) {
      _due.remove(k.cid);
      _told.remove(k.cid)?.complete(const Went());
      keeper.remove(k);
    }
  }

  /// Have Claude answer the note itself.
  Future<void> noteAsk(String ideaId, {bool code = false}) async {
    _applyChat(await _post('/api/ideas/$ideaId/ask', {'code': code}));
    notifyListeners();
  }

  /// Send a message (a new chat when `id` is null; the reply has it); Claude's answer streams in. `pick`: the model and
  /// effort for a new chat. `of`: it was picked from the buttons under that reply.
  Sent chatSay(String? id, String text, {String? project, String? audio, String? of, Json? pick}) {
    _dropPick('chat:$id', 'of', of);
    return _keep(id == null ? 'new-chat' : 'chat:$id', id == null ? '/api/chats' : '/api/chats/$id/say', {'text': text, 'project': ?project, 'of': ?of, 'pick': ?pick}, text: text, audio: audio,
        where: id == null && project != null ? whereOf('new-chat:$project') : null);
  }

  // ---- The manager (manager_screen.dart): one ongoing chat per project, and where everything in the project stands. ----
  /// The project whose manager is open, kept for next time.
  String? managerProject;
  /// What the Mac last said of each: {has_code, sections: [{key, label, count, items}]}, by project.
  final Map<String, Json> managers = {};
  /// Goes up whenever something that shows in those lists may have changed.
  int recordsChanged = 0;

  String? managerChat(String project) => chats.values.where((c) => c['manager'] == 1 && c['project'] == project).firstOrNull?['id'] as String?;

  void pickManager(String project) {
    if (project == managerProject) return;
    managerProject = project;
    notifyListeners();
    SharedPreferences.getInstance().then((p) => p.setString('manager_project', project)).ignore();
  }

  final _managerRead = <String>{};   // whose conversation is here: its new messages arrive by themselves from then on

  /// The lists, and the conversation when it isn't here yet.
  Future<void> refreshManager(String project) async {
    final lists = _managerRead.contains(project) ? '&lists=1' : '';
    final r = await http.get(Uri.parse('${pairing!.base}/api/manager?project=${Uri.encodeQueryComponent(project)}$lists'), headers: _headers).timeout(const Duration(seconds: 20));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    showManager(j);
  }

  void showManager(Json j) {
    managers['${j['project']}'] = {'has_code': j['has_code'], 'sections': j['sections']};
    final id = (j['chat'] as Json?)?['id'];
    if (j['messages'] is List) _managerRead.add('${j['project']}');
    if (id != null && j['messages'] is List) {
      final writing = {for (final m in chatMessages[id] ?? const <Json>[]) if (m['status'] == 'writing') m['id']: m};
      chatMessages['$id'] = [];
      _applyChat(j);
      // What a reply being written had so far: the Mac has its words only once it's done.
      for (final m in chatMessages['$id']!) {
        if (m['status'] == 'writing' && writing[m['id']] != null) m.addAll({'text': writing[m['id']]!['text'], 'doing': writing[m['id']]!['doing']});
      }
    }
    notifyListeners();
  }

  Sent managerSay(String project, String text, {String? audio, String? of}) {
    _dropPick('manager:$project', 'of', of);
    return _keep('manager:$project', '/api/manager/say', {'project': project, 'text': text, 'of': ?of}, text: text, audio: audio);
  }

  /// A recording turned into words on the Mac (Whisper), for a spoken task to check before it starts.
  Future<String> transcribe(String path) async {
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/transcribe?ext=${path.split('.').last}'),
            headers: {'authorization': 'Bearer ${pairing!.token}', 'content-type': 'application/octet-stream'},
            body: await File(path).readAsBytes())
        .timeout(const Duration(minutes: 3));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode == 422) throw _Refused('${j['error']}');
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j['text'] as String;
  }

  /// Keep a reply, or (no message) a summary of the whole chat, as a note. Returns the note.
  Future<Json> keepChat(String id, {String? messageId}) async {
    final j = await _post('/api/chats/$id/keep', {'message_id': messageId});
    final idea = j['idea'] as Json;
    ideas[idea['id'] as String] = idea;
    notifyListeners();
    return idea;
  }

  Future<void> setChatProject(String id, String? project) async {
    _applyChat(await _post('/api/chats/$id/project', {'project': project}));
    notifyListeners();
  }

  Future<void> deleteChat(String id) async {
    await _post('/api/chats/$id/delete');
    chats.remove(id);
    chatMessages.remove(id);
    notifyListeners();
  }

  Future<void> refreshAutorun() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/autorun'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    autorun = jsonDecode(r.body) as Json;
    notifyListeners();
  }

  Future<void> setAutorunSettings(Json s) async {
    autorun = await _post('/api/autorun', s);
    notifyListeners();
  }

  /// Put an unfinished task in an automatic-run list, or take it out. `when`: 'reset' (as soon as the session resets)
  /// or 'leftover' (before usage resets, using allowance that would go unused).
  Future<void> setTaskAutoRun(String taskId, bool on, {String when = 'leftover'}) async {
    final t = (await _post('/api/tasks/$taskId/autorun', {'on': on, 'when': when}))['task'] as Json;
    tasks[t['id'] as String] = t;
    await refreshAutorun();
  }

  Future<String> ideaToTask(String id, {bool queue = false, bool auto = false, String when = 'leftover', Json where = const {}}) async {
    final j = await _post('/api/ideas/$id/task', {...where, 'queue': queue, 'auto': auto, 'when': when});
    _upsertIdea(j);
    final t = j['task'] as Json;
    tasks[t['id'] as String] = t;
    notifyListeners();
    return t['id'] as String;
  }

  Future<void> addProject(String name, String description) async {
    final j = await _post('/api/projects', {'name': name, 'description': description});
    projectDetails = List<Json>.from(j['details'] as List);
    projects = List<String>.from(j['projects'] as List);
    notifyListeners();
  }

  Future<void> setProjectDescription(String name, String description) async {
    final j = await _post('/api/projects/$name', {'description': description});
    projectDetails = List<Json>.from(j['details'] as List);
    notifyListeners();
  }

  /// `check`: ask the Mac to read Anthropic's usage now (no model call; at most a few seconds).
  Future<void> setUsageNotify(Json changes) async {
    usage = await _post('/api/usage/notify', changes);
    notifyListeners();
  }

  /// Which Claude account DevOS uses from now on: 'main' (the Mac's own) or 'second' (ADR 0036).
  Future<void> switchAccount(String id) async {
    usage = await _post('/api/accounts/switch', {'id': id});
    notifyListeners();
  }

  Future<void> refreshUsage({bool check = false}) async {
    if (check) {
      usage = await _post('/api/usage/refresh');
    } else {
      final r = await http.get(Uri.parse('${pairing!.base}/api/usage'), headers: _headers).timeout(const Duration(seconds: 15));
      if (r.statusCode != 200) return;
      usage = jsonDecode(r.body) as Json;
    }
    notifyListeners();
  }

  Future<Json> leaveCheck() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/leave-check'), headers: _headers).timeout(const Duration(seconds: 30));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }

  /// Start the queued tasks with the rules the user kept ticked; optionally turn Away mode on.
  Future<void> approveLeave(Map<String, List<String>> rulesByTask, bool away) =>
      _post('/api/leave-check', {
        'away': away,
        'tasks': [for (final e in rulesByTask.entries) {'id': e.key, 'rules': e.value}],
      });

  Future<void> startQueued(String taskId) => _post('/api/tasks/$taskId/start');

  Future<void> setAway(bool on) async {
    mac = await _post('/api/away', {'on': on});
    notifyListeners();
  }

  /// How many tasks work at once on the Mac; null: as many as suit it.
  Future<void> setMaxTasks(int? max) async {
    mac = await _post('/api/capacity', {'max': max});
    notifyListeners();
  }

  /// Go on where it stopped.
  Future<void> resume(String taskId) => _post('/api/tasks/$taskId/resume', {'message': 'continue'});

  /// Pause a build: Claude stops once the step it's on is over, and it can be continued later (ADR 0047).
  Future<void> pause(String taskId) async {
    _show(await _post('/api/tasks/$taskId/pause'));
    notifyListeners();
  }
  /// Something for after what a build is doing now, typed or recorded: it waits on the Mac, which starts on it by itself when
  /// the build finishes (ADR 0033). In one line with the messages to that build, so they arrive in order.
  Sent sayNext(String taskId, String text) => _keep('task:$taskId', '/api/tasks/$taskId/next', {'text': text}, text: text);
  Sent recordNext(String taskId, String path) =>
      _keep('task:$taskId', '/api/tasks/$taskId/next/voice?ext=${path.split('.').last}', const {}, audio: path, upload: true);
  /// Take one off that list ([action] remove), or start it now although the build didn't finish (start).
  Future<void> actOnNext(String taskId, String id, String action) async => _show(await _post('/api/tasks/$taskId/next/$id/$action'));
  /// Tell a finished or stopped task what to do next. [choice]: picked from the buttons under its question; another pick
  /// replaces it. [fresh]: a job on its files that doesn't need its conversation (a clash to fix): a new session does it.
  Sent taskSay(String taskId, String message, {bool choice = false, bool fresh = false}) {
    _dropPick('task:$taskId', 'choice', choice ? true : null);
    return _keep('task:$taskId', '/api/tasks/$taskId/resume', {'message': message, if (choice) 'choice': true, if (fresh) 'fresh': true}, text: message);
  }
  /// Another answer to a question it already went on with. Never kept to go later: it takes work back.
  Future<void> changeAnswers(String approvalId, Map<String, String> answers) async => _postLong('/api/approvals/$approvalId/change', {'answers': answers}, 60);
  /// Your answers to Claude's questions, in words or picked. (Allow, Deny and Deploy are never kept to go later: those go
  /// now, through [answer], or not at all.)
  Sent sayAnswers(String approvalId, Map<String, String> answers) {
    final s = _keep('ask:$approvalId', '/api/approvals/$approvalId', {'decision': 'allow', 'answers': answers}, text: answers.values.join('\n'));
    for (final q in answers.keys) {
      keeper.handOver('say:$q', s.kept);   // said in the microphone sheet of that question
    }
    return s;
  }
  Future<void> keepWaiting(String taskId) => _post('/api/tasks/$taskId/keep-waiting');

  /// `answers`: for Claude's questions (AskUserQuestion), question text → the chosen label(s) or your own words.
  Future<void> answer(String approvalId, String decision, {Map<String, String>? answers}) async {
    await _filesFirst(answers);
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/approvals/$approvalId'), headers: _headers,
            body: jsonEncode({'decision': decision, 'answers': ?answers}))
        .timeout(const Duration(seconds: 20));
    final j = jsonDecode(r.body) as Json;   // someone else's page isn't the Mac's yes
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
  }
}

/// Another session is already working in the project's folder; the task can start in its own copy instead.
class FolderBusy implements Exception {
  FolderBusy(this.message);
  final String message;
  @override
  String toString() => message;
}

/// The Mac heard a recording and found no words in it.
class _Refused implements Exception {
  _Refused(this.message);
  final String message;
  @override
  String toString() => message;
}

/// The notes of a batch, in the order they run.
List<Json> batchNotes(Json? batch) => ((batch?['notes'] as List?) ?? const []).cast<Json>();
/// Not in the line yet: being read, or its questions are open.
bool preparing(Json note) => const {'waiting', 'reading', 'ready', 'unread', 'blocked'}.contains(note['state']);
/// What a note of a batch asks: its questions (one AskUserQuestion) and the commands it needs, as approvals.
List<Json> batchAsks(Json note) => ((note['asks'] as List?) ?? const []).cast<Json>();
/// The questions in an approval of Claude's; none when it is about a command.
List<Json> askedIn(Json approval) {
  if (approval['tool'] != 'AskUserQuestion') return const [];
  final raw = approval['input'];
  return (((raw is String ? jsonDecode(raw) : raw) as Json?)?['questions'] as List? ?? const []).cast<Json>();
}
/// An answer started on the phone, as it will be sent: your own words, else what you picked.
String? draftAnswer(Json? d) {
  return answerWith(((d?['picked'] as List?) ?? const []).join(', '), '${d?['text'] ?? ''}');
}
