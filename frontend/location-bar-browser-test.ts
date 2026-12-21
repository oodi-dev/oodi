/** The location bar: trails, step menus, window tabs, page actions, keys, and narrow widths. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { command, isPagePath, launchBrowser, poll, settled, step, waitForAsync, writeConfig } from './browser-test-utils';
import type { SessionSnapshot, Workspace } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}` };
const shots = process.env.LOCATION_SHOTS;

// A repository for a workspace and draft tasks.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-location-test-')));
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

writeConfig('session-sort = "alphabetical"\nwindow-sort = "created"\n');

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
    // A parentless page: its menu's button.
    !nav.querySelector('ol')
      ? [nav.querySelector('button')?.textContent?.trim() ?? '']
      : [...nav.querySelectorAll('li')].map((li) =>
        li.hasAttribute('data-location-tabs')
          ? '[tabs]'
          : li.getAttribute('data-location-crumb')?.startsWith('pane:')
            ? (li.querySelector('button .btm-mono')?.textContent ?? '')
            : (li.querySelector('button, [aria-current]')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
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
    const parts = [...endEl.children].map((child) => child.getBoundingClientRect()).filter((part) => part.width > 0);
    return {
      height: bar.getBoundingClientRect().height,
      header: bar.parentElement!.getBoundingClientRect().height,
      oneLine: items.every((item) => Math.abs(item.top - items[0].top) < 2),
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
  let last: unknown;
  await poll(
    async () => {
      const at = (last = await layout(page));
      return at.oneLine && at.inside && at.clear && at.apart && at.height <= 32;
    },
    { message: () => `the bar doesn't fit ${where}: ${JSON.stringify(last)}` },
  );
};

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
    await bar(page).getByRole('toolbar', { name: 'Terminal controls' }).getByRole('button', { name: 'File browser' }).waitFor();
    assert.equal(await page.locator('.astryx-layout-footer').count(), 0);
    // As tall as the status bar was, so the panes keep their room.
    const at = await layout(page);
    assert(at.height <= 28 && at.header <= 29, `the bar is too tall: ${JSON.stringify(at)}`);
    await shot(page, 'plain');
  });

  await step('a window tab switches windows', async () => {
    await windowTabs(page).getByRole('button', { name: /logs/ }).click();
    await page.waitForURL(/\/s\/alpha\/w\/logs$/);
    await expectCrumbs(page, ['alpha', '[tabs]', '.0']);
  });

  await step('the session menu lists sessions, with All sessions', async () => {
    const menu = await openMenu(page, `session:${alpha.id}`);
    await shot(page, 'session-menu');
    const items = await menu.getByRole('menuitemradio').allInnerTexts();
    assert(items.some((text) => text.includes('alpha')), items.join('|'));
    assert.equal(await menu.getByRole('menuitemradio', { checked: true }).innerText().then((t) => t.split('\n')[0]), 'alpha');
    await menu.getByRole('menuitem', { name: /All sessions/ }).click();
    await page.waitForURL(/\/sessions\/alpha$/);
    await expectCrumbs(page, ['Sessions']);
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
    await menu.getByRole('menuitem', { name: /All sessions/ }).waitFor();
    await shot(page, 'pane-menu');
    await menu.getByRole('menuitemradio').nth(1).click();
    await poll(async () => (await crumbs(page)).at(-1) === '.1', { message: 'picking a pane never selected it' });
    assert.match(new URL(page.url()).pathname, /^\/s\/alpha\/w\/dev$/);
  });

  await step('up a level from a plain window: its session on the Sessions page', async () => {
    await page.locator('[data-pane-id]').first().click();
    await prefix(page, 'Backspace');
    await page.waitForURL(/\/sessions\/alpha$/);
    await expectCrumbs(page, ['Sessions']);
  });

  let ws!: Workspace;
  await step('a workspace window: its step, then the pane', async () => {
    const created = (await rest('POST', '/api/workspaces', { repo, title: 'Research', interface: 'none' })) as Workspace;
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
    await expectCrumbs(page, [`W${ws.id}${proj.name}:${win.name}`, '.0']);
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
      await menu.getByRole('menuitemradio').filter({ hasText: `W${to.id}` }).click();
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

  await step('pages: the page, then its item; actions in the bar', async () => {
    const epic = (await rest('POST', '/api/epics', { title: 'Revamp navigation' })) as { id: number };
    const draft = async (title: string, epicId: number | null) =>
      (await rest('POST', '/api/tasks', {
        title,
        body: '',
        repo,
        implementer: { cli: 'claude', model: null, effort: null },
        draft: true,
        ...(epicId != null ? { epic: epicId } : {}),
      })) as { id: number };
    const frame = await draft('Unified navigation frame', epic.id);
    await draft('Location bar', epic.id);
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().tasks.length === 2;
    });
    await page.goto(`${url}/epics`);
    await expectCrumbs(page, ['Epics']);
    await bar(page).getByRole('button', { name: 'New epic' }).waitFor();
    await page.goto(`${url}/epics/${epic.id}`);
    await expectCrumbs(page, ['Epics', `E${epic.id}Revamp navigation`]);
    await bar(page).getByRole('button', { name: 'New task' }).waitFor();
    assert.equal(await bar(page).getByRole('button', { name: 'New epic' }).count(), 0);
    await shot(page, 'epic');
    // A missing epic keeps New epic.
    await page.goto(`${url}/epics/999`);
    await page.locator('[data-epic-missing]').waitFor();
    await bar(page).getByRole('button', { name: 'New epic' }).waitFor();
    await page.goto(`${url}/tasks/${frame.id}`);
    await expectCrumbs(page, ['Tasks', `E${epic.id}Revamp navigation`, `T${frame.id}Unified navigation frame`]);
    await bar(page).getByRole('button', { name: 'New task' }).waitFor();
    await shot(page, 'task');
    const menu = await openMenu(page, `task:${frame.id}`);
    await shot(page, 'task-menu');
    assert.deepEqual(
      (await menu.getByRole('menuitemradio').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')),
      [`T${frame.id} Unified navigation frame Draft`, `T${frame.id + 1} Location bar Draft`],
    );
    await menu.getByRole('menuitemradio', { name: /Location bar/ }).click();
    await page.waitForURL(new RegExp(`/tasks/${frame.id + 1}$`));
    // Up a level by key: the epic, then the page.
    await page.locator('[data-agents-view]').focus();
    await prefix(page, 'Backspace');
    await page.waitForURL(new RegExp(`/epics/${epic.id}$`));
    await prefix(page, 'Backspace');
    await page.waitForURL(/\/epics$/);
    assert(isPagePath(new URL(page.url()).pathname));
  });

  await step("an epic's page: its docs, planner, and a new task in it, from the bar", async () => {
    const epic = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return (useStore.getState().epics as { id: number; title: string }[])[0];
    });
    await page.goto(`${url}/epics/${epic.id}`);
    const detail = page.locator(`[data-epic-page="${epic.id}"]`);
    await detail.waitFor();
    // The bar names it, not the page again.
    assert.equal(await detail.getByText(`E${epic.id} ${epic.title}`, { exact: true }).count(), 0);
    await bar(page).getByRole('button', { name: 'Docs', exact: true }).click();
    await detail.getByRole('tab', { name: /^Docs/, selected: true }).waitFor();
    await bar(page).getByRole('button', { name: 'Planner', exact: true }).click();
    await poll(() => detail.locator('[data-epic-planner]').isVisible(), { message: 'the planner never showed' });
    assert(await detail.locator('[data-epic-planner]').evaluate((el) => el.contains(document.activeElement)));
    await bar(page).getByRole('button', { name: 'New task', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'New task' });
    await form.waitFor();
    await form.getByRole('textbox', { name: 'Title' }).fill('From the bar');
    await form.getByRole('textbox', { name: 'Repository' }).fill(repo);
    await form.getByRole('button', { name: 'Save as draft' }).click();
    await form.waitFor({ state: 'hidden' });
    const made = await poll(
      () =>
        page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          return (useStore.getState().tasks as { title: string; epic: number | null }[]).find(
            (t) => t.title === 'From the bar',
          );
        }),
      { message: 'the task never showed' },
    );
    assert.equal(made!.epic, epic.id);
  });

  await step("Escape in the bar's Tasks filter goes to the page", async () => {
    const [task] = await store<{ id: number }[]>(page, 'tasks');
    for (const path of [`/tasks/${task.id}`, '/needs-you']) {
      await page.goto(`${url}${path}`);
      const filter = bar(page).locator('[data-agent-filter] input');
      await filter.waitFor();
      const inFilter = () => filter.evaluate((el) => el === document.activeElement);
      await page.locator('[data-agents-view]').focus();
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
        await page.evaluate(() => !!document.activeElement?.closest('[data-agents-view]')),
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
    await shot(page, 'narrow');
    await page.setViewportSize({ width: 800, height: 800 });
    await bar(page).waitFor();
    await shot(page, 'medium');
  });

  await step('the bar keeps one line: many tabs, long names, either nav, and the prefix', async () => {
    for (let i = 0; i < 6; i++) {
      await command(page, { type: 'create_window', session_id: alpha.id });
      await command(page, { type: 'rename_window', session_id: alpha.id, name: `a-window-with-a-long-name-${i}` });
    }
    const tasks = await store<{ id: number }[]>(page, 'tasks');
    const proj = (await sessions(page)).find((s) => s.windows.some((w) => w.id === ws.window_id))!;
    const win = proj.windows.find((w) => w.id === ws.window_id)!;
    const paths = ['/s/alpha/w/dev', `/tasks/${tasks[0].id}`, `/s/${proj.name}/w/${win.name}`];
    for (const expanded of [false, true]) {
      await page.evaluate((expanded) => localStorage.setItem('oodi-nav-collapsed', String(!expanded)), expanded);
      for (const width of [768, 800, 1024, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        for (const path of paths) {
          const where = `on ${path} at ${width}px, nav ${expanded ? 'expanded' : 'collapsed'}`;
          await page.goto(`${url}${path}`);
          await bar(page).waitFor();
          await settled(page);
          await expectFits(page, where);
          const before = await layout(page);
          await page.keyboard.press('Control+a');
          await poll(() => store<boolean>(page, 'prefixActive'), { message: `no prefix ${where}` });
          const during = await layout(page);
          assert.equal(during.height, before.height, `the prefix resized the bar ${where}`);
          await expectFits(page, `with the prefix ${where}`);
          await page.keyboard.press('Escape');
          await poll(async () => !(await store<boolean>(page, 'prefixActive')), { message: `prefix stuck ${where}` });
        }
      }
    }
    await page.evaluate(() => localStorage.removeItem('oodi-nav-collapsed'));
    // Titles above the last stay in each crumb's name.
    await page.setViewportSize({ width: 800, height: 800 });
    await page.goto(`${url}/tasks/${tasks[0].id}`);
    const epicCrumb = trail(page).locator('[data-location-crumb^="epic:"] button');
    assert.match((await epicCrumb.textContent()) ?? '', /Revamp navigation/);
    await shot(page, 'tight');
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
