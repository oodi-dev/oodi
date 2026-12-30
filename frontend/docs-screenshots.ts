/**
 * Takes the docs' screenshots from a fresh stack with demo sessions and tasks,
 * each in dark and light (`<name>-dark.png`, `<name>-light.png`; docs CSS shows
 * the one matching the site's theme). Run with `just docs-screenshots`; writes
 * docs/src/assets/screenshots.
 */
// Recorded as users see it: with motion.
// browser-test-stack: animations
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import type { TaskView } from './src/generated/protocol';
import { poll, settled, waitForAsync } from './browser-test-utils';
import { addOrigin, createPlayground, stackCli } from './demo-playground';

const url = process.env.OODI_TEST_URL!;
const token = process.env.OODI_AUTH_TOKEN!;
const configHome = process.env.OODI_TEST_CONFIG_HOME!;
assert(url && token && configHome, 'run through browser-test-stack.ts');
const root = path.dirname(import.meta.dir);
const out = path.join(root, 'docs', 'src', 'assets', 'screenshots');
mkdirSync(out, { recursive: true });
// DOCS_SHOTS=latex,git-mode retakes only those.
const only = (process.env.DOCS_SHOTS ?? '').split(',').filter(Boolean);

const { home, repo, router, site } = createPlayground();
const oodi = stackCli(configHome, token);

// rust-analyzer needs the standard library's sources, which a toolchain
// without `rust-src` lacks: point RUST_SRC_PATH at them.
assert(process.env.RUST_SRC_PATH, 'RUST_SRC_PATH is required (the Rust standard library sources)');

// Hover docs color their code through tree-sitter, which needs a Rust parser
// and queries: NVIM_TS_RUNTIME names a directory holding parser/ and queries/,
// else the user's own Neovim is asked for one.
const treesitterRuntime =
  process.env.NVIM_TS_RUNTIME ||
  execFileSync(
    'nvim',
    [
      '--headless',
      '-c',
      "lua io.stdout:write(vim.fs.dirname(vim.fs.dirname(vim.api.nvim_get_runtime_file('parser/rust.so', false)[1] or '')))",
      '-c',
      'q',
    ],
    { encoding: 'utf8' },
  ).trim();
assert(
  existsSync(path.join(treesitterRuntime, 'queries', 'rust', 'highlights.scm')),
  'no Rust tree-sitter parser and queries found: set NVIM_TS_RUNTIME',
);
// Neovim config for the stack: rust-analyzer with native completion, as the
// Neovim page suggests.
mkdirSync(path.join(configHome, 'nvim'), { recursive: true });
writeFileSync(
  path.join(configHome, 'nvim', 'init.lua'),
  `vim.o.number = true
-- A half-typed line is an error; the shots are about completion.
vim.diagnostic.enable(false)
vim.o.statusline = '%<%f %h%w%m%r%=%-14.(%l,%c%V%) %P'
vim.o.signcolumn = 'no'
-- Translucent menus and floats, blurring what is behind them.
vim.o.pumblend = 25
vim.o.winblend = 25
vim.o.autocomplete = true
vim.o.completeopt = 'menuone,noselect,fuzzy,popup'
vim.opt.runtimepath:append(${JSON.stringify(treesitterRuntime)})
vim.api.nvim_create_autocmd('FileType', {
  pattern = 'rust',
  callback = function() vim.treesitter.start() end,
})
vim.lsp.config('rust_analyzer', {
  cmd = { 'rust-analyzer' },
  cmd_env = { RUST_SRC_PATH = ${JSON.stringify(process.env.RUST_SRC_PATH)} },
  filetypes = { 'rust' },
  root_markers = { 'Cargo.toml' },
  settings = { ['rust-analyzer'] = { checkOnSave = false } },
})
vim.lsp.enable('rust_analyzer')
vim.api.nvim_create_autocmd('LspAttach', {
  callback = function(ev)
    vim.lsp.completion.enable(true, ev.data.client_id, ev.buf, { autotrigger = true })
  end,
})
`,
);

const run = (pane: string, command: string) => oodi('send-keys', '-t', pane, command, 'Enter');
const prompt = (pane: string) => run(pane, "PS1='$ '; clear");

const dev = oodi('new-session', '-s', 'acme-api', '-n', 'dev', '-c', repo);
const side = oodi('split-window', '-t', dev, '-h', '-d', '-c', repo);
const below = oodi('split-window', '-t', side, '-v', '-d', '-c', repo);
const server = oodi('new-window', '-t', 'acme-api', '-n', 'server', '-d', '-c', router);
const web = oodi('new-session', '-s', 'website', '-n', 'site', '-c', site);
const agents = [
  ['orders-api', 'claude', 'working', 'Add pagination to GET /orders', null],
  ['flaky-tests', 'codex', 'blocked', 'Fix the race in tests/server.test.ts', 'Approve running cargo test?'],
  ['docs', 'claude', 'done', 'Document the PORT variable', 'Documented PORT in the README.'],
].map(([name, agent, state, text, message]) => ({
  name,
  agent,
  state,
  text,
  message,
  pane: oodi('new-session', '-s', name, '-n', agent, '-c', repo),
}));
// The stack's default session.
oodi('kill-session', '-t', '0');
for (const pane of [dev, side, below, server, web, ...agents.map((a) => a.pane)]) prompt(pane);
await Bun.sleep(800);
// One at a time: a shell still starting a command drops typed characters.
for (const [pane, command] of [
  [dev, 'git log --oneline --graph'],
  [side, 'cat src/routes/health.ts'],
  [below, 'ls src tests'],
  [server, 'cargo build -q && ./target/debug/router'],
  [web, 'cat notes.md'],
  [dev, 'git status --short'],
]) {
  run(pane, command);
  await Bun.sleep(400);
}
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
// Stand-ins for agents: a prompt on screen and a reported state.
for (const agent of agents) {
  run(agent.pane, `clear; echo '> ${agent.text}'; sleep 99999`);
  await Bun.sleep(300);
  const report = await fetch(`${url}/api/panes/${agent.pane}/agent-status`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ state: agent.state, agent: agent.agent, source: 'hook', message: agent.message }),
  });
  assert(report.ok, `agent status: ${report.status}`);
}

const overlay = (mode: string, focus?: string) =>
  fetch(`${url}/api/panes/${dev}/open-file-browser`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ path: repo, mode, focus_file: focus }),
  }).then((response) => assert(response.ok, `open ${mode}: ${response.status}`));

/**
 * Two epics for the phone pages, on real tasks of the fake agents
 * (test-bin): one pull request merged and one to merge, a report accepted, two
 * at work and one that asks. Returns their IDs.
 */
async function phoneTasks() {
  const agentDir = process.env.OODI_TEST_AGENTS!;
  const pr = path.join(process.env.OODI_TEST_GH!, 'pr');
  // Only what the epics are about, and the sessions of the other shots.
  for (const { name } of agents) oodi('kill-session', '-t', name);
  writeFileSync(path.join(configHome, 'shrc'), "PS1='$ '\n");
  addOrigin(repo, home);
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    path.join(agentDir, 'research.md'),
    'Use the platform API in browsers and one small library on the server.',
  );
  writeFileSync(
    path.join(agentDir, 'implementer.sh'),
    `while [ -e "$dir/hold-implementer" ]; do sleep 0.1; done
git branch -m "$task-orders"
cat >src/routes/page.ts <<'TS'
/** A page of orders after the \`cursor\` order's ID. */
export function page<T extends { id: number }>(orders: T[], cursor = 0, limit = 20) {
  const rest = orders.filter((order) => order.id > cursor);
  const items = rest.slice(0, Math.min(limit, 100));
  return { items, next_cursor: rest.length > items.length ? items.at(-1)!.id : null };
}
TS
cat >tests/page.test.ts <<'TS'
import { expect, test } from 'bun:test';
import { page } from '../src/routes/page';

const orders = Array.from({ length: 45 }, (_, i) => ({ id: i + 1 }));
test('first page', () => expect(page(orders).next_cursor).toBe(20));
test('middle page', () => expect(page(orders, 20).items[0].id).toBe(21));
test('last page', () => expect(page(orders, 40).next_cursor).toBeNull());
TS
git add -A
git commit -qm "Page through orders"
report done "GET /orders returns one page at a time: 20 orders, or up to 100 with ?limit=. Pass next_cursor as ?cursor= to get the next page.

Tests cover the first, a middle, and the last page." >/dev/null
echo "GET /orders now returns pages. All 3 tests pass, and it's ready for your review."
`,
  );

  type Task = TaskView & { workspace: number | null };
  const api = async <T>(route: string, body?: object): Promise<T> => {
    const response = await fetch(`${url}/api${route}`, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    assert(response.ok, `${route}: ${text}`);
    return (text ? JSON.parse(text) : null) as T;
  };
  const create = async (epic: number, title: string, more: object = {}) => {
    const { id } = await api<{ id: number }>('/tasks', {
      title,
      body: 'What to do.',
      repo,
      epic,
      implementer: { cli: 'claude', model: null, effort: null },
      stages: [],
      outcome: { type: 'pull_request', merge: 'manual' },
      ...more,
    });
    return id;
  };
  const reach = (id: number, what: string, check: (task: Task) => unknown) =>
    poll(async () => check(await api<Task>(`/tasks/${id}`)), { timeout: 60_000, message: `T${id} isn't ${what}` });
  // The fake `gh` serves one pull request at a time.
  const pullRequest = (number: number) => {
    rmSync(pr, { recursive: true, force: true });
    mkdirSync(pr, { recursive: true });
    writeFileSync(path.join(pr, 'url'), `https://github.com/acme/acme-api/pull/${number}\n`);
    writeFileSync(path.join(pr, 'pass'), '');
  };
  const report = { outcome: { type: 'report', accept: 'manual' } };

  const { id: orders } = await api<{ id: number }>('/epics', { title: 'Orders API', repo });
  const { id: passkeys } = await api<{ id: number }>('/epics', { title: 'Sign in with passkeys', repo });
  pullRequest(41);
  const merged = await create(orders, 'Index orders by date');
  await reach(merged, 'ready to merge', (task) => task.readiness === 'mergeable');
  await api(`/tasks/${merged}/action`, { type: 'merge' });
  await reach(merged, 'merged', (task) => task.phase === 'done');
  pullRequest(42);
  const ready = await create(orders, 'Page through GET /orders');
  await reach(ready, 'ready to merge', (task) => task.readiness === 'mergeable');
  const accepted = await create(passkeys, 'Compare passkey libraries', report);
  await reach(accepted, 'reported', (task) => task.readiness === 'report');
  await api(`/tasks/${accepted}/action`, { type: 'accept', force: true });
  await reach(accepted, 'accepted', (task) => task.accepted);
  writeFileSync(path.join(agentDir, 'hold-implementer'), '');
  const asking = await create(orders, 'Export orders as CSV', { body: 'Ask before working.' });
  const receipts = await create(orders, 'Send order receipts by email');
  const store = await create(passkeys, 'Store passkeys for users');
  for (const id of [asking, receipts, store]) await reach(id, 'running', (task) => task.steps[0]?.pane_id);
  await create(orders, 'Cancel unpaid orders', { draft: true });
  await create(passkeys, 'Add a passkey in Settings', { draft: true });
  // The task's shell, which watches its tests.
  const { shell_pane } = (await api<{ id: number; shell_pane: string | null }[]>('/workspaces')).find(
    (workspace) => workspace.id === ready,
  )!;
  run(shell_pane!, 'bun test --watch tests/page.test.ts');
  return { merged, ready, accepted, asking, receipts, store };
}

const signIn = async (page: Page, place: string) => {
  await page.goto(`${url}/${place}`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return !!useStore.getState().config;
  });
  // Off the rows of what opens later, which it would highlight.
  await page.mouse.move(0, 0);
  await page.waitForTimeout(2500);
};

/** Whether the process viewer's footer cuts a row of the details. */
const cutsDetails = (page: Page) =>
  page.locator('dl', { hasText: 'Binary' }).evaluate((list) => {
    let pane = list.parentElement!;
    while (getComputedStyle(pane).overflowY === 'visible') pane = pane.parentElement!;
    const edge = pane.getBoundingClientRect().bottom;
    return [...list.querySelectorAll('dt, dd')].some((cell) => {
      const { top, bottom } = cell.getBoundingClientRect();
      return top < edge && bottom > edge;
    });
  });

const browser = await chromium.launch({ headless: true, channel: process.env.OODI_TEST_BROWSER });
try {
  // `appearance = "auto"` follows the browser's color scheme.
  for (const scheme of ['dark', 'light'] as const) {
    const context = await browser.newContext({
      viewport: { width: 1360, height: 850 },
      deviceScaleFactor: 2,
      colorScheme: scheme,
    });
    const page = await context.newPage();
    const store = (call: string) =>
      page.evaluate(async (call) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        new Function('s', `s.${call}`)(useStore.getState());
      }, call);
    const shot = async (name: string, open: () => Promise<unknown>, close: () => Promise<unknown>, settle = 1200) => {
      if (only.length && !only.includes(name)) return;
      try {
        await open();
        await page.waitForTimeout(settle);
        await page.screenshot({ path: path.join(out, `${name}-${scheme}.png`) });
        console.log(`shot ${name}-${scheme}`);
      } catch (error) {
        console.error(`FAILED ${name}-${scheme}: ${error}`);
        process.exitCode = 1;
      }
      await close();
      await page.waitForTimeout(400);
    };
    const escape = () => page.keyboard.press('Escape');

    await signIn(page, 's/acme-api');

    await shot(
      'panes',
      async () => {},
      async () => {},
    );
    await shot(
      'command-palette',
      async () => {
        await page.getByLabel('Terminal').first().focus();
        await page.keyboard.press('Control+a');
        await page.keyboard.press(':');
        // Few enough to fit.
        await page.getByPlaceholder('Search…').fill('layout');
      },
      escape,
    );
    await shot(
      'go-to',
      async () => {
        await store('setGoToOpen(true)');
        await page.getByRole('combobox', { name: 'Go to' }).fill('api');
      },
      () => store('setGoToOpen(false)'),
      1000,
    );
    await shot(
      'recent-windows',
      () => store('setRecentWindowsOpen(true)'),
      () => store('setRecentWindowsOpen(false)'),
      2500,
    );
    await shot(
      'file-browser',
      () => overlay('files', 'README.md'),
      () => store('setFileBrowserOpen(false)'),
      1800,
    );
    await shot(
      'git-mode',
      async () => {
        await overlay('git');
        await page.waitForTimeout(1200);
        await page.keyboard.press('j');
      },
      () => store('setFileBrowserOpen(false)'),
      1800,
    );
    // The process viewer lists the host's processes, so the shot shows only
    // the demo session's, with the user's name and home and the host's size masked.
    await shot(
      'process-viewer',
      async () => {
        await overlay('process');
        // Ports arrive with every third sample.
        await page.waitForTimeout(4500);
        await page.keyboard.press('Tab');
        await page.waitForTimeout(600);
        await page.keyboard.press('l');
        // Lower the window until the details end between two rows.
        for (let height = 850; await cutsDetails(page); height -= 4) {
          if (height < 750) throw new Error('the details never end between two rows');
          await page.setViewportSize({ width: 1360, height });
          await page.waitForTimeout(100);
        }
        await page.waitForTimeout(1500);
        await page.evaluate(
          ({ user, home }) => {
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode())
              if (node.nodeValue!.includes(user))
                node.nodeValue = node.nodeValue!.replaceAll(home, '/home/ada').replaceAll(user, 'ada');
            for (const element of document.querySelectorAll('[title]')) element.setAttribute('title', '');
            // The host's cores, memory and load.
            const host = [
              [/^\d+ cores ·$/, '8 cores ·'],
              [/^\d+% \/ [\d.]+\w ·$/, '41% / 16.0G ·'],
              [/^load [\d.]+$/, 'load 1.20'],
            ] as const;
            for (const [pattern, text] of host) {
              const span = [...document.querySelectorAll('span')].find((el) => pattern.test(el.textContent!.trim()));
              if (!span) throw new Error(`no ${text} to mask`);
              span.textContent = text;
            }
          },
          { user: userInfo().username, home: homedir() },
        );
      },
      async () => {
        await escape();
        await page.setViewportSize({ width: 1360, height: 850 });
      },
      300,
    );
    await shot(
      'agent-view',
      async () => {
        await store("navigateFn('/live')");
        // Live panes are hidden until shown; the choice persists across schemes.
        await page.locator('[data-agent-row]').first().waitFor();
        const showAll = page.getByRole('button', { name: 'Show all', exact: true });
        if (await showAll.isVisible()) await showAll.click();
      },
      async () => {
        await page.goBack();
        await page.locator('[data-pages-view]').waitFor({ state: 'detached' });
      },
      3000,
    );
    await shot(
      'settings',
      () => store('setSettingsOpen(true)'),
      () => store('setSettingsOpen(false)'),
    );
    await context.close();

    // Close-ups: a small window, so text is large on the page.
    const closeUp = async (
      session: string,
      names: string[],
      take: (page: Page, save: (name: string) => Promise<void>) => Promise<void>,
      viewport = { width: 960, height: 600 },
    ) => {
      if (only.length && !names.some((name) => only.includes(name))) return;
      const small = await browser.newContext({
        viewport,
        deviceScaleFactor: 2,
        colorScheme: scheme,
      });
      const page = await small.newPage();
      try {
        await signIn(page, `s/${session}`);
        await take(page, async (name) => {
          await page.waitForTimeout(1200);
          await page.screenshot({ path: path.join(out, `${name}-${scheme}.png`) });
          console.log(`shot ${name}-${scheme}`);
        });
      } catch (error) {
        console.error(`FAILED ${names}-${scheme}: ${error}`);
        if (process.env.DOCS_SHOTS_DEBUG)
          await page.screenshot({ path: `${process.env.DOCS_SHOTS_DEBUG}-${scheme}.png` });
        process.exitCode = 1;
      }
      await small.close();
    };

    // Neovim over the single pane of the server window, with the config above.
    oodi('select-window', '-t', 'acme-api:server');
    await closeUp('acme-api', ['neovim-completion', 'neovim-hover', 'neovim-cmdline'], async (page, save) => {
      await page.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setNvimOpen(true, pane);
      }, server);
      await page.locator('[data-nvim-input]').waitFor({ state: 'attached' });
      await page.waitForTimeout(2500);
      await page.locator('[data-nvim-input]').focus();
      const command = async (text: string) => {
        await page.keyboard.type(`:${text}`);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
      };
      // One Escape at a time: a second within 300 ms hides the surface.
      const escape = async () => {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
      };
      await command(`cd ${router}`);
      await command('e! src/main.rs');
      // rust-analyzer loads the crate and the standard library.
      if (scheme === 'dark') await page.waitForTimeout(20_000);
      // LSP completion of the request's members in respond(), retried until
      // the server answers.
      let completed = false;
      for (let attempt = 0; attempt < 12 && !completed; attempt++) {
        await page.waitForTimeout(3000);
        await command("call search('^fn respond')");
        // At the top of the window, so the menu opens below the cursor.
        await page.keyboard.type('ztorequest.');
        await page.waitForTimeout(2500);
        // Down to header(), whose docs fill the card beside the menu.
        for (let step = 0; step < 8 && !completed; step++) {
          await page.keyboard.press('Control+n');
          await page.waitForTimeout(400);
          const current = await page
            // Not the location bar's current window tab.
            .locator('[aria-current="true"]:not([data-location-bar] *)')
            .first()
            .textContent({ timeout: 500 })
            .catch(() => null);
          completed = !!current?.includes('header(');
        }
        await page.waitForTimeout(1500);
        if (!completed) {
          await escape();
          await command('e!');
        }
      }
      assert(completed, 'no completion menu from rust-analyzer');
      await save('neovim-completion');
      await escape();
      await command('e!');
      // LSP hover on Request::read.
      await command("call search('read(&stream')");
      await page.keyboard.type('zzK');
      await page.waitForTimeout(2000);
      await save('neovim-hover');
      await page.keyboard.type('j');
      await page.waitForTimeout(400);
      await page.keyboard.type(':set fold');
      await page.keyboard.press('Tab');
      await save('neovim-cmdline');
      await escape();
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setNvimOpen(false);
      });
    });

    // The native editor over the same pane, with rust-analyzer.
    await closeUp(
      'acme-api',
      ['editor-completion', 'editor-quick-open'],
      async (page, save) => {
        const main = path.join(router, 'src', 'main.rs');
        const line =
          readFileSync(main, 'utf8')
            .split('\n')
            .findIndex((text) => text.startsWith('fn respond')) + 1;
        for (const [file, at] of [
          [path.join(router, 'Cargo.toml'), 1],
          [main, line],
        ] as const) {
          const opened = await fetch(`${url}/api/panes/${server}/open-editor`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ path: file, line: at, editor: 'native' }),
          });
          assert(opened.ok, `open-editor: ${opened.status}`);
          await page.waitForTimeout(1500);
        }
        const content = page.locator('.cm-content').last();
        await content.waitFor();
        // rust-analyzer loads the crate and the standard library.
        await page.waitForTimeout(scheme === 'dark' ? 25_000 : 8000);
        await content.focus();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('request.', { delay: 80 });
        // Down to header(), whose docs open beside the menu. The menu can close
        // while rust-analyzer is still indexing: ask again from the line's end.
        const menu = page.locator('.cm-tooltip-autocomplete');
        const selected = menu.locator('[aria-selected="true"]');
        let found = false;
        for (let step = 0; step < 30 && !found; step++) {
          if ((await selected.count()) === 0) {
            await page.keyboard.press('Control+Space');
            await page.waitForTimeout(2000);
            continue;
          }
          const current = await selected.textContent({ timeout: 1000 }).catch(() => null);
          found = !!current?.includes('header(');
          if (found) break;
          await page.keyboard.press('ArrowDown');
          await page.waitForTimeout(300);
          if ((await menu.count()) === 0) {
            await page.keyboard.press('ArrowUp');
            await page.keyboard.press('End');
          }
        }
        assert(found, 'no completion menu from rust-analyzer in the native editor');
        await page.waitForTimeout(1500);
        await save('editor-completion');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
        await page.keyboard.press('ControlOrMeta+p');
        await page.waitForTimeout(600);
        await page.keyboard.type('he', { delay: 80 });
        await page.waitForTimeout(1200);
        await save('editor-quick-open');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
        // Close the file without saving, so the next scheme opens it as committed.
        await page.keyboard.press('Alt+w');
        await page.getByRole('button', { name: "Don't save" }).click();
        await page.waitForTimeout(600);
        await page.locator('.cm-content').last().focus();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
      },
      { width: 1200, height: 680 },
    );
    oodi('select-window', '-t', 'acme-api:dev');

    await closeUp('website', ['latex'], async (page, save) => {
      await page.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().toggleLatex(pane);
      }, web);
      await page.waitForTimeout(2500);
      await save('latex');
    });
  }

  // Last, as its epics and tasks would show in the others.
  if (!only.length || only.some((name) => name.startsWith('phone-'))) {
    const ids = await phoneTasks();
    // A time zone where it is between 11 and 12, so the times shown don't tell when or where these were taken.
    const offset = 11 - new Date().getUTCHours();
    const timezoneId = `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
    for (const scheme of ['dark', 'light'] as const) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        colorScheme: scheme,
        timezoneId,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await signIn(page, '');
      // The last look at Now was at 9.
      await page.evaluate(() => {
        const at = new Date().setHours(9, 0, 0, 0) / 1000;
        localStorage.setItem('oodi-phone-look', JSON.stringify({ at, finished: [] }));
      });
      // The fake agents take seconds and name fake models: show times and a model as real ones would have.
      const believable = () =>
        page.evaluate(async (ids) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const now = Math.floor(Date.now() / 1000);
          const ago = (minutes: number) => now - minutes * 60;
          // Started and ended, in minutes ago.
          const times = new Map<number, [number, number | null]>([
            [ids.merged, [95, 74]],
            [ids.ready, [52, 21]],
            [ids.accepted, [66, 48]],
            [ids.asking, [15, null]],
            [ids.receipts, [34, null]],
            [ids.store, [9, null]],
          ]);
          useStore.setState({
            tasks: useStore.getState().tasks.map((task: TaskView) => {
              const time = times.get(task.id);
              if (!time) return task;
              const [start, end] = time;
              return {
                ...task,
                created_at: ago(start),
                attention: task.attention && { ...task.attention, since: ago(6) },
                merge_requested_at: task.merge_requested_at && ago(end! - 4),
                merge_duration: task.merge_duration && 12,
                finished_at: task.finished_at && ago(end! - 5),
                steps: task.steps.map((step) => ({
                  ...step,
                  started_at: ago(start),
                  ended_at: end && ago(end) + 14,
                  models: ['claude-opus-5-6'],
                })),
                check_rounds: task.check_rounds.map((round) => ({
                  ...round,
                  started_at: ago(end!),
                  ended_at: ago(end! - 3) - 20,
                })),
              };
            }),
          });
        }, ids);
      for (const [name, place, text] of [
        ['phone-overview', '/', /^Finished since 09:00/],
        ['phone-work', '/epics', /^Orders API$/],
        ['phone-find', '/find?words=orders', /^Export orders as CSV$/],
        ['phone-task', `/tasks/${ids.ready}`, /^Ran 3 tests/],
      ] as const) {
        if (only.length && !only.includes(name)) continue;
        await page.goto(url + place);
        await waitForAsync(page, async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const state = useStore.getState();
          return state.tasksLoaded && state.epicsLoaded && state.allSessions.length && state.workspacesLoaded;
        });
        if (name === 'phone-find') {
          await page.getByRole('group', { name: 'Kind' }).getByRole('button', { name: 'Tasks' }).tap();
        }
        await page.locator('[data-phone-page]').getByText(text).waitFor();
        await page.waitForTimeout(1200);
        await believable();
        await settled(page);
        await page.screenshot({ path: path.join(out, `${name}-${scheme}.png`) });
        console.log(`shot ${name}-${scheme}`);
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
