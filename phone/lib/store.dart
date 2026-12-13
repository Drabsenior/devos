// App state, rebuilt from the companion's events. Liveness comes from heartbeats, and the app reconnects by
// itself (on resume and when heartbeats stop), catching up from the last event id it saw (ADR 0010, spike 08).
import 'dart:async';
import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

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

class Store extends ChangeNotifier with WidgetsBindingObserver {
  static const _staleAfter = Duration(seconds: 12); // heartbeats come every 5 s
  static const prefill = String.fromEnvironment('DEVOS_PAIR'); // dev shortcut: flutter run --dart-define=DEVOS_PAIR=...

  bool loaded = false;
  Pairing? pairing;
  final Map<String, Json> tasks = {};
  final Map<String, Json> approvals = {};
  final Map<String, List<Json>> log = {};
  List<String> projects = [];
  /// Projects with the one-line descriptions the router uses (ADR 0012 decision 4).
  List<Json> projectDetails = [];
  /// Ideas by id (milestone 6): every project's ideas, with urgency, status and reminders.
  final Map<String, Json> ideas = {};
  /// The thought inbox (milestone 3): what you jotted, and where the router suggests it goes.
  final Map<String, Json> inbox = {};
  /// Claude plan usage and what DevOS spent (milestone 4).
  Json? usage;
  Json? autorun;   // automatic runs: settings, the list, and whether one may start now
  int lastId = 0;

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

  WebSocketChannel? _ch;
  StreamSubscription<dynamic>? _sub;
  bool _open = false;
  DateTime? _lastMsg, _lastTry, lostSince;
  Timer? _timer;

  Future<void> load() async {
    final prefs = await SharedPreferences.getInstance();
    pairing = Pairing.parse(prefs.getString('pairing') ?? '');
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
    tasks.clear();
    approvals.clear();
    log.clear();
    stuck.clear();
    inbox.clear();
    usage = null;
    mac = null;
    lastId = 0;
    lostSince = null;
  }

  void _start() {
    WidgetsBinding.instance.removeObserver(this);
    WidgetsBinding.instance.addObserver(this);
    _timer ??= Timer.periodic(const Duration(seconds: 1), (_) => _tick());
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
    final ch = WebSocketChannel.connect(Uri.parse('ws://${p.host}:${p.port}/ws?t=${p.token}&since=$lastId'));
    _ch = ch;
    void lost([Object? _]) {
      if (_ch != ch) return;
      _open = false;
      lostSince ??= _lastMsg ?? DateTime.now();
      notifyListeners();
    }

    ch.ready.then((_) {
      if (_ch != ch) return;
      _open = true;
      _lastMsg = DateTime.now();
      lostSince = null;
      notifyListeners();
      refreshProjects();
      _sendPushToken();
      refreshUsage().catchError((_) {});
      refreshIdeas().catchError((_) {});
      refreshInbox().catchError((_) {});
      refreshAutorun().catchError((_) {});
    }, onError: lost);
    _sub = ch.stream.listen(_onMessage, onDone: lost, onError: lost);
  }

  void _tick() {
    if (pairing == null) return;
    final stale = !_open || _age > _staleAfter;
    if (stale && _open) lostSince ??= _lastMsg;
    if (stale && DateTime.now().difference(_lastTry ?? DateTime(2000)) > const Duration(seconds: 5)) _connect();
    notifyListeners(); // keeps "since HH:MM" and statuses fresh
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && (!_open || _age > const Duration(seconds: 6))) _connect();
  }

  void _onMessage(dynamic raw) {
    _lastMsg = DateTime.now();
    final m = jsonDecode(raw as String) as Json;
    if (m['type'] == 'event') _apply(m['event'] as Json);
    notifyListeners();
  }

  void _apply(Json e) {
    final id = e['id'] as int;
    if (id <= lastId) return; // already seen (replay overlaps live events)
    lastId = id;
    final data = e['data'];
    final taskId = e['task_id'] as String?;
    switch (e['kind']) {
      case 'usage':
        usage = data as Json;
      case 'autorun':
        autorun = data as Json;
      case 'mac':
        mac = data as Json;
      case 'away' || 'mac_slept':
        break;
      case 'stuck':
        stuck[taskId!] = ((data as Json)['idle_s'] as num).toInt();
        log.putIfAbsent(taskId, () => []).add(e);
      case 'stuck_cleared':
        stuck.remove(taskId);
      case 'task':
        tasks[(data as Json)['id'] as String] = data;
        if (data['status'] != 'running' && data['status'] != 'waiting_approval') stuck.remove(data['id']);
      case 'idea':
        ideas[(data as Json)['id'] as String] = data;
      case 'idea_removed':
        ideas.remove((data as Json)['id']);
      case 'projects':
        refreshProjects();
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
      default:
        if (taskId != null) log.putIfAbsent(taskId, () => []).add(e);
    }
  }

  List<Json> get sortedTasks => tasks.values.toList()..sort((a, b) => (b['created_at'] as String).compareTo(a['created_at'] as String));
  List<Json> pending([String? taskId]) =>
      approvals.values.where((a) => a['status'] == 'pending' && (taskId == null || a['task_id'] == taskId)).toList();

  Map<String, String> get _headers => {'authorization': 'Bearer ${pairing!.token}', 'content-type': 'application/json'};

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
  Future<String> startTask(String project, String prompt, {bool queue = false}) async {
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/tasks'), headers: _headers,
            body: jsonEncode({'project': project, 'prompt': prompt, 'queue': queue}))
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

  Future<Json> _post(String path, [Json? body]) async {
    final r = await http
        .post(Uri.parse('${pairing!.base}$path'), headers: _headers, body: jsonEncode(body ?? {}))
        .timeout(const Duration(seconds: 30));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    return j;
  }

  static Json decode(String s) => jsonDecode(s) as Json;

  // Terminal fallback (ADR 0011): shells on the Mac, shown in an in-app web view served by the companion.
  Future<List<Json>> terminals() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/terminals'), headers: _headers).timeout(const Duration(seconds: 10));
    if (r.statusCode != 200) throw Exception('HTTP ${r.statusCode}');
    return List<Json>.from((jsonDecode(r.body) as Json)['terminals'] as List);
  }
  Future<Json> openTerminal({String? project, String? taskId}) async =>
      (await _post('/api/terminals', {'project': ?project, 'task_id': ?taskId}))['terminal'] as Json;
  Future<void> closeTerminal(String id) => _post('/api/terminals/$id/close');
  /// `pb`: the navigation bar's height, which the page keeps its key bar above (Android draws under that bar).
  Uri terminalUrl(String id, {int pb = 0}) => Uri.parse('${pairing!.base}/term?id=$id&t=${pairing!.token}&pb=$pb');

  List<Json> get inboxItems => inbox.values.toList()..sort((a, b) => (b['created_at'] as String).compareTo(a['created_at'] as String));
  int get inboxWaiting => inbox.values.where((i) => i['status'] == 'new' || i['status'] == 'routing').length;

  /// Notes on their way, shown at the top of Notes: being transcribed or sorted, waiting for a tap, or just filed or sent.
  List<Json> get capturing {
    final recent = DateTime.now().subtract(const Duration(minutes: 10));
    return inboxItems
        .where((i) =>
            ['transcribing', 'routing', 'new', 'note'].contains(i['status']) ||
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

  Future<void> addThought(String text) async => _upsertInbox(await _post('/api/inbox', {'text': text}));

  /// `choice`: {action: start|queue|follow_up|new_project|note|dismiss, project?, task_id?, queue?}
  Future<void> actOnThought(String id, Json choice) async => _upsertInbox(await _post('/api/inbox/$id/act', choice));
  Future<void> resortThought(String id) => _post('/api/inbox/$id/route');
  Future<void> retranscribe(String id) => _post('/api/inbox/$id/transcribe');
  Future<void> editThought(String id, String text) async => _upsertInbox(await _post('/api/inbox/$id/edit', {'text': text}));

  /// Upload a recorded memo; the Mac transcribes it (Gemini) and sorts it like a typed thought.
  Future<void> addVoiceMemo(List<int> audio, String ext) async {
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/inbox/voice?ext=$ext'),
            headers: {'authorization': 'Bearer ${pairing!.token}', 'content-type': 'application/octet-stream'}, body: audio)
        .timeout(const Duration(seconds: 90));
    final j = jsonDecode(r.body) as Json;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'HTTP ${r.statusCode}');
    _upsertInbox(j);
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

  // ---- Ideas (milestone 6) ----
  /// Every project name, ideas-only ones included (tasks can only start in `projects`, the ones with code).
  List<String> get allProjects => projectDetails.map((p) => p['name'] as String).toList();
  int get ideasDue => ideas.values.where((i) => i['due'] == true).length;

  Future<void> refreshIdeas() async {
    final r = await http.get(Uri.parse('${pairing!.base}/api/ideas'), headers: _headers).timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) return;
    final j = jsonDecode(r.body) as Json;
    ideas
      ..clear()
      ..addEntries((j['ideas'] as List).map((i) => MapEntry((i as Json)['id'] as String, i)));
    projectDetails = List<Json>.from(j['projects'] as List);
    notifyListeners();
  }

  Json _upsertIdea(Json j) {
    final i = j['idea'] as Json;
    ideas[i['id'] as String] = i;
    notifyListeners();
    return i;
  }

  Future<Json> addIdea(String project, String text, String urgency) async =>
      _upsertIdea(await _post('/api/ideas', {'project': project, 'text': text, 'urgency': urgency}));
  /// `changes`: any of urgency, status, project, title, text, snooze_days.
  Future<Json> updateIdea(String id, Json changes) async => _upsertIdea(await _post('/api/ideas/$id', changes));
  Future<void> mergeIdea(String id, String into) async {
    _upsertIdea(await _post('/api/ideas/$id/merge', {'into': into}));
    ideas.remove(id);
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

  /// Put a queued task in the "run before usage resets" list, or take it out.
  Future<void> setTaskAutoRun(String taskId, bool on) async {
    final t = (await _post('/api/tasks/$taskId/autorun', {'on': on}))['task'] as Json;
    tasks[t['id'] as String] = t;
    await refreshAutorun();
  }

  Future<String> ideaToTask(String id, {bool queue = false, bool auto = false}) async {
    final j = await _post('/api/ideas/$id/task', {'queue': queue, 'auto': auto});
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
  Future<void> stop(String taskId) => _post('/api/tasks/$taskId/stop');
  Future<void> keepWaiting(String taskId) => _post('/api/tasks/$taskId/keep-waiting');

  Future<void> answer(String approvalId, String decision) async {
    final r = await http
        .post(Uri.parse('${pairing!.base}/api/approvals/$approvalId'), headers: _headers, body: jsonEncode({'decision': decision}))
        .timeout(const Duration(seconds: 20));
    if (r.statusCode != 200) throw Exception((jsonDecode(r.body) as Json)['error'] ?? 'HTTP ${r.statusCode}');
  }
}
