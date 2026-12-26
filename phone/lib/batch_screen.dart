// Notes built overnight as one batch (asked 2026-12-26: "an option where [it] asks me for clarification beforehand about …
// each of my notes before I start … and all of them would be finished when I get up"; ADR 0021). Pick notes on the Notes
// page; DevOS reads them and asks what only you can answer; you answer everything here in one sitting; "Start batch"
// builds them while you sleep; in the morning this page is the report. Companion side: batch.ts.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:record/record.dart';

import 'busy.dart';
import 'ideas_screen.dart' show NotesScreen, general, projectLabel;
import 'inbox_screen.dart' show kMemoConfig, showError;
import 'note_screen.dart' show showNote;
import 'project_picker.dart' show pickProject;
import 'project_screen.dart' show showProject;
import 'screens.dart' show ConnectionChip, TaskScreen;
import 'store.dart';

// ---- In a few words, for Home and the menu ----

const _asleep = {'running', 'queued', 'waiting_on'};
int _n(Json batch, bool Function(Json) f) => batchNotes(batch).where(f).length;
String _s(int n, String one, [String? many]) => '$n ${n == 1 ? one : many ?? '${one}s'}';

/// Questions of a note without an answer yet (nor one picked here and not sent).
int unanswered(Store store, Json note) => (note['questions'] as List).cast<Json>().where((q) => !_has(store, note, q)).length;
bool _has(Store store, Json note, Json q) {
  final a = answerOf(store, note, q);
  return a != null && (a['skipped'] == true || (a['picked'] as List).isNotEmpty || '${a['text']}'.trim().isNotEmpty);
}

/// The answer as it stands on this phone: what was picked and not sent yet, else what the Mac has.
Json? answerOf(Store store, Json note, Json q) => store.batchDrafts[store.batchKey(note['id'] as String, q)] ?? q['answer'] as Json?;

/// "4 done · 2 need you · 1 failed"
String batchCounts(Json b) => [
      for (final (states, one, many) in const [
        ({'done', 'merged'}, 'done', 'done'),
        ({'needs_you'}, 'needs you', 'need you'),
        ({'failed'}, 'failed', 'failed'),
        ({'running'}, 'building', 'building'),
        ({'waiting_on'}, 'paused', 'paused'),
        ({'queued'}, 'waiting', 'waiting'),
        ({'stopped', 'discarded'}, 'stopped', 'stopped'),
        ({'not_started'}, 'not started', 'not started'),
      ])
        if (_n(b, (n) => states.contains(n['state'])) case final c when c > 0) '$c ${c == 1 ? one : many}',
    ].join(' · ');

String batchLine(Json b) => switch (b['status']) {
      'draft' => _n(b, (n) => const {'waiting', 'reading'}.contains(n['state'])) > 0
          ? 'Reading ${_s(batchNotes(b).length, 'note')} for questions'
          : 'Ready to answer and start: ${_s(batchNotes(b).length, 'note')}',
      'running' => batchCounts(b),
      _ => 'Ended ${_clock(b['ended_at'])} · ${batchCounts(b)}',
    };

/// The builds of a running batch have their own card; one that waits for you is still shown like any other.
bool inRunningBatch(Store store, String taskId) =>
    store.batch?['status'] == 'running' && batchNotes(store.batch).any((n) => n['task_id'] == taskId && _asleep.contains(n['state']));

DateTime? _time(Object? iso) => DateTime.tryParse('${iso ?? ''}')?.toLocal();
String _clock(Object? iso) {
  final t = _time(iso);
  if (t == null) return '';
  final hm = '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
  final now = DateTime.now();
  return t.year == now.year && t.month == now.month && t.day == now.day ? hm : '$hm on ${t.day}/${t.month}';
}

/// On Home: the batch being prepared or running, and its report for a day after it ended.
class BatchCard extends StatelessWidget {
  const BatchCard({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final b = store.batch;
    final ended = _time(b?['ended_at']);
    if (b == null || (b['status'] == 'done' && (ended == null || DateTime.now().difference(ended) > const Duration(days: 1)))) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: Card(
        margin: EdgeInsets.zero,
        child: ListTile(
          leading: Icon(b['status'] == 'done' ? Icons.wb_sunny_outlined : Icons.nightlight_outlined, color: Theme.of(context).colorScheme.primary),
          title: Text(switch (b['status']) { 'draft' => 'Your batch for tonight', 'running' => 'Your batch is running', _ => 'Your batch has ended' }),
          subtitle: Text(batchLine(b)),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => BatchScreen(store: store))),
        ),
      ),
    );
  }
}

// ---- Picking notes, on the Notes page ----

/// A note that can still be built and isn't in the batch being prepared.
bool pickable(Store store, Json i) =>
    i['status'] == 'idea' && !(store.batch?['status'] == 'draft' && batchNotes(store.batch).any((n) => n['id'] == i['id']));

void pickNote(Store store, String id) {
  final p = {...?store.picking};
  store.setPicking(p.remove(id) ? p : (p..add(id)));
}

/// The Notes page opened from the batch, only to pick notes: closing it, or Prepare, goes back there.
bool _justPicking(BuildContext context) => ModalRoute.of(context)?.settings.name == 'pick';

void stopPicking(BuildContext context, Store store) => _justPicking(context) ? Navigator.pop(context) : store.setPicking(null);

/// In the Notes page's bar: to the batch there is, or start picking notes for one.
class BatchButton extends StatelessWidget {
  const BatchButton({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final open = const {'draft', 'running'}.contains(store.batch?['status']);
    return IconButton(
      tooltip: open ? 'Your overnight batch' : 'Build several notes overnight',
      icon: Badge(isLabelVisible: open, smallSize: 8, child: const Icon(Icons.nightlight_outlined)),
      onPressed: () => open ? Navigator.push(context, MaterialPageRoute(builder: (_) => BatchScreen(store: store))) : store.setPicking({}),
    );
  }
}

/// Under the list while picking: how many, and Prepare.
class PickBar extends StatelessWidget {
  const PickBar({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final n = store.picking?.length ?? 0;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
        child: Row(children: [
          Expanded(child: Text(n == 0 ? 'Tick the notes to build while you sleep. DevOS asks its questions first; nothing starts yet.' : '${_s(n, 'note')} picked')),
          const SizedBox(width: 12),
          BusyButton(
            icon: Icons.checklist,
            label: const Text('Prepare'),
            onPressed: n == 0
                ? null
                : () async {
                    final nav = Navigator.of(context), back = _justPicking(context);
                    await store.batchAdd(store.picking!);
                    store.setPicking(null);
                    if (back) return nav.pop();
                    nav.push(MaterialPageRoute(builder: (_) => BatchScreen(store: store)));
                  },
          ),
        ]),
      ),
    );
  }
}

// ---- The batch ----

class BatchScreen extends StatelessWidget {
  const BatchScreen({super.key, required this.store, this.last = false});
  final Store store;

  /// The report of the last batch, while a newer one is being prepared or runs.
  final bool last;

  void _pick(BuildContext context) {
    store.setPicking({});
    Navigator.push(context, MaterialPageRoute(settings: const RouteSettings(name: 'pick'), builder: (_) => NotesScreen(store: store)));
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final b = last ? store.lastBatch : store.batch;
          final status = b?['status'];
          return Scaffold(
            appBar: AppBar(title: Text(status == 'done' ? "Your batch's report" : 'Overnight batch'), actions: [ConnectionChip(store: store)]),
            bottomNavigationBar: status == 'draft' ? _StartBar(store: store, batch: b!) : null,
            body: ListView(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 24),
              children: b == null
                  ? [
                      const SizedBox(height: 24),
                      const Text(
                        'Pick several notes before you go to sleep. DevOS reads each one with its project and asks what only you can answer. '
                        'Once you have answered and tapped Start, it builds them one after another, each on its own branch, and has a report for you in the morning.',
                        textAlign: TextAlign.center,
                      ),
                      const SizedBox(height: 16),
                      Center(child: FilledButton.icon(onPressed: () => _pick(context), icon: const Icon(Icons.checklist), label: const Text('Pick notes'))),
                    ]
                  : switch (status) {
                      'draft' => _draft(context, b),
                      'running' => _running(context, b),
                      _ => _report(context, b),
                    },
            ),
          );
        },
      );

  Widget _lastReport(BuildContext context) => store.lastBatch == null || last
      ? const SizedBox.shrink()
      : Align(
          alignment: Alignment.centerLeft,
          child: TextButton.icon(
            onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => BatchScreen(store: store, last: true))),
            icon: const Icon(Icons.history, size: 18),
            label: Text('The last batch: ${batchCounts(store.lastBatch!)}'),
          ),
        );

  List<Widget> _draft(BuildContext context, Json b) {
    final notes = batchNotes(b);
    final toRead = _n(b, (n) => const {'waiting', 'reading'}.contains(n['state']));
    return [
      if (toRead > 0) ...[
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 4, 4, 8),
          child: Text('Reading the notes for questions: ${notes.length - toRead} of ${notes.length} done. You can leave: a notification comes when they are ready.'),
        ),
        LinearProgressIndicator(value: (notes.length - toRead) / notes.length),
        const SizedBox(height: 8),
      ] else
        const Padding(
          padding: EdgeInsets.fromLTRB(4, 4, 4, 8),
          child: Text('Answer what you can, then start. Skip a question and Claude decides, and tells you what it assumed.'),
        ),
      for (final n in notes) _PrepCard(key: ValueKey('prep-${n['id']}'), store: store, note: n),
      const SizedBox(height: 4),
      Wrap(spacing: 8, children: [
        TextButton.icon(onPressed: () => _pick(context), icon: const Icon(Icons.add, size: 18), label: const Text('Add notes')),
        BusyButton.text(
          icon: Icons.delete_outline,
          label: const Text('Throw the batch away'),
          onPressed: () async {
            if (!await _sure(context, 'Throw this batch away?', 'The questions and your answers go. The notes stay.', 'Throw away')) return;
            await store.batchStop();
          },
        ),
      ]),
      _lastReport(context),
    ];
  }

  List<Widget> _running(BuildContext context, Json b) {
    final theme = Theme.of(context), hold = b['hold'] as Json?;
    return [
      Card(
        margin: const EdgeInsets.only(bottom: 10),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(batchCounts(b), style: theme.textTheme.titleMedium),
            const SizedBox(height: 4),
            Text('Started ${_clock(b['started_at'])} · at most ${b['at_once']} at a time. Nothing is pushed, deployed or merged. You get one notification when it ends.'),
            if (hold != null) ...[
              const SizedBox(height: 8),
              Row(children: [
                const Icon(Icons.pause_circle_outline, size: 18, color: Colors.orange),
                const SizedBox(width: 8),
                Expanded(child: Text('${hold['why']}. ${hold['until'] == null ? 'It goes on when the Mac is back online.' : 'It goes on at ${_clock(hold['until'])}.'}')),
              ]),
            ],
            if (b['stopped'] == true) const Padding(padding: EdgeInsets.only(top: 8), child: Text('Stopping…')),
          ]),
        ),
      ),
      for (final n in batchNotes(b)) _NoteResult(key: ValueKey('run-${n['id']}'), store: store, note: n),
      const SizedBox(height: 8),
      if (b['stopped'] != true)
        Center(
          child: BusyButton.outlined(
            icon: Icons.stop,
            label: const Text('Stop the batch'),
            onPressed: () async {
              if (!await _sure(context, 'Stop the batch?', 'The builds working now are stopped and nothing else starts. What they did stays on their branches.', 'Stop it')) return;
              await store.batchStop();
            },
          ),
        ),
      _lastReport(context),
    ];
  }

  List<Widget> _report(BuildContext context, Json b) {
    final theme = Theme.of(context);
    // What wants you first.
    const order = ['needs_you', 'failed', 'done', 'stopped', 'not_started', 'merged', 'discarded'];
    int rank(Json n) => order.indexOf('${n['state']}') + 1;
    final notes = batchNotes(b).indexed.toList()..sort((x, y) => rank(x.$2) != rank(y.$2) ? rank(x.$2).compareTo(rank(y.$2)) : x.$1.compareTo(y.$1));
    final waits = ((b['waits'] as List?) ?? const []).cast<Json>();
    return [
      Card(
        margin: const EdgeInsets.only(bottom: 10),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(batchCounts(b), style: theme.textTheme.titleMedium),
            const SizedBox(height: 4),
            Text('${b['stopped'] == true ? 'You stopped it. ' : ''}${_clock(b['started_at'])} to ${_clock(b['ended_at'])}. Nothing was pushed, deployed or merged: each note is on its own branch for you to review.'),
            for (final w in waits)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  w['kind'] == 'restart' ? '${w['why']} at ${_clock(w['from'])}, and it went on.' : '${w['why']}: waited from ${_clock(w['from'])} to ${_clock(w['to'] ?? b['ended_at'])}.',
                  style: theme.textTheme.bodySmall,
                ),
              ),
          ]),
        ),
      ),
      for (final (_, n) in notes) _NoteResult(key: ValueKey('done-${n['id']}'), store: store, note: n),
      const SizedBox(height: 8),
      if (!last) Center(child: OutlinedButton.icon(onPressed: () => _pick(context), icon: const Icon(Icons.checklist), label: const Text('Pick notes for another batch'))),
    ];
  }
}

Future<bool> _sure(BuildContext context, String title, String text, String yes) async =>
    await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: SingleChildScrollView(child: Text(text)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Not yet')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(yes)),
        ],
      ),
    ) ==
    true;

/// "Start batch": the one tap everything waits for.
class _StartBar extends StatelessWidget {
  const _StartBar({required this.store, required this.batch});
  final Store store;
  final Json batch;

  @override
  Widget build(BuildContext context) {
    final go = batchNotes(batch).where((n) => const {'ready', 'unread'}.contains(n['state'])).toList();
    final reading = _n(batch, (n) => const {'waiting', 'reading'}.contains(n['state'])) > 0;
    final out = _n(batch, (n) => n['state'] == 'blocked');
    final open = go.fold(0, (s, n) => s + unanswered(store, n));
    final battery = store.mac != null && store.mac!['power'] != 'ac';
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (!reading && (open > 0 || battery))
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Text([if (open > 0) '${_s(open, 'question')} without an answer', if (battery) 'the Mac is on battery'].join(' · '), textAlign: TextAlign.center),
            ),
          BusyButton(
            icon: Icons.nightlight_outlined,
            label: Text(reading ? 'Reading the notes…' : 'Start batch (${go.length})'),
            onPressed: reading || go.isEmpty
                ? null
                : () async {
                    final say = [
                      if (open > 0) '${_s(open, 'question has', 'questions have')} no answer. Claude decides those by itself and tells you what it assumed. What you left open about permissions stays not allowed.',
                      if (battery) 'The Mac is on battery. Plug it in: it can run out during the night, and with the lid closed it sleeps.',
                      if (out > 0) "${_s(out, 'note')} can't run and ${out == 1 ? 'is' : 'are'} left out.",
                    ];
                    if (say.isNotEmpty && !await _sure(context, 'Start ${_s(go.length, 'note')}?', say.join('\n\n'), 'Start batch')) return;
                    await store.batchStart();
                  },
          ),
        ]),
      ),
    );
  }
}

/// One note before the start: what DevOS understood, its questions, and what you want to add.
class _PrepCard extends StatelessWidget {
  const _PrepCard({super.key, required this.store, required this.note});
  final Store store;
  final Json note;

  String get _id => note['id'] as String;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final state = '${note['state']}', qs = (note['questions'] as List).cast<Json>();
    final read = state == 'ready' || state == 'unread';
    final unsent = store.batchUnsent(note), left = unanswered(store, note);
    final extra = store.batchDrafts[store.batchKey(_id)]?['text'] as String? ?? note['extra'] as String? ?? '';
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 8, 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(
              child: InkWell(
                onTap: () => showNote(context, store, _id),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${note['title']}', style: theme.textTheme.titleMedium),
                    Text(
                      [
                        projectLabel(note['project']),
                        switch (state) {
                          'waiting' => 'waits to be read',
                          'reading' => 'being read',
                          'blocked' => "can't run yet",
                          _ => qs.isEmpty ? 'no questions' : left == 0 ? (unsent ? 'answers not sent yet' : 'all answered') : _s(left, 'open question'),
                        },
                      ].join(' · '),
                      style: theme.textTheme.bodySmall?.copyWith(color: state == 'blocked' ? theme.colorScheme.error : null),
                    ),
                  ]),
                ),
              ),
            ),
            if (state == 'reading') const Padding(padding: EdgeInsets.all(12), child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))),
            PopupMenuButton<String>(
              tooltip: 'This note',
              onSelected: (v) => (v == 'open' ? Future<void>.sync(() => showNote(context, store, _id)) : store.batchNote(_id, v)).catchError((Object e) {
                if (context.mounted) showError(context, busyError(e));
              }),
              itemBuilder: (_) => [
                const PopupMenuItem(value: 'open', child: Text('Open the note')),
                if (read) const PopupMenuItem(value: 'read', child: Text('Read it again')),
                const PopupMenuItem(value: 'drop', child: Text('Leave it out of the batch')),
              ],
            ),
          ]),
          if ('${note['understood'] ?? ''}'.isNotEmpty) _line(theme, Icons.construction, 'Will build: ${note['understood']}'),
          if ('${note['warning'] ?? ''}'.isNotEmpty) _line(theme, Icons.pan_tool_outlined, 'Left for you: ${note['warning']}', color: Colors.orange),
          if (state == 'unread') _line(theme, Icons.info_outline, "DevOS couldn't read it for questions (${note['why']}). It can still run, or read it again from the menu.", color: Colors.orange),
          if (state == 'blocked') ...[
            _line(theme, Icons.block, '${note['why']}', color: theme.colorScheme.error),
            Wrap(spacing: 8, children: [
              BusyButton.text(
                label: const Text('Move to a project'),
                onPressed: () async {
                  final p = await pickProject(context, store, current: '${note['project']}');
                  if (p != null) await store.updateIdea(_id, {'project': p});
                },
              ),
              if (note['project'] != general) TextButton(onPressed: () => showProject(context, store, '${note['project']}'), child: const Text('Open the project')),
              BusyButton.text(label: const Text('Leave it out'), onPressed: () => store.batchNote(_id, 'drop')),
            ]),
          ],
          for (final q in qs) _Question(store: store, note: note, q: q),
          if (read) ...[
            if (extra.isNotEmpty) _Words(label: 'You added', text: extra, onEdit: () => _add(context, extra), onClear: () => _keep('')),
            Wrap(alignment: WrapAlignment.spaceBetween, crossAxisAlignment: WrapCrossAlignment.center, spacing: 8, children: [
              if (extra.isEmpty) TextButton.icon(onPressed: () => _add(context, ''), icon: const Icon(Icons.add_comment_outlined, size: 18), label: const Text('Add or correct something')),
              if (unsent) BusyButton(icon: Icons.send, label: const Text('Send'), onPressed: () => store.batchAnswer(note)),
            ]),
          ],
        ]),
      ),
    );
  }

  Future<void> _add(BuildContext context, String now) async {
    final t = await sayIt(context, store, 'Anything to add to this note, or to correct?', now);
    if (t != null && t != now) _keep(t);
  }

  /// Nothing to send when it is as the Mac has it.
  void _keep(String t) => store.setBatchDraft(store.batchKey(_id), t == '${note['extra'] ?? ''}' ? null : {'text': t});
}

Widget _line(ThemeData theme, IconData icon, String text, {Color? color}) => Padding(
      padding: const EdgeInsets.only(top: 4, right: 8, bottom: 4),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Padding(padding: const EdgeInsets.only(top: 2), child: Icon(icon, size: 16, color: color ?? theme.colorScheme.onSurfaceVariant)),
        const SizedBox(width: 8),
        Expanded(child: Text(text)),
      ]),
    );

/// A question: a tap picks or unpicks, your own words can go with it or instead, and nothing is sent until Send (ADR 0020).
class _Question extends StatelessWidget {
  const _Question({required this.store, required this.note, required this.q});
  final Store store;
  final Json note, q;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final a = answerOf(store, note, q) ?? const {'picked': [], 'text': '', 'skipped': false};
    final picked = (a['picked'] as List).cast<String>().toSet(), text = '${a['text'] ?? ''}', skipped = a['skipped'] == true;
    final options = (q['options'] as List).cast<Json>(), rules = (q['rules'] as List).cast<String>(), permission = q['kind'] == 'permission';
    void set({Set<String>? p, String? t, bool skip = false}) {
      final d = {
        'picked': skip ? <String>[] : [for (final o in options) if ((p ?? picked).contains(o['label'])) '${o['label']}'],   // in the order shown
        'text': skip ? '' : t ?? text,
        'skipped': skip,
      };
      final nothing = !skip && (d['picked'] as List).isEmpty && d['text'] == '';
      store.setBatchDraft(store.batchKey(note['id'] as String, q), nothing && q['answer'] == null ? null : d);
    }

    void pick(String label) {
      final on = picked.contains(label);
      set(p: q['multi'] == true ? (on ? ({...picked}..remove(label)) : {...picked, label}) : on ? {} : {label});
    }

    Widget chip(Json o) => FilterChip(
          label: Text('${o['label']}', softWrap: true),
          selected: picked.contains(o['label']),
          onSelected: (_) => pick('${o['label']}'),
        );
    final described = options.any((o) => '${o['description'] ?? ''}'.isNotEmpty);
    return Padding(
      padding: const EdgeInsets.only(top: 12, right: 8),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if ('${q['header'] ?? ''}'.isNotEmpty) Text('${q['header']}'.toUpperCase(), style: theme.textTheme.labelSmall),
        Text('${q['question']}', style: theme.textTheme.bodyLarge),
        for (final r in rules) Text(r, style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
        if (q['multi'] == true) Text('Pick one or more', style: theme.textTheme.bodySmall),
        if (described)
          for (final o in options) ...[
            chip(o),
            if ('${o['description'] ?? ''}'.isNotEmpty) Padding(padding: const EdgeInsets.only(left: 12, bottom: 4), child: Text('${o['description']}', style: theme.textTheme.bodySmall)),
          ]
        else if (options.isNotEmpty)
          Wrap(spacing: 8, children: [for (final o in options) chip(o)]),
        if (text.isNotEmpty) _Words(label: 'Your words', text: text, onEdit: () => _say(context, text, (t) => set(t: t)), onClear: () => set(t: '')),
        Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          if (text.isEmpty)
            TextButton.icon(
              onPressed: () => _say(context, '', (t) => set(t: t)),
              icon: const Icon(Icons.mic_none, size: 18),
              label: Text(options.isEmpty ? 'Say or write your answer' : 'Say or write it'),
            ),
          if (!permission) FilterChip(label: const Text('Skip: Claude decides'), selected: skipped, onSelected: (on) => set(skip: on, p: {}, t: '')),
        ]),
      ]),
    );
  }

  Future<void> _say(BuildContext context, String now, void Function(String) keep) async {
    final t = await sayIt(context, store, '${q['question']}', now);
    if (t != null && t != now) keep(t);
  }
}

/// Words you wrote or said, to correct or take away.
class _Words extends StatelessWidget {
  const _Words({required this.label, required this.text, required this.onEdit, required this.onClear});
  final String label, text;
  final VoidCallback onEdit, onClear;

  @override
  Widget build(BuildContext context) => Row(children: [
        Expanded(
          child: InkWell(
            onTap: onEdit,
            child: Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text('$label: "$text"', style: const TextStyle(fontStyle: FontStyle.italic))),
          ),
        ),
        IconButton(tooltip: 'Change it', icon: const Icon(Icons.edit_outlined, size: 18), onPressed: onEdit),
        IconButton(tooltip: 'Take it away', icon: const Icon(Icons.close, size: 18), onPressed: onClear),
      ]);
}

/// A box to write in, with a microphone whose words land in it to check first. Returns the words, or null.
Future<String?> sayIt(BuildContext context, Store store, String question, String now) => showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _SaySheet(store: store, question: question, now: now),
    );

class _SaySheet extends StatefulWidget {
  const _SaySheet({required this.store, required this.question, required this.now});
  final Store store;
  final String question, now;

  @override
  State<_SaySheet> createState() => _SaySheetState();
}

class _SaySheetState extends State<_SaySheet> {
  late final _text = TextEditingController(text: widget.now)..addListener(() => setState(() {}));
  final _rec = AudioRecorder();
  DateTime? _since;
  Timer? _tick;
  String? _unsent;   // a recording the Mac hasn't turned into words yet: kept for another try

  Future<void> _start() async {
    if (!await _rec.hasPermission()) throw Exception('DevOS needs the microphone. Allow it in Settings → Apps → DevOS.');
    await _rec.start(kMemoConfig, path: await widget.store.recordingPath());
    if (!mounted) return;
    setState(() => _since = DateTime.now());
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  Future<void> _stop() async {
    _tick?.cancel();
    final path = await _rec.stop();
    if (mounted) setState(() => _since = null);
    if (path != null) await _words(path);
  }

  Future<void> _words(String path) async {
    if (mounted) setState(() => _unsent = path);
    final t = (await widget.store.transcribe(path)).trim();
    if (!mounted) return;
    setState(() => _unsent = null);
    _text.text = [_text.text.trim(), t].where((x) => x.isNotEmpty).join(' ');
  }

  @override
  void dispose() {
    _tick?.cancel();
    _rec.dispose();
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.fromLTRB(20, 0, 20, 16 + MediaQuery.viewInsetsOf(context).bottom),
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(widget.question, style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 12),
            TextField(
              controller: _text,
              autofocus: true,
              minLines: 2,
              maxLines: 6,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(border: OutlineInputBorder(), hintText: 'Write it, or tap the microphone'),
            ),
            const SizedBox(height: 12),
            Row(children: [
              // Expanded: "Recording 0:12, tap to stop" is long at large text sizes.
              Expanded(
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: _since != null
                      ? BusyButton.tonal(icon: Icons.stop, label: Text('Stop (${DateTime.now().difference(_since!).inSeconds} s)'), onPressed: _stop)
                      : _unsent != null
                          ? BusyButton.tonal(icon: Icons.refresh, label: const Text('Try the recording again'), onPressed: () => _words(_unsent!))
                          : BusyButton.tonal(icon: Icons.mic_none, label: const Text('Say it'), onPressed: _start),
                ),
              ),
              const SizedBox(width: 8),
              FilledButton(onPressed: _since != null ? null : () => Navigator.pop(context, _text.text.trim()), child: const Text('Done')),
            ]),
          ]),
        ),
      );
}

/// One note from the start on: where it stands, how it went, what it assumed, and the way to its build.
class _NoteResult extends StatelessWidget {
  const _NoteResult({super.key, required this.store, required this.note});
  final Store store;
  final Json note;

  static (IconData, Color?, String) look(String state) => switch (state) {
        'queued' => (Icons.schedule, null, 'Waiting for its turn'),
        'running' => (Icons.play_circle_outline, null, 'Building'),
        'waiting_on' => (Icons.pause_circle_outline, Colors.orange, 'Paused, it goes on by itself'),
        'needs_you' => (Icons.front_hand_outlined, Colors.orange, 'Needs you'),
        'done' => (Icons.check_circle_outline, Colors.green, 'Done, ready to review'),
        'merged' => (Icons.merge, Colors.green, 'Merged'),
        'failed' => (Icons.error_outline, Colors.red, 'Failed'),
        'stopped' => (Icons.stop_circle_outlined, null, 'Stopped'),
        'discarded' => (Icons.delete_outline, null, 'Discarded'),
        _ => (Icons.remove_circle_outline, null, 'Not started'),
      };

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final state = '${note['state']}', task = note['task_id'] as String?, r = note['report'] as Json?;
    final (icon, color, label) = look(state);
    final live = _asleep.contains(state);
    final assumed = [...((r?['assumptions'] as List?) ?? const []), for (final q in (note['unasked'] as List? ?? const [])) 'It wanted to ask: $q'];
    void open() => task == null
        ? showNote(context, store, note['id'] as String)
        : Navigator.push(context, MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: task)));
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: open,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              state == 'running' ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : Icon(icon, size: 22, color: color),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('${note['title']}', style: theme.textTheme.titleMedium),
                  Text('$label · ${projectLabel(note['project'])}', style: theme.textTheme.bodySmall?.copyWith(color: color)),
                ]),
              ),
              const Icon(Icons.chevron_right),
            ]),
            if ('${note['why'] ?? ''}'.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text('${note['why']}')),
            for (final n in (note['needs'] as List? ?? const [])) _line(theme, Icons.handyman, 'It asks you: $n', color: Colors.orange),
            if (!live && r != null) ...[
              if ('${r['summary'] ?? ''}'.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text('${r['summary']}', maxLines: 6, overflow: TextOverflow.ellipsis)),
              if ('${r['left'] ?? ''}'.isNotEmpty) _line(theme, Icons.pending_outlined, 'Left: ${r['left']}', color: Colors.orange),
            ],
            if (!live && assumed.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text('Decided without you', style: theme.textTheme.labelLarge),
              for (final a in assumed) Text('• $a'),
            ],
            if (!live && task != null && const {'done', 'needs_you', 'failed'}.contains(state))
              Align(
                alignment: Alignment.centerRight,
                child: FilledButton.tonal(onPressed: open, child: Text(state == 'done' ? 'Review' : state == 'failed' ? 'See what happened' : 'Open')),
              ),
          ]),
        ),
      ),
    );
  }
}
