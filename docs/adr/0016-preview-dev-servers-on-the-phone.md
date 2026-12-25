# ADR 0016: Preview: the Mac's dev servers open in the phone's browser, with their backend, through DevOS

## Status
Proposed (2026-12-18). Extended by ADR 0020: it opens inside DevOS, with the browser as the fallback.

## Context
The developer asked to see a frontend change on the phone while working away from the Mac, "like nginx making localhost reachable", and then for the backend too. A dev server on the Mac listens on `localhost`; the phone can't reach it. Exposing it directly has three problems:

- Dev servers bind `127.0.0.1` and check the `Host` header. Vite answers 403 to any other host.
- The frontend calls its backend at `http://localhost:<port>` from its `.env`. On the phone, `localhost` is the phone.
- The backend's CORS list names `http://localhost:<frontend port>`, and its cookies say `Domain=localhost`.

An nginx in front fixes reachability. It does not fix the frontend's backend address, the CORS check or the cookies, and it would be one more thing to install and keep running.

## Decision
1. **The companion runs a small proxy on `127.0.0.1:8791–8795`.** The tsnet helper (ADR 0014) forwards these ports from the tailnet like 8790. Nothing listens on the Mac's network interfaces.
2. **Access needs the app.** The phone asks the companion for a one-time code (valid 2 minutes) with its token, then opens `http://<devos host>:<slot>/__devos/enter?c=<code>` in the browser. The proxy swaps the code for an HttpOnly cookie (12 h) and strips that cookie before anything reaches the dev server. Without it: 401, WebSocket upgrades included.
3. **The dev server sees localhost.** The proxy rewrites `Host` to `localhost:<port>` and `Origin`/`Referer` to the frontend's localhost address, so Vite's host check, CORS lists and CSRF checks pass unchanged. On the way back it rewrites `Location` headers that point at localhost, and drops `Domain` from `Set-Cookie` (with the path moved under the preview). WebSockets (live reload) pass through.
4. **The backend goes through the same address.** `/__port/<n>/…` reaches backend port `n`, but only if the frontend's own `.env` calls it at `http://localhost:<n>` and it is a dev server running now. Databases, debugger ports (`--inspect`), DevOS's own API and unrelated dev servers are never reachable.
5. **A frontend started from the phone is pointed at the preview at launch.** Public variables (`VITE_`, `NEXT_PUBLIC_`, `REACT_APP_`, `PUBLIC_`, `EXPO_PUBLIC_`, `NUXT_PUBLIC_`, `GATSBY_`) whose value is `http://localhost:<n>…` are set in the process environment to `http://<devos host>:<slot>/__port/<n>…`. Vite, Next and CRA let the process environment win over `.env`, so no file changes. Server-side variables are never changed, and their values are never sent to the phone (only key names and ports).
6. **Dev servers you started on the Mac are listed and can be opened, never stopped.** DevOS starts a project's `dev` script (or `start:dev`, `develop`, `serve`, `start`, `start:debug`) with the lockfile's package manager, in the project's folder or a task's copy. A task's copy gets `node_modules` as an APFS clone, which costs no space. DevOS stops only what it started (the whole process group), and all of it when the companion stops. It never starts anything in Desktop, Documents or Downloads (macOS privacy prompts froze the companion there once; see `folders.ts`).
7. **Discovery** uses `lsof` (listening TCP ports), `ps` and each process's working folder. A process counts as a dev server only if its folder is under the home folder, not hidden or in Library, and its name isn't a known non-dev process.

## Alternatives considered
- **nginx or Caddy in front:** reachability only (see Context), plus a global install and a config file per project.
- **Tailscale Serve / Funnel on the Mac:** needs the Mac's Tailscale app, which ADR 0014 removed. Funnel is public.
- **Change the frontend's `.env` for the phone:** edits the developer's files and breaks the Mac's own run.
- **Bind dev servers to the tailnet (`vite --host`):** the backend address, CORS and cookies stay wrong, and every dev server is open to the whole tailnet with no DevOS login.

## Consequences
- Tested on the Galaxy A16 (2026-12-18): Start on a sandbox backend, then on a Vite 7.3.8 frontend from the phone. Chrome opened it and reached the backend through the preview 3–4 s after Start. A change saved on the Mac showed on the phone 1.5 s later by live update, without a reload. `scripts/preview-test.ts`: 28/28.
- A frontend you started yourself on the Mac opens, but its calls to `localhost` fail on the phone (its environment was set at launch). The phone says so and offers Start, which runs a copy that is pointed correctly.
- The page is plain HTTP inside the tailnet (WireGuard-encrypted). Chrome shows "not secure", and browser features that need a secure context (service workers, some APIs) won't work there.
- Five previews at a time (one per port). More needs more ports forwarded by the helper.
- Backends that build absolute URLs from config other than `Host` (for example an OAuth callback URL) still point at localhost. Those flows need the Mac.
