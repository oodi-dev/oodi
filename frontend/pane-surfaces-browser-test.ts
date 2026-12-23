/**
 * Surfaces over panes (editors, the browser): their frames, toggles, failures and focus. Run through
 * browser-test-stack.ts, whose stub programs all fail to start.
 */
// browser-test-stack: surface-stubs
import { checkFilename } from './filename-checks';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit, type Locator, type Page, type WebSocketRoute } from 'playwright';
import { command, launchBrowser, poll, settled, step, waitForAsync, writeConfig } from './browser-test-utils';
import { checkSurfaceNotifications } from './surface-notification-checks';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-pane-surfaces-')));
const file = path.join(dir, 'notes.txt');
writeFileSync(file, 'notes\n');

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Starts wait here while held, for a test to answer.
  const held = new Map<string, WebSocketRoute>();
  /** Addresses asked of the held browser. */
  let navigated: string[] = [];
  let hold = false;
  for (const name of ['nvim', 'browser']) {
    await page.routeWebSocket(new RegExp(`/ws/${name}(\\?|$)`), (ws) => {
      if (!hold) return void ws.connectToServer();
      navigated = [];
      ws.onMessage((message) => {
        const { type, url } = name === 'browser' ? JSON.parse(String(message)) : {};
        if (type === 'navigate') navigated.push(url);
      });
      held.set(name, ws);
    });
  }
  const post = async (route: string, data: unknown) => {
    const response = await page.request.post(`${url}${route}`, { headers: { Authorization: `Bearer ${token}` }, data });
    assert(response.ok(), `${route}: ${response.status()}`);
  };
  /** What the page typed into each terminal, and by command into any. */
  const typed: { pane: string; text: string }[] = [];
  page.on('websocket', (ws) =>
    ws.on('framesent', ({ payload }) => {
      const text = String(payload);
      const id = /\/ws\/pane\/([^/?]+)/.exec(ws.url())?.[1];
      if (id) typed.push({ pane: id, text });
      else if (text.includes('"write_pane_input"')) typed.push({ pane: JSON.parse(text).pane_id, text });
    }),
  );
  /** Whether typing `key` reached the pane's shell. */
  const reached = (id: string, key: string) => typed.some(({ pane, text }) => pane === id && text === key);
  const written = () => typed.filter(({ text }) => text.includes('"write_pane_input"')).map(({ pane }) => pane);
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const terminals = page.locator('[data-pane-id] .btm-wterm');
  await terminals.first().waitFor();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('%');
  await poll(async () => (await terminals.count()) === 2, { message: 'two panes' });
  const panes = await page.$$eval('[data-pane-id][style]', (els) => els.map((el) => el.getAttribute('data-pane-id')!));
  assert.equal(panes.length, 2);

  /** One screen pixel. */
  const pixel = async (x: number, y: number) => {
    await settled(page);
    return (await page.screenshot({ clip: { x, y, width: 1, height: 1 }, animations: 'disabled' })).toString('base64');
  };
  const box = async (id: string) =>
    (await page.locator(`[data-pane-id="${id}"][style]:not([data-native-editor])`).boundingBox())!;
  const openEditor = async (id: string) => {
    await post(`/api/panes/${id}/open-editor`, { path: file, line: 1, editor: 'native' });
    await page.locator(`[data-editor-pane="${id}"]`).waitFor();
  };

  await step('the active pane line and current window tab are gray from the text color, not blue', async () => {
    const colors = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { activeLineColor } = await import('/src/lib/astryx-theme.ts' as string);
      const theme = useStore.getState().config.theme;
      const css = (color: string) => {
        const probe = document.createElement('div');
        probe.style.color = color;
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      };
      const background = (selector: string) => getComputedStyle(document.querySelector(selector)!).backgroundColor;
      return {
        expected: css(activeLineColor(theme)),
        blue: css(theme.blue),
        line: background('[data-pane-line]'),
        tab: background('[data-location-bar] .astryx-tab-indicator[data-selected]'),
      };
    });
    assert.notEqual(colors.expected, colors.blue);
    assert.equal(colors.line, colors.expected, 'the active pane line');
    assert.equal(colors.tab, colors.expected, 'the current window tab');
  });

  await step('editors on both sides of a split keep the hairline between them', async () => {
    const [left, right] = (await Promise.all(panes.map(box))).sort((a, b) => a.x - b.x);
    const x = Math.round(left.x + left.width);
    const y = Math.round(left.y + left.height / 2);
    assert.equal(Math.round(right.x) - x, 1, 'panes are 1px apart');
    const hairline = await pixel(x, y);
    assert.notEqual(hairline, await pixel(x - 4, y), 'terminals have a hairline');
    for (const id of panes) await openEditor(id);
    assert.equal(await pixel(x, y), hairline, 'editors lost the hairline');
  });

  await step('the focus line keeps its color on a narrow screen as surfaces open', async () => {
    const id = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      const window = session.windows[session.active_window];
      return window.panes[window.active_pane].id as string;
    });
    const wide = await page.locator(`[data-editor-pane="${id}"]`).evaluate((el) => getComputedStyle(el).borderTopColor);
    await page.setViewportSize({ width: 600, height: 800 });
    await poll(async () => (await box(id)).x < 1, { message: 'the pane fills the window' });
    const narrow = await page
      .locator(`[data-editor-pane="${id}"]`)
      .evaluate((el) => getComputedStyle(el).borderTopColor);
    assert.notEqual(narrow, wide, 'alone on screen, a pane of several shows as zoomed');
    const { x, y } = await box(id);
    const line = await pixel(x + 8, y);
    for (const surface of ['Nvim', 'Browser']) {
      await page.evaluate(
        async ({ surface, id }) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState()[`set${surface}Open`](true, id);
        },
        { surface, id },
      );
      // It covers the native editor.
      await waitForAsync(
        page,
        async ({ surface, id }) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const state = useStore.getState();
          const editor = document.querySelector(`[data-editor-pane="${id}"]`)!;
          return (
            state[`${surface.toLowerCase()}Open`] &&
            state[`${surface.toLowerCase()}Rect`]?.paneId === id &&
            getComputedStyle(editor).visibility === 'hidden'
          );
        },
        { surface, id },
      );
      assert.equal(await pixel(x + 8, y), line, `${surface}'s focus line`);
    }
  });

  const pageOf = (target: Page) => {
    const bar = target.getByRole('toolbar', { name: 'Terminal controls' });
    return {
      toggle: (name: string, pressed: boolean) => bar.getByRole('button', { name, exact: true, pressed }).waitFor(),
      click: (name: string) => bar.getByRole('button', { name, exact: true }).click(),
      status: (surface: string) => target.locator(`[data-surface-status="${surface}"]`),
      inTerminal: (id: string) =>
        waitForAsync(
          target,
          (id) => !!document.activeElement?.closest(`[data-pane-id="${id}"] [data-pane-terminal]`),
          id,
        ),
      onRetry: (surface: string) =>
        waitForAsync(
          target,
          (surface) =>
            document.activeElement?.textContent === 'Retry' &&
            !!document.activeElement.closest(`[data-surface-status="${surface}"]`),
          surface,
        ),
    };
  };
  const activePane = (target: Page) =>
    target.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      const win = session.windows[session.active_window];
      return win.panes[win.active_pane].id as string;
    });
  const useEditor = async (editor: string) => {
    writeConfig(`editor = "${editor}"\n`);
    await waitForAsync(
      page,
      async (editor) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().config?.editor === editor;
      },
      editor,
    );
    await settled(page);
  };
  /** Times the server ran `program`. */
  const runs = (program: string) => {
    let log = '';
    try {
      log = readFileSync(process.env.OODI_TEST_SURFACES!, 'utf8');
    } catch {}
    return log.split('\n').filter((line) => line.startsWith(`${program} `) && !/ --version/.test(line)).length;
  };
  /** `target` is on screen, and a press at its center reaches it. */
  const pressable = async (target: Locator, what: string) => {
    const problem = await target.evaluate((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      const inside = left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
      if (inside && el.contains(hit)) return null;
      return `${JSON.stringify({ left, right, top, bottom })} hits ${hit?.outerHTML.slice(0, 200)}`;
    });
    assert.equal(problem, null, `${what}: ${problem}`);
  };
  // They cover controls in short windows for a while.
  const dismissNotifications = async (target: Page) => {
    await target.evaluate(async () => (await import('/src/lib/notifications.ts' as string)).dismissAllNotifications());
    await settled(target);
  };
  const { toggle, click, status, inTerminal, onRetry } = pageOf(page);
  const SURFACES = [
    {
      surface: 'neovim',
      program: 'nvim',
      open: 'Nvim',
      title: "Neovim didn't start",
      why: /^Neovim closed before it was ready \(exit status: 1\)\. Run `nvim`/,
    },
    {
      surface: 'vscode',
      program: 'code',
      open: 'Vscode',
      title: "VS Code didn't start",
      why: 'VS Code closed before it was ready (exit status: 1).',
    },
    {
      surface: 'browser',
      program: 'chromium',
      open: 'Browser',
      title: "The browser didn't start",
      why: 'Chromium closed before it was ready.',
    },
  ] as const;
  const openSurface = (target: Page, surface: (typeof SURFACES)[number], id: string) =>
    target.evaluate(
      async ({ open, id }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState()[`set${open}Open`](true, id);
      },
      { open: surface.open, id },
    );

  const sessionId = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions[0].id as string;
    });
  const pane = await activePane(page);
  const other = panes.find((id) => id !== pane)!;
  // The steps above left an editor over both.
  await command(page, { type: 'editor_view', pane_id: other, op: { kind: 'hide' } });
  await step('the toggles name and hide what covers the pane, whichever editor is configured', async () => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().hideEditorSurfaces(id);
    }, pane);
    await toggle('Hide editor', true);
    await toggle('Browser', false);
    await click('Hide editor');
    await toggle('Editor', false);
    await inTerminal(pane);
    await click('Editor');
    await toggle('Hide editor', true);

    // The browser over the editor: only the browser's toggle is pressed.
    await click('Browser');
    await toggle('Hide browser', true);
    await toggle('Editor', false);
    await click('Hide browser');
    await toggle('Browser', false);
    await toggle('Hide editor', true);

    // Another editor configured: its menu names the native one and hides it.
    await useEditor('neovim');
    await toggle('Editor', true);
    await click('Editor');
    const menu = page.getByRole('menu', { name: 'Editor' });
    await menu.getByRole('menuitem', { name: 'Show Neovim' }).waitFor();
    await menu.getByRole('menuitem', { name: /^Shut down Neovim/ }).waitFor();
    await menu.getByRole('menuitem', { name: 'Hide editor' }).click();
    await toggle('Neovim', false);
    await inTerminal(pane);

    // And the other way around, one layer at a time.
    await openEditor(pane);
    await click('Editor');
    await menu.getByRole('menuitem', { name: 'Show Neovim' }).click();
    await toggle('Neovim', true);
    await useEditor('native');
    await toggle('Hide Neovim', true);
    await click('Hide Neovim');
    await toggle('Hide editor', true);

    // Compact tools name it too.
    await page.setViewportSize({ width: 600, height: 800 });
    await click('Tools');
    await page.getByRole('menuitem', { name: 'Hide editor', exact: true }).click();
    await inTerminal(pane);
    await page.setViewportSize({ width: 1200, height: 800 });
    await toggle('Editor', false);
  });

  const accepted = await page.request.post(`${url}/api/vscode/license`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert(accepted.ok());
  const started = (program: string) =>
    program === 'nvim' || program === 'code' ? runs(program) : runs('google-chrome') + runs('chromium');
  for (const surface of SURFACES) {
    await step(`${surface.surface} explains a failed start, with Retry and Close`, async () => {
      await openSurface(page, surface, pane);
      const card = status(surface.surface);
      await card.getByText(surface.title, { exact: true }).waitFor();
      await card.getByText(surface.why, { exact: typeof surface.why === 'string' }).waitFor();
      await onRetry(surface.surface);
      await pressable(card.getByRole('button', { name: 'Retry' }), 'Retry');
      // Its raw prefix and an empty output leave nothing behind.
      assert.doesNotMatch(await card.innerText(), /os error|:\s*$/m);

      let before = started(surface.program);
      await page.keyboard.press('Enter');
      await poll(() => started(surface.program) > before, { message: 'Enter retried' });
      await onRetry(surface.surface);

      // Nothing pressed on the card or around it reaches the covered shell, or an unseen input.
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+a');
      for (const key of ['Shift+Tab', 'Tab']) {
        for (let i = 0; i < 6; i++) {
          await page.keyboard.press(key);
          const unseen = await page.evaluate(
            (id) =>
              document.activeElement?.closest(`[data-pane-id="${id}"], [data-nvim-input], [data-browser-input]`)
                ?.outerHTML,
            pane,
          );
          assert.equal(unseen, undefined, `${key} ${i + 1}`);
          await page.keyboard.press('z');
        }
        await card.getByRole('button', { name: 'Retry' }).focus();
      }
      await settled(page);
      assert(!reached(pane, 'z'), 'the covered shell got a key');
      assert.deepEqual(written(), []);

      await page.keyboard.press('Escape');
      await inTerminal(pane);
      assert.equal(await card.isVisible(), false);

      // Opening it again retries too.
      before = started(surface.program);
      await openSurface(page, surface, pane);
      await poll(() => started(surface.program) > before, { message: 'opening retried' });
      await onRetry(surface.surface);

      // A dialog over it gives focus back.
      await page.keyboard.press('Control+a');
      await page.keyboard.press('s');
      await page.getByRole('combobox').first().waitFor();
      await page.keyboard.press('Escape');
      await onRetry(surface.surface);

      await card.getByRole('button', { name: 'Close', exact: true }).click();
      await inTerminal(pane);
      await settled(page);
      await inTerminal(pane);
    });
  }

  /** Answers a held start with a failure. */
  const fail = async (surface: string, message: string) => {
    if (surface === 'browser') held.get('browser')!.send(JSON.stringify({ type: 'error', message }));
    else held.get('nvim')!.send(message);
    await held.get(surface === 'browser' ? 'browser' : 'nvim')!.close({ code: 1011 });
  };
  for (const surface of SURFACES) {
    await step(`${surface.surface} leaves focus alone while another pane is active`, async () => {
      let release = () => {};
      hold = true;
      held.clear();
      await page.route('**/api/vscode', async (route) => {
        await new Promise<void>((resolve) => (release = resolve));
        await route.fulfill({ json: { state: 'error', message: 'Held.' } });
      });
      const waiting = async () => {
        if (surface.surface === 'vscode') return;
        await poll(() => held.has(surface.program === 'nvim' ? 'nvim' : 'browser'), { message: 'a held start' });
      };
      const answer = async () => {
        if (surface.surface === 'vscode') release();
        else await fail(surface.surface, 'Held.');
      };
      const card = status(surface.surface);
      const retry = card.getByRole('button', { name: 'Retry' });
      const request = page.waitForRequest('**/api/vscode', { timeout: 10_000 }).catch(() => null);
      await openSurface(page, surface, pane);
      await waiting();
      if (surface.surface === 'vscode') assert(await request);
      await page.locator(`[data-pane-id="${other}"] [data-pane-terminal]`).click();
      await inTerminal(other);
      await answer();
      await card.getByText('Held.', { exact: true }).waitFor();
      await settled(page);
      await inTerminal(other);
      assert.equal(await activePane(page), other);

      // Selecting its pane hands over the keyboard.
      await command(page, { type: 'select_pane', session_id: await sessionId(), pane_id: pane });
      await onRetry(surface.surface);

      // Retried from another pane, it takes its pane along.
      await command(page, { type: 'select_pane', session_id: await sessionId(), pane_id: other });
      await inTerminal(other);
      held.clear();
      const again = page.waitForRequest('**/api/vscode', { timeout: 10_000 }).catch(() => null);
      await retry.click();
      await waiting();
      if (surface.surface === 'vscode') assert(await again);
      await poll(async () => (await activePane(page)) === pane, { message: 'its pane is active' });
      await retry.waitFor({ state: 'detached' });
      await answer();
      await onRetry(surface.surface);
      hold = false;
      await card.getByRole('button', { name: 'Close', exact: true }).click();
      await inTerminal(pane);
      await page.unroute('**/api/vscode');
    });
  }

  await step('a double-click on VS Code Retry starts it once, and the next failure can be retried', async () => {
    let requests = 0;
    let answer = true;
    const waiting: (() => void)[] = [];
    const release = () => waiting.splice(0).forEach((resolve) => resolve());
    await page.route('**/api/vscode', async (route) => {
      requests++;
      if (!answer) await new Promise<void>((resolve) => waiting.push(resolve));
      await route.fulfill({ json: { state: 'error', message: 'Held.' } });
    });
    await page.route('**/retry-sentinel', (route) => route.fulfill({ body: '' }));
    /** Requests sent so far. One sent after them has arrived too. */
    const sent = async () => {
      await settled(page);
      await page.evaluate(() => fetch('/retry-sentinel').then((response) => response.text()));
      return requests;
    };
    try {
      await openSurface(page, SURFACES[1], pane);
      await onRetry('vscode');
      await dismissNotifications(page);
      const retry = status('vscode').getByRole('button', { name: 'Retry' });
      await pressable(retry, 'Retry');
      const { x, y, width, height } = (await retry.boundingBox())!;
      const center = [x + width / 2, y + height / 2] as const;
      const opened = await sent();
      answer = false;
      const presses = await page.evaluateHandle(() => {
        const seen: number[] = [];
        document.addEventListener('mouseup', ({ detail }) => seen.push(detail), { capture: true });
        return seen;
      });
      await page.mouse.dblclick(...center);
      await poll(async () => (await presses.jsonValue()).length === 2, { message: 'both clicks' });
      assert.deepEqual(await presses.jsonValue(), [1, 2], 'a double-click');
      assert.equal((await sent()) - opened, 1, 'one pending attempt');
      assert.equal(await retry.count(), 0);

      release();
      await onRetry('vscode');
      assert.equal((await sent()) - opened, 1, 'the failure started nothing');
      await page.mouse.click(...center);
      assert.equal((await sent()) - opened, 2, 'a deliberate retry');
      release();
      await onRetry('vscode');
      assert.equal((await sent()) - opened, 2);
      await page.keyboard.press('Escape');
      await inTerminal(pane);
    } finally {
      answer = true;
      release();
      await page.unroute('**/api/vscode');
      await page.unroute('**/retry-sentinel');
    }
  });

  await step('a starting VS Code closes with Esc, and Retry hands it the keyboard', async () => {
    let answers = 0;
    await page.route('**/api/vscode', (route) =>
      ++answers === 1
        ? new Promise(() => {})
        : route.fulfill({ json: answers === 2 ? { state: 'error', message: 'Not yet.' } : { state: 'ready' } }),
    );
    await page.route('**/vscode/?*', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>VS Code</title><input autofocus>' }),
    );
    const vscode = SURFACES[1];
    await openSurface(page, vscode, pane);
    await waitForAsync(page, () => !!document.activeElement?.matches('[data-surface-status="vscode"]'));
    await page.keyboard.press('Escape');
    await inTerminal(pane);
    await openSurface(page, vscode, pane);
    await onRetry('vscode');
    await page.keyboard.press('Enter');
    await waitForAsync(page, () => !!document.activeElement?.matches('iframe[title="VS Code"]'));
    assert.equal(await status('vscode').count(), 0);
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setVscodeOpen(false);
    });
  });

  /** Forgets VS Code's frame, as shutting it down does. */
  const forgetVscode = (id: string) =>
    page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().editorShutDown('vscode', id);
    }, id);
  const serveVscode = async () => {
    await page.unroute('**/vscode/?*');
    // Like the workbench, it focuses its editor as it loads and a little later.
    await page.route('**/vscode/?*', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>VS Code</title><input><script>
          const input = document.querySelector('input');
          input.focus();
          onload = () => { input.focus(); setTimeout(() => { input.focus(); document.title = 'Started'; }, 100); };
        </script>`,
      }),
    );
  };
  const workbench = page.frameLocator('iframe[title="VS Code"]');
  const workbenchStarted = () =>
    page.waitForFunction(
      () => document.querySelector<HTMLIFrameElement>('iframe[title="VS Code"]')?.contentDocument?.title === 'Started',
    );
  const inVscode = () => waitForAsync(page, () => !!document.activeElement?.matches('iframe[title="VS Code"]'));

  await step('a late VS Code leaves the keyboard in another pane until it is clicked', async () => {
    await forgetVscode('late');
    await serveVscode();
    let answers = 0;
    let release = () => {};
    await page.unroute('**/api/vscode');
    await page.route('**/api/vscode', async (route) => {
      if (++answers === 1) return route.fulfill({ json: { state: 'error', message: 'Not yet.' } });
      await new Promise<void>((resolve) => (release = resolve));
      await route.fulfill({ json: { state: 'ready' } });
    });
    await openSurface(page, SURFACES[1], pane);
    await onRetry('vscode');
    await page.keyboard.press('Enter');
    await poll(() => answers === 2, { message: 'Enter retried' });
    await page.locator(`[data-pane-id="${other}"] [data-pane-terminal]`).click();
    await inTerminal(other);
    release();
    await workbenchStarted();
    await settled(page);
    await inTerminal(other);
    assert.equal(await activePane(page), other);
    await page.keyboard.type('q');
    await poll(() => reached(other, 'q'), { message: 'the other shell still gets keys' });

    await workbench.locator('input').click();
    await poll(async () => (await activePane(page)) === pane, { message: 'a click selects its pane' });
    await inVscode();
    await page.keyboard.type('x');
    await poll(async () => (await workbench.locator('input').inputValue()) === 'x', { message: 'VS Code gets keys' });
    await forgetVscode('late done');
    await inTerminal(pane);
  });

  await step('a late license reply leaves the VS Code opened since alone', async () => {
    let answers = 0;
    let release = () => {};
    await page.unroute('**/api/vscode');
    await page.route('**/api/vscode', (route) =>
      route.fulfill({ json: { state: ++answers === 1 ? 'license' : 'ready' } }),
    );
    await page.route('**/api/vscode/license', async (route) => {
      await new Promise<void>((resolve) => (release = resolve));
      await route.fulfill({ json: { state: 'error', message: 'Too late.' } });
    });
    await openSurface(page, SURFACES[1], pane);
    const posted = page.waitForRequest('**/api/vscode/license');
    await status('vscode').getByRole('button', { name: 'Accept' }).click();
    await posted;
    await waitForAsync(page, () => !!document.activeElement?.matches('[data-surface-status="vscode"]'));
    await page.keyboard.press('Escape');
    await inTerminal(pane);
    await openSurface(page, SURFACES[1], pane);
    await workbenchStarted();
    await inVscode();
    const answered = page.waitForResponse('**/api/vscode/license');
    release();
    await (await answered).finished();
    await settled(page);
    await inVscode();
    assert.equal(await status('vscode').count(), 0);
    await forgetVscode('license done');
    await inTerminal(pane);
    await page.unroute('**/api/vscode/license');
    await page.unroute('**/api/vscode');
  });

  const heldBrowser = async () => {
    await poll(() => held.has('browser'), { message: 'a held browser' });
    return held.get('browser')!;
  };
  const say = (ws: WebSocketRoute, message: object) => ws.send(JSON.stringify(message));

  await step('a failure waits for an open menu to close', async () => {
    await useEditor('neovim');
    hold = true;
    held.clear();
    await openSurface(page, SURFACES[2], pane);
    const ws = await heldBrowser();
    await click('Neovim');
    const menu = page.getByRole('menu', { name: 'Neovim' });
    await menu.waitFor();
    await page.keyboard.press('ArrowDown');
    const inMenu = () => waitForAsync(page, () => !!document.activeElement?.closest('[role="menu"]'));
    await inMenu();
    say(ws, { type: 'error', message: 'Held.' });
    await status('browser').getByText('Held.', { exact: true }).waitFor();
    await settled(page);
    await inMenu();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await onRetry('browser');
    await page.keyboard.press('Escape');
    await inTerminal(pane);
    await useEditor('native');
  });

  await step('an address typed on a failure survives until the browser answers', async () => {
    hold = true;
    held.clear();
    await openSurface(page, SURFACES[2], pane);
    // The failed socket stays open.
    say(await heldBrowser(), { type: 'error', message: 'Held.' });
    await onRetry('browser');
    const address = page.getByRole('textbox', { name: 'Address' });
    await address.click();
    await page.keyboard.type('example.com');
    await page.keyboard.press('Escape');
    await onRetry('browser');
    for (const enter of [true, false]) {
      held.clear();
      if (enter) {
        await address.click();
        await page.keyboard.type('example.com');
      }
      await page.keyboard.press('Enter');
      const ws = await heldBrowser();
      await poll(() => navigated.length === 1, { message: 'the new connection gets the address' });
      assert.match(navigated[0], /^https?:\/\/example\.com/);
      say(ws, { type: 'error', message: 'Held.' });
      await onRetry('browser');
    }
    // Once answered, it isn't asked for again.
    held.clear();
    await page.keyboard.press('Enter');
    const ws = await heldBrowser();
    say(ws, { type: 'page', url: 'http://example.com/', title: '', loading: false });
    await waitForAsync(page, () => !!document.activeElement?.matches('[data-browser-input]'));
    held.clear();
    await ws.close({ code: 1011 });
    const next = await heldBrowser();
    await settled(page);
    assert.deepEqual(navigated, []);
    // It had answered, so it didn't fail to start.
    say(next, { type: 'error', message: 'Gone.' });
    await status('browser').getByText('The browser disconnected', { exact: true }).waitFor();
    await onRetry('browser');
    // Without an answer since Retry, even a dropped connection is a failed start.
    held.clear();
    await page.keyboard.press('Enter');
    const first = await heldBrowser();
    held.clear();
    await first.close({ code: 1011 });
    say(await heldBrowser(), { type: 'error', message: 'Never.' });
    await status('browser').getByText('Never.', { exact: true }).waitFor();
    await status('browser').getByText("The browser didn't start", { exact: true }).waitFor();
    hold = false;
    await onRetry('browser');
    await page.keyboard.press('Escape');
    await inTerminal(pane);
  });

  await step('keys go to a zoomed pane, even while another is active', async () => {
    await command(page, { type: 'select_pane', session_id: await sessionId(), pane_id: other });
    await inTerminal(other);
    await command(page, { type: 'zoom_pane', session_id: await sessionId(), pane_id: pane });
    await inTerminal(pane);
    assert.equal(await activePane(page), other);
    await openSurface(page, SURFACES[0], pane);
    await onRetry('neovim');
    typed.length = 0;
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+a');
    await settled(page);
    assert.deepEqual(written(), []);
    await page.keyboard.press('Escape');
    await inTerminal(pane);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+a');
    await poll(() => written().includes(pane), { message: 'the zoomed shell gets the prefix' });
    await command(page, { type: 'zoom_pane', session_id: await sessionId(), pane_id: pane });
    await command(page, { type: 'select_pane', session_id: await sessionId(), pane_id: pane });
    await inTerminal(pane);
  });

  await step('a short pane scrolls a long explanation and keeps both actions in reach', async () => {
    hold = true;
    held.clear();
    await openSurface(page, SURFACES[0], pane);
    await poll(() => held.has('nvim'), { message: 'a held start' });
    await page.setViewportSize({ width: 800, height: 260 });
    await fail('neovim', `A plain explanation. ${'More detail. '.repeat(20)}\n${'/long/path'.repeat(40)}\nlast line`);
    hold = false;
    await onRetry('neovim');
    await dismissNotifications(page);
    const card = status('neovim');
    const text = card.getByRole('alert');
    const actions = [card.getByRole('button', { name: 'Retry' }), card.getByRole('button', { name: 'Close' })];
    const { height, full, width, wide } = await text.evaluate((el) => ({
      height: el.clientHeight,
      full: el.scrollHeight,
      width: el.clientWidth,
      wide: el.scrollWidth,
    }));
    assert(full > height && wide <= width, JSON.stringify({ height, full, width, wide }));
    for (const action of actions) await pressable(action, 'before scrolling');
    const end = () => text.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1);
    // The arrows scroll it from Retry.
    await poll(
      async () => {
        await page.keyboard.press('ArrowDown');
        return end();
      },
      { message: 'the last line' },
    );
    for (const action of actions) await pressable(action, 'after scrolling');
    await actions[1].click();
    await inTerminal(pane);
    await page.setViewportSize({ width: 1200, height: 800 });
  });

  await step('a chat request shows over an open editor, and the terminal returns', async () => {
    const response = await page.request.post(`${url}/api/chats`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { session_id: await sessionId(), agent: 'claude', prompt: 'a question', cwd: dir },
    });
    assert(response.ok(), await response.text());
    const { pane_id: chat } = await response.json();
    await command(page, { type: 'editor_view', pane_id: chat, op: { kind: 'show' } });
    // This tab shows the editor instead of the chat.
    await page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().toggleChat(id, false);
    }, chat);
    const needs = page.locator('[data-nav-page="needs-you"]');
    const badge = needs.locator('[data-page-count="needs-you"]');
    await badge.waitFor();
    await needs.click();
    await page.locator(`[data-blocked-agent="${chat}"]`).click();
    await waitForAsync(page, () => location.pathname.startsWith('/s/'));
    await poll(async () => (await activePane(page)) === chat, { message: 'the chat is active' });
    await toggle('Chat', true);
    await toggle('Editor', false);
    const shown = () =>
      page.evaluate(async (id) => {
        const { editorShown, useStore } = await import('/src/state/store.tsx' as string);
        return editorShown(useStore.getState(), id) as boolean;
      }, chat);
    assert(await shown(), 'the editor stays open behind the chat');
    await page.locator(`[data-chat-pane="${chat}"]`).getByRole('button', { name: 'Blue', exact: true }).click();
    await badge.waitFor({ state: 'detached' });
    assert(await shown());
    // The toggle goes back to the editor.
    await click('Editor');
    await toggle('Hide editor', true);
    await toggle('Chat', false);
    await click('Hide editor');
    await toggle('Editor', false);
    // In one press from the browser over the chat, too.
    await click('Chat');
    await page.getByRole('menuitem', { name: /^Show chat/ }).click();
    await toggle('Chat', true);
    await click('Browser');
    await onRetry('browser');
    await click('Editor');
    await toggle('Hide editor', true);
    await toggle('Chat', false);
    await waitForAsync(page, (id) => !!document.activeElement?.closest(`[data-editor-pane="${id}"]`), chat);
    await click('Hide editor');
    await click('Chat');
    await page.getByRole('menuitem', { name: /^Show chat/ }).click();
    await toggle('Chat', true);
    await click('Browser');
    await onRetry('browser');
    const folder = path.join(dir, 'deep', 'nested', 'project', 'fixtures');
    mkdirSync(folder, { recursive: true });
    const name = 'quick-open-with-a-long-distinctive-filename.txt';
    writeFileSync(path.join(folder, name), 'deep file');
    const terminal = page.locator(`[data-pane-id="${chat}"] [data-pane-terminal]`);
    assert(await terminal.evaluate((el) => !!el.closest('[inert]')));
    await page.keyboard.press('Control+a');
    await page.keyboard.press(':');
    await page.keyboard.type('editor quick open');
    await page.keyboard.press('Enter');
    const native = page.locator(`[data-editor-pane="${chat}"]`);
    const picker = native.getByRole('combobox', { name: 'Go to file' });
    await picker.fill('distinctive');
    await native.getByRole('option', { name: /quick-open-with/ }).waitFor();
    await picker.press('Enter');
    await native.locator('.cm-line').filter({ hasText: 'deep file' }).waitFor();
    await toggle('Hide editor', true);
    await toggle('Chat', false);
    for (const width of [1200, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
      await checkFilename(native.locator('[data-editor-status]'), name);
      assert(await terminal.evaluate((el) => !!el.closest('[inert]')));
    }
    await page.setViewportSize({ width: 1200, height: 800 });
    await command(page, { type: 'kill_pane', session_id: await sessionId(), pane_id: chat });
  });

  await step('phones name, retry and close a surface beside Menu and the minimap', async () => {
    await poll(async () => (await activePane(page)) === pane || (await activePane(page)) === other);
    const context = await browser.newContext({
      hasTouch: true,
      viewport: { width: 390, height: 844 },
      storageState: await page.context().storageState(),
    });
    const phone = await context.newPage();
    phone.on('pageerror', (error) => errors.push(error.message));
    await phone.goto(url);
    const dock = phone.locator('[data-phone-dock]');
    const map = dock.getByRole('navigation', { name: 'Panes' });
    await map.waitFor();
    const { status, onRetry, inTerminal } = pageOf(phone);
    const button = (name: string, pressed: boolean) => dock.getByRole('button', { name, exact: true, pressed });
    const [session, win] = await phone.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      return [session.name, session.windows[session.active_window].name] as [string, string];
    });
    const menu = dock.getByRole('button', { name: `Menu, session ${session}, window ${win}`, exact: true });
    const HIDE = { neovim: 'Hide Neovim', vscode: 'Hide VS Code', browser: 'Hide browser' };
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 320, height: 568 },
      { width: 844, height: 390 },
    ]) {
      await phone.setViewportSize(viewport);
      await phone.waitForFunction(({ width, height }) => {
        const shell = document.querySelector('.astryx-app-shell');
        return shell?.clientWidth === width && shell.clientHeight === height;
      }, viewport);
      await dismissNotifications(phone);
      await button('Editor', false).waitFor();
      const height = (await dock.boundingBox())!.height;
      for (const surface of SURFACES) {
        const at = `${surface.surface} at ${viewport.width}×${viewport.height}`;
        const from = await activePane(phone);
        await openSurface(phone, surface, from);
        const card = status(surface.surface);
        const retry = card.getByRole('button', { name: 'Retry' });
        const close = card.getByRole('button', { name: 'Close', exact: true });
        const reachable = async () => {
          await onRetry(surface.surface);
          await settled(phone);
          await button(HIDE[surface.surface], true).waitFor();
          await pressable(menu, `Menu, ${at}`);
          await pressable(map, `the minimap, ${at}`);
          assert.equal((await dock.boundingBox())!.height, height, `the dock, ${at}`);
          for (const action of [retry, close]) {
            await pressable(action, at);
            assert((await action.boundingBox())!.height >= 44, at);
          }
          // The title and explanation fit without scrolling.
          assert(await card.getByText(surface.title, { exact: true }).isVisible(), at);
          const cut = await card.getByRole('alert').evaluate((el) => el.scrollHeight - el.clientHeight);
          assert(cut <= 1, `${cut}px of the explanation is cut, ${at}`);
        };
        await reachable();
        const before = started(surface.program);
        await retry.tap();
        await poll(() => started(surface.program) > before, { message: `Retry, ${at}` });
        await reachable();

        // Another pane has none of it, and the way back is the minimap.
        await map.locator('button:not([aria-current="true"])').first().tap();
        await poll(async () => (await activePane(phone)) !== from, { message: `the other pane, ${at}` });
        await button('Editor', false).waitFor();
        await inTerminal(await activePane(phone));
        await pressable(menu, `Menu in the other pane, ${at}`);
        await command(phone, { type: 'select_pane', session_id: await sessionId(), pane_id: from });
        await reachable();
        if (surface.surface === 'neovim') await button('Hide Neovim', true).tap();
        else await close.tap();
        await button('Editor', false).waitFor();
        await inTerminal(from);
      }
    }
    // A failure under a menu's sheet waits for it, then takes focus.
    let held: WebSocketRoute | undefined;
    await phone.routeWebSocket(/\/ws\/nvim(\?|$)/, (ws) => {
      if (held) ws.connectToServer();
      else held = ws;
    });
    await openSurface(phone, SURFACES[0], await activePane(phone));
    await poll(() => held !== undefined, { message: 'a held start' });
    await dock.getByRole('button', { name: 'Chat', exact: true }).tap();
    const sheet = phone.getByRole('dialog', { name: 'Chat' });
    await sheet.waitFor();
    held!.send('Held.');
    await held!.close({ code: 1011 });
    await status('neovim').getByText('Held.', { exact: true }).waitFor();
    await settled(phone);
    await waitForAsync(phone, () => !!document.activeElement?.closest('dialog'));
    await phone.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    await onRetry('neovim');
    await status('neovim').getByRole('button', { name: 'Close', exact: true }).tap();
    await button('Editor', false).waitFor();
    // Phones have no Esc key: the dock's reaches the card.
    await openSurface(phone, SURFACES[1], await activePane(phone));
    await onRetry('vscode');
    await dock.getByRole('button', { name: 'Keys', exact: true }).tap();
    await dock.getByRole('button', { name: 'Esc', exact: true }).tap();
    await button('Editor', false).waitFor();
    // Zoomed while another pane is active, it still gets them.
    const active = await activePane(phone);
    const zoomed = panes.find((id) => id !== active)!;
    const zoom = { type: 'zoom_pane', session_id: await sessionId(), pane_id: zoomed };
    await command(phone, zoom);
    await inTerminal(zoomed);
    await openSurface(phone, SURFACES[0], zoomed);
    await onRetry('neovim');
    assert.equal(await activePane(phone), active);
    // The dock's button and the keys' own.
    await poll(async () => (await dock.getByRole('button', { name: 'Hide Neovim', exact: true }).count()) === 2, {
      message: 'the keys name what is shown',
    });
    await dock.getByRole('button', { name: 'Esc', exact: true }).tap();
    await inTerminal(zoomed);
    await command(phone, zoom);
    await inTerminal(active);
    // The native editor too, in one tap.
    await openEditor(await activePane(phone));
    await dock
      .getByRole('toolbar', { name: 'Quick actions' })
      .getByRole('button', { name: 'Hide editor', pressed: true })
      .tap();
    await button('Editor', false).waitFor();
    await context.close();
  });
  await checkSurfaceNotifications(browser, url, token, false);
  await checkSurfaceNotifications(browser, url, token, true);
  const touch = await launchBrowser(webkit);
  try {
    await checkSurfaceNotifications(touch, url, token, true);
  } finally {
    await touch.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
