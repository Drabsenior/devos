import 'package:flutter/material.dart';

import 'push.dart';
import 'screens.dart';
import 'store.dart';

final navigatorKey = GlobalKey<NavigatorState>();

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final store = Store()..load();
  runApp(DevOSApp(store: store));
  Push(store, navigatorKey).init();
}

class DevOSApp extends StatelessWidget {
  const DevOSApp({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      navigatorKey: navigatorKey,
      title: 'DevOS',
      theme: ThemeData(colorSchemeSeed: Colors.teal, useMaterial3: true),
      darkTheme: ThemeData(colorSchemeSeed: Colors.teal, brightness: Brightness.dark, useMaterial3: true),
      home: ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          if (!store.loaded) return const Scaffold(body: Center(child: CircularProgressIndicator()));
          return store.pairing == null ? PairScreen(store: store) : TasksScreen(store: store);
        },
      ),
    );
  }
}
