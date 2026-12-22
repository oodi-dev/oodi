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

export function frontendOnly(paths: string[]): boolean {
  let frontend = false;
  for (const path of paths) {
    if (shared.has(path.toLowerCase()) || /^frontend\/src\/generated\//i.test(path)) return false;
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
      return false;
    }
  }
  return frontend;
}

type Target = { branch: string } | { base: string; head: string };
const sha = /^[0-9a-f]{40}$/;

export function scope(target: Target, cwd = process.cwd()): 'frontend' | 'full' {
  function git(...args: string[]) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    // Even a successful scan can warn about unreadable directories.
    if (result.error || result.status !== 0 || result.stderr) throw new Error('Incomplete Git data');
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
    if (fields.pop() !== '' || fields.length % 2) throw new Error('Incomplete diff');
    for (let i = 0; i < fields.length; i += 2) {
      if (!/^:(000000|100644) (000000|100644) [a-f0-9]+ [a-f0-9]+ [AMD]$/.test(fields[i])) {
        throw new Error('Unexpected file type or status');
      }
      paths.push(fields[i + 1]);
    }
  }

  try {
    if (git('rev-parse', '--is-shallow-repository').trim() !== 'false') return 'full';
    const checkout = git('rev-parse', 'HEAD').trim();
    let base: string;
    let head = checkout;
    if ('branch' in target) {
      const { branch } = target;
      if (!branch || branch === 'HEAD') return 'full';
      const current = git('symbolic-ref', 'HEAD').trim();
      if (current === 'refs/heads/main' || current === 'refs/heads/' + branch) return 'full';
      // Skip-worktree and assume-unchanged can hide local edits.
      const tracked = git('ls-files', '-v', '-z').split('\0');
      if (tracked.some((entry) => entry && !entry.startsWith('H '))) return 'full';
      if (existsSync(resolve(cwd, git('rev-parse', '--git-path', 'MERGE_HEAD').trim()))) return 'full';
      const ref = 'refs/remotes/origin/' + branch;
      git('check-ref-format', ref);
      base = git('show-ref', '--verify', '--hash', ref).trim();
    } else {
      ({ base, head } = target);
      if (!sha.test(base) || !sha.test(head)) return 'full';
      // Actions checks out the proposed merge. Check both the PR and its integration.
      if (git('show', '-s', '--format=%P', checkout).trim() !== base + ' ' + head) return 'full';
      diff(base, checkout);
    }

    const fork = git('merge-base', '--all', base, head).trim();
    if (!sha.test(fork)) return 'full';
    diff(fork, head);
    // Separate layers so a local revert cannot hide a committed or staged input.
    diff('--cached', checkout);
    diff();
    for (const path of git('ls-files', '--others', '--exclude-standard', '-z').split('\0')) {
      if (!path) continue;
      if (!lstatSync(resolve(cwd, path)).isFile()) return 'full';
      paths.push(path);
    }
    return frontendOnly(paths) ? 'frontend' : 'full';
  } catch {
    return 'full';
  }
}

export function recipes(mode: 'frontend' | 'full') {
  const checks =
    mode === 'frontend' ? ['check-frontend', 'lint-frontend'] : ['check', 'lint', 'test', 'test-verification'];
  return [...checks, 'check-format-frontend', 'test-frontend', 'build-frontend'];
}

if (import.meta.main) {
  const [command, branch] = Bun.argv.slice(2);
  if (command === 'pr') {
    const mode = scope({ base: process.env.BASE_SHA ?? '', head: process.env.HEAD_SHA ?? '' });
    console.error('PR verification:', mode);
    console.log('mode=' + mode);
  } else if (command === 'local') {
    const mode = scope({ branch });
    const args = recipes(mode);
    console.log('Verification (' + mode + '): just ' + args.join(' '));
    const result = Bun.spawnSync(['just', ...args], { stdio: ['inherit', 'inherit', 'inherit'] });
    process.exit(result.success ? 0 : 1);
  } else {
    throw new Error('Run just verify [base-branch]');
  }
}
