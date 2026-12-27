import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';

/** Ports handed to running stacks, so no two of their servers get one. */
export const claimed = new Set<number>();

export function probePort(host: string, port: number) {
  return new Promise<number | null>((resolve, reject) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') resolve(null);
      // IPv6 may be disabled.
      else if (host === '::1' && (error.code === 'EAFNOSUPPORT' || error.code === 'EADDRNOTAVAIL')) resolve(port);
      else reject(error);
    });
    server.listen(port, host, () => {
      const address = server.address() as { port: number };
      server.close(() => resolve(address.port));
    });
  });
}

// Browsers and Bun can prefer either loopback address for localhost.
export async function claimPort(ports: number[], preferred = 0) {
  for (let candidate = preferred; ; candidate = 0) {
    const port = await probePort('127.0.0.1', candidate);
    if (!port || !(await probePort('::1', port))) continue;
    // Another stack may have claimed the same port while we probed.
    if (!claimed.has(port)) {
      claimed.add(port);
      ports.push(port);
      return port;
    }
  }
}

/** What a caller may choose for the tests' browsers (`browser-test-utils.ts`). */
const CHOICES = ['OODI_TEST_BROWSER', 'OODI_TEST_ENGINE', 'OODI_TEST_SCHEME', 'OODI_TEST_DEVICE'];

/** The caller's environment without oodi pane variables or shell/editor config. */
export function baseEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('OODI_') && !CHOICES.includes(key)) delete env[key];
  delete env.ENV;
  delete env.BASH_ENV;
  // `test-editor` (`test-bin`) is the server's `$EDITOR`.
  delete env.VISUAL;
  env.EDITOR = 'test-editor';
  return env;
}

export function makeXdg(dir: string) {
  return Object.fromEntries(
    ['CONFIG', 'STATE', 'DATA', 'CACHE'].map((name) => {
      const home = path.join(dir, name.toLowerCase());
      mkdirSync(home, { recursive: true });
      return [`XDG_${name}_HOME`, home];
    }),
  );
}

/** Keep test-bin state inside the stack. */
export function fakeEnv(dir: string) {
  return {
    OODI_FAKE_MULTIPASS: path.join(dir, 'multipass'),
    OODI_FAKE_OPENER: path.join(dir, 'opener'),
    OODI_FAKE_GH: path.join(dir, 'gh'),
    OODI_FAKE_GLAB: path.join(dir, 'glab'),
    OODI_FAKE_GT: path.join(dir, 'gt'),
    OODI_FAKE_AGY: path.join(dir, 'agy'),
    OODI_FAKE_GROK: path.join(dir, 'grok'),
    OODI_FAKE_AGENTS: path.join(dir, 'agents'),
    OODI_FAKE_LSP: path.join(dir, 'lsp'),
  };
}
