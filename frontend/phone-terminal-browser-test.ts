/** A desktop and a phone share a PTY. OODI_PHONE_TERMINAL_SHOTS saves the phone at each size. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Page, type WebSocketRoute } from 'playwright';
import {
  engines,
  launchBrowser,
  poll,
  schemes,
  setColorScheme,
  settled,
  signIn,
  showAgentEpic,
  step,
  waitForAsync,
} from './browser-test-utils';
import type { PaneTerminal } from './src/lib/paneTerminal';

declare global {
  interface Window {
    terminal: PaneTerminal;
    sizes: number[][];
  }
}

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const shots = process.env.OODI_PHONE_TERMINAL_SHOTS;
const portrait = { width: 390, height: 844 };
const sizes = [portrait, { width: 320, height: 568 }, { width: 844, height: 390 }];
const dir = mkdtempSync(path.join(tmpdir(), 'phone-terminal-'));
const program = path.join(dir, 'screen.py');
// A real SIGWINCH redraw. Put a mark in the last cell to catch stale rows or columns.
writeFileSync(
  program,
  String.raw`
import os, signal, tty
def draw(*args):
    w, h = os.get_terminal_size()
    print(f"\033[2J\033[HGrid {w}x{h}\033[{h};{w}H#\033[{h};1H", end="", flush=True)
for i in range(120):
    print(f"Build {i:03}    Checking terminal rendering and input across devices")
print("Ready for input", flush=True)
tty.setraw(0)
while True:
    c = os.read(0, 1)
    if c == b"%": break
    os.write(1, c)
print("\033[?1049h\033[?1000h\033[?1006h", end="")
signal.signal(signal.SIGWINCH, draw)
report = ""
draw()
while True:
    c = os.read(0, 1)
    if c == b"M" or c == b"m":
        print("\0337\033[2;1H\033[K" + report + "\0338", end="", flush=True)
    elif c == b"\033":
        report = ""
    else:
        report += c.decode()
`,
);

async function connect(page: Page, name: string, phone = false) {
  await signIn(page, url + '/s/' + name);
  await page.locator('[data-pane-terminal]:visible').waitFor();
  if (phone) await page.getByRole('button', { name: 'Type', exact: true }).tap();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const term = [...useStore.getState().terminals.values()][0] as PaneTerminal;
    if (!term || !term.element.contains(document.activeElement)) return false;
    window.terminal = term;
    window.sizes = [];
    term.onResize((cols, rows) => window.sizes.push([cols, rows]));
    return true;
  });
  await settled(page);
}

const grid = (page: Page) => page.evaluate(() => [window.terminal.cols, window.terminal.rows]);
const history = (page: Page) =>
  page.evaluate(() => {
    const t = window.terminal;
    return { lines: t.readLines().slice(0, t.rowCount - t.rows), top: t.element.scrollTop };
  });
const hide = (page: Page, hidden: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
    Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

async function swipe(page: Page, sideways: boolean, x = 255) {
  const session = await page.context().newCDPSession(page);
  const start = Date.now() - 120;
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', i: number) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      timestamp: (start + i * 20) / 1000,
      touchPoints: type === 'touchEnd' ? [] : [{ x: x - (sideways ? i * 25 : 0), y: 200 + (sideways ? 0 : i * 20) }],
    });
  await send('touchStart', 0);
  for (let i = 1; i <= 5; i++) await send('touchMove', i);
  await send('touchEnd', 6);
  await session.detach();
}

try {
  // Before any other sessions exist, the server replaces session 0 when its shell exits.
  for (const engine of engines) {
    await step(engine.name() + ' returns to Terminals when the last session is replaced', async () => {
      const browser = await launchBrowser(engine);
      try {
        const phone = await browser.newPage({ viewport: portrait, hasTouch: true, isMobile: true });
        await signIn(phone, url + '/terminals');
        const row = phone.getByRole('list', { name: 'Sessions' }).getByRole('button', { name: '0 Shell' });
        await row.tap();
        await phone.getByRole('button', { name: 'Back to Terminals' }).waitFor();
        const pane = await phone.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          return useStore.getState().allSessions[0].windows[0].panes[0].id;
        });
        const response = await fetch(url + '/api/panes/' + pane + '/input', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + process.env.OODI_AUTH_TOKEN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'exit', keys: ['Enter'] }),
        });
        assert(response.ok, await response.text());
        await row.waitFor();
        assert.equal(phone.url(), url + '/terminals');
        assert.equal(await phone.evaluate(() => window.history.state.idx), 0);
      } finally {
        await browser.close();
      }
    });
  }

  for (const engine of engines) {
    const browser = await launchBrowser(engine);
    try {
      const name = 'build-' + engine.name();
      const response = await fetch(url + '/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ name }),
        headers: { Authorization: 'Bearer ' + process.env.OODI_AUTH_TOKEN, 'Content-Type': 'application/json' },
      });
      assert(response.ok, await response.text());
      const desktop = await browser.newPage({ viewport: { width: 1400, height: 850 } });
      const phone = await browser.newPage({ viewport: portrait, isMobile: true, hasTouch: true });
      const errors: string[] = [];
      for (const page of [phone, desktop]) page.on('pageerror', (error) => errors.push(error.message));
      const sockets: WebSocketRoute[][] = [];
      const claims: string[] = [];
      await phone.routeWebSocket(/\/ws\/pane\//, (socket) => {
        const server = socket.connectToServer();
        sockets.push([socket, server]);
        socket.onMessage((data) => {
          if (typeof data === 'string' && JSON.parse(data).type === 'claim') claims.push(data);
          server.send(data);
        });
      });
      await connect(desktop, name);
      const original = await grid(desktop);
      assert(original[0] > 100);
      await desktop.evaluate((file) => window.terminal.paste("python3 -u '" + file + "'"), program);
      await desktop.keyboard.press('Enter');
      await desktop.getByText('Ready for input').waitFor();
      await desktop.evaluate(() => {
        window.terminal.element.scrollTop = 150;
      });
      await settled(desktop);
      const beforeHistory = await history(desktop);
      assert(beforeHistory.lines.length > 50 && beforeHistory.top > 0);
      const fit = phone.getByRole('button', { name: 'Fit to phone' });
      const following = async () => {
        await fit.waitFor();
        await phone.getByText(original[0] + ' columns, sized by your desktop').waitFor();
        assert.deepEqual(await grid(phone), original);
      };
      const reconnect = async () => {
        const count = sockets.length;
        await Promise.all(sockets[count - 1].map((socket) => socket.close()));
        await poll(() => sockets.length === count + 1);
        await following();
      };
      await step(engine.name() + ' keeps the grid under Recent windows', async () => {
        await desktop.keyboard.press('Control+a');
        await desktop.keyboard.press('w');
        const hidden = desktop.locator('[data-recent-windows]');
        await hidden.waitFor({ state: 'attached' });
        await settled(desktop);
        await desktop.keyboard.press('Escape');
        await hidden.waitFor({ state: 'detached' });
        await settled(desktop);
        assert.deepEqual(await history(desktop), beforeHistory);
        assert.deepEqual(await desktop.evaluate(() => window.sizes), []);
      });

      await connect(phone, name, true);
      await following();
      await step(engine.name() + ' follows through rotation and both color schemes', async () => {
        for (const scheme of schemes) {
          await setColorScheme(phone, scheme);
          for (const size of sizes) {
            await phone.setViewportSize(size);
            await settled(phone);
            await following();
            const box = (await fit.boundingBox())!;
            assert(box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= size.width);
            assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (shots)
              await phone.screenshot({ path: shots + '-' + engine.name() + '-' + size.width + '-' + scheme + '.png' });
          }
        }
        // Width can change first and briefly match a tablet.
        await phone.setViewportSize({ width: 844, height: 844 });
        await phone.getByRole('button', { name: 'Fit to this screen' }).waitFor();
        await phone.setViewportSize(portrait);
        await settled(phone);
        await following();
      });

      const focused = () => phone.evaluate(() => window.terminal.element.contains(document.activeElement));
      const keyboard = { ...portrait, height: 480 };
      const cursorVisible = () =>
        waitForAsync(phone, () => {
          const term = window.terminal;
          const box = term.element.parentElement!.getBoundingClientRect();
          const rect = term.cursorRect();
          return (
            rect.left >= box.left && rect.right <= box.right + 1 && rect.top >= box.top && rect.bottom <= box.bottom + 1
          );
        });
      const openKeyboard = async () => {
        await phone.evaluate(() => window.terminal.blur());
        await phone.touchscreen.tap(130, 200);
        await poll(focused);
        await phone.setViewportSize(keyboard);
        await settled(phone);
        await cursorVisible();
        await phone.setViewportSize(portrait);
        await settled(phone);
      };
      await step(engine.name() + ' keeps the prompt above the keyboard before typing', async () => {
        await phone.evaluate(() => window.terminal.scrollToBottom());
        await openKeyboard();
        await phone.evaluate(() => {
          window.terminal.element.scrollTop = 150;
        });
        await phone.setViewportSize(keyboard);
        await settled(phone);
        assert.equal((await history(phone)).top, 150);
        await phone.setViewportSize(portrait);
        await settled(phone);
      });

      await step(engine.name() + ' pans, reads history and types', async () => {
        const term = phone.locator('[data-pane-terminal]');
        const view = term.locator('..');
        await term.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        const bottom = await term.evaluate((el) => el.scrollTop);
        assert(bottom > 100);
        if (engine === chromium) {
          await swipe(phone, true);
          // Travel beyond the finger's 125px with momentum.
          await poll(async () => (await view.evaluate((el) => el.scrollLeft)) > 125);
          await swipe(phone, false);
        } else {
          // Playwright WebKit has no swipe input.
          await view.evaluate((el) => {
            el.scrollLeft = 180;
          });
          await term.evaluate((el) => {
            el.scrollTop -= 100;
          });
        }
        await poll(async () => (await term.evaluate((el) => el.scrollTop)) < bottom - 50);
        assert((await view.evaluate((el) => el.scrollLeft)) > 100);
        assert.deepEqual(await phone.evaluate(() => [scrollX, scrollY]), [0, 0]);
        await phone.touchscreen.tap(130, 200);
        await phone.evaluate(() => window.terminal.paste('a'.repeat(85)));
        await phone.keyboard.type('typed');
        await waitForAsync(phone, () => window.terminal.readLines().at(-1)?.endsWith('typed'));
        await cursorVisible();
        await hide(phone, true);
        await hide(phone, false);
        await settled(phone);
        await following();
        assert.equal(sockets.length, 1);
        await reconnect();
        assert(await phone.evaluate(() => window.terminal.element.isConnected));
        assert.deepEqual(await history(desktop), beforeHistory);
        assert.deepEqual(await desktop.evaluate(() => window.sizes), []);
        assert.deepEqual(claims, []);
      });

      if (engine === chromium) {
        await step('on a small tablet, swiping down at the top of history returns to the page', async () => {
          // Its own pane, as a tablet takes its size.
          const post = async (route: string, body: object) => {
            const response = await fetch(url + '/api/' + route, {
              method: 'POST',
              body: JSON.stringify(body),
              headers: { Authorization: 'Bearer ' + process.env.OODI_AUTH_TOKEN, 'Content-Type': 'application/json' },
            });
            assert(response.ok, route);
            return response;
          };
          const { pane_id: pane } = (await (await post('sessions', { name: 'swiped' })).json()) as { pane_id: string };
          await post(`panes/${pane}/input`, { text: 'seq 200', keys: ['Enter'] });
          const other = await browser.newPage({ viewport: { width: 780, height: 800 }, hasTouch: true, isMobile: true });
          await signIn(other, url + '/epics');
          await settled(other);
          await showAgentEpic(other, 1, pane);
          const detail = other.locator('[data-epic-page]');
          // The replay's last render goes to the bottom.
          const term = detail.locator('[data-pane-terminal]');
          await poll(async () => {
            await term.evaluate((el) => (el.scrollTop = 0));
            await settled(other);
            return term.evaluate((el) => el.scrollTop === 0);
          });
          // Its middle, right of the list.
          const box = (await term.boundingBox())!;
          const x = box.x + box.width / 2;
          const before = await detail.evaluate((el, x) => {
            const term = el.querySelector<HTMLElement>('[data-pane-terminal]')!;
            (document.activeElement as HTMLElement)?.blur();
            el.scrollTop = el.scrollHeight;
            term.scrollTop = 0;
            if (!term.contains(document.elementFromPoint(x, 200)) || term.scrollHeight <= term.clientHeight)
              throw new Error('swipe must start on history');
            return el.scrollTop;
          }, x);
          await swipe(other, false, x);
          const tops = () =>
            detail.evaluate((el) => [el.scrollTop, el.querySelector('[data-pane-terminal]')!.scrollTop]);
          let now: number[] = [];
          await poll(async () => (now = await tops())[0] < before - 50, {
            message: () => `the page stays at ${now[0]} of ${before}, the terminal at ${now[1]}`,
          });
          await other.close();
        });
      }

      const redraw = async (size: number[], pages = [desktop, phone]) => {
        for (const page of pages) {
          await waitForAsync(
            page,
            ([cols, rows]) => {
              const t = window.terminal;
              const lines = t.readLines();
              return (
                t.usingAltScreen() &&
                lines[0] === 'Grid ' + cols + 'x' + rows &&
                lines[rows - 1]?.[cols - 1] === '#' &&
                t.element.textContent?.includes(lines[0])
              );
            },
            size,
          );
        }
      };
      await step(engine.name() + ' sends the scrolled cell to a mouse program', async () => {
        await phone.keyboard.type('%');
        await redraw(original);
        await openKeyboard();
        const view = phone.locator('[data-pane-terminal]').locator('..');
        await view.evaluate((el) => el.scrollTo(0, 0));
        await settled(phone);
        if (engine === chromium) {
          // A tap during momentum only stops the pan.
          const pan = await view.evaluateHandle((el) => {
            const state = { end: 0 };
            el.addEventListener(
              'scrollend',
              () => {
                state.end = el.scrollLeft;
              },
              { once: true },
            );
            return state;
          });
          await swipe(phone, true);
          await poll(() => pan.evaluate(({ end }) => end > 125));
        } else {
          await view.evaluate((el) => {
            el.scrollLeft = 400;
          });
        }
        const point = await view.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const cell = window.terminal.measureCell()!;
          const col = Math.floor((el.scrollLeft + box.width / 2) / cell.width);
          return {
            x: box.left + (col + 0.5) * cell.width - el.scrollLeft,
            y: box.top + cell.height * 3.5,
            column: col + 1,
          };
        });
        assert(point.x > 0 && point.x < portrait.width);
        await phone.touchscreen.tap(point.x, point.y);
        const reported = (button: number) =>
          waitForAsync(
            phone,
            (report) => window.terminal.readLines()[1] === report,
            '[<' + button + ';' + point.column + ';4',
          );
        await reported(0);
        await phone.evaluate(({ x, y }) => {
          const t = window.terminal;
          const touch = (type: string, clientX: number, clientY: number) => {
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperty(event, 'touches', { value: [{ clientX, clientY }] });
            return t.element.dispatchEvent(event);
          };
          touch('touchstart', x, y);
          if (!touch('touchmove', x - 50, y + 3)) throw new Error('horizontal swipe canceled');
          touch('touchend', x - 50, y);
          touch('touchstart', x, y + t.measureCell()!.height);
          touch('touchmove', x, y);
          touch('touchend', x, y);
        }, point);
        await reported(65);
        assert.deepEqual(await desktop.evaluate(() => window.sizes), []);
        assert.deepEqual(claims, []);
      });

      await step(engine.name() + ' parks the desktop on Recent windows and restores its grid', async () => {
        await desktop.keyboard.press('Control+a');
        await desktop.keyboard.press('w');
        await desktop.locator('[data-recent-windows]').waitFor();
        await waitForAsync(phone, () => window.terminal.cols < 60);
        await desktop.keyboard.press('Escape');
        await following();
        await redraw(original);
      });

      const fitPhone = async () => {
        const hadFocus = await focused();
        await fit.tap();
        await fit.waitFor({ state: 'detached' });
        await waitForAsync(phone, () => window.terminal.cols < 60);
        await redraw(await grid(phone));
        assert.equal(await focused(), hadFocus, 'Fit to phone changed keyboard focus');
      };
      await step(engine.name() + ' fits, yields, sleeps and reconnects', async () => {
        await phone.evaluate(() => window.terminal.blur());
        assert(!(await focused()));
        await fitPhone();
        for (const size of [sizes[2], { width: 844, height: 844 }, portrait]) {
          await phone.setViewportSize(size);
          await settled(phone);
          await waitForAsync(phone, () => {
            const t = window.terminal;
            const fits = t.proposeDimensions();
            return fits && t.cols === fits.cols && t.rows === fits.rows;
          });
          await redraw(await grid(phone));
          assert.equal(await fit.count(), 0);
        }
        await desktop.keyboard.press('Shift');
        await following();
        await redraw(original);
        await phone.evaluate(() => window.terminal.focus());
        assert(await focused());
        await fitPhone();
        await hide(phone, true);
        await redraw(original, [desktop]);
        await hide(phone, false);
        await redraw(original);
        await following();
        await fitPhone();
        // The network can come back just after the user fits again.
        const fitted = await grid(phone);
        await phone.evaluate(() => window.dispatchEvent(new Event('online')));
        await settled(phone);
        await settled(desktop);
        assert.deepEqual(await grid(desktop), fitted);
        assert.deepEqual(await grid(phone), fitted);
        await reconnect();
        await redraw(original);
        assert.equal(claims.length, 3);
        await fitPhone();
        await phone.evaluate(() => {
          Object.defineProperty(document, 'hasFocus', { value: () => false, configurable: true });
          window.dispatchEvent(new Event('blur'));
        });
        await redraw(original);
        await phone.evaluate(() => {
          delete (document as { hasFocus?: unknown }).hasFocus;
          window.dispatchEvent(new Event('focus'));
        });
        await following();
        await desktop.close();
        await waitForAsync(phone, () => window.terminal.cols < 60);
        const returning = await browser.newPage({ viewport: { width: 1400, height: 850 } });
        await connect(returning, name);
        await following();
        assert.deepEqual(errors, []);
      });
    } finally {
      await browser.close();
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
