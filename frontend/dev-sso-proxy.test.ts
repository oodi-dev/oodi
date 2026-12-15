import { afterAll, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const cache = mkdtempSync(path.join(tmpdir(), 'oodi-sso-proxy-'));
afterAll(() => rmSync(cache, { recursive: true, force: true }));

/** Vite with this checkout's config and all its debug output, to `backend`. */
async function startVite(backend: number) {
  const script = `
    import { createServer } from 'vite';
    const server = await createServer({
      cacheDir: ${JSON.stringify(cache)},
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { host: '127.0.0.1', port: 0 },
    });
    await server.listen();
    console.log('READY ' + server.httpServer.address().port);`;
  const child = spawn('bun', ['-e', script], {
    cwd: import.meta.dir,
    env: { ...process.env, DEBUG: 'vite:*', OODI_BACKEND_PORT: String(backend), OODI_TEST_TLS: '' },
  });
  let log = '';
  const port = await new Promise<string>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      log += chunk;
      const ready = /READY (\d+)/.exec(log);
      if (ready) resolve(ready[1]);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', () => reject(new Error(`Vite exited:\n${log}`)));
  });
  return {
    get: (target: string) => fetch(`http://127.0.0.1:${port}${target}`, { redirect: 'manual' }),
    /** Its output, once it has ended. */
    async stop() {
      const closed = new Promise((resolve) => child.once('close', resolve));
      child.kill();
      await closed;
      return log;
    },
  };
}

const callback = '/sso/callback?code=synthetic-code&state=synthetic-state';

test('the dev server forwards the callback whole, and never logs its code', async () => {
  let seen = '';
  const backend = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      seen = `${request.headers.get('host')} ${url.pathname}${url.search}`;
      const headers = new Headers({ Location: '/connect/login' });
      headers.append('Set-Cookie', 'a=1');
      headers.append('Set-Cookie', 'b=2');
      return new Response(null, { status: 303, headers });
    },
  });
  const port = backend.port!;
  const vite = await startVite(port);
  try {
    const answer = await vite.get(callback);
    expect(seen).toBe(`127.0.0.1:${port} ${callback}`);
    expect(answer.status).toBe(303);
    expect(answer.headers.get('location')).toBe('/connect/login');
    expect(answer.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    // As when the backend restarts during a sign-in.
    await backend.stop(true);
    expect((await vite.get(callback)).status).toBe(502);
  } finally {
    await backend.stop(true);
    const log = await vite.stop();
    expect(log).not.toContain('synthetic');
    expect(log).toContain('sso proxy error: /sso/callback (');
    // The debug output was on.
    expect(log).toContain('vite:time');
  }
}, 30_000);
