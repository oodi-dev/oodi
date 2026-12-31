/** Pane layout regressions: divider drags and layout motion, against the isolated browser-test stack. */
// browser-test-stack: animations
import assert from 'node:assert/strict';
import { command, launchBrowser, setColorScheme, settled as pageSettled, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  // Pauses motions with `__pauseMotion`'s id as they start, at its progress
  // if given, so checks mid-motion don't depend on frame timing.
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      const pause = (window as any).__pauseMotion;
      if (pause && options && typeof options === 'object' && options.id === pause.id) {
        animation.pause();
        const duration = animation.effect?.getComputedTiming().duration;
        if (pause.progress !== undefined && typeof duration === 'number') {
          animation.currentTime = duration * pause.progress;
        }
      }
      return animation;
    };
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // The control socket's replies can be held, and new pane connections slowed.
  let holdReplies = false;
  const held: (string | Buffer)[] = [];
  let control: { send: (message: string | Buffer) => void } | null = null;
  await page.routeWebSocket(/\/ws\/control/, (ws) => {
    control = ws;
    ws.connectToServer().onMessage((message) => (holdReplies ? held.push(message) : ws.send(message)));
  });
  let slowPanes: PromiseWithResolvers<void> | undefined;
  // Pane connections, not counting mirrors.
  let paneSockets = 0;
  await page.routeWebSocket(/\/ws\/pane\//, async (ws) => {
    if (!ws.url().includes('mirror=1')) paneSockets++;
    if (slowPanes) await slowPanes.promise;
    ws.connectToServer();
  });
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().terminals.size > 0;
  });

  /** The shown window: its session, index, and pane ids. */
  const shown = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      const window = session.windows[session.active_window];
      return {
        sessionId: session.id as string,
        index: session.active_window as number,
        windowId: window.id as string,
        panes: window.panes.map((pane: { id: string }) => pane.id) as string[],
      };
    });
  const switchWindow = (sessionId: string, index: number) =>
    page.request.post(`${url}/api/sessions/${sessionId}/windows/switch`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { index },
    });
  const box = (id: string) => page.locator(`[data-pane-id="${id}"][style]`);
  const width = async (id: string) => (await box(id).boundingBox())!.width;
  const cols = (id: string) =>
    page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().terminals.get(id).cols as number;
    }, id);
  /** Counts `id`'s grid resizes from now; read with `resizes(id)`. */
  const countResizes = (id: string) =>
    page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const counts = ((window as any).__resizes ??= {});
      const offs = ((window as any).__resizeOffs ??= {});
      offs[id]?.();
      counts[id] = 0;
      offs[id] = useStore
        .getState()
        .terminals.get(id)
        .onResize(() => counts[id]++);
    }, id);
  const resizes = (id: string) => page.evaluate((id) => (window as any).__resizes[id] as number, id);
  const dragEnded = () =>
    waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return !useStore.getState().dividerDragging;
    });
  const settled = () => pageSettled(page);
  const split = async (key: '%' | '"') => {
    const before = (await shown()).panes.length;
    await page.keyboard.press('Control+a');
    await page.keyboard.press(key);
    await waitForAsync(
      page,
      async (before) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const session = useStore.getState().allSessions[0];
        const panes = session.windows[session.active_window].panes;
        return (
          panes.length > before && panes.every((pane: { id: string }) => useStore.getState().terminals.has(pane.id))
        );
      },
      before,
    );
  };
  /** Open a window with one pane and focus it. */
  const newWindow = async () => {
    const before = await shown();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('c');
    const id = await waitForAsync(
      page,
      async (before) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const session = useStore.getState().allSessions[0];
        const window = session.windows[session.active_window];
        const id = window.panes[0]?.id;
        return window.id !== before && window.panes.length === 1 && useStore.getState().terminals.has(id)
          ? (id as string)
          : null;
      },
      before.windowId,
    );
    await box(id!).locator('[data-pane-terminal]').click();
    return id!;
  };
  /** Pauses motions with `id` as they start, at `progress` of their duration if given. */
  const pauseNext = (id: 'pane-motion' | 'recent-windows-zoom', progress?: number) =>
    page.evaluate(([id, progress]) => ((window as any).__pauseMotion = { id, progress }), [id, progress] as const);
  /** Waits for a paused motion with `id`, on `selector`'s element if given. */
  const motionPaused = (id: string, selector?: string) =>
    page.waitForFunction(
      ([id, selector]) =>
        (selector ? document.querySelector(selector)?.getAnimations() : document.getAnimations())?.some(
          (animation) => animation.id === id && animation.playState === 'paused',
        ),
      [id, selector] as const,
    );
  /** Stops pausing motions and plays those paused, giving how many now run. */
  const resumeMotion = () =>
    page.evaluate(() => {
      (window as any).__pauseMotion = null;
      const paused = document.getAnimations().filter((animation) => animation.playState === 'paused');
      paused.forEach((animation) => animation.play());
      return paused.filter((animation) => animation.playState === 'running').length;
    });
  const divider = async () => (await page.locator('[style*="col-resize"]').last().boundingBox())!;

  // A split animates the box while the terminal resizes once, at the start,
  // and the new pane shows no connection label. Dividers sit at their final
  // positions, so they take no input until the boxes get there.
  await page.locator('[data-pane-terminal]').first().click();
  const left = await newWindow();
  const fullWidth = await width(left);
  await countResizes(left);
  const frames = page.evaluate(
    () =>
      new Promise<{ labels: number; hits: number; settling: number }>((resolve) => {
        const result = { labels: 0, hits: 0, settling: 0 };
        const end = performance.now() + 800;
        const tick = () => {
          if (document.querySelector('[data-pane-id] > [role="status"]')) result.labels++;
          const divider = document.querySelector<HTMLElement>('[style*="col-resize"][data-settling]');
          if (divider) {
            result.settling++;
            const r = divider.getBoundingClientRect();
            if (document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === divider) result.hits++;
          }
          if (performance.now() < end) requestAnimationFrame(tick);
          else resolve(result);
        };
        requestAnimationFrame(tick);
      }),
  );
  // The easing is steep: a tenth of the duration moves the box over a third of the way.
  await pauseNext('pane-motion', 0.1);
  await split('%');
  await motionPaused('pane-motion', `[data-pane-id="${left}"][style]`);
  const splitFrames = await frames;
  const midWidth = await width(left);
  assert((await resumeMotion()) > 0, 'the motion plays on');
  await settled();
  const halfWidth = await width(left);
  assert.equal(await resizes(left), 1, 'the terminal resizes once');
  assert.equal(splitFrames.labels, 0, 'the new pane shows no connection label');
  assert(
    midWidth < fullWidth - 50 && midWidth > halfWidth + 50,
    `the box animates: ${midWidth} (${halfWidth}–${fullWidth})`,
  );
  assert(splitFrames.settling > 0 && splitFrames.hits === 0, 'the divider takes no input while boxes move');
  const settledDivider = await divider();
  assert.equal(
    await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x, y)?.matches('[style*="col-resize"]'),
      [settledDivider.x + settledDivider.width / 2, settledDivider.y + settledDivider.height / 2],
    ),
    true,
    'the divider takes input once they settle',
  );
  console.log('PASS a split animates, resizing the terminal once, and enables its divider once settled');

  // Dragging keeps the grid until the release, which the layout keeps while
  // the server confirms it, and the release resizes the grid once even where
  // the pointer moved since its last move event.
  const startWidth = await width(left);
  const startCols = await cols(left);
  let d = await divider();
  const y = d.y + d.height / 2;
  await countResizes(left);
  await page.mouse.move(d.x + d.width / 2, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(d.x + d.width / 2 - i * 20, y);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  }
  assert((await width(left)) < startWidth - 150, 'the pane follows the drag');
  assert.equal(await cols(left), startCols, 'the grid keeps its size while dragging');
  holdReplies = true;
  const releaseX = d.x + d.width / 2 - 260;
  const widths = box(left).evaluate(
    (el) =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = [];
        const end = performance.now() + 300;
        const tick = () => {
          seen.push(el.getBoundingClientRect().width);
          if (performance.now() < end) requestAnimationFrame(tick);
          else resolve(seen);
        };
        requestAnimationFrame(tick);
      }),
  );
  await page.locator('[style*="col-resize"]').last().dispatchEvent('pointerup', { clientX: releaseX, clientY: y });
  await page.mouse.up();
  const released = await widths;
  holdReplies = false;
  for (const message of held.splice(0)) control!.send(message);
  assert(Math.max(...released) < startWidth - 200, 'the released layout never jumps back');
  await dragEnded();
  await settled();
  await waitForAsync(page, (id) => (window as any).__resizes[id] > 0, left);
  assert.equal(await resizes(left), 1, 'the release resizes the grid once');
  assert((await cols(left)) < startCols);
  assert((await width(left)) < startWidth - 200, 'the server keeps the released layout');
  console.log('PASS a divider drag resizes the terminal once, at its release, and never jumps back');

  // A canceled drag puts the layout back without resizing.
  const beforeCancel = await width(left);
  d = await divider();
  await countResizes(left);
  await page.mouse.move(d.x + d.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(d.x + d.width / 2 + 120, y, { steps: 4 });
  await page.locator('[style*="col-resize"]').last().dispatchEvent('pointercancel');
  await page.mouse.up();
  await dragEnded();
  // absence: no resize follows.
  await settled();
  assert.equal(Math.round(await width(left)), Math.round(beforeCancel));
  assert.equal(await resizes(left), 0, 'a canceled drag never resizes the grid');
  console.log('PASS a canceled drag keeps the layout and the grid');

  // A drag whose window stops being shown ends, rather than leaving terminals
  // unfitted.
  const dragWindow = await shown();
  d = await divider();
  await page.mouse.move(d.x + d.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(d.x + d.width / 2 - 150, y, { steps: 4 });
  await switchWindow(dragWindow.sessionId, 0);
  await dragEnded();
  await page.mouse.up();
  await switchWindow(dragWindow.sessionId, dragWindow.index);
  await waitForAsync(
    page,
    async (id) =>
      (await import('/src/state/store.tsx' as string)).useStore
        .getState()
        .allSessions[0].windows.some((w: { id: string }) => w.id === id),
    dragWindow.windowId,
  );
  await page.waitForFunction((id) => !!document.querySelector(`[data-pane-id="${id}"][style*="display: flex"]`), left);
  assert.equal(Math.round(await width(left)), Math.round(beforeCancel), 'the drag left no ratio behind');
  const narrowCols = await cols(left);
  await page.setViewportSize({ width: 1800, height: 900 });
  await waitForAsync(
    page,
    async ([id, before]) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().terminals.get(id).cols > before;
    },
    [left, narrowCols] as const,
  );
  await page.setViewportSize({ width: 1400, height: 900 });
  console.log('PASS a drag ends when its window stops being shown');

  // A change during a motion starts from where the boxes show.
  await settled();
  await countResizes(left);
  const right = (await shown()).panes.find((id) => id !== left)!;
  await box(right).locator('[data-pane-terminal]').click();
  // Pause the close's motion partway, then split the growing pane.
  await pauseNext('pane-motion', 0.2);
  await page.keyboard.type('exit');
  await page.keyboard.press('Enter');
  await motionPaused('pane-motion', `[data-pane-id="${left}"][style]`);
  await page.evaluate(() => ((window as any).__pauseMotion = null));
  const paused = await width(left);
  assert(
    paused > beforeCancel + 50 && paused < fullWidth - 50,
    `paused mid-motion at ${paused} (${beforeCancel}–${fullWidth})`,
  );
  // Right after the commit that adds a pane, its animations have started.
  const interrupted = box(left).evaluate(
    (el) =>
      new Promise<number>((resolve) => {
        const observer = new MutationObserver(() => {
          if (document.querySelectorAll('[data-pane-id][style*="display: flex"]').length < 2) return;
          observer.disconnect();
          resolve(el.getBoundingClientRect().width);
        });
        observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['style'] });
        setTimeout(() => resolve(-1), 3000);
      }),
  );
  await box(left).locator('[data-pane-terminal]').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('"');
  const firstFrame = await interrupted;
  assert(Math.abs(firstFrame - paused) < 2, `the next motion starts at ${firstFrame}, not ${paused}`);
  // The closed pane's box, paused with the rest.
  await resumeMotion();
  await settled();
  console.log('PASS a change during a motion starts from where the boxes show');

  // Closing a pane shrinks its empty box away while the other grows; switching
  // windows meanwhile takes it along.
  const bottom = (await shown()).panes.find((id) => id !== left)!;
  await box(bottom).locator('[data-pane-terminal]').click();
  await pauseNext('pane-motion');
  await page.keyboard.type('exit');
  await page.keyboard.press('Enter');
  await motionPaused('pane-motion', '[data-pane-ghost]');
  await resumeMotion();
  await page.locator('[data-pane-ghost]').waitFor({ state: 'detached' });
  await settled();
  assert.equal(Math.round(await width(left)), Math.round(fullWidth));
  await split('%');
  await settled();
  const closing = (await shown()).panes.find((id) => id !== left)!;
  await box(closing).locator('[data-pane-terminal]').click();
  await pauseNext('pane-motion');
  await page.keyboard.type('exit');
  await page.keyboard.press('Enter');
  await page.locator('[data-pane-ghost]').waitFor();
  await motionPaused('pane-motion', '[data-pane-ghost]');
  const ghostWindow = await shown();
  await switchWindow(ghostWindow.sessionId, 0);
  await page.locator('[data-pane-ghost]').waitFor({ state: 'detached' });
  await resumeMotion();
  await switchWindow(ghostWindow.sessionId, ghostWindow.index);
  await page.waitForFunction((id) => !!document.querySelector(`[data-pane-id="${id}"][style*="display: flex"]`), left);
  console.log("PASS a close's box shrinks away, and only over its window");

  // A slow connection still says so.
  await settled();
  slowPanes = Promise.withResolvers<void>();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('"');
  const connecting = page.locator('[data-pane-id] > [role="status"]', { hasText: 'Connecting…' });
  await connecting.waitFor();
  const paneBox = (await connecting.locator('..').boundingBox())!;
  const icon = (await connecting.locator('[data-spinner]').boundingBox())!;
  const label = (await connecting.getByText('Connecting…').boundingBox())!;
  assert.deepEqual([icon.width, icon.height], [36, 36]);
  assert(Math.abs(icon.x + 18 - paneBox.x - paneBox.width / 2) < 1);
  assert(Math.abs(label.x + label.width / 2 - icon.x - 18) < 1);
  assert(icon.y + icon.height < label.y);
  assert(Math.abs((icon.y + label.y + label.height) / 2 - paneBox.y - paneBox.height / 2) < 1);
  slowPanes.resolve();
  slowPanes = undefined;
  await connecting.waitFor({ state: 'detached' });
  await settled();
  console.log('PASS a slow pane connection shows its label');

  // Zoom grows the box to fill the window over the other panes, which show
  // until it settles, and unzooming shrinks it back; the terminal resizes once
  // each way, dividers stay hidden, and the zoom line shows throughout.
  const setAnimations = async (on: boolean) => {
    await page.evaluate(async (on) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().controlSendFn({ type: 'update_config', update: { animations: on } });
    }, on);
    await waitForAsync(
      page,
      async (on) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return (useStore.getState().config.animations !== false) === on;
      },
      on,
    );
  };
  const zoomedPane = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      return (session.windows[session.active_window].zoomed_pane ?? null) as string | null;
    });
  const toggleZoom = async (on: boolean) => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('z');
    await waitForAsync(
      page,
      async (on) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const session = useStore.getState().allSessions[0];
        return !!session.windows[session.active_window].zoomed_pane === on;
      },
      on,
    );
  };
  const shows = (id: string) => box(id).evaluate((el) => getComputedStyle(el).display !== 'none');
  const dividers = () => page.locator('[style*="col-resize"]').count();
  /** The zoom line's color, or null without one. It moves with the pane's box. */
  const line = (id: string) =>
    page.evaluate((id) => {
      const line = document.querySelector('[data-zoom-line]');
      if (!line) return null;
      const [a, b] = [line, document.querySelector(`[data-pane-id="${id}"][style]`)!].map((el) =>
        el.getBoundingClientRect(),
      );
      if (Math.abs(a.top - b.top) > 1 || Math.abs(a.left - b.left) > 1 || Math.abs(a.width - b.width) > 1)
        throw new Error('the zoom line is off its pane');
      return getComputedStyle(line).borderTopColor;
    }, id);
  await settled();
  const zoomPane = await newWindow();
  const zoomFull = await width(zoomPane);
  await split('%');
  await settled();
  const zoomOther = (await shown()).panes.find((id) => id !== zoomPane)!;
  await box(zoomPane).locator('[data-pane-terminal]').click();
  const zoomHalf = await width(zoomPane);
  assert.equal(await line(zoomPane), null, 'the active pane has no line');
  await countResizes(zoomPane);
  await pauseNext('pane-motion', 0.1);
  await toggleZoom(true);
  await motionPaused('pane-motion', `[data-pane-id="${zoomPane}"][style]`);
  const growing = await width(zoomPane);
  assert(
    growing > zoomHalf + 50 && growing < zoomFull - 50,
    `zooming grows the box: ${growing} (${zoomHalf}–${zoomFull})`,
  );
  assert(await shows(zoomOther), 'the other pane shows while the box grows');
  assert.equal(await dividers(), 0, 'no divider while zooming');
  const zoomLine = await line(zoomPane);
  assert(zoomLine, 'the zoom line shows from the start');
  await resumeMotion();
  await settled();
  await page.waitForFunction(
    (id) => !!document.querySelector(`[data-pane-id="${id}"][style*="display: none"]`),
    zoomOther,
  );
  assert.equal(Math.round(await width(zoomPane)), Math.round(zoomFull));
  assert.equal(await resizes(zoomPane), 1, 'zooming resizes the terminal once');
  await countResizes(zoomPane);
  await pauseNext('pane-motion', 0.1);
  await toggleZoom(false);
  await motionPaused('pane-motion', `[data-pane-id="${zoomPane}"][style]`);
  const shrinking = await width(zoomPane);
  assert(shrinking > zoomHalf + 50 && shrinking < zoomFull - 50, `unzooming shrinks the box: ${shrinking}`);
  assert(await shows(zoomOther), 'the other pane shows around the shrinking box');
  // The box is opaque over the pane it still covers, as hit testing has it.
  const otherTerminal = (await box(zoomOther).locator('[data-pane-terminal]').boundingBox())!;
  const underBox = { x: otherTerminal.x, y: otherTerminal.y, width: 80, height: 16 };
  const covered = await page.screenshot({ clip: underBox });
  assert.equal(
    await page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.closest('[data-pane-id]')?.getAttribute('data-pane-id'),
      [underBox.x + 4, underBox.y + 4],
    ),
    zoomPane,
  );
  assert.equal(await dividers(), 0, 'no divider until unzooming settles');
  assert.equal(await line(zoomPane), zoomLine, 'the zoom line shows until the end');
  await resumeMotion();
  await settled();
  assert.equal(Math.round(await width(zoomPane)), Math.round(zoomHalf));
  assert(!covered.equals(await page.screenshot({ clip: underBox })), 'the shrinking box covers the other pane');
  assert.equal(await resizes(zoomPane), 1, 'unzooming resizes the terminal once');
  assert.equal(await dividers(), 1, 'the divider returns once settled');
  assert.equal(await line(zoomPane), null);
  console.log('PASS zoom grows the box over the other panes and unzooming shrinks it, resizing the terminal once');

  // Zooming again mid-motion reverses from where the box shows.
  await pauseNext('pane-motion', 0.1);
  await toggleZoom(true);
  await motionPaused('pane-motion', `[data-pane-id="${zoomPane}"][style]`);
  const reversing = await width(zoomPane);
  // The next motion pauses where it starts.
  await pauseNext('pane-motion', 0);
  await toggleZoom(false);
  await page.waitForFunction(
    (selector) =>
      document
        .querySelector(selector)
        ?.getAnimations()
        .some((a) => a.id === 'pane-motion' && a.playState === 'paused' && a.currentTime === 0),
    `[data-pane-id="${zoomPane}"][style]`,
  );
  const reversed = await width(zoomPane);
  assert(Math.abs(reversed - reversing) < 2, `the reverse starts at ${reversed}, not ${reversing}`);
  await resumeMotion();
  await settled();
  assert.equal(Math.round(await width(zoomPane)), Math.round(zoomHalf));
  assert(await shows(zoomOther));
  console.log('PASS zooming mid-motion reverses from where the box shows');

  // Crossing into the one-pane view mid-zoom drops the motion.
  await pauseNext('pane-motion', 0.1);
  await toggleZoom(true);
  await motionPaused('pane-motion', `[data-pane-id="${zoomPane}"][style]`);
  await page.evaluate(() => ((window as any).__pauseMotion = null));
  await page.setViewportSize({ width: 600, height: 900 });
  await page.waitForFunction(
    (id) => !!document.querySelector(`[data-pane-id="${id}"][style*="display: none"]`),
    zoomOther,
  );
  assert.equal(
    await page.evaluate(
      () => document.getAnimations().filter((a) => a.id === 'pane-motion' && a.playState !== 'finished').length,
    ),
    0,
    'no motion runs in the one-pane view',
  );
  const stageWidth = await page.evaluate(
    (id) => document.querySelector(`[data-pane-id="${id}"][style]`)!.parentElement!.getBoundingClientRect().width,
    zoomPane,
  );
  assert(Math.abs((await width(zoomPane)) - stageWidth) < 2, 'the zoomed pane fills the window at once');
  await page.setViewportSize({ width: 1400, height: 900 });
  await toggleZoom(false);
  await settled();
  assert.equal(Math.round(await width(zoomPane)), Math.round(zoomHalf));
  console.log('PASS the one-pane view drops a running zoom motion');

  // Only server zoom changes the line and marks the window in either bar.
  const checkZoom = async (id: string, zoomed: boolean) => {
    const { width: viewport } = page.viewportSize()!;
    const narrow = viewport < 768;
    const bar = narrow
      ? page.getByRole('toolbar', { name: 'Terminal controls' })
      : page.getByRole('navigation', { name: 'Location' });
    const currentTab = bar.getByRole('group', { name: 'Windows' }).locator('[aria-current="true"]');
    await currentTab.waitFor();
    await settled();
    const full = narrow || zoomed;
    const other = id === zoomPane ? zoomOther : zoomPane;
    assert.equal(await zoomedPane(), zoomed ? id : null);
    assert.equal((await currentTab.innerText()).includes('⛶'), zoomed, 'window zoom marker');
    assert.equal(await shows(other), !full);
    assert.equal(await dividers(), full ? 0 : 1);
    assert(await box(id).evaluate((el) => el.contains(document.activeElement)), 'shown pane owns focus');
    const area = await box(id).evaluate((el) => el.parentElement!.getBoundingClientRect().width);
    assert(Math.abs((await width(id)) - (full ? area : area / 2)) < 1, 'pane width');
    assert.equal(await line(id), zoomed ? zoomLine : null, `zoom line at ${viewport}px`);
  };
  await checkZoom(zoomPane, false);
  await page.setViewportSize({ width: 700, height: 900 });
  await checkZoom(zoomPane, false);
  await command(page, { type: 'select_pane', session_id: (await shown()).sessionId, pane_id: zoomOther });
  await checkZoom(zoomOther, false);
  await toggleZoom(true);
  await checkZoom(zoomOther, true);
  await page.setViewportSize({ width: 768, height: 900 });
  await checkZoom(zoomOther, true);
  await page.setViewportSize({ width: 767, height: 900 });
  await checkZoom(zoomOther, true);
  await toggleZoom(false);
  await checkZoom(zoomOther, false);
  await page.setViewportSize({ width: 1400, height: 900 });
  await checkZoom(zoomOther, false);
  await box(zoomPane).locator('[data-pane-terminal]').click();
  await checkZoom(zoomPane, false);
  console.log('PASS the zoom line and window marker distinguish zoom from a narrow split');

  // animations = false zooms at once.
  await setAnimations(false);
  await toggleZoom(true);
  const motions = () => page.evaluate(() => document.getAnimations().filter((a) => a.id === 'pane-motion').length);
  assert.equal(await motions(), 0);
  await page.waitForFunction(
    (id) => !!document.querySelector(`[data-pane-id="${id}"][style*="display: none"]`),
    zoomOther,
  );
  assert.equal(Math.round(await width(zoomPane)), Math.round(zoomFull));
  await toggleZoom(false);
  assert.equal(await motions(), 0);
  assert.equal(await zoomedPane(), null);
  await setAnimations(true);
  console.log('PASS animations = false zooms at once');

  // Closing the zoomed pane unzooms and leaves the other shown, filling the window.
  await box(zoomPane).locator('[data-pane-terminal]').click();
  await toggleZoom(true);
  await settled();
  await page.keyboard.type('exit');
  await page.keyboard.press('Enter');
  await waitForAsync(page, (id) => !document.querySelector(`[data-pane-id="${id}"]`), zoomPane);
  await settled();
  await page.locator('[data-pane-ghost]').waitFor({ state: 'detached' });
  assert(await shows(zoomOther), 'the other pane shows');
  assert.equal(Math.round(await width(zoomOther)), Math.round(zoomFull));
  assert.equal(await zoomedPane(), null);
  console.log('PASS closing a zoomed pane leaves the other filling the window');

  // The recent windows view shrinks the shown window into its tile and grows the picked
  // one out of its own, keeping terminals: no new connection, replay, or resize.
  await settled();
  const stage = page.locator('[data-panes-stage]');
  const recentWindows = page.locator('[data-recent-windows]');
  const toggle = async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('w');
  };
  const zoomed = await shown();
  for (const id of zoomed.panes) await countResizes(id);
  await page.evaluate(async (ids) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    (window as any).__terms = ids.map((id) => useStore.getState().terminals.get(id));
  }, zoomed.panes);
  const sameTerminals = () =>
    page.evaluate(async (ids) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return ids.every((id, i) => useStore.getState().terminals.get(id) === (window as any).__terms[i]);
    }, zoomed.panes);
  const socketsBefore = paneSockets;
  const fullStage = (await stage.boundingBox())!;
  /** Seeks the stage's paused zoom to `progress`, giving its width there. */
  const zoomWidthAt = (progress: number) =>
    stage.evaluate((el, progress) => {
      const zoom = el.getAnimations().find((animation) => animation.id === 'recent-windows-zoom')!;
      zoom.currentTime = (zoom.effect!.getComputedTiming().duration as number) * progress;
      return el.getBoundingClientRect().width;
    }, progress);
  await pauseNext('recent-windows-zoom');
  await toggle();
  await recentWindows.waitFor();
  await motionPaused('recent-windows-zoom');
  const tile = (await page.locator(`[data-recent-window="${zoomed.windowId}"]`).boundingBox())!;
  const out = await zoomWidthAt(0.1);
  const end = await zoomWidthAt(0.999);
  assert((await resumeMotion()) > 0, 'the zoom plays on');
  await settled();
  assert(
    out < fullStage.width - 50 && out > tile.width + 20,
    `the window shrinks into its tile: ${Math.round(out)} (${Math.round(tile.width)}–${Math.round(fullStage.width)})`,
  );
  assert(end <= tile.width + 1 && end > tile.width / 2, `it ends on its tile: ${Math.round(end)}`);
  assert.equal(await stage.getAttribute('inert'), '', 'the panes are hidden behind the recent windows view');
  // Arrows move from the shown window, first, to the one before it.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await recentWindows.waitFor({ state: 'detached' });
  await waitForAsync(
    page,
    async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      return session.windows[session.active_window].id !== id;
    },
    zoomed.windowId,
  );
  await settled();
  assert.equal(await stage.getAttribute('inert'), null);
  // The picked window's pane takes focus once it shows.
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Terminal');
  // Back with a digit, from the key binding.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('w');
  await recentWindows.waitFor();
  await settled();
  await page.keyboard.press('2');
  await pauseNext('recent-windows-zoom');
  await page.keyboard.press('Enter');
  await motionPaused('recent-windows-zoom');
  const back = await zoomWidthAt(0.1);
  await resumeMotion();
  await recentWindows.waitFor({ state: 'detached' });
  await settled();
  assert.equal((await shown()).windowId, zoomed.windowId);
  assert(
    back < fullStage.width - 50 && back > tile.width + 20,
    `the window grows out of its tile: ${Math.round(back)}`,
  );
  // Esc zooms back into the shown window.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('w');
  await recentWindows.waitFor();
  await settled();
  await page.keyboard.press('Escape');
  await recentWindows.waitFor({ state: 'detached' });
  await settled();
  assert.equal((await shown()).windowId, zoomed.windowId);
  assert.equal(Math.round((await stage.boundingBox())!.width), Math.round(fullStage.width));
  assert(await sameTerminals(), 'the terminals are the same instances');
  assert.equal(paneSockets, socketsBefore, 'no pane reconnects');
  for (const id of zoomed.panes) assert.equal(await resizes(id), 0, 'no terminal resizes');
  console.log('PASS the recent windows view zooms windows out and in, keeping their terminals');

  // Mid-zoom, the shrinking window is over the recent windows view; after it, the first
  // terminal in the page is still a pane's, not a thumbnail's.
  await pauseNext('recent-windows-zoom', 0.5);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('w');
  await motionPaused('recent-windows-zoom');
  assert(
    await stage.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }),
    'the window shows over the recent windows view while it zooms',
  );
  await resumeMotion();
  await settled();
  await page.waitForFunction(() => document.querySelector('[data-recent-windows] [data-pane-terminal]'));
  assert(await page.evaluate(() => !!document.querySelector('[data-pane-terminal]')?.closest('[data-panes-stage]')));
  await page.keyboard.press('Escape');
  await recentWindows.waitFor({ state: 'detached' });
  await settled();
  console.log('PASS the zooming window shows over the recent windows view, which comes after the panes');

  // With focus in the side nav, Esc and prefix + w still close it.
  const terminalFocused = () =>
    page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Terminal');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('w');
  await recentWindows.waitFor();
  await settled();
  await page.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).focus();
  await page.keyboard.press('Tab');
  // The first Esc dismisses the button's tooltip.
  await page.locator('[role="tooltip"]:popover-open').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[role="tooltip"]:popover-open').waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await recentWindows.waitFor({ state: 'detached' });
  await terminalFocused();
  await toggle();
  await recentWindows.waitFor();
  await settled();
  await page.getByRole('navigation').getByRole('button', { name: 'Go to', exact: true }).focus();
  await toggle();
  await recentWindows.waitFor({ state: 'detached' });
  await terminalFocused();
  await settled();
  console.log('PASS Esc and prefix + w close the recent windows view from the side nav');

  // Tab and the arrows select what they focus, and Enter or Space opens just that.
  for (const [keys, key, index] of [
    [['Tab', 'Tab'], 'Enter', 1],
    [['Tab', 'Tab'], 'Space', 1],
    [['Tab', 'Tab', 'ArrowLeft'], 'Enter', 0],
    [['ArrowRight'], 'Enter', 1],
  ] as const) {
    await toggle();
    await recentWindows.waitFor();
    await settled();
    await page.waitForFunction(() => document.activeElement?.closest('[data-recent-windows]'));
    for (const key of keys) await page.keyboard.press(key);
    const tiles = recentWindows.locator('[data-recent-window]');
    const current = recentWindows.locator('*:has(> [data-recent-window]):has(> [aria-current="true"])');
    const wanted = await tiles.nth(index).getAttribute('data-recent-window');
    assert.equal(await current.locator('[data-recent-window]').getAttribute('data-recent-window'), wanted, keys.join());
    if (keys[0] === 'Tab') assert(await current.locator('> button').evaluate((el) => el === document.activeElement));
    await page.evaluate(() => {
      const send = WebSocket.prototype.send;
      const sent: string[] = ((window as any).switches = []);
      WebSocket.prototype.send = function (data) {
        if (typeof data === 'string' && data.includes('"switch_window"')) sent.push(data);
        send.call(this, data);
      };
      (window as any).restoreSend = () => (WebSocket.prototype.send = send);
    });
    await page.keyboard.press(key);
    await recentWindows.waitFor({ state: 'detached' });
    await page.waitForFunction(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions.some((s: any) => s.windows[s.active_window]?.id === id);
    }, wanted);
    const switches = await page.evaluate(() => {
      (window as any).restoreSend();
      return (window as any).switches as string[];
    });
    assert.equal(switches.length, 1, `${key} after ${keys}: ${switches}`);
    await settled();
  }
  console.log('PASS Tab, arrows, Enter and Space agree on one recent window');

  // Closing the focused window passes the focus on, so the keys still work.
  const extra = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { allSessions } = useStore.getState();
    return { session: allSessions[0].id, windows: allSessions.flatMap((s: any) => s.windows.map((w: any) => w.id)) };
  });
  await command(page, { type: 'create_window', session_id: extra.session });
  await toggle();
  await recentWindows.waitFor();
  await settled();
  const added = await page.evaluate(async (before) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const windows = useStore.getState().allSessions.flatMap((s: any) => s.windows);
    return windows.find((w: any) => !before.includes(w.id));
  }, extra.windows);
  const addedTile = recentWindows.locator(`*:has(> [data-recent-window="${added.id}"]) > button`);
  await addedTile.focus();
  await command(page, { type: 'kill_window', window_id: added.id });
  await addedTile.waitFor({ state: 'detached' });
  const focusedTile = recentWindows.locator('*:has(> [data-recent-window]) > button:focus');
  await focusedTile.waitFor();
  await page.keyboard.press('1');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-recent-window]')[1]?.parentElement?.querySelector(':scope > button:focus'),
  );
  await page.keyboard.press('Escape');
  await recentWindows.waitFor({ state: 'detached' });
  await terminalFocused();
  await settled();
  console.log('PASS a recent window that closes passes its focus on');

  // The file browser closes as the recent windows view opens; its modal would make the recent windows view inert.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('f');
  await page.locator('dialog[open]').waitFor();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('w');
  await recentWindows.waitFor();
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.closest('[data-recent-windows]'));
  await page.keyboard.press('Escape');
  await recentWindows.waitFor({ state: 'detached' });
  await terminalFocused();
  await settled();
  console.log('PASS opening the recent windows view closes the file browser');

  // animations = false opens and closes it at once.
  await setAnimations(false);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('w');
  await recentWindows.waitFor();
  assert.equal(await stage.getAttribute('inert'), '');
  assert.equal(
    await page.evaluate(() => document.getAnimations().filter((a) => a.id === 'recent-windows-zoom').length),
    0,
  );
  await page.keyboard.press('Escape');
  await recentWindows.waitFor({ state: 'detached' });
  assert.equal(await stage.getAttribute('inert'), null);
  await setAnimations(true);
  console.log('PASS animations = false opens and closes the recent windows view at once');

  // On narrow screens its tiles scroll, keeping the selected one in view.
  const narrowSession = (await shown()).sessionId;
  for (let i = 0; i < 4; i++)
    assert(
      (
        await page.request.post(`${url}/api/sessions/${narrowSession}/windows`, {
          headers: { Authorization: `Bearer ${token}` },
          data: {},
        })
      ).ok(),
    );
  await page.setViewportSize({ width: 600, height: 380 });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Terminal');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('w');
  await recentWindows.waitFor();
  await settled();
  const inView = (index: number) =>
    page.evaluate((index) => {
      const preview = document.querySelectorAll('[data-recent-windows] [data-recent-window]')[index]!;
      const label = preview.previousElementSibling!;
      const area = preview.closest('[data-recent-scroller]')!.getBoundingClientRect();
      return [label, preview].every((element) => {
        const rect = element.getBoundingClientRect();
        return rect.height > 0 && rect.top >= area.top - 1 && rect.bottom <= area.bottom + 1;
      });
    }, index);
  assert(await inView(0));
  assert.equal(await inView(3), false, 'the tiles overflow');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  assert(await inView(3), 'the selected tile scrolls into view');
  await page.keyboard.press('Escape');
  await recentWindows.waitFor({ state: 'detached' });
  await settled();
  await page.setViewportSize({ width: 1400, height: 900 });
  console.log('PASS narrow screens keep the selected tile in view');

  // Another client closing a window keeps the selected one, or selects a tile near its slot.
  const setGridCount = (count: number) =>
    page.evaluate(async (count) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().controlSendFn({ type: 'update_config', update: { window_grid_count: count } });
    }, count);
  const gridCountBefore = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().config.window_grid_count as number;
  });
  await setGridCount(4);
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().config.window_grid_count === 4;
  });
  for (let i = 0; i < 2; i++)
    assert(
      (
        await page.request.post(`${url}/api/sessions/${narrowSession}/windows`, {
          headers: { Authorization: `Bearer ${token}` },
          data: {},
        })
      ).ok(),
    );
  await terminalFocused();
  /** The tiles' windows in order, and the selected tile's slot. */
  const tiles = () =>
    page.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-recent-windows] [data-recent-window]')];
      const buttons = [...document.querySelectorAll('[data-recent-windows] button[aria-label*="›"]')];
      return {
        ids: cards.map((card) => card.getAttribute('data-recent-window')!),
        selected: buttons.findIndex((button) => button.hasAttribute('aria-current')),
      };
    });
  const closeWindow = async (id: string) => {
    assert(
      (await page.request.delete(`${url}/api/windows/${id}`, { headers: { Authorization: `Bearer ${token}` } })).ok(),
    );
    await page.waitForFunction((id) => !document.querySelector(`[data-recent-window="${id}"]`), id);
  };
  const pickWith = async (key: string) => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('w');
    await recentWindows.waitFor();
    await settled();
    await page.keyboard.press(key);
    return tiles();
  };
  const enterShows = async (id: string) => {
    await page.keyboard.press('Enter');
    await recentWindows.waitFor({ state: 'detached' });
    await waitForAsync(
      page,
      async (id) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const session = useStore.getState().allSessions[0];
        return session.windows[session.active_window].id === id;
      },
      id,
    );
    await terminalFocused();
    await settled();
  };
  // A surviving selection: tile 4 moves to slot 3.
  const surviving = await pickWith('4');
  assert.equal(surviving.ids.length, 4);
  assert.equal(surviving.selected, 3);
  await closeWindow(surviving.ids[1]!);
  await waitForAsync(
    page,
    async () => document.querySelectorAll('[data-recent-windows] [data-recent-window]').length === 4,
  );
  const moved = await tiles();
  assert.equal(moved.ids[2], surviving.ids[3]);
  assert.equal(moved.selected, 2, 'the selected window keeps its highlight in its new slot');
  await enterShows(surviving.ids[3]!);
  // A removed selection: the tile sliding into its slot takes it, and keys move from there.
  const removed = await pickWith('3');
  assert.equal(removed.selected, 2);
  await closeWindow(removed.ids[2]!);
  const after = await tiles();
  assert.equal(after.ids[2], removed.ids[3]);
  assert.equal(after.selected, 2, 'a tile near the closed window is selected');
  await page.keyboard.press('ArrowRight');
  assert.equal((await tiles()).selected, 3);
  await enterShows(after.ids[3]!);
  console.log('PASS live window changes keep the recent windows selection');

  // Closing tile 2 moves the selected window from the second row to the first.
  await page.setViewportSize({ width: 600, height: 380 });
  await settled();
  const narrow = await pickWith('3');
  assert.equal(narrow.ids.length, 4);
  assert.equal(narrow.selected, 2);
  assert(await inView(2), 'the selected tile scrolls into view on the second row');
  assert.equal(await inView(0), false, 'the first row is clipped');
  await closeWindow(narrow.ids[1]!);
  await settled();
  const reordered = await tiles();
  assert.equal(reordered.selected, 1);
  assert.equal(reordered.ids[1], narrow.ids[2]);
  assert(await inView(1), 'the selected label and preview scroll back into view on the first row');
  await enterShows(narrow.ids[2]!);
  console.log('PASS the selected recent window stays in view when it moves up a row');

  // A change after the selection should leave a manual scroll alone.
  const manual = await pickWith('3');
  const scroller = recentWindows.locator('[data-recent-scroller]');
  await scroller.evaluate((el) => (el.scrollTop = 0));
  assert.equal(await inView(2), false);
  await closeWindow(manual.ids[3]!);
  await settled();
  assert.equal(await scroller.evaluate((el) => el.scrollTop), 0, 'the grid keeps its scroll position');
  await page.keyboard.press('Escape');
  await recentWindows.waitFor({ state: 'detached' });
  await terminalFocused();
  await page.setViewportSize({ width: 1400, height: 900 });
  await setGridCount(gridCountBefore);
  await settled();
  console.log('PASS unrelated window changes preserve manual scrolling');

  // Reduced motion changes the layout at once.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await split('%');
  assert.equal(
    await page.evaluate(() => document.getAnimations().filter((a) => a.constructor === Animation).length),
    0,
  );
  console.log('PASS reduced motion changes the layout at once');

  // So does the recent windows view.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('w');
  await recentWindows.waitFor();
  assert.equal(await stage.getAttribute('inert'), '');
  assert.equal(
    await page.evaluate(() => document.getAnimations().filter((a) => a.id === 'recent-windows-zoom').length),
    0,
  );
  await page.keyboard.press('Escape');
  await recentWindows.waitFor({ state: 'detached' });
  assert.equal(await stage.getAttribute('inert'), null);
  console.log('PASS reduced motion opens and closes the recent windows view at once');

  await page.setViewportSize({ width: 390, height: 700 });
  const { sessionId, windowId } = await shown();
  for (const [colorScheme, gridCount, sessionName, windowName, sessionCut, windowCut] of [
    ['light', 4, '42', '17', false, false],
    ['dark', 1, 'oodi-task-328-picker-selection-work', 'ui', false, false],
    ['light', 4, '42', 'long-window-'.repeat(6), false, true],
    ['dark', 4, 'long-session-'.repeat(6), 'long-window-'.repeat(6), true, true],
  ] as const) {
    await setColorScheme(page, colorScheme);
    await setGridCount(gridCount);
    await command(page, { type: 'rename_session', session_id: sessionId, name: sessionName });
    await command(page, { type: 'rename_window', session_id: sessionId, name: windowName });
    await terminalFocused();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('w');
    await recentWindows.waitFor();
    await settled();
    const header = recentWindows.locator(`*:has(+ [data-recent-window="${windowId}"])`);
    assert.equal(await header.locator('kbd').textContent(), '1');
    assert.equal(await header.locator('> :last-child').textContent(), `${sessionName}:${windowName}`);
    const cuts = await header.locator('> :last-child').evaluate((label) =>
      [label.firstElementChild!, label.lastElementChild!].map((name) => name.scrollWidth > name.clientWidth),
    );
    assert.deepEqual(cuts, [sessionCut, windowCut], `${sessionName}:${windowName}`);
    assert(await header.evaluate((el) => {
      const key = el.querySelector('kbd')!.getBoundingClientRect();
      const label = el.lastElementChild!;
      const window = label.lastElementChild!.getBoundingClientRect();
      return key.right < label.getBoundingClientRect().left && window.width > 10 &&
        window.right <= el.getBoundingClientRect().right + 1;
    }));
    await page.keyboard.press('Escape');
    await recentWindows.waitFor({ state: 'detached' });
  }
  console.log('PASS Recent windows separates shortcuts from numeric and long names');

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
