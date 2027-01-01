/** How far a terminal is scrolled up, and native scroll bars. OODI_SCROLL_SHOTS saves the terminal in each engine and scheme. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Locator, type Page } from 'playwright';
import {
  command,
  engines,
  hasFocus,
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
  }
}

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const shots = process.env.OODI_SCROLL_SHOTS;
const headers = { Authorization: `Bearer ${process.env.OODI_AUTH_TOKEN}` };
const NAME = /^Scroll to bottom, [\d,]+ \/ [\d,]+$/;

const useTerminal = (page: Page, id: string) =>
  waitForAsync(
    page,
    async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      window.terminal = useStore.getState().terminals.get(id);
      return window.terminal?.element.checkVisibility({ visibilityProperty: true });
    },
    id,
  );

/** Native scrolling can continue after settled(). Read the button and wterm's rows together. */
const readPosition = (buttons: Element[]) => {
  if (buttons.length !== 1) return null;
  const term = window.terminal;
  const total = term.rowCount - term.rows;
  const { scrollHeight, scrollTop, clientHeight } = term.element;
  const above = scrollTop < 1 ? total : Math.round((scrollHeight - clientHeight - scrollTop) / term.measureCell()!.height);
  const format = (n: number) => n.toLocaleString('en-US');
  const expected = `${format(above)} / ${format(total)}`;
  return { above, expected, actual: (buttons[0] as HTMLElement).innerText.trim() };
};
const scrollUp = (page: Page, lines: number) =>
  page.evaluate((lines) => {
    const { element } = window.terminal;
    element.scrollTop = element.scrollHeight - element.clientHeight - lines * window.terminal.measureCell()!.height;
  }, lines);
const lines = (page: Page) => page.evaluate(() => window.terminal.rowCount - window.terminal.rows);
const overlaps = async (a: Locator, b: Locator) => {
  const [p, q] = [(await a.boundingBox())!, (await b.boundingBox())!];
  return p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
};

for (const engine of engines) {
  // Playwright hides Chromium's scroll bars.
  const browser = await launchBrowser(engine, engine === chromium ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await signIn(page, url);
    const id = (await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return [...useStore.getState().terminals.keys()][0];
    })) as string;
    await useTerminal(page, id);
    await settled(page);
    const pane = page.locator(`[data-pane-id="${id}"]`);
    const position = pane.getByRole('button', { name: NAME });
    const input = pane.locator('[data-pane-terminal] textarea');
    const run = async (text: string) => {
      const response = await page.request.post(`${url}/api/panes/${id}/input`, { headers, data: { text: `${text}\r` } });
      assert(response.ok(), await response.text());
    };
    const outputAtBottom = async (count: number, clear = false) => {
      // The previous engine's scrollback can already be longer than this sequence.
      const marker = `done-${engine.name()}-${count}`;
      await run(`${clear ? 'clear; ' : ''}seq 1 ${count}; printf 'done-%s-%s' ${engine.name()} ${count}`);
      await poll(async () => (await pane.locator('[data-pane-terminal]').innerText()).includes(marker), {
        message: `never rendered ${marker}`,
      });
      await settled(page);
    };
    const shows = (text: string | RegExp) =>
      poll(async () => (await position.count()) === 1 && (await position.innerText()).trim().match(text) !== null, {
        message: `never showed ${text}`,
      });
    const showsPosition = (minAbove = 1) => {
      let last: ReturnType<typeof readPosition> = null;
      return poll(
        async () => {
          last = await position.evaluateAll(readPosition);
          return last && last.above >= minAbove && last.actual === last.expected;
        },
        { message: () => `expected a matching position at least ${minAbove} lines up: ${JSON.stringify(last)}` },
      );
    };
    const size = () => page.evaluate(() => [window.terminal.cols, window.terminal.rows]);
    const name = (what: string) => `${engine.name()} ${what}`;

    await step(name('hides the position at the bottom and shows it scrolled up'), async () => {
      await outputAtBottom(3000, true);
      assert((await lines(page)) > 2900);
      assert.equal(await position.count(), 0);
      const before = await size();
      const total = (await lines(page)).toLocaleString('en-US');
      await scrollUp(page, 1240);
      await shows(`^1,240 / ${total}$`);
      assert.equal(await position.getAttribute('aria-label'), `Scroll to bottom, 1,240 / ${total}`);
      assert(!(await overlaps(position, pane.locator('[data-pane-terminal]'))), 'it covers output');
      await page.evaluate(() => (window.terminal.element.scrollTop = 0));
      await shows(`^${total} / ${total}$`);
      assert.deepEqual(await size(), before);
    });

    await step(name('follows the wheel and the scroll keys'), async () => {
      await position.click();
      await position.waitFor({ state: 'detached' });
      const box = (await pane.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const wheelPixels = 400;
      const { cellHeight, pageHeight } = await page.evaluate(() => ({
        cellHeight: window.terminal.measureCell()!.height,
        pageHeight: window.terminal.element.clientHeight,
      }));
      // Require the full rows requested, even if the button matches mid-scroll.
      await page.mouse.wheel(0, -wheelPixels);
      await position.waitFor();
      await settled(page);
      await showsPosition(Math.floor(wheelPixels / cellHeight));
      await page.mouse.wheel(0, 4000);
      await position.waitFor({ state: 'detached' });
      await page.evaluate(() => window.terminal.scrollPages(-2));
      await position.waitFor();
      await settled(page);
      await showsPosition(Math.floor((2 * pageHeight) / cellHeight));
    });

    await step(name('stays right as output arrives, without rendering the pane'), async () => {
      await scrollUp(page, 100);
      await shows('^100 / ');
      const total = await lines(page);
      const row = () =>
        page.evaluate(() => window.terminal.readRow(window.terminal.viewportTop() + 1).text.trim());
      const reading = await row();
      await run('seq 1 500');
      await poll(async () => (await lines(page)) >= total + 500);
      await settled(page);
      await showsPosition(600);
      assert.equal(await row(), reading, 'the reader lost their place');
      // Only its text changes while it shows.
      await page.evaluate((id) => {
        const root = document.querySelector(`[data-pane-id="${id}"]`)!;
        const counted = window as unknown as { changes: string[] };
        counted.changes = [];
        new MutationObserver((records) => {
          for (const { target } of records) {
            const el = target instanceof Element ? target : target.parentElement!;
            if (!el.closest('[data-pane-terminal]')) counted.changes.push(el.closest('[data-scroll-position]') ? 'position' : el.outerHTML);
          }
        }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
      }, id);
      for (const up of [200, 300, 400]) {
        await scrollUp(page, up);
        await shows(`^${up} / `);
      }
      const changes = await page.evaluate(() => (window as unknown as { changes: string[] }).changes);
      assert(changes.length > 0 && changes.every((change) => change === 'position'), JSON.stringify(changes));
    });

    await step(name('goes to the bottom on click and leaves the focus in the terminal'), async () => {
      await input.focus();
      await position.click();
      await position.waitFor({ state: 'detached' });
      assert(await hasFocus(input));
      assert(await page.evaluate(() => {
        const { scrollHeight, scrollTop, clientHeight } = window.terminal.element;
        return scrollHeight - scrollTop - clientHeight < 5;
      }));
      await outputAtBottom(200);
      assert.equal(await position.count(), 0, 'output follows again');
      // By keyboard the focus goes back to the terminal too, as the button goes.
      await scrollUp(page, 50);
      await position.focus();
      await page.keyboard.press('Enter');
      await position.waitFor({ state: 'detached' });
      assert(await hasFocus(input));
    });

    await step(name('follows the search and keeps clear of its bar'), async () => {
      await page.keyboard.press('Control+a');
      await page.keyboard.press('/');
      const search = page.getByLabel('Search scrollback');
      await search.fill('2500');
      await position.waitFor();
      await settled(page);
      await showsPosition();
      for (const width of [1200, 420]) {
        await page.setViewportSize({ width, height: 800 });
        await settled(page);
        assert(!(await overlaps(position, page.locator('[data-pane-search]'))), `overlaps the search at ${width}px`);
      }
      await page.setViewportSize({ width: 1200, height: 800 });
      await settled(page);
      await position.click();
      await position.waitFor({ state: 'detached' });
      assert(await hasFocus(search), 'the search lost the focus');
      await search.press('Escape');
    });

    await step(name('is absent on the alternate screen'), async () => {
      await scrollUp(page, 50);
      await position.waitFor();
      await run(`printf '\\033[?1049h\\033[Hfull screen'; read x; printf '\\033[?1049l'`);
      await position.waitFor({ state: 'detached' });
      assert(await page.evaluate(() => window.terminal.usingAltScreen()));
      await run('');
      await waitForAsync(page, () => !window.terminal.usingAltScreen());
    });

    await step(name('fits the title bar without resizing the terminal'), async () => {
      await command(page, { type: 'update_config', update: { show_pane_titles: true } });
      await settled(page);
      const before = await size();
      await scrollUp(page, 50);
      await shows('^50 / ');
      await settled(page);
      assert.deepEqual(await size(), before);
      assert(await pane.locator('[data-pane-title-bar] [data-scroll-position]').isVisible());
      if (shots) await page.screenshot({ path: path.join(shots, `${engine.name()}-title.png`) });
      await command(page, { type: 'update_config', update: { show_pane_titles: false } });
      await settled(page);
    });

    await step(name('shows it beside a popup’s title'), async () => {
      await command(page, { type: 'open_popup', pane_id: id, command: 'seq 1 500; read x' });
      const popup = page.locator('[data-popup]');
      await poll(async () => (await popup.locator('[data-pane-terminal]').innerText()).includes('500'));
      await settled(page);
      await popup.locator('[data-pane-terminal]').hover();
      await page.mouse.wheel(0, -400);
      const button = popup.getByRole('button', { name: NAME });
      await button.waitFor();
      if (shots) await page.screenshot({ path: path.join(shots, `${engine.name()}-popup.png`) });
      await button.click();
      await button.waitFor({ state: 'detached' });
      await popup.getByRole('button', { name: 'Close popup' }).click();
      await popup.waitFor({ state: 'detached' });
    });

    await step(name('styles native scroll bars in each scheme'), async () => {
      for (const scheme of schemes) {
        await setColorScheme(page, scheme);
        const bars = await page.evaluate(() => {
          const color = (value: string) => {
            const probe = document.createElement('i');
            probe.style.color = value;
            document.body.append(probe);
            const { color } = getComputedStyle(probe);
            probe.remove();
            return color;
          };
          const scroller = document.createElement('div');
          scroller.style.cssText = 'position:fixed;inset:0 auto auto 0;width:100px;height:100px;overflow:auto';
          scroller.innerHTML = '<div style="height:1000px"></div>';
          document.body.append(scroller);
          const { scrollbarWidth, scrollbarColor } = getComputedStyle(scroller);
          const taken = scroller.offsetWidth - scroller.clientWidth;
          scroller.remove();
          return {
            width: scrollbarWidth,
            color: scrollbarColor,
            want: `${color('var(--color-border-emphasized)')} ${color('transparent')}`,
            taken,
            terminal: getComputedStyle(window.terminal.element).scrollbarWidth,
          };
        });
        console.log(scheme, bars);
        assert.equal(bars.width, 'thin');
        assert.equal(bars.color, bars.want);
        assert.equal(bars.terminal, 'none');
        await scrollUp(page, 50);
        await position.waitFor();
        if (shots) await page.screenshot({ path: path.join(shots, `${engine.name()}-${scheme}-terminal.png`) });
      }
      await page.emulateMedia({ forcedColors: 'active' });
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).scrollbarColor), 'auto');
      await page.emulateMedia({ forcedColors: null });
    });

    const atBottom = () =>
      page.evaluate(() => {
        const { scrollHeight, scrollTop, clientHeight } = window.terminal.element;
        return scrollHeight - scrollTop - clientHeight < 5;
      });
    await step(name('stays at the bottom, or in place, as the window shrinks'), async () => {
      const resize = async (height: number) => {
        await page.setViewportSize({ width: 1200, height });
        await waitForAsync(
          page,
          (height) => innerHeight === height && window.terminal.proposeDimensions()?.rows === window.terminal.rows,
          height,
        );
        await settled(page);
      };
      await page.evaluate(() => window.terminal.scrollToBottom());
      await position.waitFor({ state: 'detached' });
      for (const height of [790, 600, 500, 800]) {
        await resize(height);
        assert(await atBottom(), `left the bottom at ${height}px`);
        assert.equal(await position.count(), 0, `nobody scrolled up at ${height}px`);
      }
      await outputAtBottom(100);
      assert(await atBottom(), 'output is no longer followed');
      await scrollUp(page, 200);
      await position.waitFor();
      await resize(600);
      assert(!(await atBottom()), 'the reader lost their place');
      await showsPosition();
      await resize(800);
    });

    await step(name('follows a height change within one row'), async () => {
      const height = (px: number) =>
        page.evaluate((px) => {
          const term = window.terminal;
          term.element.style.height = `${term.rows * term.measureCell()!.height + px}px`;
        }, px);
      const rows = () => page.evaluate(() => [window.terminal.rows, window.terminal.rowCount]);
      // No output, scrolling or rendering follows the change.
      await height(20);
      await page.evaluate(() => window.terminal.scrollToBottom());
      await position.waitFor({ state: 'detached' });
      await settled(page);
      const before = await rows();
      await height(1);
      await settled(page);
      assert.equal(await position.count(), 0, 'nobody scrolled up');
      assert(await atBottom(), 'the last row is cut off');
      await scrollUp(page, 50);
      await shows('^50 / ');
      await height(20);
      await shows('^49 / ');
      assert.deepEqual(await rows(), before);
      await page.evaluate(() => (window.terminal.element.style.height = ''));
      await position.click();
      await position.waitFor({ state: 'detached' });
    });

    await step(name('leaves phones uncluttered'), async () => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      const phone = await context.newPage();
      await signIn(phone, new URL(page.url()).href);
      await useTerminal(phone, id);
      await settled(phone);
      await scrollUp(phone, 50);
      await settled(phone);
      assert(await phone.evaluate(() => window.terminal.scrollPosition()!.above > 0));
      assert.equal(await phone.locator('[data-scroll-position]').count(), 0);
      await context.close();
    });

    await step(name('stays in the strip, clear of controls, in split touch panes'), async () => {
      const split = async (count: number) => {
        await page.keyboard.press('Control+a');
        await page.keyboard.press('%');
        await poll(async () => (await page.locator('[data-pane-id]:visible').count()) === count);
        await settled(page);
      };
      await page.setViewportSize({ width: 1600, height: 1300 });
      await input.focus();
      await split(2);
      const context = await browser.newContext({ viewport: { width: 820, height: 600 }, hasTouch: true });
      const tablet = await context.newPage();
      await signIn(tablet, page.url());
      await useTerminal(tablet, id);
      assert(await tablet.evaluate(() => matchMedia('(pointer: coarse)').matches));
      // Typing on the desktop takes the size, so the tablet's pane is clipped.
      await pane.locator('[data-pane-terminal]').click();
      await page.keyboard.press('Shift');
      const desktopSize = await size();
      await waitForAsync(
        tablet,
        ([cols, rows]) => window.terminal.cols === cols && window.terminal.rows === rows,
        desktopSize,
      );
      await settled(tablet);
      const shown = tablet.locator(`[data-pane-id="${id}"]`);
      const button = shown.getByRole('button', { name: NAME });
      const clear = async (what: string, other?: Locator) => {
        await settled(tablet);
        const [box, strip] = [(await button.boundingBox())!, (await shown.boundingBox())!];
        assert(
          box.y >= strip.y && box.y + box.height <= strip.y + 24 && box.x >= strip.x,
          `${what}: it leaves the strip: ${JSON.stringify({ box, strip })}`,
        );
        assert(!(await overlaps(button, shown.locator('[data-pane-terminal]'))), `${what}: it covers output`);
        if (other) assert(!(await overlaps(button, other)), `${what}: they overlap`);
      };
      const count = async () => (await button.innerText()).split('/').map((n) => Number(n.replace(/\D/g, '')));

      // Every row scrolled counts, from the top on, including the live rows that are cut off.
      await tablet.evaluate(() => (window.terminal.element.scrollTop = 0));
      await button.waitFor();
      await settled(tablet);
      const [top, total] = await count();
      assert.equal(top, total);
      assert(total > (await lines(tablet)), 'the grid is not clipped');
      await tablet.evaluate(() => (window.terminal.element.scrollTop = 10 * window.terminal.measureCell()!.height));
      await poll(async () => Math.abs((await count())[0] - (total - 10)) <= 1, { message: 'the count stuck at the top' });
      await scrollUp(tablet, 5);
      await poll(async () => (await count())[0] === 5, { message: 'the count is wrong near the bottom' });
      await scrollUp(tablet, 1240);
      const fit = shown.getByRole('button', { name: 'Fit to this screen' });
      await fit.waitFor();
      await clear('clipped', fit);
      if (shots) await tablet.screenshot({ path: path.join(shots, `${engine.name()}-clipped.png`) });
      await fit.tap();
      await fit.waitFor({ state: 'detached' });

      await tablet.setViewportSize({ width: 820, height: 900 });
      for (const panes of [2, 3]) {
        if (panes === 3) {
          await input.focus();
          await split(3);
          // On touch, wterm goes to the bottom as the pane takes the focus. Have that behind us.
          await shown.locator('[data-pane-terminal]').tap();
          await waitForAsync(tablet, () => window.terminal.element.contains(document.activeElement));
        }
        await settled(tablet);
        await scrollUp(tablet, 1240);
        await button.waitFor();
        await tablet.evaluate(async (id) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().toggleLatex(id);
        }, id);
        const close = shown.getByRole('button', { name: 'Close LaTeX overlay' });
        await close.waitFor();
        await clear(`LaTeX in ${panes} panes`, close.locator('xpath=../..'));
        if (shots) await tablet.screenshot({ path: path.join(shots, `${engine.name()}-latex-${panes}.png`) });
        await close.tap();
        await tablet.evaluate(async (id) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          useStore.getState().setSearchPaneId(id);
        }, id);
        const search = shown.locator('[data-pane-search]');
        await search.waitFor();
        await clear(`search in ${panes} panes`, search);
        await search.getByRole('button', { name: 'Close search' }).tap();
      }
      await context.close();
      // One pane again, for the next engine.
      const ids = await page
        .locator('[data-pane-id]:visible')
        .evaluateAll((panes) => panes.map((el) => (el as HTMLElement).dataset.paneId));
      for (const other of ids.filter((other) => other !== id))
        await page.request.post(`${url}/api/panes/${other}/input`, { headers, data: { text: 'exit\r' } });
      await poll(async () => (await page.locator('[data-pane-id]:visible').count()) === 1);
    });
  } finally {
    await browser.close();
  }
}
