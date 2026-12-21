/** Sessions (prefix + s) by keyboard on reopening and during live changes. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { command, focusName, launchBrowser, settled, step, waitForAsync, writeConfig } from './browser-test-utils';
import type { SessionSnapshot } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

writeConfig('session-sort = "created"\nwindow-sort = "alphabetical"\n');

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-switcher-test-')));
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
    const state = useStore.getState();
    return state.terminals.size > 0 && state.config?.session_sort === 'created';
  });

  const first = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions[0].id as string;
  });
  await command(page, { type: 'rename_session', session_id: first, name: 'alpha' });
  for (const name of ['bravo', 'charlie', 'delta']) await command(page, { type: 'create_session', name });
  await page.goto(`${url}/s/alpha`);
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions.length === 4;
  });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Terminal');
  await settled(page);

  const dialog = page.locator('dialog[open]');
  const rows = () =>
    dialog.locator('[data-switcher-row]').evaluateAll((els) => els.map((el) => el.dataset.switcherRow));
  const selected = () => dialog.locator('[data-switcher-row][data-selected]').getAttribute('data-switcher-row');
  const session = (name: string) =>
    page.evaluate(async (name) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions.find((s: SessionSnapshot) => s.name === name) as SessionSnapshot;
    }, name);
  const activeWindow = async (name: string) => {
    const sess = await session(name);
    return sess.windows[sess.active_window].name;
  };
  const terminalFocused = (session: string) =>
    page.waitForFunction(
      (session) =>
        location.pathname.startsWith(`/s/${session}/`) &&
        document.activeElement?.getAttribute('aria-label') === 'Terminal',
      session,
    );
  const openSwitcher = async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('s');
    await dialog.waitFor();
    await settled(page);
  };
  const expectSelection = async (label: string, preview: string) => {
    await settled(page);
    assert.equal(await selected(), label);
    assert(
      await dialog.evaluate((el) => el.contains(document.activeElement)),
      `focus is in the dialog, not ${await focusName(page)}`,
    );
    const row = dialog.locator('[data-switcher-row][data-selected]');
    assert(
      await row.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        return [r.top + 1, r.bottom - 1].every((y) => el.contains(document.elementFromPoint(x, y)));
      }),
      'the selected row is in view',
    );
    await page.waitForFunction(
      (text) => document.querySelector('dialog[open] [data-switcher-preview]')?.textContent === text,
      preview,
    );
  };
  /** The fresh tree: all sessions, collapsed, `session` selected and previewed, keys on the dialog. */
  const expectReopened = async (session: string) => {
    assert.deepEqual(await rows(), ['alpha', 'bravo', 'charlie', 'delta']);
    await expectSelection(session, `0: ${await activeWindow(session)}`);
  };

  await step('a filtered switch to a later session, then reopening, selects it', async () => {
    await openSwitcher();
    await expectReopened('alpha');
    await page.keyboard.press('/');
    await page.keyboard.type('charlie');
    await settled(page);
    assert.deepEqual(await rows(), ['charlie', `charlie:${await activeWindow('charlie')}`]);
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('charlie');

    await openSwitcher();
    await expectReopened('charlie');
    // Keys work without a click or Tab.
    await page.keyboard.press('ArrowDown');
    await settled(page);
    assert.equal(await selected(), 'delta');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await settled(page);
    assert.equal(await selected(), 'bravo');
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('bravo');
  });

  await step('/ filters at once on reopening, and Escape closes the filter, then the dialog', async () => {
    await openSwitcher();
    await expectReopened('bravo');
    await page.keyboard.press('/');
    await page.getByRole('textbox', { name: 'Filter sessions' }).waitFor();
    await page.keyboard.type('delta');
    await settled(page);
    assert.deepEqual(await rows(), ['delta', `delta:${await activeWindow('delta')}`]);
    await page.keyboard.press('Escape');
    await settled(page);
    assert.equal(await page.getByRole('textbox', { name: 'Filter sessions' }).count(), 0);
    assert(await dialog.evaluate((el) => el.contains(document.activeElement)), 'focus stays in the dialog');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('bravo');
  });

  await step('the preview frames the active pane in the active line gray, not blue', async () => {
    await openSwitcher();
    const frame = dialog.locator('[data-thumbnail-active]');
    await frame.waitFor();
    const measure = () =>
      frame.evaluate(async (el) => {
        // Finish the frame's color transition.
        for (const animation of el.getAnimations()) animation.finish();
        const { activeLineColor, contrastRatio } = await import('/src/lib/astryx-theme.ts' as string);
        const { useStore } = await import('/src/state/store.tsx' as string);
        const theme = useStore.getState().config.theme;
        const hex = (color: string) => {
          const probe = document.createElement('div');
          probe.style.color = color;
          document.body.append(probe);
          const rgb = getComputedStyle(probe).color.match(/\d+/g)!.slice(0, 3);
          probe.remove();
          return `#${rgb.map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
        };
        const border = hex(getComputedStyle(el).borderTopColor);
        // The first opaque fill behind the frame.
        let under = el.parentElement!;
        while (getComputedStyle(under).backgroundColor.match(/[\d.]+/g)?.[3] !== undefined) {
          under = under.parentElement!;
        }
        const fill = hex(getComputedStyle(under).backgroundColor);
        return {
          border,
          expected: hex(activeLineColor(theme)),
          blue: hex(theme.blue),
          ratio: contrastRatio(border, fill) as number,
        };
      });
    const expectGray = async (when: string) => {
      const { border, expected, blue, ratio } = await measure();
      assert.equal(border, expected, when);
      assert.notEqual(border, blue, when);
      assert(ratio >= 3, `${when}: frame contrast on the dialog is ${ratio.toFixed(2)}`);
    };
    await expectGray('at rest');
    // Hover doesn't replace the active pane's frame.
    await frame.hover();
    await settled(page);
    await expectGray('hovered');
    await page.mouse.move(0, 0);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('bravo');
  });

  await step('reopening after expanding a session starts collapsed on the attached one', async () => {
    await openSwitcher();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await settled(page);
    assert.equal(await selected(), `charlie:${await activeWindow('charlie')}`);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('bravo');

    await openSwitcher();
    await expectReopened('bravo');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await settled(page);
    assert.equal(await selected(), 'delta');
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('delta');
  });

  // The REST client changes the tree while the keyboard stays on the dialog.
  const headers = { Authorization: `Bearer ${token}` };
  const remove = async (path: string) => {
    assert((await page.request.delete(`${url}/api/${path}`, { headers })).ok());
    await settled(page);
  };
  const post = async (path: string, name: string) => {
    assert((await page.request.post(`${url}/api/${path}`, { headers, data: { name } })).ok());
    await settled(page);
  };
  const expectWindow = async (name: string, windowName: string) => {
    await settled(page);
    const sess = await session(name);
    const win = sess.windows[sess.active_window];
    assert.equal(win.name, windowName);
    await page.waitForFunction(
      (paneId) =>
        document.activeElement?.getAttribute('aria-label') === 'Terminal' &&
        document.activeElement.closest('[data-pane-id]')?.getAttribute('data-pane-id') === paneId,
      win.panes[win.active_pane].id,
    );
    assert.equal(new URL(page.url()).pathname, `/s/${name}/w/${windowName}`);
  };
  const enterOpens = async (name: string, windowName: string) => {
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await expectWindow(name, windowName);
  };

  const charlie = await session('charlie');
  const work = charlie.windows[0].id;
  await post(`windows/${work}/rename`, 'work');
  await step('a session stays selected when an earlier session closes', async () => {
    await openSwitcher();
    await page.keyboard.press('ArrowUp');
    await expectSelection('charlie', '0: work');
    await remove(`sessions/${(await session('bravo')).id}`);
    assert.deepEqual(await rows(), ['alpha', 'charlie', 'delta']);
    await expectSelection('charlie', '0: work');
    await enterOpens('charlie', 'work');
  });

  const windows = `sessions/${charlie.id}/windows`;
  await post(windows, 'build');
  await post(windows, 'logs');
  const [, build, logs] = (await session('charlie')).windows;
  await step('a window follows its ID through live changes and Enter uses its new backend index', async () => {
    await page.setViewportSize({ width: 1280, height: 260 });
    await openSwitcher();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expectSelection('charlie:build', '0: build');
    await remove(`sessions/${first}`);
    await expectSelection('charlie:build', '0: build');
    await post(windows, 'app');
    await expectSelection('charlie:build', '1: build');
    await post(`windows/${build.id}/rename`, 'tests');
    await expectSelection('charlie:tests', '2: tests');
    // Removing work changes the backend index from 1 to 0, leaving the display index at 2.
    await remove(`windows/${work}`);
    await expectSelection('charlie:tests', '2: tests');
    await enterOpens('charlie', 'tests');
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  await step('a removed selection hands off to its neighbor and arrows move from the visible fallback', async () => {
    await openSwitcher();
    await page.keyboard.press('ArrowRight');
    await dialog.locator('[data-switcher-row="charlie:logs"]').click();
    await expectSelection('charlie:logs', '1: logs');
    await post(windows, 'docs');
    await expectSelection('charlie:logs', '2: logs');
    await remove(`windows/${logs.id}`);
    await expectSelection('charlie:tests', '2: tests');
    await page.keyboard.press('ArrowDown');
    await settled(page);
    assert.equal(await selected(), 'delta');
    await remove(`sessions/${(await session('delta')).id}`);
    await expectSelection('charlie:tests', '2: tests');
    await post('sessions', 'echo');
    await expectSelection('charlie:tests', '2: tests');
    await page.keyboard.press('ArrowDown');
    const echoWindow = await activeWindow('echo');
    await expectSelection('echo', `0: ${echoWindow}`);
    await enterOpens('echo', echoWindow);
  });

  await step('an empty filter result clears selection until matches return', async () => {
    await openSwitcher();
    await page.keyboard.press('/');
    const filter = page.getByRole('textbox', { name: 'Filter sessions' });
    await filter.fill('charlie');
    await page.keyboard.press('ArrowDown');
    await expectSelection('charlie:app', '0: app');
    await remove(`sessions/${charlie.id}`);
    assert.deepEqual(await rows(), []);
    await dialog.getByText('No window.', { exact: true }).waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await post('sessions', 'charlie');
    await expectSelection('charlie', `0: ${await activeWindow('charlie')}`);
    await filter.fill('');
    await expectSelection('echo', `0: ${await activeWindow('echo')}`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await terminalFocused('echo');
  });

  await step('closing the previewed active window shows its successor without a gap', async () => {
    const echo = await session('echo');
    await post(`sessions/${echo.id}/windows`, 'zulu');
    await openSwitcher();
    const shown = (await session('echo')).windows[(await session('echo')).active_window];
    await expectSelection('echo', `1: ${shown.name}`);
    await dialog.evaluate((el) => {
      const w = window as unknown as { previewGap: boolean };
      w.previewGap = false;
      new MutationObserver(() => {
        if (el.textContent?.includes('No window.')) w.previewGap = true;
      }).observe(el, { childList: true, subtree: true, characterData: true });
    });
    await remove(`windows/${shown.id}`);
    await expectSelection('echo', `0: ${await activeWindow('echo')}`);
    assert.equal(await page.evaluate(() => (window as unknown as { previewGap: boolean }).previewGap), false);
    await enterOpens('echo', await activeWindow('echo'));
  });

  await step('sidebar windows follow changes in another session and use live backend indices', async () => {
    const nav = page.locator('.btm-side-nav:visible');
    const other = await session('charlie');
    const path = `sessions/${other.id}/windows`;
    await nav.getByRole('button', { name: 'Expand sidebar' }).click();
    await post(`windows/${other.windows[0].id}/rename`, 'zulu');
    await post(path, 'build');
    await nav.getByText('0 · build', { exact: true }).waitFor();
    await nav.getByText('1 · zulu', { exact: true }).waitFor();
    await nav.getByRole('button', { name: 'Collapse sidebar' }).click();

    const build = (await session('charlie')).windows[1];
    await post(`windows/${build.id}/rename`, 'tests');
    await post(path, 'app');
    // Removing zulu shifts tests to backend index 0 while its label stays at 1.
    await remove(`windows/${other.windows[0].id}`);
    await nav.getByRole('button', { name: 'charlie', exact: true }).hover();
    await page.getByRole('button', { name: '1 · tests', exact: true }).click();
    await expectWindow('charlie', 'tests');

    await page.setViewportSize({ width: 760, height: 800 });
    await page.getByRole('toolbar', { name: 'Terminal controls' }).getByRole('button').first().click();
    const drawer = page.locator('dialog.btm-side-nav');
    await drawer.getByRole('button', { name: '0 · app', exact: true }).click();
    await drawer.waitFor({ state: 'hidden' });
    await expectWindow('charlie', 'app');

    await page.setViewportSize({ width: 1280, height: 800 });
    await nav.getByRole('button', { name: 'Expand sidebar' }).click();
    const tests = nav.getByRole('button', { name: '1 · tests', exact: true });
    await tests.press('Enter');
    await expectWindow('charlie', 'tests');
    assert.equal(await tests.getAttribute('aria-current'), 'page');
  });

  await step('repository tokens are whole, below the name, on narrow screens', async () => {
    const repos = ['astryx', 'nix-config', 'customer-dashboard'].map((name) => {
      const repo = path.join(parent, name);
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      return repo;
    });
    const name = 'customer-dashboard-redesign';
    const create = async (route: string, data: object) => {
      const response = await page.request.post(`${url}/api/${route}`, { headers, data });
      assert(response.ok(), await response.text());
      return (await response.json()) as { id: string };
    };
    const { id } = await create('sessions', { name, cwd: repos[0], window_name: 'server' });
    for (const cwd of repos.slice(1))
      await create(`sessions/${id}/windows`, { name: path.basename(cwd), cwd, select: false });
    await waitForAsync(
      page,
      async (id) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const sess = useStore.getState().allSessions.find((s: SessionSnapshot) => s.id === id) as SessionSnapshot;
        return sess?.windows.length === 3 && sess.windows.every((w) => w.panes[0].git);
      },
      id,
    );
    // Attached, so its row has the most tokens.
    await page.goto(`${url}/s/${name}`);
    await terminalFocused(name);
    const row = dialog.locator(`[data-switcher-row="${name}"]`);
    const measure = (label: string) =>
      dialog.locator(`[data-switcher-row="${label}"]`).evaluate((el) => {
        const row = el.getBoundingClientRect();
        const name = el.querySelector('.btm-mono')!.getBoundingClientRect();
        const tokens = [...el.querySelectorAll<HTMLElement>('button .astryx-token')].map((token) => {
          const box = token.getBoundingClientRect();
          return {
            text: token.textContent,
            below: box.top >= name.bottom,
            inside: box.left >= row.left && box.right <= row.right && box.bottom <= row.bottom,
            cut: [token, ...token.querySelectorAll<HTMLElement>('*')].some(
              (part) => part.clientWidth > 0 && part.scrollWidth > part.clientWidth,
            ),
          };
        });
        return { tokens, scrolls: document.querySelector('dialog[open]')!.scrollWidth > innerWidth };
      });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setSwitcherOpen(true);
      });
      await row.waitFor();
      await row.click();
      await dialog.locator(`[data-switcher-row="${name}:customer-dashboard"]`).waitFor();
      await settled(page);
      for (const [label, texts] of [
        [name, [/^(astryx|nix-config|customer-dashboard)$/, /^(astryx|nix-config|customer-dashboard)$/, /^\+1$/, /^attached$/]],
        [`${name}:customer-dashboard`, [/^main$/]],
      ] as const) {
        const { tokens, scrolls } = await measure(label);
        const what = `${label} at ${width}px: ${JSON.stringify(tokens)}`;
        assert.equal(tokens.length, texts.length, what);
        texts.forEach((text, i) => assert.match(tokens[i].text ?? '', text, what));
        assert(tokens.every((token) => token.below && token.inside && !token.cut), what);
        assert(!scrolls, `the dialog fits at ${width}px`);
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    }
    // With room, they share the name's line.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setSwitcherOpen(true);
    });
    await row.waitFor();
    await settled(page);
    const { tokens } = await measure(name);
    assert.equal(tokens.length, 3, JSON.stringify(tokens));
    assert(tokens.every((token) => !token.below), JSON.stringify(tokens));
  });

  assert.deepEqual(errors, []);
  console.log('PASS session switcher');
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
