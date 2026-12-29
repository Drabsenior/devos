import 'package:flutter/services.dart';
import 'package:flutter/material.dart';

import 'compose.dart' show openTalk;
import 'design_panel.dart';
import 'desktop_shell.dart';
import 'home.dart';
import 'look.dart';
import 'mac_attention.dart';
import 'notices.dart';
import 'push.dart';
import 'screens.dart';
import 'store.dart';
import 'talking.dart';
import 'windows.dart';

final navigatorKey = GlobalKey<NavigatorState>();

void main([List<String> args = const []]) {
  WidgetsFlutterBinding.ensureInitialized();
  if (!onMac) SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);   // portrait only, whatever the phone's rotation
  looks.load();   // how you set DevOS to look
  final store = Store()..load();
  if (args.contains('windows')) {   // the desktop app, on a Flutter with more than one window (MainFlutterWindow.swift)
    windows.start(store);
    runWidget(DesktopWindows(app: (key) => DevOSApp(store: store, windowKey: key)));
  } else {
    runApp(DevOSApp(store: store));
  }
  // Push is the phone's (Firebase); the desktop app is live while it's open, and shows macOS's own notifications.
  if (!onMac) {
    Push(store, navigatorKey).init();
    store.talk.listenOutside(() {
      final over = navigatorKey.currentState?.overlay?.context;
      if (over != null) openTalk(over, store);
    });
  } else {
    macAttention.start(store, navigatorKey);
  }
}

class DevOSApp extends StatelessWidget {
  const DevOSApp({super.key, required this.store, this.windowKey});
  final Store store;
  /// On the Mac: what a window of its own is for (windows.dart). Null: the main window, or the phone.
  final String? windowKey;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(listenable: looks, builder: (context, _) => MaterialApp(
      navigatorKey: windowKey == null ? navigatorKey : null,
      title: 'DevOS',
      // The newest notification pops up over any page (on the Mac: in the window you're in).
      // And above every page, the voice memo that goes on while its box is closed (talking.dart).
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(alwaysUse24HourFormat: false),   // the time pickers too: AM and PM
        child: DesignLayer(
          panel: windowKey == null,
          child: NoticePopup(
            store: store,
            navigator: navigatorKey,
            child: TalkingBar(
              talk: store.talk,
              open: () {
                final over = navigatorKey.currentState?.overlay?.context;
                if (over != null) openTalk(over, store);
              },
              child: child ?? const SizedBox.shrink(),
            ),
          ),
        ),
      ),
      theme: lookTheme(looks.now, Brightness.light),
      darkTheme: lookTheme(looks.now, Brightness.dark),
      themeMode: looks.now.themeMode,
      themeAnimationDuration: looks.open ? Duration.zero : kThemeAnimationDuration,   // a slider is followed, not chased
      home: ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          if (!store.loaded) return const Scaffold(body: Center(child: CircularProgressIndicator()));
          if (windowKey != null && store.pairing != null) return windowPage(store, windowKey!);
          return store.pairing == null ? PairScreen(store: store) : onMac ? DesktopShell(store: store) : PhoneShell(store: store);
        },
      ),
    ));
  }
}
