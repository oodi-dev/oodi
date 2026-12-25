import { afterEach, beforeEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { classify, recipes, scope } from './verify';

const root = join(import.meta.dir, '..');
const ui = 'frontend/src/components/AppFrame.tsx';
const browser = 'frontend/narrow-views-browser-test.ts';
const rust = 'src/server.rs';
const guide = 'docs/src/content/docs/features/remote-access.mdx';
const rustInputs = [
  'frontend/src/state/startupTheme.ts',
  'frontend/src/hooks/useKeybindings.ts',
  'frontend/src/lib/nativeEditor/registry.ts',
  'frontend/src/generated/protocol.ts',
  'docs/public/openapi.json',
  'docs/src/content/docs/start/installation.mdx',
];
const shared = [
  ...rustInputs,
  'frontend/src/generated/wallpaperShaders.ts',
  'docs/src/content/docs/configuration/commands.md',
  'docs/src/content/docs/configuration/reference.md',
];

test('paths read by Rust cannot qualify for frontend-only verification', () => {
  const inputs = new Set<string>();
  const rustFiles = new Bun.Glob('{src,tests}/**/*.rs').scanSync({ cwd: root });
  for (const file of ['build.rs', ...rustFiles]) {
    const source = readFileSync(join(root, file), 'utf8');
    // Match relative includes and repository paths such as Path::join arguments.
    for (const [, path] of source.matchAll(/"(?:\.{1,2}\/)*\/?((?:frontend|docs)\/[^"\r\n]+)"/g)) {
      inputs.add(posix.normalize(path));
    }
  }
  for (const path of rustInputs) expect(inputs.has(path)).toBe(true);
  expect([...inputs].filter((path) => classify([ui, path]).mode === 'frontend')).toEqual([]);
});

test('UI, tests and ordinary accompanying guides', () => {
  for (const path of [
    ui,
    browser,
    'frontend/src/index.css',
    'frontend/tasks.test.ts',
    'frontend/browser-test-utils.ts',
    'frontend/src/lib/tasks.ts',
  ]) {
    expect(classify([path, guide, 'docs/engineering/frontend.md', 'CHANGELOG.md']).mode).toBe('frontend');
  }
  expect(classify([guide]).mode).toBe('full');
  for (const path of [
    ...shared,
    rust,
    'Cargo.lock',
    'build.rs',
    'justfile',
    '.github/workflows/ci.yml',
    'frontend/package.json',
    'frontend/bun.lock',
    'frontend/vite.config.ts',
    'frontend/tsconfig.json',
    'frontend/index.html',
    'frontend/src/vite-env.d.ts',
    'frontend/browser-test-stack.ts',
    'frontend/scripts/lint-browser-tests.ts',
    'frontend/src/lib/nativeEditor/Registry.ts',
    'unknown',
  ]) {
    expect(classify([ui, path]).mode).toBe('full');
  }
});

test('only full verification runs Cargo checks, Clippy and Rust tests', () => {
  for (const mode of ['frontend', 'full'] as const) {
    const run = Bun.spawnSync(['just', '--dry-run', ...recipes(mode)], { cwd: root });
    expect(run.exitCode).toBe(0);
    const commands = run.stderr.toString() + run.stdout.toString();
    for (const command of ['cargo fmt --check', 'cargo check', 'cargo clippy', 'cargo test']) {
      expect(commands.includes(command)).toBe(mode === 'full');
    }
    for (const command of [
      'tsc --noEmit',
      'lint-browser-tests.ts',
      'prettier --check',
      'sync-shaders.mjs --check',
      'cd frontend && bun test',
      'bun run build',
    ]) {
      expect(commands).toContain(command);
    }
  }
});

let dir: string;
let base: string;
const file = (path: string) => join(dir, path);
function write(path: string, text = 'changed') {
  mkdirSync(dirname(file(path)), { recursive: true });
  writeFileSync(file(path), text);
}
// Fixture writes must stay in the scratch repo even when run from a Git hook.
const env = { ...process.env };
for (const key in env) if (key.startsWith('GIT_')) delete env[key];
env.GIT_CONFIG_NOSYSTEM = '1';
env.GIT_CONFIG_GLOBAL = devNull;
function git(...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
    cwd: dir,
    env,
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();
}
function commit() {
  git('add', '-A');
  git('commit', '-qm', 'fixture');
  return git('rev-parse', 'HEAD');
}
const local = (branch = 'main') => scope({ branch }, dir, env).mode;
const pr = (base: string, head: string, baseBranch = 'main', defaultBranch = 'main') =>
  scope({ base, head, baseBranch, defaultBranch }, dir, env).mode;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oodi-verify-'));
  git('init', '-q', '-b', 'topic');
  for (const path of [ui, rust, browser, ...shared]) write(path, 'initial');
  base = commit();
  git('update-ref', 'refs/remotes/origin/main', base);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('whole clean branch and dirty layers including a reverted index edit', () => {
  expect(local()).toBe('full');
  write(ui);
  expect(local()).toBe('frontend');
  git('add', ui);
  expect(local()).toBe('frontend');
  commit();
  expect(local()).toBe('frontend');
  write(guide);
  write(browser);
  expect(local()).toBe('frontend');
  write(rust);
  expect(local()).toBe('full');
  git('add', rust);
  write(rust, 'initial');
  expect(local()).toBe('full');
});

test('an earlier backend commit survives review fixes and a local revert', () => {
  write(rust);
  commit();
  write(ui);
  commit();
  write(rust, 'initial');
  git('add', rust);
  expect(local()).toBe('full');
});

test('untracked files, unusual names and symlinks', () => {
  const extra = 'frontend/src/new.ts';
  write(extra);
  expect(local()).toBe('frontend');
  write('src/new.rs');
  expect(local()).toBe('full');
  unlinkSync(file('src/new.rs'));
  if (process.platform !== 'win32') {
    const weird = 'frontend/src/new.ts\nfrontend/src/changed.ts';
    write(weird);
    expect(local()).toBe('full');
    unlinkSync(file(weird));
    symlinkSync(file(rust), file('frontend/src/link.ts'));
    expect(local()).toBe('full');
  }
});

test('deletions and both sides of moves', () => {
  unlinkSync(file(browser));
  commit();
  expect(local()).toBe('frontend');
  renameSync(file(ui), file('frontend/src/Moved.tsx'));
  commit();
  expect(local()).toBe('frontend');
  renameSync(file(shared[0]), file('frontend/src/theme.ts'));
  expect(local()).toBe('full');
  commit();
  expect(local()).toBe('full');
});

test('moving into a shared path or deleting a Rust input runs full checks', () => {
  write(ui);
  unlinkSync(file(shared[3]));
  expect(local()).toBe('full');
  renameSync(file(browser), file(shared[3]));
  write(shared[3]);
  commit();
  expect(local()).toBe('full');
});

test('uses the specified target and rechecks a moved base', () => {
  write(rust);
  const other = commit();
  git('update-ref', 'refs/remotes/origin/release', other);
  write(browser);
  commit();
  expect(local()).toBe('full');
  expect(local('release')).toBe('frontend');
  git('update-ref', 'refs/remotes/origin/main', other);
  expect(local()).toBe('frontend');
  git('update-ref', 'refs/remotes/origin/main', base);
  expect(local()).toBe('full');
});

test('upstream changes drop out after merging the new base', () => {
  write(ui);
  const head = commit();
  write(rust);
  git('add', rust);
  git('restore', '--source', base, '--staged', ui);
  const upstream = git('commit-tree', git('write-tree'), '-p', base, '-m', 'upstream');
  git('update-ref', 'refs/remotes/origin/main', upstream);
  git('add', ui);
  const merge = git('commit-tree', git('write-tree'), '-p', head, '-p', upstream, '-m', 'resolved');
  git('update-ref', 'HEAD', merge);
  expect(local()).toBe('frontend');
  write(rust, 'resolution');
  commit();
  expect(local()).toBe('full');
});

test('missing, invalid, unrelated and shallow bases fail closed', () => {
  write(ui);
  for (const name of ['', 'missing', 'HEAD', 'main~1']) expect(local(name)).toBe('full');
  const unrelated = git('commit-tree', 'HEAD^{tree}', '-m', 'unrelated');
  git('update-ref', 'refs/remotes/origin/other', unrelated);
  expect(local('other')).toBe('full');
  write('.git/shallow', base + '\n');
  expect(local()).toBe('full');
});

test('criss-cross history with two merge bases fails closed', () => {
  write(ui);
  const a = commit();
  const tree = git('rev-parse', 'HEAD^{tree}');
  const b = git('commit-tree', tree, '-p', base, '-m', 'b');
  const merge = (x: string, y: string) => git('commit-tree', tree, '-p', x, '-p', y, '-m', 'merge');
  git('update-ref', 'HEAD', merge(a, b));
  git('update-ref', 'refs/remotes/origin/main', merge(b, a));
  write(browser);
  expect(local()).toBe('full');
});

test('PR compares the event commits and verifies the actual merge checkout', () => {
  write(ui);
  const head = commit();
  const merge = git('commit-tree', 'HEAD^{tree}', '-p', base, '-p', head, '-m', 'merge');
  git('update-ref', 'HEAD', merge);
  expect(pr(base, head)).toBe('frontend');
  expect(pr('', head)).toBe('full');
  expect(pr(head, base)).toBe('full');
  write(rust);
  git('add', rust);
  const changed = git('commit-tree', git('write-tree'), '-p', base, '-p', head, '-m', 'merge');
  git('update-ref', 'HEAD', changed);
  expect(pr(base, head)).toBe('full');
});

test('only the known default PR target allows the shortcut', () => {
  write(rust);
  const feature = commit();
  write(ui);
  const head = commit();
  function checkoutMerge(target: string) {
    const merge = git('commit-tree', 'HEAD^{tree}', '-p', target, '-p', head, '-m', 'merge');
    git('update-ref', 'HEAD', merge);
  }
  checkoutMerge(feature);
  expect(pr(feature, head, 'feature', 'feature')).toBe('frontend');
  expect(pr(feature, head, 'feature')).toBe('full');
  expect(pr(feature, head, '', '')).toBe('full');
  expect(pr(feature, head, 'feature', '')).toBe('full');
  checkoutMerge(base);
  expect(pr(base, head)).toBe('full');
});

test('full selection explains a missing target, pending merge or backend edit', () => {
  write(ui);
  expect(scope({ branch: 'mian' }, dir, env).reason).toContain('origin/mian');
  write('.git/MERGE_HEAD', base + '\n');
  expect(scope({ branch: 'main' }, dir, env).reason).toContain('merge in progress');
  unlinkSync(file('.git/MERGE_HEAD'));
  write(rust);
  expect(scope({ branch: 'main' }, dir, env).reason).toContain(rust);
});

test('an inherited worktree or index cannot narrow the checks', () => {
  write(ui);
  expect(local()).toBe('frontend');
  const target = { branch: 'main' };
  const redirected = { ...env, GIT_DIR: file('.git'), GIT_WORK_TREE: dir };
  expect(scope(target, file('src'), redirected).reason).toContain('GIT_DIR');

  const index = file('.git/other-index');
  copyFileSync(file('.git/index'), index);
  write(rust);
  git('add', rust);
  write(rust, 'initial');
  expect(local()).toBe('full');
  expect(scope(target, dir, { ...env, GIT_INDEX_FILE: index }).mode).toBe('full');
});

test('running below the repository root cannot hide untracked files', () => {
  write(ui);
  commit();
  write('src/new.rs');
  expect(scope({ branch: 'main' }, file('frontend'), env).mode).toBe('full');
});

test('a pending merge or a hidden tracked edit prevents the shortcut', () => {
  write(ui);
  write('.git/MERGE_HEAD', base + '\n');
  expect(local()).toBe('full');
  unlinkSync(file('.git/MERGE_HEAD'));
  expect(local()).toBe('frontend');
  git('update-index', '--assume-unchanged', rust);
  write(rust);
  expect(local()).toBe('full');
});

test('a backend change on both branches still counts in the PR diff', () => {
  write(rust);
  const upstream = commit();
  const backend = git('commit-tree', 'HEAD^{tree}', '-p', base, '-m', 'independent');
  write(ui);
  git('add', ui);
  const head = git('commit-tree', git('write-tree'), '-p', backend, '-m', 'ui');
  const merge = git('commit-tree', git('write-tree'), '-p', upstream, '-p', head, '-m', 'merge');
  git('update-ref', 'HEAD', merge);
  expect(git('diff', '--name-only', upstream, merge)).toBe(ui);
  expect(pr(upstream, head)).toBe('full');
});
