/** Recent: visits at every level, the current place selected, rail tags, and Go to's empty query. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { command, launchBrowser, poll, settled, step, waitForAsync } from './browser-test-utils';
import type { SessionSnapshot, Workspace } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-recent-test-')));
const repo = path.join(parent, 'proj');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
git('init', '-q', '-b', 'main');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'Initial');

const api = async (route: string, data: object) => {
  const response = await fetch(`${url}/api/${route}`, { method: 'POST', headers, body: JSON.stringify(data) });
  const text = await response.text();
  assert(response.ok, text);
  return JSON.parse(text || '{}') as { id: number };
};

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().terminals.size > 0;
  });

  const sessions = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions as SessionSnapshot[];
    });
  const session = async (name: string) => (await sessions()).find((s) => s.name === name)!;

  const first = (await sessions())[0];
  await command(page, { type: 'rename_session', session_id: first.id, name: 'alpha' });
  await api(`windows/${first.windows[0].id}/rename`, { name: 'dev' });
  await command(page, {
    type: 'split',
    session_id: first.id,
    pane_id: first.windows[0].panes[0].id,
    direction: 'v',
  });
  await command(page, { type: 'create_session', name: 'bravo' });
  const epic = (await api('epics', { title: 'Revamp navigation' })).id;
  const task = (
    await api('tasks', {
      title: 'Unified frame',
      body: '',
      repo,
      implementer: { cli: 'claude', model: null, effort: null },
      draft: true,
      epic,
    })
  ).id;
  const ws = (await api('workspaces', { repo, title: 'Research', interface: 'none' })).id;
  await poll(
    async () =>
      page.evaluate(async (id) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { workspaces, tasks, allSessions } = useStore.getState();
        const found = (workspaces as Workspace[]).find((w) => w.id === id);
        const alpha = (allSessions as SessionSnapshot[]).find((s) => s.name === 'alpha');
        return (
          found?.phase === 'active' &&
          !!found.window_id &&
          tasks.length === 1 &&
          alpha?.windows[0].name === 'dev' &&
          alpha.windows[0].panes.length === 2 &&
          allSessions.some((s: SessionSnapshot) => s.name === 'bravo')
        );
      }, ws),
    { timeout: 30_000, message: 'the sessions, task, and workspace never set up' },
  );

  const alpha = await session('alpha');
  const dev = alpha.windows[0];
  const nav = page.getByRole('navigation', { name: 'Navigation' });
  const expanded = async (expand: boolean) => {
    const toggle = nav.getByRole('button', { name: expand ? 'Expand sidebar' : 'Collapse sidebar' });
    if (await toggle.count()) await toggle.click();
    await nav.getByRole('button', { name: expand ? 'Collapse sidebar' : 'Expand sidebar' }).waitFor();
  };
  const rows = () =>
    nav.locator('[data-recent-item]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.recentItem));
  const selected = () =>
    nav
      .locator('[data-recent-item][aria-current="page"]')
      .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.recentItem));
  const row = (key: string) => nav.locator(`[data-recent-item="${key}"]`);
  const storedFirst = () =>
    page.evaluate(() => {
      const first = JSON.parse(localStorage.getItem('oodi-recent') ?? '[]')[0];
      return first ? `${first.kind}:${first.id}` : null;
    });
  // The current place shows at once and is stored once it has stayed a moment.
  const expectRows = async (want: string[], current: string | null) => {
    const what = async () => `Recent isn't ${want}: ${JSON.stringify(await rows())}, stored first ${await storedFirst()}`;
    await poll(
      async () =>
        JSON.stringify(await rows()) === JSON.stringify(want) && (!current || (await storedFirst()) === current),
      { message: 'Recent' },
    ).catch(async () => {
      throw new Error(await what());
    });
    assert.deepEqual(await selected(), current ? [current] : []);
  };
  const terminalShows = (pathname: string) =>
    page.waitForFunction(
      (pathname) =>
        location.pathname.startsWith(pathname) && document.activeElement?.getAttribute('aria-label') === 'Terminal',
      pathname,
    );
  const devWindow = `window:${dev.id}`;
  const firstPaneId = dev.panes[dev.active_pane].id;
  const otherPane = dev.panes.find((p) => p.id !== firstPaneId)!.id;
  const firstPane = `pane:${firstPaneId}`;
  // Split to the right, panes are in layout order.
  const index = dev.panes.findIndex((p) => p.id === otherPane);

  await step('a window is recorded by ID: its label and session in mono, selected', async () => {
    // Setting up visited some.
    await page.evaluate(() => localStorage.removeItem('oodi-recent'));
    await page.goto(`${url}/s/alpha/w/dev`);
    await terminalShows('/s/alpha/w/dev');
    await expanded(true);
    await expectRows([devWindow], devWindow);
    assert.equal(await row(devWindow).locator('[data-recent-tag]').textContent(), ':dev');
    assert.equal(await row(devWindow).getAttribute('aria-label'), ':dev alpha');
    assert(await row(devWindow).evaluate((el) => el.classList.contains('btm-mono')), 'the title is mono');
    // Recorded once it has stayed shown a moment.
    await poll(
      async () =>
        JSON.stringify(await page.evaluate(() => JSON.parse(localStorage.getItem('oodi-recent') ?? '[]'))) ===
        JSON.stringify([{ kind: 'window', id: dev.id }]),
      { message: 'the window is not stored' },
    );
  });

  await step('focusing another pane records the pane; coming back to its window doesn’t', async () => {
    await command(page, { type: 'select_pane', session_id: alpha.id, pane_id: otherPane });
    const paneKey = `pane:${otherPane}`;
    await expectRows([paneKey, devWindow], paneKey);
    assert.equal(await row(paneKey).locator('[data-recent-tag]').textContent(), `:dev.${index}`);
    // Away and back: the window opens on that pane, its last, so only the window is recorded.
    await page.goto(`${url}/s/bravo`);
    await terminalShows('/s/bravo');
    const bravo = `window:${(await session('bravo')).windows[0].id}`;
    await expectRows([bravo, paneKey, devWindow], bravo);
    await row(devWindow).click();
    await terminalShows('/s/alpha/w/dev');
    await expectRows([devWindow, bravo, paneKey], devWindow);
    // A pane row selects its pane.
    await command(page, { type: 'select_pane', session_id: alpha.id, pane_id: firstPaneId });
    await expectRows([firstPane, devWindow, bravo, paneKey], firstPane);
    await row(paneKey).click();
    await page.waitForFunction(
      (pane) => document.activeElement?.closest('[data-pane-id]')?.getAttribute('data-pane-id') === pane,
      otherPane,
    );
    await expectRows([paneKey, firstPane, devWindow, bravo], paneKey);
  });

  await step('pages record epics, tasks, workspaces, and sessions; a workspace’s window is the workspace', async () => {
    const bravo = await session('bravo');
    const sessionKey = `session:${bravo.id}`;
    for (const [route, key] of [
      [`/epics/${epic}`, `epic:${epic}`],
      [`/tasks/${task}`, `task:${task}`],
      [`/workspaces/${ws}`, `workspace:${ws}`],
      ['/sessions/bravo', sessionKey],
    ]) {
      await page.goto(`${url}${route}`);
      await page.locator('[data-agents-view]').waitFor();
      await poll(async () => (await storedFirst()) === key, { message: `${route} is not recorded` });
    }
    assert.deepEqual((await rows()).slice(0, 4), [sessionKey, `workspace:${ws}`, `task:${task}`, `epic:${epic}`]);
    assert.deepEqual(await selected(), [sessionKey]);
    // A session has its glyph, not a tag; epics and tasks end their names with their state.
    assert.equal(await row(sessionKey).locator('[data-recent-tag]').count(), 0);
    assert.equal(await row(sessionKey).getAttribute('aria-label'), 'bravo');
    assert.equal(await row(`workspace:${ws}`).getAttribute('aria-label'), `W${ws} Research`);
    assert.match((await row(`task:${task}`).getAttribute('aria-label'))!, new RegExp(`^T${task} Unified frame, \\S`));
    assert.equal(await row(`epic:${epic}`).locator('[data-state-shape]').count(), 1);
    // The workspace's window records the workspace, not a window.
    await row(`workspace:${ws}`).click();
    await page.waitForURL(/\/s\/proj\/w\//);
    await expectRows(
      [`workspace:${ws}`, sessionKey, `task:${task}`, `epic:${epic}`, `pane:${otherPane}`, firstPane, devWindow],
      `workspace:${ws}`,
    );
    // Labels are one column, so titles line up; sessions' glyphs too.
    const columns = await nav
      .locator('[data-recent-column]')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().right)));
    assert.equal(new Set(columns).size, 1, String(columns));
    // Seven rows at most, though more are kept.
    assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('oodi-recent') ?? '[]'))).length, 8);
  });

  await step('Go to’s empty query lists the same places, the current one selected', async () => {
    const shown = await rows();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('s');
    const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
    await dialog.waitFor();
    await settled(page);
    const listed = await dialog
      .locator('[data-go-to-row]')
      .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.goToRow));
    assert.deepEqual(listed.slice(0, shown.length), shown);
    assert(listed.length > shown.length, 'Go to lists all of them');
    const input = dialog.getByRole('combobox', { name: 'Go to' });
    const highlighted = await input.evaluate((el) => {
      const id = el.getAttribute('aria-activedescendant');
      return id ? document.getElementById(id)?.querySelector<HTMLElement>('[data-go-to-row]')?.dataset.goToRow : null;
    });
    assert.equal(highlighted, `workspace:${ws}`);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  });

  await step('places that are gone drop out', async () => {
    const bravo = await session('bravo');
    await command(page, { type: 'kill_session', id: bravo.id });
    await poll(async () => !(await rows()).includes(`session:${bravo.id}`), { message: 'the killed session stays' });
    // The next visit drops it from storage too.
    await page.goto(`${url}/tasks/${task}`);
    await page.locator('[data-agents-view]').waitFor();
    await poll(async () => (await storedFirst()) === `task:${task}`, { message: 'the task is not first' });
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('oodi-recent') ?? '[]') as { id: string }[]);
    assert(!stored.some((item) => item.id === bravo.id || item.id === bravo.windows[0].id), JSON.stringify(stored));
  });

  await step('the rail shows the rows as small mono tags under the page icons, named on hover', async () => {
    await expanded(false);
    const keys = await rows();
    assert(keys.length >= 5, String(keys));
    assert.deepEqual(await selected(), [`task:${task}`]);
    const commands = await nav.getByRole('button', { name: 'Commands', exact: true }).boundingBox();
    const fit = await nav.locator('[data-recent-item]').evaluateAll((els) =>
      els.map((el) => {
        const box = el.getBoundingClientRect();
        const tag = el.querySelector('[data-recent-column]')?.getBoundingClientRect();
        return {
          top: box.top,
          inside: !tag || (tag.left >= box.left - 0.5 && tag.right <= box.right + 0.5),
          mono: !el.querySelector('[data-recent-tag]') || !!el.querySelector('[data-recent-tag]')!.closest('.btm-mono'),
        };
      }),
    );
    assert(fit.every((f) => f.inside && f.mono && f.top >= commands!.y + commands!.height), JSON.stringify(fit));
    // A pane too long for a tag is its number.
    assert.equal(await row(`pane:${otherPane}`).locator('[data-recent-tag]').textContent(), `.${index}`);
    await row(`task:${task}`).hover();
    await page.getByRole('tooltip').filter({ hasText: `T${task} Unified frame` }).waitFor();
    await page.mouse.move(600, 400);
    // No gradients.
    const gradients = await nav
      .locator('[data-recent-item] *')
      .evaluateAll((els) => els.filter((el) => getComputedStyle(el).backgroundImage.includes('gradient')).length);
    assert.equal(gradients, 0);
  });

  assert.deepEqual(errors, []);
  console.log('PASS recent');
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
