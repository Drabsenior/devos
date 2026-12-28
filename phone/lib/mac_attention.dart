// Getting your attention on the Mac (ADR 0029): a macOS notification when something needs a step from you and DevOS isn't
// the app you're in, and on the Dock icon how many finished things wait. The Mac's side is macos/Runner/AppDelegate.swift.
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import 'notices.dart' show openNotice;
import 'store.dart';
import 'waiting.dart' show waitingCount;
import 'windows.dart';

final macAttention = MacAttention();

/// What deserves one: a step that waits for you, and a build or conversation that finished, failed or asks you something.
/// The rest is in the bell.
bool wantsYou(Json notice) {
  final data = (notice['data'] as Json?) ?? const {};
  return data['screen'] == 'waiting' || (notice['sound'] != 'quiet' && (data['task_id'] != null || data['chat_id'] != null || data['screen'] == 'batch'));
}

class MacAttention {
  static const _mac = MethodChannel('devos/attention');
  /// You said no to notifications for DevOS (macOS asks once).
  bool denied = false;
  int _badge = 0;
  Object? _shown;

  void start(Store store, GlobalKey<NavigatorState> navigator) {
    _mac.setMethodCallHandler((c) async {
      final nav = navigator.currentState;
      if (c.method != 'open' || nav == null) return;
      await windows.showMain();
      openNotice(nav, store, Map<String, dynamic>.from(c.arguments as Map));
      store.markNoticesSeen();
    });
    _mac.invokeMethod<bool>('ask').then((ok) => denied = ok == false).catchError((_) => false);
    store.popup.addListener(() {
      final n = store.popup.value;
      if (n == null || n['id'] == _shown || !wantsYou(n)) return;
      _shown = n['id'];
      // Swift shows it only when DevOS isn't in front: there it pops up inside the app.
      _mac.invokeMethod('notify', {'title': n['title'], 'body': n['body'], 'data': {for (final e in ((n['data'] as Json?) ?? const {}).entries) e.key: '${e.value}'}}).catchError((_) {});
    });
    store.addListener(() {
      final n = waitingCount(store);
      if (n == _badge) return;
      _badge = n;
      _mac.invokeMethod('badge', n).catchError((_) {});
    });
  }
}
