// DevOS's own sound while the app is open (asked 2026-12-26): its chime, then a voice, as its notifications have when
// the app is closed. Android plays those by itself (Sounds.kt); with the app on screen it shows nothing and stays
// silent, so the app plays the same sound. The Mac's desktop app has no such sounds: there it is the Mac's own alert sound.
// With DevOS open, only what needs you is heard and pops up (asked 2026-12-30); the bell has the rest.
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import 'store.dart' show onMac;

/// The set of notification channels this version of the app has (push.ts sends to the matching ones).
const kSoundChannels = 1;

/// Whether a notification may interrupt you while DevOS is open: a permission, a question, a reminder you set. Not the
/// lists DevOS repeats (what's due, unfinished work, what waits to be merged): those are on its pages already.
bool interrupts(Object? sound, Object? screen) => sound == 'loud' && !const {'due', 'work', 'waiting'}.contains(screen);

class NoticeSound {
  static const _channel = MethodChannel('devos/sounds');
  static final _played = <String>{};

  /// A notification came over the live connection. Only with the app on screen: otherwise Android shows the push, with
  /// its sound.
  static void arrived(Object? id, String? sound) {
    final state = WidgetsBinding.instance.lifecycleState;
    if (state == null || state == AppLifecycleState.resumed) _play('$id', sound);
  }

  /// The same notification as a push Android left to the app: heard here when the live connection was away. (No id: from a
  /// companion older than this app, where it can't be told whether it was heard already.)
  static void pushed(Map<String, dynamic> data) {
    final id = data['notice_id'];
    if (id != null && interrupts(data['sound'], data['screen'])) _play('$id', data['sound'] as String?);
  }

  /// Once per notification, whichever way it came first.
  static void _play(String id, String? sound) {
    if (!_played.add(id)) return;
    if (_played.length > 200) _played.remove(_played.first);
    if (onMac) {
      SystemSound.play(SystemSoundType.alert).ignore();
      return;
    }
    _channel.invokeMethod<bool>('play', sound ?? 'quiet').catchError((_) => false);   // no such sounds here
  }
}
