// Every test keeps the app's files in a folder of its own. On a Mac the app's real one, asked for from a test, is
// ~/Documents: the test then waits for an answer to macOS's question about it (2026-12-27).
import 'dart:async';
import 'dart:io';

import 'package:devos_phone/store.dart';

Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  final made = <Directory>[];
  Store.home = () async => (made..add(Directory.systemTemp.createTempSync('devos-test-'))).last;
  await testMain();
}
