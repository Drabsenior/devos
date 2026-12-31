// Every mic's voice memo, kept apart from its box (asked 2026-12-29: keep recording in the background while going
// through other pages, as Siri and ChatGPT do): on the phone, leaving the box leaves it recording, with a glow around the
// screen and a small pill on every page that stops it or opens it again.
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show MethodChannel;

import 'kept.dart';
import 'live_memo.dart';
import 'memo.dart';
import 'store.dart';

/// Leaving a box keeps its mic on: on the phone. (The tests run on a Mac and turn it on.)
bool keepsTalking = !onMac;

/// The recorder you see outside DevOS on Android (MemoNotice.kt): a notification with the time, what it's for, and Stop.
const memoNotice = MethodChannel('devos/memo');

/// A finished memo: the Mac's inbox item when it has all of it, or what waits on this phone. [cut]: its end didn't fit on a
/// full phone, and the Mac doesn't have it either.
typedef Heard = ({String? id, Kept? kept, bool cut});

class Talking extends ChangeNotifier {
  Talking(this.store);
  final Store store;
  LiveMemo? _live;       // the + box's: it streams, so its words show as you talk
  MemoRecorder? _memo;   // any other box's: recorded to a file, handed to the box when stopped
  Future<void> Function(String path, bool cut)? _done;
  Timer? _tick, _meter;
  Future<Heard>? _ended;
  bool _starting = false;
  int _docks = 0;
  String? _owner, _label;
  final _shown = <String?>[];
  final _hearing = <String>{};
  final _boxes = <String, DraftText>{};
  final _loud = ValueNotifier<List<double>>(const []);

  /// When the recording began; null: nothing is recording.
  DateTime? since;
  bool get recording => since != null;
  /// The + box's memo stopped, and no box has taken it yet.
  bool get ended => _ended != null;
  /// Which box is recording; null: the + box.
  String? get owner => _owner;
  /// What it is for, in words.
  String get label => _owner == null ? 'A new note' : _label!;
  bool recordingFor(String? key) => recording && _owner == key;
  /// That box's memo is being turned into words or sent.
  bool hearing(String key) => _hearing.contains(key);
  /// The box that is recording is on screen, so the pill stays away.
  bool get onScreen => _shown.contains(_owner);
  /// The page on top has a place for the pill.
  bool get onPage => _docks > 0;
  ValueListenable<List<double>> get levels => _live?.levels ?? _loud;
  Duration get length => since == null ? Duration.zero : DateTime.now().difference(since!);
  String get clock => '${length.inMinutes}:${(length.inSeconds % 60).toString().padLeft(2, '0')}';
  /// What it heard so far, as the Mac turns it into words (the + box's only).
  String get words => (store.inbox[_live?.id]?['text'] as String?) ?? '';

  /// A box came on screen, or left it.
  void shown(String? key, bool on) {
    on ? _shown.add(key) : _shown.remove(key);
    notifyListeners();
  }

  void docked(bool on) {
    _docks += on ? 1 : -1;
    notifyListeners();
  }

  /// The box words can go into while it's open.
  void attach(String key, DraftText box) => _boxes[key] = box;
  DraftText? boxFor(String key) => _boxes[key];
  void detach(String key, DraftText box) {
    if (identical(_boxes[key], box)) _boxes.remove(key);
  }

  static const _noMic = 'DevOS needs the microphone. Allow it in Settings → Apps → DevOS.';
  static const _busy = 'A voice memo is already recording. Stop that one first.';

  /// The + box's memo.
  Future<void> start() async {
    if (_starting || recordingFor(null)) return;
    if (recording) throw Exception(_busy);
    _starting = true;
    final live = LiveMemo(store);   // it streams while you talk: the words come as you go
    try {
      if (!await live.hasPermission()) throw Exception(_noMic);
      await live.start();
    } catch (_) {
      live.dispose();
      rethrow;
    } finally {
      _starting = false;
    }
    _live = live;
    _owner = null;
    _began();
  }

  /// A memo for the box [key]. [done] gets the recording once it's stopped, wherever you are by then, and whether its end is
  /// missing (a full phone).
  Future<void> record(String key, {required String label, required Future<void> Function(String path, bool cut) done}) async {
    if (_starting) return;
    if (recording) throw Exception(_busy);
    _starting = true;
    final memo = MemoRecorder(store);
    try {
      if (!await memo.hasPermission()) throw Exception(_noMic);
      await memo.start();
    } catch (_) {
      memo.dispose();
      rethrow;
    } finally {
      _starting = false;
    }
    _memo = memo;
    _live = null;
    _owner = key;
    _label = label;
    _done = done;
    _loud.value = const [];
    _meter = Timer.periodic(const Duration(milliseconds: 120), (_) async {
      try {
        final v = await memo.loudness();
        if (_memo != memo) return;
        final all = [..._loud.value, v];
        _loud.value = all.sublist(all.length > 80 ? all.length - 80 : 0);
      } catch (_) {}   // no meter: it records all the same
    });
    _began();
  }

  void _began() {
    since = DateTime.now();
    _tick = Timer.periodic(const Duration(seconds: 1), (t) {
      if (length >= kMaxMemo) return stop();
      // The recording service puts up its plain notification a moment after the start: ours goes over it.
      if (t.tick == 1 || t.tick == 3) _notice();
      notifyListeners();
    });
    notifyListeners();
  }

  void _notice() {
    if (onMac || since == null) return;
    memoNotice.invokeMethod<void>('show', {'label': label, 'since': since!.millisecondsSinceEpoch}).ignore();
  }

  /// Stop or a tap on that notification brings DevOS to the front; [open] shows the memo there.
  void listenOutside(VoidCallback open) => memoNotice.setMethodCallHandler((call) async {
        final plus = _owner == null, shown = onScreen;
        if (call.method == 'stop' && recording) {
          stop();
          if (plus && !shown) open();   // to say what it becomes, as with the pill's Stop; its own sheet, still open, does it itself
        } else if (call.method == 'open' && (recording || ended) && !onScreen) {
          open();
        }
      });

  void _quietDown() {
    if (!onMac) memoNotice.invokeMethod<void>('hide').ignore();
    _tick?.cancel();
    _meter?.cancel();
    since = null;
  }

  /// Stop. The + box's memo then waits for a box to [take] it; any other goes to its box.
  void stop() {
    if (since == null) return;
    _quietDown();
    final live = _live;
    if (live != null) {
      _ended = live.stop().whenComplete(live.dispose)..ignore();   // its error goes to whoever takes it
      notifyListeners();
      return;
    }
    final memo = _memo!, key = _owner!, done = _done!;
    _memo = null;
    _owner = null;
    _hearing.add(key);
    notifyListeners();
    () async {
      try {
        final path = await memo.stop();
        if (path != null) await done(path, memo.cut);
      } catch (_) {   // the recording is on the phone either way
      } finally {
        memo.dispose().ignore();
        _hearing.remove(key);
        notifyListeners();
      }
    }();
  }

  Future<Heard>? take() {
    final e = _ended;
    if (e == null) return null;
    _ended = null;
    _live = null;
    notifyListeners();
    return e;
  }

  /// Throw it away: only when you say so.
  Future<void> cancel() async {
    if (since == null) return;
    _quietDown();
    final live = _live, memo = _memo;
    _live = null;
    _memo = null;
    _owner = null;
    notifyListeners();
    if (live != null) await live.cancel().whenComplete(live.dispose);
    if (memo != null) await memo.cancel().whenComplete(memo.dispose);
  }

  /// A memo meant as words in the box [key]: into the box on screen, or kept for when it's opened ([elsewhere]). The
  /// recording stays with that box until the Mac has the words (kept.dart).
  Future<({String? error, bool elsewhere})> intoBox(String key, String path, {String original = '', bool cut = false}) async {
    DraftText? closed;
    final error = await dictate(store, path, () => _boxes[key] ?? (closed = store.draftText(key, original: original)), cut: cut);
    closed?.dispose();
    return (error: error, elsewhere: closed != null);
  }
}

/// Around a box with a mic: while it's on top, the pill stays away from its own recording.
class MicShown extends StatefulWidget {
  const MicShown({super.key, required this.talk, required this.owner, required this.child});
  final Talking talk;
  final String? owner;
  final Widget child;

  @override
  State<MicShown> createState() => _MicShownState();
}

class _MicShownState extends State<MicShown> {
  String? _key;
  bool _on = false;

  void _show(bool on) {
    final key = widget.owner, was = _key, wasOn = _on, talk = widget.talk;
    if (on == wasOn && (!on || key == was)) return;
    _on = on;
    _key = key;
    scheduleMicrotask(() {   // after this frame: the pill redraws
      if (wasOn) talk.shown(was, false);
      if (on) talk.shown(key, true);
    });
  }

  @override
  void dispose() {
    _show(false);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    _show(ModalRoute.isCurrentOf(context) ?? true);
    return widget.child;
  }
}

/// For [ContinueByVoice] on a box with files: what you say becomes words in that box, or is kept for when it's opened again.
Future<void> Function(String path, bool cut) sayInto(Store store, String key, DraftText? Function() box, ScaffoldMessengerState? messenger) => (path, cut) async {
      DraftText? closed;
      final error = await dictate(store, path, () => box() ?? (closed = store.draftText(key)), cut: cut);
      final say = error ?? (closed == null ? null : 'What you said is in the box, with your files.');
      closed?.dispose();
      if (say != null && (messenger?.mounted ?? false)) messenger!.showSnackBar(SnackBar(content: Text(say)));
    };

/// "Continue by voice", under a note already made (asked 2026-12-30): what you say next goes into it.
class ContinueByVoice extends StatelessWidget {
  const ContinueByVoice({super.key, required this.talk, required this.owner, required this.heard, required this.onError, this.label = 'Continue by voice'});
  final Talking talk;
  /// Which note's mic this is.
  final String owner;
  /// Gets the recording once it's stopped, wherever you are by then.
  final Future<void> Function(String path, bool cut) heard;
  final void Function(String message) onError;
  final String label;

  Future<void> _record() async {
    try {
      await talk.record(owner, label: 'More of your note', done: heard);
    } catch (e) {
      onError('$e'.replaceFirst('Exception: ', ''));
    }
  }

  @override
  Widget build(BuildContext context) => MicShown(
        talk: talk,
        owner: owner,
        child: ListenableBuilder(
          listenable: talk,
          builder: (context, _) {
            final theme = Theme.of(context);
            if (talk.recordingFor(owner)) {
              return Row(children: [
                Icon(Icons.fiber_manual_record, color: Colors.red.shade400, size: 14),
                const SizedBox(width: 8),
                Text(talk.clock),
                const SizedBox(width: 10),
                Expanded(child: Wave(levels: talk.levels, color: theme.colorScheme.primary)),
                TextButton(onPressed: talk.cancel, child: const Text('Cancel')),
                FilledButton.tonalIcon(onPressed: talk.stop, icon: const Icon(Icons.stop_rounded), label: const Text('Done')),
              ]);
            }
            if (talk.hearing(owner)) {
              return Row(children: [
                const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
                const SizedBox(width: 8),
                Text('Adding what you said…', style: theme.textTheme.bodySmall),
              ]);
            }
            return Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(onPressed: _record, icon: const Icon(Icons.mic_none), label: Text(label)),
            );
          },
        ),
      );
}

/// A sheet while it records: what it's for, the sound, [below] it, and three round buttons.
class ListeningView extends StatelessWidget {
  const ListeningView({super.key, required this.talk, required this.onCancel, required this.onDone, this.onMinimize, this.below});
  final Talking talk;
  final VoidCallback onCancel, onDone;
  final VoidCallback? onMinimize;
  final Widget? below;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), scheme = theme.colorScheme;
    Widget action(String label, IconData icon, VoidCallback onTap, {bool main = false, String? tooltip}) {
      final size = main ? 72.0 : 52.0;
      final button = InkResponse(
        onTap: onTap,
        radius: 48,
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          SizedBox(
            height: 72,
            child: Center(
              child: Container(
                width: size,
                height: size,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: main ? scheme.primary : scheme.surfaceContainerHighest,
                  boxShadow: main ? [BoxShadow(color: scheme.primary.withValues(alpha: 0.35), blurRadius: 18)] : null,
                ),
                child: Icon(icon, size: main ? 38 : 24, color: main ? scheme.onPrimary : scheme.onSurface),
              ),
            ),
          ),
          const SizedBox(height: 6),
          Text(label, style: theme.textTheme.labelMedium?.copyWith(color: scheme.onSurfaceVariant)),
        ]),
      );
      return Expanded(child: tooltip == null ? button : Tooltip(message: tooltip, child: button));
    }

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
      child: SafeArea(
        top: false,
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            Icon(Icons.circle, size: 10, color: Colors.red.shade400),
            const SizedBox(width: 8),
            Text('Listening  ${talk.clock}', style: theme.textTheme.titleMedium),
          ]),
          const SizedBox(height: 16),
          Padding(padding: const EdgeInsets.symmetric(horizontal: 8), child: Wave(levels: talk.levels, color: scheme.primary, height: 56)),
          ?below,
          const SizedBox(height: 20),
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            action('Cancel', Icons.close_rounded, onCancel),
            action('Done', Icons.stop_rounded, onDone, main: true, tooltip: 'Stop'),
            onMinimize == null ? const Spacer() : action('Minimize', Icons.keyboard_arrow_down_rounded, onMinimize!),
          ]),
        ]),
      ),
    );
  }
}

/// The pill's sheet for a memo that belongs to a box on some page: the same from anywhere.
Future<void> showListening(BuildContext context, Talking talk) {
  final key = talk.owner;
  var closing = false;
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (ctx) => MicShown(
      talk: talk,
      owner: key,
      child: ListenableBuilder(
        listenable: talk,
        builder: (ctx, _) {
          if (!talk.recordingFor(key)) {   // stopped here, or at the time limit
            if (!closing) {
              closing = true;
              final route = ModalRoute.of(ctx);
              WidgetsBinding.instance.addPostFrameCallback((_) {
                if (route != null && route.isActive) route.navigator?.removeRoute(route);
              });
            }
            return const SizedBox(height: 80);
          }
          return ListeningView(
            talk: talk,
            onCancel: talk.cancel,
            onDone: talk.stop,
            onMinimize: () => Navigator.pop(ctx),
            below: Padding(padding: const EdgeInsets.only(top: 12), child: Text('For: ${talk.label}', style: Theme.of(ctx).textTheme.bodySmall)),
          );
        },
      ),
    ),
  );
}

/// A soft coloured glow around the screen while the mic is on, brighter as you speak: seen from any page.
class Glow extends StatefulWidget {
  const Glow({super.key, required this.levels});
  final ValueListenable<List<double>> levels;

  @override
  State<Glow> createState() => _GlowState();
}

class _GlowState extends State<Glow> with SingleTickerProviderStateMixin {
  late final _turn = AnimationController(vsync: this, duration: const Duration(seconds: 4))..repeat();

  @override
  void dispose() {
    _turn.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => IgnorePointer(
        child: ExcludeSemantics(
          child: RepaintBoundary(child: CustomPaint(size: Size.infinite, painter: _Edge(_turn, widget.levels))),
        ),
      );
}

class _Edge extends CustomPainter {
  _Edge(this.turn, this.levels) : super(repaint: turn);
  final Animation<double> turn;
  final ValueListenable<List<double>> levels;

  @override
  void paint(Canvas canvas, Size size) {
    final heard = levels.value;
    var loud = 0.0;
    for (var i = heard.length > 3 ? heard.length - 3 : 0; i < heard.length; i++) {
      if (heard[i] > loud) loud = heard[i];
    }
    final all = Offset.zero & size;
    final edge = RRect.fromRectAndRadius(all, const Radius.circular(36));
    final shader = SweepGradient(
      colors: const [Color(0xFF2DD4BF), Color(0xFF60A5FA), Color(0xFFA78BFA), Color(0xFFF472B6), Color(0xFF2DD4BF)],
      transform: GradientRotation(turn.value * 6.283185),
    ).createShader(all);
    canvas.drawRRect(
        edge,
        Paint()
          ..shader = shader
          ..style = PaintingStyle.stroke
          ..strokeWidth = 14 + 26 * loud
          ..maskFilter = MaskFilter.blur(BlurStyle.normal, 10 + 12 * loud));
    canvas.drawRRect(
        edge.deflate(1.5),
        Paint()
          ..shader = shader
          ..style = PaintingStyle.stroke
          ..strokeWidth = 3);
  }

  @override
  bool shouldRepaint(_Edge old) => old.levels != levels;
}

/// The sound as it comes in: rounded bars, the newest at the right.
class Wave extends StatelessWidget {
  const Wave({super.key, required this.levels, required this.color, this.height = 24});
  final ValueListenable<List<double>> levels;
  final Color color;
  final double height;

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
        child: CustomPaint(size: Size(double.infinity, height), painter: _Bars(levels, color)),
      );
}

class _Bars extends CustomPainter {
  _Bars(this.levels, this.color) : super(repaint: levels);
  final ValueListenable<List<double>> levels;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    const bar = 3.0, step = 6.0;
    final heard = levels.value, fit = (size.width / step).floor();
    final paint = Paint()
      ..strokeWidth = bar
      ..strokeCap = StrokeCap.round;
    for (var i = 0; i < fit; i++) {
      final at = heard.length - fit + i, v = at < 0 ? 0.0 : heard[at];
      final x = i * step + bar / 2, half = (v * (size.height - bar)) / 2;
      paint.color = color.withValues(alpha: at < 0 ? 0.25 : 0.45 + 0.55 * (i / fit));
      canvas.drawLine(Offset(x, size.height / 2 - half), Offset(x, size.height / 2 + half), paint);
    }
  }

  @override
  bool shouldRepaint(_Bars old) => old.levels != levels || old.color != color;
}

/// The pill, while a memo records or waits to be looked at and its box isn't on screen: the time, the sound and a round
/// Stop. A tap anywhere else opens it.
class TalkingCard extends StatefulWidget {
  const TalkingCard({super.key, required this.talk, required this.open, this.docked = false});
  final Talking talk;
  /// Open the memo again.
  final VoidCallback open;
  /// Part of a page (above the phone's tabs). While that page is on top, [TalkingBar] leaves the card to it.
  final bool docked;

  /// Whether there is anything to show.
  static bool wanted(Talking talk) => !talk.onScreen && (talk.recording || talk.ended);

  @override
  State<TalkingCard> createState() => _TalkingCardState();
}

class _TalkingCardState extends State<TalkingCard> {
  bool _holds = false;

  void _hold(bool on) {
    if (on == _holds) return;
    _holds = on;
    final talk = widget.talk;
    scheduleMicrotask(() => talk.docked(on));   // after this frame: the other card redraws
  }

  @override
  void dispose() {
    _hold(false);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (widget.docked) _hold(ModalRoute.isCurrentOf(context) ?? true);
    final talk = widget.talk;
    return ListenableBuilder(
      listenable: Listenable.merge([talk, talk.store]),
      builder: (context, _) {
        // A page's own card gives way to the app's while something covers that page.
        if (!TalkingCard.wanted(talk) || widget.docked && !_holds) return const SizedBox.shrink();
        return _card(context);
      },
    );
  }

  Widget _card(BuildContext context) {
    final talk = widget.talk, theme = Theme.of(context), scheme = theme.colorScheme;
    final rec = talk.recording;
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 6, 12, 8),
      child: Center(
        heightFactor: 1,
        child: Material(
          key: const ValueKey('talk-pill'),
          color: scheme.surfaceContainerHigh,
          elevation: 6,
          shape: StadiumBorder(side: BorderSide(color: scheme.primary.withValues(alpha: 0.35))),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: widget.open,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(18, 6, 6, 6),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                if (rec) ...[
                  Icon(Icons.circle, size: 9, color: Colors.red.shade400),
                  const SizedBox(width: 8),
                  Text(talk.clock, style: theme.textTheme.titleSmall?.copyWith(fontFeatures: const [FontFeature.tabularFigures()])),
                  const SizedBox(width: 12),
                  SizedBox(width: 72, child: Wave(levels: talk.levels, color: scheme.primary, height: 22)),
                ] else
                  Text('Memo ready', style: theme.textTheme.titleSmall),
                const SizedBox(width: 12),
                // No tooltip: nothing above the pages can show one.
                Semantics(
                  button: true,
                  label: rec ? 'Stop' : 'Open',
                  child: Material(
                    key: const ValueKey('talk-stop'),
                    color: scheme.primary,
                    shape: const CircleBorder(),
                    clipBehavior: Clip.antiAlias,
                    child: InkWell(
                      onTap: () {
                        final plus = talk.owner == null;
                        talk.stop();
                        if (plus) widget.open();   // to say what it becomes
                      },
                      child: SizedBox.square(dimension: 44, child: Icon(rec ? Icons.stop_rounded : Icons.arrow_upward_rounded, color: scheme.onPrimary, size: 26)),
                    ),
                  ),
                ),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

/// The glow, and the pill on every other page, at the bottom (above the keyboard). It takes its own room, so it covers nothing.
class TalkingBar extends StatelessWidget {
  const TalkingBar({super.key, required this.talk, required this.open, required this.child});
  final Talking talk;
  final VoidCallback open;
  final Widget child;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: talk,
        child: child,
        builder: (context, child) {
          final show = TalkingCard.wanted(talk) && !talk.onPage;
          final keyboard = show ? MediaQuery.viewInsetsOf(context).bottom : 0.0;
          final page = Material(
            color: Theme.of(context).colorScheme.surface,
            child: Padding(
              padding: EdgeInsets.only(bottom: keyboard),
              child: Column(children: [
                // A node of its own: a page's barrier otherwise hides the card from screen readers.
                Expanded(
                  child: Semantics(
                    container: true,
                    child: MediaQuery.removePadding(
                      context: context,
                      removeBottom: show,
                      child: Builder(builder: (context) => MediaQuery.removeViewInsets(context: context, removeBottom: show, child: child!)),
                    ),
                  ),
                ),
                show ? SafeArea(top: false, child: TalkingCard(talk: talk, open: open)) : const SizedBox.shrink(),
              ]),
            ),
          );
          return Stack(fit: StackFit.expand, children: [
            page,
            talk.recording ? Positioned.fill(child: Glow(levels: talk.levels)) : const SizedBox.shrink(),
          ]);
        },
      );
}
