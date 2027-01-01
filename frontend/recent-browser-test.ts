/** Recent: window and page visits, the current place selected, rail menu, and Go to's empty query. */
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
  const bravo = await session('bravo');
  const bravoWindow = `window:${bravo.windows[0].id}`;
  const extra: number[] = [];
  for (const title of ['Editor', 'Settings', 'Mobile']) extra.push((await api('epics', { title })).id);

  await step('a window is recorded by ID: its label and session in mono, selected', async () => {
    // Retire the setup page and its pending visit on a route that records nothing.
    await page.goto(url + '/tasks');
    await page.evaluate(() => localStorage.removeItem('oodi-recent'));
    await page.goto(`${url}/s/alpha/w/dev`);
    await terminalShows('/s/alpha/w/dev');
    await expanded(true);
    await expectRows([devWindow], devWindow);
    const label = row(devWindow).locator('[data-recent-tag]');
    assert.equal(await label.textContent(), 'alpha:dev');
    assert.equal(await row(devWindow).getAttribute('aria-label'), 'alpha:dev');
    assert(await label.evaluate((el) => el.classList.contains('btm-mono')), 'the title is mono');
    assert(await label.locator('[data-recent-session]').evaluate(el => el.scrollWidth <= el.clientWidth));
    // Recorded once it has stayed shown a moment.
    await poll(
      async () =>
        JSON.stringify(await page.evaluate(() => JSON.parse(localStorage.getItem('oodi-recent') ?? '[]'))) ===
        JSON.stringify([{ kind: 'window', id: dev.id }]),
      { message: 'the window is not stored' },
    );
  });

  await step('pane focus leaves Recent alone, returning to the window keeps its active pane', async () => {
    // Another tab moved a different window to the front. Pane focus must leave it there.
    await page.evaluate(([bravo, dev]) => {
      localStorage.setItem('oodi-recent', JSON.stringify([{ kind: 'window', id: bravo }, { kind: 'window', id: dev }]));
      window.dispatchEvent(new Event('oodi-recent'));
    }, [bravo.windows[0].id, dev.id]);
    await command(page, { type: 'select_pane', session_id: alpha.id, pane_id: otherPane });
    await elapse(firstPaneId);
    assert.deepEqual(await stored(), [bravoWindow, devWindow]);
    assert.deepEqual(await rows(), [bravoWindow, devWindow]);
    assert.deepEqual(await selected(), [devWindow]);
    await page.goto(`${url}/s/bravo`);
    await terminalShows('/s/bravo');
    await expectRows([bravoWindow, devWindow], bravoWindow);
    await row(devWindow).click();
    await terminalShows('/s/alpha/w/dev');
    await page.waitForFunction(
      (pane) => document.activeElement?.closest('[data-pane-id]')?.getAttribute('data-pane-id') === pane,
      otherPane,
    );
    await expectRows([devWindow, bravoWindow], devWindow);
  });

  const openSession = async (name: string, id: string) => {
    await nav.getByRole('button', { name: 'Go to', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
    await dialog.getByRole('combobox').fill(`s ${name}`);
    await dialog.locator(`[data-go-to-row="session:${id}"]`).click();
    await terminalShows(`/s/${name}/`);
  };

  await step('pages record epics, tasks and workspaces, Go to records the window it opens', async () => {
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
    await expectRows([bravoWindow, `workspace:${ws}`, `task:${task}`, `epic:${epic}`, devWindow], bravoWindow);
    assert.equal(await row(bravoWindow).getAttribute('aria-label'), `bravo:${bravo.windows[0].name}`);
    assert.equal(await row(`workspace:${ws}`).getAttribute('aria-label'), `W${ws} Research`);
    assert.match((await row(`task:${task}`).getAttribute('aria-label'))!, new RegExp(`^T${task} Unified frame, \\S`));
    // No dots: their names say the state.
    assert.match((await row(`epic:${epic}`).getAttribute('aria-label'))!, new RegExp(`^E${epic} Revamp navigation, \\S`));
    assert.equal(await nav.locator('[data-recent-item] [data-state-shape]').count(), 0);
    // The workspace's window records the workspace, not a window.
    await row(`workspace:${ws}`).click();
    await page.waitForURL(/\/s\/proj\/w\//);
    await expectRows(
      [`workspace:${ws}`, bravoWindow, `task:${task}`, `epic:${epic}`, devWindow],
      `workspace:${ws}`,
    );
    // Labels are one column, so titles line up.
    const columns = await nav
      .locator('[data-recent-column]')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().right)));
    assert.equal(new Set(columns).size, 1, String(columns));
  });

  await step('Go to’s empty query lists the same places, the current one selected, before it’s stored', async () => {
    // As if its visit were still pending: stored without it.
    await page.evaluate(({ current, extra }) => {
      const items = JSON.parse(localStorage.getItem('oodi-recent') ?? '[]') as { kind: string; id: number }[];
      const rest = items.filter((item) => `${item.kind}:${item.id}` !== current);
      rest.push(...extra.map((id) => ({ kind: 'epic', id })));
      localStorage.setItem('oodi-recent', JSON.stringify(rest));
      window.dispatchEvent(new Event('oodi-recent'));
    }, { current: `workspace:${ws}`, extra });
    assert.notEqual(await storedFirst(), `workspace:${ws}`);
    // The nav lists it first all the same.
    const want = [
      `workspace:${ws}`,
      bravoWindow,
      `task:${task}`,
      `epic:${epic}`,
      devWindow,
      ...extra.slice(0, 2).map((id) => `epic:${id}`),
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
    assert.deepEqual(listed, [...shown, `epic:${extra[2]}`]);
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
    await command(page, { type: 'kill_session', id: bravo.id });
    await poll(async () => !(await rows()).includes(bravoWindow), { message: 'the killed session stays' });
    // The next visit drops it from storage too.
    await page.goto(`${url}/tasks/${task}`);
    await page.locator('[data-pages-view]').waitFor();
    await poll(async () => (await storedFirst()) === `task:${task}`, { message: 'the task is not first' });
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('oodi-recent') ?? '[]') as { id: string }[]);
    assert(!stored.some((item) => item.id === bravo.id || item.id === bravo.windows[0].id), JSON.stringify(stored));
  });

  await step('the window name shortens before the session, with the full label on hover', async () => {
    const name = 'a-long-window-name-that-cannot-fit-in-the-sidebar';
    await api(`windows/${dev.id}/rename`, { name });
    const label = row(devWindow).locator('[data-recent-tag]');
    await label.filter({ hasText: `alpha:${name}` }).waitFor();
    assert(await label.locator('[data-recent-session]').evaluate(el => el.scrollWidth <= el.clientWidth));
    assert(await label.locator('.truncate').last().evaluate(el => el.scrollWidth > el.clientWidth));
    await label.hover();
    await page.getByRole('tooltip').filter({ hasText: `alpha:${name}` }).waitFor();
    await page.mouse.move(600, 400);
    assert.equal(await row(devWindow).getAttribute('aria-label'), `alpha:${name}`);
  });

  await step('opening a session records the plain window it settles on', async () => {
    await expanded(true);
    await openSession('alpha', alpha.id);
    await poll(async () => (await storedFirst()) === devWindow, { message: 'the window is not recorded' });
    assert.deepEqual(await selected(), [devWindow]);

    await nav.locator('[data-nav-page="usage"]').click();
    await page.waitForURL('**/usage');
    await nav.locator('[data-nav-page="sessions"]').click();
    await terminalShows('/s/alpha/');
    await poll(async () => (await storedFirst()) === devWindow, { message: 'Sessions should record the window' });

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
    const shown = await session('proj');
    const opened = `window:${shown.windows[shown.active_window].id}`;
    await poll(async () => (await storedFirst()) === opened, { message: 'the opened window is not recorded' });
    assert.deepEqual((await stored()).slice(0, 2), [opened, devWindow]);
    assert(!(await stored()).some(key => /^(session|pane):/.test(key)));
    assert.deepEqual(await selected(), [opened]);
  });

  await step('the session menu records the active window once in Recent', async () => {
    await page.locator('[data-session-menu]').click();
    await page.getByRole('menuitemradio', { name: /^alpha\b/ }).click();
    await terminalShows('/s/alpha/');
    await poll(async () => (await storedFirst()) === devWindow, { message: 'the menu visit was not recorded' });
    const visits = await stored();
    assert.equal(visits.filter(key => key === devWindow).length, 1);
    assert(!visits.some(key => /^(session|pane):/.test(key)));
    assert.deepEqual(await selected(), [devWindow]);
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
    { kind: 'workspace', id: ws },
    { kind: 'session', id: alpha.id },
    ...extra.map(id => ({ kind: 'epic', id })),
  ];
  // A saved pane can duplicate a window or be its only visit.
  const want = [`task:${task}`, `window:${win.id}`, devWindow, `workspace:${ws}`, ...extra.map(id => `epic:${id}`)];
  assert.equal(new URL(page.url()).pathname, '/tasks');
  await page.evaluate((places) => localStorage.setItem('oodi-recent', JSON.stringify(places)), places);
  await page.goto(`${url}/tasks/${task}`);
  await expanded(true);
  await expectRows(want, want[0]);
  await step('the sidebar keeps the session and leaves room for a shared prefix or its ellipsis', async () => {
    const rename = async (name: string, first: string, second: string) => {
      await api(`windows/${win.id}/rename`, { name: first });
      await api(`windows/${dev.id}/rename`, { name: second });
      await command(page, { type: 'rename_session', session_id: alpha.id, name });
      await row(want[1]).filter({ hasText: `${name}:${first}` }).waitFor();
      await row(devWindow).filter({ hasText: `${name}:${second}` }).waitFor();
      await settled(page);
    };
    for (const [name, first, second, prefix] of [
      ['acme-production', 'T454-list-only-windows-not-panes', 'T453-replace-the-breadcrumbs', 'T45'],
      ['customer-website', 'frontend-dev-server', 'frontend-tests-watch', 'frontend-'],
    ]) {
      await rename(name, first, second);
      const labels = await nav.locator('[data-recent-tag]').evaluateAll(tags => tags.map(tag => {
        const session = tag.querySelector<HTMLElement>('[data-recent-session]')!;
        const prefix = tag.querySelector<HTMLElement>('[data-recent-prefix]')!;
        const ending = tag.querySelector<HTMLElement>('[data-recent-distinct]')!;
        const ch = session.getBoundingClientRect().width / session.textContent!.length;
        return {
          sessionFits: session.scrollWidth <= session.clientWidth,
          prefix: prefix.textContent,
          prefixFits: prefix.scrollWidth <= prefix.clientWidth,
          roomForEllipsis: prefix.getBoundingClientRect().width >= 2 * ch - 0.5,
          endingVisible: ending.getBoundingClientRect().width >= 2 * ch - 0.5,
        };
      }));
      assert.deepEqual(labels, Array(2).fill({
        sessionFits: true, prefix, prefixFits: prefix === 'T45', roomForEllipsis: true, endingVisible: true,
      }), name);
    }
    await rename('alpha', long, reports);
  });

  await step('Go to keeps pane numbers through truncation and matching', async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('s');
    const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
    const input = dialog.getByRole('combobox', { name: 'Go to' });
    await dialog.locator('[data-go-to-row]').first().waitFor();
    assert.deepEqual(await dialog.locator('[data-go-to-row]').evaluateAll(els => els.map(el => el.dataset.goToRow)), want);
    const item = dialog.locator(`[data-go-to-row="pane:${split.panes[1].id}"]`);
    for (const query of ['p dashboard.1', 'p :storybook.v2']) {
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
        const pane = query.startsWith('p ');
        for (const [name, ending, window] of [[long, 'dashboard', split], [reports, 'reports', dev]] as const) {
          const key = pane ? `pane:${window.panes[1].id}` : `window:${window.id}`;
          const title = `alpha:${name}${pane ? '.1' : ''}`;
          const option = dialog.getByRole('option', { name: title }).filter({ has: page.locator(`[data-go-to-row="${key}"]`) });
          const visible = await option.locator('[data-go-to-title]').evaluate((el) => {
            const bounds = el.getBoundingClientRect();
            return [...el.querySelectorAll<HTMLElement>('[data-go-to-distinct], [data-recent-distinct], [data-go-to-pane]')].map((part) => {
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
    assert.deepEqual(tags, [`alpha:${long}`, `alpha:${reports}`]);
    // Both windows must be distinguishable without hover, including on touch screens.
    const distinct = await links.locator('[data-recent-distinct]').evaluateAll((els) =>
      els.map((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth && el.textContent),
    );
    assert.deepEqual(distinct, ['dashboard', 'reports']);
    assert(await links.locator('[data-recent-session]').evaluateAll(els => els.every(el =>
      el.scrollWidth <= el.clientWidth && el.closest('a')!.scrollWidth <= el.closest('a')!.clientWidth)));
  };

  await step('the rail menu and sidebar identify the same seven places from old saved visits', async () => {
    await checkList(page);
    await row(want[0]).focus();
    await page.keyboard.press('Tab');
    await row(want[1]).and(page.locator(':focus-visible')).waitFor();
    await page.getByRole('tooltip').filter({ hasText: `alpha:${long}` }).waitFor();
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
      // A menu stops a press in it.
      window.addEventListener('click', (event) => {
        event.stopPropagation = () => {};
      }, { once: true, capture: true });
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

  await step('Recent opens by tap and stays inline in the drawer of a narrow window', async () => {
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
      const narrow = await touch.newPage({
        viewport: { width: 390, height: 844 }, storageState: await page.context().storageState(),
      });
      await narrow.goto(page.url());
      await narrow.locator('[data-pages-view]').getByRole('button', { name: 'Menu', exact: true }).click();
      const drawer = narrow.locator('dialog.btm-side-nav');
      await drawer.waitFor();
      await checkList(narrow);
      await narrow.setViewportSize({ width: 700, height: 390 });
      await settled(narrow);
      await checkList(narrow);
      await drawer.locator(`[data-recent-item="workspace:${ws}"]`).click();
      await drawer.waitFor({ state: 'hidden' });
      await narrow.waitForURL(/\/s\/proj\/w\//);
    } finally {
      await touch.close();
    }
  });

  await step('the short menu scrolls with focus and Enter opens the window on its active pane', async () => {
    await page.setViewportSize({ width: 1024, height: 260 });
    await settled(page);
    await recent.scrollIntoViewIfNeeded();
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
    await page.getByRole('tooltip').filter({ hasText: `alpha:${long}` }).waitFor();
    await page.keyboard.press('Enter');
    await menu.waitFor({ state: 'hidden' });
    await terminalShows(`/s/alpha/w/${long}`);
    await page.waitForFunction((id) => document.activeElement?.closest('[data-pane-id]')?.getAttribute('data-pane-id') === id, split.panes[0].id);
    await poll(async () => (await storedFirst()) === want[1], { message: 'the opened window is not recorded' });
    assert.deepEqual(await stored(), [want[1], want[0], ...want.slice(2)]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press('Control+a');
    await page.keyboard.press('s');
    const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
    await dialog.getByRole('combobox').fill('p reports.1');
    await dialog.locator(`[data-go-to-row="pane:${dev.panes[1].id}"] [data-go-to-pane] [data-go-to-hit]`).waitFor();
    await page.keyboard.press('Enter');
    await terminalShows(`/s/alpha/w/${reports}`);
    await page.waitForFunction((id) => document.activeElement?.closest('[data-pane-id]')?.getAttribute('data-pane-id') === id, dev.panes[1].id);
    const current = await session('alpha');
    const active = current.windows[current.active_window];
    assert.equal(active.id, dev.id);
    assert.equal(active.panes[active.active_pane].id, dev.panes[1].id);
    // Else a quick runner leaves before it counts, and the order in Recent varies.
    await poll(async () => (await storedFirst()) === devWindow, { message: 'the opened window is not recorded' });
    await recent.click();
    await menu.waitFor();
    await row(`task:${task}`).click();
    await page.waitForURL(`**/tasks/${task}`);
    await menu.waitFor({ state: 'hidden' });
  });

  await step('Recent reveals clipped window and session names, then Escape returns to the rail', async () => {
    // Let the visit move the task to the top before hovering rows below it.
    await poll(async () => (await storedFirst()) === want[0], { message: 'the task visit is still pending' });
    await recent.click();
    await menu.waitFor();
    await settled(page);
    const tooltip = page.getByRole('tooltip');
    for (const [key, name] of [[want[1], long], [want[2], reports]]) {
      await row(key).hover();
      await tooltip.filter({ hasText: `alpha:${name}` }).waitFor();
    }

    // A short distinct ending leaves room for a longer session.
    const team = 'customer-onboarding-ui';
    await api(`windows/${dev.id}/rename`, { name: long + '-b' });
    await api(`windows/${win.id}/rename`, { name: long + '-a' });
    await command(page, { type: 'rename_session', session_id: alpha.id, name: team });
    const tag = row(devWindow).locator('[data-recent-tag]');
    await tag.filter({ hasText: `${team}:${long}-b` }).waitFor();
    assert(await tag.locator('[data-recent-session]').evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await tag.locator('[data-recent-distinct]').textContent(), 'b');

    // Only the session overflows.
    const context = 'customer-onboarding-dashboard-experiments';
    await api(`windows/${dev.id}/rename`, { name: 'dev' });
    await command(page, { type: 'rename_session', session_id: alpha.id, name: context });
    const link = row(devWindow);
    const detail = link.getByText(context);
    await detail.waitFor();
    await settled(page);
    assert(await detail.evaluate((el) => el.scrollWidth > el.clientWidth));
    await link.hover();
    await tooltip.filter({ hasText: `${context}:dev` }).waitFor();
    // The tooltip goes first.
    await page.keyboard.press('Escape');
    await tooltip.waitFor({ state: 'hidden' });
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
    const remaining = keys.filter((key) => key !== want[1]);
    const focused = menu.locator('[data-recent-item]:focus');
    assert.equal(await focused.getAttribute('data-recent-item'), remaining[index]);
    await page.keyboard.press('ArrowUp');
    assert.equal(await focused.getAttribute('data-recent-item'), remaining[index - 1]);
    // Its name is cut off, so Escape closes its tooltip first.
    assert.equal(remaining[index - 1], devWindow);
    const tooltip = page.getByRole('tooltip');
    await tooltip.waitFor();
    await page.keyboard.press('Escape');
    await tooltip.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await page.locator('[data-nav-recent]:focus').waitFor();
  });

  assert.deepEqual(errors, []);
  console.log('PASS recent');
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
