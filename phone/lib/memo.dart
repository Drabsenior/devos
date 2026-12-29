// The microphone, for every box you can talk into (the + sheet streams instead: live_memo.dart). The recording is written to
// this phone as you talk, in a form that plays up to wherever it stops: if the app is closed halfway, what you said until
// then is found when it opens again (2026-12-27: an .m4a is only readable once it's finished, so a cut one was lost).
import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:record/record.dart';

import 'busy.dart' show busyError;
import 'kept.dart' show newCid;
import 'store.dart';

/// Recorded through a foreground service on Android: the microphone stays on when the screen locks or you switch apps
/// (without it, Android hands a backgrounded app silence).
const kRecordService = AndroidRecordConfig(service: AndroidService(title: 'DevOS is recording', content: 'Your voice memo'));
/// Raw 16 kHz mono sound, about 2 MB a minute.
const kPcm = RecordConfig(encoder: AudioEncoder.pcm16bits, sampleRate: 16000, numChannels: 1, autoGain: true, noiseSuppress: true, androidConfig: kRecordService);
/// AAC at 32 kbit/s: clear speech at about 240 KB a minute, so a long memo goes over mobile data in seconds.
const _aac = RecordConfig(encoder: AudioEncoder.aacLc, sampleRate: 16000, numChannels: 1, bitRate: 32000, autoGain: true, noiseSuppress: true, androidConfig: kRecordService);
/// Every box's memos stop here.
const kMaxMemo = Duration(minutes: 5);

/// One recording at a time: Android's recording service is shared, so a second one ending would silence the first (and
/// a memo can now go on while you're on a page with a mic of its own).
Object? _onMic;
void claimMic(Object who) {
  if (_onMic != null && _onMic != who) throw Exception('A voice memo is already recording. Stop that one first.');
  _onMic = who;
}
void freeMic(Object who) {
  if (_onMic == who) _onMic = null;
}

class MemoRecorder {
  MemoRecorder(this.store);
  final Store store;
  final _rec = AudioRecorder();
  File? _file;
  RandomAccessFile? _out;
  StreamSubscription<Uint8List>? _sub;
  Completer<void>? _ended;

  bool get recording => _file != null;
  /// How loud it is right now, 0 to 1.
  Future<double> loudness() async => (((await _rec.getAmplitude()).current + 45) / 45).clamp(0.0, 1.0);
  Future<bool> hasPermission() => _rec.hasPermission();

  Future<void> start() async {
    final pcm = !Platform.isAndroid;   // the Mac's own app has no size to save
    final f = _file = File('${store.keeper.recordings.path}/${newCid()}.${pcm ? 'wav' : 'aac'}');
    try {
      claimMic(this);
      final out = _out = f.openSync(mode: FileMode.write);
      if (pcm) out.writeFromSync(wavHeader(0));
      final stream = await _rec.startStream(pcm ? kPcm : _aac);
      final ended = _ended = Completer<void>();
      // Straight to the file: a piece that has arrived is in it before the next one comes.
      var first = true;
      _sub = stream.listen((d) {
        final sound = first && !pcm ? withoutSetup(d) : d;
        first = false;
        try {
          _out?.writeFromSync(sound);
        } catch (_) {}   // the phone is full: what's written so far is kept
      }, onDone: ended.complete, onError: (_) {}, cancelOnError: false);
    } catch (_) {
      freeMic(this);
      _file = null;
      _out?.closeSync();
      _out = null;
      if (f.existsSync()) f.deleteSync();   // nothing was recorded
      rethrow;
    }
  }

  /// The finished recording; null when there is none (nothing was going, or it was a slip of the finger).
  Future<String?> stop() async {
    final f = _file;
    if (f == null) return null;
    _file = null;
    try {
      await _rec.stop();
      await _ended?.future.timeout(const Duration(seconds: 2), onTimeout: () {});   // its last moments
    } catch (_) {}   // whatever the microphone says, what was written is kept
    freeMic(this);
    await _sub?.cancel();
    final out = _out;
    _out = null;
    if (out != null) {
      if (f.path.endsWith('.wav')) {
        final n = out.lengthSync() - 44;
        out.setPositionSync(0);
        out.writeFromSync(wavHeader(n));
      }
      try {
        out.flushSync();   // on the disk, not only on its way there
      } catch (_) {}
      out.closeSync();
    }
    if (tooShort(f)) {
      f.deleteSync();
      return null;
    }
    return f.path;
  }

  /// Thrown away: only when you say so.
  Future<void> cancel() async {
    final path = await stop();
    if (path != null) File(path).deleteSync();
  }

  Future<void> dispose() => _rec.dispose();
}

/// Android starts its AAC with two bytes that set up a decoder, wrapped as if they were sound; with them in front, macOS
/// opens nothing of the whole recording (2026-12-27). Each frame says how long it is: that one is far shorter than sound.
Uint8List withoutSetup(Uint8List d) {
  if (d.length < 7 || d[0] != 0xff) return d;
  final n = (d[3] & 3) << 11 | d[4] << 3 | d[5] >> 5;
  return n >= 7 && n <= 12 && n <= d.length ? Uint8List.sublistView(d, n) : d;
}

/// Under a quarter of a second: there's nothing in it (the Mac calls it empty too).
bool tooShort(File f) => f.lengthSync() < (f.path.endsWith('.wav') ? 44 + 8000 : 1000);

/// What you said into a box, as words in it, to check and send. The recording goes only once the words are kept with the box
/// (also when it was closed meanwhile). No words now (the Mac is off, it heard nothing): it becomes a voice note, and this
/// returns what to tell you.
Future<String?> dictate(Store store, String path, void Function(String words) add) async {
  try {
    add(await store.transcribe(path));
    File(path).deleteSync();
    return null;
  } catch (e) {
    store.sendRecording(path);
    return "Couldn't turn it into text now (${busyError(e)}). It's kept as a voice note instead${store.live ? '' : ', on your phone until your Mac answers'}.";
  }
}

/// The 44 bytes before [n] bytes of 16 kHz mono 16-bit sound.
Uint8List wavHeader(int n) {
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

/// A WAV whose app was closed while it was being made says it's empty: say how long it really is. False: it has no sound.
bool repairWav(File f) {
  if (tooShort(f)) return false;
  final n = f.lengthSync() - 44;
  final out = f.openSync(mode: FileMode.append);
  try {
    out.setPositionSync(0);
    out.writeFromSync(wavHeader(n - n % 2));
    out.flushSync();
  } finally {
    out.closeSync();
  }
  return true;
}
