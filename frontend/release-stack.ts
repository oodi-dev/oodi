import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { baseEnv, claimed, claimPort, makeXdg } from './browser-stack-env';
import { poll } from './browser-test-utils';

export interface ReleaseStack {
  url: string;
  token: string;
  dir: string;
  readyMs: number;
}

/** Run against the embedded app built by just build. */
export async function withReleaseStack<T>(run: (stack: ReleaseStack) => Promise<T>): Promise<T> {
  const binary = path.resolve(import.meta.dir, '..', process.env.CARGO_TARGET_DIR ?? 'target', 'release', 'oodi');
  const ports: number[] = [];
  const dir = mkdtempSync(path.join(tmpdir(), 'oodi-release-'));
  try {
    const port = await claimPort(ports);
    const url = `http://127.0.0.1:${port}`;
    const token = randomBytes(18).toString('base64url');
    const env = {
      ...baseEnv(),
      ...makeXdg(dir),
      HOME: dir,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      OODI_AUTH_TOKEN: token,
      OODI_NO_UPDATE_CHECK: '1',
    };
    const start = performance.now();
    const server = Bun.spawn(
      [binary, '--no-browser', '--host', '127.0.0.1', '--port', String(port), '--shell', '/bin/sh'],
      {
        cwd: dir,
        env,
        stdout: 'ignore',
        stderr: 'ignore',
      },
    );
    const stop = () => server.kill();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
      await poll(
        async () => {
          if (server.exitCode !== null || server.signalCode) throw new Error('release server exited during startup');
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
      const readyMs = performance.now() - start;
      return await run({ url, token, dir, readyMs });
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      stop();
      const timer = setTimeout(() => server.kill('SIGKILL'), 5000);
      await server.exited;
      clearTimeout(timer);
    }
  } finally {
    for (const port of ports) claimed.delete(port);
    rmSync(dir, { recursive: true, force: true });
  }
}
