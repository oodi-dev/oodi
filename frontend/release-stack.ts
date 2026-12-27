import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { baseEnv, claimed, claimPort, fakeEnv, makeXdg } from './browser-stack-env';
import { startGroup, stopGroup } from './browser-stack-process';
import { poll } from './browser-test-utils';
import { AGENT_CLIS } from './src/generated/protocol';

export function releasePath() {
  const testBin = path.join(import.meta.dir, 'test-bin');
  // A missing fake would let a usage poll start the installed CLI.
  for (const { value } of AGENT_CLIS) {
    if (!Bun.which(value, { PATH: testBin })) throw new Error(`Missing executable fake: ${value}`);
  }
  return [testBin, process.env.PATH].filter(Boolean).join(path.delimiter);
}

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
  let server: ChildProcess | undefined;
  // Let Playwright close Chromium, but bound the wait for a stuck callback.
  let interrupted: number | undefined;
  const stop = (code: number) => () => {
    interrupted = code;
    if (server) stopGroup(server);
    setTimeout(() => process.exit(code), 5000).unref();
  };
  const interrupt = stop(130);
  const terminate = stop(143);
  const hangup = stop(129);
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
      ...fakeEnv(dir),
      PATH: releasePath(),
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
      server = startGroup(
        binary,
        ['--no-browser', '--host', '127.0.0.1', '--port', String(port), '--shell', '/bin/sh'],
        { cwd: dir, env, stdout: output, stderr: output, removeDir: dir },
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
    if (server) await stopGroup(server);
    for (const port of ports) claimed.delete(port);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    process.off('SIGHUP', hangup);
    if (server) {
      // Release the watcher's second pipe once we're done with the log.
      server.stdio[3]!.destroy();
      await poll(() => !existsSync(dir!), { interval: 5, message: 'release directory cleanup' });
    } else if (dir) rmSync(dir, { recursive: true, force: true });
    if (interrupted) process.exit(interrupted);
  }
}
