import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { baseEnv } from './browser-stack-env';
import { withReleaseStack } from './release-stack';

/** The file tree requests a status per root folder, so their number stays fixed. */
const ROOT_FOLDERS = 10;
const MATCHES = 40;
const DIFF_LINES = 120;
const CHANGED = 'diff/changed.txt';
const REPEATS = 3;
const QUERY = 'needle';
/** Past the index's 5 s refresh age. */
const STALE_MS = 6000;

const needle = (i: number) => `search/needle-${String(i).padStart(2, '0')}.ts`;
const needles = Array.from({ length: MATCHES }, (_, i) => needle(i));
// A rename between searches tells a stale list from a new one at equal match count.
const renamed = [...needles.slice(0, -1), needle(MATCHES)];
const before = Array.from({ length: DIFF_LINES }, (_, i) => `line ${i} original\n`);
const isEdited = (i: number) => i % 4 === 3;
const edits = before.filter((_, i) => isEdited(i)).length;
const hunk = `@@ -1,${DIFF_LINES} +1,${DIFF_LINES} @@`;
const after = before.map((line, i) => (isEdited(i) ? `line ${i} edited\n` : line));
const diffText = CHANGED + hunk + before.map((line, i) => (isEdited(i) ? `-${line}+${after[i]}` : ` ${line}`)).join('');

const env = baseEnv();
for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
Object.assign(env, {
  HOME: '/var/empty',
  XDG_CONFIG_HOME: '/var/empty',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
});
const exec = (cwd: string, command: string, ...args: string[]) =>
  execFileSync(command, args, { cwd, env, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' });

// The lister file_search.rs picks from the same PATH.
const lister = ['fd', 'fdfind'].find((name) => Bun.which(name, { PATH: env.PATH }));
const LIST_ARGS = ['--type', 'f', '--hidden', '--exclude', '.git', '--color', 'never'];

/** One commit with `unrelated` files no search or diff shows, then one edit. */
function makeRepo(dir: string, unrelated: number) {
  mkdirSync(dir);
  // Files as old as the index would be hashed on every status.
  const past = new Date('2020-01-01T00:00:00Z');
  const write = (name: string, text: string) => {
    const file = path.join(dir, name);
    writeFileSync(file, text);
    utimesSync(file, past, past);
  };
  for (let i = 0; i < unrelated; i++) {
    const module = Math.floor(i / 100);
    const folder = `area-${module % ROOT_FOLDERS}/module-${String(module).padStart(4, '0')}`;
    if (i % 100 === 0) mkdirSync(path.join(dir, folder), { recursive: true });
    write(`${folder}/component-${String(i % 100).padStart(2, '0')}.ts`, 'export const value = 1;\n');
  }
  mkdirSync(path.join(dir, 'search'));
  mkdirSync(path.join(dir, 'diff'));
  for (const name of needles) write(name, 'match\n');
  write(CHANGED, before.join(''));
  exec(dir, 'git', 'init', '-q', '--initial-branch=main');
  for (const [key, value] of [
    ['user.name', 'oodi'],
    ['user.email', 'oodi@example.invalid'],
    ['gc.auto', '0'],
  ]) {
    exec(dir, 'git', 'config', key, value);
  }
  exec(dir, 'git', 'add', '.');
  exec(dir, 'git', 'commit', '-qm', 'Fixture');
  exec(dir, 'git', 'repack', '-adq');
  assert.equal(exec(dir, 'git', 'ls-files').trim().split('\n').length, unrelated + MATCHES + 1);
  writeFileSync(path.join(dir, CHANGED), after.join(''));
  assert.equal(exec(dir, 'git', 'diff', '--numstat').trim(), `${edits}\t${edits}\t${CHANGED}`);
}

interface Frame {
  id: string;
  type: string;
  sent: number;
  received?: number;
  request: string;
  response?: string;
}
interface Bench {
  frames: Frame[];
  action?: number;
  seen: Record<string, number>;
}
type Shown = { name: string; selector: string; texts: string[] };
/** The page's `window`, with the probe's state. */
type Probed = { bench: Bench };

async function openPage(context: BrowserContext, route: string) {
  const page = await context.newPage();
  await page.addInitScript(() => {
    const state: Bench = { frames: [], seen: {} };
    (window as unknown as Probed).bench = state;
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(this.url).pathname !== '/ws/files') return;
        const send = this.send.bind(this);
        this.send = (data) => {
          const request = String(data);
          const { id, type } = JSON.parse(request);
          state.frames.push({ id, type, request, sent: performance.now() });
          send(data);
        };
        // Runs before the app's handler. Parsing waits until after the timing.
        this.addEventListener('message', ({ data }) => {
          const received = performance.now();
          const id = /^\{"id":"([^"]*)"/.exec(data)?.[1];
          const frame = state.frames.find((f) => f.id === id);
          if (frame) Object.assign(frame, { received, response: data });
        });
      }
    };
  });
  await page.goto(route, { waitUntil: 'commit' });
  await page.waitForFunction(() => document.querySelector('[data-pane-id] textarea:focus'));
  return page;
}

/** Every file request answered, and React's follow-ups sent. */
async function quiet(page: Page) {
  await page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame);
    const { frames } = (window as unknown as Probed).bench;
    for (let calm = 0; calm < 3;) {
      await frame();
      calm = frames.every((f) => f.received) ? calm + 1 : 0;
    }
  });
}

/**
 * Runs `act`; times its `event` until each of `shown` is exactly what is visible,
 * and the requests of `type` containing `payload`. Others are only summarized.
 */
async function measure(
  page: Page,
  event: string,
  [type, payload]: [string, string?],
  shown: Shown[],
  act: () => Promise<void>,
) {
  await quiet(page);
  await page.evaluate(
    ({ event, shown }) => {
      const state = (window as unknown as Probed).bench;
      state.frames = [];
      state.seen = {};
      state.action = undefined;
      const mark = () => {
        state.action = performance.now();
      };
      document.addEventListener(event, mark, true);
      const check = () => {
        for (const { name, selector, texts } of shown) {
          if (state.action === undefined || state.seen[name]) continue;
          const elements = [...document.querySelectorAll(selector)];
          if (elements.length !== texts.length || !elements.every((e, i) => e.textContent === texts[i])) continue;
          const box = elements[0].getBoundingClientRect();
          if (box.height > 0 && box.top >= 0 && box.top < innerHeight && elements[0].checkVisibility()) {
            state.seen[name] = performance.now();
          }
        }
        if (state.seen[shown.at(-1)!.name]) document.removeEventListener(event, mark, true);
        else requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    },
    { event, shown },
  );
  await act();
  const last = shown.at(-1)!.name;
  await page
    .waitForFunction((name) => (window as unknown as Probed).bench.seen[name], last)
    .catch(async (error) => {
      const texts = await page.locator(shown.at(-1)!.selector).allTextContents();
      throw new Error(`${type}: expected result not shown, got ${JSON.stringify(texts).slice(0, 500)}`, {
        cause: error,
      });
    });
  await quiet(page);
  const state = await page.evaluate(() => (window as unknown as Probed).bench);
  const start = state.action!;
  const wanted = (f: Frame) => f.type === type && (!payload || f.request.includes(payload));
  const requests = state.frames.filter(wanted);
  const other: Record<string, { count: number; maxMs: number }> = {};
  for (const f of state.frames.filter((f) => !wanted(f))) {
    const entry = (other[f.type] ??= { count: 0, maxMs: 0 });
    entry.count++;
    entry.maxMs = Math.max(entry.maxMs, f.received! - f.sent);
  }
  return {
    visible: Object.fromEntries(Object.entries(state.seen).map(([name, at]) => [name, at - start])),
    requests: requests.map((f) => ({
      sentMs: f.sent - start,
      requestMs: f.received! - f.sent,
      requestBytes: Buffer.byteLength(f.request),
      responseBytes: Buffer.byteLength(f.response!),
    })),
    other,
    // Reply in the page to the result on screen.
    renderMs: state.seen[last] - requests.at(-1)!.received!,
    payloads: requests.map((f) => JSON.parse(f.response!).payload),
  };
}
type Sample = Awaited<ReturnType<typeof measure>>;
type Timing = Omit<Sample, 'payloads'>;
const timings = ({ payloads: _, ...rest }: Sample): Timing => rest;

async function searches(context: BrowserContext, route: string, repo: string) {
  const page = await openPage(context, route);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('f');
  await page.getByRole('group', { name: 'Files', exact: true }).getByText('search', { exact: true }).waitFor();
  await page.keyboard.press('f');
  const input = page.getByRole('textbox', { name: 'Search files' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('placeholder') === 'Search files…');
  const rows = '[aria-label="Search results"] [data-index]';
  const search = async (expected: string[][], refreshing: boolean[]) => {
    await input.fill('');
    await page.getByText('Type to search', { exact: true }).waitFor();
    const shown = expected.map((texts, i) => ({
      name: i === expected.length - 1 ? 'final' : 'stale',
      selector: rows,
      texts,
    }));
    const sample = await measure(page, 'input', ['search_files'], shown, () => page.keyboard.insertText(QUERY));
    assert.deepEqual(
      sample.payloads.map((p) => p.refreshing),
      refreshing,
    );
    sample.payloads.forEach((p, i) =>
      assert.deepEqual(
        p.results.map((r: { path: string }) => r.path),
        expected[i].map((name) => path.join(repo, name)),
      ),
    );
    return timings(sample);
  };
  const first = await search([needles], [false]);
  const reused = [];
  for (let i = 0; i < REPEATS; i++) reused.push(await search([needles], [false]));
  renameSync(path.join(repo, needles.at(-1)!), path.join(repo, renamed.at(-1)!));
  await Bun.sleep(STALE_MS);
  // The stale list may be replaced before a frame shows it.
  const refreshed = await search([needles, renamed], [true, false]);
  renameSync(path.join(repo, renamed.at(-1)!), path.join(repo, needles.at(-1)!));
  await page.close();
  return { first, reused, refreshed };
}

async function diffs(context: BrowserContext, route: string) {
  const page = await openPage(context, route);
  const total = `${edits} additions, ${edits} deletions`;
  const status = [];
  const diff = [];
  const row = `[data-git-index][title="${CHANGED}"]`;
  for (let i = 0; i <= REPEATS; i++) {
    await page.keyboard.press('Control+a');
    const opened = await measure(
      page,
      'keydown',
      ['git_status', '"include_diff_stats":true'],
      [{ name: 'final', selector: `${row} [data-git-diffstat]`, texts: [`+${edits}-${edits}`] }],
      () => page.keyboard.press('g'),
    );
    const [result] = opened.payloads;
    assert.equal(opened.payloads.length, 1);
    assert.deepEqual(
      [result.unstaged, result.staged, result.untracked],
      [[{ path: CHANGED, status: 'modified', old_path: null, additions: edits, deletions: edits }], [], []],
    );
    assert.equal(await page.locator(`${row} [data-git-diffstat]`).getAttribute('aria-label'), total);
    status.push(timings(opened));
    // The section header has focus, so no diff shows until the row below gets it.
    const shown = await measure(
      page,
      'keydown',
      ['git_diff'],
      [{ name: 'final', selector: '[aria-label="Diff"]', texts: [diffText] }],
      () => page.keyboard.press('j'),
    );
    const [file] = shown.payloads;
    assert.equal(shown.payloads.length, 1);
    assert.deepEqual([file.path, file.truncated, file.hunks.length], [CHANGED, false, 1]);
    const count = (origin: string) =>
      file.hunks[0].lines.filter((line: { origin: string }) => line.origin === origin).length;
    assert.deepEqual([count('+'), count('-'), count(' ')], [edits, edits, DIFF_LINES - edits]);
    diff.push(timings(shown));
    await page.keyboard.press('q');
    await page.waitForFunction(() => document.querySelector('[data-pane-id] textarea:focus'));
  }
  await page.close();
  return { status, diff };
}

/** Request time without the app: the same socket API with parts of the work left out. */
async function controls(context: BrowserContext, route: string, repo: string) {
  const page = await openPage(context, route);
  const requests = await page.evaluate(
    async ({ repo, changed, repeats }) => {
      const socket = new WebSocket(location.origin.replace('http', 'ws') + '/ws/files');
      await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
      const ask = async (type: string, payload: object) => {
        const start = performance.now();
        const reply = new Promise<MessageEvent>((resolve) =>
          socket.addEventListener('message', resolve, { once: true }),
        );
        socket.send(JSON.stringify({ id: type, type, payload }));
        const { data } = await reply;
        const ms = performance.now() - start;
        if (JSON.parse(data).type === 'error') throw new Error(data);
        return ms;
      };
      const diff = { path: changed, cwd: repo, staged: false, ignore_all_space: false, context_lines: 3 };
      const result: Record<string, number[]> = { statusOnlyMs: [], statusWithStatsMs: [], diffMs: [] };
      for (let i = 0; i < repeats; i++) {
        result.statusOnlyMs.push(await ask('git_status', { path: repo, include_diff_stats: false }));
        result.statusWithStatsMs.push(await ask('git_status', { path: repo, include_diff_stats: true }));
        result.diffMs.push(await ask('git_diff', diff));
      }
      socket.close();
      return result;
    },
    { repo, changed: CHANGED, repeats: REPEATS },
  );
  await page.close();
  const commands: Record<string, number[]> = { listerMs: [], gitStatusMs: [], gitDiffMs: [] };
  const time = (name: string, command: string, ...args: string[]) => {
    const start = performance.now();
    exec(repo, command, ...args);
    commands[name].push(performance.now() - start);
  };
  for (let i = 0; i < REPEATS; i++) {
    if (lister) time('listerMs', lister, ...LIST_ARGS);
    time('gitStatusMs', 'git', '--no-optional-locks', 'status', '--porcelain');
    time('gitDiffMs', 'git', '--no-optional-locks', 'diff', '--', CHANGED);
  }
  return { ...requests, ...commands };
}

interface Result {
  search: Awaited<ReturnType<typeof searches>>;
  git: Awaited<ReturnType<typeof diffs>>;
  control: Awaited<ReturnType<typeof controls>>;
}

const print = (value: object) =>
  console.log(JSON.stringify(value, (_, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v)));
const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** One value per metric and stack: the median of its repeats. */
function metrics({ search, git, control }: Result) {
  const values: Record<string, number> = {};
  const add = (name: string, samples: Timing[]) => {
    values[name + '.visible'] = median(samples.map((s) => s.visible.final));
    values[name + '.request'] = median(samples.map((s) => s.requests.at(-1)!.requestMs));
    values[name + '.render'] = median(samples.map((s) => s.renderMs));
  };
  add('search.first', [search.first]);
  add('search.reused', search.reused);
  add('search.refreshed', [search.refreshed]);
  values['search.refreshed.staleRequest'] = search.refreshed.requests[0].requestMs;
  add('status.first', git.status.slice(0, 1));
  add('status.repeat', git.status.slice(1));
  add('diff.first', git.diff.slice(0, 1));
  add('diff.repeat', git.diff.slice(1));
  for (const [name, samples] of Object.entries(control))
    if (samples.length) values['control.' + name] = median(samples);
  return values;
}

const runs = Number(process.argv[2] ?? 5);
const sizes = (process.argv[3] ?? '1000,50000').split(',').map(Number);
assert(Number.isSafeInteger(runs) && runs > 0);
assert(sizes.every((size) => Number.isSafeInteger(size) && size > 0 && size <= 1_000_000));
const lock = readFileSync(path.join(import.meta.dir, '../Cargo.lock'), 'utf8');
print({
  lister: lister ? `${lister} (${exec('.', lister, '--version').trim()})` : 'find',
  git: exec('.', 'git', '--version').trim(),
  libgit2: /name = "libgit2-sys"\nversion = "([^"]+)"/.exec(lock)?.[1],
  matches: MATCHES,
  rootFolders: ROOT_FOLDERS + 2,
  diff: { lines: DIFF_LINES, additions: edits, deletions: edits },
});
const results = new Map(sizes.map((size) => [size, [] as Record<string, number>[]]));
for (let run = 1; run <= runs; run++) {
  // Alternate which size goes first.
  for (const unrelated of run % 2 ? sizes : sizes.toReversed()) {
    await withReleaseStack(async ({ url, token, dir }) => {
      const repo = path.join(realpathSync(dir), 'repo');
      makeRepo(repo, unrelated);
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({ baseURL: url, viewport: { width: 1200, height: 800 } });
        const response = await context.request.post('/api/sessions', {
          headers: { Authorization: `Bearer ${token}` },
          data: { name: 'bench', cwd: repo },
        });
        assert(response.ok(), `create session HTTP ${response.status()}`);
        const route = url + '/s/bench';
        const search = await searches(context, route, repo);
        const git = await diffs(context, route);
        const control = await controls(context, route, repo);
        print({ run, unrelated, chromium: browser.version(), search, git, control });
        results.get(unrelated)!.push(metrics({ search, git, control }));
      } finally {
        await browser.close();
      }
    });
  }
}
for (const [unrelated, samples] of results) {
  const summary = Object.keys(samples[0]).map((name) => {
    const values = samples.map((s) => s[name]);
    return [name, { median: median(values), min: Math.min(...values), max: Math.max(...values) }];
  });
  print({ summary: unrelated, runs, ms: Object.fromEntries(summary) });
}
