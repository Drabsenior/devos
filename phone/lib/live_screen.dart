// Claude Code sessions running on the Mac (in a terminal or an editor), and one session's activity as it happens:
// your prompts, Claude's answers, each tool it runs and how that went. Type or talk below to continue it from the
// phone: a copy of the conversation carries on as a task in the same folder (the terminal's own session is left as is).
import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'ideas_screen.dart' show projectLabel;
import 'inbox_screen.dart' show CaptureBar;
import 'look.dart';
import 'note_screen.dart' show replyStyle;
import 'screens.dart' show TaskScreen, statusLabel;
import 'prompts_screen.dart' show ago;
import 'kept.dart' show Sent;
import 'store.dart';
import 'windows.dart' show OwnWindowButton;
import 'scroll_down.dart';
import 'preview_screen.dart';

const _words = {'working': 'Working', 'running_tool': 'Running a tool', 'waiting': 'Waiting for you', 'replied': 'Replied', 'idle': 'Idle'};
String liveStatus(Object? s) => _words[s] ?? '$s';

/// Working on something, or stuck on you (a permission prompt). A reply that finished, or a Cursor tab left open for
/// hours, isn't "running" (2026-12-23: both were shown as running or as needing you).
bool liveActive(Json? s) => s != null && s['running'] != false && const ['working', 'running_tool', 'waiting'].contains(s['status']);

Widget liveStatusIcon(BuildContext context, Object? s) {
  final c = Theme.of(context).colorScheme;
  return switch (s) {
    'working' || 'running_tool' => SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.5, color: c.primary)),
    'waiting' => Icon(Icons.front_hand_outlined, color: c.tertiary),
    'replied' => Icon(Icons.check_circle_outline, color: c.outline),
    _ => Icon(Icons.pause_circle_outline, color: c.outline),
  };
}

/// A row for Home's "Active": project, terminal or editor, what it's doing.
class LiveRow extends StatelessWidget {
  const LiveRow({super.key, required this.store, required this.session});
  final Store store;
  final Json session;

  @override
  Widget build(BuildContext context) => Card(
        margin: spaced(context, const EdgeInsets.only(bottom: 8)),
        child: ListTile(
          leading: Icon(session['where'] == 'Editor' ? Icons.code : Icons.terminal, color: Theme.of(context).colorScheme.primary),
          title: Text('${session['title'] ?? 'Claude Code session'}', maxLines: 2, overflow: TextOverflow.ellipsis),
          subtitle: Text('${projectLabel(session['project'])} · ${liveStatus(session['status'])} · ${session['where']}',
              maxLines: 1, overflow: TextOverflow.ellipsis),
          trailing: Row(mainAxisSize: MainAxisSize.min, children: [liveStatusIcon(context, session['status']), OwnWindowButton('live:${session['id']}')]),
          onTap: () => Navigator.push(context,
              MaterialPageRoute(builder: (_) => LiveSessionScreen(store: store, id: session['id'] as String, title: session['title'] as String?))),
        ),
      );
}

class LiveSessionScreen extends StatefulWidget {
  const LiveSessionScreen({super.key, required this.store, required this.id, this.title});
  final Store store;
  final String id;
  final String? title;
  @override
  State<LiveSessionScreen> createState() => _LiveSessionScreenState();
}

class _LiveSessionScreenState extends State<LiveSessionScreen> {
  Json? _s;
  String? _error;
  Timer? _timer;
  final _scroll = ScrollController();
  bool _follow = true;   // keep the newest step in view, until you scroll up
  bool _inFront = true;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() => _follow = _scroll.position.pixels >= _scroll.position.maxScrollExtent - 80);
    _load();
    _timer = Timer.periodic(const Duration(seconds: 3), (_) => _inFront ? _load() : null);
  }

  /// A tab behind another doesn't ask the Mac; it looks again as soon as you're back on it.
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final front = TickerMode.valuesOf(context).enabled;
    if (front && !_inFront) _load();
    _inFront = front;
  }

  @override
  void dispose() {
    _timer?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final s = await widget.store.sessionActivity(widget.id);
      if (!mounted) return;
      final grew = (s['steps'] as List).length != ((_s?['steps'] as List?)?.length ?? -1) || s['last_at'] != _s?['last_at'];
      setState(() { _s = s; _error = null; });
      if (grew && _follow) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent);
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  /// Continued from the phone: follow it on its task page.
  void _openTask(Json reply) => Navigator.of(context)
      .pushReplacement(MaterialPageRoute(builder: (_) => TaskScreen(store: widget.store, taskId: (reply['task'] as Json)['id'] as String)));

  Widget _continuedCard(BuildContext context, List<Json> tasks) {
    final t = tasks.first;
    final theme = Theme.of(context);
    return Card(
      margin: const EdgeInsets.fromLTRB(12, 0, 12, 4),
      child: ListTile(
        dense: true,
        leading: Icon(Icons.phone_android, color: theme.colorScheme.primary),
        title: Text('You continued this ${onMac ? 'in DevOS' : 'from the phone'}${tasks.length > 1 ? ' (${tasks.length} times)' : ''}'),
        subtitle: Text('${statusLabel(widget.store.tasks[t['id']] ?? t)} · ${ago(t['updated_at'] as String?)} · open it to keep going there',
            maxLines: 2, overflow: TextOverflow.ellipsis),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => TaskScreen(store: widget.store, taskId: t['id'] as String))),
      ),
    );
  }

  Widget _step(BuildContext context, Json st) {
    final theme = Theme.of(context);
    final text = '${st['text']}';
    switch (st['who']) {
      case 'you':
        return Align(
          alignment: Alignment.centerRight,
          child: Container(
            margin: const EdgeInsets.fromLTRB(40, 6, 0, 6),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: theme.colorScheme.primaryContainer, borderRadius: rounded(context, 14)),
            child: Text(text, maxLines: 12, overflow: TextOverflow.ellipsis),
          ),
        );
      case 'claude':
        // Claude's answers are Markdown, as in Claude Code: drawn as such (2026-12-18).
        return Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: MarkdownBody(data: text, selectable: true, styleSheet: replyStyle(theme)));
      case 'tool':
        return Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Icon(Icons.chevron_right, size: 18, color: theme.colorScheme.primary),
            const SizedBox(width: 4),
            Expanded(child: Text(text, style: const TextStyle(fontFamily: 'monospace', fontSize: 12.5))),
          ]),
        );
      default:   // a tool's result: a few lines, red when it failed
        if (text.isEmpty) return const SizedBox.shrink();
        return Padding(
          padding: const EdgeInsets.fromLTRB(22, 2, 0, 4),
          child: Text(text, maxLines: 4, overflow: TextOverflow.ellipsis,
              style: TextStyle(fontFamily: 'monospace', fontSize: 11.5, color: st['error'] == true ? theme.colorScheme.error : theme.colorScheme.outline)),
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final s = _s;
    final steps = List<Json>.from((s?['steps'] ?? const []) as List);
    final busy = s?['running'] == true && (s?['status'] == 'working' || s?['status'] == 'running_tool');
    return Scaffold(
      appBar: AppBar(
        title: Text('${s?['title'] ?? widget.title ?? 'Claude Code session'}', maxLines: 1, overflow: TextOverflow.ellipsis),
        actions: [
          OwnWindowButton('live:${widget.id}'),
          if (s?['project'] != null)
            IconButton(
              tooltip: 'Preview',
              icon: const Icon(Icons.web),
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => PreviewScreen(store: widget.store, project: s!['project'] as String))),
            ),
          if (s?['resume'] != null)
            IconButton(
              tooltip: 'Copy the resume command',
              icon: const Icon(Icons.copy),
              onPressed: () {
                Clipboard.setData(ClipboardData(text: s!['resume'] as String));
                ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied the resume command')));
              },
            ),
        ],
      ),
      body: Column(children: [
        if (s != null)
          ListTile(
            leading: liveStatusIcon(context, s['running'] == true ? s['status'] : 'idle'),
            title: Text(s['running'] == true ? liveStatus(s['status']) : 'Not running any more'),
            subtitle: Text([if (s['project'] != null) projectLabel(s['project']), if (s['folder'] != null) '${s['folder']}', 'last activity ${ago(s['last_at'] as String?)}'].join(' · ')),
          ),
        // You already carried this on from the phone: that work is in its own task (a copy of the session).
        if (s != null && (s['continued'] as List?)?.isNotEmpty == true) _continuedCard(context, List<Json>.from(s['continued'] as List)),
        if (_error != null) Padding(padding: const EdgeInsets.all(12), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
        if (s == null && _error == null) const Expanded(child: Center(child: CircularProgressIndicator())),
        if (s != null)
          ScrollDownExpanded(
            controller: _scroll,
            child: ListView.builder(
              controller: _scroll,
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              itemCount: steps.length,
              itemBuilder: (c, i) => _step(c, steps[i]),
            ),
          ),
        if (s != null && s['continue_blocked'] != null)
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon(Icons.block, size: 18, color: theme.colorScheme.outline),
                const SizedBox(width: 8),
                Expanded(child: Text("Can't be continued ${onMac ? 'in DevOS' : 'from the phone'}. ${s['continue_blocked']}", style: theme.textTheme.bodySmall)),
              ]),
            ),
          )
        else if (s != null) ...[
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
            child: Text(
              busy
                  ? 'It\'s busy at the Mac. You can continue it here once it stops.'
                  : s['running'] == true && s['status'] == 'waiting'
                  ? 'Waiting at the Mac. Continue here and a copy carries on in ${s['folder'] ?? 'its folder'}; the terminal stays as it was.'
                  : 'Continue here: a copy carries on in ${s['folder'] ?? 'its folder'}. Risky steps and pushes ask you.',
              style: theme.textTheme.bodySmall,
            ),
          ),
          if (busy)
            SafeArea(top: false, child: const SizedBox(height: 12))
          else
            CaptureBar(
              store: widget.store,
              hint: 'Continue this session…',
              to: 'session:${widget.id}',
              onText: (t) => widget.store.continueSession(widget.id, t),
              onVoice: _voice(widget.store, widget.id),
              onWent: _openTask,
            ),
        ] else
          SafeArea(top: false, child: const SizedBox(height: 8)),
      ]),
    );
  }
}

/// Holds what it needs itself: a memo can be stopped after its page is gone.
Sent Function(String path) _voice(Store store, String session) => (path) => store.continueSession(session, '', audio: path);
