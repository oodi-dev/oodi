/** Notification toasts across clients, and Dismiss all, against the isolated browser-test stack. */
import assert from 'node:assert/strict';
import { chromium, webkit, type Locator, type Page } from 'playwright';
import { command, launchBrowser, poll, settled, step, tabToIn, waitForAsync } from './browser-test-utils';
import { expectStack } from './toast-stack-checks';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

const browser = await launchBrowser();
try {
  const errors: string[] = [];
  const open = async (phone = false, pauseClock = false, on = browser) => {
    const context = await on.newContext(
      phone
        ? { viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true }
        : { viewport: { width: 1280, height: 800 } },
    );
    // While `holdControl` is set, control sockets fail to connect.
    await context.addInitScript(() => {
      const Original = window.WebSocket;
      window.WebSocket = class extends Original {
        constructor(url: string | URL, protocols?: string | string[]) {
          const held = (window as any).holdControl && new URL(url, location.href).pathname === '/ws/control';
          super(held ? 'ws://127.0.0.1:1/' : url, protocols);
          if (!held && new URL(url, location.href).pathname === '/ws/control') (window as any).controlSocket = this;
        }
      };
    });
    const page = await context.newPage();
    if (pauseClock) await page.clock.install();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${url}/s/0`);
    await page.getByLabel('Access token').fill(token);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    // Even on an emulated phone, the mouse left by Connect can pause a toast under it.
    await page.mouse.move(0, 0);
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().terminals.size > 0;
    });
    // After startup only fastForward should count toward toast timers.
    if (pauseClock) await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 60_000));
    return page;
  };
  const active = await open();
  const idle = await open();
  const toasts = (page: Page) => page.locator('[data-btm-toast]');
  const setFocused = (page: Page, focused: boolean) =>
    page.evaluate((focused) => {
      if (focused) delete (document as { hasFocus?: unknown }).hasFocus;
      else Object.defineProperty(document, 'hasFocus', { value: () => false, configurable: true });
      window.dispatchEvent(new Event(focused ? 'focus' : 'blur'));
    }, focused);
  const viewPane = (page: Page, text: string) =>
    // The body is beside the card's buttons.
    page
      .locator('[data-toast-id]', { has: toasts(page).filter({ hasText: text }) })
      .getByRole('button', { name: 'View pane' })
      .click();
  let otherPaneId = '';
  const dismissAll = (page: Page) => page.locator('[data-btm-dismiss-all]');

  await step('acknowledging a pane in one client clears its toast in another', async () => {
    const { sessionId, paneId } = await active.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      const window = session.windows[session.active_window];
      return { sessionId: session.id as string, paneId: window.panes[window.active_pane].id as string };
    });
    // The split is selected, so the notified pane isn't focused in either client.
    await command(active, { type: 'split', session_id: sessionId, pane_id: paneId, direction: 'v' });
    await settled(idle);
    otherPaneId = await active.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      const window = session.windows[session.active_window];
      return window.panes[window.active_pane].id as string;
    });
    // Only one client is in use: the other is unfocused, so it acknowledges nothing.
    await setFocused(idle, false);
    const notify = (title: string) =>
      fetch(`${url}/api/panes/${paneId}/notify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ level: 'attention', title, body: 'Needs a look' }),
      }).then((res) => assert(res.ok, `notify: ${res.status}`));
    await notify('First alert');
    await notify('Second alert');
    for (const page of [active, idle]) {
      await toasts(page).filter({ hasText: 'Second alert' }).waitFor({ timeout: 5000 });
      await settled(page);
      await toasts(page).filter({ hasText: 'First alert' }).waitFor({ state: 'detached' });
      // A newer toast of the same pane replaces the older one.
      assert.equal(await toasts(page).count(), 1, 'toasts of one pane stack');
    }
    // A waiting task has no attention entry. Refreshing tasks keeps its pane toast.
    await idle.evaluate((paneId) => {
      const socket = (window as any).controlSocket as WebSocket;
      const receive = (msg: object) => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(msg) }));
      receive({
        type: 'pane_notification',
        pane_id: paneId,
        event: 'TaskWaiting',
        task_id: 1,
        level: 'attention',
        neutral: true,
        title: 'Claude is waiting on 1 shell',
        body: 'Which port?',
      });
      receive({ type: 'tasks', tasks: [], replace: true, order: null, slots: null });
    }, paneId);
    await settled(idle);
    const waiting = idle.locator('[data-toast-id]', { hasText: 'Which port?' });
    assert.equal(await waiting.getByRole('button', { name: 'View task' }).count(), 1);
    assert.equal(await waiting.getByRole('img', { name: 'attention' }).getAttribute('data-state-shape'), 'info');
    await viewPane(active, 'Second alert');
    await toasts(idle).first().waitFor({ state: 'detached', timeout: 5000 });
    await settled(active);
    assert.equal(await toasts(active).count(), 0);
  });

  await step('finished turns are blue with linked text and permissions stay yellow', async () => {
    const hook = async (event: object) => {
      const response = await fetch(`${url}/api/panes/${otherPaneId}/notify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ agent: 'claude', session_id: 'toast', ...event }),
      });
      assert.equal(response.status, 204);
      await settled(active);
    };
    // Make this the OS target, then look away without leaving the page.
    await active.evaluate(() => {
      (window as any).Notification = class {
        static permission = 'granted';
        constructor(title: string, options: NotificationOptions) {
          (window as any).lastNotification = { title, body: options.body };
        }
      };
    });
    const lastNotification = () => active.evaluate(() => (window as any).lastNotification);
    await setFocused(active, true);
    await settled(active);
    await setFocused(active, false);
    const link = 'https://github.com/oodi-dev/oodi/pull/77';
    await hook({ hook_event_name: 'Stop', last_assistant_message: `Merged ([PR #77](${link}))` });
    assert.deepEqual(await lastNotification(), { title: 'Claude finished', body: 'Merged (PR #77)' });
    const finished = toasts(active).filter({ hasText: 'Claude finished' });
    assert.equal(await finished.locator('[data-state-shape]').getAttribute('data-state-shape'), 'info');
    assert.equal(await finished.getByRole('link', { name: 'PR #77' }).getAttribute('href'), link);
    // The pane shows its alert and agent. Its window shows neither, in either bar.
    await command(active, { type: 'update_config', update: { show_pane_titles: true } });
    const title = active.locator(`[data-pane-id="${otherPaneId}"] [data-pane-title-bar]`);
    const unread = title.getByRole('img', { name: 'attention notification' });
    const expectPlainWindows = async () => {
      for (const [bar, width] of [['status', 700], ['location', 1280]] as const) {
        await active.setViewportSize({ width, height: 800 });
        const windows = active.locator(`[data-${bar}-bar]`).getByRole('group', { name: 'Windows' });
        await windows.locator('[aria-current="true"]').waitFor();
        assert.equal(await windows.locator('[role="img"], [data-state-shape]').count(), 0, `${bar} bar`);
      }
      await settled(active);
    };
    await expectPlainWindows();
    assert.equal(await unread.getAttribute('data-state-shape'), 'success');
    const status = `${url}/api/panes/${otherPaneId}/agent-status`;
    assert.equal((await active.request.post(status, { headers, data: { state: 'blocked' } })).status(), 204);
    await title.getByText('blocked', { exact: true }).waitFor();
    await expectPlainWindows();
    assert.equal(await unread.getAttribute('data-state-shape'), 'attention');
    await command(active, { type: 'update_config', update: { show_pane_titles: false } });
    assert.equal((await active.request.delete(status, { headers })).status(), 204);
    await settled(active);
    await hook({ hook_event_name: 'UserPromptSubmit' });
    await hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt' });
    const blocked = toasts(active).filter({ hasText: 'Claude needs permission' });
    assert.equal(await blocked.locator('[data-state-shape]').getAttribute('data-state-shape'), 'attention');
    await hook({ hook_event_name: 'UserPromptSubmit' });
    const script = 'grep -E "foo[a-z](bar|baz)" src && echo `pwd`';
    await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: script } });
    await toasts(active).getByText(script, { exact: true }).waitFor();
    assert.deepEqual(await lastNotification(), { title: 'Permission: Bash', body: script });
    await setFocused(active, true);
  });

  await step('a toast acknowledged while a client was away goes on reconnect, despite a newer alert', async () => {
    const notify = (title: string) =>
      fetch(`${url}/api/panes/${otherPaneId}/notify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ level: 'error', title, body: 'Failed' }),
      }).then((res) => assert(res.ok, `notify: ${res.status}`));
    await notify('Old error');
    for (const page of [active, idle]) await toasts(page).filter({ hasText: 'Old error' }).waitFor({ timeout: 5000 });
    const connected = (page: Page, on: boolean) =>
      waitForAsync(
        page,
        async (on) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          return (useStore.getState().controlConnectionState === 'connected') === on;
        },
        on,
      );
    await idle.evaluate(() => {
      (window as any).holdControl = true;
      (window as any).controlSocket.close();
    });
    await connected(idle, false);
    // Acknowledged on the active client, which then looks away before the next alert.
    await viewPane(active, 'Old error');
    await settled(active);
    await setFocused(active, false);
    await notify('New error');
    await toasts(active).filter({ hasText: 'New error' }).waitFor({ timeout: 5000 });
    await idle.evaluate(() => ((window as any).holdControl = false));
    await connected(idle, true);
    await settled(idle);
    await toasts(idle).filter({ hasText: 'Old error' }).waitFor({ state: 'detached', timeout: 5000 });
    // Clear the new one everywhere, by looking at its pane.
    await setFocused(active, true);
    await toasts(active).first().waitFor({ state: 'detached', timeout: 5000 });
    await settled(idle);
    await setFocused(idle, true);
  });

  const notifyAll = async (count: number, tag: string, page = active, body?: string) => {
    for (let i = 0; i < count; i++) {
      const res = await fetch(`${url}/api/notify`, {
        method: 'POST',
        headers,
        // Errors stay until dismissed.
        body: JSON.stringify({ level: 'error', title: `${tag} ${i}`, body }),
      });
      assert(res.ok, `notify: ${res.status}`);
    }
    await toasts(page)
      .filter({ hasText: `${tag} ${count - 1}` })
      .waitFor({ timeout: 5000 });
    await settled(page);
  };

  await step('Dismiss all clears shown and queued toasts', async () => {
    // Move off the previous View pane action before testing an unattended stack.
    await active.mouse.move(0, 0);
    await notifyAll(1, 'Lone');
    // absence: one toast has no Dismiss all.
    assert.equal(await dismissAll(active).count(), 0);
    await notifyAll(7, 'Many');
    // Three show, the newest on top; the rest wait.
    assert.deepEqual(await toasts(active).allTextContents(), ['Many 6', 'Many 5', 'Many 4']);
    const button = dismissAll(active);
    assert.equal(await button.textContent(), 'Dismiss all (8)');
    await expectStack(active, 3, 'a burst');
    // Opaque, on the cards' popover surface, so what lies beneath can't show through.
    const [fill, popover] = await button.evaluate((el) => {
      const probe = el.parentElement!.appendChild(document.createElement('div'));
      probe.style.background = 'var(--color-background-popover)';
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return [getComputedStyle(el).backgroundColor, color];
    });
    assert.match(fill, /^rgb\(/, `Dismiss all is translucent: ${fill}`);
    assert.equal(fill, popover, 'Dismiss all is not on the toast surface');
    await button.click();
    await toasts(active).first().waitFor({ state: 'detached', timeout: 5000 });
    await settled(active);
    assert.equal(await toasts(active).count(), 0, 'queued toasts surfaced');
    assert.equal(await dismissAll(active).count(), 0);
  });

  await step('the dismiss-notifications action clears every toast', async () => {
    await active.mouse.move(0, 0);
    await notifyAll(3, 'Action');
    await active.locator('[data-pane-terminal]').first().click();
    await active.keyboard.press('Control+a');
    await active.keyboard.type(':');
    const palette = active.getByRole('dialog');
    await palette.getByRole('combobox').first().fill('dismiss notifications');
    await palette.getByRole('option').first().filter({ hasText: 'Dismiss notifications' }).waitFor();
    await active.keyboard.press('Enter');
    await palette.waitFor({ state: 'detached' });
    await toasts(active).first().waitFor({ state: 'detached', timeout: 5000 });
    await settled(active);
    assert.equal(await toasts(active).count(), 0);
  });

  await step('Dismiss all from the keyboard gives focus back', async () => {
    await notifyAll(3, 'Focus');
    const terminal = active.locator('textarea[aria-label="Terminal"]:focus');
    await active.locator('[data-pane-terminal]').first().click();
    await terminal.waitFor();
    await dismissAll(active).focus();
    await active.keyboard.press('Enter');
    await toasts(active).first().waitFor({ state: 'detached', timeout: 5000 });
    await settled(active);
    assert.equal(await terminal.count(), 1, 'focus did not return to the terminal');
    await active.keyboard.type('echo focus-came-back');
    await active.waitForFunction(() =>
      [...document.querySelectorAll('[data-pane-terminal]')].some((el) => el.textContent?.includes('focus-came-back')),
    );
  });

  await step('on a short phone screen, Dismiss all stays reachable over tall toasts', async () => {
    const phone = await open(true);
    const long = 'A long error message that wraps onto several lines on a narrow phone screen. '.repeat(3);
    await notifyAll(8, 'Tall', phone, long);
    await expectStack(phone, 3, 'a phone');
    await phone.setViewportSize({ width: 664, height: 390 });
    await expectStack(phone, 2, 'a rotated phone');
    await dismissAll(phone).tap();
    await toasts(phone).first().waitFor({ state: 'detached', timeout: 5000 });
    await settled(phone);
    assert.equal(await toasts(phone).count(), 0, 'queued toasts surfaced');
  });

  await step('on a short desktop screen, Dismiss all stays reachable under tall toasts', async () => {
    const page = await open();
    await page.setViewportSize({ width: 1000, height: 600 });
    const long = 'A long error message that wraps onto several lines. '.repeat(6);
    await notifyAll(6, 'Desk', page, long);
    await expectStack(page, 3, 'a short window');
    await page.setViewportSize({ width: 1000, height: 400 });
    await expectStack(page, 2, 'a shorter window');
    await dismissAll(page).click();
    await toasts(page).first().waitFor({ state: 'detached', timeout: 5000 });
    await settled(page);
    assert.equal(await toasts(page).count(), 0, 'queued toasts surfaced');
  });

  await step('a focused repeat of a queued pane error appears immediately', async () => {
    const page = await open();
    const { sessionId, paneId } = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const session = useStore.getState().allSessions[0];
      return { sessionId: session.id, paneId: session.windows[0].panes[0].id };
    });
    await command(page, { type: 'create_window', session_id: sessionId });
    await setFocused(page, true);
    const alert = async (level: string, title: string) => {
      const res = await page.request.post(`${url}/api/panes/${paneId}/notify`, { headers, data: { level, title } });
      assert(res.ok());
      await toasts(page).filter({ hasText: title }).waitFor({ timeout: 5000 });
    };
    await alert('error', 'Pane failure');
    await notifyAll(5, 'Cover', page);
    assert.equal(await toasts(page).filter({ hasText: 'Pane failure' }).count(), 0);
    assert.equal(await dismissAll(page).textContent(), 'Dismiss all (6)');
    await alert('attention', 'Needs permission');
    assert.equal(await dismissAll(page).textContent(), 'Dismiss all (6)');
    // The unread dot still records the more severe error, not the request.
    const unread = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions[0].windows[0].panes[0].unread?.title;
    });
    assert.equal(unread, 'Pane failure');
    await notifyAll(5, 'More', page);
    assert.equal(await dismissAll(page).textContent(), 'Dismiss all (11)');
    for (const text of ['More 4', 'More 3', 'More 2']) {
      await toasts(page).first().getByText(text).waitFor({ timeout: 5000 });
      await page.getByRole('button', { name: 'Dismiss notification' }).first().click();
    }
    await toasts(page).filter({ hasText: 'Needs permission' }).waitFor({ timeout: 5000 });
    await dismissAll(page).click();
    await toasts(page).first().waitFor({ state: 'detached' });
  });

  await step('returning after a burst keeps only the newest five unread panes, once', async () => {
    const page = await open();
    const sessionId = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions[0].id as string;
    });
    for (let i = 0; i < 7; i++) await command(page, { type: 'create_window', session_id: sessionId });
    const panes = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore
        .getState()
        .allSessions[0].windows.slice(0, 7)
        .map((w: any) => w.panes[0].id) as string[];
    });
    await setFocused(page, false);
    await page.evaluate(async () => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      showNotification({ message: 'Failure', level: 'error', hasOtherTrace: true });
      showNotification({ message: 'Keep', level: 'info', persistent: true, hasOtherTrace: true });
    });
    const notice = await page.request.post(`${url}/api/notify`, {
      headers,
      data: { level: 'info', title: 'One-off' },
    });
    assert(notice.ok());
    await toasts(page).filter({ hasText: 'One-off' }).waitFor();
    await page.evaluate(() => {
      const socket: WebSocket = (window as any).controlSocket;
      const receive = (message: object) =>
        socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
      receive({
        type: 'tasks',
        replace: true,
        order: null,
        slots: null,
        tasks: [
          { id: 1, phase: 'ready', readiness: 'mergeable', steps: [] },
          { id: 2, phase: 'done', steps: [] },
        ],
      });
      receive({ type: 'notification', level: 'info', task_id: 1, title: 'Task T1 ready' });
      receive({ type: 'notification', level: 'info', task_id: 2, title: 'Task T2 merged' });
      // Updating the other task keeps T1's ready toast.
      receive({ type: 'tasks', replace: false, order: null, slots: null, tasks: [{ id: 2, phase: 'done', steps: [], title: 'Done' }] });
    });
    await toasts(page).filter({ hasText: 'Task T1 ready' }).waitFor();
    await toasts(page).filter({ hasText: 'Task T2 merged' }).waitFor();
    // Refresh the oldest visible alert before the final two arrive.
    panes.splice(5, 0, panes[0]);
    for (const [i, pane] of panes.entries()) {
      const res = await page.request.post(`${url}/api/panes/${pane}/notify`, {
        headers,
        data: { level: 'attention', title: `Burst ${i}` },
      });
      assert(res.ok());
    }
    await settled(page);
    const newest = toasts(page).filter({ hasText: /Burst [3-7]/ });
    assert.deepEqual(
      (await newest.allInnerTexts()).map((text) => text.slice(0, 7)),
      ['Burst 7', 'Burst 6', 'Burst 5'],
    );
    assert.equal(await dismissAll(page).textContent(), 'Dismiss all (9)');
    // Cards mounted later check the real focus.
    await page.bringToFront();
    await setFocused(page, true);
    // Those waiting start their timers once there is room. The rest stay until dismissed.
    await waitForAsync(
      page,
      () => document.querySelector('[data-btm-dismiss-all]')?.textContent === 'Dismiss all (2)',
      undefined,
      30_000,
    );
    await settled(page);
    assert.deepEqual(await toasts(page).allTextContents(), ['Keep', 'Failure']);
    await dismissAll(page).click();
    await toasts(page).first().waitFor({ state: 'detached' });
  });

  // Leave only the clients taking part in the next burst.
  await Promise.all(browser.contexts().flatMap((context) => context.pages().map((page) => page.close())));

  const show = (page: Page, message: string, id?: string) =>
    page.evaluate(
      async ({ message, id }) => {
        const { showNotification } = await import('/src/lib/notifications.ts' as string);
        showNotification({ level: 'error', message, id });
      },
      { message, id },
    );

  await step('a repeat keeps the same focused button and View pane returns to the terminal', async () => {
    const page = await open();
    await page.locator('[data-pane-terminal]:visible').first().click();
    await show(page, 'Other');
    await page.locator('body > [aria-live="assertive"]').filter({ hasText: 'Other' }).waitFor({ state: 'attached' });
    await show(page, 'First version', 'up');
    await show(page, 'Last');
    const row = page.locator('[data-toast-id]').filter({ hasText: 'First version' });
    const key = await row.getAttribute('data-toast-id');
    await row.getByRole('button', { name: 'Dismiss notification' }).focus();
    await show(page, 'Updated', 'up');
    await toasts(page).getByText('Updated').waitFor();
    assert.deepEqual(await toasts(page).allTextContents(), ['Last', 'Updated', 'Other']);
    assert.equal(await page.locator('[data-toast-id]:focus-within').getAttribute('data-toast-id'), key);
    await page.keyboard.press('Enter');
    await page.locator('[data-pane-terminal] textarea:focus').waitFor({ timeout: 3000 });
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      state.showToast('Three', 'error', { paneId: state.getActivePaneId(state.allSessions[0].id) });
    });
    await viewPane(page, 'Three');
    await page.locator('[data-pane-terminal] textarea:focus').waitFor({ timeout: 3000 });
    assert.equal(await toasts(page).count(), 2);
    await page.close();
  });

  await step('info and success remain distinct without color and announce once', async () => {
    const page = await open();
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await page.evaluate(async () => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      showNotification({ message: 'New version', level: 'info', persistent: true });
      showNotification({ message: 'Checks passed', level: 'success', persistent: true });
    });
    const live = page.locator('body > [data-toast-live="polite"]');
    await live.getByText('Checks passed').waitFor({ state: 'attached' });
    assert.deepEqual(await live.locator(':scope > div').allTextContents(), ['New version', 'Checks passed']);
    const info = toasts(page).getByRole('img', { name: 'info', exact: true });
    const success = toasts(page).getByRole('img', { name: 'success', exact: true });
    assert.notEqual(await info.innerHTML(), await success.innerHTML());
    assert.equal(await toasts(page).locator('[aria-live], [role="status"], [role="alert"]').count(), 0);
    await page.close();
  });

  await step('Settings preserves the focused card and browsing position and announces only arrivals', async () => {
    const page = await open();
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setSettingsOpen(true);
    });
    await page.getByRole('textbox', { name: 'Search settings' }).waitFor();
    await show(page, 'Alpha');
    const live = page.locator('dialog:modal [aria-live="assertive"]').filter({ hasText: 'Alpha' });
    await live.waitFor({ state: 'attached', timeout: 3000 });
    await page.keyboard.press('F6');
    const place = (text: string) => toasts(page).filter({ hasText: text }).boundingBox();
    await settled(page);
    const alpha = await place('Alpha');
    await show(page, 'Beta');
    await dismissAll(page).waitFor();
    await settled(page);
    assert.equal(await page.locator('[data-toast-id]:focus-within').innerText(), 'Alpha');
    // An arrival goes below the card in use, or waits.
    assert.deepEqual(await toasts(page).allTextContents(), ['Alpha', 'Beta']);
    assert.deepEqual(await place('Alpha'), alpha);
    await page.keyboard.press('Enter');
    await toasts(page).getByText('Alpha').waitFor({ state: 'detached', timeout: 3000 });
    assert.equal(await page.locator('[data-toast-id]:focus-within').count(), 0);
    const dismiss = page.getByRole('button', { name: 'Dismiss notification' });
    await dismiss.hover();
    await settled(page);
    const beta = await place('Beta');
    for (const text of ['Gamma', 'Delta', 'Epsilon']) await show(page, text);
    await page.locator('[data-more-toasts]').getByText('+1 more').waitFor();
    await settled(page);
    assert.equal((await toasts(page).allTextContents())[0], 'Beta');
    assert.deepEqual(await place('Beta'), beta);
    await dismissAll(page).click();
    await page.mouse.move(0, 0);
    await page.evaluate(() => {
      const arrivals: string[] = ((window as any).arrivals = []);
      const region = document.querySelector('dialog:modal [data-toast-live="assertive"]')!;
      new MutationObserver((records) => {
        for (const record of records) for (const node of record.addedNodes) arrivals.push(node.textContent ?? '');
      }).observe(region, { childList: true });
    });
    await notifyAll(6, 'Browse', page);
    const more = page.locator('[data-more-toasts]');
    assert.deepEqual(await toasts(page).allTextContents(), ['Browse 5', 'Browse 4', 'Browse 3']);
    await more.click();
    assert.deepEqual(await toasts(page).allTextContents(), ['Browse 2', 'Browse 1', 'Browse 0']);
    await dismiss.first().click();
    await settled(page);
    assert.deepEqual(await toasts(page).allTextContents(), ['Browse 1', 'Browse 0', 'Browse 5']);
    assert.equal(await page.locator('.btm-toasts :is([aria-live]:not(:empty), [role=alert])').count(), 0);
    assert.deepEqual(
      await page.evaluate(() => (window as any).arrivals),
      Array.from({ length: 6 }, (_, i) => 'Browse ' + i),
    );
    await page.close();
  });

  await step('a visible replacement gets a fresh timer without resetting its neighbor', async () => {
    const page = await open(false, true);
    await page.bringToFront();
    assert(await page.evaluate(() => document.hasFocus() && !document.hidden));
    const update = (message: string) =>
      page.evaluate(async (message) => {
        const { showNotification } = await import('/src/lib/notifications.ts' as string);
        if (message === 'Original') showNotification({ level: 'info', message: 'Neighbor' });
        showNotification({ level: 'info', id: 'progress', message });
      }, message);
    await update('Original');
    await toasts(page).getByText('Original').waitFor();
    assert.deepEqual(await toasts(page).allTextContents(), ['Original', 'Neighbor']);
    await page.clock.fastForward(3000);
    await update('Replacement');
    await toasts(page).getByText('Replacement').waitFor();
    await page.clock.fastForward(2500);
    await toasts(page).getByText('Neighbor').waitFor({ state: 'detached', timeout: 2000 });
    assert.deepEqual(await toasts(page).allTextContents(), ['Replacement']);
    await page.clock.fastForward(3000);
    await toasts(page).first().waitFor({ state: 'detached', timeout: 2000 });
    await page.close();
  });

  await step('a focused link that a replacement drops doesn’t hold the timer', async () => {
    for (const engine of [chromium, webkit]) {
      const other = engine === webkit ? await launchBrowser(webkit) : null;
      const page = await open(false, true, other ?? browser);
      await page.bringToFront();
      const update = (message: string) =>
        page.evaluate(async (message) => {
          const { showNotification } = await import('/src/lib/notifications.ts' as string);
          showNotification({ level: 'info', id: 'link', message });
        }, message);
      const link = toasts(page).getByRole('link');
      // One that stays keeps the focus, and the card.
      await update('See https://example.com/a');
      await link.focus();
      await update('Now https://example.com/a');
      await toasts(page).getByText('Now').waitFor();
      assert(await link.evaluate((el) => el === document.activeElement));
      await page.clock.fastForward(7500);
      assert.equal(await toasts(page).count(), 1);
      await update('Done');
      await toasts(page).getByText('Done').waitFor();
      await page.clock.fastForward(5500);
      await toasts(page).first().waitFor({ state: 'detached', timeout: 2000 });
      if (other) await other.close();
      else await page.close();
    }
  });

  await step('a finger swipes a card down to dismiss it, except from its text, link and buttons', async () => {
    const page = await open(true, true);
    await page.bringToFront();
    await page.evaluate(async () => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      showNotification({ level: 'info', message: 'First' });
      showNotification({ level: 'info', message: 'Second', body: 'https://example.com/b' });
    });
    const card = (text: string) => page.locator('[data-toast-id]').filter({ hasText: text });
    await card('Second').waitFor();
    // The entrance would move the cards.
    await page.clock.runFor(1000);
    const session = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: { x: number; y: number }[]) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const swipe = async (at: { x: number; y: number }, by: [number, number], end: 'touchEnd' | 'touchCancel') => {
      await touch('touchStart', [at]);
      for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: at.x + (by[0] * i) / 8, y: at.y + (by[1] * i) / 8 }]);
      const moved = await page
        .locator('[data-toast-id]')
        .evaluateAll((all) => all.filter((el) => (el as HTMLElement).style.translate).length);
      // Slow enough to count by how far it went.
      await page.clock.runFor(200);
      await touch(end, []);
      return moved;
    };
    const middle = async (target: Locator) => {
      const box = (await target.boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const tops = new Map<string, number>();
    const edge = async (text: string) => {
      const top = tops.get(text) ?? (await card(text).boundingBox())!.y;
      tops.set(text, top);
      // It may still slide back.
      await poll(async () => (await card(text).boundingBox())!.y === top, { message: `${text} back in its place` });
      const box = (await card(text).boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + 6 };
    };
    const texts = () => toasts(page).allTextContents();
    const before = await texts();
    assert.equal(before.length, 2);
    // A control has its own press.
    for (const target of [card('Second').getByRole('link'), card('Second').getByRole('button')])
      assert.equal(await swipe(await middle(target), [0, 90], 'touchCancel'), 0);
    assert.equal(await swipe(await edge('Second'), [90, 5], 'touchEnd'), 0, 'to the side');
    assert.equal(await swipe(await edge('Second'), [0, 20], 'touchEnd'), 1, 'not far');
    assert.equal(await swipe(await edge('Second'), [0, 90], 'touchCancel'), 1, 'canceled');
    assert.deepEqual(await texts(), before);
    assert.equal(await page.locator('[data-toast-id][style*="translate"]').count(), 0, 'it is back in its place');
    await swipe(await edge('Second'), [0, 90], 'touchEnd');
    await card('Second').waitFor({ state: 'detached' });
    assert.deepEqual(await texts(), ['First']);
    // The other's time goes on.
    await page.clock.fastForward(5500);
    await card('First').waitFor({ state: 'detached', timeout: 2000 });
    // Text that scrolls does that. `settled` needs the clock.
    await page.clock.resume();
    await notifyAll(1, 'Tall', page, 'A long error message that wraps onto several lines on a phone. '.repeat(20));
    const body = toasts(page).first();
    await body.waitFor();
    assert(await body.evaluate((el) => el.scrollHeight > el.clientHeight));
    assert.equal(await swipe(await middle(body), [0, 90], 'touchEnd'), 0);
    assert.equal(await toasts(page).count(), 1);
    await page.close();
  });

  await step('a dialog opening and closing keeps a card’s timer and the queue', async () => {
    const page = await open(false, true);
    await page.bringToFront();
    const setSettings = (open: boolean) =>
      page.evaluate(async (open) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setSettingsOpen(open);
      }, open);
    await show(page, 'Stays');
    await page.evaluate(async () => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      showNotification({ level: 'info', message: 'Leaves' });
    });
    await toasts(page).getByText('Leaves').waitFor();
    const card = await toasts(page).getByText('Leaves').elementHandle();
    await page.clock.fastForward(2000);
    await setSettings(true);
    await page.locator('dialog:modal .btm-toasts:popover-open').waitFor();
    assert(await card!.evaluate((el) => el.isConnected), 'the card moved rather than remounted');
    await page.clock.fastForward(1500);
    await setSettings(false);
    await page.locator('[data-toast-area] > .btm-toasts:popover-open').waitFor();
    assert.deepEqual(await toasts(page).allTextContents(), ['Leaves', 'Stays']);
    // Past five seconds in all, not since the last move.
    await page.clock.fastForward(1600);
    await toasts(page).getByText('Leaves').waitFor({ state: 'detached', timeout: 2000 });
    assert.deepEqual(await toasts(page).allTextContents(), ['Stays']);
    // Closing a dialog from a card gives focus back to the page and restarts the card's timer.
    await page.locator('[data-pane-terminal]:visible').first().click();
    await setSettings(true);
    await page.locator('dialog:modal .btm-toasts:popover-open').waitFor();
    await page.evaluate(async () => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      showNotification({ level: 'info', message: 'Was focused' });
    });
    await toasts(page).getByText('Was focused').waitFor();
    await page.keyboard.press('F6');
    await page.locator('dialog:modal [data-toast-id] button:focus').waitFor({ timeout: 3000 });
    await setSettings(false);
    await page.locator('[data-toast-area] > .btm-toasts:popover-open').waitFor();
    await page.locator('[data-pane-terminal] textarea:focus').waitFor({ timeout: 3000 });
    assert.deepEqual(await toasts(page).allTextContents(), ['Was focused', 'Stays']);
    await page.clock.fastForward(6000);
    await toasts(page).getByText('Was focused').waitFor({ state: 'detached', timeout: 2000 });
    assert.deepEqual(await toasts(page).allTextContents(), ['Stays']);
    await page.close();
  });

  await step('only visible, attended info toasts expire', async () => {
    const away = await open(true);
    const here = await open();
    await setFocused(away, false);
    await here.bringToFront();
    assert(await here.evaluate(() => document.hasFocus() && !document.hidden));
    for (const page of [away, here]) {
      await page.evaluate(async () => {
        const { showNotification } = await import('/src/lib/notifications.ts' as string);
        showNotification({ level: 'info', message: 'Transient' });
      });
      await toasts(page).getByText('Transient').waitFor();
    }
    const start = Date.now();
    await toasts(here).first().waitFor({ state: 'detached', timeout: 10000 });
    console.log('Focused info expired after', Date.now() - start, 'ms');
    assert.equal(await toasts(away).count(), 1);
    await away.bringToFront();
    await setFocused(away, true);
    await toasts(away).first().waitFor({ state: 'detached', timeout: 10000 });
    await here.close();
    await away.close();
  });

  await step('a hidden error remains reviewable during sustained traffic', async () => {
    const page = await open(true);
    await setFocused(page, false);
    await page.evaluate(async () => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      showNotification({ level: 'error', message: 'Disk full', id: 'disk' });
    });
    for (let i = 1; i <= 12; i++) {
      await page.evaluate(async (i) => {
        const { showNotification } = await import('/src/lib/notifications.ts' as string);
        showNotification({ level: 'info', message: 'Report ' + i });
      }, i);
      await toasts(page)
        .getByText('Report ' + i, { exact: true })
        .waitFor();
      assert((await toasts(page).count()) <= 3);
    }
    await setFocused(page, true);
    const more = page.locator('[data-more-toasts]');
    assert.match(await more.innerText(), /1 error$/);
    await page.keyboard.press('F6');
    const focused = page.locator('[data-toast-id] button:focus');
    await focused.waitFor({ timeout: 3000 });
    await tabToIn(page, more, 'the queue', { max: 8 });
    for (let i = 0; i < 13 && !(await toasts(page).getByText('Disk full').count()); i++) {
      await page.keyboard.press('Enter');
    }
    await toasts(page).getByText('Disk full').waitFor({ timeout: 3000 });
    assert.equal(await dismissAll(page).textContent(), 'Dismiss all (13)');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await toasts(page).first().waitFor({ state: 'detached', timeout: 3000 });
    await page.close();
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
