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
    print(f"\033[2J\033[HGrid {w}x{h}\033[{h};{w}H#\033[H", end="", flush=True)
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
        print("\033[2;1H" + report, end="", flush=True)
    elif c == b"\033":
        report = ""
    else:
        report += c.decode()
`,
);

async function connect(page: Page, name: string) {
  await signIn(page, url + '/s/' + name);
  await page.locator('[data-pane-terminal]:visible').waitFor();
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

async function swipe(page: Page, sideways: boolean) {
  const session = await page.context().newCDPSession(page);
  const start = Date.now() - 120;
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', i: number) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      timestamp: (start + i * 20) / 1000,
      touchPoints: type === 'touchEnd' ? [] : [{ x: 255 - (sideways ? i * 25 : 0), y: 200 + (sideways ? 0 : i * 20) }],
    });
  await send('touchStart', 0);
  for (let i = 1; i <= 5; i++) await send('touchMove', i);
  await send('touchEnd', 6);
  await session.detach();
}

try {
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
      const before = await history(desktop);
      assert(before.lines.length > 50 && before.top > 0);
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
      await connect(phone, name);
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
        await waitForAsync(phone, () => {
          const term = window.terminal;
          const box = term.element.parentElement!.getBoundingClientRect();
          const rect = term.cursorRect();
          return (
            term.readLines().at(-1)?.endsWith('typed') &&
            rect.left >= box.left &&
            rect.right <= box.right + 1 &&
            rect.top >= box.top &&
            rect.bottom <= box.bottom + 1
          );
        });
        await hide(phone, true);
        await hide(phone, false);
        await settled(phone);
        await following();
        assert.equal(sockets.length, 1);
        await reconnect();
        assert(await phone.evaluate(() => window.terminal.element.isConnected));
        assert.deepEqual(await history(desktop), before);
        assert.deepEqual(await desktop.evaluate(() => window.sizes), []);
        assert.deepEqual(claims, []);
      });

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
        await phone.evaluate(() => {
          const view = window.terminal.element.parentElement!;
          view.scrollLeft = 400;
          view.scrollTop = 0;
        });
        await settled(phone);
        const point = await phone.evaluate(() => {
          const term = window.terminal;
          const box = term.element.getBoundingClientRect();
          const cell = term.measureCell()!;
          return { x: box.left + cell.width * 65.5, y: box.top + cell.height * 3.5 };
        });
        assert(point.x > 0 && point.x < portrait.width);
        await phone.touchscreen.tap(point.x, point.y);
        await waitForAsync(phone, () => window.terminal.readLines()[1].includes('[<0;66;4'));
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
        await waitForAsync(phone, () => window.terminal.readLines()[1].includes('[<65;66;4'));
        assert.deepEqual(await desktop.evaluate(() => window.sizes), []);
        assert.deepEqual(claims, []);
      });

      const fitPhone = async () => {
        await fit.tap();
        await fit.waitFor({ state: 'detached' });
        await waitForAsync(phone, () => window.terminal.cols < 60);
        await redraw(await grid(phone));
      };
      await step(engine.name() + ' fits, yields, sleeps and reconnects', async () => {
        await fitPhone();
        await desktop.keyboard.press('Shift');
        await following();
        await redraw(original);
        await fitPhone();
        await hide(phone, true);
        await redraw(original, [desktop]);
        await hide(phone, false);
        await redraw(original);
        await following();
        await fitPhone();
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
