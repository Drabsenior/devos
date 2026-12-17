import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import 'busy.dart';
import 'screens.dart' show HomeButton;
import 'store.dart';

/// Terminal fallback (ADR 0011): a shell on the Mac for fixing something by hand. The Mac keeps the screen; the
/// page (xterm.js, served by the companion with the token) runs in an in-app web view, so the link stays out of
/// the browser's history. Agents are driven from the task views, not from here.
Future<void> openTerminalPage(BuildContext context, Store store, String id) async {
  final pb = MediaQuery.of(context).viewPadding.bottom.round();
  final ok = await launchUrl(store.terminalUrl(id, pb: pb),
      mode: LaunchMode.inAppWebView,
      webViewConfiguration: const WebViewConfiguration(enableJavaScript: true, enableDomStorage: true));
  if (!ok && context.mounted) {
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Couldn't open the terminal view")));
  }
}

Future<void> openTaskTerminal(BuildContext context, Store store, String taskId) async {
  try {
    final t = await store.openTerminal(taskId: taskId);
    if (context.mounted) await openTerminalPage(context, store, t['id'] as String);
  } catch (e) {
    if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
  }
}

class TerminalsScreen extends StatefulWidget {
  const TerminalsScreen({super.key, required this.store});
  final Store store;
  @override
  State<TerminalsScreen> createState() => _TerminalsScreenState();
}

class _TerminalsScreenState extends State<TerminalsScreen> {
  List<Json>? _list;
  String? _error;
  String? _project;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final l = await widget.store.terminals();
      if (mounted) setState(() { _list = l; _error = null; });
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  Future<void> _new() async {
    try {
      final t = await widget.store.openTerminal(project: _project);
      await _load();
      if (mounted) await openTerminalPage(context, widget.store, t['id'] as String);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    }
  }

  Future<void> _close(String id) async {
    await widget.store.closeTerminal(id);
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final projects = widget.store.projects;
    final list = _list;
    return Scaffold(
      appBar: AppBar(title: const Text('Terminals'), actions: [const HomeButton(), BusyIconButton(tooltip: 'Refresh', onPressed: _load, icon: const Icon(Icons.refresh))]),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Text('A shell on your Mac, for fixing something by hand. Agents keep running in their own task views.',
            style: Theme.of(context).textTheme.bodyMedium),
        const SizedBox(height: 16),
        Row(children: [
          Expanded(
            child: DropdownButtonFormField<String?>(
              initialValue: _project,
              decoration: const InputDecoration(labelText: 'Start in'),
              items: [
                const DropdownMenuItem<String?>(value: null, child: Text('The sandbox folder')),
                for (final p in projects) DropdownMenuItem<String?>(value: p, child: Text(p)),
              ],
              onChanged: (v) => setState(() => _project = v),
            ),
          ),
          const SizedBox(width: 12),
          BusyButton(onPressed: _new, icon: Icons.add, label: const Text('New terminal')),
        ]),
        const SizedBox(height: 24),
        Text('Open on the Mac', style: Theme.of(context).textTheme.titleMedium),
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: const TextStyle(color: Colors.orange))),
        if (list == null && _error == null) const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator())),
        if (list != null && list.isEmpty) const Padding(padding: EdgeInsets.only(top: 8), child: Text('None. They end when the Mac restarts DevOS.')),
        for (final t in list ?? const <Json>[])
          Card(
            child: ListTile(
              leading: const Icon(Icons.terminal),
              title: Text(t['label'] as String),
              subtitle: Text([
                if (t['exited'] == true) 'shell ended',
                '${t['cols']}×${t['rows']}',
                '${t['viewers']} watching',
              ].join(' · ')),
              onTap: () => openTerminalPage(context, widget.store, t['id'] as String),
              trailing: BusyIconButton(tooltip: 'Close', icon: const Icon(Icons.close), onPressed: () => _close(t['id'] as String)),
            ),
          ),
      ]),
    );
  }
}
