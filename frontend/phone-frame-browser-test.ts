/**
 * The phone's frame: one place at a time, with its name at the top and Back below.
 * `OODI_FRAME_SCREENSHOTS` saves each place at that path prefix.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page, type WebSocketRoute } from 'playwright';
import {
  checkContrast,
  command,
  engines,
  launchBrowser,
  poll,
  schemes,
  setColorScheme,
  settingsSection,
  settled,
  signIn,
  step,
  touchMisses,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const shots = process.env.OODI_FRAME_SCREENSHOTS;
const headers = { Authorization: `Bearer ${process.env.OODI_AUTH_TOKEN}`, 'Content-Type': 'application/json' };
const post = async <T>(route: string, body: object): Promise<T> => {
  const response = await fetch(`${url}/api${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await response.text();
  assert(response.ok, `${route}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
};
const get = async <T>(route: string) => (await (await fetch(`${url}/api${route}`, { headers })).json()) as T;

const PORTRAIT = { width: 390, height: 844 };
const SMALL = { width: 320, height: 568 };
const SIDEWAYS = { width: 844, height: 390 };
const SIZES = [PORTRAIT, SMALL, SIDEWAYS];

const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-phone-frame-')));
const repo = path.join(temp, 'web');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args]);
git('init', '-q', '-b', 'main');
writeFileSync(path.join(repo, 'README.md'), '# Web\n');
git('add', '.');
git('commit', '-qm', 'Initial');

const EPIC = 'Rebuild the settings on the new design system, page by page';
const TASK = 'Move the notification settings to the new form fields without losing what people typed';

const bar = (page: Page) => page.locator('[data-screen-bar]:visible');
const place = (page: Page) => page.locator('[data-place]:visible');
const title = (page: Page) => page.locator('[data-place-title]:visible');
const back = (page: Page) => bar(page).getByRole('button', { name: /^Back to / });
const type = (page: Page) => bar(page).getByRole('button', { name: 'Type', exact: true });
const keys = (page: Page) => page.getByRole('toolbar', { name: 'Terminal keys' });
const at = async (page: Page, pathname: string) => {
  await poll(() => new URL(page.url()).pathname + new URL(page.url()).search === pathname, {
    message: () => `at ${page.url()}, not ${pathname}`,
  });
  await settled(page);
};
const sortWindows = (phone: Page, window_sort: string) =>
  phone.evaluate(async (window_sort) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.setState({ config: { ...useStore.getState().config, window_sort } });
  }, window_sort);
const typing = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[data-pane-terminal]'));

function paneConnections(phone: Page) {
  const sockets: string[] = [];
  phone.on('websocket', (socket) => {
    const id = new URL(socket.url()).pathname.match(/^\/ws\/pane\/(.+)/)?.[1];
    if (id) sockets.push(id);
  });
  return sockets;
}

async function delayReplies(phone: Page) {
  let held: Promise<void> | undefined;
  await phone.routeWebSocket(/\/ws\/control/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage(async (message) => {
      if (held) await held;
      socket.send(message);
    });
  });
  return () => {
    const gate = Promise.withResolvers<void>();
    held = gate.promise;
    return () => {
      held = undefined;
      gate.resolve();
    };
  };
}

/** As a notification's press does. */
const goToPane = (page: Page, pane: string) =>
  page.evaluate(async (pane) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateToPane(pane);
  }, pane);

/** Every word of the place and the bar shows, and every control takes a press 44px wide and high. */
async function checkFrame(page: Page, where: string) {
  await settled(page);
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    const boxes = [...document.querySelectorAll('[data-place], [data-screen-bar]')].filter((el) =>
      el.checkVisibility(),
    );
    if (boxes.length !== 2) out.push(`${boxes.length} parts`);
    for (const box of boxes) {
      const edge = box.getBoundingClientRect();
      if (edge.left < 0 || edge.right > innerWidth || edge.bottom > innerHeight + 0.5) out.push('off the screen');
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        // A label for screen readers.
        if (!node.textContent?.trim() || node.parentElement!.closest('.sr-only')) continue;
        // The window strip scrolls to its current button. Other windows can be offscreen.
        if (node.parentElement!.closest('[data-tab-value]:not([aria-current])')) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const text = range.getBoundingClientRect();
        if (!text.width) continue;
        for (let el = node.parentElement; el && el !== box.parentElement; el = el.parentElement) {
          const { left, right, top, bottom } = el.getBoundingClientRect();
          const { overflowX, overflowY } = getComputedStyle(el);
          if (overflowX !== 'visible' && (text.left < left - 1 || text.right > right + 1))
            out.push(`cut off: ${node.textContent}`);
          if (overflowY === 'hidden' && (text.top < top - 1 || text.bottom > bottom + 1))
            out.push(`cut off below: ${node.textContent}`);
        }
      }
    }
    if (document.documentElement.scrollWidth > innerWidth) out.push('scrolls sideways');
    return out;
  });
  assert.deepEqual(problems, [], where);
  for (const controls of [place(page), bar(page)])
    assert.deepEqual(await touchMisses(controls.getByRole('button'), { wide: true }), [], where);
  for (const box of await bar(page)
    .getByRole('button')
    .evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON())))
    assert(box.width >= 44 && box.height >= 44, `${where}: ${box.width}×${box.height}`);
}

const browsers: Browser[] = [];
try {
  mkdirSync(process.env.OODI_TEST_AGENTS!, { recursive: true });
  writeFileSync(path.join(process.env.OODI_TEST_AGENTS!, 'hold-implementer'), '');
  const homelab = await post<{ id: string; pane_id: string }>('/sessions', { name: 'homelab' });
  await post(`/panes/${homelab.pane_id}/split`, { direction: 'right' });
  await post(`/sessions/${homelab.id}/windows`, { name: 'logs', select: false });
  const { id: epic } = await post<{ id: number }>('/epics', { title: EPIC, repo });
  const agent = { cli: 'claude', model: null, effort: null };
  const task = (title: string, more: object) =>
    post<{ id: number }>('/tasks', { title, body: 'What to do.', repo, implementer: agent, ...more });
  const { id: running } = await task(TASK, { epic });
  for (let i = 1; i <= 14; i++) await task(`Draft ${i} of the pages after it`, { epic, draft: true });
  await poll(async () => (await get<{ implementer_pane: string | null }>(`/tasks/${running}`)).implementer_pane, {
    timeout: 60_000,
    message: 'the task never started',
  });
  type Session = { id: string; name: string; windows: { id: string; name: string; panes: { id: string; chat: unknown }[] }[] };
  const pane = (await get<{ implementer_pane: string }>(`/tasks/${running}`)).implementer_pane;

  for (const engine of engines) {
    const name = engine.name();
    const browser = await launchBrowser(engine);
    browsers.push(browser);
    const open = async (context: BrowserContext, route: string) => {
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on('pageerror', (error) => errors.push(error.message));
      if ((await context.cookies()).length) await page.goto(url + route);
      else await signIn(page, url + route);
      await waitForAsync(page, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { allSessions, tasksLoaded, epicsLoaded } = useStore.getState();
        return allSessions.length > 0 && tasksLoaded && epicsLoaded;
      });
      await settled(page);
      return page;
    };
    const errors: string[] = [];
    const context = await browser.newContext({ viewport: PORTRAIT, hasTouch: true, isMobile: true });
    const page = await open(context, '/');
    const windowOf = (pane: string) =>
      page.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        for (const session of useStore.getState().allSessions as Session[])
          for (const window of session.windows)
            if (window.panes.some((item) => item.id === pane))
              return `/s/${encodeURIComponent(session.name)}/w/${encodeURIComponent(window.name)}`;
        throw new Error(`no window has ${pane}`);
      }, pane);
    await waitForAsync(
      page,
      async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return (useStore.getState().allSessions as Session[]).some((session) =>
          session.windows.some((window) => window.panes.some((item) => item.id === pane && item.chat)),
        );
      },
      pane,
    );
    const taskWindow = await windowOf(pane);
    const names = await page.evaluate(async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      for (const session of useStore.getState().allSessions)
        for (const window of session.windows)
          if (window.panes.some((item: { id: string }) => item.id === pane))
            return {
              session: { id: session.id as string, name: session.name as string },
              window: { id: window.id as string, name: window.name as string },
            };
      throw new Error(`no window has ${pane}`);
    }, pane);
    const rename = async (session: string, window: string) => {
      await post(`/sessions/${names.session.id}/rename`, { name: session });
      await post(`/windows/${names.window.id}/rename`, { name: window });
    };
    const plainWindow = await windowOf(homelab.pane_id);

    await step(`${name}: every place says where it is, uncut, at each size and in both schemes`, async () => {
      for (const scheme of schemes) {
        await setColorScheme(page, scheme);
        for (const [route, what] of [
          ['/', 'now'],
          ['/more', 'more'],
          ['/find', 'find'],
          ['/terminals', 'terminals'],
          ['/usage', 'usage'],
          ['/live', 'live'],
          [`/epics/${epic}`, 'epic'],
          [`/epics/${epic}?docs`, 'docs'],
          [`/epics/${epic}?doc=index.md`, 'doc'],
          [`/tasks/${running}`, 'task'],
          [`/tasks/${running}?changes`, 'changes'],
          [`/tasks/${running}?report`, 'report'],
          [taskWindow, 'chat'],
          [`${taskWindow}?terminal`, 'terminal'],
          [plainWindow, 'session'],
        ] as const) {
          if (what === 'chat') {
            await goToPane(page, pane);
            await page.locator(`[data-chat-pane="${pane}"] [data-screen-bar]`).waitFor();
          } else {
            await page.evaluate(async (route) => {
              const { useStore } = await import('/src/state/store.tsx' as string);
              useStore.getState().navigateFn(route);
            }, route);
          }
          await at(page, route);
          // The chat's Go to stays mounted when the terminal replaces it.
          if (what === 'terminal') await type(page).waitFor();
          if (scheme === schemes[0] && ['docs', 'doc', 'changes', 'report', 'terminal'].includes(what)) {
            await bar(page).getByRole('button', { name: 'Go to', exact: true }).tap();
            const sheet = page.getByRole('dialog', { name: 'Go to' });
            const above = sheet.getByRole('list', { name: 'Above this' });
            const parent = what.startsWith('doc') ? EPIC : TASK;
            await above.getByRole('button', { name: new RegExp(parent) }).waitFor();
            if (what === 'doc') await above.getByRole('button', { name: 'Docs' }).waitFor();
            await sheet.getByRole('button', { name: 'Close', exact: true }).tap();
          }
          for (const size of SIZES) {
            await page.setViewportSize(size);
            await checkFrame(page, `${what} at ${size.width}px, ${scheme}`);
            if (what === 'chat' || what === 'terminal')
              assert.equal(await place(page).getByRole('group', { name: /^Windows of / }).count(), 0);
            await checkContrast(place(page), `${what}, ${scheme}`);
            await checkContrast(bar(page), `${what}, ${scheme}`);
            if (shots && ['terminal', 'session'].includes(what))
              await page.locator('[data-pane-terminal]:visible').getByText('$').first().waitFor();
            if (shots) await page.screenshot({ path: `${shots}${what}-${name}-${size.width}-${scheme}.png` });
            if (shots && what === 'now') {
              await place(page).getByRole('button', { name: 'New', exact: true }).tap();
              await page.getByRole('menu', { name: 'New' }).waitFor();
              await settled(page);
              await page.screenshot({ path: `${shots}new-${name}-${size.width}-${scheme}.png` });
              await page.keyboard.press('Escape');
              await page.getByRole('menu', { name: 'New' }).waitFor({ state: 'hidden' });
            }
          }
          await page.setViewportSize(PORTRAIT);
        }
      }
    });
    await page.close();
    assert.deepEqual(errors, []);

    const goTo = (page: Page) => bar(page).getByRole('button', { name: 'Go to', exact: true });
    const focused = (target: Locator) => poll(() => target.evaluate((el) => document.activeElement === el));
    await step(`${name}: Go to names the places above, beside and recent, and Back retraces each choice`, async () => {
      const phone = await open(context, '/more');
      // A separate document below the app makes leaving the root observable.
      await phone.goto(url + '/tasks');
      await phone.setViewportSize(SMALL);
      const sheet = phone.getByRole('dialog', { name: 'Go to' });
      const list = (name: string) => sheet.getByRole('list', { name });
      const above = list('Above this');
      const beside = list('Also in this epic');
      const index = () => phone.evaluate(() => history.state.idx);
      const tabs = sheet.getByRole('navigation', { name: 'Pages' });
      const show = async (trigger = goTo(phone)) => {
        assert.equal(await trigger.getAttribute('aria-haspopup'), 'dialog');
        await trigger.tap();
        await focused(sheet.getByRole('heading', { name: 'Go to' }));
        await settled(phone);
        await tabs.getByRole('button', { name: 'Work' }).waitFor();
        assert.equal(await tabs.evaluate((el) => getComputedStyle(el).borderTopWidth), '1px');
        assert.equal(await tabs.locator('[aria-current]').count(), 0);
        const box = (await sheet.boundingBox())!;
        const { width, height } = phone.viewportSize()!;
        assert(box.x >= 0 && box.x + box.width <= width && box.y > 0 && Math.abs(box.y + box.height - height) < 1);
      };
      const workTask = phone
        .locator(`[data-phone-task="${running}"]`)
        .getByRole('button', { name: /Move the notification/ });
      await workTask.tap();
      await at(phone, `/tasks/${running}`);
      await show();
      await above.getByRole('button', { name: new RegExp(EPIC) }).waitFor();
      assert.equal(await beside.getByRole('button').count(), 4);
      await sheet.getByRole('button', { name: 'Close', exact: true }).tap();
      await focused(goTo(phone));
      await bar(phone).getByRole('button', { name: 'Message agent' }).tap();
      await at(phone, taskWindow);
      await show();
      assert.equal(await above.getByRole('button').count(), 2);
      await above.getByRole('button', { name: new RegExp(TASK) }).waitFor();
      assert.equal(await beside.getByRole('button').count(), 4);
      assert.equal(await sheet.getByRole('button', { name: /Move the notification/ }).count(), 1);
      assert.deepEqual(await touchMisses(sheet.getByRole('button'), { wide: true }), []);
      await waitForAsync(phone, (id) => JSON.parse(localStorage.getItem('oodi-recent') ?? '[]')[0]?.id === id, running);
      await above.getByRole('button', { name: new RegExp(EPIC) }).tap();
      await at(phone, `/epics/${epic}`);
      await focused(title(phone));
      await show();
      await list('Recent').getByRole('button', { name: new RegExp(TASK) }).waitFor();
      await phone.keyboard.press('Escape');
      await focused(goTo(phone));
      await back(phone).tap();
      await at(phone, taskWindow);
      const windowName = place(phone).getByRole('button', { name: /Chat with Claude Code.*Go to another place/ });
      await show(windowName);
      await phone.keyboard.press('Escape');
      await focused(windowName);
      await show();
      await beside.getByRole('button', { name: /Draft 1 of/ }).tap();
      await at(phone, `/tasks/${running + 1}`);
      await focused(title(phone));
      await phone.goBack();
      await at(phone, taskWindow);
      await show();
      await tabs.getByRole('button', { name: 'Find' }).tap();
      await at(phone, '/find');
      assert.equal(await index(), 0);
      const field = phone.getByRole('textbox', { name: 'Find by number, title, or name' });
      await field.fill('Move the notification');
      await workTask.tap();
      await at(phone, `/tasks/${running}`);
      await show();
      await tabs.getByRole('button', { name: 'Work' }).tap();
      await at(phone, '/tasks');
      await focused(title(phone));
      assert.equal(await index(), 0);
      await bar(phone).getByRole('button', { name: 'Find' }).tap();
      await at(phone, '/find');
      assert.equal(await field.inputValue(), 'Move the notification');
      await workTask.tap();
      await at(phone, `/tasks/${running}`);
      await back(phone).tap();
      await at(phone, '/find');
      assert.equal(await index(), 0);
      await workTask.tap();
      await at(phone, `/tasks/${running}`);
      await show();
      await tabs.getByRole('button', { name: 'Agents' }).tap();
      await at(phone, '/live');
      await focused(title(phone));
      assert.equal(await bar(phone).getByRole('button', { name: 'Agents' }).getAttribute('aria-current'), 'page');
      assert.equal(await index(), 0);
      await phone.goBack();
      await phone.waitForURL(url + '/more');
      await phone.close();
    });

    await step(`${name}: Go to follows a removed window and replaces a window only in its own session`, async () => {
      const extra = await post<{ pane: { window_id: string } }>(`/sessions/${homelab.id}/windows`, {
        name: 'temporary',
        select: false,
      });
      const phone = await open(context, plainWindow);
      const sheet = phone.getByRole('dialog', { name: 'Go to' });
      const beside = sheet.getByRole('list', { name: 'Also in homelab' });
      await goTo(phone).tap();
      const gone = beside.getByRole('button', { name: /window temporary/ });
      await gone.focus();
      const removed = await fetch(`${url}/api/windows/${extra.pane.window_id}`, { method: 'DELETE', headers });
      assert(removed.ok, await removed.text());
      await gone.waitFor({ state: 'detached' });
      await poll(() => sheet.evaluate((el) => el.contains(document.activeElement)));
      await beside.getByRole('button', { name: /window logs/ }).tap();
      await at(phone, '/s/homelab/w/logs');
      await focused(title(phone));
      assert.equal(await back(phone).getAttribute('aria-label'), 'Back to Now');
      await waitForAsync(phone, async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const session = (useStore.getState().allSessions as Session[]).find((s) => s.name === 'homelab')!;
        const logs = session.windows.find((win) => win.name === 'logs')!;
        return JSON.parse(localStorage.getItem('oodi-recent') ?? '[]')[0]?.id === logs.id;
      });
      await back(phone).tap();
      await at(phone, '/');
      await goToPane(phone, pane);
      await at(phone, taskWindow);
      await goTo(phone).tap();
      await sheet.getByRole('list', { name: 'Recent' }).getByRole('button', { name: /window logs/ }).tap();
      await at(phone, '/s/homelab/w/logs');
      await back(phone).tap();
      await at(phone, taskWindow);
      await phone.close();
    });

    await step(`${name}: Go to stays with a renamed window and only appears on the phone`, async () => {
      const extra = await post<{ pane: { window_id: string } }>(`/sessions/${homelab.id}/windows`, {
        name: 'temporary',
        select: false,
      });
      const phone = await open(context, '/s/homelab/w/temporary');
      const sheet = phone.getByRole('dialog', { name: 'Go to' });
      const logs = sheet.getByRole('button', { name: /window logs/ });
      const windowName = 'a-rather-long-name';
      const renamed = `/s/homelab/w/${windowName}`;
      await goTo(phone).tap();
      await logs.focus();
      await post(`/windows/${extra.pane.window_id}/rename`, { name: 'renaming' });
      await at(phone, '/s/homelab/w/renaming');
      await focused(logs);
      await logs.hover();
      await phone.mouse.down();
      await post(`/windows/${extra.pane.window_id}/rename`, { name: windowName });
      await at(phone, renamed);
      await phone.mouse.up();
      await at(phone, '/s/homelab/w/logs');
      await goTo(phone).tap();
      await sheet.getByRole('button', { name: new RegExp(`window ${windowName}`) }).tap();
      await at(phone, renamed);
      assert.equal(await back(phone).getAttribute('aria-label'), 'Back to Now');
      await goTo(phone).tap();
      await sheet.waitFor();
      await phone.setViewportSize({ width: 1000, height: 900 });
      await sheet.waitFor({ state: 'hidden' });
      await phone.setViewportSize(PORTRAIT);
      await sheet.waitFor();
      const docs = `/epics/${epic}?docs`;
      await phone.evaluate(async (path) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateFn(path);
      }, docs);
      await at(phone, docs);
      await sheet.waitFor({ state: 'hidden' });
      for (const size of [PORTRAIT, SMALL]) {
        await phone.setViewportSize(size);
        await checkFrame(phone, `Docs from a long window name at ${size.width}px`);
        await back(phone).getByText(windowName, { exact: true }).waitFor();
      }
      await goTo(phone).tap();
      await phone.goBack();
      await at(phone, renamed);
      await sheet.waitFor({ state: 'hidden' });
      await goTo(phone).tap();
      await sheet.waitFor();
      await command(phone, { type: 'switch_window', session_id: homelab.id, index: 0 });
      await at(phone, plainWindow);
      await sheet.waitFor({ state: 'hidden' });
      await phone.close();
      const removed = await fetch(`${url}/api/windows/${extra.pane.window_id}`, { method: 'DELETE', headers });
      assert(removed.ok, await removed.text());
    });

    await step(`${name}: a long Back destination leaves room for the task and its action`, async () => {
      const windowName = 'W'.repeat(110);
      const extra = await post<{ pane: { window_id: string } }>(`/sessions/${homelab.id}/windows`, {
        name: windowName,
        select: false,
      });
      const path = `/s/homelab/w/${windowName}`;
      const phone = await open(context, path);
      await phone.evaluate(async (id) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateFn(`/tasks/${id}`);
      }, running);
      await at(phone, `/tasks/${running}`);
      for (const size of [SMALL, PORTRAIT]) {
        await phone.setViewportSize(size);
        await checkFrame(phone, `Long Back label at ${size.width}px`);
        assert.equal(await back(phone).getAttribute('aria-label'), `Back to ${windowName}`);
        assert((await bar(phone).boundingBox())!.height < 80);
        await bar(phone).getByRole('button', { name: 'Message agent' }).waitFor();
      }
      await back(phone).tap();
      await at(phone, path);
      await phone.close();
      const removed = await fetch(`${url}/api/windows/${extra.pane.window_id}`, { method: 'DELETE', headers });
      assert(removed.ok, await removed.text());
    });

    await step(`${name}: the strip keeps desktop numbers and accepts a correction before the reply`, async () => {
      // The session's first shell, its task window, then another plain window.
      const extra = await post<{ pane: { window_id: string } }>(`/sessions/${names.session.id}/windows`, {
        name: 'archive',
      });
      const phone = await context.newPage();
      phone.on('pageerror', (error) => errors.push(error.message));
      const pause = await delayReplies(phone);
      const base = `/s/${encodeURIComponent(names.session.name)}/w/`;
      await phone.goto(url + base + 'archive');
      const strip = place(phone).getByRole('group', { name: `Windows of ${names.session.name}` });
      const tabs = strip.getByRole('button');
      const archive = strip.getByRole('button', { name: '2 archive' });
      await archive.waitFor();
      await settled(phone);
      assert.equal(await tabs.count(), 2);
      assert.match(await tabs.first().innerText(), /^0 /);
      const shell = (await tabs.first().innerText()).slice(2);
      const release = pause();
      await tabs.first().tap();
      await phone.waitForURL(url + base + encodeURIComponent(shell));
      assert.equal(await tabs.first().getAttribute('aria-current'), 'true');
      await archive.tap();
      await phone.waitForURL(url + base + 'archive');
      release();
      await settled(phone);
      assert.equal(await archive.getAttribute('aria-current'), 'true');
      await title(phone).getByText(/window archive$/).waitFor();

      await sortWindows(phone, 'alphabetical');
      await strip.getByRole('button', { name: '0 archive' }).waitFor();
      assert.equal(await tabs.first().innerText(), '0 archive');
      await sortWindows(phone, 'mru');
      await tabs.last().tap();
      await at(phone, base + encodeURIComponent(shell));
      await poll(async () => (await tabs.first().innerText()) === `0 ${shell}`);
      await phone.close();
      const removed = await fetch(`${url}/api/windows/${extra.pane.window_id}`, { method: 'DELETE', headers });
      assert(removed.ok);
    });

    await step(`${name}: only the last pane chosen in Terminals opens on a slow connection`, async () => {
      const other = await post<{ id: string; pane_id: string }>('/sessions', { name: 'other', window_name: 'tests' });
      await post(`/panes/${other.pane_id}/split`, { direction: 'right', select: false });
      const phone = await context.newPage();
      const sockets = paneConnections(phone);
      const pause = await delayReplies(phone);
      await phone.goto(url + '/terminals');
      const first = phone.getByRole('list', { name: 'homelab' }).getByRole('button', { name: /^2 panes in / });
      await first.waitFor();
      await settled(phone);
      const release = pause();
      for (const trigger of [first, phone.getByRole('button', { name: '2 panes in tests' })]) {
        await trigger.tap();
        await phone.getByRole('menuitem', { name: /^Pane 0/ }).tap();
      }
      release();
      await at(phone, '/s/other/w/tests');
      await poll(() => sockets.length > 0);
      assert.deepEqual(sockets, [other.pane_id]);
      await phone.close();
      const removed = await fetch(`${url}/api/sessions/${other.id}`, { method: 'DELETE', headers });
      assert(removed.ok);
    });

    await step(`${name}: choose a split from Terminals, then follow changes on another client`, async () => {
      const lab = await post<{ id: string; pane_id: string }>('/sessions', { name: 'studio', window_name: 'build' });
      const split = async (pane: string, direction: string) =>
        (await post<{ pane_id: string }>(`/panes/${pane}/split`, { direction, select: false })).pane_id;
      const left = await split(lab.pane_id, 'left');
      const top = await split(lab.pane_id, 'up');
      const desktop = await browser.newPage({ viewport: { width: 1920, height: 900 } });
      await signIn(desktop, url + '/s/studio/w/build');
      const select = (pane_id: string) => command(desktop, { type: 'select_pane', session_id: lab.id, pane_id });
      const switchTo = (index: number) => command(desktop, { type: 'switch_window', session_id: lab.id, index });
      const visible = (id: string) => `[data-pane-id="${id}"]:visible`;
      await desktop.locator(visible(left)).waitFor();
      await command(desktop, { type: 'zoom_pane', session_id: lab.id, pane_id: lab.pane_id });
      await desktop.locator(visible(top)).waitFor({ state: 'hidden' });
      const phone = await open(context, '/terminals');
      const sockets = paneConnections(phone);
      const map = phone.getByRole('menu', { name: 'Panes in build' });
      const items = map.getByRole('menuitem');
      const item = (number: number) => map.getByRole('menuitem', { name: new RegExp(`^Pane ${number}\\b`) });
      const current = async (number: number) => poll(async () => (await item(number).getAttribute('aria-current')) === 'true');
      const header = (number: number, total = 3) =>
        place(phone).getByRole('button', { name: `Pane ${number} of ${total}. Show the panes` });
      const strip = place(phone).getByRole('group', { name: 'Windows of studio' });
      await phone.getByRole('button', { name: '3 panes in build' }).tap();
      // The last in layout order is the first created and zoomed on the computer.
      await current(2);
      // The sheet takes focus before the menu can take arrow keys.
      await map.and(phone.locator(':focus-within')).waitFor();
      await phone.keyboard.press('ArrowDown');
      const focusedItem = items.and(phone.locator(':focus-visible'));
      await focusedItem.waitFor();
      assert.equal(await focusedItem.evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
      for (const size of SIZES) {
        await phone.setViewportSize(size);
        await settled(phone);
        assert.deepEqual(await touchMisses(items, { wide: true }), []);
        const [a, b, c] = await items.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON()));
        assert(a.x < b.x && b.x === c.x && b.y < c.y);
        assert(Math.abs(a.height - b.height - c.height) < 1);
        assert(Math.abs(a.width - b.width) < 1);
        const sheet = (await map.boundingBox())!;
        assert(a.width + b.width >= sheet.width - 26, `split uses the sheet at ${size.width}px`);
        if (shots) for (const scheme of schemes) {
          await setColorScheme(phone, scheme);
          await phone.screenshot({ path: `${shots}map-${name}-${size.width}-${scheme}.png` });
        }
      }
      assert.deepEqual(sockets, []);
      await item(1).tap();
      await at(phone, '/s/studio/w/build');
      await header(2).waitFor();
      await phone.locator(visible(top)).waitFor();
      await desktop.locator(visible(top)).waitFor();
      await poll(() => sockets.length > 0);
      assert.deepEqual(sockets, [top]);
      assert.equal(await strip.count(), 0);
      const grid = () => desktop.evaluate(async (id) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const term = useStore.getState().terminals.get(id);
        return [term?.cols, term?.rows];
      }, top);
      await poll(async () => (await grid())[0] > 60);
      const size = await grid();
      await header(2).tap();
      await current(1);
      await select(left);
      await current(0);
      await phone.setViewportSize(SMALL);
      await settled(phone);
      await item(1).tap();
      await header(2).waitFor();
      await settled(desktop);
      assert.deepEqual(await grid(), size);
      assert(!sockets.includes(lab.pane_id), 'the covered pane never connected');
      await header(2).tap();
      await current(1);
      const closed = await fetch(`${url}/api/panes/${left}`, { method: 'DELETE', headers });
      assert(closed.ok, await closed.text());
      await poll(async () => (await items.count()) === 2);
      await current(0);
      await item(1).tap();
      await phone.locator(visible(lab.pane_id)).waitFor();
      await header(2, 2).waitFor();

      // Even a deep split has a full touch target per pane.
      for (let i = 0; i < 5; i++) await split(top, 'right');
      await header(7, 7).tap();
      await map.getByText('Panes in this window').waitFor();
      await settled(phone);
      assert.equal(await items.count(), 7);
      assert.deepEqual(await touchMisses(items, { wide: true }), []);
      await item(0).tap();
      await phone.locator(visible(top)).waitFor();
      for (let i = 1; i <= 9; i++) await post(`/sessions/${lab.id}/windows`, { name: `logs-${i}`, select: false });
      await strip.waitFor();
      await header(1, 7).tap();
      await current(0);
      await switchTo(9);
      await at(phone, '/s/studio/w/logs-9');
      await map.waitFor({ state: 'hidden' });
      const tab = (i: number) => strip.getByRole('button', { name: `${i} logs-${i}`, exact: true });
      const revealed = async (button: Locator) => {
        await poll(() => button.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const viewport = el.closest('[role="group"]')!.getBoundingClientRect();
          return el.ariaCurrent === 'true' && box.left >= viewport.left && box.right <= viewport.right + 1 &&
            box.width >= 44 && box.height >= 44 && document.documentElement.scrollWidth <= innerWidth;
        }));
      };
      await revealed(tab(9));
      for (const i of [8, 7, 6]) {
        await tab(i).tap();
        await at(phone, `/s/studio/w/logs-${i}`);
        await revealed(tab(i));
      }
      await phone.setViewportSize(SIDEWAYS);
      await revealed(tab(6));
      await strip.getByRole('button', { name: '0 build' }).tap();
      await at(phone, '/s/studio/w/build');
      await header(1, 7).tap();
      await item(6).tap();
      await header(7, 7).waitFor();
      await back(phone).tap();
      await at(phone, '/terminals');
      await select(top);
      await switchTo(2);
      await settled(phone);
      await phone.goForward();
      await at(phone, '/s/studio/w/build');
      await header(7, 7).waitFor();
      await phone.locator(visible(lab.pane_id)).waitFor();
      await back(phone).tap();
      await at(phone, '/terminals');
      await switchTo(3);
      await settled(phone);
      await phone.getByRole('button', { name: '7 panes in build' }).tap();
      await item(0).tap();
      await at(phone, '/s/studio/w/build');
      await phone.locator(visible(top)).waitFor();

      // Eight equal columns fit on the phone's side, but not upright.
      const columns = await post<{ pane_id: string }>(`/sessions/${lab.id}/windows`, { name: 'columns', select: false });
      const ids = [columns.pane_id];
      for (let depth = 0; depth < 3; depth++)
        for (const id of [...ids]) ids.push(await split(id, 'right'));
      await back(phone).tap();
      await at(phone, '/terminals');
      await phone.getByRole('button', { name: '8 panes in columns' }).tap();
      const sheet = phone.getByRole('menu', { name: 'Panes in columns' });
      await settled(phone);
      const boxes = await sheet.getByRole('menuitem').evaluateAll((all) =>
        all.map((el) => el.getBoundingClientRect().toJSON()),
      );
      assert.equal(boxes.length, 8);
      assert(boxes.every((box) => box.y === boxes[0].y && box.width >= 44));
      await phone.setViewportSize(SMALL);
      await sheet.getByText('Panes in this window').waitFor();
      await sheet.getByRole('menuitem').first().tap();
      await at(phone, '/s/studio/w/columns');

      // After the switch is acknowledged the selected tab moves to the front.
      await sortWindows(phone, 'mru');
      await strip.getByRole('button', { name: '0 columns' }).waitFor();
      await strip.getByRole('button', { name: / logs-5$/ }).tap();
      await at(phone, '/s/studio/w/logs-5');
      await revealed(strip.getByRole('button', { name: '0 logs-5', exact: true }));
      await phone.close();
      await desktop.close();
      const removed = await fetch(`${url}/api/sessions/${lab.id}`, { method: 'DELETE', headers });
      assert(removed.ok);
    });

    await step(`${name}: turning the phone stays where it is`, async () => {
      for (const path of ['/', '/more']) {
        const page = await open(context, path);
        // A turn can pass a tablet's size.
        for (const size of [{ width: 844, height: 844 }, SIDEWAYS, { width: 844, height: 844 }, PORTRAIT])
          await page.setViewportSize(size);
        await at(page, path);
        await title(page).waitFor();
        await page.close();
      }
    });

    await step(`${name}: a phone unfolded to a tablet opens a window, though sessions change`, async () => {
      const page = await open(context, '/');
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        setInterval(() => useStore.setState({ allSessions: [...useStore.getState().allSessions] }), 200);
      });
      await page.setViewportSize({ width: 900, height: 1100 });
      await poll(() => new URL(page.url()).pathname.startsWith('/s/'), { timeout: 5000 });
      await page.close();
    });

    await step(`${name}: Back goes where a swipe goes, one level at a time`, async () => {
      const page = await open(context, '/');
      await bar(page).getByRole('button', { name: 'Work', exact: true }).tap();
      await page.getByRole('button', { name: EPIC }).tap();
      await at(page, `/epics/${epic}`);
      assert.equal(await back(page).getAttribute('aria-label'), 'Back to Work');
      await page.locator(`[data-phone-task="${running}"]`).tap();
      await at(page, `/tasks/${running}`);
      assert.equal(await back(page).getAttribute('aria-label'), `Back to E${epic}`);
      await bar(page).getByRole('button', { name: 'Message agent' }).tap();
      await at(page, taskWindow);
      assert.equal(await back(page).getAttribute('aria-label'), `Back to T${running}`);
      assert.equal(await title(page).innerText(), TASK);
      await place(page).getByRole('button', { name: 'Terminal', exact: true }).tap();
      await at(page, `${taskWindow}?terminal`);
      assert.equal(await back(page).getAttribute('aria-label'), 'Back to Chat');
      await type(page).waitFor();
      // The same steps with the button as with the browser's own Back.
      const way = [taskWindow, `/tasks/${running}`, `/epics/${epic}`, '/epics'];
      for (const place of way) {
        await back(page).tap();
        await at(page, place);
      }
      for (let i = 0; i < way.length; i++) await page.goForward();
      await at(page, `${taskWindow}?terminal`);
      for (const place of way) {
        await page.goBack();
        await at(page, place);
      }
      await page.close();
    });

    await step(`${name}: a link opens its own level, with Back going up`, async () => {
      const page = await open(context, `${taskWindow}?terminal`);
      await page.reload();
      for (const place of [taskWindow, `/tasks/${running}`, `/epics/${epic}`, '/']) {
        await back(page).tap();
        await at(page, place);
      }
      assert.equal(await back(page).count(), 0);
      await page.close();
      const swiped = await open(context, plainWindow);
      assert.equal(await back(swiped).getAttribute('aria-label'), 'Back to Now');
      await swiped.goBack();
      await at(swiped, '/');
      // A notification pressed while the app is open.
      await goToPane(swiped, pane);
      await at(swiped, taskWindow);
      await back(swiped).tap();
      await at(swiped, '/');
      await swiped.close();
    });

    /** Shows the other window of the task's session, with the chat as the task window's pane. */
    const leaveTaskWindow = async (page: Page) => {
      await goToPane(page, pane);
      await at(page, taskWindow);
      await page.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { allSessions, controlSendFn } = useStore.getState();
        const session = (allSessions as Session[]).find((item) =>
          item.windows.some((window) => window.panes.some((item) => item.id === pane)),
        )!;
        const index = session.windows.findIndex((window) => !window.panes.some((item) => item.id === pane));
        controlSendFn({ type: 'switch_window', session_id: session.id, index });
      }, pane);
      await poll(() => !page.url().includes(taskWindow));
    };
    /** What the page knows to be the active pane in the task's session. */
    const activePane = (page: Page) =>
      page.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { windows, active_window } = useStore
          .getState()
          .allSessions.find((item: Session) => item.windows.some((window) => window.panes.some((p) => p.id === pane)));
        const { panes, active_pane } = windows[active_window];
        return panes[active_pane].id as string;
      }, pane);
    const heardOfLeaving = (page: Page) => poll(async () => (await activePane(page)) !== pane);
    /** Selects the shell beside the chat, as another client. */
    const selectShell = async (page: Page) => {
      await page.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { allSessions, controlSendFn } = useStore.getState();
        for (const session of allSessions as Session[])
          for (const { panes } of session.windows)
            if (panes.some((item) => item.id === pane))
              controlSendFn({
                type: 'select_pane',
                session_id: session.id,
                pane_id: panes.find((item) => item.id !== pane)!.id,
              });
      }, pane);
      await heardOfLeaving(page);
    };
    const switcher = (page: Page) => place(page).getByRole('button', { name: /Go to another place$/ });
    const choosePane = async (page: Page, number: number) => {
      await place(page).getByRole('button', { name: /Show the panes$/ }).tap();
      await page.getByRole('menuitem', { name: new RegExp(`^Pane ${number},`) }).tap();
      await poll(async () => (await switcher(page).innerText()).includes(`pane ${number}`));
      await settled(page);
    };
    const chatShown = (page: Page) => place(page).getByRole('button', { name: 'Terminal', exact: true }).waitFor();

    await step(`${name}: a link and Back show their window, though another is active`, async () => {
      const other = await open(context, '/');
      await leaveTaskWindow(other);
      const page = await open(context, `${taskWindow}?terminal`);
      const check = async () => {
        await at(page, `${taskWindow}?terminal`);
        await poll(async () => (await title(page).innerText()) === TASK);
        await type(page).waitFor();
        assert.equal(await back(page).getAttribute('aria-label'), 'Back to Chat');
      };
      await check();
      const up = [taskWindow, `/tasks/${running}`, `/epics/${epic}`, '/'];
      for (const place of up) {
        await back(page).tap();
        await at(page, place);
        if (place === taskWindow) await chatShown(page);
      }
      await leaveTaskWindow(other);
      await heardOfLeaving(page);
      await page.evaluate(() => history.go(4));
      await check();
      await leaveTaskWindow(other);
      await page.evaluate(() => history.go(-2));
      await at(page, `/tasks/${running}`);
      await page.goForward();
      await at(page, taskWindow);
      await chatShown(page);
      await page.close();
      await other.close();
    });

    await step(`${name}: Back to a chat shows it, after another pane of its window`, async () => {
      const page = await open(context, `/tasks/${running}`);
      await bar(page).getByRole('button', { name: 'Message agent' }).tap();
      await at(page, taskWindow);
      await place(page).getByRole('button', { name: 'Terminal', exact: true }).tap();
      await at(page, `${taskWindow}?terminal`);
      await choosePane(page, 0);
      for (const go of [() => back(page).tap(), () => page.goBack()]) {
        assert.equal(await back(page).getAttribute('aria-label'), 'Back to Chat');
        await go();
        await at(page, taskWindow);
        await chatShown(page);
        assert((await switcher(page).innerText()).includes('pane 1'));
        await page.goForward();
        await at(page, `${taskWindow}?terminal`);
        await poll(async () => (await switcher(page).innerText()).includes('pane 0'));
      }
      await page.close();
    });

    await step(`${name}: Back and Forward find a session renamed since`, async () => {
      const page = await open(context, `/tasks/${running}`);
      const renamed = taskWindow.replace(/^\/s\/[^/]+/, '/s/moved');
      await bar(page).getByRole('button', { name: 'Message agent' }).tap();
      await at(page, taskWindow);
      await place(page).getByRole('button', { name: 'Terminal', exact: true }).tap();
      await at(page, `${taskWindow}?terminal`);
      await rename('moved', names.window.name);
      await at(page, `${renamed}?terminal`);
      await page.goBack();
      await at(page, renamed);
      await chatShown(page);
      await page.goBack();
      await at(page, `/tasks/${running}`);
      await rename(names.session.name, names.window.name);
      await waitForAsync(
        page,
        async (name) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          return (useStore.getState().allSessions as Session[]).some((session) => session.name === name);
        },
        names.session.name,
      );
      await page.goForward();
      await at(page, taskWindow);
      await chatShown(page);
      await page.close();
    });

    await step(`${name}: Back while reconnecting shows its window and pane once connected`, async () => {
      const other = await open(context, '/');
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      let online = true;
      let sockets: WebSocketRoute[] = [];
      await page.routeWebSocket(/\/ws\/control/, (socket) => {
        sockets.push(socket);
        if (online) socket.connectToServer();
      });
      const connect = async (on: boolean) => {
        online = on;
        for (const socket of sockets.splice(0)) await socket.close();
        await waitForAsync(
          page,
          async (on) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            return (useStore.getState().controlConnectionState === 'connected') === on;
          },
          on,
        );
      };
      await page.goto(`${url}/tasks/${running}`);
      await bar(page).getByRole('button', { name: 'Message agent' }).tap();
      await at(page, taskWindow);
      await chatShown(page);
      await page.goBack();
      await at(page, `/tasks/${running}`);
      // The page may have heard that another client left the window, or lost its connection before. That client may
      // also have renamed what the address names.
      for (const [heard, renamed] of [
        [true, false],
        [false, false],
        [false, true],
      ]) {
        if (heard) {
          await leaveTaskWindow(other);
          await heardOfLeaving(page);
        }
        await connect(false);
        if (!heard) {
          await leaveTaskWindow(other);
          if (renamed) await rename('moved', 'renamed');
          assert.equal(await activePane(page), pane);
        }
        await page.goForward();
        await poll(() => new URL(page.url()).pathname === taskWindow);
        await connect(true);
        await poll(async () => (await title(page).innerText()) === TASK, {
          message: `the task's window, heard: ${heard}, renamed: ${renamed}`,
        });
        await chatShown(page);
        await at(page, renamed ? '/s/moved/w/renamed' : taskWindow);
        if (renamed) {
          await rename(names.session.name, names.window.name);
          await at(page, taskWindow);
        }
        await page.goBack();
        await at(page, `/tasks/${running}`);
      }
      await page.goForward();
      await at(page, taskWindow);

      // The same for a pane.
      for (const [heard, renamed] of [
        [true, false],
        [false, false],
        [false, true],
      ]) {
        await place(page).getByRole('button', { name: 'Terminal', exact: true }).tap();
        await at(page, `${taskWindow}?terminal`);
        if (heard) await choosePane(page, 0);
        await connect(false);
        if (!heard) {
          await selectShell(other);
          if (renamed) await rename(names.session.name, 'renamed');
          assert.equal(await activePane(page), pane);
        }
        await page.goBack();
        await poll(() => page.url() === url + taskWindow);
        await connect(true);
        await poll(async () => (await switcher(page).innerText()).includes('pane 1'), {
          message: `the chat's pane, heard: ${heard}, renamed: ${renamed}`,
        });
        await chatShown(page);
        await settled(page);
        if (renamed) {
          await at(page, taskWindow.replace(/[^/]+$/, 'renamed'));
          await rename(names.session.name, names.window.name);
          await at(page, taskWindow);
        }
      }
      await page.close();
      await other.close();
    });

    await step(`${name}: Back to a linked chat shows it, though its task came after it`, async () => {
      const other = await open(context, '/');
      await goToPane(other, pane);
      await chatShown(other);
      await other.close();
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      // Its task's levels come under it only once the epics have.
      let release = () => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      await page.routeWebSocket(/\/ws\/control/, (socket) => {
        const server = socket.connectToServer();
        server.onMessage(async (message) => {
          if (message.toString().startsWith('{"type":"epics"')) await released;
          socket.send(message);
        });
      });
      await page.goto(url + taskWindow);
      await chatShown(page);
      assert.equal(await page.evaluate(() => history.state?.idx ?? 0), 0);
      release();
      await poll(async () => (await page.evaluate(() => history.state.idx)) === 3);
      await place(page).getByRole('button', { name: 'Terminal', exact: true }).tap();
      await at(page, `${taskWindow}?terminal`);
      await choosePane(page, 0);
      assert.equal(await back(page).getAttribute('aria-label'), 'Back to Chat');
      await back(page).tap();
      await at(page, taskWindow);
      await chatShown(page);
      await page.close();
    });

    await step(`${name}: Back closes what is over a place first`, async () => {
      const page = await open(context, '/more');
      const settings = page.getByRole('dialog', { name: 'Settings' });
      const openSettings = async () => {
        await page.getByRole('button', { name: 'Settings', exact: true }).tap();
        await settings.waitFor();
        await settled(page);
      };
      const more = async () => {
        await settings.waitFor({ state: 'hidden' });
        await at(page, '/more');
      };
      await openSettings();
      await page.goBack();
      await more();
      // A section is a level too.
      await openSettings();
      const list = settingsSection(settings, 'Terminal');
      await list.tap();
      await list.waitFor({ state: 'hidden' });
      await page.goBack();
      await list.waitFor();
      await settled(page);
      await page.goBack();
      await more();
      // Left with its button, it leaves no step behind.
      await openSettings();
      await settings.getByRole('button', { name: 'Back to More' }).tap();
      await more();

      // Opened again before the browser has gone back.
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setSettingsOpen(true);
      });
      await settings.waitFor();
      await settled(page);
      for (const open of [false, true]) {
        await page.evaluate(async (open) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setSettingsOpen(open);
          await new Promise((resolve) => setTimeout(resolve));
        }, open);
      }
      await settled(page);
      assert(await settings.isVisible());
      await page.goBack();
      await more();

      // A notification's button leaves it, and asks for its changes.
      const notify = () =>
        page.evaluate(async (paneId) => {
          const { showNotification } = await import('/src/lib/notifications.ts' as string);
          showNotification({ message: 'Look here', level: 'info', persistent: true, paneId });
        }, homelab.pane_id);
      const view = page.getByRole('button', { name: 'View pane' });
      await openSettings();
      await notify();
      await view.tap();
      await at(page, plainWindow);
      await settings.waitFor({ state: 'hidden' });
      assert.equal(await back(page).getAttribute('aria-label'), 'Back to More');
      await back(page).tap();
      await more();
      await openSettings();
      await list.tap();
      await settings.getByRole('switch').first().tap();
      await notify();
      await view.tap();
      const confirm = page.getByRole('alertdialog');
      await confirm.waitFor();
      await page.goBack();
      await confirm.waitFor({ state: 'hidden' });
      await settled(page);
      assert(await settings.isVisible(), 'its changes are kept');
      assert.equal(new URL(page.url()).pathname, '/more');
      await view.tap();
      await confirm.getByRole('button', { name: 'Discard changes' }).tap();
      await at(page, plainWindow);
      await settings.waitFor({ state: 'hidden' });
      await page.goBack();
      await more();

      const about = page.getByRole('dialog', { name: 'About oodi' });
      await page.getByRole('button', { name: /^About oodi/ }).tap();
      await about.waitFor();
      await settled(page);
      await page.goBack();
      await about.waitFor({ state: 'hidden' });
      await at(page, '/more');
      await back(page).tap();
      await at(page, '/');
      await place(page).getByRole('button', { name: 'New', exact: true }).tap();
      await page.getByRole('menuitem', { name: 'New task' }).tap();
      const task = page.getByRole('dialog', { name: 'New task' });
      await task.waitFor();
      await settled(page);
      await page.goBack();
      await task.waitFor({ state: 'hidden' });
      await at(page, '/');
      await page.close();
    });

    await step(`${name}: what is chosen before the browser has gone back isn't undone`, async () => {
      const page = await context.newPage();
      // A slow phone: the browser goes back only once `release` lets it.
      await page.addInitScript(() => {
        const go = history.go.bind(history);
        const held: number[] = [];
        let hold = false;
        history.go = (delta) => void (hold ? held.push(delta!) : go(delta));
        Object.assign(window, {
          steps: {
            hold: () => (hold = true),
            held: () => held.length,
            release: () => {
              hold = false;
              held.splice(0).forEach((delta) => go(delta));
            },
          },
        });
      });
      page.setDefaultTimeout(10_000);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${url}/more`);
      type Steps = Window & { steps: { hold(): void; held(): number; release(): void } };
      const release = () => page.evaluate(() => (window as unknown as Steps).steps.release());
      const set = (state: object) =>
        page.evaluate(async (state) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.setState(state);
        }, state);
      const index = () => page.evaluate(() => history.state.idx as number);
      const closed = { overlay: null, settingsOpen: false };
      const aboutOpen = { overlay: { mode: 'info' } };
      const about = page.getByRole('dialog', { name: 'About oodi' });
      const settings = page.getByRole('dialog', { name: 'Settings' });
      const creating = page.getByRole('dialog', { name: 'New task' });
      const usage = page.locator('[data-phone-page]').getByRole('button', { name: 'Usage and limits' });
      await usage.waitFor();
      await poll(async () => (await index()) === 1);
      /** Closes what shows, and returns while the browser still has to go back. */
      const close = async (what: Locator, how: () => Promise<void> = () => set(closed)) => {
        await leave(how);
        await what.waitFor({ state: 'hidden' });
      };
      const leave = async (how: () => Promise<void>) => {
        await settled(page);
        await page.evaluate(() => (window as unknown as Steps).steps.hold());
        await how();
        await poll(async () => (await page.evaluate(() => (window as unknown as Steps).steps.held())) === 1);
      };
      const show = async (state: object, what: Locator) => {
        await set(state);
        await what.waitFor();
      };
      /** At More, with nothing left over it. */
      const more = async (why: string) => {
        await at(page, '/more');
        for (const dialog of [about, settings, creating]) assert.equal(await dialog.count(), 0, why);
        assert.equal(await index(), 1, why);
      };

      await step(`${name}: another place`, async () => {
        await show(aboutOpen, about);
        await close(about);
        await usage.tap();
        await release();
        await at(page, '/usage');
        assert.equal(await back(page).getAttribute('aria-label'), 'Back to More');
        await back(page).tap();
        await more('Back from Usage');
      });

      await step(`${name}: another dialog`, async () => {
        await show(aboutOpen, about);
        await close(about);
        await show({ settingsOpen: true }, settings);
        await release();
        await settled(page);
        await poll(async () => (await index()) === 2);
        assert(await settings.isVisible());
        await page.goBack();
        await settings.waitFor({ state: 'hidden' });
        await more('Back from Settings');
      });

      await step(`${name}: another dialog, closed too`, async () => {
        await show(aboutOpen, about);
        await close(about);
        await show(aboutOpen, about);
        await set(closed);
        await about.waitFor({ state: 'hidden' });
        await settled(page);
        await release();
        await more('both closed');
      });

      await step(`${name}: two dialogs, closed at once and one by one`, async () => {
        await show({ newRequested: { kind: 'task' } }, creating);
        await show(aboutOpen, about);
        await close(about, () =>
          page.evaluate(async () => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            useStore.setState({ overlay: null });
            document.querySelector<HTMLElement>('[data-new-dialog] [aria-label="Back to More"]')!.click();
          }),
        );
        await usage.tap();
        await release();
        await at(page, '/usage');
        await page.goBack();
        await more('Back from Usage');
        // Only the upper one.
        await show({ newRequested: { kind: 'task' } }, creating);
        await show(aboutOpen, about);
        await settled(page);
        await page.goBack();
        await about.waitFor({ state: 'hidden' });
        await settled(page);
        assert(await creating.isVisible());
        await show(aboutOpen, about);
        await settled(page);
        await set({ overlay: null });
        await about.waitFor({ state: 'hidden' });
        await settled(page);
        assert(await creating.isVisible());
        assert.equal(await index(), 2);
        await page.goBack();
        await creating.waitFor({ state: 'hidden' });
        await more('Back from New task');
      });

      await step(`${name}: View task in a notification`, async () => {
        await show(aboutOpen, about);
        await close(about);
        await show({ settingsOpen: true }, settings);
        await page.evaluate(async (taskId) => {
          const { showNotification } = await import('/src/lib/notifications.ts' as string);
          showNotification({ message: 'Look here', level: 'info', persistent: true, taskId });
        }, running);
        await page.getByRole('button', { name: 'View task' }).tap();
        await settings.waitFor({ state: 'hidden' });
        await release();
        await at(page, `/tasks/${running}`);
        assert.equal(await back(page).getAttribute('aria-label'), 'Back to More');
        await back(page).tap();
        await more('Back from the task');
      });

      await step(`${name}: Back`, async () => {
        await usage.tap();
        await at(page, '/usage');
        await show(aboutOpen, about);
        await close(about);
        await back(page).tap();
        await release();
        await more('Back from Usage');
      });

      await step(`${name}: Back at once`, async () => {
        await usage.tap();
        await at(page, '/usage');
        await show(aboutOpen, about);
        await settled(page);
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.setState({ overlay: null });
          const buttons = [...document.querySelectorAll<HTMLElement>('[data-screen-bar] [aria-label^="Back to "]')];
          buttons.find((button) => button.checkVisibility())!.click();
        });
        await more('Back from Usage');
      });

      await step(`${name}: Back twice, past a dialog that closed for another place`, async () => {
        await usage.tap();
        await at(page, '/usage');
        await show(aboutOpen, about);
        await settled(page);
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.setState({ overlay: null });
          useStore.getState().navigateFn('/more');
        });
        await at(page, '/more');
        assert.equal(await index(), 4);
        await leave(() => back(page).tap());
        await back(page).tap();
        await release();
        await more('Back from More and Usage');
      });

      await step(`${name}: a dialog opened after other steps`, async () => {
        await usage.tap();
        await at(page, '/usage');
        await leave(() => back(page).tap());
        await page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().navigateFn('/find');
        });
        await back(page).tap();
        await show(aboutOpen, about);
        await release();
        await at(page, '/more');
        await poll(async () => (await index()) === 2);
        assert(await about.isVisible());
        await page.goBack();
        await about.waitFor({ state: 'hidden' });
        await more('Back from the dialog');
      });

      await step(`${name}: a window's new address, only while it shows`, async () => {
        /** Another client shows another window of the session. */
        const change = async (index: number) => {
          await waitForAsync(
            page,
            async ([id, index]) => {
              const { useStore } = await import('/src/state/store.tsx' as string);
              const { allSessions, controlSendFn } = useStore.getState();
              const session = allSessions.find((session: Session) => session.id === id);
              if (session.active_window === index) return true;
              controlSendFn({ type: 'switch_window', session_id: id, index });
              return false;
            },
            [homelab.id, index] as const,
          );
          await settled(page);
        };
        await goToPane(page, homelab.pane_id);
        await at(page, plainWindow);
        await leave(() => back(page).tap());
        await change(1);
        await release();
        await more('Back from the window');
        await change(0);
        await goToPane(page, homelab.pane_id);
        await at(page, plainWindow);
        await show(aboutOpen, about);
        await close(about);
        await change(1);
        await release();
        await at(page, '/s/homelab/w/logs');
        assert.equal(await index(), 2);
        await change(0);
        await at(page, plainWindow);
        await back(page).tap();
        await more('Back from the changed window');
      });

      await step(`${name}: a window's new address under a dialog is no step of its own`, async () => {
        await goToPane(page, homelab.pane_id);
        await at(page, plainWindow);
        await show(aboutOpen, about);
        await settled(page);
        await post(`/sessions/${homelab.id}/rename`, { name: 'moved' });
        await poll(() => new URL(page.url()).pathname.startsWith('/s/moved/'));
        await settled(page);
        assert(await about.isVisible());
        await page.goBack();
        await about.waitFor({ state: 'hidden' });
        await at(page, plainWindow.replace('/s/homelab', '/s/moved'));
        await post(`/sessions/${homelab.id}/rename`, { name: 'homelab' });
        await at(page, plainWindow);
        await back(page).tap();
        await more('Back from the renamed window');
      });

      await step(`${name}: nor is a window's new name`, async () => {
        const plain = await page.evaluate(async (pane) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const windows = (useStore.getState().allSessions as Session[]).flatMap((session) => session.windows);
          const { id, name } = windows.find((window) => window.panes.some((item) => item.id === pane))!;
          return { id, name };
        }, homelab.pane_id);
        await goToPane(page, homelab.pane_id);
        await at(page, plainWindow);
        await show(aboutOpen, about);
        await settled(page);
        await post(`/windows/${plain.id}/rename`, { name: 'renamed' });
        await at(page, '/s/homelab/w/renamed');
        assert(await about.isVisible());
        await set(closed);
        await about.waitFor({ state: 'hidden' });
        await settled(page);
        await at(page, '/s/homelab/w/renamed');
        await back(page).tap();
        await more('Back from the window with a new name');
        await post(`/windows/${plain.id}/rename`, { name: plain.name });
      });
      await page.close();
    });

    /** React renders by messages, and a busy phone runs timers before them. */
    const renderLate = (page: Page) =>
      page.addInitScript(() => {
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function (...message: unknown[]) {
          setTimeout(() => Reflect.apply(post, this, message), 40);
        };
      });

    await step(`${name}: a swipe back leaves a window that another client just switched`, async () => {
      const page = await context.newPage();
      await renderLate(page);
      page.setDefaultTimeout(10_000);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${url}/tasks/${running}`);
      await bar(page).getByRole('button', { name: 'Message agent' }).tap();
      await at(page, taskWindow);
      const index = await page.evaluate(() => history.state.idx as number);
      await page.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const has = (window: Session['windows'][number]) => window.panes.some((item) => item.id === pane);
        // As the server's message does. The page is still showing the window's new address as the browser goes back.
        useStore.setState({
          allSessions: (useStore.getState().allSessions as Session[]).map((session) =>
            session.windows.some(has)
              ? { ...session, active_window: session.windows.findIndex((window) => !has(window)) }
              : session,
          ),
        });
        setTimeout(() => history.back(), 10);
      }, pane);
      await title(page).getByText(TASK).waitFor();
      await bar(page).getByRole('button', { name: 'Message agent' }).waitFor();
      await at(page, `/tasks/${running}`);
      assert.equal(await page.evaluate(() => history.state.idx), index - 1);
      await page.close();
    });

    await step(`${name}: Back closes a dialog once, though the page renders late`, async () => {
      const page = await context.newPage();
      await renderLate(page);
      page.setDefaultTimeout(10_000);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${url}/tasks/${running}`);
      await bar(page).getByRole('button', { name: 'Message agent' }).tap();
      await at(page, taskWindow);
      const index = await page.evaluate(() => history.state.idx as number);
      const dialog = page.getByRole('dialog', { name: 'Chat settings' });
      /** Messages come in order, so what React had to render before these is done. */
      const rendered = () =>
        page.evaluate(async () => {
          for (let i = 0; i < 2; i++)
            await new Promise((resolve) => {
              const { port1, port2 } = new MessageChannel();
              port1.onmessage = resolve;
              port2.postMessage(null);
            });
        });
      for (let i = 0; i < 2; i++) {
        await place(page).getByRole('button', { name: 'Chat settings', exact: true }).tap();
        await dialog.waitFor();
        await settled(page);
        await rendered();
        await page.goBack();
        await dialog.waitFor({ state: 'hidden' });
        await poll(() => page.evaluate(() => !history.state.usr?.level));
        await at(page, taskWindow);
        assert.equal(await page.evaluate(() => history.state.idx), index);
        await chatShown(page);
      }
      await page.close();
    });

    await step(`${name}: the content stays clear of the home indicator`, async () => {
      const page = await open(context, plainWindow);
      await page.addStyleTag({
        content: `:root { --safe-bottom: var(--btm-safe-bottom, 21px) !important;
          --safe-left: 47px !important; --safe-right: 47px !important; }`,
      });
      const ends = async (what: Locator) => {
        await settled(page);
        const box = (await what.filter({ visible: true }).first().boundingBox())!;
        return box.y + box.height;
      };
      await page.setViewportSize(SIDEWAYS);
      const clear = SIDEWAYS.height - 21;
      assert((await ends(page.locator('[data-pane-terminal]'))) <= clear);
      await type(page).tap();
      await page.setViewportSize({ width: 844, height: 190 });
      await keys(page).waitFor();
      assert((await ends(page.locator('[data-pane-terminal]'))) > 190 - 21, 'the keyboard covers it');
      await place(page).getByRole('button', { name: 'Done' }).tap();
      await page.setViewportSize(SIDEWAYS);
      await goToPane(page, pane);
      await at(page, taskWindow);
      assert((await ends(page.locator('[data-chat-composer-row]'))) <= clear);
      await back(page).tap();
      await at(page, plainWindow);
      await back(page).tap();
      await at(page, '/');
      assert((await ends(page.locator('[data-phone-page] [data-keep-scroll]'))) <= clear);

      // A popup's dialog leaves the room itself, and only once.
      await goToPane(page, homelab.pane_id);
      await at(page, plainWindow);
      await post(`/panes/${homelab.pane_id}/popup`, { command: { shell: 'cat' }, title: 'Over it' });
      const popup = page.locator('[data-popup]');
      const dialog = page.getByRole('dialog', { name: 'Over it' });
      const row = popup.getByRole('button', { name: 'Type', exact: true }).locator('..');
      await row.waitFor();
      assert.equal(Math.round(await ends(row)), Math.round(await ends(dialog)));
      assert((await ends(dialog)) <= clear);
      await page.setViewportSize(PORTRAIT);
      assert.equal(Math.round(await ends(row)), PORTRAIT.height - 21);
      await popup.getByRole('button', { name: 'Close popup' }).tap();
      await popup.waitFor({ state: 'detached' });
      await page.close();
    });

    await step(`${name}: New starts a chat and ignores a late reply after leaving`, async () => {
      const page = await open(context, '/');
      const set = (change: object) =>
        page.evaluate(async (change) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { config } = useStore.getState();
          useStore.setState({ ...change, config: { ...config, multipass: true, chat_agents: ['claude'] } });
        }, change);
      let chat: object | null = null;
      let late = false;
      const missing = (missing: boolean) =>
        page.evaluate(
          async ([missing, id]) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            const kept = window as unknown as { sessions: Session[] };
            if (missing) kept.sessions = useStore.getState().allSessions;
            useStore.setState({
              allSessions: missing ? kept.sessions.filter((session) => session.id !== id) : kept.sessions,
            });
          },
          [missing, homelab.id] as const,
        );
      await page.route('**/api/chats', async (route) => {
        chat = route.request().postDataJSON();
        if (late) await missing(true);
        await route.fulfill({ json: { pane_id: homelab.pane_id } });
      });
      await set({
        sandboxHealth: { instance: 'oodi-sandbox', level: 'ok', summary: 'running', chat_agents: {} },
        tailscale: { state: 'serving', url: 'https://engine.example.ts.net' },
      });
      const rows = page.locator('[data-phone-page]').getByRole('button');
      const add = place(page).getByRole('button', { name: 'New', exact: true });
      assert.equal(await rows.filter({ hasText: /Multipass|Tailnet/ }).count(), 0);
      const newChat = async () => {
        await add.tap();
        const answered = page.waitForResponse('**/api/chats');
        await page.getByRole('menuitem', { name: 'Claude Code' }).tap();
        await (await answered).finished();
        await settled(page);
      };
      await newChat();
      await at(page, plainWindow);
      assert.equal((chat as { agent?: string } | null)?.agent, 'claude');
      // Its pane may come after the answer, but not once the user has left.
      late = true;
      await back(page).tap();
      await at(page, '/');
      await newChat();
      await at(page, '/');
      await missing(false);
      await at(page, plainWindow);
      await back(page).tap();
      await at(page, '/');
      await newChat();
      await place(page).getByRole('button', { name: 'More' }).tap();
      await at(page, '/more');
      await back(page).tap();
      await at(page, '/');
      await missing(false);
      await settled(page);
      await at(page, '/');
      await page.close();
    });

    await step(`${name}: Back restores the scroll, also after a tap right after it, and after visiting More`, async () => {
      const page = await open(context, '/');
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { tasks } = useStore.getState();
        const draft = tasks.find((task: { phase: string }) => task.phase === 'draft');
        const finished = Array.from({ length: 30 }, (_, i) => ({
          ...draft,
          id: 100 + i,
          title: `Finished ${i}`,
          phase: 'done',
          accepted: true,
          finished_at: Date.now() / 1000 - i,
          epic: null,
        }));
        useStore.setState({ tasks: [...tasks, ...finished] });
      });
      const row = page.getByRole('button', { name: /Finished 17/ });
      await row.waitFor();
      const list = page.locator('[data-phone-page] [data-keep-scroll]');
      // In one task, before the scroll event.
      const top = await list.evaluate((el) => {
        el.scrollTop = 800;
        [...el.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent?.startsWith('Finished 9'))!.click();
        return 800;
      });
      await at(page, '/tasks/109');
      await back(page).tap();
      await at(page, '/');
      assert(await row.isVisible());
      assert.equal(await list.evaluate((el) => el.scrollTop), top);
      // A place opened anew starts at its top.
      await place(page).getByRole('button', { name: 'More' }).tap();
      await at(page, '/more');
      assert.equal(await list.evaluate((el) => el.scrollTop), 0);
      await page.goBack();
      await at(page, '/');
      assert.equal(await list.evaluate((el) => el.scrollTop), top);
      await page.close();
    });

    await step(`${name}: Back restores Find's words from any kind of place`, async () => {
      const page = await open(context, '/find');
      const field = bar(page).getByRole('textbox');
      await field.fill('Draft 1');
      for (const place of [plainWindow, '/usage', '/', `/epics/${epic}`]) {
        await page.evaluate(async (route) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().navigateFn(route);
        }, place);
        await at(page, place);
        await page.goBack();
        await at(page, '/find');
        assert.equal(await field.inputValue(), 'Draft 1', place);
      }
      await page.close();
    });

    /** Android's keyboard shrinks the page. iOS's only covers it. */
    const keyboard = async (page: Page, os: 'android' | 'ios', size: typeof PORTRAIT, height: number) => {
      const wide = size.width > size.height;
      const left = size.height - (height && (wide ? 200 : height));
      if (os === 'android') await page.setViewportSize({ ...size, height: left });
      else {
        await page.setViewportSize(size);
        await page.evaluate(
          (visible) => {
            const viewport = window.visualViewport!;
            if (visible === null) delete (viewport as { height?: number }).height;
            else Object.defineProperty(viewport, 'height', { value: visible, configurable: true });
            viewport.dispatchEvent(new Event('resize'));
          },
          height ? left : null,
        );
      }
      await settled(page);
      return left;
    };

    await step(`${name}: Type opens the keyboard within the tap, and typing leaves one row of keys`, async () => {
      await post(`/sessions/${homelab.id}/windows`, { name: `keys-${name}`, select: false });
      const page = await open(context, `/s/homelab/w/keys-${name}`);
      await waitForAsync(page, () => !!document.querySelector('[data-pane-terminal] textarea'));
      assert(!(await typing(page)), 'nothing has the keyboard before Type');
      // iOS opens it only for a focus made while the tap is handled.
      await page.evaluate(() => {
        const seen = { mounted: document.querySelectorAll('textarea').length, within: false };
        window.addEventListener('click', () => {
          seen.within = !!document.activeElement?.closest('[data-pane-terminal]');
        });
        Object.assign(window, { seen });
      });
      await type(page).tap();
      const seen = await page.evaluate(
        () => (window as unknown as { seen: { mounted: number; within: boolean } }).seen,
      );
      assert(seen.within && seen.mounted > 0, JSON.stringify(seen));
      // The textarea can take focus before the shell is ready for input.
      await page.locator('[data-pane-terminal]:visible').getByText('$').first().waitFor();
      // Each key as the terminal gets it.
      await page.keyboard.type('stty raw -echo; echo ready; cat -vt');
      await page.keyboard.press('Enter');
      const text = () =>
        page.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { terminals } = useStore.getState();
          const shown = [...terminals.values()].find((term) => term.element.checkVisibility());
          return (shown.readLines().join('') as string).replace(/\s/g, '');
        });
      await poll(async () => (await text()).includes('ready'));
      for (const os of ['android', 'ios'] as const) {
        for (const size of SIZES) {
          await keyboard(page, os, size, 0);
          assert(await typing(page));
          const visible = await keyboard(page, os, size, 280);
          await keys(page).waitFor();
          const where = `${os} at ${size.width}px`;
          assert.equal(await back(page).count(), 0, where);
          assert.equal(await place(page).getByRole('group', { name: 'Windows of homelab' }).count(), 0, where);
          assert.equal(await title(page).innerText(), `Session homelab, window keys-${name}`, where);
          await place(page).locator('[data-place-state]').waitFor();
          const row = (await keys(page).boundingBox())!;
          assert(
            Math.abs(row.y + row.height - visible) < 1,
            `${where}: keys end at ${row.y + row.height} of ${visible}`,
          );
          const boxes = await keys(page)
            .getByRole('button')
            .evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON()));
          assert.equal(boxes.length, 7, where);
          assert(
            boxes.every((b) => b.width >= 44 && b.height >= 44 && b.top === boxes[0].top),
            `${where}: ${JSON.stringify(boxes)}`,
          );
          const cursor = await page.evaluate(async () => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            const shown = [...useStore.getState().terminals.values()].find((term) => term.element.checkVisibility());
            return shown.cursorRect().bottom as number;
          });
          assert(cursor <= (size === SIDEWAYS ? visible : row.y) + 1, `${where}: the cursor at ${cursor}`);
          for (const scheme of schemes) {
            await setColorScheme(page, scheme);
            await checkContrast(keys(page), where);
            if (shots && os === 'ios')
              await page.screenshot({
                path: `${shots}typing-${name}-${size.width}-${scheme}.png`,
                clip: { x: 0, y: 0, width: size.width, height: visible },
              });
          }
        }
      }
      await keyboard(page, 'ios', PORTRAIT, 280);
      const press = async (key: string, sent: string) => {
        const before = await text();
        await keys(page).getByRole('button', { name: key, exact: true }).tap();
        await poll(async () => (await text()) === before + sent, {
          message: `${key} sent ${JSON.stringify((await text()).slice(before.length))}`,
        });
        assert(await typing(page), `${key} keeps the keyboard`);
      };
      await press('Esc', '^[');
      await press('Tab', '^I');
      await press('Left', '^[[D');
      await press('Up', '^[[A');
      await press('Down', '^[[B');
      await press('Right', '^[[C');
      const ctrl = keys(page).getByRole('button', { name: 'Ctrl', exact: true });
      for (const [label, sent] of [
        ['Ctrl+D, end', '^D'],
        ['Ctrl+R, find', '^R'],
        ['Ctrl+C, stop', '^C'],
      ]) {
        await ctrl.tap();
        assert.deepEqual(await keys(page).getByRole('button').allInnerTexts(), ['Ctrl', 'C stop', 'D end', 'R find']);
        if (shots && sent === '^D') await page.screenshot({ path: `${shots}ctrl-${name}-390.png` });
        await press(label, sent);
        assert.equal(await ctrl.getAttribute('aria-pressed'), 'false');
      }
      // Ctrl also takes the keyboard's next letter, and a second press drops it.
      await ctrl.tap();
      const before = await text();
      await page.keyboard.type('gx');
      await poll(async () => (await text()) === before + '^Gx');
      await ctrl.tap();
      await ctrl.tap();
      await page.keyboard.type('y');
      await poll(async () => (await text()) === before + '^Gxy');
      await place(page).getByRole('button', { name: 'Done' }).tap();
      await keyboard(page, 'ios', PORTRAIT, 0);
      await type(page).waitFor();
      assert(!(await typing(page)));
      // Find's field is just above it, without keys.
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateFn('/find');
      });
      const field = bar(page).getByRole('textbox');
      await field.tap();
      const visible = await keyboard(page, 'ios', PORTRAIT, 280);
      const box = (await field.boundingBox())!;
      assert(box.y + box.height <= visible, 'the keyboard covers the field');
      assert.equal(await keys(page).count(), 0);
      assert.equal(await title(page).innerText(), 'Find');
      await page.close();
    });

    await step(`${name}: a turn with the keyboard open, and Type right after one`, async () => {
      const page = await open(context, plainWindow);
      const resize = async (width: number, height: number) => {
        await page.setViewportSize({ width, height });
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
      };
      await type(page).tap();
      await resize(390, 500);
      await keys(page).waitFor();
      await resize(844, 844);
      await resize(844, 190);
      await keys(page).waitFor();
      await resize(844, 390);
      assert(await typing(page), 'the focus stays');
      await type(page).waitFor();
      assert.equal(await keys(page).count(), 0);
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await page.setViewportSize(SMALL);
      await type(page).tap();
      await page.setViewportSize({ width: 320, height: 288 });
      await keys(page).waitFor();
      await place(page).getByRole('button', { name: 'Done' }).waitFor();
      await page.close();
    });

    await step(`${name}: terminals stay connected under the pages, and give up the phone's fit`, async () => {
      const desktop = await browser.newPage({ viewport: { width: 1400, height: 850 } });
      desktop.on('pageerror', (error) => errors.push(error.message));
      const window = await post<{ pane_id: string }>(`/sessions/${homelab.id}/windows`, {
        name: `fit-${name}`,
        select: false,
      });
      const route = `/s/homelab/w/fit-${name}`;
      await signIn(desktop, url + route);
      const cols = (page: Page) =>
        page.evaluate(async (pane) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          return (useStore.getState().terminals.get(pane)?.cols ?? 0) as number;
        }, window.pane_id);
      await poll(async () => (await cols(desktop)) > 80);
      const full = await cols(desktop);
      const phones = await browser.newContext({ viewport: PORTRAIT, hasTouch: true, isMobile: true });
      const sockets: string[] = [];
      let closed = 0;
      await phones.routeWebSocket(/\/ws\/pane\//, (socket: WebSocketRoute) => {
        sockets.push(socket.url());
        const server = socket.connectToServer();
        socket.onClose(() => (closed++, server.close()));
        server.onClose(() => (closed++, socket.close()));
      });
      const page = await open(phones, route);
      const fit = page.getByRole('button', { name: 'Fit to phone' });
      const mark = () =>
        page.evaluate(async (pane) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { element } = useStore.getState().terminals.get(pane);
          return [element.dataset.kept, element.isConnected].join();
        }, window.pane_id);
      await page.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().terminals.get(pane).element.dataset.kept = 'yes';
      }, window.pane_id);
      const own = () => sockets.filter((socket) => socket.includes(window.pane_id)).length;
      await poll(() => own() === 1);
      for (const [place, leave] of [
        ['/', () => back(page).tap()],
        [
          '/usage',
          () =>
            page.evaluate(async () => {
              const { useStore } = await import('/src/state/store.tsx' as string);
              useStore.getState().navigateFn('/usage');
            }),
        ],
      ] as const) {
        await fit.tap();
        await poll(async () => (await cols(desktop)) < 60, { message: 'the phone never fitted it' });
        await leave();
        await at(page, place);
        await poll(async () => (await cols(desktop)) === full, { message: `${place} keeps the phone's fit` });
        if (place === '/') {
          await bar(page).getByRole('button', { name: 'Terminals' }).tap();
          await page.getByRole('list', { name: 'homelab' }).getByRole('button', { name: `fit-${name}` }).tap();
        } else await back(page).tap();
        await at(page, route);
        await fit.waitFor();
        assert.equal(await mark(), 'yes,true');
        assert.equal(own(), 1);
        assert.equal(closed, 0);
      }

      // A popup covers it too, and has a viewer and keys of its own.
      await fit.tap();
      await poll(async () => (await cols(desktop)) < 60, { message: 'the phone never fitted it' });
      await post(`/panes/${window.pane_id}/popup`, { command: { shell: 'cat' }, title: 'Over it' });
      const popup = page.locator('[data-popup]');
      await popup.waitFor();
      await poll(async () => (await cols(desktop)) === full, { message: "a popup keeps the phone's fit" });
      await popup.getByRole('button', { name: 'Type', exact: true }).tap();
      await keyboard(page, 'android', PORTRAIT, 280);
      await popup.getByRole('toolbar', { name: 'Terminal keys' }).waitFor();
      const done = popup.getByRole('button', { name: 'Done' });
      assert.deepEqual(await touchMisses(done, { wide: true }), []);
      const types = () => page.evaluate(() => !!document.activeElement?.closest('[data-popup]'));
      assert(await types());
      await done.tap();
      assert(!(await types()), 'Done closes the keyboard');
      await keyboard(page, 'android', PORTRAIT, 0);
      await popup.getByRole('button', { name: 'Type', exact: true }).waitFor();
      assert.equal(await done.count(), 0);
      const closePopup = popup.getByRole('button', { name: 'Close popup' });
      assert.deepEqual(await touchMisses(closePopup, { wide: true }), []);
      await closePopup.tap();
      await popup.waitFor({ state: 'detached' });
      await fit.waitFor();
      assert.equal(await mark(), 'yes,true');
      assert.equal(own(), 1);

      // The window name opens Go to. Terminals still reaches every owned window.
      await switcher(page).tap();
      const sheet = page.getByRole('dialog', { name: 'Go to' });
      await sheet.waitFor();
      await settled(page);
      assert.deepEqual(await touchMisses(sheet.getByRole('button'), { wide: true }), []);
      if (shots) {
        for (const scheme of schemes) {
          await setColorScheme(page, scheme);
          for (const size of SIZES) {
            await page.setViewportSize(size);
            await settled(page);
            await page.screenshot({ path: `${shots}go-to-${name}-${size.width}-${scheme}.png` });
          }
        }
        await page.setViewportSize(PORTRAIT);
      }
      await sheet.getByRole('button', { name: 'Terminals', exact: true }).tap();
      await at(page, '/terminals');
      await page.getByRole('button', { name: /^Of tasks and workspaces/ }).tap();
      await page
        .getByRole('list', { name: 'Of tasks and workspaces' })
        .getByRole('button', { name: `${names.session.name} › ${names.window.name}` })
        .tap();
      await at(page, taskWindow);
      assert.equal(await back(page).getAttribute('aria-label'), 'Back to Terminals');
      // Its panes too.
      await goToPane(page, homelab.pane_id);
      await at(page, plainWindow);
      for (const number of [0, 1]) await choosePane(page, number);
      await phones.close();
      await desktop.close();
    });

    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  rmSync(temp, { recursive: true, force: true });
}
