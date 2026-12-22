/** Notification toasts across clients, and Dismiss all, against the isolated browser-test stack. */
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { command, launchBrowser, settled, step, waitForAsync } from './browser-test-utils';
import { checkChatLayout } from './chat-browser-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

const browser = await launchBrowser();
try {
  const errors: string[] = [];
  const open = async (phone = false, clock = false) => {
    const context = await browser.newContext(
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
    if (clock) await page.clock.install();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(url);
    await page.getByLabel('Access token').fill(token);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    // After a resize the pointer left by Connect can pin the first card.
    if (!phone) await page.mouse.move(0, 0);
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().terminals.size > 0;
    });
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
  const dismissAll = (page: Page) => page.locator('[data-btm-dismiss-all]').getByRole('button');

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
      receive({ type: 'tasks', tasks: [] });
    }, paneId);
    await settled(idle);
    const waiting = idle.locator('[data-toast-id]', { hasText: 'Which port?' });
    assert.equal(await waiting.getByRole('button', { name: 'View task' }).count(), 1);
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
    assert.equal(await finished.getByRole('img', { name: 'attention' }).getAttribute('data-variant'), 'accent');
    assert.equal(await finished.getByRole('link', { name: 'PR #77' }).getAttribute('href'), link);
    const unread = active.locator('[data-location-bar] [role="img"][aria-label^="Merged"]');
    assert.equal(await unread.getAttribute('data-variant'), 'success');
    const status = `${url}/api/panes/${otherPaneId}/agent-status`;
    assert.equal((await active.request.post(status, { headers, data: { state: 'blocked' } })).status(), 204);
    await settled(active);
    assert.equal(
      await active.locator('[data-location-bar] [aria-label="Agent blocked"]').getAttribute('data-variant'),
      'warning',
    );
    assert.equal((await active.request.delete(status, { headers })).status(), 204);
    await settled(active);
    await hook({ hook_event_name: 'UserPromptSubmit' });
    await hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt' });
    const blocked = toasts(active).filter({ hasText: 'Claude needs permission' });
    assert.equal(await blocked.getByRole('img', { name: 'attention' }).getAttribute('data-variant'), 'warning');
    await hook({ hook_event_name: 'UserPromptSubmit' });
    const command = 'grep -E "foo[a-z](bar|baz)" src && echo `pwd`';
    await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } });
    await toasts(active).getByText(command, { exact: true }).waitFor();
    assert.deepEqual(await lastNotification(), { title: 'Permission: Bash', body: command });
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
    // Five show; the rest wait.
    assert.equal(await toasts(active).count(), 5);
    const button = dismissAll(active);
    assert.equal(await button.textContent(), 'Dismiss all (8)');
    // Below the stack, at its anchored bottom edge, so a tall stack can't push it off screen.
    const stack = await toasts(active).evaluateAll((cards) =>
      Math.max(...cards.map((card) => card.getBoundingClientRect().bottom)),
    );
    const box = await button.boundingBox();
    assert(box && box.y >= stack && box.y + box.height <= 800, 'Dismiss all is misplaced');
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

  type View = 'settings' | 'chat' | 'tasks' | 'terminal' | 'drawer' | 'keys' | 'popup' | 'review';
  const checkLayout = async (page: Page, view: View) => {
    await settled(page);
    const geometry = await page.evaluate((view) => {
      const boxes = [
        ...document.querySelectorAll(
          '.astryx-toast, [data-btm-dismiss-all] button, [data-more-toasts], [data-toast-summary]',
        ),
      ];
      const protectedAreas = [
        '[data-location-bar]',
        '[data-phone-dock]',
        ...(view === 'drawer' ? ['.astryx-mobile-nav-drawer'] : []),
        ...(['settings', 'drawer', 'keys', 'popup', 'review'].includes(view)
          ? ['dialog:modal :is(button, input, [role=tab], [role=switch])']
          : view === 'chat'
            ? ['[data-chat-header]', '[data-chat-dock]']
            : ['[data-page-title]', '[data-location-actions]', '[data-page-action]']),
      ];
      const problems: string[] = [];
      const hit = (control: Element) => {
        const r = control.getBoundingClientRect();
        if (!control.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)))
          problems.push('missed ' + (control.getAttribute('aria-label') ?? control.textContent));
      };
      const overlaps = (a: DOMRect, b: DOMRect) =>
        a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      for (const box of boxes) {
        const rect = box.getBoundingClientRect();
        if (
          !rect.height ||
          !rect.width ||
          rect.top < 0 ||
          rect.left < 0 ||
          rect.bottom > innerHeight ||
          rect.right > innerWidth
        )
          problems.push('outside viewport ' + JSON.stringify(rect));
        for (const el of document.querySelectorAll(protectedAreas.join(','))) {
          if (el.closest('[data-toast-id], [data-btm-dismiss-all], [data-more-toasts]') || !el.checkVisibility())
            continue;
          // Scrolled buttons retain their full bounds behind the drawer header.
          const nav = el.closest('.astryx-mobile-nav-drawer nav');
          if (nav && !overlaps(rect, nav.getBoundingClientRect())) continue;
          if (overlaps(rect, el.getBoundingClientRect()))
            problems.push('overlaps ' + (el.getAttribute('aria-label') ?? el.tagName));
        }
        if (box.matches('button')) hit(box);
        else for (const control of box.querySelectorAll('button')) hit(control);
      }
      if (view === 'drawer') {
        const drawer = document.querySelector('.astryx-mobile-nav-drawer')!;
        for (const control of drawer.querySelectorAll(
          'button[aria-label="Close navigation"], button[aria-label="Settings"], button[aria-label="Key bindings"]',
        ))
          hit(control);
        if (innerHeight > innerWidth) {
          for (const name of ['epics', 'tasks', 'workspaces']) hit(drawer.querySelector(`[data-nav-page="${name}"]`)!);
        }
      }
      if (view === 'popup') hit(document.querySelector('[aria-label="Close popup"]')!);
      if (view === 'chat') {
        const send = document.querySelector('[data-chat-pane]:not([inert]) [data-chat-dock] button[aria-label="Send"]');
        if (send) hit(send);
        else problems.push('missing Send');
      }
      if (view === 'keys' || view === 'review') hit(document.querySelector('dialog:modal [aria-label="Close"]')!);
      return { problems, cards: boxes.map((el) => el.getBoundingClientRect().toJSON()) };
    }, view);
    assert(geometry.cards.length > 0);
    assert.deepEqual(geometry.problems, [], view + ' ' + JSON.stringify(geometry));
    if (!['settings', 'chat', 'tasks'].includes(view)) return;
    const target =
      view === 'settings'
        ? page.getByRole('textbox', { name: 'Search settings' })
        : view === 'tasks'
          ? page.getByRole('button', { name: 'New task', exact: true }).first()
          : page.locator('[data-chat-pane]:not([inert])').getByLabel('Message', { exact: true });
    await target.click({ trial: true, timeout: 3000 });
    if (view === 'settings') {
      await page.locator('dialog:modal button[aria-label="Close"]').first().click({ trial: true, timeout: 3000 });
    }
  };

  await step('on a short phone screen, Dismiss all stays reachable over tall toasts', async () => {
    const phone = await open(true);
    const long = 'A long error message that wraps onto several lines on a narrow phone screen. '.repeat(3);
    await notifyAll(8, 'Tall', phone, long);
    assert.equal(await toasts(phone).count(), 2);
    await checkLayout(phone, 'terminal');
    await phone.setViewportSize({ width: 664, height: 390 });
    await checkLayout(phone, 'terminal');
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
    await checkLayout(page, 'terminal');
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
    await page.getByRole('button', { name: 'Dismiss notification' }).last().click();
    await toasts(page).filter({ hasText: 'Needs permission' }).waitFor({ timeout: 5000 });
    await dismissAll(page).click();
    await toasts(page).first().waitFor({ state: 'detached' });
  });

  await step('returning after a burst shows only the newest five unread panes once', async () => {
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
        tasks: [
          { id: 1, phase: 'ready', readiness: 'mergeable', steps: [] },
          { id: 2, phase: 'done', steps: [] },
        ],
      });
      receive({ type: 'notification', level: 'info', task_id: 1, title: 'Task T1 ready' });
      receive({ type: 'notification', level: 'info', task_id: 2, title: 'Task T2 merged' });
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
    assert.equal(await newest.count(), 5);
    assert.equal(await dismissAll(page).textContent(), 'Dismiss all (9)');
    await setFocused(page, true);
    await newest.first().waitFor({ state: 'detached', timeout: 10000 });
    await settled(page);
    assert.deepEqual(await toasts(page).allTextContents(), ['Failure', 'Keep', 'One-off', 'Task T2 merged']);
    assert.equal(await dismissAll(page).textContent(), 'Dismiss all (4)');
    await dismissAll(page).click();
    await toasts(page).first().waitFor({ state: 'detached' });
  });

  // Leave only the clients taking part in the next burst.
  await Promise.all(browser.contexts().flatMap((context) => context.pages().map((page) => page.close())));
  await step('the phone drawer and its footer stay reachable during a burst and rotation', async () => {
    const page = await open(true);
    await page.locator('[data-phone-dock]').getByRole('button', { name: /^Menu, session / }).tap();
    await page.getByRole('button', { name: 'Close navigation' }).waitFor();
    await notifyAll(4, 'Drawer', page);
    await checkLayout(page, 'drawer');
    await page.setViewportSize({ width: 664, height: 390 });
    await settled(page);
    const first = page.locator('dialog:modal [data-recent-item]').first();
    assert(await first.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }), 'Recent below the notification row');
    // Landscape puts the drawer footer below the scroll fold.
    await page.locator('dialog:modal button[aria-label="Settings"]').scrollIntoViewIfNeeded();
    await checkLayout(page, 'drawer');
    await page.getByRole('button', { name: 'Close navigation' }).tap();
    await page.locator('dialog:modal').waitFor({ state: 'detached' });
    await page.close();
  });

  await step('pressing beside a toast leaves Key bindings open', async () => {
    const page = await open();
    await page.getByRole('button', { name: 'Key bindings', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Key bindings' });
    await dialog.waitFor();
    await notifyAll(1, 'Gap', page);
    await checkLayout(page, 'keys');
    const row = await dialog.locator('.btm-toasts').boundingBox();
    const card = await dialog.locator('.astryx-toast').boundingBox();
    assert(row && card && row.x + 60 < card.x);
    await page.mouse.click(row.x + 60, row.y + row.height / 2);
    await settled(page);
    assert(await dialog.isVisible());
    await page.close();
  });

  await step('popup notifications leave the live grid and Close popup alone', async () => {
    const page = await open();
    await page.locator('[data-pane-terminal]:visible').first().click();
    await page.keyboard.type('"$OODI_BIN" popup sh');
    await page.keyboard.press('Enter');
    await page.locator('[data-popup] textarea:focus').waitFor({ timeout: 15000 });
    await settled(page);
    const grid = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const term = useStore
        .getState()
        .terminals.get(document.querySelector('[data-popup]')!.getAttribute('data-popup'));
      (window as any).popupResizes = 0;
      term.onResize(() => (window as any).popupResizes++);
      return [term.rows, term.cols];
    });
    await notifyAll(1, 'Popup', page);
    await checkLayout(page, 'popup');
    await notifyAll(4, 'More', page);
    await checkLayout(page, 'popup');
    await dismissAll(page).click();
    await settled(page);
    assert.equal(await page.evaluate(() => (window as any).popupResizes), 0, 'popup resized from ' + grid);
    await page.getByRole('button', { name: 'Close popup' }).click();
    await page.locator('[data-popup]').waitFor({ state: 'detached' });
    await page.close();
  });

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
    assert.deepEqual(await toasts(page).allTextContents(), ['Other', 'Updated', 'Last']);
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
    await show(page, 'Beta');
    await dismissAll(page).waitFor();
    assert.equal(await page.locator('[data-toast-id]:focus-within').innerText(), 'Alpha');
    await page.keyboard.press('Enter');
    await toasts(page).getByText('Beta').waitFor({ timeout: 3000 });
    assert.equal(await page.locator('[data-toast-id]:focus-within').count(), 0);
    const dismiss = page.getByRole('button', { name: 'Dismiss notification' });
    await dismiss.hover();
    await show(page, 'Gamma');
    await dismissAll(page).waitFor();
    assert.deepEqual(await toasts(page).allTextContents(), ['Beta']);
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
    for (let i = 0; i < 3; i++) await more.click();
    assert.deepEqual(await toasts(page).allTextContents(), ['Browse 2']);
    await dismiss.click();
    await settled(page);
    assert.deepEqual(await toasts(page).allTextContents(), ['Browse 1']);
    assert.equal(await page.locator('.btm-toasts :is([aria-live]:not(:empty), [role=alert])').count(), 0);
    assert.deepEqual(
      await page.evaluate(() => (window as any).arrivals),
      Array.from({ length: 6 }, (_, i) => 'Browse ' + i),
    );
    await page.close();
  });

  // Use a terminal before the chat scenarios switch the shared session to a single card.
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
    await settled(page);
    assert.deepEqual(await toasts(page).allTextContents(), ['Neighbor', 'Original']);
    await page.clock.fastForward(3000);
    await update('Replacement');
    await toasts(page).getByText('Replacement').waitFor();
    await settled(page);
    await page.clock.fastForward(2500);
    await toasts(page).getByText('Neighbor').waitFor({ state: 'detached', timeout: 2000 });
    assert.deepEqual(await toasts(page).allTextContents(), ['Replacement']);
    await page.clock.fastForward(3000);
    await toasts(page).first().waitFor({ state: 'detached', timeout: 2000 });
    await page.close();
  });

  const openChat = async (page: Page, prompt?: string) => {
    const pane_id = await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return [...useStore.getState().terminals.keys()][0];
    });
    const chat = await page.request.post(`${url}/api/chats`, {
      headers,
      data: { pane_id, agent: 'claude', window: true, prompt },
    });
    assert(chat.ok(), await chat.text());
    const { pane_id: chatPane } = (await chat.json()) as { pane_id: string };
    const surface = page.locator(`[data-chat-pane="${chatPane}"]:not([inert])`);
    await surface.locator('[data-chat-dock]').waitFor();
    return { surface, chatPane };
  };

  await step('a focused bell survives small width changes and gives focus to a fitting card', async () => {
    const page = await open();
    const { surface } = await openChat(page, 'ask permission');
    await surface.getByRole('button', { name: 'Allow once' }).waitFor();
    await page.setViewportSize({ width: 1100, height: 240 });
    await settled(page);
    await page.evaluate(async () => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      showNotification({ message: 'Check permission', level: 'error', body: 'Check the build log and try again.' });
    });
    const bell = page.locator('[data-toast-summary]');
    await bell.waitFor({ timeout: 3000 });
    await settled(page);
    await page.keyboard.press('F6');
    const frames = await bell.evaluateHandle((button) => {
      const area = document.querySelector<HTMLElement>('[data-toast-area]')!;
      const space = () => area.style.getPropertyValue('--toast-space');
      const initial = space();
      const changes: string[] = [];
      let frame = 0;
      const check = () => {
        if (!button.isConnected) changes.push('remounted');
        if (document.activeElement !== button) changes.push('lost focus');
        if (document.querySelector('[data-toast-id]')) changes.push('showed card');
        if (space() !== initial) changes.push('changed reserved space');
        frame = requestAnimationFrame(check);
      };
      check();
      return () => {
        cancelAnimationFrame(frame);
        return [...new Set(changes)];
      };
    });
    for (let width = 1095; width >= 1060; width -= 5) {
      await page.setViewportSize({ width, height: 240 });
      await settled(page);
    }
    assert.deepEqual(await frames.evaluate((stop) => stop()), []);
    await page.setViewportSize({ width: 1060, height: 800 });
    await page.locator('[data-toast-id] :focus').waitFor({ timeout: 3000 });
    await checkChatLayout(surface, ['Allow once', 'Always allow', 'Deny']);
    await page.close();
  });

  for (const phone of [false, true]) {
    await step(`bursts clear Settings, chat and page actions on ${phone ? 'phone' : 'desktop'}`, async () => {
      const page = await open(phone);
      await page.emulateMedia({ colorScheme: phone ? 'dark' : 'light' });
      const { surface, chatPane } = await openChat(page);
      // The default labels wrap onto an extra line until the agent reports its settings.
      await waitForAsync(page, async (pane) => {
        const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
        const info = chatConnection(pane).state.view?.info;
        return !!(info?.model && info.effort);
      }, chatPane);
      await settled(page);
      const transcript = surface.locator('[data-chat-scroller]');
      const before = await transcript.boundingBox();
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setSettingsOpen(true);
      });
      await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
      await notifyAll(1, 'First', page);
      await checkLayout(page, 'settings');
      await notifyAll(12, 'Burst', page, 'An unusually long diagnostic. '.repeat(30));
      await checkLayout(page, 'settings');
      if (phone) {
        await page.setViewportSize({ width: 664, height: 390 });
        await checkLayout(page, 'settings');
      }
      await page.keyboard.press('F6');
      await page.locator('[data-toast-id] button:focus').waitFor({ timeout: 3000 });
      await page.keyboard.press('Tab');
      await page.locator('[data-more-toasts]:focus').waitFor({ timeout: 3000 });
      await page.keyboard.press('Enter');
      await toasts(page).getByText('Burst 10', { exact: true }).waitFor({ timeout: 3000 });
      // Exercise Close itself. Its hover tooltip can take the first Escape.
      await page.locator('dialog:modal button[aria-label="Close"]').first().click();
      await page.locator('dialog:modal').waitFor({ state: 'detached' });
      await checkLayout(page, 'chat');
      if (phone) {
        await page.setViewportSize({ width: 390, height: 664 });
        await checkLayout(page, 'chat');
      }
      assert.deepEqual(await transcript.boundingBox(), before, 'toasts resized the transcript');
      if (phone) {
        const keys = page.locator('[data-phone-dock]').getByRole('button', { name: 'Keys', exact: true });
        await keys.tap();
        await page.setViewportSize({ width: 664, height: 390 });
        await checkLayout(page, 'chat');
        await page.setViewportSize({ width: 390, height: 310 });
        await checkLayout(page, 'chat');
        await page.setViewportSize({ width: 320, height: 280 });
        await checkLayout(page, 'chat');
        // The compact header and composer still leave room for a full card at 310px.
        await page.setViewportSize({ width: 390, height: 240 });
        await checkLayout(page, 'chat');
        const summary = page.getByRole('button', { name: /Review notifications .*13 errors/ });
        await summary.waitFor({ timeout: 3000 });
        await page.keyboard.press('F6');
        assert(await summary.evaluate((el) => el === document.activeElement));
        await page.keyboard.press('Enter');
        const review = page.getByRole('dialog', { name: 'Notifications' });
        await review.waitFor({ timeout: 3000 });
        await checkLayout(page, 'review');
        await review.locator('[data-more-toasts]').tap();
        await toasts(page).getByText('Burst 9', { exact: true }).waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await review.waitFor({ state: 'detached', timeout: 3000 });
        await page.locator('[data-toast-summary]:focus').waitFor({ timeout: 3000 });
        await page.setViewportSize({ width: 390, height: 664 });
        await keys.tap();
        await toasts(page).getByText('Burst 9', { exact: true }).waitFor({ timeout: 3000 });
        await checkLayout(page, 'chat');
      }
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateFn('/tasks');
      });
      await page.locator('[data-pages-view]').waitFor();
      await checkLayout(page, 'tasks');
      assert.equal(await dismissAll(page).textContent(), 'Dismiss all (13)');
      await dismissAll(page).click();
      await page.close();
    });
  }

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
      assert((await toasts(page).count()) <= 2);
    }
    await setFocused(page, true);
    const more = page.locator('[data-more-toasts]');
    assert.match(await more.innerText(), /1 error$/);
    await page.keyboard.press('F6');
    const focused = page.locator('[data-toast-id] button:focus');
    await focused.waitFor({ timeout: 3000 });
    await page.keyboard.press('Tab');
    await page.locator('[data-more-toasts]:focus').waitFor({ timeout: 3000 });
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

  await step('compact chat decisions and Resume stay reachable during a burst', async () => {
    const page = await open(true);
    const { surface } = await openChat(page, 'ask permission');
    const allow = surface.getByRole('button', { name: 'Allow once' });
    await allow.waitFor();
    await notifyAll(6, 'Compact', page);
    await checkChatLayout(surface, ['Allow once', 'Always allow', 'Deny']);
    await allow.tap();
    await surface.getByText('There is hello.txt').waitFor();
    const input = surface.getByRole('textbox', { name: 'Message', exact: true });
    await input.fill('crash now');
    await input.press('Enter');
    await surface.getByRole('button', { name: 'Resume', exact: true }).waitFor();
    await checkChatLayout(surface, ['Resume']);
    assert(await dismissAll(page).isVisible());
    await page.close();
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
