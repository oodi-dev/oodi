import { spawn, type ChildProcess, type IOType } from 'node:child_process';
import path from 'node:path';

// Resolve before a stack overrides PATH with its fixtures.
function utility(name: string) {
  return Bun.which(name, { PATH: '/bin:/usr/bin:/run/current-system/sw/bin' }) ?? Bun.which(name) ?? name;
}
const sleep = utility('sleep');
const rm = utility('rm');

// exec preserves the real PID and exit status. The watcher stays in the new
// group, pinning its ID even if the leader exits before its descendants.
// Only the runner holds the write end. Even SIGKILL closes it.
const watch = `
  kill -0 -$$ || exit 1
  watch() {
    sleep_cmd=$1 rm_cmd=$2 cleanup=$3
    trap '' TERM
    cd /
    read -r line
    kill -TERM -$$
    i=0
    while kill -0 $$ && [ "$i" -lt 100 ]; do
      "$sleep_cmd" 0.05
      i=$((i+1))
    done
    if [ -n "$cleanup" ]; then
      # The release server writes state during shutdown. Keep its logs
      # until the runner has also finished reading startup diagnostics.
      if kill -0 $$; then
        kill -KILL $$
        while kill -0 $$; do "$sleep_cmd" 0.05; done
      fi
      read -r line <&3
      "$rm_cmd" -rf -- "$cleanup"
    fi
    kill -KILL -$$
  }
  # The idle benchmark counts every child of the server.
  exec 4<&0
  (watch "$1" "$2" "$3" <&4 4<&- >/dev/null 2>&1 &) || exit 1
  shift 3
  exec "$@" </dev/null 3<&- 4<&-
`;

export function startGroup(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    stdout: IOType | number;
    stderr: IOType | number;
    removeDir?: string;
  },
) {
  const { cwd, env, stdout, stderr } = options;
  const dir = options.removeDir ? path.resolve(options.removeDir) : '';
  const child = spawn('/bin/sh', ['-c', watch, 'stack', sleep, rm, dir, command, ...args], {
    cwd,
    env,
    detached: true,
    stdio: ['pipe', stdout, stderr, dir ? 'pipe' : 'ignore'],
  });
  if (child.pid === undefined) {
    // Bun reports a missing cwd asynchronously and never emits exit.
    child.once('error', () => {});
    throw new Error(`Could not start ${command} in ${cwd}`);
  }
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

/** Remove a private run file even if exit handlers can't run. */
export function removeOnExit(target: string) {
  const cleanup = Bun.spawn(
    ['/bin/sh', '-c', 'read -r line; exec "$1" -f -- "$2"', 'cleanup', rm, path.resolve(target)],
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
