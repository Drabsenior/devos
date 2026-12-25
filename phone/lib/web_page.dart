// A web page inside DevOS (asked 2026-12-25: "shown on my DevOS app there, like embedded"): your web apps from Preview,
// and the tuning page (tune.dart), on the phone and in the Mac app, with "Open in browser" always at hand. ADR 0020.
// The Mac's login link works once, so the address is asked for again each time: on opening, and in the browser.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'busy.dart';
import 'store.dart' show onMac;

/// Gets the address to open; it can say what it waits for meanwhile ("Starting npm run dev…").
typedef OpenPage = Future<Uri> Function(void Function(String doing) say);

/// Whether this device can show a page inside the app at all (the phone and the Mac can).
bool get canEmbed => WebViewPlatform.instance != null;

Future<void> openInBrowser(Uri u) async {
  if (!await launchUrl(u, mode: LaunchMode.externalApplication)) throw Exception("couldn't open the browser");
}

/// Opens a page over everything: on the Mac the whole window, not only the pane it was opened from.
Future<T?> showWebPage<T>(BuildContext context, Widget page) =>
    Navigator.of(context, rootNavigator: onMac).push<T>(MaterialPageRoute(builder: (_) => page));

class WebPage extends StatefulWidget {
  const WebPage({super.key, required this.title, required this.open, this.onSaid, this.sizes = false});
  final String title;
  final OpenPage open;
  /// What the page says to the app (`DevOS.postMessage`). Only DevOS's own pages get this, never a previewed app.
  final void Function(String message)? onSaid;
  /// On a wide window: show the page as wide as a phone, or as wide as the window.
  final bool sizes;

  @override
  State<WebPage> createState() => _WebPageState();
}

class _WebPageState extends State<WebPage> {
  WebViewController? _web;
  String _doing = '';
  String? _error;
  bool _loading = true, _phone = false, _closed = false;
  DateTime? _reopened;

  @override
  void initState() {
    super.initState();
    if (canEmbed) _open();
  }

  @override
  void dispose() {
    _closed = true;
    super.dispose();
  }

  void _say(String s) {
    if (_closed) throw const _Closed();   // left while its web app was starting: stop asking
    setState(() => _doing = s);
  }

  Future<void> _open() async {
    setState(() { _error = null; _loading = true; _doing = ''; });
    try {
      final u = await widget.open(_say);
      if (!mounted) return;
      final web = _web ?? await _make();
      if (!mounted) return;
      setState(() { _web = web; _doing = ''; });
      await web.loadRequest(u);
    } on _Closed {
      return;
    } catch (e) {
      if (mounted) setState(() { _error = busyError(e, null); _loading = false; });
    }
  }

  Future<WebViewController> _make() async {
    final c = WebViewController();
    await c.setJavaScriptMode(JavaScriptMode.unrestricted);
    if (widget.onSaid != null) await c.addJavaScriptChannel('DevOS', onMessageReceived: (m) => mounted ? widget.onSaid!(m.message) : null);
    await c.setNavigationDelegate(NavigationDelegate(
      onPageStarted: (_) => _set(() { _loading = true; _error = null; }),
      onPageFinished: (_) => _finished(),
      onNavigationRequest: _onLink,
      onWebResourceError: (e) {
        // Leaving a page while it loads counts as an error too (WebKit's -999): not one to show.
        if (e.isForMainFrame != true || e.errorCode == -999) return;
        _set(() { _loading = false; _error = "The page didn't open. Is your Mac on and connected?\n(${e.description})"; });
      },
    ));
    // The app's own alerts and questions: the Mac's web view shows none by itself, so "Delete?" would do nothing there.
    await c.setOnJavaScriptAlertDialog((r) async => _ask(r.message, ok: true));
    await c.setOnJavaScriptConfirmDialog((r) async => await _ask(r.message) ?? false);
    await c.setOnJavaScriptTextInputDialog((r) async => await _askText(r.message, r.defaultText) ?? '');
    return c;
  }

  /// DevOS restarted on the Mac since: this view isn't logged in any more, and gets the page that says so (preview.ts).
  /// A new link logs it in again.
  Future<void> _finished() async {
    _set(() => _loading = false);
    final last = _reopened;
    if (last != null && DateTime.now().difference(last) < const Duration(seconds: 20)) return;
    if (await _web?.getTitle() != 'DevOS: not logged in' || !mounted) return;
    _reopened = DateTime.now();
    await _open();
  }

  void _set(VoidCallback f) {
    if (mounted) setState(f);
  }

  NavigationDecision _onLink(NavigationRequest r) {
    final u = Uri.tryParse(r.url);
    if (u == null) return NavigationDecision.prevent;
    if (!const {'http', 'https', 'about', 'data', 'blob'}.contains(u.scheme)) {   // tel:, mailto:, another app's link
      if (const {'tel', 'mailto', 'sms', 'geo', 'tg', 'whatsapp'}.contains(u.scheme)) openInBrowser(u).catchError((_) {});
      return NavigationDecision.prevent;
    }
    if (u.host == 'accounts.google.com' && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: const Text("Google doesn't sign you in inside another app."),
        action: SnackBarAction(label: 'Open in browser', onPressed: () => _browser().catchError((Object e) => _set(() => _error = busyError(e, null)))),
      ));
    }
    return NavigationDecision.navigate;
  }

  Future<bool?> _ask(String message, {bool ok = false}) => !mounted
      ? Future.value()
      : showDialog<bool>(
          context: context,
          builder: (c) => AlertDialog(
            content: SingleChildScrollView(child: Text(message)),
            actions: [
              if (!ok) TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
              FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('OK')),
            ],
          ),
        );

  Future<String?> _askText(String message, String? was) async {
    if (!mounted) return null;
    var text = was ?? '';
    return showDialog<String>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(message),
        content: TextFormField(initialValue: text, autofocus: true, onChanged: (v) => text = v),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(c, text), child: const Text('OK')),
        ],
      ),
    );
  }

  Future<void> _reload() async {
    final web = _web;
    if (web == null || _error != null) return _open();
    await web.reload();
  }

  Future<void> _browser() async {
    try {
      await openInBrowser(await widget.open(_say));
    } on _Closed {
      return;
    }
  }

  /// Back goes back inside the page first; ✕ always closes it.
  Future<void> _back() async {
    final web = _web;
    if (web != null && _error == null && await web.canGoBack()) return web.goBack();
    if (mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), web = _web;
    final wide = widget.sizes && MediaQuery.sizeOf(context).width >= 700;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (popped, _) => popped ? null : _back(),
      child: Scaffold(
        appBar: AppBar(
          leading: IconButton(tooltip: 'Close', icon: const Icon(Icons.close), onPressed: () => Navigator.of(context).pop()),
          title: Text(widget.title, maxLines: 1, overflow: TextOverflow.ellipsis),
          actions: [
            if (wide && web != null)
              IconButton(
                tooltip: _phone ? 'As wide as the window' : 'As wide as a phone',
                icon: Icon(_phone ? Icons.desktop_windows_outlined : Icons.smartphone),
                onPressed: () => setState(() => _phone = !_phone),
              ),
            if (canEmbed) BusyIconButton(tooltip: 'Reload', icon: const Icon(Icons.refresh), onPressed: _reload),
            BusyIconButton(tooltip: 'Open in browser', icon: const Icon(Icons.open_in_browser), onPressed: _browser),
          ],
          bottom: PreferredSize(
            preferredSize: const Size.fromHeight(2),
            child: _loading && canEmbed && _error == null ? const LinearProgressIndicator(minHeight: 2) : const SizedBox(height: 2),
          ),
        ),
        body: !canEmbed
            ? _Says(text: "This device can't show web pages inside DevOS.", onBrowser: _browser)
            : _error != null
                ? _Says(text: _error!, onRetry: _open, onBrowser: _browser)
                : web == null
                    ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_doing.isEmpty ? 'Opening…' : _doing, textAlign: TextAlign.center, style: theme.textTheme.bodyMedium)))
                    : SafeArea(
                        top: false,
                        child: ColoredBox(
                          color: theme.colorScheme.surfaceContainerHighest,
                          child: Center(child: SizedBox(width: wide && _phone ? 390 : double.infinity, child: WebViewWidget(controller: web))),
                        ),
                      ),
      ),
    );
  }
}

class _Closed implements Exception {
  const _Closed();
}

class _Says extends StatelessWidget {
  const _Says({required this.text, this.onRetry, required this.onBrowser});
  final String text;
  final Future<void> Function()? onRetry;
  final Future<void> Function() onBrowser;

  @override
  Widget build(BuildContext context) => Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(text, textAlign: TextAlign.center),
            const SizedBox(height: 16),
            Wrap(spacing: 8, runSpacing: 8, alignment: WrapAlignment.center, children: [
              if (onRetry != null) BusyButton(onPressed: onRetry, icon: Icons.refresh, label: const Text('Try again')),
              BusyButton.tonal(onPressed: onBrowser, icon: Icons.open_in_browser, label: const Text('Open in browser')),
            ]),
          ]),
        ),
      );
}
