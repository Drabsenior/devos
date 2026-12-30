// The end-of-day summary (asked 2026-12-26: "a summary of what I did on the day … I don't know what task I did, what I
// didn't"). The Mac writes it at 9 pm and pushes it; it opens as a chat ([BriefScreen] with day: true). Here: its card
// (Home once it's written, Threads always) and the earlier days.
import 'package:flutter/material.dart';

import 'brief_screen.dart';
import 'store.dart';

String dayCounts(Json s) => [
      '${s['finished']} finished',
      '${s['started']} not finished',
      if ((s['other'] as num? ?? 0) > 0) '${s['other']} other',
    ].join(' · ');

/// Today's summary, or when it comes and a way to have it now.
class DayCard extends StatefulWidget {
  const DayCard({super.key, required this.store});
  final Store store;
  @override
  State<DayCard> createState() => _DayCardState();
}

class _DayCardState extends State<DayCard> {
  bool _writing = false;

  Future<void> _write() async {
    final nav = Navigator.of(context), m = ScaffoldMessenger.of(context);
    setState(() => _writing = true);
    try {
      final id = await widget.store.makeDaySummary();
      if (id == null) {
        m.showSnackBar(const SnackBar(content: Text('Nothing recorded today yet.')));
      } else {
        nav.push(MaterialPageRoute(builder: (_) => BriefScreen(store: widget.store, chatId: id, day: true)));
      }
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _writing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.store.daySummary;
    return Card(
      child: ListTile(
        leading: const Icon(Icons.nights_stay_outlined),
        title: Text(s == null ? 'End-of-day summary' : 'What you did today'),
        subtitle: Text(s == null ? 'Comes at 9 pm: what you finished and what you started. Tap for earlier days.' : dayCounts(s)),
        trailing: s != null
            ? const Icon(Icons.chevron_right)
            : _writing
            ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
            : TextButton(onPressed: _write, child: const Text('Write now')),
        onTap: () => Navigator.push(
          context,
          MaterialPageRoute(builder: (_) => s == null ? DaysScreen(store: widget.store) : BriefScreen(store: widget.store, chatId: s['chat_id'] as String, day: true)),
        ),
      ),
    );
  }
}

/// Every day summed up so far, newest first.
class DaysScreen extends StatefulWidget {
  const DaysScreen({super.key, required this.store, this.days});
  final Store store;
  final List<Json>? days;   // given in tests; else asked of the Mac
  @override
  State<DaysScreen> createState() => _DaysScreenState();
}

class _DaysScreenState extends State<DaysScreen> {
  late List<Json>? _days = widget.days;
  String? _error;

  @override
  void initState() {
    super.initState();
    if (_days == null) _load();
  }

  Future<void> _load() async {
    try {
      final d = await widget.store.days();
      if (mounted) {
        setState(() {
          _days = d;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  String _name(String day) {
    final d = DateTime.tryParse(day);
    if (d == null) return day;
    final n = DateUtils.dateOnly(DateTime.now()).difference(d).inHours / 24;
    if (n.round() == 0) return 'Today';
    if (n.round() == 1) return 'Yesterday';
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return '${days[d.weekday - 1]} ${d.day} ${months[d.month - 1]}';
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Your days')),
        body: RefreshIndicator(
          onRefresh: _load,
          child: ListView(padding: const EdgeInsets.fromLTRB(12, 8, 12, 40), children: [
            if (_error != null) Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            if (_days == null && _error == null) const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator())),
            if (_days?.isEmpty ?? false)
              const Padding(padding: EdgeInsets.all(16), child: Text('No summaries yet. The first one comes at 9 pm.')),
            for (final d in _days ?? const <Json>[])
              Card(
                child: ListTile(
                  title: Text(_name('${d['day']}')),
                  subtitle: Text(dayCounts(d)),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => BriefScreen(store: widget.store, chatId: d['chat_id'] as String, day: true))),
                ),
              ),
          ]),
        ),
      );
}
