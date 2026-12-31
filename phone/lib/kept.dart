// Nothing you type or record is lost (asked 2026-12-27, ADR 0024: "be locally on my phone saved … only when you are sure
// they reached the Mac, only then remove"). On this phone, in small files of their own:
// - what you sent ([Kept]): written before the box it came from is cleared and before any network is tried, and removed
//   only when the Mac has answered that it has it. Until then it's sent again by itself, and shown in "Notes on this phone";
// - recordings: written as you talk (memo.dart). One that was cut off (the app was closed) is found here on the next start.
//   One said into a box belongs to that box once its words are in it, then to what you send from there: it goes when the
//   Mac has those words, not before (2026-12-29);
// - what you typed and didn't send ([Keeper.draft]): written as you type, so closing the box, leaving the page or the app
//   being closed doesn't lose it;
// - files you attached ([Keeper.takeFile]): copied here when you pick them, and removed once the Mac has them.
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/widgets.dart';

import 'files.dart';
import 'memo.dart' show repairWav, tooShort;

/// One thing you sent, until the Mac has it.
class Kept {
  Kept({required this.cid, required this.at, required this.to, required this.where, required this.path, this.body = const {}, this.text = '', this.textKey = 'text', this.audio, this.upload = false, this.edited = false, List<String>? heard}) : heard = heard ?? [];

  Kept.fromJson(Map<String, dynamic> j)
      : cid = j['cid'] as String,
        at = DateTime.parse(j['at'] as String),
        to = j['to'] as String,
        where = j['where'] as String,
        path = j['path'] as String,
        body = Map<String, dynamic>.from(j['body'] as Map),
        text = j['text'] as String,
        textKey = j['text_key'] as String,
        audio = j['audio'] as String?,
        heard = [...?(j['heard'] as List?)?.cast<String>()],
        upload = j['upload'] == true,
        edited = j['edited'] == true,
        error = j['error'] as String?,
        refused = j['refused'] == true,
        folderBusy = j['folder_busy'] == true,
        tries = (j['tries'] as num).toInt(),
        done = j['done'] == true;

  /// The id the Mac knows it by: sent twice, it's taken once. A recording's is the name of its file.
  final String cid;
  final DateTime at;
  /// What it's for: `notes`, `note:<id>`, `chat:<id>`, `task:<id>`… What goes to one place goes in order. [where]: in words.
  String to, where;
  /// The request that delivers it.
  String path;
  Map<String, dynamic> body;
  /// The words, to show. For a recording: once they are known (made here or by the Mac).
  String text;
  /// Which field of [body] they go in, when the Mac first turns the recording into words.
  final String textKey;
  /// A recording, in [Keeper.home]; kept as long as this is.
  final String? audio;
  /// Recordings some of [text] was said in, in [Keeper.home]: also kept as long as this is, in case the words are wrong.
  final List<String> heard;
  /// The recording itself is what goes (a voice note, or one for a note's chat), with the words made here if there are any.
  final bool upload;
  /// Those words were corrected by you: the Mac uses them as they are.
  bool edited;
  /// Why the last try failed. [refused]: the Mac answered that it won't take it like this; only you send it again.
  String? error;
  bool refused = false;
  /// Refused because another session works in your folder: it can start in its own copy instead.
  bool folderBusy = false;
  int tries = 0;
  /// The Mac has it (or you deleted it): only its files are left to remove.
  bool done = false;
  // Not stored: being sent now; being corrected now (it waits for that).
  bool sending = false, editing = false;
  /// Which of its files is going now, and how much of it (0 to 1). Not stored.
  (String, double)? bringing;

  Map<String, dynamic> toJson() => {
        'cid': cid, 'at': at.toIso8601String(), 'to': to, 'where': where, 'path': path, 'body': body, 'text': text, 'text_key': textKey, 'audio': audio, 'heard': heard,
        'upload': upload, 'edited': edited, 'error': error, 'refused': refused, 'folder_busy': folderBusy, 'tries': tries, 'done': done,
      };
}

/// How sending went. [reply]: the Mac has it, and this is its answer. None: it's still on this phone, and [refused] says why
/// the Mac wouldn't take it (null: it couldn't be reached).
class Went {
  const Went({this.reply, this.refused});
  final Map<String, dynamic>? reply;
  final String? refused;
}

/// Something you just sent: by the time you hold this, it's saved on this phone. [went] follows when a try has ended.
class Sent {
  Sent(this.kept, this.went);
  final Kept kept;
  final Future<Went> went;
}

/// Words left in a box: which one, and since when.
class Draft {
  Draft(this.key, this.where, this.text, this.at, {this.audio = const []});
  final String key, where, text;
  final DateTime at;
  /// Recordings said into this box whose words the Mac doesn't have yet, in [Keeper.home]. Also when the words were erased
  /// or went on to another box: only what you send from here, or you, takes them away.
  final List<String> audio;
}

/// A file is there whole or not at all: written beside, then put in its place. [sure]: on the disk when this returns, so a
/// phone that dies the next moment still has it.
void writeWhole(File f, String text, {bool sure = false}) =>
    (File('${f.path}.part')..writeAsStringSync(text, flush: sure)).renameSync(f.path);

final _random = Random();
/// An id for something you made: when, and a random part.
String newCid() => '${DateTime.now().millisecondsSinceEpoch}${_random.nextInt(1 << 24).toRadixString(16)}';
/// When something was made, from its id.
DateTime? cidTime(String cid) {
  final ms = cid.length < 13 ? null : int.tryParse(cid.substring(0, 13));
  return ms == null ? null : DateTime.fromMillisecondsSinceEpoch(ms);
}

const _noFolder = "DevOS couldn't open its folder on this phone. Close DevOS and open it again.";
const _sounds = {'aac', 'm4a', 'wav'};
String _name(File f) => f.uri.pathSegments.last;
bool _isSound(File f) => _sounds.contains(_name(f).split('.').last);

/// The request that brings a recording to the Mac: a new voice note, or [toNote] a message in that note's chat.
String voicePath(String file, {String? toNote, bool ask = false, bool code = false, bool add = false, bool hold = false}) {
  final parts = file.split('/').last.split('.');
  return '/api/${toNote == null ? 'inbox' : 'ideas/$toNote'}/voice?ext=${parts.last}&cid=${parts.first}'
      '${ask ? '&ask=1' : ''}${code ? '&code=1' : ''}${add ? '&add=1' : ''}${hold ? '&hold=1' : ''}';
}

class Keeper {
  /// [home]: the app's own folder. Null (it isn't known yet): nothing can be kept, so nothing can be sent.
  Keeper([this.home]) {
    if (home == null) return;
    // Until this version, some recordings stayed behind here, sent or not (2026-12-27). They're put aside to look at, not
    // sent by themselves: most would arrive a second time.
    if (!_dir('kept').existsSync()) {
      for (final f in _files('voice-recording').where(_isSound)) {
        try {
          f.renameSync('${(_dir('voice-found')..createSync(recursive: true)).path}/${_name(f)}');
        } catch (_) {}   // one that can't be moved must not hide everything else
      }
    }
    for (final d in ['kept', 'drafts', 'voice-recording']) {
      _dir(d).createSync(recursive: true);
    }
    for (final f in _files('kept').where((f) => f.path.endsWith('.json'))) {
      try {
        final k = Kept.fromJson(jsonDecode(f.readAsStringSync()) as Map<String, dynamic>);
        items.add(k);
        if (k.done) remove(k);
      } catch (_) {
        unreadable.add(f);
      }
    }
    for (final f in _files('drafts').where((f) => f.path.endsWith('.json'))) {
      try {
        final j = jsonDecode(f.readAsStringSync()) as Map<String, dynamic>;
        final audio = [...?(j['audio'] as List?)?.cast<String>()].where((p) => File('${home!.path}/$p').existsSync()).toList();
        _drafts[j['key'] as String] = Draft(j['key'] as String, j['where'] as String, j['text'] as String, DateTime.parse(j['at'] as String), audio: audio);
      } catch (_) {
        unreadable.add(f);
      }
    }
    unreadable.addAll([..._files('kept'), ..._files('drafts')].where((f) => f.path.endsWith('.damaged')));
    unreadable.removeWhere((f) => f.lengthSync() == 0);   // nothing is in it
    final known = {for (final k in items) ...[k.audio, ...k.heard], for (final d in _drafts.values) ...d.audio};
    for (final dir in ['voice-outbox', 'voice-recording']) {
      for (final f in _files(dir).where((f) => _isSound(f) && !known.contains('$dir/${_name(f)}'))) {
        try {
          final k = dir == 'voice-outbox' ? _fromOutbox(f) : _cutOff(f);
          if (k == null) continue;
          final entry = File('${_dir('kept').path}/${k.cid}.json');   // damaged: its words aren't written over
          final i = unreadable.indexWhere((f) => f.path == entry.path);
          if (i >= 0) unreadable[i] = entry.renameSync('${entry.path}.damaged');
          items.add(k);
          save(k);
        } catch (_) {}   // the recording itself is still there for the next start
      }
    }
    items.sort((a, b) => a.cid.compareTo(b.cid));
    found.addAll(_files('voice-found').where(_isSound).toList()..sort((a, b) => b.path.compareTo(a.path)));
  }

  final Directory? home;
  Directory _dir(String name) => Directory('${home!.path}/$name');
  List<File> _files(String dir) => _dir(dir).existsSync() ? _dir(dir).listSync().whereType<File>().toList() : const [];

  /// What the Mac doesn't have yet, oldest first.
  final items = <Kept>[];
  /// Recordings this app left behind before it kept track of them, newest first.
  final found = <File>[];
  /// Entries this app couldn't read back (a damaged file): shown as they are, so their words can still be copied out.
  final unreadable = <File>[];
  File? audioOf(Kept k) => k.audio == null ? null : File('${home!.path}/${k.audio}');
  /// How a file of this app is written down: by its place in [home].
  String placeOf(String path) => path.startsWith('${home!.path}/') ? path.substring(home!.path.length + 1) : path;
  Directory get recordings => home == null ? throw Exception(_noFolder) : _dir('voice-recording');

  /// A recording that waited in the old outbox, named `<id>.<note or its id>[.ask|.code|.add|.hold].<type>`, with the words the
  /// phone made of it beside it (`<id>.txt`; `<id>.edited` when you corrected them).
  Kept _fromOutbox(File f) {
    final p = _name(f).split('.'), words = File('${f.parent.path}/${p[0]}.txt'), to = p[1] == 'note' ? null : p[1];
    return Kept(
      cid: p[0], at: cidTime(p[0]) ?? f.statSync().modified, to: to == null ? 'notes' : 'note:$to', where: to == null ? 'Voice note' : 'Said about a note',
      path: voicePath(f.path, toNote: to, ask: p.contains('ask'), code: p.contains('code'), add: p.contains('add')), audio: 'voice-outbox/${_name(f)}', upload: true,
      text: words.existsSync() ? words.readAsStringSync().trim() : '', edited: File('${f.parent.path}/${p[0]}.edited').existsSync(),
    );
  }

  /// The app was closed while this was being recorded: what was said until then becomes a voice note. Null: nothing was.
  Kept? _cutOff(File f) {
    if (f.path.endsWith('.wav') ? !repairWav(f) : tooShort(f)) {
      f.deleteSync();
      return null;
    }
    final cid = _name(f).split('.').first;
    return Kept(cid: cid, at: cidTime(cid) ?? f.statSync().modified, to: 'notes', where: 'Voice note, cut off when DevOS was closed', path: voicePath(f.path), audio: 'voice-recording/${_name(f)}', upload: true);
  }

  /// Throws when it can't be written (a full phone): the box it came from then keeps it. A recording is on the disk by
  /// itself: it goes all the same (that makes room), and one that doesn't get through is found on the next start.
  void add(Kept k) {
    try {
      save(k);
    } catch (_) {
      if (home == null || !k.upload) rethrow;
    }
    items.add(k);
  }

  void save(Kept k) {
    if (home == null) throw Exception(_noFolder);
    try {
      writeWhole(File('${_dir('kept').path}/${k.cid}.json'), jsonEncode(k.toJson()), sure: true);
    } on FileSystemException catch (e) {
      throw Exception("Your phone couldn't save it (${e.osError?.message ?? e.message}).");
    }
  }

  /// The Mac has it, or you deleted it. With a recording that is written down first, so one half removed when the app is
  /// closed isn't taken for something new on the next start.
  void remove(Kept k) {
    items.remove(k);
    final audio = audioOf(k), entry = File('${_dir('kept').path}/${k.cid}.json');
    final files = [
      if (audio != null) ...[audio, File('${audio.parent.path}/${k.cid}.txt'), File('${audio.parent.path}/${k.cid}.edited')],
      for (final p in k.heard) File('${home!.path}/$p'),
    ];
    try {
      if (files.isNotEmpty) {
        k.done = true;
        try {
          writeWhole(entry, jsonEncode(k.toJson()), sure: true);
        } catch (_) {   // no room even for that: without its entry, what's left is at worst sent again
          if (entry.existsSync()) entry.deleteSync();
        }
        files.forEach(_delete);
      }
      _delete(entry);
    } catch (_) {}   // sent again after a restart, and taken once
  }

  void _delete(File f) {
    if (f.existsSync()) f.deleteSync();
  }

  /// [places], recordings, belong to [k] from now on: they go when it does. False when that couldn't be written down;
  /// they then stay with what they belonged to.
  bool give(List<String> places, Kept k) {
    final had = k.heard.length;
    k.heard.addAll(places);
    try {
      if (places.isNotEmpty) save(k);
      return true;
    } catch (_) {
      k.heard.length = had;
      return false;
    }
  }

  // ---- Files you attached (files.dart): each in a folder named after its id, until the Mac has it ----
  Directory _attached(String id) => Directory('${_dir('attached').path}/$id');

  /// A copy of what you picked, so it's still there when the message goes. What a picker left in [temporary], the app's own
  /// scratch folder, is moved instead of copied.
  Future<AttachedFile> takeFile(String path, String name, {String? temporary}) async {
    if (home == null) throw Exception(_noFolder);
    final f = AttachedFile.fresh(newFileId(), fileName(name)), from = File(path), dir = _attached(f.id)..createSync(recursive: true);
    try {
      if (temporary != null && path.startsWith('$temporary/')) {
        try {
          await from.rename('${dir.path}/${f.name}');
          return f;
        } on FileSystemException catch (_) {}   // on another disk: copied
      }
      await from.copy('${dir.path}/${f.name}');
      return f;
    } on FileSystemException catch (e) {
      dir.deleteSync(recursive: true);
      throw Exception("Your phone couldn't save it (${e.osError?.message ?? e.message}).");
    }
  }

  /// It, while it's still on this phone.
  File? fileOf(AttachedFile f) {
    final x = home == null ? null : File('${_attached(f.id).path}/${f.name}');
    return x != null && x.existsSync() ? x : null;
  }

  /// The Mac has it, whichever message brought it there: another one that names it needs nothing more.
  bool onMacAlready(AttachedFile f) => home != null && File('${_attached(f.id).path}/.sent').existsSync();
  void brought(AttachedFile f) {
    try {
      File('${_attached(f.id).path}/.sent').writeAsStringSync('');
      fileOf(f)?.deleteSync();
    } catch (_) {}   // it goes once more, and is there already
  }

  /// Files nothing names any more (you took them off, or threw the words away): removed after a day. [elsewhere]: words
  /// kept outside this.
  void sweepFiles(String elsewhere) {
    final dir = home == null ? null : _dir('attached');
    if (dir == null || !dir.existsSync() || unreadable.isNotEmpty) return;
    final words = [elsewhere, for (final k in items) jsonEncode(k.toJson()), for (final d in _drafts.values) d.text].join('\n');
    for (final d in dir.listSync().whereType<Directory>()) {
      try {
        final id = d.uri.pathSegments.lastWhere((s) => s.isNotEmpty);
        if (!words.contains('$id/') && DateTime.now().difference(d.statSync().modified) > const Duration(days: 1)) d.deleteSync(recursive: true);
      } catch (_) {}
    }
  }

  // ---- What you typed and didn't send ----
  final _drafts = <String, Draft>{};
  final _unsure = <String>{};   // written, but perhaps not on the disk yet
  /// Newest first.
  List<Draft> get drafts => _drafts.values.where((d) => d.text.trim().isNotEmpty || d.audio.isNotEmpty).toList()..sort((a, b) => b.at.compareTo(a.at));
  /// The words in it; null when there are none.
  String? draft(String key) => (_drafts[key]?.text ?? '').isEmpty ? null : _drafts[key]!.text;

  void setDraft(String key, String text, String where) {
    final had = _drafts[key];
    if (text == (had?.text ?? '')) return;
    _put(Draft(key, where, text, DateTime.now(), audio: had?.audio ?? const []));
  }

  /// The words of the recording at [path] are in this box now. It stays until the Mac has them.
  void heardInto(String key, String path, String where) {
    final had = _drafts[key];
    _put(Draft(key, where, had?.text ?? '', DateTime.now(), audio: [...?had?.audio, placeOf(path)]), sure: true);
  }

  /// What was said into this box is in [k], which you just sent.
  void handOver(String key, Kept k) {
    final d = _drafts[key];
    if (d != null && d.audio.isNotEmpty && give(d.audio, k)) _put(Draft(key, d.where, d.text, d.at), sure: true);
  }

  /// This box's recordings are something of their own now.
  void letGo(String key) {
    final d = _drafts[key];
    if (d != null) _put(Draft(key, d.where, d.text, d.at), sure: true);
  }

  /// This box's recordings are of no more use: the Mac has their words, or you deleted them.
  void dropAudio(String key) {
    final d = _drafts[key];
    if (d == null || d.audio.isEmpty) return;
    _put(Draft(key, d.where, d.text, d.at), sure: true);
    for (final p in d.audio) {
      try {
        _delete(File('${home!.path}/$p'));
      } catch (_) {}
    }
  }

  /// Your word that both can go: the words and what was said.
  void deleteDraft(Draft d) {
    dropAudio(d.key);
    setDraft(d.key, '', d.where);
  }

  /// What you typed is written with every letter, but the phone may put it on its disk later: make sure of it once you
  /// pause, or [now] (the app goes to the background), so a phone that dies doesn't take it along.
  void settle({bool now = false}) {
    for (final key in _unsure.toList()) {
      final d = _drafts[key];
      if (d == null) {
        _unsure.remove(key);
      } else if (now || DateTime.now().difference(d.at) > const Duration(seconds: 1)) {
        _put(d, sure: true);
      }
    }
  }

  void _put(Draft d, {bool sure = false}) {
    final Draft(:key, :where, :text, :audio) = d;
    final none = text.isEmpty && audio.isEmpty;
    none ? _drafts.remove(key) : _drafts[key] = d;
    if (home == null) return;
    // Named after the key (which can hold a whole question): its plain characters, and a sum of all of them.
    final sum = utf8.encode(key).fold(0x811c9dc5, (h, b) => ((h ^ b) * 0x01000193) & 0xffffffff).toRadixString(16);
    final plain = key.replaceAll(RegExp('[^0-9a-z]'), '_');
    final f = File('${_dir('drafts').path}/${plain.length > 80 ? plain.substring(0, 80) : plain}-$sum.json');
    try {
      none ? _delete(f) : writeWhole(f, jsonEncode({'key': key, 'where': where, 'text': text, 'at': d.at.toIso8601String(), if (audio.isNotEmpty) 'audio': audio}), sure: sure);
      sure || none ? _unsure.remove(key) : _unsure.add(key);
    } catch (_) {   // the words are still in the box; written again when there's room
      _unsure.add(key);
    }
  }
}

/// The words in a box, kept on this phone as you type. [original]: what it starts with (an edit); only a change is kept.
class DraftText extends FileText {
  DraftText(this._keeper, this.key, this.where, {this.original = ''}) : super(all: _keeper.draft(key) ?? original) {
    addListener(() => _keeper.setDraft(key, all == _was ? '' : all, where));
  }
  final Keeper _keeper;
  final String key, where, original;
  /// [original] as this box would write it.
  late final String _was = joinFiles(splitFiles(original).words, splitFiles(original).files);
  bool _gone = false;

  /// Something else than what it began with.
  bool get changed => all.trim() != _was.trim();

  /// Sent (so it's saved elsewhere: [s]), or thrown away on purpose: the box is as it was at first. What was said into it
  /// goes along with [s]; without one it stays here.
  void done([Sent? s]) {
    if (s != null) _keeper.handOver(key, s.kept);
    _gone ? _keeper.setDraft(key, '', where) : all = original;
  }

  /// The recording [add]ed words came from.
  void heard(String path) => _keeper.heardInto(key, path, where);

  /// Words you said, after what's there. Also once the box is closed: they're in it when you open it again.
  void add(String words) {
    final kept = _gone ? splitFiles(_keeper.draft(key) ?? original) : null, now = (kept?.words ?? text).trimRight();
    final said = [now, words.trim()].where((s) => s.isNotEmpty).join(' ');
    if (kept != null) return _keeper.setDraft(key, joinFiles(said, kept.files), where);
    value = TextEditingValue(text: said, selection: TextSelection.collapsed(offset: said.length));
  }

  @override
  void dispose() {
    _gone = true;
    super.dispose();
  }
}
