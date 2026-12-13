import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import status from '../extras/opencode/oodi.js';
import context from '../extras/opencode/oodi-context.js';

test('OpenCode only reports pane events and keeps their order', async () => {
  const env = {
    OODI_CHAT_HOST: '1',
    OODI_API_URL: 'http://localhost:1234',
    OODI_AUTH_TOKEN: 'test',
    OODI_PANE_ID: 'pane',
  };
  const previous = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
  const fetch = globalThis.fetch;
  const posts = [];
  try {
    delete process.env.OODI_PANE_ID;
    expect(await status()).toEqual({});
    expect(await context()).toEqual({});
    Object.assign(process.env, env);
    expect(await status()).toEqual({});
    delete process.env.OODI_CHAT_HOST;
    globalThis.fetch = async (url, options) => {
      posts.push({ url, ...options });
      if (posts.length === 1) throw new Error('offline');
      return new Response(null, { status: 204 });
    };
    const { event } = await status();
    const emit = (type, properties = {}) =>
      event({ event: { type, properties: { sessionID: 'root', ...properties } } });
    const busy = { status: { type: 'busy' } };
    await Promise.all([
      emit('session.created'),
      emit('session.status', busy),
      emit('session.created', { sessionID: 'child', info: { parentID: 'root' } }),
      emit('session.status', { sessionID: 'child', ...busy }),
      emit('session.updated', { sessionID: 'nested', info: { parentID: 'child' } }),
      emit('permission.asked', {
        sessionID: 'child',
        permission: 'bash',
        patterns: ['pwd'],
        tool: { callID: 'a', messageID: 'private' },
        metadata: { description: 'private' },
      }),
      emit('session.status', busy),
      emit('message.part.updated', { part: { type: 'text', text: 'private' } }),
      emit('message.part.updated', {
        sessionID: 'child',
        part: { type: 'tool', callID: 'a', state: { status: 'completed', output: 'private' } },
      }),
      emit('question.asked', {
        sessionID: 'nested',
        questions: [{ question: 'private' }],
        tool: { callID: 'q', messageID: 'private' },
      }),
      emit('message.part.updated', {
        sessionID: 'nested',
        part: { type: 'tool', callID: 'q', state: { status: 'error', error: 'private' } },
      }),
      emit('session.error', { sessionID: 'nested', error: { name: 'private' } }),
      emit('session.idle', { sessionID: 'child' }),
      emit('permission.asked', { sessionID: 'child', id: 'p1', permission: 'edit' }),
      emit('permission.replied', { sessionID: 'child', requestID: 'p1', reply: 'once' }),
      emit('question.asked', { id: 'q1', questions: [{ question: 'private' }] }),
      emit('question.replied', { requestID: 'q1', answers: [['private']] }),
      emit('question.asked', { sessionID: 'child', id: 'q2' }),
      emit('question.rejected', { sessionID: 'child', requestID: 'q2' }),
      emit('session.idle'),
      emit('session.status', busy),
      emit('session.error', { error: { name: 'APIError', data: { message: 'private' } } }),
      emit('session.idle'),
    ]);
  } finally {
    globalThis.fetch = fetch;
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const events = posts.map(({ body }) => JSON.parse(body));
  expect(events.map(({ type }) => type)).toEqual([
    'session.created',
    'session.status',
    'permission.asked',
    'message.part.updated',
    'question.asked',
    'message.part.updated',
    'permission.asked',
    'permission.replied',
    'question.asked',
    'question.replied',
    'question.asked',
    'question.rejected',
    'session.idle',
    'session.status',
    'session.error',
  ]);
  expect(events[2].properties).toEqual({
    sessionID: 'root',
    permission: 'bash',
    patterns: ['pwd'],
    tool: { callID: 'a' },
  });
  expect(events[3].properties.part.callID).toBe('a');
  expect(events[4].properties).toEqual({ sessionID: 'root', tool: { callID: 'q' } });
  expect(events[5].properties.part.callID).toBe('q');
  for (const i of [6, 8, 10]) {
    expect(events[i].properties.id).toBeDefined();
    expect(events[i + 1].properties.requestID).toBe(events[i].properties.id);
  }
  for (const { url, headers, body } of posts) {
    expect(url).toBe('http://localhost:1234/api/panes/pane/notify');
    expect(headers.Authorization).toBe('Bearer test');
    expect(headers['X-Oodi-Agent-Pid']).toBe(String(process.pid));
    expect(JSON.parse(body).properties.sessionID).toBe('root');
    expect(body).not.toContain('private');
  }
});

test.skipIf(process.platform === 'win32')('OpenCode fetches context once per root session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oodi-context-'));
  const bin = join(dir, 'oodi');
  const { OODI_PANE_ID, OODI_BIN } = process.env;
  try {
    writeFileSync(
      bin,
      `#!/bin/sh
echo "$@" >> "$0.calls"
echo '{"hookSpecificOutput":{"additionalContext":"pane"}}'
`,
      { mode: 0o755 },
    );
    process.env.OODI_PANE_ID = 'pane';
    process.env.OODI_BIN = bin;
    const hooks = await context();
    const transform = async (sessionID) => {
      const output = { system: [] };
      await hooks['experimental.chat.system.transform']({ sessionID }, output);
      return output.system;
    };
    await hooks.event({
      event: {
        type: 'session.created',
        properties: { info: { id: 'child', parentID: 'root' } },
      },
    });
    expect(await Promise.all(['root', 'child', 'other', 'root'].map(transform))).toEqual([
      ['pane'],
      [],
      ['pane'],
      ['pane'],
    ]);
    expect(await transform('other')).toEqual(['pane']);
    await hooks.event({ event: { type: 'session.deleted', properties: { sessionID: 'root' } } });
    expect(await transform('root')).toEqual(['pane']);
    expect(readFileSync(bin + '.calls', 'utf8')).toBe('skill context --agent opencode\n'.repeat(3));
  } finally {
    if (OODI_BIN === undefined) delete process.env.OODI_BIN;
    else process.env.OODI_BIN = OODI_BIN;
    if (OODI_PANE_ID === undefined) delete process.env.OODI_PANE_ID;
    else process.env.OODI_PANE_ID = OODI_PANE_ID;
    rmSync(dir, { recursive: true });
  }
});
