/** The workspace and pane buttons of an epic's task rows, for epics-browser-test.ts. */
import assert from 'node:assert/strict';
import type { Browser, Locator, Page } from 'playwright';
import type { TaskView } from './src/generated/protocol';
import { focusMatches, hasFocus, poll, pressKey, settled } from './browser-test-utils';

const tips = (page: Page) => page.locator('[role="tooltip"]:popover-open');

/** Exactly one tooltip shows, with the button's own name. */
export async function expectTip(page: Page, chip: Locator, text: string) {
  let shown = '';
  await poll(async () => (shown = (await tips(page).allTextContents()).join('” and “')) === text, {
    message: () => `expected only the tooltip “${text}”, got “${shown}”`,
  });
  assert.equal(await chip.getAttribute('aria-label'), text);
  // It repeats the name, so it isn't its description too.
  assert.equal(await chip.getAttribute('aria-describedby'), null);
}

export async function expectNoTip(page: Page) {
  await tips(page).waitFor({ state: 'detached' });
}

/** What a task's row, one without buttons and every button measure, read at once: a toast can move them all. */
export const rowLayout = (row: Locator, plainId: number) =>
  row.evaluate((task, plainId) => {
    function rect(element: Element | null | undefined, label: string) {
      if (!element) throw new Error(`${innerWidth}px: missing ${label}`);
      const { top, bottom, left, right, width, height } = element.getBoundingClientRect();
      if (!element.checkVisibility({ visibilityProperty: true }) || !width || !height)
        throw new Error(`${innerWidth}px: hidden ${label} (${width}×${height})`);
      return { top, bottom, left, right, width };
    }
    const base = (row: Element | null, label: string) => ({
      box: rect(row, label),
      // The line with its T number and title.
      name: rect(row!.querySelector('[data-task-name]'), `${label} title`),
      ownBox: rect(row!.querySelector('button:not([data-epic-chip])'), `${label} button`),
      age: rect(row!.querySelector('[data-task-age]'), `${label} age`),
    });
    return {
      ...base(task, 'task row'),
      plain: base(document.querySelector(`[data-epic-page] [data-task-row="${plainId}"]`), 'plain row'),
      chips: rect(task.querySelector('[data-epic-chips]'), 'chip container'),
      buttons: Array.from(task.querySelectorAll('[data-epic-chip]'), (button) => {
        const label = button.getAttribute('data-epic-chip');
        const number = button.querySelector('[data-epic-chip-number]');
        return {
          label,
          at: rect(button, `chip ${label}`),
          number: number && { text: number.textContent, at: rect(number, `number of ${label}`) },
        };
      }),
    };
  }, plainId);

/** The contrast of each pane number against the row. */
export const numberContrast = (row: Locator) =>
  row.locator('[data-epic-chip-number]').evaluateAll((all) => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    /** `colors` painted over each other, as linear luminance. */
    const luminance = (colors: string[]) => {
      canvas.clearRect(0, 0, 1, 1);
      for (const color of colors) {
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) =>
        v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return all.map((number) => {
      let text: Element = number;
      while (text.firstElementChild) text = text.firstElementChild;
      const layers: string[] = [];
      for (let at: Element | null = text; at; at = at.parentElement) layers.unshift(getComputedStyle(at).backgroundColor);
      const [light, dark] = [luminance(layers), luminance([...layers, getComputedStyle(text).color])].sort((a, b) => b - a);
      return (light + 0.05) / (dark + 0.05);
    });
  });

/** Folding a group, and a row joining ahead of a focused button, leave no stale tooltip or target. */
export async function checkFoldAndReorder(
  page: Page,
  { first, second, open }: { first: number; second: number; open: () => Promise<void> },
) {
  const detail = page.locator('[data-epic-page="1"]');
  const toggle = (group: string) => detail.locator(`[data-task-group-toggle="${group}"]`);
  const chips = (id: number) => detail.locator(`[data-task-row="${id}"] [data-epic-chip]`);
  const folded = async (group: string) => (await toggle(group).getAttribute('aria-expanded')) === 'false';
  await open();
  const reachHeading = async () => {
    await page.locator('[data-pages-view]').focus();
    await pressKey(page, '1');
    for (let i = 0; i < 6 && !(await hasFocus(toggle('running'))); i++) await pressKey(page, 'Shift+ArrowDown');
    for (let i = 0; i < 6 && !(await hasFocus(toggle('running'))); i++) await pressKey(page, 'Shift+ArrowUp');
    assert(await hasFocus(toggle('running')), 'reach the Running heading');
  };
  for (const key of ['Enter', 'Space']) {
    await reachHeading();
    const chip = chips(first).last();
    await chip.hover();
    await expectTip(page, chip, (await chip.getAttribute('aria-label'))!);
    await pressKey(page, key);
    assert(await folded('running'), `${key} folds Running`);
    assert(!(await folded('attention')), `${key} folds only Running`);
    await expectNoTip(page);
    assert.equal(await chips(first).count(), 0);
    // Neither Right nor Tab, which goes on to the next section, reaches a hidden button.
    for (const next of ['ArrowRight', 'Tab']) {
      await pressKey(page, next);
      assert(!(await focusMatches(page, `[data-task-row="${first}"] *`)), `${next} reached a hidden button`);
    }
    await reachHeading();
    await page.mouse.move(0, 0);
    await pressKey(page, key);
    assert(!(await folded('running')), `${key} reopens Running`);
    await chips(first).last().waitFor();
  }

  // `second` runs alone, its last pane's button focused; `first` then joins ahead of it.
  const tasks = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().tasks as TaskView[];
  });
  const replace = async (change: (task: TaskView) => TaskView) => {
    await page.evaluate(async (tasks) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setTasks(tasks);
    }, tasks.map(change));
    await settled(page);
  };
  const running = (task: TaskView): TaskView => ({ ...task, phase: 'running', attention: null });
  const order = () =>
    detail
      .locator('[data-task-group="running"] [data-task-row]')
      .evaluateAll((rows) => rows.map((row) => Number(row.getAttribute('data-task-row'))));
  await replace((t) => (t.id === second ? running(t) : t.id === first ? { ...t, phase: 'blocked' } : t));
  assert.deepEqual(await order(), [second]);
  await page.locator('[data-pages-view]').focus();
  await pressKey(page, '1');
  const own = `[data-task-row="${second}"] button:not([data-epic-chip])`;
  for (let i = 0; i < 6 && !(await focusMatches(page, own)); i++) await pressKey(page, 'j');
  for (let i = 0; i < 6 && !(await focusMatches(page, own)); i++) await pressKey(page, 'k');
  const target = chips(second).last();
  for (let i = 0; i < 6 && !(await hasFocus(target)); i++) await pressKey(page, 'ArrowRight');
  const name = (await target.getAttribute('aria-label'))!;
  await expectTip(page, target, name);
  const elapsed = (1234 * 24 + 23) * 3600;
  await replace((t) => (t.id === second ? { ...running(t), created_at: t.created_at - elapsed } : t));
  const ages = detail.locator('[data-task-group="running"] [data-task-age]');
  assert.match(await ages.last().innerText(), /^1234d 23h$/);
  // At the tablet font size a four-digit day count needs more than 64px.
  const scale = await page.addStyleTag({ content: '[data-task-age] { font-size: 14px }' });
  const right = (id: number) => chips(id).first().evaluate((el) => el.getBoundingClientRect().right);
  assert.equal(await right(first), await right(second), 'workspace alignment across different durations');
  assert(await ages.last().evaluate((el) => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1));
  await scale.evaluate((el) => el.remove());
  assert.deepEqual(await order(), [first, second]);
  assert(await hasFocus(target), 'the button keeps focus as a row joins ahead');
  await expectTip(page, target, name);
  await pressKey(page, 'Enter');
  await expectNoTip(page);
}

/** A first tap goes there, in light and dark, without a tooltip in the way. */
export async function checkTaps(
  browser: Browser,
  page: Page,
  url: string,
  taps: { chip: (page: Page) => Locator; arrived: (page: Page) => Promise<void> }[],
) {
  const storageState = await page.context().storageState();
  for (const [width, colorScheme] of [[820, 'light'], [768, 'dark']] as const) {
    const tablet = await browser.newPage({ viewport: { width, height: 1024 }, hasTouch: true, colorScheme, storageState });
    for (const { chip, arrived } of taps) {
      await tablet.goto(`${url}/epics/1`);
      await chip(tablet).waitFor();
      await settled(tablet);
      await chip(tablet).tap();
      await arrived(tablet);
      assert.equal(await tips(tablet).count(), 0, 'a tap opened a tooltip');
    }
    await tablet.close();
  }
}

/** CSS zoom exercises magnified layout and hit testing. It doesn't emulate an OS magnifier. */
export async function checkChipTravel(
  page: Page,
  row: Locator,
  workspace: Locator,
  pane: Locator,
  zoom: number,
) {
  await page.setViewportSize({ width: 320 * zoom, height: 800 * zoom });
  await page.evaluate((scale) => { document.documentElement.style.zoom = String(scale); }, zoom);
  await settled(page);
  const name = async (chip: Locator) => (await chip.getAttribute('aria-label'))!;
  const read = async (chip: Locator) => {
    const label = await name(chip);
    await chip.hover();
    await expectTip(page, chip, label);
    const tip = tips(page);
    const last = await tip.evaluate((el) => {
      const text = document.createRange();
      text.selectNodeContents(el.firstElementChild!);
      const line = [...text.getClientRects()].at(-1)!;
      const box = el.getBoundingClientRect();
      return {
        x: line.left + line.width / 2, y: line.top + line.height / 2,
        fits: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
      };
    });
    assert(last.fits, label);
    await page.mouse.move(last.x, last.y, { steps: 48 });
    await settled(page);
    assert(await tip.evaluateAll((els) => els.length === 1 && els[0].matches(':hover')), label);
    await expectTip(page, chip, label);
  };
  assert(await workspace.locator('.btm-mono').evaluate((el) => el.scrollWidth > el.clientWidth));
  const shell = row.locator('[data-epic-panes] [data-epic-chip]').first();
  await read(shell);
  await read(workspace);
  await read(pane);
  // absence: crossing another button must not replace the text after the hover delay.
  await page.waitForTimeout(500);
  await expectTip(page, pane, await name(pane));

  // Leave the pointer on the last pane while the keyboard visits two other buttons.
  await page.locator('[data-pages-view]').focus();
  await pressKey(page, '1');
  const own = row.locator('button:not([data-epic-chip])').first();
  for (let i = 0; i < 5 && !(await hasFocus(own)); i++) await pressKey(page, 'j');
  assert(await hasFocus(own));
  await pane.hover();
  await expectTip(page, pane, await name(pane));
  await pressKey(page, 'ArrowRight');
  await expectTip(page, workspace, await name(workspace));
  await pressKey(page, 'ArrowRight');
  await expectTip(page, shell, 'Switch to pane 0 — Shell');
  assert(await pane.evaluate((el) => el.matches(':hover')));
  // absence: the resting pointer must not reclaim the keyboard tooltip.
  await page.waitForTimeout(500);
  await expectTip(page, shell, 'Switch to pane 0 — Shell');
  const at = await pane.boundingBox();
  assert(at);
  await page.mouse.move(at.x + 10, at.y + at.height / 2);
  await expectTip(page, pane, await name(pane));
  assert(await hasFocus(shell));
  await pressKey(page, 'Escape');
  await expectNoTip(page);
  assert(await hasFocus(shell));

  // Move from the text to the wrapped button. Click those coordinates without Playwright retrying.
  await page.mouse.move(0, 0);
  await read(zoom === 1 ? workspace : pane);
  const neighbor = zoom === 1 ? shell : pane;
  if (zoom === 2) {
    // The shell's old tooltip covered the next pane.
    await shell.hover();
    await expectTip(page, shell, 'Switch to pane 0 — Shell');
  }
  assert((await shell.boundingBox())!.y < at.y);
  const target = await neighbor.boundingBox();
  assert(target && target.y > (await workspace.boundingBox())!.y);
  const x = target.x + 20 * zoom;
  const y = target.y + target.height / 2;
  await page.mouse.move(x, y, { steps: 12 });
  await expectTip(page, neighbor, await name(neighbor));
  await page.mouse.click(x, y);
}

/** When neither side fits the whole name, the tooltip scrolls clear of the buttons. */
export async function checkTallTip(page: Page, row: Locator, title: string) {
  await page.setViewportSize({ width: 320, height: 800 });
  const group = row.locator('[data-epic-chips]');
  const chip = group.locator('[data-epic-chip]').filter({ hasText: title });
  await chip.hover();
  await expectTip(page, chip, (await chip.getAttribute('aria-label'))!);
  const tip = tips(page);
  const box = await tip.boundingBox();
  const buttons = await group.boundingBox();
  assert(box && buttons);
  assert(box.y >= buttons.y + buttons.height - 1 || box.y + box.height <= buttons.y + 1,
    `tooltip spans ${box.y}–${box.y + box.height}, buttons span ${buttons.y}–${buttons.y + buttons.height}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
  assert(await tip.evaluateAll((els) => els.length === 1 && els[0].matches(':hover')), 'lost the tall tooltip');
  await page.mouse.wheel(0, 2000);
  await poll(() => tip.evaluate(el => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1),
    { message: 'last line of the pane name never scrolled into view' });
  await page.mouse.move(0, box.y === 0 ? 799 : 0);
  await expectNoTip(page);
}
