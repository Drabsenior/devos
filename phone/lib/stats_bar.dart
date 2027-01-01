// The Claude plan's session and week, always in sight on the Mac's workspace, under the chats on the left (asked 2026-12-31;
// on top of the page until then: "important ... to be visible in front"). The arrow beside them shows the rest, above
// them: what DevOS spent today, and what runs, waits for you, is ready to review and is due. Each opens its page. The left
// bar unfolds the same ones (desktop_shell.dart).
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'clock.dart';
import 'due_screen.dart' show DueScreen;
import 'jobs_screen.dart' show JobsScreen, jobsWorking;
import 'look.dart';
import 'sessions.dart' show tokenLabel;
import 'store.dart';
import 'usage_screen.dart' show UsageScreen, usageColor;


/// "resets 17:29", or "resets Wed 03:59".
String _resets(Json? w) {
  if (w == null) return 'no reading yet';
  if (w['reset_since'] != null) return 'just reset';
  final at = DateTime.tryParse(w['resets_at'] as String? ?? '')?.toLocal();
  if (at == null) return 'reset time unknown';
  final far = at.difference(DateTime.now()).inHours >= 20;
  return 'resets ${far ? '${const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][at.weekday - 1]} ' : ''}${clock(at)}';
}

/// The numbers that aren't always in front.
enum Num { tokens, working, needs, review, due }

typedef NumberNow = ({Num of, String label, String value, String sub, Color? color});

List<NumberNow> otherNumbers(Store store) {
  final today = store.usage?['today'] as Json?;
  final used = tokenLabel((today?['tasks_tokens'] as num? ?? 0).toInt()).replaceFirst(' tokens', '');
  final tasks = store.tasks.values.where((t) => t['done_at'] == null);
  final needs = store.openNeeds.length + store.pending().length + tasks.where((t) => t['status'] == 'needs_you').length;
  final review = tasks.where((t) => const {'done', 'failed'}.contains(t['status'])).length;
  final due = ((store.due?['items'] as List?) ?? const []).cast<Json>().where((i) => (i['days'] as num) <= 0).toList();
  final late = due.where((i) => (i['days'] as num) < 0).length;
  return [
    (of: Num.tokens, label: 'Tokens today', value: used.isEmpty ? '–' : used, sub: today == null ? '' : '${today['tasks']} task${today['tasks'] == 1 ? '' : 's'}', color: null),
    (of: Num.working, label: 'Working', value: '${jobsWorking(store)}', sub: 'right now', color: null),
    (of: Num.needs, label: 'Needs you', value: '$needs', sub: needs == 0 ? 'nothing waits' : 'waiting', color: needs > 0 ? Colors.amber.shade600 : null),
    (of: Num.review, label: 'To review', value: '$review', sub: 'finished builds', color: null),
    (of: Num.due, label: 'Due', value: store.due == null ? '–' : '${due.length}', sub: late > 0 ? 'incl. $late late' : 'today', color: late > 0 ? Colors.red.shade400 : null),
  ];
}

class StatsBar extends StatefulWidget {
  const StatsBar({super.key, required this.store, required this.open, required this.onNeeds});
  final Store store;
  final void Function(Widget page) open;
  final VoidCallback onNeeds;

  @override
  State<StatsBar> createState() => _StatsBarState();
}

class _StatsBarState extends State<StatsBar> {
  static const _key = 'stats_all';
  bool _all = false;   // kept on this Mac

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((p) {
      if (mounted && p.getBool(_key) == true) setState(() => _all = true);
    }).ignore();
  }

  void _toggle() {
    setState(() => _all = !_all);
    SharedPreferences.getInstance().then((p) => p.setBool(_key, _all)).ignore();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), store = widget.store, open = widget.open;
    final ws = (store.usage?['windows'] as List?)?.cast<Json>() ?? const [];
    Json? w(String n) => ws.where((x) => x['window'] == n).firstOrNull;
    void usage() => open(UsageScreen(store: store));
    void jobs() => open(JobsScreen(store: store));

    Widget plan(String label, Json? x) {
      final pct = x?['utilization'] as num?;
      final color = x?['stale'] == true ? theme.disabledColor : usageColor(pct, context);
      return _Stat(label: label, value: pct == null ? '–' : '${pct.round()}%', sub: _resets(x), color: color, bar: pct == null ? 0 : (pct / 100).clamp(0, 1).toDouble(), onTap: usage);
    }

    return Padding(
      padding: const EdgeInsets.fromLTRB(6, 4, 6, 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
        if (_all) ...[
          for (final n in otherNumbers(store))
            _Number(
              n,
              onTap: switch (n.of) {
                Num.tokens => usage,
                Num.working || Num.review => jobs,
                Num.needs => n.value == '0' ? null : widget.onNeeds,
                Num.due => () => open(DueScreen(store: store)),
              },
            ),
          const Divider(height: 8),
        ],
        Stack(children: [
          plan('Claude session', w('five_hour')),
          Positioned(
            top: 0,
            right: 0,
            child: IconButton(
              tooltip: _all ? 'Only session and week' : 'More numbers',
              iconSize: 18,
              visualDensity: VisualDensity.compact,
              icon: Icon(_all ? Icons.expand_more : Icons.expand_less),
              onPressed: _toggle,
            ),
          ),
        ]),
        plan('Claude week', w('seven_day')),
      ]),
    );
  }
}

/// One of the other numbers, on a line of its own.
class _Number extends StatelessWidget {
  const _Number(this.n, {required this.onTap});
  final NumberNow n;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final quiet = theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant);
    return InkWell(
      borderRadius: rounded(context, 8),
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
        child: Row(children: [
          Text(n.label, style: quiet),
          const SizedBox(width: 8),
          Expanded(child: Text(n.sub, style: quiet?.copyWith(color: theme.colorScheme.outline), maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.end)),
          const SizedBox(width: 8),
          Text(n.value, style: theme.textTheme.labelLarge?.copyWith(color: n.color)),
        ]),
      ),
    );
  }
}

class _Stat extends StatelessWidget {
  const _Stat({required this.label, required this.value, required this.sub, this.color, this.bar, required this.onTap});
  final String label, value, sub;
  final Color? color;
  final double? bar;   // how full, for the plan's windows
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final quiet = theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant);
    return InkWell(
      borderRadius: rounded(context, 8),
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(label, style: quiet, maxLines: 1, overflow: TextOverflow.ellipsis),
          Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
            Text(value, style: theme.textTheme.titleMedium?.copyWith(color: color, fontWeight: FontWeight.w600)),
            const SizedBox(width: 6),
            Expanded(child: Text(sub, style: quiet, maxLines: 1, overflow: TextOverflow.ellipsis)),
          ]),
          if (bar != null)
            Padding(
              padding: const EdgeInsets.only(top: 3),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(2),
                child: LinearProgressIndicator(value: bar, minHeight: 4, color: color, backgroundColor: theme.colorScheme.surfaceContainerHighest),
              ),
            ),
        ]),
      ),
    );
  }
}
