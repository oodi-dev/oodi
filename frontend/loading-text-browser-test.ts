/** Loading and reconnecting show one spinner beside still text. */
// browser-test-stack: animations
import assert from 'node:assert/strict';
import type { Locator, WebSocketRoute } from 'playwright';
import { command, launchBrowser, poll, settled, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await context.newPage();

  /** Holds new connections to `path` as connecting until released. */
  const holdable = async (path: RegExp, held: boolean) => {
    const waiting: (() => void)[] = [];
    let last: WebSocketRoute | undefined;
    await page.routeWebSocket(path, async (socket) => {
      last = socket;
      if (held) await new Promise<void>((resolve) => waiting.push(resolve));
      socket.connectToServer();
    });
    return {
      hold: () => {
        held = true;
      },
      drop: async () => {
        held = true;
        await last!.close();
      },
      release: () => {
        held = false;
        for (const resolve of waiting.splice(0)) resolve();
      },
    };
  };
  const spinners = (within: Locator) => within.locator('[data-spinner]').filter({ visible: true });
  /** Running animations in `within`, inside its spinner and elsewhere. */
  const motion = (within: Locator) =>
    within.evaluate((el) => {
      const targets = el
        .getAnimations({ subtree: true })
        .filter((a) => a.playState === 'running')
        .map((a) => (a.effect as KeyframeEffect).target!);
      const dots = targets.filter((target) => target.closest('[data-spinner]')).length;
      return { dots, other: targets.length - dots };
    });

  const panes = await holdable(/\/ws\/pane\//, false);
  const stats = await holdable(/\/ws\/sysstat$/, true);
  const files = await holdable(/\/ws\/files$/, false);

  let refuseControl = true;
  await page.routeWebSocket(/\/ws\/control/, (socket) => {
    if (refuseControl) void socket.close();
    else socket.connectToServer();
  });
  await page.goto(url);
  // Hold a real submission, then let it fail and retry.
  const connect = page.getByRole('button', { name: 'Connect', exact: true });
  await page.getByLabel('Access token').fill('sample');
  const rejected = Promise.withResolvers<void>();
  await page.route('**/api/sessions', async (route) => {
    await rejected.promise;
    await route.fulfill({ status: 401 });
  }, { times: 1 });
  await page.evaluate(() => document.fonts.ready);
  const before = (await connect.boundingBox())!;
  await connect.press('Enter');
  await poll(async () => (await motion(connect)).dots === 1);
  assert(await connect.isDisabled());
  assert.equal(await connect.getAttribute('aria-busy'), 'true');
  assert.deepEqual(await connect.boundingBox(), before);
  assert.equal(await connect.getByRole('progressbar').count(), 0);
  assert.equal(await connect.locator('[aria-live]').textContent(), 'Loading');
  const dots = spinners(connect);
  assert.equal(await dots.getAttribute('aria-hidden'), 'true');
  assert.equal(await dots.locator('[data-level="lit"]').evaluate(el => getComputedStyle(el).stroke),
    await connect.evaluate(el => getComputedStyle(el).color));
  const box = (await dots.boundingBox())!;
  assert.deepEqual([box.width, box.height], [14, 14]);
  assert(Math.abs(box.x + 7 - before.x - before.width / 2) < 1);
  assert(Math.abs(box.y + 7 - before.y - before.height / 2) < 1);
  await page.keyboard.press('Space');
  await connect.click({ force: true });
  assert(await connect.evaluate(el => document.activeElement === el));
  const form = page.locator('#access-token');
  await form.evaluate(el => { el.inert = true; });
  assert.equal((await motion(form)).dots, 1, 'a visible inert form still animates');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await motion(form)).dots, 0);
  assert.deepEqual(await spinners(form).boundingBox(), box);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await poll(async () => (await motion(form)).dots === 1);
  await form.evaluate(el => { el.inert = false; });
  rejected.resolve();
  await page.getByRole('alert').filter({ hasText: 'incorrect' }).waitFor();
  assert(await connect.isEnabled());
  assert.equal(await spinners(connect).count(), 0);
  const after = (await connect.boundingBox())!;
  assert.deepEqual([after.width, after.height], [before.width, before.height]);
  console.log('PASS Connect holds its name, size and focus while submitting and recovers on error');
  await page.getByLabel('Access token').fill(token);
  await connect.click();
  const interrupted = page.getByRole('alertdialog', { name: 'Connection lost' });
  await interrupted.getByText(/Failed attempts/).waitFor();
  refuseControl = false;
  await interrupted.getByRole('button', { name: 'Retry now' }).click();
  await interrupted.waitFor({ state: 'detached' });
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().terminals.size > 0;
  });

  // The nav starts as a rail, with room for the spinner only.
  const nav = page.locator('.btm-side-nav:visible');
  const status = nav.locator('[data-sys-stats][role="status"]');
  await status.getByText('Connecting…', { exact: true }).waitFor();
  await settled(page);
  assert.equal((await spinners(status).boundingBox())!.width, 14);
  assert.equal(await status.getByRole('status').count(), 0);
  assert((await status.getByText('Connecting…').boundingBox())!.width <= 1, 'the rail draws no text');
  console.log('PASS the rail shows only the spinner, and names the state for screen readers');

  await nav.getByRole('button', { name: 'Expand sidebar' }).click();
  await settled(page);
  await poll(async () => (await status.getByText('Connecting…').boundingBox())!.width > 1);
  await settled(page);
  assert.equal(await spinners(status).count(), 1);
  await poll(async () => (await motion(status)).dots > 0);
  assert.equal((await motion(status)).other, 0, 'only the dots move');
  assert.equal(await status.getByRole('progressbar').count(), 0, 'the text alone names the state');

  await command(page, { type: 'update_config', update: { animations: false } });
  await page.locator(':root[data-no-animations]').waitFor();
  assert.deepEqual(await motion(status), { dots: 0, other: 0 });
  assert.equal(await spinners(status).count(), 1, 'the spinner stays visible');
  console.log('PASS connecting shows a spinner beside still text, which stops with animations off');

  // The frame's own reconnect indicator takes the spinner.
  const frame = nav.locator('[data-frame-status]');
  const setControl = (reconnecting: boolean) =>
    page.evaluate(async (reconnecting) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { setControlConnectionState } = useStore.getState();
      if (reconnecting) setControlConnectionState('reconnecting', { resumed: false, failures: 0, blocking: false });
      else setControlConnectionState('connected', null);
    }, reconnecting);
  await setControl(true);
  await frame.getByText('Reconnecting…', { exact: true }).waitFor();
  assert.equal(await spinners(frame).count(), 1);
  assert.equal(await status.innerText(), '—');
  await setControl(false);

  // The blocking dialog, before and after a connection.
  const setBlocked = (state: 'connecting' | 'reconnecting', outage: { resumed: boolean; failures: number; attempting?: boolean } | null) =>
    page.evaluate(
      async ({ state, outage }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setControlConnectionState(state, outage && { ...outage, blocking: true });
      },
      { state, outage },
    );
  for (const [title, text, state, outage] of [
    ['Connection lost', 'Reconnecting…', 'reconnecting', { resumed: false, failures: 1 }],
    ['Connecting', 'Connecting…', 'connecting', null],
    ['Reconnecting…', null, 'reconnecting', { resumed: true, failures: 0 }],
  ] as const) {
    await setBlocked(state, outage);
    const dialog = page.getByRole('alertdialog', { name: title, exact: true });
    await dialog.waitFor();
    if (text) await dialog.getByRole('status').getByText(text, { exact: true }).waitFor();
    assert.equal(await spinners(dialog).count(), 1, `${title} shows one spinner`);
    if (state === 'reconnecting') {
      const label = dialog.getByText('Reconnecting…', { exact: true });
      const retry = dialog.getByRole('button', { name: 'Retry now' });
      const position = await label.boundingBox();
      const button = await retry.boundingBox();
      await setBlocked(state, { ...outage, attempting: true });
      await spinners(retry).waitFor();
      assert.equal(await spinners(dialog).count(), 1);
      assert.deepEqual(await label.boundingBox(), position);
      assert.deepEqual(await retry.boundingBox(), button);
    }
    await setControl(false);
    await dialog.waitFor({ state: 'detached' });
  }
  console.log('PASS the connection dialog shows a spinner beside its state');

  stats.release();
  await nav.locator('[data-sys-stats]').getByRole('img').first().waitFor();
  console.log('PASS the side nav shows one spinner while the app reconnects too');

  // File browser.
  await page.locator('[data-pane-terminal]').first().click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('f');
  const overlay = page.locator('[data-loading-header]').locator('..');
  const header = overlay.locator('[data-loading-header]');
  const connecting = header.getByRole('status').getByText('Connecting…', { exact: true });
  const reconnecting = header.getByRole('status').getByText('Reconnecting…', { exact: true });
  await header.waitFor();
  await poll(async () => (await spinners(overlay).count()) === 0);
  await files.drop();
  await reconnecting.waitFor();
  assert.equal(await spinners(header).count(), 1);
  // Its list, loading too, takes the spinner from the header.
  const setLoading = (loading: boolean) =>
    page.evaluate(async (loading) => {
      const { useFileStore } = await import('/src/state/fileStore.ts' as string);
      useFileStore.getState().setIsLoading(loading);
    }, loading);
  const headerBox = await reconnecting.boundingBox();
  await setLoading(true);
  await poll(async () => (await spinners(overlay).count()) > 0 && (await spinners(header).count()) === 0);
  assert.deepEqual(await reconnecting.boundingBox(), headerBox);
  assert.equal(await spinners(overlay).count(), 1);
  await setLoading(false);
  await poll(async () => (await spinners(header).count()) === 1);
  files.release();
  await reconnecting.waitFor({ state: 'detached' });
  console.log('PASS the file browser shows one spinner while it reconnects');
  await page.keyboard.press('Escape');
  await header.waitFor({ state: 'detached' });

  // Files and Git while they connect: one spinner, in the list, beside an empty preview.
  const openFiles = (mode: string) =>
    page.evaluate(async (mode) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      state.setFileBrowserOpen(true, null, [...state.terminals.keys()][0], mode);
    }, mode);
  /** Without the list, the preview takes the spinner. */
  const expectInPreview = async (preview: Locator) => {
    const setFullscreen = (on: boolean) =>
      page.evaluate(async (on) => {
        const { useFileStore } = await import('/src/state/fileStore.ts' as string);
        useFileStore.getState().setPreviewFullscreen(on);
      }, on);
    await setFullscreen(true);
    await poll(async () => (await spinners(preview).count()) === 1);
    assert.equal(await spinners(overlay).count(), 1);
    await setFullscreen(false);
    await poll(async () => (await spinners(preview).count()) === 0);
  };
  for (const mode of ['files', 'git']) {
    files.hold();
    await openFiles(mode);
    const loading = overlay.getByRole('status').getByText('Loading…', { exact: true });
    await loading.waitFor();
    await settled(page);
    assert(await connecting.isVisible(), `${mode} shows Connecting… until the socket opens`);
    assert.equal(await spinners(overlay).count(), 1, `${mode} shows one spinner`);
    assert.equal(await spinners(header).count(), 0);
    const preview = overlay.locator('.file-preview-content');
    assert.equal(await preview.innerText(), '', `${mode}'s preview is empty`);
    await expectInPreview(preview);
    files.release();
    await loading.waitFor({ state: 'detached' });
    assert.equal(await connecting.count(), 0);
    if (mode === 'git') {
      // The log's preview has nothing to select before the log is there. Its own load ends first.
      await waitForAsync(page, async () => {
        const { useFileStore } = await import('/src/state/fileStore.ts' as string);
        return useFileStore.getState().gitLog !== null;
      });
      await page.evaluate(async () => {
        const { useFileStore } = await import('/src/state/fileStore.ts' as string);
        useFileStore.setState({ gitView: 'log', gitLog: null });
      });
      await overlay.getByRole('status').getByText('Loading history…', { exact: true }).waitFor();
      assert.equal(await spinners(overlay).count(), 1);
      assert.equal(await preview.innerText(), '');
      await expectInPreview(preview);
    }
    await page.keyboard.press('Escape');
    await header.waitFor({ state: 'detached' });
  }
  console.log('PASS files and Git show one spinner while they connect');

  // Process viewer, whose ports have a loading state too.
  const processes = await holdable(/\/ws\/processes$/, true);
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    state.setFileBrowserOpen(true, null, [...state.terminals.keys()][0], 'process');
  });
  await connecting.waitFor();
  const count = header.locator('[data-process-count]');
  // Nothing is known yet, so neither an empty list nor a count.
  for (const text of ['Loading processes', 'Loading ports']) {
    await overlay.getByRole('status').getByText(text, { exact: true }).waitFor();
    assert.equal(await spinners(overlay).count(), 1);
    assert.equal(await spinners(header).count(), 0);
    assert(await connecting.isVisible());
    assert.equal(await overlay.getByText(/^No (processes|ports)$/).count(), 0);
    assert.equal(await count.count(), 0);
    await page.keyboard.press('p');
  }
  processes.release();
  await connecting.waitFor({ state: 'detached' });
  await overlay.locator('[data-process-pid]').first().waitFor();
  assert(Number(await count.innerText()) > 0);
  await page.keyboard.press('Escape');
  await header.waitFor({ state: 'detached' });
  console.log('PASS the process viewer shows one spinner while it connects');

  // Info dialog.
  for (const [tab, name, api, text] of [
    ['about', 'About', '**/api/info', 'Loading server information…'],
    ['system', 'System', '**/api/system', 'Collecting host information…'],
  ]) {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(api, async (route) => {
      await held;
      await route.continue();
    });
    await page.evaluate(async (tab) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setOverlay({ mode: 'info', title: 'oodi', tab });
    }, tab);
    const panel = page.getByRole('tabpanel', { name });
    const loading = panel.getByRole('status').getByText(text, { exact: true });
    await loading.waitFor();
    assert.equal((await spinners(panel).boundingBox())!.width, 20);
    assert.equal((await motion(panel)).dots, 0);
    release();
    await loading.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
  }
  console.log('PASS the info dialog shows a spinner while it loads');

  // A pane's connection error is text alone.
  const failing = await context.newPage();
  await failing.routeWebSocket(/\/ws\/pane\//, (socket) =>
    socket.send(JSON.stringify({ type: 'error', message: 'No such pane' })),
  );
  await failing.goto(page.url());
  const failed = failing.locator('[data-pane-id] > [role="status"]');
  await failed.getByText('No such pane', { exact: true }).waitFor();
  assert.equal(await failed.locator('[data-spinner]').count(), 0);
  console.log('PASS a connection error has no spinner');
  await failing.close();

  await command(page, { type: 'update_config', update: { animations: true } });
  const pane = page.locator('[data-pane-id]:visible').first();
  const screen = pane.locator('[data-pane-terminal]').first();
  const grid = await screen.boundingBox();
  await panes.drop();
  const cover = pane.getByRole('status').filter({ hasText: 'Reconnecting…' });
  await cover.waitFor();
  await poll(async () => (await motion(cover)).dots === 1);
  const ring = (await spinners(cover).boundingBox())!;
  assert.deepEqual([ring.width, ring.height], [36, 36]);
  assert.equal(await cover.locator('[role="status"], [role="progressbar"]').count(), 0);
  assert.deepEqual(await screen.boundingBox(), grid);
  panes.release();
  await cover.waitFor({ state: 'detached' });
  assert.deepEqual(await screen.boundingBox(), grid);
  console.log('PASS a pane reconnects behind a single large spinner without resizing');

  // The transcript keeps its full box behind its terminal and Recent windows.
  const chatSocket = await holdable(/\/ws\/chat\//, true);
  const session_id = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions[0].id as string;
  });
  const response = await page.request.post(`${url}/api/chats`, { data: { session_id, agent: 'claude' } });
  assert(response.ok(), await response.text());
  const { pane_id } = await response.json();
  const chat = page.locator(`[data-chat-pane="${pane_id}"]`);
  const spinner = chat.locator('[data-chat-scroller] [data-spinner]');
  const moving = async () => (await motion(spinner)).dots > 0;
  await spinner.waitFor();
  assert.equal((await spinner.boundingBox())!.width, 20);
  assert.equal(await chat.getByRole('log').locator('[role="status"], [role="progressbar"]').count(), 0);
  await poll(moving);
  assert.equal((await motion(chat)).dots, 1, 'the suppressed header spinner is paused');
  await chat.getByRole('button', { name: 'Show the terminal' }).click();
  await chat.waitFor({ state: 'hidden' });
  assert(!(await moving()), 'the terminal covers the chat');
  await page.getByRole('button', { name: 'Show chat', exact: true }).first().click();
  await poll(moving);

  await command(page, { type: 'switch_window', session_id, index: 0 });
  await chat.waitFor({ state: 'hidden' });
  assert(!(await moving()), 'the chat is in a background window');
  await command(page, { type: 'switch_window', session_id, index: 1 });
  await poll(moving);

  await page.keyboard.press('Control+a');
  await page.keyboard.press('w');
  const hiddenStage = page.locator('[data-panes-stage][inert]');
  await hiddenStage.waitFor({ state: 'attached' });
  assert(!(await moving()), 'Recent windows covers the stage');
  await page.keyboard.press('Escape');
  await hiddenStage.waitFor({ state: 'detached' });
  await poll(moving);
  chatSocket.release();
  console.log('PASS a mounted chat pauses its loading dots while covered and resumes on return');

  await chat.getByText('Send a message to start.').waitFor();
  await page.evaluate(async (pane) => {
    const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
    const connection = chatConnection(pane);
    let seq = connection.state.view.lastSeq;
    const call = { type: 'tool_call', kind: 'execute', locations: [], edits: [], input: {} };
    const events = [
      { type: 'turn_started' },
      { ...call, id: 'one', title: 'Build' },
      ...Array.from({ length: 40 }, (_, i) => [
        { ...call, id: String(i), title: 'Read' },
        { type: 'tool_update', id: String(i), status: 'completed', title: null, output: null, edits: [] },
      ]).flat(),
      { ...call, id: 'two', title: 'Test' },
      { type: 'tool_update', id: 'two', status: 'pending', title: null, output: null, edits: [] },
    ].map(event => ({ ...event, seq: ++seq, at: Date.now() }));
    connection.receive({ type: 'events', events });
  }, pane_id);
  const tools = chat.getByRole('log', { includeHidden: true });
  const working = chat.locator('[data-chat-state]');
  await working.getByText('Working').waitFor();
  assert.deepEqual(await motion(working), { dots: 0, other: 0 });
  const scroller = chat.locator('[data-chat-scroller]');
  const state = chat.locator('[data-chat-header]');
  await poll(() => scroller.evaluate(el => el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 1));
  await poll(async () => (await motion(tools)).dots === 0);
  await chatSocket.drop();
  const lost = state.getByText('Reconnecting…');
  await lost.waitFor();
  await poll(async () => (await motion(state)).dots === 1, { message: 'offscreen calls leave the header moving' });
  await settled(page);
  const position = await lost.boundingBox();
  await scroller.hover();
  await page.mouse.wheel(0, -2000);
  await poll(async () => (await motion(tools)).dots === 1);
  assert.equal(await spinners(state).count(), 0);
  assert.deepEqual(await lost.boundingBox(), position);
  await chat.getByRole('button', { name: 'Show the terminal' }).click();
  await chat.waitFor({ state: 'hidden' });
  assert.equal((await motion(tools)).dots, 0);
  await page.getByRole('button', { name: 'Show chat', exact: true }).first().click();
  await poll(async () => (await motion(tools)).dots === 1);
  const group = tools.getByRole('button', { name: '42 tool calls' });
  await group.click();
  await tools.getByRole('button', { name: /^Pending Test/, expanded: false }).waitFor();
  assert.deepEqual(await motion(tools), { dots: 0, other: 0 });
  await poll(async () => (await motion(state)).dots === 1);
  assert.equal(await spinners(state).count(), 1, 'a folded running call cannot suppress the header');
  console.log('PASS only visible running calls animate, and a pending summary stays still');
} finally {
  await browser.close();
}
