import 'package:flutter/services.dart';
import 'package:flutter/material.dart';

import 'desktop_shell.dart';
import 'home.dart';
import 'notices.dart';
import 'push.dart';
import 'screens.dart';
import 'store.dart';

final navigatorKey = GlobalKey<NavigatorState>();

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  if (!onMac) SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);   // portrait only, whatever the phone's rotation
  final store = Store()..load();
  runApp(DevOSApp(store: store));
  // Push is the phone's (Firebase); the desktop app is live while it's open.
  if (!onMac) Push(store, navigatorKey).init();
}

class DevOSApp extends StatelessWidget {
  const DevOSApp({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      navigatorKey: navigatorKey,
      title: 'DevOS',
      // The newest notification pops up over any page.
      builder: (context, child) => NoticePopup(store: store, navigator: navigatorKey, child: child ?? const SizedBox.shrink()),
      theme: roundedTheme(Brightness.light),
      darkTheme: roundedTheme(Brightness.dark),
      home: ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          if (!store.loaded) return const Scaffold(body: Center(child: CircularProgressIndicator()));
          return store.pairing == null ? PairScreen(store: store) : onMac ? DesktopShell(store: store) : HomeScreen(store: store);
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
