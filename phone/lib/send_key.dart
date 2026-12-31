// How the Mac's keyboard sends (asked 2026-12-30: "only shift enter should start a specific task or send"): Shift+Enter,
// in every box you write in; Enter is a new line. The Send button still works. The phone's keyboard is as it was: it has
// no Shift+Enter.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'busy.dart' show busyError;
import 'store.dart' show onMac;

/// For a box whose Enter sends on the phone: on the Mac, Enter is a new line there.
TextInputType get writingKeyboard => onMac ? TextInputType.multiline : TextInputType.text;
TextInputAction writingAction(TextInputAction phone) => onMac ? TextInputAction.newline : phone;

/// Around a writing box, or the dialog or bar it's in: Shift+Enter in the box does what the button does.
class SendKey extends StatefulWidget {
  const SendKey({super.key, required this.onSend, required this.child});

  /// The button's own action. Null while the button is off: the keys then do nothing (not a new line either).
  final FutureOr<void> Function()? onSend;
  final Widget child;

  @override
  State<SendKey> createState() => _SendKeyState();
}

class _SendKeyState extends State<SendKey> {
  bool _busy = false;

  Future<void> _send() async {
    final send = widget.onSend;
    if (send == null || _busy) return;
    final m = ScaffoldMessenger.maybeOf(context);
    _busy = true;   // the button's own guard doesn't see this one
    try {
      await send();
    } catch (e) {
      m?.showSnackBar(SnackBar(content: Text(busyError(e))));
    } finally {
      _busy = false;
    }
  }

  KeyEventResult _key(FocusNode _, KeyEvent e) {
    final keys = HardwareKeyboard.instance;
    if (e is KeyUpEvent || (e.logicalKey != LogicalKeyboardKey.enter && e.logicalKey != LogicalKeyboardKey.numpadEnter)) return KeyEventResult.ignored;
    if (!keys.isShiftPressed || keys.isMetaPressed || keys.isControlPressed || keys.isAltPressed) return KeyEventResult.ignored;
    // Only from a box: on a button beside it (reached with Tab) it isn't "send".
    if (FocusManager.instance.primaryFocus?.context?.findAncestorWidgetOfExactType<EditableText>() == null) return KeyEventResult.ignored;
    if (e is KeyDownEvent) _send();   // held down it's still one send, and no new lines after it
    return KeyEventResult.handled;
  }

  @override
  Widget build(BuildContext context) =>
      onMac ? Focus(canRequestFocus: false, skipTraversal: true, onKeyEvent: _key, child: widget.child) : widget.child;
}
