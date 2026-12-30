import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'ideas_screen.dart' show NotesScreen, projectLabel;
import 'phone_notes.dart' show tellSent;
import 'screens.dart';
import 'live_screen.dart' show LiveSessionScreen, liveActive, liveStatus, liveStatusIcon;
import 'store.dart';

/// Claude sessions (asked 2026-12-19: "recent Claude sessions, not prompts"): your Claude Code sessions on the Mac,
/// in the terminal or the editor, open or not, newest first. Tap one to read it and continue it from the phone.
/// The Prompts tab: what you typed, one row per project folder (prompts typed outside a project are "Unclassified");
/// tap one to open its session (asked 2026-12-18); ⋮ to read it whole, copy it or keep it as a note.
class PromptsScreen extends StatefulWidget {
  const PromptsScreen({super.key, required this.store});
  final Store store;
  @override
  State<PromptsScreen> createState() => _PromptsScreenState();
}

Widget _heading(BuildContext context, String text) => Padding(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
      child: Text(text, style: Theme.of(context).textTheme.titleSmall?.copyWith(color: Theme.of(context).colorScheme.primary)),
    );

String ago(String? iso) {
  final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  if (t == null) return '';
  final d = DateTime.now().difference(t);
  if (d.inMinutes < 1) return 'just now';
  if (d.inHours < 1) return '${d.inMinutes} min ago';
  if (d.inDays < 1) return '${d.inHours} h ago';
  if (d.inDays < 7) return '${d.inDays} d ago';
  return '${t.day}/${t.month}';
}

class _PromptsScreenState extends State<PromptsScreen> {
  String? error;
  @override
  void initState() {
    super.initState();
    widget.store.refreshPrompts().catchError((_) {});
    _sessions();
  }

  Future<void> _sessions() async {
    try {
      await widget.store.refreshSessions();
      if (mounted && error != null) setState(() => error = null);
    } catch (e) {
      if (mounted) setState(() => error = '$e');
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final store = widget.store;
          return DefaultTabController(
            length: 2,
            child: Scaffold(
              appBar: AppBar(
                title: const Text('Claude sessions'),
                actions: [ConnectionChip(store: store)],
                bottom: const TabBar(tabs: [Tab(text: 'Sessions'), Tab(text: 'Prompts')]),
              ),
              body: TabBarView(children: [_sessionList(context, store), _promptList(context, store)]),
            ),
          );
        },
      );

  Widget _sessionList(BuildContext context, Store store) {
    final ss = store.recentSessions;
    final open = {for (final l in store.liveSessions) l['id']: l};   // open on the Mac now, with what it's doing
    final theme = Theme.of(context);
    return RefreshIndicator(
      onRefresh: _sessions,
      child: ListView(padding: const EdgeInsets.only(bottom: 24), children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
          child: Text('Your Claude Code sessions on the Mac, in the terminal or the editor, newest first. '
              'Tap one to read it and continue it here.', style: theme.textTheme.bodySmall),
        ),
        if (ss == null && error == null) const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator())),
        if (error != null && ss == null) Padding(padding: const EdgeInsets.all(24), child: Text("Couldn't load the sessions: $error")),
        if (ss != null && ss.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('No Claude Code sessions on this Mac yet.')),
        for (final s in ss ?? const <Json>[]) _sessionTile(context, store, s, open[s['id']]),
      ]),
    );
  }

  Widget _sessionTile(BuildContext context, Store store, Json s, Json? live) {
    final theme = Theme.of(context);
    final active = liveActive(live);
    return ListTile(
      leading: Icon(s['where'] == 'Editor' ? Icons.code : Icons.terminal, color: live != null ? theme.colorScheme.primary : theme.colorScheme.outline),
      title: Text('${s['title'] ?? 'Claude Code session'}', maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text([projectLabel(s['project']), s['where'], active ? liveStatus(live!['status']) : ago(s['last_at'] as String?)].join(' · '),
            maxLines: 1, overflow: TextOverflow.ellipsis),
        if (s['last'] != null)
          Text('${s['last']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline)),
      ]),
      isThreeLine: s['last'] != null,
      trailing: active ? liveStatusIcon(context, live!['status']) : const Icon(Icons.chevron_right),
      onTap: () => Navigator.push(context,
              MaterialPageRoute(builder: (_) => LiveSessionScreen(store: store, id: s['id'] as String, title: s['title'] as String?)))
          .then((_) => _sessions()),
    );
  }

  Widget _promptList(BuildContext context, Store store) {
    final ps = store.promptProjects;
    return RefreshIndicator(
              onRefresh: store.refreshPrompts,
              child: ListView(padding: const EdgeInsets.only(bottom: 24), children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
                  child: Text('What you typed into Claude Code on your Mac, in the terminal or the editor. Tap one to open its session '
                      'and continue it here. Pasted text is left out.',
                      style: Theme.of(context).textTheme.bodySmall),
                ),
                if (store.recentPrompts.isNotEmpty) ...[
                  _heading(context, 'Recent'),
                  for (final p in store.recentPrompts.take(10)) PromptTile(store: store, project: p['project'] as String, prompt: p, showProject: true),
                  _heading(context, 'By project'),
                ],
                if (ps == null) const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator())),
                if (ps != null && ps.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('No Claude Code prompts on this Mac yet.')),
                for (final p in ps ?? const <Json>[])
                  ListTile(
                    leading: Icon(p['name'] == 'Unclassified' ? Icons.inbox_outlined : Icons.folder_outlined),
                    title: Text(p['name'] as String),
                    subtitle: Text('${p['count']} prompt${p['count'] == 1 ? '' : 's'} · last ${ago(p['last_at'] as String?)}'),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ProjectPromptsScreen(store: store, project: p['name'] as String))),
                  ),
              ]),
            );
  }
}

/// One project's prompts, newest first; tap one to read it whole, copy it, or keep it as a note.
class ProjectPromptsScreen extends StatefulWidget {
  const ProjectPromptsScreen({super.key, required this.store, required this.project});
  final Store store;
  final String project;
  @override
  State<ProjectPromptsScreen> createState() => _ProjectPromptsScreenState();
}

class _ProjectPromptsScreenState extends State<ProjectPromptsScreen> {
  List<Json>? _prompts;
  String? _error;
  String _seen = '';

  Future<void> _load() async {
    try {
      final p = await widget.store.promptsOf(widget.project);
      if (mounted) setState(() => _prompts = p);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          // A new prompt in this project on the Mac: load again.
          final row = widget.store.promptProjects?.where((p) => p['name'] == widget.project).firstOrNull;
          final key = '${row?['count']}';
          if (_seen != key) {
            if (_seen.isNotEmpty) Future.microtask(_load);
            _seen = key;
          }
          final ps = _prompts;
          return Scaffold(
            appBar: AppBar(title: Text(widget.project), actions: [ConnectionChip(store: widget.store)]),
            body: _error != null
                ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!))
                : ps == null
                    ? const Center(child: CircularProgressIndicator())
                    : ListView.separated(
                        itemCount: ps.length,
                        separatorBuilder: (_, _) => const Divider(height: 1),
                        itemBuilder: (context, i) => PromptTile(store: widget.store, project: widget.project, prompt: ps[i]),
                      ),
          );
        },
      );
}

/// A prompt in a list: tap to open its session (and continue it); ⋮ for the rest.
class PromptTile extends StatelessWidget {
  const PromptTile({super.key, required this.store, required this.project, required this.prompt, this.showProject = false});
  final Store store;
  final String project;
  final Json prompt;
  final bool showProject;

  @override
  Widget build(BuildContext context) {
    final session = prompt['session'] as String?;
    return ListTile(
      title: Text(prompt['text'] as String, maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Text([if (showProject) project, ago(prompt['at'] as String?)].join(' · ')),
      onTap: session == null
          ? () => showPrompt(context, store, project, prompt)
          : () => Navigator.push(context, MaterialPageRoute(builder: (_) => LiveSessionScreen(store: store, id: session))),
      trailing: IconButton(
        tooltip: 'Read it whole, copy it, keep it as a note',
        icon: const Icon(Icons.more_vert),
        onPressed: () => showPrompt(context, store, project, prompt),
      ),
    );
  }
}

/// One prompt, whole: open its session to continue it, copy it, or keep it as a note.
void showPrompt(BuildContext context, Store store, String project, Json p) => showModalBottomSheet(
        context: context,
        isScrollControlled: true,
        showDragHandle: true,
        builder: (ctx) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('$project · ${ago(p['at'] as String?)}', style: Theme.of(ctx).textTheme.labelLarge),
              const SizedBox(height: 8),
              ConstrainedBox(
                constraints: BoxConstraints(maxHeight: MediaQuery.of(ctx).size.height * 0.55),
                child: SingleChildScrollView(child: SelectableText(p['text'] as String)),
              ),
              const SizedBox(height: 12),
              Wrap(spacing: 8, children: [
                OutlinedButton.icon(
                  icon: const Icon(Icons.copy),
                  label: const Text('Copy'),
                  onPressed: () {
                    Clipboard.setData(ClipboardData(text: p['text'] as String));
                    Navigator.pop(ctx);
                    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied')));
                  },
                ),
                if (p['session'] != null)
                  FilledButton.icon(
                    icon: const Icon(Icons.forum_outlined),
                    label: const Text('Open and continue'),
                    onPressed: () {
                      Navigator.pop(ctx);
                      Navigator.push(context, MaterialPageRoute(builder: (_) => LiveSessionScreen(store: store, id: p['session'] as String)));
                    },
                  ),
                OutlinedButton.icon(
                  icon: const Icon(Icons.notes),
                  label: const Text('Keep as a note'),
                  onPressed: () async {
                    Navigator.pop(ctx);
                    final nav = Navigator.of(context);
                    await tellSent(context, store, store.addThought('$project: ${p['text']}'));
                    nav.push(MaterialPageRoute(builder: (_) => NotesScreen(store: store)));
                  },
                ),
              ]),
            ]),
          ),
        ),
      );
