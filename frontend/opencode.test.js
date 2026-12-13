import { expect, test } from 'bun:test';
import status from '../extras/opencode/oodi.js';
import context from '../extras/opencode/oodi-context.js';

test('OpenCode only reports pane events and keeps their order', async () => {
  const env = {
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
      emit('permission.asked', { permission: 'bash', tool: { callID: 'a' } }),
      emit('session.status', busy),
      emit('message.part.updated', { part: { type: 'text', text: 'private' } }),
      emit('message.part.updated', {
        part: { type: 'tool', callID: 'a', state: { status: 'completed', output: 'private' } },
      }),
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
  expect(posts.map(({ body }) => JSON.parse(body).type)).toEqual([
    'session.created',
    'session.status',
    'permission.asked',
    'message.part.updated',
    'session.idle',
    'session.status',
    'session.error',
  ]);
  for (const { url, headers, body } of posts) {
    expect(url).toBe('http://localhost:1234/api/panes/pane/notify');
    expect(headers.Authorization).toBe('Bearer test');
    expect(headers['X-Oodi-Agent-Pid']).toBe(String(process.pid));
    expect(body).not.toContain('private');
  }
});
