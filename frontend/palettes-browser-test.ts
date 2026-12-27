/**
 * Run with `bun browser-test-stack.ts palettes-browser-test.ts`. `OODI_TEST_SCHEME` and `OODI_TEST_DEVICE` run a
 * part of it, and `OODI_PALETTE_SCREENSHOTS` saves the palettes at that path prefix.
 */
// The command palette and Go to, in both color schemes, in Chromium on a desktop and WebKit on a tablet. Phones have neither.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit, type Locator } from 'playwright';
import {
  checkContrast, hasFocus, launchBrowser, poll, schemes, setColorScheme, settled, signIn, step, takesConversion, testDevices, touchMisses,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const shots = process.env.OODI_PALETTE_SCREENSHOTS;

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-palettes-')));
const repo = path.join(parent, 'engine');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
git('init', '-q', '-b', 'main');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'Initial');
const api = async (route: string, data: object) => {
  const response = await fetch(`${url}/api/${route}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const text = await response.text();
  assert(response.ok, text);
  return JSON.parse(text || '{}') as { id: number };
};
const epic = (await api('epics', { title: 'Revamp navigation' })).id;
const tasks: number[] = [];
for (const title of ['Unified navigation frame', 'Location bar', 'Navigation keys that work the same on every page and in every window']) {
  const task = await api('tasks', { title, body: '', repo, epic, draft: true, implementer: { cli: 'claude', model: null, effort: null } });
  tasks.push(task.id);
}

try {
  for (const { phone, options } of testDevices) {
    const device = phone ? 'tablet' : 'desktop';
    const use = phone ? { ...options, viewport: { width: 820, height: 1180 } } : options;
    const browser = await launchBrowser(phone ? webkit : undefined);
    try {
      for (const scheme of schemes) {
        const page = await browser.newPage({ ...use, colorScheme: scheme });
        page.setDefaultTimeout(10_000);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const on = (name: string) => `${name}, ${scheme}, on a ${device}`;
        const capture = async (name: string, target: Locator) => {
          await target.waitFor();
          await settled(page);
          await page.evaluate(() => document.fonts.ready);
          if (shots) await page.screenshot({ path: `${shots}-${device}-${scheme}-${name}.png`, animations: 'disabled' });
          await checkContrast(target, on(name));
          const { inside, still } = await target.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return {
              inside: box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth,
              still: Math.abs(box.height - 480) < 1 && Math.abs(box.top + box.bottom - innerHeight) <= 1,
            };
          });
          assert(inside && still, `${on(name)}: ${JSON.stringify(await target.boundingBox())}`);
          assert(await hasFocus(target.getByRole('combobox')), `${on(name)}: the field has the focus`);
          if (!phone) return;
          assert.deepEqual(await touchMisses(target.locator('footer button')), [], name);
          // Not `touchMisses`: WebKit's scrollbar lies over the ends of new results for a moment.
          const heights = await target.getByRole('option').evaluateAll((rows) => rows.map((row) => row.clientHeight));
          assert(heights.every((height) => height >= 44), `${name}: ${heights}`);
        };
        // A cold Vite takes a while.
        await page.goto(`${url}/s/0`, { timeout: 30_000 });
        // Leaving during its request is an error in WebKit.
        await page.getByLabel('Access token').waitFor();
        await signIn(page, `${url}/s/0`);
        await waitForAsync(page, async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const state = useStore.getState();
          return state.terminals.size > 0 && !!state.config && state.tasks.length === 3 && state.epics.length === 1;
        });
        await setColorScheme(page, scheme);
        const openPalette = () =>
          page.evaluate(async () => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            const { config, setOverlay } = useStore.getState();
            setOverlay({ mode: 'command', title: 'Commands', commands: config.commands });
          });
        const openGoTo = () =>
          page.evaluate(async () => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            useStore.getState().setGoToOpen(true);
          });
        const dialog = page.getByRole('dialog').filter({ visible: true });
        const field = dialog.getByRole('combobox');
        const options = dialog.getByRole('option');
        const closed = () => dialog.waitFor({ state: 'hidden' });
        /** The option the field points to, which is the one that looks and says so. */
        const highlighted = async (forced = false) => {
          const found = await field.evaluate((input) => {
            const dialog = input.closest('dialog')!;
            const rows = [...dialog.querySelectorAll('[role="option"]')];
            const active = input.getAttribute('aria-activedescendant');
            const styles = rows.map((row) => getComputedStyle(row));
            const surface = getComputedStyle(dialog).backgroundColor;
            const transparent = 'rgba(0, 0, 0, 0)';
            return {
              index: rows.findIndex((row) => row.id === active),
              selected: rows.flatMap((row, i) => row.matches('[aria-selected="true"]') ? [i] : []),
              marked: rows.flatMap((row, i) => row.matches('[data-highlighted]') ? [i] : []),
              filled: styles.flatMap((style, i) =>
                style.backgroundColor !== transparent && style.backgroundColor !== surface ? [i] : []),
              outlined: styles.flatMap((style, i) =>
                style.outlineStyle === 'solid' && style.outlineWidth === '2px' && style.outlineOffset === '-2px' &&
                style.outlineColor !== transparent && style.outlineColor !== style.backgroundColor ? [i] : []),
              shadows: styles.filter((style) => style.boxShadow !== 'none').length,
              count: rows.length,
            };
          });
          const expected = found.count ? [found.index] : [];
          assert.deepEqual(found.selected, expected);
          assert.deepEqual(found.marked, expected);
          assert.deepEqual(found.outlined, forced ? expected : []);
          if (!forced) {
            assert.deepEqual(found.filled, expected);
            assert.equal(found.shadows, 0);
          }
          return found.index;
        };
        // Hover paints a gradient on a child. Sample the rendered leading padding, clear of text and corners.
        const checkPixels = async (outlineAt = -1) => {
          const png = await dialog.screenshot({ scale: 'css', animations: 'disabled' });
          const samples = await dialog.evaluate(async (el, data) => {
            const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
            const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
            ctx.drawImage(bitmap, 0, 0);
            const origin = el.getBoundingClientRect();
            return [...el.querySelectorAll('[role="option"]')].slice(0, 3).map((row) => {
              const box = row.getBoundingClientRect();
              const x = Math.round(box.left - origin.left);
              const y = Math.round(box.top + box.height / 2 - origin.top);
              const pixel = (dx: number) => Array.from(ctx.getImageData(x + dx, y, 1, 1).data);
              return { edge: pixel(1), fill: pixel(5) };
            });
          }, png.toString('base64'));
          // Allow for dithering in the hover gradient.
          const distinct = (a: number[], b: number[]) => a.some((value, i) => Math.abs(value - b[i]) >= 8);
          if (outlineAt < 0) {
            const [plain, active, hovered] = samples;
            assert(distinct(active.fill, plain.fill), 'selection differs from the adjacent row');
            assert(distinct(active.fill, hovered.fill), 'selection differs from hover');
          }
          assert.deepEqual(samples.map(({ edge, fill }) => distinct(edge, fill)), [0, 1, 2].map((i) => i === outlineAt));
          return png;
        };
        const keyboardSelection = async (name: string) => {
          if (phone) return;
          await options.nth(2).hover();
          await poll(async () => (await highlighted()) === 2);
          await page.keyboard.press('ArrowUp');
          await settled(page);
          assert.equal(await highlighted(), 1);
          assert(await options.nth(2).evaluate((row) => row.matches(':hover')));
          const png = await checkPixels();
          if (shots) writeFileSync(`${shots}-${scheme}-${name}-keyboard.png`, png);
          await page.emulateMedia({ forcedColors: 'active' });
          await settled(page);
          assert.equal(await highlighted(true), 1);
          await checkPixels(1);
          await page.keyboard.press('ArrowUp');
          await settled(page);
          assert.equal(await highlighted(true), 0);
          await checkPixels(0);
          await page.emulateMedia({ forcedColors: 'none' });
          await settled(page);
          assert.equal(await highlighted(), 0);
        };
        /** All in one task, before React can show the first: typing is an input event, and other names are keys. */
        const burst = (...events: (string | { type: string })[]) =>
          field.evaluate((input: HTMLInputElement, events) => {
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
            for (const event of events) {
              if (typeof event === 'string') {
                input.dispatchEvent(new KeyboardEvent('keydown', { key: event, bubbles: true, cancelable: true }));
                continue;
              }
              set.call(input, event.type);
              input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
            }
          }, events);

        await step(on('command palette'), async () => {
          await openPalette();
          await dialog.getByRole('listbox', { name: 'Commands', exact: true }).waitFor();
          assert.equal(await field.getAttribute('aria-autocomplete'), 'list');
          await capture('commands', dialog);
          await keyboardSelection('commands');
          await field.fill('window');
          await capture('commands-query', dialog);
          await field.fill('zzz');
          await capture('commands-none', dialog);
          await page.keyboard.press('Escape');
          await closed();
        });
        await step(on('Go to'), async () => {
          await openGoTo();
          await dialog.getByRole('listbox', { name: 'Commands', exact: true }).waitFor();
          await capture('go-to', dialog);
          await field.fill('navigation');
          await capture('go-to-query', dialog);
          await keyboardSelection('go-to');
          await dialog.getByRole('button', { name: 'ctrl+/: Filter by type' }).click();
          await capture('go-to-help', dialog);
          await field.fill('zzz');
          await capture('go-to-none', dialog);
          await page.keyboard.press('Escape');
          await closed();
        });
        await step(on('highlight'), async () => {
          await openPalette();
          await settled(page);
          assert.equal(await highlighted(), 0);
          const count = await options.count();
          for (const [key, index] of [
            ['ArrowUp', 0], ['ArrowDown', 1], ['PageDown', count - 1], ['ArrowDown', count - 1], ['Control+n', 0],
            ['Control+p', count - 1], ['PageUp', 0],
          ] as const) {
            await page.keyboard.press(key);
            await settled(page);
            assert.equal(await highlighted(), index, key);
            const row = (await options.nth(index).boundingBox())!;
            const list = (await dialog.getByRole('listbox').boundingBox())!;
            assert(row.y >= list.y - 0.5 && row.y + row.height <= list.y + list.height + 0.5, `${key}: in view`);
          }
          // A new query starts at the top, also if the results stay the same.
          await page.keyboard.press('ArrowDown');
          await page.keyboard.type('a');
          await settled(page);
          assert.equal(await highlighted(), 0);
          // A space in the empty field is text, and picks nothing.
          await field.fill('');
          await page.keyboard.press('Space');
          assert.equal(await field.inputValue(), ' ');
          if (!phone) {
            // The pointer takes the highlight by moving, not where results change under it.
            await field.fill('');
            const box = (await options.nth(2).boundingBox())!;
            await page.mouse.move(box.x + 60, box.y + 20);
            await page.mouse.move(box.x + 64, box.y + 20);
            await poll(async () => (await highlighted()) === 2);
            await page.mouse.move(5, 5);
            assert.equal(await highlighted(), 2, 'it stays as the pointer leaves');
            await page.mouse.move(box.x + 60, box.y + 20);
            await page.keyboard.type('window');
            await settled(page);
            assert.equal(await highlighted(), 0);
            // A tooltip would take the Escape.
            await options.nth(1).hover();
            // absence: longer than a tooltip's delay.
            await page.waitForTimeout(600);
          }
          await page.keyboard.press('Escape');
          await closed();
        });
        await step(on('Tab stays in the field'), async () => {
          for (const [open, keys] of [[openPalette, ['Tab', 'Shift+Tab']], [openGoTo, ['Tab', 'Shift+Tab', 'Tab']]] as const) {
            await open();
            await settled(page);
            // Without results, too.
            for (const query of ['', 'zzz']) {
              await field.fill(query);
              for (const key of keys) await page.keyboard.press(key);
              assert(await hasFocus(field));
              await page.keyboard.type('abc');
              // In Go to they change the level, which clears it.
              const typed = await field.inputValue();
              assert(typed === `${query}abc` || (open === openGoTo && typed === 'abc'), typed);
            }
            // The browser's.
            for (const init of [{ ctrlKey: true }, { metaKey: true }])
              assert(
                await field.evaluate(
                  (el, init) =>
                    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, ...init })),
                  init,
                ),
              );
            await page.keyboard.press('Escape');
            await closed();
          }
        });
        if (phone)
          await step(on('above a keyboard'), async () => {
            const size = page.viewportSize()!;
            for (const height of [300, 250]) {
              await page.setViewportSize({ width: 320, height });
              await openGoTo();
              await field.fill('s ');
              await settled(page);
              await page.keyboard.press('Tab');
              await dialog.getByRole('button', { name: 'backspace: every level' }).waitFor();
              await dialog.getByRole('button', { name: 'ctrl+/: Filter by type' }).tap();
              await settled(page);
              const [box, list, row, footer] = await Promise.all(
                [dialog, dialog.getByRole('listbox'), options.first(), dialog.locator('footer')].map((el) => el.boundingBox()),
              );
              const what = JSON.stringify({ height, box, list, row, footer });
              assert(row!.y >= list!.y && row!.y + row!.height <= list!.y + list!.height + 0.5, what);
              assert(footer!.y + footer!.height <= box!.y + box!.height && footer!.height >= 44, what);
              const close = dialog.getByRole('button', { name: 'esc: close' });
              await close.scrollIntoViewIfNeeded();
              await close.tap();
              await closed();
            }
            // A name shows from its start, also where the whole option has no room.
            await openPalette();
            const index = (await options.allTextContents()).findIndex((text) => text.startsWith('create sessions'));
            for (let i = 0; i <= index; i++) await page.keyboard.press('ArrowDown');
            await page.keyboard.press('ArrowUp');
            await settled(page);
            assert.equal(await highlighted(), index);
            const list = (await dialog.getByRole('listbox').boundingBox())!;
            const row = (await options.nth(index).boundingBox())!;
            assert(row.height > list.height && row.y >= list.y - 0.5, JSON.stringify({ list, row }));
            await page.keyboard.press('Escape');
            await closed();
            await page.setViewportSize(size);
          });
        if (!phone)
          await step(on('a long description'), async () => {
            const size = page.viewportSize()!;
            await page.setViewportSize({ width: 440, height: size.height });
            await openPalette();
            await field.fill('create sessions');
            const description = options.first().locator('.type-supporting').first();
            await description.hover();
            // absence: longer than a tooltip's delay.
            await page.waitForTimeout(600);
            const { cut, lines } = await description.evaluate((el) => ({
              cut: el.scrollWidth > el.clientWidth,
              lines: el.getClientRects()[0].height / parseFloat(getComputedStyle(el).lineHeight),
            }));
            assert(!cut && lines > 1.5, `cut ${cut}, ${lines} lines`);
            await page.keyboard.press('Escape');
            await closed();
            await page.setViewportSize(size);
          });
        await step(on('fast typing'), async () => {
          const about = page.getByRole('dialog', { name: 'oodi', exact: true });
          const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
          await openPalette();
          await settled(page);
          await burst({ type: 'xxx' }, { type: 'about: h' }, 'Enter', 'Enter');
          await about.getByRole('tabpanel', { name: 'Health' }).waitFor();
          assert.equal(await dialog.count(), 1);
          await page.keyboard.press('Escape');
          await closed();
          // Arrows count from the results of what was typed before them.
          await openPalette();
          await settled(page);
          await burst('ArrowDown', 'ArrowDown', 'ArrowDown', { type: 'about' }, 'ArrowDown', 'Enter');
          await about.getByRole('tabpanel', { name: 'System' }).waitFor();
          await page.keyboard.press('Escape');
          await closed();
          // Nothing matches any more, so nothing runs.
          await openPalette();
          await settled(page);
          await burst({ type: 'settings' }, { type: 'settingszz' }, 'Enter');
          await dialog.getByText('No commands match “settingszz”.', { exact: true }).waitFor();
          await field.fill('open settings');
          const [first] = await options.allTextContents();
          assert.match(first, /settings/i);
          // An action that opens another dialog closes the palette first.
          await page.keyboard.press('Enter');
          await settings.waitFor();
          assert.equal(await dialog.count(), 1);
          await page.keyboard.press('Escape');
          await closed();
          await openGoTo();
          await settled(page);
          await burst({ type: 'zzz' }, { type: 't location' }, 'Enter', 'Enter');
          await closed();
          await page.waitForURL(`${url}/tasks/${tasks[1]}`);
        });
        await step(on('input methods'), async () => {
          await openPalette();
          // Phones don't correct a query, or capitalize it.
          for (const name of ['autocorrect', 'autocapitalize']) assert.equal(await field.getAttribute(name), 'off');
          await field.fill('about');
          for (const key of ['Enter', 'ArrowDown']) assert(!(await takesConversion(field, { key })), key);
          // The dialog takes this one, and stays.
          await takesConversion(field, { key: 'Escape' });
          await settled(page);
          assert(await dialog.isVisible());
          assert.equal(await highlighted(), 0);
          // Results follow a conversion before it ends.
          const compose = (text: string) =>
            field.evaluate((input: HTMLInputElement, text) => {
              input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
              input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' }));
            }, text);
          await compose('about: s');
          await poll(async () => (await options.count()) === 1);
          assert.equal(await field.inputValue(), 'about: s');
          await field.dispatchEvent('compositionend');
          await page.keyboard.press('Enter');
          await page.getByRole('tabpanel', { name: 'System' }).waitFor();
          await page.keyboard.press('Escape');
          await closed();
          // A hint pressed during one changes the level and the text together.
          await openGoTo();
          await compose('s ');
          await dialog.getByText('sessions', { exact: true }).waitFor();
          await dialog.getByRole('button', { name: 'tab: children' }).click();
          await dialog.getByRole('button', { name: 'backspace: every level' }).waitFor();
          assert.equal(await field.inputValue(), '');
          await page.keyboard.press('Escape');
          await closed();
        });
        await step(on('presses'), async () => {
          const press = (target: Locator) => (phone ? target.tap() : target.click());
          await openPalette();
          await field.fill('about');
          await press(dialog.getByRole('button', { name: 'down: navigate' }));
          await settled(page);
          assert.equal(await highlighted(), 1);
          assert(await hasFocus(field));
          await press(options.nth(2));
          await page.getByRole('tabpanel', { name: 'Health' }).waitFor();
          await page.keyboard.press('Escape');
          await closed();
          await openPalette();
          await press(dialog.getByRole('button', { name: 'esc: close' }));
          await closed();
          // And outside.
          await openGoTo();
          await settled(page);
          await (phone ? page.touchscreen.tap(5, 5) : page.mouse.click(5, 5));
          await closed();
        });
        await step(on('spelled out keys'), async () => {
          const size = page.viewportSize()!;
          await page.addInitScript(() =>
            Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Linux x86_64' }),
          );
          // A reload would keep the closed Go to's step, which opens it again.
          await waitForAsync(page, () => !history.state?.usr?.level);
          await page.reload();
          await waitForAsync(page, async () => {
            const { useStore } = await import('/src/state/store.tsx' as string);
            return !!useStore.getState().config;
          });
          for (const width of [390, 320]) {
            await page.setViewportSize({ width, height: size.height });
            await openPalette();
            await settled(page);
            assert((await dialog.locator('kbd', { hasText: /^Ctrl$/ }).count()) > 10);
            const { scrolls, wrapped, misplaced } = await dialog.getByRole('listbox').evaluate((list) => {
              const { left, right } = list.getBoundingClientRect();
              const rows = [...list.querySelectorAll('[role="option"]')].map((row) => {
                const range = document.createRange();
                const texts: DOMRect[] = [];
                const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                  if (walker.currentNode.parentElement!.closest('[data-editor-keys]')) continue;
                  range.selectNodeContents(walker.currentNode);
                  texts.push(...range.getClientRects());
                }
                const caps = [...row.querySelectorAll('kbd')].map((cap) => cap.getBoundingClientRect());
                const meets = caps.some((a) =>
                  [...texts, ...caps].some(
                    (b) =>
                      a !== b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5,
                  ),
                );
                const outside = [...texts, ...caps].some((box) => box.left < left || box.right > right);
                return { name: row.textContent, wrong: meets || outside, below: caps.some((cap) => cap.top >= texts.at(-1)!.bottom - 1) };
              });
              return {
                scrolls: list.scrollWidth > list.clientWidth,
                wrapped: rows.filter((row) => row.below).length,
                misplaced: rows.filter((row) => row.wrong).map((row) => row.name),
              };
            });
            assert.deepEqual({ scrolls, misplaced }, { scrolls: false, misplaced: [] }, `${width}px`);
            assert(wrapped > 0, `${width}px: some keys are below`);
            await field.fill('format');
            await settled(page);
            if (shots) await page.screenshot({ path: `${shots}-${device}-${scheme}-keys-${width}.png`, animations: 'disabled' });
            await page.keyboard.press('Escape');
            await closed();
          }
        });
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  rmSync(parent, { recursive: true, force: true });
}
