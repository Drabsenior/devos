# ADR 0013: Voice notes are transcribed with the Gemini API; Claude turns transcripts into items

## Status
Accepted (2026-12-13)

## Context
Spike 10 (`spikes/10-voice/FINDINGS.md`) was skipped by the developer's decision: they already use Gemini by voice on their phone, find it good enough, and want DevOS to use their own Gemini API key. **Nothing was measured**: not accuracy on project names, not cost or latency, not whether the structuring step invents details. Spike 11 showed that a one-turn Haiku call with JSON output routes prompts well (ADR 0012).

## Decision
1. **Transcription:** the phone records the memo and DevOS sends the audio to the Gemini API with the developer's key. The request includes a vocabulary hint: the project names and their one-line descriptions (ADR 0012).
2. **Understanding:** the transcript goes through the same Haiku step as typed inbox prompts (ADR 0012): project or none, confidence, reason, cleaned text, and items (`type`, `title`, `priority_suggestion`, `details`).
3. **No invented details, by design:** every item keeps the exact transcript next to it, and the phone shows both. Items below the confidence threshold are marked "check this". Nothing is acted on without the developer confirming.
4. **Audio is kept on the Mac for 30 days, then deleted; transcripts are kept.** This allows re-transcribing a misheard memo. The audio is never stored in the cloud by DevOS.
5. **The key is stored in the macOS Keychain**, never in a file or the repo.
6. **Check before relying on it:** whether the key is on Gemini's free tier, where Google's terms allow using submitted content to improve its products. If so, use a paid key, or accept that for voice notes.

## Alternatives considered
- **OpenAI transcription** (the spike's original plan): needs another key and account; not tested.
- **Phone dictation only** (on-device): free and private, but the text arrives without the audio for re-checking, and quality on tech terms is unknown.
- **Local Whisper**: private and free per memo, but needs an install and a model download; not tested.
- **One Gemini call that transcribes and structures at once**: fewer steps, but it splits routing logic between two vendors; revisit if latency matters.

## Consequences
+ No new account; the developer already trusts this transcription.
+ The same router and item format for typed and spoken input.
− Accuracy, cost and the invented-details risk are unmeasured; the transcript-next-to-item rule is the only safeguard.
− A second vendor (Google) sees voice notes; DevOS depends on that key and its terms.
? Revisit if: memos get misfiled or items contain things that weren't said; the free-tier terms are a problem; or on-device transcription becomes good enough.
