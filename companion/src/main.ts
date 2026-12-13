// DevOS companion entry point. Milestone 1 (docs/BUILD_PLAN.md) fills this in.
// For now it only checks that the installed Claude Code is found (ADR 0001); it makes no model call.
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

const claude = `${homedir()}/.local/bin/claude`;
const version = execFileSync(claude, ['--version'], { encoding: 'utf8' }).trim();
console.log(`DevOS companion: found Claude Code ${version} at ${claude}`);
