# ADR 0014: The companion runs its own Tailscale machine (tsnet); the Mac needs no Tailscale app

## Status
Proposed (2026-12-14)

## Context
ADR 0010 chose Tailscale for the phone ↔ Mac link, with the Tailscale app on both devices. In use, the Mac's Tailscale app stopped by itself twice (spike 09, milestone 5), and each time the phone showed "Mac not responding" until the developer reconnected it by hand. The developer asked to simplify the setup: fewer apps, nothing to babysit.

Tailscale's `tsnet` library (Go, `tailscale.com/tsnet` v1.106.5, docs checked 2026-12-14) lets a program join a tailnet as its own machine, with its own address, in user space: no VPN, no system extension, no admin rights. It logs in once through a browser link (or an auth key) and keeps its state in a folder.

## Decision
1. **A small Go helper, `companion/tailnet` → `bin/devos-tailnet`, joins the developer's tailnet as the machine `devos`.** It forwards every tailnet connection on port 8790 to the companion on `127.0.0.1:8790`. The companion starts it, restarts it if it exits, and stops it with itself (the helper exits when its stdin closes).
2. **The companion's server binds `127.0.0.1` only.** Nothing listens on the Mac's network interfaces. The token is still required on every request (ADR 0010).
3. **First sign-in:** when the helper needs a login, the companion opens Tailscale's sign-in page on the Mac (at most hourly) and sends one push to the phone. The developer signs in with the same account as the phone. State (including the machine's private key) lives in `companion/data/tailnet/`, readable only by this user and kept out of git.
4. **No log upload:** the helper runs with `TS_NO_LOGS_NO_SUPPORT=true`.
5. **Moving phones over:** while the Tailscale app still runs on the Mac, the companion also forwards the app's address to `127.0.0.1` (a "bridge"). The Mac status carries `tailnet: {state, host, dns}`; a phone paired to another address checks the new one answers with its token and then re-pairs itself.
6. **Fallback:** without Go or the built helper, or with `DEVOS_HOST` set, the companion behaves as before (binds the Tailscale app's address).
7. **The phone keeps the Tailscale app for now.** Embedding Tailscale in the Flutter app would need a custom Go binding for Android (`libtailscale` has Swift, Python and Ruby bindings, none for Android/Kotlin), so it gets its own spike if wanted.

## Consequences
- The Mac side needs no Tailscale app, and the link is up exactly while the companion runs.
- The Tailscale app on the Mac can be quit or removed once the phone has moved to `devos`.
- Building needs Go (installed with Homebrew, 2026-12-14); running doesn't. The helper is about 31 MB.
- Tailscale node keys expire (180 days by default, per Tailscale's settings). Then the helper asks for a new sign-in and the companion opens the page and pushes the phone. Disabling key expiry for `devos` in the Tailscale admin console avoids that.
- All phone connections now arrive from `127.0.0.1` at the companion; who connected is known to the helper (tailnet identity), not to the server.
- The desktop app on the Mac doesn't use the tailnet address (2026-12-29): the Mac only reaches `devos` while its own Tailscale app is connected, so the app stayed empty. It keeps the pairing link as saved, but always connects to `127.0.0.1` with its port and token, and doesn't follow point 5. In the fallback of point 6 (bound to the Tailscale app's address only), the desktop app can't connect.

## Alternatives considered
- **Keep the Tailscale app on the Mac (ADR 0010 as is):** simplest, but it stopped by itself twice.
- **Relay server:** no VPN anywhere, but a server to host, pay for and secure end to end. Still the path if DevOS is ever for other people.
- **Cloudflare Tunnel:** no phone app, but the companion, which can run commands and shells, would be on the public internet behind only the token.
