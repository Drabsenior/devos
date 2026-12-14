# DevOS

A personal AI development OS: a Mac companion that runs coding agents, and a phone app to control them, with a thought inbox and a usage view.

## Layout
- `companion/`: TypeScript/Node service on the Mac (Agent SDK, approval queue, server for the phone over its own built-in Tailscale machine, ADR 0014). Run: `cd companion && npm run dev`.
- `phone/`: Flutter app (Android and iPhone). Run: `cd phone && flutter run`.
- `docs/BUILD_PLAN.md`: milestones for v1.
- `docs/adr/`: architecture decisions from the spike phase.
- `docs/SPIKES_SUMMARY.md`: what the spikes found (details in `~/Code/devos-spikes`).
