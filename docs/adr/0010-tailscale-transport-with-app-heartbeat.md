# ADR 0010: Tailscale carries the phone ↔ Mac link; the app owns liveness and reconnects

## Status
Accepted (2026-12-13)

## Context
Spike 08 (`spikes/08-tailscale-reach/FINDINGS.md`) ran a read-only status server on the Mac, bound only to its Tailscale IP and gated by a random token, and streamed one Server-Sent Event per second to Chrome on the developer's Android phone (Tailscale 1.106.4 on the Mac).
- **Reach works.** The phone reached the Mac on the same Wi-Fi and on mobile data. Switching Wi-Fi → mobile → Wi-Fi didn't drop the stream at all.
- **Locks recover, with exact catch-up.** After the phone was locked for 1 min and for 10 min, the stream came back 27 s and 2 s after unlock. Each reconnect carried `Last-Event-ID`, so the server knew exactly what was missed (89 and 709 events).
- **Outsiders can't reach it.** Without Tailscale (the iPhone, or Tailscale switched off) nothing reached the server; without the token it returned 403.
- **A sleeping Mac is unreachable, and nobody notices.** With the Mac asleep for 7.5 min the page still said "live", with the last tick 467 s old. The server kept the dead streams open for 472 s and 604 s. After the Mac woke, no automatic recovery was observed (71 s visible and awake with no new stream, until a page reload).
- **Android sometimes kills the stream for good.** 3 of 15 drops, each right after the page was hidden, ended with EventSource closed and no retry; only a reload brought it back.
- **The phone left the tailnet while locked** (Tailscale listed it offline, relay only) and rejoined later.

## Decision
1. **Tailscale is v1's phone ↔ Mac transport.** The phone app talks directly to the companion over the tailnet; there is no DevOS relay server in v1. Tailscale on both devices, signed in to the same account, is part of the one-time setup checklist (ADR 0006).
2. **The companion's server binds only to the Mac's Tailscale IP** (never `0.0.0.0`) and still requires a random token on every request, even inside the tailnet.
3. **Heartbeats decide liveness.** The companion sends a heartbeat event every 5 s on the phone's stream. The phone shows "live" only while the last heartbeat is under 15 s old; otherwise it shows "Mac not responding since HH:MM (asleep or offline?)". Connection state is never shown as liveness.
4. **The phone owns reconnecting.** On app foreground, and whenever heartbeats go stale, the phone closes the stream and opens a new one carrying the last event id. It doesn't rely on the transport's automatic retry.
5. **Every event the phone sees has an id, and the companion replays from an id**: agent output, state changes and approval requests. The approval queue (ADR 0002) stays the source of truth, so a missed or replayed event never loses or duplicates an approval.
6. **The companion drops dead clients itself**, for example when its unsent buffer to a client keeps growing for more than about 30 s, instead of waiting minutes for TCP to give up.
7. **A sleeping Mac is a normal state.** Remote control while away depends on away mode (ADR 0007). The phone shows when the Mac was last seen rather than an error.
8. **Nothing that must reach a locked phone depends on this stream.** Waiting approvals and "needs you" states (ADR 0006, ADR 0009) need a push notification channel, to be decided separately.

## Alternatives considered
- **Our own relay server (cloud)**: works without Tailscale and can reach a locked phone, but it's a service to run and secure, and it puts agent output on a third machine. Not needed while Tailscale reaches the Mac directly; revisit for users without Tailscale.
- **Trust the connection state (EventSource / WebSocket open = live)**: what spike 08 showed is wrong: a stream stayed "open" for 7+ minutes to a sleeping Mac.
- **Tailscale identity instead of a token**: the tailnet already limits who can connect, but a token costs little and also protects against other devices on the same tailnet. Revisit once we check whether the companion can ask Tailscale which device a request comes from.
- **Waking the Mac remotely (Wake-on-LAN, network wake)**: unreliable on a laptop and needs a device on the same network; away mode is simpler.

## Consequences
+ No server of our own to run for v1; the link is private and end-to-end encrypted by Tailscale.
+ The phone always knows whether it's seeing current data, and never sits on a dead "live" stream.
+ Locks, network switches and companion restarts are handled by one path: reconnect and replay from the last id.
− Every user must install and sign in to Tailscale on two devices, a real setup cost.
− A sleeping Mac or a locked phone means no stream; alerts need a separate push channel.
− The heartbeat and replay log add a little work to the companion and the phone app.
? Revisit if: Tailscale on the phone proves unreliable when locked (battery optimization); recovery after the Mac wakes is slow even with the app's own reconnect; push notifications need a server anyway (then a relay may be cheap to add); or DevOS targets users who won't install Tailscale.
