/** Run with `bun browser-test-stack.ts sessions-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit, type Page } from 'playwright';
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
/** Opens the page from the side nav. */
const openSessions = async (page: Page) => {
  if (!isPagePath(new URL(page.url()).pathname)) await go(page, '/tasks');
  await page.locator('[data-nav-page="sessions"]').click();
  await page.waitForURL(/\/sessions$/);
  await page.locator('[data-session-card]').first().waitFor();
  await settled(page);
};

function insideScroller(el: Element) {
  const box = el.getBoundingClientRect();
  const scroller = el.closest('[data-page-section]')!.getBoundingClientRect();
  return box.top >= scroller.top && box.bottom <= scroller.bottom;
}

async function checkCards(page: Page, columns: number) {
  await settled(page);
  const boxes = await page.locator('[data-session-card]').evaluateAll((cards) =>
    cards.map((card) => {
      const { left, width, height } = card.firstElementChild!.getBoundingClientRect();
      const preview = card.querySelector('[data-session-previews]')!.getBoundingClientRect();
      const controls = card.querySelector('[data-session-windows]')!;
      const tiles = [...card.querySelectorAll('[data-session-thumbnail]')];
      return {
        left,
        width,
        height,
        preview: preview.height,
        ratios: tiles.map((tile) => {
          const rect = tile.getBoundingClientRect();
          return rect.width / rect.height;
        }),
        rows: new Set([...controls.querySelectorAll('button')].map((b) => b.getBoundingClientRect().top)).size,
        fits: controls.scrollWidth <= controls.clientWidth,
        active: tiles.some(
          (tile) =>
            tile.getAttribute('data-session-thumbnail') ===
            controls.querySelector('[data-active-window]')?.getAttribute('data-session-window'),
        ),
      };
    }),
  );
  assert.equal(new Set(boxes.map((box) => box.left)).size, columns);
  for (const box of boxes) {
    const details = JSON.stringify(box);
    assert(box.width >= 319 && box.width <= 421, details);
    assert(Math.abs(box.height - boxes[0].height) <= 1, details);
    assert(Math.abs(box.preview - boxes[0].preview) <= 1, details);
    assert(box.active && box.ratios.every((r) => r >= 1.6 && r <= 2.4), details);
    assert(box.fits && box.rows === 1, details);
  }
}

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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

  await step('a single session keeps a compact column', async () => {
    await openSessions(page);
    await checkCards(page, 1);
    await go(page, '/s/0');
    await page.waitForURL(/\/s\/0\//);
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
    await checkCards(page, 3);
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
    // Returning through the list must allow the same deep link again.
    await go(page, '/sessions');
    await settled(page);
    await pressKey(page, 'ArrowLeft');
    assert.notEqual(await focusedWindow(page), proj.windows[proj.active_window].id);
    await go(page, '/sessions/proj');
    await settled(page);
    assert.equal(await focusedWindow(page), proj.windows[proj.active_window].id);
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

  let many!: SessionSnapshot;
  await step('one to four previews and overflow share the same card geometry', async () => {
    const long = 'customer-onboarding-dashboard-experiments';
    for (const [name, count] of [
      [long, 2],
      ['four', 4],
      ['many', 13],
      ['three', 3],
      ['web', 1],
    ] as const) {
      await command(page, { type: 'create_session', name });
      const session = (await named(page, name))!;
      for (let i = 1; i < count; i++) {
        await command(page, { type: 'create_window', session_id: session.id });
        await command(page, {
          type: 'rename_window',
          session_id: session.id,
          name:
            i === 1
              ? 'storybook-and-visual-regression'
              : i === 2
                ? 'another-long-window-for-comparison'
                : `worker-${i}`,
        });
      }
      assert.equal(await card(page, session.id).locator('[data-session-thumbnail]').count(), Math.min(count, 4));
    }
    many = (await named(page, 'many'))!;
    assert.equal(await page.locator('[data-session-group="yours"] [data-session-card]').count(), 9);
    await checkCards(page, 4);
    const header = card(page, (await named(page, long))!.id);
    assert(
      await header
        .locator('[data-session-name]')
        .evaluate((el) => el.clientWidth >= (el.scrollWidth * 29) / el.textContent!.length),
    );
    assert(await header.locator('[data-session-meta]').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await checkCards(page, 3);
    await page.setViewportSize({ width: 1024, height: 768 });
    await checkCards(page, 2);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  });

  await step('the initial selection clears the hints across groups', async () => {
    const proj = (await named(page, 'proj'))!;
    await go(page, '/s/proj');
    await page.waitForURL(/\/s\/proj\//);
    await openSessions(page);
    assert.equal(await focusedWindow(page), proj.windows[proj.active_window].id);
    assert(
      await card(page, proj.id).evaluate((el) => {
        const box = el.getBoundingClientRect();
        return (
          box.top >= el.closest('[data-page-section]')!.getBoundingClientRect().top &&
          box.bottom <= document.querySelector('[data-page-hints]')!.parentElement!.getBoundingClientRect().top
        );
      }),
      'initial selection clipped',
    );
  });

  await step('arrows reveal every window, Escape restores the selection and Enter opens it', async () => {
    await go(page, '/sessions/many');
    const panel = card(page, many.id);
    const active = many.windows[12].id;
    await panel.locator(`[data-session-window="${active}"]:focus`).waitFor();
    for (let i = 11; i >= 0; i--) {
      await pressKey(page, 'ArrowLeft');
      const button = panel.locator('[data-session-window]:focus');
      assert.equal(await focusedWindow(page), many.windows[i].id);
      assert(await button.isVisible());
      assert(await panel.locator(`[data-session-thumbnail="${active}"]`).isVisible());
    }
    for (let i = 1; i <= 7; i++) await pressKey(page, 'ArrowRight');
    const more = panel.getByRole('button', { name: '10 more windows in many' });
    assert.equal(await more.textContent(), '+10');
    assert.equal(await focusedWindow(page), many.windows[7].id);
    await expectPageHints(page, ['+: more windows']);
    for (const open of [() => pressKey(page, 'Shift+Equal'), () => more.click()]) {
      await open();
      await page.getByRole('menuitem', { name: '6 worker-6' }).waitFor();
      await pressKey(page, 'Escape');
      await panel.locator(`[data-session-window="${many.windows[7].id}"]:focus`).waitFor();
    }
    await pressKey(page, 'Enter');
    await page.waitForURL(/\/s\/many\/w\/worker-7$/);
  });

  await step('the overflow menu opens windows outside the button row', async () => {
    await openSessions(page);
    const panel = card(page, many.id);
    await panel.locator('[data-session-overflow]').click();
    await page.getByRole('menuitem', { name: '11 worker-11' }).waitFor();
    const items = page.getByRole('menuitem');
    assert.deepEqual(
      await items.allTextContents(),
      many.windows.flatMap((w, i) => ([0, 1, 7].includes(i) ? [] : [`${i} ${w.name}`])),
    );
    await page.getByRole('menuitem', { name: '11 worker-11' }).click();
    await page.waitForURL(/\/s\/many\/w\/worker-11$/);
    await openSessions(page);
    assert.equal(await focusedWindow(page), many.windows[11].id);
  });

  await step('clicking an inactive pane in a preview selects that pane', async () => {
    const win = many.windows[11];
    const pane = win.panes[0];
    await command(page, { type: 'split', session_id: many.id, pane_id: pane.id, direction: 'v' });
    const preview = card(page, many.id).locator(`[data-session-thumbnail="${win.id}"]`);
    await preview.click({ position: { x: 20, y: 20 } });
    await page.waitForURL(/\/s\/many\/w\/worker-11$/);
    await settled(page);
    const updated = (await named(page, 'many'))!.windows[11];
    assert.equal(updated.panes[updated.active_pane].id, pane.id);
    await openSessions(page);
  });

  await step('a long button stays under the pointer when an overflow window had focus', async () => {
    const panel = card(page, many.id);
    await command(page, { type: 'switch_window', session_id: many.id, index: 0 });
    await pressKey(page, 'ArrowRight');
    assert.equal(await focusedWindow(page), many.windows[12].id);
    const button = panel.locator(`[data-session-window="${many.windows[1].id}"]`);
    // The pressed style scales the button, so compare its layout box.
    const box = () =>
      button.evaluate((el: HTMLElement) => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]);
    const before = await box();
    const { x, y, width, height } = (await button.boundingBox())!;
    await page.mouse.move(x + width - 5, y + height / 2);
    await page.mouse.down();
    await settled(page);
    const during = await box();
    await page.mouse.up();
    await settled(page);
    assert.deepEqual(during, before);
    await page.waitForURL(/\/s\/many\/w\/storybook-and-visual-regression$/);
    await openSessions(page);
  });

  await step('keyboard focus reveals only cut labels', async () => {
    const tooltip = page.getByRole('tooltip');
    await pressKey(page, 'ArrowLeft');
    assert.equal(await focusedWindow(page), many.windows[0].id);
    assert.equal(await tooltip.count(), 0);
    await pressKey(page, 'ArrowRight');
    await tooltip.filter({ hasText: '1 storybook-and-visual-regression' }).waitFor();
  });

  await step('pressing a different card keeps the target still when its extra hint would wrap', async () => {
    for (const viewportWidth of [768, 774, 779]) {
      await page.setViewportSize({ width: viewportWidth, height: 510 });
      await go(page, '/sessions/0');
      await settled(page);
      const button = card(page, many.id).locator(`[data-session-window="${many.windows[0].id}"]`);
      await button.evaluate((el) => el.scrollIntoView({ block: 'end' }));
      await settled(page);
      const { x, y, width, height } = (await button.boundingBox())!;
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.down();
      await settled(page);
      const during = (await button.boundingBox())!;
      await page.mouse.up();
      assert(Math.abs(during.y - y) < 1, `button moved from ${y} to ${during.y}`);
      await page.waitForURL(`${url}/s/many/w/${encodeURIComponent(many.windows[0].name)}`);
      await openSessions(page);
    }
  });

  await step('a rename that reorders the cards keeps the selected overflow window visible', async () => {
    await page.setViewportSize({ width: 1440, height: 510 });
    await settled(page);
    for (let i = 0; i < 5; i++) await pressKey(page, 'ArrowRight');
    const selected = card(page, many.id).locator(`[data-session-window="${many.windows[5].id}"]:focus`);
    await selected.waitFor();
    await pressKey(page, 'm');
    const prompt = page.getByRole('dialog', { name: 'Rename session' });
    await prompt.getByRole('textbox', { name: 'Name' }).fill('zzz');
    await page.keyboard.press('Enter');
    await prompt.waitFor({ state: 'hidden' });
    await selected.waitFor();
    await settled(page);
    assert(await selected.evaluate(insideScroller), 'renamed selection clipped');
    await command(page, { type: 'rename_session', session_id: many.id, name: many.name });
  });

  await step('killing a card far down the page shows the replacement selection', async () => {
    await page.setViewportSize({ width: 1440, height: 700 });
    await command(page, { type: 'create_session', name: 'zz-last' });
    await go(page, '/sessions/zz-last');
    const last = card(page, (await named(page, 'zz-last'))!.id);
    await last.locator('[data-session-window]:focus').waitFor();
    await pressKey(page, 'x');
    await page.getByRole('alertdialog', { name: 'Kill session "zz-last"?' }).waitFor();
    await pressKey(page, 'y');
    await last.waitFor({ state: 'detached' });
    await page.locator('[data-session-window]:focus').waitFor();
    await settled(page);
    const first = page.locator('[data-session-card]').first();
    assert(await first.locator('[data-session-window]:focus').count());
    assert(await first.evaluate(insideScroller), 'replacement selection clipped');
  });

  await step('the focused window stays visible when a card is taller than the scroller', async () => {
    await page.setViewportSize({ width: 844, height: 280 });
    await go(page, '/sessions/zulu');
    await settled(page);
    await pressKey(page, 'ArrowUp');
    const visible = await page.locator('[data-session-window]:focus').evaluate(insideScroller);
    assert(visible, 'focused window clipped');
  });

  await step('narrow screens stack the cards in one column', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.locator('nav.btm-side-nav').waitFor({ state: 'hidden' });
    await checkCards(page, 1);
    const panel = page.locator('#page-sessions [data-page-section]');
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

  await step('a tap on a scrolled card opens overflow without jumping to the focused card', async () => {
    const touch = await launchBrowser(webkit);
    try {
      const phone = await touch.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      await phone.goto(`${url}/sessions`);
      await phone.getByLabel('Access token').fill(token);
      await phone.getByRole('button', { name: 'Connect', exact: true }).click();
      const panel = card(phone, many.id);
      await panel.waitFor();
      await checkCards(phone, 1);
      const first = phone.locator('[data-session-thumbnail] textarea').first();
      await first.waitFor({ state: 'attached' });
      assert.equal(await panel.locator('[data-session-thumbnail] textarea').count(), 0);
      const more = panel.locator('[data-session-overflow]');
      await more.scrollIntoViewIfNeeded();
      await panel.locator('[data-session-thumbnail] textarea').first().waitFor({ state: 'attached' });
      await more.tap();
      await phone.getByRole('menuitem', { name: '6 worker-6' }).tap();
      await phone.waitForURL(/\/s\/many\/w\/worker-6$/);
      await first.waitFor({ state: 'detached' });
    } finally {
      await touch.close();
    }
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
