/** The notification stack keeps its corner over every kind of content and never moves it. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit, type Page } from 'playwright';
import { launchBrowser, poll, settled, step, waitForAsync, writeConfig } from './browser-test-utils';
import { expectStack } from './toast-stack-checks';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

const LONG = 'A long diagnostic that wraps onto several lines and scrolls within its card. '.repeat(12);

/** Everything rendered on the page but the notifications and the side nav, whose plan limits update on their own: its box, scroll position and extent, and every terminal's grid. */
const contents = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    // Screen-reader announcements are clipped to 1px. Keep visible live regions such as the chat log.
    const live = ':is([aria-live], [role="status"], [role="alert"], [role="log"]):not([aria-live="off"])';
    const announcements = [...document.querySelectorAll(live)].filter((region) => {
      const { width, height } = region.getBoundingClientRect();
      return width <= 1 && height <= 1 && getComputedStyle(region).overflow === 'hidden';
    });
    const boxes = [...document.querySelectorAll('body *')]
      // A hidden terminal gets a label once it is slow to connect.
      .filter((el) => el.checkVisibility())
      .filter((el) => !el.closest('.btm-toasts, .btm-side-nav, script, style, svg *'))
      .filter((el) => !announcements.some((region) => region.contains(el)))
      .map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        const attributes = [...el.attributes].filter(({ name }) => name.startsWith('data-') || name === 'aria-label');
        const name = [el.tagName, ...attributes.map(({ name, value }) => `${name}=${value.slice(0, 30)}`)].join(' ');
        const scroll = [el.scrollTop, el.scrollLeft, el.scrollHeight, el.scrollWidth];
        return `${name} ${[x, y, width, height, ...scroll].join(' ')}`;
      });
    const terminals = [...useStore.getState().terminals].map(([id, term]) => `${id} ${term.cols}×${term.rows}`);
    return [...boxes, ...terminals];
  });

const notify = (page: Page, count: number, tag: string, body?: string) =>
  page.evaluate(
    async ({ count, tag, body }) => {
      const { showNotification } = await import('/src/lib/notifications.ts' as string);
      for (let i = 0; i < count; i++) showNotification({ message: `${tag} ${i}`, body, level: 'error' });
    },
    { count, tag, body },
  );

const clear = async (page: Page) => {
  await page.evaluate(async () => (await import('/src/lib/notifications.ts' as string)).dismissAllNotifications());
  await settled(page);
};

const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-toasts-')));
const repo = path.join(parent, 'proj');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
git('init', '-q', '-b', 'main');
writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
git('add', '.');
git('commit', '-qm', 'Initial');
const post = async (route: string, data: object) => {
  const response = await fetch(`${url}${route}`, { method: 'POST', headers, body: JSON.stringify(data) });
  assert(response.ok, `${route}: ${response.status}`);
  return response.json();
};
const go = (page: Page, route: string) =>
  page.evaluate(async (route) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(route);
  }, route);

/** `modal` stays open through presses on the notifications. */
const check = async (page: Page, at: string, { modal = false, expire = false } = {}) => {
  await clear(page);
  await page.mouse.move(0, 0);
  // Titles and lists that are still loading settle first.
  let before: string[] = [];
  let since = 0;
  await poll(
    async () => {
      await settled(page);
      const now = await contents(page);
      if (now.join() !== before.join()) since = Date.now();
      before = now;
      return Date.now() - since > 750;
    },
    { timeout: 20_000, message: `${at} never settled` },
  );
  const same = async (when: string) => {
    const now = await contents(page);
    const moved = before.flatMap((box, i) => (now[i] === box ? [] : [[box, now[i]]]));
    assert.deepEqual(moved.slice(0, 5), [], `${at}, ${when}`);
    assert.equal(now.length, before.length, `${at}, ${when}`);
  };
  await notify(page, 1, 'One');
  await expectStack(page, 1, at);
  await same('one card');
  await notify(page, 5, 'Burst', LONG);
  await page.locator('[data-more-toasts]').waitFor();
  const shown = await page.locator('[data-toast-id]').count();
  assert(shown >= 1 && shown <= 3, `${shown} cards, ${at}`);
  await expectStack(page, shown, at);
  await same('a burst');
  const newest = page.locator('[data-toast-id]').first();
  assert.match(await newest.innerText(), /^Burst 4/);
  // Its text scrolls inside the card.
  assert(await newest.locator('[data-btm-toast]').evaluate((el) => el.scrollHeight > el.clientHeight), at);
  const error = newest.getByRole('img', { name: 'error', exact: true });
  assert.equal(await error.getAttribute('data-state-shape'), 'error');
  const dismiss = newest.getByRole('button', { name: 'Dismiss notification' });
  assert.notEqual(await dismiss.locator('svg').innerHTML(), await error.innerHTML());
  await dismiss.click();
  await page.mouse.move(0, 0);
  await settled(page);
  await same('one dismissed');
  if (modal) {
    assert.equal(await page.locator('dialog:modal').count(), 1, `${at}, after a press`);
    await page.keyboard.press('F6');
    await page.locator('dialog:modal [data-toast-id] button:focus').waitFor({ timeout: 3000 });
    await page.keyboard.press('Enter');
    await settled(page);
    assert.equal(await page.locator('dialog:modal').count(), 1, `${at}, after Enter`);
  }
  await clear(page);
  await same('dismissed');
  if (!expire) return;
  await page.evaluate(async () => {
    const { showNotification } = await import('/src/lib/notifications.ts' as string);
    showNotification({ message: 'Brief', level: 'info' });
  });
  const brief = page.locator('[data-toast-id]').filter({ hasText: 'Brief' });
  await brief.waitFor();
  await same('an expiring card');
  await brief.waitFor({ state: 'detached', timeout: 15_000 });
  await settled(page);
  await same('expired');
};

const browser = await launchBrowser();
// Phones use WebKit, whose popovers and dialogs share the top layer too.
const touch = await launchBrowser(webkit);
const errors: string[] = [];
const open = async (phone: boolean) => {
  const context = await (phone ? touch : browser).newContext(
    phone
      ? { viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true }
      : { viewport: { width: 1280, height: 800 } },
  );
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().terminals.size > 0;
  });
  return page;
};

writeConfig('[epics]\ninterface = "chat"\nagent = "claude"\n');
try {
  let epic = 0;
  let chat = '';
  for (const phone of [false, true]) {
    const size = phone ? 'phone' : 'desktop';
    const page = await open(phone);
    await page.bringToFront();
    await step(`the stack keeps its corner and moves nothing over windows and pages on ${size}`, async () => {
      await page.locator('[data-pane-terminal]:visible').first().waitFor();
      await check(page, `a terminal window on ${size}`);
      await go(page, '/tasks');
      // A phone has its overview instead.
      await page.locator(phone ? '[data-phone-page]:visible' : '[data-pages-view="tasks"]').waitFor();
      await check(page, `Tasks on ${size}`);
    });
    await step(`an epic and its planner stay put on ${size}`, async () => {
      epic ||= (await post('/api/epics', { title: 'Ship it', repo, planner: true })).id;
      if (!phone) {
        await go(page, `/epics/${epic}`);
        const dock = page.locator(`[data-epic-page="${epic}"] [data-task-agent] [data-chat-dock]`);
        await dock.waitFor({ timeout: 30_000 });
        const header = page.locator(`[data-epic-page="${epic}"] [data-chat-header]`);
        await header.getByText('Ready', { exact: true }).waitFor();
        await check(page, `an epic on ${size}`);
        return;
      }
      const implementer = { cli: 'claude', model: null, effort: null };
      for (let i = 1; i <= 5; i++)
        await post('/api/tasks', { title: `Draft ${i}`, body: '', repo, epic, implementer, draft: true });
      await go(page, `/epics/${epic}`);
      const planner = page.locator('[data-phone-planner]');
      await planner.getByText('Idle', { exact: true }).waitFor({ timeout: 30_000 });
      await page.getByText('Draft 5', { exact: false }).first().waitFor();
      await check(page, `an epic on ${size}`);
      const scrolled = await page.locator('[data-phone-page] [data-keep-scroll]').evaluate((el) => {
        el.scrollTop = 150;
        return el.scrollTop;
      });
      assert(scrolled > 0, 'the epic scrolls');
      await check(page, 'a scrolled epic on phone');
      // The planner's chat is a page of its own.
      await page.getByRole('button', { name: 'Message planner', exact: true }).tap();
      const chat = page.locator('[data-chat-pane]:visible');
      await chat.locator('[data-chat-dock]').waitFor();
      // Its own header is hidden there.
      const header = chat.locator('[data-chat-header]');
      await header.getByText('Ready', { exact: true }).waitFor({ state: 'attached' });
      await check(page, 'its planner on phone');
    });
    await step(`a chat stays put on ${size}`, async () => {
      const pane_id = await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().allSessions[0].windows[0].panes[0].id as string;
      });
      chat ||= (await post('/api/chats', { pane_id, agent: 'claude', window: true, prompt: 'hello' })).pane_id;
      await page.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateToPane(pane);
      }, chat);
      const surface = page.locator(`[data-chat-pane="${chat}"]:not([inert])`);
      await surface.getByText('You said: hello').waitFor();
      const header = surface.locator('[data-chat-header]');
      await header.getByText('Ready', { exact: true }).waitFor({ state: phone ? 'attached' : 'visible' });
      await check(page, `a chat on ${size}`, { expire: true });
    });
    await step(`dialogs stay put and open on ${size}`, async () => {
      const setSettings = (open: boolean) =>
        page.evaluate(async (open) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setSettingsOpen(open);
        }, open);
      await setSettings(true);
      await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
      await check(page, `Settings on ${size}`, { modal: true });
      await setSettings(false);
      await page.locator('dialog:modal').waitFor({ state: 'detached' });
      // Smaller than the window, so the stack reaches past its edges.
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setOverlay({
          mode: 'confirm',
          title: 'Go on?',
          description: 'A small dialog.',
          actionLabel: 'Go on',
          onConfirm: () => {},
        });
      });
      await page.locator('dialog:modal').waitFor();
      await check(page, `a small dialog on ${size}`, { modal: true });
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.locator('dialog:modal').waitFor({ state: 'detached' });
    });
    await step(`a terminal popup keeps its grid on ${size}`, async () => {
      const pane = await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { id } = useStore.getState().allSessions[0].windows[0].panes[0];
        useStore.getState().navigateToPane(id);
        return id as string;
      });
      const terminal = page.locator(`[data-pane-id="${pane}"] [data-pane-terminal]`);
      await terminal.click();
      await page.keyboard.type('"$OODI_BIN" popup sh');
      await page.keyboard.press('Enter');
      if (phone) await page.locator('[data-popup]').getByRole('button', { name: 'Type', exact: true }).tap({ timeout: 15_000 });
      await page.locator('[data-popup] textarea:focus').waitFor({ timeout: 15_000 });
      await check(page, `a popup on ${size}`, { modal: true, expire: true });
      await page.getByRole('button', { name: 'Close popup' }).click();
      await page.locator('[data-popup]').waitFor({ state: 'detached' });
    });
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await touch.close();
  rmSync(parent, { recursive: true, force: true });
}
