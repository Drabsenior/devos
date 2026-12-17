// Unfinished work: what the Mac read from your recent Claude Code sessions, where each stands and what's next,
// with the folder's git state. Done, not now (a day), not work, or keep it as a note with its own reminders.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'busy.dart';
import 'ideas_screen.dart' show projectLabel;
import 'live_screen.dart' show LiveSessionScreen;
import 'note_screen.dart' show showNote;
import 'screens.dart' show HomeButton;
import 'prompts_screen.dart' show ago;
import 'store.dart';

const _states = {
  'question': ('Asked', Icons.help_outline),
  'planned': ('Planned', Icons.event_note_outlined),
  'in_progress': ('Half done', Icons.timelapse),
  'built': ('Built, not shipped', Icons.inventory_2_outlined),
  'blocked': ('Blocked', Icons.block),
};
String workState(Json w) => _states[w['state']]?.$1 ?? '${w['state']}';
IconData workIcon(Json w) => _states[w['state']]?.$2 ?? Icons.pending_outlined;

/// "main · 2 uncommitted · 3 not pushed", or null when the folder couldn't be read.
String? gitLine(Json w) {
  final g = w['git'] as Json?;
  if (g == null) return null;
  final changed = (g['changed'] as num?)?.toInt() ?? 0, ahead = (g['ahead'] as num?)?.toInt() ?? 0;
  return [
    if (g['branch'] != null) '${g['branch']}',
    if (changed > 0) '$changed uncommitted',
    if (g['upstream'] != true) 'never pushed' else if (ahead > 0) '$ahead not pushed' else 'pushed',
  ].join(' · ');
}

/// One row: what the work is, its state and project, and how long ago.
class WorkRow extends StatelessWidget {
  const WorkRow({super.key, required this.store, required this.item, this.showProject = true});
  final Store store;
  final Json item;
  final bool showProject;

  @override
  Widget build(BuildContext context) => Card(
        margin: const EdgeInsets.only(bottom: 8),
        child: ListTile(
          leading: Icon(workIcon(item), color: Theme.of(context).colorScheme.primary),
          title: Text('${item['title']}', maxLines: 2, overflow: TextOverflow.ellipsis),
          subtitle: Text(
            [if (showProject) projectLabel(item['project']), workState(item), ago(item['last_at'] as String?)].join(' · '),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => showWork(context, store, item),
        ),
      );
}

/// Where it stands, what's next, the git state, and what to do with it.
Future<void> showWork(BuildContext context, Store store, Json w) => showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) {
        final theme = Theme.of(c);
        final git = gitLine(w);
        Future<void> act(String action, String done) async {
          try {
            final noteId = await store.actOnWork(w['id'] as String, action);
            if (!c.mounted) return;
            Navigator.pop(c);
            ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(done)));
            if (noteId != null && context.mounted) showNote(context, store, noteId);
          } catch (e) {
            if (c.mounted) ScaffoldMessenger.of(c).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
          }
        }

        return SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('${w['title']}', style: theme.textTheme.titleLarge),
              const SizedBox(height: 4),
              Text('${projectLabel(w['project'])} · ${workState(w)} · ${ago(w['last_at'] as String?)}', style: theme.textTheme.bodySmall),
              const SizedBox(height: 16),
              Text('Where it stands', style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
              const SizedBox(height: 4),
              Text('${w['where']}'),
              const SizedBox(height: 12),
              Text('Next', style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
              const SizedBox(height: 4),
              Text('${w['next']}'),
              const SizedBox(height: 12),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.folder_outlined),
                title: Text('${w['folder']}'),
                subtitle: Text(git ?? 'Git state not available'),
              ),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.terminal),
                title: const Text('Pick it up on the Mac'),
                subtitle: Text('${w['resume']}', style: const TextStyle(fontFamily: 'monospace', fontSize: 12)),
                trailing: const Icon(Icons.copy, size: 20),
                onTap: () {
                  Clipboard.setData(ClipboardData(text: w['resume'] as String));
                  ScaffoldMessenger.of(c).showSnackBar(const SnackBar(content: Text('Copied')));
                },
              ),
              if (w['session_id'] != null)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.play_circle_outline),
                  title: const Text('Continue it from the phone'),
                  subtitle: const Text('See the session, then type or talk to carry on'),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () {
                    Navigator.pop(c);
                    Navigator.push(context, MaterialPageRoute(builder: (_) => LiveSessionScreen(store: store, id: w['session_id'] as String, title: w['title'] as String?)));
                  },
                ),
              const SizedBox(height: 8),
              BusyButton(
                onPressed: () => act('note', 'Kept as a note: it reminds you until it\'s done'),
                icon: Icons.note_add_outlined,
                label: const Text('Keep as a note'),
              ),
              const SizedBox(height: 8),
              Wrap(spacing: 8, runSpacing: 8, children: [
                BusyButton.outlined(onPressed: () => act('snooze', 'Back tomorrow'), label: const Text('Not now')),
                BusyButton.outlined(onPressed: () => act('done', 'Marked done'), label: const Text('Done')),
                BusyButton.text(onPressed: () => act('dismiss', 'Won\'t show again'), label: const Text('Not work')),
              ]),
            ]),
          ),
        );
      },
    );

/// Every unfinished piece of work, by project, most recent project first.
class WorkScreen extends StatefulWidget {
  const WorkScreen({super.key, required this.store});
  final Store store;
  @override
  State<WorkScreen> createState() => _WorkScreenState();
}

class _WorkScreenState extends State<WorkScreen> {
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      await widget.store.refreshWork();
      if (mounted) setState(() => _error = null);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final byProject = <String, List<Json>>{};
          for (final w in widget.store.work) {
            byProject.putIfAbsent(w['project'] as String, () => []).add(w);
          }
          return Scaffold(
            appBar: AppBar(title: const Text('Unfinished work'), actions: const [HomeButton()]),
            body: RefreshIndicator(
              onRefresh: _load,
              child: ListView(padding: const EdgeInsets.fromLTRB(12, 4, 12, 40), children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(4, 4, 4, 8),
                  child: Text('From your Claude Code sessions on the Mac in the last week. Reminded once a day.',
                      style: theme.textTheme.bodySmall),
                ),
                if (_error != null) Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
                if (widget.store.work.isEmpty && _error == null)
                  const Card(child: Padding(padding: EdgeInsets.all(20), child: Text('Nothing unfinished right now.'))),
                for (final e in byProject.entries) ...[
                  Padding(
                    padding: const EdgeInsets.fromLTRB(4, 16, 4, 6),
                    child: Text('${projectLabel(e.key)} · ${e.value.length}',
                        style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
                  ),
                  for (final w in e.value) WorkRow(store: widget.store, item: w, showProject: false),
                ],
              ]),
            ),
          );
        },
      );
}
