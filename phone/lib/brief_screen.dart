// The morning brief (2026-12-19): a chat Claude starts. Its first message says what you finished, three things to pick
// up and one you may have forgotten; the picks follow it as cards. Answer by text or voice: Claude can mark threads
// done, later or dropped, note new ones, and start a build when you ask.
import 'package:flutter/material.dart';

import 'inbox_screen.dart' show CaptureBar;
import 'choices.dart';
import 'note_screen.dart' show ChatBubble;
import 'kept.dart' show Sent;
import 'scroll_down.dart';
import 'store.dart';
import 'threads_screen.dart' show QuestionCard, ThreadRow, ThreadsScreen;

class BriefScreen extends StatefulWidget {
  const BriefScreen({super.key, required this.store, required this.chatId});
  final Store store;
  final String chatId;
  @override
  State<BriefScreen> createState() => _BriefScreenState();
}

class _BriefScreenState extends State<BriefScreen> {
  String? _error;
  bool _rewriting = false;
  final _scroll = ScrollController();

  /// A new brief for today, written with your answers; it replaces this one.
  Future<void> _rewrite() async {
    final nav = Navigator.of(context), m = ScaffoldMessenger.of(context);
    setState(() => _rewriting = true);
    try {
      final id = await widget.store.makeBrief(again: true);
      if (id != null) nav.pushReplacement(MaterialPageRoute(builder: (_) => BriefScreen(store: widget.store, chatId: id)));
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally {
      if (mounted) setState(() => _rewriting = false);
    }
  }

  @override
  void initState() {
    super.initState();
    widget.store.openChat(widget.chatId).catchError((Object e) {
      if (mounted) setState(() => _error = '$e');
    });
    if (widget.store.brief?['chat_id'] != widget.chatId) widget.store.refreshThreads().catchError((_) {});
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _toEnd() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
      });

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.store,
        builder: (context, _) {
          final store = widget.store, theme = Theme.of(context);
          final msgs = store.chatMessages[widget.chatId] ?? const <Json>[];
          final brief = store.brief?['chat_id'] == widget.chatId ? store.brief : null;
          final picks = (brief?['picks'] as List? ?? const []).cast<Json>();
          final forgotten = brief?['forgotten'] as Json?;
          Json live(Json t) => store.threads.firstWhere((x) => x['id'] == t['id'], orElse: () => t);
          final questions = (brief?['questions'] as List? ?? const []).cast<Json>();
          // Answered since the brief was written: its picks may be out of date now.
          final answered = questions.map(live).where((q) => q['answered_at'] != null && '${q['answered_at']}'.compareTo('${brief?['at']}') > 0).length;
          final writing = msgs.isNotEmpty && msgs.last['status'] == 'writing';
          return Scaffold(
            appBar: AppBar(
              title: Text('${store.chats[widget.chatId]?['title'] ?? 'Morning brief'}'),
              actions: [
                IconButton(
                  tooltip: 'All threads',
                  icon: const Icon(Icons.list_alt),
                  onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => ThreadsScreen(store: store))),
                ),
              ],
            ),
            body: Column(children: [
              ScrollDownExpanded(
                controller: _scroll,
                grows: msgs.length < 2 ? null : grownTo(msgs),   // the brief itself is read from its top
                mine: lastSaid(msgs),
                child: ListView(controller: _scroll, padding: const EdgeInsets.fromLTRB(12, 8, 12, 16), children: [
                  if (_error != null) Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
                  if (msgs.isEmpty && _error == null) const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator())),
                  for (final (i, m) in msgs.indexed) ...[
                    ChatBubble(m: m, store: store),
                    // The picks right under the brief itself: tap one for where it stands, or to continue it.
                    if (i == 0 && (picks.isNotEmpty || forgotten != null || questions.isNotEmpty)) ...[
                      const SizedBox(height: 8),
                      if (questions.isNotEmpty) ...[
                        Padding(
                          padding: const EdgeInsets.fromLTRB(4, 4, 4, 6),
                          child: Text("Quick questions, so I don't guess", style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
                        ),
                        for (final q in questions) QuestionCard(store: store, thread: live(q)),
                        if (answered > 0)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 8),
                            child: OutlinedButton.icon(
                              icon: _rewriting ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.refresh),
                              label: const Text("Update today's picks with my answers"),
                              onPressed: _rewriting ? null : _rewrite,
                            ),
                          ),
                        const SizedBox(height: 8),
                      ],
                      if (picks.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(4, 4, 4, 6),
                          child: Text("Today's picks", style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
                        ),
                      for (final (n, t) in picks.indexed) ThreadRow(store: store, thread: live(t), number: n + 1),
                      if (forgotten != null) ...[
                        Padding(
                          padding: const EdgeInsets.fromLTRB(4, 4, 4, 6),
                          child: Text('You may have forgotten', style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)),
                        ),
                        ThreadRow(store: store, thread: live(forgotten)),
                      ],
                      const SizedBox(height: 8),
                    ],
                  ],
                  // The last reply's buttons, or the ones you picked from while you can still pick another.
                  if (replyOptions(msgs.lastOrNull).isNotEmpty ? msgs.last : pickedReply(msgs) case final m?)
                    OptionButtons(
                      key: ValueKey('options-${m['id']}'),
                      options: replyOptions(m),
                      picked: pickedIn(replyOptions(m), msgs.where((x) => x['choice_of'] == m['id']).lastOrNull?['text'] as String?),
                      workDone: workDone(store, msgs, m),
                      onSend: (t) async {
                        store.chatSay(widget.chatId, t, of: m['id'] as String);
                        _toEnd();
                      },
                    ),
                ]),
              ),
              CaptureBar(
                store: store,
                hint: writing ? 'Claude is writing…' : 'Answer, or tell it what you did…',
                to: 'chat:${widget.chatId}',
                onText: (t) => store.chatSay(widget.chatId, t),
                onVoice: _voice(store, widget.chatId),
                onWent: (_) => _toEnd(),
              ),
            ]),
          );
        },
      );
}

/// Holds what it needs itself: a memo can be stopped after its page is gone.
Sent Function(String path) _voice(Store store, String chat) => (path) => store.chatSay(chat, '', audio: path);
