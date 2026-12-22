/**
 * Run each browser test file against its own fresh oodi stack: a debug
 * backend and Vite on free ports, with a random token, `/bin/sh`, and
 * temporary XDG and Git config, so neither the user's config, profiles, shell,
 * nor a running `just dev` affects it. Shells read `shrc` in the config
 * directory (`ENV`) if a test writes one. A fake `multipass` (`test-bin`) logs to
 * the stack's `multipass` directory, and a fake `gh` answers from its `gh`
 * directory. Fake `claude` and `codex` carry out task steps, saving their
 * arguments in its `agents` directory. Its config.toml sets `animations = false`
 * unless the file has a `// browser-test-stack: animations` line or
 * `OODI_TEST_ANIMATIONS=1` is set; tests rewrite it with `writeConfig`
 * (`browser-test-utils.ts`), which keeps that. Vite gets `VITE_OODI_TEST`, which
 * installs the page's test hook (`settled`, `command`). A file with a
 * `// browser-test-stack: restarts` line (and the chat test) gets its backend
 * started again after `POST /api/server/shutdown`. A file with a
 * `// browser-test-stack: team` line gets team mode at the Vite origin with
 * two members, Ada (admin) and Bob (member), whose passkeys tests put in
 * Chromium's virtual authenticator (`signInAs` in `browser-test-utils.ts`);
 * `team bootstrap` makes both plain members, so no admin can sign in yet.
 * `team sso` adds sign-in through a fake Entra tenant (`test-sso-provider.ts`),
 * which tests change with `provider` (`browser-test-utils.ts`), and serves the
 * app over HTTPS with a certificate of its own (`trustStack`); `team sso
 * bootstrap` leaves out the admin, and `team sso checks` has the server check
 * members with the provider every second or two instead of hourly.
 * Members' homes are made in the stack's `homes` directory from its `skel`,
 * and the server's own `HOME` is its empty `account` directory.
 * A `// browser-test-stack: missing-home` line sets the same path as the
 * server's `HOME` in single-user mode but leaves it absent.
 * A `// browser-test-stack: surface-stubs` line puts stub `nvim`, `code`,
 * `openvscode-server`, and Chrome/Chromium first on the server's `PATH`, each
 * appending its name and arguments to `OODI_TEST_SURFACES` (a file) and
 * failing, so tests can check that nothing ran them.
 * A `// browser-test-stack: built-ui` line, for a file that loads the UI from a
 * backend instead of Vite, builds this worktree's UI for `OODI_TEST_ASSETS`.
 *
 * Usage: bun browser-test-stack.ts [--jobs N] [--shard I/N] [--repeat N] [--fresh-backend] <test.ts>...
 * `--jobs` runs that many files at once (default `OODI_TEST_JOBS`, else 1 in
 * CI and up to 4 by core count elsewhere), printing each file's output when it
 * ends. `--repeat N` runs each file N times, each on a fresh stack, and prints
 * per-file pass counts. `--shard I/N` balances estimated durations across N
 * shards, spreading each file's repeats across them. The backend comes from
 * browser-test-backend.ts, which reuses one built from the same inputs.
 * `--fresh-backend` or `OODI_TEST_FRESH_BACKEND=1` rebuilds it. Tests get its
 * path as `OODI_TEST_BINARY` (`testBinary` in `browser-test-utils.ts`).
 *
 * Only scripts/test-browser-port.ts sets OODI_TEST_VITE_PORT. It's the
 * preferred Vite port, skipped if either loopback address is busy.
 *
 * Tests' browsers (`launchBrowser` in `browser-test-utils.ts`) record a
 * Playwright trace per context into the stack's `traces` dir, kept with the
 * stack logs when the file fails. A failure names the step that failed: the
 * last `STEP <name>` (`step()`) without its `PASS <name>`, else the step after
 * the last `PASS <name>`.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { installEpicTrash } from './browser-epic-trash';
import { acquireBackend, Interrupted, type Backend } from './browser-test-backend';
import { baseEnv, claimed, claimPort, makeXdg, probePort } from './browser-stack-env';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { shardRuns, type Run } from './browser-test-shards';
import { startProvider } from './test-sso-provider';

const frontend = import.meta.dir;
const root = path.dirname(frontend);

function usage(message?: string): never {
  if (message) console.error(message);
  console.error('usage: bun browser-test-stack.ts [--jobs N] [--shard I/N] [--repeat N] [--fresh-backend] <test.ts>...');
  process.exit(2);
}

let jobs =
  Number(process.env.OODI_TEST_JOBS) ||
  (process.env.CI ? 1 : Math.min(4, Math.max(1, Math.floor(availableParallelism() / 4))));
let shard = { index: 1, count: 1 };
let repeat = 1;
let freshBackend = process.env.OODI_TEST_FRESH_BACKEND === '1';
let tests: string[] = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--jobs') jobs = Number(args[++i]);
  else if (args[i] === '--repeat') repeat = Number(args[++i]);
  else if (args[i] === '--fresh-backend') freshBackend = true;
  else if (args[i] === '--shard') {
    const match = /^(\d+)\/(\d+)$/.exec(args[++i] ?? '');
    if (!match) usage();
    shard = { index: Number(match[1]), count: Number(match[2]) };
  } else tests.push(args[i].replace(/^(\.\/)?frontend\//, ''));
}
if (
  !tests.length ||
  !Number.isInteger(jobs) ||
  jobs < 1 ||
  !Number.isInteger(repeat) ||
  repeat < 1 ||
  shard.index < 1 ||
  shard.index > shard.count
) {
  usage();
}
const runs = shardRuns(tests, repeat, shard);

let interrupted = false;
const live = new Set<ChildProcess>();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    interrupted = true;
    for (const child of live) kill(child, 'SIGTERM');
  });
}

function kill(child: ChildProcess, signal: NodeJS.Signals) {
  try {
    // Detached children lead their own process group (Vite runs under bunx).
    process.kill(-child.pid!, signal);
  } catch {
    child.kill(signal);
  }
}

function exited(child: ChildProcess) {
  return new Promise<number>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve(child.exitCode ?? 1);
    else child.once('exit', (code) => resolve(code ?? 1));
  });
}

async function stop(child: ChildProcess) {
  kill(child, 'SIGTERM');
  const timeout = Bun.sleep(5000).then(() => 'timeout' as const);
  if ((await Promise.race([exited(child), timeout])) === 'timeout') kill(child, 'SIGKILL');
  await exited(child);
  live.delete(child);
}

function start(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; log?: string }) {
  const output = options.log ? openSync(options.log, 'a') : 'inherit';
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    detached: !!options.log,
    stdio: ['ignore', output, output],
  });
  live.add(child);
  return child;
}

type Team = 'admin' | 'bootstrap' | 'sso' | 'sso bootstrap' | 'sso checks' | undefined;
type StackRun = (
  url: string,
  backendUrl: string,
  token: string,
  configHome: string,
  team?: string,
  sso?: { provider: string; tls: string },
) => Promise<number>;

/** A certificate for localhost in `dir`, as `cert.pem` and `key.pem`. */
function makeCertificate(dir: string) {
  mkdirSync(dir);
  const made = spawnSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost'],
      ...['-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
      ...['-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')],
    ],
    { encoding: 'utf8' },
  );
  if (made.status !== 0) throw new Error(`openssl: ${made.error ?? made.stderr}`);
}

/**
 * Team members for a stack at `url`: each a P-256 key pair whose public half
 * `oodi team-seed` enrolls and whose private half tests give the virtual
 * authenticator, with the member's ID as the credential's user handle.
 */
function teamMembers(url: string, team: NonNullable<Team>) {
  return [
    { name: 'Ada', role: team.endsWith('bootstrap') ? 'member' : 'admin' },
    { name: 'Bob', role: 'member' },
  ].map(({ name, role }) => {
    const id = randomUUID();
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const credentialId = randomBytes(16);
    return {
      seed: {
        id,
        name,
        // Bob's home gets both Git identity fields.
        email: name === 'Bob' ? 'bob@example.com' : null,
        role,
        credential_id: credentialId.toString('base64url'),
        x: jwk.x,
        y: jwk.y,
      },
      // CDP's WebAuthn.addCredential, which takes standard base64.
      test: {
        name,
        role,
        id,
        rpId: new URL(url).hostname,
        credentialId: credentialId.toString('base64'),
        privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
        userHandle: Buffer.from(id.replaceAll('-', ''), 'hex').toString('base64'),
      },
    };
  });
}

class PortConflict extends Error {}

function checkProcess(child: ChildProcess, name: string, log: string, token: string) {
  if (child.exitCode === null && child.signalCode === null) return;
  const reason = child.signalCode ?? `code ${child.exitCode}`;
  const tail = readFileSync(log, 'utf8').trim().split('\n').slice(-12).join('\n').replaceAll(token, '[redacted]');
  const message = `${name} exited during startup (${reason})\n${tail}`;
  if (/EADDRINUSE|address already in use|port \d+ is already in use/i.test(tail)) throw new PortConflict(message);
  throw new Error(message);
}

async function checkClient(origin: string, signal: AbortSignal, ca?: string) {
  const url = `${origin}/@vite/client`;
  let detail = url;
  try {
    const response = await fetch(url, { signal, redirect: 'manual', tls: { ca } });
    detail += ` ${response.status}`;
    const matched = (await response.text()).includes('[vite]');
    return { ok: response.ok && matched, detail: `${detail} [vite]=${matched}` };
  } catch (error) {
    return { ok: null, detail: `${detail} ${error}` };
  }
}

// Check both routes to Vite before sending the token to its IPv4 proxy.
async function checkStack(viteUrl: string, pageUrl: string, token: string, signal: AbortSignal, ca?: string) {
  const direct = await checkClient(viteUrl, signal, ca);
  if (!direct.ok) return `${direct.detail}, /api/sessions skipped`;

  const page = await checkClient(pageUrl, signal, ca);
  const clients = `${direct.detail}, ${page.detail}`;
  if (!page.ok) {
    const detail = `${clients}, /api/sessions skipped`;
    if (page.ok === false) throw new PortConflict(detail);
    // A listener that stalls or drops the connection never returns a status.
    const port = Number(new URL(pageUrl).port);
    if (!(await probePort('::1', port))) throw new PortConflict(`${detail}, [::1]:${port} is busy`);
    return detail;
  }

  const api = `${viteUrl}/api/sessions`;
  try {
    const response = await fetch(api, {
      signal,
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}` },
      tls: { ca },
    });
    return response.ok ? null : `${clients}, ${api} ${response.status}`;
  } catch (error) {
    return `${clients}, ${api} ${error}`;
  }
}

async function withStack(
  dir: string,
  run: StackRun,
  chatTest: boolean,
  baseConfig: string,
  /** Start the backend again after it exits cleanly (`POST /api/server/shutdown`). */
  restarts: boolean,
  team: Team,
  surfaceStubs: boolean,
  missingHome: boolean,
  epicTrash: string | undefined,
  preferredPort: number,
) {
  const ports: number[] = [];
  try {
    const backendPort = await claimPort(ports);
    const vitePort = await claimPort(ports, preferredPort);
    // The fake release server must not get either port before its server binds.
    const releasesPort = await claimPort(ports);
    return await withPorts(
      dir,
      run,
      chatTest,
      baseConfig,
      restarts,
      backendPort,
      vitePort,
      releasesPort,
      team,
      surfaceStubs,
      missingHome,
      epicTrash,
    );
  } finally {
    for (const port of ports) claimed.delete(port);
  }
}

async function withPorts(
  dir: string,
  run: StackRun,
  chatTest: boolean,
  baseConfig: string,
  restarts: boolean,
  backendPort: number,
  vitePort: number,
  releasesPort: number,
  team: Team,
  surfaceStubs: boolean,
  missingHome: boolean,
  epicTrash: string | undefined,
) {
  const token = randomBytes(18).toString('base64url');
  const sso = team?.startsWith('sso');
  const tls = sso ? path.join(dir, 'tls') : undefined;
  if (tls) makeCertificate(tls);
  const ca = tls && readFileSync(path.join(tls, 'cert.pem'), 'utf8');
  const scheme = tls ? 'https' : 'http';
  const url = `${scheme}://localhost:${vitePort}`;
  const viteUrl = `${scheme}://127.0.0.1:${vitePort}`;
  const xdg = makeXdg(dir);
  const testBin = path.join(frontend, 'test-bin');
  const backendEnv = baseEnv();
  let serverPath = `${testBin}${path.delimiter}${process.env.PATH}`;
  const shrc = path.join(xdg.XDG_CONFIG_HOME, 'shrc');
  if (chatTest) {
    // Find agy only through the interactive pane shell's PATH.
    delete backendEnv.TERM_PROGRAM;
    const serverBin = path.join(dir, 'server-bin');
    const shellBin = path.join(dir, 'shell-bin');
    mkdirSync(serverBin);
    mkdirSync(shellBin);
    for (const name of readdirSync(testBin)) {
      symlinkSync(path.join(testBin, name), path.join(name === 'agy' ? shellBin : serverBin, name));
    }
    symlinkSync(path.join(testBin, 'lib'), path.join(shellBin, 'lib'));
    symlinkSync(process.execPath, path.join(serverBin, 'bun'));
    serverPath = [serverBin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter);
    writeFileSync(shrc, `if [ "$TERM_PROGRAM" = oodi ]; then export PATH="${shellBin}:$PATH"; fi\n`);
  }
  if (surfaceStubs) {
    const stubs = path.join(dir, 'surface-bin');
    mkdirSync(stubs);
    // Every name `browser::PATH_PROGRAMS` tries; a macOS app bundle can't be stubbed.
    for (const name of [
      'nvim',
      'code',
      'openvscode-server',
      'google-chrome',
      'google-chrome-stable',
      'chromium',
      'chromium-browser',
    ]) {
      const stub = path.join(stubs, name);
      writeFileSync(stub, `#!/bin/sh\necho "${name} $*" >> '${path.join(dir, 'surfaces')}'\nexit 1\n`);
      chmodSync(stub, 0o755);
    }
    serverPath = `${stubs}${path.delimiter}${serverPath}`;
  }
  if (epicTrash) {
    serverPath = `${epicTrash}${path.delimiter}${serverPath}`;
    if (Bun.which('osascript', { PATH: serverPath }) !== path.join(epicTrash, 'osascript'))
      throw new Error('Missing stack-local osascript');
  }
  mkdirSync(path.join(xdg.XDG_CONFIG_HOME, 'oodi'));
  // Members' homes under the stack, made from a skeleton with one file.
  const skeleton = path.join(dir, 'skel');
  if (team) {
    mkdirSync(skeleton);
    writeFileSync(path.join(skeleton, '.skel-marker'), 'from the skeleton\n');
  }
  // In team mode, the server's own home is the account's, whose
  // `~/.local/bin` members' `PATH`s put before the server's: an empty one, so
  // they find the fake CLIs, never the developer's.
  const accountHome = path.join(dir, 'account');
  if (team) mkdirSync(accountHome);
  const teamConfig = team
    ? `[team]\nurl = "${url}"\nhomes = "${path.join(dir, 'homes')}"\nskeleton = "${skeleton}"\n`
    : '';
  const provider = sso ? startProvider(`${url}/sso/callback`) : undefined;
  const ssoConfig = provider?.config(path.join(dir, 'sso-secret')) ?? '';
  writeFileSync(
    path.join(xdg.XDG_CONFIG_HOME, 'oodi', 'config.toml'),
    (chatTest ? `${baseConfig}[chat]\ndefault-agent = "codex"\n` : baseConfig) + teamConfig + ssoConfig,
  );
  const members = team ? teamMembers(url, team) : [];
  if (team) {
    const seeded = spawnSync(binary, ['team-seed', '--url', url], {
      env: { ...baseEnv(), ...xdg },
      input: JSON.stringify(members.map((member) => member.seed)),
      encoding: 'utf8',
    });
    if (seeded.status !== 0) throw new Error(`oodi team-seed: ${seeded.stderr}`);
  }
  // Release assets for the sandbox's agent image: files a test writes under
  // `releases` exist; other paths 404. So no stack asks GitHub.
  const releasesDir = path.join(dir, 'releases');
  mkdirSync(releasesDir);
  let releases;
  try {
    releases = Bun.serve({
      hostname: '127.0.0.1',
      port: releasesPort,
      fetch(request) {
        const file = path.join(releasesDir, decodeURIComponent(new URL(request.url).pathname));
        const found = file.startsWith(releasesDir + path.sep) && existsSync(file);
        return new Response(null, { status: found ? 200 : 404 });
      },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    throw new PortConflict(`Release server could not bind 127.0.0.1:${releasesPort}: ${error}`);
  }
  const serverAccount = {
    GH_TOKEN: 'server-token',
    GIT_AUTHOR_NAME: 'Server',
    GIT_AUTHOR_EMAIL: 'server@example.com',
    GIT_COMMITTER_NAME: 'Server',
    GIT_COMMITTER_EMAIL: 'server@example.com',
  };
  const backendLog = path.join(dir, 'backend.log');
  const viteLog = path.join(dir, 'vite.log');
  const launchBackend = () =>
    start(
      binary,
      [
        '--no-browser',
        '--host',
        '127.0.0.1',
        '--port',
        String(backendPort),
        '--shell',
        '/bin/sh',
        '--public-url',
        url,
        '--public-url',
        viteUrl,
      ],
      {
        cwd: dir,
        env: {
          ...backendEnv,
          ...xdg,
          ...(team || missingHome ? { HOME: accountHome } : {}),
          PATH: serverPath,
          OODI_FAKE_MULTIPASS: path.join(dir, 'multipass'),
          OODI_FAKE_OPENER: path.join(dir, 'opener'),
          OODI_FAKE_GH: path.join(dir, 'gh'),
          OODI_FAKE_GLAB: path.join(dir, 'glab'),
          OODI_FAKE_GT: path.join(dir, 'gt'),
          OODI_FAKE_AGY: path.join(dir, 'agy'),
          OODI_FAKE_GROK: path.join(dir, 'grok'),
          OODI_FAKE_AGENTS: path.join(dir, 'agents'),
          OODI_FAKE_LSP: path.join(dir, 'lsp'),
          OODI_AUTH_TOKEN: token,
          // Never ask GitHub for releases; tests fake update status.
          OODI_NO_UPDATE_CHECK: '1',
          OODI_TEST_FAST_TASKS: '1',
          ...(team === 'sso checks' ? { OODI_TEST_FAST_SSO_CHECKS: '1' } : {}),
          // A chat paused on a usage limit resumes a second after the reset.
          OODI_LIMIT_RESUME_DELAY: '1',
          OODI_AGENT_IMAGE_RELEASES: `http://127.0.0.1:${releasesPort}`,
          ENV: shrc,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          // The server's own credentials, which members' work never uses.
          ...(team ? serverAccount : {}),
        },
        log: backendLog,
      },
    );
  let backend = launchBackend();
  let stopping = false;
  const restart = (current: ChildProcess) => {
    writeFileSync(path.join(dir, 'backend.pid'), String(current.pid));
    void exited(current).then((code) => {
      if (!stopping && !interrupted && code === 0) {
        live.delete(current);
        backend = launchBackend();
        restart(backend);
      }
    });
  };
  if (restarts) restart(backend);
  const vite = start(
    'bunx',
    ['vite', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort', '--bypass-lock'],
    {
      cwd: frontend,
      // `VITE_OODI_TEST` installs the page's test hook (`settled`).
      env: {
        ...baseEnv(),
        OODI_BACKEND_PORT: String(backendPort),
        VITE_OODI_TEST: '1',
        ...(tls ? { OODI_TEST_TLS: tls } : {}),
      },
      log: viteLog,
    },
  );
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      checkProcess(backend, 'backend', backendLog, token);
      checkProcess(vite, 'Vite', viteLog, token);
      const signal = AbortSignal.timeout(Math.min(5000, Math.max(1, deadline - Date.now())));
      const failure = await checkStack(viteUrl, url, token, signal, ca);
      if (!failure) break;
      if (Date.now() + 200 >= deadline) {
        throw new Error(`stack did not become ready within 60s: ${failure}`);
      }
      if (interrupted) return 130;
      await Bun.sleep(200);
    }
    // Chromium may choose IPv6 even if Bun reached localhost over IPv4.
    if (!(await probePort('::1', vitePort))) throw new PortConflict(`[::1]:${vitePort} became busy during startup`);
    const teamJson = team ? JSON.stringify(members.map((member) => member.test)) : undefined;
    const ssoTest = provider && tls ? { provider: provider.url, tls } : undefined;
    return await run(url, `http://127.0.0.1:${backendPort}`, token, xdg.XDG_CONFIG_HOME, teamJson, ssoTest);
  } finally {
    stopping = true;
    await Promise.all([stop(vite), stop(backend)]);
    releases.stop(true);
    provider?.stop();
  }
}

// WebKit on macOS can't click while the display sleeps ("<html> intercepts
// pointer events"), so wake it and keep it on until this process exits.
if (process.platform === 'darwin') {
  spawn('caffeinate', ['-d', '-u', '-w', String(process.pid)], { stdio: 'ignore' })
    .on('error', () => {})
    .unref();
}

const temp = mkdtempSync(path.join(tmpdir(), 'oodi-browser-test-'));
// Vite's dependency cache is shared, so it's built once before stacks start.
const optimizeLog = path.join(temp, 'vite-optimize.log');
const optimize = start('bunx', ['vite', 'optimize'], { cwd: frontend, env: baseEnv(), log: optimizeLog });
const backendDir = path.join(temp, 'backend');
// Failed and interrupted runs keep their logs, not a backend.
process.on('exit', () => rmSync(path.join(backendDir, 'oodi'), { force: true }));
const [acquired, optimized] = await Promise.all([
  acquireBackend({
    root,
    dir: backendDir,
    fresh: freshBackend,
    track: (child) => {
      live.add(child);
      child.once('close', () => live.delete(child));
    },
    interrupted: () => interrupted,
  }).catch((error): Backend | undefined => {
    if (!(error instanceof Interrupted)) console.error(String(error));
  }),
  exited(optimize),
]);
live.delete(optimize);
if (!acquired) process.exit(1);
if (optimized !== 0) {
  console.error(readFileSync(optimizeLog, 'utf8'));
  process.exit(1);
}
const { binary, source: backendSource } = acquired;

let builtUi: Promise<string> | undefined;
/** This worktree's production UI, built once per run. */
function buildUi() {
  return (builtUi ??= (async () => {
    const out = path.join(temp, 'ui');
    const log = path.join(temp, 'vite-build.log');
    // Its own output directory, so build.rs may run Vite meanwhile.
    const build = start('bunx', ['vite', 'build', '--bypass-lock', '--outDir', out, '--emptyOutDir'], {
      cwd: frontend,
      env: baseEnv(),
      log,
    });
    const code = await exited(build);
    live.delete(build);
    if (code !== 0) throw new Error(`vite build failed\n${readFileSync(log, 'utf8')}`);
    return out;
  })());
}

type Result = { file: string; run: number; ok: boolean; step?: string };
const results: Result[] = [];

/** Where a failed test's output says it stopped: its step, and its line in the test file. */
function failedStep(test: string, output: string) {
  const where = whereStep(output);
  const file = path.basename(test);
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = new RegExp(`at (?:.*[/\\\\])?${escaped}:(\\d+)`).exec(output)?.[1];
  return line ? `${where} (${file}:${line})` : where;
}

function whereStep(output: string) {
  let current: string | undefined;
  let passed: string | undefined;
  for (const line of output.split('\n')) {
    const match = /^(STEP|PASS) (.+)$/.exec(line.trimEnd());
    if (!match) continue;
    if (match[1] === 'STEP') current = match[2];
    else {
      passed = match[2];
      if (current === passed) current = undefined;
    }
  }
  if (current) return `at step "${current}"`;
  if (passed) return `in the step after "${passed}"`;
  return 'before the first PASS';
}

function label({ test, run }: Run) {
  return repeat > 1 ? `${test} (run ${run}/${repeat})` : test;
}

async function runFile(index: number, entry: Run, retry = false): Promise<void> {
  const { test } = entry;
  const name = path.basename(test, '.ts');
  const dir = path.join(temp, `${index + 1}-${name}${repeat > 1 ? `-run${entry.run}` : ''}${retry ? '-retry' : ''}`);
  mkdirSync(dir);
  // Run alone, output streams; otherwise it's printed whole at the end.
  const streaming = jobs === 1;
  const log = path.join(dir, 'test.log');
  if (streaming) console.log(`\n=== ${label(entry)}`);
  const startedAt = Date.now();
  // Motion is off unless the file asks for it, or `OODI_TEST_ANIMATIONS=1` for every file.
  const source = readFileSync(path.resolve(frontend, test), 'utf8');
  const animations = process.env.OODI_TEST_ANIMATIONS === '1' || /^\/\/ browser-test-stack: animations$/m.test(source);
  const baseConfig = animations ? '' : 'animations = false\n';
  const teamLine = /^\/\/ browser-test-stack: team(?: (bootstrap|sso|sso bootstrap|sso checks))?$/m.exec(source);
  const team: Team = teamLine ? ((teamLine[1] as Team) ?? 'admin') : undefined;
  let code: number;
  let error = '';
  try {
    // A backend built in the worktree serves its frontend/dist, which Cargo just built.
    const assets =
      backendSource !== 'worktree' && /^\/\/ browser-test-stack: built-ui$/m.test(source)
        ? await buildUi()
        : undefined;
    const epicTrash =
      process.platform === 'darwin' && name === 'epics-browser-test' && process.env.OODI_TEST_NATIVE_EPIC_TRASH !== '1'
        ? installEpicTrash(dir).bin
        : undefined;
    code = await withStack(
      dir,
      async (url, backendUrl, token, configHome, teamJson, sso) => {
        const child = spawn('bun', [test], {
          cwd: frontend,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            OODI_TEST_URL: url,
            OODI_TEST_BINARY: binary,
            OODI_TEST_ASSETS: assets,
            OODI_TEST_EPIC_TRASH: epicTrash,
            OODI_TEST_BACKEND_URL: backendUrl,
            OODI_AUTH_TOKEN: token,
            OODI_TEST_CONFIG_HOME: configHome,
            OODI_TEST_MULTIPASS: path.join(dir, 'multipass'),
            OODI_TEST_RELEASES: path.join(dir, 'releases'),
            OODI_TEST_OPENER: path.join(dir, 'opener'),
            OODI_TEST_GH: path.join(dir, 'gh'),
            OODI_TEST_GLAB: path.join(dir, 'glab'),
            OODI_TEST_GT: path.join(dir, 'gt'),
            OODI_TEST_AGY: path.join(dir, 'agy'),
            OODI_TEST_GROK: path.join(dir, 'grok'),
            OODI_TEST_AGENTS: path.join(dir, 'agents'),
            OODI_TEST_LSP: path.join(dir, 'lsp'),
            OODI_TEST_SURFACES: path.join(dir, 'surfaces'),
            OODI_TEST_TRACES: path.join(dir, 'traces'),
            OODI_TEST_BASE_CONFIG: baseConfig,
            ...(teamJson ? { OODI_TEST_TEAM: teamJson } : {}),
            ...(sso
              ? {
                  OODI_TEST_SSO_PROVIDER: sso.provider,
                  OODI_TEST_TLS: sso.tls,
                  NODE_EXTRA_CA_CERTS: path.join(sso.tls, 'cert.pem'),
                }
              : {}),
          },
        });
        live.add(child);
        const file = createWriteStream(log);
        for (const [stream, out] of [
          [child.stdout!, process.stdout],
          [child.stderr!, process.stderr],
        ] as const) {
          stream.on('data', (chunk: Buffer) => {
            file.write(chunk);
            if (streaming) out.write(chunk);
          });
        }
        const code = await exited(child);
        // Drain the pipes, but not forever: a process the test left behind may hold them.
        await Promise.race([
          Promise.all(
            [child.stdout!, child.stderr!].map((stream) => new Promise((resolve) => stream.once('close', resolve))),
          ),
          Bun.sleep(2000),
        ]);
        child.stdout!.destroy();
        child.stderr!.destroy();
        await new Promise((resolve) => file.end(resolve));
        live.delete(child);
        return code;
      },
      path.basename(test) === 'chat-browser-test.ts',
      baseConfig,
      path.basename(test) === 'chat-browser-test.ts' || /^\/\/ browser-test-stack: restarts$/m.test(source),
      team,
      /^\/\/ browser-test-stack: surface-stubs$/m.test(source),
      /^\/\/ browser-test-stack: missing-home$/m.test(source),
      epicTrash,
      retry ? 0 : Number(process.env.OODI_TEST_VITE_PORT ?? 0),
    );
  } catch (caught) {
    if (caught instanceof PortConflict && !retry && !interrupted) {
      console.warn(`${label(entry)}: ${caught.message}\nRetrying once on fresh ports`);
      return runFile(index, entry, true);
    }
    error = String(caught);
    code = 1;
  }
  let output = '';
  try {
    output = readFileSync(log, 'utf8');
  } catch {}
  if (!streaming) {
    console.log(`\n=== ${label(entry)}`);
    process.stdout.write(output);
  }
  if (error) console.error(error);
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  if (code !== 0 && interrupted) {
    console.error(`interrupted ${label(entry)}; stack logs in ${dir}`);
  } else if (code !== 0) {
    const step = error ? `with a stack error (${error})` : failedStep(test, output);
    results.push({ file: test, run: entry.run, ok: false, step });
    console.error(`FAIL ${label(entry)} ${step} (${seconds}s); stack logs in ${dir}`);
    try {
      for (const trace of readdirSync(path.join(dir, 'traces'))) {
        console.error(`  trace: bunx playwright show-trace ${path.join(dir, 'traces', trace)}`);
      }
    } catch {}
  } else {
    results.push({ file: test, run: entry.run, ok: true });
    console.log(`ok ${label(entry)} (${seconds}s)`);
    rmSync(dir, { recursive: true, force: true });
  }
}

let next = 0;
await Promise.all(
  Array.from({ length: Math.min(jobs, runs.length) }, async () => {
    while (!interrupted && next < runs.length) {
      const index = next++;
      await runFile(index, runs[index]);
    }
  }),
);

const failed = results.filter((result) => !result.ok);
if (repeat > 1) {
  console.log('\nRuns per file:');
  for (const test of tests) {
    const mine = results.filter((result) => result.file === test);
    if (!mine.length) continue;
    const bad = mine.filter((result) => !result.ok).sort((a, b) => a.run - b.run);
    const detail = bad.map((result) => `run ${result.run} ${result.step}`).join('; ');
    const line = `  ${bad.length === mine.length ? 'FAIL ' : bad.length ? 'FLAKY' : 'ok   '} ${test}: ${mine.length - bad.length}/${mine.length} passed`;
    (bad.length ? console.error : console.log)(detail ? `${line} (${detail})` : line);
  }
}
if (failed.length || interrupted) {
  if (failed.length) {
    failed.sort((a, b) => a.file.localeCompare(b.file) || a.run - b.run);
    console.error(`\n${failed.length} of ${results.length} runs failed:`);
    for (const result of failed) {
      console.error(`  ${label({ test: result.file, run: result.run })} ${result.step}`);
    }
  }
  process.exit(1);
}
rmSync(temp, { recursive: true, force: true });
console.log(
  repeat > 1
    ? `\nAll ${results.length} runs of ${new Set(results.map((result) => result.file)).size} browser test files passed.`
    : `\nAll ${results.length} browser test files passed.`,
);
