import 'package:flutter/material.dart';

/// At the end of a section's heading; cut short when large text leaves it too little room.
Widget headLink(String words, VoidCallback onTap) => Expanded(
      child: Align(alignment: Alignment.centerRight, child: TextButton(onPressed: onTap, child: Text(words, maxLines: 1, overflow: TextOverflow.ellipsis))),
    );

/// A long list on Home (asked 2026-12-22): only its first few items, so it doesn't push the rest of the page down.
/// "Show more" opens all of it, "Show less" folds it again. Folded each time the app opens.
class FoldedSection extends StatefulWidget {
  const FoldedSection({super.key, required this.total, required this.builder, this.first = few});
  /// How many items the whole list has; the button shows when that's more than [first].
  final int total, first;
  /// The section's widgets, header included: everything when open, else the first [first] items.
  final List<Widget> Function(bool open) builder;

  static const few = 3;

  @override
  State<FoldedSection> createState() => _FoldedSectionState();
}

class _FoldedSectionState extends State<FoldedSection> with AutomaticKeepAliveClientMixin {
  bool _open = false;

  @override
  bool get wantKeepAlive => _open;   // scrolling away from an open list doesn't fold it

  void _toggle() {
    setState(() => _open = !_open);
    updateKeepAlive();
    // Folding a long list: back to its top, not somewhere further down the page.
    if (!_open) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) {
          Scrollable.ensureVisible(context,
              duration: const Duration(milliseconds: 200), alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtStart);
        }
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final hidden = widget.total - widget.first;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      ...widget.builder(_open),
      if (hidden > 0)
        Center(
          child: TextButton.icon(
            onPressed: _toggle,
            icon: Icon(_open ? Icons.expand_less : Icons.expand_more),
            label: Text(_open ? 'Show less' : 'Show more ($hidden)'),
          ),
        ),
    ]);
  }
}
