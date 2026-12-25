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
  engines,
  launchBrowser,
  poll,
  schemes,
  setColorScheme,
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
const typing = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[data-pane-terminal]'));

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
        if (!node.textContent?.trim()) continue;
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
    assert.deepEqual(await touchMisses(controls.getByRole('button')), [], where);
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
  type Session = { id: string; name: string; windows: { name: string; panes: { id: string; chat: unknown }[] }[] };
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
    const plainWindow = await windowOf(homelab.pane_id);

    await step(`${name}: every place says where it is, uncut, at each size and in both schemes`, async () => {
      for (const scheme of schemes) {
        await setColorScheme(page, scheme);
        for (const [route, what] of [
          ['/', 'overview'],
          ['/more', 'more'],
          ['/tasks', 'tasks'],
          [`/epics/${epic}`, 'epic'],
          [`/tasks/${running}`, 'task'],
          [taskWindow, 'terminal'],
          [plainWindow, 'session'],
        ] as const) {
          await page.evaluate(async (route) => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            useStore.getState().navigateFn(route);
          }, route);
          await page.waitForURL(url + route);
          for (const size of SIZES) {
            await page.setViewportSize(size);
            await checkFrame(page, `${what} at ${size.width}px, ${scheme}`);
            await checkContrast(place(page), `${what}, ${scheme}`);
            await checkContrast(bar(page), `${what}, ${scheme}`);
            if (shots && ['terminal', 'session'].includes(what))
              await page.locator('[data-pane-terminal]:visible').getByText('$').first().waitFor();
            if (shots) await page.screenshot({ path: `${shots}${what}-${name}-${size.width}-${scheme}.png` });
          }
          await page.setViewportSize(PORTRAIT);
        }
      }
    });
    await page.close();
    assert.deepEqual(errors, []);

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

    await step(`${name}: Back goes where a swipe goes, one level at a time`, async () => {
      const page = await open(context, '/');
      await page.getByRole('button', { name: EPIC }).tap();
      await at(page, `/epics/${epic}`);
      assert.equal(await back(page).getAttribute('aria-label'), 'Back to Overview');
      const row = page.locator('[data-task-row]').first();
      await row.tap();
      await at(page, `/tasks/${running}`);
      assert.equal(await back(page).getAttribute('aria-label'), `Back to E${epic}`);
      await bar(page).getByRole('button', { name: 'Open chat' }).tap();
      await at(page, taskWindow);
      assert.equal(await back(page).getAttribute('aria-label'), `Back to T${running}`);
      assert.equal(await title(page).innerText(), TASK);
      await bar(page).getByRole('button', { name: 'Terminal', exact: true }).tap();
      await at(page, `${taskWindow}?terminal`);
      assert.equal(await back(page).getAttribute('aria-label'), 'Back to Chat');
      await type(page).waitFor();
      // The same steps with the button as with the browser's own Back.
      const way = [taskWindow, `/tasks/${running}`, `/epics/${epic}`, '/'];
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
      assert.equal(await back(swiped).getAttribute('aria-label'), 'Back to Overview');
      await swiped.goBack();
      await at(swiped, '/');
      // A notification pressed while the app is open.
      await goToPane(swiped, pane);
      await at(swiped, taskWindow);
      await back(swiped).tap();
      await at(swiped, '/');
      await swiped.close();
    });

    await step(`${name}: Back restores the scroll, also after a tap right after it, and an expanded list`, async () => {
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
          finished_at: Date.now() / 1000 - i,
          epic: null,
        }));
        useStore.setState({ tasks: [...tasks, ...finished] });
      });
      const more = page.getByRole('button', { name: /^Show \d+ more$/ });
      await more.tap();
      const row = page.getByRole('button', { name: /Finished 17/ });
      await row.waitFor();
      const list = page.locator('[data-phone-page] [data-keep-scroll]');
      // In one task, before the scroll event.
      const top = await list.evaluate((el) => {
        el.scrollTop = 1234;
        [...el.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent?.startsWith('Finished 9'))!.click();
        return 1234;
      });
      await at(page, '/tasks/109');
      await back(page).tap();
      await at(page, '/');
      assert(await row.isVisible());
      assert.equal(await list.evaluate((el) => el.scrollTop), top);
      // A place opened anew starts at its top.
      await bar(page).getByRole('button', { name: 'More' }).tap();
      await at(page, '/more');
      assert.equal(await list.evaluate((el) => el.scrollTop), 0);
      await page.goBack();
      await at(page, '/');
      assert.equal(await list.evaluate((el) => el.scrollTop), top);
      await page.close();
    });

    await step(`${name}: Back restores a list's search and scroll`, async () => {
      const page = await open(context, '/more');
      await page.getByRole('button', { name: /^Tasks/ }).tap();
      await at(page, '/tasks');
      const filter = page.locator('[data-page-filter] input');
      await filter.fill('Draft 1');
      await page.locator('[data-task-row]', { hasText: 'Draft 12' }).tap();
      await poll(() => /\/tasks\/\d+$/.test(page.url()));
      await settled(page);
      await back(page).tap();
      await at(page, '/tasks');
      assert.equal(await filter.inputValue(), 'Draft 1');
      // Also from another kind of place, and other lists.
      const go = (route: string) =>
        page.evaluate(async (route) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().navigateFn(route);
        }, route);
      for (const [list, text] of [
        ['/tasks', 'Draft 1'],
        ['/epics', 'settings'],
        ['/workspaces', 'move'],
      ] as const) {
        await go(list);
        await at(page, list);
        await filter.fill(text);
        for (const place of [plainWindow, '/usage', '/']) {
          await go(place);
          await at(page, place);
          await page.goBack();
          await at(page, list);
          assert.equal(await filter.inputValue(), text, `${list} after ${place}`);
        }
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
      // A search needs the room: neither Back nor keys.
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateFn('/tasks');
      });
      await page.locator('[data-page-filter] input').tap();
      await keyboard(page, 'ios', PORTRAIT, 280);
      await bar(page).waitFor({ state: 'hidden' });
      assert.equal(await title(page).innerText(), 'Tasks');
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
      assert.equal(own(), 1);
      for (const [place, leave] of [
        ['/', () => back(page).tap()],
        [
          '/tasks',
          () =>
            page.evaluate(async () => {
              const { useStore } = await import('/src/state/store.tsx' as string);
              useStore.getState().navigateFn('/tasks');
            }),
        ],
      ] as const) {
        await fit.tap();
        await poll(async () => (await cols(desktop)) < 60, { message: 'the phone never fitted it' });
        await leave();
        await at(page, place);
        await poll(async () => (await cols(desktop)) === full, { message: `${place} keeps the phone's fit` });
        if (place === '/') await page.getByRole('button', { name: `Session homelab, window fit-${name}` }).tap();
        else await back(page).tap();
        await at(page, route);
        await fit.waitFor();
        assert.equal(await mark(), 'yes,true');
        assert.equal(own(), 1);
        assert.equal(closed, 0);
      }

      // The window's name lists the others. One takes this one's place, so Back still leaves.
      const switcher = place(page).getByRole('button', { name: /Go to another window$/ });
      await switcher.tap();
      const sheet = page.getByRole('menu', { name: 'Go to another window' });
      await sheet.waitFor();
      await settled(page);
      assert.deepEqual(await touchMisses(sheet.getByRole('menuitem')), []);
      if (shots) await page.screenshot({ path: `${shots}windows-${name}-390.png` });
      await sheet.getByRole('menuitem', { name: new RegExp(TASK) }).tap();
      await poll(() => page.url().includes(taskWindow));
      await settled(page);
      assert.equal(await back(page).getAttribute('aria-label'), 'Back to Overview');
      // Its panes too.
      await goToPane(page, homelab.pane_id);
      await at(page, plainWindow);
      for (const number of [0, 1]) {
        await switcher.tap();
        await sheet.waitFor();
        await sheet
          .getByRole('menuitem')
          .filter({ hasText: `Pane ${number}` })
          .tap();
        await poll(async () => (await switcher.innerText()).includes(`pane ${number}`));
      }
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
