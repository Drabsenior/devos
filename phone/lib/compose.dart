import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'busy.dart';
import 'files.dart';
import 'ideas_screen.dart' show general, projectLabel;
import 'inbox_screen.dart' show changePick;
import 'kept.dart';
import 'memo.dart' show dictate, kCutShort;
import 'run_status.dart' show ClaudeChip;
import 'screens.dart' show TaskScreen, WhereChoice;
import 'note_screen.dart';
import 'send_key.dart';
import 'start_where.dart';
import 'look.dart';
import 'talking.dart';
import 'phone_notes.dart' show closeSheet, sayKept, tellSent;
import 'store.dart';

/// Where something you sent is now, in words (2026-12-29: "I click send, it disappears. Where did it go?").
String whereIs(Store store, Json item) {
  final status = item['status'];
  if (item['task_id'] != null) return 'Started as a task';
  if (const {'recording', 'transcribing', 'routing'}.contains(status)) return 'Saved. DevOS is still sorting it: you find it in Notes.';
  if (item['idea_id'] == null) return 'Saved, nothing started: it waits in Notes, under "Needs a decision".';
  Json? read(String k) => item[k] == null ? null : Store.decode(item[k] as String);
  final s = read('suggestion');
  final project = store.ideas[item['idea_id']]?['project'] ?? read('chosen')?['project'] ?? (s?['decision'] == 'idea' ? s!['project'] : general);
  return 'Kept as a note in ${projectLabel(project)}';
}

void openWhere(NavigatorState nav, Store store, Json item) {
  final task = item['task_id'] as String?;
  nav.push(MaterialPageRoute(builder: (_) => task != null ? TaskScreen(store: store, taskId: task) : NoteScreen(store: store, ideaId: item['idea_id'] as String?, inboxId: item['id'] as String)));
}

/// Where a box is on the screen, to say something once the box itself is gone. [nav]: what it opens pages in; the Mac app's
/// middle can be replaced meanwhile, and then they open in the window ([root]).
typedef _Page = ({ScaffoldMessengerState? messenger, NavigatorState nav, NavigatorState root});

/// Say it, with a button that opens it.
void _sayWhere(_Page page, Store store, String id) {
  final item = store.inbox[id], m = page.messenger;
  if (item == null || m == null || !m.mounted) return;
  m.showSnackBar(SnackBar(
    persist: false,   // with a button, a snack bar would otherwise stay until swiped (2026-12-17)
    duration: const Duration(seconds: 8),
    content: Text(whereIs(store, item)),
    action: SnackBarAction(label: 'Open', onPressed: () => openWhere(page.nav.mounted ? page.nav : page.root, store, store.inbox[id] ?? item)),
  ));
}

/// Nobody is there to pick what it becomes: the Mac files it like any other, and you're told where.
Future<void> _fileIt(_Page page, Store store, String id) async {
  await store.releaseThought(id);
  _sayWhere(page, store, id);
}

/// The + button: one box to type or talk into. What it becomes (a task, a chat, a note) comes after (2026-12-14).
class AddFab extends StatelessWidget {
  const AddFab({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) =>
      FloatingActionButton(heroTag: 'add', tooltip: 'Add', onPressed: () => showCompose(context, store), child: const Icon(Icons.add));
}

/// From the pill: back to where that memo is shown.
void openTalk(BuildContext context, Store store) =>
    store.talk.recording && store.talk.owner != null ? showListening(context, store.talk) : showCompose(context, store);

Future<void> showCompose(BuildContext context, Store store) => showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,   // the card below draws its own rounded shape
      elevation: 0,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(8, 0, 8, 8 + MediaQuery.of(ctx).viewInsets.bottom),
        child: Material(
          color: Theme.of(ctx).colorScheme.surfaceContainerLow,
          shape: RoundedRectangleBorder(borderRadius: rounded(context, 28)),
          clipBehavior: Clip.antiAlias,
          child: Padding(padding: const EdgeInsets.only(top: 16), child: _Compose(store: store)),
        ),
      ),
    );

/// The same box on a page instead of a sheet: the first tab of the desktop workspace (2026-12-28). [project]: the one
/// picked there, if any; what you write is then for it. It changes while the box stays, with its words and its recording.
class NoteBox extends StatelessWidget {
  const NoteBox({super.key, required this.store, this.project});
  final Store store;
  final ValueListenable<String?>? project;

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<String?>(
        valueListenable: project ?? const AlwaysStoppedAnimation<String?>(null),
        builder: (context, picked, _) => Scaffold(
          body: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 720),
              child: ListView(shrinkWrap: true, padding: const EdgeInsets.symmetric(vertical: 28), children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
                  child: Text(picked == null ? 'New note' : 'New note in ${projectLabel(picked)}', style: Theme.of(context).textTheme.headlineSmall),
                ),
                _Compose(store: store, inline: true, project: picked),
              ]),
            ),
          ),
        ),
      );
}

class _Compose extends StatefulWidget {
  const _Compose({required this.store, this.inline = false, this.project});
  final Store store;
  /// Picked beside the box: what you choose for the note happens there, whatever DevOS guessed.
  final String? project;
  /// On a page, not in a sheet: there is nothing to close, so it empties for the next note.
  final bool inline;
  @override
  State<_Compose> createState() => _ComposeState();
}

class _ComposeState extends State<_Compose> {
  /// What you type is kept on this phone as you type: closed by a touch beside the sheet, it's here when you open it again.
  late final _text = widget.store.draftText(widget.inline ? 'compose:box' : 'compose');   // each has its own words
  final _focus = FocusNode();
  /// The + sheet on the phone shares one memo, which goes on when the sheet is closed; any other box has its own.
  bool get _stays => keepsTalking && !widget.inline;
  late final Talking _talk = _stays ? widget.store.talk : Talking(widget.store);
  bool _shows = false;   // this box is on top, showing the mic or what it records
  /// The words just sent: saved on this phone (the box is empty again), on their way to the Mac.
  String? _sent;
  Json _pick = const {};   // the model and effort for a task started from a held memo
  Json _chatPick = const {};   // …and for a chat started from it
  /// Sent "on hold", typed (2026-12-29) or spoken: its words stay on screen with what DevOS thinks it is, until you pick.
  String? _held;
  bool _chose = false;   // a button on the held memo was used
  /// The memo's words, to correct before anything is done with them (asked 2026-12-18): the Mac's transcript of a held
  /// memo, or the phone's own of one the Mac couldn't take. Null until there are any.
  DraftText? _words;
  bool get _edited => _words != null && _words!.changed;
  /// The Mac couldn't be reached: the memo waits on the phone, with its words made here.
  Kept? _offline;
  bool _transcribingHere = false, _offlineDone = false;
  bool _busy = false;
  String? _error;
  late _Page _page;   // to say where it went once this is closed

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _page = (messenger: ScaffoldMessenger.maybeOf(context), nav: Navigator.of(context), root: Navigator.of(context, rootNavigator: true));
  }

  @override
  void initState() {
    super.initState();
    _focus.addListener(() => setState(() {}));
    _text.addListener(() => setState(() {}));
    _talk.addListener(_talked);
  }

  void _talked() {
    if (!mounted) return;
    setState(() {});
    if (_shows && _talk.ended) _finish().ignore();   // stopped here, on the bar, or at the time limit
  }

  /// Kept up to date from build: while no box shows the memo, the bar above every page does.
  void _showing(bool shows) {
    if (shows == _shows) return;
    _shows = shows;
    final talk = _talk;
    scheduleMicrotask(() {   // after this frame: the bar redraws
      talk.shown(null, shows);
      if (shows) _talked();
    });
  }

  /// Empty again, for the next note (the box on a page).
  void _reset() {
    _words?.dispose();
    _words = null;
    _sent = _held = _error = null;
    _offline = null;
    _busy = _chose = _offlineDone = _transcribingHere = false;
  }

  /// Done with what was in it: the sheet closes; the box on a page empties.
  void _close() => widget.inline ? setState(_reset) : closeSheet(context);

  void _setWords(String id, String words) {
    _words?.dispose();
    _words = widget.store.draftText('memo:$id', original: words)..addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _talk.removeListener(_talked);
    final store = widget.store, talk = _talk, page = _page, id = _held, waits = _offline, words = _words;
    final text = words?.all.trim() ?? '', edited = _edited && text.isNotEmpty, chose = _chose, offlineDone = _offlineDone;
    // Closed while recording (Back, a swipe): the + sheet on the phone only minimizes it. Elsewhere what was said is kept
    // and sent, as if Stop. Only Cancel throws it away.
    if (!_stays) {
      talk.stop();
      talk.take()?.then((r) => r.id == null ? null : _fileIt(page, store, r.id!)).ignore();
    }
    if (_shows) scheduleMicrotask(() => talk.shown(null, false));
    // After this frame: the store tells every page about it, and none may redraw while this one goes.
    Future.microtask(() {
      if (id != null && !chose) {
        // A held memo and no choice made: it's filed as a note (with a chat if it asks something), not left waiting in
        // "Needs a decision".
        final corrected = edited ? store.editThought(id, text, route: false).went : Future.value();
        words?.done();
        corrected.then((_) => _fileIt(page, store, id)).ignore();
      }
      if (waits != null && !offlineDone) {   // the phone's words not yet saved: they're kept with the memo
        try {
          if (text.isNotEmpty && store.waiting().contains(waits)) store.setPhoneText(waits, text, edited: edited);
          words?.done();
        } finally {   // also when the words couldn't be saved (a full phone): the recording still goes
          _letGo(store, waits);
        }
      }
    }).ignore();
    _words?.dispose();
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  /// Done with a memo that waited here for its words: it goes when the Mac answers.
  static void _letGo(Store store, Kept k) {
    k.editing = false;
    if (store.live) store.sendKept(only: k).ignore();
  }

  Future<void> _record() async {
    if (!widget.inline) FocusScope.of(context).unfocus();   // the keyboard goes; on a page the box keeps ⌘⇧D to stop
    setState(() => _error = null);
    try {
      await _talk.start();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
      return;
    }
    if (!mounted && !_stays) await _talk.cancel();
  }

  Future<void> _stop({bool cancel = false}) async {
    if (!cancel) return _talk.stop();   // [_talked] takes it from here
    try {
      await _talk.cancel();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  /// The memo that was just stopped: what it is, to pick from.
  Future<void> _finish() async {
    final heard = _talk.take();
    if (heard == null) return;
    final m = ScaffoldMessenger.maybeOf(context), nav = Navigator.of(context), store = widget.store, page = _page;
    setState(() => _busy = true);
    try {
      final r = await heard;
      if (r.cut) m?.showSnackBar(const SnackBar(content: Text(kCutShort)));
      if (!mounted) {
        if (r.id != null) await _fileIt(page, store, r.id!);   // nobody is here to say what it is
        if (r.kept != null) sayKept(m, nav, store, r.kept!.refused ? r.kept!.error : null);
      } else if (r.id != null) {
        setState(() => _held = r.id);
      } else if (r.kept != null) {
        await _waits(r.kept!);
      } else {
        setState(() => _error = 'Nothing was recorded. Hold on a moment longer before you stop.');
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Saved on this phone before anything else (2026-12-27: with the Mac off, the words sat in a greyed-out box behind a
  /// spinner; the keyboard went, the sheet moved, the next touch closed it, and they were gone).
  Future<void> _send() async {
    final t = _text.all.trim();
    if (t.isEmpty || _sent != null || _adding) return;
    final Sent s;
    try {
      s = widget.store.addThought(t, hold: true);
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
      return;
    }
    _text.done();
    setState(() {
      _sent = t;
      _error = null;
    });
    final store = widget.store, page = _page;
    String? idIn(Json? reply) => (reply?['item'] as Json?)?['id'] as String?;
    final id = idIn(await tellSent(context, store, s));   // says so itself when it stays here, also with the sheet closed
    if (id != null && mounted) {
      return setState(() {   // the words stay, with the buttons for what they become
        _sent = null;
        _held = id;
      });
    }
    // Closed meanwhile, or the Mac takes long: nobody will pick, so it's filed when it's there.
    s.went.then((w) => idIn(w.reply) == null ? null : _fileIt(page, store, idIn(w.reply)!)).ignore();
    if (mounted) _close();
  }

  /// The Mac didn't take it now: the memo waits on the phone. With the speech model here, its words come now, to correct.
  Future<void> _waits(Kept k) async {
    final store = widget.store;
    if (!store.speechReady || k.refused) {
      sayKept(ScaffoldMessenger.maybeOf(context), Navigator.of(context), store, k.refused ? k.error : null);
      return _close();
    }
    k.editing = true;   // it waits for its words
    setState(() {
      _offline = k;
      _transcribingHere = true;
    });
    try {
      final words = await store.transcribeHere(k);
      if (!mounted) return;
      setState(() => _setWords(k.cid, words));
    } catch (e) {
      if (mounted) setState(() => _error = "Couldn't turn it into words on the phone (${e.toString().replaceFirst('Exception: ', '')}). It's saved; the Mac will.");
    } finally {
      if (mounted) setState(() => _transcribingHere = false);
    }
  }

  Future<void> _saveOffline() async {
    final k = _offline!, store = widget.store;
    store.setPhoneText(k, _words!.all, edited: _edited);
    _words!.done();
    _offlineDone = true;
    _letGo(store, k);
    sayKept(ScaffoldMessenger.maybeOf(context), Navigator.of(context), store);
    _close();
  }

  Future<void> _discardOffline() async {
    _offlineDone = true;
    _words?.done();
    widget.store.deleteKept(_offline!);
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(content: Text('Discarded')));
    _close();
  }

  Widget _offlineView(ThemeData theme) => Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text("$theOtherUp can't be reached: this note waits on $thisDevice and goes there when it answers.", style: theme.textTheme.bodySmall),
        const SizedBox(height: 10),
        if (_transcribingHere)
          Row(children: [
            const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
            const SizedBox(width: 8),
            Text('Turning speech into text on the phone…', style: theme.textTheme.bodySmall),
          ])
        else ...[
          if (_words != null)
            WithFiles(
              store: widget.store,
              box: _words!,
              child: TextField(
                controller: _words,
                minLines: 2,
                maxLines: 8,
                style: theme.textTheme.bodyLarge,
                decoration: InputDecoration(border: const OutlineInputBorder(), labelText: 'What you said: correct it if needed', suffixIcon: AttachButton(store: widget.store, box: _words!)),
              ),
            ),
          const SizedBox(height: 10),
          Wrap(spacing: 8, children: [
            BusyButton(onPressed: (_words?.all.trim() ?? '').isEmpty ? null : _saveOffline, icon: Icons.save_alt, label: const Text('Save note')),
            BusyButton.text(onPressed: _discardOffline, label: const Text('Discard')),
          ]),
        ],
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
      ]);

  /// Your corrections, on the Mac. Kept on this phone either way.
  Future<void> _correct({required bool route}) async {
    final w = await widget.store.editThought(_held!, _words!.all.trim(), route: route).went;
    if (w.reply == null) throw Exception("Your corrected words are saved on $thisDevice. ${w.refused ?? "$theOtherUp isn't answering: they go there when it does."}");
  }

  /// Check again what the memo is, with the corrected words.
  Future<void> _recheck() async {
    final text = _words!.all.trim();
    if (text.isEmpty) return;
    try {
      await _correct(route: true);
      _words!.done();
      if (mounted) setState(() => _setWords(_held!, text));
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  /// Act on the held memo: start or continue a task, chat about it, keep it as a note, or throw it away.
  Future<void> _act(Json choice) async {
    _chose = true;
    final store = widget.store, page = _page;
    final nav = Navigator.of(context);
    final m = ScaffoldMessenger.of(context);
    final id = _held!, before = store.inbox[id];   // a discarded one is gone from the list afterwards
    setState(() => _busy = true);
    try {
      // Your corrections are what it becomes, whichever button.
      if (_edited && choice['action'] != 'dismiss' && _words!.all.trim().isNotEmpty) await _correct(route: false);
      final send = const {'start', 'queue', 'new_project'}.contains(choice['action'])
          ? {...choice, 'pick': _pick}
          : choice['action'] == 'chat' ? {...choice, 'chat_pick': _chatPick} : choice;
      if (!mounted) {
        await store.actOnThought(_held!, send);   // closed meanwhile: what you picked still happens
        return;
      }
      if (!await actOrCopy(context, store, _held!, send)) {
        _chose = false;   // still held here, to pick something else
        return;
      }
      _words?.done();
      final id = _held!, item = store.inbox[id] ?? const {};
      if (!mounted) return;
      final current = ModalRoute.of(context)?.isCurrent ?? false;
      if (widget.inline) {
        setState(_reset);
      } else if (current) {
        nav.pop();
      }
      if (!current) return;
      // What was picked, so it can be changed afterwards (ADR 0031).
      SnackBar picked(String said) => SnackBar(
            persist: false,   // with a button, a snack bar would otherwise stay until swiped (2026-12-17)
            content: Text(said),
            action: SnackBarAction(label: 'Change', onPressed: () => changePick(nav.context, store, {...?before, ...item, 'id': id, 'chosen': jsonEncode(choice)})),
          );
      switch (choice['action']) {
        case 'start' || 'queue' || 'follow_up' || 'new_project':
          final tid = item['task_id'] as String?;
          if (tid != null && choice['action'] != 'queue') nav.push(MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: tid)));
          if (choice['action'] == 'queue') m.showSnackBar(picked('Queued. It runs after your "before you leave" check.'));
        case 'chat':
          final iid = item['idea_id'] as String?;
          if (iid != null) nav.push(MaterialPageRoute(builder: (_) => NoteScreen(store: store, ideaId: iid)));
        case 'idea':
          _sayWhere(page, store, id);
        case 'dismiss':
          m.showSnackBar(picked('Discarded'));
      }
    } catch (e) {
      _chose = false;   // nothing was done with it: closing the sheet files it
      if (mounted) setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// More of a held memo, by voice (asked 2026-12-30): it goes after [before], and DevOS checks again what the whole note
  /// is. Closed meanwhile (the mic goes on), it still goes into the note.
  Future<void> Function(String path, bool cut) _more(String id, String before) {
    final store = widget.store, messenger = ScaffoldMessenger.maybeOf(context);
    bool here() => mounted && _held == id;
    return (path, cut) async {
      DraftText? box, closed;
      // Shown at once, when it's still open. The recording stays with the note's words, then goes along with them.
      final said = await dictate(store, path, () => box = here() && _words != null ? _words! : closed = store.draftText('memo:$id', original: before), cut: cut);
      if (box == null) {   // no words: it's a voice note of its own now
        here() ? setState(() => _error = said) : messenger?.showSnackBar(SnackBar(content: Text(said!)));
        return;
      }
      final all = box!.all, sent = store.editThought(id, all, route: here());
      store.keeper.handOver('memo:$id', sent.kept);
      if (closed != null) {
        closed!.done();
        closed!.dispose();
      }
      if (!here()) {
        messenger?.showSnackBar(SnackBar(content: Text(said ?? 'Added to your note')));
        return;
      }
      if (said != null) setState(() => _error = said);   // its end is missing
      final w = await sent.went;
      if (!here()) return;
      if (w.reply == null) {
        setState(() => _error = "Added, and saved on $thisDevice. ${w.refused ?? "$theOtherUp isn't answering: it goes there when it does."}");
        return;
      }
      _words!.done();
      setState(() => _setWords(id, all));
    };
  }

  Widget _heldView(ThemeData theme) {
    final item = widget.store.inbox[_held!];
    final status = item?['status'] as String? ?? 'transcribing';
    final words = (item?['text'] as String?) ?? '';
    if (words.isNotEmpty && !_chose && (_words == null || (!_edited && words != _words!.original))) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || _edited || words == _words?.original) return;
        setState(() => _setWords(_held!, words));
      });
    }
    // Settled elsewhere while this stood open (on another device, or by itself after 15 minutes).
    if (!_chose && !_busy && (item == null ? _words != null : const {'filed', 'sent'}.contains(status))) {
      return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (words.isNotEmpty) Text(plainFiles(words), maxLines: 6, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyLarge),
        const SizedBox(height: 10),
        Text(item == null ? 'This was already sorted or discarded.' : whereIs(widget.store, item), style: theme.textTheme.bodySmall),
        const SizedBox(height: 10),
        Wrap(spacing: 8, children: [
          if (item != null) FilledButton(onPressed: () => openWhere(_page.nav, widget.store, item), child: const Text('Open')),
          TextButton(
            onPressed: () {
              _chose = true;   // nothing left to file
              _close();
            },
            child: Text(widget.inline ? 'Write another' : 'Close'),
          ),
        ]),
      ]);
    }
    final typed = item?['source'] == 'typed';
    final s = item?['suggestion'] == null ? null : Store.decode(item!['suggestion'] as String);
    final waiting = status == 'transcribing' || status == 'routing' || status == 'recording';
    final small = theme.textTheme.bodySmall;
    final project = s?['project'] as String?;
    final kind = s?['kind'] as String?;
    final decision = s?['decision'] as String?;
    final chatFirst = s?['answer_now'] == true || kind == 'question';
    final moreKey = 'memo:$_held';
    // While you add to it by voice, nothing is done with the note yet.
    final adding = _talk.recordingFor(moreKey) || _talk.hearing(moreKey);
    // The button for what it looks like comes first and filled; the others follow.
    final taskLabel = kind == 'fix' ? 'Fix it' : 'Start task';
    // The project picked beside the box, else a sure guess; otherwise Start asks where (2026-12-25).
    final picked = widget.project;
    final target = picked ?? project;
    final sure = (picked != null || !unsureWhere(s)) && widget.store.projects.contains(target);
    final onProject = sure ? ' · ${projectLabel(target!)}' : '…';
    // Kept with the project picked, else the one it's about, also when it reads like work to start now.
    Json keep(String action) => {'action': action, if (picked != null || (decision != 'idea' && widget.store.allProjects.contains(project))) 'project': target};
    Future<void> start() async {
      final c = sure
          ? <String, dynamic>{'action': 'start', 'project': target}
          : await askWhere(context, widget.store, guess: target, newName: newNameOf(s), basedOn: basedOnOf(s));
      if (c != null && mounted) await _act(c);
    }
    Future<void> startNew() async {
      final c = await askNewProject(context, widget.store, name: newNameOf(s), basedOn: basedOnOf(s));
      if (c != null && mounted) await _act(c);
    }
    final buttons = <(String, IconData, Future<void> Function())>[
      if (decision == 'follow_up' && (s?['task_id'] as String? ?? '').isNotEmpty)
        ('Continue task', Icons.replay, () => _act({'action': 'follow_up', 'project': project, 'task_id': s!['task_id']})),
      if (decision == 'new_project') (newProjectLabel(s), Icons.create_new_folder_outlined, startNew),
      if (decision == 'new_task' && !chatFirst) ('$taskLabel$onProject', kind == 'fix' ? Icons.build_outlined : Icons.play_arrow, start),
      if (chatFirst) ('Chat', Icons.forum_outlined, () => _act(keep('chat'))),
      if (!chatFirst && decision != 'new_task' && decision != 'follow_up' && decision != 'new_project') ('Keep as note', Icons.sticky_note_2_outlined, () => _act(keep('idea'))),
    ];
    final labels = buttons.map((b) => b.$1).toSet();
    final more = <(String, IconData, Future<void> Function())>[
      if (newNameOf(s).isNotEmpty && decision != 'new_project') (newProjectLabel(s), Icons.create_new_folder_outlined, startNew),
      if (!labels.any((l) => l.startsWith('Start task') || l.startsWith('Fix it'))) ('$taskLabel$onProject', kind == 'fix' ? Icons.build_outlined : Icons.play_arrow, start),
      if (!labels.contains('Chat')) ('Chat', Icons.forum_outlined, () => _act(keep('chat'))),
      if (!labels.contains('Keep as note')) ('Keep as note', Icons.sticky_note_2_outlined, () => _act(keep('idea'))),
    ];
    // In the words' box, Shift+Enter is the first button.
    final first = [...buttons, ...more].firstOrNull?.$3;
    return SendKey(onSend: waiting || adding || _busy || words.isEmpty ? null : first, child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (item?['partial'] == 1)
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Text('Only part of this memo reached the Mac: the end may be missing.', style: small?.copyWith(color: theme.colorScheme.error)),
        ),
      if (words.isNotEmpty) ...[
        if (_words != null)
          WithFiles(
            store: widget.store,
            box: _words!,
            child: TextField(
              controller: _words,
              readOnly: adding,
              minLines: 1,
              maxLines: 8,
              style: theme.textTheme.bodyLarge,
              decoration: InputDecoration(
                isDense: true,
                border: const OutlineInputBorder(),
                suffixIcon: AttachButton(store: widget.store, box: _words!, enabled: !adding && !_busy),
                helperText: _edited ? 'Your corrected words are what it becomes' : typed ? 'Tap to change anything' : 'Tap to correct anything misheard',
              ),
            ),
          ),
        if (_edited && !waiting && !adding)
          Align(
            alignment: Alignment.centerLeft,
            child: BusyButton.text(onPressed: _busy ? null : _recheck, icon: Icons.refresh, label: const Text('Check again what it is')),
          ),
      ],
      if (words.isNotEmpty && _words != null && (!waiting || adding))
        ContinueByVoice(
          talk: _talk,
          owner: moreKey,
          heard: _more(_held!, _words!.all),
          onError: (e) => setState(() => _error = e),
        ),
      const SizedBox(height: 10),
      if (waiting && !adding)
        Row(children: [
          const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
          const SizedBox(width: 8),
          Flexible(child: Text(status != 'routing' ? 'Turning speech into text…' : 'Saved. Working out what it is…', style: small)),
        ])
      else if (!adding) ...[
        if (item?['error'] != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(item!['error'] as String, style: small?.copyWith(color: theme.colorScheme.error))),
        if (s != null && s['reason'] != null) Padding(padding: const EdgeInsets.only(bottom: 10), child: Text(s['reason'] as String, style: small)),
        if (words.isEmpty && status == 'new')   // no words (silent, or it couldn't be transcribed): try again or throw away
          Wrap(spacing: 8, runSpacing: 8, children: [
            if (item?['audio'] != null)
              BusyButton.tonal(
                onPressed: _busy ? null : () => widget.store.retranscribe(_held!).catchError((e) => setState(() => _error = '$e')),
                icon: Icons.refresh,
                label: const Text('Try again'),
              ),
            BusyButton.text(onPressed: _busy ? null : () => _act({'action': 'dismiss'}), label: const Text('Discard')),
          ]),
        if (words.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 10), child: Text('Saved. What should it become?', style: theme.textTheme.titleSmall)),
        if (words.isNotEmpty)
          MemoButtons(key: ValueKey('memo-$_held'), main: buttons, more: more, busy: _busy, onDiscard: () => _act({'action': 'dismiss'})),
        // Where Start runs, when starting it is what this memo looks like.
        if (words.isNotEmpty && decision == 'new_task' && !chatFirst) ...[
          const SizedBox(height: 12),
          WhereChoice(onChanged: () => setState(() {})),
          const SizedBox(height: 4),
          ClaudeChip(store: widget.store, draft: _pick, onDraft: (p) => setState(() => _pick = p)),
        ],
      ],
      if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
    ]));
  }

  String get _sayKey => 'words:${_text.key}';
  /// What you say about the files is on its way into the box.
  bool get _adding => _talk.recordingFor(_sayKey) || _talk.hearing(_sayKey);

  /// With files attached, what you say goes into the box, to send with them.
  Widget _sayWords() => ContinueByVoice(
        talk: _talk,
        owner: _sayKey,
        label: 'Say it',
        heard: sayInto(widget.store, _text.key, () => mounted ? _text : null, ScaffoldMessenger.maybeOf(context)),
        onError: (e) => setState(() => _error = e),
      );

  /// The words as they come while you talk.
  Widget _liveWords(ThemeData theme) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final words = _talk.words;
          return Padding(
            padding: const EdgeInsets.only(top: 12, left: 8, right: 8),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 160),
              child: SingleChildScrollView(
                reverse: true,
                child: Text(words.isEmpty ? 'Your words show here as you talk…' : words,
                    style: words.isEmpty ? theme.textTheme.bodySmall : theme.textTheme.bodyLarge),
              ),
            ),
          );
        },
      );

  /// The box on a page, laid out like the chat's: the words, then which Claude (model and effort) beside the mic and
  /// Send, both always there (asked 2026-12-28).
  Widget _pageBox(ThemeData theme, bool rec, Duration d) {
    void talk() {
      if (!_busy && (rec || _text.files.isEmpty)) rec ? _stop() : _record();
    }
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: CallbackShortcuts(
        bindings: {const SingleActivator(LogicalKeyboardKey.keyD, meta: true, shift: true): talk},
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          WithFiles(store: widget.store, box: _text, child: TextField(
            controller: _text,
            focusNode: _focus,
            autofocus: true,
            readOnly: rec,
            minLines: 4,
            maxLines: 12,
            keyboardType: writingKeyboard,   // wraps long lines; Enter sends on the phone, Shift+Enter on the Mac
            textInputAction: writingAction(TextInputAction.send),
            onSubmitted: (_) => rec ? null : _send(),
            textCapitalization: TextCapitalization.sentences,
            decoration: InputDecoration(
              hintText: rec ? 'Listening… click stop (or ⌘⇧D) when done' : 'Type or talk…',
              border: OutlineInputBorder(borderRadius: rounded(context, 14)),
              contentPadding: const EdgeInsets.all(16),
              suffixIcon: AttachButton(store: widget.store, box: _text, enabled: !rec && !_busy),
            ),
          )),
          if (_text.files.isNotEmpty && !rec) _sayWords(),
          if (rec) _liveWords(theme),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 8, left: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
          const SizedBox(height: 10),
          Row(children: [
            Expanded(
              child: rec
                  ? Row(children: [
                      Icon(Icons.fiber_manual_record, color: Colors.red.shade400, size: 16),
                      const SizedBox(width: 8),
                      Text('Recording ${d.inMinutes}:${(d.inSeconds % 60).toString().padLeft(2, '0')}'),
                      const SizedBox(width: 8),
                      TextButton(onPressed: () => _stop(cancel: true), child: const Text('Cancel')),
                    ])
                  // A note can become a build or a chat, and each has its own pick.
                  : Wrap(spacing: 8, runSpacing: 6, children: [
                      ClaudeChip(store: widget.store, draft: _pick, onDraft: (p) => setState(() => _pick = p)),
                      ClaudeChip(store: widget.store, chat: true, draft: _chatPick, onDraft: (p) => setState(() => _chatPick = p)),
                    ]),
            ),
            IconButton(
              tooltip: rec ? 'Stop' : 'Record',
              onPressed: _busy || _text.files.isNotEmpty ? null : talk,   // with files, what you say goes into the box
              style: rec ? IconButton.styleFrom(backgroundColor: theme.colorScheme.errorContainer) : null,
              icon: Icon(rec ? Icons.stop : Icons.mic_none),
            ),
            const SizedBox(width: 6),
            FilledButton.icon(
              onPressed: _busy || rec || _adding || _text.all.trim().isEmpty ? null : _send,
              icon: _busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.send),
              label: const Text('Send'),
            ),
          ]),
        ]),
      ),
    );
  }

  /// The sheet while it records.
  Widget _listening(ThemeData theme) => ListeningView(
        talk: _talk,
        onCancel: () => _stop(cancel: true),
        onDone: _stop,
        onMinimize: _stays ? () => closeSheet(context) : null,
        below: Column(mainAxisSize: MainAxisSize.min, children: [
          Align(alignment: Alignment.centerLeft, child: _liveWords(theme)),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final rec = _talk.recordingFor(null);   // another box's memo is not this one's
    final d = _talk.length;
    _showing((ModalRoute.isCurrentOf(context) ?? true) && _offline == null && _sent == null && _held == null);
    final typing = (_focus.hasFocus && MediaQuery.viewInsetsOf(context).bottom > 0) || _text.all.trim().isNotEmpty;
    if (_offline != null) {
      return Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 16), child: SafeArea(top: false, child: SendKey(onSend: _transcribingHere || (_words?.all.trim() ?? '').isEmpty ? null : _saveOffline, child: _offlineView(theme))));
    }
    if (_sent != null) {
      return Padding(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 20),
        child: SafeArea(
          top: false,
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(plainFiles(_sent!), maxLines: 6, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodyLarge),
            const SizedBox(height: 12),
            Row(children: [
              Icon(onMac ? Icons.laptop_mac : Icons.phone_android, size: 18, color: theme.colorScheme.primary),
              const SizedBox(width: 8),
              Expanded(child: Text('Saved on $thisDevice. Sending to $theOther…', style: theme.textTheme.bodySmall)),
              const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
            ]),
          ]),
        ),
      );
    }
    if (_held != null) {
      return ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) => Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: SafeArea(top: false, child: _heldView(theme)),
        ),
      );
    }
    if (widget.inline) return SendKey(onSend: _busy || rec ? null : _send, child: _pageBox(theme, rec, d));
    if (rec) return _listening(theme);
    return SendKey(onSend: _busy ? null : _send, child: Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
      child: SafeArea(
        top: false,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(
              child: WithFiles(store: widget.store, box: _text, child: TextField(
                      controller: _text,
                      focusNode: _focus,
                      minLines: 1,
                      maxLines: 6,
                      keyboardType: writingKeyboard,   // wraps long lines; Enter sends on the phone, Shift+Enter on the Mac
                      textInputAction: writingAction(TextInputAction.send),
                      onSubmitted: (_) => _send(),
                      textCapitalization: TextCapitalization.sentences,
                      decoration: InputDecoration(hintText: 'Type or talk…', suffixIcon: AttachButton(store: widget.store, box: _text)),
                    )),
            ),
            const SizedBox(width: 8),
            // Mic when idle, Send while typing: the one leaving slides out sideways, the other slides in.
            AnimatedSwitcher(
              duration: const Duration(milliseconds: 240),
              switchInCurve: Curves.easeOutBack,
              switchOutCurve: Curves.easeIn,
              transitionBuilder: (child, anim) => SlideTransition(
                position: Tween(begin: Offset(child.key == const ValueKey('send') ? 1.2 : -1.2, 0), end: Offset.zero).animate(anim),
                child: FadeTransition(opacity: anim, child: ScaleTransition(scale: anim, child: child)),
              ),
              child: _busy
                  ? const SizedBox(key: ValueKey('busy'), width: 52, height: 52,
                      child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))))
                  : typing
                  ? IconButton.filled(key: const ValueKey('send'), tooltip: 'Send', iconSize: 24, onPressed: _send, icon: const Icon(Icons.send))
                  : IconButton.filledTonal(
                      key: const ValueKey('mic'),
                      tooltip: 'Record',
                      iconSize: 26,
                      onPressed: _record,
                      icon: const Icon(Icons.mic_none),
                    ),
            ),
          ]),
          if (_text.files.isNotEmpty) _sayWords(),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 8, left: 8), child: Text(_error!, style: TextStyle(color: theme.colorScheme.error))),
        ]),
      ),
    ));
  }
}

typedef MemoButton = (String, IconData, Future<void> Function());

/// What to do with a memo just said, in few buttons (asked 2026-12-29): what it looks like and one more; "Other…" shows
/// the rest, and Discard.
class MemoButtons extends StatefulWidget {
  const MemoButtons({super.key, required this.main, required this.more, required this.onDiscard, this.busy = false});
  final List<MemoButton> main, more;
  final Future<void> Function() onDiscard;
  final bool busy;

  @override
  State<MemoButtons> createState() => _MemoButtonsState();
}

class _MemoButtonsState extends State<MemoButtons> {
  bool _others = false;

  @override
  Widget build(BuildContext context) {
    final all = [...widget.main, ...widget.more];
    final busy = widget.busy;
    return Wrap(spacing: 8, runSpacing: 8, children: [
      for (final (i, b) in (_others ? all : all.take(2)).indexed)
        i == 0
            ? BusyButton(onPressed: busy ? null : b.$3, icon: b.$2, label: Text(b.$1))
            : i < widget.main.length
                ? BusyButton.tonal(onPressed: busy ? null : b.$3, icon: b.$2, label: Text(b.$1))
                : BusyButton.outlined(onPressed: busy ? null : b.$3, icon: b.$2, label: Text(b.$1)),
      if (_others)
        BusyButton.text(onPressed: busy ? null : widget.onDiscard, label: const Text('Discard'))
      else
        TextButton(onPressed: () => setState(() => _others = true), child: const Text('Other…')),
    ]);
  }
}
