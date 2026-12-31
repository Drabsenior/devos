// Companion settings. Everything has a default that works on the developer's Mac during development.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const DATA = process.env.DEVOS_DATA ?? new URL('../data/', import.meta.url).pathname;
mkdirSync(DATA, { recursive: true, mode: 0o700 }); // prompts and output live here: this user only
/** During development, agents only work in the sandbox (CLAUDE.md). */
export const PROJECTS_DIR = process.env.DEVOS_PROJECTS ?? `${homedir()}/devos-spike-sandbox`;
export const WORKTREES_DIR = `${PROJECTS_DIR}/.devos-worktrees`;
export const PORT = Number(process.env.DEVOS_PORT ?? 8790);
export const MODEL = process.env.DEVOS_MODEL ?? 'haiku';
/** No SDK event for this long (Mac awake and online) flags a task as possibly stuck (ADR 0009). */
export const STUCK_MS = Number(process.env.DEVOS_STUCK_MS ?? 5 * 60_000);
export const CLAUDE_BIN = process.env.DEVOS_CLAUDE ?? `${homedir()}/.local/bin/claude`; // ADR 0001

/** Tools the companion can't work without, checked at each start (ADR 0006): reported to the phone if missing. */
export function missingTools(): string[] {
  const missing: string[] = [];
  try { execFileSync(CLAUDE_BIN, ['--version'], { stdio: 'ignore', timeout: 15000 }); } catch { missing.push('claude'); }
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { missing.push('git'); }
  return missing;
}

/** The phone's token: random, created once, readable only by this user. */
export function token(): string {
  const f = `${DATA}token`;
  if (!existsSync(f)) writeFileSync(f, randomBytes(16).toString('hex') + '\n', { mode: 0o600 });
  return readFileSync(f, 'utf8').trim();
}

/** The Mac's Tailscale address, only once the interface really has it (spike 09: `tailscale ip` answers while stopped). */
export function tailscaleAddress(): string | null {
  for (const addrs of Object.values(networkInterfaces())) for (const a of addrs ?? []) {
    if (a.family !== 'IPv4') continue;
    const [p, q] = a.address.split('.').map(Number);
    if (p === 100 && q >= 64 && q <= 127) return a.address; // 100.64.0.0/10, the Tailscale range
  }
  return null;
}

/** The companion's own Tailscale machine (ADR 0014): built by `npm run build:tailnet`. */
export const TAILNET_BIN = process.env.DEVOS_TAILNET_BIN ?? new URL('../bin/devos-tailnet', import.meta.url).pathname;
/** Built-in Tailscale is used when its helper is built, unless DEVOS_HOST picks an address (tests, the old setup). */
export const embeddedTailnet = () => process.env.DEVOS_HOST === undefined && existsSync(TAILNET_BIN);

/** Host to bind: DEVOS_HOST (127.0.0.1 or a 100.x address); 127.0.0.1 with built-in Tailscale (its helper forwards
 *  tailnet connections here); otherwise the Tailscale app's address. Never 0.0.0.0 (ADR 0010). */
export function bindHost(): string | null {
  const h = process.env.DEVOS_HOST ?? (embeddedTailnet() ? '127.0.0.1' : tailscaleAddress());
  if (h && !/^(127\.0\.0\.1|100\.\d+\.\d+\.\d+)$/.test(h)) throw new Error(`refusing to bind ${h}: use 127.0.0.1 or the Tailscale address`);
  return h;
}

/** Environment for agents: none of the companion's own CLAUDE* variables (one can be a session token). */
let shellPath: string | null | undefined;
/** The PATH a terminal on this Mac has (the login shell's). The LaunchAgent starts with a short one, so sessions from the
 *  phone couldn't find flutter or tools installed under nvm's Node (2026-12-22: measured against `claude` in a terminal). */
export function loginPath(): string | null {
  if (shellPath !== undefined) return shellPath;
  try {
    const out = execFileSync(process.env.SHELL || '/bin/zsh', ['-ilc', 'printf "__P__%s__P__" "$PATH"'],
      { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
    shellPath = out.match(/__P__(.*)__P__/s)?.[1]?.trim() || null;
  } catch { shellPath = null; }
  return shellPath;
}

let accountFolder: () => string | null = () => null;
/** Which Claude account DevOS's own runs use (accounts.ts): its configuration folder, or null for the Mac's own. */
export const useAccountDir = (f: () => string | null) => { accountFolder = f; };

/** For what runs Claude: on the account picked in DevOS. */
export function agentEnv(dir: string | null = accountFolder()): Record<string, string> {
  return { ...macEnv(), ...(dir ? { CLAUDE_CONFIG_DIR: dir } : {}) };
}

/** For the terminal and builds of the apps: the Mac's own account, whatever is picked in DevOS. */
export function macEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^CLAUDE/i.test(k)) env[k] = v;
  // The terminal's PATH first, then anything only the companion has; Claude Code adds its own guard folder per session.
  const dirs = [...(loginPath() ?? '').split(':'), ...(env.PATH ?? '').split(':')].filter(d => d && !d.includes('/.claude/rm-guard/'));
  if (dirs.length) env.PATH = [...new Set(dirs)].join(':');
  // Tests only: fewer API retries, so a simulated outage ends in minutes, not ~3.5 (spike 07).
  if (process.env.DEVOS_AGENT_MAX_RETRIES) env.CLAUDE_CODE_MAX_RETRIES = process.env.DEVOS_AGENT_MAX_RETRIES;
  return env;
}
