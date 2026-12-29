// A voice memo streamed while you talk (asked 2026-12-16): raw 16 kHz mono PCM goes to the Mac in 2 s pieces, the Mac
// turns each ~10 s into words while you keep talking, and the words show up here as they come. The phone also writes
// the whole recording to a WAV file as you talk: if the stream doesn't get through (no Mac, a lost piece), or the app is
// closed halfway, that file is sent whole (kept.dart), so a memo is never lost.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show ValueNotifier;
import 'package:http/http.dart' as http;
import 'package:record/record.dart';

import 'kept.dart';
import 'memo.dart';
import 'store.dart';

const _piece = 2 * 32000;   // bytes in 2 s

class LiveMemo {
  LiveMemo(this.store, {this.hold = true});
  final Store store;
  final bool hold;
  final _rec = AudioRecorder();

  /// The Mac's inbox item for this memo, once it answers.
  String? id;
  late final String cid;
  late final File _file;
  RandomAccessFile? _out;
  StreamSubscription<Uint8List>? _sub;
  final _pending = BytesBuilder(copy: false);
  final List<Uint8List> _queue = [];   // pieces not yet confirmed by the Mac, from _sent on
  int _sent = 0, _made = 0;
  bool broken = false;
  /// How loud the last few seconds were, 0 to 1, newest last: what the sound wave draws.
  final levels = ValueNotifier<List<double>>(const []);
  Future<void>? _pumping;
  Future<void>? _starting;

  Future<bool> hasPermission() => _rec.hasPermission();

  Future<void> start() async {
    cid = newCid();
    _file = File('${store.keeper.recordings.path}/$cid.wav');
    _out = _file.openSync(mode: FileMode.write)..writeFromSync(wavHeader(0));   // the length goes in at the end
    final Stream<Uint8List> stream;
    try {
      claimMic(this);
      stream = await _rec.startStream(kPcm);
    } catch (_) {
      freeMic(this);
      _out!.closeSync();
      _file.deleteSync();   // nothing was recorded
      rethrow;
    }
    _sub = stream.listen((d) {
      _hear(d);
      try {
        _out?.writeFromSync(d);
      } catch (_) {}   // the phone is full: it still goes to the Mac as you talk
      _pending.add(d);
      if (_pending.length >= _piece) _cut();
    });
    _starting = _hello();
  }

  void _hear(Uint8List d) {
    final sound = ByteData.sublistView(d), heard = <double>[];
    for (var from = 0; from + 1 < d.length; from += 3200) {   // a tenth of a second each
      var sum = 0.0, n = 0;
      for (var i = from; i + 1 < min(from + 3200, d.length); i += 2, n++) {
        final v = sound.getInt16(i, Endian.little) / 32768;
        sum += v * v;
      }
      heard.add(min(1, sqrt(sqrt(sum / n)) * 1.8));
    }
    final all = [...levels.value, ...heard];
    levels.value = all.sublist(max(0, all.length - 80));
  }

  Future<void> _hello() async {
    if (!store.live || store.pairing == null) {
      broken = true;
      return;
    }
    try {
      final r = await http
          .post(Uri.parse('${store.pairing!.base}/api/voice/live?cid=$cid${hold ? '&hold=1' : ''}'), headers: _h('application/json'))
          .timeout(const Duration(seconds: 10));
      if (r.statusCode != 200) throw Exception('HTTP ${r.statusCode}');
      id = ((jsonDecode(r.body) as Json)['item'] as Json)['id'] as String;
      _pump();
    } catch (_) {
      broken = true;
    }
  }

  Map<String, String> _h(String type) => {'authorization': 'Bearer ${store.pairing!.token}', 'content-type': type};

  void _cut() {
    var b = _pending.takeBytes();
    if (b.length.isOdd) {   // keep whole 16-bit samples together
      _pending.add(b.sublist(b.length - 1));
      b = b.sublist(0, b.length - 1);
    }
    if (b.isEmpty) return;
    _queue.add(b);
    _made++;
    _pump();
  }

  void _pump() {
    if (id == null || broken || _pumping != null) return;
    _pumping = () async {
      while (_queue.isNotEmpty && !broken) {
        var ok = false;
        for (var attempt = 0; attempt < 3 && !ok; attempt++) {
          try {
            final r = await http
                .post(Uri.parse('${store.pairing!.base}/api/voice/live/$id/pcm?seq=$_sent'), headers: _h('application/octet-stream'), body: _queue.first)
                .timeout(const Duration(seconds: 15));
            ok = r.statusCode == 200;
            if (!ok && r.statusCode != 503) break;   // refused (a gap, gone): retrying won't help
          } catch (_) {
            await Future.delayed(const Duration(seconds: 1));
          }
        }
        if (!ok) {
          broken = true;
          break;
        }
        _queue.removeAt(0);
        _sent++;
      }
    }();
    _pumping!.whenComplete(() {
      _pumping = null;
      if (_queue.isNotEmpty && !broken) _pump();
    });
  }

  Future<void> _close() async {
    try {
      await _rec.stop();
      await _sub?.cancel();
    } catch (_) {}   // whatever the microphone says, what was written is kept
    freeMic(this);
    if (_pending.length > 0) _cut();
    final out = _out;
    _out = null;
    if (out == null) return;
    final n = out.lengthSync() - 44;
    out
      ..setPositionSync(0)
      ..writeFromSync(wavHeader(n))
      ..flushSync()
      ..closeSync();
  }

  /// Stop and hand the memo over: the Mac's inbox item when it has all of it, or what waits on this phone.
  Future<({String? id, Kept? kept})> stop() async {
    await _close();
    await _starting;
    final until = DateTime.now().add(const Duration(seconds: 20));
    while ((_pumping != null || (_queue.isNotEmpty && !broken)) && DateTime.now().isBefore(until)) {
      await Future.delayed(const Duration(milliseconds: 100));
    }
    if (!broken && id != null && _queue.isEmpty) {
      try {
        final r = await http
            .post(Uri.parse('${store.pairing!.base}/api/voice/live/$id/end?pieces=$_made'), headers: _h('application/json'))
            .timeout(const Duration(seconds: 15));
        // Only when the Mac has written the whole recording to its disk is this phone's one of no more use.
        final item = r.statusCode == 200 ? (jsonDecode(r.body) as Json)['item'] : null;
        if (item is Json && item['id'] == id && (item['audio'] is String && item['partial'] != 1 || tooShort(_file))) {
          _file.deleteSync();
          return (id: id, kept: null);
        }
      } catch (_) {}
    }
    if (tooShort(_file)) {   // a slip of the finger
      _file.deleteSync();
      return (id: null, kept: null);
    }
    // The stream didn't get through: the whole recording goes instead (same id, so the Mac takes the item over).
    final s = store.sendRecording(_file.path, hold: hold), went = await s.went;
    return went.reply == null ? (id: null, kept: s.kept) : (id: (went.reply!['item'] as Json)['id'] as String, kept: null);
  }

  /// Throw it away, here and on the Mac: only when you say so.
  Future<void> cancel() async {
    broken = true;
    await _close();
    _file.deleteSync();
    await _starting;
    if (id != null) {
      try {
        await store.actOnThought(id!, {'action': 'dismiss'});
      } catch (_) {}
    }
  }

  void dispose() => _rec.dispose();
}
