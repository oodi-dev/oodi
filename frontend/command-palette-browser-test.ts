/** The command palette's layout and shortcut hints. Run through browser-test-stack.ts. */
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { launchBrowser, openSettingsSection, settled, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'run through browser-test-stack.ts');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const api = async (path: string, method = 'GET', body?: unknown) => {
  const response = await fetch(`${url}${path}`, { headers, method, body: body ? JSON.stringify(body) : undefined });
  assert(response.ok, `${path}: ${response.status}`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
};

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oodi-palette-')));
const file = join(dir, 'main.ts');
writeFileSync(file, 'const x = 1;\n');

type Box = { top: number; bottom: number; left: number; right: number };

/** Boxes of the palette's parts, and the viewport's height. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element | null | undefined): Box => {
      if (!element) throw new Error('missing element');
      const { top, bottom, left, right } = element.getBoundingClientRect();
      return { top, bottom, left, right };
    };
    const dialog = document.querySelector('dialog[open]');
    const input = dialog?.querySelector('input');
    const list = dialog?.querySelector('[role="listbox"]');
    const active = input?.getAttribute('aria-activedescendant');
    return {
      height: window.innerHeight,
      width: window.innerWidth,
      dialog: box(dialog),
      input: box(input),
      footer: box(dialog?.querySelector('footer')),
      list: box(list),
      options: [...(list?.querySelectorAll('[role="option"]') ?? [])].map(box),
      highlighted: active ? box(document.getElementById(active)) : null,
      inputFocused: document.activeElement === input,
    };
  });

const within = (inner: Box, outer: Box, what: string) =>
  assert(
    inner.top >= outer.top - 0.5 &&
      inner.bottom <= outer.bottom + 0.5 &&
      inner.left >= outer.left - 0.5 &&
      inner.right <= outer.right + 0.5,
    `${what}: ${JSON.stringify(inner)} not within ${JSON.stringify(outer)}`,
  );

/** The palette, input, and footer fit `bottom` (the viewport's height by default), with focus in the input. */
const assertFits = async (page: Page, what: string, bottom?: number) => {
  const box = await layout(page);
  const screen = { top: 0, bottom: bottom ?? box.height, left: 0, right: box.width };
  within(box.dialog, screen, `${what}: dialog`);
  within(box.input, box.dialog, `${what}: input`);
  within(box.footer, box.dialog, `${what}: footer`);
  assert(box.footer.top >= box.list.bottom - 0.5, `${what}: footer below the results`);
  assert(box.inputFocused, `${what}: input focused`);
  return box;
};

const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 568, height: 320 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const paneId: string = await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    return state.terminals.size > 0 && [...state.terminals.keys()][0];
  });
  const dialog = page.locator('dialog[open]');
  const input = dialog.locator('input');
  const highlightedIndex = () =>
    page.evaluate(() => {
      const options = [...document.querySelectorAll('dialog[open] [role="option"]')];
      const active = document.querySelector('dialog[open] input')?.getAttribute('aria-activedescendant');
      return options.findIndex((option) => option.id === active);
    });
  const terminalFocused = () =>
    page.waitForFunction(() => document.activeElement?.closest('[data-pane-terminal]') != null);

  const openFromTerminal = async () => {
    await page.locator('[data-pane-terminal]').first().click();
    await terminalFocused();
    await page.keyboard.press('Control+a');
    await page.keyboard.press(':');
    await input.waitFor();
    await settled(page);
  };

  // Short window: the palette fits, and filtering keeps the input still.
  await openFromTerminal();
  const opened = await assertFits(page, 'short, open');
  await page.keyboard.type('settings');
  await waitForAsync(page, () => document.querySelectorAll('dialog[open] [role="option"]').length === 1);
  const filtered = await assertFits(page, 'short, filtered');
  assert.equal(filtered.input.top, opened.input.top, 'the input stays put');
  within(filtered.options[0], filtered.list, 'the sole result');
  console.log('PASS short window: the palette, its input, and a filtered result fit');

  // Moving down scrolls the results inside the palette; the footer stays.
  await input.fill('');
  await waitForAsync(page, () => document.querySelectorAll('dialog[open] [role="option"]').length > 10);
  const count = await dialog.locator('[role="option"]').count();
  for (let index = 1; index < 8; index++) {
    await page.keyboard.press('ArrowDown');
    await waitForAsync(
      page,
      (index) => {
        const options = [...document.querySelectorAll('dialog[open] [role="option"]')];
        const active = document.querySelector('dialog[open] input')?.getAttribute('aria-activedescendant');
        return options.findIndex((option) => option.id === active) === index;
      },
      index,
    );
    const box = await assertFits(page, `short, down ${index}`);
    assert(box.highlighted, 'a result is highlighted');
    within(box.highlighted, box.list, `highlighted result ${index}`);
    assert.equal(box.input.top, opened.input.top, 'the input stays put while moving');
  }
  assert(count > 8 && (await highlightedIndex()) === 7);
  assert(
    await dialog.locator('[role="listbox"]').evaluate((list) => list.scrollTop > 0),
    'the results scrolled internally',
  );
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await terminalFocused();
  console.log('PASS short window: moving down scrolls the results, Escape returns to the terminal');

  // A shorter visual viewport (a touch keyboard) keeps the palette above it.
  await page.evaluate(() => document.documentElement.style.setProperty('--btm-viewport-height', '220px'));
  await openFromTerminal();
  await assertFits(page, 'visual viewport', 220);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.evaluate(() => document.documentElement.style.removeProperty('--btm-viewport-height'));
  console.log('PASS the palette fits the visual viewport');

  // Normal height: the palette keeps its 480px and stays still while filtering.
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFromTerminal();
  const normal = await assertFits(page, 'normal, open');
  assert(Math.abs(normal.dialog.bottom - normal.dialog.top - 480) < 1, `480px tall: ${JSON.stringify(normal.dialog)}`);
  await page.keyboard.type('settings');
  await waitForAsync(page, () => document.querySelectorAll('dialog[open] [role="option"]').length === 1);
  const normalFiltered = await assertFits(page, 'normal, filtered');
  assert.equal(normalFiltered.input.top, normal.input.top, 'the input stays put');
  assert.deepEqual(normalFiltered.dialog, normal.dialog, 'the palette keeps its size');
  await input.fill('');
  await waitForAsync(page, () => document.querySelectorAll('dialog[open] [role="option"]').length > 10);
  await page.keyboard.press('ArrowDown');
  await waitForAsync(page, () => {
    const options = [...document.querySelectorAll('dialog[open] [role="option"]')];
    const active = document.querySelector('dialog[open] input')?.getAttribute('aria-activedescendant');
    return options.findIndex((option) => option.id === active) === 1;
  });
  within((await assertFits(page, 'normal, down')).highlighted!, normal.list, 'highlighted result');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await terminalFocused();
  console.log('PASS normal height: the palette keeps its size');


  const hints = () =>
    dialog.locator('footer button').evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute('aria-label')),
    );
  for (const viewport of [
    { width: 375, height: 600 },
    { width: 568, height: 320 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await openFromTerminal();
    await input.fill('settingsz');
    await dialog.getByText('No commands match “settingsz”.', { exact: true }).waitFor();
    assert.deepEqual(await hints(), ['esc: close']);
    const close = dialog.getByRole('button', { name: 'esc: close' });
    const atEnd = () => close.getByText('close', { exact: true }).evaluate((el) => {
      const footer = el.closest('footer')!;
      const end = footer.getBoundingClientRect().right - parseFloat(getComputedStyle(footer).paddingRight);
      return Math.abs(el.getBoundingClientRect().right - end) < 1;
    });
    assert(await atEnd());

    await page.keyboard.press('Backspace');
    await dialog.getByRole('option').waitFor();
    assert.deepEqual(await hints(), [
      'up: navigate',
      'down: navigate',
      'ctrl+n: cycle',
      'ctrl+p: cycle',
      'enter: run',
      'esc: close',
    ]);

    assert(await atEnd());
    await input.fill('zzznonexistent');
    await dialog.getByText('No commands match “zzznonexistent”.', { exact: true }).waitFor();
    assert.deepEqual(await hints(), ['esc: close']);
    await dialog.getByRole('button', { name: 'esc: close' }).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused();
    console.log(`PASS ${viewport.width}×${viewport.height} empty results keep only Escape and Backspace restores hints`);
  }

  // A browser used with a team server before still uses server overrides in single-user mode.
  await page.evaluate(() => localStorage.setItem('oodi-team-display-appearance', '"light"'));
  await page.reload();
  await settled(page);
  await page.getByRole('button', { name: 'Appearance: Auto', exact: true }).click();
  await settled(page);
  await openFromTerminal();
  await input.fill('Choose font weight');
  await dialog.getByRole('option').click();
  await dialog.getByText('600', { exact: true }).click();
  await page.keyboard.press('Escape');
  await settled(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await dialog.getByText(/Temporary settings affect all tabs until restart or config reload/).waitFor();
  await openSettingsSection(dialog, 'Config file');
  const preview = dialog.getByRole('textbox', { name: 'Generated TOML' });
  await waitForAsync(page, () =>
    document.querySelector<HTMLTextAreaElement>('dialog textarea')?.value?.includes('font-weight = 600'),
  );
  assert.match(await preview.inputValue(), /appearance = "dark"/);
  await dialog.getByRole('button', { name: 'Save to config.toml', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.reload();
  await settled(page);
  assert.deepEqual(
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { config } = useStore.getState();
      return [
        config.appearance,
        config.terminal.fontWeight,
        config.has_overrides,
        localStorage.getItem('oodi-team-display-appearance'),
      ];
    }),
    ['dark', 600, false, '"light"'],
  );
  console.log('PASS single-user rail and picker overrides still save to config.toml');

  // Back to the short window.
  await page.setViewportSize({ width: 568, height: 320 });
  // From the native editor with Cmd+Shift+P (Ctrl+Shift+P off macOS); Escape returns to the editor.
  await api(`/api/panes/${paneId}/open-editor`, 'POST', { path: file, line: 1, editor: 'native' });
  const editor = page.locator(`[data-native-editor][data-pane-id="${paneId}"]`);
  await editor.waitFor();
  await editor.click();
  await page.waitForFunction(() => document.activeElement?.closest('[data-native-editor]') != null);
  await page.keyboard.press('ControlOrMeta+Shift+P');
  await input.waitFor();
  await settled(page);
  const editorOpened = await assertFits(page, 'editor, open');
  await page.keyboard.type('settings');
  await waitForAsync(page, () => document.querySelectorAll('dialog[open] [role="option"]').length === 1);
  const editorFiltered = await assertFits(page, 'editor, filtered');
  assert.equal(editorFiltered.input.top, editorOpened.input.top, 'the input stays put');
  within(editorFiltered.options[0], editorFiltered.list, 'the sole result');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.closest('[data-native-editor]') != null);
  console.log('PASS short window: Cmd+Shift+P in the editor fits, Escape returns to the editor');

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
