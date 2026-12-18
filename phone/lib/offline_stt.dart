// Voice notes while the Mac can't be reached (asked 2026-12-18): the phone turns the recording into words itself, with
// whisper.cpp (the engine the Mac uses) and a small multilingual model (base, about 60 MB). The model comes from the
// Mac over the tailnet once (the phone never downloads from the internet), and is checked against the Mac's checksum.
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:whisper_ggml/whisper_ggml.dart';

class OfflineSpeech {
  static final _whisper = WhisperController();
  // whisper_ggml reads the model at the path of its "base" model; the Mac's file (5-bit base) goes there.
  static Future<File> _model() async => File(await _whisper.getPath(WhisperModel.base));
  static Future<File> _ok() async => File('${(await _model()).path}.ok');

  /// The model is on this phone, complete and checked.
  static Future<bool> ready() async => (await _ok()).exists();

  /// Fetch the model from the Mac (`base`: its address; `headers`: the token). `onProgress`: 0..1.
  static Future<void> download(String base, Map<String, String> headers, void Function(double) onProgress) async {
    final model = await _model();
    final part = File('${model.path}.part');
    final client = http.Client();
    try {
      final r = await client.send(http.Request('GET', Uri.parse('$base/api/voice/phone-model'))..headers.addAll(headers));
      if (r.statusCode != 200) throw Exception('The Mac could not send the speech model (HTTP ${r.statusCode})');
      final want = r.headers['x-sha256'] ?? '';
      final total = r.contentLength ?? 0;
      final sink = part.openWrite();
      var got = 0;
      await for (final chunk in r.stream) {
        sink.add(chunk);
        got += chunk.length;
        if (total > 0) onProgress(got / total);
      }
      await sink.close();
      final sum = (await sha256.bind(part.openRead()).first).toString();
      if (want.isEmpty || sum != want) {
        await part.delete();
        throw Exception('The speech model arrived damaged. Try again.');
      }
      await part.rename(model.path);
      await (await _ok()).writeAsString(sum);
    } finally {
      client.close();
    }
  }

  static Future<void> remove() async {
    for (final f in [await _model(), await _ok()]) {
      if (await f.exists()) await f.delete();
    }
  }

  /// The words in a 16 kHz WAV (or another recording, converted first). Empty when nothing was said.
  static Future<String> transcribe(String audioPath) async {
    final r = await _whisper.transcribe(model: WhisperModel.base, audioPath: audioPath, lang: 'auto', suppressNonSpeechTokens: true, maxContext: 0);
    if (r == null) throw Exception("Couldn't transcribe on the phone");
    return clean(r.transcription.text);
  }

  /// whisper's markers for silence and noise are not words.
  static String clean(String text) => text
      .replaceAll(RegExp(r'\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE)[^\]]*\]|\((music|silence|noise)\)', caseSensitive: false), '')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();
}
