// Reminders (asked 2026-12-24: "a separate reminder place where I can put those"): anything you don't want to forget,
// on its own page, in no project. Type it, give it a date if it has one, tick it when done. Under them, what's dated in
// your work (threads and notes), so this is the one page to look at.
import 'package:flutter/material.dart';

import 'busy.dart';
import 'checked.dart' show CheckCard, CheckLine, closedByCheck;
import 'due_screen.dart';
import 'ideas_screen.dart' show addedLabel, addedText, byRecent;
import 'inbox_screen.dart' show showError;
import 'phone_notes.dart' show WaitingLines, closeSheet, tellSent;
import 'send_key.dart';
import 'files.dart';
import 'store.dart';

/// How often one comes back, by the note's urgency (ideas.ts).
const _often = {'today': 'Daily', 'week': 'Every 2 days', 'month': 'Weekly', 'someday': 'Monthly'};

class RemindersScreen extends StatefulWidget {
  const RemindersScreen({super.key, required this.store});
  final Store store;
  @override
  State<RemindersScreen> createState() => _RemindersScreenState();
}

class _RemindersScreenState extends State<RemindersScreen> {
  late final _text = widget.store.draftText('reminder');   // kept as you type
  String? _due;

  @override
  void initState() {
    super.initState();
    widget.store.refreshDue().catchError((_) {});
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _try(Future<void> Function() f) async {
    try {
      await f();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _add() async {
    final text = _text.all.trim();
    if (text.isEmpty) return;
    await _try(() async {
      widget.store.addReminder(text, due: _due);   // saved on this phone; shown under the box until the Mac has it
      _text.done();
      setState(() => _due = null);
    });
  }

  Future<void> _tick(Json r, bool done) async {
    final messenger = ScaffoldMessenger.of(context);
    await _try(() async {
      await widget.store.updateIdea(r['id'] as String, {'status': done ? 'deployed' : 'idea'});
      if (!done) return;
      messenger.hideCurrentSnackBar();
      messenger.showSnackBar(SnackBar(
        content: const Text('Done'),
        action: SnackBarAction(label: 'Undo', onPressed: () => widget.store.updateIdea(r['id'] as String, {'status': 'idea'})),
      ));
    });
  }

  void _open(Json r) => showModalBottomSheet(
        context: context,
        isScrollControlled: true,
        showDragHandle: true,
        builder: (_) => _ReminderSheet(store: widget.store, id: r['id'] as String),
      );

  Widget _row(Json r, {bool done = false}) {
    final theme = Theme.of(context);
    final due = r['due_at'] as String?;
    final days = due == null ? null : daysUntil(due);
    return ListTile(
      key: ValueKey(r['id']),
      contentPadding: EdgeInsets.zero,
      leading: Checkbox(value: done, onChanged: (v) => _tick(r, v == true)),
      title: Text('${r['title']}', maxLines: 3, overflow: TextOverflow.ellipsis,
          style: done ? const TextStyle(decoration: TextDecoration.lineThrough) : null),
      subtitle: done && r['done_why'] == null && closedByCheck(r)
          ? CheckLine(r)
          : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(
                [
                  // A done one no longer says when it's due or how often it comes back.
                  [
                    if (!done && due != null) '${dueDay(due)} · ${dueWhen(days!).toLowerCase()}',
                    if (!done) _often[r['urgency']] ?? '',
                    addedText(r['created_at'] as String?),
                  ].where((s) => s.isNotEmpty).join(' · '),
                  if (done && r['done_why'] != null) 'Found done in the code: ${r['done_why']}',
                ].where((s) => s.isNotEmpty).join('\n'),
                style: theme.textTheme.bodySmall?.copyWith(color: done || days == null ? null : dueColor(days)),
              ),
              if (!done) CheckLine(r),
            ]),
      onTap: () => _open(r),
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final store = widget.store, theme = Theme.of(context);
          final all = store.reminders.values.toList();
          final open = all.where((r) => !const {'deployed', 'done', 'dropped'}.contains(r['status'])).toList()
            // Dated first, soonest on top; then the rest, newest first.
            ..sort((a, b) {
              final x = a['due_at'] as String?, y = b['due_at'] as String?;
              if (x != null && y != null) return x.compareTo(y);
              if (x != null || y != null) return x != null ? -1 : 1;
              return '${b['created_at']}'.compareTo('${a['created_at']}');
            });
          final done = all.where((r) => const {'deployed', 'done'}.contains(r['status'])).toList()..sort(byRecent);
          final found = done.where((r) => r['done_why'] != null).length;
          final foundInWork = (store.due?['checked'] as List? ?? const []).cast<Json>().where((i) => i['kind'] != 'reminder').length;
          final work = (store.due?['items'] as List? ?? const [])
              .cast<Json>()
              .where((i) => i['kind'] != 'reminder' && i['source'] != 'activity' && (i['days'] as num) <= 14)
              .toList();
          Widget header(String t) => Padding(
                padding: const EdgeInsets.only(top: 16, bottom: 2),
                child: Text(t, style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
              );
          return Scaffold(
            appBar: AppBar(title: const Text('Reminders')),
            body: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 32), children: [
              SendKey(onSend: _add, child: WithFiles(store: store, box: _text, child: TextField(
                controller: _text,
                minLines: 1,
                maxLines: 4,
                textInputAction: writingAction(TextInputAction.done),
                onSubmitted: (_) => _add(),
                decoration: InputDecoration(
                  labelText: 'Remind me to…',
                  border: const OutlineInputBorder(),
                  suffixIcon: Row(mainAxisSize: MainAxisSize.min, children: [
                    AttachButton(store: store, box: _text),
                    IconButton(tooltip: 'Add reminder', icon: const Icon(Icons.add), onPressed: _add),
                  ]),
                ),
              ))),
              WaitingLines(store: store, to: 'reminder'),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  icon: const Icon(Icons.event, size: 18),
                  label: Text(_due == null ? 'Add a date' : 'Due ${dueDay(_due)}'),
                  onPressed: () async {
                    final d = await pickDueDate(context, _due);
                    if (d != null && mounted) setState(() => _due = d);
                  },
                ),
              ),
              if (open.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('Nothing to remember right now.', textAlign: TextAlign.center)),
              for (final r in open) _row(r),
              if (work.isNotEmpty) ...[
                header('From your work · next two weeks'),
                for (final i in work) DueRow(store: store, item: i),
              ],
              if (foundInWork > 0)
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    icon: const Icon(Icons.check_circle_outline, size: 18),
                    label: Text('$foundInWork found done in the code: see why'),
                    onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => DueScreen(store: store))),
                  ),
                ),
              if (done.isNotEmpty)
                Theme(
                  data: theme.copyWith(dividerColor: Colors.transparent),
                  child: ExpansionTile(
                    tilePadding: EdgeInsets.zero,
                    title: Text('Done (${done.length})${found > 0 ? ' · $found found in the code' : ''}'),
                    children: [for (final r in done) _row(r, done: true)],
                  ),
                ),
            ]),
          );
        },
      );
}

/// One reminder: its words, how often it comes back, its date, and Delete.
class _ReminderSheet extends StatefulWidget {
  const _ReminderSheet({required this.store, required this.id});
  final Store store;
  final String id;
  @override
  State<_ReminderSheet> createState() => _ReminderSheetState();
}

class _ReminderSheetState extends State<_ReminderSheet> {
  late final _text = widget.store.draftText('edit:${widget.id}', original: '${widget.store.reminders[widget.id]?['text'] ?? ''}');

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final store = widget.store, r = store.reminders[widget.id];
          if (r == null) return const SizedBox.shrink();
          final due = r['due_at'] as String?;
          final insets = MediaQuery.of(context);
          final bottom = insets.viewInsets.bottom > insets.viewPadding.bottom ? insets.viewInsets.bottom : insets.viewPadding.bottom;
          Future<void> change(Json c) async {
            try {
              await store.updateIdea(widget.id, c);
            } catch (e) {
              if (context.mounted) showError(context, e);
            }
          }

          Future<void> save() async {
            final t = _text.all.trim();
            if (t.isNotEmpty && _text.changed) {
              final s = store.editNote(r, title: plainFiles(t).split('\n').first, text: t);
              _text.done();
              await tellSent(context, store, s);
            }
            if (context.mounted) closeSheet(context);
          }

          return SingleChildScrollView(
            padding: EdgeInsets.fromLTRB(16, 0, 16, 16 + bottom),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              SendKey(
                onSend: save,
                child: WithFiles(
                  store: store,
                  box: _text,
                  child: TextField(controller: _text, minLines: 2, maxLines: 8, decoration: InputDecoration(border: const OutlineInputBorder(), suffixIcon: AttachButton(store: store, box: _text))),
                ),
              ),
              if (r['created_at'] != null)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text('Added ${addedLabel(r['created_at'] as String?)}', style: Theme.of(context).textTheme.bodySmall),
                ),
              CheckCard(store: store, kind: 'note', item: r),
              const SizedBox(height: 12),
              Wrap(spacing: 6, children: [
                for (final e in _often.entries)
                  ChoiceChip(label: Text(e.value), selected: r['urgency'] == e.key, onSelected: (_) => change({'urgency': e.key})),
              ]),
              Wrap(children: [
                TextButton.icon(
                  icon: const Icon(Icons.event, size: 18),
                  label: Text(due == null ? 'Add a date' : 'Due ${dueDay(due)}'),
                  onPressed: () async {
                    final d = await pickDueDate(context, due);
                    if (d != null) await change({'due_at': d});
                  },
                ),
                if (due != null) TextButton(onPressed: () => change({'due_at': null}), child: const Text('No date')),
              ]),
              const SizedBox(height: 8),
              Row(children: [
                BusyButton.text(
                  onPressed: () async {
                    final nav = Navigator.of(context);
                    await store.deleteIdea(widget.id);
                    nav.pop();
                  },
                  label: const Text('Delete'),
                ),
                const Spacer(),
                BusyButton(onPressed: save, label: const Text('Save')),
              ]),
            ]),
          );
        },
      );
}
