import 'package:flutter/material.dart';

import 'look.dart';

/// At the end of a section's heading; cut short when large text leaves it too little room.
Widget headLink(String words, VoidCallback onTap) => Expanded(
      child: Align(alignment: Alignment.centerRight, child: TextButton(onPressed: onTap, child: Text(words, maxLines: 1, overflow: TextOverflow.ellipsis))),
    );

/// A section's heading on Home and the Mac's Overview: its name, how many, a line about it, and [trailing] (an Expanded).
class SectionHead extends StatelessWidget {
  const SectionHead(this.title, {super.key, this.n = 0, this.about, this.trailing});
  final String title;
  /// No count at 0.
  final int n;
  final String? about;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: spaced(context, const EdgeInsets.only(top: 24, bottom: 8)),
      child: Semantics(
        container: true,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            // Alone it may wrap; before [trailing] it takes only its own width, so that stays at the right end.
            if (trailing == null) Flexible(child: Text(title, style: theme.textTheme.titleLarge)) else Text(title, style: theme.textTheme.titleLarge),
            if (n > 0) ...[const SizedBox(width: 8), Badge(label: ExcludeSemantics(child: Text('$n')))],
            ?trailing,
          ]),
          if (about != null) Text(about!, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
        ]),
      ),
    );
  }
}

/// A long list (asked 2026-12-22 for Home, 2026-12-26 for due items and activities): only its first few items, so it
/// doesn't push the rest of the page down. "Show more" opens all of it, "Show less" folds it again. Folded each time
/// the app opens.
class FoldedSection extends StatefulWidget {
  const FoldedSection({super.key, required this.total, required this.builder, this.limit = first, this.all = false});
  /// How many items the whole list has; the button shows when that's more than [limit].
  final int total;
  /// The section's widgets, header included: everything when open, else the first [limit] items.
  final List<Widget> Function(bool open) builder;
  final int limit;
  /// Everything, with no button, for as long as it's set (while selecting: nothing selected may be out of sight).
  final bool all;

  /// Home's sections (Needs you, Active, Recent).
  static const first = 3;
  /// Due items and activities.
  static const firstDue = 4;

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
    final hidden = widget.total - widget.limit;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      ...widget.builder(widget.all || _open),
      if (hidden > 0 && !widget.all)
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
