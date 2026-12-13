import 'package:flutter/material.dart';

import 'store.dart';

class PairScreen extends StatefulWidget {
  const PairScreen({super.key, required this.store});
  final Store store;

  @override
  State<PairScreen> createState() => _PairScreenState();
}

class _PairScreenState extends State<PairScreen> {
  final _ctl = TextEditingController(text: Store.prefill);
  String? _error;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Pair with your Mac')),
      body: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('Paste the pairing link the DevOS companion printed on the Mac (devos://pair?…). '
              'Tailscale must be connected on this phone.'),
          const SizedBox(height: 12),
          TextField(controller: _ctl, maxLines: 3, decoration: InputDecoration(border: const OutlineInputBorder(), errorText: _error)),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: () {
              final p = Pairing.parse(_ctl.text);
              if (p == null) return setState(() => _error = "That isn't a DevOS pairing link.");
              widget.store.pair(p);
            },
            child: const Text('Pair'),
          ),
        ]),
      ),
    );
  }
}

class ConnectionChip extends StatelessWidget {
  const ConnectionChip({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final color = store.live ? Colors.green : (store.lostSince != null ? Colors.red : Colors.amber);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 8),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(Icons.circle, size: 10, color: color),
        const SizedBox(width: 6),
        ConstrainedBox(constraints: const BoxConstraints(maxWidth: 170), child: Text(store.status, style: const TextStyle(fontSize: 12), overflow: TextOverflow.ellipsis)),
      ]),
    );
  }
}

const _statusLabels = {
  'running': 'Running',
  'waiting_approval': 'Needs you',
  'done': 'Done',
  'failed': 'Failed',
  'interrupted': 'Interrupted',
};

class TasksScreen extends StatelessWidget {
  const TasksScreen({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    final tasks = store.sortedTasks;
    final waiting = store.pending();
    return Scaffold(
      appBar: AppBar(title: const Text('DevOS'), actions: [
        ConnectionChip(store: store),
        PopupMenuButton<String>(
          onSelected: (_) => store.unpair(),
          itemBuilder: (_) => const [PopupMenuItem(value: 'unpair', child: Text('Unpair this phone'))],
        ),
      ]),
      body: Column(children: [
        if (waiting.isNotEmpty)
          Card(
            margin: const EdgeInsets.all(12),
            color: Theme.of(context).colorScheme.tertiaryContainer,
            child: ListTile(
              leading: const Icon(Icons.front_hand),
              title: Text('${waiting.length} request${waiting.length == 1 ? '' : 's'} waiting for you'),
              subtitle: Text(waiting.first['title'] as String, maxLines: 1, overflow: TextOverflow.ellipsis),
              onTap: () => _open(context, waiting.first['task_id'] as String),
            ),
          ),
        Expanded(
          child: tasks.isEmpty
              ? const Center(child: Text('No tasks yet. Start one with "New task".'))
              : ListView.separated(
                  itemCount: tasks.length,
                  separatorBuilder: (_, _) => const Divider(height: 1),
                  itemBuilder: (context, i) {
                    final t = tasks[i];
                    return ListTile(
                      title: Text(t['prompt'] as String, maxLines: 2, overflow: TextOverflow.ellipsis),
                      subtitle: Text('${t['project']} · ${_statusLabels[t['status']] ?? t['status']}'),
                      trailing: _statusIcon(t['status'] as String),
                      onTap: () => _open(context, t['id'] as String),
                    );
                  },
                ),
        ),
      ]),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: store.live ? () => _newTask(context) : null,
        icon: const Icon(Icons.add),
        label: const Text('New task'),
      ),
    );
  }

  void _open(BuildContext context, String id) =>
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: id)));

  Future<void> _newTask(BuildContext context) async {
    store.refreshProjects();
    final id = await showModalBottomSheet<String>(context: context, isScrollControlled: true, builder: (_) => NewTaskSheet(store: store));
    if (id != null && context.mounted) _open(context, id);
  }
}

Widget _statusIcon(String status) => switch (status) {
      'running' => const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
      'waiting_approval' => const Icon(Icons.front_hand, color: Colors.orange),
      'done' => const Icon(Icons.check_circle, color: Colors.green),
      'failed' => const Icon(Icons.error, color: Colors.red),
      _ => const Icon(Icons.pause_circle),
    };

class NewTaskSheet extends StatefulWidget {
  const NewTaskSheet({super.key, required this.store});
  final Store store;

  @override
  State<NewTaskSheet> createState() => _NewTaskSheetState();
}

class _NewTaskSheetState extends State<NewTaskSheet> {
  final _prompt = TextEditingController();
  String? _project, _error;
  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store,
      builder: (context, _) {
        final projects = widget.store.projects;
        return Padding(
          padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + MediaQuery.of(context).viewInsets.bottom),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text('New task', style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 12),
            DropdownButtonFormField<String>(
              initialValue: _project,
              decoration: const InputDecoration(labelText: 'Project', border: OutlineInputBorder()),
              items: [for (final p in projects) DropdownMenuItem(value: p, child: Text(p))],
              onChanged: (v) => setState(() => _project = v),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _prompt,
              minLines: 3,
              maxLines: 8,
              decoration: InputDecoration(labelText: 'What should the agent do?', border: const OutlineInputBorder(), errorText: _error),
            ),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: _busy || _project == null ? null : _start,
              child: Text(_busy ? 'Starting…' : 'Start'),
            ),
          ]),
        );
      },
    );
  }

  Future<void> _start() async {
    setState(() => _busy = true);
    try {
      final id = await widget.store.startTask(_project!, _prompt.text);
      if (mounted) Navigator.of(context).pop(id);
    } catch (e) {
      setState(() {
        _busy = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }
}

class TaskScreen extends StatelessWidget {
  const TaskScreen({super.key, required this.store, required this.taskId});
  final Store store;
  final String taskId;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final t = store.tasks[taskId];
        final entries = store.log[taskId] ?? const [];
        final waiting = store.pending(taskId);
        return Scaffold(
          appBar: AppBar(
            title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(t?['project'] as String? ?? 'Task'),
              Text(_statusLabels[t?['status']] ?? (t?['status'] as String? ?? ''), style: Theme.of(context).textTheme.bodySmall),
            ]),
            actions: [ConnectionChip(store: store)],
          ),
          body: Column(children: [
            if (t != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
                child: Text(t['prompt'] as String, style: Theme.of(context).textTheme.titleMedium),
              ),
            Expanded(
              child: ListView.builder(
                padding: const EdgeInsets.all(12),
                itemCount: entries.length,
                itemBuilder: (context, i) => _Entry(e: entries[i]),
              ),
            ),
            for (final a in waiting) _ApprovalCard(store: store, approval: a),
          ]),
        );
      },
    );
  }
}

class _Entry extends StatelessWidget {
  const _Entry({required this.e});
  final Json e;

  @override
  Widget build(BuildContext context) {
    final d = e['data'] as Json;
    const mono = TextStyle(fontFamily: 'monospace', fontSize: 12);
    final Widget child = switch (e['kind']) {
      'text' => Text(d['text'] as String),
      'tool' => Text('→ ${d['title']}', style: mono.copyWith(fontWeight: FontWeight.w600)),
      'tool_result' => Text(d['preview'] as String, maxLines: 6, overflow: TextOverflow.ellipsis,
          style: mono.copyWith(color: d['is_error'] == true ? Colors.red : Colors.grey)),
      'approval' => Text(switch (d['status']) {
          'pending' => '✋ Asked: ${d['title']}',
          'allowed' => '✓ Allowed from the phone',
          'denied' => '✗ Denied from the phone',
          _ => '… Request ${d['status']}',
        }, style: const TextStyle(fontStyle: FontStyle.italic)),
      'result' => Text(d['ok'] == true ? '✔ Finished: ${d['text']}' : '✘ Failed: ${d['text']}',
          style: TextStyle(fontWeight: FontWeight.bold, color: d['ok'] == true ? Colors.green : Colors.red)),
      'error' => Text('Error: ${d['message']}', style: const TextStyle(color: Colors.red)),
      _ => Text('${e['kind']}', style: mono),
    };
    return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: child);
  }
}

class _ApprovalCard extends StatefulWidget {
  const _ApprovalCard({required this.store, required this.approval});
  final Store store;
  final Json approval;

  @override
  State<_ApprovalCard> createState() => _ApprovalCardState();
}

class _ApprovalCardState extends State<_ApprovalCard> {
  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    final a = widget.approval;
    return SafeArea(
      top: false,
      child: Card(
        margin: const EdgeInsets.all(12),
        color: Theme.of(context).colorScheme.tertiaryContainer,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Text('The agent wants to:', style: TextStyle(fontWeight: FontWeight.bold)),
            const SizedBox(height: 6),
            Text(a['title'] as String, style: const TextStyle(fontFamily: 'monospace')),
            const SizedBox(height: 10),
            Row(children: [
              Expanded(child: OutlinedButton(onPressed: _busy ? null : () => _send('deny'), child: const Text('Deny'))),
              const SizedBox(width: 12),
              Expanded(child: FilledButton(onPressed: _busy ? null : () => _send('allow'), child: const Text('Allow'))),
            ]),
          ]),
        ),
      ),
    );
  }

  Future<void> _send(String decision) async {
    setState(() => _busy = true);
    try {
      await widget.store.answer(widget.approval['id'] as String, decision);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
      if (mounted) setState(() => _busy = false);
    }
  }
}
