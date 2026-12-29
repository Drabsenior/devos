// The phone's own update (ADR 0029): the new app, fetched from the Mac over the same connection as everything else, then
// handed to Android's installer. A slow or dropping link only costs time: it goes on from where it stopped.
import 'dart:async';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';

class AppUpdate {
  static Future<Directory> Function() folder = getTemporaryDirectory;
  /// Between tries, and how many in a row may bring nothing.
  static Duration pause = const Duration(seconds: 2);
  static const _tries = 6;

  static Future<File> fetch(String url, Map<String, String> headers, void Function(double) onProgress) async {
    final dir = Directory('${(await folder()).path}/update')..createSync(recursive: true);
    final client = http.Client();
    var idle = 0;
    try {
      while (true) {
        File? part;
        var before = 0;
        try {
          // Which version the Mac has, and how much of it is here already.
          for (final f in dir.listSync().whereType<File>()) {
            if (f.path.endsWith('.part')) part = f;
          }
          before = part?.lengthSync() ?? 0;
          var r = await _get(client, url, headers, before);
          final name = r.headers['x-build'] ?? '', want = r.headers['x-sha256'] ?? '';
          // All of it came before (the first time, Android's question about installing apps comes in between).
          final here = File('${dir.path}/$name.apk');
          if (here.existsSync() && await _sum(here) == want) {
            unawaited(r.stream.listen((_) {}).cancel());
            onProgress(1);
            return here;
          }
          // Another version than the piece here (or all of it is here, unchecked): from the start.
          if (part != null && (r.statusCode == 416 || part.uri.pathSegments.last != '$name.part')) {
            unawaited(r.stream.listen((_) {}).cancel());
            part.deleteSync();
            part = null;
            before = 0;
            r = await _get(client, url, headers, 0);
          }
          if (r.statusCode != 200 && r.statusCode != 206) throw _Final("Your Mac couldn't send the new app (HTTP ${r.statusCode})");
          if (r.statusCode == 200) before = 0;
          part = File('${dir.path}/${r.headers['x-build'] ?? name}.part');
          final total = before + (r.contentLength ?? 0);
          final out = part.openSync(mode: before == 0 ? FileMode.write : FileMode.append);
          var got = before;
          try {
            await for (final chunk in r.stream.timeout(const Duration(seconds: 20))) {
              out.writeFromSync(chunk);   // straight to the file: a drop loses none of what came
              got += chunk.length;
              if (total > 0) onProgress(got / total);
            }
          } finally {
            out.closeSync();
          }
          if (got < total) throw const SocketException('cut off');
          final sent = r.headers['x-sha256'] ?? want;
          if (sent.isEmpty || await _sum(part) != sent) {
            part.deleteSync();
            throw _Final('The new app arrived damaged. Try again.');
          }
          for (final f in dir.listSync().whereType<File>()) {
            if (f.path != part.path) f.deleteSync();
          }
          return part.renameSync('${part.path.substring(0, part.path.length - 5)}.apk');
        } on _Final {
          rethrow;
        } catch (_) {
          idle = (part != null && part.existsSync() && part.lengthSync() > before) ? 0 : idle + 1;
          if (idle >= _tries) throw Exception("Couldn't get the new app: your Mac stopped answering. Try again, it goes on from here.");
          await Future.delayed(pause);
        }
      }
    } finally {
      client.close();
    }
  }

  static Future<String> _sum(File f) async => (await sha256.bind(f.openRead()).first).toString();

  /// This version runs now: the file it was installed from isn't needed.
  static Future<void> clean(String build) async {
    final f = File('${(await folder()).path}/update/$build.apk');
    if (f.existsSync()) f.deleteSync();
  }

  static Future<http.StreamedResponse> _get(http.Client c, String url, Map<String, String> headers, int from) =>
      c.send(http.Request('GET', Uri.parse(url))..headers.addAll({...headers, if (from > 0) 'range': 'bytes=$from-'})).timeout(const Duration(seconds: 20));
}

/// Trying again by itself won't help.
class _Final implements Exception {
  _Final(this.message);
  final String message;
  @override
  String toString() => message;
}
