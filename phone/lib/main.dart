import 'package:flutter/services.dart';
import 'package:flutter/material.dart';

import 'design_panel.dart';
import 'desktop_shell.dart';
import 'home.dart';
import 'look.dart';
import 'notices.dart';
import 'push.dart';
import 'screens.dart';
import 'store.dart';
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
  // Push is the phone's (Firebase); the desktop app is live while it's open.
  if (!onMac) Push(store, navigatorKey).init();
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
      builder: (context, child) => DesignLayer(
        panel: windowKey == null,
        child: NoticePopup(store: store, navigator: navigatorKey, child: child ?? const SizedBox.shrink()),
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
          return store.pairing == null ? PairScreen(store: store) : onMac ? DesktopShell(store: store) : HomeScreen(store: store);
        },
      ),
    ));
  }
}
