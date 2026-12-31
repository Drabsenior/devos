// Several notes built as one batch, at any time (asked 2026-12-26: "an option where [it] asks me for clarification beforehand
// about … each of my notes before I start", and "it doesn't have to be overnight"; ADR 0023). Pick notes on the Notes page;
// DevOS reads them and asks what only you can answer, with the cards every question and permission has; "Start batch" builds
// them, now or at a time you pick; this page is the report, while it runs and after. It says how long the batch takes and whether
// your usage limit comes first, and can shut the Mac down after it (asked 2026-12-29). Notes of one project are built to fit
// together and merged with one tap; a note picked while a batch runs joins it (ADR 0025). Companion side: batch.ts, estimate.ts.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import 'clock.dart';
import 'busy.dart';
import 'ideas_screen.dart' show NotesScreen, addedText, general, projectLabel;
import 'inbox_screen.dart' show showError;
import 'look.dart';
import 'talking.dart';
import 'note_screen.dart' show showNote;
import 'project_picker.dart' show pickProject;
import 'project_screen.dart' show showProject;
import 'screens.dart' show ApprovalCard, ClaudeAsksCard, ConnectionChip, TaskScreen;
import 'send_key.dart';
import 'files.dart';
import 'store.dart';

// ---- In a few words, for Home and the menu ----

const _going = {'running', 'queued', 'waiting_on'};
int _n(Json batch, bool Function(Json) f) => batchNotes(batch).where(f).length;
String _s(int n, String one, [String? many]) => '$n ${n == 1 ? one : many ?? '${one}s'}';

/// What a note still asks: questions with no answer (nor one started here and not sent), and commands not decided on.
int unanswered(Store store, Json note) => batchAsks(note).where((a) => a['status'] == 'pending').fold(
    0, (s, a) => s + (a['tool'] == 'AskUserQuestion' ? askedIn(a).where((q) => draftAnswer(store.batchDraft('${note['id']}', '${q['question']}')) == null).length : 1));

/// "4 done · 2 need you · 1 failed"
String batchCounts(Json b) => [
      for (final (states, one, many) in const [
        ({'done', 'merged'}, 'done', 'done'),
        ({'needs_you'}, 'needs you', 'need you'),
        ({'failed'}, 'failed', 'failed'),
        ({'cut_off'}, 'cut off by your limit', 'cut off by your limit'),
        ({'running'}, 'building', 'building'),
        ({'waiting_on'}, 'paused', 'paused'),
        ({'queued'}, 'waiting', 'waiting'),
        ({'waiting', 'reading', 'ready', 'unread', 'blocked'}, 'just added', 'just added'),
        ({'stopped', 'discarded'}, 'stopped', 'stopped'),
        ({'not_started'}, 'not started', 'not started'),
      ])
        if (_n(b, (n) => states.contains(n['state'])) case final c when c > 0) '$c ${c == 1 ? one : many}',
    ].join(' · ');

String batchLine(Json b) => switch (b['status']) {
      'draft' => _n(b, (n) => const {'waiting', 'reading'}.contains(n['state'])) > 0
          ? 'Reading ${_s(batchNotes(b).length, 'note')} for questions'
          : b['start_at'] != null
              ? 'Starts at ${_clock(b['start_at'])}: ${_s(batchNotes(b).length, 'note')}'
              : 'Ready to answer and start: ${_s(batchNotes(b).length, 'note')}',
      'running' => batchCounts(b),
      _ => 'Ended ${_clock(b['ended_at'])} · ${batchCounts(b)}${switch (_off(b)['state']) {
          'warned' => ' · the Mac shuts down at ${_clock(_off(b)['at'])}',
          'waiting' => ' · the Mac shuts down after other work',
          _ => '',
        }}',
    };

/// Shutting the Mac down after a batch: {on, state, at, why}. Empty from a companion that can't yet.
Json _off(Json b) => (b['shutdown'] as Json?) ?? const {};

String _length(int minutes) => minutes < 60 ? '$minutes min' : '${minutes ~/ 60} h${minutes % 60 == 0 ? '' : ' ${minutes % 60} min'}';

/// How long the batch takes, and whether the usage limit comes first: one line each. From what earlier builds took and used.
List<String> batchEstimate(Json b, [DateTime? now]) {
  final e = b['estimate'] as Json?;
  if (e == null) return const [];
  final minutes = (e['minutes'] as num).toInt(), out = (e['left_out'] as num?)?.toInt() ?? 0, pct = e['session_pct'];
  // From now when you start it now; to 5 minutes, as the Mac gives its times.
  final five = const Duration(minutes: 5).inMilliseconds, from = (now ?? DateTime.now()).add(Duration(minutes: minutes)).millisecondsSinceEpoch;
  final until = b['status'] == 'draft' && b['start_at'] == null ? DateTime.fromMillisecondsSinceEpoch((from / five).ceil() * five).toIso8601String() : e['finish_at'];
  return [
    if (e['limit'] != 'week')
      '${b['status'] == 'draft' ? 'Takes about ${_length(minutes)}, until about ${_clock(until)}' : 'Ends at about ${_clock(until)}'}.${e['guess'] == true ? ' A first guess: there are few builds to go by yet.' : ''}',
    switch (e['limit']) {
      'fits' => 'It should end before your usage limit${pct == null ? '' : ' (your session gets to about $pct%)'}.',
      'session' => 'Your session limit comes first, at about ${_clock(e['pause_at'])}. It waits until ${_clock(e['goes_on_at'])} and goes on by itself; that wait is counted.',
      'week' => "Your weekly limit comes first, at about ${_clock(e['pause_at'])}. The batch ends there, with ${_s(out, 'note')} not finished.",
      _ => "There are too few builds yet to say whether your usage limit comes first.",
    },
  ];
}

/// The builds of a running batch have their own card; one that waits for you is still shown like any other.
bool inRunningBatch(Store store, String taskId) =>
    store.batch?['status'] == 'running' && batchNotes(store.batch).any((n) => n['task_id'] == taskId && _going.contains(n['state']));

DateTime? _time(Object? iso) => DateTime.tryParse('${iso ?? ''}')?.toLocal();
String _clock(Object? iso) {
  final t = _time(iso);
  if (t == null) return '';
  final hm = clock(t);
  final now = DateTime.now();
  return t.year == now.year && t.month == now.month && t.day == now.day ? hm : '$hm on ${t.day}/${t.month}';
}

/// On Home: the batch being prepared or running. Once it ended it's gone from there (asked 2026-12-29: "after it ended I don't
/// think it served any purpose showing up here"): its builds are among the sessions, its report under Batch run in the menu.
/// Except while the Mac is still to shut down after it, which they may want to stop.
class BatchCard extends StatelessWidget {
  const BatchCard({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final b = store.batch;
    if (b == null) return const SizedBox.shrink();
    final off = _off(b), at = _time(off['at']);
    final goingDown = off['state'] == 'waiting' || (off['state'] == 'warned' && at != null && at.isAfter(DateTime.now()));
    if (b['status'] == 'done' && !goingDown) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: Card(
        margin: EdgeInsets.zero,
        child: ListTile(
          leading: Icon(b['status'] == 'done' ? Icons.power_settings_new : Icons.playlist_play, color: Theme.of(context).colorScheme.primary),
          title: Text(switch (b['status']) { 'draft' => 'Your next batch', 'running' => 'Your batch is running', _ => 'Your batch has ended' }),
          subtitle: Text(batchLine(b)),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => BatchScreen(store: store))),
        ),
      ),
    );
  }
}

// ---- Picking notes, on the Notes page ----

/// A note that can still be built and isn't in the batch being prepared or running.
bool pickable(Store store, Json i) =>
    i['status'] == 'idea' && !(const {'draft', 'running'}.contains(store.batch?['status']) && batchNotes(store.batch).any((n) => n['id'] == i['id'] && n['state'] != 'not_started'));

void pickNote(Store store, String id) {
  final p = {...?store.picking};
  store.setPicking(p.remove(id) ? p : (p..add(id)));
}

/// The Notes page opened from the batch, only to pick notes: closing it, or Prepare, goes back there.
bool justPicking(BuildContext context) => ModalRoute.of(context)?.settings.name == 'pick';

void stopPicking(BuildContext context, Store store) => justPicking(context) ? Navigator.pop(context) : store.setPicking(null);

/// In the Notes page's bar: to the batch there is, or start picking notes, to merge into one or to build as a batch.
class BatchButton extends StatelessWidget {
  const BatchButton({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final open = const {'draft', 'running'}.contains(store.batch?['status']);
    return IconButton(
      tooltip: open ? 'Your batch' : 'Merge or build several notes',
      icon: Badge(isLabelVisible: open, smallSize: 8, child: Icon(open ? Icons.playlist_play : Icons.checklist)),
      onPressed: () => open ? Navigator.push(context, MaterialPageRoute(builder: (_) => BatchScreen(store: store))) : store.setPicking({}),
    );
  }
}

/// Reads the picked notes for a batch and opens it.
class PrepareButton extends StatelessWidget {
  const PrepareButton({super.key, required this.store, this.label = 'Prepare', this.kind = BusyKind.filled});
  final Store store;
  final String label;
  final BusyKind kind;

  @override
  Widget build(BuildContext context) => BusyButton(
        kind: kind,
        icon: Icons.checklist,
        label: Text(label),
        onPressed: (store.picking?.length ?? 0) == 0
            ? null
            : () async {
                final nav = Navigator.of(context), back = justPicking(context);
                await store.batchAdd(store.picking!);
                store.setPicking(null);
                if (back) return nav.pop();
                nav.push(MaterialPageRoute(builder: (_) => BatchScreen(store: store)));
              },
      );
}

/// Under the list while picking notes to add to the batch: how many, and Prepare. (Picking from the Notes page itself
/// can also merge them: MergeBar, ideas_screen.dart.)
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
          Expanded(child: Text(n == 0 ? (store.batch?['status'] == 'running'
              ? 'Tick the notes to add to the running batch. DevOS asks its questions first; one without questions is built when its turn comes.'
              : 'Tick the notes to build together. DevOS asks its questions first; nothing starts yet.') : '${_s(n, 'note')} picked')),
          const SizedBox(width: 12),
          PrepareButton(store: store),
        ]),
      ),
    );
  }
}

// ---- The batch ----

class BatchScreen extends StatelessWidget {
  const BatchScreen({super.key, required this.store});
  final Store store;

  void _pick(BuildContext context) {
    store.setPicking({});
    Navigator.push(context, MaterialPageRoute(settings: const RouteSettings(name: 'pick'), builder: (_) => NotesScreen(store: store)));
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final b = store.batch;
          final status = b?['status'];
          return Scaffold(
            appBar: AppBar(title: Text(status == 'done' ? "Your batch's report" : 'Batch run'), actions: [ConnectionChip(store: store)]),
            bottomNavigationBar: status == 'draft' ? _StartBar(store: store, batch: b!) : null,
            body: ListView(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 24),
              children: b == null
                  ? [
                      const SizedBox(height: 24),
                      const Text(
                        'Pick several notes. DevOS reads each one with its project and asks what only you can answer. '
                        'Once you have answered, start it whenever you like: it builds them without you, at most two at a time, each on its own branch. Notes of one project are built to fit together, and this page tells you how each one went.',
                        textAlign: TextAlign.center,
                      ),
                      const SizedBox(height: 16),
                      Center(child: FilledButton.icon(onPressed: () => _pick(context), icon: const Icon(Icons.checklist), label: const Text('Pick notes'))),
                      _Earlier(store: store),
                    ]
                  : switch (status) {
                      'draft' => _draft(context, b),
                      'running' => _running(context, b),
                      _ => [
                          _ShutdownCard(store: store, batch: b),
                          ..._report(context, store, b),
                          Center(child: OutlinedButton.icon(onPressed: () => _pick(context), icon: const Icon(Icons.checklist), label: const Text('Pick notes for another batch'))),
                          _Earlier(store: store),
                        ],
                    },
            ),
          );
        },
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
          child: Text('Answer what you can, then start. What you leave open or skip, Claude decides and tells you what it assumed. A command you leave open stays not allowed.'),
        ),
      for (final n in notes) ...[
        _PrepCard(key: ValueKey('prep-${n['id']}'), store: store, note: n),
        for (final a in batchAsks(n))
          if (a['status'] == 'pending') _askCard(context, n, a),
      ],
      _AfterCard(store: store, batch: b),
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
      _Earlier(store: store),
    ];
  }

  List<Widget> _running(BuildContext context, Json b) {
    final theme = Theme.of(context), hold = b['hold'] as Json?, added = batchNotes(b).where(preparing).toList();
    return [
      Card(
        margin: spaced(context, const EdgeInsets.only(bottom: 10)),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(batchCounts(b), style: theme.textTheme.titleMedium),
            const SizedBox(height: 4),
            Text('Started ${_clock(b['started_at'])} · at most ${b['at_once']} at a time. Nothing is pushed, deployed or merged. You get one notification when it ends; how each note went is here as soon as it is known.'),
            if (hold != null) ...[
              const SizedBox(height: 8),
              Row(children: [
                const Icon(Icons.pause_circle_outline, size: 18, color: Colors.orange),
                const SizedBox(width: 8),
                Expanded(child: Text('${hold['why']}. ${hold['until'] == null ? 'It goes on when the Mac is back online.' : 'It goes on at ${_clock(hold['until'])}.'}')),
              ]),
            ],
            if (b['room'] != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text('The next note waits: ${b['room']}.')),
            if (b['stopped'] == true) const Padding(padding: EdgeInsets.only(top: 8), child: Text('Stopping…')),
          ]),
        ),
      ),
      if (b['stopped'] != true) _AfterCard(store: store, batch: b),
      if (added.isNotEmpty) ...[
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 4, 4, 8),
          child: Text('Just added. A note joins the line by itself once its questions are answered.', style: theme.textTheme.bodySmall),
        ),
        for (final n in added) ...[
          _PrepCard(key: ValueKey('prep-${n['id']}'), store: store, note: n),
          for (final a in batchAsks(n))
            if (a['status'] == 'pending') _askCard(context, n, a),
        ],
      ],
      for (final n in batchNotes(b))
        if (!preparing(n)) _NoteResult(key: ValueKey('run-${n['id']}'), store: store, note: n),
      const SizedBox(height: 8),
      if (b['stopped'] != true)
        Center(child: TextButton.icon(onPressed: () => _pick(context), icon: const Icon(Icons.add, size: 18), label: const Text('Add notes'))),
      if (b['stopped'] != true)
        Center(
          child: BusyButton.outlined(
            icon: Icons.stop,
            label: const Text('Stop the batch'),
            onPressed: () async {
              if (!await _sure(context, 'Stop the batch?', 'The builds working now are stopped and nothing else starts. What they did stays on their branches.${_off(b)['on'] == true ? ' The Mac stays on.' : ''}', 'Stop it')) return;
              await store.batchStop();
            },
          ),
        ),
      _Earlier(store: store),
    ];
  }

  /// One of a note's questions or commands, on the card it would have in a build.
  Widget _askCard(BuildContext context, Json n, Json a) {
    final id = '${n['id']}', key = ValueKey('ask-${a['id']}');
    final header = Text('${n['title']}', style: Theme.of(context).textTheme.bodySmall);
    if (a['tool'] != 'AskUserQuestion') return ApprovalCard(key: key, store: store, approval: a, header: header);
    return ClaudeAsksCard(
      key: key,
      store: store,
      approval: a,
      header: header,
      partial: true,
      draft: (q) => store.batchDraft(id, q),
      onDraft: (q, d) => store.setBatchDraft(id, q, d),
      say: (q, now) => sayIt(context, store, q, now),
    );
  }
}

/// How each note went, what wants you first.
List<Widget> _report(BuildContext context, Store store, Json b, {Future<void> Function()? merged}) {
    final theme = Theme.of(context);
    const order = ['needs_you', 'failed', 'cut_off', 'done', 'stopped', 'not_started', 'merged', 'discarded'];
    int rank(Json n) => order.indexOf('${n['state']}') + 1;
    final notes = batchNotes(b).indexed.toList()..sort((x, y) => rank(x.$2) != rank(y.$2) ? rank(x.$2).compareTo(rank(y.$2)) : x.$1.compareTo(y.$1));
    final waits = ((b['waits'] as List?) ?? const []).cast<Json>();
    return [
      Card(
        margin: spaced(context, const EdgeInsets.only(bottom: 10)),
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
      for (final p in {for (final (_, n) in notes) '${n['project']}'})
        if (_n(b, (n) => n['project'] == p && n['state'] == 'done') case final c when c > 1) _MergeAll(key: ValueKey('merge-$p'), store: store, batch: b, project: p, count: c, merged: merged),
      for (final (_, n) in notes) _NoteResult(key: ValueKey('done-${n['id']}'), store: store, note: n),
      const SizedBox(height: 8),
    ];
}

/// A project's finished notes, into its branch with one tap. Each can still be reviewed and merged by itself.
class _MergeAll extends StatelessWidget {
  const _MergeAll({super.key, required this.store, required this.batch, required this.project, required this.count, this.merged});
  final Store store;
  final Json batch;
  final String project;
  final int count;
  final Future<void> Function()? merged;

  @override
  Widget build(BuildContext context) {
    final mine = batchNotes(batch).where((n) => n['project'] == project && n['state'] == 'done').toList(), fit = mine.every((n) => n['fit'] == 'ok');
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('${projectLabel(project)}: $count notes are done', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text(fit
              ? 'They go together without conflicts. Review each one below, or merge them all here. Nobody has tried the app with all of them in it yet.'
              : 'Not all of them were checked against each other. One that conflicts stays out and says why.'),
          const SizedBox(height: 8),
          Align(
            alignment: Alignment.centerRight,
            child: BusyButton(
              icon: Icons.merge,
              label: Text('Merge all $count'),
              onPressed: () async {
                final titles = mine.map((n) => '• ${n['title']}').join('\n');
                if (!await _sure(context, 'Merge $count notes?', '$titles\n\nTheir changes go into your project on the Mac. Nothing is pushed or deployed.', 'Merge all')) return;
                final r = await store.batchMerge('${batch['id']}', project), left = ((r['left'] as List?) ?? const []).cast<Json>();
                await merged?.call();
                if (!context.mounted) return;
                final n = ((r['merged'] as List?) ?? const []).length;
                if (left.isEmpty) {
                  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Merged ${_s(n, 'note')}')));
                } else {
                  await showDialog<void>(
                    context: context,
                    builder: (ctx) => AlertDialog(
                      title: Text(n == 0 ? "Couldn't merge" : 'Merged $n, ${left.length} left'),
                      content: SingleChildScrollView(child: Text(left.map((l) => '${l['title']}: ${l['why']}').join('\n\n'))),
                      actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK'))],
                    ),
                  );
                }
              },
            ),
          ),
        ]),
      ),
    );
  }
}

/// The batches before this one: each report stays, to open at any time.
class _Earlier extends StatelessWidget {
  const _Earlier({required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) => store.batchEarlier.isEmpty
      ? const SizedBox.shrink()
      : ExpansionTile(
          tilePadding: const EdgeInsets.symmetric(horizontal: 4),
          shape: const Border(),
          leading: const Icon(Icons.history),
          title: Text('Earlier batches (${store.batchEarlier.length})'),
          children: [
            for (final e in store.batchEarlier)
              ListTile(
                title: Text('Started ${_clock(e['started_at'])}'),
                subtitle: Text('${e['counts']}'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => _EarlierReport(store: store, id: '${e['id']}'))),
              ),
          ],
        );
}

class _EarlierReport extends StatefulWidget {
  const _EarlierReport({required this.store, required this.id});
  final Store store;
  final String id;

  @override
  State<_EarlierReport> createState() => _EarlierReportState();
}

class _EarlierReportState extends State<_EarlierReport> {
  Json? _b;
  Object? _error;
  Object? _counts;

  Object? get _now => widget.store.batchEarlier.where((e) => e['id'] == widget.id).firstOrNull?['counts'];

  @override
  void initState() {
    super.initState();
    widget.store.addListener(_changed);
    _load();
  }

  @override
  void dispose() {
    widget.store.removeListener(_changed);
    super.dispose();
  }

  /// One of its builds was merged, or finished after all.
  void _changed() {
    if (_now != _counts) _load();
  }

  Future<void> _load() async {
    _counts = _now;
    try {
      final b = await widget.store.batchReport(widget.id);
      if (!mounted) return;
      setState(() {
        _b = b;
        _error = b == null ? 'This report is gone.' : null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('An earlier batch'), actions: [ConnectionChip(store: widget.store)]),
        body: RefreshIndicator(
          onRefresh: _load,
          child: ListView(padding: const EdgeInsets.fromLTRB(12, 8, 12, 24), children: [
            if (_b != null) ..._report(context, widget.store, _b!, merged: _load)
            else if (_error != null) Padding(padding: const EdgeInsets.all(16), child: Text(busyError(_error!)))
            else const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator())),
          ]),
        ),
      );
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

/// "Start batch": the one tap everything waits for. At any time; a time to start at is only if they want one.
class _StartBar extends StatelessWidget {
  const _StartBar({required this.store, required this.batch});
  final Store store;
  final Json batch;

  @override
  Widget build(BuildContext context) {
    final go = batchNotes(batch).where((n) => const {'ready', 'unread'}.contains(n['state'])).toList();
    final reading = _n(batch, (n) => const {'waiting', 'reading'}.contains(n['state'])) > 0;
    final out = _n(batch, (n) => n['state'] == 'blocked');
    final open = go.fold(0, (s, n) => s + unanswered(store, n)), at = batch['start_at'];
    final battery = store.mac != null && store.mac!['power'] != 'ac', off = _off(batch)['on'] == true;
    Future<bool> sure(String title, String yes) async {
      final say = [
        if (open > 0) '${_s(open, 'thing is', 'things are')} still open. Claude decides open questions by itself and tells you what it assumed; an open command stays not allowed.',
        if (battery) 'The Mac is on battery. Plug it in: a batch can take hours, and with the lid closed the Mac sleeps.',
        if (out > 0) "${_s(out, 'note')} can't run and ${out == 1 ? 'is' : 'are'} left out.",
      ];
      return say.isEmpty || await _sure(context, title, say.join('\n\n'), yes);
    }

    final can = !reading && go.isNotEmpty;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (at != null || off || (!reading && (open > 0 || battery)))
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Text([if (at != null) 'Starts by itself at ${_clock(at)}', if (open > 0) '$open still open', if (battery) 'the Mac is on battery', if (off) '${at == null && open == 0 && !battery ? 'The' : 'the'} Mac shuts down after it'].join(' · '), textAlign: TextAlign.center),
            ),
          BusyButton(
            icon: Icons.playlist_play,
            label: Text(reading ? 'Reading the notes…' : at != null ? 'Start now instead (${go.length})' : 'Start batch (${go.length})'),
            onPressed: !can ? null : () async {
              if (await sure('Start ${_s(go.length, 'note')} now?', 'Start batch')) await store.batchStart();
            },
          ),
          if (at != null)
            BusyButton.text(label: const Text("Don't start by itself"), onPressed: store.batchCancelTime)
          else if (can)
            BusyButton.text(
              icon: Icons.schedule,
              label: const Text('Start at a time…'),
              onPressed: () async {
                final t = await showTimePicker(context: context, initialTime: TimeOfDay.now(), helpText: 'Start the batch at');
                if (t == null || !context.mounted) return;
                final when = nextAt(t.hour, t.minute);
                if (await sure('Start ${_s(go.length, 'note')} at ${t.format(context)}?', 'Start then')) await store.batchStart(at: when);
              },
            ),
        ]),
      ),
    );
  }
}

/// Before the start and while it runs: how long it takes, and whether the Mac shuts down after it.
class _AfterCard extends StatefulWidget {
  const _AfterCard({required this.store, required this.batch});
  final Store store;
  final Json batch;

  @override
  State<_AfterCard> createState() => _AfterCardState();
}

class _AfterCardState extends State<_AfterCard> {
  bool? _asked;   // what the switch was put on, until the Mac has answered

  @override
  void initState() {
    super.initState();
    widget.store.refreshBatch().ignore();   // the Mac doesn't tell when only the estimate's times have moved
  }

  Future<void> _set(bool on) async {
    setState(() => _asked = on);
    try {
      await widget.store.batchShutdown(on);
    } catch (e) {
      if (mounted) showError(context, busyError(e));
    } finally {
      if (mounted) setState(() => _asked = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final b = widget.batch, lines = batchEstimate(b), can = b['shutdown'] != null, on = _asked ?? _off(b)['on'] == true;
    if (lines.isEmpty && !can) return const SizedBox.shrink();
    final theme = Theme.of(context), limited = const {'session', 'week'}.contains((b['estimate'] as Json?)?['limit']);
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          for (final (i, text) in lines.indexed)
            i == lines.length - 1 ? _line(theme, Icons.speed, text, color: limited ? Colors.orange : null) : _line(theme, Icons.schedule, text),
          if (can)
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Shut the Mac down after it'),
              subtitle: Text(on
                  ? 'When the batch has ended, also if some notes failed or need you, and nothing else is working on the Mac. You get a notification 5 minutes before and can keep it on. '
                      "After that your phone can't reach the Mac until someone turns it on and logs in."
                  : 'It stays on when the batch has ended.'),
              value: on,
              onChanged: _asked != null ? null : _set,
            ),
        ]),
      ),
    );
  }
}

/// After the end: when the Mac shuts down, with the way to keep it on; later, what came of it.
class _ShutdownCard extends StatelessWidget {
  const _ShutdownCard({required this.store, required this.batch});
  final Store store;
  final Json batch;

  @override
  Widget build(BuildContext context) {
    final off = _off(batch), state = off['state'], why = '${off['why'] ?? ''}', at = _time(off['at']), theme = Theme.of(context);
    if (state == null) return const SizedBox.shrink();
    final coming = state == 'warned' || state == 'waiting';
    final text = switch (state) {
      // Still 'warned' after its time: the phone lost the Mac before it said it went down.
      'warned' => at != null && at.isBefore(DateTime.now()) ? 'The Mac was to shut down at ${_clock(off['at'])}.' : 'The Mac shuts down at ${_clock(off['at'])}.',
      'waiting' => 'The Mac shuts down when nothing else is working on it${why.isEmpty ? '' : ': $why'}. You get a notification 5 minutes before.',
      'sent' => 'The Mac is shutting down.',
      'done' => 'The Mac shut down after it, at ${_clock(off['at'])}.',
      'failed' => "The Mac didn't shut down. $why",
      _ => 'The Mac stayed on. $why',
    };
    if (!coming) return Padding(padding: const EdgeInsets.fromLTRB(4, 0, 0, 8), child: _line(theme, Icons.power_settings_new, text, color: state == 'failed' ? Colors.orange : null));
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      color: theme.colorScheme.secondaryContainer,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          _line(theme, Icons.power_settings_new, text),
          const SizedBox(height: 8),
          BusyButton(icon: Icons.power, label: const Text('Keep the Mac on'), onPressed: () => store.batchShutdown(false)),
        ]),
      ),
    );
  }
}

/// The next time the clock says this: today, or tomorrow when that has passed.
DateTime nextAt(int hour, int minute, [DateTime? now]) {
  final n = now ?? DateTime.now(), today = DateTime(n.year, n.month, n.day, hour, minute);
  return today.isAfter(n) ? today : DateTime(n.year, n.month, n.day + 1, hour, minute);
}

/// One note before the start: what DevOS understood, and what you answered. What is still open follows below it.
class _PrepCard extends StatelessWidget {
  const _PrepCard({super.key, required this.store, required this.note});
  final Store store;
  final Json note;

  String get _id => note['id'] as String;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final state = '${note['state']}', asks = batchAsks(note);
    final read = state == 'ready' || state == 'unread';
    final left = unanswered(store, note), unsent = asks.any((a) => a['status'] == 'pending') && left == 0;
    final settled = asks.where((a) => a['status'] != 'pending').toList();
    return Card(
      margin: spaced(context, const EdgeInsets.only(bottom: 10)),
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
                          _ => asks.isEmpty ? 'no questions' : unsent ? 'answers not sent yet' : left == 0 ? 'all answered' : '$left still open',
                        },
                        addedText(store.ideas[_id]?['created_at'] as String?),
                      ].where((x) => x.isNotEmpty).join(' · '),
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
          if (((note['files'] as List?) ?? const []).isNotEmpty) _line(theme, Icons.description_outlined, 'Will change: ${(note['files'] as List).join(', ')}'),
          if (note['after'] case final Json a) _line(theme, Icons.layers_outlined, _after(a)),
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
          for (final a in settled) ..._answered(theme, a),
          if (settled.isNotEmpty)
            Align(
              alignment: Alignment.centerRight,
              child: BusyButton.text(label: const Text('Change answers'), onPressed: () => _again(settled)),
            ),
          if (store.batch?['status'] == 'running' && read && asks.any((a) => a['status'] == 'pending'))
            Align(
              alignment: Alignment.centerRight,
              child: BusyButton.text(label: Text(left == 0 ? 'Send the answers and build it' : 'Build it, Claude decides the rest'), onPressed: () => store.batchGo(note)),
            ),
        ]),
      ),
    );
  }

  List<Widget> _answered(ThemeData theme, Json a) {
    final allowed = a['status'] == 'allowed', given = _given(a);
    if (a['tool'] != 'AskUserQuestion') return [_line(theme, allowed ? Icons.check : Icons.block, '${allowed ? 'Allowed' : 'Not allowed'}: ${a['title']}')];
    return [for (final q in askedIn(a)) _line(theme, Icons.check, '${q['question']} ${given[q['question']] ?? 'Claude decides'}')];
  }

  /// Ask them once more, with the answers they gave filled in.
  Future<void> _again(List<Json> settled) async {
    for (final a in settled) {
      final given = _given(a);
      for (final q in askedIn(a)) {
        final text = '${q['question']}', said = given[text] as String?;
        if (said == null) continue;
        final labels = {for (final o in ((q['options'] as List?) ?? const [])) '${o['label']}'};
        final picked = labels.contains(said) ? [said] : q['multiSelect'] == true ? said.split(', ') : const <String>[];
        store.setBatchDraft(_id, text, picked.isNotEmpty && picked.every(labels.contains) ? {'picked': picked, 'text': ''} : {'picked': <String>[], 'text': said, 'sent': true});
      }
    }
    await store.batchNote(_id, 'ask');
  }
}

/// The answers in an approval of Claude's questions, by question.
Json _given(Json a) => a['tool'] == 'AskUserQuestion' && a['status'] == 'answered' ? jsonDecode('${a['message']}') as Json : const {};

/// Why it takes turns with another note of its project.
String _after(Json a) => 'Built after "${a['title']}", on top of it: both change ${(a['files'] as List).join(', ')}';

Widget _line(ThemeData theme, IconData icon, String text, {Color? color}) => Padding(
      padding: const EdgeInsets.only(top: 4, right: 8, bottom: 4),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Padding(padding: const EdgeInsets.only(top: 2), child: Icon(icon, size: 16, color: color ?? theme.colorScheme.onSurfaceVariant)),
        const SizedBox(width: 8),
        Expanded(child: Text(text)),
      ]),
    );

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
  late final _text = widget.store.draftText('say:${widget.question}', original: widget.now)..addListener(() => setState(() {}));
  late final _talk = keepsTalking ? widget.store.talk : Talking(widget.store);
  String get _key => 'say:${widget.question}';
  String? _error;

  @override
  void initState() {
    super.initState();
    _talk
      ..attach(_key, _text)
      ..addListener(_talked);
  }

  void _talked() {
    if (mounted) setState(() {});
  }

  Future<void> _start() async {
    final m = ScaffoldMessenger.of(context), talk = _talk, key = _key, original = widget.now;
    setState(() => _error = null);
    await talk.record(key, label: 'An answer: ${widget.question}', done: (path, cut) async {
      final r = await talk.intoBox(key, path, original: original, cut: cut);
      if (mounted) {
        setState(() => _error = r.error);
      } else {
        final say = r.error ?? (r.elsewhere ? 'Your answer is kept: tap the mic on that question to see it.' : null);
        if (say != null && m.mounted) m.showSnackBar(SnackBar(content: Text(say)));
      }
    });
  }

  @override
  void dispose() {
    _talk
      ..removeListener(_talked)
      ..detach(_key, _text);
    if (!keepsTalking) _talk.stop();   // closed while recording: what you said is in the box when you open it again
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MicShown(talk: _talk, owner: _key, child: _sheet(context));

  void _done() {
    final t = _text.all.trim();
    _text.done();   // it's in the question's own box now, which keeps it
    Navigator.pop(context, t);
  }

  Widget _sheet(BuildContext context) => Padding(
        padding: EdgeInsets.fromLTRB(20, 0, 20, 16 + MediaQuery.viewInsetsOf(context).bottom),
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(widget.question, style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 12),
            SendKey(onSend: _talk.recordingFor(_key) || _talk.hearing(_key) ? null : _done, child: WithFiles(store: widget.store, box: _text, child: TextField(
              controller: _text,
              autofocus: true,
              minLines: 2,
              maxLines: 6,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(border: const OutlineInputBorder(), hintText: 'Write it, or tap the microphone', suffixIcon: AttachButton(store: widget.store, box: _text)),
            ))),
            if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
            const SizedBox(height: 12),
            Row(children: [
              // Expanded: "Recording 0:12, tap to stop" is long at large text sizes.
              Expanded(
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: _talk.recordingFor(_key)
                      ? BusyButton.tonal(icon: Icons.stop, label: Text('Stop (${_talk.length.inSeconds} s)'), onPressed: () async => _talk.stop())
                      : BusyButton.tonal(icon: Icons.mic_none, label: const Text('Say it'), onPressed: _start),
                ),
              ),
              const SizedBox(width: 8),
              FilledButton(
                onPressed: _talk.recordingFor(_key) || _talk.hearing(_key)
                    ? null
                    : _done,
                child: const Text('Done'),
              ),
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
        'cut_off' => (Icons.hourglass_disabled_outlined, Colors.orange, 'Cut off by your limit'),
        'stopped' => (Icons.stop_circle_outlined, null, 'Stopped'),
        'discarded' => (Icons.delete_outline, null, 'Discarded'),
        _ => (Icons.remove_circle_outline, null, 'Not started'),
      };

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final state = '${note['state']}', task = note['task_id'] as String?, r = note['report'] as Json?;
    final (icon, color, label) = look(state);
    final live = _going.contains(state);
    final assumed = [...((r?['assumptions'] as List?) ?? const []), for (final q in (note['unasked'] as List? ?? const [])) 'It wanted to ask: $q'];
    void open() => task == null
        ? showNote(context, store, note['id'] as String)
        : Navigator.push(context, MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: task)));
    return Card(
      margin: spaced(context, const EdgeInsets.only(bottom: 10)),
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
                  Text([label, projectLabel(note['project']), addedText(store.ideas[note['id']]?['created_at'] as String?)].where((x) => x.isNotEmpty).join(' · '), style: theme.textTheme.bodySmall?.copyWith(color: color)),
                ]),
              ),
              const Icon(Icons.chevron_right),
            ]),
            if ('${note['why'] ?? ''}'.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text('${note['why']}')),
            if (note['after'] case final Json a) _line(theme, Icons.layers_outlined, _after(a)),
            if (note['builds_on'] case final List on when on.isNotEmpty && state != 'merged') _line(theme, Icons.layers_outlined, 'Stands on ${on.map((x) => '"$x"').join(' and ')}: merged after ${on.length == 1 ? 'it' : 'them'}'),
            if ('${note['unread'] ?? ''}'.isNotEmpty) _line(theme, Icons.info_outline, 'Built without questions, DevOS couldn\'t read it: ${note['unread']}', color: Colors.orange),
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
            if (!live && task != null && const {'done', 'needs_you', 'failed', 'cut_off'}.contains(state))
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
