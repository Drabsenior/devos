// Voice notes still on this phone (2026-12-18): recorded while the Mac couldn't be reached. Each keeps its recording,
// and the words the phone made of it (corrected by you) when the speech model is here. They go to the Mac by themselves
// when it answers; nothing is lost or sent twice (the Mac knows each one by its id).
import 'package:flutter/material.dart';

import 'busy.dart';
import 'store.dart';

class PhoneNotesScreen extends StatefulWidget {
  const PhoneNotesScreen({super.key, required this.store});
  final Store store;
  @override
  State<PhoneNotesScreen> createState() => _PhoneNotesScreenState();
}

class _PhoneNotesScreenState extends State<PhoneNotesScreen> {
  List<Json>? _notes;
  final Set<String> _working = {};
  Store get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.addListener(_load);
    _load();
  }

  @override
  void dispose() {
    store.removeListener(_load);
    super.dispose();
  }

  Future<void> _load() async {
    final n = await store.phoneNotes();
    if (mounted) setState(() => _notes = n);
  }

  Future<void> _transcribe(String cid) async {
    setState(() => _working.add(cid));
    try {
      final words = await store.transcribeHere(cid);
      if (!mounted) return;
      await _edit(cid, words);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _working.remove(cid));
    }
  }

  Future<void> _edit(String cid, String text) async {
    final c = TextEditingController(text: text);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('What you said'),
        content: TextField(controller: c, minLines: 3, maxLines: 10, autofocus: true, decoration: const InputDecoration(border: OutlineInputBorder())),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Save')),
        ],
      ),
    );
    if (ok == true && c.text.trim().isNotEmpty) await store.setPhoneText(cid, c.text, edited: c.text.trim() != text.trim());
    c.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) => Scaffold(
        appBar: AppBar(title: const Text('Notes on this phone')),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          Text(
            store.live
                ? 'Your Mac is reachable: these are on their way.'
                : "Your Mac can't be reached. These wait here and go to it by themselves when it answers.",
            style: theme.textTheme.bodyMedium,
          ),
          const SizedBox(height: 8),
          if (store.live && (_notes?.isNotEmpty ?? false))
            Align(alignment: Alignment.centerLeft, child: BusyButton.tonal(onPressed: store.flushVoice, icon: Icons.cloud_upload_outlined, label: const Text('Send now'))),
          const SizedBox(height: 8),
          if (_notes == null)
            const Center(child: CircularProgressIndicator())
          else if (_notes!.isEmpty)
            const Padding(padding: EdgeInsets.symmetric(vertical: 24), child: Text('Nothing waiting: the Mac has every note.'))
          else
            for (final n in _notes!)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    Text(_when(n['at'] as String), style: theme.textTheme.labelMedium),
                    const SizedBox(height: 6),
                    Text(n['text'] as String? ?? 'Not turned into words yet: the Mac will, or the phone can now.',
                        style: n['text'] == null ? theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.outline) : theme.textTheme.bodyLarge),
                    const SizedBox(height: 8),
                    Wrap(spacing: 8, children: [
                      if (n['for_note'] != true)
                        Padding(padding: const EdgeInsets.all(8), child: Text('For an activity: the Mac turns it into words', style: theme.textTheme.bodySmall)),
                      if (n['for_note'] == true && n['text'] != null) TextButton.icon(onPressed: () => _edit(n['cid'] as String, n['text'] as String), icon: const Icon(Icons.edit, size: 18), label: const Text('Correct')),
                      if (n['for_note'] == true && n['text'] == null && store.speechReady)
                        _working.contains(n['cid'])
                            ? const Padding(padding: EdgeInsets.all(8), child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)))
                            : TextButton.icon(onPressed: () => _transcribe(n['cid'] as String), icon: const Icon(Icons.text_fields, size: 18), label: const Text('Turn into words here')),
                      TextButton.icon(
                        onPressed: () async {
                          final ok = await showDialog<bool>(
                            context: context,
                            builder: (ctx) => AlertDialog(
                              title: const Text('Delete this note?'),
                              content: const Text('Its recording and words are removed from the phone. The Mac never gets it.'),
                              actions: [
                                TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
                                FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Delete')),
                              ],
                            ),
                          );
                          if (ok == true) await store.deletePhoneNote(n['cid'] as String);
                        },
                        icon: const Icon(Icons.delete_outline, size: 18),
                        label: const Text('Delete'),
                      ),
                    ]),
                  ]),
                ),
              ),
          const Divider(height: 32),
          Text('Speech on this phone', style: theme.textTheme.titleSmall),
          const SizedBox(height: 4),
          Text(
            store.speechReady
                ? 'Ready: when the Mac is out of reach, a note is turned into words here, for you to correct. (Whisper, small model, on the phone.)'
                : 'Get the speech model (about 60 MB, sent by your Mac) to read and correct notes right away when the Mac is out of reach.',
            style: theme.textTheme.bodySmall,
          ),
          const SizedBox(height: 8),
          if (store.speechDownload != null)
            LinearProgressIndicator(value: store.speechDownload)
          else if (!store.speechReady)
            Align(
              alignment: Alignment.centerLeft,
              child: BusyButton.tonal(onPressed: store.live ? store.downloadSpeech : null, icon: Icons.download, label: Text(store.live ? 'Get it from the Mac' : 'Needs the Mac')),
            )
          else
            Align(alignment: Alignment.centerLeft, child: TextButton(onPressed: store.removeSpeech, child: const Text('Remove it from the phone'))),
          if (store.speechError != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(store.speechError!, style: TextStyle(color: theme.colorScheme.error))),
        ]),
      ),
    );
  }

  String _when(String iso) {
    final t = DateTime.parse(iso).toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${t.year}-${two(t.month)}-${two(t.day)} ${two(t.hour)}:${two(t.minute)}';
  }
}
