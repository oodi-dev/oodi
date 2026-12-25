import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { processGone } from './browser-stack-process';
import { acquireBackend, INPUTS, Interrupted, prune, type Backend } from './browser-test-backend';

setDefaultTimeout(30_000);
const repo = path.dirname(import.meta.dir);
const unix = process.platform !== 'win32';
const unixTest = test.skipIf(!unix);

let scratch: string;
beforeAll(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-backend-cache-')));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * A repository with stand-ins for Cargo, rustc and cc. The fake Cargo logs its
 * builds, waits while `hold` exists, and makes a "backend" that prints the
 * `src/main.rs` and embedded files it was built from.
 */
function fixture() {
  const dir = mkdtempSync(path.join(scratch, 'case-'));
  const bin = path.join(dir, 'bin');
  const root = path.join(dir, 'main');
  mkdirSync(bin);
  mkdirSync(path.join(dir, 'home'));
  const script = (name: string, body: string) => writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}`, { mode: 0o755 });
  script('rustc', `cat '${dir}/rustc-version'\n`);
  script('cc', 'echo "cc 1"\n');
  script('xcrun', 'echo 1\n');
  writeFileSync(path.join(dir, 'rustc-version'), 'rustc 1\n');
  script(
    'cargo',
    `target="\${CARGO_TARGET_DIR:-$PWD/target}"
case "$1" in
  -vV) echo 'cargo 1'; exit ;;
  metadata) echo "{\\"build_directory\\":\\"$target\\"}"; exit ;;
esac
kind=worktree
while [ $# -gt 0 ]; do
  [ "$1" = --target-dir ] && { kind=snapshot; target=$2; }
  shift
done
echo $$ > '${dir}/build.pid'
echo "$kind $PWD" >> '${dir}/builds'
source=$(cat src/main.rs)
[ -z "$source" ] && exit 1
while [ -e '${dir}/hold' ] && [ "$source" != unrelated ]; do sleep 0.05; done
[ "$kind" = snapshot ] && [ -e '${dir}/fail' ] && exit 1
mkdir -p "$target/debug"
exe="$target/debug/oodi"
check='case "$0" in */noexec/*) exit 1 ;; esac'
[ -e '${dir}/broken' ] && check='exit 1'
printf '#!/bin/sh\\n%s\\necho "oodi %s %s"\\n' "$check" "$source" "$(cat extras/nvim/* | tr '\\n' ' ')" > "$exe.new"
chmod 755 "$exe.new"
mv "$exe.new" "$exe"
echo "$exe: $PWD/src/main.rs $(cat '${dir}/reads' 2>/dev/null)" > "$exe.d"
echo "{\\"reason\\":\\"compiler-artifact\\",\\"target\\":{\\"name\\":\\"oodi\\"},\\"executable\\":\\"$exe\\"}"
`,
  );
  const write = (name: string, data: string, tree = root) => {
    mkdirSync(path.dirname(path.join(tree, name)), { recursive: true });
    writeFileSync(path.join(tree, name), data);
  };
  for (const name of ['Cargo.toml', 'Cargo.lock', 'build.rs', 'skills/oodi/SKILL.md', 'docs/public/openapi.json'])
    write(name, name);
  write('Cargo.lock', '[[package]]\nname = "oodi"\n');
  write('src/main.rs', 'one');
  write('extras/nvim/a.lua', 'a');
  write('frontend/src/App.tsx', 'ui');
  write('.gitignore', 'target/\n.DS_Store\n');
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    if (result.status !== 0) throw new Error(result.stderr);
  };
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'one');
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: path.join(dir, 'home'), CARGO_HOME: path.join(dir, 'home/.cargo') };
  let runs = 0;
  const logs: string[] = [];
  return {
    dir,
    root,
    env,
    logs,
    write,
    git,
    entries: path.join(root, '.git/oodi-browser-test/entries'),
    worktree(name: string) {
      const tree = path.join(dir, name);
      git(root, 'worktree', 'add', '-q', '-b', name, tree);
      return tree;
    },
    builds: () => (existsSync(`${dir}/builds`) ? readFileSync(`${dir}/builds`, 'utf8').trim().split('\n') : []),
    acquire: (tree = root, extra: NodeJS.ProcessEnv = {}, fresh = false) =>
      acquireBackend({
        root: tree,
        dir: path.join(dir, `run-${runs++}`),
        env: { ...env, ...extra },
        fresh,
        log: (message) => logs.push(message),
      }),
    /** Acquire in another process, as a second harness would. */
    spawn(tree = root) {
      const code = `import { acquireBackend } from ${JSON.stringify(path.join(import.meta.dir, 'browser-test-backend.ts'))};
        const { source } = await acquireBackend(${JSON.stringify({ root: tree, dir: path.join(dir, `run-${runs++}`), env })});
        console.log('source=' + source);`;
      return Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' });
    },
  };
}

const says = (backend: Backend) => spawnSync(backend.binary, ['--version'], { encoding: 'utf8' }).stdout.trim();
async function until(condition: () => boolean) {
  // Polls files the fake Cargo writes.
  for (const deadline = Date.now() + 10_000; !condition(); await Bun.sleep(20))
    if (Date.now() > deadline) throw new Error('timed out');
}

unixTest('worktrees that differ in their frontend share one build, which outlives its producer', async () => {
  const f = fixture();
  const [a, b] = [f.worktree('a'), f.worktree('b')];
  f.write('frontend/src/App.tsx', 'a', a);
  f.write('frontend/new-browser-test.ts', 'b', b);
  f.write('CHANGELOG.md', 'b', b);
  f.write('tests/task.rs', 'b', b);
  f.write('src/.DS_Store', 'b', b);
  f.git(b, 'add', '.');
  f.git(b, 'commit', '-qm', 'two');
  const built = await f.acquire(a);
  expect(built.source).toBe('built');
  expect(f.builds()).toEqual([`snapshot ${a}/target/oodi-browser-test/src`]);
  expect(existsSync(path.join(a, 'target/debug/oodi'))).toBe(false);
  rmSync(a, { recursive: true });
  const reused = await f.acquire(b);
  expect(reused.source).toBe('hit');
  expect(says(reused)).toBe('oodi one a');
  expect(f.builds()).toHaveLength(1);
  expect(existsSync(path.join(b, 'target'))).toBe(false);
  // Neither how much a build may do at once nor where it goes matters.
  const elsewhere = { CARGO_TARGET_DIR: path.join(f.dir, 'custom'), CARGO_BUILD_JOBS: '1', RUST_TEST_THREADS: '2' };
  expect((await f.acquire(b, elsewhere)).source).toBe('hit');
});

unixTest('every backend input and build setting gets its own build', async () => {
  const f = fixture();
  // Cargo can list what it read relative to the package.
  writeFileSync(path.join(f.dir, 'reads'), 'src/main.rs');
  await f.acquire();
  let builds = 1;
  const misses = async (what: string, env?: NodeJS.ProcessEnv) => {
    const backend = await f.acquire(f.root, env);
    expect([what, backend.source, f.builds().length]).toEqual([what, 'built', ++builds]);
    return says(backend);
  };
  f.write('src/main.rs', 'two');
  expect(await misses('a source')).toBe('oodi two a');
  // An untracked file in an embedded folder.
  f.write('extras/nvim/b.lua', 'b');
  const compiled = () => statSync(path.join(f.root, 'target/oodi-browser-test/src/src/main.rs')).mtimeMs;
  const before = compiled();
  expect(await misses('an asset')).toBe('oodi two ab');
  // Cargo itself wouldn't notice.
  expect(compiled()).toBeGreaterThan(before);
  rmSync(path.join(f.root, 'extras/nvim/a.lua'));
  expect(await misses('a removed asset')).toBe('oodi two b');
  for (const name of [
    ...['Cargo.toml', 'Cargo.lock', 'build.rs', 'rust-toolchain.toml'],
    ...['skills/oodi/SKILL.md', 'docs/public/openapi.json', 'src/connect/entry.css'],
  ]) {
    f.write(name, '# changed');
    await misses(name);
  }
  // Git ignores this one, rustup doesn't.
  f.write('.gitignore', 'rust-toolchain\ntarget/\n');
  f.write('rust-toolchain', 'ignored');
  await misses('an ignored toolchain file');
  expect(readFileSync(path.join(f.root, 'target/oodi-browser-test/src/rust-toolchain'), 'utf8')).toBe('ignored');
  writeFileSync(path.join(f.dir, 'rustc-version'), 'rustc 2\n');
  await misses('the toolchain');
  await misses('flags', { RUSTFLAGS: '-C debuginfo=0' });
  await misses('the profile', { CARGO_PROFILE_DEV_OPT_LEVEL: '1' });
  await misses('the target', { CARGO_BUILD_TARGET: 'other' });
  mkdirSync(f.env.CARGO_HOME);
  writeFileSync(path.join(f.env.CARGO_HOME, 'config.toml'), '[profile.dev]\ndebug = 0\n');
  await misses('the user config');
  expect((await f.acquire()).source).toBe('hit');
});

unixTest('damaged entries are replaced', async () => {
  const f = fixture();
  await f.acquire();
  const entry = path.join(f.entries, readdirSync(f.entries)[0]);
  const binary = path.join(entry, 'oodi');
  const manifest = path.join(entry, 'manifest.json');
  const rewrite = (file: string, text: string) => {
    chmodSync(file, 0o600);
    writeFileSync(file, text);
    chmodSync(file, 0o500);
  };
  const original = readFileSync(binary, 'utf8');
  const damage: [string, () => void][] = [
    ['wrong checksum', () => rewrite(binary, original.replace('one', 'two'))],
    ['wrong size', () => rewrite(binary, original.slice(0, -1))],
    ['incomplete', () => rmSync(manifest)],
    ['incomplete', () => rmSync(binary)],
    ['bad manifest', () => rewrite(manifest, '{')],
    ['another key', () => rewrite(manifest, readFileSync(manifest, 'utf8').replace(/"key": "./, '"key": "x'))],
    ['not a private file', () => chmodSync(binary, 0o777)],
    ['not a private file', () => (rmSync(binary), symlinkSync('/bin/echo', binary))],
    ['not a private directory', () => chmodSync(entry, 0o777)],
  ];
  for (const [reason, act] of damage) {
    act();
    const backend = await f.acquire();
    expect([reason, backend.source, says(backend)]).toEqual([reason, 'built', 'oodi one a']);
    expect(f.logs.some((line) => line.includes(`discarding the cached copy (${reason})`))).toBe(true);
    f.logs.length = 0;
    expect((await f.acquire()).source).toBe('hit');
  }
});

unixTest('a backend that does not run is never cached, nor kept', async () => {
  const f = fixture();
  const broken = path.join(f.dir, 'broken');
  writeFileSync(broken, '');
  expect((await f.acquire()).source).toBe('worktree');
  expect(f.logs.at(-1)).toContain("the new backend doesn't run");
  expect(readdirSync(f.entries)).toEqual([]);
  rmSync(broken);
  expect((await f.acquire()).source).toBe('built');

  // One that ran when it was cached, such as before an OS update.
  const entry = path.join(f.entries, readdirSync(f.entries)[0]);
  const stopRunning = () => {
    const binary = path.join(entry, 'oodi');
    const manifest = path.join(entry, 'manifest.json');
    const text = '#!/bin/sh\nexit 1\n';
    for (const file of [binary, manifest]) chmodSync(file, 0o700);
    writeFileSync(binary, text);
    const sha256 = createHash('sha256').update(text).digest('hex');
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), sha256, size: text.length }));
  };
  stopRunning();
  const compiled = () => statSync(path.join(f.root, 'target/oodi-browser-test/src/src/main.rs')).mtimeMs;
  const before = compiled();
  const replaced = await f.acquire();
  expect([replaced.source, says(replaced)]).toEqual(['built', 'oodi one a']);
  expect(compiled()).toBeGreaterThan(before);
  expect(f.logs.some((line) => line.includes("discarding the cached copy (doesn't run)"))).toBe(true);
  expect((await f.acquire()).source).toBe('hit');

  stopRunning();
  writeFileSync(broken, '');
  expect((await f.acquire()).source).toBe('worktree');
  expect(readdirSync(f.entries)).toEqual([]);
});

unixTest('a run directory that forbids programs leaves the entry alone', async () => {
  const f = fixture();
  await f.acquire();
  const logs: string[] = [];
  const dir = path.join(f.dir, 'noexec');
  const backend = await acquireBackend({ root: f.root, dir, env: f.env, log: (message) => logs.push(message) });
  expect(backend.source).toBe('worktree');
  expect(logs.at(-1)).toContain("programs don't run from");
  expect((await f.acquire()).source).toBe('hit');
});

unixTest('symlinked paths to the worktree and Cargo home are the same ones', async () => {
  const f = fixture();
  const link = `${f.dir}-link`;
  symlinkSync(f.dir, link);
  mkdirSync(path.join(f.dir, '.cargo'));
  writeFileSync(path.join(f.dir, '.cargo/config.toml'), '[build]\nrustflags = ["--cfg", "a"]\n');
  expect((await f.acquire(path.join(link, 'main'), { CARGO_HOME: path.join(f.dir, '.cargo') })).source).toBe('built');
  expect((await f.acquire(f.root, { CARGO_HOME: path.join(link, '.cargo') })).source).toBe('hit');
});

unixTest('build settings edited during the build are not cached under the old ones', async () => {
  const f = fixture();
  mkdirSync(f.env.CARGO_HOME);
  writeFileSync(path.join(f.dir, 'hold'), '');
  const pending = f.acquire();
  await until(() => f.builds()[0]?.startsWith('snapshot'));
  writeFileSync(path.join(f.env.CARGO_HOME, 'config.toml'), '[profile.dev]\ndebug = 0\n');
  rmSync(path.join(f.dir, 'hold'));
  expect((await pending).source).toBe('worktree');
  expect(readdirSync(f.entries)).toEqual([]);
  expect((await f.acquire()).source).toBe('built');
});

unixTest('a run keeps its copy when the entry goes', async () => {
  const f = fixture();
  await f.acquire();
  const backend = await f.acquire();
  rmSync(f.entries, { recursive: true });
  expect(says(backend)).toBe('oodi one a');
});

unixTest('simultaneous runs build once and other keys go ahead', async () => {
  const f = fixture();
  const trees = ['a', 'b', 'c'].map((name) => f.worktree(name));
  const other = f.worktree('other');
  f.write('src/main.rs', 'unrelated', other);
  writeFileSync(path.join(f.dir, 'hold'), '');
  const waiting = trees.map((tree) => f.spawn(tree));
  await until(() => f.builds().some((line) => line.startsWith('snapshot')));
  expect((await f.acquire(other)).source).toBe('built');
  rmSync(path.join(f.dir, 'hold'));
  const outputs = await Promise.all(waiting.map((child) => new Response(child.stdout).text()));
  expect(outputs.map((output) => /source=(\w+)/.exec(output)?.[1]).sort()).toEqual(['built', 'hit', 'hit']);
  expect(f.builds()).toHaveLength(2);
});

unixTest('builds of different sources in one target directory keep to their own', async () => {
  const f = fixture();
  const trees = ['a', 'b'].map((name) => f.worktree(name));
  for (const tree of trees) f.write('src/main.rs', path.basename(tree), tree);
  const shared = { CARGO_TARGET_DIR: path.join(f.dir, 'shared') };
  writeFileSync(path.join(f.dir, 'hold'), '');
  const pending = trees.map((tree) => f.acquire(tree, shared));
  await until(() => f.builds().length > 0 && f.logs.some((line) => line.includes('waiting for another build of this target directory')));
  expect(f.builds()).toHaveLength(1);
  rmSync(path.join(f.dir, 'hold'));
  expect((await Promise.all(pending)).map(says)).toEqual(['oodi a a', 'oodi b a']);
  for (const [index, tree] of trees.entries()) {
    const cached = await f.acquire(tree, shared);
    expect([cached.source, says(cached)]).toEqual(['hit', ['oodi a a', 'oodi b a'][index]]);
  }
  expect(f.builds()).toHaveLength(2);
});

unixTest('a killed build leaves nothing to reuse and blocks nobody', async () => {
  const f = fixture();
  writeFileSync(path.join(f.dir, 'hold'), '');
  const child = f.spawn();
  await until(() => f.builds()[0]?.startsWith('snapshot'));
  child.kill('SIGKILL');
  await child.exited;
  const cargo = Number(readFileSync(path.join(f.dir, 'build.pid'), 'utf8'));
  await until(() => processGone(cargo));
  expect(readdirSync(f.entries)).toEqual([]);
  rmSync(path.join(f.dir, 'hold'));
  expect((await f.acquire()).source).toBe('built');
});

unixTest('an interrupted run stops instead of building in the worktree', async () => {
  const f = fixture();
  writeFileSync(path.join(f.dir, 'hold'), '');
  const children = new Set<ChildProcess>();
  let interrupted = false;
  const pending = acquireBackend({
    root: f.root,
    dir: path.join(f.dir, 'run'),
    env: f.env,
    log: () => {},
    track: (child) => children.add(child),
    interrupted: () => interrupted,
  });
  await until(() => f.builds()[0]?.startsWith('snapshot'));
  interrupted = true;
  for (const child of children) child.kill('SIGTERM');
  await expect(pending).rejects.toBeInstanceOf(Interrupted);
  expect(f.builds()).toHaveLength(1);
  expect(readdirSync(f.entries)).toEqual([]);
});

unixTest('a source edited during the build is built before testing', async () => {
  const f = fixture();
  writeFileSync(path.join(f.dir, 'hold'), '');
  const pending = f.acquire();
  await until(() => f.builds()[0]?.startsWith('snapshot'));
  f.write('src/main.rs', 'two');
  rmSync(path.join(f.dir, 'hold'));
  expect(says(await pending)).toBe('oodi two a');
  // The first build is still right for what it was built from.
  f.write('src/main.rs', 'one');
  const first = await f.acquire();
  expect([first.source, says(first)]).toEqual(['hit', 'oodi one a']);
});

unixTest('a fresh build replaces the cached one', async () => {
  const f = fixture();
  await f.acquire();
  expect((await f.acquire(f.root, {}, true)).source).toBe('built');
  expect(f.builds()).toHaveLength(2);
  expect((await f.acquire()).source).toBe('hit');
});

unixTest('what the key cannot vouch for is built in the worktree', async () => {
  const f = fixture();
  const falls = async (reason: string, env?: NodeJS.ProcessEnv) => {
    const backend = await f.acquire(f.root, env);
    expect([reason, backend.source, backend.binary]).toEqual([
      reason,
      'worktree',
      path.join(env?.CARGO_TARGET_DIR ?? path.join(f.root, 'target'), 'debug/oodi'),
    ]);
    if (reason) expect(f.logs.at(-1)).toContain(reason);
    expect(existsSync(f.entries) ? readdirSync(f.entries) : []).toEqual([]);
  };
  await falls('', { CI: 'true' });
  await falls('', { CI: 'true', CARGO_TARGET_DIR: path.join(f.dir, 'custom') });
  await falls('RUSTC_WRAPPER is set', { RUSTC_WRAPPER: 'sccache' });
  for (const dir of [f.dir, f.root]) {
    mkdirSync(path.join(dir, '.cargo'));
    // Cargo would read these flags twice from a snapshot below its original.
    writeFileSync(path.join(dir, '.cargo/config.toml'), '[build]\nrustflags = ["--cfg", "a"]\n');
    await falls(`${dir}/.cargo has a Cargo config`);
    rmSync(path.join(dir, '.cargo'), { recursive: true });
  }
  mkdirSync(f.env.CARGO_HOME);
  for (const [text, name] of [
    ['[patch.crates-io]\na = { path = "/a" }\n', 'patch'],
    ['[build]\nrustc-wrapper = "x"\n', 'rustc-wrapper'],
    ['[source.vendored]\ndirectory = "/vendor"\n', 'source'],
  ]) {
    writeFileSync(path.join(f.env.CARGO_HOME, 'config.toml'), text);
    await falls(`sets ${name}`);
  }
  rmSync(f.env.CARGO_HOME, { recursive: true });
  const lock = readFileSync(path.join(f.root, 'Cargo.lock'), 'utf8');
  // As a path dependency, `[patch]` or `[replace]` leaves it.
  f.write('Cargo.lock', `${lock}[[package]]\nname = "helper"\nversion = "1.0.0"\n`);
  await falls('helper is a local crate');
  f.write('Cargo.lock', lock);
  writeFileSync(path.join(f.dir, 'reads'), `${f.root}/frontend/src/App.tsx`);
  await falls('no known input');
  rmSync(path.join(f.dir, 'reads'));
  writeFileSync(path.join(f.dir, 'fail'), '');
  await falls('the build failed');
  rmSync(path.join(f.dir, 'fail'));
  chmodSync(path.join(f.root, '.git/oodi-browser-test'), 0o755);
  await falls('not a private directory');
  chmodSync(path.join(f.root, '.git/oodi-browser-test'), 0o700);
  symlinkSync('main.rs', path.join(f.root, 'src/link.rs'));
  await falls('not a regular file');
  rmSync(path.join(f.root, 'src/link.rs'));
  f.write('src/main.rs', '');
  await expect(f.acquire()).rejects.toThrow('cargo build failed');
});

unixTest('the cache keeps the last eight entries and none unused for two weeks', () => {
  const cache = mkdtempSync(path.join(scratch, 'prune-'));
  const make = (name: string, days: number) => {
    const file = path.join(cache, name);
    mkdirSync(file, { recursive: true });
    appendFileSync(path.join(file, 'oodi'), 'x');
    const time = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    utimesSync(file, time, time);
  };
  mkdirSync(path.join(cache, 'locks'));
  for (let i = 0; i < 10; i++) make(`entries/${i}`, i / 100);
  make('entries/.tmp-old', 1);
  make('entries/.tmp-new', 0);
  prune(cache, '9');
  expect(readdirSync(path.join(cache, 'entries')).sort()).toEqual(['.tmp-new', '0', '1', '2', '3', '4', '5', '6', '9']);
  make('entries/1', 15);
  prune(cache, '9');
  expect(existsSync(path.join(cache, 'entries/1'))).toBe(false);
});

test('INPUTS hold every file the backend includes', () => {
  // Read only by Rust tests, so frontend edits to them don't need another backend.
  const testOnly = /^(tests\/|frontend\/src\/(state\/startupTheme|hooks\/useKeybindings|lib\/nativeEditor\/registry)\.ts$)/;
  const files = spawnSync('git', ['ls-files', '-z', '--', ...INPUTS], { cwd: repo, encoding: 'utf8' }).stdout.split('\0');
  const known = (name: string) => files.some((file) => file === name || file.startsWith(`${name}/`));
  const missing: string[] = [];
  let found = 0;
  for (const file of files.filter((name) => name.endsWith('.rs') && existsSync(path.join(repo, name)))) {
    const source = readFileSync(path.join(repo, file), 'utf8');
    for (const [, name] of source.matchAll(/\binclude(?:_str|_bytes)?!\(\s*"([^"]+)"/g)) {
      const included = path.posix.join(path.posix.dirname(file), name);
      found++;
      if (!known(included) && !testOnly.test(included)) missing.push(`${file}: ${included}`);
    }
    for (const [, folder] of source.matchAll(/#\[folder = "([^"]+)"\]/g)) {
      found++;
      if (!known(folder) && folder !== 'frontend/dist') missing.push(`${file}: ${folder}`);
    }
  }
  expect(found).toBeGreaterThan(20);
  expect(missing).toEqual([]);
});
