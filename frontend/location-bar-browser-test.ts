/** The location bar: session menu, workspace links, windows, page actions, keys, and narrow widths. */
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
  await windowTabs(page).locator('[aria-current="true"]').waitFor();
  await poll(async () => JSON.stringify(await links(page).allInnerTexts()) === JSON.stringify(labels));
  assert.equal(await locationNav(page).locator('button[aria-haspopup]').count(), 1);
};
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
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
/** The bar's parts from the left, in px from its middle. */
const layout = (page: Page) =>
  bar(page).evaluate((bar) => {
    const outer = bar.getBoundingClientRect();
    const middle = outer.left + outer.width / 2;
    const parts = [...bar.querySelectorAll<HTMLElement>('[data-dot-part]')]
      .map((el) => {
        const { left, right, top, height } = el.getBoundingClientRect();
        return { el, left: left - middle, right: right - middle, top: top - outer.top, height };
      })
      .sort((a, b) => a.left - b.left);
    const at = (match: string) => parts.filter(({ el }) => el.matches(match)).map(({ left, right }) => [left, right]);
    return {
      height: outer.height,
      header: bar.parentElement!.getBoundingClientRect().height,
      windows: at('[aria-label="Windows"] button'),
      current: at('[aria-current="true"]')[0],
      session: at('[data-session-menu]')[0],
      links: at('a'),
      fits: parts.every(({ top, height }) => top === 0 && height === outer.height),
      apart: parts.every((part, i) => part.left >= (i ? parts[i - 1].right : -outer.width / 2) - 0.1),
      inside: parts.every(({ right }) => right <= outer.width / 2 + 0.1),
    };
  });
const expectFits = async (page: Page, where: string) => {
  let last!: Awaited<ReturnType<typeof layout>>;
  await poll(
    async () => {
      const at = (last = await layout(page));
      // The current window is in the middle, to a dot.
      const middle = !at.current || Math.abs(at.current[0] + at.current[1]) / 2 <= 3;
      return at.fits && at.apart && at.inside && middle && at.height === 39 && at.header === 40;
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
  // Inside its control, so that a bar's edge can't cut it.
  assert(ring.width > 0 && ring.extent <= Math.min(ring.above, ring.below), `${name}: ${JSON.stringify(ring)}`);
}

async function checkTaskControls(page: Page) {
  const actions = bar(page).locator('[data-location-actions]');
  const filter = page.locator('[data-page-filter]');
  assert.equal(await actions.locator('[data-page-filter]').count(), 0);
  const layout = actions.getByRole('radiogroup', { name: 'Tasks layout' });
  const create = actions.getByRole('button', { name: 'New task', exact: true });
  await expectFits(page, 'with the Tasks controls');
  // A plain + at every width.
  assert.equal((await create.boundingBox())!.width, 39);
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
  await step('plain windows have the session and the windows, without tools or a status bar', async () => {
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
    assert.equal(await page.getByRole('toolbar', { name: 'Terminal controls' }).count(), 0);
    assert.equal(await page.locator('[data-status-bar]').count(), 0);
    await expectFits(page, 'on a window');
    await shot(page, 'plain');
    // It takes the focus once it has loaded.
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Terminal');
    await checkFocusRing(trigger(page), 'session-focus');
    await checkFocusRing(tabs.first(), 'tab-focus');
  });

  await step('a window tab switches windows', async () => {
    await windowTabs(page).getByRole('button', { name: /logs/ }).click();
    await page.waitForURL(/\/s\/alpha\/w\/logs$/);
    await expectWindow(page, 'alpha', []);
    // The names trade places through the middle.
    for (const [name, side] of [['0 · dev', 1], ['1 · logs', -1]] as const) {
      const tab = windowTabs(page).getByRole('button', { name, exact: true });
      await tab.click();
      await poll(async () => (await tab.getAttribute('aria-current')) === 'true');
      await settled(page);
      const { windows, current } = await expectFits(page, `on ${name}`);
      assert.equal(windows.length, 2);
      const other = windows.find(([left]) => left !== current[0])!;
      assert.equal(Math.sign(other[0] - current[0]), side, 'window 0 is left of window 1');
    }
    await shot(page, 'windows');
  });

  const checkPaneFocus = async (count: number) => {
    assert.equal(await windowTabs(page).getByRole('button').count(), count);
    for (const scheme of ['dark', 'light'] as const) {
      await setColorScheme(page, scheme);
      const panes = await page.locator('[data-pane-id]:visible').all();
      for (const pane of panes) {
        await pane.click();
        await poll(async () => (await pane.getAttribute('data-pane-inactive')) === null);
        assert.equal(await page.locator('[data-pane-inactive]:visible').count(), panes.length - 1);
        assert.equal(await windowTabs(page).locator('[aria-current="true"]').innerText(), '0 · dev');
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
    assert.equal(await windowTabs(page).locator('[aria-current="true"]').innerText(), '0 · dev');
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
    await windowTabs(page).locator('[aria-current="true"]').waitFor();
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

  await step('ID links stay focused across resizes and sidebar changes, and only the narrowest bars drop some', async () => {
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
    const widths = (at: typeof initial) => at.links.map(([left, right]) => Math.round(right - left));
    assert.deepEqual(widths(await layout(page)), widths(initial));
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
      assert(at.links.length === 3 || (width < 1024 && at.links.length > 0), `${at.links.length} links at ${width}px`);
      assert.deepEqual(widths(at), widths(initial).slice(-at.links.length));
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
    await page.getByRole('radio', { name: 'List', exact: true }).click();
    await page.locator('[data-task-list]').waitFor();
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

  await step("a window's state and zoom stay beside its name in the middle", async () => {
    await resize(1440);
    await page.goto(`${url}/s/alpha/w/dev`);
    await windowTabs(page).locator('[aria-current="true"]').waitFor();
    const session_id = alpha.id;
    await command(page, { type: 'rename_window', session_id, name: 'developer-console-with-long-output' });
    const width = async () => {
      const { current } = await expectFits(page, 'with states');
      return Math.round(current[1] - current[0]);
    };
    const plain = await width();
    const pane_id = alpha.windows[0].panes[0].id;
    const status = `/api/panes/${alpha.windows[1].panes[0].id}/agent-status`;
    await rest('POST', status, { agent: 'claude', state: 'blocked' });
    await windowTabs(page).getByRole('img', { name: 'Agent blocked' }).waitFor();
    await width();
    await rest('DELETE', status);
    await windowTabs(page).getByRole('img', { name: 'Agent blocked' }).waitFor({ state: 'hidden' });
    for (const zoomed of [true, false]) {
      await command(page, { type: 'zoom_pane', session_id, pane_id });
      await settled(page);
      assert.equal((await width()) > plain, zoomed, `wrong width with zoom ${zoomed}`);
    }
    await command(page, { type: 'rename_window', session_id, name: 'dev' });
  });

  await step('the parts stay apart: many windows, long names, either nav, and the prefix', async () => {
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
    const marks = new Map<string, string>();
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
            await locationNav(page).getByRole('link', { name: `T${taskId} ${taskTitle}`, exact: true }).waitFor();
            if (width >= 1024) assert.equal(before.links.length, 3);
          } else if (path === `/tasks/${taskId}` && expanded) {
            const filter = page.locator('[data-page-filter] input:visible');
            await filter.waitFor();
            assert.equal(await filter.evaluate((el) => !!el.closest('[data-task-list]')), true, where);
            await expectPage(page, 'Tasks');
          } else if (path === `/s/${proj.name}/w/${win.name}`) {
            await locationNav(page).getByRole('link', { name: workspaceTitle }).waitFor();
          } else if (path === '/s/alpha/w/dev') {
            assert.equal(await windowTabs(page).getByRole('button', { name: /a-window-with-a-long-name/ }).count(), 6);
            // Two on each side, then one, then none.
            assert.equal(before.windows.length % 2, 1);
          }
          await page.keyboard.press('Control+a');
          await poll(() => store<boolean>(page, 'prefixActive'), { message: `no prefix ${where}` });
          const mark = page.locator('[data-location-bar]').getByRole('img', { name: /^Prefix, (Ctrl|Control)\+a$/ });
          const text = await mark.innerText();
          if (!path.startsWith('/s/')) assert.equal(text, '[prefix]', where);
          else {
            // The same in all windows of a session.
            const bar = `${path.split('/')[2]} ${width} ${expanded}`;
            assert(['[prefix]', '^a'].includes(text), `${text} ${where}`);
            assert.equal(text, marks.get(bar) ?? text, where);
            marks.set(bar, text);
          }
          assert.equal(await page.locator('nav.btm-side-nav-collapsed kbd').count(), 0);
          const during = await expectFits(page, `with the prefix ${where}`);
          assert.deepEqual(during, before, `the prefix resized the bar ${where}`);
          await page.keyboard.press('Escape');
          await poll(async () => !(await store<boolean>(page, 'prefixActive')), { message: `prefix stuck ${where}` });
        }
      }
    }
    assert.deepEqual([...new Set(marks.values())].sort(), ['[prefix]', '^a']);
    await page.evaluate(() => localStorage.removeItem('oodi-nav-collapsed'));
  });

  await step('a narrow bar shows fewer windows, and the keyboard still reaches them all', async () => {
    const name = 'customer-onboarding-dashboard-experiments';
    await command(page, { type: 'rename_session', session_id: alpha.id, name });
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto(`${url}/s/${name}/w/dev`);
    await windowTabs(page).locator('[aria-current="true"]').waitFor();
    const all = await windowTabs(page).getByRole('button').count();
    assert(all >= 8);
    const wide = await resize(1440);
    const narrow = await resize(768);
    assert(narrow.windows.length < wide.windows.length, `${narrow.windows.length} of ${wide.windows.length} windows`);
    assert(narrow.session[1] - narrow.session[0] < wide.session[1] - wide.session[0], 'the long name is cut');
    await trigger(page).hover();
    await page.getByRole('tooltip').getByText(name, { exact: true }).waitFor();
    await page.mouse.move(400, 400);
    await shot(page, 'tight');

    const focused = windowTabs(page).locator('button:focus');
    await windowTabs(page).locator('[aria-current="true"]').focus();
    for (let i = 1; i < all; i++) {
      await page.keyboard.press('ArrowRight');
      assert.match(await focused.innerText(), new RegExp(`^${i} ·`));
      const at = await expectFits(page, `with the focus on window ${i}`);
      assert(at.current, 'the current window stays in view');
      assert((await focused.boundingBox())!.width > 9, `window ${i} is out of view`);
    }
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Tab');
    await settled(page);
    assert.equal(await focused.count(), 0);
    assert.deepEqual((await layout(page)).windows, narrow.windows);
    await windowTabs(page).locator('[aria-current="true"]').focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.waitForURL(new RegExp(`/s/${name}/w/a-window-with-a-long-name-5$`));
    await expectFits(page, 'after selecting a window by keyboard');
    await command(page, { type: 'rename_session', session_id: alpha.id, name: 'alpha' });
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
