// A small stand-in for the `claude` program, for the manager's tests: it speaks Claude Code's protocol, asks DevOS's hooks and
// permissions as Claude Code does, and does what the message says, so a whole conversation runs without a Claude call.
// In a chat: `CALL tool {…}` calls that DevOS tool the way Claude Code does (hooks, then the permission question, then the
// tool); `SNEAK tool {…}` calls it without asking anyone; `BASH …` asks about a command. In a build: it adds a file. What it
// was told at the start is in <scratch>/told.json.
import { chmodSync, writeFileSync } from 'node:fs';

/** Write it as <scratch>/claude (for DEVOS_CLAUDE). */
export function standIn(scratch: string) {
  writeFileSync(`${scratch}/claude`, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('2.1.0 (stand-in)'); process.exit(0); }
const fs = require('fs'), id = 's' + process.pid, waits = new Map(); let hooks = [], n = 0, told = '';
const say = o => process.stdout.write(JSON.stringify(o) + '\\n');
const ask = request => new Promise(r => { const rid = 'r' + ++n; waits.set(rid, r); say({ type: 'control_request', request_id: rid, request }); });
const assistant = content => say({ type: 'assistant', session_id: id, parent_tool_use_id: null, uuid: 'u' + ++n, message: { id: 'm' + n, type: 'message', role: 'assistant', model: 'stand-in', content, stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
const end = text => { assistant([{ type: 'text', text }]); say({ type: 'result', subtype: 'success', is_error: false, result: text, num_turns: 1, total_cost_usd: 0, duration_ms: 1, session_id: id, usage: { input_tokens: 1, output_tokens: 1 } }); };
const permitted = async (tool_name, tool_input) => {
  const tool_use_id = 't' + ++n; assistant([{ type: 'tool_use', id: tool_use_id, name: tool_name, input: tool_input }]);
  let asks = false;
  for (const h of hooks.filter(h => !h.matcher || new RegExp('^(' + h.matcher + ')$').test(tool_name))) for (const callback_id of h.hookCallbackIds) {
    const r = await ask({ subtype: 'hook_callback', callback_id, tool_use_id, input: { hook_event_name: 'PreToolUse', tool_name, tool_input, session_id: id, cwd: process.cwd() } });
    const d = r.response?.hookSpecificOutput; if (d?.permissionDecision === 'deny') return { no: d.permissionDecisionReason }; if (d?.permissionDecision === 'ask') asks = true;
  }
  if (!asks && tool_name.startsWith('mcp__')) return { input: tool_input };
  const r = (await ask({ subtype: 'can_use_tool', tool_name, input: tool_input, tool_use_id })).response;
  return r.behavior === 'allow' ? { input: r.updatedInput } : { no: r.message };
};
const mcp = message => ask({ subtype: 'mcp_message', server_name: 'devos', message: { jsonrpc: '2.0', id: ++n, ...message } }).then(r => r.response.mcp_response);
const call = async (name, args) => {
  await mcp({ method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stand-in', version: '1' } } });
  const r = await mcp({ method: 'tools/call', params: { name, arguments: args } }); return r.error ? 'ERROR ' + r.error.message : r.result.content.map(c => c.text).join(' ');
};
const turn = async text => {
  say({ type: 'system', subtype: 'init', session_id: id, model: 'claude-haiku-stand-in', permissionMode: 'default', cwd: process.cwd(), tools: [], mcp_servers: [] });
  // As someone would say it (the app's own test): "Build …" and "Merge "…"" call the tool, with the id from what it was told.
  const inBuild = /devos-worktrees|builds/.test(process.cwd()), words = text.split('Developer: ').pop(), b = !inBuild && words.match(/^Build (.+)$/i), g = !inBuild && words.match(/^Merge "(.+)"$/i), title = s => s[0].toUpperCase() + s.slice(1);
  const known = g && told.match(new RegExp('\\\\[([a-z]+:[0-9a-f]+)\\\\] ' + g[1].replace(/[^\\w ]/g, '.') + ':'));
  const last = b ? 'CALL start_build ' + JSON.stringify({ title: title(b[1]).slice(0, 60), instructions: 'Build ' + b[1] + '. Keep it simple, and check it on a small phone.' }) : known ? 'CALL merge_build ' + JSON.stringify({ record: known[1] }) : words, m = last.match(/^(CALL|SNEAK|BASH) (\\S+) ?([\\s\\S]*)$/);
  if (!m) { if (inBuild) { if (/WAIT/.test(text)) await new Promise(r => setTimeout(r, 2500)); fs.appendFileSync('work.txt', 'work ' + process.pid + '\\n'); return end('Added work.txt.\\n\\nRun the app to see it.'); } return end(/merged\\?$/.test(last) ? '**Waiting to be merged:** ' + ((told.match(/To merge, (\\d+)/) ?? [])[1] ?? 'nothing') : 'You said: ' + last); }
  if (m[1] === 'BASH') { const p = await permitted('Bash', { command: m[2] + ' ' + m[3] }); return end(p.no ? 'REFUSED ' + p.no : 'RAN'); }
  const args = JSON.parse(m[3]); if (m[1] === 'SNEAK') return end('TOOL ' + await call(m[2], args));
  const p = await permitted('mcp__devos__' + m[2], args); end(p.no ? 'REFUSED ' + p.no : 'TOOL ' + await call(m[2], p.input));
};
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_response') { waits.get(m.response.request_id)?.(m.response); return; }
  if (m.type === 'control_request') {
    if (m.request.subtype === 'initialize') { hooks = m.request.hooks?.PreToolUse ?? []; told = JSON.stringify(m.request); fs.writeFileSync(${JSON.stringify(scratch)} + '/told.json', JSON.stringify({ ...m.request, args: process.argv.slice(2), cwd: process.cwd() })); }
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
    if (m.request.subtype === 'interrupt') { say({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, total_cost_usd: 0, session_id: id }); setTimeout(() => process.exit(0), 50); }
  } else if (m.type === 'user') { const c = m.message.content; turn(typeof c === 'string' ? c : c.map(x => x.text ?? '').join('')).catch(e => end('STAND-IN FAILED ' + e.stack)); }
}).on('close', () => process.exit(0));
`);
  chmodSync(`${scratch}/claude`, 0o755);
}
