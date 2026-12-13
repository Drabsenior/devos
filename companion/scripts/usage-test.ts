// The usage rules (ADR 0004) on made-up readings: freshest wins, a lagging poll can't lower a task reading, a window
// past its reset has no value, warnings fire once per threshold, and task tokens add up. No Claude calls.
// Usage: npx tsx scripts/usage-test.ts <scratch dir>
import { rmSync, mkdirSync } from 'node:fs';

const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
rmSync(scratch, { recursive: true, force: true }); mkdirSync(scratch, { recursive: true });
process.env.DEVOS_DATA = `${scratch}/data/`;
const { db, now } = await import('../src/db.ts');
const { onRateLimitEvent, addTaskTokens, usageStatus } = await import('../src/usage.ts');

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
addTaskTokens('t0000001', { 'claude-haiku-5-5': { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 4000 } });
addTaskTokens('t0000001', { 'claude-haiku-5-5': { inputTokens: 50, outputTokens: 5, cacheReadInputTokens: 4000, cacheCreationInputTokens: 0 } });
const tok = JSON.parse((db.prepare('select tokens from tasks where id = ?').get('t0000001') as any).tokens)['claude-haiku-5-5'];
check('task tokens add up over runs', tok.in === 150 && tok.out === 15 && tok.cache_read === 4000 && tok.cache_write === 4000, JSON.stringify(tok));
const s = usageStatus();
check('spend summary counts the task', s.today.tasks === 1 && s.top_tasks[0]?.id === 't0000001');

console.log(`${checks.join('\n')}\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(0);
