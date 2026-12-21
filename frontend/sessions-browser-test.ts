/** Run with `bun browser-test-stack.ts sessions-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import {
  command,
  expectActionKeys,
  expectPageHints,
  focusMatches,
  isPagePath,
  launchBrowser,
  poll,
  pressKey,
  settled,
  step,
  waitForAsync,
  writeConfig,
} from './browser-test-utils';
import type { SessionSnapshot, Workspace } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}` };

// A repository for a workspace, whose window joins a session named after it.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-sessions-test-')));
const repo = path.join(parent, 'proj');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
git('add', '.');
git('commit', '-qm', 'Initial');

writeConfig('session-sort = "alphabetical"\n');

const rest = async (method: string, route: string, body?: unknown) => {
  const response = await fetch(`${url}${route}`, {
    method,
    headers: { ...headers, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};
const sessions = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions as SessionSnapshot[];
  });
const named = async (page: Page, name: string) => (await sessions(page)).find((s) => s.name === name);
/** The session's cards, by name, in each group's order. */
const groupCards = (page: Page) =>
  page
    .locator('[data-session-group]')
    .evaluateAll((groups) =>
      groups.map((group) => [
        group.getAttribute('data-session-group'),
        [...group.querySelectorAll('[data-session-card]')].map(
          (card) => card.querySelector('.btm-mono')?.textContent ?? '',
        ),
      ]),
    );
const card = (page: Page, id: string) => page.locator(`[data-session-card="${id}"]`);
const focusedWindow = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute('data-session-window') ?? null);
const go = (page: Page, route: string) =>
  page.evaluate(async (route) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(route);
  }, route);
/** Opens the page from the Agents nav. */
const openSessions = async (page: Page) => {
  if (!isPagePath(new URL(page.url()).pathname)) await go(page, '/tasks');
  await page.locator('[data-nav-page="sessions"]').click();
  await page.waitForURL(/\/sessions$/);
  await page.locator('[data-session-card]').first().waitFor();
  await settled(page);
};

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
try {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { config, allSessions } = useStore.getState();
    return config?.session_sort === 'alphabetical' && allSessions.length > 0;
  });

  let alpha!: SessionSnapshot;
  await step('sessions of each kind', async () => {
    await command(page, { type: 'create_session', name: 'alpha' });
    alpha = (await named(page, 'alpha'))!;
    await command(page, { type: 'create_window', session_id: alpha.id });
    await command(page, { type: 'create_session', name: 'beta' });
    alpha = (await named(page, 'alpha'))!;
    assert.equal(alpha.windows.length, 2);
    // A line to find in its thumbnail.
    const typed = await rest('POST', `/api/panes/${alpha.windows[0].panes[0].id}/input`, {
      text: 'echo sessions-$((6*7))',
      keys: ['Enter'],
    });
    assert.equal(typed.status, 200, String(typed.body));

    const created = await rest('POST', '/api/workspaces', { repo, title: 'Research', interface: 'none' });
    assert.equal(created.status, 200, String(created.body));
    await poll(
      async () => {
        const ws = (
          await page.evaluate(async () => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            return useStore.getState().workspaces as Workspace[];
          })
        ).find((w) => w.id === (created.body as Workspace).id);
        return ws?.phase === 'active' && !!ws.window_id;
      },
      { timeout: 30_000, message: 'the workspace never set up' },
    );

    const epic = await rest('POST', '/api/epics', { title: 'Plans' });
    assert.equal(epic.status, 200, String(epic.body));
    const docs = await rest('POST', '/api/epics/1/action', { type: 'open_doc', doc: 'index.md' });
    assert.equal(docs.status, 200, String(docs.body));
    await poll(async () => (await sessions(page)).some((s) => s.owner?.type === 'epic'), {
      message: 'no system session',
    });
  });

  await step('the nav counts them, and the page groups them', async () => {
    const count = (await sessions(page)).length;
    assert.equal(count, 5);
    await openSessions(page);
    // On the rail, as here, the count is in its name.
    assert.equal(await page.locator('[data-nav-page="sessions"]').getAttribute('aria-label'), `Sessions, ${count}`);
    assert.equal(await page.locator('[data-page-title]').textContent(), 'Sessions');
    const system = (await sessions(page)).find((s) => s.owner)!;
    assert.deepEqual(await groupCards(page), [
      ['yours', ['0', 'alpha', 'beta']],
      ['workspaces', ['proj']],
      ['system', [system.name]],
    ]);
    const proj = (await named(page, 'proj'))!;
    await card(page, proj.id).locator('[data-session-meta]').filter({ hasText: /W1/ }).waitFor();
    await card(page, alpha.id)
      .locator('[data-session-meta]')
      .filter({ hasText: /^2 windows/ })
      .waitFor();
    // Monochrome: no gradient tiles.
    const gradients = await page
      .locator('#page-sessions *')
      .evaluateAll((els) => els.filter((el) => getComputedStyle(el).backgroundImage.includes('gradient')).length);
    assert.equal(gradients, 0);
  });

  await step('cards show their windows, the active one emphasized, with live thumbnails', async () => {
    const buttons = card(page, alpha.id).locator('[data-session-window]');
    assert.equal(await buttons.count(), 2);
    const active = alpha.windows[alpha.active_window].id;
    assert.equal(
      await card(page, alpha.id).locator('[data-active-window]').getAttribute('data-session-window'),
      active,
    );
    await card(page, alpha.id)
      .locator(`[data-session-thumbnail="${alpha.windows[0].id}"]`)
      .getByText('sessions-42')
      .waitFor({ timeout: 20_000 });
  });

  await step('arrows move between windows and cards; Enter opens', async () => {
    await expectPageHints(page, [
      'up: cards',
      'left: windows',
      'enter: open',
      'n: new session',
      'm: rename',
      'x: kill',
    ]);
    const actions = await expectActionKeys(page);
    assert(actions.includes('session-open'), `${actions}`);
    // The first card's active window has focus.
    const zero = (await named(page, '0'))!;
    assert.equal(await focusedWindow(page), zero.windows[zero.active_window].id);
    // On into alpha's first window, then its second.
    await pressKey(page, 'ArrowRight');
    assert.equal(await focusedWindow(page), alpha.windows[0].id);
    await pressKey(page, 'l');
    assert.equal(await focusedWindow(page), alpha.windows[1].id);
    await pressKey(page, 'ArrowLeft');
    assert.equal(await focusedWindow(page), alpha.windows[0].id);
    // Down to the workspaces' card, and back up.
    const proj = (await named(page, 'proj'))!;
    await pressKey(page, 'ArrowDown');
    assert.equal(await focusedWindow(page), proj.windows[proj.active_window].id);
    await pressKey(page, 'k');
    assert(await focusMatches(page, `[data-session-card="${zero.id}"] [data-session-window]`), 'back to the first row');
    await pressKey(page, 'ArrowRight');
    await pressKey(page, 'ArrowRight');
    assert.equal(await focusedWindow(page), alpha.windows[1].id);
    await pressKey(page, 'Enter');
    await page.waitForURL(new RegExp(`/s/alpha/w/${encodeURIComponent(alpha.windows[1].name)}$`));
    await poll(async () => (await named(page, 'alpha'))!.active_window === 1, { message: 'never switched' });
  });

  await step('clicks open a window, a thumbnail, or the session’s active window', async () => {
    await openSessions(page);
    // Back on the page, the selection keeps its window.
    assert.equal(await focusedWindow(page), alpha.windows[1].id);
    await card(page, alpha.id).locator(`[data-session-window="${alpha.windows[0].id}"]`).click();
    await page.waitForURL(new RegExp(`/s/alpha/w/${encodeURIComponent(alpha.windows[0].name)}$`));

    await openSessions(page);
    await card(page, alpha.id).locator(`[data-session-thumbnail="${alpha.windows[1].id}"]`).click();
    await page.waitForURL(new RegExp(`/s/alpha/w/${encodeURIComponent(alpha.windows[1].name)}$`));

    await openSessions(page);
    const beta = (await named(page, 'beta'))!;
    // Its name: the card's surface.
    await card(page, beta.id).locator('.btm-mono').first().click();
    await page.waitForURL(/\/s\/beta\/w\/[^/]+$/);
  });

  await step('a closed menu gives the keyboard back to its card', async () => {
    await openSessions(page);
    const beta = (await named(page, 'beta'))!;
    const proj = (await named(page, 'proj'))!;
    await card(page, beta.id).locator('[data-session-actions]').click();
    await page.getByRole('menuitem', { name: /Kill/ }).waitFor();
    await pressKey(page, 'Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    await waitForAsync(
      page,
      (id) => document.activeElement?.getAttribute('data-session-window') === id,
      beta.windows[0].id,
    );
    // Keys work at once: on into the next card, and n.
    await pressKey(page, 'ArrowRight');
    assert.equal(await focusedWindow(page), proj.windows[0].id);
    await pressKey(page, 'n');
    const fresh = page.getByRole('dialog', { name: 'New session' });
    await fresh.getByRole('textbox', { name: 'Name' }).fill('delta');
    await page.keyboard.press('Enter');
    await fresh.waitFor({ state: 'hidden' });
    const delta = (await poll(async () => await named(page, 'delta'), { message: 'never created' }))!;
    await card(page, delta.id).waitFor();
    // Back on the selection.
    await waitForAsync(
      page,
      (id) => document.activeElement?.getAttribute('data-session-window') === id,
      proj.windows[0].id,
    );
    // The location bar's button opens the same prompt.
    await page.locator('[data-location-actions]').getByRole('button', { name: 'New session', exact: true }).click();
    await page.getByRole('dialog', { name: 'New session' }).waitFor();
    await pressKey(page, 'Escape');
  });

  await step('rename from the menu; a system session has none', async () => {
    const beta = (await named(page, 'beta'))!;
    await card(page, beta.id).locator('[data-session-actions]').click();
    await page.getByRole('menuitem', { name: /Rename/ }).click();
    const prompt = page.getByRole('dialog', { name: 'Rename session' });
    await prompt.getByRole('textbox', { name: 'Name' }).fill('gamma');
    await page.keyboard.press('Enter');
    await prompt.waitFor({ state: 'hidden' });
    await poll(async () => !!(await named(page, 'gamma')), { message: 'never renamed' });
    // The page stays, its keyboard on the card.
    assert.match(page.url(), /\/sessions$/);
    await card(page, beta.id).locator('.btm-mono').filter({ hasText: 'gamma' }).waitFor();
    await waitForAsync(
      page,
      (id) => document.activeElement?.getAttribute('data-session-window') === id,
      beta.windows[0].id,
    );

    const system = (await sessions(page)).find((s) => s.owner)!;
    await card(page, system.id).locator('[data-session-actions]').click();
    await page.getByRole('menuitem', { name: /Kill/ }).waitFor();
    assert.equal(await page.getByRole('menuitem', { name: /Rename/ }).count(), 0);
    await pressKey(page, 'Escape');
    await waitForAsync(
      page,
      (id) => document.activeElement?.getAttribute('data-session-window') === id,
      system.windows[0].id,
    );
    await pressKey(page, 'm');
    assert.equal(await page.getByRole('dialog', { name: 'Rename session' }).count(), 0);
  });

  await step('kill asks about the session as it is now', async () => {
    const gamma = (await named(page, 'gamma'))!;
    // Not the first card: canceling stays on it.
    await card(page, gamma.id).locator('[data-session-actions]').click();
    await page.getByRole('menuitem', { name: /Kill/ }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Kill session "gamma"?' });
    await confirm.getByText('Its window and pane close').waitFor();
    await command(page, { type: 'create_window', session_id: gamma.id });
    await confirm.getByText('Its 2 windows and 2 panes close').waitFor();
    await pressKey(page, 'n');
    await confirm.waitFor({ state: 'hidden' });
    assert(await named(page, 'gamma'), 'n kept it');
    await waitForAsync(
      page,
      (id) =>
        !!document.activeElement?.closest(`[data-session-card="${id}"]`)?.matches('[data-session-card]') &&
        !!document.activeElement?.matches('[data-session-window]'),
      gamma.id,
    );
    // x on the focused card; y kills it.
    await pressKey(page, 'x');
    await confirm.waitFor();
    await pressKey(page, 'y');
    await poll(async () => !(await named(page, 'gamma')), { message: 'never killed' });
    await card(page, gamma.id).waitFor({ state: 'detached' });
    // The selection moves on, and keys still work.
    await page.locator('[data-session-window]:focus').waitFor();

    // A confirmation whose session goes closes.
    const delta = (await named(page, 'delta'))!;
    await card(page, delta.id).locator('[data-session-actions]').click();
    await page.getByRole('menuitem', { name: /Kill/ }).click();
    const gone = page.getByRole('alertdialog', { name: 'Kill session "delta"?' });
    await gone.waitFor();
    await command(page, { type: 'kill_session', id: delta.id });
    await gone.waitFor({ state: 'hidden' });
    await page.locator('[data-session-window]:focus').waitFor();
  });

  await step('renaming the session shown last keeps it remembered', async () => {
    await go(page, `/s/0/w/${encodeURIComponent((await named(page, '0'))!.windows[0].name)}`);
    await page.waitForURL(/\/s\/0\//);
    await settled(page);
    await go(page, `/s/alpha/w/${encodeURIComponent(alpha.windows[0].name)}`);
    await page.waitForURL(/\/s\/alpha\//);
    await settled(page);
    await openSessions(page);
    assert(await focusMatches(page, `[data-session-card="${alpha.id}"] [data-session-window]`), 'not on alpha');
    await pressKey(page, 'm');
    const prompt = page.getByRole('dialog', { name: 'Rename session' });
    await prompt.getByRole('textbox', { name: 'Name' }).fill('zulu');
    await page.keyboard.press('Enter');
    await prompt.waitFor({ state: 'hidden' });
    await poll(async () => !!(await named(page, 'zulu')), { message: 'never renamed' });
    assert.match(page.url(), /\/sessions$/);
    // The tab's last window follows it (prefix + a goes back there), and so does the page.
    await poll(
      () =>
        page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { lastWindowPath } = await import('/src/lib/views.ts' as string);
          return (lastWindowPath(useStore.getState().allSessions) as string).startsWith('/s/zulu/');
        }),
      { message: 'the last window kept the old name' },
    );
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { lastWindowPath } = await import('/src/lib/views.ts' as string);
      const state = useStore.getState();
      state.navigateFn(lastWindowPath(state.allSessions));
    });
    await page.waitForURL(/\/s\/zulu\/w\//);
    await openSessions(page);
    assert(await focusMatches(page, `[data-session-card="${alpha.id}"] [data-session-window]`), 'not on alpha');
  });

  await step('the ladder’s route selects its session', async () => {
    const proj = (await named(page, 'proj'))!;
    await go(page, '/sessions/proj');
    await page.waitForURL(/\/sessions\/proj$/);
    await waitForAsync(
      page,
      (id) => document.activeElement?.getAttribute('data-session-window') === id,
      proj.windows[proj.active_window].id,
    );
    assert.equal(await page.locator('[data-page-title]').textContent(), 'Sessions');
    // From a window too, by an encoded name.
    await command(page, { type: 'create_session', name: 'two words' });
    const two = (await named(page, 'two words'))!;
    await go(page, '/s/0');
    await page.waitForURL(/\/s\/0/);
    await go(page, `/sessions/${encodeURIComponent('two words')}`);
    await waitForAsync(
      page,
      (id) => document.activeElement?.getAttribute('data-session-window') === id,
      two.windows[0].id,
    );
    // A name not listed yet is selected once it is.
    await go(page, '/s/0');
    await page.waitForURL(/\/s\/0/);
    await settled(page);
    await go(page, '/sessions/late');
    await page.locator('[data-session-card]').first().waitFor();
    await command(page, { type: 'create_session', name: 'late' });
    const late = (await named(page, 'late'))!;
    await waitForAsync(
      page,
      (id) => document.activeElement?.getAttribute('data-session-window') === id,
      late.windows[0].id,
    );
    // The nav's item opens on the session shown last, not the one a route named.
    await go(page, '/tasks');
    await page.waitForURL(/\/tasks$/);
    await openSessions(page);
    const zero = (await named(page, '0'))!;
    await waitForAsync(
      page,
      (id) => !!document.activeElement?.matches(`[data-session-card="${id}"] [data-session-window]`),
      zero.id,
    );
  });

  await step('narrow screens stack the cards in one column', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await settled(page);
    const boxes = await page
      .locator('[data-session-card]')
      .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().left));
    assert.equal(new Set(boxes).size, 1, `cards at ${boxes}`);
    const panel = page.locator('#page-sessions [data-agent-section]');
    assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the page scrolls sideways');
    // Here too, a closed menu gives the keyboard back.
    const zulu = (await named(page, 'zulu'))!;
    await card(page, zulu.id).locator('[data-session-actions]').click();
    await page.getByRole('menuitem', { name: /Kill/ }).waitFor();
    await pressKey(page, 'Escape');
    await waitForAsync(
      page,
      (id) => !!document.activeElement?.matches(`[data-session-card="${id}"] [data-session-window]`),
      zulu.id,
    );
    const from = await focusedWindow(page);
    await pressKey(page, 'ArrowLeft');
    assert.notEqual(await focusedWindow(page), from);
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
