// The desktop workspace's terminal (like an editor's): a shell in the project's folder at the bottom of the window.
// The companion runs it (node-pty) and keeps its screen, so closing the panel, or switching project and coming back,
// picks the same shell up again. It ends when the companion restarts.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:web_socket_channel/web_socket_channel.dart';
import 'package:xterm/xterm.dart';

import 'store.dart';

class TerminalPanel extends StatefulWidget {
  const TerminalPanel({super.key, required this.store, required this.project, required this.onClose});
  final Store store;
  final String project;
  final VoidCallback onClose;

  @override
  State<TerminalPanel> createState() => _TerminalPanelState();
}

class _TerminalPanelState extends State<TerminalPanel> {
  final _term = Terminal(maxLines: 5000);
  WebSocketChannel? _ws;
  StreamSubscription? _sub;
  String? _id, _error;
  int _off = 0, _cols = 100, _rows = 20;
  bool _exited = false, _gone = false;

  @override
  void initState() {
    super.initState();
    _term.onOutput = (d) => _send({'t': 'i', 'd': d});
    _term.onResize = (w, h, _, _) {
      _cols = w;
      _rows = h;
      _send({'t': 'r', 'cols': w, 'rows': h});
    };
    _start();
  }

  void _send(Json m) {
    try {
      _ws?.sink.add(jsonEncode(m));
    } catch (_) {}
  }

  Future<void> _start({bool fresh = false}) async {
    final store = widget.store;
    setState(() => _error = null);
    try {
      var id = fresh ? null : store.projectTerminals[widget.project];
      if (id != null && !(await store.terminals()).any((t) => t['id'] == id && t['exited'] != true)) id = null;
      id ??= (await store.openTerminal(project: widget.project))['id'] as String;
      store.projectTerminals[widget.project] = id;
      _id = id;
      _off = 0;
      _exited = false;
      _connect();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  void _connect() {
    final p = widget.store.pairing!;
    _sub?.cancel();
    final ws = WebSocketChannel.connect(Uri.parse('ws://${p.host}:${p.port}/term/ws?t=${p.token}&id=$_id&since=$_off&cols=$_cols&rows=$_rows'));
    _ws = ws;
    _sub = ws.stream.listen(
      (raw) {
        final m = jsonDecode(raw as String) as Json;
        switch (m['t']) {
          case 'snap':   // the whole screen (on opening, or after being away too long): start from it
            _term.write('\x1bc${m['d']}');
            _off = (m['o'] as num).toInt();
          case 'exit':
            _exited = true;
            _term.write('\r\n\x1b[2m[the shell ended (${m['code']}). Open a new one with + above.]\x1b[0m\r\n');
            if (mounted) setState(() {});
          case 'closed':
            if (mounted) setState(() => _error = 'This terminal was closed.');
          case null:
            if (m['d'] is String) {
              _term.write(m['d'] as String);
              _off = (m['o'] as num).toInt();
            }
        }
      },
      onDone: () {
        // Dropped (the companion restarted, or the Mac slept): try again, from where it left off.
        if (!_gone && !_exited && _error == null) Future.delayed(const Duration(seconds: 2), () => _gone ? null : _connect());
      },
      onError: (_) {},
    );
  }

  @override
  void dispose() {
    _gone = true;
    _sub?.cancel();
    _ws?.sink.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Container(
        height: 34,
        padding: const EdgeInsets.only(left: 12, right: 4),
        color: theme.colorScheme.surfaceContainer,
        child: Row(children: [
          const Icon(Icons.terminal, size: 16),
          const SizedBox(width: 8),
          Text('Terminal', style: theme.textTheme.labelLarge),
          const SizedBox(width: 8),
          Expanded(child: Text(widget.project, style: theme.textTheme.bodySmall, overflow: TextOverflow.ellipsis)),
          IconButton(
            tooltip: 'A new shell (ends this one)',
            iconSize: 18,
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.add),
            onPressed: () async {
              final old = _id;
              if (old != null) await widget.store.closeTerminal(old).catchError((_) {});
              _start(fresh: true);
            },
          ),
          IconButton(
            tooltip: 'Hide the terminal (⌃`); the shell keeps running',
            iconSize: 18,
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.close),
            onPressed: widget.onClose,
          ),
        ]),
      ),
      Expanded(
        child: _error != null
            ? Center(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    Text(_error!, textAlign: TextAlign.center),
                    const SizedBox(height: 8),
                    TextButton(onPressed: () => _start(fresh: true), child: const Text('Try again')),
                  ]),
                ),
              )
            : TerminalView(
                _term,
                autofocus: true,
                padding: const EdgeInsets.all(6),
                textStyle: const TerminalStyle(fontSize: 12.5, fontFamily: 'Menlo'),
              ),
      ),
    ]);
  }
}
