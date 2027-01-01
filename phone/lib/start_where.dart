// Where a thought starts (asked 2026-12-25: "an app version of the agent portal" was started inside the portal itself).
// When DevOS isn't sure of the project, or the thought reads like an app of its own, Start asks first: a new project
// (based on an existing one, read as its reference), the project DevOS guessed, or another.
import 'package:flutter/material.dart';

import 'folder_browser.dart';
import 'ideas_screen.dart' show projectLabel;
import 'screens.dart' show WhereChoice;
import 'send_key.dart';
import 'store.dart';

/// Under this DevOS asks instead of using its guess (the Mac's SURE, ADR 0012).
const _sure = 0.7;

String newNameOf(Json? s) => s?['new_name'] as String? ?? '';
String basedOnOf(Json? s) => s?['based_on'] as String? ?? '';

/// The router's suggestion doesn't settle where this starts.
bool unsureWhere(Json? s) => s == null || newNameOf(s).isNotEmpty || ((s['confidence'] as num?) ?? 0) < _sure;

/// "New project based on agent-portal"
String newProjectLabel(Json? s) => basedOnOf(s).isEmpty ? 'New project' : 'New project based on ${projectLabel(basedOnOf(s))}';

/// Ask where to start: {action: start, project} or {action: new_project, project, based_on?}. Null: they closed it.
/// [where]: also offer Your folder / Own copy (a note always starts in its own copy).
Future<Json?> askWhere(BuildContext context, Store store, {String? guess, String newName = '', String basedOn = '', bool where = true}) {
  final known = guess != null && store.projects.contains(guess);
  return showDialog<Json>(
    context: context,
    builder: (ctx) => StatefulBuilder(builder: (ctx, set) {
      Widget project(String p, {String? sub}) => ListTile(
            leading: const Icon(Icons.folder_outlined),
            title: Text(projectLabel(p)),
            subtitle: sub == null ? null : Text(sub),
            onTap: () => Navigator.pop(ctx, {'action': 'start', 'project': p}),
          );
      return AlertDialog(
        title: const Text('Where should this start?'),
        contentPadding: const EdgeInsets.fromLTRB(8, 12, 8, 0),
        content: SizedBox(
          width: 420,
          child: ListView(shrinkWrap: true, children: [
            ListTile(
              leading: Icon(Icons.create_new_folder_outlined, color: Theme.of(ctx).colorScheme.primary),
              title: Text(newName.isEmpty ? 'New project…' : 'New project: $newName'),
              subtitle: Text(basedOn.isEmpty ? 'Its own folder and code' : 'Its own code, with ${projectLabel(basedOn)} as the reference'),
              onTap: () async {
                final c = await askNewProject(ctx, store, name: newName, basedOn: basedOn);
                if (c != null && ctx.mounted) Navigator.pop(ctx, c);
              },
            ),
            if (known) project(guess, sub: "DevOS's guess: work inside this project"),
            FolderTile(onTap: () async {
              final n = await pickFolder(ctx, store, needsCode: true);
              if (n != null && ctx.mounted) Navigator.pop(ctx, {'action': 'start', 'project': n});
            }),
            const Divider(),
            if (where) Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 8), child: WhereChoice(onChanged: () => set(() {}))),
            for (final p in store.projects) if (p != guess) project(p),
          ]),
        ),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel'))],
      );
    }),
  );
}

/// Another session is working in the project's folder (2026-12-28: it only said so, and the task went nowhere). True: start
/// this one in its own copy, beside it.
Future<bool> offerCopy(BuildContext context) async =>
    await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Your folder is busy'),
        content: const Text('Another session is working in this project\'s folder. This one can run beside it in its own copy, on its own branch: you review and merge it when it\'s done.\n\n'
            "The copy starts from your last commit, without changes that aren't committed yet."),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Not now')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Start in its own copy')),
        ],
      ),
    ) ==
    true;

/// Do what was picked for a thought; when your folder is busy, offer its own copy. False: they said not now.
Future<bool> actOrCopy(BuildContext context, Store store, String id, Json choice) async {
  try {
    await store.actOnThought(id, choice);
  } on FolderBusy {
    if (!context.mounted) rethrow;
    if (!await offerCopy(context)) return false;
    await store.actOnThought(id, {...choice, 'where': 'copy'});
  }
  return true;
}

/// Name a new project and pick the one it's based on, if any.
Future<Json?> askNewProject(BuildContext context, Store store, {String name = '', String basedOn = ''}) =>
    showDialog<Json>(context: context, builder: (_) => _NewProject(store: store, name: name, basedOn: basedOn));

class _NewProject extends StatefulWidget {
  const _NewProject({required this.store, required this.name, required this.basedOn});
  final Store store;
  final String name, basedOn;

  @override
  State<_NewProject> createState() => _NewProjectState();
}

class _NewProjectState extends State<_NewProject> {
  late final _name = TextEditingController(text: widget.name);
  late String _from = widget.store.projects.contains(widget.basedOn) ? widget.basedOn : '';

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final name = _name.text.trim();
    final taken = widget.store.projects.contains(name);
    final ok = !taken && RegExp(r'^[a-z0-9][a-z0-9-]{1,39}$').hasMatch(name);
    void create() => Navigator.pop(context, {'action': 'new_project', 'project': name, if (_from.isNotEmpty) 'based_on': _from});
    return SendKey(onSend: ok ? create : null, child: AlertDialog(
      title: const Text('New project'),
      content: SingleChildScrollView(
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          TextField(
            controller: _name,
            autocorrect: false,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(
              labelText: 'Name',
              helperText: 'Lowercase letters, digits and dashes',
              errorText: taken ? 'You already have this project' : null,
            ),
          ),
          const SizedBox(height: 16),
          DropdownButtonFormField<String>(
            isExpanded: true,
            initialValue: _from,
            decoration: const InputDecoration(labelText: 'Based on', helperText: 'Claude reads it as the reference and leaves it unchanged', helperMaxLines: 2),
            items: [
              const DropdownMenuItem(value: '', child: Text('Nothing')),
              for (final p in widget.store.projects) DropdownMenuItem(value: p, child: Text(projectLabel(p), overflow: TextOverflow.ellipsis)),
            ],
            onChanged: (v) => setState(() => _from = v ?? ''),
          ),
        ]),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          onPressed: ok ? create : null,
          child: const Text('Create and start'),
        ),
      ],
    ));
  }
}
