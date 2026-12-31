// A "to the bottom" button over long pages (asked 2026-12-17): a task's log, an activity, a chat. It appears when
// you're more than a screen's worth from the end, and glides there on a tap.
// And following: a page that grows at its end opens there and stays there (asked 2026-12-30), until you scroll up to read.
import 'package:flutter/material.dart';

class ScrollDown extends StatefulWidget {
  const ScrollDown({super.key, required this.controller, this.grows, this.mine, this.atEnd = true, this.near = 500, required this.child});
  final ScrollController controller;
  /// What the end of the page is made of (how many entries, how long the last one is): when it changes, the page goes to
  /// its new end, unless you scrolled up. Null: nothing to follow, it opens at its top.
  final Object? grows;
  /// Whether a page that grows opens at its end. False: it stays where its controller starts, until you go to the end.
  final bool atEnd;
  /// How far from the end the button shows.
  final double near;
  /// The last thing you said here. A new one goes to the end even if you had scrolled up.
  final Object? mine;
  final Widget child;

  @override
  State<ScrollDown> createState() => _ScrollDownState();
}

class _ScrollDownState extends State<ScrollDown> {
  bool _show = false;
  late bool _atEnd = widget.atEnd;   // where you left it: false once you scroll up, true again when you're back at the end
  bool _going = false;
  double? _height;

  @override
  void initState() {
    super.initState();
    widget.controller.addListener(_check);
    if (widget.grows != null) _go();
  }

  @override
  void didUpdateWidget(ScrollDown old) {
    super.didUpdateWidget(old);
    if (old.controller != widget.controller) {
      old.controller.removeListener(_check);
      widget.controller.addListener(_check);
    }
    if (old.near != widget.near) WidgetsBinding.instance.addPostFrameCallback((_) => mounted ? _check() : null);
    if (widget.grows == null) return;
    if (widget.mine != null && widget.mine != old.mine) _atEnd = true;
    if (widget.grows != old.grows || widget.mine != old.mine) _go();
  }

  /// To the end, over as many frames as it takes: a long list only guesses its length until its last lines are laid out,
  /// so one jump (or a glide to where the end seemed to be) stops short. Without animation: a page in a tab behind
  /// another has those paused, and new lines may come faster than a glide ends.
  void _go([int tries = 40]) {
    if (_going && tries == 40) return;
    _going = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final c = widget.controller;
      if (!mounted || !_atEnd || tries == 0 || !c.hasClients || !c.position.hasContentDimensions || c.position.maxScrollExtent - c.position.pixels < 0.5) {
        _going = false;
        return;
      }
      c.jumpTo(c.position.maxScrollExtent);
      _go(tries - 1);
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  bool _scrolled(ScrollNotification n) {
    if (n.depth != 0) return false;   // something inside the page: a wide code block
    final left = n.metrics.maxScrollExtent - n.metrics.pixels;
    if (n is ScrollUpdateNotification) {
      final by = n.scrollDelta ?? 0;
      if (by < 0) _atEnd = false;
      if (by > 0 && left < 40) _atEnd = true;
    } else if (n is ScrollEndNotification && left < 40) {
      _atEnd = true;
    }
    return false;
  }

  /// The room for the page changed (the keyboard, a card under it): still at the end.
  void _resized(ScrollMetricsNotification n) {
    if (n.depth != 0) return;
    final h = n.metrics.viewportDimension, changed = _height != null && h != _height;
    _height = h;
    if (changed) {
      if (widget.grows != null) _go();
    } else if (!_going && widget.controller.hasClients) {
      // You opened something on the page (a build's steps): you're reading there, not at the end any more.
      final p = widget.controller.position;
      if (p.maxScrollExtent - p.pixels > 40) _atEnd = false;
    }
  }

  @override
  void dispose() {
    widget.controller.removeListener(_check);
    super.dispose();
  }

  void _check() {
    final c = widget.controller;
    if (!c.hasClients) return;
    final show = c.position.maxScrollExtent - c.position.pixels > widget.near;
    if (show != _show) setState(() => _show = show);
  }

  @override
  Widget build(BuildContext context) => NotificationListener<ScrollMetricsNotification>(
        // The page grew (new log lines, a reply): the button may be needed even without a scroll.
        onNotification: (n) {
          _resized(n);
          WidgetsBinding.instance.addPostFrameCallback((_) => _check());
          return false;
        },
        child: Stack(children: [
          NotificationListener<ScrollNotification>(onNotification: _scrolled, child: widget.child),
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
  const ScrollDownExpanded({super.key, required this.controller, this.grows, this.mine, required this.child});
  final ScrollController controller;
  final Object? grows, mine;
  final Widget child;

  @override
  Widget build(BuildContext context) => Expanded(child: ScrollDown(controller: controller, grows: grows, mine: mine, child: child));
}

/// How long the last thing in a chat or log is, with how many there are: changes as either grows.
Object grownTo(List<Map<String, dynamic>> l, [Object? more]) => (l.length, l.isEmpty ? 0 : '${l.last['text'] ?? l.last['data']}'.length, more);

/// The last message you sent, in a chat.
Object? lastSaid(List<Map<String, dynamic>> msgs) => msgs.where((m) => m['role'] == 'you').lastOrNull?['id'];
