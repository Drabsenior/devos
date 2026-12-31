// The design panel (asked 2026-12-29, ADR 0030): a small panel over the app itself, so each slider is seen on the real pages
// as it moves. Drag it by its top to uncover what's behind it, fold it to one line, and go on using the app under it.
// What it changes, and the looks it saves: look.dart. The panel's own shape stays put while you change everyone else's.
import 'package:flutter/material.dart';

import 'look.dart';
import 'store.dart' show onMac;

/// Around everything a window shows: your text size, and the panel over it when [panel] (the main window, or the phone).
class DesignLayer extends StatefulWidget {
  const DesignLayer({super.key, required this.child, this.panel = true});
  final Widget child;
  final bool panel;

  @override
  State<DesignLayer> createState() => _DesignLayerState();
}

class _DesignLayerState extends State<DesignLayer> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  /// Back closes a page first (the app's Navigator is asked before this), then the panel, then the app.
  @override
  Future<bool> didPopRoute() async {
    if (!widget.panel || !looks.open) return false;
    looks.hide();
    return true;
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: looks,
        builder: (context, _) {
          final device = MediaQuery.textScalerOf(context);
          final look = looks.now;
          return Stack(fit: StackFit.passthrough, children: [
            MediaQuery(
              data: MediaQuery.of(context).copyWith(textScaler: look.text == 1 ? device : LookTextScaler(device, look.text)),
              child: widget.child,
            ),
            if (widget.panel && looks.open)
              Positioned.fill(
                child: Theme(
                  data: lookTheme(Look(color: look.color, strength: look.strength), Theme.of(context).brightness),
                  // Its own overlay, for what a slider, a dragged row and a text field draw above themselves.
                  child: Overlay.wrap(child: const DesignPanel()),
                ),
              ),
          ]);
        },
      );
}

class DesignPanel extends StatefulWidget {
  const DesignPanel({super.key});

  @override
  State<DesignPanel> createState() => _DesignPanelState();
}

class _DesignPanelState extends State<DesignPanel> {
  static const _tabs = ['Looks', 'Shape', 'Colors', 'Sections'];
  String _tab = 'Shape';
  bool _folded = false;
  /// How far it was dragged from the bottom (and, in a wide window, from the right).
  Offset _off = Offset.zero;
  /// Naming a look to save.
  TextEditingController? _name;

  @override
  void dispose() {
    _name?.dispose();
    super.dispose();
  }

  void _naming(bool on) => setState(() {
        final old = _name;
        _name = on ? TextEditingController(text: looks.freeName) : null;
        if (old != null) WidgetsBinding.instance.addPostFrameCallback((_) => old.dispose());
      });

  void _save() {
    looks.save(_name!.text);
    _naming(false);
    setState(() => _tab = 'Looks');
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) {
        final safe = MediaQuery.paddingOf(context), keys = MediaQuery.viewInsetsOf(context).bottom;
        final wide = box.maxWidth >= 600;
        final width = wide ? 380.0 : box.maxWidth - 16;
        // On the phone it rests above the tabs, so you can go from one to the next while it's open.
        final rest = keys > 0 ? keys : safe.bottom + (onMac || wide ? 0 : 80);
        final room = box.maxHeight - safe.top - rest - 16;
        final height = _folded ? 56.0 : (wide ? 460.0 : box.maxHeight * 0.46).clamp(0.0, room);
        final freeUp = (room - height).clamp(0.0, double.infinity), freeLeft = wide ? box.maxWidth - width - 32 : 0.0;
        // Kept inside the window, also after it got smaller or the panel unfolded.
        final at = Offset(_off.dx.clamp(0.0, freeLeft), _off.dy.clamp(0.0, freeUp));
        return Stack(children: [
          Positioned(
            right: (wide ? 16 : 8) + at.dx,
            bottom: 8 + rest + at.dy,
            width: width,
            height: height,
            child: FocusScope(
              child: Material(
                key: const ValueKey('design-panel'),
                elevation: 12,
                color: Theme.of(context).colorScheme.surfaceContainerHigh,
                shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(24), side: BorderSide(color: Theme.of(context).colorScheme.outlineVariant)),
                clipBehavior: Clip.antiAlias,
                child: ListenableBuilder(
                  listenable: looks,
                  builder: (context, _) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    GestureDetector(
                      key: const ValueKey('design-bar'),
                      behavior: HitTestBehavior.opaque,
                      onPanUpdate: (d) => setState(() => _off = Offset(at.dx - d.delta.dx, at.dy - d.delta.dy)),
                      child: _bar(context),
                    ),
                    if (!_folded) ...[
                      _tabRow(context),
                      Expanded(
                        child: switch (_tab) {
                          'Looks' => const _LooksTab(),
                          'Colors' => const _ColorsTab(),
                          'Sections' => const _SectionsTab(),
                          _ => const _ShapeTab(),
                        },
                      ),
                      // Below, so that it coming up on the first change doesn't move the slider you're holding.
                      if (_name != null) _nameRow(context) else if (looks.onDraft) _keepRow(context),
                    ],
                  ]),
                ),
              ),
            ),
          ),
        ]);
      });

  Widget _bar(BuildContext context) {
    final theme = Theme.of(context);
    final from = looks.now.name;
    return SizedBox(
      height: 54,
      child: Row(children: [
        const SizedBox(width: 12),
        Icon(Icons.drag_indicator, size: 20, color: theme.colorScheme.outline),
        const SizedBox(width: 6),
        Expanded(
          child: Text(looks.onDraft ? '$from, changed' : from, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.titleMedium),
        ),
        IconButton(tooltip: 'Undo', icon: const Icon(Icons.undo, size: 20), onPressed: looks.canUndo ? looks.undo : null),
        IconButton(
            tooltip: _folded ? 'Unfold' : 'Fold',
            icon: Icon(_folded ? Icons.expand_less : Icons.expand_more),
            onPressed: () => setState(() => _folded = !_folded)),
        IconButton(tooltip: 'Close design', icon: const Icon(Icons.close, size: 20), onPressed: looks.hide),
        const SizedBox(width: 4),
      ]),
    );
  }

  Widget _keepRow(BuildContext context) {
    final base = looks.base;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
      child: Row(children: [
        Expanded(
          child: FilledButton.icon(
              onPressed: () => _naming(true), icon: const Icon(Icons.bookmark_add_outlined, size: 18), label: const Text('Save this look', maxLines: 1, overflow: TextOverflow.ellipsis)),
        ),
        if (base != null) ...[
          const SizedBox(width: 8),
          Expanded(child: OutlinedButton(onPressed: looks.update, child: Text('Update ${base.name}', maxLines: 1, overflow: TextOverflow.ellipsis))),
        ],
      ]),
    );
  }

  Widget _nameRow(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 12, 8),
        child: Row(children: [
          Expanded(
            child: TextField(
              controller: _name,
              autofocus: true,
              maxLength: 30,
              textCapitalization: TextCapitalization.sentences,
              onSubmitted: (_) => _save(),
              decoration: const InputDecoration(hintText: 'Name this look', isDense: true, counterText: ''),
            ),
          ),
          IconButton(tooltip: 'Cancel', icon: const Icon(Icons.close, size: 20), onPressed: () => _naming(false)),
          FilledButton(onPressed: _save, child: const Text('Save')),
        ]),
      );

  Widget _tabRow(BuildContext context) => SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: Row(children: [
          for (final t in _tabs)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 3),
              child: ChoiceChip(label: Text(t), selected: _tab == t, showCheckmark: false, onSelected: (_) => setState(() => _tab = t)),
            ),
        ]),
      );
}

/// What a tab shows follows the look, also one changed elsewhere (Undo, another look picked).
abstract class _Tab extends StatelessWidget {
  const _Tab();
  Widget page(BuildContext context);

  @override
  Widget build(BuildContext context) => ListenableBuilder(listenable: looks, builder: (context, _) => page(context));
}

// ---- Shape: sliders, buttons and cards ----

class _ShapeTab extends _Tab {
  const _ShapeTab();

  @override
  Widget page(BuildContext context) {
    final look = looks.now;
    return ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 16), children: [
      _Slide(
        label: 'Corners', value: look.corners, range: Look.cornersRange, step: 1,
        says: look.corners == 0 ? 'Square' : '${look.corners.round()}',
        onChanged: (v) => looks.change((l) => l.copyWith(corners: v)),
      ),
      _Slide(
        label: 'Text size', value: look.text, range: Look.textRange, step: 0.05,
        says: '${(look.text * 100).round()}%',
        onChanged: (v) => looks.change((l) => l.copyWith(text: v)),
      ),
      _Slide(
        label: 'Spacing', value: look.spacing, range: Look.spacingRange, step: 0.1,
        says: '${(look.spacing * 100).round()}%',
        onChanged: (v) => looks.change((l) => l.copyWith(spacing: v)),
      ),
      _Pick(label: 'Buttons', of: buttonStyles, value: look.buttons, onPick: (v) => looks.change((l) => l.copyWith(buttons: v))),
      _Pick(label: 'Cards', of: cardStyles, value: look.cards, onPick: (v) => looks.change((l) => l.copyWith(cards: v))),
    ]);
  }
}

class _Slide extends StatelessWidget {
  const _Slide({required this.label, required this.value, required this.range, required this.step, required this.says, required this.onChanged});
  final String label, says;
  final double value, step;
  final (double, double) range;
  final ValueChanged<double> onChanged;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      ExcludeSemantics(
        child: Row(children: [
          Expanded(child: Text(label, style: theme.textTheme.labelLarge)),
          Text(says, style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.primary)),
        ]),
      ),
      Slider(
        key: ValueKey('slide-$label'),
        value: value.clamp(range.$1, range.$2),
        min: range.$1,
        max: range.$2,
        divisions: ((range.$2 - range.$1) / step).round(),
        semanticFormatterCallback: (_) => '$label: $says',
        onChangeStart: (_) => looks.slideStart(),
        // Whole steps, without the tail a division leaves (1.1000000000000001), so going back is really back.
        onChanged: (v) => onChanged((v * 100).round() / 100),
        onChangeEnd: (_) => looks.slideEnd(),
      ),
    ]);
  }
}

class _Pick extends StatelessWidget {
  const _Pick({required this.label, required this.of, required this.value, required this.onPick});
  final String label, value;
  final Map<String, String> of;
  final ValueChanged<String> onPick;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 6),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(label, style: Theme.of(context).textTheme.labelLarge),
          const SizedBox(height: 4),
          Wrap(spacing: 6, children: [
            for (final MapEntry(:key, value: words) in of.entries)
              ChoiceChip(key: ValueKey('$label-$key'), label: Text(words), selected: value == key, showCheckmark: false, onSelected: (_) => onPick(key)),
          ]),
        ]),
      );
}

// ---- Colors ----

const _colors = {
  0xFF009688: 'Teal', 0xFF0288D1: 'Blue', 0xFF3F51B5: 'Indigo', 0xFF7E57C2: 'Purple', 0xFFD81B60: 'Pink',
  0xFFE53935: 'Red', 0xFFF4511E: 'Orange', 0xFFFFB300: 'Amber', 0xFF43A047: 'Green',
};

class _ColorsTab extends _Tab {
  const _ColorsTab();

  static Color _hue(double h) => HSVColor.fromAHSV(1, h, 0.75, 0.7).toColor();

  @override
  Widget page(BuildContext context) {
    final theme = Theme.of(context);
    final look = looks.now;
    return ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 16), children: [
      Wrap(spacing: 4, runSpacing: 4, children: [
        for (final MapEntry(key: c, value: name) in _colors.entries)
          Semantics(
            button: true,
            selected: look.color == c,
            label: name,
            child: InkResponse(
              key: ValueKey('color-$name'),
              radius: 24,
              onTap: () => looks.change((l) => l.copyWith(color: c)),
              child: SizedBox(
                width: 44,
                height: 44,
                child: Center(
                  child: Container(
                    width: 34,
                    height: 34,
                    decoration: BoxDecoration(color: Color(c), shape: BoxShape.circle, border: look.color == c ? Border.all(color: theme.colorScheme.onSurface, width: 3) : null),
                  ),
                ),
              ),
            ),
          ),
      ]),
      const SizedBox(height: 8),
      Text('Any color', style: theme.textTheme.labelLarge),
      Stack(alignment: Alignment.center, children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 20),
          child: Container(
            height: 12,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(6),
              gradient: LinearGradient(colors: [for (var h = 0; h <= 360; h += 30) _hue(h.toDouble())]),
            ),
          ),
        ),
        SliderTheme(
          data: SliderTheme.of(context).copyWith(
            activeTrackColor: Colors.transparent,
            inactiveTrackColor: Colors.transparent,
            thumbColor: theme.colorScheme.onSurface,
          ),
          child: Slider(
            key: const ValueKey('slide-Color'),
            max: 360,
            value: HSVColor.fromColor(Color(look.color)).hue.clamp(0, 360),
            semanticFormatterCallback: (v) => 'Color: ${v.round()} of 360',
            onChangeStart: (_) => looks.slideStart(),
            onChanged: (v) => looks.change((l) => l.copyWith(color: _hue(v).toARGB32())),
            onChangeEnd: (_) => looks.slideEnd(),
          ),
        ),
      ]),
      _Pick(label: 'Strength', of: strengths, value: look.strength, onPick: (v) => looks.change((l) => l.copyWith(strength: v))),
      _Pick(label: 'Light or dark', of: modes, value: look.mode, onPick: (v) => looks.change((l) => l.copyWith(mode: v))),
      if (look.mode == 'system')
        Padding(padding: const EdgeInsets.only(top: 4), child: Text('Automatic follows your ${onMac ? 'Mac' : 'phone'}.', style: theme.textTheme.bodySmall)),
    ]);
  }
}

// ---- Sections: their order, and which ones show ----

class _SectionsTab extends _Tab {
  const _SectionsTab();

  @override
  Widget page(BuildContext context) {
    final theme = Theme.of(context);
    final look = looks.now;
    Widget words(String t) => Padding(padding: const EdgeInsets.fromLTRB(8, 8, 8, 4), child: Text(t, style: theme.textTheme.bodySmall));
    // [rows] in their order, each with its eye. [keep] takes the new order. [inList]: inside a list that scrolls.
    Widget sections(List<String> rows, Map<String, String> names, Look Function(Look, List<String>) keep, {Widget? header, bool inList = false}) =>
        ReorderableListView(
          shrinkWrap: inList,
          physics: inList ? const NeverScrollableScrollPhysics() : null,
          padding: inList ? EdgeInsets.zero : const EdgeInsets.fromLTRB(8, 0, 8, 12),
          buildDefaultDragHandles: false,
          header: header,
          onReorder: (from, to) => looks.change((l) {
            final moved = [...rows];
            moved.insert(to > from ? to - 1 : to, moved.removeAt(from));
            return keep(l, moved);
          }),
          children: [
            for (final (i, s) in rows.indexed)
              ReorderableDragStartListener(
                key: ValueKey('section-$s'),
                index: i,
                child: ListTile(
                  dense: true,
                  contentPadding: const EdgeInsets.only(left: 8),
                  leading: const Icon(Icons.drag_handle),
                  title: Text(names[s]!, style: theme.textTheme.bodyLarge?.copyWith(color: look.hidden.contains(s) ? theme.colorScheme.outline : null)),
                  subtitle: s == 'needs' && look.hidden.contains(s) ? const Text('Still shows when Claude waits for you') : null,
                  trailing: IconButton(
                    tooltip: look.hidden.contains(s) ? 'Show ${names[s]}' : 'Hide ${names[s]}',
                    icon: Icon(look.hidden.contains(s) ? Icons.visibility_off_outlined : Icons.visibility_outlined),
                    onPressed: () => looks.change((l) => l.copyWith(hidden: l.hidden.contains(s) ? ({...l.hidden}..remove(s)) : {...l.hidden, s})),
                  ),
                ),
              ),
          ],
        );
    if (!onMac) {
      return sections(look.sections, homeSections, (l, moved) => l.copyWith(sections: moved),
          header: words('Home, from top to bottom. Drag to move, or tap the eye to hide.'));
    }
    // The Mac's Overview has two sides: a section moves up and down its own.
    final left = [for (final s in look.overview) if (overviewLeft.contains(s)) s];
    final right = [for (final s in look.overview) if (!overviewLeft.contains(s)) s];
    return ListView(padding: const EdgeInsets.fromLTRB(8, 0, 8, 12), children: [
      words('The Overview. Drag to move a section up or down its side, or tap the eye to hide it.'),
      words('Left side'),
      sections(left, overviewSections, (l, moved) => l.copyWith(overview: [...moved, ...right]), inList: true),
      words('Right side'),
      sections(right, overviewSections, (l, moved) => l.copyWith(overview: [...left, ...moved]), inList: true),
    ]);
  }
}

// ---- Looks: a small picture of each; a tap puts the whole app in it ----

class _LooksTab extends _Tab {
  const _LooksTab();

  @override
  Widget page(BuildContext context) {
    final theme = Theme.of(context);
    return ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 16), children: [
      Text('Tap one to see the whole app in it. Tap between them to compare.', style: theme.textTheme.bodySmall),
      const SizedBox(height: 10),
      Wrap(spacing: 10, runSpacing: 10, children: [
        if (looks.draft case final d?) _LookCard(look: d, name: 'Not saved yet', on: looks.onDraft, onTap: () => looks.pick(null)),
        for (final l in [Looks.own, ...looks.saved])
          _LookCard(
            key: ValueKey('look-${l.name}'),
            look: l,
            name: l.name,
            on: !looks.onDraft && looks.now.id == l.id,
            onTap: () => looks.pick(l.id),
            onDelete: l.id == '' ? null : () => looks.remove(l.id),
          ),
      ]),
    ]);
  }
}

class _LookCard extends StatelessWidget {
  const _LookCard({super.key, required this.look, required this.name, required this.on, required this.onTap, this.onDelete});
  final Look look;
  final String name;
  final bool on;
  final VoidCallback onTap;
  final VoidCallback? onDelete;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final mine = lookTheme(look, switch (look.mode) { 'light' => Brightness.light, 'dark' => Brightness.dark, _ => theme.brightness });
    return SizedBox(
      width: 148,
      child: Column(children: [
        Semantics(
          button: true,
          selected: on,
          label: name,
          excludeSemantics: true,
          child: GestureDetector(
            onTap: onTap,
            child: Container(
              height: 104,
              clipBehavior: Clip.antiAlias,
              foregroundDecoration: BoxDecoration(
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: on ? theme.colorScheme.primary : theme.colorScheme.outlineVariant, width: on ? 3 : 1),
              ),
              decoration: BoxDecoration(borderRadius: BorderRadius.circular(14)),
              child: IgnorePointer(child: Theme(data: mine, child: _Picture(look: look))),
            ),
          ),
        ),
        SizedBox(
          height: 40,
          child: Row(children: [
            const SizedBox(width: 4),
            Expanded(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.labelLarge)),
            if (onDelete != null) IconButton(tooltip: 'Delete $name', visualDensity: VisualDensity.compact, icon: const Icon(Icons.delete_outline, size: 18), onPressed: onDelete),
          ]),
        ),
      ]),
    );
  }
}

/// A page in small: a heading, a card, a button.
class _Picture extends StatelessWidget {
  const _Picture({required this.look});
  final Look look;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ColoredBox(
      color: theme.colorScheme.surface,
      child: FittedBox(
        fit: BoxFit.cover,
        alignment: Alignment.topLeft,
        child: SizedBox(
          width: 237,
          height: 166,
          child: MediaQuery(
            data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(look.text)),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(14, 10, 14, 0),
              child: OverflowBox(
                alignment: Alignment.topLeft,
                maxHeight: double.infinity,
                child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('Active', style: theme.textTheme.titleLarge),
                  SizedBox(height: 6 * look.spacing),
                  Card(
                    margin: EdgeInsets.only(bottom: 8 * look.spacing),
                    child: Padding(
                      padding: EdgeInsets.all(12 * look.spacing),
                      child: Row(children: [
                        Icon(Icons.play_circle_outline, color: theme.colorScheme.primary),
                        const SizedBox(width: 10),
                        Expanded(child: Text('A build', style: theme.textTheme.bodyLarge)),
                      ]),
                    ),
                  ),
                  FilledButton(onPressed: () {}, child: const Text('Merge')),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
