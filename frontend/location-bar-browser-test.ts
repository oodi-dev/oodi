/** The location bar: session menu, workspace links, window tabs, page actions, keys, and narrow widths. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright';
import { command, expectPageHints, focusMatches, hasFocus, isPagePath, launchBrowser, poll, setColorScheme, settled, step, waitForAsync, writeConfig } from './browser-test-utils';
import type { SessionSnapshot, Workspace } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}` };
const shots = process.env.LOCATION_SHOTS;
const agents = process.env.OODI_TEST_AGENTS;
assert(agents, 'run through browser-test-stack.ts');

const epicTitle = 'Revamp navigation across sessions, windows and workspaces';
const workspaceTitle = 'Research navigation';
const taskTitle = 'Unified navigation frame for desktop and mobile';

// A repository for a workspace and draft tasks.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-location-test-')));
const repo = path.join(parent, 'acme-api');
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

writeConfig('session-sort = "alphabetical"\nwindow-sort = "created"\n[tasks]\ninterface = "tui"\n');

const rest = async (method: string, route: string, body?: unknown) => {
  const response = await fetch(`${url}${route}`, {
    method,
    headers: { ...headers, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert(response.ok, `${route}: ${text}`);
  return text ? JSON.parse(text) : null;
};
const sessions = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions as SessionSnapshot[];
  });
const named = async (page: Page, name: string) => (await sessions(page)).find((s) => s.name === name);

const bar = (page: Page) => page.locator('[data-location-bar]');
const locationNav = (page: Page) => page.getByRole('navigation', { name: 'Location' });
const windowTabs = (page: Page) => locationNav(page).getByRole('group', { name: 'Windows' });
const trigger = (page: Page) => bar(page).locator('[data-session-menu]');
const filterSessions = (page: Page) => page.getByRole('textbox', { name: 'Filter sessions' });
const links = (page: Page) => locationNav(page).getByRole('link');
const expectPage = async (page: Page, title: string) => {
  const nav = locationNav(page);
  await nav.getByRole('heading', { name: title, exact: true }).waitFor();
  assert.equal(await nav.locator('button, a').count(), 0);
};
const expectWindow = async (page: Page, session: string, labels: string[]) => {
  await trigger(page).filter({ hasText: session }).waitFor();
  await windowTabs(page).waitFor();
  await poll(async () => JSON.stringify(await links(page).allInnerTexts()) === JSON.stringify(labels));
  assert.equal(await locationNav(page).locator('button[aria-haspopup]').count(), 1);
};
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
};
const escapeMenu = async (menu: Locator) => {
  const page = menu.page();
  await page.locator('[role="menu"]:focus-within').waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
};
const prefix = async (page: Page, key: string) => {
  await page.keyboard.press('Control+a');
  await page.keyboard.press(key);
};

const store = <T,>(page: Page, pick: string) =>
  page.evaluate(async (pick) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return (useStore.getState() as Record<string, unknown>)[pick];
  }, pick) as Promise<T>;
/** The bar's height, and how its controls sit on one line, clear of the tools or actions. */
const layout = (page: Page) =>
  bar(page).evaluate((bar) => {
    const nav = bar.querySelector('nav')!;
    const box = nav.getBoundingClientRect();
    const start = nav.querySelector('[data-location-start]')!.getBoundingClientRect();
    const row = nav.querySelector('[data-location-start] > *')!.getBoundingClientRect();
    const items = [...nav.querySelectorAll('[data-session-menu], [aria-label="Windows"], a, [data-page-title]')]
      .map((item) => item.getBoundingClientRect());
    const endEl = bar.querySelector('[role="toolbar"], [data-location-actions]')!;
    const end = endEl.getBoundingClientRect();
    // An open menu has guards here for its focus, outside the row.
    const parts = [...endEl.children]
      .filter((child) => !child.hasAttribute('data-base-ui-focus-guard'))
      .map((child) => child.getBoundingClientRect())
      .filter((part) => part.width > 0);
    return {
      positions: items.map((item) => [item.left, item.width]),
      ids: [...nav.querySelectorAll('a')].map((link) => link.getBoundingClientRect().width),
      height: bar.getBoundingClientRect().height,
      header: bar.parentElement!.getBoundingClientRect().height,
      oneLine: items.every((item) => Math.abs(item.top + item.height / 2 - (box.top + box.height / 2)) < 2),
      page: endEl.hasAttribute('data-location-actions'),
      inside: row.right <= start.right + 1 && items.every((item, i) =>
        item.right <= box.right + 1 && (i === 0 || item.left >= items[i - 1].right - 1)),
      clear: box.right <= end.left + 1,
      // The tools or actions don't overlap one another, nor run past the bar.
      apart:
        parts.every((part, i) => i === 0 || parts[i - 1].right <= part.left + 1) &&
        endEl.scrollWidth <= endEl.clientWidth + 1 &&
        bar.scrollWidth <= bar.clientWidth + 1,
    };
  });
const expectFits = async (page: Page, where: string) => {
  let last!: Awaited<ReturnType<typeof layout>>;
  await poll(
    async () => {
      const at = (last = await layout(page));
      const height = at.page ? 36 : 28;
      return at.oneLine && at.inside && at.clear && at.apart && at.height === height && at.header <= height + 1;
    },
    { message: () => `the bar doesn't fit ${where}: ${JSON.stringify(last)}` },
  );
  return last;
};

async function checkFocusRing(control: Locator, name: string) {
  const page = control.page();
  await page.keyboard.press('Shift');
  await control.focus();
  const ring = await control.evaluate((el) => {
    const bar = el.closest('[data-location-bar]')!.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const width = parseFloat(style.outlineWidth);
    const extent = width + parseFloat(style.outlineOffset);
    return { width, extent, above: rect.top - bar.top, below: bar.bottom - rect.bottom };
  });
  await shot(page, name);
  assert(ring.width > 0 && ring.extent <= Math.min(ring.above, ring.below), `${name}: ${JSON.stringify(ring)}`);
}

async function checkTaskControls(page: Page) {
  const actions = bar(page).locator('[data-location-actions]');
  const filter = page.locator('[data-page-filter]');
  assert.equal(await actions.locator('[data-page-filter]').count(), 0);
  const layout = actions.getByRole('radiogroup', { name: 'Tasks layout' });
  const create = actions.getByRole('button', { name: 'New task', exact: true });
  for (const control of [layout, create]) {
    const box = await control.evaluate((el) => {
      const bar = el.closest('[data-location-bar]')!.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      return [rect.top - bar.top, rect.height, bar.bottom - rect.bottom];
    });
    assert.deepEqual(box, [4, 28, 4], String(control));
  }

  assert((await create.boundingBox())!.width > 28);
  await filter.locator('input').fill('Unified');
  for (const name of ['Timeline', 'List']) {
    const radio = layout.getByRole('radio', { name, exact: true });
    await radio.click();
    await settled(page);
    assert(await radio.isChecked());
    assert.equal(await filter.locator('input').inputValue(), 'Unified');
  }
  await checkFocusRing(create, 'full-actions');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'New task' });
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
}

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { config, allSessions, terminals } = useStore.getState();
    return config?.window_sort === "created" && allSessions.length > 0 && terminals.size > 0;
  });

  let alpha!: SessionSnapshot;
  await step('plain windows have session and tabs without a pane selector or status bar', async () => {
    await command(page, { type: 'create_session', name: 'alpha' });
    alpha = (await named(page, 'alpha'))!;
    // Each renames the active window: the new one is.
    await command(page, { type: 'rename_window', session_id: alpha.id, name: 'dev' });
    await command(page, { type: 'create_window', session_id: alpha.id });
    await command(page, { type: 'rename_window', session_id: alpha.id, name: 'logs' });
    alpha = (await named(page, 'alpha'))!;
    await page.goto(`${url}/s/alpha/w/dev`);
    await settled(page);
    await expectWindow(page, 'alpha', []);
    const tabs = windowTabs(page).getByRole('button');
    assert.deepEqual(await tabs.allInnerTexts(), ['0 · dev', '1 · logs']);
    assert.equal(await windowTabs(page).locator('[aria-current="true"]').innerText(), '0 · dev');
    // The tools moved up; nothing below the panes.
    const tools = bar(page).getByRole('toolbar', { name: 'Terminal controls' });
    const files = tools.getByRole('button', { name: 'File browser' });
    await files.waitFor();
    assert.equal(await page.locator('[data-status-bar]').count(), 0);
    // As tall as the status bar was, so the panes keep their room.
    const at = await layout(page);
    assert(at.height <= 28 && at.header <= 29, `the bar is too tall: ${JSON.stringify(at)}`);
    await shot(page, 'plain');
    await checkFocusRing(trigger(page), 'session-focus');
    await checkFocusRing(tabs.first(), 'tab-focus');
    await checkFocusRing(files, 'tool-focus');
  });

  await step('a window tab switches windows', async () => {
    await windowTabs(page).getByRole('button', { name: /logs/ }).click();
    await page.waitForURL(/\/s\/alpha\/w\/logs$/);
    await expectWindow(page, 'alpha', []);
    const positions = () => windowTabs(page).getByRole('button').evaluateAll((tabs) =>
      tabs.map((tab) => [tab.getBoundingClientRect().x, tab.getBoundingClientRect().width]),
    );
    const before = await positions();
    for (const name of [/dev/, /logs/]) {
      const tab = windowTabs(page).getByRole('button', { name });
      await tab.click();
      await poll(async () => (await tab.getAttribute('aria-current')) === 'true');
      await settled(page);
      assert.deepEqual(await positions(), before);
      assert.equal(await windowTabs(page).locator('[data-tab-line]').count(), 0);
      const fill = tab.locator('[data-tab-fill]');
      const rect = (await fill.boundingBox())!;
      const button = (await tab.boundingBox())!;
      const line = (await page.locator('[data-pane-line]:visible').boundingBox())!;
      const pane = (await page.locator('[data-pane-id]:visible').boundingBox())!;
      assert.deepEqual([line.y, line.width, line.height], [pane.y, pane.width, 2]);
      assert.equal(button.height, 28);
      assert.equal(rect.height, 22);
      assert.equal(rect.y, button.y + 3);
      assert.deepEqual(await fill.evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.borderRadius, style.paddingLeft, style.paddingRight, style.fontWeight];
      }), ['4px', '9px', '9px', '600']);
    }
    await shot(page, 'tab-fill');
    await page.emulateMedia({ forcedColors: 'active' });
    const fill = windowTabs(page).locator('[data-tab-fill]');
    assert.equal(await fill.evaluate((el) => getComputedStyle(el).outlineWidth), '2px');
    await page.emulateMedia({ forcedColors: 'none' });
  });

  const checkPaneFocus = async (count: number) => {
    assert.equal(await windowTabs(page).getByRole('button').count(), count);
    for (const scheme of ['dark', 'light'] as const) {
      await setColorScheme(page, scheme);
      for (const pane of await page.locator('[data-pane-id]:visible').all()) {
        await pane.click();
        const line = pane.locator('[data-pane-line]');
        await line.waitFor();
        assert.equal((await line.boundingBox())!.height, 2);
        assert.equal(await windowTabs(page).locator('[aria-current="true"] [data-tab-fill]').innerText(), '0 · dev');
      }
      await shot(page, `windows-${count}-${scheme}`);
    }
  };

  await step('prefix > focuses the session filter, even with multiple panes', async () => {
    await page.goto(`${url}/s/alpha/w/dev`);
    await expectWindow(page, 'alpha', []);
    const dev = alpha.windows.find((w) => w.name === 'dev')!;
    await command(page, { type: 'split', session_id: alpha.id, pane_id: dev.panes[0].id, direction: 'v' });
    await page.locator('[data-pane-id]:visible').nth(1).waitFor();
    await checkPaneFocus(2);
    await page.locator('[data-pane-id]:visible').first().click();
    await prefix(page, '>');
    const menu = page.getByRole('menu');
    await menu.waitFor();
    await poll(() => hasFocus(filterSessions(page)));
    const split = (await named(page, 'alpha'))!.windows.find((w) => w.id === dev.id)!;
    const other = split.panes.find((p) => p.id !== split.panes[split.active_pane].id)!;
    await command(page, { type: 'select_pane', session_id: alpha.id, pane_id: other.id });
    await settled(page);
    assert.equal(await windowTabs(page).locator('[aria-current="true"] [data-tab-fill]').innerText(), '0 · dev');
    assert(await hasFocus(filterSessions(page)), 'a pane change took focus from the session menu');
    await shot(page, 'session-menu');
    const selected = menu.getByRole('menuitemradio', { checked: true });
    assert.match(await selected.innerText(), /alpha\s*2 windows/);
    await prefix(page, '>');
    await settled(page);
    assert(await hasFocus(filterSessions(page)));
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await expectWindow(page, 'alpha', []);
  });

  await step('parent stays in a plain window', async () => {
    await page.locator('[data-pane-id]').first().click();
    await prefix(page, 'Backspace');
    await settled(page);
    assert.equal(new URL(page.url()).pathname, '/s/alpha/w/dev');
    await expectWindow(page, 'alpha', []);
  });

  let ws!: Workspace;
  await step('a standalone workspace has only its own link', async () => {
    const created = (await rest('POST', '/api/workspaces', { repo, title: workspaceTitle, interface: 'none' })) as Workspace;
    ws = (await poll(
      async () => {
        const all = await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          return useStore.getState().workspaces as Workspace[];
        });
        const found = all.find((w) => w.id === created.id);
        return found?.phase === 'active' && found.window_id ? found : null;
      },
      { timeout: 30_000, message: 'the workspace never set up' },
    ))!;
    const proj = (await sessions(page)).find((s) => s.windows.some((w) => w.id === ws.window_id))!;
    const win = proj.windows.find((w) => w.id === ws.window_id)!;
    await page.goto(`${url}/s/${proj.name}/w/${win.name}`);
    await expectWindow(page, proj.name, [`W${ws.id}`]);
    assert.equal(await locationNav(page).getByRole('link', { name: `W${ws.id} ${workspaceTitle}` }).getAttribute('href'), `/workspaces/${ws.id}`);
    await page.locator('[data-nav-page="sessions"][aria-current="page"]').click();
    await settled(page);
    assert.equal(new URL(page.url()).pathname, `/s/${proj.name}/w/${win.name}`);
    await shot(page, 'workspace');
  });

  await step("workspace pages switch without moving the session's window; their windows still open", async () => {
    const created = (await rest('POST', '/api/workspaces', { repo, title: 'Second', interface: 'none' })) as Workspace;
    const ws2 = (await poll(
      async () => {
        const all = await store<Workspace[]>(page, 'workspaces');
        const found = all.find((w) => w.id === created.id);
        return found?.phase === 'active' && found.window_id ? found : null;
      },
      { timeout: 30_000, message: 'the second workspace never set up' },
    ))!;
    const proj = async () => (await sessions(page)).find((s) => s.windows.some((w) => w.id === ws.window_id))!;
    const activeId = async () => {
      const session = await proj();
      return session.windows[session.active_window].id;
    };
    const before = await activeId();
    await page.goto(`${url}/workspaces/${ws.id}`);
    await expectPage(page, 'Workspaces');
    for (const to of [ws2, ws]) {
      await page.locator(`[data-workspace-row="${to.id}"]`).click();
      await page.waitForURL(new RegExp(`/workspaces/${to.id}$`));
      await settled(page);
      assert.equal(await activeId(), before, `browsing W${to.id}'s page switched windows`);
    }
    const session = await proj();
    const win = session.windows.find((w) => w.id === ws.window_id)!;
    await page.goto(`${url}/s/${session.name}/w/${win.name}`);
    await expectWindow(page, session.name, [`W${ws.id}`]);
    const index = session.windows.findIndex((w) => w.id === ws2.window_id);
    await windowTabs(page).getByRole('button', { name: new RegExp(`^${index} ·`) }).click();
    await poll(async () => (await activeId()) === ws2.window_id, { message: "W2's window never opened" });
    await page.waitForFunction((id) => document.activeElement?.closest('[data-pane-id]')?.getAttribute('data-pane-id') === id, ws2.shell_pane);
    await prefix(page, 's');
    const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
    await dialog.getByRole('combobox').fill('w Research');
    await dialog.locator(`[data-go-to-row="workspace:${ws.id}"] [data-go-to-hit]`).waitFor();
    await page.keyboard.press('Enter');
    await page.waitForURL(`${url}/s/${session.name}/w/${win.name}`);
    await page.waitForFunction((id) => document.activeElement?.closest('[data-pane-id]')?.getAttribute('data-pane-id') === id, ws.shell_pane);
    assert.equal(await activeId(), ws.window_id);
  });

  await step('picking from the bar closes Recent windows on the window picked; sessions count all windows', async () => {
    await page.goto(`${url}/s/alpha/w/dev`);
    await trigger(page).waitFor();
    await page.locator('[data-pane-id]').first().click();
    await prefix(page, 'w');
    await poll(() => store<boolean>(page, 'recentWindowsOpen'), { message: 'Recent windows never opened' });
    const proj = (await sessions(page)).find((s) => s.windows.some((w) => w.id === ws.window_id))!;
    await trigger(page).click();
    const menu = page.getByRole('menu');
    // Its windows are all workspace windows: counted all the same.
    const item = menu.getByRole('menuitemradio').filter({ hasText: proj.name });
    assert.match(await item.innerText(), new RegExp(`${proj.windows.length} windows`));
    await item.click();
    await page.waitForURL(new RegExp(`/s/${proj.name}/w/`));
    await poll(
      async () => !(await store<boolean>(page, 'recentWindowsOpen')) && !(await store<boolean>(page, 'panesHidden')),
      { message: 'Recent windows stayed over the window' },
    );
    const terminal = page.locator('[data-pane-terminal]').first();
    await terminal.click();
    await page.keyboard.type('echo bar-pick-ok\n');
    await poll(
      () =>
        page.evaluate(() =>
          [...document.querySelectorAll('[data-pane-terminal]')].some((el) => el.textContent?.includes('bar-pick-ok')),
        ),
      { message: 'the picked window never took input' },
    );
  });

  await step('the session menu opens unfiltered after a switch, and leads to its actions without a match', async () => {
    const proj = (await sessions(page)).find((s) => s.windows.some((w) => w.id === ws.window_id))!;
    const open = async (from: string) => {
      await trigger(page).filter({ hasText: from }).click();
      const menu = page.getByRole('menu', { name: from, exact: true });
      await menu.waitFor();
      await poll(() => hasFocus(filterSessions(page)));
      assert.equal(await filterSessions(page).inputValue(), '');
      return menu;
    };
    await page.goto(`${url}/s/alpha/w/dev`);
    await expectWindow(page, 'alpha', []);
    const all = (await sessions(page)).length;
    for (const [from, to, click] of [
      ['alpha', proj.name, false],
      [proj.name, 'alpha', true],
    ] as const) {
      const menu = await open(from);
      const items = menu.getByRole('menuitemradio');
      assert.equal(await items.count(), all);
      await page.keyboard.type(to);
      await poll(async () => (await items.count()) < all);
      if (click) await items.filter({ hasText: to }).click();
      else await page.keyboard.press('Enter');
      await menu.waitFor({ state: 'detached' });
    }
    const menu = await open('alpha');
    await page.keyboard.press('Tab');
    await poll(async () => !(await hasFocus(filterSessions(page))));
    await page.keyboard.press('Shift+Tab');
    await poll(() => hasFocus(filterSessions(page)), { message: 'Shift+Tab back to the filter' });
    await page.keyboard.type('no such session');
    await menu.getByText('No matching sessions').waitFor();
    await page.keyboard.press('Enter');
    assert(await hasFocus(filterSessions(page)), 'Enter has nothing to pick');
    const create = menu.getByRole('menuitem', { name: 'New session' });
    for (const key of ['Tab', 'ArrowDown']) {
      await page.keyboard.press(key);
      await poll(() => hasFocus(create), { message: `${key} into the actions` });
      await page.keyboard.press('ArrowDown');
      await poll(() => hasFocus(menu.getByRole('menuitem', { name: 'Rename' })));
      await page.keyboard.press('Tab');
      await poll(() => hasFocus(filterSessions(page)));
    }
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
  });

  const { taskId, epicId } = await step('page roots and detail pages show just the page heading and actions', async () => {
    const epic = (await rest('POST', '/api/epics', { title: epicTitle })) as { id: number };
    const draft = async (title: string, epicId: number | null) =>
      (await rest('POST', '/api/tasks', {
        title,
        body: '',
        repo,
        implementer: { cli: 'claude', model: null, effort: null },
        draft: true,
        ...(epicId != null ? { epic: epicId } : {}),
      })) as { id: number };
    const frame = await draft(taskTitle, epic.id);
    await draft('Location bar', epic.id);
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().tasks.length === 2;
    });
    await page.goto(`${url}/epics`);
    await expectPage(page, 'Epics');
    const checkHeader = async () => {
      const actions = bar(page).locator('[data-location-actions]');
      const create = actions.getByRole('button', { name: 'New epic', exact: true });
      await create.waitFor();
      assert.equal(await actions.getByRole('button').count(), 1);
      await create.focus();
      await create.click();
      const form = page.getByRole('dialog', { name: 'New epic' });
      await form.waitFor();
      await page.keyboard.press('Escape');
      await form.waitFor({ state: 'hidden' });
      await waitForAsync(page, () => !!document.activeElement?.closest('[data-location-actions]'));
    };
    await checkHeader();
    const detail = page.locator(`[data-epic-page="${epic.id}"]`);
    await detail.getByText(`E${epic.id} ${epicTitle}`, { exact: true }).waitFor();
    await detail.getByRole('group', { name: 'Epic actions' }).waitFor();
    await page.goto(`${url}/epics/${epic.id}`);
    await expectPage(page, 'Epics');
    await checkHeader();
    await shot(page, 'epic');
    // A missing epic keeps New epic.
    await page.goto(`${url}/epics/999`);
    await page.locator('[data-epic-missing]').waitFor();
    await checkHeader();
    await page.goto(`${url}/tasks/${frame.id}`);
    await expectPage(page, 'Tasks');
    await bar(page).getByRole('button', { name: 'New task' }).waitFor();
    await shot(page, 'task');
    await page.locator('[data-pages-view]').focus();
    await prefix(page, '>');
    await page.locator('[data-btm-toast]').getByText('No session menu here').waitFor();
    assert.equal(await page.getByRole('menu').count(), 0);
    // Up a level by key: the epic, then the page.
    await page.locator('[data-pages-view]').focus();
    await prefix(page, 'Backspace');
    await page.waitForURL(new RegExp(`/epics/${epic.id}$`));
    await prefix(page, 'Backspace');
    await page.waitForURL(/\/epics$/);
    assert(isPagePath(new URL(page.url()).pathname));
    return { taskId: frame.id, epicId: epic.id };
  });

  await step("an epic's page: its docs, planner, and a new task in it, from the detail", async () => {
    const epic = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return (useStore.getState().epics as { id: number; title: string }[])[0];
    });
    await page.goto(`${url}/epics/${epic.id}`);
    const detail = page.locator(`[data-epic-page="${epic.id}"]`);
    await detail.waitFor();
    await detail.getByText(`E${epic.id} ${epic.title}`, { exact: true }).waitFor();
    const actions = detail.getByRole('group', { name: 'Epic actions' });
    await detail.getByRole('tab', { name: /^Docs/ }).click();
    const docs = detail.getByRole('tab', { name: /^Docs/, selected: true });
    await docs.waitFor();
    // Tab from the strip enters the section.
    await page.keyboard.press('Tab');
    await waitForAsync(page, () => !!document.activeElement?.closest('[data-page-section="docs"]'));
    // Docs owns the section shortcut, but the header still creates an epic.
    await bar(page).getByRole('button', { name: 'New epic', exact: true }).click();
    const newEpic = page.getByRole('dialog', { name: 'New epic' });
    await newEpic.waitFor();
    await page.keyboard.press('Escape');
    await newEpic.waitFor({ state: 'hidden' });
    await docs.waitFor();
    await detail.getByRole('button', { name: 'Start planner', exact: true }).click();
    const planner = page.getByRole('dialog', { name: 'Start planner' });
    const repository = planner.getByRole('textbox', { name: 'Primary repository' });
    await poll(() => hasFocus(repository), { message: 'Start planner focuses setup' });
    await page.keyboard.press('Escape');
    await planner.waitFor({ state: 'hidden' });
    await actions.getByRole('button', { name: 'New task', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'New task' });
    await form.waitFor();
    await form.getByRole('textbox', { name: 'Title' }).fill('From epic details');
    await form.getByRole('textbox', { name: 'Repository' }).fill(repo);
    await form.getByRole('button', { name: 'Save as draft' }).click();
    await form.waitFor({ state: 'hidden' });
    const made = await poll(
      () =>
        page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          return (useStore.getState().tasks as { title: string; epic: number | null }[]).find(
            (t) => t.title === 'From epic details',
          );
        }),
      { message: 'the task never showed' },
    );
    assert.equal(made!.epic, epic.id);
  });

  await step("Escape in the Tasks filter goes to the page", async () => {
    const [task] = await store<{ id: number }[]>(page, 'tasks');
    for (const path of [`/tasks/${task.id}`, '/needs-you']) {
      await page.goto(`${url}${path}`);
      const filter = page.locator('[data-page-filter] input');
      await filter.waitFor();
      const inFilter = () => filter.evaluate((el) => el === document.activeElement);
      await page.locator('[data-pages-view]').focus();
      await page.keyboard.press('/');
      await poll(inFilter, { message: `/ never focused the filter on ${path}` });
      // Empty, Escape leaves it.
      await page.keyboard.press('Escape');
      await poll(async () => !(await inFilter()), { message: `Escape kept the empty filter on ${path}` });
      // With a query, Escape clears it, then leaves.
      await filter.fill('zz');
      await page.keyboard.press('Escape');
      assert.equal(await filter.inputValue(), '');
      assert(await inFilter());
      await page.keyboard.press('Escape');
      await poll(async () => !(await inFilter()), { message: `Escape kept the cleared filter on ${path}` });
      assert(
        await page.evaluate(() => !!document.activeElement?.closest('[data-pages-view]')),
        `Escape left focus outside the page on ${path}`,
      );
    }
  });

  await step('narrow screens keep the status bar', async () => {
    await page.goto(`${url}/s/alpha/w/dev`);
    await bar(page).waitFor();
    await page.setViewportSize({ width: 600, height: 800 });
    await bar(page).waitFor({ state: 'detached' });
    await page.getByRole('toolbar', { name: 'Terminal controls' }).getByRole('button', { name: /dev/ }).waitFor();
    assert.equal(await page.locator('[data-status-bar]').count(), 1);
    // The status bar keeps its underline.
    const current = page.locator('[data-status-bar] [aria-current="true"]');
    const [tab, line] = await Promise.all([current.boundingBox(), current.locator('[data-tab-line]').boundingBox()]);
    assert.equal(line!.y + line!.height, tab!.y + tab!.height);
    await shot(page, 'narrow');
    await page.locator('[data-pane-id]:visible').first().click();
    const focused = await page.evaluateHandle(() => document.activeElement);
    await prefix(page, '>');
    await page.locator('[data-btm-toast]').getByText('No session menu here').waitFor();
    assert(await focused.evaluate((el) => el === document.activeElement));
    await prefix(page, 'Backspace');
    await settled(page);
    assert.equal(new URL(page.url()).pathname, '/s/alpha/w/dev');
    assert(await focused.evaluate((el) => el === document.activeElement));
    // A long session name leaves the windows and the tools their room.
    const long = 'a-session-with-a-name-'.repeat(4);
    await command(page, { type: 'rename_session', session_id: alpha.id, name: long });
    const status = page.getByRole('toolbar', { name: 'Terminal controls' });
    const opener = status.getByRole('button', { name: long });
    await opener.waitFor();
    await settled(page);
    const [name, strip, menu] = await Promise.all(
      [opener, status.getByRole('group', { name: 'Windows' }), status.getByRole('button', { name: 'Tools' })].map(
        async (el) => (await el.boundingBox())!,
      ),
    );
    assert(name.x + name.width <= strip.x && strip.width >= 112 && strip.x + strip.width <= menu.x);
    assert(menu.x + menu.width <= 600, `Tools ends at ${menu.x + menu.width}px`);
    await command(page, { type: 'rename_session', session_id: alpha.id, name: 'alpha' });
    await page.setViewportSize({ width: 800, height: 800 });
    await bar(page).waitFor();
    await shot(page, 'medium');
  });

  const taskWindow = await step('all windows have tabs and a task window links to its epic, task and workspace', async () => {
    mkdirSync(agents, { recursive: true });
    writeFileSync(path.join(agents, 'hold-implementer'), '');
    await rest('POST', `/api/tasks/${taskId}/action`, { type: 'start' });
    const pathToWindow = await poll(async () => {
      const workspace = (await store<Workspace[]>(page, 'workspaces')).find(
        ({ owner }) => owner && 'task' in owner && owner.task === taskId,
      );
      const session = (await sessions(page)).find((s) => s.id === workspace?.session_id);
      const win = session?.windows.find((w) => w.id === workspace?.window_id);
      return session && win ? `/s/${session.name}/w/${win.name}` : '';
    }, { timeout: 30_000, message: 'no task window' });
    await page.goto(`${url}${pathToWindow}`);
    await windowTabs(page).waitFor();
    const workspace = (await store<Workspace[]>(page, 'workspaces')).find(
      ({ owner }) => owner && 'task' in owner && owner.task === taskId,
    )!;
    const project = (await sessions(page)).find((s) => s.id === workspace.session_id)!;
    const ids = [`E${epicId}`, `T${taskId}`, `W${workspace.id}`];
    await expectWindow(page, project.name, ids);
    assert.deepEqual(await links(page).evaluateAll((items) => items.map((item) => item.getAttribute('href'))),
      [`/epics/${epicId}`, `/tasks/${taskId}`, `/workspaces/${workspace.id}`]);
    await locationNav(page).getByRole('link', { name: ids[0] + ' ' + epicTitle, exact: true }).waitFor();
    const task = locationNav(page).getByRole('link', { name: ids[1] + ' ' + taskTitle, exact: true });
    await task.hover();
    await page.getByRole('tooltip').getByText(taskTitle, { exact: true }).waitFor();
    const opened = page.context().waitForEvent('page');
    await links(page).last().click({ modifiers: ['ControlOrMeta'] });
    const tab = await opened;
    await tab.waitForURL(`${url}/workspaces/${workspace.id}`);
    await expectPage(tab, 'Workspaces');
    await tab.close();
    assert.equal(new URL(page.url()).pathname, pathToWindow);
    await task.click();
    await page.waitForURL(`${url}/tasks/${taskId}`);
    await page.goBack();
    await expectWindow(page, project.name, ids);
    await command(page, { type: 'create_window', session_id: project.id });
    await command(page, { type: 'rename_window', session_id: project.id, name: 'scratch' });
    await expectWindow(page, project.name, []);
    const mixed = (await named(page, project.name))!;
    const tabs = windowTabs(page).getByRole('button');
    const texts = await tabs.allInnerTexts();
    assert.equal(texts.length, mixed.windows.length);
    mixed.windows.forEach((win, i) => assert(texts[i].startsWith(`${i} · ${win.name}`), texts[i]));
    const index = mixed.windows.findIndex((win) => win.id === workspace.window_id);
    await page.locator('[data-pane-id]:visible').first().click();
    await prefix(page, String(index));
    await page.waitForURL(url + pathToWindow);
    await expectWindow(page, project.name, ids);
    assert.equal(await tabs.nth(index).getAttribute('aria-current'), 'true');

    // Re-entering this mixed session must leave its shared task window active.
    await trigger(page).click();
    await page.getByRole('menuitemradio').filter({ hasText: 'alpha' }).click();
    await expectWindow(page, 'alpha', []);
    assert.equal((await named(page, project.name))!.active_window, index);
    await trigger(page).click();
    await page.getByRole('menuitemradio').filter({ hasText: project.name }).click();
    await page.waitForURL(url + pathToWindow);
    await expectWindow(page, project.name, ids);
    assert.equal((await named(page, project.name))!.active_window, index);
    await page.locator('[data-pane-id]:visible').first().click();
    await prefix(page, '>');
    await poll(() => hasFocus(filterSessions(page)));
    await page.keyboard.press('Escape');
    await prefix(page, 'Backspace');
    await page.waitForURL(new RegExp(`/tasks/${taskId}$`));
    return pathToWindow;
  });

  await step('ID links stay whole and focused across resizes and sidebar changes', async () => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.evaluate(() => localStorage.setItem('oodi-nav-collapsed', 'false'));
    await page.goto(`${url}${taskWindow}`);
    const nav = page.locator('nav.btm-side-nav');
    const collapse = nav.getByRole('button', { name: 'Collapse sidebar' });
    await collapse.waitFor();
    const task = locationNav(page).getByRole('link', { name: `T${taskId} ${taskTitle}`, exact: true });
    await task.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const pane = page.locator('[data-pane-id]:visible').first();
    const terminal = await pane.locator('[data-pane-terminal]').elementHandle();
    assert(terminal);
    const top = (await pane.boundingBox())!.y;
    const initial = await layout(page);
    await collapse.click();
    const expand = nav.getByRole('button', { name: 'Expand sidebar' });
    await expand.waitFor();
    await settled(page);
    assert.deepEqual((await layout(page)).ids, initial.ids);
    await expand.click();
    await collapse.waitFor();
    await settled(page);
    assert.deepEqual(await layout(page), initial);
    await checkFocusRing(task, 'task-window-focus');
    const sizes = new Map([[1280, initial]]);
    for (const width of [1440, 1280, 1024, 940, 768, 940, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 600 });
      await settled(page);
      const at = await expectFits(page, `resizing task window to ${width}px`);
      assert(await task.evaluate((el) => el === document.activeElement));
      assert(await terminal.evaluate((el) => el.isConnected));
      assert.equal((await pane.boundingBox())!.y, top);
      assert.deepEqual(at.ids, initial.ids);
      if (sizes.has(width)) assert.deepEqual(at, sizes.get(width));
      sizes.set(width, at);
    }
  });

  const taskWorkspace = (await store<Workspace[]>(page, 'workspaces')).find(
    ({ owner }) => owner && 'task' in owner && owner.task === taskId,
  )!;
  const resize = async (width: number) => {
    await page.setViewportSize({ width, height: 600 });
    await settled(page);
    return expectFits(page, `at ${width}px`);
  };
  await step('focus follows Tasks controls between the bar and the page', async () => {
    await page.goto(`${url}/tasks/${taskId}`);
    const create = bar(page).getByRole('button', { name: 'New task', exact: true });
    const filter = page.locator('[data-page-filter] input:visible');
    const list = page.getByRole('radiogroup', { name: 'Tasks layout' }).getByRole('radio', { name: 'List' });
    await filter.waitFor();
    await settled(page);
    for (const control of [create, filter, list]) {
      await control.focus();
      if (control === filter) {
        await filter.fill('Unified');
        await filter.evaluate((input: HTMLInputElement) => input.setSelectionRange(1, 4, 'backward'));
      }
      for (const width of [1024, 768, 1440]) {
        await resize(width);
        assert(await control.evaluate((el) => el === document.activeElement), `lost ${control} at ${width}px`);
        if (control === create && width === 768) {
          await checkFocusRing(create, 'narrow-actions');
        }
        if (control === filter) {
          assert.deepEqual(await filter.evaluate((input: HTMLInputElement) => [
            !!input.closest('[data-location-actions]'), input.value, input.selectionStart, input.selectionEnd,
            input.selectionDirection,
          ]), [false, 'Unified', 1, 4, 'backward']);
        }
      }
    }
  });

  await step('compact Timeline detail keeps filter and layout focus across resizes', async () => {
    await page.evaluate(() => sessionStorage.setItem('oodi.tasks.layout', 'timeline'));
    await page.setViewportSize({ width: 768, height: 800 });
    await page.goto(`${url}/tasks/${taskId}`);
    await page.locator('[data-page-section="detail"] [data-page-filter] input').waitFor();
    await page.locator('[data-page-action="tasks-back"]').getByText('Timeline').waitFor();
    await page.locator('[data-pages-view]').focus();
    await page.keyboard.press('/');
    const field = page.locator('[data-page-section="detail"] [data-page-filter] input:focus');
    await field.waitFor();
    await settled(page);
    await expectPageHints(page, ['tab: next control'], ['tab: results']);
    await field.fill('zzz');
    await field.evaluate((input: HTMLInputElement) => input.setSelectionRange(0, 2, 'backward'));
    for (const target of [1440, 768]) {
      await page.setViewportSize({ width: target, height: 800 });
      await settled(page);
      const active = page.locator('[data-page-filter] input:focus');
      assert.deepEqual(await active.evaluate((input: HTMLInputElement) => [
        !!input.closest('[data-location-actions]'), input.value, input.selectionStart, input.selectionEnd,
        input.selectionDirection,
      ]), [false, 'zzz', 0, 2, 'backward']);
    }
    await expectPageHints(page, ['tab: next control'], ['tab: results']);
    await page.keyboard.press('Escape');
    // The shorter heading normally leaves room for both actions at desktop widths.
    const constraint = await page.addStyleTag({
      content: '@media (max-width: 800px) { [data-location-bar="page"] { max-width: 176px } }',
    });
    const timeline = page.getByRole('radio', { name: 'Timeline', exact: true });
    await page.locator('[data-pages-view] [data-page-action="tasks-layout"]').waitFor();
    await timeline.focus();
    for (const target of [1440, 768]) {
      await page.setViewportSize({ width: target, height: 800 });
      await settled(page);
      assert(await timeline.evaluate((el) => el === document.activeElement));
      assert.equal(await timeline.evaluate((el) => !!el.closest('[data-location-actions]')), target === 1440);
    }
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    await page.locator('[data-task-list]').waitFor();
    await constraint.evaluate((el) => el.remove());
    await settled(page);
    assert(await focusMatches(page, '[data-pages-view]'));
    await page.keyboard.press('/');
    await page.locator('[data-task-list] [data-page-filter] input:focus').waitFor();
    await page.keyboard.press('Escape');
    await resize(1440);
  });

  await step('direct detail URLs keep their lists visible at desktop widths', async () => {
    for (const [kind, id] of [['epic', epicId], ['task', taskId], ['workspace', taskWorkspace.id]] as const) {
      await page.goto(`${url}/${kind}s/${id}`);
      const list = page.locator('[data-page-section="list"]');
      const row = list.locator(`[data-${kind}-row="${id}"]`);
      await row.waitFor();
      for (const width of [1440, 1024, 800, 768]) {
        await resize(width);
        assert(await row.isVisible());
        const rect = (await list.boundingBox())!;
        assert(rect.width > 0 && rect.x >= 0 && rect.x + rect.width <= width);
      }
    }
  });

  const tools = bar(page).getByRole('button', { name: 'Tools', exact: true });
  await step('Tools keeps focus and its menu through pane titles and small resizes', async () => {
    await page.goto(`${url}${taskWindow}`);
    const shell = taskWorkspace.shell_pane!;
    await page.locator(`[data-pane-id="${shell}"] [data-pane-terminal]`).click();
    const setTitle = async (title: string) => {
      await rest('POST', `/api/panes/${shell}/input`, { text: `printf '\\033]2;${title}\\007'`, keys: ['Enter'] });
      await poll(async () => (await sessions(page)).some((s) =>
        s.windows.some((w) => w.panes.some((pane) => pane.id === shell && pane.title === title))));
      await settled(page);
    };
    await resize(768);
    await page.mouse.move(0, 0);
    await tools.focus();
    const button = await tools.elementHandle();
    assert(button);
    await setTitle('a-long-running-command-with-progress');
    const focused = () => button.evaluate((el) => el === document.activeElement);
    assert(await focused(), 'title change dropped Tools focus');
    await resize(772);
    assert(await focused(), 'resize dropped Tools focus');
    await tools.press('Enter');
    const menu = page.locator('[role="menu"]:focus-within');
    await menu.waitFor();
    await setTitle('another-long-title-with-progress');
    assert.equal(await menu.count(), 1, 'title change closed Tools');
    await resize(768);
    assert.equal(await menu.count(), 1, 'resize closed Tools');
    await escapeMenu(page.getByRole('menu'));
    await poll(focused, { message: 'Escape did not return to the same Tools button' });
    for (const width of [1024, 840, 800, 768]) {
      const at = await resize(width);
      assert.equal(at.ids.length, 3);
    }
    await setTitle('acme-api-task-1');
  });

  await step('clearing a tab dot or zoom mark restores the full tools', async () => {
    await resize(1440);
    await page.goto(`${url}/s/alpha/w/dev`);
    await windowTabs(page).waitFor();
    const session_id = alpha.id;
    await command(page, { type: 'rename_window', session_id, name: 'developer-console-with-long-output' });
    await page.evaluate(() => document.fonts.ready);
    const spare = await bar(page).locator('[data-location-start]').evaluate((el) =>
      el.getBoundingClientRect().width - el.firstElementChild!.getBoundingClientRect().width,
    );
    // Give the full toolbar two spare pixels, regardless of the platform font.
    const edge = Math.ceil(1440 - spare) + 2;
    await resize(edge);
    const pane_id = alpha.windows[0].panes[0].id;
    const status = `/api/panes/${alpha.windows[1].panes[0].id}/agent-status`;
    assert.equal(await tools.count(), 0);
    const files = bar(page).getByRole('button', { name: 'File browser', exact: true });
    await files.focus();
    await rest('POST', status, { agent: 'claude', state: 'blocked' });
    await windowTabs(page).getByRole('img', { name: 'Agent blocked' }).waitFor();
    await settled(page);
    assert.equal(await tools.count(), 1);
    assert(await tools.evaluate((el) => el === document.activeElement), 'focus missed Tools');
    await rest('DELETE', status);
    await windowTabs(page).getByRole('img', { name: 'Agent blocked' }).waitFor({ state: 'hidden' });
    await settled(page);
    assert.equal(await tools.count(), 0, 'Tools stayed compact after the dot cleared');
    assert(await files.evaluate((el) => el === document.activeElement), 'focus missed File browser');
    for (const zoomed of [true, false]) {
      await command(page, { type: 'zoom_pane', session_id, pane_id });
      assert.equal(await tools.count(), zoomed ? 1 : 0, `wrong fit with zoom ${zoomed}`);
    }
    await command(page, { type: 'rename_window', session_id, name: 'dev' });
  });

  await step('the bar keeps one line: many tabs, long names, either nav, and the prefix', async () => {
    for (let i = 0; i < 6; i++) {
      if (i === 4) {
        await resize(1440);
        await page.goto(`${url}/s/alpha/w/dev`);
        await page.locator('[data-pane-id]:visible').nth(1).waitFor();
        await checkPaneFocus(6);
      }
      await command(page, { type: 'create_window', session_id: alpha.id });
      await command(page, { type: 'rename_window', session_id: alpha.id, name: `a-window-with-a-long-name-${i}` });
    }
    const proj = (await sessions(page)).find((s) => s.windows.some((w) => w.id === ws.window_id))!;
    const win = proj.windows.find((w) => w.id === ws.window_id)!;
    const paths = ['/tasks', `/tasks/${taskId}`, taskWindow, '/s/alpha/w/dev', `/s/${proj.name}/w/${win.name}`];
    for (const expanded of [false, true]) {
      await command(page, { type: 'update_config', update: { appearance: expanded ? 'light' : 'dark' } });
      await page.evaluate((expanded) => localStorage.setItem('oodi-nav-collapsed', String(!expanded)), expanded);
      for (const [i, path] of paths.entries()) {
        // Only a load reads the nav's saved state. Other steps load these pages.
        if (i === 0) await page.goto(`${url}${path}`);
        else {
          await page.evaluate(async (path) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            const state = useStore.getState();
            const pane = (state.allSessions as SessionSnapshot[])
              .flatMap((s) => s.windows.map((w) => ({ route: `/s/${s.name}/w/${w.name}`, pane: w.panes[0].id })))
              .find(({ route }) => route === path)?.pane;
            if (pane) state.navigateToPane(pane);
            else state.navigateFn(path);
          }, path);
          await page.waitForURL(`${url}${path}`);
        }
        await bar(page).waitFor();
        await page.locator(expanded ? 'nav.btm-side-nav:not(.btm-side-nav-collapsed)' : 'nav.btm-side-nav-collapsed').waitFor();
        for (const width of [768, 800, 1024, 1280, 1440]) {
          const where = `on ${path} at ${width}px, nav ${expanded ? 'expanded' : 'collapsed'}`;
          await page.setViewportSize({ width, height: 800 });
          await settled(page);
          if (path === '/tasks' && (width === 1440 || width === 768)) {
            await checkTaskControls(page);
            await page.locator('[data-pages-view]').focus();
            await settled(page);
          }
          const before = await expectFits(page, where);
          if (path === taskWindow) {
            await locationNav(page).getByRole('link', { name: epicTitle }).waitFor();
            await locationNav(page).getByRole('link', { name: `T${taskId} ${taskTitle}`, exact: true }).waitFor();
            assert.equal(before.ids.length, 3);
          } else if (path === `/tasks/${taskId}` && expanded) {
            const filter = page.locator('[data-page-filter] input:visible');
            await filter.waitFor();
            assert.equal(await filter.evaluate((el) => !!el.closest('[data-task-list]')), true, where);
            await expectPage(page, 'Tasks');
          } else if (path === `/s/${proj.name}/w/${win.name}`) {
            await locationNav(page).getByRole('link', { name: workspaceTitle }).waitFor();
          } else if (path === '/s/alpha/w/dev') {
            assert.equal(await windowTabs(page).getByRole('button', { name: /a-window-with-a-long-name/ }).count(), 6);
            await tools.waitFor();
          }
          await page.keyboard.press('Control+a');
          await poll(() => store<boolean>(page, 'prefixActive'), { message: `no prefix ${where}` });
          const mark = page.locator('[data-location-bar]').getByRole('img', { name: /^(Ctrl|Control)\+a$/ });
          assert.equal(await mark.innerText(), '^a');
          assert.equal(await page.locator('nav.btm-side-nav-collapsed kbd').count(), 0);
          const during = await expectFits(page, `with the prefix ${where}`);
          assert.deepEqual(during, before, `the prefix resized the bar ${where}`);
          await page.keyboard.press('Escape');
          await poll(async () => !(await store<boolean>(page, 'prefixActive')), { message: `prefix stuck ${where}` });
        }
      }
    }
    await page.evaluate(() => localStorage.removeItem('oodi-nav-collapsed'));
  });

  await step('tabs scroll before the session name shortens beside three whole links', async () => {
    const name = 'customer-onboarding-dashboard-experiments';
    const session_id = taskWorkspace.session_id!;
    await command(page, { type: 'rename_session', session_id, name });
    await page.evaluate(() => localStorage.setItem('oodi-nav-collapsed', 'false'));
    await page.setViewportSize({ width: 1280, height: 900 });
    const session = (await named(page, name))!;
    const win = session.windows.find((w) => w.id === taskWorkspace.window_id)!;
    await page.goto(`${url}/s/${name}/w/${win.name}`);
    await page.getByRole('button', { name: 'Collapse sidebar' }).waitFor();
    await links(page).last().waitFor();
    await page.evaluate(() => document.fonts.ready);
    const wide = await resize(1280);
    const label = bar(page).locator('[data-session-name]');
    const full = (await label.boundingBox())!.width;
    assert(await label.evaluate((el) => el.scrollWidth <= el.clientWidth));
    const checkTab = async (selector: string) => {
      const visible = await windowTabs(page).locator(selector).evaluate((tab) => {
        const rect = tab.getBoundingClientRect();
        // The tab's number must be clear of both scroll arrows.
        return tab.contains(document.elementFromPoint(rect.left + 20, rect.top + rect.height / 2));
      });
      assert(visible, `window tab hidden after fitting: ${selector}`);
    };
    const at = await resize(768);
    await tools.waitFor();
    // An agent's state changes with the same widths. The strip is at its end, then where the user scrolled it.
    const strip = windowTabs(page).locator('> div').first();
    const others = session.windows.filter((w) => w.id !== win.id);
    const report = async (state: string) => {
      await rest('POST', `/api/panes/${others[0].panes[0].id}/agent-status`, { agent: 'claude', state });
      await windowTabs(page)
        .locator(`[data-tab-value="${others[0].id}"] [aria-label="Agent ${state}"]`)
        .waitFor({ state: 'attached' });
      await settled(page);
    };
    await report('working');
    await checkTab('[aria-current="true"]');
    await strip.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    await settled(page);
    const end = await strip.evaluate((el) => el.scrollLeft);
    assert(end > 0);
    await report('done');
    assert.equal(await strip.evaluate((el) => el.scrollLeft), end, 'a state change scrolled the windows');
    await rest('DELETE', `/api/panes/${others[0].panes[0].id}/agent-status`);
    await settled(page);
    assert.deepEqual(at.ids, wide.ids);
    assert((await label.boundingBox())!.width < full);
    assert.equal((await windowTabs(page).boundingBox())!.width, 112);
    await shot(page, 'tight');
    await checkTab('[aria-current="true"]');
    await windowTabs(page).locator('[aria-current="true"]').focus();
    await page.keyboard.press('Home');
    await settled(page);
    await checkTab('button:focus');
    await page.keyboard.press('Tab');
    await settled(page);
    assert.equal(await windowTabs(page).locator(':focus').count(), 0);
    await checkTab('[aria-current="true"]');
    await windowTabs(page).locator('[aria-current="true"]').focus();
    await page.keyboard.press('ArrowLeft');
    await settled(page);
    await checkTab('button:focus');
    for (const width of [1280, 768]) {
      await resize(width);
      await checkTab('button:focus');
    }
    await page.keyboard.press('Enter');
    await page.waitForURL(url + '/s/' + name + '/w/' + session.windows[session.windows.indexOf(win) - 1].name);
    await expectFits(page, 'after selecting a tab by keyboard');
  });

  await step('a task outside an epic and a planner link only to their own pages', async () => {
    const task = await rest('POST', '/api/tasks', {
      title: 'Independent', body: '', repo, implementer: { cli: 'claude' }, draft: true,
    });
    await rest('POST', `/api/tasks/${task.id}/action`, { type: 'start' });
    await rest('POST', `/api/epics/${epicId}/action`, { type: 'start_planner', agent: 'claude', repo });
    for (const kind of ['task', 'epic'] as const) {
      const id = kind === 'task' ? task.id : epicId;
      const workspace = await poll(async () => (await store<Workspace[]>(page, 'workspaces')).find(
        ({ owner, window_id }) => window_id && owner && (kind === 'task' ?
          'task' in owner && owner.task === id : 'epic' in owner && owner.epic === id),
      ), { timeout: 30_000, message: `no ${kind} window` });
      const session = (await sessions(page)).find((s) => s.id === workspace!.session_id)!;
      const win = session.windows.find((w) => w.id === workspace!.window_id)!;
      await page.goto(`${url}/s/${session.name}/w/${win.name}`);
      await expectWindow(page, session.name, [`${kind === 'task' ? 'T' : 'E'}${id}`, `W${workspace!.id}`]);
      await links(page).first().click();
      await page.waitForURL(`${url}/${kind}s/${id}`);
    }
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
