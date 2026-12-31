// "Waiting for you" (asked 2026-12-28: "that task just finished, but I haven't seen the UI updated … I need to be aware of
// it and asked for the next step", ADR 0029): finished builds whose changes aren't kept yet, in any project, and DevOS's own
// apps when a newer one can be installed. Each with the button that does the step. The Mac works out the list (waiting.ts).
import 'package:flutter/material.dart';

import 'busy.dart';
import 'ideas_screen.dart' show inDone, notMerged, projectLabel;
import 'look.dart';
import 'mac_attention.dart';
import 'next_step.dart' show ClaudeBusyButton, askClaudeToFix, claudeBusy;
import 'note_screen.dart' show showNote;
import 'prompts_screen.dart' show ago;
import 'screens.dart' show ChangesScreen, ConnectionChip, HomeButton, TaskScreen;
import 'store.dart';

int waitingCount(Store store) => (store.waits?['count'] as num?)?.toInt() ?? 0;

List<Json> _steps(Store store) => List<Json>.from((store.waits?['steps'] as List?) ?? const []);
List<Json> _apps(Json? install) => List<Json>.from((install?['apps'] as List?) ?? const []);

String _names(Iterable<Json> apps) => apps.map((a) => a['app'] == 'mac' ? 'Mac app' : 'phone app').join(' and ');

/// Where DevOS's own apps stand, in one line, and the button for this device. Null: nothing to install.
({String text, Widget? button, bool working})? installStep(Store store) {
  final install = store.waits?['install'] as Json?;
  final apps = _apps(install);
  if (apps.isEmpty) return null;
  Iterable<Json> of(String state) => apps.where((a) => a['state'] == state);
  if (of('building').isNotEmpty) {
    final now = install?['building'] as Json?;
    if (now?['putting'] == true) {
      return (text: onMac ? 'Putting the new DevOS on your phone…' : 'Installing the new DevOS on this phone. It closes and opens again by itself.', button: null, working: true);
    }
    return (text: now == null ? 'Building the new ${_names(of('building'))}…' : 'Building the new ${now['app'] == 'mac' ? 'Mac' : 'phone'} app…', button: null, working: true);
  }
  // First what this device can do itself.
  if (onMac && of('restart').isNotEmpty) {
    return (text: 'The new Mac app is ready. Restart DevOS to use it.', button: BusyButton(onPressed: store.restartMac, icon: Icons.restart_alt, label: const Text('Restart DevOS')), working: false);
  }
  if (!onMac && of('ready').isNotEmpty) {
    final got = store.updateFetched;
    return (
      text: got == null ? 'The new phone app is ready.' : 'Getting the new app: ${(got * 100).round()}%',
      button: BusyButton(onPressed: got == null ? store.installUpdate : null, icon: Icons.system_update, label: const Text('Install on this phone')),
      working: got != null,
    );
  }
  final todo = [...of('old'), ...of('failed')];
  if (todo.isNotEmpty) {
    final failed = of('failed').isNotEmpty;
    return (
      text: failed ? "The new ${_names(of('failed'))} couldn't be built." : 'DevOS has changes your ${_names(todo)} ${todo.length == 1 ? "doesn't" : "don't"} have yet.',
      button: BusyButton(onPressed: store.installApps, icon: failed ? Icons.refresh : Icons.system_update_alt, label: Text(failed ? 'Try again' : 'Install')),
      working: false,
    );
  }
  return (text: onMac ? 'The new phone app is ready. Open DevOS on your phone to install it.' : 'The new Mac app is ready. Restart DevOS on your Mac to use it.', button: null, working: false);
}

/// One line at the top of the desktop's workspace and of Home, only while something waits.
class WaitingBanner extends StatelessWidget {
  const WaitingBanner({super.key, required this.store, required this.open, this.rounded = false});
  final Store store;
  final VoidCallback open;
  final bool rounded;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final n = waitingCount(store);
          final install = store.waits?['install'] as Json?;
          final step = install?['later'] == true ? null : installStep(store);
          if (n == 0 && step?.working != true) return const SizedBox.shrink();
          final theme = Theme.of(context), on = theme.colorScheme.onTertiaryContainer;
          final builds = _steps(store).where((s) => s['later'] != true).length;
          final words = step?.text ?? '$builds finished build${builds == 1 ? ' waits' : 's wait'} for your next step.';
          final button = step?.button;
          final all = TextButton(onPressed: open, child: Text(step != null && builds > 0 ? 'See all ($n)' : 'See ${step == null && builds == 1 ? 'it' : 'them'}'));
          return Padding(
            padding: rounded ? const EdgeInsets.only(top: 12) : EdgeInsets.zero,
            child: Material(
              color: theme.colorScheme.tertiaryContainer,
              borderRadius: rounded ? BorderRadius.circular(LookSizes.of(context).corner(20)) : null,
              clipBehavior: rounded ? Clip.antiAlias : Clip.none,
              child: InkWell(
                onTap: open,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 6, 8, 6),
                  child: Row(children: [
                    step?.working == true
                        ? SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: on))
                        : Icon(step == null ? Icons.task_alt : Icons.system_update_alt, size: 20, color: on),
                    const SizedBox(width: 12),
                    Expanded(
                      child: rounded
                          ? Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              const SizedBox(height: 6),
                              Text(words, style: TextStyle(color: on)),
                              Wrap(spacing: 8, children: [?button, if (step == null || builds > 0) all]),
                            ])
                          : Text(words, style: TextStyle(color: on), maxLines: 2, overflow: TextOverflow.ellipsis),
                    ),
                    if (!rounded) ...[?button, const SizedBox(width: 4), if (step == null || builds > 0) all],
                  ]),
                ),
              ),
            ),
          );
        },
      );
}

/// What was finished in the last month: merged builds, and notes marked done without one. Newest first.
List<({String at, String title, String about, Json? task, Json? note})> doneLately(Store store) {
  final since = DateTime.now().subtract(const Duration(days: 30));
  bool recent(Object? iso) => DateTime.tryParse('$iso')?.isAfter(since) ?? false;
  final noteOf = {for (final i in store.ideas.values) if (i['task_id'] != null) i['task_id']: i};
  return [
    for (final t in store.tasks.values)
      if (t['status'] == 'merged' && recent(t['updated_at']))
        (at: '${t['updated_at']}', title: '${noteOf[t['id']]?['title'] ?? t['prompt']}', about: '${projectLabel(t['project'])} · merged ${ago(t['updated_at'] as String?)}', task: t, note: null),
    for (final i in store.ideas.values)
      if (inDone(i) && !notMerged(i) && recent(i['updated_at']) && store.tasks[i['task_id']]?['status'] != 'merged')
        (at: '${i['updated_at']}', title: '${i['title']}', about: '${projectLabel(i['project'])} · done ${ago(i['updated_at'] as String?)}', task: null, note: i),
  ]..sort((a, b) => b.at.compareTo(a.at));
}

/// What isn't with you yet, then what is (asked 2026-12-29: "a separate page … what is already done, built, not merged … the
/// phone feature but the phone doesn't reflect the new update").
class WaitingScreen extends StatefulWidget {
  const WaitingScreen({super.key, required this.store, this.bottomBar});
  final Store store;
  /// The phone's tabs, when this is one of them.
  final Widget? bottomBar;

  @override
  State<WaitingScreen> createState() => _WaitingScreenState();
}

class _WaitingScreenState extends State<WaitingScreen> {
  bool _done = false;
  Store get store => widget.store;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final theme = Theme.of(context);
          final install = store.waits?['install'] as Json?;
          final steps = _steps(store), apps = _apps(install);
          final now = steps.where((s) => s['later'] != true).toList(), later = steps.where((s) => s['later'] == true).toList();
          final installLater = install?['later'] == true && apps.isNotEmpty;
          final done = doneLately(store);
          Widget head(String t) => Padding(padding: const EdgeInsets.fromLTRB(4, 16, 4, 6), child: Text(t, style: theme.textTheme.titleMedium));
          Widget card(Json s) => BuildStepCard(key: ValueKey('waiting-${s['task_id']}'), store: store, step: s);
          Widget nothing(String t) => Padding(padding: const EdgeInsets.symmetric(vertical: 40), child: Text(t, textAlign: TextAlign.center));
          return Scaffold(
            appBar: AppBar(
              title: const Text('Waiting for you'),
              actions: [widget.bottomBar == null ? const HomeButton() : ConnectionChip(store: store)],
              bottom: PreferredSize(
                preferredSize: const Size.fromHeight(56),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                  child: SegmentedButton<bool>(
                    showSelectedIcon: false,
                    segments: [
                      ButtonSegment(value: false, label: Text(steps.isEmpty ? 'Not merged' : 'Not merged · ${steps.length}')),
                      ButtonSegment(value: true, label: Text(done.isEmpty ? 'Done' : 'Done · ${done.length}')),
                    ],
                    selected: {_done},
                    onSelectionChanged: (v) => setState(() => _done = v.first),
                  ),
                ),
              ),
            ),
            bottomNavigationBar: widget.bottomBar,
            body: RefreshIndicator(
              onRefresh: store.refreshWaits,
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 820),
                  child: _done
                      ? ListView(key: const PageStorageKey('waiting-done'), padding: const EdgeInsets.fromLTRB(16, 4, 16, 32), children: [
                          if (done.isEmpty) nothing('Nothing merged or done in the last month.'),
                          for (final d in done)
                            Card(
                              margin: spaced(context, const EdgeInsets.only(bottom: 8)),
                              child: ListTile(
                                leading: Icon(d.task != null ? Icons.merge : Icons.task_alt, color: Colors.green),
                                title: Text(d.title, maxLines: 2, overflow: TextOverflow.ellipsis),
                                subtitle: Text(d.about, maxLines: 1, overflow: TextOverflow.ellipsis),
                                trailing: const Icon(Icons.chevron_right),
                                onTap: () => d.note != null
                                    ? showNote(context, store, d.note!['id'] as String)
                                    : Navigator.push(context, MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: d.task!['id'] as String))),
                              ),
                            ),
                        ])
                      : ListView(key: const PageStorageKey('waiting-builds'), padding: const EdgeInsets.fromLTRB(16, 4, 16, 32), children: [
                          if (store.waits == null) nothing(store.live ? 'Your Mac runs an older DevOS that has no such list yet.' : 'Waiting for $theOther…'),
                          if (onMac && macAttention.denied)
                            const Card(
                              child: ListTile(
                                leading: Icon(Icons.notifications_off_outlined),
                                title: Text('Mac notifications are off for DevOS'),
                                subtitle: Text('Turn them on in System Settings, Notifications, DevOS. Until then the Dock icon shows how many steps wait.'),
                              ),
                            ),
                          if (store.waits != null && now.isEmpty && later.isEmpty && apps.isEmpty) nothing('Nothing finished is waiting for you.'),
                          if (install != null && !installLater && apps.isNotEmpty) ...[
                            head('Built, not in your apps yet'),
                            InstallCard(store: store, install: install),
                          ],
                          if (install?['service'] == true) const _ServiceCard(),
                          if (now.isNotEmpty) head('Built, not merged (${now.length})'),
                          for (final s in now) card(s),
                          if (later.isNotEmpty || installLater) head('Put off until tomorrow'),
                          if (installLater) InstallCard(store: store, install: install!),
                          for (final s in later) card(s),
                        ]),
                ),
              ),
            ),
          );
        },
      );
}

/// DevOS's own apps: where each stands, and the step for it.
class InstallCard extends StatelessWidget {
  const InstallCard({super.key, required this.store, required this.install});
  final Store store;
  final Json install;

  static String _state(Json a) => switch (a['state']) {
        'building' => 'Being built',
        'ready' => a['size'] == null ? 'Ready to install' : 'Ready to install, ${((a['size'] as num) / 1e6).round()} MB',
        'restart' => 'Ready, starts when DevOS on the Mac restarts',
        'failed' => "Couldn't be built: ${a['error']}",
        _ => a['unknown'] == true ? "DevOS can't tell which version this is" : 'Older than the code',
      };

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final step = installStep(store);
    if (step == null) return const SizedBox.shrink();
    final now = install['building'] as Json?;
    return Card(
      margin: spaced(context, const EdgeInsets.only(top: 8, bottom: 4)),
      color: theme.colorScheme.tertiaryContainer,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(step.text, style: theme.textTheme.titleMedium),
          const SizedBox(height: 6),
          for (final a in _apps(install))
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 3),
              child: Row(children: [
                Icon(a['app'] == 'mac' ? Icons.laptop_mac : Icons.phone_android, size: 18),
                const SizedBox(width: 10),
                Expanded(child: Text('${a['app'] == 'mac' ? 'Mac app' : 'Phone app'}: ${a['app'] == 'phone' && now?['putting'] == true ? 'Built, being installed' : _state(a)}')),
                if (a['unknown'] == true) BusyButton.text(onPressed: () => store.haveApp(a['app'] as String), label: const Text("It's up to date")),
              ]),
            ),
          if (step.working) ...[
            const SizedBox(height: 8),
            LinearProgressIndicator(value: store.updateFetched),
            if (now != null) ...[
              const SizedBox(height: 6),
              Text('${now['line']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall),
              if (now['putting'] != true) Text('Started ${ago(now['since'] as String?)}. You can go on using DevOS.', style: theme.textTheme.bodySmall),
            ],
          ],
          // Why the Mac didn't install it itself.
          for (final a in _apps(install))
            if (a['put'] != null)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text("Your Mac didn't install it: ${a['put']}.", style: theme.textTheme.bodySmall),
              ),
          if (!onMac && step.button != null && store.updateFetched == null && _apps(install).any((a) => a['state'] == 'ready'))
            Padding(padding: const EdgeInsets.only(top: 6), child: Text('Android asks you to confirm. The first time, also to allow DevOS to install apps. If Play Protect suggests a scan: More details, Install without scanning.', style: theme.textTheme.bodySmall)),
          const SizedBox(height: 8),
          Wrap(spacing: 8, children: [
            ?step.button,
            if (!step.working && _apps(install).any((a) => a['put'] != null))
              BusyButton.text(onPressed: store.putAgain, label: Text(onMac ? 'Try the phone again' : 'Let the Mac try again')),
            if (!step.working && install['later'] != true) BusyButton.text(onPressed: () => store.waitLater('install'), label: const Text('Tomorrow')),
          ]),
        ]),
      ),
    );
  }
}

/// The companion's own code changed too. DevOS doesn't restart it by itself: that ends whatever is running.
class _ServiceCard extends StatelessWidget {
  const _ServiceCard();

  @override
  Widget build(BuildContext context) => const Card(
        margin: EdgeInsets.only(top: 8, bottom: 4),
        child: ListTile(
          leading: Icon(Icons.restart_alt),
          title: Text("DevOS's background service has changes too"),
          subtitle: SelectableText("It takes them when it restarts, which stops builds that are running. When none is: npm run agent:restart in DevOS's companion folder on your Mac."),
        ),
      );
}

class BuildStepCard extends StatelessWidget {
  const BuildStepCard({super.key, required this.store, required this.step});
  final Store store;
  final Json step;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final id = step['task_id'] as String, clash = step['merge'] == 'conflict', devos = step['devos'] == true, phoneApp = step['phone_app'] == true;
    void go(Widget w) => Navigator.push(context, MaterialPageRoute(builder: (_) => w));
    final files = List<String>.from((step['conflicts'] as List?) ?? const []);
    // Until the run has ended: nothing here to merge, send again or put off.
    final busy = claudeBusy(store, id, fixing: step['fixing'] == true);
    return Card(
      margin: spaced(context, const EdgeInsets.only(bottom: 8)),
      child: InkWell(
        onTap: () => go(TaskScreen(store: store, taskId: id)),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 12, 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${step['title']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyLarge),
            Text('${projectLabel(step['project'])} · finished ${ago(step['at'] as String?)}', style: theme.textTheme.bodySmall),
            const SizedBox(height: 6),
            Text(step['fixing'] == true
                ? 'You can merge it when Claude has finished.'
                : clash
                ? 'It clashes with newer work in ${step['base']}${files.isEmpty ? '' : ': ${files.take(3).map((f) => f.split('/').last).join(', ')}${files.length > 3 ? ' and ${files.length - 3} more' : ''}'}'
                : devos
                    ? 'Built, but not in DevOS yet.'
                    : 'Built, but not in ${step['base']} yet.'),
            const SizedBox(height: 4),
            Wrap(spacing: 8, runSpacing: 2, children: [
              if (busy != null)
                ClaudeBusyButton(busy)
              else if (clash)
                BusyButton(
                  onPressed: () => askClaudeToFix(context, store, id, step['base']),
                  icon: Icons.build_outlined,
                  label: const Text('Have Claude fix it'),
                  busyLabel: const Text('Sending to Claude…'),
                )
              else if (phoneApp) ...[
                BusyButton(
                  onPressed: () async {
                    final m = ScaffoldMessenger.of(context);
                    final not = await store.keepAndInstall(id);
                    m.showSnackBar(SnackBar(content: Text(not ?? 'Merged. Your Mac builds the app and puts it on your phone.')));
                  },
                  icon: Icons.system_update_alt,
                  label: const Text('Keep and install'),
                  errorPrefix: "Couldn't keep it",
                ),
                BusyButton.text(onPressed: () => store.keepBuild(id), label: const Text('Keep'), errorPrefix: "Couldn't keep it"),
              ] else
                BusyButton(
                  onPressed: () => store.keepBuild(id),
                  icon: devos ? Icons.system_update_alt : Icons.check,
                  label: Text(devos ? 'Keep and install' : 'Keep'),
                  errorPrefix: "Couldn't keep it",
                ),
              TextButton(onPressed: () => go(ChangesScreen(store: store, taskId: id)), child: const Text('See the changes')),
              if (step['later'] != true && busy == null) BusyButton.text(onPressed: () => store.waitLater(step['key'] as String), label: const Text('Tomorrow')),
            ]),
          ]),
        ),
      ),
    );
  }
}
