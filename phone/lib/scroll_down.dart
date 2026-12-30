// A "to the bottom" button over long pages (asked 2026-12-17): a task's log, an activity, a chat. It appears when
// you're more than a screen's worth from the end, and glides there on a tap.
import 'package:flutter/material.dart';

class ScrollDown extends StatefulWidget {
  const ScrollDown({super.key, required this.controller, required this.child});
  final ScrollController controller;
  final Widget child;

  @override
  State<ScrollDown> createState() => _ScrollDownState();
}

class _ScrollDownState extends State<ScrollDown> {
  bool _show = false;

  @override
  void initState() {
    super.initState();
    widget.controller.addListener(_check);
  }

  @override
  void dispose() {
    widget.controller.removeListener(_check);
    super.dispose();
  }

  void _check() {
    final c = widget.controller;
    if (!c.hasClients) return;
    final show = c.position.maxScrollExtent - c.position.pixels > 500;
    if (show != _show) setState(() => _show = show);
  }

  @override
  Widget build(BuildContext context) => NotificationListener<ScrollMetricsNotification>(
        // The page grew (new log lines, a reply): the button may be needed even without a scroll.
        onNotification: (_) {
          WidgetsBinding.instance.addPostFrameCallback((_) => _check());
          return false;
        },
        child: Stack(children: [
          widget.child,
          Positioned(
            right: 16,
            bottom: 12,
            child: IgnorePointer(
              ignoring: !_show || MediaQuery.viewInsetsOf(context).bottom > 0,
              child: AnimatedScale(
                // Hidden while typing: the keyboard shrinks the page and the button would cover what you're typing near.
                scale: _show && MediaQuery.viewInsetsOf(context).bottom == 0 ? 1 : 0,
                duration: const Duration(milliseconds: 220),
                curve: _show ? Curves.easeOutBack : Curves.easeIn,
                child: FloatingActionButton.small(
                  heroTag: null,
                  tooltip: 'To the bottom',
                  // A long list learns its length as it goes: keep going until the end is really reached.
                  // One smooth glide, then exact jumps to wherever the end turned out to be (after each frame's layout).
                  onPressed: () async {
                    final c = widget.controller;
                    if (!c.hasClients) return;
                    await c.animateTo(c.position.maxScrollExtent, duration: const Duration(milliseconds: 420), curve: Curves.easeOutCubic);
                    for (var i = 0; i < 8 && c.hasClients; i++) {
                      await WidgetsBinding.instance.endOfFrame;
                      if (!c.hasClients) return;
                      final end = c.position.maxScrollExtent;
                      if ((end - c.position.pixels).abs() < 2) break;
                      c.jumpTo(end);
                    }
                  },
                  child: const Icon(Icons.keyboard_double_arrow_down_rounded),
                ),
              ),
            ),
          ),
        ]),
      );
}

/// [Expanded] holding a long list, with the "to the bottom" button over it.
class ScrollDownExpanded extends StatelessWidget {
  const ScrollDownExpanded({super.key, required this.controller, required this.child});
  final ScrollController controller;
  final Widget child;

  @override
  Widget build(BuildContext context) => Expanded(child: ScrollDown(controller: controller, child: child));
}

/// Scrolls to the newest line as it arrives. A page that isn't in front (a tab behind another) has its animations
/// paused: it goes there at once, so you find it at the end when you come back.
void followToEnd(BuildContext context, ScrollController c, {Duration duration = const Duration(milliseconds: 200)}) {
  final end = c.position.maxScrollExtent;
  TickerMode.valuesOf(context).enabled ? c.animateTo(end, duration: duration, curve: Curves.easeOut) : c.jumpTo(end);
}
