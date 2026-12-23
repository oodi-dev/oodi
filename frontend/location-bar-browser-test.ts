/** The location bar: trails, step menus, window tabs, page actions, keys, and narrow widths. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright';
import { command, expectPageHints, focusMatches, hasFocus, isPagePath, launchBrowser, poll, settled, step, waitForAsync, writeConfig } from './browser-test-utils';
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
const trail = (page: Page) => page.getByRole('navigation', { name: 'Location' });
const windowTabs = (page: Page) => trail(page).getByRole('group', { name: 'Windows' });
/** Each crumb's text, tabs as `[tabs]`, a pane by its number (its title is its cwd's). */
const crumbs = (page: Page) =>
  trail(page).evaluate((nav) =>
    !nav.querySelector('ol')
      ? [nav.querySelector('[data-page-title]')?.textContent?.trim() ?? '']
      : [...nav.querySelectorAll('li')].map((li) =>
        li.hasAttribute('data-location-tabs')
          ? '[tabs]'
          : li.getAttribute('data-location-crumb')?.startsWith('pane:')
            ? (li.querySelector('button .btm-mono')?.textContent ?? '')
            : (li.querySelector('a, button, [aria-current]')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        ),
  );
const expectCrumbs = async (page: Page, want: string[]) => {
  let last: string[] = [];
  await poll(async () => JSON.stringify((last = await crumbs(page))) === JSON.stringify(want), {
    message: () => `crumbs were ${JSON.stringify(last)}, not ${JSON.stringify(want)}`,
  });
};
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
};
const openMenu = async (page: Page, crumb: string) => {
  await trail(page).locator(`[data-location-crumb="${crumb}"] button`).click();
  const menu = page.getByRole('menu');
  await menu.waitFor();
  return menu;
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
/** The bar's height, and how its trail sits: on one line, inside the trail, clear of the tools or actions. */
const layout = (page: Page) =>
  bar(page).evaluate((bar) => {
    const nav = bar.querySelector('nav')!;
    const box = nav.getBoundingClientRect();
    const items = [...nav.querySelectorAll('ol > li')].map((li) => li.getBoundingClientRect());
    const endEl = bar.querySelector('[role="toolbar"], [data-location-actions]')!;
    const end = endEl.getBoundingClientRect();
    // Astryx mounts open menus and tooltips here too, outside the row.
    const parts = [...endEl.children]
      .filter((child) => !child.hasAttribute('popover'))
      .map((child) => child.getBoundingClientRect())
      .filter((part) => part.width > 0);
    return {
      gap: Math.round(end.left - (items.at(-1)?.right ?? box.right)),
      widths: [...nav.querySelectorAll('[data-crumb-title]')].map((el) => {
        const rect = el.getBoundingClientRect();
        return rect.height > 1 ? Math.round(rect.width) : 0;
      }),
      height: bar.getBoundingClientRect().height,
      header: bar.parentElement!.getBoundingClientRect().height,
      oneLine: items.every((item) => Math.abs(item.top + item.height / 2 - (box.top + box.height / 2)) < 2),
      page: endEl.hasAttribute('data-location-actions'),
      inside: items.every((item) => item.right <= box.right + 1),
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
  await step('a plain session: session, window tabs, pane; no status bar', async () => {
    await command(page, { type: 'create_session', name: 'alpha' });
    alpha = (await named(page, 'alpha'))!;
    // Each renames the active window: the new one is.
    await command(page, { type: 'rename_window', session_id: alpha.id, name: 'dev' });
    await command(page, { type: 'create_window', session_id: alpha.id });
    await command(page, { type: 'rename_window', session_id: alpha.id, name: 'logs' });
    alpha = (await named(page, 'alpha'))!;
    await page.goto(`${url}/s/alpha/w/dev`);
    await settled(page);
    await expectCrumbs(page, ['alpha', '[tabs]', '.0']);
    const tabs = windowTabs(page).getByRole('button');
    assert.deepEqual(await tabs.allInnerTexts(), ['0 · dev', '1 · logs']);
    assert.equal(await windowTabs(page).locator('[aria-current="true"]').innerText(), '0 · dev');
    // The tools moved up; nothing below the panes.
    const tools = bar(page).getByRole('toolbar', { name: 'Terminal controls' });
    const files = tools.getByRole('button', { name: 'File browser' });
    await files.waitFor();
    assert.equal(await page.locator('.astryx-layout-footer').count(), 0);
    // As tall as the status bar was, so the panes keep their room.
    const at = await layout(page);
    assert(at.height <= 28 && at.header <= 29, `the bar is too tall: ${JSON.stringify(at)}`);
    await shot(page, 'plain');
    await checkFocusRing(trail(page).locator('[data-location-crumb^="pane:"] button'), 'pane-focus');
    await checkFocusRing(tabs.first(), 'tab-focus');
    await checkFocusRing(files, 'tool-focus');
  });

  await step('a window tab switches windows', async () => {
    await windowTabs(page).getByRole('button', { name: /logs/ }).click();
    await page.waitForURL(/\/s\/alpha\/w\/logs$/);
    await expectCrumbs(page, ['alpha', '[tabs]', '.0']);
    // Both windows' underlines clear the active pane's line, which stays along the pane's top.
    for (const name of [/dev/, /logs/]) {
      const tab = windowTabs(page).getByRole('button', { name });
      await tab.click();
      await poll(async () => (await tab.getAttribute('aria-current')) === 'true');
      await settled(page);
      const underline = (await tab.locator('.astryx-tab-indicator').boundingBox())!;
      const button = (await tab.boundingBox())!;
      const line = (await page.locator('[data-pane-line]:visible').boundingBox())!;
      const pane = (await page.locator('[data-pane-id]:visible').boundingBox())!;
      const at = JSON.stringify({ underline, button, line, pane });
      assert.deepEqual([line.y, line.width, line.height], [pane.y, pane.width, 2], at);
      assert.equal(underline.height, 2, at);
      // 3px above Astryx's place, 1px below the tab.
      assert.equal(underline.y + underline.height, button.y + button.height - 2, at);
      assert(line.y - underline.y - underline.height >= 3, `the underline meets the pane's line: ${at}`);
    }
    await shot(page, 'tab-underline');
  });

  await step('the session menu lists sessions, with All sessions', async () => {
    const menu = await openMenu(page, `session:${alpha.id}`);
    await shot(page, 'session-menu');
    assert.equal(await menu.locator('kbd').count(), 0);
    const items = await menu.getByRole('menuitemradio').allInnerTexts();
    assert(items.some((text) => text.includes('alpha')), items.join('|'));
    assert.equal(await menu.getByRole('menuitemradio', { checked: true }).innerText().then((t) => t.split('\n')[0]), 'alpha');
    await menu.getByRole('menuitem', { name: /All sessions/ }).click();
    const goTo = page.getByRole('dialog', { name: 'Go to' });
    const input = goTo.getByRole('combobox');
    await input.waitFor();
    assert.equal(await input.inputValue(), 's ');
    await goTo.locator(`[data-go-to-row="session:${alpha.id}"]`).waitFor();
    await page.keyboard.press('Escape');
    await goTo.waitFor({ state: 'hidden' });
  });

  await step("the pane's menu lists the window's panes; prefix > opens it, and picking one selects it", async () => {
    await page.goto(`${url}/s/alpha/w/dev`);
    await expectCrumbs(page, ['alpha', '[tabs]', '.0']);
    alpha = (await named(page, 'alpha'))!;
    const dev = alpha.windows.find((w) => w.name === 'dev')!;
    await command(page, { type: 'split', session_id: alpha.id, pane_id: dev.panes[0].id, direction: 'v' });
    await poll(async () => (await crumbs(page)).at(-1) === '.1', { message: 'the split pane never showed' });
    await page.locator('[data-pane-id]').first().click();
    await poll(async () => (await crumbs(page)).at(-1) === '.0', { message: 'the first pane never showed' });
    await prefix(page, '>');
    const menu = page.getByRole('menu');
    await menu.waitFor();
    await menu.getByRole('group', { name: ':dev · panes' }).first().waitFor();
    assert.equal(await menu.getByRole('menuitemradio').count(), 2);
    await shot(page, 'pane-menu');
    assert.equal(await menu.getByText('Up a level').count(), 0);
    await page.locator('[role="menu"]:focus-within').waitFor();
    await prefix(page, '>');
    await settled(page);
    assert.equal(await page.locator('[role="menu"]:focus-within').count(), 1, 'repeating > keeps the menu open and focused');
    await menu.getByRole('menuitemradio').nth(1).click();
    await poll(async () => (await crumbs(page)).at(-1) === '.1', { message: 'picking a pane never selected it' });
    assert.match(new URL(page.url()).pathname, /^\/s\/alpha\/w\/dev$/);
  });

  await step('parent stays in a plain window', async () => {
    await page.locator('[data-pane-id]').first().click();
    await prefix(page, 'Backspace');
    await settled(page);
    assert.equal(new URL(page.url()).pathname, '/s/alpha/w/dev');
    await expectCrumbs(page, ['alpha', '[tabs]', '.0']);
  });

  let ws!: Workspace;
  await step('a workspace window: its step, then the pane', async () => {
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
    await expectCrumbs(page, [`W${ws.id}${workspaceTitle} ${proj.name}:${win.name}`, '.0']);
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
    await trail(page).locator(`[data-location-crumb="workspace:${ws.id}"]`).waitFor();
    for (const [from, to] of [
      [ws, ws2],
      [ws2, ws],
    ]) {
      const menu = await openMenu(page, `workspace:${from.id}`);
      const item = menu.getByRole('menuitemradio').filter({ hasText: `W${to.id}` });
      const session = await proj();
      const target = session.windows.find((w) => w.id === to.window_id)!;
      await item.getByText(to.title, { exact: true }).waitFor();
      await item.getByText(`${session.name}:${target.name}`, { exact: true }).waitFor();
      await item.click();
      await page.waitForURL(new RegExp(`/workspaces/${to.id}$`));
      await settled(page);
      assert.equal(await activeId(), before, `browsing W${to.id}'s page switched windows`);
    }
    // From a workspace's window, another's opens its window.
    const session = await proj();
    const win = session.windows.find((w) => w.id === ws.window_id)!;
    await page.goto(`${url}/s/${session.name}/w/${win.name}`);
    const menu = await openMenu(page, `workspace:${ws.id}`);
    await menu.getByRole('menuitemradio').filter({ hasText: `W${ws2.id}` }).click();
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
    await trail(page).locator(`[data-location-crumb="session:${alpha.id}"]`).waitFor();
    await page.locator('[data-pane-id]').first().click();
    await prefix(page, 'w');
    await poll(() => store<boolean>(page, 'recentWindowsOpen'), { message: 'Recent windows never opened' });
    const proj = (await sessions(page)).find((s) => s.windows.some((w) => w.id === ws.window_id))!;
    const menu = await openMenu(page, `session:${alpha.id}`);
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

  const taskId = await step('pages: the page, then its item; actions in the bar', async () => {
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
    await expectCrumbs(page, ['Epics']);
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
    await expectCrumbs(page, ['Epics', `E${epic.id}${epicTitle}`]);
    await checkHeader();
    await shot(page, 'epic');
    // A missing epic keeps New epic.
    await page.goto(`${url}/epics/999`);
    await page.locator('[data-epic-missing]').waitFor();
    await checkHeader();
    await page.goto(`${url}/tasks/${frame.id}`);
    await expectCrumbs(page, ['Tasks', `E${epic.id}${epicTitle}`, `T${frame.id}${taskTitle}`]);
    await bar(page).getByRole('button', { name: 'New task' }).waitFor();
    await shot(page, 'task');
    const tasks = trail(page).getByRole('link', { name: 'Tasks' });
    assert.equal(await tasks.getAttribute('href'), '/tasks');
    assert.equal(await tasks.getAttribute('aria-haspopup'), null);
    await checkFocusRing(tasks, 'page-link-focus');
    await checkFocusRing(trail(page).locator(`[data-location-crumb="task:${frame.id}"] button`), 'task-focus');
    const filter = page.locator('[data-page-filter] input');
    await filter.fill('Unified');
    await tasks.press('Enter');
    await page.waitForURL(/\/tasks$/);
    await expectCrumbs(page, ['Tasks']);
    assert.equal(await filter.inputValue(), 'Unified');
    await page.goBack();
    await page.waitForURL(new RegExp(`/tasks/${frame.id}$`));
    await filter.fill('');
    const ancestor = await openMenu(page, `epic:${epic.id}`);
    await ancestor.getByRole('menuitem', { name: 'Open Tasks' }).waitFor();
    assert.equal(await ancestor.locator('kbd').count(), 0);
    await escapeMenu(ancestor);
    await page.locator('[data-pages-view]').focus();
    await prefix(page, '>');
    const menu = page.getByRole('menu');
    await menu.getByRole('menuitem', { name: /Open the epic/ }).locator('kbd').last().waitFor();
    await shot(page, 'task-menu');
    assert.deepEqual(
      (await menu.getByRole('menuitemradio').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')),
      [`T${frame.id} ${taskTitle} Draft`, `T${frame.id + 1} Location bar Draft`],
    );
    await menu.getByRole('menuitemradio', { name: /Location bar/ }).click();
    await page.waitForURL(new RegExp(`/tasks/${frame.id + 1}$`));
    // Up a level by key: the epic, then the page.
    await page.locator('[data-pages-view]').focus();
    await prefix(page, 'Backspace');
    await page.waitForURL(new RegExp(`/epics/${epic.id}$`));
    await prefix(page, 'Backspace');
    await page.waitForURL(/\/epics$/);
    assert(isPagePath(new URL(page.url()).pathname));
    return frame.id;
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
    assert.equal(await page.locator('.astryx-layout-footer').count(), 1);
    // Only the location bar raises the underline.
    const indicator = page.locator('.astryx-layout-footer [aria-current="true"] .astryx-tab-indicator');
    assert.equal(await indicator.evaluate((el) => getComputedStyle(el).translate), 'none');
    await shot(page, 'narrow');
    await page.locator('[data-pane-id]:visible').first().click();
    const focused = await page.evaluateHandle(() => document.activeElement);
    await prefix(page, '>');
    await page.locator('[data-btm-toast]').getByText('No location menu here').waitFor();
    assert(await focused.evaluate((el) => el === document.activeElement));
    await prefix(page, 'Backspace');
    await settled(page);
    assert.equal(new URL(page.url()).pathname, '/s/alpha/w/dev');
    assert(await focused.evaluate((el) => el === document.activeElement));
    await page.setViewportSize({ width: 800, height: 800 });
    await bar(page).waitFor();
    await shot(page, 'medium');
  });

  const taskWindow = await step('the last menu in a task window goes up to its task', async () => {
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
    await trail(page).locator('[data-location-crumb^="pane:"]').waitFor();
    await settled(page);
    // The terminal takes focus once loaded, even from an open menu.
    await page.locator('[data-pane-id] textarea[aria-label="Terminal"]:focus').waitFor();
    await page.locator('[data-nav-page="sessions"][aria-current="page"]').click();
    await settled(page);
    assert.equal(new URL(page.url()).pathname, pathToWindow);
    const task = await openMenu(page, `task:${taskId}`);
    await task.getByRole('menuitem', { name: /Open the epic/ }).waitFor();
    assert.equal(await task.locator('kbd').count(), 0);
    await escapeMenu(task);
    await page.locator('[data-pane-id]:visible').first().click();
    await prefix(page, '>');
    const menu = page.getByRole('menu');
    await menu.getByRole('menuitem', { name: /Open the task/ }).locator('kbd').last().waitFor();
    await escapeMenu(menu);
    await prefix(page, 'Backspace');
    await page.waitForURL(new RegExp(`/tasks/${taskId}$`));
    return pathToWindow;
  });

  await step('task titles recover after resizing and toggling the sidebar', async () => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.evaluate(() => localStorage.setItem('oodi-nav-collapsed', 'false'));
    await page.goto(`${url}${taskWindow}`);
    const nav = page.locator('nav.btm-side-nav');
    const collapse = nav.getByRole('button', { name: 'Collapse sidebar' });
    await collapse.waitFor();
    const task = trail(page).locator(`[data-location-crumb="task:${taskId}"]`).getByRole('button', { name: taskTitle });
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
    assert((await layout(page)).widths[1] > initial.widths[1]);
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
      assert(at.widths[1] >= 64, JSON.stringify({ width, at }));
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
          assert.equal((await create.boundingBox())!.width, 28);
          await checkFocusRing(create, 'compact-actions');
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
    const timeline = page.getByRole('radio', { name: 'Timeline', exact: true });
    await timeline.focus();
    for (const target of [1440, 768]) {
      await page.setViewportSize({ width: target, height: 800 });
      await settled(page);
      assert(await timeline.evaluate((el) => el === document.activeElement));
      assert.equal(await timeline.evaluate((el) => !!el.closest('[data-location-actions]')), target === 1440);
    }
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    await page.locator('[data-task-list]').waitFor();
    await settled(page);
    assert(await focusMatches(page, '[data-pages-view]'));
    await page.keyboard.press('/');
    await page.locator('[data-task-list] [data-page-filter] input:focus').waitFor();
    await page.keyboard.press('Escape');
    await resize(1440);
  });

  await step('compact actions before dropping the last ancestor title', async () => {
    const session = (await sessions(page)).find((s) => s.id === ws.session_id)!;
    const win = session.windows.find((w) => w.id === ws.window_id)!;
    await page.goto(`${url}/s/${session.name}/w/${win.name}`);
    await trail(page).locator('[data-crumb-title="workspace"]').waitFor();
    for (const width of [900, 848, 832, 816, 800, 784, 768]) {
      const at = await resize(width);
      assert(at.widths[0] >= 64, `lost workspace at ${width}px: ${JSON.stringify(at)}`);
    }
    await page.goto(`${url}/workspaces/${taskWorkspace.id}`);
    await trail(page).locator('[data-crumb-title="task"]').waitFor();
    for (const width of [920, 888, 864, 840, 816, 768]) {
      const at = await resize(width);
      assert(at.widths[1] >= 64, `lost task on detail at ${width}px: ${JSON.stringify(at)}`);
    }
  });

  const tools = bar(page).getByRole('button', { name: 'Tools', exact: true });
  await step('Tools keeps focus and its menu through pane titles and small resizes', async () => {
    await page.goto(`${url}${taskWindow}`);
    const shell = taskWorkspace.shell_pane!;
    await page.locator(`[data-pane-id="${shell}"] [data-pane-terminal]`).click();
    const setTitle = async (title: string) => {
      await rest('POST', `/api/panes/${shell}/input`, { text: `printf '\\033]2;${title}\\007'`, keys: ['Enter'] });
      await trail(page).locator('[data-crumb-title="pane"]').filter({ hasText: title }).waitFor();
      await settled(page);
    };
    await resize(900);
    await page.mouse.move(0, 0);
    await tools.focus();
    const button = await tools.elementHandle();
    assert(button);
    await setTitle('a-long-running-command-with-progress');
    const focused = () => button.evaluate((el) => el === document.activeElement);
    assert(await focused(), 'title change dropped Tools focus');
    await resize(904);
    assert(await focused(), 'resize dropped Tools focus');
    await tools.press('Enter');
    const menu = page.locator('[role="menu"]:focus-within');
    await menu.waitFor();
    await setTitle('another-long-title-with-progress');
    assert.equal(await menu.count(), 1, 'title change closed Tools');
    await resize(900);
    assert.equal(await menu.count(), 1, 'resize closed Tools');
    await escapeMenu(page.getByRole('menu'));
    await poll(focused, { message: 'Escape did not return to the same Tools button' });
    for (const width of [1024, 840, 800, 768]) {
      const at = await resize(width);
      assert(at.widths[1] >= 64 && at.widths[3] >= 96, JSON.stringify({ width, at }));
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
    const spare = await trail(page).evaluate((el) =>
      el.getBoundingClientRect().width - el.querySelector('ol')!.getBoundingClientRect().width,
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
            const [epic, task, workspace, pane] = before.widths;
            assert(pane >= 96 && task >= 64, where);
            if (width >= 1280) assert(epic > 0 && task >= 96 && workspace > 0, where);
            if (expanded || !epic || !workspace) assert(before.gap < 120, where);
            assert(!epic || workspace, where);
            await trail(page).getByRole('button', { name: new RegExp(epicTitle) }).waitFor();
            await trail(page).locator(`[data-location-crumb="task:${taskId}"]`).getByRole('button', { name: taskTitle }).waitFor();
          } else if (path === `/tasks/${taskId}` && expanded) {
            const filter = page.locator('[data-page-filter] input:visible');
            await filter.waitFor();
            assert.equal(await filter.evaluate((el) => !!el.closest('[data-task-list]')), true, where);
            if (width === 1280) assert(before.widths[0] >= 64, where);
          } else if (path === `/s/${proj.name}/w/${win.name}`) {
            await trail(page).getByRole('button', { name: workspaceTitle }).waitFor();
            await trail(page).getByRole('button', { name: /\.0/ }).waitFor();
          } else if (path === '/s/alpha/w/dev') {
            assert.equal(await windowTabs(page).getByRole('button', { name: /a-window-with-a-long-name/ }).count(), 6);
            assert(before.gap < 80, where);
          }
          await page.keyboard.press('Control+a');
          await poll(() => store<boolean>(page, 'prefixActive'), { message: `no prefix ${where}` });
          const during = await expectFits(page, `with the prefix ${where}`);
          assert.deepEqual(during, before, `the prefix resized the bar ${where}`);
          await page.keyboard.press('Escape');
          await poll(async () => !(await store<boolean>(page, 'prefixActive')), { message: `prefix stuck ${where}` });
        }
      }
    }
    await page.evaluate(() => localStorage.removeItem('oodi-nav-collapsed'));
    // Titles above the last stay in each crumb's name.
    await page.setViewportSize({ width: 800, height: 800 });
    await page.goto(`${url}/tasks/${taskId}`);
    const epicCrumb = trail(page).locator('[data-location-crumb^="epic:"] button');
    assert((await epicCrumb.textContent())?.includes(epicTitle));
    await shot(page, 'tight');
  });

  await step('a long session and pane share the space beside scrolling tabs', async () => {
    const name = 'customer-onboarding-dashboard-experiments';
    await command(page, { type: 'rename_session', session_id: alpha.id, name });
    await page.evaluate(() => localStorage.setItem('oodi-nav-collapsed', 'false'));
    await page.setViewportSize({ width: 768, height: 900 });
    const win = (await named(page, name))!.windows.at(-1)!;
    await page.goto(`${url}/s/${name}/w/${win.name}`);
    await page.getByRole('button', { name: 'Collapse sidebar' }).waitFor();
    const setTitle = async (title: string) => {
      await rest('POST', `/api/panes/${win.panes[0].id}/input`, { text: `printf '\\033]2;${title}\\007'`, keys: ['Enter'] });
      await trail(page).getByRole('button', { name: new RegExp(title) }).waitFor();
      await settled(page);
    };
    const checkTab = async (selector: string) => {
      const visible = await windowTabs(page).locator(selector).evaluate((tab) => {
        const rect = tab.getBoundingClientRect();
        // The tab's number must be clear of both scroll arrows.
        return tab.contains(document.elementFromPoint(rect.left + 20, rect.top + rect.height / 2));
      });
      assert(visible, `window tab hidden after fitting: ${selector}`);
    };
    await setTitle('a-very-long-title-for-a-busy-session');
    const at = await expectFits(page, 'with long session, tabs and pane');
    assert(at.widths[0] >= 64 && at.widths[1] >= 96 && at.gap >= 48, JSON.stringify(at));
    await checkTab('[aria-current="true"]');
    await windowTabs(page).locator('[aria-current="true"]').focus();
    await page.keyboard.press('ArrowLeft');
    await setTitle('another-long-title-for-a-busy-session');
    await checkTab('button:focus');
    for (const width of [1280, 768]) {
      await resize(width);
      await checkTab('button:focus');
    }
    await page.keyboard.press('Enter');
    await page.waitForURL(/long-name-4$/);
    await expectFits(page, 'after selecting a tab by keyboard');
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
