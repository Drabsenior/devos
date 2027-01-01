// A project that isn't in the list (asked 2027-01-01: "some projects that I have on different kind of folders"):
// look through the Mac's folders, or paste a path, and use that folder as the project.
import 'package:flutter/material.dart';

import 'ideas_screen.dart' show projectLabel;
import 'look.dart';
import 'store.dart';

/// Pick a folder on the Mac. Returns its project's name (made now if it had none), or null. [needsCode]: for a task,
/// which needs git and "Tasks can work here".
Future<String?> pickFolder(BuildContext context, Store store, {bool needsCode = false}) => showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _FolderBrowser(store: store, needsCode: needsCode),
    );

/// The row that opens it, at the top of a list of projects.
class FolderTile extends StatelessWidget {
  const FolderTile({super.key, required this.onTap});
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => ListTile(
        dense: true,
        leading: Icon(Icons.folder_open, color: Theme.of(context).colorScheme.primary),
        title: const Text('Folder on your Mac…'),
        subtitle: const Text('Browse, or paste its path'),
        onTap: onTap,
      );
}

class _FolderBrowser extends StatefulWidget {
  const _FolderBrowser({required this.store, required this.needsCode});
  final Store store;
  final bool needsCode;
  @override
  State<_FolderBrowser> createState() => _FolderBrowserState();
}

class _FolderBrowserState extends State<_FolderBrowser> {
  final _path = TextEditingController();
  Json? _at;   // the folder shown
  String? _error;
  bool _busy = true;

  @override
  void initState() {
    super.initState();
    _open('');
  }

  @override
  void dispose() {
    _path.dispose();
    super.dispose();
  }

  static String _say(Object e) => e.toString().replaceFirst('Exception: ', '');

  Future<void> _open(String path) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final at = await widget.store.browseFolders(path);
      if (!mounted) return;
      setState(() {
        _at = at;
        _path.text = at['path'] as String;
        _busy = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = _say(e);
        _busy = false;
      });
    }
  }

  Future<void> _use() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final j = await widget.store.addFolder(_at!['path'] as String);
      final name = j['project'] as String;
      if (widget.needsCode && !widget.store.projects.contains(name)) {
        throw Exception('Tasks can\'t work there yet: turn on "Tasks can work here" on ${projectLabel(name)}\'s page.');
      }
      if (mounted) Navigator.pop(context, name);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = _say(e);
        _busy = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final at = _at;
    final parent = at?['parent'] as String?;
    final git = at?['git'] == true;
    final project = at?['project'] as String?;
    // A typed path that isn't the folder shown goes there first: "Use" is only ever what you see.
    final usable = !_busy && at?['usable'] == true && (!widget.needsCode || git);
    final why = at == null || at['usable'] != true
        ? 'Open a project\'s folder to use it.'
        : project != null
            ? 'Already in DevOS as ${projectLabel(project)}.'
            : git
                ? 'A git project: notes, chat and tasks.'
                : widget.needsCode
                    ? 'No git here, so tasks can\'t run in it.'
                    : 'No git here: notes and chat, no tasks.';
    final pad = MediaQuery.of(context);
    return Padding(
      padding: EdgeInsets.only(bottom: pad.viewInsets.bottom > pad.viewPadding.bottom ? pad.viewInsets.bottom : pad.viewPadding.bottom),
      child: DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.85,
        maxChildSize: 0.95,
        builder: (context, scroll) => Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Folder on your Mac', style: theme.textTheme.titleLarge),
              const SizedBox(height: 8),
              TextField(
                controller: _path,
                autocorrect: false,
                enableSuggestions: false,
                textInputAction: TextInputAction.go,
                onSubmitted: _open,
                decoration: InputDecoration(
                  isDense: true,
                  hintText: '~/Downloads/my-app',
                  border: OutlineInputBorder(borderRadius: rounded(context, 8)),
                  suffixIcon: IconButton(tooltip: 'Go to this path', icon: const Icon(Icons.arrow_forward), onPressed: () => _open(_path.text)),
                ),
              ),
              if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
            ]),
          ),
          if (_busy) const LinearProgressIndicator(minHeight: 2),
          Expanded(
            child: ListView(controller: scroll, children: [
              if (parent != null) ListTile(dense: true, leading: const Icon(Icons.arrow_upward), title: const Text('Up'), subtitle: Text(parent), onTap: _busy ? null : () => _open(parent)),
              for (final f in (at?['folders'] as List? ?? const []).cast<Json>())
                ListTile(
                  dense: true,
                  leading: Icon(f['git'] == true ? Icons.source_outlined : Icons.folder_outlined),
                  title: Text(f['name'] as String),
                  subtitle: f['project'] == null ? null : Text('In DevOS as ${projectLabel(f['project'] as String)}'),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: _busy ? null : () => _open(f['path'] as String),
                ),
              if (!_busy && at != null && (at['folders'] as List).isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('No folders inside this one.')),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(why, style: theme.textTheme.bodySmall),
              const SizedBox(height: 6),
              FilledButton(onPressed: usable ? _use : null, child: const Text('Use this folder')),
            ]),
          ),
        ]),
      ),
    );
  }
}
