// Buttons under what Claude says (asked 2026-12-23: "instead of typing out everything … an option button … not just here,
// across the platform"): when a chat reply or a finished build ends with a question, Claude gives its answers as
// options; a tap sends one as the developer's message, holding picks several, and tapping another afterwards replaces the
// first (ADR 0031). Nothing waits for it, so it also works hours later. Questions a
// build can't go on without are AskUserQuestion's, and a push or deploy has its own card (asks.ts).
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

export type Option = { label: string; send: string };
export const OPTIONS_TOOL = 'mcp__devos__offer_options', BUILD_TOOL = 'mcp__devos__start_build';

export const optionsTool = (save: (options: Option[]) => void) => tool('offer_options',
  'Show the developer the answers to the question your reply ends with, as buttons under it: 2, or 3 or 4 only when there really are that many. One tap sends that answer as their next message; they can also hold to pick several, which you get as a numbered list to do in that order, as one task. They can tap another afterwards to change their mind. '
  + 'Call it just BEFORE you write your final reply, then write the reply, question included. For a yes or no, a choice, or what to do next.',
  { options: z.array(z.object({
    label: z.string().describe('The button: 1 to 5 words, e.g. "Yes, fix it", "Only the footer", "Not now"'),
    send: z.string().optional().describe('What picking it says to you, complete enough to act on by itself, e.g. "Yes, add .env to the .gitignore". The label when left out.') })).min(2).max(4) },
  async a => {
    const options = a.options.map(o => ({ label: o.label.trim().slice(0, 60), send: (o.send?.trim() || o.label.trim()).slice(0, 500) })).filter(o => o.label);
    if (options.length < 2) return { content: [{ type: 'text' as const, text: 'Not shown: give at least two answers.' }], isError: true };
    save(options);
    return { content: [{ type: 'text' as const, text: 'They show as buttons under your reply. Now write the reply (if you already wrote it in full, just end).' }] };
  }, { alwaysLoad: true });

/** Told to chats and builds alike. */
export const OPTIONS_RULE = `When what you write ends with a question they can answer by choosing (yes or no, which one, what next), call the
  devos offer_options tool with the answers just before you write it, as few as will do: they tap one instead of typing. Never ask
  them to type "yes", "confirm", "go ahead" or a command back to you.`;

export const DEPLOY_RULE = `When they told you to push, deploy or publish, don't ask for their go-ahead in words: run the command. DevOS holds it, shows
  them the whole command with a button (Deploy, Push…) and waits for their tap; then it runs and you carry on. Give the
  command a plain \`description\`: it is the card's headline. Each push or deploy is a tap, so put steps that belong
  together in one command (joined with &&), and check afterwards that it worked.`;

/** What was said and called in the same message as the buttons. Claude Code's result holds only the last message, so a
 *  reply written before the tool call would be lost; and asking which one while starting a build is a contradiction
 *  (2026-12-23: Haiku answered a plain question with buttons and, beside them, a "placeholder" build). */
export function beforeOptions() {
  const said = new Map<string, string>(), called = new Map<string, Set<string>>(); let kept = '', lastBuild = '';
  return {
    see(m: any) {
      if (m.type !== 'assistant' || m.parent_tool_use_id) return;
      const mid = String(m.message?.id ?? '');
      for (const b of m.message?.content ?? []) {
        if (b.type === 'text') said.set(mid, `${said.get(mid) ?? ''}${b.text}`);
        if (b.type === 'tool_use') called.set(mid, (called.get(mid) ?? new Set()).add(b.name));
        if (b.type === 'tool_use' && b.name === BUILD_TOOL) lastBuild = mid;
        if (b.type === 'tool_use' && b.name === OPTIONS_TOOL) kept = (said.get(mid) ?? '').trim();
      }
    },
    /** The build being started was called for beside the buttons: they haven't chosen yet. */
    askedWhileBuilding: () => !!called.get(lastBuild)?.has(OPTIONS_TOOL),
    whole(result: string) { return !kept || result.includes(kept) ? result : result.length > kept.length ? result : `${kept}\n\n${result}`.trim(); },
  };
}
