/** Run with `bun browser-test-stack.ts pages-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator, Page, WebSocketRoute } from 'playwright';
import { command, expectActionKeys, expectSurface, fullRecentRows, launchBrowser, poll, section, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const backend = process.env.OODI_TEST_BACKEND_URL ?? url;
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const encoder = new TextEncoder();

interface Owner {
  id: string;
  ws: WebSocket;
}

const connect = async (pane: string, query: string) => {
  const ws = new (WebSocket as any)(`${backend.replace('http', 'ws')}/ws/pane/${pane}?${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  }) as WebSocket;
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  return ws;
};

/** A viewer whose size has applied, if it is the pane's first: attaching sends a frame after that. */
const attach = async (pane: string, cols: number, rows: number) => {
  const ws = await connect(pane, `cols=${cols}&rows=${rows}`);
  await new Promise((resolve) => ws.addEventListener('message', resolve, { once: true }));
  return ws;
};

/**
 * Prints a burst of output at a size, with no viewer attached: `seq` can outrun
 * a socket, and the server drops a viewer that lags.
 */
const burst = async (pane: string, cols: number, rows: number, index: number) => {
  (await attach(pane, cols, rows)).close();
  // Computed, so the echoed command line doesn't match.
  const input = await fetch(`${url}/api/panes/${pane}/input`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: `seq 1 20000; echo burst-$((${index}+1))`, keys: ['Enter'] }),
  });
  assert(input.ok);
  await poll(
    async () =>
      (await (await fetch(`${url}/api/panes/${pane}/output`, { headers })).text()).includes(`burst-${index + 1}`),
    { timeout: 30_000, message: `burst ${index} at ${cols}x${rows} did not finish` },
  );
};

/**
 * A hook-reported agent in a new session, whose resize history ends at `cols`×`rows`.
 * `beforeAnnounce` runs before tabs can learn of the agent.
 */
const startAgent = async (
  name: string,
  cols: number,
  rows: number,
  beforeAnnounce?: (pane: string) => Promise<unknown>,
  program = 'sleep 99999',
): Promise<Owner> => {
  const created = await fetch(`${url}/api/sessions`, { method: 'POST', headers, body: JSON.stringify({ name }) });
  assert(created.ok);
  const session = await created.json();
  const snapshot = await (await fetch(`${url}/api/sessions/${session.id}`, { headers })).json();
  const id = snapshot.windows[0].panes[0].id;
  // Enough output that the replay spans frames.
  const sizes = [
    [cols - 30, rows - 8],
    [cols + 40, rows + 6],
    [cols - 50, rows - 4],
  ];
  for (const [i, [c, r]] of sizes.entries()) await burst(id, c, r, i);
  const ws = await attach(id, cols, rows);
  // Hook-only agents end at a shell prompt: announce it once its program runs.
  const started = new Promise<void>((resolve, reject) => {
    const decoder = new TextDecoder();
    let output = '';
    const timer = setTimeout(() => reject(new Error(`${name}'s program never started`)), 15_000);
    const onMessage = (event: MessageEvent) => {
      if (typeof event.data === 'string') return;
      output += decoder.decode(event.data as ArrayBuffer, { stream: true });
      if (!output.includes('agent-started')) return;
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      resolve();
    };
    ws.addEventListener('message', onMessage);
  });
  // Formatted, so the echoed command line doesn't match.
  ws.send(encoder.encode(`clear; printf 'agent-%s\\n' started; ${program}\n`));
  await started;
  await beforeAnnounce?.(id);
  const hook = await fetch(`${url}/api/panes/${id}/notify`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: name }),
  });
  assert(hook.ok);
  return { id, ws };
};

/** A mirror's frames up to and including `ready`. */
const mirrorFrames = async (pane: string) => {
  const ws = await connect(pane, 'mirror=1');
  return new Promise<any[]>((resolve, reject) => {
    const frames: any[] = [];
    ws.onmessage = (event) => {
      frames.push(typeof event.data === 'string' ? JSON.parse(event.data) : { type: 'data' });
      if (frames.at(-1).type === 'ready') {
        ws.close();
        resolve(frames);
      }
    };
    setTimeout(() => reject(new Error('no ready frame')), 15_000);
  });
};

/** Shows Live agents, or goes back to the last window. */
const setOpen = async (page: Page, open: boolean) => {
  await page.evaluate(async (open) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { lastWindowPath } = await import('/src/lib/views.ts' as string);
    const state = useStore.getState();
    state.navigateFn(open ? '/live' : lastWindowPath(state.allSessions));
  }, open);
  await page.locator('[data-pages-view]').waitFor({ state: open ? 'visible' : 'detached', timeout: 5000 });
};

/** Logs tile rects each frame in `__layouts`, from the moment any are visible. */
const watchLayouts = (page: Page) =>
  page.evaluate(() => {
    const state = { layouts: [] as { x: number; y: number; w: number; h: number }[][], stop: false };
    (window as any).__watch = state;
    const tick = () => {
      const area = document.querySelector<HTMLElement>('[data-agent-tiles]');
      // Not while the dialog is still closed (`display: none`) or the tiles transparent.
      if (area?.checkVisibility({ opacityProperty: true })) {
        const tiles = [...area.querySelectorAll<HTMLElement>(':scope > [data-agent-tile]')]
          .filter((tile) => getComputedStyle(tile).opacity !== '0')
          .map((tile) => ({ x: tile.offsetLeft, y: tile.offsetTop, w: tile.offsetWidth, h: tile.offsetHeight }));
        if (tiles.length) {
          const last = state.layouts.at(-1);
          // Ignore cell measurement rounding.
          const moved =
            !last ||
            last.length !== tiles.length ||
            tiles.some((tile, i) =>
              (['x', 'y', 'w', 'h'] as const).some((key) => Math.abs(tile[key] - last[i][key]) > 2),
            );
          if (moved) state.layouts.push(tiles);
        }
      }
      if (!state.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

/** Waits for the current layout, so what follows can't land before the first sample. */
const baseline = (page: Page) => waitForAsync(page, () => (window as any).__watch.layouts.length > 0);

const stopWatching = (page: Page) =>
  page.evaluate(() => {
    const state = (window as any).__watch;
    state.stop = true;
    return state.layouts as { x: number; y: number; w: number; h: number }[][];
  });

// Session menu options are named by session, then their agents' states.
const optionName = (session: string) => new RegExp(`^${session.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(`);

/** All of a tile count's mirrors have shown their replay. */
const replaysShown = (page: Page, count: number) =>
  waitForAsync(
    page,
    (count) =>
      [...document.querySelectorAll<HTMLElement>('[data-agent-mirror] .btm-wterm')].filter(
        (term) => getComputedStyle(term.parentElement!).visibility === 'visible',
      ).length === count,
    count,
  );

// Start in order to break ties in the urgency groups.
// In this order, the nine tiles of the kill check are narrow.
const agentD = await startAgent('agent-d', 160, 45);
const agentC = await startAgent('agent-c', 90, 24);
const agentB = await startAgent('agent-b', 120, 40);
const agentA = await startAgent('agent-a', 200, 50);
const agents = [agentA, agentB, agentC, agentD];

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => {
  const sockets: WebSocket[] = [];
  // Pane id -> ms to delay its mirrors' current_size frames, or null to drop them.
  const holds = new Map<string, number | null>();
  (window as any).__sockets = sockets;
  (window as any).__currentSizeHolds = holds;
  const onmessage = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')!;
  (window as any).WebSocket = new Proxy(window.WebSocket, {
    construct(target, args) {
      const socket: WebSocket = new (target as any)(...args);
      sockets.push(socket);
      // Closed sockets stay listed, so drop the handlers that hold their terminals. The timer lets
      // the app's own close handler run first.
      socket.addEventListener('close', () =>
        setTimeout(() => {
          socket.onmessage = socket.onclose = socket.onerror = null;
        }),
      );
      const pane = /\/ws\/pane\/([^?]+)\?mirror=1/.exec(socket.url)?.[1];
      if (pane) {
        Object.defineProperty(socket, 'onmessage', {
          get: () => onmessage.get!.call(socket),
          set(handler: ((event: MessageEvent) => void) | null) {
            if (!handler) return onmessage.set!.call(socket, null);
            onmessage.set!.call(socket, (event: MessageEvent) => {
              const held = typeof event.data === 'string' && event.data.includes('"current_size"') && holds.has(pane);
              if (!held) handler(event);
              else if (holds.get(pane) !== null) setTimeout(() => handler(event), holds.get(pane)!);
              if (typeof event.data === 'string' && event.data.includes('"type":"ready"'))
                (socket as any).__ready = true;
            });
          },
        });
      }
      return socket;
    },
  });
});
const page = await context.newPage();
try {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  section('agents, hidden at first, then all as tiles');
  // The current size precedes a replay that walks older sizes.
  const frames = await mirrorFrames(agents[0].id);
  assert.deepEqual(frames[0], { type: 'current_size', cols: 200, rows: 50 });
  const replayed = frames.filter((frame) => frame.type === 'size').map((frame) => [frame.cols, frame.rows]);
  assert(replayed.length > 1, `expected resize history, got ${JSON.stringify(replayed)}`);
  assert.deepEqual(replayed.at(-1), [200, 50]);

  await page.goto(`${url}/s/agent-a`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().agentPanes.size === 4;
  });

  // Live panes are hidden at first; every agent is listed, grouped by state.
  const rows = page.locator('[data-agent-row]');
  const mirrorCount = () =>
    page.evaluate(() => ((window as any).__sockets as WebSocket[]).filter((s) => s.url.includes('mirror=1')).length);
  // The panes' own sockets, which a replay would open again.
  const paneSockets = () =>
    page.evaluate(
      () =>
        ((window as any).__sockets as WebSocket[]).filter(
          (s) => s.url.includes('/ws/pane/') && !s.url.includes('mirror=1'),
        ).length,
    );
  await page.locator('[data-pane-id] .btm-wterm').first().waitFor();
  const panesBefore = await paneSockets();
  await setOpen(page, true);
  await page.getByRole('heading', { name: 'No live agents shown' }).waitFor();
  assert.equal(await rows.count(), 4);
  assert.deepEqual(
    await page.$$eval('[data-agent-group]', (lists) => lists.map((list) => list.getAttribute('data-agent-group'))),
    ['working'],
  );
  assert.equal(await mirrorCount(), 0, 'hidden agents open no mirrors');

  // Show all: tiles appear once, at their final layout.
  await watchLayouts(page);
  await page.getByRole('button', { name: 'Show all', exact: true }).click();
  await replaysShown(page, 4);
  await settled(page);
  // absence: no later layout change.
  await page.waitForTimeout(300);
  const first = await stopWatching(page);
  assert.equal(first.length, 1, `showing all moved tiles: ${JSON.stringify(first)}`);
  const shown = first[0];
  assert.equal(shown.length, 4);
  // The tile's rows take exactly the height packing reserves (CHROME_H in PagesView.tsx, less the terminal's inset).
  assert.deepEqual(
    await page.$$eval('[data-agent-tile]', (tiles) =>
      tiles.map((tile) => tile.clientHeight - tile.querySelector<HTMLElement>('[data-agent-mirror]')!.offsetHeight),
    ),
    [60, 60, 60, 60],
  );
  // Mirrors keep an 8px gutter inside their box, and their terminals fit inside it.
  assert.deepEqual(
    await page.$$eval('[data-agent-mirror]', (boxes) =>
      boxes.map((box) => {
        const outer = box.getBoundingClientRect();
        const term = box.querySelector('.btm-wterm')!.getBoundingClientRect();
        return (
          Math.abs(term.left - outer.left - 8) < 0.5 &&
          Math.abs(term.top - outer.top - 8) < 0.5 &&
          term.right <= outer.right - 8 + 1 &&
          term.bottom <= outer.bottom - 8 + 1
        );
      }),
    ),
    [true, true, true, true],
  );
  // Tile widths follow the panes' current columns, not the fallback: in a row, a wider pane's tile is no narrower.
  const started = new Map([200, 120, 90, 160].map((cols, i) => [agents[i].id, cols]));
  const columns = (
    await page.$$eval('[data-agent-tile]', (tiles) => tiles.map((tile) => tile.getAttribute('data-agent-tile')!))
  ).map((id) => started.get(id)!);
  for (const [i, a] of shown.entries()) {
    for (const [j, b] of shown.entries()) {
      if (columns[i] > columns[j] && Math.abs(a.y - b.y) < 1)
        assert(a.w > b.w, `${columns[i]} and ${columns[j]} columns: ${JSON.stringify(shown)}`);
    }
  }

  // A focused tile's outline is around it, clear of the next one and not clipped.
  const tileOutline = await page
    .locator('[data-agent-tile] > button')
    .first()
    .evaluate((button: HTMLElement) => {
      const before = document.activeElement as HTMLElement | null;
      button.focus({ focusVisible: true } as FocusOptions);
      const style = getComputedStyle(button);
      const outline = [style.outlineStyle, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)] as const;
      before?.focus();
      return { outline, clipped: getComputedStyle(button.parentElement!).overflow !== 'visible' };
    });
  assert.equal(tileOutline.outline[0], 'solid');
  assert(tileOutline.outline[1] <= 6 && !tileOutline.clipped, JSON.stringify(tileOutline));

  section("the pages' place beside the nav, and routes");
  // The pages sit beside the side nav, not in a dialog.
  assert.equal(await page.evaluate(() => document.querySelectorAll(':modal').length), 0);
  // Going back to the panes shows the same terminals, without a new socket or replay.
  await setOpen(page, false);
  await page.locator('[data-pane-id] .btm-wterm').first().waitFor({ state: 'visible' });
  assert.equal(await paneSockets(), panesBefore, 'switching views must keep the pane sockets');
  // Reopening keeps the mirrors at the same layout.
  await settled(page);
  await watchLayouts(page);
  await setOpen(page, true);
  await replaysShown(page, 4);
  await settled(page);
  // absence: no later layout change.
  await page.waitForTimeout(300);
  const reopened = await stopWatching(page);
  assert.equal(reopened.length, 1, `reopen moved tiles: ${JSON.stringify(reopened)}`);

  const connectionsBeforeUsage = await page.evaluate(
    () => ((window as any).__sockets as WebSocket[]).filter((socket) => socket.url.includes('mirror=1')).length,
  );
  // Pages are routes: back returns to the last, and an unknown page path opens the page shown last.
  const pageLink = (name: string) => page.locator(`a[data-nav-page="${name}"]`);
  const usageTab = pageLink('usage');
  assert.equal(await usageTab.getAttribute('href'), '/usage');
  // A modified click is the browser's (a new tab), and leaves this one where it is.
  await page.evaluate(() => {
    const link = document.querySelector<HTMLElement>('a[data-nav-page="usage"]')!;
    // After React's handlers: keeps the browser from opening the new tab.
    window.addEventListener('click', (e) => e.preventDefault(), { once: true });
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true, ctrlKey: true }));
  });
  // Navigating would be synchronous.
  await settled(page);
  assert.match(page.url(), /\/live$/, 'a modified click on a nav item must not navigate this tab');
  await usageTab.click();
  await page.getByRole('heading', { name: 'No usage received yet' }).waitFor();
  await page.waitForURL(/\/usage$/);
  await page.goBack();
  await page.waitForURL(/\/live$/);
  await page.goForward();
  await page.waitForURL(/\/usage$/);
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn('/tasks/x');
  });
  await page.waitForURL(/\/usage$/);
  await page.getByRole('heading', { name: 'No usage received yet' }).waitFor();
  await pageLink('live').click();
  await page.waitForURL(/\/live$/);
  await replaysShown(page, 4);
  assert.equal(
    await page.evaluate(
      () => ((window as any).__sockets as WebSocket[]).filter((socket) => socket.url.includes('mirror=1')).length,
    ),
    connectionsBeforeUsage,
    'switching to usage must preserve mirror sockets',
  );

  section("the grid's keys and pages");
  // The grid's keys work after switching pages with the mouse or the keyboard.
  // Numbers and Up/Down follow the list (by urgency), Left/Right the tiles.
  const ids = (selector: string, attribute: string) =>
    page.$$eval(selector, (els, attribute) => els.map((el) => el.getAttribute(attribute)!), attribute);
  const rowIds = await ids('[data-agent-row]', 'data-agent-row');
  const tileIds = await ids('[data-agent-tile]', 'data-agent-tile');
  assert.deepEqual(tileIds, rowIds);
  const selectedTile = () =>
    page.evaluate(
      () => document.querySelector('[data-agent-tile]:has(> [aria-current])')?.getAttribute('data-agent-tile') ?? null,
    );
  const pressAndExpect = async (key: string, expected: string) => {
    await page.keyboard.press(key);
    await waitForAsync(
      page,
      (expected) =>
        document.querySelector('[data-agent-tile]:has(> [aria-current])')?.getAttribute('data-agent-tile') === expected,
      expected,
    );
  };
  const numberOf = (id: string) => String(rowIds.indexOf(id) + 1);
  // The grid opens on the active pane.
  await pressAndExpect('1', rowIds[0]);
  await pressAndExpect('2', rowIds[1]);
  await pressAndExpect('j', rowIds[2]);
  await pressAndExpect('k', rowIds[1]);
  await pressAndExpect(numberOf(tileIds[0]), tileIds[0]);
  await pressAndExpect('l', tileIds[1]);
  await pressAndExpect('l', tileIds[2]);
  await pressAndExpect('h', tileIds[1]);
  // A nav item opened from the keyboard hands the keyboard to its page.
  await pressAndExpect('1', rowIds[0]);
  await pageLink('workspaces').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'No workspaces yet' }).waitFor();
  await page.waitForURL(/\/workspaces$/);
  await page.keyboard.press('2');
  assert.equal(await selectedTile(), rowIds[0], 'grid keys must not move the hidden selection');
  await pageLink('live').focus();
  await page.keyboard.press('Enter');
  await replaysShown(page, 4);
  await pressAndExpect('2', rowIds[1]);
  await pressAndExpect('1', rowIds[0]);

  // Tab cycles the pages, in the nav's order, and leaves the grid its keys.
  const selectedView = () => page.locator('[data-nav-page][aria-current="page"]').getAttribute('data-nav-page');
  await page.keyboard.press('Tab');
  await page.getByRole('heading', { name: 'No usage received yet' }).waitFor();
  assert.equal(await selectedView(), 'usage');
  // Empty states center on the page: no empty list column beside them.
  const centered = async (name: string) => {
    const heading = page.getByRole('heading', { name });
    await heading.waitFor();
    await settled(page);
    const [h, p] = await Promise.all([heading.boundingBox(), page.locator('#page-tasks').boundingBox()]);
    assert(h && p, `${name} has no box`);
    const off = h.x + h.width / 2 - (p.x + p.width / 2);
    assert(Math.abs(off) <= 2, `${name} is ${off}px off center`);
  };
  await page.keyboard.press('Tab');
  await page.getByRole('treegrid', { name: 'Resources by session' }).waitFor();
  assert.equal(await selectedView(), 'resources');
  await page.keyboard.press('Tab');
  await page.locator('[data-recent-windows]').waitFor();
  assert.equal(await selectedView(), 'recent-windows');
  await page.keyboard.press('Tab');
  await centered('Nothing needs you');
  assert.equal(await selectedView(), 'needs-you');
  await page.keyboard.press('Tab');
  const noEpics = page.getByRole('heading', { name: 'No epics yet' });
  await noEpics.waitFor();
  assert.equal(await selectedView(), 'epics');
  // Until epics load, it doesn't say there are none.
  const setLoaded = (epicsLoaded: boolean) =>
    page.evaluate(async (epicsLoaded) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.setState({ epicsLoaded });
    }, epicsLoaded);
  await setLoaded(false);
  await noEpics.waitFor({ state: 'detached' });
  await setLoaded(true);
  await noEpics.waitFor();
  await page.keyboard.press('Tab');
  await centered('No tasks yet');
  assert.equal(await selectedView(), 'tasks');
  await page.keyboard.press('Tab');
  await page.getByRole('heading', { name: 'No workspaces yet' }).waitFor();
  assert.equal(await selectedView(), 'workspaces');
  await page.keyboard.press('Tab');
  await replaysShown(page, 4);
  assert.equal(await selectedView(), 'live');
  await page.keyboard.press('Shift+Tab');
  await page.getByRole('heading', { name: 'No workspaces yet' }).waitFor();
  await page.keyboard.press('Shift+Tab');
  await page.getByRole('heading', { name: 'No tasks yet' }).waitFor();
  assert.equal(await selectedView(), 'tasks');
  await page.keyboard.press('Shift+Tab');
  await page.getByRole('heading', { name: 'No epics yet' }).waitFor();
  assert.equal(await selectedView(), 'epics');
  await page.keyboard.press('Shift+Tab');
  await page.getByRole('heading', { name: 'Nothing needs you' }).waitFor();
  await page.keyboard.press('Shift+Tab');
  await page.locator('[data-recent-windows]').waitFor();
  await page.keyboard.press('Shift+Tab');
  await page.getByRole('treegrid', { name: 'Resources by session' }).waitFor();
  await page.keyboard.press('Shift+Tab');
  await page.getByRole('heading', { name: 'No usage received yet' }).waitFor();
  await page.keyboard.press('Shift+Tab');
  await replaysShown(page, 4);
  await pressAndExpect('2', rowIds[1]);
  await pressAndExpect('1', rowIds[0]);

  section('hiding and showing agents');
  // Start on Live agents alone so socket counts exclude the parked Recent windows mirrors.
  await page.reload();
  await replaysShown(page, 4);
  await pressAndExpect('1', rowIds[0]);
  // Hidden agents leave the tiles, drop their mirror, and stay in the list.
  const tileCountNow = () => page.locator('[data-agent-tiles] [data-agent-mirror]').count();
  const openMirrors = () =>
    page.evaluate(
      () =>
        ((window as any).__sockets as WebSocket[]).filter(
          (socket) => socket.url.includes('mirror=1') && socket.readyState === WebSocket.OPEN,
        ).length,
    );
  const tilesAre = (count: number) =>
    waitForAsync(
      page,
      (count) => document.querySelectorAll('[data-agent-tiles] [data-agent-mirror]').length === count,
      count,
    );
  await page.keyboard.press(' ');
  await tilesAre(3);
  await waitForAsync(page, () => document.querySelectorAll('[data-agent-row][data-shown]').length === 3);
  await waitForAsync(
    page,
    () =>
      ((window as any).__sockets as WebSocket[]).filter(
        (socket) => socket.url.includes('mirror=1') && socket.readyState === WebSocket.OPEN,
      ).length === 3,
  );
  assert.equal(await rows.count(), 4, 'hidden agents stay listed');
  // Space again shows it.
  await page.keyboard.press(' ');
  await replaysShown(page, 4);
  // Only the eye toggles; it keeps the grid open.
  const eye = (id: string) => page.locator(`[data-agent-row="${id}"] [data-agent-eye]`);
  await eye(rowIds[2]).click();
  await tilesAre(3);
  assert.equal(await page.locator('[data-pages-view]').count(), 1, 'the eye must not leave the grid');
  await eye(rowIds[2]).click();
  await replaysShown(page, 4);
  // `o` shows only the selected agent, and again shows all.
  await page.keyboard.press('2');
  await page.keyboard.press('o');
  await tilesAre(1);
  assert.equal(await selectedTile(), rowIds[1]);
  await page.keyboard.press('o');
  await replaysShown(page, 4);
  assert.equal(await tileCountNow(), 4);
  assert.equal(await openMirrors(), 4);
  await pressAndExpect('1', rowIds[0]);
  // Enter on a focused sidebar control activates it, not the selected agent.
  await page.keyboard.press('o');
  await tilesAre(1);
  await page.getByRole('button', { name: 'Show all' }).focus();
  await page.keyboard.press('Enter');
  await replaysShown(page, 4);
  assert.equal(await page.locator('[data-pages-view]').count(), 1, 'Show all must not leave the grid');
  await eye(rowIds[2]).focus();
  await page.keyboard.press('Enter');
  await waitForAsync(
    page,
    (id) => !document.querySelector(`[data-agent-row="${id}"]`)!.hasAttribute('data-shown'),
    rowIds[2],
  );
  assert.equal(await page.locator('[data-pages-view]').count(), 1, 'an eye must not leave the grid');
  await eye(rowIds[2]).focus();
  await page.keyboard.press('Enter');
  await replaysShown(page, 4);
  await pressAndExpect('1', rowIds[0]);

  // Space on a focused row shows or hides it rather than going to the pane.
  await page.locator(`[data-agent-row="${rowIds[2]}"] button:not([aria-pressed])`).focus();
  await page.keyboard.press(' ');
  await tilesAre(3);
  assert.equal(await page.locator('[data-pages-view]').count(), 1, 'Space on a row must not leave the grid');
  await page.keyboard.press(' ');
  await replaysShown(page, 4);
  await page.locator('[data-pages-view]').focus();

  // Clicking a row goes to its pane, shown or not; so does Enter on a focused row,
  // which arrows keep on the selected one.
  const sessionOf = (pane: string) =>
    page.evaluate(async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore
        .getState()
        .allSessions.find((s: any) => s.windows.some((w: any) => w.panes.some((p: any) => p.id === pane)))
        .name as string;
    }, pane);
  section('the session menu');
  // The session menu lists one session's agents; `s` cycles all → each session → all.
  const sessionMenu = page.getByRole('combobox', { name: 'Session' });
  const storedSession = () => page.evaluate(() => localStorage.getItem('oodi-agent-session'));
  const sessionIdOf = (pane: string) =>
    page.evaluate(async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore
        .getState()
        .allSessions.find((s: any) => s.windows.some((w: any) => w.panes.some((p: any) => p.id === pane))).id as string;
    }, pane);
  const rowsAre = (count: number) =>
    waitForAsync(page, (count) => document.querySelectorAll('[data-agent-row]').length === count, count);
  assert.match((await sessionMenu.textContent())!, /All sessions/);
  const filtered = await sessionIdOf(rowIds[1]);
  const filteredName = await sessionOf(rowIds[1]);
  // Options are named by session, then their agents' states.
  const sessionOption = (name: string) => page.getByRole('option', { name: optionName(name) });
  const agentCount = (summary: string) =>
    [...summary.matchAll(/(\d+) (?:blocked|done|working|waiting|idle)/g)].reduce((n, [, count]) => n + +count, 0);
  await sessionMenu.click();
  await page.getByRole('listbox').waitFor();
  // Session names are identifiers, in the terminal font; All sessions isn't.
  assert.equal(await sessionOption(filteredName).locator('.btm-mono').count(), 1);
  assert.equal(await sessionOption('All sessions').locator('.btm-mono').count(), 0);
  // Each session sums its agents' states, and All sessions every agent's.
  assert.equal(agentCount((await sessionOption(filteredName).textContent())!), 1);
  assert.equal(agentCount((await sessionOption('All sessions').textContent())!), 4);
  assert.match((await sessionMenu.textContent())!, /All sessions\s*\(\d+ working\)/);
  await sessionOption(filteredName).click();
  assert.equal(await sessionMenu.locator('.btm-mono').count(), 1);
  assert.equal(agentCount((await sessionMenu.textContent())!), 1);
  await rowsAre(1);
  await tilesAre(1);
  assert.equal(await page.locator('[data-agent-row]').getAttribute('data-agent-row'), rowIds[1]);
  assert.equal(await storedSession(), filtered);
  assert.equal(await page.locator('[data-pages-view]').count(), 1, 'choosing a session must not leave the grid');
  // The grid gets its keys back from the menu, without a refocus: Space hides and shows the tile.
  const focusIsDialog = () => waitForAsync(page, () => document.activeElement?.matches('[data-pages-view]') ?? false);
  await focusIsDialog();
  await page.keyboard.press(' ');
  await tilesAre(0);
  await page.keyboard.press(' ');
  await tilesAre(1);
  // Hide all hides only the listed agents.
  await page.getByRole('button', { name: 'Hide all', exact: true }).click();
  await tilesAre(0);
  // A renamed session stays chosen.
  const rename = (name: string) =>
    fetch(`${url}/api/sessions/${filtered}/rename`, { method: 'POST', headers, body: JSON.stringify({ name }) });
  assert((await rename('renamed-b')).ok);
  await waitForAsync(page, () => /renamed-b/.test(document.querySelector('[role="combobox"]')?.textContent ?? ''));
  // A long name ellipsizes, keeping at least half the row, and the short summary stays whole.
  const long = 'renamed-b-with-a-much-longer-name-than-the-menu-fits';
  assert((await rename(long)).ok);
  await waitForAsync(page, (long) => document.querySelector('[role="combobox"]')?.textContent?.includes(long), long);
  const fit = await sessionMenu.evaluate((menu) => {
    const name = menu.querySelector<HTMLElement>('.btm-mono')!;
    const summary = [...menu.querySelectorAll<HTMLElement>('*')].find((el) => el.textContent === '(1 working)')!;
    const row = name.parentElement!.parentElement!;
    return {
      row: row.clientWidth,
      name: name.clientWidth,
      cut: name.scrollWidth > name.clientWidth,
      summary: summary.clientWidth,
      summaryCut: summary.scrollWidth > summary.clientWidth,
      inside: row.getBoundingClientRect().right <= menu.getBoundingClientRect().right,
    };
  });
  assert(fit.cut && fit.inside && fit.name >= fit.row / 2 - 1, JSON.stringify(fit));
  assert(fit.summary > 0 && !fit.summaryCut, JSON.stringify(fit));
  await rowsAre(1);
  assert((await rename(filteredName)).ok);
  // Cycling ends back at all sessions, with the others' tiles kept.
  const sessionCount = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions.length as number;
  });
  // `s` from a row that leaves the list keeps focus in the grid.
  await page.locator(`[data-agent-row="${rowIds[1]}"] button:not([aria-pressed])`).focus();
  await page.keyboard.press('s');
  await focusIsDialog();
  for (let i = 0; i <= sessionCount && !/All sessions/.test((await sessionMenu.textContent())!); i++)
    await page.keyboard.press('s');
  await rowsAre(4);
  assert.equal(await storedSession(), null);
  await tilesAre(3);
  await page.getByRole('button', { name: 'Show all', exact: true }).click();
  await replaysShown(page, 4);
  // A chosen session that closes falls back to all sessions.
  const created = await fetch(`${url}/api/sessions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'agentless' }),
  });
  assert(created.ok);
  const agentless = (await created.json()).id as string;
  // The chevron opens the menu with focus in it, so Esc closes only the menu.
  const box = (await sessionMenu.boundingBox())!;
  await page.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
  await page.getByRole('listbox').waitFor();
  await waitForAsync(page, () => !!document.activeElement?.closest('[role="listbox"]'));
  await page.keyboard.press('Escape');
  await page.getByRole('listbox').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-pages-view]').count(), 1, 'Esc in the menu must not close the grid');
  // Choosing by keyboard also gives the grid its keys back.
  await page.keyboard.press('Enter');
  await page.getByRole('listbox').waitFor();
  await waitForAsync(page, () => !!document.activeElement?.closest('[role="listbox"]'));
  await page.keyboard.type('agentless');
  await page.keyboard.press('Enter');
  await rowsAre(0);
  await focusIsDialog();
  assert.match((await sessionMenu.textContent())!, /agentless\s*\(no agents\)/);
  await page.getByRole('heading', { name: 'No agents in this session', exact: true }).waitFor();
  // The footer offers only the keys that still do something.
  assert.equal(await page.getByText('go to pane', { exact: true }).count(), 0);
  assert.equal(await page.getByText('next session', { exact: true }).count(), 1);
  assert((await fetch(`${url}/api/sessions/${agentless}`, { method: 'DELETE', headers })).ok);
  await rowsAre(4);
  await waitForAsync(page, () => /All sessions/.test(document.querySelector('[role="combobox"]')?.textContent ?? ''));
  await replaysShown(page, 4);
  await pressAndExpect('1', rowIds[0]);

  const leavesFor = async (pane: string, go: () => Promise<unknown>) => {
    const session = await sessionOf(pane);
    await go();
    await page.waitForURL(new RegExp(`/s/${session}\\b`), { timeout: 5000 });
    await page.locator('[data-pages-view]').waitFor({ state: 'detached', timeout: 5000 });
    await setOpen(page, true);
    await replaysShown(page, 4);
    await pressAndExpect('1', rowIds[0]);
  };
  await leavesFor(rowIds[3], () =>
    page.locator(`[data-agent-row="${rowIds[3]}"]`).click({ position: { x: 60, y: 12 } }),
  );
  await leavesFor(rowIds[1], async () => {
    await page.locator(`[data-agent-row="${rowIds[0]}"] button:not([aria-pressed])`).focus();
    await pressAndExpect('ArrowDown', rowIds[1]);
    await waitForAsync(
      page,
      (id) => document.activeElement?.closest('[data-agent-row]')?.getAttribute('data-agent-row') === id,
      rowIds[1],
    );
    await page.keyboard.press('Enter');
  });
  // g goes to the pane too, also from a focused row, whose button it doesn't press.
  await leavesFor(rowIds[2], async () => {
    await page.locator(`[data-agent-row="${rowIds[0]}"] button:not([aria-pressed])`).focus();
    await pressAndExpect('ArrowDown', rowIds[1]);
    await pressAndExpect('ArrowDown', rowIds[2]);
    await waitForAsync(
      page,
      (id) => document.activeElement?.closest('[data-agent-row]')?.getAttribute('data-agent-row') === id,
      rowIds[2],
    );
    await page.keyboard.press('g');
  });

  section('mirrors through reconnects and resizes');
  // Reconnecting mirrors replay old sizes without moving tiles.
  await watchLayouts(page);
  await baseline(page);
  const mirrorSockets = () =>
    page.evaluate(
      () => ((window as any).__sockets as WebSocket[]).filter((socket) => socket.url.includes('mirror=1')).length,
    );
  const before = await mirrorSockets();
  await page.evaluate(() => {
    for (const socket of (window as any).__sockets as WebSocket[]) {
      if (socket.url.includes('mirror=1') && socket.readyState === WebSocket.OPEN) socket.close();
    }
  });
  await waitForAsync(
    page,
    (count) =>
      ((window as any).__sockets as WebSocket[]).filter((socket) => socket.url.includes('mirror=1')).length >= count,
    before + 4,
  );
  await waitForAsync(page, () =>
    ((window as any).__sockets as WebSocket[])
      .filter((socket) => socket.url.includes('mirror=1'))
      .slice(-4)
      .every((socket) => (socket as any).__ready),
  );
  await replaysShown(page, 4);
  await settled(page);
  // absence: no later layout change.
  await page.waitForTimeout(300);
  // Closed mirrors stay counted without keeping their terminals.
  await waitForAsync(page, () =>
    ((window as any).__sockets as WebSocket[])
      .filter((socket) => socket.url.includes('mirror=1') && socket.readyState === WebSocket.CLOSED)
      .every((socket) => !socket.onmessage && !socket.onclose && !socket.onerror),
  );
  const reconnected = await stopWatching(page);
  assert.equal(reconnected.length, 1, `reconnect moved tiles: ${JSON.stringify(reconnected)}`);

  // A live resize still changes the layout, once.
  await watchLayouts(page);
  await baseline(page);
  agents[2].ws.send(JSON.stringify({ type: 'resize', cols: 180, rows: 48 }));
  await waitForAsync(page, () => (window as any).__watch.layouts.length > 1);
  await settled(page);
  // absence: no third layout.
  await page.waitForTimeout(300);
  const resized = await stopWatching(page);
  assert.equal(resized.length, 2, `live resize: ${JSON.stringify(resized)}`);
  // The resized tile grows; its neighbors make room, so the narrowest needn't.
  const widened = (await ids('[data-agent-tile]', 'data-agent-tile')).indexOf(agents[2].id);
  assert(resized[1][widened].w > resized[0][widened].w, JSON.stringify(resized));

  section('new and stuck agents');
  // A new agent is listed, hidden; shown, it joins in one layout change, without a placeholder size.
  const late = await startAgent('agent-e', 100, 30);
  agents.push(late);
  await waitForAsync(page, () => document.querySelectorAll('[data-agent-row]').length === 5);
  assert.equal(await tileCountNow(), 4, 'new agents start hidden');
  await watchLayouts(page);
  await baseline(page);
  await eye(late.id).click();
  await replaysShown(page, 5);
  await settled(page);
  // absence: no third layout.
  await page.waitForTimeout(300);
  const joined = await stopWatching(page);
  assert.equal(joined.length, 2, `new agent: ${JSON.stringify(joined)}`);
  assert.equal(joined[1].length, 5);

  // A mirror that never reports its size gets the fallback, on its own timer.
  const hold = (delay: number | null) => (pane: string) =>
    page.evaluate(([pane, delay]) => (window as any).__currentSizeHolds.set(pane, delay), [pane, delay] as const);
  const tileCount = (count: number) =>
    waitForAsync(page, (count) => (window as any).__watch.layouts.at(-1).length === count, count);
  await watchLayouts(page);
  await baseline(page);
  const stuck = await startAgent('agent-stuck', 110, 30, hold(null));
  agents.push(stuck);
  await eye(stuck.id).click();
  await tileCount(6);
  await stopWatching(page);

  // Meanwhile, a slow agent still joins at its own size, not the fallback.
  await watchLayouts(page);
  await baseline(page);
  const slow = await startAgent('agent-slow', 70, 20, hold(300));
  agents.push(slow);
  await eye(slow.id).click();
  await tileCount(7);
  await settled(page);
  // absence: no fallback-size layout, past its held (300 ms) size.
  await page.waitForTimeout(1000);
  const slowLayouts = await stopWatching(page);
  assert.equal(slowLayouts.length, 2, `slow agent beside a stuck one: ${JSON.stringify(slowLayouts)}`);

  const tileLayout = () =>
    page.evaluate(() => {
      const area = document.querySelector<HTMLElement>('[data-agent-tiles]')!;
      area.scrollTo(0, 0);
      const box = area.getBoundingClientRect();
      const tiles = [...area.querySelectorAll<HTMLElement>(':scope > [data-agent-tile]')].map((tile) => {
        const rect = tile.getBoundingClientRect();
        const term = tile.querySelector<HTMLElement>('.btm-wterm')!;
        const drawn = term.getBoundingClientRect();
        return {
          // From the card's edges to the drawn mirror.
          space: {
            top: drawn.top - rect.top,
            bottom: rect.bottom - drawn.bottom,
            left: drawn.left - rect.left,
            right: rect.right - drawn.right,
          },
          w: rect.width,
          h: rect.height,
          top: rect.top - box.top,
          left: rect.left - box.left,
          // The pane's own size, before the mirror's scale.
          natural: { w: term.offsetWidth, h: term.offsetHeight },
          scale: term.getBoundingClientRect().width / term.offsetWidth,
        };
      });
      return {
        pad: parseFloat(getComputedStyle(area).paddingLeft),
        w: area.clientWidth,
        h: area.clientHeight,
        scrollH: area.scrollHeight,
        gap: parseFloat(getComputedStyle(area).columnGap),
        tiles,
      };
    });
  // The largest shared scale, at most 1:1, at which every terminal fits, over every ordered split into rows.
  const bestScale = ({ w, h, pad, gap, tiles }: Awaited<ReturnType<typeof tileLayout>>) => {
    const fits = (scale: number, breaks: boolean[]) => {
      let height = -gap;
      for (let i = 0; i < tiles.length;) {
        let j = i + 1;
        while (j < tiles.length && !breaks[j]) j++;
        const row = tiles.slice(i, j);
        // CHROME_W, CHROME_H, and MIN_TILE_W in PagesView.tsx.
        const width = row.reduce((sum, t) => sum + Math.max(96, t.natural.w * scale + 18), 0) + gap * (row.length - 1);
        if (width > w - 2 * pad + 0.5) return false;
        height += gap + Math.max(...row.map((t) => t.natural.h * scale + 78));
        i = j;
      }
      return height <= h - 2 * pad + 0.5;
    };
    let best = 0;
    for (let mask = 0; mask < 1 << (tiles.length - 1); mask++) {
      const breaks = tiles.map((_, i) => i > 0 && (mask & (1 << (i - 1))) !== 0);
      let lo = 0;
      let hi = 1;
      for (let k = 0; k < 40; k++) {
        const mid = (lo + hi) / 2;
        if (fits(mid, breaks)) lo = mid;
        else hi = mid;
      }
      best = Math.max(best, lo);
    }
    return best;
  };
  /**
   * Every terminal is at the best shared scale, never past 1:1, and each card ends where its
   * terminal does. Only a card up to READABLE_TILE_W may be wider, with the terminal centered.
   */
  const expectPacked = (layout: Awaited<ReturnType<typeof tileLayout>>) => {
    const detail = JSON.stringify(layout);
    assert(layout.scrollH <= layout.h, `tiles overflow: ${detail}`);
    const best = bestScale(layout);
    for (const { scale } of layout.tiles) {
      assert(scale > best * 0.98 && scale < 1.005, `terminal at ${scale}, could be ${best}: ${detail}`);
    }
    const scales = layout.tiles.map((t) => t.scale);
    assert(Math.max(...scales) <= Math.min(...scales) * 1.03, `no shared scale: ${detail}`);
    for (const { w, space } of layout.tiles) {
      // The border and inset, below the header rows.
      assert(Math.abs(space.top - 69) <= 1.5, `header: ${detail}`);
      assert(Math.abs(space.bottom - 9) <= 1.5, `blank below a mirror: ${detail}`);
      assert(space.left >= 8 && space.right >= 8, `a mirror over its inset: ${detail}`);
      if (w > 240.5) assert(space.left <= 10.5 && space.right <= 10.5, `blank beside a mirror: ${detail}`);
      else assert(Math.abs(space.left - space.right) <= 1.5, `a mirror off center: ${detail}`);
    }
    const [left, right] = [
      Math.min(...layout.tiles.map((t) => t.left)),
      Math.max(...layout.tiles.map((t) => t.left + t.w)),
    ];
    const [top, bottom] = [
      Math.min(...layout.tiles.map((t) => t.top)),
      Math.max(...layout.tiles.map((t) => t.top + t.h)),
    ];
    assert(Math.abs(left - (layout.w - right)) <= 1.5, `not centered: ${detail}`);
    assert(Math.abs(top - (layout.h - bottom)) <= 1.5, `not centered: ${detail}`);
    return { spareWidth: layout.w - 2 * layout.pad - (right - left), spareHeight: layout.h - 2 * layout.pad - (bottom - top) };
  };

  // An agent that starts while the view is closed is listed on reopening and shows at its own size.
  await setOpen(page, false);
  await settled(page);
  const closedAgent = await startAgent('agent-closed', 130, 35);
  agents.push(closedAgent);
  await waitForAsync(
    page,
    async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().agentPanes.has(id);
    },
    closedAgent.id,
  );
  await setOpen(page, true);
  await eye(closedAgent.id).click();
  await replaysShown(page, 8);
  await waitForAsync(page, () => getComputedStyle(document.querySelector('[data-agent-tiles]')!).opacity === '1');
  // Without the stuck agent, whose tile has the fallback size, every tile should fit its pane's own.
  await eye(stuck.id).click();
  await tilesAre(7);
  await settled(page);
  expectPacked(await tileLayout());
  await eye(stuck.id).click();
  await replaysShown(page, 8);

  section('interrupting an agent');
  // The kill button sends two separate Ctrl-Cs.
  const victim = await startAgent(
    'agent-kill',
    100,
    30,
    undefined,
    // Its own process group, so the agent doesn't end at a prompt. Raw mode
    // counts each Ctrl-C byte, as agents read them; SIGINTs can merge under load.
    String.raw`sh -c 'stty raw -echo opost; n=0; x=$(printf "\003"); while c=$(dd bs=1 count=1 2>/dev/null); [ -n "$c" ]; do if [ "$c" = "$x" ]; then n=$((n+1)); echo int-$n; fi; done'`,
  );
  agents.push(victim);
  await eye(victim.id).click();
  await replaysShown(page, 9);
  const victimTile = page.locator('[data-agent-tiles] > div', { hasText: 'agent-kill' });
  // A narrow tile puts its actions in a menu, a wider one inline: how wide this one packs depends on the
  // terminals' sizes. The card's role makes its buttons presentational.
  const tileMenu = victimTile.locator('button[aria-label="Agent actions"]');
  const inlineKill = victimTile.locator('button[data-page-action="agent-kill"]');
  await poll(async () => (await tileMenu.count()) + (await inlineKill.count()) > 0, {
    message: "the victim's tile never showed its actions",
  });
  const inMenu = (await tileMenu.count()) > 0;
  const killButton = {
    click: async () => {
      if (!inMenu) return inlineKill.click();
      await tileMenu.click();
      await page.getByRole('menuitem', { name: /^Kill agent session/ }).click();
    },
  };
  // The menu shows its key.
  if (inMenu) {
    await tileMenu.click();
    await page.getByRole('menuitem', { name: /^Kill agent session/ }).filter({ hasText: 'x' }).waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem', { name: /^Kill agent session/ }).waitFor({ state: 'hidden' });
  }
  const interrupts = async () => {
    const output = await (await fetch(`${url}/api/panes/${victim.id}/output`, { headers })).text();
    // The echoed command has `int-$n`.
    return Math.max(0, ...[...output.matchAll(/int-(\d+)/g)].map((match) => Number(match[1])));
  };
  // It asks first; Escape and `n` cancel, leaving the grid open with its keys.
  const alert = page.getByRole('alertdialog');
  for (const cancelKey of ['Escape', 'n']) {
    await killButton.click();
    await alert.waitFor({ timeout: 5000 });
    assert.match(await alert.innerText(), /agent-kill/);
    await page.keyboard.press(cancelKey);
    await alert.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await page.locator('[data-pages-view]').count(), 1, `${cancelKey} must not close the grid`);
    await waitForAsync(page, () => document.activeElement === document.querySelector('[data-pages-view]'));
  }
  await settled(page);
  // absence: no Ctrl-C reaches the program.
  await page.waitForTimeout(400);
  assert.equal(await interrupts(), 0, 'a canceled kill sends nothing');
  await killButton.click();
  await alert.getByRole('button', { name: 'Kill session', exact: true }).click();
  await alert.waitFor({ state: 'hidden', timeout: 5000 });
  await poll(async () => (await interrupts()) >= 2, { timeout: 5000 }).catch(async () =>
    assert.fail(`kill sent ${await interrupts()} interrupts`),
  );
  // absence: no third Ctrl-C.
  await Bun.sleep(500);
  assert.equal(await interrupts(), 2);

  // A confirmation for an agent that exits is dismissed.
  const agentId = () =>
    page.evaluate(async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const panes = useStore.getState().allSessions.flatMap((s: any) => s.windows.flatMap((w: any) => w.panes));
      return panes.find((p: any) => p.id === pane)?.agent_id as number | null;
    }, victim.id);
  const exited = await agentId();
  assert(exited != null);
  const notify = (pane: string, event: string, session: string) =>
    fetch(`${url}/api/panes/${pane}/notify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ hook_event_name: event, session_id: session }),
    }).then((res) => assert(res.ok));
  await killButton.click();
  await alert.waitFor({ timeout: 5000 });
  await notify(victim.id, 'SessionEnd', 'agent-kill');
  await alert.waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal(await page.locator('[data-pages-view]').count(), 1, 'an exited agent must not close the grid');
  await page.keyboard.press('y');
  // The server sends nothing for that agent, even to one replacing it.
  await notify(victim.id, 'UserPromptSubmit', 'agent-kill-2');
  await waitForAsync(
    page,
    async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().agentPanes.has(pane);
    },
    victim.id,
  );
  assert.notEqual(await agentId(), exited);
  const control = new (WebSocket as any)(`${backend.replace('http', 'ws')}/ws/control`, {
    headers: { Authorization: `Bearer ${token}` },
  }) as WebSocket;
  const result = new Promise<any>((resolve) => {
    control.onmessage = (event) => {
      const msg = JSON.parse(event.data as string);
      if (msg.type === 'command_result' && msg.request_id === 'stale-kill') resolve(msg);
    };
  });
  await new Promise((resolve) => (control.onopen = resolve));
  control.send(JSON.stringify({ type: 'kill_agent', pane_id: victim.id, agent_id: exited, request_id: 'stale-kill' }));
  assert.match((await result).error ?? '', /already exited/);
  control.close();
  // absence: no Ctrl-C reaches the program.
  await Bun.sleep(400);
  assert.equal(await interrupts(), 2, 'a stale kill sends nothing');

  section("a notification's View pane, and broadcasts");
  // A notification's View pane leaves the grid for that pane, closing a confirmation.
  await killButton.click();
  await alert.waitFor({ timeout: 5000 });
  await notify(closedAgent.id, 'Stop', 'agent-closed');
  await page.getByRole('button', { name: 'View pane', exact: true }).click({ timeout: 5000 });
  await page.waitForURL(/\/s\/agent-closed\b/, { timeout: 5000 });
  await page.locator('[data-pages-view]').waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await page.evaluate(() => document.querySelectorAll(':modal').length), 0, 'no modal is left');
  await page.locator(`[data-pane-id="${closedAgent.id}"]`).click({ timeout: 5000 });
  // Recent, checked below, takes a window after a moment on it.
  await page.waitForFunction(() => localStorage.getItem('oodi-recent') !== null);

  // `b` sends one prompt to the agents ticked, and closes back to the grid.
  await setOpen(page, true);
  await page.locator('[data-pages-view]').waitFor({ timeout: 5000 });
  await waitForAsync(page, () => !!document.querySelector('[data-pages-view]')?.contains(document.activeElement));
  const broadcast = page.getByRole('dialog', { name: 'Broadcast prompt' });
  const promptBox = broadcast.getByRole('textbox', { name: 'Prompt' });
  const row = (name: string) => broadcast.locator('li', { hasText: `${name} ›` }).getByRole('checkbox');
  const checkedRows = () => broadcast.getByRole('checkbox', { checked: true }).count();
  const openBroadcast = async () => {
    await page.keyboard.press('b');
    await broadcast.waitFor({ timeout: 5000 });
    await waitForAsync(page, () => document.activeElement?.tagName === 'TEXTAREA');
  };
  const received = async (pane: string) =>
    (await (await fetch(`${url}/api/panes/${pane}/output`, { headers })).text()).includes('broadcast-$');
  await openBroadcast();
  await broadcast.getByRole('button', { name: 'Select none', exact: true }).click();
  await row('agent-a').check();
  await row('agent-b').check();
  await promptBox.fill('broadcast-$((6*7))');
  // Closing keeps the draft with its recipients.
  await page.keyboard.press('Escape');
  await broadcast.waitFor({ state: 'hidden', timeout: 5000 });
  await openBroadcast();
  assert.equal(await promptBox.inputValue(), 'broadcast-$((6*7))');
  assert.equal(await checkedRows(), 2, 'reopening keeps the ticks');
  // A new agent in a ticked pane isn't ticked for the old one.
  for (const [event, session] of [
    ['SessionEnd', 'agent-b'],
    ['UserPromptSubmit', 'agent-b-2'],
  ]) {
    const hook = await fetch(`${url}/api/panes/${agents[1].id}/notify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ hook_event_name: event, session_id: session }),
    });
    assert(hook.ok);
  }
  await poll(async () => (await checkedRows()) === 1, { timeout: 5000, message: 'a replaced agent stays ticked' });
  assert(await row('agent-a').isChecked());
  await page.keyboard.press('Enter');
  await broadcast.waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal(await page.locator('[data-pages-view]').count(), 1, 'the grid stays open');
  await poll(() => received(agents[0].id), { timeout: 5000, message: 'agent-a got no prompt' });
  for (const agent of [agents[1], agents[2]]) assert(!(await received(agent.id)), 'an unticked agent gets nothing');
  // Sending clears the draft.
  await openBroadcast();
  assert.equal(await promptBox.inputValue(), '');
  await page.keyboard.press('Escape');
  await broadcast.waitFor({ state: 'hidden', timeout: 5000 });
  // Changing the session filter ticks every eligible agent again, keeping the draft's text.
  const eligibleRows = () => broadcast.getByRole('checkbox', { disabled: false }).count();
  const chooseSession = async (name: string) => {
    await page.getByRole('combobox', { name: 'Session' }).click();
    await page.getByRole('option', { name: optionName(name) }).click();
    await waitForAsync(page, () => document.activeElement?.matches('[data-pages-view]') ?? false);
  };
  await openBroadcast();
  await broadcast.getByRole('button', { name: 'Select none', exact: true }).click();
  assert.equal(await checkedRows(), 0);
  await promptBox.fill('kept draft');
  await page.keyboard.press('Escape');
  await broadcast.waitFor({ state: 'hidden', timeout: 5000 });
  await chooseSession('agent-c');
  await openBroadcast();
  assert.equal(await promptBox.inputValue(), 'kept draft');
  assert.equal(await broadcast.getByRole('checkbox').count(), 1);
  assert.equal(await checkedRows(), 1, 'the filtered session is ticked');
  await page.keyboard.press('Escape');
  await broadcast.waitFor({ state: 'hidden', timeout: 5000 });
  await chooseSession('All sessions');
  await openBroadcast();
  assert.equal(await promptBox.inputValue(), 'kept draft');
  assert((await eligibleRows()) > 1);
  assert.equal(await checkedRows(), await eligibleRows(), 'all sessions are ticked');
  await page.keyboard.press('Escape');
  await broadcast.waitFor({ state: 'hidden', timeout: 5000 });

  section('the open session menu beside notifications');
  // Notifications leave the open session menu beside its trigger.
  // Without tiles, as those that leave and return on each filter change remount.
  await page.getByRole('button', { name: 'Hide all', exact: true }).click();
  await tilesAre(0);
  // One snapshot after animations settle: the trigger, the menu and what a press on All sessions would hit.
  const menuLayout = async () => {
    await settled(page);
    return page.evaluate(() => {
      const trigger = document.querySelector<HTMLElement>('[role="combobox"][aria-expanded="true"]')!;
      const list = document.getElementById(trigger.getAttribute('aria-controls')!)!;
      const option = [...list.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
        el.textContent!.startsWith('All sessions'),
      )!;
      const box = option.getBoundingClientRect();
      const menu = list.getBoundingClientRect();
      const anchor = trigger.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return {
        page: document.querySelector('[data-pages-view]')!.getBoundingClientRect().top,
        trigger: anchor.top,
        height: anchor.height,
        gap: menu.top - anchor.bottom,
        menu: [menu.top, menu.bottom],
        option: [box.top, box.bottom],
        viewport: innerHeight,
        hit: option.contains(document.elementFromPoint(x, y)),
        x,
        y,
      };
    });
  };
  const expectReachable = (layout: Awaited<ReturnType<typeof menuLayout>>, state: string) => {
    const detail = `${state}: ${JSON.stringify(layout)}`;
    assert(layout.menu[0] >= 0 && layout.menu[1] <= layout.viewport, `menu off screen, ${detail}`);
    assert(layout.option[0] >= layout.menu[0] && layout.option[1] <= layout.menu[1], `option cut off, ${detail}`);
    // Without room below the trigger, the menu shifts up only as far as it needs.
    const fits = layout.trigger + layout.height + 12 + layout.menu[1] - layout.menu[0] <= layout.viewport - 16;
    assert(layout.gap <= 12 && (layout.gap >= -1 || !fits), `menu off its trigger, ${detail}`);
    assert(layout.hit, `option covered, ${detail}`);
  };
  const toast = () =>
    page.evaluate(async () => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      showNotification({ id: 'menu', message: 'Beside the menu', level: 'success', persistent: true });
    });
  const card = page.locator('[data-toast-id]').filter({ hasText: 'Beside the menu' });
  const dismissToast = () =>
    page.evaluate(async () => {
      const { dismissNotification } = await import('/src/lib/notifications.ts' as string);
      dismissNotification('menu');
    });
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1440, height: 280 },
    { width: 390, height: 500 },
  ]) {
    await page.setViewportSize(viewport);
    const state = `${viewport.width}x${viewport.height}`;
    await chooseSession('agent-c');
    await sessionMenu.click();
    await page.mouse.move(viewport.width - 5, viewport.height - 5);
    // A capped list opens at the chosen session.
    await page.getByRole('option', { name: optionName('All sessions') }).evaluate((option) => {
      option.closest('[role="listbox"]')!.scrollTop = 0;
    });
    const before = await menuLayout();
    expectReachable(before, state);
    await toast();
    await card.waitFor();
    assert.deepEqual({ ...(await menuLayout()), hit: true }, { ...before, hit: true }, `${state}, notified`);
    await dismissToast();
    await card.waitFor({ state: 'detached' });
    assert.deepEqual(await menuLayout(), before, `${state}, cleared`);
    await page.mouse.click(before.x, before.y);
    await waitForAsync(page, () => document.activeElement?.matches('[data-pages-view]') ?? false);
    assert.equal(await storedSession(), null, state);
    assert.match((await sessionMenu.textContent())!, /All sessions/);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // Keys keep working in the menu: they go to its options, Escape returns to the trigger, and Enter picks the option.
  const menuState = (open: boolean) =>
    waitForAsync(
      page,
      (open) => {
        const trigger = document.querySelector('[data-pages-view] [role="combobox"]')!;
        const focused = document.activeElement!;
        const own = open ? !!focused.closest('[role="listbox"]') : focused === trigger;
        return own && trigger.getAttribute('aria-expanded') === String(open);
      },
      open,
    );
  await chooseSession('agent-c');
  await toast();
  await card.waitFor();
  await sessionMenu.click();
  await menuState(true);
  await dismissToast();
  await card.waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await menuState(false);
  assert.match((await sessionMenu.textContent())!, /agent-c/);
  await page.keyboard.press('Enter');
  await menuState(true);
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await waitForAsync(page, () => document.activeElement?.matches('[data-pages-view]') ?? false);
  assert.equal(await storedSession(), null);
  await page.getByRole('button', { name: 'Show all', exact: true }).click();
  await page.locator('[data-pages-view]').focus();
  await openBroadcast();
  await promptBox.fill('');
  await page.keyboard.press('Escape');
  await broadcast.waitFor({ state: 'hidden', timeout: 5000 });
  await setOpen(page, false);

  section('dense tiles');
  // Tiles of mixed heights take the largest scale any ordered rows allow, where greedy
  // wrapping can settle smaller, and an overflowing layout scrolls back to its first row.
  await setOpen(page, true);
  await page.getByRole('button', { name: 'Hide all', exact: true }).click();
  await tilesAre(0);
  const mixed = [];
  // Keep scrollback after startAgent clears the replay bursts.
  for (const [i, rows] of [12, 24, 48, 48].entries())
    mixed.push(await startAgent(`agent-mixed-${i}`, 100, rows, undefined, 'seq 1 500; sleep 99999'));
  agents.push(...mixed);
  for (const agent of mixed) {
    await eye(agent.id).waitFor({ timeout: 5000 });
    await eye(agent.id).click();
  }
  await replaysShown(page, 4);
  // Waits for the tiles to repack at a new viewport and hold still for 10 frames.
  const resizeTo = async (viewport: { width: number; height: number }) => {
    const before = await page.evaluate(() => document.querySelector('[data-agent-tiles]')!.clientWidth);
    await page.setViewportSize(viewport);
    await waitForAsync(
      page,
      async (before) => {
        const area = document.querySelector<HTMLElement>('[data-agent-tiles]')!;
        const sample = () =>
          area.clientWidth +
          [...area.querySelectorAll('[data-agent-tile]')]
            .map((tile) => JSON.stringify(tile.getBoundingClientRect()))
            .join();
        if (area.clientWidth === before) return false;
        const first = sample();
        for (let i = 0; i < 10; i++) {
          await new Promise(requestAnimationFrame);
          if (sample() !== first) return false;
        }
        return true;
      },
      before,
    );
  };
  for (const viewport of [
    { width: 1024, height: 778 },
    { width: 768, height: 587 },
  ]) {
    await resizeTo(viewport);
    expectPacked(await tileLayout());
  }
  const expectDenseTiles = async () => {
    const layout = await tileLayout();
    const detail = JSON.stringify(layout);
    assert.equal(layout.tiles.length, mixed.length, detail);
    for (const [i, a] of layout.tiles.entries()) {
      assert(a.top >= -0.5 && a.left >= -0.5 && a.left + a.w <= layout.w + 0.5, `out of reach: ${detail}`);
      for (const b of layout.tiles.slice(i + 1)) {
        assert(a.left + a.w <= b.left || a.top + a.h <= b.top, `overlap: ${detail}`);
      }
    }
    for (const tile of await page.locator('[data-agent-tile]').all()) {
      const action = tile.locator('[data-page-actions]');
      // Scroll to each row and hit-test the actual button, including the last row.
      await action.click({ trial: true, timeout: 5000 });
      const fits = await tile.evaluate((tile) => {
        const box = tile.getBoundingClientRect();
        const inside = (el: HTMLElement, w: number, h: number) => {
          const r = el.getBoundingClientRect();
          return (
            r.width >= w &&
            r.height >= h &&
            r.left >= box.left &&
            r.right <= box.right &&
            r.top >= box.top &&
            r.bottom <= box.bottom
          );
        };
        const state = tile.querySelector<HTMLElement>('[data-agent-state]')!;
        return (
          tile.checkVisibility({ opacityProperty: true }) &&
          inside(tile.querySelector<HTMLElement>('[data-agent-title]')!, 40, 1) &&
          inside(tile.querySelector<HTMLElement>('[data-page-actions]')!, 28, 28) &&
          inside(state, 1, 1) &&
          state.innerText.includes('working') &&
          // A token keeps its filled working dot in view.
          (!state.querySelector('[data-color]') ||
            (state.querySelector('[data-state-shape]')?.getAttribute('data-state-shape') === 'working' &&
              inside(state.querySelector<HTMLElement>('[data-state-shape]')!, 1, 1))) &&
          [state, ...state.querySelectorAll('*')].every((el) => el.scrollWidth <= el.clientWidth + 1)
        );
      });
      assert(fits, `clipped controls: ${detail}`);
    }
    return layout;
  };
  for (const viewport of [
    { width: 390, height: 600 },
    { width: 320, height: 540 },
  ]) {
    await resizeTo(viewport);
    const overflowing = await expectDenseTiles();
    assert(overflowing.scrollH > overflowing.h, `expected overflow: ${JSON.stringify(overflowing)}`);
  }
  // Three tall mirrors and one wide mirror can still share a single row.
  for (const [i, agent] of mixed.entries()) {
    agent.ws.send(JSON.stringify({ type: 'resize', cols: [10, 12, 8, 95][i], rows: 42 }));
  }
  await waitForAsync(page, () => {
    const terms = [...document.querySelectorAll<HTMLElement>('[data-agent-mirror] .btm-wterm')];
    return (
      terms.length === 4 &&
      terms.every((term) => term.offsetHeight === terms[0].offsetHeight) &&
      terms.filter((term) => term.offsetWidth < term.offsetHeight / 4).length === 3
    );
  });
  await resizeTo({ width: 900, height: 420 });
  const rowLayout = await expectDenseTiles();
  expectPacked(rowLayout);
  assert.equal(new Set(rowLayout.tiles.map((t) => Math.round(t.top))).size, 1, JSON.stringify(rowLayout));
  // A wide pane sets the scale by the width. Below it, cards of one row end at different heights.
  const wideSizes = [[300, 10], [65, 40], [110, 24], [40, 12]];
  for (const [i, agent] of mixed.entries())
    agent.ws.send(JSON.stringify({ type: 'resize', cols: wideSizes[i][0], rows: wideSizes[i][1] }));
  await waitForAsync(page, () => {
    const terms = [...document.querySelectorAll<HTMLElement>('[data-agent-mirror] .btm-wterm')];
    return terms.length === 4 && new Set(terms.map((term) => term.offsetHeight)).size === 4;
  });
  await resizeTo({ width: 1440, height: 1000 });
  const wideLayout = await tileLayout();
  const spare = expectPacked(wideLayout);
  assert(spare.spareWidth <= 2 && spare.spareHeight > 50, `not limited by the width: ${JSON.stringify(wideLayout)}`);
  const secondRow = wideLayout.tiles.filter((t) => t.top > wideLayout.tiles[0].top + 1 || t.w < 1000);
  assert(new Set(secondRow.map((t) => Math.round(t.h))).size > 1, JSON.stringify(wideLayout));
  // Small panes stay at their own size, in cards wide enough for the header.
  for (const agent of mixed) agent.ws.send(JSON.stringify({ type: 'resize', cols: 16, rows: 10 }));
  await waitForAsync(page, () => {
    const terms = [...document.querySelectorAll<HTMLElement>('[data-agent-mirror] .btm-wterm')];
    return terms.length === 4 && terms.every((term) => term.offsetHeight < 300 && term.offsetWidth < 200);
  });
  await resizeTo({ width: 1400, height: 900 });
  const roomy = await tileLayout();
  expectPacked(roomy);
  assert(
    roomy.tiles.every((t) => Math.abs(t.scale - 1) < 0.005 && t.w > t.natural.w + 20),
    JSON.stringify(roomy),
  );
  // One agent, tall and on its own: the page has the rest of the width.
  for (const agent of mixed.slice(1)) await eye(agent.id).click();
  await tilesAre(1);
  mixed[0].ws.send(JSON.stringify({ type: 'resize', cols: 65, rows: 80 }));
  await waitForAsync(page, () => {
    const term = document.querySelector<HTMLElement>('[data-agent-mirror] .btm-wterm');
    return !!term && term.offsetHeight > 900;
  });
  await resizeTo({ width: 1440, height: 900 });
  const single = await tileLayout();
  const beside = expectPacked(single);
  assert(beside.spareWidth > 200 && beside.spareHeight <= 2, JSON.stringify(single));
  // On a long, thin pane a rounded short side shows as a gap on the long one, at most sizes but not all.
  for (const [cols, rows] of [[6, 100], [200, 4]]) {
    mixed[0].ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    await waitForAsync(page, (tall) => {
      const term = document.querySelector<HTMLElement>('[data-agent-mirror] .btm-wterm');
      if (!term) return false;
      const { offsetWidth: w, offsetHeight: h } = term;
      return tall ? h > 10 * w : w > 10 * h;
    }, rows > cols);
    for (let i = 0; i < 6; i++) {
      await resizeTo({ width: 1453 + i, height: 900 + i });
      expectPacked(await tileLayout());
    }
    await resizeTo({ width: 1440, height: 900 });
  }
  // Its earlier size, for the scale of the steps below.
  mixed[0].ws.send(JSON.stringify({ type: 'resize', cols: 65, rows: 80 }));
  await waitForAsync(page, () => {
    const term = document.querySelector<HTMLElement>('[data-agent-mirror] .btm-wterm');
    return !!term && term.offsetHeight > 900 && term.offsetWidth > 400;
  });
  for (const agent of mixed.slice(1)) await eye(agent.id).click();
  await replaysShown(page, 4);

  section('the side nav');
  // Dialogs, pages, Sessions, and Recent.
  const nav = page.getByRole('navigation', { name: 'Navigation' });
  const expanded = async (on: boolean) => {
    const toggle = nav.getByRole('button', { name: on ? 'Expand sidebar' : 'Collapse sidebar' });
    if (await toggle.count()) await toggle.click();
  };
  // Only team mode has accounts.
  const account = page.locator('[data-account-menu], [data-member-avatar]');
  assert.equal(await account.count(), 0, 'an account on the rail outside team mode');
  await expanded(true);
  assert.equal(await account.count(), 0, 'an account in the nav outside team mode');
  const liveLink = nav.locator('a[data-nav-page="live"]');
  assert.equal(await liveLink.getAttribute('aria-current'), 'page');
  await step('the prefix replaces counts with this view’s keys without moving labels', async () => {
    const counts = nav.locator('[data-page-count="live"]');
    const mark = page.locator('[data-location-bar] kbd');
    const keys = nav.locator('kbd');
    const names = () => nav.locator('a[data-nav-page]').evaluateAll((links) =>
      links.map((link) => [link.getAttribute('aria-label'), link.children[1].getBoundingClientRect().toJSON()]),
    );
    const arm = async (prefix = 'a') => {
      await settled(page);
      const before = await names();
      await page.keyboard.press(`Control+${prefix}`);
      await mark.waitFor();
      // These windows leave room for the word too.
      assert.equal(await mark.textContent(), '[prefix]');
      const name = await mark.getAttribute('aria-label');
      assert.match(name!, new RegExp(`^Prefix, (Ctrl|Control)\\+${prefix}$`));
      assert.deepEqual(await names(), before);
      assert(await nav.getByRole('button', { name: 'Go to', exact: true }).isVisible());
      assert(await nav.getByRole('button', { name: 'Commands', exact: true }).isVisible());
      assert(!(await counts.isVisible()));
    };
    await counts.waitFor();
    await arm();
    assert.deepEqual(await keys.allTextContents(), ['s', ':', 'n', 'e', 't', 'w', 'l', 'u', 'r', 'a']);
    await page.keyboard.press('a');
    await page.locator('[data-pages-view]').waitFor({ state: 'detached' });
    await counts.waitFor();
    await arm();
    assert.deepEqual(await keys.allTextContents(), ['s', ':', 't', 'a', 'r', 'w']);
    assert.equal(await liveLink.locator('kbd').textContent(), 'a');
    assert(await nav.locator('[data-page-count="sessions"]').isVisible());
    await page.keyboard.press('Escape');
    await counts.waitFor();
    assert.equal(await keys.count(), 0);

    await command(page, { type: 'update_config', update: { prefix: 'C-g', keys: { 'page-live': 'F2', 'return-to-window': 'F3' } } });
    await arm('g');
    assert.equal(await liveLink.locator('kbd').textContent(), 'F2');
    assert(await nav.locator('[data-page-count="sessions"]').isVisible());
    await page.keyboard.press('F2');
    await page.waitForURL(/\/live$/);
    await counts.waitFor();
    await arm('g');
    assert.equal(await nav.locator('[data-nav-page="sessions"] kbd').textContent(), 'F3');
    await page.keyboard.press('Escape');
    await counts.waitFor();
    await command(page, { type: 'update_config', update: { prefix: 'C-a', keys: {} } });
  });
  const navItems = () =>
    nav
      .locator('.btm-nav-body > :first-child')
      .evaluate((section) =>
        [...section.querySelectorAll('a[data-nav-page], button:not([data-nav-recent])')].map(
          (item) => item.getAttribute('aria-label') ?? item.textContent,
        ),
      );
  assert.deepEqual(
    (await navItems()).map((name) => name!.split(',')[0]),
    ['Go to', 'Commands', 'Needs you', 'Epics', 'Tasks', 'Workspaces', 'Live agents', 'Usage', 'Resources', 'Sessions', 'Recent windows'],
  );
  for (const name of ['Panes', 'Agents', 'Switch session', 'New session'])
    assert.equal(await nav.getByRole('link', { name, exact: true }).or(nav.getByRole('button', { name, exact: true })).count(), 0, name);
  // Sessions is the only window link outside Recent.
  assert.equal(await nav.locator('a[href^="/s/"]:not([data-recent-item])').count(), 1);
  const recentShown = await nav.locator('[data-recent-item]').count();
  assert(recentShown > 0 && recentShown <= 7, `Recent lists ${recentShown}`);
  await step('a short sidebar leaves six full Recent links', async () => {
    const saved = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const saved = localStorage.getItem('oodi-recent');
      const places = useStore.getState().allSessions.flatMap((s: any) =>
        s.windows.map((w: any) => ({ kind: 'window', id: w.id })),
      );
      localStorage.setItem('oodi-recent', JSON.stringify(places.slice(0, 7)));
      window.dispatchEvent(new Event('oodi-recent'));
      return saved;
    });
    const links = nav.locator('[data-recent-item]');
    await links.nth(6).waitFor();
    await page.setViewportSize({ width: 1280, height: 600 });
    await settled(page);
    assert(await fullRecentRows(page) >= 6, 'six full Recent links at 600px');
    for (const height of [699, 700, 720, 759]) {
      await page.setViewportSize({ width: 1280, height });
      await settled(page);
      assert.equal(await fullRecentRows(page), 7, `all seven Recent links at ${height}px`);
    }
    await page.setViewportSize({ width: 1280, height: 600 });
    await settled(page);
    await links.last().focus();
    await waitForAsync(page, () => {
      const link = document.querySelector('[data-recent-item]:focus');
      if (!link) return false;
      const { x, y, width, height } = link.getBoundingClientRect();
      return link.contains(document.elementFromPoint(x + width / 2, y + height - 1));
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate((saved) => {
      if (saved === null) localStorage.removeItem('oodi-recent');
      else localStorage.setItem('oodi-recent', saved);
      window.dispatchEvent(new Event('oodi-recent'));
    }, saved);
  });
  section('a blocked plain pane');
  // A blocked plain pane appears without any tasks. Opening it selects the agent's session.
  const blocked = agents.at(-1)!.id;
  const hook = await fetch(`${url}/api/panes/${blocked}/notify`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'agent-mixed-3', tool_name: 'Bash' }),
  });
  assert(hook.ok);
  await settled(page);
  const needs = nav.locator('[data-nav-page="needs-you"]');
  const badge = needs.locator('[data-page-count="needs-you"]');
  await badge.waitFor();
  assert.equal(await badge.innerText(), '1');
  await needs.click();
  const blockedRow = page.locator(`[data-blocked-agent="${blocked}"]`);
  await page.getByText('Blocked agents outside tasks').waitFor();
  await blockedRow.filter({ hasText: 'agent-mixed-3:' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Nothing needs you', exact: true }).count(), 0);
  // The request is in the terminal, even when an editor covers its pane.
  await command(page, { type: 'editor_view', pane_id: blocked, op: { kind: 'show' } });
  await waitForAsync(page, async (id) => {
    const { useStore, editorShown } = await import('/src/state/store.tsx' as string);
    return editorShown(useStore.getState(), id);
  }, blocked);
  await blockedRow.click();
  await page.waitForURL(/\/s\/agent-mixed-3\/w\//);
  await waitForAsync(page, (id) => !!document.activeElement?.closest(`[data-pane-id="${id}"] [data-pane-terminal]`), blocked);
  await expectSurface(page, null, 'agent-mixed-3');
  await needs.click();
  await blockedRow.getByRole('button').focus();
  await notify(blocked, 'UserPromptSubmit', 'agent-mixed-3');
  await page.getByRole('heading', { name: 'Nothing needs you' }).waitFor();
  assert.equal(await badge.count(), 0);
  await waitForAsync(page, () => !!document.activeElement?.matches('[data-pages-view]'));
  // Closing a pane removes its request even without a final status.
  const temporary = await page.request.post(`${url}/api/sessions`, { headers, data: { name: 'temporary' } });
  assert(temporary.ok());
  const sessionUrl = `${url}/api/sessions/${(await temporary.json()).id}`;
  const temporaryPane = (await (await page.request.get(sessionUrl, { headers })).json()).windows[0].panes[0].id;
  await burst(temporaryPane, 100, 24, 0);
  const status = `${url}/api/panes/${temporaryPane}/agent-status`;
  assert((await page.request.post(status, { headers, data: { state: 'blocked' } })).ok());
  await page.locator('[data-blocked-agent]').getByText('Waiting for input').waitFor();
  await badge.waitFor();
  await nav.locator('[data-nav-page="live"]').click();
  const tempRow = page.locator(`[data-agent-row="${temporaryPane}"]`);
  await tempRow.waitFor();
  await tempRow.locator('[data-agent-eye]').click();
  await tempRow.locator('button:not([aria-pressed])').focus();
  await tempRow.locator('[data-agent-eye][aria-pressed="true"]').waitFor();
  await page.locator(`[data-agent-tile="${temporaryPane}"] [data-agent-mirror]`).waitFor();
  await replaysShown(page, 5);
  section('sessions and windows in the nav');
  const expectLiveOutput = async () => {
    await settled(page);
    const offsets = await page.locator('[data-agent-mirror] .btm-wterm').evaluateAll((terms) =>
      terms.map((el) => ({ top: el.scrollTop, bottom: el.scrollHeight - el.clientHeight })),
    );
    assert.equal(offsets.length, 5);
    for (const { top, bottom } of offsets) assert(bottom > 0 && Math.abs(top - bottom) <= 1, JSON.stringify(offsets));
  };
  await expectLiveOutput();
  const beforeReorder = await mirrorCount();
  const longMessage = 'Describe the next step ' + 'a'.repeat(160);
  assert((await page.request.post(status, { headers, data: { state: 'waiting', message: longMessage } })).ok());
  await tempRow.getByText(longMessage).waitFor();
  await waitForAsync(page, () => !!document.activeElement?.closest('[data-agent-row][data-selected]'));
  assert.equal(await selectedTile(), temporaryPane);
  await expectLiveOutput();
  // Tab can focus a different pane from the selected one. Regroup that pane in both directions.
  const beforeMove = await ids('[data-agent-tile]', 'data-agent-tile');
  assert.equal(beforeMove[4], temporaryPane);
  await page.locator('[data-pages-view]').focus();
  await pressAndExpect('ArrowLeft', beforeMove[3]);
  for (const control of ['button:not([aria-pressed])', '[data-agent-eye]']) {
    await tempRow.locator(control).focus();
    for (const state of ['blocked', 'waiting']) {
      const message = `Now ${state}: ${longMessage}`;
      assert((await page.request.post(status, { headers, data: { state, message } })).ok());
      await tempRow.getByText(message).waitFor();
      await tempRow.locator(`${control}:focus`).waitFor();
      assert.equal(await selectedTile(), beforeMove[3]);
      const tiles = await ids('[data-agent-tile]', 'data-agent-tile');
      assert.equal(tiles[0], state === 'blocked' ? temporaryPane : beforeMove[0]);
      await expectLiveOutput();
    }
  }
  assert.equal(await mirrorCount(), beforeReorder);
  await page.locator('[data-pages-view]').focus();
  await pressAndExpect('ArrowRight', temporaryPane);
  assert.deepEqual(
    await ids('[data-agent-tile]', 'data-agent-tile'),
    await ids('[data-agent-row][data-shown]', 'data-agent-row'),
  );
  const original = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 280 });
  await settled(page);
  assert(
    await tempRow.evaluate((el) => {
      const bounds = el.closest('[data-agent-list]')!.getBoundingClientRect();
      const eye = el.querySelector('[data-agent-eye]')!.getBoundingClientRect();
      return (
        el.getBoundingClientRect().height > bounds.height &&
        eye.top >= bounds.top - 1 &&
        eye.bottom <= bounds.bottom + 1
      );
    }),
  );
  await tempRow.locator('button:not([aria-pressed])').focus();
  assert((await page.request.delete(sessionUrl, { headers })).ok());
  await tempRow.waitFor({ state: 'detached' });
  await waitForAsync(page, () => !!document.activeElement?.closest('[data-agent-row][data-selected]'));
  await page.setViewportSize(original);
  await needs.click();
  await page.getByRole('heading', { name: 'Nothing needs you' }).waitFor();
  assert.equal(await badge.count(), 0);
  // A window selects Sessions as well as the current Recent row.
  const toWindow = () => pageLink('sessions').click();
  await toWindow();
  await page.waitForURL(/\/s\//);
  await page.locator('[data-pages-view]').waitFor({ state: 'detached' });
  assert.equal(await selectedView(), 'sessions');
  await nav.locator('[data-recent-item][aria-current="page"]').waitFor();
  await liveLink.click();
  await page.waitForURL(/\/live$/);

  section('pages, their counts and the New dialog');
  // Pages and windows share one frame: only a window has its session, and switching
  // between them keeps the shown pane's terminal and its socket.
  const sessionButton = page.locator('[data-location-bar] [data-session-menu]');
  assert.equal(await sessionButton.count(), 0, 'a page has a session button');
  await toWindow();
  await page.waitForURL(/\/s\//);
  await sessionButton.waitFor();
  const keptPane = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    const name = decodeURIComponent(location.pathname.split('/')[2]);
    const session = state.allSessions.find((s: { name: string }) => s.name === name);
    const pane = state.getActivePaneId(session.id);
    (window as any).__keptTerminal = state.terminals.get(pane);
    if (!(window as any).__keptTerminal) throw new Error(`no terminal for ${name}'s pane`);
    return pane as string;
  });
  const keptPaneSockets = () =>
    page.evaluate(
      (pane) =>
        ((window as any).__sockets as WebSocket[]).filter(
          (socket) => socket.url.includes(`/ws/pane/${pane}`) && !socket.url.includes('mirror=1'),
        ).length,
      keptPane,
    );
  const socketsBefore = await keptPaneSockets();
  for (let i = 0; i < 2; i++) {
    await liveLink.click();
    await page.waitForURL(/\/live$/);
    await sessionButton.waitFor({ state: 'detached' });
    await toWindow();
    await sessionButton.waitFor();
  }
  await settled(page);
  assert(
    await page.evaluate(async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const terminal = useStore.getState().terminals.get(pane);
      return !!terminal && terminal === (window as any).__keptTerminal;
    }, keptPane),
    'switching views remounted the pane terminal',
  );
  assert.equal(await keptPaneSockets(), socketsBefore, 'switching views reconnected the pane');

  // Each page with its count, routed, the selected one following the route.
  await liveLink.click();
  await page.waitForURL(/\/live$/);
  const liveAgents = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return String(useStore.getState().agentPanes.size);
  });
  assert.notEqual(liveAgents, '0');
  await nav.locator('[data-page-count="live"]').getByText(liveAgents, { exact: true }).waitFor();
  assert.equal(await nav.getByRole('link', { name: 'Needs you, 0' }).count(), 1);
  for (const [name, path, title] of [
    ['needs-you', '/needs-you', 'Needs you'],
    ['epics', '/epics', 'Epics'],
    ['tasks', '/tasks', 'Tasks'],
    ['workspaces', '/workspaces', 'Workspaces'],
    ['usage', '/usage', 'Usage'],
    ['resources', '/resources', 'Resources'],
    ['recent-windows', '/recent-windows', 'Recent windows'],
    ['live', '/live', 'Live agents'],
  ] as const) {
    await nav.locator(`a[data-nav-page="${name}"]`).click();
    await page.waitForURL((u) => u.pathname === path);
    const location = page.getByRole('navigation', { name: 'Location' });
    await location.getByRole('heading', { name: title, exact: true }).waitFor();
    assert.equal(await location.locator('a, button, [aria-haspopup]').count(), 0);
    // The view's own footer holds the page's key hints, at its bottom; the app's footer (status bar) is the windows'.
    const footers = await page.evaluate(() => {
      const view = document.querySelector('[data-pages-view]')!.getBoundingClientRect();
      const shown = (el: Element) => el.getBoundingClientRect().height > 0;
      const own = [...document.querySelectorAll('[data-pages-view] footer')].filter(shown);
      const app = [...document.querySelectorAll('[data-status-bar]')].filter(shown);
      return {
        own: own.length,
        hints: own.some((el) => !!el.querySelector('[data-page-hints]')),
        atBottom: own.some((el) => view.bottom - el.getBoundingClientRect().bottom < 8),
        app: app.length,
      };
    });
    assert.deepEqual(footers, { own: 1, hints: true, atBottom: true, app: 0 }, `${name}: ${JSON.stringify(footers)}`);
    assert.equal(await nav.locator(`a[data-nav-page="${name}"]`).getAttribute('aria-current'), 'page');
  }
  // A page's New button, in the location bar, opens the New dialog on what
  // the page creates.
  const barActions = page.locator('[data-location-actions]');
  for (const [name, kind] of [
    ['needs-you', 'Task'],
    ['epics', 'Epic'],
    ['tasks', 'Task'],
    ['workspaces', 'Workspace'],
  ] as const) {
    await nav.locator(`a[data-nav-page="${name}"]`).click();
    await barActions.getByRole('button', { name: `New ${kind.toLowerCase()}`, exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: `New ${kind.toLowerCase()}` });
    await dialog.getByRole('tab', { name: kind, selected: true }).waitFor();
    await dialog.locator(`[data-new-form="${kind.toLowerCase()}"]`).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await nav.locator(`a[data-nav-page="${name}"]`).getAttribute('aria-current'), 'page');
  }
  // Switching kinds keeps each form's text and the dialog's height.
  await nav.locator('a[data-nav-page="epics"]').click();
  await barActions.getByRole('button', { name: 'New epic', exact: true }).first().click();
  const newDialog = page.getByRole('dialog', { name: 'New epic' });
  await newDialog.getByRole('textbox', { name: 'Title' }).fill('An epic');
  await settled(page);
  const height = (await newDialog.boundingBox())!.height;
  await newDialog.getByRole('tab', { name: 'Workspace' }).click();
  await page
    .getByRole('dialog', { name: 'New workspace' })
    .getByRole('textbox', { name: 'Prompt' })
    .fill('Look around');
  await page.getByRole('dialog', { name: 'New workspace' }).getByRole('tab', { name: 'Task' }).click();
  const taskForm = page.getByRole('dialog', { name: 'New task' });
  await taskForm.getByRole('textbox', { name: 'Title' }).fill('A task');
  await settled(page);
  assert.equal((await taskForm.boundingBox())!.height, height);
  await taskForm.getByRole('tab', { name: 'Epic' }).click();
  assert.equal(await newDialog.getByRole('textbox', { name: 'Title' }).inputValue(), 'An epic');
  await newDialog.getByRole('tab', { name: 'Workspace' }).click();
  assert.equal(
    await page.getByRole('dialog', { name: 'New workspace' }).getByRole('textbox', { name: 'Prompt' }).inputValue(),
    'Look around',
  );
  await page.getByRole('dialog', { name: 'New workspace' }).getByRole('tab', { name: 'Task' }).click();
  assert.equal(await taskForm.getByRole('textbox', { name: 'Title' }).inputValue(), 'A task');
  await page.keyboard.press('Escape');
  await taskForm.waitFor({ state: 'hidden' });
  // Each keeps what it holds until it's discarded, on its own.
  const discardForm = async (form: Locator) => {
    await form.getByRole('button', { name: 'Discard', exact: true }).click();
    const alert = page.getByRole('alertdialog');
    await alert.getByRole('button', { name: 'Discard' }).click();
    await alert.waitFor({ state: 'hidden' });
  };
  await barActions.getByRole('button', { name: 'New epic', exact: true }).first().click();
  assert.equal(await newDialog.getByRole('textbox', { name: 'Title' }).inputValue(), 'An epic');
  await discardForm(newDialog);
  assert.equal(await newDialog.getByRole('textbox', { name: 'Title' }).inputValue(), '');
  await newDialog.getByRole('tab', { name: 'Task' }).click();
  assert.equal(await taskForm.getByRole('textbox', { name: 'Title' }).inputValue(), 'A task');
  // While an epic is created, the dialog stays on its form and open.
  await taskForm.getByRole('tab', { name: 'Epic' }).click();
  await newDialog.getByRole('textbox', { name: 'Title' }).fill('Held');
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/epics', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await held;
    await route.fulfill({ status: 500, body: 'held, then refused' });
  });
  const posted = page.waitForRequest((r) => r.url().endsWith('/api/epics') && r.method() === 'POST');
  await newDialog.getByRole('button', { name: 'Create epic' }).click();
  await posted;
  await newDialog.getByRole('tab', { name: 'Task' }).click();
  await page.keyboard.press('Escape');
  await newDialog.getByRole('button', { name: 'Close' }).click();
  await settled(page);
  await newDialog.getByRole('tab', { name: 'Epic', selected: true }).waitFor();
  release();
  await newDialog.getByText('held, then refused').waitFor();
  await page.unroute('**/api/epics');
  await discardForm(newDialog);
  await newDialog.getByRole('tab', { name: 'Task' }).click();
  await discardForm(taskForm);
  await taskForm.getByRole('button', { name: 'Close' }).click();
  await taskForm.waitFor({ state: 'hidden' });
  section('the rail');
  // Collapsed, the rail has the same items as icons.
  await expanded(false);
  assert.deepEqual(
    (await navItems()).map((name) => name!.split(/[,·]/)[0].trim()),
    ['Go to', 'Commands', 'Needs you', 'Epics', 'Tasks', 'Workspaces', 'Live agents', 'Usage', 'Resources', 'Sessions', 'Recent windows'],
  );
  await nav.getByRole('button', { name: 'Recent', exact: true }).waitFor();
  assert.equal(await nav.locator('[data-recent-item]:visible').count(), 0, 'the rail shows individual places');
  assert.equal(await nav.locator('[data-page-count]:not([data-page-count="needs-you"])').count(), 0);
  await expanded(true);
  await nav.locator('a[data-nav-page="live"]').click();
  await page.waitForURL(/\/live$/);

  section('footer keys and icons');
  // The page's keys are in the view's footer, beside the nav, and clicking one presses it.
  const hints = page.locator('[data-pages-view] [data-page-hints]');
  await hints.getByText('select agent').waitFor();
  await settled(page);
  // Live's hints come from its key table, in its order, and every tile button has a key there.
  assert.deepEqual(
    await hints.locator('button').evaluateAll((keys) => keys.map((key) => key.getAttribute('aria-label'))),
    [
      'tab: next page',
      'up: list',
      'down: list',
      'left: tiles',
      'right: tiles',
      '1: select agent',
      '9: select agent',
      'enter: go to pane',
      'space: show/hide',
      'o: only',
      's: next session',
      'b: broadcast prompt',
      'r: reset agent state',
      'x: kill agent session',
    ],
  );
  const table = await page.evaluate(() =>
    (window as unknown as { __oodiPageKeys: () => { action: string }[] }).__oodiPageKeys().map((e) => e.action),
  );
  for (const action of ['agent-go-to-pane', 'agent-show', 'agent-only', 'agent-kill', 'agent-reset'])
    assert(table.includes(action), `${action} in ${table}`);
  await expectActionKeys(page);
  const footerBox = (await hints.boundingBox())!;
  const navRight = (await nav.boundingBox())!;
  assert(footerBox.x >= navRight.x + navRight.width - 1, 'the hints are beside the nav');
  assert.equal(await page.getByRole('button', { name: 'Keyboard shortcuts' }).count(), 0, 'no hints button');
  await hints.getByRole('button', { name: 'tab: next page' }).click();
  await page.waitForURL(/\/usage$/);
  await hints.getByText('select agent').waitFor({ state: 'detached' });
  assert(await page.evaluate(() => document.activeElement?.matches('[data-pages-view]')), 'the view keeps the keys');
  await nav.locator('a[data-nav-page="live"]').click();
  await page.waitForURL(/\/live$/);

  // The tailnet button is a footer icon between appearance and Settings, one row
  // expanded and one column on the rail; its warning dot sits on its corner.
  const setTailscale = (status: object | null) =>
    page.evaluate(async (status) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setTailscale(status);
    }, status);
  await setTailscale({ state: 'error', message: 'tailscale is not running' });
  const tailnet = nav.getByRole('button', { name: 'Tailnet: not serving', exact: true });
  for (const collapsedNav of [false, true]) {
    await expanded(!collapsedNav);
    await tailnet.waitFor();
    await settled(page);
    const footer = await tailnet.evaluate((button) => {
      const row = button.closest('nav')!.querySelectorAll('button');
      const names = [...row].map((b) => b.getAttribute('aria-label'));
      const at = names.indexOf('Tailnet: not serving');
      const box = (el: Element) => el.getBoundingClientRect().toJSON() as DOMRect;
      const neighbors = [...row].slice(at - 1, at + 2).map(box);
      const dot = box(button.closest('nav')!.querySelector('[data-tailscale-dot]')!);
      // The footer row: the sidebar toggle's parent.
      const toggle = [...row].find((b) => / sidebar$/.test(b.getAttribute('aria-label') ?? ''))!;
      const icons = [...toggle.parentElement!.querySelectorAll('button')];
      return {
        neighbors,
        icons: icons.map(box),
        names: icons.map((b) => b.getAttribute('aria-label')),
        dot,
        nav: box(button.closest('nav')!),
      };
    });
    assert.match(footer.names[1]!, /^Appearance:/);
    assert.deepEqual(footer.names.slice(2), ['Tailnet: not serving', 'Settings', 'More']);
    const [before, button, after] = footer.neighbors;
    for (const other of [before, after]) {
      assert(Math.abs(other.width - button.width) < 0.5 && Math.abs(other.height - button.height) < 0.5, 'sized alike');
      assert(collapsedNav ? Math.abs(other.x - button.x) < 0.5 : Math.abs(other.y - button.y) < 0.5, 'in line');
    }
    const [chevron, appearance, , , more] = footer.icons;
    if (collapsedNav) {
      assert(footer.icons.every((icon, i) => i === 0 || icon.bottom <= footer.icons[i - 1].top));
    } else {
      assert(appearance.left > chevron.right + 4 && more.right <= footer.nav.right - 8);
      assert(footer.icons.every((icon) => icon.y === chevron.y));
    }
    for (const icon of footer.icons)
      assert(
        icon.left >= footer.nav.left && icon.right <= footer.nav.right && icon.bottom <= footer.nav.bottom,
        `the footer fits the nav: ${JSON.stringify(footer)}`,
      );
    await nav.getByRole('button', { name: 'More', exact: true }).click();
    const menu = page.getByRole('menu', { name: 'More', exact: true });
    await menu.waitFor();
    await settled(page);
    const popup = (await menu.boundingBox())!;
    if (collapsedNav) {
      assert(popup.x >= more.right && Math.abs(popup.y + popup.height - more.bottom) <= 1, 'beside the rail');
    } else {
      assert(popup.y + popup.height <= more.top && Math.abs(popup.x + popup.width - more.right) <= 1, 'above the footer');
    }
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    const { dot } = footer;
    assert(
      dot.left >= button.left && dot.right <= button.right && dot.top >= button.top && dot.bottom <= button.bottom,
      `the dot is on the button: ${JSON.stringify(footer)}`,
    );
  }
  await setTailscale({ state: 'starting' });
  await nav.getByRole('button', { name: 'Tailnet: starting', exact: true }).waitFor();
  assert.equal(await nav.locator('[data-tailscale-dot]').count(), 0, 'no dot while starting');
  await setTailscale({ state: 'serving', url });
  await nav.getByRole('button', { name: 'Tailnet', exact: true }).click();
  await page.getByRole('dialog', { name: 'Tailnet' }).getByText(url, { exact: true }).waitFor();
  await page.getByRole('dialog', { name: 'Tailnet' }).getByRole('img', { name: 'QR code' }).waitFor();
  await settled(page);
  const popover = (await page.getByRole('dialog', { name: 'Tailnet' }).boundingBox())!;
  const trigger = (await nav.getByRole('button', { name: 'Tailnet', exact: true }).boundingBox())!;
  assert(popover.y + popover.height <= trigger.y + 1, 'the popover opens above the button');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Tailnet' }).waitFor({ state: 'hidden' });
  await expanded(true);

  section('the nav in short windows');
  // The footer icons stay in place, and the nav body scrolls in what they leave.
  const navBody = nav.locator('div:has(> .btm-nav-body)');
  for (const collapsedNav of [true, false]) {
    await expanded(!collapsedNav);
    await page.setViewportSize({ width: 1000, height: 320 });
    // The tailnet button, a footer icon, takes one more row on the rail.
    for (const tailscale of [null, { state: 'serving', url }]) {
      await setTailscale(tailscale);
      await settled(page);
      const room = await navBody.evaluate((el) => el.clientHeight);
      const least = !collapsedNav ? 120 : tailscale ? 60 : 88;
      assert(room >= least, `the nav body has ${room}px at 1000x320 (collapsed: ${collapsedNav}, tailnet: ${!!tailscale})`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await setTailscale(null);
  await expanded(true);

  const prefixKey = async (key: string) => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press(key);
  };
  // Resources ends the main page group. Keep the entire link clear of the scroll fades and fixed controls.
  const expectLastInView = async () => {
    await settled(page);
    await waitForAsync(page, () => {
      const body = document.querySelector('.btm-nav-body')!.parentElement!;
      const link = body.querySelector('[data-nav-page="resources"][aria-current="page"]');
      if (!link) return false;
      const view = body.getBoundingClientRect();
      const row = link.getBoundingClientRect();
      const style = getComputedStyle(body);
      const top = Math.min(body.scrollTop, parseFloat(style.scrollPaddingTop));
      const bottom = Math.min(body.scrollHeight - body.clientHeight - body.scrollTop, parseFloat(style.scrollPaddingBottom));
      const x = row.left + row.width / 2;
      return (
        row.top >= view.top + top - 1 &&
        row.bottom <= view.bottom - bottom + 1 &&
        link.contains(document.elementFromPoint(x, row.top + 1)) &&
        link.contains(document.elementFromPoint(x, row.bottom - 1))
      );
    });
  };
  const runningTasks = async (count: number) => {
    await page.evaluate(async (count) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.setState({
        tasks: Array.from({ length: count }, (_, i) => ({
          id: i + 1,
          phase: 'running',
          attention: null,
          steps: [{ kind: 'implement', launched: true }],
        })),
      });
    }, count);
    await waitForAsync(page, (n) => {
      const label = document.querySelector('nav [data-nav-page="tasks"]')?.getAttribute('aria-label');
      return label?.startsWith(`Tasks, ${n} started`) ?? false;
    }, count);
    await settled(page);
  };
  for (const expand of [true, false]) {
    await expanded(expand);
    await page.setViewportSize({ width: 1150, height: 530 });
    await settled(page);
    await prefixKey('r');
    await page.waitForURL(/\/resources$/);
    await expectLastInView();
    // Changing counts on the rail must preserve the scroll position.
    for (const height of expand ? [260] : [330, 450]) {
      await page.setViewportSize({ width: 900, height });
      await expectLastInView();
      assert(await navBody.evaluate((body) => body.scrollTop > 0), 'Resources requires scrolling in a short window');
      if (!expand) {
        // Followed while it hasn't been scrolled away from.
        for (const count of [100, 0]) {
          await runningTasks(count);
          await expectLastInView();
        }
      }
      // A reconnect indicator changes the scroller's height before the user scrolls.
      if (!expand && height === 330) {
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setControlConnectionState('reconnecting', { resumed: false, failures: 0, blocking: false });
        });
        await nav.locator('[data-frame-status] [data-spinner]').waitFor();
        await settled(page);
      }
      await navBody.evaluate((body) => (body.scrollTop = 0));
      await settled(page);
      assert.equal(await navBody.evaluate((body) => body.scrollTop), 0, 'manual scrolling sticks');
      if (!expand) {
        for (const count of [1, 100, 0]) {
          await runningTasks(count);
          assert.equal(await navBody.evaluate((body) => body.scrollTop), 0, `task count ${count} at ${height}px`);
        }
      }
      if (!expand && height === 330) {
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setControlConnectionState('connected');
        });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await expectLastInView();
    }
    await pageLink('live').click();
    await page.waitForURL(/\/live$/);
  }
  await expanded(true);

  section('system readings on Resources');
  // Many cores: the plot groups them to fit.
  const cores = await context.newPage();
  await cores.routeWebSocket(/\/ws\/sysstat/, (ws) => {
    const frame = JSON.stringify({
      cpu: Array.from({ length: 128 }, (_, i) => (i * 37) % 100),
      mem_used: 8e9,
      mem_total: 16e9,
      net_rx: 1000,
      net_tx: 1000,
      disk: null,
    });
    ws.send(frame);
    const id = setInterval(() => ws.send(frame), 1000);
    ws.onClose(() => clearInterval(id));
  });
  await cores.goto(`${url}/resources`);
  await cores.getByRole('img', { name: /^Load of each core: .* across 128/ }).waitFor();
  const plot = await cores.evaluate(() => {
    const plot = document.querySelector('[data-dot-plot="cores"]')!;
    const dots = [...plot.querySelectorAll('path')].flatMap((path) =>
      [...path.getAttribute('d')!.matchAll(/M([\d.]+) /g)].map((match) => Number(match[1])),
    );
    const columns = [...new Set(dots)].sort((a, b) => a - b);
    return {
      columns: columns.length,
      first: columns[0],
      last: columns[columns.length - 1],
      width: plot.clientWidth,
    };
  });
  // 128 cores share 43 one-dot bars, in groups across the 53 columns.
  assert.equal(plot.columns, 43);
  assert(plot.first === 1.5 && plot.last === plot.width - 1.5, `CPU bars span the plot: ${JSON.stringify(plot)}`);
  await cores.close();

  const few = await context.newPage();
  let sockets = 0;
  let statSocket!: WebSocketRoute;
  // Frames come only when the test sends one.
  const sendStats = (change = {}) =>
    statSocket.send(
      JSON.stringify({
        cpu: [5, 80, 0, 40, 100, 20, 60, 10],
        mem_used: 8e9,
        mem_total: 16e9,
        swap_used: 0,
        net_rx: 1e7,
        net_tx: 0,
        disk: null,
        ...change,
      }),
    );
  await few.routeWebSocket(/\/ws\/sysstat/, (ws) => {
    sockets++;
    statSocket = ws;
    sendStats();
  });
  await few.goto(`${url}/resources`);
  const fewNav = few.locator('.btm-side-nav:visible');
  const networkPlot = few.locator('[data-dot-plot="network"]');
  // Each frame is one sample of the network plot, which half lights a dot of the middle row.
  const expectSamples = (count: number) =>
    poll(
      async () =>
        ((await networkPlot.locator('[data-level="half"]').getAttribute('d')) ?? '').split(' 16.5h').length - 1 === count,
      { message: `the network plot doesn't show ${count} samples` },
    );
  await expectSamples(1);
  for (let i = 0; i < 4; i++) sendStats();
  await expectSamples(5);
  // Every dot shows, whatever its level.
  assert.equal(
    await networkPlot.locator('path').evaluateAll((paths) => paths.map((path) => path.getAttribute('d')).join('').split('M').length - 1),
    53 * 11,
  );
  // The history fills on every other page and in windows, over the same socket.
  const samplesElsewhere = async (page: string, samples: number) => {
    await fewNav.locator(`a[data-nav-page="${page}"]`).click();
    await networkPlot.waitFor({ state: 'hidden' });
    sendStats();
    sendStats();
    await fewNav.locator('a[data-nav-page="resources"]').click();
    await networkPlot.waitFor();
    await expectSamples(samples);
  };
  await samplesElsewhere('live', 7);
  await samplesElsewhere('sessions', 9);
  assert.equal(sockets, 1, 'changing pages keeps the stats socket');

  // A drop freezes the last frame a level dimmer, without readings.
  const litOpacity = () => networkPlot.locator('[data-level="lit"]').getAttribute('stroke-opacity');
  const reading = (name: string, value: string) =>
    few.getByRole('region', { name, exact: true }).getByText(value, { exact: true }).waitFor();
  assert.equal(await litOpacity(), '1');
  await reading('Cores', 'max 100%');
  await reading('Network', '↑   0B ↓  10M');
  await statSocket.close();
  await poll(async () => (await litOpacity()) === '0.35');
  await reading('Cores', 'max –');
  await reading('Network', '↑   – ↓   –');
  await few.getByRole('img', { name: 'Load of each core: Reconnecting…' }).waitFor();
  // It reconnects by itself.
  await poll(async () => (await litOpacity()) === '1');

  // With neither the drawer nor Resources open, nothing reads the stats in a narrow window.
  const setDrawer = (open: boolean) =>
    few.evaluate(async (open) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setMobileNavOpen(open);
    }, open);
  // Runs `stop`, then waits for the current socket to close: after the 1s linger, but well before
  // the idle watchdog (13s after a frame) would close a leaked one.
  const expectDisconnect = async (stop: () => Promise<void>) => {
    let closed = false;
    statSocket.onClose(() => (closed = true));
    await stop();
    await poll(() => closed, { timeout: 5000, message: `stats socket ${sockets} stayed open without a reader` });
  };
  await fewNav.locator('a[data-nav-page="live"]').click();
  await few.waitForURL(/\/live$/);
  sendStats();
  await expectDisconnect(() => few.setViewportSize({ width: 700, height: 900 }));
  const connections = sockets;
  await setDrawer(true);
  await poll(() => sockets === connections + 1);
  await expectDisconnect(() => setDrawer(false));
  await setDrawer(true);
  await fewNav.locator('a[data-nav-page="resources"]').click();
  await networkPlot.waitFor();
  await poll(async () => (await litOpacity()) === '1');
  await few.close();

  section('the drawer and filters');
  // On narrow screens the nav is a drawer: a page picked there takes the keyboard
  // once it closes, so Tab moves on to the next page.
  // The drawer is expanded even with the rail saved.
  await expanded(false);
  await page.setViewportSize({ width: 700, height: 600 });
  const menu = page.locator('[data-pages-view]').getByRole('button', { name: 'Menu' });
  const drawer = page.locator('dialog.btm-side-nav');
  await menu.click();
  await drawer.locator('a[data-nav-page="epics"]').focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/epics$/);
  await drawer.waitFor({ state: 'hidden' });
  await waitForAsync(page, () => document.activeElement?.matches('[data-pages-view]') ?? false);
  await page.keyboard.press('Tab');
  await page.waitForURL(/\/tasks$/);
  // Closed without picking one, the drawer gives focus back to Menu.
  await menu.click();
  await drawer.waitFor();
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  await waitForAsync(page, () => document.activeElement?.getAttribute('aria-label') === 'Menu');
  await page.setViewportSize({ width: 1440, height: 900 });
  await expanded(true);
  await nav.locator('a[data-nav-page="live"]').click();
  await page.waitForURL(/\/live$/);

  // A prefix key switching pages from a focused filter, which goes with its page, leaves the
  // keyboard on the view: n opens the new page's New dialog. The Tasks filter keeps its text.
  // A draft, so narrow screens show the Tasks list and its filter.
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-agents-test-')));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args]);
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Initial');
  const draft = await fetch(`${url}/api/tasks`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title: 'Filtered draft',
      body: '',
      repo,
      implementer: { cli: 'claude', model: null, effort: null },
      draft: true,
    }),
  });
  assert(draft.ok, await draft.text());
  const pagesView = page.locator('[data-pages-view]');
  const filterInput = pagesView.locator('[data-page-filter] input');
  // Focus matches `selector`; else, where it is.
  const focusOn = (selector: string, step: string) =>
    waitForAsync(page, (selector) => !!document.activeElement?.matches(selector), selector, 5000).catch(async () => {
      const at = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120));
      throw new Error(`${step} at ${page.url()} (${page.viewportSize()?.width}px): focus on ${at}`);
    });
  const viewHasFocus = (step: string) => focusOn('[data-pages-view]', step);
  const filterThenSwitch = async (key: string, query: string, to: RegExp) => {
    await page.keyboard.press('/');
    await focusOn('[data-page-filter] input', `/ before prefix ${key}`);
    await page.keyboard.type(query);
    await prefixKey(key);
    await page.waitForURL(to);
    await viewHasFocus(`prefix ${key}`);
  };
  const newOpensAndCloses = async (kind: string) => {
    await page.keyboard.press('n');
    const dialog = page.getByRole('dialog', { name: `New ${kind}` });
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await viewHasFocus(`Escape from New ${kind}`);
  };
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 700, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await pagesView.focus();
    await prefixKey('t');
    await page.waitForURL(/\/tasks/);
    await viewHasFocus('prefix t');
    // The Tasks filter, then Needs you's, to Epics; Tab then cycles pages from there.
    await filterThenSwitch('e', 'abc', /\/epics$/);
    await newOpensAndCloses('epic');
    await page.keyboard.press('Tab');
    await page.waitForURL(/\/tasks/);
    assert.equal(await filterInput.inputValue(), 'abc', `the filter keeps its text at ${viewport.width}px`);
    await filterInput.fill('');
    await pagesView.focus();
    // Narrow, Needs you shows its item rather than a list and filter.
    if (viewport.width < 1000) continue;
    await prefixKey('n');
    await page.waitForURL(/\/needs-you/);
    await focusOn('[data-pages-view], [data-pages-view] *', 'prefix n');
    await filterThenSwitch('e', 'xyz', /\/epics$/);
    await newOpensAndCloses('epic');
    await prefixKey('t');
    await page.waitForURL(/\/tasks/);
    assert.equal(await filterInput.inputValue(), 'xyz');
    await filterInput.fill('');
    await pagesView.focus();
  }
  // From the Epics filter, which shows with an epic, to Tasks.
  const epic = await fetch(`${url}/api/epics`, { method: 'POST', headers, body: JSON.stringify({ title: 'Filtered' }) });
  assert.equal(epic.status, 200, await epic.text());
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 700, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await pagesView.focus();
    await prefixKey('e');
    await page.waitForURL(/\/epics/);
    await filterInput.waitFor();
    await pagesView.focus();
    await filterThenSwitch('t', 'abc', /\/tasks/);
    await newOpensAndCloses('task');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await nav.locator('a[data-nav-page="live"]').click();
  await page.waitForURL(/\/live$/);

  // `start-view` decides what / opens.
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().controlSendFn({ type: 'update_config', update: { start_view: 'page' } });
  });
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().config.start_view === 'page';
  });
  await page.goto(url);
  await page.waitForURL(/\/live$/);
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().controlSendFn({ type: 'update_config', update: { start_view: 'window' } });
  });
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().config.start_view === 'window';
  });
  await page.goto(url);
  await page.waitForURL(/\/s\//);

  assert.deepEqual(errors, []);
  section();
} finally {
  await browser.close();
  for (const agent of agents) agent.ws.close();
}
console.log('Pages browser tests passed.');
process.exit(0);
