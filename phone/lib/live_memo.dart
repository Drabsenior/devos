// A voice memo streamed while you talk (asked 2026-12-16): raw 16 kHz mono PCM goes to the Mac in 2 s pieces, the Mac
// turns each ~10 s into words while you keep talking, and the words show up here as they come. The phone also writes
// the whole recording to a WAV file: if the stream doesn't get through (no Mac, a lost piece), that file goes to the
// voice outbox and is sent whole, so a memo is never lost.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';

import 'store.dart';

/// Recorded through a foreground service on Android: the microphone stays on when the screen locks or you switch apps
/// (without it, Android hands a backgrounded app silence).
const kRecordService = AndroidRecordConfig(service: AndroidService(title: 'DevOS is recording', content: 'Your voice memo'));
const kLiveConfig = RecordConfig(encoder: AudioEncoder.pcm16bits, sampleRate: 16000, numChannels: 1, autoGain: true, noiseSuppress: true,
    androidConfig: kRecordService);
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
  IOSink? _sink;
  StreamSubscription<Uint8List>? _sub;
  final _pending = BytesBuilder(copy: false);
  final List<Uint8List> _queue = [];   // pieces not yet confirmed by the Mac, from _sent on
  int _sent = 0, _made = 0, _bytes = 0;
  bool broken = false;
  Future<void>? _pumping;
  Future<void>? _starting;

  Future<bool> hasPermission() => _rec.hasPermission();

  Future<void> start() async {
    final dir = await Directory('${(await getApplicationDocumentsDirectory()).path}/voice-recording').create(recursive: true);
    cid = '${DateTime.now().millisecondsSinceEpoch}${Random().nextInt(1 << 24).toRadixString(16)}';
    _file = File('${dir.path}/$cid.wav');
    _sink = _file.openWrite()..add(Uint8List(44));   // the header is written at the end, when the length is known
    final stream = await _rec.startStream(kLiveConfig);
    _sub = stream.listen((d) {
      _sink?.add(d);
      _bytes += d.length;
      _pending.add(d);
      if (_pending.length >= _piece) _cut();
    });
    _starting = _hello();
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
    await _rec.stop();
    await _sub?.cancel();
    if (_pending.length > 0) _cut();
    await _sink?.flush();
    await _sink?.close();
    _sink = null;
    final raf = await _file.open(mode: FileMode.writeOnlyAppend);
    await raf.setPosition(0);
    await raf.writeFrom(_wavHeader(_bytes));
    await raf.close();
  }

  /// Stop and hand the memo over. Returns the inbox item id, or null when it's waiting on the phone for the Mac.
  Future<String?> stop() async {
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
        if (r.statusCode == 200) {
          await _file.delete().catchError((_) => _file);
          return id;
        }
      } catch (_) {}
    }
    // The stream didn't get through: the whole recording goes the old way (same cid, so the Mac takes the item over).
    final sentId = await store.sendRecording(_file.path, hold: hold);
    return sentId ?? id;
  }

  /// Throw it away, here and on the Mac.
  Future<void> cancel() async {
    broken = true;
    await _close();
    await _file.delete().catchError((_) => _file);
    await _starting;
    if (id != null) {
      try {
        await store.actOnThought(id!, {'action': 'dismiss'});
      } catch (_) {}
    }
  }

  void dispose() => _rec.dispose();

  static Uint8List _wavHeader(int n) {
    final b = ByteData(44);
    void s(int o, String t) {
      for (var i = 0; i < 4; i++) {
        b.setUint8(o + i, t.codeUnitAt(i));
      }
    }
    s(0, 'RIFF');
    b.setUint32(4, 36 + n, Endian.little);
    s(8, 'WAVE');
    s(12, 'fmt ');
    b.setUint32(16, 16, Endian.little);
    b.setUint16(20, 1, Endian.little);
    b.setUint16(22, 1, Endian.little);
    b.setUint32(24, 16000, Endian.little);
    b.setUint32(28, 32000, Endian.little);
    b.setUint16(32, 2, Endian.little);
    b.setUint16(34, 16, Endian.little);
    s(36, 'data');
    b.setUint32(40, n, Endian.little);
    return b.buffer.asUint8List();
  }
}
