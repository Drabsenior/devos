// Notes on this phone: everything you typed or recorded that the Mac doesn't have yet (2026-12-18 for recordings, everything
// since 2026-12-27, ADR 0024), what you typed and didn't send, and older recordings this app left behind. Things go to the
// Mac by themselves when it answers, and leave this page only then, or when you delete them.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'clock.dart';
import 'busy.dart';
import 'files.dart';
import 'kept.dart';
import 'look.dart';
import 'send_key.dart';
import 'start_where.dart' show offerCopy;
import 'store.dart';

/// Where something you sent is, in words.
String keptState(Kept k) => k.sending
    ? k.bringing == null
        ? 'Saved on $thisDevice · sending to $theOther…'
        : 'Saved on $thisDevice · sending ${k.bringing!.$1} to $theOther… ${(k.bringing!.$2 * 100).floor()}%'
    : k.refused
        ? "Still on $thisDevice. $theOtherUp didn't take it: ${k.error}"
        : 'Saved on $thisDevice · goes to $theOther when it answers${k.tries > 1 && k.error != null ? '. Last try: ${k.error}' : ''}';

/// What you sent to one place and the Mac doesn't have yet, by the box it came from. Tap: all of it, with Send now.
class WaitingLines extends StatelessWidget {
  const WaitingLines({super.key, required this.store, required this.to});
  final Store store;
  final String to;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final theme = Theme.of(context), all = store.waiting(to);
          return AnimatedSize(
            duration: const Duration(milliseconds: 160),
            alignment: Alignment.bottomCenter,
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              for (final k in all.reversed.take(3).toList().reversed)
                InkWell(
                  key: ValueKey('waiting-${k.cid}'),
                  onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => PhoneNotesScreen(store: store))),
                  borderRadius: rounded(context, 12),
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(8, 4, 8, 8),
                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      SizedBox(width: 18, height: 18, child: k.sending ? const CircularProgressIndicator(strokeWidth: 2) : Icon(k.refused ? Icons.error_outline : Icons.phone_android, size: 18, color: k.refused ? theme.colorScheme.error : theme.colorScheme.primary)),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(k.text.isEmpty ? 'What you recorded' : plainFiles(k.text), maxLines: 2, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyMedium),
                          Text(keptState(k), style: theme.textTheme.bodySmall?.copyWith(color: k.refused ? theme.colorScheme.error : null)),
                        ]),
                      ),
                    ]),
                  ),
                ),
              if (all.length > 3)
                Padding(padding: const EdgeInsets.fromLTRB(36, 0, 8, 8), child: Text('and ${all.length - 3} more on your phone', style: theme.textTheme.bodySmall)),
            ]),
          );
        },
      );
}

/// After sending from a sheet or a dialog that closes: say that it's saved on this phone, and whether your Mac has it. Waits
/// a moment for the Mac; returns its answer, or null when it's still only on this phone (you've been told). A task refused
/// because your folder is busy is offered its own copy first.
Future<Json?> tellSent(BuildContext context, Store store, Sent s, {Duration patience = const Duration(seconds: 5)}) async {
  final m = ScaffoldMessenger.maybeOf(context), nav = Navigator.of(context);
  final w = await s.went.timeout(store.live ? patience : const Duration(milliseconds: 300), onTimeout: () => const Went());
  if (s.kept.folderBusy && w.refused != null && context.mounted && await offerCopy(context) && store.waiting().contains(s.kept)) {
    if (context.mounted) return tellSent(context, store, store.startInCopy(s.kept), patience: patience);
    store.startInCopy(s.kept);
    return null;
  }
  if (w.reply == null) sayKept(m, nav, store, w.refused);
  return w.reply;
}

void sayKept(ScaffoldMessengerState? m, NavigatorState nav, Store store, [String? refused]) => m?.showSnackBar(SnackBar(
      persist: false,
      duration: const Duration(seconds: 8),
      content: Text(refused != null
          ? "Saved on $thisDevice, but $theOther didn't take it: $refused"
          : store.live
              ? "Saved on $thisDevice. It's still on its way to $theOther."
              : "Saved on $thisDevice. $theOtherUp isn't answering: it goes there by itself when it does."),
      action: SnackBarAction(label: 'See it', onPressed: () => nav.push(MaterialPageRoute(builder: (_) => PhoneNotesScreen(store: store)))),
    ));

/// Close this sheet after waiting for something, unless a touch beside it is closing it already: closing "the top page" then
/// takes away the one underneath.
void closeSheet<T>(BuildContext context, [T? result]) {
  if (context.mounted && (ModalRoute.of(context)?.isCurrent ?? false)) Navigator.of(context).pop(result);
}

class PhoneNotesScreen extends StatefulWidget {
  const PhoneNotesScreen({super.key, required this.store});
  final Store store;
  @override
  State<PhoneNotesScreen> createState() => _PhoneNotesScreenState();
}

class _PhoneNotesScreenState extends State<PhoneNotesScreen> {
  final Map<String, String> _heard = {};   // what's said in an older recording, by its path
  Store get store => widget.store;

  void _say(String s) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(s)));

  /// Correct what the phone heard; it waits for that before it goes.
  Future<void> _correct(Kept k, String heard) async {
    final c = store.draftText('memo:${k.cid}', original: heard);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => SendKey(onSend: () => Navigator.pop(ctx, true), child: AlertDialog(
        title: const Text('What you said'),
        content: WithFiles(
          store: store,
          box: c,
          child: TextField(controller: c, minLines: 3, maxLines: 10, autofocus: true, decoration: InputDecoration(border: const OutlineInputBorder(), suffixIcon: AttachButton(store: store, box: c))),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Save')),
        ],
      )),
    );
    if (ok == true && c.all.trim().isNotEmpty) store.setPhoneText(k, c.all, edited: k.edited || c.changed);
    if (ok != null) c.done();
    c.dispose();
  }

  /// Hold it here while its words are worked on, then let it go.
  Future<void> _hold(Kept k, Future<void> Function() f) async {
    if (k.sending || !store.waiting().contains(k)) return _say("It's on its way to your Mac: correct it there.");
    k.editing = true;
    try {
      await f();
    } finally {
      k.editing = false;
      if (store.live) store.sendKept(only: k);
    }
  }

  Future<void> _sendNow([Kept? k]) async {
    if (!store.live && !await store.reconnect()) throw Exception("$theOtherUp isn't answering. This stays on $thisDevice and goes by itself when it does.");
    await store.sendKept(all: true, only: k);
    if (k != null && store.waiting().contains(k)) throw Exception("Still on $thisDevice: ${k.error ?? "$theOther didn't answer"}");
  }

  Future<bool> _sure(String title, String text) async =>
      await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(title),
          content: Text(text),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Delete')),
          ],
        ),
      ) ==
      true;

  void _copy(String text) {
    Clipboard.setData(ClipboardData(text: text));
    _say('Copied');
  }

  Widget _card(ThemeData theme, {required Key key, required String head, required String? text, String none = '', Widget? state, required List<Widget> buttons}) => Card(
        key: key,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 4),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(head, style: theme.textTheme.labelMedium),
            const SizedBox(height: 6),
            text == null || text.isEmpty
                ? Text(none, style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.outline))
                : SelectableText(text, style: theme.textTheme.bodyLarge),
            if (state != null) Padding(padding: const EdgeInsets.only(top: 6), child: state),
            Wrap(spacing: 4, children: buttons),
          ]),
        ),
      );

  Widget _item(ThemeData theme, Kept k) => _card(
        theme,
        key: ValueKey('kept-${k.cid}'),
        head: '${k.where} · ${_when(k.at)}',
        text: plainFiles(k.text),
        none: 'A recording, not turned into words yet: your Mac does that, or this phone can.',
        state: Text(keptState(k), style: theme.textTheme.bodySmall?.copyWith(color: k.refused ? theme.colorScheme.error : theme.colorScheme.primary)),
        buttons: [
          BusyButton.text(onPressed: k.sending ? null : () => _sendNow(k), icon: Icons.cloud_upload_outlined, label: const Text('Send now')),
          if (k.folderBusy)
            BusyButton.text(
              onPressed: k.sending
                  ? null
                  : () async {
                      final w = await store.startInCopy(k).went;
                      if (w.reply == null) throw Exception("Still on $thisDevice: ${w.refused ?? "$theOther didn't answer"}");
                      _say('Started in its own copy');
                    },
              icon: Icons.call_split,
              label: const Text('Start in its own copy'),
            ),
          if (k.upload && k.text.isNotEmpty) TextButton.icon(onPressed: () => _hold(k, () => _correct(k, k.text)), icon: const Icon(Icons.edit, size: 18), label: const Text('Correct')),
          if (k.upload && k.text.isEmpty && store.speechReady)
            BusyButton.text(
              onPressed: () => _hold(k, () async {
                final words = await store.transcribeHere(k);
                store.setPhoneText(k, words);
                if (mounted) await _correct(k, words);
              }),
              icon: Icons.text_fields,
              label: const Text('Turn into words here'),
            ),
          if (k.text.isNotEmpty) TextButton.icon(onPressed: () => _copy(k.text), icon: const Icon(Icons.copy, size: 18), label: const Text('Copy')),
          if (k.refused && k.to != 'notes') TextButton.icon(onPressed: k.sending ? null : () => store.sendAsNote(k), icon: const Icon(Icons.sticky_note_2_outlined, size: 18), label: const Text('Send as a new note')),
          TextButton.icon(
            onPressed: k.sending
                ? null
                : () async {
                    if (await _sure('Delete this?', '${k.tries > 0 ? "Your Mac hasn't said it has this" : "Your Mac doesn't have this"}. Deleted here, it can\'t be brought back.')) store.deleteKept(k);
                  },
            icon: const Icon(Icons.delete_outline, size: 18),
            label: const Text('Delete'),
          ),
        ],
      );

  Widget _draft(ThemeData theme, Draft d) {
    final n = d.audio.length, typed = d.text.trim().isNotEmpty, it = n == 1 ? 'recording' : 'recordings';
    return _card(
      theme,
      key: ValueKey('draft-${d.key}'),
      head: '${d.where} · ${_when(d.at)}',
      text: plainFiles(d.text.trim()),
      none: 'You said this into the box, and its words are no longer there. The $it stay${n == 1 ? 's' : ''} until your Mac has the words, or you delete ${n == 1 ? 'it' : 'them'}.',
      state: typed && n > 0 ? Text('With what you said ($n $it), until your Mac has the words', style: theme.textTheme.bodySmall) : null,
      buttons: [
        if (typed)
          TextButton.icon(
            onPressed: () => setState(() {
              store.keeper.handOver(d.key, store.addThought(d.text.trim()).kept);
              store.keeper.setDraft(d.key, '', d.where);
            }),
            icon: const Icon(Icons.sticky_note_2_outlined, size: 18),
            label: const Text('Send as a note'),
          ),
        if (n > 0) TextButton.icon(onPressed: () => store.sendSaid(d), icon: const Icon(Icons.mic_none, size: 18), label: Text('Send the $it')),
        if (typed) TextButton.icon(onPressed: () => _copy(d.text), icon: const Icon(Icons.copy, size: 18), label: const Text('Copy')),
        TextButton.icon(
          onPressed: () async {
            if (!await _sure(typed ? 'Delete these words?' : 'Delete the $it?', "${typed ? 'They were' : 'What you said was'} never sent: your Mac doesn't have ${typed ? 'them' : 'it'}.${typed && n > 0 ? ' The $it of them go${n == 1 ? 'es' : ''} too.' : ''}")) return;
            store.keeper.deleteDraft(d);
            if (mounted) setState(() {});
          },
          icon: const Icon(Icons.delete_outline, size: 18),
          label: const Text('Delete'),
        ),
      ],
    );
  }

  /// A damaged entry, as it is in its file: its words can still be read and copied.
  Widget _unreadable(ThemeData theme, File f) {
    final raw = utf8.decode(f.readAsBytesSync(), allowMalformed: true);
    return _card(
      theme,
      key: ValueKey('unreadable-${f.path}'),
      head: _when(f.statSync().modified),
      text: raw,
      buttons: [
        TextButton.icon(onPressed: () => _copy(raw), icon: const Icon(Icons.copy, size: 18), label: const Text('Copy')),
        TextButton.icon(
          onPressed: () async {
            if (await _sure('Delete this?', "It can't be brought back.")) store.deleteUnreadable(f);
          },
          icon: const Icon(Icons.delete_outline, size: 18),
          label: const Text('Delete'),
        ),
      ],
    );
  }

  Widget _found(ThemeData theme, File f) {
    final name = f.uri.pathSegments.last, at = cidTime(name.split('.').first);
    return _card(
      theme,
      key: ValueKey('found-$name'),
      head: '${at == null ? 'Recording' : _when(at)} · ${(f.lengthSync() / 1024).ceil()} KB',
      text: _heard[f.path],
      none: 'Not listened to yet.',
      buttons: [
        if (_heard[f.path] == null && (store.live || store.speechReady))
          BusyButton.text(
            onPressed: () async {
              final words = await store.wordsOf(f);
              if (mounted) setState(() => _heard[f.path] = words.isEmpty ? '(no words heard)' : words);
            },
            icon: Icons.text_fields,
            label: const Text('What does it say?'),
          ),
        TextButton.icon(onPressed: () => store.sendFound(f), icon: const Icon(Icons.sticky_note_2_outlined, size: 18), label: const Text('Send as a voice note')),
        TextButton.icon(
          onPressed: () async {
            if (await _sure('Delete this recording?', "It can't be brought back.")) store.deleteFound(f);
          },
          icon: const Icon(Icons.delete_outline, size: 18),
          label: const Text('Delete'),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final waiting = store.waiting().reversed.toList(), drafts = store.keeper.drafts, found = store.keeper.found, unreadable = store.keeper.unreadable;
        Widget header(String title, String text) => Padding(
              padding: const EdgeInsets.only(top: 24, bottom: 8),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: theme.textTheme.titleMedium),
                const SizedBox(height: 2),
                Text(text, style: theme.textTheme.bodySmall),
              ]),
            );
        return Scaffold(
          appBar: AppBar(title: Text(onMac ? 'Notes still on this Mac' : 'Notes on this phone')),
          body: ListView(padding: const EdgeInsets.fromLTRB(16, 16, 16, 32), children: [
            Text(
              waiting.isEmpty
                  ? 'Nothing waiting: $theOther has everything you sent.'
                  : waiting.every((k) => k.refused)
                      ? "$theOtherUp didn't take ${waiting.length == 1 ? 'this' : 'these'}. It stays here until you decide what to do with it."
                  : store.live
                      ? "$theOtherUp doesn't have these yet. They go to it by themselves."
                      : "$theOtherUp isn't answering. These wait here, and go to it by themselves when DevOS is open and it answers.",
              style: theme.textTheme.bodyMedium,
            ),
            if (waiting.length > 1)
              Align(alignment: Alignment.centerLeft, child: Padding(padding: const EdgeInsets.only(top: 8), child: BusyButton.tonal(onPressed: _sendNow, icon: Icons.cloud_upload_outlined, label: Text('Send all ${waiting.length} now')))),
            const SizedBox(height: 8),
            for (final k in waiting) _item(theme, k),
            if (drafts.isNotEmpty) ...[
              header('Not sent', 'What you typed or said into a box and left there. Words are also still in that box.'),
              for (final d in drafts) _draft(theme, d),
            ],
            if (unreadable.isNotEmpty) ...[
              header("Couldn't be read", 'Something you typed or sent whose file is damaged. This is what is in it: copy what you need.'),
              for (final f in unreadable) _unreadable(theme, f),
            ],
            if (found.isNotEmpty) ...[
              header('Older recordings found on this phone', 'From before DevOS kept track of every recording. Most reached your Mac then; listen to one to see what it is.'),
              for (final f in found.take(50)) _found(theme, f),
              if (found.length > 50) Text('and ${found.length - 50} more, shown as you deal with these', style: theme.textTheme.bodySmall),
            ],
            const Divider(height: 48),
            Text('Speech on this phone', style: theme.textTheme.titleSmall),
            const SizedBox(height: 4),
            Text(
              store.speechReady
                  ? 'Ready: when the Mac is out of reach, a note is turned into words here, for you to correct. (Whisper, small model, on the phone.)'
                  : 'Get the speech model (about 60 MB, sent by your Mac) to read and correct notes right away when the Mac is out of reach.',
              style: theme.textTheme.bodySmall,
            ),
            const SizedBox(height: 8),
            if (store.speechDownload != null)
              LinearProgressIndicator(value: store.speechDownload)
            else if (!store.speechReady)
              Align(
                alignment: Alignment.centerLeft,
                child: BusyButton.tonal(onPressed: store.live ? store.downloadSpeech : null, icon: Icons.download, label: Text(store.live ? 'Get it from the Mac' : 'Needs the Mac')),
              )
            else
              Align(alignment: Alignment.centerLeft, child: TextButton(onPressed: store.removeSpeech, child: const Text('Remove it from the phone'))),
            if (store.speechError != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(store.speechError!, style: TextStyle(color: theme.colorScheme.error))),
          ]),
        );
      },
    );
  }

  String _when(DateTime at) {
    final t = at.toLocal(), now = DateTime.now();
    String two(int n) => n.toString().padLeft(2, '0');
    final time = clock(t);
    return t.year == now.year && t.month == now.month && t.day == now.day ? 'today $time' : '${t.year}-${two(t.month)}-${two(t.day)} $time';
  }
}
