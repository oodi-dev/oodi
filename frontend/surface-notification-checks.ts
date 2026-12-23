import assert from 'node:assert/strict';
import type { Browser, Page, WebSocketRoute } from 'playwright';
import { command, poll, settled, step, waitForAsync, writeConfig } from './browser-test-utils';

const LONG = `A plain explanation. ${'More detail. '.repeat(20)}\n${'/long/path'.repeat(40)}\nlast line`;
const TWO_LINES = 'The file could not be read because its folder is gone. Check the path, then try again.';
type Surface = 'neovim' | 'vscode' | 'browser';
type Name = 'Retry' | 'Close';

/** Notifications stay clear of a failed surface's Retry and Close. They stay up throughout. */
export async function checkSurfaceNotifications(browser: Browser, url: string, token: string, phone: boolean) {
  const engine = browser.browserType().name();
  const context = await browser.newContext({
    viewport: phone ? { width: 320, height: 568 } : { width: 1200, height: 800 },
    hasTouch: phone,
  });
  // Once `holdRender` is set, React's scheduled renders wait from the first layout around a failure.
  // So do socket messages, since a store update renders at once.
  await context.addInitScript(() => {
    const w = window as any;
    const held: (() => void)[] = [];
    w.releaseRender = () => {
      w.holdRender = w.renderHeld = false;
      for (const run of held.splice(0)) run();
    };
    for (const { prototype } of [MessagePort, WebSocket]) {
      const { get, set } = Object.getOwnPropertyDescriptor(prototype, 'onmessage')!;
      Object.defineProperty(prototype, 'onmessage', {
        configurable: true,
        get,
        set(handler: ((event: MessageEvent) => void) | null) {
          const receive = (event: MessageEvent) => {
            if (w.renderHeld) held.push(() => handler!.call(this, event));
            else handler!.call(this, event);
          };
          set!.call(this, handler && receive);
        },
      });
    }
    // It hears of the layout before React's next task.
    new MutationObserver(() => {
      if (w.holdRender && document.querySelector('.btm-toasts[data-surface-failure]')) w.renderHeld = true;
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-surface-failure'] });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  /** Whatever the page sent to a shell but the socket's own messages. */
  const typed: string[] = [];
  page.on('websocket', (ws) =>
    ws.on('framesent', ({ payload }) => {
      const text = String(payload);
      if (ws.url().includes('/ws/pane/') ? !/"type":"(ping|resize|claim)"/.test(text) : text.includes('"write_pane_input"'))
        typed.push(text);
    }),
  );
  /** Starts of each surface, which wait for `fail`. */
  const starts = { neovim: 0, vscode: 0, browser: 0 };
  let socket: WebSocketRoute | undefined;
  let release: ((message: string) => void) | undefined;
  for (const [name, surface] of [
    ['nvim', 'neovim'],
    ['browser', 'browser'],
  ] as const)
    await page.routeWebSocket(new RegExp(`/ws/${name}(\\?|$)`), (ws) => {
      starts[surface]++;
      socket = ws;
    });
  await page.route('**/api/vscode', async (route) => {
    starts.vscode++;
    const message = await new Promise<string>((resolve) => (release = resolve));
    await route.fulfill({ json: { state: 'error', message } });
  });

  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.locator('[data-pane-id] .btm-wterm:visible').first().waitFor();
  const layout = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      const win = session.windows[session.active_window];
      return {
        session: session.id as string,
        window: win.id as string,
        active: win.panes[win.active_pane].id as string,
        panes: win.panes.map((pane: { id: string }) => pane.id) as string[],
      };
    });
  const before = await layout();
  const { session } = before;
  await command(page, { type: 'create_window', session_id: session });
  await poll(async () => (await layout()).window !== before.window, { message: 'a window of its own' });
  const left = (await layout()).active;
  const split = async (from: string, direction: string) => {
    const { panes } = await layout();
    await command(page, { type: 'split', session_id: session, pane_id: from, direction });
    await poll(async () => (await layout()).panes.length > panes.length, { message: 'a split' });
    await settled(page);
    return (await layout()).active;
  };
  const right = await split(left, 'v');

  const card = (surface: Surface) => page.locator(`[data-surface-status="${surface}"]`);
  const show = (surface: Surface, id: string | null) =>
    page.evaluate(
      async ({ surface, id }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const name = { neovim: 'Nvim', vscode: 'Vscode', browser: 'Browser' }[surface];
        useStore.getState()[`set${name}Open`](id !== null, id ?? undefined);
      },
      { surface, id },
    );
  /** Answers the start after `count` with a failure. */
  const fail = async (surface: Surface, message: string, count: number) => {
    await poll(() => starts[surface] === count + 1, { message: `one start of ${surface}` });
    if (surface === 'vscode') {
      await poll(() => release !== undefined, { message: 'the held request' });
      release!(message);
      release = undefined;
    } else {
      socket!.send(surface === 'browser' ? JSON.stringify({ type: 'error', message }) : message);
      if (surface === 'neovim') await socket!.close({ code: 1011 });
    }
    await card(surface).getByRole('button', { name: 'Retry' }).waitFor();
  };
  const open = async (surface: Surface, id: string, message: string) => {
    const count = starts[surface];
    await show(surface, id);
    await fail(surface, message, count);
  };
  const onRetry = () => waitForAsync(page, () => document.activeElement?.textContent === 'Retry');
  const inTerminal = (id: string) =>
    waitForAsync(page, (id) => !!document.activeElement?.closest(`[data-pane-id="${id}"] [data-pane-terminal]`), id);
  const notify = (...messages: { id?: string; message: string; body?: string; level?: string }[]) =>
    page.evaluate(async (messages) => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      for (const message of messages) showNotification({ level: 'error', ...message });
    }, messages);
  const queue = (count = 3) =>
    notify(...Array.from({ length: count }, (_, i) => ({ message: `Error ${i + 1}`, body: TWO_LINES })));
  const dismissAll = async () => {
    await page.evaluate(async () => (await import('/src/lib/notifications.ts' as string)).dismissAllNotifications());
    await settled(page);
  };
  const toasts = page.locator('.btm-toasts .astryx-toast');

  /** Both buttons and every notification, in one snapshot that scrolls and waits for nothing. */
  const measure = () =>
    page.evaluate(() => {
      const box = (el: Element) => {
        const { left, top, right, bottom } = el.getBoundingClientRect();
        return { left, top, right, bottom };
      };
      const area = box(document.querySelector('[data-toast-area]')!);
      const found = [
        ...document.querySelectorAll(
          '.btm-toasts .astryx-toast, [data-toast-controls] button, .btm-toasts [data-toast-summary]',
        ),
      ];
      const notifications = found.map((el) => {
        const at = box(el);
        const hit = document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2);
        return {
          label: el.textContent!,
          ...at,
          inside:
            at.left >= area.left && at.top >= area.top - 1 && at.right <= area.right && at.bottom <= area.bottom + 1,
          reachable: el.contains(hit),
        };
      });
      const actions = [...document.querySelectorAll('[data-surface-status] button')]
        .filter((el) => !el.closest('[inert]'))
        .map((el) => {
          const at = box(el);
          let free = 0;
          for (let x = 0; x < 10; x++)
            for (let y = 0; y < 10; y++) {
              const hit = document.elementFromPoint(
                at.left + ((x + 0.5) * (at.right - at.left)) / 10,
                at.top + ((y + 0.5) * (at.bottom - at.top)) / 10,
              );
              if (el.contains(hit)) free++;
            }
          const overlap = notifications.reduce(
            (sum, n) =>
              sum +
              Math.max(0, Math.min(at.right, n.right) - Math.max(at.left, n.left)) *
                Math.max(0, Math.min(at.bottom, n.bottom) - Math.max(at.top, n.top)),
            0,
          );
          return { name: el.textContent!, ...at, free, overlap };
        });
      return { area, actions, notifications };
    });
  /** The settled layout: whole buttons free and notifications in reach. */
  const clear = async (at: string, cards = 1, buttons = 2) => {
    await settled(page);
    const layout = await measure();
    const detail = `${engine}, ${at}: ${JSON.stringify(layout)}`;
    assert.equal(layout.actions.length, buttons, detail);
    for (const { free, overlap } of layout.actions) assert(free === 100 && overlap === 0, detail);
    assert(layout.notifications.length > 0, detail);
    for (const { inside, reachable } of layout.notifications) assert(inside && reachable, detail);
    assert.equal(await toasts.count(), cards, detail);
    return layout;
  };
  /** Clicks or taps where `name` was measured, whatever is there now. */
  const press = async (name: Name, layout: Awaited<ReturnType<typeof measure>>) => {
    const { left, top, right, bottom } = layout.actions.find((action) => action.name === name)!;
    const [x, y] = [(left + right) / 2, (top + bottom) / 2];
    if (phone) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  };
  /** Checks every painted frame while `run` does its work. */
  const everyFrame = async (at: string, run: () => Promise<void>) => {
    await page.evaluate(() => {
      const watch = { frames: 0, covered: [] as string[], on: true };
      (window as any).coverWatch = watch;
      const { port1, port2 } = new MessageChannel();
      // A message posted from a frame arrives once it is painted, after resize observers.
      port1.onmessage = () => {
        watch.frames++;
        const shown = document.querySelectorAll(
          '.btm-toasts .astryx-toast, [data-toast-controls] button, .btm-toasts [data-toast-summary]',
        );
        for (const action of document.querySelectorAll('[data-surface-status] button')) {
          if (action.closest('[inert]')) continue;
          const a = action.getBoundingClientRect();
          for (const el of shown) {
            const b = el.getBoundingClientRect();
            const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (x > 0 && y > 0)
              watch.covered.push(`frame ${watch.frames}: ${action.textContent} by ${el.textContent}, ${x}×${y}`);
          }
        }
        if (watch.on) requestAnimationFrame(() => port2.postMessage(null));
      };
      requestAnimationFrame(() => port2.postMessage(null));
    });
    await run();
    await settled(page);
    await page.waitForFunction(() => (window as any).coverWatch.frames > 2);
    const { frames, covered } = await page.evaluate(() => {
      const watch = (window as any).coverWatch;
      watch.on = false;
      return watch as { frames: number; covered: string[] };
    });
    assert.deepEqual(covered.slice(0, 5), [], `${engine}, ${at}: ${covered.length} covered of ${frames} frames`);
  };
  const resize = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(
      ({ width, height }) => {
        const shell = document.querySelector('.astryx-app-shell');
        return shell?.clientWidth === width && shell.clientHeight === height;
      },
      { width, height },
    );
    await settled(page);
  };
  /** Presses each button with the notifications up. */
  const pressBoth = async (surface: Surface, id: string, message: string, at: string, cards = 1) => {
    typed.length = 0;
    const count = starts[surface];
    await press('Retry', await clear(at, cards));
    await fail(surface, message, count);
    await onRetry();
    await page.keyboard.press('z');
    const layout = await clear(`${at}, retried`, cards);
    assert.equal(starts[surface], count + 1, `Retry starts once, ${at}`);
    await press('Close', layout);
    await inTerminal(id);
    assert.equal(await card(surface).isVisible(), false, at);
    assert.equal(starts[surface], count + 1, `Close starts nothing, ${at}`);
    assert.deepEqual(typed, [], `the covered shell, ${at}`);
  };

  if (phone) {
    await step(`${engine}: a phone notification leaves Retry and Close to their taps`, async () => {
      for (const surface of ['neovim', 'browser', 'vscode'] as const) {
        const message = surface === 'neovim' ? LONG.split('\n')[0].slice(0, 160) : 'It closed before it was ready.';
        await open(surface, right, message);
        await onRetry();
        await everyFrame(`a two-line error over ${surface}`, () =>
          notify({ message: 'Could not save the file', body: TWO_LINES }),
        );
        await pressBoth(surface, right, message, `one error over ${surface}`);
        await dismissAll();
      }
    });
    await step(`${engine}: a card left by a finger gives way to the newest`, async () => {
      await queue();
      const count = starts.vscode;
      await show('vscode', right);
      await poll(() => starts.vscode === count + 1, { message: 'a start' });
      await settled(page);
      const text = toasts.filter({ hasText: 'Error 2' }).locator('[data-btm-toast]');
      await text.tap();
      const state = await text.evaluate((el) => {
        (el as HTMLElement).blur();
        return { hovered: el.matches(':hover'), hovers: matchMedia('(hover: hover)').matches };
      });
      assert.deepEqual(state, { hovered: true, hovers: false }, engine);
      assert.equal(await toasts.count(), 2);
      await fail('vscode', 'It closed before it was ready.', count);
      await clear('a tapped card');
      assert.match(await toasts.innerText(), /Error 3/);
      await show('vscode', null);
      await dismissAll();
    });
    await step(`${engine}: a phone's queue stays in reach through Keys and rotation`, async () => {
      await open('browser', right, 'It closed before it was ready.');
      await everyFrame('a queue on a phone', () => queue());
      await clear('a queue');
      const more = page.locator('[data-more-toasts]');
      await more.tap();
      await clear('the next in the queue');
      const keys = page.locator('[data-phone-dock]').getByRole('button', { name: 'Keys', exact: true });
      await everyFrame('Keys', () => keys.tap());
      await clear('Keys toggled');
      await everyFrame('Keys again', () => keys.tap());
      for (const [width, height] of [
        [844, 390],
        [390, 664],
        [320, 568],
      ]) {
        await everyFrame(`${width}×${height}`, () => resize(width, height));
        await clear(`${width}×${height}`);
      }
      await toasts.getByRole('button', { name: /dismiss|close/i }).tap();
      await clear('one dismissed');
      await pressBoth('browser', right, 'It closed before it was ready.', 'the rest of the queue');
    });
  } else {
    await step('Config reloaded over a short pane leaves Retry and Close to their clicks', async () => {
      await resize(800, 260);
      await open('neovim', right, LONG);
      await onRetry();
      await everyFrame('Config reloaded arrives', async () => {
        // Later arrivals slide in.
        writeConfig('animations = true\n');
        await toasts.filter({ hasText: 'Config reloaded' }).waitFor();
      });
      await pressBoth('neovim', right, LONG, 'Config reloaded at 800×260');
      await page.mouse.move(0, 0);
      // Neither press held it. It expires.
      await open('neovim', right, LONG);
      await everyFrame('Config reloaded expires', () => toasts.first().waitFor({ state: 'detached' }));
      await onRetry();
    });
    await step('a queue over a short pane is browsed and dismissed by keyboard and pointer', async () => {
      await everyFrame('a queue arrives', () => queue());
      await clear('a queue at 800×260');
      const shown = () => toasts.innerText();
      const newest = await shown();
      const more = page.locator('[data-more-toasts]');
      await everyFrame('the next card', () => more.click());
      await clear('the next card');
      assert.notEqual(await shown(), newest);
      await card('neovim').getByRole('button', { name: 'Retry' }).focus();
      await page.keyboard.press('F6');
      await waitForAsync(page, () => !!document.activeElement?.closest('[data-toast-id]'));
      await everyFrame('dismissed by keyboard', () => page.keyboard.press('Enter'));
      await clear('one dismissed');
      await onRetry();
      await pressBoth('neovim', right, LONG, 'the rest of the queue');
      // Nothing failed in view: they stack as usual.
      await settled(page);
      assert.equal(await page.locator('.btm-toasts').getAttribute('data-column'), null);
      await dismissAll();
      await resize(1200, 800);
    });
    const corner = await split(right, 'h');
    await step('a failure appears under notifications in a small pane of a large window', async () => {
      await page.mouse.move(0, 0);
      for (const surface of ['browser', 'vscode', 'neovim'] as const) {
        const message = surface === 'neovim' ? LONG : 'It closed before it was ready.';
        await queue();
        await settled(page);
        assert.equal(await toasts.count(), 3, 'the usual stack');
        await everyFrame(`${surface} fails under a queue`, () => open(surface, corner, message));
        await onRetry();
        await clear(`${surface} in the corner`);
        await pressBoth(surface, corner, message, `${surface} in the corner`);
        await settled(page);
        assert.equal(await toasts.count(), 3, 'the usual stack again');
        await dismissAll();
      }
    });
    await step('the card follows resizing, swapping and zooming, and ignores hidden failures', async () => {
      // Unlike the browser, Neovim keeps its failure while hidden.
      await open('neovim', corner, 'It closed before it was ready.');
      await queue();
      await clear('the corner');
      for (const [width, height] of [
        [900, 420],
        [800, 260],
        [1200, 800],
      ]) {
        await everyFrame(`${width}×${height}`, async () => {
          await resize(width, height);
          // The shortest pane scrolls its buttons.
          await card('neovim').evaluate((el) => el.scrollTo(0, el.scrollHeight));
        });
        await clear(`${width}×${height}`);
      }
      const swap = { type: 'swap_pane', session_id: session, delta: -1 };
      const top = () => card('neovim').evaluate((el) => el.getBoundingClientRect().top);
      const was = await top();
      await everyFrame('swapped', () => command(page, swap));
      assert.notEqual(await top(), was, 'it moved');
      await clear('swapped');
      await everyFrame('swapped back', () => command(page, { ...swap, delta: 1 }));
      await clear('swapped back');
      const zoom = (id: string) => command(page, { type: 'zoom_pane', session_id: session, pane_id: id });
      await everyFrame('zoomed', () => zoom(corner));
      await clear('zoomed');
      await everyFrame('unzoomed', () => zoom(corner));
      await clear('unzoomed');
      // Another pane fills the window.
      await zoom(left);
      await settled(page);
      assert.equal(await toasts.count(), 3, 'a hidden failure keeps the usual stack');
      await everyFrame('shown again', () => zoom(left));
      await clear('shown again');
      const failing = (await layout()).window;
      await command(page, { type: 'create_window', session_id: session });
      await poll(async () => (await layout()).window !== failing, { message: 'another window' });
      await settled(page);
      assert.equal(await toasts.count(), 3, 'another window keeps the usual stack');
      await command(page, { type: 'kill_window', window_id: (await layout()).window });
      await poll(async () => (await layout()).window === failing, { message: 'the failing window' });
      await clear('back in the window');
      const recent = (open: boolean) =>
        page.evaluate(async (open) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.setState({ recentWindowsOpen: open });
        }, open);
      await recent(true);
      await poll(async () => (await toasts.count()) === 3, { message: 'recent windows keeps the usual stack' });
      await settled(page);
      await recent(false);
      await clear('recent windows closed');
    });
    await step('a card being read survives a failure in another pane', async () => {
      await show('neovim', null);
      await dismissAll();
      for (const hold of ['focus', 'hover'] as const) {
        await command(page, { type: 'select_pane', session_id: session, pane_id: left });
        await inTerminal(left);
        await queue();
        await settled(page);
        const oldest = toasts.filter({ hasText: 'Error 1' });
        const count = starts.vscode;
        // Opening it focuses the active terminal.
        await show('vscode', corner);
        await poll(() => starts.vscode === count + 1, { message: 'a start' });
        await settled(page);
        await oldest.locator('[data-btm-toast]')[hold]();
        typed.length = 0;
        await everyFrame(`a failure during ${hold}`, () => fail('vscode', 'It closed before it was ready.', count));
        await clear(`a failure during ${hold}`);
        assert(await oldest.isVisible(), `${hold} keeps its card`);
        if (hold === 'focus') {
          await page.keyboard.press('z');
          assert(await oldest.evaluate((el) => el.contains(document.activeElement)), 'it keeps the keyboard');
          assert.deepEqual(typed, []);
        }
        await show('vscode', null);
        await settled(page);
        assert.equal(await toasts.count(), 3, 'the usual stack again');
        await dismissAll();
        await page.mouse.move(0, 0);
      }
    });
    await step('the card being read stays through layouts before React renders the shorter stack', async () => {
      const errorCard = (n: number) => toasts.filter({ hasText: `Error ${n}` });
      const visible = () => toasts.filter({ visible: true }).locator('[data-btm-toast]').allInnerTexts();
      const shows = async (n: number, at: string) => {
        const texts = await visible();
        assert(texts.length === 1 && texts[0].includes(`Error ${n}`), `${at}: ${JSON.stringify(texts)}`);
        for (const { free, overlap } of (await measure()).actions) assert(free === 100 && overlap === 0, at);
      };
      const top = () => page.locator('.btm-toasts').evaluate((el) => (el as HTMLElement).style.top);
      /** Fails VS Code while Error `n` is read and runs `during` before React renders one card. */
      const collapse = async (n: number, during: () => Promise<void>, hold: 'hover' | 'focus' = 'hover') => {
        const count = starts.vscode;
        await show('vscode', corner);
        await poll(() => starts.vscode === count + 1, { message: 'a start' });
        await settled(page);
        const mounted = await toasts.count();
        await errorCard(n).locator('[data-btm-toast]')[hold]();
        await page.evaluate(() => ((window as any).holdRender = true));
        await fail('vscode', 'It closed before it was ready.', count);
        // The card has left the pointer behind.
        await waitForAsync(page, () => (window as any).renderHeld && !document.querySelector('.astryx-toast:hover'));
        assert.equal(await toasts.count(), mounted, 'React has yet to render');
        await shows(n, 'the first layout');
        await during();
        await page.evaluate(() => (window as any).releaseRender());
        await settled(page);
      };
      /** Lays out again, which moves the card. */
      const again = async () => {
        const was = await top();
        const { width, height } = page.viewportSize()!;
        await page.setViewportSize({ width, height: height === 800 ? 790 : 800 });
        await poll(async () => (await top()) !== was, { message: 'another layout' });
      };
      const reset = async () => {
        await show('vscode', null);
        await dismissAll();
        await page.mouse.move(0, 0);
        await resize(1200, 800);
      };

      await queue();
      await collapse(1, async () => {
        for (const at of ['the second layout', 'the third layout']) {
          await again();
          assert.equal(await toasts.count(), 3, 'React has yet to render');
          await shows(1, at);
        }
      });
      await clear('rendered');
      await shows(1, 'rendered');
      await reset();

      // The surface goes before the render. The next failure chooses again.
      await queue();
      await collapse(1, async () => {
        await show('vscode', null);
        await poll(async () => (await visible()).length === 3, { message: 'the whole stack' });
      });
      assert.equal((await visible()).length, 3, 'the usual stack');
      await collapse(2, again);
      await clear('another failure');
      await shows(2, 'another failure');
      await reset();

      await queue();
      await collapse(1, async () => {
        await errorCard(1)
          .getByRole('button', { name: /dismiss|close/i })
          .click();
        await errorCard(1).waitFor({ state: 'detached' });
        await again();
        await shows(3, 'dismissed');
      });
      await clear('dismissed');
      await shows(3, 'dismissed and rendered');
      const more = page.locator('[data-more-toasts]');
      assert.match(await more.innerText(), /^\+1 more/);
      await more.click();
      await clear('browsed after dismissal');
      await shows(2, 'browsed after dismissal');
      await reset();

      // A click makes React render at once. The card it leaves doesn't come back.
      await queue(6);
      await collapse(5, async () => {
        await more.click();
        await errorCard(5).waitFor({ state: 'detached' });
        await again();
        await shows(6, 'browsed');
      });
      await clear('browsed');
      await shows(6, 'browsed and rendered');
      await reset();

      await notify(...[1, 2, 3].map((n) => ({ id: `error-${n}`, message: `Error ${n}`, body: TWO_LINES })));
      await collapse(1, async () => {
        await notify({ id: 'error-1', message: 'Error 1 again', body: TWO_LINES });
        await again();
        await shows(1, 'replaced');
      });
      await clear('replaced');
      assert.match(await toasts.innerText(), /Error 1 again/);
      await reset();

      // As after the render, an arrival shows. Laying out again must not put it back in the queue.
      await queue();
      await collapse(1, async () => {
        await notify({ message: 'Error 4', body: TWO_LINES });
        await again();
        await shows(1, 'an arrival waits for the render');
      });
      await clear('an arrival');
      await shows(4, 'an arrival');
      for (const n of [3, 2, 1]) {
        await more.click();
        await clear(`Error ${n} after an arrival`);
        await shows(n, `Error ${n} after an arrival`);
      }
      await reset();

      // Focus stays with its card, which holds arrivals back.
      await queue();
      await collapse(
        1,
        async () => {
          await notify({ message: 'Error 4', body: TWO_LINES });
          await again();
        },
        'focus',
      );
      await clear('an arrival during focus');
      await shows(1, 'an arrival during focus');
      assert(await errorCard(1).evaluate((el) => el.contains(document.activeElement)), 'it keeps the keyboard');
      await reset();

      // Unlike a click, this waits for the render too.
      await notify(...[1, 2, 3].map((n) => ({ id: `error-${n}`, message: `Error ${n}`, body: TWO_LINES })));
      await collapse(1, async () => {
        await page.evaluate(async () => (await import('/src/lib/notifications.ts' as string)).dismissNotification('error-1'));
        await again();
      });
      await clear('dismissed by its id');
      await shows(3, 'dismissed by its id');
      assert.match(await more.innerText(), /^\+1 more/);
      await reset();

      await command(page, { type: 'select_pane', session_id: session, pane_id: corner });
      await open('neovim', corner, 'It closed before it was ready.');
      await queue();
    });
    await step('failures in several panes and a very short window fall back to the bell', async () => {
      await open('browser', right, 'It closed before it was ready.');
      await open('vscode', left, 'It closed before it was ready.');
      await clear('three failures', 1, 6);
      await show('vscode', null);
      await show('browser', null);
      await command(page, { type: 'select_pane', session_id: session, pane_id: corner });
      await onRetry();
      await everyFrame('a very short window', () => resize(600, 190));
      await clear('a very short window', 0);
      await page.keyboard.press('F6');
      await page.keyboard.press('Enter');
      const review = page.getByRole('dialog', { name: 'Notifications' });
      await review.waitFor();
      assert.equal(await toasts.count(), 1);
      await page.keyboard.press('Escape');
      await review.waitFor({ state: 'hidden' });
      await clear('reviewed', 0);
      await everyFrame('room again', () => resize(1200, 800));
      await clear('room again');
      await show('neovim', null);
    });
    await step('a roomy pane keeps the card in its usual corner', async () => {
      await command(page, { type: 'kill_pane', session_id: session, pane_id: corner });
      await dismissAll();
      await notify({ message: 'Could not save the file', body: TWO_LINES });
      await settled(page);
      const place = async () => (await measure()).notifications[0];
      const usual = await place();
      await open('vscode', right, 'It closed before it was ready.');
      await clear('a roomy pane');
      const now = await place();
      assert(Math.abs(now.right - usual.right) < 1 && Math.abs(now.bottom - usual.bottom) < 1, JSON.stringify([usual, now]));
      await pressBoth('vscode', right, 'It closed before it was ready.', 'a roomy pane');
      await dismissAll();
    });
    await step('chats and pages keep their own placement around a failure', async () => {
      const response = await page.request.post(`${url}/api/chats`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { pane_id: left, agent: 'claude', prompt: 'hello' },
      });
      assert(response.ok(), await response.text());
      const { pane_id: chat } = await response.json();
      await page.locator(`[data-chat-pane="${chat}"] [data-chat-dock]`).waitFor();
      await open('neovim', right, LONG);
      await queue();
      for (const height of [800, 420]) {
        await resize(1200, height);
        const { notifications } = await clear(`beside a chat at 1200×${height}`);
        const controls = await page
          .locator(`[data-chat-pane="${chat}"] :is([data-chat-header], [data-chat-dock])`)
          .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
        assert.equal(controls.length, 2);
        for (const n of notifications)
          for (const c of controls)
            assert(n.right <= c.left || n.left >= c.right || n.bottom <= c.top || n.top >= c.bottom, JSON.stringify([n, c]));
      }
      await page.locator('[data-nav-page="usage"]').click();
      await page.locator('[data-pages-view="usage"]').waitFor();
      await settled(page);
      assert.equal(await page.locator('.btm-toasts').getAttribute('data-surface-failure'), null, 'a page covers it');
      await page.goBack();
      await clear('back from a page');
      await show('neovim', null);
      await settled(page);
      assert.equal(await page.locator('.btm-toasts').getAttribute('data-surface-failure'), null);
      await dismissAll();
      await resize(1200, 800);
    });
    writeConfig('');
  }
  await command(page, { type: 'kill_window', window_id: (await layout()).window });
  assert.deepEqual(errors, []);
  await context.close();
}
