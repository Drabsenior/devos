// How DevOS looks, as you set it (asked 2026-12-29: "border roundness ... move certain things up and down ... seeing what I
// like and what I don't like and pick it", ADR 0030): corners, text size, spacing, colors, button and card style, and the
// sections of Home (on the Mac: of the Overview), in your order. The panel that changes it, over the app: design_panel.dart. Kept on this device.
import 'dart:convert';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'store.dart' show Json, onMac;

final looks = Looks();

/// Home's sections on the phone, in the order they come in.
const homeSections = {
  'glance': 'Mac and usage',
  'batch': 'Batch run',
  'sessions': 'Sessions',
  'waiting': 'To merge or install',
  'needs': 'Needs you',
  'reminders': 'Reminders',
  'today': 'Today',
  'ready': 'Ready to start',
};

/// The Mac's Overview (overview.dart), in the order they come in. Which side a section is on is fixed; its place on that
/// side and whether it shows are yours.
const overviewSections = {
  'notes': 'Notes',
  'unmerged': 'Not merged',
  'projects': 'Projects',
  'needs': 'Needs you',
  'ongoing': 'Ongoing tasks',
  'unchecked': 'Built, not checked',
  'recent': 'Recently done',
};
const overviewLeft = {'notes', 'unmerged'};

const buttonStyles = {'filled': 'Filled', 'soft': 'Soft', 'outlined': 'Outlined', 'raised': 'Raised'};
const cardStyles = {'soft': 'Soft', 'flat': 'Flat', 'outlined': 'Outlined', 'raised': 'Raised'};
const strengths = {'muted': 'Muted', 'calm': 'Calm', 'vivid': 'Vivid'};
const modes = {'system': 'Automatic', 'light': 'Light', 'dark': 'Dark'};

/// One look. As it comes, it is the look DevOS had before any of this could be changed.
@immutable
class Look {
  const Look({
    this.id = '',
    this.name = 'DevOS',
    this.corners = 20,
    this.text = 1,
    this.spacing = 1,
    this.color = 0xFF009688,
    this.strength = 'calm',
    this.mode = 'system',
    this.buttons = 'filled',
    this.cards = 'soft',
    this.sections = const ['glance', 'batch', 'sessions', 'waiting', 'needs', 'reminders', 'today', 'ready'],
    this.overview = const ['notes', 'unmerged', 'projects', 'needs', 'ongoing', 'unchecked', 'recent'],
    this.hidden = const {},
  });

  /// Which saved look this is, or is made from; '' is DevOS's own.
  final String id, name;
  /// A card's corners, in points; everything else rounds in proportion.
  final double corners;
  /// Times the size the device asks for, and times the usual gaps.
  final double text, spacing;
  /// The color all others are made from.
  final int color;
  final String strength, mode, buttons, cards;
  final List<String> sections, overview;
  final Set<String> hidden;

  static const cornersRange = (0.0, 36.0), textRange = (0.8, 1.4), spacingRange = (0.5, 1.6);

  Look copyWith({
    String? id, String? name, double? corners, double? text, double? spacing, int? color,
    String? strength, String? mode, String? buttons, String? cards, List<String>? sections, List<String>? overview, Set<String>? hidden,
  }) =>
      Look(
        id: id ?? this.id,
        name: name ?? this.name,
        corners: corners ?? this.corners,
        text: text ?? this.text,
        spacing: spacing ?? this.spacing,
        color: color ?? this.color,
        strength: strength ?? this.strength,
        mode: mode ?? this.mode,
        buttons: buttons ?? this.buttons,
        cards: cards ?? this.cards,
        sections: sections ?? this.sections,
        overview: overview ?? this.overview,
        hidden: hidden ?? this.hidden,
      );

  Json toJson() => {
        'id': id, 'name': name, 'corners': corners, 'text': text, 'spacing': spacing, 'color': color,
        'strength': strength, 'mode': mode, 'buttons': buttons, 'cards': cards,
        'sections': sections, 'overview': overview,
        'hidden': [for (final s in {...sections, ...overview}) if (hidden.contains(s)) s],
      };

  /// What an older or newer DevOS kept is read as far as this one knows it.
  factory Look.fromJson(Json j) {
    const own = Look();
    double number(String k, double usual, (double, double) range) => j[k] is num ? (j[k] as num).toDouble().clamp(range.$1, range.$2) : usual;
    String one(String k, Map<String, String> of, String usual) => of.containsKey(j[k]) ? j[k] as String : usual;
    List<String> known(Object? l, Map<String, String> of) => l is List ? {for (final s in l) if (of.containsKey(s)) s as String}.toList() : [];
    // A section that is new since: after the one it usually follows.
    List<String> ordered(Object? l, Map<String, String> of, List<String> usual) {
      final out = known(l, of);
      for (final (i, s) in usual.indexed) {
        if (!out.contains(s)) out.insert(i == 0 ? 0 : out.indexOf(usual[i - 1]) + 1, s);
      }
      return out;
    }
    return Look(
      id: '${j['id'] ?? ''}',
      name: '${j['name'] ?? own.name}',
      corners: number('corners', own.corners, cornersRange),
      text: number('text', own.text, textRange),
      spacing: number('spacing', own.spacing, spacingRange),
      color: j['color'] is int ? j['color'] as int : own.color,
      strength: one('strength', strengths, own.strength),
      mode: one('mode', modes, own.mode),
      buttons: one('buttons', buttonStyles, own.buttons),
      cards: one('cards', cardStyles, own.cards),
      sections: ordered(j['sections'], homeSections, own.sections),
      overview: ordered(j['overview'], overviewSections, own.overview),
      hidden: known(j['hidden'], {...homeSections, ...overviewSections}).toSet(),
    );
  }

  /// The same to look at, whatever it's called.
  bool sameAs(Look o) => jsonEncode(copyWith(id: '', name: '').toJson()) == jsonEncode(o.copyWith(id: '', name: '').toJson());

  ThemeMode get themeMode => switch (mode) { 'light' => ThemeMode.light, 'dark' => ThemeMode.dark, _ => ThemeMode.system };
}

/// The looks you saved, the one in use, and what you changed since. Every window draws from this one.
class Looks extends ChangeNotifier {
  static const own = Look();
  static const _key = 'looks';

  List<Look> _saved = const [];
  /// The look in use when nothing is changed on it: '' or a saved one's id.
  String _at = '';
  /// Changes not saved as a look; they stay while you try a saved one.
  Look? _draft;
  bool _onDraft = false;
  final _before = <(List<Look>, String, Look?, bool)>[];
  bool _sliding = false;

  bool _open = false;
  /// The panel is showing.
  bool get open => _open;

  List<Look> get saved => _saved;
  Look? get draft => _draft;
  bool get onDraft => _onDraft;
  bool get canUndo => _before.isNotEmpty;
  Look get now => _onDraft ? _draft! : _find(_at);
  /// The saved look the changes were made on; null when that is DevOS's own.
  Look? get base => _onDraft ? _saved.where((l) => l.id == _draft!.id).firstOrNull : null;

  Look _find(String id) => _saved.where((l) => l.id == id).firstOrNull ?? own;

  Future<void> load() async {
    try {
      final j = jsonDecode((await SharedPreferences.getInstance()).getString(_key) ?? '{}') as Json;
      _saved = [for (final l in (j['saved'] as List? ?? const [])) Look.fromJson(l as Json)];
      _at = _find('${j['at'] ?? ''}').id;
      _draft = j['draft'] == null ? null : Look.fromJson(j['draft'] as Json);
      _onDraft = j['on_draft'] == true && _draft != null;
    } catch (_) {   // not readable: DevOS's own look
      _saved = const [];
      _at = '';
      _draft = null;
      _onDraft = false;
    }
    notifyListeners();
  }

  Future<void> _keep() async => (await SharedPreferences.getInstance()).setString(
      _key, jsonEncode({'saved': [for (final l in _saved) l.toJson()], 'at': _at, 'draft': _draft?.toJson(), 'on_draft': _onDraft}));

  void _remember() {
    _before.add((_saved, _at, _draft, _onDraft));
    if (_before.length > 50) _before.removeAt(0);
  }

  void _done() {
    notifyListeners();
    _keep();
  }

  void show() {
    _open = true;
    notifyListeners();
  }

  void hide() {
    _open = false;
    notifyListeners();
  }

  /// Around the drag of a slider: one step to undo, and kept once at its end.
  void slideStart() {
    if (_sliding) return;
    _remember();
    _sliding = true;
  }

  void slideEnd() {
    if (!_sliding) return;
    _sliding = false;
    final (_, _, draft, onDraft) = _before.last;
    if (onDraft == _onDraft && identical(draft, _draft)) _before.removeLast();   // it didn't move
    _done();
  }

  void change(Look Function(Look) f) {
    final next = f(now), from = _find(next.id);
    if (next.sameAs(now)) return;
    if (!_sliding) _remember();
    if (next.sameAs(from)) {   // changed back by hand
      _at = from.id;
      _draft = null;
      _onDraft = false;
    } else {
      _draft = next;
      _onDraft = true;
    }
    _sliding ? notifyListeners() : _done();
  }

  /// '' for DevOS's own, a saved look's id, or null for your changes not saved yet.
  void pick(String? id) {
    if (id == null ? (_draft == null || _onDraft) : (!_onDraft && _at == id)) return;
    _remember();
    _onDraft = id == null;
    if (id != null) _at = _find(id).id;
    _done();
  }

  /// Keeps what you see now as a look of its own.
  void save(String name) {
    final looksLike = now;
    _remember();
    final id = DateTime.now().microsecondsSinceEpoch.toRadixString(36) + Random().nextInt(1296).toRadixString(36);
    _saved = [..._saved, looksLike.copyWith(id: id, name: name.trim().isEmpty ? freeName : name.trim())];
    if (_onDraft) _draft = null;
    _at = id;
    _onDraft = false;
    _done();
  }

  /// Your changes become part of the saved look you made them on.
  void update() {
    final b = base;
    if (b == null) return;
    _remember();
    _saved = [for (final l in _saved) l.id == b.id ? _draft!.copyWith(id: b.id, name: b.name) : l];
    _at = b.id;
    _draft = null;
    _onDraft = false;
    _done();
  }

  void remove(String id) {
    if (!_saved.any((l) => l.id == id)) return;
    _remember();
    _saved = [for (final l in _saved) if (l.id != id) l];
    if (_at == id) _at = '';
    if (_draft?.id == id) _draft = _draft!.copyWith(id: '', name: own.name);
    _done();
  }

  void undo() {
    if (_before.isEmpty) return;
    _sliding = false;
    final (saved, at, draft, onDraft) = _before.removeLast();
    _saved = saved;
    _at = at;
    _draft = draft;
    _onDraft = onDraft;
    _done();
  }

  /// "Look 3": the first number not taken.
  String get freeName {
    var n = 1;
    while (_saved.any((l) => l.name == 'Look $n')) {
      n++;
    }
    return 'Look $n';
  }
}

// ---- What the screens draw with ----

/// Corners and gaps for what the theme doesn't reach; carried by the theme, so a preview can have its own.
class LookSizes extends ThemeExtension<LookSizes> {
  const LookSizes({this.corners = 1, this.spacing = 1});
  final double corners, spacing;

  static LookSizes of(BuildContext context) => Theme.of(context).extension<LookSizes>() ?? const LookSizes();

  /// [r] is the corner in DevOS's own look.
  double corner(double r) => corners == 1 ? r : min(r * corners, 40);

  @override
  LookSizes copyWith({double? corners, double? spacing}) => LookSizes(corners: corners ?? this.corners, spacing: spacing ?? this.spacing);

  @override
  LookSizes lerp(LookSizes? other, double t) => other == null
      ? this
      : LookSizes(corners: corners + (other.corners - corners) * t, spacing: spacing + (other.spacing - spacing) * t);
}

/// A corner that is [r] in DevOS's own look, as round as you set it.
BorderRadius rounded(BuildContext context, double r) => BorderRadius.circular(LookSizes.of(context).corner(r));

/// Gaps that are [e] in DevOS's own look, as wide as you set them.
EdgeInsets spaced(BuildContext context, EdgeInsets e) => e * LookSizes.of(context).spacing;

/// The device's own text size (its accessibility setting included), times yours.
class LookTextScaler extends TextScaler {
  const LookTextScaler(this.device, this.times);
  final TextScaler device;
  final double times;

  @override
  double scale(double fontSize) => device.scale(fontSize) * times;

  @override
  double get textScaleFactor => scale(14) / 14;

  @override
  bool operator ==(Object other) => other is LookTextScaler && other.device == device && other.times == times;

  @override
  int get hashCode => Object.hash(device, times);
}

/// A text field's outline: [short] round while it is one line, and less round the taller it gets, down to [tall]
/// (asked 2026-12-31: "for bigger text areas more smaller roundedness").
class FieldBorder extends OutlineInputBorder {
  FieldBorder({super.borderSide, super.gapPadding, required this.short, required this.tall})
      : super(borderRadius: BorderRadius.circular(short));
  final double short, tall;

  /// One line at the usual text size is about 50 high; from 96 on it is a text area.
  double cornerFor(double height) => short + (tall - short) * ((height - 60) / 36).clamp(0.0, 1.0);

  OutlineInputBorder _at(Rect rect) =>
      OutlineInputBorder(borderSide: borderSide, gapPadding: gapPadding, borderRadius: BorderRadius.circular(cornerFor(rect.height)));

  @override
  Path getInnerPath(Rect rect, {TextDirection? textDirection}) => _at(rect).getInnerPath(rect, textDirection: textDirection);

  @override
  Path getOuterPath(Rect rect, {TextDirection? textDirection}) => _at(rect).getOuterPath(rect, textDirection: textDirection);

  @override
  void paintInterior(Canvas canvas, Rect rect, Paint paint, {TextDirection? textDirection}) =>
      _at(rect).paintInterior(canvas, rect, paint, textDirection: textDirection);

  @override
  void paint(Canvas canvas, Rect rect, {double? gapStart, double gapExtent = 0, double gapPercentage = 0, TextDirection? textDirection}) => _at(rect)
      .paint(canvas, rect, gapStart: gapStart, gapExtent: gapExtent, gapPercentage: gapPercentage, textDirection: textDirection);

  @override
  FieldBorder copyWith({BorderSide? borderSide, BorderRadius? borderRadius, double? gapPadding}) =>
      FieldBorder(borderSide: borderSide ?? this.borderSide, gapPadding: gapPadding ?? this.gapPadding, short: short, tall: tall);

  @override
  FieldBorder scale(double t) => FieldBorder(borderSide: borderSide.scale(t), gapPadding: gapPadding, short: short * t, tall: tall * t);

  FieldBorder _between(FieldBorder a, FieldBorder b, double t) => FieldBorder(
      borderSide: BorderSide.lerp(a.borderSide, b.borderSide, t),
      gapPadding: b.gapPadding,
      short: a.short + (b.short - a.short) * t,
      tall: a.tall + (b.tall - a.tall) * t);

  // Without these, the change to the focused outline would go through a plain one.
  @override
  ShapeBorder? lerpFrom(ShapeBorder? a, double t) => a is FieldBorder ? _between(a, this, t) : super.lerpFrom(a, t);

  @override
  ShapeBorder? lerpTo(ShapeBorder? b, double t) => b is FieldBorder ? _between(this, b, t) : super.lerpTo(b, t);

  @override
  bool operator ==(Object other) =>
      other is FieldBorder && other.borderSide == borderSide && other.gapPadding == gapPadding && other.short == short && other.tall == tall;

  @override
  int get hashCode => Object.hash(borderSide, gapPadding, short, tall);
}

ThemeData lookTheme(Look look, Brightness b) {
  final variant = switch (look.strength) {
    'muted' => DynamicSchemeVariant.neutral,
    'vivid' => DynamicSchemeVariant.vibrant,
    _ => DynamicSchemeVariant.tonalSpot,
  };
  final base = ThemeData(
    colorScheme: ColorScheme.fromSeed(seedColor: Color(look.color), brightness: b, dynamicSchemeVariant: variant),
    brightness: b,
    useMaterial3: true,
  );
  final cs = base.colorScheme;
  final sizes = LookSizes(corners: look.corners / const Look().corners, spacing: look.spacing);
  RoundedRectangleBorder r(double x) => RoundedRectangleBorder(borderRadius: BorderRadius.circular(sizes.corner(x)));
  // Pills stay pills until the corners get smaller than they come; then they square off with the rest.
  OutlinedBorder pill(double x) => sizes.corners >= 1 ? const StadiumBorder() : r(x);
  // The theme's outline wins over a `border:` given to one field, so the corners are decided here.
  FieldBorder field([BorderSide side = BorderSide.none]) => FieldBorder(short: sizes.corner(28), tall: sizes.corner(12), borderSide: side);
  final s = look.spacing;
  final usualGaps = s == 1;

  final shape = WidgetStatePropertyAll<OutlinedBorder>(pill(20));
  WidgetStateProperty<Color?> unlessOff(Color? on, Color? off) =>
      WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.disabled) ? off : on);
  final off = cs.onSurface.withValues(alpha: 0.38), offFill = cs.onSurface.withValues(alpha: 0.12);
  final filled = switch (look.buttons) {
    'soft' => ButtonStyle(
        backgroundColor: unlessOff(cs.primaryContainer, offFill),
        foregroundColor: unlessOff(cs.onPrimaryContainer, off),
        overlayColor: WidgetStatePropertyAll(cs.onPrimaryContainer.withValues(alpha: 0.1)),
      ),
    'outlined' => ButtonStyle(
        backgroundColor: const WidgetStatePropertyAll(Colors.transparent),
        foregroundColor: unlessOff(cs.primary, off),
        overlayColor: WidgetStatePropertyAll(cs.primary.withValues(alpha: 0.1)),
        side: WidgetStateProperty.resolveWith((states) => BorderSide(color: states.contains(WidgetState.disabled) ? offFill : cs.primary, width: 1.5)),
      ),
    'raised' => ButtonStyle(
        elevation: WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.disabled) ? 0 : states.contains(WidgetState.pressed) ? 2 : 5),
        shadowColor: WidgetStatePropertyAll(cs.shadow),
      ),
    _ => const ButtonStyle(),
  };

  final cardShape = r(20);
  final gap = usualGaps ? null : EdgeInsets.all(4 * s);
  final cards = switch (look.cards) {
    'flat' => CardThemeData(shape: cardShape, clipBehavior: Clip.antiAlias, margin: gap, elevation: 0, color: cs.surfaceContainerHighest),
    'outlined' => CardThemeData(
        shape: cardShape.copyWith(side: BorderSide(color: cs.outlineVariant)), clipBehavior: Clip.antiAlias, margin: gap, elevation: 0, color: cs.surface),
    'raised' => CardThemeData(shape: cardShape, clipBehavior: Clip.antiAlias, margin: gap, elevation: 6),
    _ => CardThemeData(shape: cardShape, clipBehavior: Clip.antiAlias, margin: gap),
  };

  return base.copyWith(
    extensions: [sizes],
    // The desktop app: pages fade in place (a phone-style slide looks odd in a pane beside a list).
    pageTransitionsTheme: onMac ? const PageTransitionsTheme(builders: {TargetPlatform.macOS: FadeForwardsPageTransitionsBuilder()}) : null,
    visualDensity: usualGaps
        ? null
        : VisualDensity(
            horizontal: (base.visualDensity.horizontal + (s - 1) * 4).clamp(-4.0, 4.0),
            vertical: (base.visualDensity.vertical + (s - 1) * 4).clamp(-4.0, 4.0),
          ),
    cardTheme: cards,
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      border: field(),
      enabledBorder: field(),
      disabledBorder: field(),
      focusedBorder: field(BorderSide(color: cs.primary, width: 1.5)),
      errorBorder: field(BorderSide(color: cs.error)),
      focusedErrorBorder: field(BorderSide(color: cs.error, width: 1.5)),
      contentPadding: EdgeInsets.symmetric(horizontal: 20, vertical: 14 * s),
    ),
    filledButtonTheme: FilledButtonThemeData(style: filled.copyWith(shape: shape)),
    elevatedButtonTheme: ElevatedButtonThemeData(style: ButtonStyle(shape: shape)),
    outlinedButtonTheme: OutlinedButtonThemeData(style: ButtonStyle(shape: shape)),
    textButtonTheme: TextButtonThemeData(style: ButtonStyle(shape: shape)),
    segmentedButtonTheme: SegmentedButtonThemeData(style: ButtonStyle(shape: shape)),
    listTileTheme: ListTileThemeData(shape: r(16), contentPadding: usualGaps ? null : EdgeInsetsDirectional.only(start: 16 * s, end: 24 * s)),
    dialogTheme: DialogThemeData(shape: r(28)),
    bottomSheetTheme: BottomSheetThemeData(shape: RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(sizes.corner(28))))),
    floatingActionButtonTheme: FloatingActionButtonThemeData(shape: pill(28)),
    snackBarTheme: SnackBarThemeData(behavior: SnackBarBehavior.floating, shape: r(16)),
    chipTheme: ChipThemeData(shape: pill(16)),
    popupMenuTheme: PopupMenuThemeData(shape: r(16)),
    expansionTileTheme: ExpansionTileThemeData(shape: r(16), collapsedShape: r(16)),
  );
}

/// Home's sections to show, in your order. Hidden or not, "Needs you" shows when Claude [waits] for your answer, and a
/// new DevOS to [install] is at the top (under the strip, when that comes first) until you say later.
List<String> shownSections(Look look, {bool waits = false, bool install = false}) {
  final shown = [
    for (final s in look.sections)
      if (!(s == 'glance' && onMac) && (!look.hidden.contains(s) || (s == 'needs' && waits))) s,
  ];
  if (install) {
    shown.remove('waiting');
    shown.insert(shown.firstOrNull == 'glance' ? 1 : 0, 'waiting');
  }
  return shown;
}

/// The Mac's Overview, its left side and its right, each in your order. Hidden or not, "Needs you" shows when Claude
/// [waits] for your answer.
(List<String>, List<String>) overviewSides(Look look, {bool waits = false}) {
  final shown = [for (final s in look.overview) if (!look.hidden.contains(s) || (s == 'needs' && waits)) s];
  return ([for (final s in shown) if (overviewLeft.contains(s)) s], [for (final s in shown) if (!overviewLeft.contains(s)) s]);
}
