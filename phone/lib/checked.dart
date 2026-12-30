// What DevOS found out by itself (asked 2026-12-27: "it keeps showing tasks I already finished … just check the code and
// make sure whether it's done", ADR 0027). The Mac looks in the code and git; here you see what it closed and why (with
// Undo), what waits for your review, and the few things only you can do: a deploy by hand, or a test, and how you want
// to test it. It never asks whether code is done.
import 'package:flutter/material.dart';

import 'busy.dart';
import 'due_screen.dart' show openDue;
import 'ideas_screen.dart' show projectLabel;
import 'prompts_screen.dart' show ago;
import 'screens.dart' show TaskScreen;
import 'store.dart';

/// A thread's, note's, reminder's or activity's check, if there's something to say.
Json? checkOf(Json? item) => item?['check'] as Json?;
bool closedByCheck(Json? item) => checkOf(item)?['closed'] == true;

/// The few words for a row ("Partly done. Left: …"), or null.
String? checkLine(Json? item) {
  final l = '${checkOf(item)?['line'] ?? ''}';
  return l.isEmpty ? null : l;
}

IconData _icon(Object? state) => switch (state) {
  'done' => Icons.verified_outlined,
  'review' => Icons.rate_review_outlined,
  'partly' => Icons.timelapse,
  'step' => Icons.back_hand_outlined,
  'waiting' => Icons.manage_search,
  _ => Icons.fact_check_outlined,
};

/// Under a row: what the check found, with its mark. Nothing when there's nothing to say.
class CheckLine extends StatelessWidget {
  const CheckLine(this.item, {super.key});
  final Json? item;

  @override
  Widget build(BuildContext context) {
    final line = checkLine(item);
    if (line == null) return const SizedBox.shrink();
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.only(top: 3),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(_icon(checkOf(item)!['state']), size: 15, color: theme.colorScheme.primary),
        const SizedBox(width: 5),
        Expanded(child: Text(line, maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.primary))),
      ]),
    );
  }
}

/// A step only you can do. A test: how do you want to test it, then did it work. Anything else: done, or not yet.
class StepCard extends StatelessWidget {
  const StepCard({super.key, required this.store, required this.kind, required this.id, required this.check, this.about, this.onOpen, this.onDone});
  final Store store;
  final String kind, id;
  final Json check;

  /// "shop · Coupon codes", when the card isn't on the item's own page.
  final String? about;
  final VoidCallback? onOpen, onDone;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final ways = (check['ways'] as List? ?? const []).cast<Json>();
    final way = (check['way'] as num?)?.toInt();
    final picked = way != null && way < ways.length ? ways[way] : null;
    final choose = ways.isNotEmpty && picked == null;
    Future<void> say(String a, {int? n}) async {
      await store.checkAct(kind, id, a, way: n);
      if (a == 'yes') onDone?.call();
    }

    Future<void> pick(int n, Json w) async {
      final m = ScaffoldMessenger.maybeOf(context);
      await say('way', n: n);
      if (w['by'] == 'claude') m?.showSnackBar(const SnackBar(content: Text('Claude is testing it now, as a build.')));
    }

    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 12, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (about != null)
            InkWell(
              onTap: onOpen,
              child: Row(children: [
                Expanded(child: Text(about!, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall)),
                if (onOpen != null) const Icon(Icons.chevron_right, size: 18),
              ]),
            ),
          Text(choose ? 'How do you want to test it?' : '${check['ask']}', style: theme.textTheme.titleMedium),
          const SizedBox(height: 2),
          Text('The code is done. Left for you: ${check['step']}', style: theme.textTheme.bodySmall),
          if (picked != null) ...[const SizedBox(height: 8), Text('${picked['how']}')],
          if (choose)
            for (final (n, w) in ways.indexed)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: _WayButton(way: w, onPick: () => pick(n, w)),
              ),
          const SizedBox(height: 8),
          Wrap(spacing: 8, children: [
            if (choose)
              BusyButton.text(onPressed: () => say('yes'), label: const Text('Already tested, it works'))
            else
              BusyButton.tonal(onPressed: () => say('yes'), label: Text(check['step_kind'] == 'test' ? 'Yes, it works' : 'Yes')),
            if (choose) BusyButton.text(onPressed: () => say('no'), label: const Text('Not now')) else BusyButton.outlined(onPressed: () => say('no'), label: const Text('Not yet')),
          ]),
        ]),
      ),
    );
  }
}

/// One way to test it: what it's called, who does it, and how.
class _WayButton extends StatefulWidget {
  const _WayButton({required this.way, required this.onPick});
  final Json way;
  final Future<void> Function() onPick;
  @override
  State<_WayButton> createState() => _WayButtonState();
}

class _WayButtonState extends State<_WayButton> {
  bool _busy = false;

  Future<void> _pick() async {
    final m = ScaffoldMessenger.maybeOf(context);
    setState(() => _busy = true);
    try {
      await widget.onPick();
    } catch (e) {
      m?.showSnackBar(SnackBar(content: Text(busyError(e))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), claude = widget.way['by'] == 'claude';
    return Material(
      color: theme.colorScheme.surfaceContainerHighest,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: _busy ? null : _pick,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            _busy
                ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                : Icon(claude ? Icons.smart_toy_outlined : Icons.touch_app_outlined, size: 20, color: theme.colorScheme.primary),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${widget.way['label']}${claude ? ' · Claude does it' : ''}', style: theme.textTheme.titleSmall),
                Text('${widget.way['how']}', maxLines: 3, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall),
              ]),
            ),
          ]),
        ),
      ),
    );
  }
}

/// On an item's own page: what DevOS found in the code, the evidence, and Undo when it closed it.
class CheckCard extends StatelessWidget {
  const CheckCard({super.key, required this.store, required this.kind, required this.item, this.onDone});
  final Store store;
  final String kind;
  final Json item;

  /// After a step was answered yes, or a closed item was put back.
  final VoidCallback? onDone;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final c = checkOf(item);
    final state = c?['state'], says = '${c?['says'] ?? ''}', id = item['id'] as String;
    if (c == null || state == 'building' || state == 'not_code' || (says.isEmpty && checkLine(item) == null)) return const SizedBox.shrink();
    if (c['ask'] != null) return Padding(padding: const EdgeInsets.only(top: 8), child: StepCard(store: store, kind: kind, id: id, check: c, onDone: onDone));
    final closed = c['closed'] == true;
    final evidence = (c['evidence'] as List? ?? const []).cast<String>();
    final head = switch (state) {
      'done' => closed ? 'DevOS closed this: it is already done' : 'Done',
      'review' => 'Built, waiting for your review',
      'partly' => 'Partly done',
      'step' => 'The code is done',
      'waiting' => 'Checking the code first…',
      _ => 'DevOS looked in the code',
    };
    return Card(
      margin: const EdgeInsets.only(top: 8, bottom: 8),
      color: closed ? theme.colorScheme.secondaryContainer : null,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 12, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            Icon(_icon(state), size: 18, color: theme.colorScheme.primary),
            const SizedBox(width: 8),
            Expanded(child: Text(head, style: theme.textTheme.titleSmall)),
          ]),
          if (says.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(says)),
          if (state == 'partly') Padding(padding: const EdgeInsets.only(top: 4), child: Text('Left: ${c['left']}')),
          if (state == 'step') Padding(padding: const EdgeInsets.only(top: 4), child: Text('Left for you: ${c['step']}. DevOS asks again in a few days.')),
          for (final e in evidence)
            Padding(padding: const EdgeInsets.only(top: 4), child: Text(e, maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall?.copyWith(fontFamily: 'monospace'))),
          Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
            if (closed)
              BusyButton.text(
                icon: Icons.undo,
                onPressed: () async {
                  await store.checkAct(kind, id, 'undo');
                  onDone?.call();
                },
                label: const Text('Undo: not done'),
              ),
            if (state == 'review' && c['task_id'] != null)
              TextButton(
                onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: c['task_id'] as String))),
                child: const Text('Review it'),
              ),
            if (!closed && state != 'waiting' && c['task_id'] == null) BusyButton.text(onPressed: () => store.checkAct(kind, id, 'again'), label: const Text('Check again')),
            if (c['at'] != null) Text('Checked ${ago(c['at'] as String?)}', style: theme.textTheme.bodySmall),
          ]),
        ]),
      ),
    );
  }
}

String _about(Json x) => '${x['reminder'] == true ? 'Reminder' : projectLabel(x['project'])} · ${x['title']}';
Future<void> _open(BuildContext context, Store store, Json x) => openDue(context, store, {'source': x['kind'], 'id': x['id'], if (x['reminder'] == true) 'kind': 'reminder'});
List<Json> _list(Store s, String k) => (s.checks?[k] as List? ?? const []).cast<Json>();

/// On Home: what only you can do, and what DevOS closed today. Nothing when there's neither.
class ChecksCard extends StatelessWidget {
  const ChecksCard({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final steps = _list(store, 'steps');
    final today = DateUtils.dateOnly(DateTime.now());
    final closed = _list(store, 'closed').where((x) => !(DateTime.tryParse('${x['closed_at']}')?.toLocal() ?? DateTime(2000)).isBefore(today)).toList();
    if (steps.isEmpty && closed.isEmpty) return const SizedBox.shrink();
    void all() => Navigator.push(context, MaterialPageRoute(builder: (_) => ChecksScreen(store: store)));
    return Card(
      child: Column(children: [
        if (steps.isNotEmpty)
          ListTile(
            leading: const Icon(Icons.back_hand_outlined),
            title: Text(steps.length == 1 ? 'One thing only you can do' : '${steps.length} things only you can do'),
            subtitle: Text(steps.take(2).map((x) => '${(x['check'] as Json)['step']}').join(' · '), maxLines: 2, overflow: TextOverflow.ellipsis),
            trailing: const Icon(Icons.chevron_right),
            onTap: all,
          ),
        if (closed.isNotEmpty)
          ListTile(
            leading: const Icon(Icons.verified_outlined),
            title: Text('DevOS closed ${closed.length} finished ${closed.length == 1 ? 'item' : 'items'} today'),
            subtitle: Text(closed.take(2).map((x) => '${x['title']}').join(' · '), maxLines: 2, overflow: TextOverflow.ellipsis),
            trailing: const Icon(Icons.chevron_right),
            onTap: all,
          ),
      ]),
    );
  }
}

/// Everything the checks came to: your steps, what waits for your review, and what was closed (with why, and Undo).
class ChecksScreen extends StatefulWidget {
  const ChecksScreen({super.key, required this.store});
  final Store store;
  @override
  State<ChecksScreen> createState() => _ChecksScreenState();
}

class _ChecksScreenState extends State<ChecksScreen> {
  @override
  void initState() {
    super.initState();
    widget.store.refreshChecks().catchError((_) {});
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.store,
    builder: (context, _) {
      final theme = Theme.of(context), store = widget.store, v = store.checks;
      final steps = _list(store, 'steps'), review = _list(store, 'review'), closed = _list(store, 'closed');
      final checking = (v?['checking'] as num?)?.toInt() ?? 0;
      Widget header(String t, int n) => Padding(
        padding: const EdgeInsets.fromLTRB(4, 16, 4, 6),
        child: Text('$t · $n', style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
      );
      return Scaffold(
        appBar: AppBar(title: const Text('Checked by DevOS')),
        body: RefreshIndicator(
          onRefresh: store.refreshChecks,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 32),
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
                child: Text(
                  [
                    'DevOS looks in the code and git whether open items are already done, so you don\'t have to say.',
                    if (v?['on'] == false) 'It is turned off on the Mac.'
                    else if (v?['paused'] != null) 'Waiting now: ${v!['paused']}.',
                    if (checking > 0) '$checking still to check.',
                    if (v?['last_at'] != null) 'Last look ${ago(v!['last_at'] as String?)}.',
                  ].join(' '),
                  style: theme.textTheme.bodySmall,
                ),
              ),
              if (steps.isNotEmpty) header('Only you can do these', steps.length),
              for (final x in steps)
                StepCard(key: ValueKey('step-${x['kind']}-${x['id']}'), store: store, kind: x['kind'] as String, id: x['id'] as String, check: x['check'] as Json, about: _about(x), onOpen: () => _open(context, store, x)),
              if (review.isNotEmpty) header('Built, waiting for your review', review.length),
              for (final x in review)
                Card(
                  margin: const EdgeInsets.only(bottom: 8),
                  child: ListTile(
                    leading: Icon(_icon('review')),
                    title: Text('${x['title']}', maxLines: 2, overflow: TextOverflow.ellipsis),
                    subtitle: Text('${projectLabel(x['project'])} · ${(x['check'] as Json)['branch'] ?? 'its own branch'}', maxLines: 2, overflow: TextOverflow.ellipsis),
                    onTap: () {
                      final task = (x['check'] as Json)['task_id'] as String?;
                      if (task == null) {
                        _open(context, store, x);
                      } else {
                        Navigator.push(context, MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: task)));
                      }
                    },
                  ),
                ),
              if (closed.isNotEmpty) header('Closed: already done', closed.length),
              for (final x in closed)
                Card(
                  margin: const EdgeInsets.only(bottom: 8),
                  child: InkWell(
                    borderRadius: BorderRadius.circular(12),
                    onTap: () => _open(context, store, x),
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                        Text('${x['title']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.titleSmall),
                        Text('${_about(x).split(' · ').first} · closed ${ago(x['closed_at'] as String?)}', style: theme.textTheme.bodySmall),
                        if ('${(x['check'] as Json)['says'] ?? ''}'.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text('${(x['check'] as Json)['says']}')),
                        for (final e in ((x['check'] as Json)['evidence'] as List? ?? const []).take(2))
                          Padding(padding: const EdgeInsets.only(top: 4), child: Text('$e', maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall?.copyWith(fontFamily: 'monospace'))),
                        Align(
                          alignment: Alignment.centerLeft,
                          child: BusyButton.text(icon: Icons.undo, onPressed: () => store.checkAct(x['kind'] as String, x['id'] as String, 'undo'), label: const Text('Undo: not done')),
                        ),
                      ]),
                    ),
                  ),
                ),
              if (steps.isEmpty && review.isEmpty && closed.isEmpty)
                const Padding(padding: EdgeInsets.all(24), child: Text('Nothing here yet. What DevOS finds already done shows here, with the commit or file that shows it.', textAlign: TextAlign.center)),
            ],
          ),
        ),
      );
    },
  );
}
