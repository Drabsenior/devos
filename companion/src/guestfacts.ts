// How a phone is, from what its own tools print (guest.ts): facts, crashes, what looks wrong, and what changed.

/** What `parseFacts` reads. */
export const FACTS = `echo "time $(date '+%Y-%m-%d %H:%M:%S')"; echo "brand $(getprop ro.product.manufacturer)"; echo "model $(getprop ro.product.model)"; echo "android $(getprop ro.build.version.release)"; \
echo "patch $(getprop ro.build.version.security_patch)"; dumpsys battery | grep -E '^ *(level|temperature|status):'; df -k /data | tail -1 | sed 's/^/df /'; grep -E 'MemTotal|MemAvailable' /proc/meminfo; echo "up $(cat /proc/uptime)"; \
echo "net $(dumpsys connectivity | grep -c 'NetworkAgentInfo.*VALIDATED')"; echo "front $(dumpsys activity activities | grep -m1 ResumedActivity)"`;

export type Facts = { time: string; brand: string; model: string; android: string; patch: string; battery: number | null; charging: boolean; temperature: number | null;
  storage_free: number | null; storage_total: number | null; memory_free: number | null; memory_total: number | null; up_days: number | null; internet: boolean; front: string | null };

export function parseFacts(out: string): Facts {
  const one = (re: RegExp) => out.match(re)?.[1]?.trim() ?? '';
  const num = (re: RegExp, by = 1) => { const v = one(re); return v && Number.isFinite(Number(v)) ? Number(v) / by : null; };
  const df = one(/^df (.*)$/m).split(/\s+/);   // device, 1K blocks, used, available, …
  const kb = (s?: string) => (s && /^\d+$/.test(s) ? Number(s) * 1024 : null);
  return { time: one(/^time (.*)$/m), brand: one(/^brand (.*)$/m), model: one(/^model (.*)$/m), android: one(/^android (.*)$/m), patch: one(/^patch (.*)$/m),
    battery: num(/^ *level: (\d+)/m), charging: ['2', '5'].includes(one(/^ *status: (\d+)/m)), temperature: num(/^ *temperature: (\d+)/m, 10),
    storage_free: kb(df[3]), storage_total: kb(df[1]), memory_free: kb(one(/^MemAvailable:\s+(\d+)/m)), memory_total: kb(one(/^MemTotal:\s+(\d+)/m)),
    up_days: num(/^up ([\d.]+)/m, 86_400), internet: Number(one(/^net (\d+)/m)) > 0, front: one(/^front .* ([\w.]+)\/\S+ t?\d*.*$/m) || null };
}

export type Crash = { app: string; at: string; why: 'crashed' | 'stopped answering' };
/** Android keeps why each app's process ended (Android 11 on), also after the log has moved on. The newest first. */
export function parseCrashes(out: string): Crash[] {
  const all: Crash[] = []; let at = '';
  for (const l of out.split('\n')) {
    at = l.match(/timestamp=(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/)?.[1] ?? at;
    const m = l.match(/process=(\S+) reason=(\d+)/);
    if (m && at && ['4', '5', '6'].includes(m[2])) all.push({ app: m[1].split(':')[0], at, why: m[2] === '6' ? 'stopped answering' : 'crashed' });
  }
  return all.sort((a, b) => b.at.localeCompare(a.at));
}

const GB = 1024 ** 3;
const gb = (n: number) => `${(n / GB).toFixed(n < 10 * GB ? 1 : 0)} GB`;
/** What looks wrong, in a line each: the likeliest reason a phone is slow or an app doesn't work. */
export function problems(f: Facts, crashes: Crash[]): string[] {
  const p: string[] = [];
  if (!f.internet) p.push('It has no working internet');
  if (f.storage_free != null && f.storage_total && (f.storage_free < GB || f.storage_free / f.storage_total < 0.05)) p.push(`Its storage is almost full: ${gb(f.storage_free)} free of ${gb(f.storage_total)}`);
  if (f.memory_free != null && f.memory_total && f.memory_free / f.memory_total < 0.08) p.push(`Its memory is almost used up: ${gb(f.memory_free)} free of ${gb(f.memory_total)}`);
  if (f.temperature != null && f.temperature >= 43) p.push(`It is hot: ${Math.round(f.temperature)} °C`);
  if (f.battery != null && f.battery <= 15 && !f.charging) p.push(`Its battery is at ${f.battery}%, not charging`);
  if (f.up_days != null && f.up_days > 30) p.push(`It hasn't been restarted for ${Math.floor(f.up_days)} days`);
  const by = new Map<string, Crash[]>(); for (const c of crashes) by.set(c.app, [...by.get(c.app) ?? [], c]);
  for (const [app, c] of [...by].sort((a, b) => b[1].length - a[1].length).slice(0, 5)) p.push(`${app} ${c[0].why}${c.length > 1 ? ` ${c.length} times` : ''}, last on ${c[0].at.slice(0, 16)}`);
  return p;
}

// Settings that change by themselves, or because of this session.
const NOISE = /adb_wifi_enabled|adb_enabled|development_settings_enabled|time|_at$|last_|count|token|uuid|session|sync|usage|stats|battery|cached|next_alarm|night_mode_custom|screen_brightness|volume_|sem_|recent|history|boot_count|low_power|wifi_|ble_|bluetooth_|network_|ntp|zen_|config_|_state$|smart_suggest/i;
type Side = { apps: Record<string, string>; settings: Record<string, string> };
/** What is different on the phone now: apps, and settings somebody set. */
export function diff(was: Side, is: Side): string[] {
  const out: string[] = [];
  for (const [p, v] of Object.entries(is.apps)) if (!(p in was.apps)) out.push(`New app: ${p}`); else if (was.apps[p] !== v) out.push(`Updated: ${p}`);
  for (const p of Object.keys(was.apps)) if (!(p in is.apps)) out.push(`Removed: ${p}`);
  const v = (s: string | undefined) => (s === undefined ? 'nothing' : s.length > 40 ? `${s.slice(0, 40)}…` : s || 'empty');
  for (const k of new Set([...Object.keys(was.settings), ...Object.keys(is.settings)])) if (was.settings[k] !== is.settings[k] && !NOISE.test(k)) out.push(`Setting ${k.replace(' ', ': ')} is ${v(is.settings[k])} (was ${v(was.settings[k])})`);
  return out.slice(0, 40);
}
