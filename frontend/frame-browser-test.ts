/**
 * Run with `bun browser-test-stack.ts frame-browser-test.ts`. `OODI_TEST_SCHEME` and `OODI_TEST_DEVICE` (`phone` for
 * touch) run a part of it, and `OODI_FRAME_SCREENSHOTS` saves each view at that path prefix.
 */
// The app frame around windows and pages: navigation, bars, menus, banners and toasts, in both color schemes, on a
// desktop, a tablet, a narrow window and a phone.
import assert from 'node:assert/strict';
import { webkit, type BrowserContextOptions, type Page } from 'playwright';
import {
  checkContrast,
  command,
  hasFocus,
  launchBrowser,
  poll,
  schemes,
  setColorScheme,
  settled,
  signIn,
  step,
  testDevices,
  touchMisses,
  waitForAsync,
  writeConfig,
} from './browser-test-utils';
import type { SessionSnapshot } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const shots = process.env.OODI_FRAME_SCREENSHOTS;
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const api = async (route: string, data: object) => {
  const response = await fetch(`${url}/api/${route}`, { method: 'POST', headers, body: JSON.stringify(data) });
  assert(response.ok, await response.text());
};
writeConfig('session-sort = "alphabetical"\nwindow-sort = "created"\n');

const DEVICES = {
  desktop: { viewport: { width: 1300, height: 900 } },
  tablet: { viewport: { width: 1024, height: 768 }, isMobile: true, hasTouch: true },
  narrow: { viewport: { width: 700, height: 800 } },
  phone: { viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true },
} satisfies Record<string, BrowserContextOptions>;

const sessions = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions as SessionSnapshot[];
  });

let made = false;
for (const [device, options] of Object.entries(DEVICES)) {
  const touch = device === 'tablet' || device === 'phone';
  const drawer = device === 'narrow';
  if (!testDevices.some(({ phone }) => phone === touch)) continue;
  const browser = await launchBrowser(touch ? webkit : undefined);
  try {
    for (const scheme of schemes) {
      const page = await browser.newPage({ ...options, colorScheme: scheme });
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/api/team/me', (route) =>
        route.fulfill({ json: { id: 'ada', name: 'Ada Lovelace', email: 'ada@example.com', role: 'admin' } }),
      );
      // The panes' own sockets, not their mirrors'.
      await page.addInitScript(() => {
        const log: string[] = ((window as any).paneSockets = []);
        const Original = window.WebSocket;
        window.WebSocket = class extends Original {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            const { pathname, searchParams } = new URL(url, location.href);
            if (!pathname.startsWith('/ws/pane/') || searchParams.has('mirror')) return;
            const pane = pathname.slice('/ws/pane/'.length);
            log.push(`open ${pane}`);
            this.addEventListener('close', () => log.push(`close ${pane}`));
          }
        };
      });
      await signIn(page, url);
      await waitForAsync(page, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().allSessions.length > 0 && useStore.getState().config?.window_sort === 'created';
      });
      await setColorScheme(page, scheme);
      if (!made) {
        const [first] = await sessions(page);
        await command(page, { type: 'rename_session', session_id: first.id, name: 'acme-api' });
        await command(page, { type: 'rename_window', session_id: first.id, name: 'server' });
        await command(page, {
          type: 'split',
          session_id: first.id,
          pane_id: first.windows[0].panes[0].id,
          direction: 'v',
        });
        for (const name of ['logs', 'deploy', 'notes']) {
          await command(page, { type: 'create_window', session_id: first.id });
          await command(page, { type: 'rename_window', session_id: first.id, name });
        }
        await command(page, { type: 'create_session', name: 'website' });
        await command(page, { type: 'create_session', name: 'infrastructure' });
        await api('epics', { title: 'Revamp navigation' });
        await api('epics', { title: 'Billing' });
        made = true;
      }
      const press = (target: ReturnType<Page['locator']>) => (touch ? target.tap() : target.click());
      const shot = async (name: string) => {
        await settled(page);
        await page.evaluate(() => document.fonts.ready);
        if (shots) await page.screenshot({ path: `${shots}-${device}-${scheme}-${name}.png`, animations: 'disabled' });
      };
      const on = (name: string) => `${name}, ${scheme}, ${device}`;
      const open = async (path: string) => {
        await page.goto(url + path);
        await waitForAsync(page, async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          return useStore.getState().allSessions.length > 0 && !!useStore.getState().config;
        });
        // Agents in the panes and other windows, also after the server's next update.
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { allSessions, config } = useStore.getState();
          const status = (agent: string, state: string, message: string | null = null) => ({
            agent,
            state,
            message,
            background: null,
          });
          const all = structuredClone(allSessions);
          const windows = all.find((s: SessionSnapshot) => s.name === 'acme-api').windows;
          Object.assign(windows[0].panes[0].agent_status, status('claude', 'working'));
          Object.assign(windows[0].panes[1].agent_status, status('codex', 'blocked', 'Run the migration?'));
          Object.assign(windows[1].panes[0].agent_status, status('claude', 'done'));
          Object.assign(windows[2].panes[0].agent_status, status('claude', 'waiting'));
          windows[3].panes[0].unread = { level: 'error', body: 'Build failed', neutral: false };
          const keep = () => {
            if (useStore.getState().allSessions !== all) useStore.setState({ allSessions: all });
          };
          useStore.setState({ allSessions: all, config: { ...config, team_url: 'https://oodi.example.com' } });
          useStore.subscribe(keep);
        });
        await settled(page);
      };
      const rail = page.locator('nav.btm-side-nav');
      const menu = page.getByRole('menu');
      const close = async () => {
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
      };

      await step(on('a window'), async () => {
        await open('/s/acme-api/w/server');
        await shot('window');
        const corners = page.locator('[data-pane-id]:visible > .\\@container');
        for (const corner of await corners.all()) await checkContrast(corner, on('pane corner'));
        if (device === 'phone') return;
        const bar = page.getByRole('toolbar', { name: 'Terminal controls' });
        await checkContrast(drawer ? bar : page.locator('[data-location-bar]'), on('bar'));
        if (touch) {
          const keys = page.getByRole('group', { name: 'Terminal keys' });
          await checkContrast(keys, on('keys'));
          const locationBar = page.locator('[data-location-bar]');
          assert.deepEqual(await touchMisses(locationBar.locator('[data-dot-part]:is(a, button)')), [], on('bar'));
          assert.deepEqual(await touchMisses(keys.locator('button')), [], on('keys'));
          const scrollsDown = await keys
            .locator('div')
            .evaluateAll((all) => all.filter((el) => el.scrollHeight > el.clientHeight).length);
          assert.equal(scrollsDown, 0, 'the keys move only sideways');
        }
        // One tab stop, which arrows move, and Enter opens.
        const tabs = page.getByRole('group', { name: 'Windows' }).getByRole('button');
        await tabs.first().focus();
        await page.keyboard.press('ArrowRight');
        assert(await hasFocus(tabs.nth(1)));
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        assert(await hasFocus(tabs.last()), 'it goes around');
        await page.keyboard.press('Home');
        assert(await hasFocus(tabs.first()));
        assert.deepEqual(
          await tabs.evaluateAll((all) => all.map((tab) => (tab as HTMLElement).tabIndex)),
          [0, -1, -1, -1],
        );
      });
      if (device === 'desktop' || device === 'tablet')
        await step(on('navigation keeps the terminals'), async () => {
          const sockets = () => page.evaluate(() => (window as any).paneSockets as string[]);
          const before = await sockets();
          assert(before.length > 0);
          const existing = before.map((entry) => entry.split(' ')[1]);
          const terminals = page.locator('[data-pane-terminal]');
          await terminals.evaluateAll((all) => all.forEach((el) => el.setAttribute('data-before', '')));
          const count = await terminals.count();
          await press(page.getByRole('button', { name: 'Expand sidebar' }));
          // The touch one is a phone then.
          await page.setViewportSize(DEVICES[touch ? 'phone' : 'narrow'].viewport);
          await rail.waitFor({ state: 'detached' });
          await settled(page);
          await page.setViewportSize(options.viewport);
          await press(page.getByRole('button', { name: 'Collapse sidebar' }));
          await settled(page);
          const after = (await sockets()).slice(before.length);
          assert.deepEqual(
            after.filter((entry) => existing.includes(entry.split(' ')[1])),
            [],
            'sockets kept',
          );
          assert(count > 0);
          assert.equal(await page.locator('[data-pane-terminal][data-before]').count(), count);
        });
      // Phones have neither. phone-frame-browser-test.ts has their places.
      if (device !== 'phone')
        await step(on('navigation'), async () => {
          if (drawer) {
            const opener = page
              .getByRole('toolbar', { name: 'Terminal controls' })
              .getByRole('button', { name: 'acme-api' });
            await opener.click();
            await shot('nav');
            const dialog = page.getByRole('dialog', { name: 'Navigation' });
            await checkContrast(dialog, on('drawer'));
            await page.keyboard.press('Escape');
            await dialog.waitFor({ state: 'hidden' });
            await poll(() => hasFocus(opener));
            await opener.click();
            await dialog.waitFor();
            await page.setViewportSize(DEVICES.desktop.viewport);
            await rail.waitFor();
            await page.setViewportSize(options.viewport);
            await opener.waitFor();
            await settled(page);
            assert.equal(await dialog.count(), 0, 'a wide window closes the drawer');
            return;
          }
          await checkContrast(rail, on('rail'));
          if (touch) assert.deepEqual(await touchMisses(rail.locator('a, button')), [], on('rail'));
          await press(page.getByRole('button', { name: 'Expand sidebar' }));
          await page.getByRole('button', { name: 'Collapse sidebar' }).waitFor();
          await shot('nav');
          await checkContrast(rail, on('sidebar'));
          if (touch) {
            assert.deepEqual(await touchMisses(rail.locator('a, button')), [], on('sidebar'));
            await page.setViewportSize({ width: 1024, height: 700 });
            await settled(page);
            assert.deepEqual(await touchMisses(rail.locator('a, button')), [], on('short sidebar'));
            await page.setViewportSize(options.viewport);
          }
          await press(page.locator('[data-account-menu]'));
          await page.getByRole('menuitem', { name: 'Members' }).waitFor();
          await shot('account');
          await checkContrast(menu, on('account'));
          await close();
          await press(page.getByRole('button', { name: 'Collapse sidebar' }));
          await press(page.locator('[data-nav-recent]'));
          await menu.waitFor();
          await shot('recent-menu');
          await checkContrast(menu, on('recent menu'));
          await close();
          await press(page.locator('[data-session-menu]'));
          await menu.waitFor();
          await poll(() => hasFocus(page.getByRole('textbox', { name: 'Filter sessions' })));
          await shot('session-menu');
          await checkContrast(menu, on('session menu'));
          await close();
        });
      if (device !== 'phone')
        await step(on('recent windows'), async () => {
          await page.evaluate(async () => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            useStore.getState().navigateFn('/recent-windows');
          });
          const recent = page.locator('[data-recent-windows]');
          // Each window's terminals, once they show their prompts.
          await waitForAsync(page, () => {
            const tiles = [...document.querySelectorAll('[data-recent-windows] [data-recent-window]')];
            const shown = (tile: Element) =>
              [...tile.querySelectorAll('.term-row')].some((row) => row.textContent?.trim());
            return tiles.length > 1 && tiles.every(shown);
          });
          // The split window keeps both previews visible and dims only the inactive one.
          const split = recent.locator('[data-recent-window]:has([data-dimmed])');
          const opacities = await split.locator('[data-thumbnail-pane]').evaluateAll((panes) =>
            panes.map((pane) => getComputedStyle(pane).opacity).sort(),
          );
          assert.deepEqual(opacities, ['0.6', '1'], on('split preview'));
          await shot('recent-windows');
          // Not the thumbnails, whose inactive panes are dimmed.
          for (const title of await recent.locator('*:has(+ [data-recent-window])').all())
            await checkContrast(title, on('recent window'));
          await checkContrast(page.locator('[data-pages-view] > footer'), on('recent windows'));
          await page.keyboard.press('Escape');
          await recent.waitFor({ state: 'detached' });
        });
      await step(on('notifications'), async () => {
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { showNotification } = await import('/src/lib/notifications.ts' as string);
          const pane = [...useStore.getState().terminals.keys()][0];
          const shared = { persistent: true };
          showNotification({ ...shared, message: 'Session renamed', level: 'info' });
          showNotification({
            ...shared,
            message: 'Build passed',
            level: 'success',
            body: 'https://ci.example.com/runs/42',
          });
          showNotification({
            ...shared,
            message: 'Codex needs you',
            level: 'attention',
            body: 'Run the migration?',
            paneId: pane,
          });
          showNotification({
            ...shared,
            message: "Can't reach the server",
            level: 'error',
            body: 'connection refused',
          });
        });
        const toasts = page.getByRole('region', { name: 'Notifications' });
        await toasts.locator('[data-toast-id]').first().waitFor();
        await shot('toasts');
        await checkContrast(toasts, on('toasts'));
        const all = toasts.locator('[data-btm-dismiss-all]');
        if (touch) assert.deepEqual(await touchMisses(all), []);
        await press(all);
        await toasts.waitFor({ state: 'hidden' });
      });
      await step(on('banners'), async () => {
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { config } = useStore.getState();
          useStore.setState({
            config: {
              ...config,
              state_errors: ["Can't save sessions: disk full"],
              automation_pause: { restored_at: 1_760_000_000, backup_at: 1_759_990_000 },
            },
          });
        });
        await shot('banners');
        for (const status of ['warning', 'error'])
          await checkContrast(page.locator(`[data-status="${status}"]`), on(`${status} banner`));
      });
      await step(on('a page'), async () => {
        await open('/epics');
        await shot('page');
      });
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
