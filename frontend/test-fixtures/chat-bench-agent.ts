// A fake Claude CLI for chat-bench.ts. "history N" completes one turn at once
// and "stream" paces the measured turn on a fixed schedule. It logs when it
// wrote each streamed event to ~/chat-bench-emit.json. It makes no requests.
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export const DELTA_MS = 40;
const TOOL_MS = 80;
const SEGMENTS = 10;
export const SEGMENT_TOKENS = 48;
const WORDS = ['amber', 'birch', 'cedar', 'delta', 'ember', 'frost', 'grove'];

export interface Tool {
  id: string;
  name: string;
  input: Record<string, string>;
  output: string;
}
interface Segment {
  pieces: string[];
  tools: Tool[];
}

/** 48 numbered tokens in a paragraph, a list and a code block. */
function pieces(prefix: string, segment: number) {
  return Array.from({ length: SEGMENT_TOKENS }, (_, i) => {
    let lead = '';
    if (i >= 24 && i < 36 && i % 4 === 0) lead = i === 24 ? '\n\n- ' : '\n- ';
    if (i === 36) lead = '\n\n```\n';
    if (i === 42) lead = '\n';
    const n = segment * SEGMENT_TOKENS + i;
    return `${lead}${prefix}${String(n).padStart(6, '0')} ${WORDS[n % WORDS.length]} ${i === 47 ? '\n```' : ''}`;
  });
}

function tools(prefix: string, segment: number): Tool[] {
  const id = `${prefix}${String(segment).padStart(6, '0')}`;
  const output = Array.from({ length: 12 }, (_, i) => `check ${i} of ${id} passed without any warnings`).join('\n');
  const lines = (word: string) => Array.from({ length: 6 }, (_, i) => `const ${word}${i} = ${i};\n`).join('');
  return [
    { id: `run-${id}`, name: 'Bash', input: { command: `run-${id}`, description: 'Run the checks' }, output },
    {
      id: `edit-${id}`,
      name: 'Edit',
      input: { file_path: `/src/edit-${id}.ts`, old_string: lines('before'), new_string: lines('after') },
      output: 'Edited.',
    },
  ];
}

const segment = (prefix: string, index: number, withTools: boolean): Segment => ({
  pieces: pieces(prefix, index),
  tools: withTools ? tools(prefix, index) : [],
});
/** Text, two tools, text: six rows with the prompt and turn end. */
export const historyTurn = (turn: number) => [segment('h', turn * 2, true), segment('h', turn * 2 + 1, false)];
/** The same mix, for 10 texts with tools between them: 30 rows. */
export const streamTurn = () => Array.from({ length: SEGMENTS }, (_, i) => segment('s', i, i < SEGMENTS - 1));

export interface Emitted {
  /** Wall time each token, tool call and tool result was written. */
  tokens: number[];
  calls: number[];
  results: number[];
  /** Furthest behind the schedule a write ran. */
  lateMs: number;
  ended: number;
}

const now = () => performance.timeOrigin + performance.now();
const write = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);

async function turn(segments: Segment[], session: string, paced: boolean) {
  const log: Emitted = { tokens: [], calls: [], results: [], lateMs: 0, ended: 0 };
  let due = performance.now();
  const wait = async (ms: number) => {
    if (!paced) return;
    due += ms;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - performance.now())));
    log.lateMs = Math.max(log.lateMs, performance.now() - due);
  };
  const assistant = (id: string, content: unknown) =>
    write({ type: 'assistant', message: { id, model: 'fake-opus', content: [content] }, session_id: session });
  const stream = (event: unknown) => write({ type: 'stream_event', event, session_id: session });
  for (const { pieces, tools } of segments) {
    const id = `msg_${pieces[0].slice(0, 7)}`;
    if (paced) {
      stream({ type: 'message_start', message: { id, model: 'fake-opus' } });
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      for (const text of pieces) {
        await wait(DELTA_MS);
        log.tokens.push(now());
        stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
      }
      await wait(DELTA_MS);
    }
    assistant(id, { type: 'text', text: pieces.join('') });
    if (paced) stream({ type: 'content_block_stop', index: 0 });
    for (const { output, ...tool } of tools) {
      await wait(DELTA_MS);
      log.calls.push(now());
      assistant(id, { type: 'tool_use', ...tool });
      await wait(TOOL_MS);
      log.results.push(now());
      const content = [{ type: 'tool_result', tool_use_id: tool.id, content: output }];
      write({ type: 'user', message: { role: 'user', content }, session_id: session });
    }
  }
  await wait(DELTA_MS);
  log.ended = now();
  write({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: session });
  if (paced) writeFileSync(join(homedir(), 'chat-bench-emit.json'), JSON.stringify(log));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === '--version') {
    console.log('2.1.336 (Claude Code)');
    process.exit();
  }
  // The server also probes the CLI for models and limits.
  if (args[0] !== '-p' || args[1] !== '--input-format') process.exit(2);
  const session = args[args.indexOf('--session-id') + 1];
  for await (const line of createInterface({ input: process.stdin })) {
    const message = JSON.parse(line);
    if (message.type === 'control_request') {
      const response = message.request.subtype === 'get_settings' ? { applied: { model: 'fake-opus' } } : {};
      write({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
    } else if (message.type === 'user') {
      const text: string = message.message.content[0].text;
      const history = /^history (\d+)$/.exec(text);
      if (!history && text !== 'stream') throw new Error(`unexpected prompt: ${text}`);
      write({ ...message, session_id: session, isReplay: true });
      await turn(history ? historyTurn(Number(history[1])) : streamTurn(), session, !history);
    }
  }
}
