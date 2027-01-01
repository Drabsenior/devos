# ADR 0048: A project can be picked by its folder, also in Downloads, Desktop and Documents

## Status
Accepted (2027-01-01). Replaces point 6 of ADR 0006 for folders the developer picks.

## Context
Some of the developer's projects weren't in any project list: folders without git, deeper than the scan looks, or in `~/Downloads`. They asked to browse to them, or give a path, wherever a project is picked.

## Decision
1. **"Folder on your Mac"** is offered where a project is picked. It lists folders inside the home folder (not hidden or system ones) and takes a typed path. Using one links it to a project, made if needed; a git repository also takes tasks.
2. **`~/Desktop`, `~/Documents`, `~/Downloads` are opened only when picked** (the developer's choice). The first read is made by a child process: if macOS asks on the Mac's screen, that process waits and the companion carries on. After a yes, the project is used like any other, and asked for again when the companion starts.
3. **Nothing there is searched by itself.** The project scan still skips them, and the read-only assessments see only a linked project's own folder there.
