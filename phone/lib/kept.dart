// Nothing you type or record is lost (asked 2026-12-27, ADR 0024: "be locally on my phone saved … only when you are sure
// they reached the Mac, only then remove"). On this phone, in small files of their own:
// - what you sent ([Kept]): written before the box it came from is cleared and before any network is tried, and removed
//   only when the Mac has answered that it has it. Until then it's sent again by itself, and shown in "Notes on this phone";
// - recordings: written as you talk (memo.dart). One that was cut off (the app was closed) is found here on the next start;
// - what you typed and didn't send ([Keeper.draft]): written as you type, so closing the box, leaving the page or the app
//   being closed doesn't lose it.
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/widgets.dart';

import 'memo.dart' show repairWav, tooShort;

/// One thing you sent, until the Mac has it.
class Kept {
  Kept({required this.cid, required this.at, required this.to, required this.where, required this.path, this.body = const {}, this.text = '', this.textKey = 'text', this.audio, this.upload = false, this.edited = false});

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

  Map<String, dynamic> toJson() => {
        'cid': cid, 'at': at.toIso8601String(), 'to': to, 'where': where, 'path': path, 'body': body, 'text': text, 'text_key': textKey, 'audio': audio,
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
  Draft(this.key, this.where, this.text, this.at);
  final String key, where, text;
  final DateTime at;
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
        f.renameSync('${(_dir('voice-found')..createSync(recursive: true)).path}/${_name(f)}');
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
      } catch (_) {}   // unreadable: left where it is
    }
    for (final f in _files('drafts').where((f) => f.path.endsWith('.json'))) {
      try {
        final j = jsonDecode(f.readAsStringSync()) as Map<String, dynamic>;
        _drafts[j['key'] as String] = Draft(j['key'] as String, j['where'] as String, j['text'] as String, DateTime.parse(j['at'] as String));
      } catch (_) {}
    }
    final known = {for (final k in items) k.audio};
    for (final dir in ['voice-outbox', 'voice-recording']) {
      for (final f in _files(dir).where((f) => _isSound(f) && !known.contains('$dir/${_name(f)}'))) {
        try {
          final k = dir == 'voice-outbox' ? _fromOutbox(f) : _cutOff(f);
          if (k == null) continue;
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

  /// Throws when it can't be written (a full phone): the box it came from then keeps it.
  void add(Kept k) {
    save(k);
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
    try {
      if (audio != null) {
        k.done = true;
        writeWhole(entry, jsonEncode(k.toJson()));
        for (final f in [audio, File('${audio.parent.path}/${k.cid}.txt'), File('${audio.parent.path}/${k.cid}.edited')]) {
          if (f.existsSync()) f.deleteSync();
        }
      }
      entry.deleteSync();
    } catch (_) {}   // sent again after a restart, and taken once
  }

  // ---- What you typed and didn't send ----
  final _drafts = <String, Draft>{};
  /// Newest first.
  List<Draft> get drafts => _drafts.values.where((d) => d.text.trim().isNotEmpty).toList()..sort((a, b) => b.at.compareTo(a.at));
  String? draft(String key) => _drafts[key]?.text;

  void setDraft(String key, String text, String where) {
    if (text == (_drafts[key]?.text ?? '')) return;
    final d = Draft(key, where, text, DateTime.now());
    text.isEmpty ? _drafts.remove(key) : _drafts[key] = d;
    if (home == null) return;
    // Named after the key (which can hold a whole question): its plain characters, and a sum of all of them.
    final sum = utf8.encode(key).fold(0x811c9dc5, (h, b) => ((h ^ b) * 0x01000193) & 0xffffffff).toRadixString(16);
    final plain = key.replaceAll(RegExp('[^0-9a-z]'), '_');
    final f = File('${_dir('drafts').path}/${plain.length > 80 ? plain.substring(0, 80) : plain}-$sum.json');
    try {
      if (text.isNotEmpty) {
        writeWhole(f, jsonEncode({'key': key, 'where': where, 'text': text, 'at': d.at.toIso8601String()}));
      } else if (f.existsSync()) {
        f.deleteSync();
      }
    } catch (_) {}   // the words are still in the box
  }
}

/// The words in a box, kept on this phone as you type. [original]: what it starts with (an edit); only a change is kept.
class DraftText extends TextEditingController {
  DraftText(this._keeper, this.key, this.where, {this.original = ''}) : super(text: _keeper.draft(key) ?? original) {
    addListener(() => _keeper.setDraft(key, text == original ? '' : text, where));
  }
  final Keeper _keeper;
  final String key, where, original;
  bool _gone = false;

  /// Sent (so it's saved elsewhere), or thrown away on purpose: the box is as it was at first.
  void done() => _gone ? _keeper.setDraft(key, '', where) : text = original;

  /// Words you said, after what's there. Also once the box is closed: they're in it when you open it again.
  void add(String words) {
    final now = (_gone ? _keeper.draft(key) ?? original : text).trimRight();
    final all = [now, words.trim()].where((s) => s.isNotEmpty).join(' ');
    if (_gone) return _keeper.setDraft(key, all, where);
    value = TextEditingValue(text: all, selection: TextSelection.collapsed(offset: all.length));
  }

  @override
  void dispose() {
    _gone = true;
    super.dispose();
  }
}
