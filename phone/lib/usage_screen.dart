// Claude plan usage (milestone 4, ADR 0004): each window with its age and source, what DevOS spent, and the costliest tasks.
// Percentages are readings of the whole plan; dollars are estimates at API prices.
import 'package:flutter/material.dart';

import 'accounts_card.dart';
import 'clock.dart';
import 'store.dart';

Color usageColor(num? pct, BuildContext context) => pct == null
    ? Theme.of(context).disabledColor
    : pct >= 90
        ? Colors.red.shade400
        : pct >= 70
            ? Colors.amber.shade600
            : Theme.of(context).colorScheme.primary;

const _days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/// "17:29 (in 2 h 8 min)", or "Wed 03:59 (in 3 days)".
String resetText(String? iso) {
  final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  if (t == null) return 'reset time unknown';
  final d = t.difference(DateTime.now());
  if (d.isNegative) return 'reset at ${clock(t)}';
  final when = d.inHours >= 20 ? '${_days[t.weekday - 1]} ${clock(t)}' : clock(t);
  final left = d.inDays >= 1
      ? '${d.inDays} day${d.inDays == 1 ? '' : 's'}'
      : d.inHours >= 1
          ? '${d.inHours} h ${d.inMinutes % 60} min'
          : '${d.inMinutes} min';
  return 'resets $when (in $left)';
}

String _usd(num? v) => v == null ? '–' : v < 0.01 ? '<\$0.01' : '\$${v.toStringAsFixed(2)}';

String _tokens(Json? t) {
  if (t == null) return '';
  var n = 0;
  for (final m in t.values) {
    final u = m as Json;
    n += ((u['in'] ?? 0) as num).toInt() + ((u['out'] ?? 0) as num).toInt() + ((u['cache_read'] ?? 0) as num).toInt() + ((u['cache_write'] ?? 0) as num).toInt();
  }
  return n >= 1000 ? '${(n / 1000).toStringAsFixed(n >= 10000 ? 0 : 1)}k tokens' : '$n tokens';
}

/// One line for the task list: "Claude plan · 5 h 57% · week 52%".
class UsageLine extends StatelessWidget {
  const UsageLine({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final ws = (store.usage?['windows'] as List?)?.cast<Json>() ?? const [];
    Json? w(String name) => ws.where((x) => x['window'] == name).firstOrNull;
    final five = w('five_hour'), week = w('seven_day');
    if (five == null && week == null) return const SizedBox.shrink();
    final small = Theme.of(context).textTheme.bodySmall;
    String pct(Json? x) => x == null || x['utilization'] == null ? '–' : '${(x['utilization'] as num).round()}%';
    return InkWell(
      onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => UsageScreen(store: store))),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 6, 16, 6),
        child: Row(children: [
          Icon(Icons.speed, size: 16, color: usageColor(five?['utilization'] as num?, context)),
          const SizedBox(width: 6),
          Text('Claude plan', style: small),
          const SizedBox(width: 10),
          Text('5 h ${pct(five)}', style: small?.copyWith(color: usageColor(five?['utilization'] as num?, context), fontWeight: FontWeight.w600)),
          const SizedBox(width: 10),
          Text('week ${pct(week)}', style: small?.copyWith(color: usageColor(week?['utilization'] as num?, context), fontWeight: FontWeight.w600)),
          const Spacer(),
          Icon(Icons.chevron_right, size: 18, color: Theme.of(context).hintColor),
        ]),
      ),
    );
  }
}

class UsageScreen extends StatefulWidget {
  const UsageScreen({super.key, required this.store});
  final Store store;

  @override
  State<UsageScreen> createState() => _UsageScreenState();
}

class _UsageScreenState extends State<UsageScreen> {
  bool _refreshing = false;

  Future<void> _refresh() async {
    setState(() => _refreshing = true);
    try {
      await widget.store.refreshUsage(check: true);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _refreshing = false);
    }
  }

  @override
  void initState() {
    super.initState();
    widget.store.refreshUsage();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.store,
      builder: (context, _) {
        final u = widget.store.usage;
        final theme = Theme.of(context);
        final small = theme.textTheme.bodySmall;
        final windows = (u?['windows'] as List?)?.cast<Json>() ?? const [];
        final top = (u?['top_tasks'] as List?)?.cast<Json>() ?? const [];
        return Scaffold(
          appBar: AppBar(title: const Text('Claude usage'), actions: [
            IconButton(
              tooltip: 'Check now',
              onPressed: _refreshing ? null : _refresh,
              icon: _refreshing
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.refresh),
            ),
          ]),
          body: u == null
              ? const Center(child: CircularProgressIndicator())
              : ListView(padding: const EdgeInsets.all(16), children: [
                  AccountsCard(store: widget.store),
                  for (final w in windows) _Window(w: w),
                  if (u['poll_error'] != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Text("Couldn't check usage: ${u['poll_error']}", style: small?.copyWith(color: theme.colorScheme.error)),
                    ),
                  Text(u['note'] as String? ?? '', style: small),
                  const Divider(height: 32),
                  Text('Notify me', style: theme.textTheme.titleMedium),
                  for (final (key, title, sub) in const [
                    ('soon', 'Before a session or week ends', '30 min before your 5-hour session resets, a day before your week does'),
                    ('limit', 'When I hit a limit', 'With the time it resets'),
                    ('reset', 'When it resets', 'A new week, or a fresh session after one at least half used'),
                    ('percent', 'At 70% and 90%', 'Of your session or week'),
                  ])
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(title),
                      subtitle: Text(sub),
                      value: (u['notify'] as Json?)?[key] != false,
                      onChanged: (v) => widget.store.setUsageNotify({key: v}).catchError((Object e) {
                        if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
                      }),
                    ),
                  const Divider(height: 32),
                  Text('What DevOS used', style: theme.textTheme.titleMedium),
                  const SizedBox(height: 8),
                  _Spent(label: 'Today', s: u['today'] as Json),
                  _Spent(label: 'Last 7 days', s: u['week'] as Json),
                  if (top.isNotEmpty) ...[
                    const SizedBox(height: 16),
                    Text('Costliest tasks, last 7 days', style: theme.textTheme.titleSmall),
                    for (final t in top)
                      ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        title: Text(t['prompt'] as String, maxLines: 1, overflow: TextOverflow.ellipsis),
                        subtitle: Text([t['project'], _tokens(t['tokens'] as Json?)].where((x) => x != null && x != '').join(' · ')),
                        trailing: Text('≈ ${_usd(t['cost_usd'] as num?)}'),
                      ),
                  ],
                ]),
        );
      },
    );
  }
}

class _Window extends StatelessWidget {
  const _Window({required this.w});
  final Json w;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final pct = w['utilization'] as num?;
    final stale = w['stale'] == true;
    final asOf = DateTime.tryParse(w['as_of'] as String? ?? '')?.toLocal();
    final small = theme.textTheme.bodySmall?.copyWith(color: stale ? theme.disabledColor : null);
    return Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
          Expanded(child: Text(w['label'] as String, style: theme.textTheme.titleMedium)),
          Text(pct == null ? '–' : '${pct.toStringAsFixed(pct is int || pct == pct.roundToDouble() ? 0 : 1)}%',
              style: theme.textTheme.headlineSmall?.copyWith(color: stale ? theme.disabledColor : usageColor(pct, context), fontWeight: FontWeight.w600)),
        ]),
        const SizedBox(height: 6),
        ClipRRect(
          borderRadius: BorderRadius.circular(4),
          child: LinearProgressIndicator(
            value: pct == null ? 0 : (pct / 100).clamp(0, 1).toDouble(),
            minHeight: 8,
            color: stale ? theme.disabledColor : usageColor(pct, context),
            backgroundColor: theme.colorScheme.surfaceContainerHighest,
          ),
        ),
        const SizedBox(height: 6),
        Text(w['reset_since'] != null ? 'Reset at ${clock(DateTime.parse(w['reset_since'] as String).toLocal())}, no reading since' : resetText(w['resets_at'] as String?),
            style: theme.textTheme.bodySmall),
        Text(
          'as of ${asOf == null ? '?' : clock(asOf)} · ${w['source']}${stale ? ' · old reading' : ''}'
          '${w['poll_lagging'] == true ? ' · a newer check read lower, so this keeps the task\'s reading' : ''}',
          style: small,
        ),
      ]),
    );
  }
}

class _Spent extends StatelessWidget {
  const _Spent({required this.label, required this.s});
  final String label;
  final Json s;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: Row(children: [
          SizedBox(width: 96, child: Text(label)),
          Expanded(
            child: Text('${s['tasks']} tasks ≈ ${_usd(s['tasks_usd_estimate'] as num?)} · ${s['thoughts']} thoughts sorted ≈ ${_usd(s['router_usd_estimate'] as num?)}',
                style: Theme.of(context).textTheme.bodySmall),
          ),
        ]),
      );
}
