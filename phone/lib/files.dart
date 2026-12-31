// Photos, videos and files in a message (asked 2026-12-30: "like file image or anything … I want that functionality also
// everywhere", ADR 0045). A file belongs to the words it's sent with: each is a line of its own under them, `📎 <id>/<name>`,
// which the Mac turns into the file's path there. So whatever keeps, sends or stores words takes their files along. In a box
// ([FileText]) and wherever the words are shown, that line is a small picture or the file's name instead.
import 'dart:math';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:image_picker_android/image_picker_android.dart';
import 'package:image_picker_platform_interface/image_picker_platform_interface.dart';
import 'package:path_provider/path_provider.dart';

import 'busy.dart' show busyError;
import 'look.dart';
import 'store.dart';

/// A file attached to some words. [line]: as it stands under them, with its place on the Mac once it's there.
class AttachedFile {
  const AttachedFile(this.id, this.name, this.line);
  AttachedFile.fresh(this.id, this.name) : line = '📎 $id/$name';
  final String id, name, line;

  String get _type => name.contains('.') ? name.split('.').last.toLowerCase() : '';
  /// What this app can show.
  bool get isImage => const {'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'}.contains(_type);
  bool get isVideo => const {'mp4', 'mov', 'm4v', 'webm', 'mkv', '3gp', 'avi'}.contains(_type);
  IconData get icon => isImage || const {'heic', 'heif'}.contains(_type) ? Icons.image_outlined : isVideo ? Icons.movie_outlined : _type == 'pdf' ? Icons.picture_as_pdf_outlined : Icons.insert_drive_file_outlined;
}

const _id = '[0-9a-f]{16}', _name = r'[^\s"\\/.][^\s"\\/]{0,119}';
final _line = RegExp('^[ \\t]*📎 (?:/.*/)?($_id)/($_name)(?: \\(.*\\))?\$');
final _unsent = RegExp('📎 ($_id)/($_name)');

/// Some words, and the files under them.
({String words, List<AttachedFile> files}) splitFiles(String text) {
  if (!text.contains('📎 ')) return (words: text, files: const []);
  final words = <String>[], files = <AttachedFile>[];
  for (final l in text.split('\n')) {
    final m = _line.firstMatch(l);
    m == null ? words.add(l) : files.add(AttachedFile(m[1]!, m[2]!, l.trim()));
  }
  return (words: files.isEmpty ? text : words.join('\n').trim(), files: files);
}

String joinFiles(String words, List<AttachedFile> files) =>
    files.isEmpty ? words : [if (words.trim().isNotEmpty) words.trimRight(), files.map((f) => f.line).join('\n')].join('\n\n');

/// Words as one text, each file by its name only: for a list, a title, a line of a log.
String plainFiles(String text) {
  final s = splitFiles(text);
  return s.files.isEmpty ? text : joinFiles(s.words, [for (final f in s.files) AttachedFile(f.id, f.name, '📎 ${f.name}')]);
}

/// The files a message still names by their place on this phone: they go to the Mac before it does.
List<AttachedFile> filesToBring(String message) => {for (final m in _unsent.allMatches(message)) m[1]!: AttachedFile.fresh(m[1]!, m[2]!)}.values.toList();

/// Answers picked from a list and what stands in the box beside them: your own words win over a pick, files go with either.
String? answerWith(String picked, String box) {
  final own = splitFiles(box);
  if (own.words.trim().isNotEmpty || picked.isEmpty) return box.trim().isEmpty ? null : box.trim();
  return joinFiles(picked, own.files);
}

/// A name that can stand in a line: no spaces or slashes, and not too long.
String fileName(String name) {
  var n = name.split('/').last.replaceAll(RegExp(r'[\s"\\/:()\[\]]+'), '-').replaceAll(RegExp(r'^[-.]+'), '');
  if (n.isEmpty) n = 'file';
  if (n.length <= 80) return n;
  final dot = n.lastIndexOf('.'), end = dot > 0 && n.length - dot <= 10 ? n.substring(dot) : '';
  return '${n.substring(0, 80 - end.length)}$end';
}

String newFileId() {
  final r = Random.secure();
  return [for (var i = 0; i < 8; i++) r.nextInt(256).toRadixString(16).padLeft(2, '0')].join();
}

/// A writing box that also holds files: [text] is the words, [all] both.
class FileText extends TextEditingController {
  FileText({String all = ''}) : _files = [...splitFiles(all).files], super(text: splitFiles(all).words);
  List<AttachedFile> _files;
  List<AttachedFile> get files => List.unmodifiable(_files);

  String get all => joinFiles(text, _files);
  set all(String v) {
    final s = splitFiles(v);
    _files = [...s.files];
    s.words == text ? notifyListeners() : text = s.words;
  }

  void attach(AttachedFile f) {
    _files.add(f);
    notifyListeners();
  }

  void detach(AttachedFile f) {
    _files.remove(f);
    notifyListeners();
  }
}

/// What you pick from: a test gives its own.
Future<List<({String path, String name})>> Function({required bool media}) pickFiles = _pick;
Future<List<({String path, String name})>> _pick({required bool media}) async {
  // Android's photo gallery; without this it opens a list of files.
  final android = ImagePickerPlatform.instance;
  if (android is ImagePickerAndroid) android.useAndroidPhotoPicker = true;
  return media
      ? [for (final x in await ImagePicker().pickMultipleMedia()) (path: x.path, name: x.name)]
      : [for (final x in await FilePicker.pickFiles()) if (x.path != null) (path: x.path!, name: x.name)];
}

/// The paperclip in a writing box.
class AttachButton extends StatefulWidget {
  const AttachButton({super.key, required this.store, required this.box, this.enabled = true});
  final Store store;
  final FileText box;
  final bool enabled;

  @override
  State<AttachButton> createState() => _AttachButtonState();
}

class _AttachButtonState extends State<AttachButton> {
  bool _busy = false;

  Future<void> _go() async {
    final m = ScaffoldMessenger.maybeOf(context), box = widget.box, store = widget.store;
    final media = onMac ? false : await showModalBottomSheet<bool>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(leading: const Icon(Icons.photo_library_outlined), title: const Text('Photos and videos'), onTap: () => Navigator.pop(ctx, true)),
          ListTile(leading: const Icon(Icons.insert_drive_file_outlined), title: const Text('Files'), onTap: () => Navigator.pop(ctx, false)),
        ]),
      ),
    );
    if (media == null || !mounted) return;
    setState(() => _busy = true);
    // Not knowing it only means a picked photo is copied, not moved.
    final temporary = await getTemporaryDirectory().then<String?>((d) => d.path, onError: (_) => null);
    try {
      for (final p in await pickFiles(media: media)) {
        final f = await store.keeper.takeFile(p.path, p.name, temporary: temporary);
        if (mounted && identical(widget.box, box)) {
          box.attach(f);
        } else {
          m?.showSnackBar(SnackBar(content: Text('"${f.name}" was not attached: the box was closed.')));
        }
      }
    } catch (e) {
      m?.showSnackBar(SnackBar(content: Text(busyError(e, "Couldn't attach it"))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => IconButton(
        tooltip: 'Attach photos or files',
        visualDensity: VisualDensity.compact,
        onPressed: _busy || !widget.enabled ? null : _go,
        icon: _busy ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.attach_file, size: 22),
      );
}

/// Around a writing box: what's attached to it shows above it, each with a × to take it off.
class WithFiles extends StatelessWidget {
  const WithFiles({super.key, required this.store, required this.box, required this.child});
  final Store store;
  final FileText box;
  final Widget child;

  @override
  Widget build(BuildContext context) => Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        ListenableBuilder(
          listenable: box,
          builder: (context, _) => box.files.isEmpty
              ? const SizedBox.shrink()
              : Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: SingleChildScrollView(   // one row, however many: the page keeps its room
                    scrollDirection: Axis.horizontal,
                    child: Row(children: [for (final f in box.files) Padding(padding: const EdgeInsets.only(right: 8), child: FileTile(store: store, file: f, onRemove: () => box.detach(f)))]),
                  ),
                ),
        ),
        child,
      ]);
}

/// The files that came with some words you sent; nothing when there are none.
class FilesOf extends StatelessWidget {
  const FilesOf({super.key, required this.store, required this.text});
  final Store store;
  final String text;

  @override
  Widget build(BuildContext context) {
    final files = splitFiles(text).files;
    if (files.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Wrap(spacing: 8, runSpacing: 8, children: [for (final f in files) FileTile(store: store, file: f, size: 96)]),
    );
  }
}

/// One file: a picture shows itself (a tap fills the screen), anything else its name.
class FileTile extends StatelessWidget {
  const FileTile({super.key, required this.store, required this.file, this.onRemove, this.size = 56});
  final Store store;
  final AttachedFile file;
  final VoidCallback? onRemove;
  final double size;

  /// Still on this phone, or else from the Mac.
  Widget _picture(BuildContext context, {BoxFit fit = BoxFit.cover, int? cache}) {
    final here = store.keeper.fileOf(file), there = store.fileOnMac(file);
    Widget none(BuildContext c, Object _, StackTrace? _) => Center(child: Icon(Icons.broken_image_outlined, color: Theme.of(c).colorScheme.outline));
    if (here != null) return Image.file(here, fit: fit, cacheWidth: cache, errorBuilder: none);
    if (there == null) return Builder(builder: (c) => none(c, '', null));
    return Image.network(there.url, headers: there.headers, fit: fit, cacheWidth: cache, errorBuilder: none);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), radius = rounded(context, 10);
    final Widget tile = file.isImage
        ? Semantics(
            label: file.name,
            image: true,
            button: true,
            child: InkWell(
              onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(fullscreenDialog: true, builder: (_) => _PictureScreen(name: file.name, picture: _picture(context, fit: BoxFit.contain)))),
              child: ClipRRect(borderRadius: radius, child: SizedBox(width: size, height: size, child: _picture(context, cache: 400))),
            ),
          )
        : Container(
            height: 44,
            constraints: const BoxConstraints(maxWidth: 220),
            padding: const EdgeInsets.symmetric(horizontal: 10),
            decoration: BoxDecoration(color: theme.colorScheme.surfaceContainerHighest, borderRadius: radius),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(file.icon, size: 20, color: theme.colorScheme.onSurfaceVariant),
              const SizedBox(width: 6),
              Flexible(child: Text(file.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.textTheme.bodySmall)),
            ]),
          );
    if (onRemove == null) return tile;
    return Row(mainAxisSize: MainAxisSize.min, children: [
      tile,
      IconButton(tooltip: 'Remove ${file.name}', visualDensity: VisualDensity.compact, iconSize: 18, onPressed: onRemove, icon: const Icon(Icons.close)),
    ]);
  }
}

class _PictureScreen extends StatelessWidget {
  const _PictureScreen({required this.name, required this.picture});
  final String name;
  final Widget picture;

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(backgroundColor: Colors.black, foregroundColor: Colors.white, title: Text(name, style: const TextStyle(fontSize: 14))),
        body: SizedBox.expand(child: InteractiveViewer(maxScale: 8, child: picture)),
      );
}
