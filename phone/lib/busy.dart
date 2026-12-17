// Buttons that wait for the Mac (asked 2026-12-17): a tap on a slow link used to look like nothing happened. These show
// that it's working (a small spinner where the icon was, the button disabled so it can't be pressed twice) until the
// Mac answers, and say what went wrong if it fails. Use them for every button whose action goes to the Mac.
import 'package:flutter/material.dart';

enum BusyKind { filled, tonal, outlined, text }

/// A button whose action is async: busy while it runs, a message if it fails.
class BusyButton extends StatefulWidget {
  const BusyButton({super.key, required this.onPressed, required this.label, this.icon, this.kind = BusyKind.filled, this.style, this.errorPrefix});
  const BusyButton.tonal({super.key, required this.onPressed, required this.label, this.icon, this.style, this.errorPrefix}) : kind = BusyKind.tonal;
  const BusyButton.outlined({super.key, required this.onPressed, required this.label, this.icon, this.style, this.errorPrefix}) : kind = BusyKind.outlined;
  const BusyButton.text({super.key, required this.onPressed, required this.label, this.icon, this.style, this.errorPrefix}) : kind = BusyKind.text;

  /// Null: disabled.
  final Future<void> Function()? onPressed;
  final Widget label;
  final IconData? icon;
  final BusyKind kind;
  final ButtonStyle? style;
  /// Put before the error message, e.g. "Couldn't merge".
  final String? errorPrefix;

  @override
  State<BusyButton> createState() => _BusyButtonState();
}

class _BusyButtonState extends State<BusyButton> {
  bool _busy = false;

  Future<void> _run() async {
    if (_busy || widget.onPressed == null) return;
    final m = ScaffoldMessenger.maybeOf(context);
    setState(() => _busy = true);
    try {
      await widget.onPressed!();
    } catch (e) {
      m?.showSnackBar(SnackBar(content: Text(busyError(e, widget.errorPrefix))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final onPressed = widget.onPressed == null || _busy ? null : _run;
    final spinner = SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Theme.of(context).colorScheme.onSurfaceVariant));
    final Widget? icon = _busy ? spinner : (widget.icon == null ? null : Icon(widget.icon, size: 18));
    // Without an icon, the spinner goes before the words while it waits.
    final label = icon == null && _busy ? Row(mainAxisSize: MainAxisSize.min, children: [spinner, const SizedBox(width: 8), widget.label]) : widget.label;
    if (icon == null) {
      return switch (widget.kind) {
        BusyKind.filled => FilledButton(onPressed: onPressed, style: widget.style, child: label),
        BusyKind.tonal => FilledButton.tonal(onPressed: onPressed, style: widget.style, child: label),
        BusyKind.outlined => OutlinedButton(onPressed: onPressed, style: widget.style, child: label),
        BusyKind.text => TextButton(onPressed: onPressed, style: widget.style, child: label),
      };
    }
    return switch (widget.kind) {
      BusyKind.filled => FilledButton.icon(onPressed: onPressed, style: widget.style, icon: icon, label: label),
      BusyKind.tonal => FilledButton.tonalIcon(onPressed: onPressed, style: widget.style, icon: icon, label: label),
      BusyKind.outlined => OutlinedButton.icon(onPressed: onPressed, style: widget.style, icon: icon, label: label),
      BusyKind.text => TextButton.icon(onPressed: onPressed, style: widget.style, icon: icon, label: label),
    };
  }
}

/// An icon button whose action is async: the icon turns into a spinner while it runs.
class BusyIconButton extends StatefulWidget {
  const BusyIconButton({super.key, required this.onPressed, required this.icon, this.tooltip, this.errorPrefix, this.filled = false});
  final Future<void> Function()? onPressed;
  /// IconButton.filled's look.
  final bool filled;
  final Widget icon;
  final String? tooltip;
  final String? errorPrefix;

  @override
  State<BusyIconButton> createState() => _BusyIconButtonState();
}

class _BusyIconButtonState extends State<BusyIconButton> {
  bool _busy = false;

  @override
  Widget build(BuildContext context) => (widget.filled ? IconButton.filled : IconButton.new)(
        tooltip: widget.tooltip,
        onPressed: widget.onPressed == null || _busy
            ? null
            : () async {
                final m = ScaffoldMessenger.maybeOf(context);
                setState(() => _busy = true);
                try {
                  await widget.onPressed!();
                } catch (e) {
                  m?.showSnackBar(SnackBar(content: Text(busyError(e, widget.errorPrefix))));
                } finally {
                  if (mounted) setState(() => _busy = false);
                }
              },
        icon: _busy ? SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: widget.filled ? Theme.of(context).colorScheme.onPrimary : null)) : widget.icon,
      );
}

/// What went wrong, in words: the Mac's own message, or that it didn't answer in time.
String busyError(Object e, [String? prefix]) {
  var s = '$e'.replaceFirst('Exception: ', '');
  if (s.startsWith('TimeoutException')) s = "The Mac didn't answer in time. It may still be doing it: check again in a moment.";
  if (s.contains('SocketException') || s.contains('Connection refused') || s.contains('ClientException')) s = "Couldn't reach your Mac.";
  return prefix == null ? s : '$prefix: $s';
}
