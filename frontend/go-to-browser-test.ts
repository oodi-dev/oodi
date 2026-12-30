/** Go to (prefix + s): one search over every level, kind prefixes, Tab levels, and live changes. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { command, focusName, launchBrowser, poll, setColorScheme, settled, step, waitForAsync, writeConfig } from './browser-test-utils';
import type { Locator } from 'playwright';
import type { SessionSnapshot } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}` };

writeConfig('session-sort = "created"\nwindow-sort = "alphabetical"\n');

// A repository with no remote, for draft tasks.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-go-to-test-')));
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
  const response = await fetch(`${url}/api/${route}`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const text = await response.text();
  assert(response.ok, text);
  return JSON.parse(text || '{}') as { id: number };
};

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const switches: number[] = [];
  let broadcasts = 0;
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/ws/control') return;
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && JSON.parse(payload).type === 'state') broadcasts++;
    });
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const msg = JSON.parse(payload);
      if (msg.type === 'switch_window') switches.push(msg.index);
    });
  });
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    return state.terminals.size > 0 && state.config?.session_sort === 'created';
  });

  const first = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions[0].id as string;
  });
  await command(page, { type: 'rename_session', session_id: first, name: 'alpha' });
  for (const name of ['bravo', 'charlie']) await command(page, { type: 'create_session', name });

  const epic = (await api('epics', { title: 'Revamp navigation' })).id;
  const draft = (title: string, epicId: number | null) =>
    api('tasks', {
      title,
      body: '',
      repo,
      implementer: { cli: 'claude', model: null, effort: null },
      draft: true,
      ...(epicId != null ? { epic: epicId } : {}),
    });
  const frame = (await draft('Unified navigation frame', epic)).id;
  const bar = (await draft('Location bar', epic)).id;
  const loose = (await draft('Loose ends', null)).id;
  await waitForAsync(
    page,
    async (count) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      return state.tasks.length === count && state.epics.length > 0 && state.allSessions.length >= 3;
    },
    3,
  );

  const session = (name: string) =>
    page.evaluate(async (name) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions.find((s: SessionSnapshot) => s.name === name) as SessionSnapshot;
    }, name);
  const post = async (route: string, data: object) => {
    await api(route, data);
    await settled(page);
  };
  const remove = async (route: string) => {
    assert((await page.request.delete(`${url}/api/${route}`, { headers })).ok());
    await settled(page);
  };

  const bravo = await session('bravo');
  await post(`windows/${bravo.windows[0].id}/rename`, { name: 'build' });
  await post(`sessions/${bravo.id}/windows`, { name: 'logs' });
  await post(`sessions/${bravo.id}/windows`, { name: 'tests' });
  // Two panes in charlie's window, for the pane step.
  const charlie = await session('charlie');
  await command(page, {
    type: 'split',
    session_id: charlie.id,
    pane_id: charlie.windows[0].panes[0].id,
    direction: 'v',
  });
  await post(`windows/${charlie.windows[0].id}/rename`, { name: 'editor' });

  await page.goto(`${url}/s/alpha`);
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Terminal');
  await settled(page);

  const dialog = page.getByRole('dialog', { name: 'Go to', exact: true });
  const input = dialog.getByRole('combobox', { name: 'Go to' });
  const rows = () => dialog.locator('[data-go-to-row]').evaluateAll((els) => els.map((el) => el.dataset.goToRow));
  // The highlighted option, as the query field points to it.
  const selected = () =>
    input.evaluate((el) => {
      const id = el.getAttribute('aria-activedescendant');
      const row = id ? document.getElementById(id)?.querySelector<HTMLElement>('[data-go-to-row]') : null;
      return row ? [row.dataset.goToRow] : [];
    });
  const context = () => dialog.locator('[data-go-to-context]').textContent();
  const heading = () => dialog.getByRole('group').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  const openGoTo = async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('s');
    await dialog.waitFor();
    await settled(page);
  };
  const expectSelected = async (id: string) => {
    await settled(page);
    assert.deepEqual(await selected(), [id]);
    assert(
      await input.evaluate((el) => el === document.activeElement),
      `focus is in the query field, not ${await focusName(page)}`,
    );
  };
  const type = async (text: string) => {
    await input.fill(text);
    await settled(page);
  };
  const terminalShows = (pathname: string) =>
    page.waitForFunction(
      (pathname) =>
        location.pathname === pathname && document.activeElement?.getAttribute('aria-label') === 'Terminal',
      pathname,
    );

  await step('an empty query lists Recent; the place shown is selected', async () => {
    // The window shown is recorded.
    const shown = await session('alpha');
    const alphaWindow = `window:${shown.windows[shown.active_window].id}`;
    await openGoTo();
    await poll(async () => (await rows())[0] === alphaWindow, { message: 'the window shown is not recent' });
    await expectSelected(alphaWindow);
    const windowRow = dialog.locator(`[data-go-to-row="${alphaWindow}"]`);
    assert.equal(await windowRow.locator('[data-go-to-title]').textContent(), `alpha:${shown.windows[shown.active_window].name}`);
    assert.equal(await windowRow.locator('[data-go-to-kind]').count(), 0);
    assert.equal(await context(), 'all kinds');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });

    // Opening pages makes them recent, once they have stayed a moment.
    for (const [route, key] of [
      [`/tasks/${loose}`, `task:${loose}`],
      [`/tasks/${frame}`, `task:${frame}`],
      [`/epics/${epic}`, `epic:${epic}`],
      [`/tasks/${frame}`, `task:${frame}`],
    ]) {
      await page.goto(`${url}${route}`);
      await page.locator('[data-pages-view]').waitFor();
      await page.waitForFunction((key) => {
        const first = JSON.parse(localStorage.getItem('oodi-recent') ?? '[]')[0];
        return first && `${first.kind}:${first.id}` === key;
      }, key);
    }
    await settled(page);
    await openGoTo();
    assert.deepEqual(await heading(), ['Recent']);
    assert.deepEqual(await rows(), [`task:${frame}`, `epic:${epic}`, `task:${loose}`, alphaWindow]);
    await expectSelected(`task:${frame}`);
    // Its state is a gray shape with its label.
    const state = dialog.locator(`[data-go-to-row="task:${frame}"] [data-go-to-state]`);
    assert.equal(await state.getAttribute('data-go-to-state'), 'pending');
    await state.getByText('Draft', { exact: true }).waitFor();
    // The option names its state once: the text, not also the dot.
    const option = dialog.getByRole('option').filter({ has: page.locator(`[data-go-to-row="task:${frame}"]`) });
    const snapshot = await option.ariaSnapshot();
    assert.equal(snapshot.match(/Draft/g)?.length, 1, snapshot);
  });

  await step('one fuzzy query searches every kind, with matches highlighted and paths up the ladder', async () => {
    await type('navfr');
    assert.deepEqual((await rows())[0], `task:${frame}`);
    await expectSelected(`task:${frame}`);
    const row = dialog.locator(`[data-go-to-row="task:${frame}"]`);
    assert.equal(await row.locator('[data-go-to-kind]').textContent(), `T${frame}`);
    assert.equal(await row.locator('[data-go-to-path]').textContent(), `E${epic}`);
    assert.deepEqual(
      await row.locator('[data-go-to-hit]').evaluateAll((els) => els.map((el) => el.textContent)),
      ['nav', 'fr'],
    );
    await type('revamp');
    assert.deepEqual(await rows(), [`epic:${epic}`]);
    assert.equal(
      await dialog.locator(`[data-go-to-row="epic:${epic}"] [data-go-to-path]`).textContent(),
      'epic · 2 tasks · 2 open',
    );
  });

  await step('Go to opens two windows and Back, Forward, Back restore their terminals', async () => {
    const { windows } = await session('bravo');
    const logs = windows.find((w) => w.name === 'logs')!;
    const build = windows.find((w) => w.name === 'build')!;
    const historyEntry = () => page.evaluate(() => ({ index: history.state.idx as number, key: history.state.key as string }));
    const taskEntry = (await historyEntry()).index;
    const activeWindow = async () => {
      const current = await session('bravo');
      return current.windows[current.active_window].id;
    };
    const expectWindow = async (target: typeof logs, entry: number, expected = [windows.indexOf(target)]) => {
      const address = `${url}/s/bravo/w/${target.name}`;
      await page.waitForURL(address);
      const pane = target.panes[target.active_pane].id;
      const focused = page.locator(`[data-pane-id="${pane}"] [aria-label="Terminal"]:focus`);
      await focused.waitFor({ state: 'attached' });
      // An unrelated state broadcast must leave the window and focus alone.
      const before = broadcasts;
      await api(`windows/${charlie.windows[0].id}/select`, {});
      await poll(() => broadcasts > before, { message: 'no state broadcast after selecting charlie' });
      await settled(page);
      assert.equal(page.url(), address);
      const { index, key } = await historyEntry();
      assert.equal(index, entry);
      const response = await page.request.get(`${url}/api/sessions/${bravo.id}`, { headers });
      assert(response.ok());
      const current: SessionSnapshot = await response.json();
      const active = current.windows[current.active_window];
      assert.equal(active.id, target.id);
      assert.equal(active.panes[active.active_pane].id, pane);
      assert.equal(await focused.count(), 1, await focusName(page));
      assert.deepEqual(switches.splice(0), expected);
      return key;
    };

    await type('logs');
    assert.deepEqual(await rows(), [`window:${logs.id}`]);
    assert.equal(await dialog.locator('[data-go-to-title]').textContent(), 'bravo:logs');
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    const logsKey = await expectWindow(logs, taskEntry + 1);

    await openGoTo();
    await type('s bravo:build');
    await expectSelected(`window:${build.id}`);
    await page.keyboard.press('Enter');
    const buildKey = await expectWindow(build, taskEntry + 2);

    await page.goBack();
    assert.equal(await expectWindow(logs, taskEntry + 1), logsKey);
    await page.goForward();
    assert.equal(await expectWindow(build, taskEntry + 2), buildKey);
    await page.goBack();
    assert.equal(await expectWindow(logs, taskEntry + 1), logsKey);

    // Release one switch at a time so React sees the intermediate selection.
    const holdSwitches = () => page.evaluateHandle(() => {
      const { send } = WebSocket.prototype;
      const held: (() => void)[] = [];
      WebSocket.prototype.send = function (data) {
        if (typeof data === 'string' && data.includes('"switch_window"')) held.push(() => send.call(this, data));
        else send.call(this, data);
      };
      return {
        next: () => held.shift()!(),
        release: () => {
          WebSocket.prototype.send = send;
          for (const run of held) run();
        },
      };
    });
    const backWhileSwitching = async (openBuild: () => Promise<unknown>, throughPage = false) => {
      const { index, key } = await historyEntry();
      const pending = await holdSwitches();
      await openBuild();
      await page.waitForURL(`${url}/s/bravo/w/build`);
      await settled(page);
      if (throughPage) {
        await page.goBack();
        await page.waitForURL(`${url}/tasks/${bar}`);
        await settled(page);
      }
      await page.goBack();
      await page.waitForURL(`${url}/s/bravo/w/logs`);
      await settled(page);
      await pending.evaluate((held) => held.next());
      await poll(async () => (await activeWindow()) === build.id);
      await settled(page);
      assert.equal((await historyEntry()).key, key, 'the earlier switch replaced the Back entry');
      await pending.evaluate((held) => held.release());
      await pending.dispose();
      assert.equal(await expectWindow(logs, index, [windows.indexOf(build), windows.indexOf(logs)]), key);
    };
    await backWhileSwitching(() => page.goForward());

    // The old name no longer exists. Correct that entry without switching.
    const renameBuild = async (name: string) => {
      await post(`windows/${build.id}/rename`, { name });
      await poll(async () => (await session('bravo')).windows.some((w) => w.id === build.id && w.name === name));
    };
    await renameBuild('compile');
    await page.goForward();
    await expectWindow(logs, taskEntry + 2, []);
    await renameBuild('build');
    await page.goBack();
    await expectWindow(logs, taskEntry + 1, []);

    // A server selection replaces the address. Return from the task after another switch.
    await post(`windows/${build.id}/select`, {});
    await expectWindow(build, taskEntry + 1, []);
    await page.goBack();
    await page.waitForURL(`${url}/tasks/${frame}`);
    await post(`windows/${logs.id}/select`, {});
    await poll(async () => (await activeWindow()) === logs.id);
    await page.goForward();
    await expectWindow(build, taskEntry + 1);

    // A session-only push follows the current selection, even with a Go to switch pending.
    const opening = await holdSwitches();
    await openGoTo();
    await type('s bravo:logs');
    await page.keyboard.press('Enter');
    await page.waitForURL(`${url}/s/bravo/w/logs`);
    await settled(page);
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn('/s/bravo');
    });
    await settled(page);
    assert.equal(page.url(), `${url}/s/bravo/w/build`);
    await opening.evaluate((held) => held.release());
    await opening.dispose();
    await expectWindow(logs, taskEntry + 3);

    // A tab click sends its own switch, just like Go to.
    const tabs = page.getByRole('group', { name: 'Windows', exact: true });
    await backWhileSwitching(() => tabs.getByRole('button', { name: /build/ }).click());

    // Going through a page unmounts SessionView while the switch is in flight.
    await backWhileSwitching(async () => {
      await openGoTo();
      await type('t loc');
      await page.keyboard.press('Enter');
      await page.waitForURL(`${url}/tasks/${bar}`);
      await openGoTo();
      await type('s bravo:build');
      await page.keyboard.press('Enter');
    }, true);
  });

  await step('a kind prefix narrows to one kind, named at the input’s end', async () => {
    await openGoTo();
    await type('t ');
    assert.equal(await context(), 'tasks');
    assert.deepEqual((await rows()).sort(), [`task:${bar}`, `task:${frame}`, `task:${loose}`].sort());
    await type('t loc');
    assert.deepEqual(await rows(), [`task:${bar}`]);
    await type('e ');
    assert.equal(await context(), 'epics');
    assert.deepEqual(await rows(), [`epic:${epic}`]);
    await type('s ');
    assert.equal(await context(), 'sessions');
    const ids = await rows();
    assert(ids.every((id) => id?.startsWith('session:') || id?.startsWith('window:')), String(ids));
    // A space after any other letter is text.
    await type('x ');
    assert.equal(await context(), 'all kinds');
    // Enter on a task opens its page.
    await type('t loc');
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await page.waitForURL(`${url}/tasks/${bar}`);
  });

  await step('Filter by type explains the prefixes from the keyboard', async () => {
    await openGoTo();
    const toggle = dialog.getByRole('button', { name: 'ctrl+/: Filter by type', exact: true });
    const help = dialog.locator('[data-go-to-help]');
    const expectHelp = async (shown: boolean) => {
      await settled(page);
      assert.equal(await toggle.getAttribute('aria-expanded'), String(shown));
      assert.equal((await help.textContent()) !== '', shown);
      assert(await input.evaluate((el) => el === document.activeElement), 'focus left the query field');
    };
    await expectHelp(false);
    await type('navigation');
    await page.keyboard.press('ArrowDown');
    await settled(page);
    const before = await selected();
    assert.equal(before.length, 1);
    await page.keyboard.press('Control+/');
    await expectHelp(true);
    assert.equal(await toggle.getAttribute('aria-controls'), await help.getAttribute('id'));
    const text = (await help.innerText()).replace(/\s+/g, ' ');
    assert.equal(
      text.trim(),
      'e epics t tasks w workspaces s sessions and windows p panes ' +
        'Start with one letter, then Space: t nav finds tasks matching “nav”.',
    );
    // Pressing its text keeps the field focused, and the query and selection stay.
    await help.getByText('Start with one letter', { exact: false }).click();
    await expectHelp(true);
    assert.equal(await input.inputValue(), 'navigation');
    assert.deepEqual(await selected(), before);
    await toggle.click();
    await expectHelp(false);
    await toggle.click();
    await expectHelp(true);
    await page.keyboard.press('Control+/');
    await expectHelp(false);
    assert.equal(await input.inputValue(), 'navigation');
    assert.deepEqual(await selected(), before);

    // The example works as shown, with the help still open.
    await page.keyboard.press('Control+/');
    await type('t nav');
    await expectHelp(true);
    assert.equal(await context(), 'tasks');
    assert.deepEqual(await rows(), [`task:${frame}`]);
    for (const [prefix, name] of [['e', 'epics'], ['w', 'workspaces'], ['s', 'sessions'], ['p', 'panes']]) {
      await type(`${prefix} `);
      assert.equal(await context(), name);
    }
    // Escape still closes Go to at once, and it reopens without the help.
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await openGoTo();
    await expectHelp(false);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  });

  await step('the footer lines up and wraps, with Backspace and the help shown', async () => {
    // One snapshot: labels line up with their caps and each other, nothing is cut, and results keep room.
    const measure = (palette: Locator) =>
      palette.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const footer = el.querySelector('footer')!;
        const help = el.querySelector('[data-go-to-help]')!;
        const top = el.querySelector('[role="combobox"]')!.getBoundingClientRect().bottom;
        const bottom = footer.getBoundingClientRect().top;
        const current = el.querySelector('[role="option"][data-highlighted]')!.getBoundingClientRect();
        const hints = [...el.querySelectorAll('[data-go-to-hints] button')].map((hint) => {
          const label = hint.lastElementChild!;
          const l = label.getBoundingClientRect();
          const cap = hint.firstElementChild!.getBoundingClientRect();
          const { fontSize, fontFamily, color } = getComputedStyle(label);
          return {
            row: Math.round(hint.getBoundingClientRect().top),
            label: l.top + l.height / 2,
            cap: cap.top + cap.height / 2,
            font: `${fontSize} ${fontFamily} ${color}`,
          };
        });
        const pieces = [...footer.querySelectorAll('kbd, button')].map((e) => e.getBoundingClientRect());
        return {
          hints,
          results: bottom - top,
          footer: footer.getBoundingClientRect().height,
          footerCut: footer.scrollHeight - footer.clientHeight,
          currentShown: current.top >= top && current.bottom <= bottom + 0.5,
          helpCut: help.scrollHeight - help.clientHeight,
          lettersShown: [...help.querySelectorAll('kbd')].filter(
            (cap) => cap.getBoundingClientRect().bottom <= help.getBoundingClientRect().bottom,
          ).length,
          inside:
            pieces.every((r) => r.left >= box.left && r.right <= box.right) &&
            footer.getBoundingClientRect().bottom <= box.bottom &&
            (footer.scrollHeight > footer.clientHeight || hints.every((h) => h.label > bottom && h.label < box.bottom)),
          scrolls: el.scrollWidth > el.clientWidth || footer.scrollWidth > footer.clientWidth,
        };
      });
    const expectFit = async (palette: Locator, what: string, hintCount: number) => {
      await settled(palette.page());
      const fit = await measure(palette);
      what += `: ${JSON.stringify(fit)}`;
      assert.equal(fit.hints.length, hintCount, what);
      assert.equal(new Set(fit.hints.map((h) => h.font)).size, 1, what);
      for (const hint of fit.hints) {
        assert(Math.abs(hint.label - hint.cap) <= 1, what);
        const row = fit.hints.filter((other) => other.row === hint.row);
        assert(row.every((other) => Math.abs(hint.label - other.label) <= 0.5), what);
      }
      assert(fit.inside && !fit.scrolls && fit.currentShown, what);
      return { ...fit, what };
    };
    for (const colorScheme of ['dark', 'light'] as const) {
      await setColorScheme(page, colorScheme);
      for (const [width, height, lines] of [[1280, 800, 1], [600, 800, 1], [320, 568, 2]]) {
        await page.setViewportSize({ width, height });
        await openGoTo();
        await type('e ');
        // Into the epic, where the empty field adds Backspace's hint.
        await page.keyboard.press('Tab');
        await dialog.getByRole('button', { name: 'backspace: every level', exact: true }).waitFor();
        for (const help of [false, true]) {
          if (help) await page.keyboard.press('Control+/');
          const fit = await expectFit(dialog, `${colorScheme} ${width}×${height}, help ${help}`, 6);
          assert.equal(new Set(fit.hints.map((h) => h.row)).size, lines, fit.what);
          const row = dialog.locator('[data-go-to-hints]');
          const end = await row.evaluate((el) => el.getBoundingClientRect().right);
          const close = await row.getByRole('button', { name: 'esc: close' }).boundingBox();
          assert(close && Math.abs(end - close.x - close.width) < 1, fit.what);
          assert(fit.helpCut <= 0 && fit.results >= 150, fit.what);
        }
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
      }
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // A touch screen, then with the room an open keyboard leaves.
    const context = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
    const phone = await context.newPage();
    phone.on('pageerror', (error) => errors.push(error.message));
    await phone.goto(url);
    await phone.getByLabel('Access token').fill(token);
    await phone.getByRole('button', { name: 'Connect', exact: true }).tap();
    await waitForAsync(phone, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions.length >= 3;
    });
    const palette = phone.getByRole('dialog', { name: 'Go to', exact: true });
    const field = palette.getByRole('combobox', { name: 'Go to' });
    const toggle = palette.getByRole('button', { name: 'ctrl+/: Filter by type', exact: true });
    await phone.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setGoToOpen(true);
    });
    await palette.waitFor();
    await field.fill('s ');
    await settled(phone);
    const options = palette.getByRole('option');
    const last = (await options.count()) - 1;
    assert(last >= 5, `only ${last + 1} rows`);
    for (const height of [664, 380, 300]) {
      await phone.setViewportSize({ width: 390, height });
      await settled(phone);
      // The last row, which opening the help would cover.
      for (let i = 0; i <= last && (await options.nth(last).getAttribute('data-highlighted')) === null; i++) {
        await field.press('ArrowDown');
        await settled(phone);
      }
      assert.notEqual(await options.nth(last).getAttribute('data-highlighted'), null);
      const row = await field.getAttribute('aria-activedescendant');
      for (const shown of [true, false]) {
        await toggle.tap();
        await settled(phone);
        assert.equal(await toggle.getAttribute('aria-expanded'), String(shown));
        const fit = await expectFit(palette, `touch 390×${height}, help ${shown}`, 5);
        assert(fit.results >= 60, fit.what);
        // Where the help has to scroll, the letters show first.
        assert.equal(fit.lettersShown, shown ? 5 : 0, fit.what);
        if (height > 300) assert(fit.helpCut <= 0, fit.what);
        assert.equal(await field.inputValue(), 's ');
        assert.equal(await field.getAttribute('aria-activedescendant'), row);
        assert(await field.evaluate((el) => el === document.activeElement), 'the tap took focus from the field');
      }
    }
    // Into a session, where Backspace adds a hint. What doesn't fit scrolls.
    for (const [width, height] of [[390, 300], [320, 300], [320, 280], [320, 250]]) {
      await phone.setViewportSize({ width, height });
      await field.fill('s ');
      await settled(phone);
      await field.press('Tab');
      await palette.getByRole('button', { name: 'backspace: every level', exact: true }).waitFor();
      for (const shown of [false, true]) {
        if (shown) await toggle.tap();
        const fit = await expectFit(palette, `in a session, touch ${width}×${height}, help ${shown}`, 6);
        assert.equal(fit.lettersShown, shown ? 5 : 0, fit.what);
        for (const hint of await palette.locator('[data-go-to-hints] button').all()) {
          await hint.scrollIntoViewIfNeeded();
          const hit = await hint.evaluate((el) => {
            const { left, top, width, height } = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
          });
          assert(hit, `${await hint.getAttribute('aria-label')} is out of reach, ${fit.what}`);
        }
        assert((await expectFit(palette, `${fit.what}, scrolled`, 6)).currentShown);
      }
      await toggle.tap();
      await field.press('Backspace');
      await palette.getByRole('button', { name: 'backspace: every level', exact: true }).waitFor({ state: 'detached' });
    }
    await context.close();
  });

  await step('Tab lists children, Shift+Tab the parent’s level, and Enter opens a pane', async () => {
    await openGoTo();
    await type('e ');
    await page.keyboard.press('Tab');
    await settled(page);
    assert.equal(await input.inputValue(), '');
    assert.deepEqual(await rows(), [`task:${frame}`, `task:${bar}`].sort((a, b) => a.localeCompare(b)));
    assert.equal(await context(), `in E${epic}`);
    assert.deepEqual(await heading(), [`E${epic} Revamp navigation`]);
    await expectSelected((await rows())[0]!);
    // A kind with nothing in the level says so.
    await type('p ');
    await dialog.getByText('No panes here.', { exact: true }).waitFor();
    await type('');
    // Backspace's hint shows only while the field is empty, which is when it works.
    const leave = dialog.getByRole('button', { name: 'backspace: every level', exact: true });
    await leave.waitFor();
    await type('loc');
    await leave.waitFor({ state: 'detached' });
    await type('');
    // Up from a task: its epic, among the epics.
    await page.keyboard.press('Shift+Tab');
    await settled(page);
    assert.deepEqual(await heading(), ['Epics']);
    await expectSelected(`epic:${epic}`);

    // A session's windows, then a window's panes.
    const sessions = await session('charlie');
    const win = sessions.windows[0];
    // Backspace in the empty field goes back to every level.
    await page.keyboard.press('Backspace');
    await settled(page);
    assert.deepEqual(await heading(), ['Recent']);
    await type('s charlie');
    await expectSelected(`session:${sessions.id}`);
    await page.keyboard.press('Shift+Tab');
    await expectSelected(`session:${sessions.id}`);
    assert.equal(await input.inputValue(), '');
    assert.deepEqual(await heading(), ['Sessions']);
    assert((await rows()).includes(`session:${bravo.id}`));
    await page.keyboard.press('Tab');
    await expectSelected(`window:${win.id}`);
    assert.deepEqual(await heading(), ['charlie']);
    await page.keyboard.press('Tab');
    assert.deepEqual(await heading(), ['charlie:editor']);
    assert.equal(await context(), 'in charlie:editor');
    assert.deepEqual(await rows(), [`pane:${win.panes[0].id}`, `pane:${win.panes[1].id}`]);
    assert.equal(await dialog.locator('[data-go-to-kind]').first().textContent(), ':editor.0');
    // Shift+Tab from a pane goes to its window, among its session's windows.
    await page.keyboard.press('Shift+Tab');
    await expectSelected(`window:${win.id}`);
    await page.keyboard.press('Tab');
    const active = win.panes[win.active_pane].id;
    const other = win.panes.find((p) => p.id !== active)!.id;
    const hovered = dialog.getByRole('option').filter({ has: page.locator(`[data-go-to-row="pane:${active}"]`) });
    await hovered.hover();
    await page.keyboard.press(win.panes[0].id === other ? 'ArrowUp' : 'ArrowDown');
    await expectSelected(`pane:${other}`);
    assert(await hovered.evaluate((row) => row.matches(':hover')));
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await terminalShows('/s/charlie/w/editor');
    await page.waitForFunction(
      (pane) => document.activeElement?.closest('[data-pane-id]')?.getAttribute('data-pane-id') === pane,
      other,
    );
  });

  await step('reopening starts over: no query, no level', async () => {
    await openGoTo();
    await type('t ');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await openGoTo();
    assert.equal(await input.inputValue(), '');
    assert.equal(await context(), 'all kinds');
    assert.deepEqual(await heading(), ['Recent']);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  });

  await step('the selection follows its result through live changes, else keeps its position', async () => {
    const shown = await session('bravo');
    const tests = shown.windows.find((w) => w.name === 'tests')!;
    const build = shown.windows.find((w) => w.name === 'build')!;
    await openGoTo();
    await type('s bravo');
    const list = await rows();
    assert.equal(list[0], `session:${shown.id}`);
    // tests after build, so build's going moves it up.
    assert(list.indexOf(`window:${tests.id}`) > list.indexOf(`window:${build.id}`), String(list));
    for (let i = 0; i < list.indexOf(`window:${tests.id}`); i++) await page.keyboard.press('ArrowDown');
    await expectSelected(`window:${tests.id}`);
    // An earlier row goes: the selection stays on tests.
    await remove(`windows/${build.id}`);
    await expectSelected(`window:${tests.id}`);
    // A rename keeps it too.
    await post(`windows/${tests.id}/rename`, { name: 'bravo-tests' });
    await expectSelected(`window:${tests.id}`);
    // It goes: the row now in its place, or the last.
    await remove(`windows/${tests.id}`);
    const after = await rows();
    await expectSelected(after[after.length - 1]!);
    // No rows clears it; Enter does nothing until matches return.
    await type('s nothing-matches');
    assert.deepEqual(await rows(), []);
    await dialog.getByText('Nothing matches', { exact: false }).waitFor();
    await page.keyboard.press('Enter');
    assert(await dialog.isVisible());
    await type('s bravo');
    await expectSelected(`session:${shown.id}`);
    // Rows that come back live, with no edit, start at the first, not at the old position.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await type('s zzzq');
    assert.deepEqual(await rows(), []);
    for (const name of ['zzzq1', 'zzzq2']) await post('sessions', { name });
    const first = await session('zzzq1');
    await expectSelected(`session:${first.id}`);
    await remove(`sessions/${first.id}`);
    const second = await session('zzzq2');
    await expectSelected(`session:${second.id}`);
    await page.keyboard.press('Shift+Tab');
    await expectSelected(`session:${second.id}`);
    const level = await rows();
    const index = level.indexOf(`session:${second.id}`);
    await remove(`sessions/${second.id}`);
    await expectSelected(level[index + 1] ?? level[index - 1]!);
    assert.deepEqual(await rows(), level.filter((id) => id !== `session:${second.id}`));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  });

  await step('long names keep the field and the path in view', async () => {
    const name = 'my-long-repository-name-for-the-frontend';
    const created = await api('sessions', { name, window_name: 'my-long-window-for-test-0' });
    await settled(page);
    const fieldWidth = () => input.evaluate((el) => el.getBoundingClientRect().width);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await openGoTo();
      await type('s my-long-repository');
      await expectSelected(`session:${created.id}`);
      // Down to the windows, then the panes: the level's name is cut, the field keeps its room.
      for (const level of ['window:', 'pane:']) {
        await page.keyboard.press('Tab');
        await settled(page);
        assert((await rows())[0]?.startsWith(level), String(await rows()));
        assert((await fieldWidth()) >= 80, `the field is ${await fieldWidth()}px wide at ${width}px`);
        assert.match((await context()) ?? '', /^in /);
      }
      await page.keyboard.type('0');
      await settled(page);
      assert.equal(await input.inputValue(), '0');
      assert((await fieldWidth()) >= 80, `the field is ${await fieldWidth()}px wide at ${width}px`);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // A long title gives way to its path.
    const long = (await draft(`Navigation ${'with a very long title that goes on '.repeat(3)}and on`, epic)).id;
    await settled(page);
    await openGoTo();
    await type('t very long title');
    const path = dialog.locator(`[data-go-to-row="task:${long}"] [data-go-to-path]`);
    const shown = await path.evaluate((el) => ({
      width: el.getBoundingClientRect().width,
      cut: el.scrollWidth > el.clientWidth,
    }));
    assert(shown.width > 0 && !shown.cut, JSON.stringify(shown));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  });

  await step('results fit at 390 and 320px, paths below titles', async () => {
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setGoToOpen(true);
      });
      await dialog.waitFor();
      await type('navigation');
      const fit = await dialog.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const rows = [...el.querySelectorAll<HTMLElement>('[data-go-to-row]')].map((row) => {
          const r = row.getBoundingClientRect();
          const title = row.querySelector('[data-go-to-title]')!.getBoundingClientRect();
          const path = row.querySelector('[data-go-to-path]')?.getBoundingClientRect();
          const dot = row.querySelector('[data-go-to-state]')?.getBoundingClientRect();
          return {
            id: row.dataset.goToRow,
            inside: [title, path, dot].every((b) => !b || (b.left >= r.left - 0.5 && b.right <= r.right + 0.5)),
            below: !path || path.top >= title.bottom - 0.5,
          };
        });
        return {
          rows,
          inView: box.left >= 0 && box.right <= innerWidth,
          scrolls: document.documentElement.scrollWidth > innerWidth || el.scrollWidth > el.clientWidth,
        };
      });
      const what = `${width}px: ${JSON.stringify(fit)}`;
      assert(fit.rows.length >= 2, what);
      assert(fit.rows.every((row) => row.inside && row.below), what);
      assert(fit.inView && !fit.scrolls, what);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  assert.deepEqual(errors, []);
  console.log('PASS go to');
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
