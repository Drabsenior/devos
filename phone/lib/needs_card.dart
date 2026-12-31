// What Claude asked you for while it works (companion/src/needs.ts): something only you can do, a value for the
// project's .env, or a short answer. Do it while the code is being written; your answer reaches Claude at its next step.
// An answer that can be chosen has buttons, with the box for your own words under them (ADR 0040).
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import 'busy.dart';
import 'choices.dart';
import 'phone_notes.dart' show WaitingLines;
import 'send_key.dart';
import 'files.dart';
import 'store.dart';

/// Typing in a card scrolls its buttons into view too, not only the line you're on: send without closing the keyboard.
const kAnswerScrollPadding = EdgeInsets.fromLTRB(20, 20, 20, 96);

class NeedCard extends StatefulWidget {
  const NeedCard({super.key, required this.store, required this.need, this.header});
  final Store store;
  final Json need;
  /// Replaces the "Claude needs you" line (Home says which project, and opens the task).
  final Widget? header;

  @override
  State<NeedCard> createState() => _NeedCardState();
}

class _NeedCardState extends State<NeedCard> with AutomaticKeepAliveClientMixin {
  // Kept while scrolled away (Home's list), with what you've typed so far.
  @override
  bool get wantKeepAlive => n['status'] == 'open';

  /// Kept on this phone as you type, except a variable's value: a secret isn't stored here.
  late final _draft = n['kind'] == 'env' ? null : widget.store.draftText('need:$_id');
  late final TextEditingController _text = _draft ?? TextEditingController();
  final _picked = <int>{};
  bool _show = false;
  String get _said => (_draft?.all ?? _text.text).trim();   // your words, with what you attached

  @override
  void didUpdateWidget(NeedCard old) {
    super.didUpdateWidget(old);
    if (jsonEncode(old.need['options']) != jsonEncode(n['options'])) _picked.clear();
  }

  List<Json> get _options => ((n['options'] as List?) ?? const []).cast<Json>();

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Json get n => widget.need;
  String get _id => n['id'] as String;

  Future<void> _answer(String action, {String? note, String? value}) async {
    if (note != null) {
      widget.store.sayNeed(_id, action, note);   // kept here until the Mac has it; shown under the card
      _draft?.done();
      if (mounted) setState(_picked.clear);
      return;
    }
    await widget.store.answerNeed(_id, action, value: value);
    _text.clear();
  }

  /// "Can't": a reason, asked separately (for a variable, the box holds the secret, not words for Claude).
  Future<void> _cant() async {
    final why = widget.store.draftText('need:$_id/cant');
    if (why.all.isEmpty) why.all = _draft?.all ?? '';
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => SendKey(onSend: () => Navigator.pop(c, true), child: AlertDialog(
        title: const Text("Can't do this one?"),
        content: WithFiles(
          store: widget.store,
          box: why,
          child: TextField(controller: why, autofocus: true, maxLines: 3, decoration: InputDecoration(hintText: 'Why, or what to do instead (optional)', suffixIcon: AttachButton(store: widget.store, box: why))),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Back')),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text("Tell Claude")),
        ],
      )),
    );
    final note = why.all.trim();
    try {
      if (ok == true) await _answer('skip', note: note.isEmpty ? null : note);
      if (ok != null) why.done();
    } finally {
      why.dispose();
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final theme = Theme.of(context);
    final kind = n['kind'] as String? ?? 'do';
    final open = n['status'] == 'open';
    final name = n['env_name'] as String? ?? '';
    final file = n['env_file'] as String? ?? '.env';
    if (!open) {
      final skipped = n['status'] == 'skipped';
      final said = n['note'] == null ? null : plainFiles(n['note'] as String);
      return ListTile(
        dense: true,
        leading: Icon(skipped ? Icons.block : Icons.check_circle, color: skipped ? Colors.orange : Colors.green),
        title: Text(n['title'] as String? ?? ''),
        subtitle: Text(skipped
            ? "You couldn't${said == null ? '' : ': $said'}"
            : kind == 'env'
                ? '$name set in $file'
                : said == null
                    ? 'Done'
                    : kind == 'info'
                        ? 'You said: $said'
                        : 'Done: $said'),
      );
    }
    final steps = (n['steps'] as String? ?? '').trim();
    Future<void> save() async {
      if (_text.text.trim().isEmpty) throw Exception('Type the value first');
      await _answer('value', value: _text.text.trim());
    }
    Future<void> send() async {
      // What's picked, then anything typed beside it.
      final said = [if (_picked.isNotEmpty) pickedAnswers(_options, _picked), if (_said.isNotEmpty) _said].join('\n');
      if (said.isEmpty) throw Exception(_options.isEmpty ? 'Type your answer first' : 'Pick an answer first, or type your own');
      await _answer('answer', note: said);
    }
    Future<void> done() => _answer('done', note: _said.isEmpty ? null : _said);
    return SendKey(onSend: kind == 'env' ? save : kind == 'info' ? send : done, child: Card(
      margin: const EdgeInsets.fromLTRB(12, 6, 12, 6),
      color: theme.colorScheme.secondaryContainer.withValues(alpha: 0.5),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          widget.header ??
              Row(children: [
                Icon(kind == 'env' ? Icons.key : kind == 'info' ? Icons.help_outline : Icons.handyman, size: 18),
                const SizedBox(width: 8),
                Text('Claude needs you', style: theme.textTheme.labelLarge),
              ]),
          const SizedBox(height: 6),
          Text(n['title'] as String? ?? '', style: theme.textTheme.titleMedium),
          if (steps.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: MarkdownBody(data: steps, softLineBreak: true)),
          const SizedBox(height: 8),
          if (kind == 'env') ...[
            Text('Goes into $file on the Mac. Claude is told it\'s set, never the value.', style: theme.textTheme.bodySmall),
            const SizedBox(height: 6),
            TextField(
              controller: _text,
              obscureText: !_show,
              autocorrect: false,
              enableSuggestions: false,
              scrollPadding: kAnswerScrollPadding,
              decoration: InputDecoration(
                isDense: true,
                border: const OutlineInputBorder(),
                labelText: name,
                suffixIcon: IconButton(
                  tooltip: _show ? 'Hide' : 'Show',
                  icon: Icon(_show ? Icons.visibility_off : Icons.visibility),
                  onPressed: () => setState(() => _show = !_show),
                ),
              ),
            ),
          ] else ...[
            if (_options.isNotEmpty) ...[
              AnswerChips(options: _options, picked: _picked, onPick: (i, on) => setState(() => on ? _picked.add(i) : _picked.remove(i))),
              const SizedBox(height: 8),
            ],
            WithFiles(store: widget.store, box: _draft!, child: TextField(
              controller: _text,
              minLines: 1,
              maxLines: 4,
              scrollPadding: kAnswerScrollPadding,
              decoration: InputDecoration(isDense: true, border: const OutlineInputBorder(), hintText: _options.isNotEmpty ? 'Or say something else…' : kind == 'info' ? 'Your answer' : 'A note for Claude (optional)',
                  suffixIcon: AttachButton(store: widget.store, box: _draft)),
            )),
          ],
          const SizedBox(height: 8),
          Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
            if (kind == 'env') ...[
              BusyButton(
                onPressed: save,
                icon: Icons.save_outlined,
                label: Text('Save to $file'),
              ),
              BusyButton.text(onPressed: () => _answer('added'), label: const Text('I added it myself')),
            ] else if (kind == 'info')
              BusyButton(
                onPressed: send,
                icon: Icons.send,
                label: const Text('Send'),
              )
            else
              BusyButton(onPressed: done, icon: Icons.check, label: const Text('Done')),
            BusyButton.text(onPressed: _cant, label: const Text("Can't")),
          ]),
          WaitingLines(store: widget.store, to: 'need:$_id'),
        ]),
      ),
    ));
  }
}
