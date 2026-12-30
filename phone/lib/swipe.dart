// Swipe left to delete (asked 2026-12-17), with a smoother feel than the plain Dismissible: the red layer deepens and
// the bin grows in as you drag, a light tick of vibration when letting go would delete (and again if you pull back),
// an optional "are you sure?" that springs the row back on No, and the row folding away on Yes.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'look.dart';

class SwipeToDelete extends StatefulWidget {
  const SwipeToDelete({required Key key, required this.child, required this.onDelete, this.confirm, this.radius = 16, this.label = 'Delete'})
      : super(key: key);
  final Widget child;
  /// Runs once the row is gone (after `confirm`, if any, said yes).
  final Future<void> Function() onDelete;
  /// Ask first; false puts the row back.
  final Future<bool> Function()? confirm;
  final double radius;
  final String label;

  @override
  State<SwipeToDelete> createState() => _SwipeToDeleteState();
}

class _SwipeToDeleteState extends State<SwipeToDelete> {
  static const _threshold = 0.38;
  double _progress = 0;
  bool _armed = false;

  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme;
    final t = Curves.easeOut.transform((_progress / _threshold).clamp(0.0, 1.0));
    return Dismissible(
      key: widget.key!,
      direction: DismissDirection.endToStart,
      dismissThresholds: const {DismissDirection.endToStart: _threshold},
      movementDuration: const Duration(milliseconds: 380),
      resizeDuration: const Duration(milliseconds: 280),
      onUpdate: (d) {
        if (d.reached != _armed) {
          _armed = d.reached;
          _armed ? HapticFeedback.mediumImpact() : HapticFeedback.selectionClick();
        }
        setState(() => _progress = d.progress);
      },
      confirmDismiss: (_) async {
        final ok = widget.confirm == null || await widget.confirm!();
        if (!ok && mounted) setState(() => _armed = false);
        return ok;
      },
      onDismissed: (_) => widget.onDelete(),
      background: const SizedBox.shrink(),
      secondaryBackground: ClipRRect(
        borderRadius: rounded(context, widget.radius),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 160),
          curve: Curves.easeOut,
          color: Color.lerp(c.errorContainer.withValues(alpha: 0.25), _armed ? c.error : c.errorContainer, t),
          alignment: Alignment.centerRight,
          padding: const EdgeInsets.symmetric(horizontal: 24),
          child: Opacity(
            opacity: t,
            child: Transform.translate(
              offset: Offset(12 * (1 - t), 0),
              child: AnimatedScale(
                scale: _armed ? 1.15 : 0.7 + 0.3 * t,
                duration: const Duration(milliseconds: 180),
                curve: Curves.easeOutBack,
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.delete_outline_rounded, color: _armed ? c.onError : c.onErrorContainer),
                  const SizedBox(height: 2),
                  Text(widget.label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: _armed ? c.onError : c.onErrorContainer)),
                ]),
              ),
            ),
          ),
        ),
      ),
      child: widget.child,
    );
  }
}
