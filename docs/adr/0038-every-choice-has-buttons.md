# ADR 0038: Every choice a build asks has buttons, also when Claude forgets them

## Status
Proposed (2026-12-26). Extends point 3 of ADR 0019 (buttons under a closing question) and point 1 of ADR 0020 (pick, then Send); both stay.

## Context
Asked by voice on 2026-12-26: "any kind of build. If the question is the choice or an options, have them like a button instead of for me typing out what you should do. Always." Asked where they had to type: requests for information, and the end of a build. Asked what to do when Claude forgets the buttons: "Yes, add them". Asked about several questions at the end: buttons per question.

A request for information (`request_from_developer`, kind "info") had only a text box. `offer_options` held one set of answers for a whole reply. Whether it was called at all was up to Claude (the open question at the end of ADR 0019).

## Decision
1. **A request for information can carry its answers** (`options`, 2 to 4). The card shows them as buttons with the text box under them, "Or say something else…". What is picked and what is typed are sent together. Claude is told to give them whenever there are answers to choose from.
2. **`offer_options` takes several questions, each with its own answers.** With more than one, the phone shows each question above its buttons and there is one Send. The message repeats each question with its answer, and says which were left open.
3. **DevOS adds forgotten buttons, for builds.** When a build ends without buttons and its last words ask something, or a request for information comes without answers, a small Haiku call (`findOptions`) finds the choices the text names. It only takes answers from the text, or yes and no; an open question ("what is the database called?") stays a text box. The buttons come a few seconds later. If the build has gone on, was merged or the request was answered meanwhile, they are dropped.
4. **A build's open requests also show in its conversation** (the note's or activity's page), not only on Home and the build's own page.
5. **One list of answers everywhere:** `{label, send, question?}`, in the event, the chat message and the request. An app from before this shows them as one row of buttons.

## Alternatives considered
- **Refusing to let a build end until it has called the tool** (a Stop hook): another turn of the build's own model, over its whole conversation, each time.
- **Finding choices with patterns instead of a model:** "A or B?" is easy, most real endings aren't, and a wrong button is worse than none. Patterns only decide whether the text is worth reading.
- **The same for chat replies:** the request was about builds. Chats have the several-questions buttons, but nothing is added there when Claude forgets.

## Consequences
+ Answering a build takes taps wherever the answer can be chosen; typing stays possible.
− One Haiku call for a build that ends with a question or an offer and no buttons. None for one that just reports.
− When that call fails (the limit, no internet, over a minute), there are no buttons and the answer is typed, as before.
− The added buttons are Haiku's reading of the text. The text stays above them.
