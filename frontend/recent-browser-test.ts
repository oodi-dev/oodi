/** Recent: visits at every level, the current place selected, rail menu, and Go to's empty query. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit, type Page } from 'playwright';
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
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
    await nav.getByRole('button', { name: /^(Expand|Collapse) sidebar$/ }).waitFor();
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
  const row = (key: string) => page.locator(`[data-recent-item="${key}"]`);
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
  // Waits on a shell, at least 500ms: past the delay before a place counts, without sleeping here.
  let elapsed = 0;
  const elapse = async (pane: string) => {
    const mark = `elapsed-${++elapsed}`;
    const typed = await fetch(`${url}/api/panes/${pane}/input`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: `sleep 0.5; echo ${mark}-$((6*7))`, keys: ['Enter'] }),
    });
    assert(typed.ok, await typed.text());
    await poll(
      async () =>
        (await (await fetch(`${url}/api/panes/${pane}/output`, { headers })).text()).includes(`${mark}-42`),
      { message: `${mark} never printed` },
    );
  };
  const stored = () =>
    page.evaluate(() =>
      (JSON.parse(localStorage.getItem('oodi-recent') ?? '[]') as { kind: string; id: string }[]).map(
        (item) => `${item.kind}:${item.id}`,
      ),
    );
  const devWindow = `window:${dev.id}`;
  const firstPaneId = dev.panes[dev.active_pane].id;
  const otherPane = dev.panes.find((p) => p.id !== firstPaneId)!.id;
  const firstPane = `pane:${firstPaneId}`;
  // Split to the right, panes are in layout order.
  const index = dev.panes.findIndex((p) => p.id === otherPane);

  await step('a window is recorded by ID: its label and session in mono, selected', async () => {
    // Retire the setup page and its pending pane visit on a route that records nothing.
    await page.goto(url + '/tasks');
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

  const openSession = async (name: string, id: string) => {
    await nav.getByRole('button', { name: 'Go to', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
    await dialog.getByRole('combobox').fill(`s ${name}`);
    await dialog.locator(`[data-go-to-row="session:${id}"]`).click();
    await terminalShows(`/s/${name}/`);
  };

  await step('pages record epics, tasks and workspaces, Go to records sessions', async () => {
    const bravo = await session('bravo');
    const sessionKey = `session:${bravo.id}`;
    for (const [route, key] of [
      [`/epics/${epic}`, `epic:${epic}`],
      [`/tasks/${task}`, `task:${task}`],
      [`/workspaces/${ws}`, `workspace:${ws}`],
    ]) {
      await page.goto(`${url}${route}`);
      await page.locator('[data-pages-view]').waitFor();
      await poll(async () => (await storedFirst()) === key, { message: `${route} is not recorded` });
    }
    await openSession('bravo', bravo.id);
    assert.deepEqual((await rows()).slice(0, 4), [sessionKey, `workspace:${ws}`, `task:${task}`, `epic:${epic}`]);
    assert.deepEqual(await selected(), [sessionKey]);
    // Sessions say what they are. Epics and tasks end their names with their state.
    assert.equal(await row(sessionKey).locator('[data-recent-tag]').count(), 0);
    assert.equal(await row(sessionKey).getAttribute('aria-label'), 'bravo session');
    await row(sessionKey).getByText('session', { exact: true }).waitFor();
    assert.equal(await row(`workspace:${ws}`).getAttribute('aria-label'), `W${ws} Research`);
    assert.match((await row(`task:${task}`).getAttribute('aria-label'))!, new RegExp(`^T${task} Unified frame, \\S`));
    // No dots: their names say the state.
    assert.match((await row(`epic:${epic}`).getAttribute('aria-label'))!, new RegExp(`^E${epic} Revamp navigation, \\S`));
    assert.equal(await nav.locator('[data-recent-item] [data-state-shape], [data-recent-item] .astryx-status-dot').count(), 0);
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

  await step('Go to’s empty query lists the same places, the current one selected, before it’s stored', async () => {
    // As if its visit were still pending: stored without it.
    await page.evaluate((current) => {
      const items = JSON.parse(localStorage.getItem('oodi-recent') ?? '[]') as { kind: string; id: number }[];
      const rest = items.filter((item) => `${item.kind}:${item.id}` !== current);
      localStorage.setItem('oodi-recent', JSON.stringify(rest));
      window.dispatchEvent(new Event('oodi-recent'));
    }, `workspace:${ws}`);
    assert.notEqual(await storedFirst(), `workspace:${ws}`);
    // The nav lists it first all the same.
    const want = [
      `workspace:${ws}`,
      `session:${(await session('bravo')).id}`,
      `task:${task}`,
      `epic:${epic}`,
      `pane:${otherPane}`,
      firstPane,
      devWindow,
    ];
    await poll(async () => JSON.stringify(await rows()) === JSON.stringify(want), { message: 'the nav drops it' });
    assert.deepEqual(await selected(), [`workspace:${ws}`]);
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
    const named = dialog.locator(`[data-go-to-row="workspace:${ws}"]`);
    const proj = await session('proj');
    const target = proj.windows[proj.active_window];
    assert.equal(await named.locator('[data-go-to-title]').textContent(), 'Research');
    assert((await named.locator('[data-go-to-path]').textContent())?.includes(`proj:${target.name}`));
    await input.fill('w Research');
    await named.locator('[data-go-to-hit]').waitFor();
    await input.fill(`w proj:${target.name}`);
    await named.locator('[data-go-to-path] [data-go-to-hit]').waitFor();
    assert.equal(await named.locator('[data-go-to-title]').textContent(), 'Research');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  });

  await step('places that are gone drop out', async () => {
    const bravo = await session('bravo');
    await command(page, { type: 'kill_session', id: bravo.id });
    await poll(async () => !(await rows()).includes(`session:${bravo.id}`), { message: 'the killed session stays' });
    // The next visit drops it from storage too.
    await page.goto(`${url}/tasks/${task}`);
    await page.locator('[data-pages-view]').waitFor();
    await poll(async () => (await storedFirst()) === `task:${task}`, { message: 'the task is not first' });
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('oodi-recent') ?? '[]') as { id: string }[]);
    assert(!stored.some((item) => item.id === bravo.id || item.id === bravo.windows[0].id), JSON.stringify(stored));
  });

  await step('a long window’s pane tags keep their numbers, whole on hover', async () => {
    await api(`windows/${dev.id}/rename`, { name: 'a-long-window-name' });
    const other = row(`pane:${otherPane}`).locator('[data-recent-tag]');
    await other.filter({ hasText: `:a-long-window-name.${index}` }).waitFor();
    assert.equal(await row(firstPane).locator('[data-recent-tag]').textContent(), `:a-long-window-name.${1 - index}`);
    await other.hover();
    await page.getByRole('tooltip').filter({ hasText: `:a-long-window-name.${index}` }).waitFor();
    await page.mouse.move(600, 400);
    // Its name is whole.
    assert.match((await row(`pane:${otherPane}`).getAttribute('aria-label'))!, new RegExp(`^:a-long-window-name\\.${index} alpha`));
  });

  await step('opening a session, from Recent or Go to, records the session, not its window', async () => {
    await expanded(true);
    await openSession('alpha', alpha.id);
    const alphaKey = `session:${alpha.id}`;
    await poll(async () => (await storedFirst()) === alphaKey, { message: 'the session is not recorded' });
    // Long past the delay, its window's visit stays the session's.
    await elapse(firstPaneId);
    assert.equal(await storedFirst(), alphaKey);
    assert(!(await stored()).slice(0, 2).includes(devWindow), String(await stored()));
    assert.deepEqual(await selected(), [alphaKey]);

    await nav.locator('[data-nav-page="usage"]').click();
    await page.waitForURL('**/usage');
    await nav.locator('[data-nav-page="sessions"]').click();
    await terminalShows('/s/alpha/');
    await poll(async () => (await storedFirst()) === devWindow, { message: 'Sessions should record the window' });
    await row(alphaKey).click();
    await poll(async () => (await storedFirst()) === alphaKey, { message: 'Recent should record the session' });

    // Go to's session result.
    const proj = await session('proj');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('s');
    const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
    await dialog.waitFor();
    await dialog.getByRole('combobox', { name: 'Go to' }).fill('s proj');
    await settled(page);
    const highlighted = await dialog.getByRole('combobox', { name: 'Go to' }).evaluate((el) => {
      const id = el.getAttribute('aria-activedescendant');
      return id ? document.getElementById(id)?.querySelector<HTMLElement>('[data-go-to-row]')?.dataset.goToRow : null;
    });
    assert.equal(highlighted, `session:${proj.id}`);
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await page.waitForURL(/\/s\/proj\/w\//);
    const shownProj = await session('proj');
    const projWindow = shownProj.windows[shownProj.active_window];
    await poll(async () => (await storedFirst()) === `session:${proj.id}`, { message: 'Go to’s session is not recorded' });
    await elapse(projWindow.panes[0].id);
    assert.equal(await storedFirst(), `session:${proj.id}`);
    assert.deepEqual((await stored()).slice(0, 2), [`session:${proj.id}`, alphaKey]);
    assert.deepEqual(await selected(), [`session:${proj.id}`]);
  });

  await step('a hidden tab records no window switch, and records its place when shown again', async () => {
    await page.goto(`${url}/s/alpha`);
    await terminalShows('/s/alpha');
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const before = await stored();
    // Another client opens a window; the hidden tab follows it.
    await api(`sessions/${alpha.id}/windows`, { name: 'unseen' });
    const withUnseen = await session('alpha');
    const at = withUnseen.windows.findIndex((w) => w.name === 'unseen');
    if (withUnseen.active_window !== at) await command(page, { type: 'switch_window', session_id: alpha.id, index: at });
    await page.waitForURL(/\/s\/alpha\/w\/unseen$/);
    const unseen = (await session('alpha')).windows.find((w) => w.name === 'unseen')!;
    await elapse(unseen.panes[0].id);
    assert(!(await stored()).includes(`window:${unseen.id}`), String(await stored()));
    assert.deepEqual((await stored()).slice(0, 1), before.slice(0, 1));
    // Shown again: where it is now counts.
    await page.evaluate(() => {
      delete (document as unknown as Record<string, unknown>).visibilityState;
      delete (document as unknown as Record<string, unknown>).hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await poll(async () => (await storedFirst()) === `window:${unseen.id}`, { message: 'the shown window is not recorded' });
  });

  const recent = page.getByRole('button', { name: 'Recent', exact: true });
  const menu = page.getByRole('menu', { name: 'Recent', exact: true });
  await step('no Recent control without a visit or a current place', async () => {
    await page.goto(url + '/tasks');
    await page.locator('[data-pages-view]').waitFor();
    await page.evaluate(() => {
      localStorage.removeItem('oodi-recent');
      window.dispatchEvent(new Event('oodi-recent'));
    });
    await expanded(false);
    await settled(page);
    assert.equal(await recent.count(), 0);
  });

  const win = (await session('alpha')).windows.find((w) => w.name === 'unseen')!;
  const long = 'storybook.v2-and-visual-regression-for-the-customer-onboarding-dashboard';
  const reports = long.replace('dashboard', 'reports');
  await api(`windows/${dev.id}/rename`, { name: reports });
  await api(`windows/${win.id}/rename`, { name: long });
  await command(page, { type: 'split', session_id: alpha.id, pane_id: win.panes[0].id, direction: 'v' });
  await poll(async () => (await session('alpha')).windows.some((w) => w.name === long && w.panes.length === 2),
    { message: 'the second split did not appear' });
  const split = (await session('alpha')).windows.find((w) => w.id === win.id)!;
  await command(page, { type: 'select_pane', session_id: alpha.id, pane_id: split.panes[0].id });
  const places = [
    { kind: 'task', id: task },
    { kind: 'pane', id: split.panes[1].id },
    { kind: 'window', id: win.id },
    { kind: 'pane', id: dev.panes[1].id },
    { kind: 'window', id: dev.id },
    { kind: 'workspace', id: ws },
    { kind: 'session', id: alpha.id },
  ];
  const want = places.map(({ kind, id }) => `${kind}:${id}`);
  assert.equal(new URL(page.url()).pathname, '/tasks');
  await page.evaluate((places) => localStorage.setItem('oodi-recent', JSON.stringify(places)), places);
  await page.goto(`${url}/tasks/${task}`);
  await expanded(true);
  await expectRows(want, want[0]);
  await step('Go to keeps pane numbers through truncation and matching', async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('s');
    const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
    const input = dialog.getByRole('combobox', { name: 'Go to' });
    const item = dialog.locator(`[data-go-to-row="${want[1]}"]`);
    for (const query of ['', 'p dashboard.1', 'p :storybook.v2']) {
      await input.fill(query);
      await settled(page);
      assert.equal(await item.locator('[data-go-to-kind]').textContent(), `:${long}.1`);
      const visible = await item.locator('[data-go-to-pane]').evaluateAll((numbers) => numbers.map((number) => {
        const box = number.getBoundingClientRect();
        const parent = number.parentElement!.getBoundingClientRect();
        return number.textContent === '.1' && box.width > 0 && box.left >= parent.left && box.right <= parent.right + 1;
      }));
      assert.deepEqual(visible, [true, true]);
      if (query === 'p dashboard.1') assert.equal(await item.locator('[data-go-to-pane] [data-go-to-hit]').textContent(), '.1');
    }
    for (const width of [1280, 768, 390, 320]) {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 800 });
      for (const query of ['', 'p ', 'p .1', 's ']) {
        await input.fill(query);
        await settled(page);
        const pane = query !== 's ';
        for (const [name, ending, index] of [[long, 'dashboard', 1], [reports, 'reports', 3]] as const) {
          const key = want[pane ? index : index + 1];
          const title = `alpha:${name}${pane ? '.1' : ''}`;
          const option = dialog.getByRole('option', { name: title }).filter({ has: page.locator(`[data-go-to-row="${key}"]`) });
          const visible = await option.locator('[data-go-to-title]').evaluate((el) => {
            const bounds = el.getBoundingClientRect();
            return [...el.querySelectorAll<HTMLElement>('[data-go-to-distinct], [data-go-to-pane]')].map((part) => {
              const box = part.getBoundingClientRect();
              return box.width > 0 && box.left >= bounds.left - 0.5 && box.right <= bounds.right + 0.5 &&
                part.scrollWidth <= part.clientWidth && part.textContent;
            });
          });
          assert.deepEqual(visible, pane ? [ending, '.1'] : [ending], `${width}px "${query}" ${title}`);
        }
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  });
  const checkList = async (view: Page) => {
    const links = view.locator('a[data-recent-item]');
    await links.last().waitFor();
    assert.deepEqual(await links.evaluateAll((els) => els.map((el) => el.getAttribute('data-recent-item'))), want);
    assert.equal(await links.and(view.locator('[aria-current="page"]')).getAttribute('data-recent-item'), want[0]);
    const tags = await links.locator('[data-recent-tag]').allTextContents();
    assert.deepEqual(tags, [`:${long}.1`, `:${long}`, `:${reports}.1`, `:${reports}`]);
    // The two .1 panes must differ without hover, including on touch screens.
    const distinct = await links.locator('[data-recent-distinct]').evaluateAll((els) =>
      els.map((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth && el.textContent),
    );
    assert.deepEqual(distinct, ['dashboard', 'dashboard', 'reports', 'reports']);
    const fit = await links.locator('[data-recent-pane]').evaluateAll((numbers) => numbers.map((number) => {
      const tag = number.parentElement!;
      const box = tag.getBoundingClientRect();
      const suffix = number.getBoundingClientRect();
      const row = tag.closest('a')!;
      return number.textContent === '.1' && suffix.width > 0 && suffix.left > box.left + 60 &&
        suffix.right <= box.right + 1 && box.right < row.getBoundingClientRect().right &&
        row.textContent!.includes('alpha') && row.scrollWidth <= row.clientWidth;
    }));
    assert.deepEqual(fit, [true, true]);
    const marker = links.last().getByText('session', { exact: true });
    await marker.waitFor();
    assert.equal(
      await marker.evaluate((el) => getComputedStyle(el).fontFamily),
      await links.first().evaluate((el) => getComputedStyle(el).fontFamily),
      'the session marker uses the same sans serif as a task title',
    );
  };

  await step('the rail menu and sidebar identify the same seven places, including two .1 panes', async () => {
    await checkList(page);
    await expanded(false);
    assert.equal(await nav.locator('[data-nav-recent]').count(), 1);
    assert.equal(await nav.locator('[data-recent-item]:visible').count(), 0);
    assert.equal(await menu.count(), 0);
    await recent.hover();
    await page.getByRole('tooltip').filter({ hasText: /^Recent$/ }).waitFor();
    await recent.click();
    await menu.waitFor();
    await settled(page);
    await checkList(page);
    const box = (await menu.boundingBox())!;
    const anchor = (await recent.boundingBox())!;
    assert(Math.abs(box.width - 320) <= 4 && box.x >= anchor.x + anchor.width && box.y <= anchor.y, JSON.stringify(box));
    assert.equal(await menu.getByRole('menuitem').count(), 7);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await page.locator('[data-nav-recent]:focus').waitFor();
  });

  await step('a modified click keeps the browser link and leaves the current tab alone', async () => {
    await recent.click();
    assert.equal(await row(want[1]).getAttribute('href'), `/s/alpha/w/${long}`);
    assert(await row(want[1]).evaluate((link) => {
      let native = false;
      document.addEventListener('click', (event) => {
        native = !event.defaultPrevented;
        event.preventDefault();
      }, { once: true });
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
      return native;
    }));
    await menu.waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).pathname, `/tasks/${task}`);
  });

  await step('Recent opens by tap and stays inline in the drawer through rotation', async () => {
    const touch = await launchBrowser(webkit);
    try {
      const tablet = await touch.newPage({
        hasTouch: true, viewport: { width: 1024, height: 768 }, storageState: await page.context().storageState(),
      });
      await tablet.goto(page.url());
      await tablet.getByRole('button', { name: 'Recent', exact: true }).tap();
      await tablet.getByRole('menu', { name: 'Recent' }).waitFor();
      await checkList(tablet);
      await tablet.locator(`[data-recent-item="task:${task}"]`).tap();
      await tablet.getByRole('menu', { name: 'Recent' }).waitFor({ state: 'hidden' });
      await tablet.setViewportSize({ width: 390, height: 844 });
      await tablet.locator('[data-pages-view]').getByRole('button', { name: 'Menu', exact: true }).tap();
      const drawer = tablet.locator('dialog.btm-side-nav');
      await drawer.waitFor();
      await checkList(tablet);
      await tablet.setViewportSize({ width: 844, height: 390 });
      await settled(tablet);
      await checkList(tablet);
      await drawer.locator(`[data-recent-item="workspace:${ws}"]`).tap();
      await drawer.waitFor({ state: 'hidden' });
      await tablet.waitForURL(/\/s\/proj\/w\//);
    } finally {
      await touch.close();
    }
  });

  await step('the short menu scrolls with focus and Enter selects the pane', async () => {
    await page.setViewportSize({ width: 1024, height: 260 });
    await recent.press('Enter');
    const focused = page.locator('[data-recent-item]:focus');
    await focused.waitFor();
    assert.equal(await focused.getAttribute('data-recent-item'), want[0]);
    await page.keyboard.press('End');
    await row(want[6]).and(focused).waitFor();
    await settled(page);
    const last = (await focused.boundingBox())!;
    assert(last.y >= 0 && last.y + last.height <= 260, JSON.stringify(last));
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    assert.equal(await focused.getAttribute('data-recent-item'), want[1]);
    await page.keyboard.press('Enter');
    await menu.waitFor({ state: 'hidden' });
    await terminalShows(`/s/alpha/w/${long}`);
    await page.waitForFunction((id) => document.activeElement?.closest('[data-pane-id]')?.getAttribute('data-pane-id') === id, split.panes[1].id);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press('Control+a');
    await page.keyboard.press('s');
    const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
    await dialog.getByRole('combobox').fill('p reports.1');
    await dialog.locator(`[data-go-to-row="${want[3]}"] [data-go-to-pane] [data-go-to-hit]`).waitFor();
    await page.keyboard.press('Enter');
    await terminalShows(`/s/alpha/w/${reports}`);
    await page.waitForFunction((id) => document.activeElement?.closest('[data-pane-id]')?.getAttribute('data-pane-id') === id, dev.panes[1].id);
    const current = await session('alpha');
    const active = current.windows[current.active_window];
    assert.equal(active.id, dev.id);
    assert.equal(active.panes[active.active_pane].id, dev.panes[1].id);
    await recent.click();
    await menu.waitFor();
    await row(`task:${task}`).click();
    await page.waitForURL(`**/tasks/${task}`);
    await menu.waitFor({ state: 'hidden' });
  });

  await step('Recent reveals clipped window names and pane context, then Escape returns to the rail', async () => {
    // Let the visit move the task to the top before hovering rows below it.
    await poll(async () => (await storedFirst()) === want[0], { message: 'the task visit is still pending' });
    await recent.click();
    await menu.waitFor();
    await settled(page);
    const tooltip = page.getByRole('tooltip');
    for (const [key, name] of [[want[2], long], [want[4], reports]]) {
      await row(key).hover();
      await tooltip.filter({ hasText: `:${name} — alpha` }).waitFor();
    }

    // Only the second line overflows.
    const context = 'customer-onboarding-dashboard-experiments';
    await api(`windows/${dev.id}/rename`, { name: 'dev' });
    await command(page, { type: 'rename_session', session_id: alpha.id, name: context });
    const pane = row(want[3]);
    const detail = pane.getByText(context);
    await detail.waitFor();
    await settled(page);
    assert(await detail.evaluate((el) => el.scrollWidth > el.clientWidth));
    const description = await detail.textContent();
    await pane.hover();
    await tooltip.filter({ hasText: `:dev.1 — ${description}` }).waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await page.locator('[data-nav-recent]:focus').waitFor();
    await tooltip.filter({ hasText: context }).waitFor({ state: 'hidden' });
  });

  await step('closing the focused window keeps arrows and Escape in Recent', async () => {
    await recent.press('Enter');
    await row(want[0]).and(page.locator(':focus')).waitFor();
    const items = menu.getByRole('menuitem');
    const keys = await items.evaluateAll((els) => els.map((el) => el.getAttribute('data-recent-item')));
    const index = keys.indexOf(want[1]);
    assert(index > 0);
    await row(want[1]).focus();
    await command(page, { type: 'kill_window', window_id: win.id });
    await row(want[1]).waitFor({ state: 'detached' });
    const remaining = keys.filter((key) => key !== want[1] && key !== want[2]);
    const focused = menu.locator('[data-recent-item]:focus');
    assert.equal(await focused.getAttribute('data-recent-item'), remaining[index]);
    await page.keyboard.press('ArrowUp');
    assert.equal(await focused.getAttribute('data-recent-item'), remaining[index - 1]);
    await page.keyboard.press('Escape');
    await page.locator('[data-nav-recent]:focus').waitFor();
  });

  assert.deepEqual(errors, []);
  console.log('PASS recent');
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
