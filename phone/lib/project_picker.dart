// Move a note or a thread to the project it belongs to: tap the project name at the top, pick from the list.
// Many projects have similar names (taxi-pay-…), so each shows its folder, and a search box narrows them.
import 'package:flutter/material.dart';

import 'folder_browser.dart';
import 'ideas_screen.dart' show projectLabel, general;
import 'look.dart';
import 'store.dart';

/// The project name, with a ▾ saying it can be changed. Tapping it calls [onTap].
class ProjectButton extends StatelessWidget {
  const ProjectButton({super.key, required this.label, required this.onTap, this.style, this.after = ''});
  final String label;
  final String after;   // small, after the name: "(guessed)"
  final VoidCallback? onTap;
  final TextStyle? style;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: '$label$after. Change project',
      excludeSemantics: true,
      child: InkWell(
        borderRadius: rounded(context, 8),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Flexible(
                child: Text.rich(
                    TextSpan(text: label, children: [if (after.isNotEmpty) TextSpan(text: after, style: Theme.of(context).textTheme.bodySmall)]),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: style)),
            Icon(Icons.arrow_drop_down, size: (style?.fontSize ?? 20) + 4, color: style?.color),
          ]),
        ),
      ),
    );
  }
}

/// Every project, to move something to. [more] adds names only known from elsewhere (threads from a folder that
/// isn't a project yet); [only] lists just these (a build goes where tasks can work). Returns the one picked, or null.
Future<String?> pickProject(BuildContext context, Store store, {required String current, Iterable<String> more = const [], Iterable<String>? only, String title = 'Move to project', bool tasks = false}) =>
    showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _ProjectPicker(store: store, current: current, more: more.toSet(), only: only?.toSet(), title: title, tasks: tasks),
    );

class _ProjectPicker extends StatefulWidget {
  const _ProjectPicker({required this.store, required this.current, required this.more, required this.title, required this.tasks, this.only});
  final String title;
  final bool tasks;   // what moves is a task: a folder picked for it must be one tasks can work in
  final Store store;
  final String current;
  final Set<String> more;
  final Set<String>? only;
  @override
  State<_ProjectPicker> createState() => _ProjectPickerState();
}

class _ProjectPickerState extends State<_ProjectPicker> {
  String _q = '';
  /// The Mac's full list (projects only known from your Claude sessions included); until it arrives, the ones the phone has.
  List<Json>? _all;

  @override
  void initState() {
    super.initState();
    widget.store.projectsToPick().then((l) {
      if (mounted) setState(() => _all = l);
    }).catchError((Object _) {});
  }

  static String _bare(String s) => s.toLowerCase().replaceAll(RegExp(r'[\s_.-]+'), '');
  static String _home(String f) => f.replaceFirst(RegExp(r'^/Users/[^/]+'), '~');

  /// The projects you used lately, newest first: notes changed and tasks started.
  List<String> _recent(Set<String> names) {
    final at = <String, String>{};
    void seen(Object? p, Object? when) {
      if (p is! String || when is! String || p == general || !names.contains(p)) return;
      if ((at[p] ?? '').compareTo(when) < 0) at[p] = when;
    }
    for (final i in widget.store.ideas.values) {
      seen(i['project'], i['updated_at']);
    }
    for (final t in widget.store.tasks.values) {
      seen(t['project'], t['created_at']);
    }
    for (final t in widget.store.threads) {
      seen(t['project'], t['last_at']);
    }
    return (at.keys.toList()..sort((a, b) => at[b]!.compareTo(at[a]!))).take(5).toList();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final details = <String, Json>{
      for (final p in widget.store.projectDetails) p['name'] as String: {'folder': p['folder'], 'kind': p['folder'] != null ? 'linked' : 'ideas', 'more': 0},
      for (final p in _all ?? const <Json>[]) p['name'] as String: p,
    };
    final names = widget.only ?? {...details.keys, ...widget.more, general};
    final q = _bare(_q);
    bool match(String n) => q.isEmpty || _bare(n).contains(q) || _bare(projectLabel(n)).contains(q) || _bare((details[n]?['folder'] as String?) ?? '').contains(q);
    final recent = q.isEmpty ? _recent(names) : <String>[];
    final rest = names.where((n) => match(n) && !recent.contains(n)).toList()
      ..sort((a, b) => a == general ? 1 : b == general ? -1 : a.compareTo(b));

    Widget tile(String n) {
      final d = details[n];
      final folder = d?['folder'] as String?;
      final kind = n == general ? 'general' : d?['kind'] as String? ?? (folder != null ? 'linked' : 'ideas');
      final more = (d?['more'] as num?)?.toInt() ?? 0;
      final mine = n == widget.current;
      final where = switch (kind) {
        'general' => 'No particular project',
        'sessions' => '${_home(folder ?? '')}${more > 0 ? ' and $more more' : ''} · from your Claude sessions',
        _ => folder != null ? _home(folder) : 'Ideas only, no folder',
      };
      return ListTile(
        dense: true,
        leading: Icon(switch (kind) { 'general' => Icons.inbox_outlined, 'sessions' => Icons.terminal, 'linked' => Icons.folder_outlined, _ => Icons.lightbulb_outline }),
        title: Text(projectLabel(n), style: mine ? TextStyle(color: theme.colorScheme.primary, fontWeight: FontWeight.w600) : null),
        subtitle: Text(where, maxLines: 2, overflow: TextOverflow.ellipsis),
        trailing: mine ? Icon(Icons.check, color: theme.colorScheme.primary) : null,
        onTap: () => Navigator.pop(context, mine ? null : n),
      );
    }

    Widget head(String s) => Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
          child: Text(s, style: theme.textTheme.labelLarge?.copyWith(color: theme.colorScheme.primary)),
        );

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.85,
      maxChildSize: 0.95,
      builder: (context, scroll) => Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(widget.title, style: theme.textTheme.titleLarge),
            const SizedBox(height: 8),
            TextField(
              autofocus: false,
              decoration: const InputDecoration(isDense: true, prefixIcon: Icon(Icons.search), hintText: 'Search projects or folders', border: OutlineInputBorder()),
              onChanged: (v) => setState(() => _q = v),
            ),
          ]),
        ),
        Expanded(
          child: ListView(controller: scroll, children: [
            if (q.isEmpty)
              FolderTile(onTap: () async {
                final n = await pickFolder(context, widget.store, needsCode: widget.tasks);
                if (n != null && context.mounted) Navigator.pop(context, n == widget.current ? null : n);
              }),
            if (recent.isNotEmpty) ...[head('Lately'), for (final n in recent) tile(n), head('All projects')],
            for (final n in rest) tile(n),
            if (rest.isEmpty && recent.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(widget.only == null || widget.title != 'Move to project' ? 'No project matches.' : 'No project matches. Only projects with "Tasks can work here" on are listed: turn it on from the project\'s page.')),
          ]),
        ),
      ]),
    );
  }
}
