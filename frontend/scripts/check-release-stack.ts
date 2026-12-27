import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, request } from 'playwright';
import { processGone } from '../browser-stack-process';
import { probePort } from '../browser-stack-env';
import { withReleaseStack } from '../release-stack';
import { AGENT_CLIS, type AgentLimits } from '../src/generated/protocol';
import { poll } from '../browser-test-utils';

if (process.argv[2] === 'child') {
  await withReleaseStack(async ({ dir, url, pid }) => {
    const browser = await chromium.launch();
    try {
      await browser.newPage();
      const disconnected = new Promise<void>((resolve) => browser.once('disconnected', () => resolve()));
      console.log(JSON.stringify({ dir, port: Number(new URL(url).port), pid }));
      await disconnected;
    } finally {
      await browser.close();
    }
  });
  assert.fail('interrupted benchmark returned');
}

let directory = '';
let port = 0;
const failure = new Error('deliberate benchmark failure');
await assert.rejects(
  withReleaseStack(async ({ url, dir }) => {
    directory = dir;
    port = Number(new URL(url).port);
    assert(existsSync(dir));
    assert.equal(await probePort('127.0.0.1', port), null);
    throw failure;
  }),
  (error) => error === failure,
);
assert(!existsSync(directory));
assert.equal(await probePort('127.0.0.1', port), port);

let credential = '';
await assert.rejects(
  withReleaseStack(async ({ url, token, pid, dir }) => {
    credential = token;
    const api = await request.newContext({ baseURL: url });
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [session] = await (await api.get('/api/sessions', { headers })).json();
      const { windows } = await (await api.get('/api/sessions/' + session.id)).json();
      const pane = windows[0].panes[0].id;
      // Check the interactive shell before asking the server to run any CLI.
      const agents = AGENT_CLIS.map(({ value }) => value);
      const input = await api.post(`/api/panes/${pane}/input`, {
        data: { text: `for cli in ${agents.join(' ')}; do command -v "$cli"; done`, keys: ['Enter'] },
      });
      assert(input.ok());
      await poll(
        async () => {
          const capture = await (await api.get(`/api/panes/${pane}/capture`)).text();
          const output = capture.replaceAll('\n', '');
          return agents.every((cli) => output.includes(path.resolve(import.meta.dir, '../test-bin', cli)));
        },
        { message: 'pane resolves fake agents' },
      );

      mkdirSync(path.join(dir, 'agy'));
      const groups = [{ name: 'Release fixture', buckets: [{ window: '5h', remaining_fraction: 0.75 }] }];
      writeFileSync(path.join(dir, 'agy/usage.json'), JSON.stringify({ command: { data: { groups } } }));
      const response = await api.get('/api/agent-limits', { headers });
      assert(response.ok());
      const limits: AgentLimits[] = await response.json();
      const bucket = limits.find((entry) => entry.cli === 'agy')?.limits[0];
      assert(bucket?.label.includes('Release fixture'));
      assert.equal(bucket.percent, 25);
      process.kill(pid, 'SIGTERM');
      await poll(() => processGone(pid));
      assert(existsSync(path.join(dir, 'server.log')), 'removed the log while the benchmark was still running');
      await api.get('/api/sessions', { headers });
    } finally {
      await api.dispose();
    }
  }),
  (error: Error) => {
    assert(!error.message.includes(credential), 'request error exposed the credential');
    return error.message.includes('ECONNREFUSED');
  },
);

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGKILL'] as const) {
  const child = Bun.spawn([process.execPath, import.meta.path, 'child'], {
    stdout: 'pipe',
    stderr: 'inherit',
    timeout: 20000,
  });
  const reader = child.stdout.getReader();
  const { value } = await reader.read();
  assert(value, 'child exited before opening Chromium');
  const stack = JSON.parse(new TextDecoder().decode(value));
  process.kill(stack.pid, 0);
  child.kill(signal);
  const code = await child.exited;
  if (signal === 'SIGKILL') assert.equal(child.signalCode, signal);
  else assert.equal(code, { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal]);
  await poll(() => processGone(stack.pid), { message: signal + ' left server running' });
  await poll(() => !existsSync(stack.dir), { message: signal + ' left release directory' });
  assert.equal(await probePort('127.0.0.1', stack.port), stack.port);
}

const target = mkdtempSync(path.join(tmpdir(), 'oodi-stub-'));
const original = process.env.CARGO_TARGET_DIR;
const gitDir = process.env.GIT_DIR;
try {
  process.env.CARGO_TARGET_DIR = target;
  process.env.GIT_DIR = path.join(target, 'caller.git');
  const launch = () => withReleaseStack(async () => assert.fail('unexpected startup'));
  await assert.rejects(launch(), /just build/);
  mkdirSync(path.join(target, 'release'));
  const stub = path.join(target, 'release', 'oodi');
  writeFileSync(stub, '#!/bin/sh\n[ -z "$GIT_DIR" ] || exit 4\necho "stub failure $OODI_AUTH_TOKEN" >&2\nexit 3\n', {
    mode: 0o700,
  });
  await assert.rejects(launch(), /code 3\)\nstub failure \[redacted\]$/);
  writeFileSync(stub, '#!/bin/sh\necho "no listener"\nexec sleep 30\n');
  await assert.rejects(launch(), /poll timed out .*release server readiness\nno listener$/);
} finally {
  if (gitDir === undefined) delete process.env.GIT_DIR;
  else process.env.GIT_DIR = gitDir;
  if (original === undefined) delete process.env.CARGO_TARGET_DIR;
  else process.env.CARGO_TARGET_DIR = original;
  rmSync(target, { recursive: true, force: true });
}
