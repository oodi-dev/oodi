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

/** What the position should be, from wterm's rows. */
const expected = (page: Page) =>
  page.evaluate(() => {
    const term = window.terminal;
    const total = term.rowCount - term.rows;
    const { scrollHeight, scrollTop, clientHeight } = term.element;
    const above = Math.round((scrollHeight - clientHeight - scrollTop) / term.measureCell()!.height);
    const format = (n: number) => n.toLocaleString('en-US');
    return `${format(scrollTop < 1 ? total : above)} / ${format(total)}`;
  });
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
    const shows = (text: string | RegExp) =>
      poll(async () => (await position.count()) === 1 && (await position.innerText()).trim().match(text) !== null, {
        message: `never showed ${text}`,
      });
    const size = () => page.evaluate(() => [window.terminal.cols, window.terminal.rows]);
    const name = (what: string) => `${engine.name()} ${what}`;

    await step(name('hides the position at the bottom and shows it scrolled up'), async () => {
      await run('clear; seq 1 3000');
      await poll(async () => (await lines(page)) > 2900);
      await settled(page);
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
      await page.mouse.wheel(0, -400);
      await position.waitFor();
      await settled(page);
      await shows(`^${await expected(page)}$`);
      await page.mouse.wheel(0, 4000);
      await position.waitFor({ state: 'detached' });
      await page.evaluate(() => window.terminal.scrollPages(-2));
      await position.waitFor();
      await settled(page);
      await shows(`^${await expected(page)}$`);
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
      const text = await expected(page);
      assert(Number(text.split(' ')[0].replace(',', '')) >= 600, text);
      await shows(`^${text}$`);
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
      await run('seq 1 200');
      await settled(page);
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
      await shows(`^${await expected(page)}$`);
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
  } finally {
    await browser.close();
  }
}
