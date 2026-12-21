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
  trail(page)
    .locator('li')
    .evaluateAll((items) =>
      items.map((li) =>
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
    assert.equal(await page.locator('footer').count(), 0);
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
    await page.goto(`${url}/epics/${epic.id}`);
    await expectCrumbs(page, ['Epics', `E${epic.id}Revamp navigation`]);
    await bar(page).getByRole('button', { name: 'New epic' }).waitFor();
    await shot(page, 'epic');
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

  await step('narrow screens keep the status bar', async () => {
    await page.goto(`${url}/s/alpha/w/dev`);
    await bar(page).waitFor();
    await page.setViewportSize({ width: 600, height: 800 });
    await bar(page).waitFor({ state: 'detached' });
    await page.getByRole('toolbar', { name: 'Terminal controls' }).getByRole('button', { name: /dev/ }).waitFor();
    await shot(page, 'narrow');
    await page.setViewportSize({ width: 800, height: 800 });
    await bar(page).waitFor();
    await shot(page, 'medium');
  });

  await step('a long trail keeps one line where the bar is tight', async () => {
    const { tasks } = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return { tasks: useStore.getState().tasks as { id: number }[] };
    });
    await page.goto(`${url}/tasks/${tasks[0].id}`);
    for (const width of [800, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await poll(async () => (await bar(page).boundingBox())!.height <= 48, {
        message: `the bar wraps at ${width}px`,
      });
      const fits = await trail(page).evaluate((nav) => nav.scrollWidth <= nav.clientWidth + 1);
      assert(fits, `the trail overflows at ${width}px`);
    }
    // Titles above the last stay in each crumb's name.
    const epicCrumb = trail(page).locator('[data-location-crumb^="epic:"] button');
    assert.match((await epicCrumb.textContent()) ?? '', /Revamp navigation/);
    await shot(page, 'tight');
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
