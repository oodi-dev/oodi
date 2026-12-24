/**
 * Run with `bun browser-test-stack.ts palettes-browser-test.ts`. `OODI_TEST_SCHEME` and `OODI_TEST_DEVICE` run a
 * part of it, and `OODI_PALETTE_SCREENSHOTS` saves the palettes at that path prefix.
 */
// The command palette and Go to, in both color schemes, in Chromium on a desktop and WebKit on a phone.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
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
  for (const { name: device, phone, options: use } of testDevices) {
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
        await page.goto(url, { timeout: 30_000 });
        await signIn(page, url);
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
        const highlighted = async () => {
          const found = await field.evaluate((input) => {
            const rows = [...document.querySelectorAll('dialog[open] [role="option"]')];
            const active = input.getAttribute('aria-activedescendant');
            return {
              count: rows.length,
              ways: [
                rows.findIndex((row) => row.id === active),
                rows.findIndex((row) => row.getAttribute('aria-selected') === 'true'),
                rows.findIndex((row) => getComputedStyle(row).boxShadow.includes('3px 0px 0px 0px inset')),
              ],
              marked: rows.filter((row) => row.matches('[data-highlighted]')).length,
            };
          });
          assert.equal(new Set(found.ways).size, 1, JSON.stringify(found));
          assert.equal(found.marked, found.count ? 1 : 0, JSON.stringify(found));
          return found.ways[0];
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
          await capture('commands', dialog);
          await field.fill('window');
          await capture('commands-query', dialog);
          await field.fill('zzz');
          await capture('commands-none', dialog);
          await page.keyboard.press('Escape');
          await closed();
        });
        await step(on('Go to'), async () => {
          await openGoTo();
          await capture('go-to', dialog);
          await field.fill('navigation');
          await capture('go-to-query', dialog);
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
          await field.evaluate((input: HTMLInputElement) => {
            input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'about: s');
            input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' }));
          });
          await poll(async () => (await options.count()) === 1);
          assert.equal(await field.inputValue(), 'about: s');
          await field.dispatchEvent('compositionend');
          await page.keyboard.press('Enter');
          await page.getByRole('tabpanel', { name: 'System' }).waitFor();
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
