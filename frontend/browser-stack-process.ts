import { spawn, type ChildProcess, type IOType } from 'node:child_process';
import path from 'node:path';

// exec preserves the real PID and exit status. The watcher stays in the new
// group, pinning its ID even if the leader exits before its descendants.
// Only the runner holds the write end. Even SIGKILL closes it.
const watch = `
  kill -0 -$$ || exit 1
  watch() {
    trap '' TERM
    cd /
    read -r line
    kill -TERM -$$
    i=0
    while kill -0 $$ && [ "$i" -lt 100 ]; do
      /bin/sleep 0.05
      i=$((i+1))
    done
    kill -KILL -$$
  }
  # The idle benchmark counts every child of the server.
  exec 3<&0
  (watch <&3 3<&- >/dev/null 2>&1 &) || exit 1
  exec "$@" </dev/null 3<&-
`;

export function startGroup(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; stdout: IOType | number; stderr: IOType | number },
) {
  const { cwd, env, stdout, stderr } = options;
  const child = spawn('/bin/sh', ['-c', watch, 'stack', command, ...args], {
    cwd,
    env,
    detached: true,
    stdio: ['pipe', stdout, stderr],
  });
  child.once('exit', () => child.stdin!.destroy());
  return child;
}

export function stopGroup(child: ChildProcess) {
  child.stdin!.destroy();
  return exited(child);
}

export function exited(child: ChildProcess) {
  return new Promise<number>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve(child.exitCode ?? 1);
    else child.once('exit', (code) => resolve(code ?? 1));
  });
}

/** Probe only. A saved PID is never a safe target for cleanup. */
export function processGone(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    return true;
  }
}

/** Remove a private run file or directory even if exit handlers can't run. */
export function removeOnExit(target: string) {
  const cleanup = Bun.spawn(
    ['/bin/sh', '-c', 'read -r line; exec /bin/rm -rf -- "$1"', 'cleanup', path.resolve(target)],
    {
      cwd: '/',
      detached: true,
      stdin: 'pipe',
      stdout: 'ignore',
      stderr: 'inherit',
    },
  );
  cleanup.unref();
  return async () => {
    cleanup.ref();
    cleanup.stdin.end();
    if ((await cleanup.exited) !== 0) throw new Error(`Failed to remove ${target}`);
  };
}
