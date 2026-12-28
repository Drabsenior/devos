// Git on a project's page (2026-12-23: "we can't check git status from the project"): the branch, what isn't committed,
// what isn't pushed. Where DevOS can't read it, it says where the code is, why, and what to do. Read-only.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'busy.dart';
import 'look.dart';
import 'store.dart' show Json;

class GitCard extends StatefulWidget {
  const GitCard({super.key, required this.load, required this.onLink});
  final Future<Json> Function() load;

  /// Link the project to the folder DevOS found for it.
  final Future<void> Function(String folder) onLink;

  @override
  State<GitCard> createState() => _GitCardState();
}

class _GitCardState extends State<GitCard> {
  Json? _g;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final g = await widget.load();
      if (mounted) setState(() => (_g = g, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), g = _g, git = g?['git'] as Json?, why = g?['why'] as String?;
    Widget card(List<Widget> children) => Card(
        margin: spaced(context, const EdgeInsets.only(top: 12)), clipBehavior: Clip.antiAlias, child: Column(mainAxisSize: MainAxisSize.min, children: children));
    if (g == null) {
      return card([
        ListTile(
          leading: const Icon(Icons.commit),
          title: Text(_error == null ? 'Reading git…' : "Couldn't read git"),
          subtitle: _error == null ? null : Text(_error!),
          trailing: _error == null ? null : IconButton(tooltip: 'Try again', icon: const Icon(Icons.refresh), onPressed: _load),
        ),
      ]);
    }
    if (git == null && why == null) return const SizedBox.shrink();   // DevOS has no idea where its code is: the folder row asks
    return card([
      if (git != null) _status(theme, git),
      if (why != null) _obstacle(theme, g, why),
    ]);
  }

  Widget _status(ThemeData theme, Json git) {
    final changed = git['changed'] as int, unpushed = git['unpushed_total'] as int, behind = git['behind'] as int, stashes = git['stashes'] as int;
    final remote = git['remote'] == true, files = List<String>.from(git['files'] as List), commits = List<Json>.from(git['unpushed'] as List);
    Widget heading(String t) => Padding(padding: const EdgeInsets.only(top: 12, bottom: 4), child: Text(t, style: theme.textTheme.labelLarge));
    Widget more(int total, int shown) => total > shown ? Text('…and ${total - shown} more', style: theme.textTheme.bodySmall) : const SizedBox.shrink();
    return Theme(
      data: theme.copyWith(dividerColor: Colors.transparent),
      child: ExpansionTile(
        leading: const Icon(Icons.commit),
        title: Text([
          changed == 0 ? 'Nothing uncommitted' : '$changed uncommitted',
          !remote ? 'never pushed (no remote)' : unpushed == 0 ? 'all pushed' : '$unpushed not pushed',
        ].join(' · ')),
        subtitle: Text(['On ${git['branch'] ?? 'no branch'}', if (git['last_commit'] != null) 'last commit ${git['last_commit']}'].join(' · '),
            maxLines: 2, overflow: TextOverflow.ellipsis),
        childrenPadding: const EdgeInsets.fromLTRB(16, 0, 8, 8),
        expandedCrossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (files.isNotEmpty) heading('Uncommitted'),
          for (final f in files) Text(f, style: theme.textTheme.bodySmall?.copyWith(fontFamily: 'monospace')),
          more(changed, files.length),
          if (remote && commits.isNotEmpty) heading('Not pushed'),
          if (remote)
            for (final c in commits)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('${c['subject']}', style: theme.textTheme.bodyMedium),
                  Text('${c['branch']} · ${c['when']}', style: theme.textTheme.bodySmall),
                ]),
              ),
          if (remote) more(unpushed, commits.length),
          Row(children: [
            Expanded(
              child: Text(
                [if (behind > 0) '$behind behind its remote', if (stashes > 0) '$stashes stash${stashes == 1 ? '' : 'es'}', if (remote) 'pushed as of the last fetch'].join(' · '),
                style: theme.textTheme.bodySmall,
              ),
            ),
            IconButton(tooltip: 'Read it again', icon: const Icon(Icons.refresh), onPressed: _load),
          ]),
        ],
      ),
    );
  }

  Widget _obstacle(ThemeData theme, Json g, String why) {
    final fix = g['fix'] as String?, folder = g['folder'] as String;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 8, 12),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(Icons.info_outline, color: theme.colorScheme.onSurfaceVariant),
        const SizedBox(width: 16),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(why, style: theme.textTheme.bodyMedium),
            if (fix != null)
              Row(children: [
                Expanded(child: Text(fix, style: theme.textTheme.bodySmall?.copyWith(fontFamily: 'monospace'))),
                IconButton(
                  tooltip: 'Copy the command',
                  icon: const Icon(Icons.copy, size: 18),
                  onPressed: () async {
                    await Clipboard.setData(ClipboardData(text: fix));
                    if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied. Run it in the Mac\'s own Terminal.')));
                  },
                ),
              ])
            else if (g['linked'] != true)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: BusyButton.tonal(onPressed: () => widget.onLink(folder), icon: Icons.link, label: Text('Link $folder')),
              ),
          ]),
        ),
      ]),
    );
  }
}
