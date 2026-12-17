import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { baseEnv, claimed, claimPort, makeXdg } from './browser-stack-env';
import { poll } from './browser-test-utils';

export interface ReleaseStack {
  url: string;
  token: string;
  dir: string;
  pid: number;
  readyMs: number;
}

/** Run against the embedded app built by just build. `overrides` change the server's environment; undefined unsets. */
export async function withReleaseStack<T>(
  run: (stack: ReleaseStack) => Promise<T>,
  overrides: Record<string, string | undefined> = {},
): Promise<T> {
  const binary = path.resolve(import.meta.dir, '..', process.env.CARGO_TARGET_DIR ?? 'target', 'release', 'oodi');
  if (!existsSync(binary)) throw new Error('Missing release binary. Run just build first.');
  const ports: number[] = [];
  let dir: string | undefined;
  let server: Bun.Subprocess | undefined;
  // Playwright can call process.exit before async cleanup finishes.
  const cleanup = () => {
    if (server && server.exitCode === null && !server.signalCode) server.kill('SIGKILL');
    if (dir) rmSync(dir, { recursive: true, force: true });
  };
  // Let Playwright close Chromium, but bound the wait for a stuck callback.
  let interrupted: number | undefined;
  const stop = (code: number) => () => {
    interrupted = code;
    server?.kill();
    setTimeout(() => process.exit(code), 5000).unref();
  };
  const interrupt = stop(130);
  const terminate = stop(143);
  const hangup = stop(129);
  process.on('exit', cleanup);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  process.on('SIGHUP', hangup);
  try {
    const port = await claimPort(ports);
    if (interrupted) process.exit(interrupted);
    dir = mkdtempSync(path.join(tmpdir(), 'oodi-release-'));
    const url = `http://127.0.0.1:${port}`;
    const token = randomBytes(18).toString('base64url');
    const inherited = baseEnv();
    // Git hooks and -c options can redirect commands outside the fixture.
    for (const key of Object.keys(inherited)) if (key.startsWith('GIT_')) delete inherited[key];
    const env = {
      ...inherited,
      ...makeXdg(dir),
      HOME: dir,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      OODI_AUTH_TOKEN: token,
      OODI_NO_UPDATE_CHECK: '1',
      ...overrides,
    };
    const log = path.join(dir, 'server.log');
    const output = openSync(log, 'a');
    const start = performance.now();
    try {
      server = Bun.spawn(
        [binary, '--no-browser', '--host', '127.0.0.1', '--port', String(port), '--shell', '/bin/sh'],
        { cwd: dir, env, stdout: output, stderr: output },
      );
    } finally {
      closeSync(output);
    }
    const child = server;
    try {
      await poll(
        async () => {
          if (child.exitCode !== null || child.signalCode) {
            throw new Error(`release server exited during startup (${child.signalCode ?? 'code ' + child.exitCode})`);
          }
          const response = await fetch(`${url}/api/sessions`, {
            headers: { Authorization: `Bearer ${token}` },
            redirect: 'error',
            signal: AbortSignal.timeout(1000),
          }).catch(() => null);
          if (!response) return false;
          if (!response.ok) throw new Error(`release readiness HTTP ${response.status}`);
          await response.json();
          return true;
        },
        { interval: 2, message: 'release server readiness' },
      );
    } catch (error) {
      const tail = readFileSync(log, 'utf8').trim().split('\n').slice(-12).join('\n');
      throw new Error(`${error}\n${tail}`.replaceAll(token, '[redacted]'));
    }
    const readyMs = performance.now() - start;
    try {
      return await run({ url, token, dir, pid: child.pid, readyMs });
    } catch (error) {
      // Playwright includes authorization and cookie headers in request errors.
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes(token)) throw new Error(message.replaceAll(token, '[redacted]'));
      throw error;
    }
  } finally {
    if (server) {
      server.kill();
      const timer = setTimeout(() => server?.kill('SIGKILL'), 5000);
      await server.exited;
      clearTimeout(timer);
    }
    for (const port of ports) claimed.delete(port);
    cleanup();
    process.off('exit', cleanup);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    process.off('SIGHUP', hangup);
    if (interrupted) process.exit(interrupted);
  }
}
