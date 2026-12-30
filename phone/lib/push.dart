// Push notifications (Firebase Cloud Messaging): approvals and finished tasks reach the phone while it's locked.
// The notification only says which project needs attention; details come from the Mac over Tailscale on opening.
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';

import 'notices.dart';
import 'sounds.dart';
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
      // With the app on screen Android shows nothing and makes no sound: it hands the notification to the app.
      FirebaseMessaging.onMessage.listen((msg) => NoticeSound.pushed(msg.data));
      // Tapping a notification opens its task.
      FirebaseMessaging.onMessageOpenedApp.listen(_open);
      final first = await m.getInitialMessage();
      if (first != null) _open(first);
    } catch (e) {
      debugPrint('push unavailable: $e');
    }
  }

  void _open(RemoteMessage msg) {
    final nav = navigator.currentState;
    if (nav != null) openNotice(nav, store, msg.data);
  }
}
