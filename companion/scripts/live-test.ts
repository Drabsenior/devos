// Running Claude Code sessions (milestone 14): reading a transcript's steps and telling its state. Made-up transcript
// lines only; then one look at the sessions really running on this Mac (read-only).
// Usage: npx tsx scripts/live-test.ts <scratch dir>
const scratch = process.argv[2]; if (!scratch) throw new Error('scratch dir required');
process.env.DEVOS_DATA = `${scratch}/data/`; process.env.DEVOS_PROJECTS = `${scratch}/projects`;
const { parse, statusOf, transcriptDir, refresh } = await import('../src/live.ts');
const checks: string[] = []; const check = (n: string, ok: boolean, d = '') => { checks.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ` (${d})` : ''}`); console.log(checks.at(-1)); };
const L = (type: string, content: any, { message = {}, ...extra }: any = {}) => JSON.stringify({ type, timestamp: '2026-12-16T09:00:00Z', ...extra, message: { role: type, content, ...message } });
const text = [JSON.stringify({ type: 'ai-title', aiTitle: 'Fix the seat payment' }),
  L('user', 'fix the seat payment bug'),
  L('assistant', [{ type: 'text', text: 'Looking at it.' }, { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }], { message: { stop_reason: 'tool_use' } }),
  L('user', [{ type: 'tool_result', content: '2 failing', is_error: true }]),
  L('user', 'hi <system-reminder>x</system-reminder>', { isMeta: true }),
  L('assistant', [{ type: 'text', text: 'Fixed.' }], { message: { stop_reason: 'end_turn' } })].join('\n');
const p = parse(text);
check('title and steps: you, Claude, the tool, its result', p.title === 'Fix the seat payment' && p.steps.map(s => s.who).join(',') === 'you,claude,tool,result,claude', p.steps.map(s => s.who).join(','));
check('a tool call reads as a command', p.steps[2].text === 'Run: npm test' && p.steps[3].error === true);
check('its turn ended: replied (your move, nothing stuck)', statusOf(p.last, 5_000) === 'replied');
check('…and idle after half an hour', statusOf(p.last, 31 * 60_000) === 'idle');
const tool = JSON.parse(L('assistant', [{ type: 'tool_use', name: 'Bash', input: {} }], { message: { stop_reason: 'tool_use' } }));
check('a tool just started: running a tool', statusOf(tool, 3_000) === 'running_tool');
check('a tool quiet for a minute with no command running: waiting (likely a permission prompt)', statusOf(tool, 60_000, false) === 'waiting');
check('…with its command still running: running a tool', statusOf(tool, 60_000, true) === 'running_tool');
check('after your prompt: working', statusOf(JSON.parse(L('user', 'go')), 2_000) === 'working');
check('after /usage: your turn, not working', statusOf(JSON.parse(L('user', '<command-name>/usage</command-name>')), 2_000) === 'replied');
check('after compacting: your turn', statusOf(JSON.parse(L('user', '<local-command-stdout>Compacted </local-command-stdout>')), 2_000) === 'replied');
check('after Esc: your turn', statusOf(JSON.parse(L('user', [{ type: 'text', text: '[Request interrupted by user]' }])), 2_000) === 'replied');
check('a prompt quiet for half an hour: idle', statusOf(JSON.parse(L('user', 'go')), 31 * 60_000) === 'idle');
check("a folder's transcripts are found by Claude Code's naming", transcriptDir('/Users/a/my.app').endsWith('/-Users-a-my-app'));
const live = await refresh();
check('the sessions running on this Mac are found (this test runs inside one)', live.length >= 1, live.map(s => `${s.project}:${s.status}`).join(', '));
console.log(`\n${checks.filter(c => c.startsWith('PASS')).length}/${checks.length} passed`);
process.exit(0);
