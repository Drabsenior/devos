import 'package:flutter/services.dart';
import 'package:flutter/material.dart';

import 'compose.dart' show openTalk;
import 'desktop_shell.dart';
import 'home.dart';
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
    return MaterialApp(
      navigatorKey: windowKey == null ? navigatorKey : null,
      title: 'DevOS',
      // The newest notification pops up over any page (on the Mac: in the window you're in).
      // And above every page, the voice memo that goes on while its box is closed (talking.dart).
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(alwaysUse24HourFormat: false),   // the time pickers too: AM and PM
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
      )),
      theme: roundedTheme(Brightness.light),
      darkTheme: roundedTheme(Brightness.dark),
      home: ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          if (!store.loaded) return const Scaffold(body: Center(child: CircularProgressIndicator()));
          if (windowKey != null && store.pairing != null) return windowPage(store, windowKey!);
          return store.pairing == null ? PairScreen(store: store) : onMac ? DesktopShell(store: store) : PhoneShell(store: store);
        },
      ),
    );
  }
}

/// Rounded corners everywhere: cards, fields, buttons, sheets, dialogs, menus, snack bars.
ThemeData roundedTheme(Brightness b) {
  final base = ThemeData(colorSchemeSeed: Colors.teal, brightness: b, useMaterial3: true);
  RoundedRectangleBorder r(double x) => RoundedRectangleBorder(borderRadius: BorderRadius.circular(x));
  return base.copyWith(
    // The desktop app: pages fade in place (a phone-style slide looks odd in a pane beside a list).
    pageTransitionsTheme: onMac ? const PageTransitionsTheme(builders: {TargetPlatform.macOS: FadeForwardsPageTransitionsBuilder()}) : null,
    cardTheme: CardThemeData(shape: r(20), clipBehavior: Clip.antiAlias),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide.none),
      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide.none),
      disabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide.none),
      focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide(color: base.colorScheme.primary, width: 1.5)),
      errorBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide(color: base.colorScheme.error)),
      focusedErrorBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(28), borderSide: BorderSide(color: base.colorScheme.error, width: 1.5)),
      contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
    ),
    listTileTheme: ListTileThemeData(shape: r(16)),
    dialogTheme: DialogThemeData(shape: r(28)),
    bottomSheetTheme: const BottomSheetThemeData(shape: RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(28)))),
    floatingActionButtonTheme: const FloatingActionButtonThemeData(shape: StadiumBorder()),
    snackBarTheme: SnackBarThemeData(behavior: SnackBarBehavior.floating, shape: r(16)),
    chipTheme: const ChipThemeData(shape: StadiumBorder()),
    popupMenuTheme: PopupMenuThemeData(shape: r(16)),
    expansionTileTheme: ExpansionTileThemeData(shape: r(16), collapsedShape: r(16)),
  );
}
