import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { outputUrl, receiveOutput } from './src/lib/socketOutput';

const header = '{"type":"compression","format":"deflate"}';
const big = '⚡ abc '.repeat(100_000);
const local = 'ws://localhost:5173';
const remote = 'wss://host.example.ts.net';

function compressed(text: string, pane = false) {
  const bytes = deflateSync(text);
  return new Uint8Array(pane ? Buffer.concat([Buffer.from([1]), bytes]) : bytes).buffer;
}

function connection(pane: boolean, seen: string[]) {
  const closed = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const socket = { close: () => closed.resolve() } as WebSocket;
  const dispose = receiveOutput(socket, {
    binary: pane ? (bytes) => seen.push(new TextDecoder().decode(bytes)) : undefined,
    text: (data) => {
      seen.push(data);
      if (data === 'end') done.resolve();
    },
  });
  return {
    send: (data: unknown) => socket.onmessage!({ data } as MessageEvent),
    done: done.promise,
    closed: closed.promise,
    dispose,
  };
}

for (const path of ['/ws/pane/id?mirror=1', '/ws/chat/id?chat=id&since=3', '/ws/control?color_mode=dark']) {
  const pane = path.startsWith('/ws/pane');
  test(path + ' only requests compression away from loopback or through the relay', () => {
    for (const origin of [local, 'ws://127.0.0.2', 'ws://[::1]', 'ws://app.localhost']) {
      expect(new URL(outputUrl(origin + path)).searchParams.get('deflate')).toBe('relay');
    }
    for (const origin of [remote, 'ws://100.64.0.1', 'wss://machine.oodi.test', 'ws://127.0.0.1.example']) {
      expect(outputUrl(origin + path)).toBe(origin + path + '&deflate=remote');
    }
  });

  test(path + ' synchronous plain output and ordered deflate across reconnects', async () => {
    const seen: string[] = [];
    const first = connection(pane, seen);
    const raw = (text: string) => (pane ? new TextEncoder().encode(text).buffer : text);
    first.send(raw(big));
    first.send(raw('x'));
    expect(seen).toEqual([big, 'x']);
    first.dispose();
    for (let attempt = 0; attempt < 2; attempt++) {
      seen.length = 0;
      const next = connection(pane, seen);
      if (pane) next.send(header);
      const small = pane ? new Uint8Array([0, 120]).buffer : 'x';
      next.send(small);
      expect(seen).toEqual(['x']);
      next.send(compressed(big, pane));
      next.send('middle');
      next.send(small);
      next.send(compressed('second', pane));
      next.send('end');
      await next.done;
      expect(seen).toEqual(['x', big, 'middle', 'x', 'second', 'end']);
      next.send(compressed('stale', pane));
      next.dispose();
    }
    const broken = connection(pane, seen);
    if (pane) broken.send(header);
    broken.send(new Uint8Array([1, 2, 3]).buffer);
    broken.send('stale');
    await broken.closed;
    expect(seen).not.toContain('stale');
  });
}

for (const pane of [false, true]) {
  test(`handler errors keep queued ${pane ? 'pane' : 'JSON'} messages flowing`, async () => {
    const seen: string[] = [];
    const errors: unknown[] = [];
    const original = globalThis.reportError;
    globalThis.reportError = (error) => errors.push(error);
    const done = Promise.withResolvers<void>();
    const socket = { close: () => done.reject(new Error('socket closed')) } as WebSocket;
    const receive = (data: string) => {
      seen.push(data);
      if (data === 'end') done.resolve();
      else if (data !== 'next') throw new Error(data);
    };
    const dispose = receiveOutput(socket, {
      text: receive,
      binary: pane ? (bytes) => receive(new TextDecoder().decode(bytes)) : undefined,
    });
    const send = (data: unknown) => socket.onmessage!({ data } as MessageEvent);
    try {
      if (pane) send(header);
      send('plain');
      send(compressed('compressed', pane));
      send('queued text');
      send(compressed('next', pane));
      send('end');
      await done.promise;
      expect(seen).toEqual(['plain', 'compressed', 'queued text', 'next', 'end']);
      expect(errors).toEqual([new Error('plain'), new Error('compressed'), new Error('queued text')]);
    } finally {
      dispose();
      globalThis.reportError = original;
    }
  });
}

test('invalid UTF-8 closes a compressed JSON socket', async () => {
  const seen: string[] = [];
  const client = connection(false, seen);
  client.send(new Uint8Array(deflateSync(new Uint8Array([0xff]))).buffer);
  client.send('stale');
  await client.closed;
  expect(seen).toEqual([]);
});

test('an unknown pane tag rejects even valid deflate and stops queued output', async () => {
  const seen: string[] = [];
  const client = connection(true, seen);
  const invalid = compressed('bad tag', true);
  new Uint8Array(invalid)[0] = 2;
  client.send(header);
  client.send(compressed('first', true));
  client.send(invalid);
  client.send('end');
  await Promise.race([client.done, client.closed]);
  expect(seen).toEqual(['first']);
});
