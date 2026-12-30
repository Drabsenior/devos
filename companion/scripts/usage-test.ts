// The usage rules (ADR 0004) on made-up readings: freshest wins, a lagging poll can't lower a task reading, a window
// past its reset has no value, warnings fire once per threshold, and task tokens add up. No Claude calls.
// Usage: npx tsx scripts/usage-test.ts <scratch dir>
import { rmSync, mkdirSync } from 'node:fs';

const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`;
const { db, now } = await import('../src/db.ts');
const { onRateLimitEvent, addTaskTokens, totalsOf, usageStatus, windowNotices, setNotifySettings } = await import('../src/usage.ts');

const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`);
const win = (w: string) => usageStatus().windows.find(x => x!.window === w)!;
const reading = (source: string, w: string, pct: number, resets: string, agoMin = 0) => db.prepare('insert into usage_readings (at, source, window, utilization, resets_at) values (?, ?, ?, ?, ?)')
  .run(new Date(Date.now() - agoMin * 60_000).toISOString(), source, w, pct, resets);
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

const R = inHours(3);
reading('task', 'five_hour', 60, R, 10);
reading('poll', 'five_hour', 55.2, R, 2);
let w = win('five_hour');
check('a lagging poll does not lower a task reading', w.utilization === 60 && w.poll_lagging === true, `${w.utilization}% from ${w.source}`);
reading('poll', 'five_hour', 62.4, R, 0);
w = win('five_hour');
check('a newer, higher poll wins', w.utilization === 62.4 && !w.poll_lagging && !w.stale, `${w.utilization}%`);

reading('poll', 'seven_day', 40, inHours(-1), 70);
w = win('seven_day');
check('a window past its reset has no value', w.utilization === null && !!w.reset_since && w.stale === true);

const R2 = Math.floor(Date.now() / 1000) + 4 * 3600;
onRateLimitEvent({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.71, resetsAt: R2 }, seven_day: { utilization: 0.30, resetsAt: R2 + 86400 } } });
w = win('five_hour');
check('rate_limit_event (unifiedWindows, 0-1) is read as percent', w.utilization === 71 && w.source === 'reported with a task', `${w.utilization}%`);
const alerts = () => db.prepare("select threshold from usage_alerts where window = 'five_hour'").all().map((r: any) => r.threshold);
check('crossing 70% records one warning', JSON.stringify(alerts()) === '[70]', JSON.stringify(alerts()));
onRateLimitEvent({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.72, resetsAt: R2 } } });
check('the same threshold does not warn twice', JSON.stringify(alerts()) === '[70]');
onRateLimitEvent({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.93, resetsAt: R2 });
check('the typed single-window form works, 90% warns too', win('five_hour').utilization === 93 && JSON.stringify(alerts()) === '[70,90]', JSON.stringify(alerts()));

db.prepare('insert into tasks (id, project, prompt, status, cost_usd, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?)').run('t0000001', 'project-a', 'x', 'done', 0.01, now(), now());
addTaskTokens('t0000001', totalsOf({ 'claude-haiku-5-5': { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 4000 } }, 0).models);
addTaskTokens('t0000001', totalsOf({ 'claude-haiku-5-5': { inputTokens: 50, outputTokens: 5, cacheReadInputTokens: 4000, cacheCreationInputTokens: 0 } }, 0).models);
const tok = JSON.parse((db.prepare('select tokens from tasks where id = ?').get('t0000001') as any).tokens)['claude-haiku-5-5'];
check('task tokens add up over runs', tok.in === 150 && tok.out === 15 && tok.cache_read === 4000 && tok.cache_write === 4000, JSON.stringify(tok));
const s = usageStatus();
check('spend summary counts the task', s.today.tasks === 1 && s.top_tasks[0]?.id === 't0000001' && s.today.tasks_tokens === 8165, `${s.today.tasks_tokens}`);

// Notifications about the windows themselves: ending soon, limit reached, reset; each once, each can be switched off.
db.exec('delete from usage_readings; delete from usage_notices;');
const pushed: string[] = []; const send = (title: string, body: string) => { pushed.push(`${title}: ${body}`); };
const T0 = Date.now(); const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
reading('poll', 'five_hour', 40, at(90)); reading('poll', 'seven_day', 50, at(3 * 24 * 60));
check('nothing to say mid-session', windowNotices(T0, send).length === 0);
check('30 min before the session resets: "ends in"', windowNotices(T0 + 65 * 60_000, send).join() === 'five_hour:soon' && /session ends in 25 min/.test(pushed.at(-1)!), pushed.at(-1));
check('…only once', windowNotices(T0 + 70 * 60_000, send).length === 0);
check('a session that ended under half used resets quietly', windowNotices(T0 + 95 * 60_000, send).length === 0);
reading('poll', 'five_hour', 100, at(300));
check('the limit reached is said once, with the reset time', windowNotices(T0 + 100 * 60_000, send).join() === 'five_hour:limit' && /limit reached/.test(pushed.at(-1)!) && windowNotices(T0 + 101 * 60_000, send).length === 0, pushed.at(-1));
check('…and its reset too ("a fresh session")', windowNotices(T0 + 301 * 60_000, send).join() === 'five_hour:reset' && /reset/.test(pushed.at(-1)!), pushed.at(-1));
check('a day before the week resets: "ends in", with what is unused', windowNotices(T0 + 2 * 24 * 60 * 60_000 + 60_000, send).includes('seven_day:soon') && /50% unused/.test(pushed.at(-1)!), pushed.at(-1));
check('the new week is announced', windowNotices(T0 + 3 * 24 * 60 * 60_000 + 60_000, send).includes('seven_day:reset'));
db.exec('delete from usage_readings; delete from usage_notices;');
setNotifySettings({ soon: false, limit: false, reset: false });
reading('poll', 'five_hour', 100, at(20));
check('switched off: nothing', windowNotices(T0, send).length === 0);
check('the switches are in the usage status', JSON.stringify(usageStatus().notify) === JSON.stringify({ percent: true, soon: false, limit: false, reset: false }));

console.log(`${checks.join('\n')}\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(0);
