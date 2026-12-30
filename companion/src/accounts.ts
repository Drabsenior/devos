// Two Claude accounts signed in at once, and a switch between them (planned 2026-12-17, asked 2026-12-29, ADR 0036).
// Claude Code keeps a sign-in per configuration folder (CLAUDE_CONFIG_DIR), each with its own Keychain entry: 'main' is
// the Mac's own (~/.claude, the variable left unset), 'second' is ~/.claude-account2. DevOS never sees a login: it only
// picks the folder its Claude runs start with. The developer switches; nothing here switches by itself.
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { CLAUDE_BIN, agentEnv, useAccountDir } from './config.ts';
import { db } from './db.ts';

export type AccountId = 'main' | 'second';
export const ACCOUNTS: AccountId[] = ['main', 'second'];
const HOME = process.env.DEVOS_CLAUDE_HOME ?? homedir();   // tests use a made-up one
const MAIN_DIR = `${HOME}/.claude`;
const SECOND_DIR = `${HOME}/.claude-account2`;             // the exact path is part of the Keychain entry's name
export const SIGN_IN = 'CLAUDE_CONFIG_DIR="$HOME/.claude-account2" claude auth login';

db.exec('create table if not exists settings (key text primary key, value text not null)');
if (!(db.prepare('pragma table_info(tasks)').all() as any[]).some(c => c.name === 'account'))
  db.exec('alter table tasks add column account text');   // the account its session last ran on; null = main, before this
const get = (k: string) => (db.prepare('select value from settings where key = ?').get(k) as { value: string } | undefined)?.value;
const set = (k: string, v: string) => db.prepare('insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(k, v);

export const activeAccount = (): AccountId => (get('claude_account') === 'second' ? 'second' : 'main');
export const accountDir = (id: AccountId) => (id === 'second' ? SECOND_DIR : null);
useAccountDir(() => accountDir(activeAccount()));

/** `signed_in` is null when it couldn't be checked. `org` tells accounts apart (a person can be in several). */
export type Login = { signed_in: boolean | null; email: string | null; plan: string | null; org: string | null; expires_at: string | null };
const UNKNOWN: Login = { signed_in: null, email: null, plan: null, org: null, expires_at: null };
const logins: Record<AccountId, Login> = { main: UNKNOWN, second: UNKNOWN };
export const login = (id: AccountId) => logins[id];

/** Who a folder is signed in as: `claude auth status`, about 0.1 s, no model call. */
function readLogin(id: AccountId): Promise<Login> {
  if (id === 'second' && !existsSync(SECOND_DIR)) return Promise.resolve({ ...UNKNOWN, signed_in: false });
  return new Promise(done => execFile(CLAUDE_BIN, ['auth', 'status'], { env: agentEnv(accountDir(id)), timeout: 15_000 }, (_e, out) => {
    try {   // signed out exits 1, with the same JSON
      const j = JSON.parse(String(out));
      done({ signed_in: j.loggedIn === true, email: j.email ?? null, plan: j.subscriptionType ?? null, org: j.orgId ?? null, expires_at: j.loginExpiresAt ?? null });
    } catch { done(UNKNOWN); }
  }));
}

/** Look at both sign-ins. Returns the folders now signed in as somebody else (a /login in the terminal): what was read
 *  about the earlier account's usage isn't theirs. */
export async function checkLogins(): Promise<{ id: AccountId; from: string; to: string }[]> {
  const changed: { id: AccountId; from: string; to: string }[] = [];
  await Promise.all(ACCOUNTS.map(async id => {
    const l = await readLogin(id);
    if (l.signed_in === null && logins[id].signed_in !== null) return;   // a check that failed says nothing new
    logins[id] = l;
    if (!l.org) return;
    const before = get(`claude_org:${id}`);
    if (before && before !== l.org) changed.push({ id, from: before, to: l.org });
    if (before !== l.org) set(`claude_org:${id}`, l.org);
  }));
  if (logins.second.signed_in) shareWithSecond();
  return changed;
}

/** Both folders signed in as the same account: switching would change nothing. */
export const sameAccount = () => !!logins.main.org && logins.main.org === logins.second.org && logins.main.email === logins.second.email;

// What both accounts use from ~/.claude, by link: your settings, instructions and agents, and the sessions with each
// project's memory, so a session begun on one account is found on the other and DevOS reads one place. Not shared: the
// sign-in, and what Claude Code syncs from claude.ai for each account (plugins/, skills/synced).
const SHARED = ['projects', 'settings.json', 'CLAUDE.md', 'agents', 'commands', 'rules', 'output-styles'];
export function shareWithSecond() {
  if (!existsSync(SECOND_DIR)) return;
  const link = (name: string) => {
    const from = `${MAIN_DIR}/${name}`, to = `${SECOND_DIR}/${name}`;
    if (!existsSync(from)) return;
    const there = lstatSync(to, { throwIfNoEntry: false });
    if (there?.isSymbolicLink()) return;
    if (there) renameSync(to, `${to}.before-devos-${Date.now()}`);   // kept, never deleted
    symlinkSync(from, to);
  };
  try {
    SHARED.forEach(link);
    if (existsSync(`${MAIN_DIR}/skills`)) {
      mkdirSync(`${SECOND_DIR}/skills`, { recursive: true });
      for (const s of readdirSync(`${MAIN_DIR}/skills`)) if (!s.startsWith('.') && s !== 'synced') link(`skills/${s}`);
    }
  } catch (e) { console.log(`[accounts] couldn't share the settings: ${(e as Error).message}`); }
}

/** The folders they trust and the MCP servers they added are in .claude.json, which holds the sign-in's details too:
 *  only these are copied, and only what the second account doesn't have. */
function copyTrust() {
  try {
    const read = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
    const main = read(`${HOME}/.claude.json`), file = `${SECOND_DIR}/.claude.json`, second = existsSync(file) ? read(file) : {};
    const was = JSON.stringify(second);
    second.projects ??= {};
    for (const [dir, p] of Object.entries((main.projects ?? {}) as Record<string, any>))
      for (const k of ['hasTrustDialogAccepted', 'mcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers'])
        if (p[k] !== undefined && second.projects[dir]?.[k] === undefined) (second.projects[dir] ??= {})[k] = p[k];
    if (main.mcpServers) second.mcpServers = { ...main.mcpServers, ...second.mcpServers };
    if (JSON.stringify(second) === was) return;
    writeFileSync(`${file}.devos`, JSON.stringify(second, null, 2), { mode: 0o600 }); renameSync(`${file}.devos`, file);
  } catch (e) { console.log(`[accounts] couldn't copy the trusted folders: ${(e as Error).message}`); }
}

/** Use this account for everything DevOS starts from now on. What is running finishes on the one it started with; a task
 *  continued later goes on in a copy of its session (agent.ts). The Mac's terminal and editors aren't touched. */
export async function switchAccount(id: unknown): Promise<void> {
  if (!ACCOUNTS.includes(id as AccountId)) throw new Error('unknown account');
  const to = id as AccountId;
  await checkLogins();
  if (logins[to].signed_in === false) throw new Error(to === 'second' ? `The second account isn't signed in on the Mac. In Terminal: ${SIGN_IN}` : "Claude Code isn't signed in on the Mac. In Terminal: claude auth login");
  if (logins[to].signed_in === null) throw new Error("Couldn't check that account's sign-in. Try again.");
  if (to === 'second') { shareWithSecond(); copyTrust(); }
  if (to === activeAccount()) return;
  set('claude_account', to);
  // A batch waiting for the other account's limit needn't (batch.ts looks at this account's usage next).
  if (db.prepare("select 1 from sqlite_master where type = 'table' and name = 'batches'").get()) db.exec("update batches set limit_until = null where status != 'done'");
  console.log(`[accounts] switched to ${to}`);
}

/** For the phone: both accounts, which is used, and what still runs on each. */
export function accountsView() {
  const running = (id: AccountId) => (db.prepare("select count(*) n from tasks where status in ('running', 'waiting_approval') and coalesce(account, 'main') = ?").get(id) as { n: number }).n;
  return ACCOUNTS.map(id => ({ id, active: id === activeAccount(), signed_in: logins[id].signed_in, email: logins[id].email, plan: logins[id].plan,
    expires_at: logins[id].expires_at, running: running(id), same: id === 'second' && sameAccount(), sign_in: id === 'second' ? SIGN_IN : 'claude auth login' }));
}
