import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { processGone, startGroup } from './browser-stack-process';
import { poll } from './browser-test-utils';

const unixTest = test.skipIf(process.platform === 'win32');

unixTest('a missing working directory fails before waiting for a group to exit', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'oodi-gone-'));
  rmSync(cwd, { recursive: true });
  expect(() => startGroup('true', [], { cwd, env: process.env, stdout: 'ignore', stderr: 'ignore' })).toThrow();
});

// Run the real harness with lightweight listeners in place of Cargo's binary and Vite.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGKILL'] as const) {
  unixTest(
    `browser stack stops its processes on ${signal}`,
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'oodi-stop-'));
      const script = (name: string, body: string) => writeFileSync(path.join(dir, name), body, { mode: 0o700 });
      script(
        'cargo',
        `#!/bin/sh
echo '{"reason":"compiler-artifact","target":{"name":"oodi"},"executable":"backend"}'
`,
      );
      const listen = 'exec bun "$TMPDIR/listener.ts" "$@"';
      script('backend', '#!/bin/sh\n' + listen);
      script('bunx', '#!/bin/sh\n[ "$2" = optimize ] && exit 0\n' + listen);
      script(
        'listener.ts',
        `
      const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
      Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response('[vite]') });
      console.log(process.pid);
      setTimeout(() => process.exit(1), 20000);
    `,
      );
      script(
        'hold.ts',
        `
      import { mkdirSync, writeFileSync } from 'node:fs';
      import path from 'node:path';
      const dir = process.env.OODI_TEST_TRACES;
      mkdirSync(dir);
      writeFileSync(path.join(dir, 'trace'), 'keep');
      writeFileSync(path.resolve(dir, '../../backend/oodi'), 'private copy');
      writeFileSync(process.env.TMPDIR + '/test', JSON.stringify({pid: process.pid, dir}));
      // The test may handle TERM and exit successfully during an interruption.
      process.on('SIGTERM', () => process.exit(0));
      // Outlive the leader even after the group gets TERM.
      await Bun.spawn(['/bin/sh', '-c', 'trap "" TERM; echo $$ > "$TMPDIR/descendant"; exec sleep 20']).exited;
    `,
      );
      const runner = Bun.spawn([process.execPath, 'browser-test-stack.ts', path.join(dir, 'hold.ts')], {
        cwd: import.meta.dir,
        env: { ...process.env, CI: '1', PATH: dir + ':' + process.env.PATH, TMPDIR: dir },
        stdout: 'ignore',
        stderr: 'pipe',
      });
      try {
        const marker = path.join(dir, 'descendant');
        await poll(() => runner.exitCode !== null || (existsSync(marker) && Number(readFileSync(marker, 'utf8'))));
        if (runner.exitCode !== null) throw new Error(await new Response(runner.stderr).text());
        const { pid, dir: traces } = JSON.parse(readFileSync(path.join(dir, 'test'), 'utf8'));
        const binary = path.resolve(traces, '../../backend/oodi');
        const readPid = (file: string) => Number(readFileSync(file, 'utf8'));
        const stack = path.dirname(traces);
        const pids = [
          pid,
          readPid(marker),
          readPid(path.join(stack, 'backend.log')),
          readPid(path.join(stack, 'vite.log')),
        ];
        expect(pids.every((p) => p > 1 && !processGone(p))).toBe(true);
        expect(existsSync(binary)).toBe(true);
        runner.kill(signal);
        const code = await runner.exited;
        if (signal === 'SIGKILL') expect(runner.signalCode).toBe(signal);
        else expect(code).toBe(1);
        await poll(() => pids.every(processGone) && !existsSync(binary), {
          message: () => 'still running: ' + pids.filter((p) => !processGone(p)),
        });
        expect(readFileSync(path.join(traces, 'trace'), 'utf8')).toBe('keep');
        expect(readPid(path.join(stack, 'backend.log'))).toBe(pids[2]);
      } finally {
        if (runner.exitCode === null && !runner.signalCode) runner.kill('SIGKILL');
        await runner.exited;
        rmSync(dir, { recursive: true, force: true });
      }
    },
    25000,
  );
}
