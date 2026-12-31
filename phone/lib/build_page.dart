// The build's page gives its room to the log (asked 2026-12-30: "that content is being squished by the selectable things at
// the bottom and the session name … and tasks on the top", ADR 0046): one bar on top, with the rest in a menu; what Claude is
// waiting for folded into a slim bar; and the whole log on a page of its own.
import 'package:flutter/material.dart';

import 'chat_build.dart' show chatOf, openChatOf;
import 'choices.dart' show buildChoice, readyTo;
import 'files.dart';
import 'look.dart';
import 'notices.dart' show NoticesScreen;
import 'project_picker.dart' show ProjectButton;
import 'run_status.dart';
import 'screens.dart';
import 'scroll_down.dart';
import 'session.dart' show showSessionSettings;
import 'sessions.dart' show usedLabel;
import 'store.dart';
import 'terminal_screen.dart' show openTaskTerminal;
import 'tune.dart';
import 'windows.dart' show OwnWindowButton;

/// Narrower than this there is no room to spare: the bars step aside while you read.
const kNarrow = 600.0;

/// A build's log, following its end until you scroll up. [atEnd]: whether it opens there.
class BuildLog extends StatelessWidget {
  const BuildLog({super.key, required this.store, required this.taskId, required this.controller, this.atEnd = true, this.near = 500, this.padding = const EdgeInsets.all(12)});
  final Store store;
  final String taskId;
  final ScrollController controller;
  final bool atEnd;
  final double near;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) {
    final t = store.tasks[taskId];
    final entries = withTunings(withoutRepeat(store.log[taskId] ?? const []), store.tuningsFor(taskId: taskId));
    final working = t?['status'] != 'running' ? null : store.background[taskId]?.isNotEmpty == true ? BackgroundNote(store: store, taskId: taskId) : workingLine(entries);
    return ScrollDown(
      controller: controller,
      atEnd: atEnd,
      near: near,
      // New lines arrive at the bottom: it stays there, unless you scrolled up to read.
      grows: grownTo(entries, t?['status']),
      mine: entries.where((e) => e['kind'] == 'resumed' && (e['data'] as Json)['auto'] != true).lastOrNull?['id'],
      child: ListView.builder(
        controller: controller,
        padding: padding,
        itemCount: entries.length + (working == null ? 0 : 1),
        itemBuilder: (context, i) => i == entries.length
            ? working!
            : entries[i]['kind'] == 'tuning'
                ? TuneCard(key: ValueKey('tune-${(entries[i]['data'] as Json)['id']}'), store: store, tuning: entries[i]['data'] as Json)
                : TaskEntry(e: entries[i]),
      ),
    );
  }
}

/// The whole log and nothing else, from where you were reading. [onAt]: where you are in it, as you scroll.
class BuildLogScreen extends StatefulWidget {
  const BuildLogScreen({super.key, required this.store, required this.taskId, this.from, this.onAt});
  final Store store;
  final String taskId;
  /// Null: at its end, following it.
  final double? from;
  final void Function(double offset, bool atEnd)? onAt;

  @override
  State<BuildLogScreen> createState() => _BuildLogScreenState();
}

class _BuildLogScreenState extends State<BuildLogScreen> {
  late final _scroll = ScrollController(initialScrollOffset: widget.from == null ? 0 : widget.from! + _top)..addListener(_at);

  static const _top = 36.0;   // the log's first line starts under the button

  void _at() {
    final p = _scroll.position;
    widget.onAt?.call((p.pixels - _top).clamp(0, double.infinity), p.maxScrollExtent - p.pixels < 40);
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: Stack(children: [
            Positioned.fill(
              child: ListenableBuilder(
                listenable: widget.store,
                builder: (context, _) => BuildLog(store: widget.store, taskId: widget.taskId, controller: _scroll, atEnd: widget.from == null, padding: const EdgeInsets.fromLTRB(12, 12 + _top, 12, 12)),
              ),
            ),
            Positioned(
              top: 4,
              right: 8,
              child: FullScreenButton(close: true, onTap: () => Navigator.of(context).pop()),
            ),
          ]),
        ),
      );
}

/// The small button over the log's top corner: to its own page, or back from there.
class FullScreenButton extends StatelessWidget {
  const FullScreenButton({super.key, required this.onTap, this.close = false});
  final VoidCallback onTap;
  final bool close;

  @override
  Widget build(BuildContext context) => IconButton.filledTonal(
        tooltip: close ? 'Close full screen' : 'Full screen',
        visualDensity: VisualDensity.compact,
        icon: Icon(close ? Icons.fullscreen_exit : Icons.fullscreen),
        onPressed: onTap,
      );
}

/// The one bar on top: the project, under it where the build stands and what it's about (a tap opens the details).
class BuildBar extends StatelessWidget {
  const BuildBar({super.key, required this.store, required this.taskId, required this.details, required this.onDetails, required this.onFull, this.onMove});
  final Store store;
  final String taskId;
  final bool details;
  final VoidCallback onDetails, onFull;
  final VoidCallback? onMove;   // null: it can't go to another project

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), t = store.tasks[taskId];
    final name = t?['project'] == null ? 'Task' : taskProjects(t!);
    final style = theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600);
    final canPop = ModalRoute.of(context)?.impliesAppBarDismissal ?? false;
    return AppBar(
      toolbarHeight: 16 + MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.34).scale(44),   // two lines, also with large text
      titleSpacing: canPop ? 0 : 16,
      leadingWidth: 44,
      title: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (onMove != null) ProjectButton(label: name, style: style, onTap: onMove) else Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: style),
        if (t != null)
          InkWell(
            onTap: onDetails,
            child: Semantics(
              button: true,
              expanded: details,
              child: Row(children: [
                Flexible(
                  child: Text('${statusLabel(t)} · ${plainFiles('${t['prompt']}').replaceAll(RegExp(r'\s+'), ' ').trim()}',
                      maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall),
                ),
                Icon(details ? Icons.expand_less : Icons.expand_more, size: 16, color: theme.colorScheme.outline),
              ]),
            ),
          ),
      ]),
      actions: [
        // The connection only when something is wrong with it: a word less while all is well.
        if (!onMac && !store.live)
          IconButton(
            tooltip: store.lostSince != null ? 'offline' : 'connecting',
            visualDensity: VisualDensity.compact,
            icon: Icon(store.lostSince != null ? Icons.cloud_off : Icons.cloud_sync_outlined, color: store.lostSince != null ? Colors.red : Colors.amber),
            onPressed: () => showConnection(context, store),
          ),
        OwnWindowButton('task:$taskId'),
        IconButton(tooltip: 'Full screen', visualDensity: VisualDensity.compact, icon: const Icon(Icons.fullscreen), onPressed: onFull),
        _menu(context, t),
      ],
    );
  }

  Widget _menu(BuildContext context, Json? t) {
    final unseen = onMac ? 0 : store.unseenNotices, chat = chatOf(store, taskId);
    PopupMenuItem<VoidCallback> item(IconData icon, String label, VoidCallback go) =>
        PopupMenuItem(value: go, child: Row(children: [Icon(icon, size: 20), const SizedBox(width: 12), Flexible(child: Text(label))]));
    return PopupMenuButton<VoidCallback>(
      tooltip: 'More',
      padding: EdgeInsets.zero,
      icon: Badge(isLabelVisible: unseen > 0, smallSize: 8, child: const Icon(Icons.more_vert)),
      onSelected: (go) => go(),
      itemBuilder: (_) => [
        if (chat.activityId != null || chat.ideaId != null) item(Icons.forum_outlined, 'Open the conversation', () => openChatOf(context, store, taskId)),
        if (t != null && t['worktree'] != null && !const ['merged', 'discarded', 'queued'].contains(t['status']))
          item(Icons.terminal, "Terminal in this task's copy", () async {
            final m = ScaffoldMessenger.maybeOf(context);
            try {
              await openTaskTerminal(context, store, taskId);
            } catch (e) {
              m?.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
            }
          }),
        if (t != null && store.projectDetails.any((p) => p['name'] == t['project'] && p['works'] == true))
          item(Icons.tune, 'Build settings', () => showSessionSettings(context, store, project: t['project'] as String)),
        // The Mac app's sidebar has these.
        if (!onMac) ...[
          item(unseen > 0 ? Icons.notifications : Icons.notifications_none, unseen > 0 ? 'Notifications · $unseen new' : 'Notifications',
              () => Navigator.push(context, MaterialPageRoute(builder: (_) => NoticesScreen(store: store)))),
          item(Icons.home_outlined, 'Home', () => Navigator.of(context).popUntil((r) => r.isFirst)),
        ],
      ],
    );
  }
}

/// The bar on top as a thin line, while you choose an answer: a tap brings the whole bar back.
class BuildStrip extends StatelessWidget {
  const BuildStrip({super.key, required this.store, required this.taskId, required this.onTap});
  final Store store;
  final String taskId;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), t = store.tasks[taskId];
    final name = t?['project'] == null ? 'Task' : taskProjects(t!);
    final canPop = ModalRoute.of(context)?.impliesAppBarDismissal ?? false;
    return Material(
      color: theme.colorScheme.surface,
      child: SafeArea(
        bottom: false,
        child: Semantics(
          button: true,
          expanded: false,
          child: InkWell(
            onTap: onTap,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 36),
              child: Row(children: [
                if (canPop)
                  BackButton(style: IconButton.styleFrom(padding: EdgeInsets.zero, minimumSize: const Size(44, 36), tapTargetSize: MaterialTapTargetSize.shrinkWrap))
                else
                  const SizedBox(width: 16),
                Expanded(
                  child: Text([name, if (t != null) statusLabel(t)].join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.labelLarge),
                ),
                if (!store.live) Icon(Icons.cloud_off, size: 18, color: store.lostSince != null ? Colors.red : Colors.amber),
                const SizedBox(width: 8),
                Icon(Icons.expand_more, size: 20, color: theme.colorScheme.outline),
                const SizedBox(width: 12),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

/// Under the bar, when asked for: all of the request, where it works and what it runs on.
class BuildDetails extends StatelessWidget {
  const BuildDetails({super.key, required this.store, required this.task});
  final Store store;
  final Json task;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), prompt = '${task['prompt']}', used = usedLabel(task);
    return Material(
      color: theme.colorScheme.surfaceContainerLow,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.45),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            SelectableText(splitFiles(prompt).words, style: theme.textTheme.bodyLarge),
            FilesOf(store: store, text: prompt),
            const SizedBox(height: 6),
            Text([statusLabel(task), if (used.isNotEmpty) used].join(' · '), style: theme.textTheme.bodySmall),
            if (task['folder'] != null)
              Text('Your Claude Code session, continued ${onMac ? 'in DevOS' : 'from the phone'} in ${(task['folder'] as String).replaceFirst(RegExp(r'^/Users/[^/]+'), '~')}. '
                  'Changes stay there, uncommitted; it asks you before a push.', style: theme.textTheme.bodySmall),
            if (task['run_model'] != null) RunLine(task: task),
          ]),
        ),
      ),
    );
  }
}

/// What a build waits for from you, in one line; null when it waits for nothing.
String? waitingLine(Store store, String taskId) {
  final lines = [
    for (final a in store.pending(taskId))
      if (a['tool'] == 'AskUserQuestion') 'Claude asks: ${firstQuestion(a)}' else if (a['action'] != null) '${readyTo('${a['action']}')}: ${a['title']}' else 'Allow this? ${a['title']}',
    for (final n in store.needsFor(taskId)) if (n['status'] == 'open') 'Claude needs you: ${n['title']}',
    if (buildChoice(store, taskId) case final c when c.options.isNotEmpty && c.pick == null) 'Pick an answer: ${c.options.map((o) => o['label']).join(' · ')}',
  ];
  if (lines.isEmpty) return null;
  return lines.length == 1 ? lines.first : '${lines.length} things wait for you. ${lines.first}';
}

/// The slim bar the answers are folded into: a tap opens them, another closes them again.
class AsksBar extends StatelessWidget {
  const AsksBar({super.key, required this.line, required this.open, required this.onTap});
  final String? line;   // null: all answered, but you can still look or change your mind
  final bool open;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme, waits = line != null, on = waits ? c.onTertiaryContainer : c.onSurfaceVariant;
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
      child: Material(
        color: waits ? c.tertiaryContainer : c.surfaceContainerHigh,
        borderRadius: rounded(context, 12),
        clipBehavior: Clip.antiAlias,
        child: Semantics(
          button: true,
          expanded: open,
          child: InkWell(
            onTap: onTap,
            child: Padding(
              padding: EdgeInsets.symmetric(horizontal: 12, vertical: open ? 6 : 10),
              child: Row(children: [
                Icon(waits ? Icons.help_outline : Icons.check, size: 18, color: on),
                const SizedBox(width: 8),
                Expanded(
                  child: Text((open ? 'Hide' : line ?? 'Your answers').replaceAll(RegExp(r'\s+'), ' '),
                      maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: on, fontWeight: waits ? FontWeight.w600 : null)),
                ),
                Icon(open ? Icons.expand_more : Icons.expand_less, size: 20, color: on),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}
