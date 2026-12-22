import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';

// Rust inputs (config.rs, upgrade.rs) and generated references.
const shared = new Set(
  [
    'frontend/src/state/startupTheme.ts',
    'frontend/src/hooks/useKeybindings.ts',
    'frontend/src/lib/nativeEditor/registry.ts',
    'docs/src/content/docs/start/installation.mdx',
    'docs/src/content/docs/configuration/commands.md',
    'docs/src/content/docs/configuration/reference.md',
  ].map((path) => path.toLowerCase()),
);

type Selection = { mode: 'frontend' | 'full'; reason: string };
const full = (reason: string): Selection => ({ mode: 'full', reason });

export function classify(paths: string[]): Selection {
  let frontend = false;
  for (const path of paths) {
    if (shared.has(path.toLowerCase()) || /^frontend\/src\/generated\//i.test(path))
      return full('changed ' + JSON.stringify(path));
    if (path === 'CHANGELOG.md' || /^docs\/(engineering|src\/content\/docs)\/[\w/-]+\.mdx?$/.test(path)) continue;
    if (
      /^frontend\/src\/[\w/-]+\.(tsx?|css)$/.test(path) ||
      /^frontend\/[\w-]+(\.test|-browser-test|-checks)\.ts$/.test(path) ||
      /^frontend\/(browser-test-utils|chat-browser-utils|reliability-test|browser-surface(-input)?-test)\.ts$/.test(
        path,
      )
    ) {
      frontend = true;
    } else {
      return full('changed ' + JSON.stringify(path));
    }
  }
  if (!frontend) return full(paths.length ? 'no frontend changes' : 'empty diff');
  return { mode: 'frontend', reason: 'only frontend and accompanying documentation changes' };
}

type Target = { branch: string } | { base: string; head: string; baseBranch: string; defaultBranch: string };
const sha = /^[0-9a-f]{40}$/;
class IncompleteScan extends Error {}

export function scope(target: Target, cwd = process.cwd(), env = process.env): Selection {
  function git(...args: string[]) {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    // Even a successful scan can warn about unreadable directories.
    if (result.error || result.status !== 0 || result.stderr)
      throw new IncompleteScan('git ' + args[0] + ' returned incomplete data');
    return result.stdout;
  }
  const paths: string[] = [];
  function diff(...args: string[]) {
    // Treat moves as delete + add. Reject conflicts, symlinks and submodules.
    const fields = git(
      'diff',
      '--raw',
      '-z',
      '--no-renames',
      '--no-ext-diff',
      '--ignore-submodules=none',
      ...args,
      '--',
    ).split('\0');
    if (fields.pop() !== '' || fields.length % 2) throw new IncompleteScan('incomplete diff');
    for (let i = 0; i < fields.length; i += 2) {
      if (!/^:(000000|100644) (000000|100644) [a-f0-9]+ [a-f0-9]+ [AMD]$/.test(fields[i])) {
        throw new IncompleteScan('unexpected file type or status for ' + JSON.stringify(fields[i + 1]));
      }
      paths.push(fields[i + 1]);
    }
  }

  try {
    // Git hooks can redirect reads to another checkout or a temporary index.
    for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) {
      if (env[key] !== undefined) return full('Git override ' + key);
    }
    // ls-files only reports untracked files under its working directory.
    if (git('rev-parse', '--show-prefix').trim()) return full('outside the repository root');
    if (git('rev-parse', '--is-shallow-repository').trim() !== 'false') return full('shallow repository');
    const checkout = git('rev-parse', 'HEAD').trim();
    let base: string;
    let head = checkout;
    if ('branch' in target) {
      const { branch } = target;
      if (!branch || branch === 'HEAD') return full('no explicit base branch');
      const current = git('symbolic-ref', 'HEAD').trim();
      if (current === 'refs/heads/main' || current === 'refs/heads/' + branch)
        return full('on main or the base branch');
      if (existsSync(resolve(cwd, git('rev-parse', '--git-path', 'MERGE_HEAD').trim())))
        return full('merge in progress');
      // Skip-worktree and assume-unchanged can hide local edits.
      const tracked = git('ls-files', '-v', '-z').split('\0');
      if (tracked.some((entry) => entry && !entry.startsWith('H '))) return full('hidden or unmerged index entries');
      const ref = 'refs/remotes/origin/' + branch;
      try {
        git('check-ref-format', ref);
        base = git('show-ref', '--verify', '--hash', ref).trim();
      } catch {
        return full('cannot resolve ' + JSON.stringify('origin/' + branch));
      }
    } else {
      // A retarget to the default branch may keep the previous check results.
      if (!target.baseBranch || target.baseBranch !== target.defaultBranch) {
        return full('PR target is unknown or differs from the default branch');
      }
      ({ base, head } = target);
      if (!sha.test(base) || !sha.test(head)) return full('invalid PR commit IDs');
      // Actions checks out the proposed merge. Check both the PR and its integration.
      if (git('show', '-s', '--format=%P', checkout).trim() !== base + ' ' + head)
        return full('PR merge parents do not match event');
      diff(base, checkout);
    }

    const fork = git('merge-base', '--all', base, head).trim();
    if (!sha.test(fork)) return full('ambiguous merge base');
    diff(fork, head);
    // Separate layers so a local revert cannot hide a committed or staged input.
    diff('--cached', checkout);
    diff();
    for (const path of git('ls-files', '--others', '--exclude-standard', '-z').split('\0')) {
      if (!path) continue;
      if (!lstatSync(resolve(cwd, path)).isFile()) return full('untracked special file ' + JSON.stringify(path));
      paths.push(path);
    }
    return classify(paths);
  } catch (error) {
    return full(error instanceof IncompleteScan ? error.message : 'cannot inspect working tree');
  }
}

export function recipes(mode: Selection['mode']) {
  const checks =
    mode === 'frontend'
      ? ['check-frontend', 'lint-frontend']
      : ['check-format-backend', 'check', 'lint', 'test', 'test-verification'];
  return [...checks, 'check-format-frontend', 'test-frontend', 'build-frontend'];
}

if (import.meta.main) {
  const [command, branch] = Bun.argv.slice(2);
  if (command === 'pr') {
    const { mode, reason } = scope({
      base: process.env.BASE_SHA ?? '',
      head: process.env.HEAD_SHA ?? '',
      baseBranch: process.env.BASE_BRANCH ?? '',
      defaultBranch: process.env.DEFAULT_BRANCH ?? '',
    });
    console.error('PR verification (' + mode + '): ' + reason);
    console.log('mode=' + mode);
  } else if (command === 'local') {
    const { mode, reason } = scope({ branch });
    const args = recipes(mode);
    console.log('Verification (' + mode + '): ' + reason);
    console.log('just ' + args.join(' '));
    const result = Bun.spawnSync(['just', ...args], { stdio: ['inherit', 'inherit', 'inherit'] });
    process.exit(result.success ? 0 : 1);
  } else {
    throw new Error('Run just verify [base-branch]');
  }
}
