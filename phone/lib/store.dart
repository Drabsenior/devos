// App state, rebuilt from the companion's events. Liveness comes from heartbeats, and the app reconnects by
// itself (on resume and when heartbeats stop), catching up from the last event id it saw (ADR 0010, spike 08).
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'offline_stt.dart';

class Pairing {
  Pairing(this.host, this.port, this.token);
  final String host;
  final int port;
  final String token;

  String get base => 'http://$host:$port';
  String toLink() => 'devos://pair?host=$host&port=$port&token=$token';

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
final bool onMac = Platform.isMacOS;

/// Where a task started from the phone runs: true, Claude Code in the project's own folder as at the Mac; false, a build in its own copy.
/// One choice for New task, the + box and a memo's Start; it lasts until the app closes.
bool lastInFolder = true;

class Store extends ChangeNotifier with WidgetsBindingObserver {
  static const _staleAfter = Duration(seconds: 12); // heartbeats come every 5 s
  static const prefill = String.fromEnvironment('DEVOS_PAIR'); // dev shortcut: flutter run --dart-define=DEVOS_PAIR=...

  bool loaded = false;
  Pairing? pairing;
  final Map<String, Json> tasks = {};
  final Map<String, Json> approvals = {};
  /// What Claude asked you for while it works (needs.ts): open ones, and ones answered in the last day.
  final Map<String, Json> needs = {};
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
  Json? threadsReading;                  // how many sessions the Mac has read for threads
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
      await _post('/api/push-token', {'token': t});
    } catch (_) {}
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
    seenNotice = prefs.getInt('seen_notice') ?? 0;
    checkSpeech().catchError((_) {});
    for (final id in prefs.getStringList('pending_stops') ?? const <String>[]) {
      stopState[id] = 'pending';
    }
    _loadBatchDrafts(prefs);
    loaded = true;
    notifyListeners();
    if (pairing != null) _start();
  }

  Future<void> pair(Pairing p) async {
    (await SharedPreferences.getInstance()).setString('pairing', p.toLink());
    pairing = p;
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
    batch = null;
    batchEarlier = const [];
    mac = null;
    lastId = 0;
    _seenIds.clear();
    lostSince = null;
  }

  void _start() {
    WidgetsBinding.instance.removeObserver(this);
    WidgetsBinding.instance.addObserver(this);
    _timer ??= Timer.periodic(const Duration(seconds: 1), (_) => _tick());
    _countOutbox();
    _connect();
  }

  Duration get _age => _lastMsg == null ? const Duration(days: 1) : DateTime.now().difference(_lastMsg!);
  bool get live => _open && _age < _staleAfter;

  /// What the status chip says. Never a stale "live" (spike 08).
  String get status {
    if (live) return 'live';
    if (lostSince != null) {
      final t = lostSince!.toLocal();
      return 'Mac not responding since ${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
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
    }

    ch.ready.then((_) {
      if (_ch != ch) return;
      _connecting = false;
      _failures = 0;
      _open = true;
      _lastMsg = DateTime.now();
      lostSince = null;
      notifyListeners();
      refreshProjects();
      _sendPushToken();
      flushVoice();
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
      }
      final wait = Duration(seconds: [1, 2, 4, 8, 15][min(_failures, 4)]);
      if (!_connecting && sinceTry > wait) _connect();
    }
    if (voicePending > 0 && live && DateTime.now().difference(_lastFlush ?? DateTime(2000)) > const Duration(seconds: 30)) flushVoice();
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
    if (state == AppLifecycleState.resumed && (!_open || _age > const Duration(seconds: 6))) {
      _failures = 0;   // back in the app: try now, not after the backoff
      _connect();
    }
    // Which Claude Code sessions are open is only sent when it changes: a change while the app slept may be missed.
    if (state == AppLifecycleState.resumed && _open && pairing != null) {
      refreshLive().catchError((_) {});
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
      refreshNotices(), refreshUsage(), refreshIdeas(), refreshInbox(), refreshAutorun(), refreshPrompts(), refreshChats(),
      refreshThreads(), refreshPlans(), refreshDue(), refreshChecks(), refreshLive(), refreshTasks(), refreshActivities(), refreshMac(), refreshClaude(), refreshFlutterProjects(), refreshBatch(),
    ].map((f) => f.catchError((_) {})));
    synced = true;
    notifyListeners();
  }

  Future<void> refreshMac() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/status'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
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
      case 'threads':
        refreshThreads().catchError((_) {});
        _dueSoon();
      case 'batch':
        refreshBatch().catchError((_) {});
      case 'plans':
        refreshPlans().catchError((_) {});
      case 'notice':
        final n = data as Json;
        if (!notices.any((x) => x['id'] == n['id'])) notices = [n, ...notices].take(100).toList();
        if (!_replaying) popup.value = n;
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
        liveSessions = List<Json>.from(((data as Json)['sessions'] ?? const []) as List);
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

  /// Returns the new task's id, or throws with the companion's error message. `queue`: wait for "before you leave".
  /// `inFolder`: a Claude Code session in your own checkout, as at the Mac; otherwise a build in its own copy.
  Future<String> startTask(String project, String prompt, {bool queue = false, bool inFolder = false}) async {
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/tasks'), headers: _headers,
            body: jsonEncode({'project': project, 'prompt': prompt, 'queue': queue, if (inFolder && !queue) 'where': 'folder'}))
        .timeout(const Duration(seconds: 20));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 201) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    final task = j['task'] as Json;
    tasks[task['id'] as String] = task;
    notifyListeners();
    return task['id'] as String;
  }

  Future<Json> changes(String taskId) async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/tasks/$taskId/changes'), headers: _headers).timeout(const Duration(seconds: 30));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }

  /// `action` is merge or discard. Returns the updated task.
  Future<void> finish(String taskId, String action) async {
    final r = await http.post(Uri.parse('${pairing!.base}/api/tasks/$taskId/$action'), headers: _headers).timeout(const Duration(seconds: 60));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    final task = j['task'] as Json;
    tasks[task['id'] as String] = task;
    notifyListeners();
  }

  DateTime? _moveTried;

  /// Built-in Tailscale (ADR 0014): the Mac says where its own Tailscale machine is. Move there once it answers,
  /// keeping the token, so a phone paired to the old address (the Tailscale app on the Mac) follows by itself.
  Future<void> _followTailnet(Json m) async {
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
    final r = await http
        .post(Uri.parse('${pairing!.base}$path'), headers: _headers, body: jsonEncode(body ?? {}))
        .timeout(const Duration(seconds: 30));
    final j = jsonDecode(r.body) as Json;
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

  /// Jot a note. `ask`: Claude answers it right away (the conversation joins the note once it's filed). Returns the item's id.
  Future<String> addThought(String text, {bool ask = false, bool hold = false}) async {
    final j = await _post('/api/inbox', {'text': text, 'ask': ask, 'hold': hold});
    _upsertInbox(j);
    return (j['item'] as Json)['id'] as String;
  }

  /// `choice`: {action: start|queue|follow_up|new_project|note|dismiss, project?, task_id?, queue?}
  Future<void> actOnThought(String id, Json choice) async =>
      _upsertInbox(await _post('/api/inbox/$id/act', {...choice, if (choice['action'] == 'start' && lastInFolder) 'where': 'folder'}));
  Future<void> resortThought(String id) => _post('/api/inbox/$id/route');
  Future<void> retranscribe(String id) => _post('/api/inbox/$id/transcribe');
  /// A memo held in the + sheet, closed without a choice: file it like any other.
  Future<void> releaseThought(String id) => _post('/api/inbox/$id/release');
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
    final r = await http.post(Uri.parse('${pairing!.base}$path'), headers: _headers, body: jsonEncode(body)).timeout(Duration(seconds: seconds));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }

  Future<Json> linkPhone(String host, int port) async => (await _postLong('/api/phone-run/link', {'host': host, 'port': port}, 60))['link'] as Json;
  Future<Json> startRun({String? project, String? taskId, String? folder}) async =>
      (await _postLong('/api/phone-run/start', {'project': ?project, 'task_id': ?taskId, 'folder': ?folder}, 90))['run'] as Json;
  Future<Json> reloadRun({bool full = false}) async => (await _postLong('/api/phone-run/reload', {'full': full}, 130))['result'] as Json;
  Future<void> stopRun() async => _postLong('/api/phone-run/stop', {}, 30);
  Future<void> runReloadOnSave(bool on) async => _post('/api/phone-run/settings', {'reload_on_save': on});
  Future<void> askAboutRun(String text) async => _post('/api/phone-run/ask', {'text': text});

  // ---- Preview (2026-12-18): web apps running on the Mac, opened in the phone's browser as on localhost. ----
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

  /// The address to open in the browser: a preview port on the Mac and a one-time link that logs the browser in.
  Future<Uri> previewUrl(int port) async {
    final j = await _post('/api/previews/open', {'port': port});
    return Uri.parse('http://${pairing!.host}:${j['slot']}${j['path']}');
  }

  /// Corrected words. `route` false: you pick what it becomes now, so no new suggestion is needed.
  Future<void> editThought(String id, String text, {bool route = true}) async =>
      _upsertInbox(await _post('/api/inbox/$id/edit', {'text': text, 'route': route}));

  // ---- Recordings: kept on the phone until the Mac confirms it has them. A memo is never lost to a slow upload, a
  // dropped connection or a busy speech service: it waits in the outbox and is sent again by itself. ----

  /// Where a new recording is written while it's being made (compressed AAC, about 240 KB a minute).
  Future<String> recordingPath() async {
    final d = await Directory('${(await getApplicationDocumentsDirectory()).path}/voice-recording').create(recursive: true);
    return '${d.path}/${DateTime.now().millisecondsSinceEpoch}${Random().nextInt(1 << 24).toRadixString(16)}.m4a';
  }

  Future<Directory> _outbox() async =>
      Directory('${(await getApplicationDocumentsDirectory()).path}/voice-outbox').create(recursive: true);

  /// Recordings on this phone the Mac doesn't have yet, and why the last try failed.
  int voicePending = 0;
  String? voiceError;
  bool _flushing = false;
  DateTime? _lastFlush;

  /// A finished recording: into the outbox, then sent now if the Mac answers. `to` is 'note' (a new voice note) or an
  /// idea id (a spoken message in that note's chat). Returns the new inbox item's id for a voice note, '' for a chat
  /// message, or null when it stays on the phone to be sent later.
  Future<String?> sendRecording(String recPath, {String? toNote, bool ask = false, bool code = false, bool add = false, bool hold = false}) async {
    final cid = File(recPath).uri.pathSegments.last.split('.').first;
    final ext = recPath.endsWith('.wav') ? 'wav' : 'm4a';   // a streamed memo whose stream broke is a WAV
    final name = [cid, toNote ?? 'note', if (ask) 'ask', if (code) 'code', if (add) 'add', if (hold) 'hold', ext].join('.');
    final f = await File(recPath).rename('${(await _outbox()).path}/$name');
    await _countOutbox();
    if (!live) {   // the Mac isn't answering now: keep it, and send it when it's back (no waiting here)
      voiceError = 'Your Mac isn\'t reachable right now';
      notifyListeners();
      return null;
    }
    try {
      return await _sendOne(f);
    } catch (e) {
      voiceError = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();
      if (e is _Refused) rethrow;   // the Mac can never use this one (silent, empty): say so now
      return null;
    }
  }

  Future<String?> _sendOne(File f) async {
    final parts = f.uri.pathSegments.last.split('.');
    // Words this phone made of it offline. Corrected by you (<cid>.edited), the Mac uses them as they are; otherwise it
    // transcribes the recording again with its larger model and keeps these only as a fallback.
    final side = File('${f.parent.path}/${parts[0]}.txt');
    final phoneText = await side.exists() ? (await side.readAsString()).trim() : '';
    final edited = await File('${f.parent.path}/${parts[0]}.edited').exists();
    final cid = parts[0], to = parts[1], ask = parts.contains('ask'), code = parts.contains('code'), add = parts.contains('add'), hold = parts.contains('hold');
    final ext = parts.last;
    final path = to == 'note'
        ? '/api/inbox/voice?ext=$ext&cid=$cid${ask ? '&ask=1' : ''}${hold ? '&hold=1' : ''}'
        : '/api/ideas/$to/voice?ext=$ext&cid=$cid${code ? '&code=1' : ''}${add ? '&add=1' : ''}';
    // Connecting gives up after 10 s (an unreachable Mac doesn't answer at all); a long memo may take minutes to upload.
    final client = IOClient(HttpClient()..connectionTimeout = const Duration(seconds: 10));
    final http.Response r;
    try {
      r = await client
          .post(Uri.parse('${pairing!.base}$path'),
              headers: {
                'authorization': 'Bearer ${pairing!.token}',
                'content-type': 'application/octet-stream',
                if (phoneText.isNotEmpty) 'x-devos-text': base64Encode(utf8.encode(phoneText)),
                if (phoneText.isNotEmpty && edited) 'x-devos-text-edited': '1',
              },
              body: await f.readAsBytes())
          .timeout(const Duration(minutes: 5));
    } finally {
      client.close();
    }
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode == 422 || r.statusCode == 404) {   // this recording can never work: drop it, and say why
      if (phoneText.isNotEmpty) await addThought(phoneText);   // its words, made here, still make the note
      await _drop(f);
      throw _Refused(j['error'] as String? ?? 'The Mac could not use this recording');
    }
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    await _drop(f);
    voiceError = null;
    if (to == 'note') {
      _upsertInbox(j);
      return (j['item'] as Json)['id'] as String;
    }
    if (j['idea'] is Json) {
      ideas[to] = j['idea'] as Json;   // added to the note itself
    } else {
      _applyChat(j);
    }
    notifyListeners();
    return '';
  }

  Future<void> _drop(File f) async {
    try {
      await f.delete();
      final cid = f.uri.pathSegments.last.split('.').first;
      for (final side in [File('${f.parent.path}/$cid.txt'), File('${f.parent.path}/$cid.edited')]) {
        if (await side.exists()) await side.delete();
      }
    } catch (_) {}
    await _countOutbox();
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

  File? _outboxFile(Directory d, String cid) =>
      d.listSync().whereType<File>().where((f) => f.uri.pathSegments.last.startsWith('$cid.') && !f.path.endsWith('.txt') && !f.path.endsWith('.edited')).firstOrNull;

  /// Turn a memo waiting on this phone into words, here.
  Future<String> transcribeHere(String cid) async {
    final f = _outboxFile(await _outbox(), cid);
    if (f == null) throw Exception('This memo is no longer on the phone');
    return OfflineSpeech.transcribe(f.path);
  }

  /// Keep these words with a memo waiting on this phone. Saved here, it's a note: when it reaches the Mac it is filed as
  /// usual (no longer held for a choice on a sheet that's gone).
  /// `edited`: you changed the words the phone made; the Mac then uses them as they are instead of transcribing again.
  Future<void> setPhoneText(String cid, String text, {bool edited = false}) async {
    final d = await _outbox();
    final f = _outboxFile(d, cid);
    if (f != null && f.uri.pathSegments.last.contains('.hold.')) await f.rename('${d.path}/${f.uri.pathSegments.last.replaceFirst('.hold.', '.')}');
    await File('${d.path}/$cid.txt').writeAsString(text.trim());
    final mark = File('${d.path}/$cid.edited');
    if (edited) {
      await mark.writeAsString('1');
    } else if (await mark.exists()) {
      await mark.delete();
    }
    notifyListeners();
  }

  Future<void> deletePhoneNote(String cid) async {
    final f = _outboxFile(await _outbox(), cid);
    if (f != null) await _drop(f);
    notifyListeners();
  }

  /// Memos waiting on this phone, newest first: id, when, and the words made here (null if none yet).
  Future<List<Json>> phoneNotes() async {
    final d = await _outbox();
    final out = <Json>[];
    for (final f in d.listSync().whereType<File>().where((f) => f.path.endsWith('.m4a') || f.path.endsWith('.wav'))) {
      final cid = f.uri.pathSegments.last.split('.').first;
      final side = File('${d.path}/$cid.txt');
      final ms = int.tryParse(cid.length > 13 ? cid.substring(0, 13) : cid);
      out.add({
        'cid': cid,
        'at': (ms == null ? f.statSync().modified : DateTime.fromMillisecondsSinceEpoch(ms)).toIso8601String(),
        'text': side.existsSync() ? side.readAsStringSync() : null,
        'for_note': f.uri.pathSegments.last.split('.')[1] == 'note',
      });
    }
    out.sort((a, b) => (b['at'] as String).compareTo(a['at'] as String));
    return out;
  }

  Future<void> _countOutbox() async {
    voicePending = (await _outbox()).listSync().whereType<File>().where((f) => f.path.endsWith('.m4a') || f.path.endsWith('.wav')).length;
    notifyListeners();
  }

  /// Send everything still waiting, oldest first. Runs on connect and every 30 s while something waits.
  Future<void> flushVoice() async {
    if (_flushing || pairing == null) return;
    _flushing = true;
    _lastFlush = DateTime.now();
    try {
      final files = (await _outbox()).listSync().whereType<File>().where((f) => f.path.endsWith('.m4a') || f.path.endsWith('.wav')).toList()
        ..sort((a, b) => a.path.compareTo(b.path));
      for (final f in files) {
        try {
          await _sendOne(f);
        } on _Refused catch (e) {
          voiceError = e.message;
        } catch (e) {
          voiceError = e.toString().replaceFirst('Exception: ', '');
          break;   // the Mac isn't answering: try the rest later
        }
      }
    } finally {
      _flushing = false;
      await _countOutbox();
    }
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
  /// Notes being picked for a batch on the Notes page; null: not picking.
  Set<String>? picking;
  /// What was picked or written for a batch's questions and not sent yet ({picked, text}, by note and question): kept on this
  /// phone, also when the app is closed.
  final Map<String, Json> batchDrafts = {};
  String _draftKey(String noteId, String question) => '${batch?['id']}/$noteId/$question';

  void setPicking(Set<String>? ids) {
    picking = ids;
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
    final open = batch?['status'] != 'draft' ? const <String>{} : {
      for (final n in batchNotes(batch)) for (final a in batchAsks(n)) for (final q in askedIn(a)) _draftKey('${n['id']}', '${q['question']}'),
    };
    final had = batchDrafts.length;
    batchDrafts.removeWhere((k, _) => !open.contains(k));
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
  /// 'drop': take it out; 'read': read it again; 'ask': ask its questions again, to change an answer.
  Future<void> batchNote(String noteId, String action) => batchCall('/note', {'batch': batch?['id'], 'note': noteId, 'action': action});
  Future<void> batchStop() => batchCall('/stop', {'batch': batch?['id']});

  /// Start it now, or [at] a time. Answers picked but not sent go first.
  Future<void> batchStart({DateTime? at}) async {
    for (final n in batchNotes(batch)) {
      for (final a in batchAsks(n).where((a) => a['status'] == 'pending')) {
        final id = '${n['id']}';
        final answers = {for (final q in askedIn(a)) '${q['question']}': ?draftAnswer(batchDraft(id, '${q['question']}'))};
        if (answers.isEmpty) continue;
        await answer('${a['id']}', 'allow', answers: answers);
        for (final q in answers.keys) {
          setBatchDraft(id, q, null);
        }
      }
    }
    await batchCall('/start', {'batch': batch?['id'], if (at != null) 'at': at.toUtc().toIso8601String()});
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
  Future<void> addReminder(String text, {String urgency = 'week', String? due}) async {
    final i = _upsertIdea(await _post('/api/ideas', {'kind': 'reminder', 'text': text, 'urgency': urgency}));
    if (due != null) await updateIdea(i['id'] as String, {'due_at': due});
  }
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
  Future<void> activitySay(String id, String text) async {
    final j = await _post('/api/activities/${Uri.encodeComponent(id)}/say', {'text': text});
    _applyChat(j);
    if (j['activity'] is Json) activities[id] = j['activity'] as Json;
    notifyListeners();
  }

  Future<void> refreshLive() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/live'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception('live: HTTP ${r.statusCode}');
    liveSessions = List<Json>.from((jsonDecode(r.body) as Json)['sessions'] as List);
    notifyListeners();
  }

  /// One Claude Code session's recent activity: your prompts, Claude's answers, its tool calls and their results.
  /// Continue one of your Claude Code sessions from the phone: it runs as a task in that session's folder. Returns the task id.
  Future<String> continueSession(String sessionId, String message) async {
    final task = (await _post('/api/live/$sessionId/continue', {'message': message}))['task'] as Json;
    tasks[task['id'] as String] = task;
    notifyListeners();
    return task['id'] as String;
  }

  /// Put the Mac to sleep or shut it down ('sleep' | 'shutdown'). The phone can't reach it afterwards.
  Future<void> powerAction(String what) => _post('/api/power', {'what': what});

  /// Link every project folder on the Mac at once. Returns how many were linked.
  Future<int> linkAll() async {
    final j = await _post('/api/folders/link-all');
    await refreshProjects();
    return (j['linked'] as List).length;
  }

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
  Future<Json> answerThread(String id, String answer, {String text = ''}) async {
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/threads/$id/answer'), headers: _headers, body: jsonEncode({'answer': answer, 'text': text}))
        .timeout(const Duration(seconds: 90));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    threads = [for (final x in threads) if (x['id'] == id) j else x];
    notifyListeners();
    await refreshThreads().catchError((_) {});
    return j;
  }

  /// The same action on several threads (drop all the old ones).
  Future<void> threadsBulk(List<String> ids, String action) async {
    await _post('/api/threads/bulk', {'ids': ids, 'action': action});
    await refreshThreads();
  }

  /// Start a build of a thread in its project. Returns the task.
  Future<Json> buildThread(String id, {String instructions = ''}) async {
    final j = await _post('/api/threads/$id/build', {'instructions': instructions});
    await refreshTasks().catchError((_) {});
    refreshThreads().catchError((_) {});
    return j['task'] as Json;
  }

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

  /// A recording (m4a or wav) as your message in a chat: the Mac turns it into words.
  Future<void> chatVoiceFile(String id, String path) async {
    final ext = path.endsWith('.wav') ? 'wav' : 'm4a';
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/chats/$id/voice?ext=$ext'),
            headers: {'authorization': 'Bearer ${pairing!.token}', 'content-type': 'application/octet-stream'}, body: await File(path).readAsBytes())
        .timeout(const Duration(seconds: 90));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    _applyChat(j);
    notifyListeners();
    File(path).delete().catchError((_) => File(path));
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
  Future<void> noteSay(String ideaId, String text, {bool code = false}) async {
    _applyChat(await _post('/api/ideas/$ideaId/say', {'text': text, 'code': code}));
    notifyListeners();
  }

  /// Add more words to a note (still writing it): no reply, the note just grows.
  Future<void> noteAdd(String ideaId, String text) async {
    final j = await _post('/api/ideas/$ideaId/add', {'text': text});
    ideas[ideaId] = j['idea'] as Json;
    notifyListeners();
  }

  /// Have Claude answer the note itself.
  Future<void> noteAsk(String ideaId, {bool code = false}) async {
    _applyChat(await _post('/api/ideas/$ideaId/ask', {'code': code}));
    notifyListeners();
  }

  /// Talk instead of typing, about a note.


  /// Send a message (a new chat when `id` is null); Claude's answer streams in. Returns the chat's id.
  Future<String> chatSay(String? id, String text, {String? project}) async {
    final j = await _post(id == null ? '/api/chats' : '/api/chats/$id/say', {'text': text, 'project': ?project});
    _applyChat(j);
    notifyListeners();
    return (j['chat'] as Json)['id'] as String;
  }

  /// Talk instead of typing: the Mac turns the recording into words and sends them as your message.
  Future<String> chatVoice(String? id, List<int> wav, {String? project}) async {
    final q = project == null ? '' : '&project=${Uri.encodeQueryComponent(project)}';
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/chats${id == null ? '' : '/$id'}/voice?ext=wav$q'),
            headers: {'authorization': 'Bearer ${pairing!.token}', 'content-type': 'application/octet-stream'}, body: wav)
        .timeout(const Duration(seconds: 90));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    _applyChat(j);
    notifyListeners();
    return (j['chat'] as Json)['id'] as String;
  }

  /// A recording turned into words on the Mac (Whisper), for a spoken task to check before it starts.
  Future<String> transcribe(String path) async {
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/transcribe?ext=m4a'),
            headers: {'authorization': 'Bearer ${pairing!.token}', 'content-type': 'application/octet-stream'},
            body: await File(path).readAsBytes())
        .timeout(const Duration(minutes: 3));
    final j = jsonDecode(r.body) as Json;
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

  Future<void> resume(String taskId, [String message = 'continue']) => _post('/api/tasks/$taskId/resume', {'message': message});
  Future<void> keepWaiting(String taskId) => _post('/api/tasks/$taskId/keep-waiting');

  /// `answers`: for Claude's questions (AskUserQuestion), question text → the chosen label(s) or your own words.
  Future<void> answer(String approvalId, String decision, {Map<String, String>? answers}) async {
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/approvals/$approvalId'), headers: _headers,
            body: jsonEncode({'decision': decision, 'answers': ?answers}))
        .timeout(const Duration(seconds: 20));
    if (r.statusCode != 200) throw Exception((jsonDecode(r.body) as Json)['error'] ?? 'HTTP ${r.statusCode}');
  }
}

/// The Mac answered that a recording can never be used (silent, empty, or its note was deleted).
class _Refused implements Exception {
  _Refused(this.message);
  final String message;
  @override
  String toString() => message;
}

/// The notes of a batch, in the order they run.
List<Json> batchNotes(Json? batch) => ((batch?['notes'] as List?) ?? const []).cast<Json>();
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
  final own = '${d?['text'] ?? ''}'.trim(), picked = (d?['picked'] as List?) ?? const [];
  return own.isNotEmpty ? own : picked.isEmpty ? null : picked.join(', ');
}
