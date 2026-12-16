// Push notifications (Firebase Cloud Messaging): approvals and finished tasks reach the phone while it's locked.
// The notification only says which project needs attention; details come from the Mac over Tailscale on opening.
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';

import 'ideas_screen.dart';
import 'screens.dart';
import 'usage_screen.dart';
import 'work_screen.dart';
import 'store.dart';

class Push {
  Push(this.store, this.navigator);
  final Store store;
  final GlobalKey<NavigatorState> navigator;

  Future<void> init() async {
    try {
      await Firebase.initializeApp();
      final m = FirebaseMessaging.instance;
      final settings = await m.requestPermission();
      if (settings.authorizationStatus == AuthorizationStatus.denied) return;
      // The token API is deprecated in firebase_messaging 17 in favour of register()/onRegistered (FID "direct
      // send"); the companion sends with HTTP v1 `message.token`, which is the path tested here. Revisit later.
      // ignore: deprecated_member_use
      final token = await m.getToken();
      if (token != null) store.setPushToken(token);
      // ignore: deprecated_member_use
      m.onTokenRefresh.listen(store.setPushToken);
      // Tapping a notification opens its task.
      FirebaseMessaging.onMessageOpenedApp.listen(_open);
      final first = await m.getInitialMessage();
      if (first != null) _open(first);
    } catch (e) {
      debugPrint('push unavailable: $e');
    }
  }

  void _open(RemoteMessage msg) {
    if (msg.data['screen'] == 'ideas' && store.pairing != null) {
      navigator.currentState?.push(MaterialPageRoute(builder: (_) => NotesScreen(store: store)));
      return;
    }
    if (msg.data['screen'] == 'work' && store.pairing != null) {
      navigator.currentState?.push(MaterialPageRoute(builder: (_) => WorkScreen(store: store)));
      return;
    }
    if (msg.data['screen'] == 'usage' && store.pairing != null) {
      navigator.currentState?.push(MaterialPageRoute(builder: (_) => UsageScreen(store: store)));
      return;
    }
    final id = msg.data['task_id'] as String?;
    if (id == null || store.pairing == null) return;
    navigator.currentState?.push(MaterialPageRoute(builder: (_) => TaskScreen(store: store, taskId: id)));
  }
}
