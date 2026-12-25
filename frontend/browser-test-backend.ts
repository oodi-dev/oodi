/**
 * The debug backend for browser tests, built once per set of backend inputs
 * and shared by a repository's worktrees.
 *
 * The key hashes the backend's sources and build settings, never the worktree,
 * branch or commit. A miss compiles a private copy of exactly those files with
 * the assets embedded (a normal debug build reads them from its worktree) and a
 * placeholder UI, since Vite serves the real one. So a binary holds nothing of
 * its producer, and an input missing from `INPUTS` fails the build instead of
 * going unnoticed. Every run executes its own verified copy.
 *
 * Whatever this can't vouch for, and CI, gets a plain `cargo build` in the
 * worktree. See docs/engineering/testing.md.
 */
import { Database } from 'bun:sqlite';
import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { startGroup } from './browser-stack-process';

/** Bump when a build's recipe changes in a way the key doesn't show. */
const SCHEMA = 1;
const MAX_ENTRIES = 8;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** Leftovers of a publication, which takes seconds. */
const MAX_LEFTOVER_MS = 60 * 60 * 1000;

/** Git pathspecs of what the backend is built from (`browser-test-backend.test.ts` checks them). */
export const INPUTS = [
  'Cargo.toml',
  'Cargo.lock',
  'build.rs',
  'rust-toolchain',
  'rust-toolchain.toml',
  'src',
  'extras',
  ':(exclude)extras/brand',
  'skills/oodi/SKILL.md',
  'docs/public/openapi.json',
];
/** Rustup reads these even if Git ignores them. */
const TOOLCHAIN_FILES = ['rust-toolchain', 'rust-toolchain.toml'];
const PLACEHOLDER = {
  path: 'frontend/dist/index.html',
  data: Buffer.from('<!doctype html><title>oodi browser tests</title>Vite serves the UI of browser tests.\n'),
};
const CARGO_ARGS = [
  ...['build', '--locked', '--bin', 'oodi', '--features', 'browser-test'],
  ...['--message-format', 'json-render-diagnostics'],
];

/** Reaches the build without changing what it makes. */
const PASSED_ENV =
  /^(PATH|HOME|USER|LOGNAME|TMPDIR|TMP|TEMP|LANG|LC_\w+|TERM|CARGO_HOME|RUSTUP_HOME|CARGO_BUILD_JOBS|CARGO_(HTTP|NET|REGISTRIES|REGISTRY|TERM)_\w+|RUST_MIN_STACK|SSL_CERT_(FILE|DIR)|NIX_SSL_CERT_FILE|SSH_AUTH_SOCK|(HTTPS?|ALL|NO)_PROXY)$/i;
/** Where Cargo puts files, which `cargo metadata` resolves. */
const LOCATION_ENV = /^CARGO_(TARGET_DIR|BUILD_TARGET_DIR|BUILD_BUILD_DIR)$/;
/** Can change the binary, so it's part of the key. The build gets no other variables. */
const KEYED_ENV =
  /^(CARGO_\w+|RUSTFLAGS|RUSTC_\w+|RUSTUP_TOOLCHAIN|(CC|CXX|AR|AS|LD|NM|RANLIB|STRIP|CFLAGS|CXXFLAGS|CPPFLAGS|ARFLAGS|ASFLAGS)(_\w+)?|LDFLAGS|(HOST|TARGET)_\w+|CRATE_CC_\w+|CPATH|C_INCLUDE_PATH|CPLUS_INCLUDE_PATH|LIBRARY_PATH|SDKROOT|DEVELOPER_DIR|\w+_DEPLOYMENT_TARGET|SOURCE_DATE_EPOCH|ZERO_AR_DATE|(PKG_CONFIG|CMAKE|BINDGEN|LIBCLANG|AWS_LC|RING|VCPKG|VCPKGRS|LIBGIT2|LIBSQLITE3|SQLITE|SQLITE3|LIBZ|ZLIB|ZSTD)_\w+|NIX_(CC|CFLAGS|CXXSTDLIB|LDFLAGS|BINTOOLS|HARDENING|ENFORCE|DONT|IGNORE|APPLE)\w*)$/;
/** Programs in place of the compiler, whose own identity the key lacks. */
const UNSUPPORTED_ENV = /^(RUSTC|RUSTC_WRAPPER|RUSTC_WORKSPACE_WRAPPER|CARGO_BUILD_RUSTC\w*|CARGO_UNSTABLE_\w+)$/;
const SUPPORTED_CONFIG = new Set([
  ...['alias', 'build', 'cache', 'cargo-new', 'credential-alias', 'future-incompat-report', 'http', 'install'],
  ...['net', 'profile', 'registries', 'registry', 'target', 'term'],
]);

/** Something the cache can't vouch for: build in the worktree instead. */
class Unsupported extends Error {}
export class Interrupted extends Error {}

export type BackendOptions = {
  /** The worktree. */
  root: string;
  /** This run's private directory, which gets its copy of the binary. */
  dir: string;
  /** Rebuild and replace the cached backend. */
  fresh?: boolean;
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
  /** Sees each child process, so an interrupted run can stop it. */
  track?: (child: ChildProcess) => void;
  interrupted?: () => boolean;
};
export type Backend = {
  binary: string;
  /** `worktree` serves the worktree's `frontend/dist`, the others a placeholder. */
  source: 'hit' | 'built' | 'worktree';
};

type Inputs = Map<string, Buffer>;
type Context = Required<BackendOptions>;
type Settings = { key: string; toolchain: string; env: NodeJS.ProcessEnv };
type Manifest = { schema: number; key: string; sha256: string; size: number; toolchain: string; built: string };

export async function acquireBackend(options: BackendOptions): Promise<Backend> {
  const context: Context = {
    fresh: false,
    env: process.env,
    log: (message) => console.log(message),
    track: () => {},
    interrupted: () => false,
    ...options,
  };
  mkdirSync(context.dir, { recursive: true, mode: 0o700 });
  // CI caches Cargo's output per job, and must not run what another job built.
  if (context.env.CI) return buildInWorktree(context);
  const started = Date.now();
  try {
    const found = await cachedBackend(context);
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    context.log(
      found.source === 'hit'
        ? `Backend ${short(found.key)}: reused, no Cargo build (${seconds}s)`
        : `Backend ${short(found.key)}: built and cached (${seconds}s)`,
    );
    return found;
  } catch (error) {
    if (error instanceof Interrupted || context.interrupted()) throw new Interrupted();
    context.log(`Backend cache: ${error instanceof Error ? error.message : error}. Building in this worktree instead.`);
    return buildInWorktree(context);
  }
}

const short = (key: string) => key.slice(0, 12);

/** A command's output. `errors` is a file for its stderr, inherited if absent. */
async function run(
  context: Context,
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; errors?: string; quiet?: boolean },
) {
  const child = startGroup(command, args, {
    cwd: options.cwd,
    env: options.env ?? context.env,
    stdout: 'pipe',
    stderr: options.errors ? 'pipe' : options.quiet ? 'ignore' : 'inherit',
  });
  context.track(child);
  const chunks: Buffer[] = [];
  child.stdout!.on('data', (chunk: Buffer) => chunks.push(chunk));
  if (options.errors) child.stderr!.pipe(createWriteStream(options.errors));
  const code = await new Promise<number | null>((resolve) => {
    child.once('error', () => resolve(null));
    child.once('close', resolve);
  });
  if (context.interrupted()) throw new Interrupted();
  return { ok: code === 0, output: Buffer.concat(chunks).toString() };
}

async function need(context: Context, command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
  const { ok, output } = await run(context, command, args, { cwd, env, quiet: true });
  if (!ok) throw new Unsupported(`\`${command} ${args.join(' ')}\` failed`);
  return output;
}

/** The `oodi` executable Cargo reports, wherever its target directory and triple put it. */
function executable(output: string) {
  let found: string | undefined;
  for (const line of output.split('\n')) {
    if (!line.startsWith('{')) continue;
    const message = JSON.parse(line);
    if (message.reason === 'compiler-artifact' && message.target.name === 'oodi' && message.executable)
      found = message.executable;
  }
  return found;
}

async function buildInWorktree(context: Context): Promise<Backend> {
  const { ok, output } = await run(
    context,
    'cargo',
    ['build', '--bin', 'oodi', '--message-format', 'json-render-diagnostics'],
    { cwd: context.root },
  );
  const binary = ok && executable(output);
  if (!binary) throw new Error('cargo build failed');
  return { binary, source: 'worktree' };
}

async function cachedBackend(context: Context): Promise<Backend & { key: string }> {
  if (process.platform === 'win32') throw new Unsupported('not available on Windows');
  const git = gitEnv(context.env);
  const common = (
    await need(context, 'git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], context.root, git)
  ).trim();
  const cache = path.join(realpathSync(common), 'oodi-browser-test');
  for (const dir of [cache, path.join(cache, 'entries'), path.join(cache, 'locks')]) privateDir(dir);
  const binary = path.join(context.dir, 'oodi');

  // Test what the worktree holds now, not what it held when a long build began.
  for (let attempt = 0; attempt < 3; attempt++) {
    const settings = await buildSettings(context);
    const inputs = await readInputs(context, git);
    const key = cacheKey(inputs, settings);
    const entry = path.join(cache, 'entries', key);
    let source: 'hit' | 'built' = 'hit';
    if (context.fresh || (await reuse(context, entry, key, binary)) !== 'ok') {
      source = await withLock(context, path.join(cache, 'locks', key), short(key), async () => {
        const state = context.fresh ? 'missing' : await reuse(context, entry, key, binary);
        if (state === 'ok') return 'hit';
        if (state !== 'missing') {
          context.log(`Backend ${short(key)}: discarding the cached copy (${state})`);
          remove(path.join(cache, 'entries'), key);
        }
        await buildSnapshot(context, cache, key, inputs, settings, context.fresh || state !== 'missing');
        const taken = await reuse(context, entry, key, binary);
        if (taken !== 'ok') throw new Error(`the new entry is unusable (${taken})`);
        prune(cache, key);
        return 'built';
      });
    }
    if (cacheKey(await readInputs(context, git), await buildSettings(context)) === key) return { binary, source, key };
    context.log('Backend inputs changed meanwhile; checking again');
  }
  throw new Unsupported('backend inputs keep changing');
}

/** A directory only this user can change. */
function privateDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid!() || stat.mode & 0o077)
    throw new Unsupported(`${dir} is not a private directory`);
}

/** Without variables that point Git at another repository. */
function gitEnv(env: NodeJS.ProcessEnv) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('GIT_')));
}

/** Tracked and new files, as `.gitignore`d ones don't belong to a build. */
async function readInputs(context: Context, env: NodeJS.ProcessEnv): Promise<Inputs> {
  const listed = await need(
    context,
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...INPUTS],
    context.root,
    env,
  );
  const inputs: Inputs = new Map();
  for (const name of [...new Set([...listed.split('\0'), ...TOOLCHAIN_FILES])].filter(Boolean).sort()) {
    const file = path.join(context.root, name);
    let stat;
    try {
      stat = lstatSync(file);
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code!)) continue;
      throw error;
    }
    if (!stat.isFile()) throw new Unsupported(`${name} is not a regular file`);
    inputs.set(name, readFileSync(file));
  }
  if (!inputs.has('Cargo.lock') || !inputs.has('src/main.rs')) throw new Unsupported('backend sources are missing');
  return inputs;
}

function cacheKey(inputs: Inputs, settings: Settings) {
  const hash = createHash('sha256');
  const add = (data: string | Buffer) => hash.update(`${Buffer.byteLength(data)}:`).update(data);
  add(settings.key);
  for (const [name, data] of inputs) {
    add(name);
    add(data);
  }
  return hash.digest('hex');
}

/** What besides the sources decides the binary, and the environment to build it in. */
async function buildSettings(context: Context): Promise<Settings> {
  const env: NodeJS.ProcessEnv = {};
  const keyed: Record<string, string> = {};
  for (const [name, value] of Object.entries(context.env).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (value === undefined || LOCATION_ENV.test(name)) continue;
    if (UNSUPPORTED_ENV.test(name)) {
      if (value) throw new Unsupported(`${name} is set`);
      continue;
    }
    if (PASSED_ENV.test(name)) env[name] = value;
    else if (KEYED_ENV.test(name)) env[name] = keyed[name] = value;
  }
  const cargoHome = cargoHomeOf(context);
  const configs = cargoConfigs(cargoHome);
  for (const { file, text } of configs) checkConfig(file, text);
  checkProjectConfig(context.root, cargoHome);
  const toolchain = await rustVersions(context, context.root, env);
  const [cc, sdk] = await Promise.all([
    run(context, env.CC || 'cc', ['--version'], { cwd: context.root, env, quiet: true }),
    process.platform === 'darwin'
      ? run(context, 'xcrun', ['--show-sdk-version'], { cwd: context.root, env, quiet: true })
      : undefined,
  ]);
  if (!cc.ok) throw new Unsupported('cannot identify the C compiler');
  const key = JSON.stringify({
    schema: SCHEMA,
    platform: [process.platform, process.arch],
    args: CARGO_ARGS,
    placeholder: PLACEHOLDER.data.toString(),
    toolchain,
    cc: cc.output,
    sdk: sdk?.output,
    env: keyed,
    config: configs.map(({ text }) => text),
  });
  return { key, toolchain, env };
}

async function rustVersions(context: Context, cwd: string, env: NodeJS.ProcessEnv) {
  return (
    await Promise.all([need(context, 'rustc', ['-vV'], cwd, env), need(context, 'cargo', ['-vV'], cwd, env)])
  ).join('');
}

function cargoConfigs(dir: string) {
  return ['config', 'config.toml']
    .map((name) => path.join(dir, name))
    .filter((file) => existsSync(file))
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }));
}

/** Refuse settings that reach files or programs outside the key. */
function checkConfig(file: string, text: string) {
  const config = Bun.TOML.parse(text) as Record<string, Record<string, unknown>>;
  const unsupported =
    Object.keys(config).find((name) => !SUPPORTED_CONFIG.has(name)) ??
    Object.keys(config.build ?? {}).find((name) => name.startsWith('rustc'));
  if (unsupported) throw new Unsupported(`${file} sets ${unsupported}`);
}

/**
 * Cargo merges the config files in `dir` and above, and a snapshot in the
 * worktree's target directory has other parents than one elsewhere.
 */
function checkProjectConfig(dir: string, cargoHome: string) {
  const known = existsSync(cargoHome) && realpathSync(cargoHome);
  for (let parent = realpathSync(dir); ; parent = path.dirname(parent)) {
    const config = path.join(parent, '.cargo');
    if (cargoConfigs(config).length && realpathSync(config) !== known)
      throw new Unsupported(`${config} has a Cargo config`);
    if (parent === path.dirname(parent)) return;
  }
}

/** Cargo.lock has no source for packages from a folder, whose files the key would miss. */
function checkPackages(lock: Buffer) {
  const { package: packages = [] } = Bun.TOML.parse(lock.toString()) as { package?: { name: string; source?: string }[] };
  const local = packages.find(({ name, source }) => !source && name !== 'oodi');
  if (local) throw new Unsupported(`${local.name} is a local crate`);
}

/** Compile `inputs` and add the result to the cache. */
async function buildSnapshot(
  context: Context,
  cache: string,
  key: string,
  inputs: Inputs,
  settings: Settings,
  recompile: boolean,
) {
  checkPackages(inputs.get('Cargo.lock')!);
  const metadata = JSON.parse(
    await need(context, 'cargo', ['metadata', '--no-deps', '--locked', '--format-version', '1'], context.root),
  );
  if (!metadata.build_directory) throw new Unsupported('Cargo is too old to share dependencies');
  // Reuses the worktree's compiled dependencies. The `browser-test` feature gives
  // `oodi` itself a separate place there, so neither build invalidates the other.
  mkdirSync(metadata.build_directory, { recursive: true });
  const buildDir = realpathSync(metadata.build_directory);
  const stage = path.join(buildDir, 'oodi-browser-test');
  mkdirSync(stage, { recursive: true });
  await withLock(context, path.join(stage, 'lock'), 'this target directory', async () => {
    const source = path.join(stage, 'src');
    const marker = path.join(stage, 'built');
    const files: Inputs = new Map([...inputs, [PLACEHOLDER.path, PLACEHOLDER.data]]);
    const current = existsSync(marker) && readFileSync(marker, 'utf8') === key;
    rmSync(marker, { force: true });
    writeSnapshot(source, files);
    // Cargo misses a file added to an embedded folder, so recompile for every key.
    if (!current || recompile) utimesSync(path.join(source, 'src', 'main.rs'), new Date(), new Date());
    checkProjectConfig(source, cargoHomeOf(context));
    if ((await rustVersions(context, source, settings.env)) !== settings.toolchain)
      throw new Unsupported('the target directory uses another Rust toolchain');

    const errors = path.join(context.dir, 'backend-build.log');
    context.log(`Backend ${short(key)}: building (log: ${errors})`);
    const { ok, output } = await run(context, 'cargo', [...CARGO_ARGS, '--target-dir', path.join(stage, 'out')], {
      cwd: source,
      env: { ...settings.env, CARGO_BUILD_BUILD_DIR: buildDir, OODI_PREBUILT_FRONTEND: '1' },
      errors,
    });
    const binary = ok && executable(output);
    if (!binary) throw new Unsupported(`the build failed (${errors})`);
    checkDependencies(`${binary}.d`, source, buildDir);
    if (!sameSnapshot(source, files)) throw new Unsupported('the sources changed under the build');
    if ((await buildSettings(context)).key !== settings.key)
      throw new Unsupported('the build settings changed during the build');
    if (!(await runs(context, binary))) throw new Unsupported("the new backend doesn't run");
    writeFileSync(marker, key);
    // Before another key's build here can replace the binary.
    await publish(cache, key, binary, settings.toolchain);
  });
}

const cargoHomeOf = (context: Context) =>
  path.resolve(context.root, context.env.CARGO_HOME || path.join(context.env.HOME || homedir(), '.cargo'));

function listFiles(dir: string, prefix = ''): string[] {
  return readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const name = path.posix.join(prefix, entry.name);
    return entry.isDirectory() ? listFiles(dir, name) : [name];
  });
}

/** Make `dir` hold exactly `files`, leaving unchanged ones so Cargo can build incrementally. */
function writeSnapshot(dir: string, files: Inputs) {
  mkdirSync(dir, { recursive: true });
  for (const name of listFiles(dir)) if (!files.has(name)) rmSync(path.join(dir, name));
  for (const [name, data] of files) {
    const file = path.join(dir, name);
    if (lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file).equals(data)) continue;
    // A folder left empty by the removals above may have a file's name now.
    rmSync(file, { recursive: true, force: true });
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
}

function sameSnapshot(dir: string, files: Inputs) {
  const names = listFiles(dir);
  return names.length === files.size && names.every((name) => files.get(name)?.equals(readFileSync(path.join(dir, name))));
}

/** Every file rustc read must be in the snapshot, or made by a build script beside it. */
function checkDependencies(file: string, source: string, buildDir: string) {
  const [, listed] = /^.*?[^\\]: (.*)$/m.exec(readFileSync(file, 'utf8')) ?? [];
  if (!listed) throw new Unsupported(`${file} lists no dependencies`);
  for (const name of listed.split(/(?<!\\) /).filter(Boolean)) {
    const dependency = path.resolve(source, name.replaceAll('\\ ', ' '));
    if (!dependency.startsWith(buildDir + path.sep))
      throw new Unsupported(`the backend reads ${dependency}, which is no known input`);
  }
}

/** Run `action` holding `file`, which the OS releases if this process dies. */
async function withLock<T>(context: Context, file: string, what: string, action: () => Promise<T>): Promise<T> {
  const database = new Database(file, { create: true });
  try {
    database.exec('PRAGMA busy_timeout = 0');
    for (let waiting = false; ; waiting = true) {
      if (context.interrupted()) throw new Interrupted();
      try {
        database.exec('BEGIN EXCLUSIVE');
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== 'SQLITE_BUSY') throw error;
      }
      if (!waiting) context.log(`Backend: waiting for another build of ${what}`);
      // SQLite's own wait would hold up signals.
      await Bun.sleep(100);
    }
    // Keeps `prune` off a lock in use.
    utimesSync(file, new Date(), new Date());
    return await action();
  } finally {
    database.close();
  }
}

async function sha256(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk);
  return hash.digest('hex');
}

function sync(file: string) {
  const fd = openSync(file, 'r');
  fsyncSync(fd);
  closeSync(fd);
}

/** Add an entry in one step, so that none is ever incomplete. */
async function publish(cache: string, key: string, binary: string, toolchain: string) {
  const entries = path.join(cache, 'entries');
  const staged = path.join(entries, `.tmp-${randomUUID()}`);
  mkdirSync(staged, { mode: 0o700 });
  try {
    const copy = path.join(staged, 'oodi');
    copyFileSync(binary, copy, constants.COPYFILE_FICLONE);
    chmodSync(copy, 0o500);
    sync(copy);
    const manifest: Manifest = {
      schema: SCHEMA,
      key,
      sha256: await sha256(copy),
      size: lstatSync(copy).size,
      toolchain,
      built: new Date().toISOString(),
    };
    writeFileSync(path.join(staged, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o400 });
    sync(path.join(staged, 'manifest.json'));
    remove(entries, key);
    renameSync(staged, path.join(entries, key));
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}

/** Copy the entry's binary to `target` if the copy is what was built. */
async function take(entry: string, key: string, target: string): Promise<string> {
  rmSync(target, { force: true });
  try {
    const own = (stat: ReturnType<typeof lstatSync>) => stat!.uid === process.getuid!() && !(Number(stat!.mode) & 0o022);
    const dir = lstatSync(entry);
    if (!dir.isDirectory() || !own(dir)) return 'not a private directory';
    const cached = path.join(entry, 'oodi');
    const stat = lstatSync(cached);
    if (!stat.isFile() || !own(stat)) return 'not a private file';
    const manifest = JSON.parse(readFileSync(path.join(entry, 'manifest.json'), 'utf8')) as Manifest;
    if (manifest.schema !== SCHEMA || manifest.key !== key) return 'another key';
    if (manifest.size !== stat.size) return 'wrong size';
    copyFileSync(cached, target, constants.COPYFILE_FICLONE);
    chmodSync(target, 0o500);
    if ((await sha256(target)) !== manifest.sha256) return 'wrong checksum';
    // Marks it as used, for `prune`.
    utimesSync(entry, new Date(), new Date());
    return 'ok';
  } catch (error) {
    if (error instanceof SyntaxError) return 'bad manifest';
    // Anything else, such as a full disk, says nothing about the entry.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return existsSync(entry) ? 'incomplete' : 'missing';
  }
}

async function runs(context: Context, binary: string) {
  const { ok, output } = await run(context, binary, ['--version'], { cwd: context.dir, quiet: true });
  return ok && output.startsWith('oodi ');
}

/** `take`, also trying the copy, which gets macOS's first-run scan over with. */
async function reuse(context: Context, entry: string, key: string, target: string): Promise<string> {
  const state = await take(entry, key, target);
  if (state !== 'ok' || (await runs(context, target))) return state;
  // The entry isn't to blame if nothing runs from this directory.
  if (await runs(context, path.join(entry, 'oodi'))) throw new Unsupported(`programs don't run from ${context.dir}`);
  return "doesn't run";
}

/** Drop an entry in one step, so that a partly deleted one never looks valid. */
function remove(entries: string, name: string) {
  const doomed = path.join(entries, `.tmp-${randomUUID()}`);
  try {
    renameSync(path.join(entries, name), doomed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  rmSync(doomed, { recursive: true, force: true });
}

/** Keep recently used entries. Runs have their own copies, so none is in use. */
export function prune(cache: string, keep?: string) {
  const now = Date.now();
  const age = (file: string) => {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    return stat ? now - stat.mtimeMs : 0;
  };
  const entries = path.join(cache, 'entries');
  const listed = readdirSync(entries).map((name) => ({ name, age: age(path.join(entries, name)) }));
  for (const { name } of listed.filter(({ name, age }) => name.startsWith('.tmp-') && age > MAX_LEFTOVER_MS))
    rmSync(path.join(entries, name), { recursive: true, force: true });
  listed
    .filter(({ name }) => !name.startsWith('.tmp-') && name !== keep)
    .sort((a, b) => a.age - b.age)
    .forEach(({ name, age }, index) => {
      if (index + 1 >= MAX_ENTRIES || age > MAX_AGE_MS) remove(entries, name);
    });
  const locks = path.join(cache, 'locks');
  for (const name of readdirSync(locks))
    if (age(path.join(locks, name)) > MAX_AGE_MS) rmSync(path.join(locks, name), { force: true });
}
