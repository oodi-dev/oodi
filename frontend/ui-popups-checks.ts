// The popups and dialogs of `src/ui/` in each other and in Astryx's, in Chromium
// and WebKit. `test-fixtures/ui-popups.tsx` mounts them over a real window.
import assert from 'node:assert/strict';
import { chromium, type BrowserContextOptions, type BrowserType, type Locator, type Page } from 'playwright';
import { hasFocus, launchBrowser, poll, settled, signIn, step } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
assert(process.env.OODI_AUTH_TOKEN, 'OODI_AUTH_TOKEN is required');

/** Hidden from the page's scripts, Escape reaches the browser's close watcher, as Android's Back does. */
const instrument = () =>
  window.addEventListener(
    'keydown',
    (e) => (window as any).native && e.key === 'Escape' && e.stopImmediatePropagation(),
    true,
  );

type Scope = Page | Locator;
const button = (scope: Scope, name: string) => scope.getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
/** The titles of the open modal dialogs, in the page's order. */
const modals = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('dialog:modal')].map(
      (el) => el.getAttribute('aria-label') ?? el.querySelector('h1, h2, h3')?.textContent,
    ),
  );
const isWebKit = (page: Page) => page.context().browser()!.browserType().name() === 'webkit';
const picked = (scope: Scope) => scope.getByRole('status', { name: /^Picked/ }).first();

const focused = (locator: Locator, message: string) => poll(() => hasFocus(locator), { message: `focus: ${message}` });
const closed = (locator: Locator) => locator.waitFor({ state: 'hidden' });

/** Shown in full: within the window, and nothing over its corners, middle, or edges. */
async function onTop(locator: Locator, what: string) {
  await locator.waitFor();
  let covered: string[] = [];
  await poll(
    async () => {
      covered = await locator.evaluate((el) => {
        const { left, top, right, bottom } = el.getBoundingClientRect();
        const wrong: string[] = [];
        if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight)
          wrong.push(`outside: ${[left, top, right, bottom]}`);
        const inset = 8;
        for (const x of [left + inset, (left + right) / 2, right - inset])
          for (const y of [top + inset, (top + bottom) / 2, bottom - inset]) {
            const at = document.elementFromPoint(x, y);
            if (!at || !el.contains(at)) wrong.push(`${at?.outerHTML.slice(0, 80)} at ${x},${y}`);
          }
        return wrong;
      });
      return covered.length === 0;
    },
    { message: () => `${what}: ${covered.join('; ')}` },
  );
}

interface Popup {
  trigger: (scope: Scope) => Locator;
  /** In the page, as popups are portaled into the dialog around them. */
  popup: (scope: Scope) => Locator;
  /** Uses it, and what that picks. */
  use?: (popup: Locator) => Promise<unknown>;
  picks?: string;
  right?: boolean;
}

const POPUPS: Record<string, Popup> = {
  menu: {
    trigger: (scope) => button(scope, 'Menu'),
    popup: (scope) => scope.getByRole('menu', { name: 'Menu', exact: true }),
    use: (popup) => popup.getByRole('menuitem', { name: 'Remove' }).click(),
    picks: 'Remove',
  },
  selector: {
    trigger: (scope) => scope.getByRole('combobox', { name: 'Letter', exact: true }),
    popup: (scope) => scope.locator('[data-ui-popup]').getByRole('listbox'),
    use: (popup) => popup.getByRole('option', { name: 'Gamma' }).click(),
    picks: 'Gamma',
  },
  'searchable selector': {
    trigger: (scope) => scope.getByRole('combobox', { name: 'Row', exact: true }),
    popup: (scope) => scope.getByRole('dialog', { name: 'Row', exact: true }),
    use: async (popup) => {
      await popup.getByRole('searchbox').fill('Row 42');
      await popup.getByRole('option', { name: 'Row 42' }).click();
    },
    picks: 'Row 42',
  },
  popover: {
    trigger: (scope) => button(scope, 'Details'),
    popup: (scope) => scope.getByRole('dialog', { name: 'Details', exact: true }),
  },
  'info tip': {
    trigger: (scope) => button(scope, 'About letters'),
    popup: (scope) => scope.getByRole('tooltip').filter({ hasText: 'Letters are in order.' }),
  },
  'context menu': {
    trigger: (scope) => button(scope, 'Area'),
    popup: (scope) => scope.getByRole('menu', { name: 'Area' }),
    use: (popup) => popup.getByRole('menuitem', { name: 'Pick area' }).click(),
    picks: 'Area',
    right: true,
  },
  'Astryx menu': {
    trigger: (scope) => button(scope, 'Astryx menu'),
    popup: (scope) => scope.getByRole('menu').filter({ hasText: 'Astryx rename' }),
    use: (popup) => popup.getByRole('menuitem', { name: 'Astryx rename' }).click(),
    picks: 'Astryx rename',
  },
  'Astryx selector': {
    trigger: (scope) => scope.getByRole('combobox', { name: 'Astryx letter' }),
    popup: (scope) => scope.getByRole('listbox').and(scope.locator(':not([data-ui-popup] *)')),
    use: (popup) => popup.getByRole('option', { name: 'Beta' }).click(),
    picks: 'Astryx Beta',
  },
  'Astryx popover': {
    trigger: (scope) => button(scope, 'Astryx details'),
    popup: (scope) => scope.getByRole('dialog', { name: 'Astryx details' }),
  },
  'Astryx info tip': {
    trigger: (scope) => button(scope, 'About Astryx'),
    popup: (scope) => scope.getByRole('tooltip').filter({ hasText: 'Astryx explains.' }),
  },
};

const press = (popup: Popup, scope: Scope) => popup.trigger(scope).click(popup.right ? { button: 'right' } : {});

/** Opens dialogs from each other, by their buttons, and returns the last. */
async function openPath(page: Page, path: string[]) {
  let scope: Scope = page.locator('#popups-fixture');
  for (const [i, lib] of path.entries()) {
    await button(scope, `${lib} dialog`).click();
    scope = dialog(page, `${lib} ${i + 1}`);
    await scope.waitFor();
    await settled(page);
  }
  await page.mouse.move(0, 0);
  return scope as Locator;
}

const PATHS = [['oodi'], ['Astryx'], ['oodi', 'oodi'], ['oodi', 'Astryx'], ['Astryx', 'oodi']];

/** Safari doesn't focus a pressed button, and Astryx's popups then have nothing to give focus back to. */
const returnsFocus = (page: Page, name: string) => !(isWebKit(page) && name.startsWith('Astryx'));

async function everywhere(page: Page) {
  for (const path of PATHS) {
    await step(`popups in ${path.join(', then ')}`, async () => {
      const inner = await openPath(page, path);
      const names = path.map((lib, i) => `${lib} ${i + 1}`);
      const stay = async (what: string) => assert.deepEqual(await modals(page), names, what);
      for (const [name, popup] of Object.entries(POPUPS)) {
        const what = `${name} in ${path.join(', ')}`;
        const shown = popup.popup(inner);
        if (popup.use) {
          await press(popup, inner);
          await onTop(shown, what);
          await popup.use(shown);
          await closed(shown);
          await poll(async () => (await picked(inner).textContent()) === popup.picks, { message: `${what} picks` });
          if (returnsFocus(page, name)) await focused(popup.trigger(inner), `after picking, ${what}`);
        }
        await press(popup, inner);
        await onTop(shown, what);
        await page.mouse.move(0, 0);
        await page.keyboard.press('Escape');
        await closed(shown);
        await stay(`Escape in ${what}`);
        if (returnsFocus(page, name)) await focused(popup.trigger(inner), `after Escape, ${what}`);
        // A press outside the dialog closes only the popup, too.
        await press(popup, inner);
        await shown.waitFor();
        await settled(page);
        await page.mouse.click(5, 5);
        await closed(shown);
        await stay(`a press beside ${what}`);
      }
      // Then Escape closes each dialog in turn, and gives focus back to its button.
      for (let i = path.length - 1; i >= 0; i--) {
        await page.keyboard.press('Escape');
        await closed(dialog(page, names[i]));
        const opener = i ? dialog(page, names[i - 1]) : page.locator('#popups-fixture');
        if (path[i] === 'oodi' || !isWebKit(page))
          await focused(button(opener, `${path[i]} dialog`), `after closing ${names[i]}`);
      }
    });
  }
}

const store = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { allSessions, settingsOpen } = useStore.getState();
    return { windows: allSessions[0].windows.length as number, settings: settingsOpen as boolean };
  });

/** The prefix with **New window**, and the chords for Settings and a new window. */
async function pressBindings(page: Page) {
  await page.keyboard.press('Control+a');
  await page.keyboard.press('c');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma');
  await page.keyboard.press('Control+Shift+Backquote');
  await settled(page);
}

/** Turns animations on in the page alone. The stack's config has them off. */
const animate = (page: Page, animations: boolean) =>
  page.evaluate(async (animations) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.setState({ config: { ...useStore.getState().config, animations } });
  }, animations);

/** On a computer, and as a sheet. */
async function inPopover(page: Page) {
  const fixture = page.locator('#popups-fixture');
  const popover = POPUPS.popover.popup(page);
  const letter = popover.getByRole('combobox', { name: 'Inner letter' });
  const list = page.getByRole('listbox', { name: 'Inner letter' });
  await POPUPS.popover.trigger(fixture).click();
  for (const pick of [true, false]) {
    await letter.click();
    await list.waitFor();
    await settled(page);
    if (pick) await list.getByRole('option', { name: 'Gamma' }).click();
    else await page.keyboard.press('Escape');
    await closed(list);
    await focused(letter, 'the selector in the popover');
    await settled(page);
    assert(await popover.isVisible(), 'the popover stays');
    assert.equal(await picked(fixture).textContent(), 'Gamma');
  }
  await page.keyboard.press('Escape');
  await closed(popover);
}

/** Popups on a page without a dialog. */
async function onPage(page: Page, chromium: boolean) {
  const fixture = page.locator('#popups-fixture');

  await step('popups over a window, and focus back on their buttons', async () => {
    for (const [name, popup] of Object.entries(POPUPS)) {
      if (name.startsWith('Astryx')) continue;
      const shown = popup.popup(page);
      await press(popup, fixture);
      await onTop(shown, name);
      await page.mouse.move(0, 0);
      await page.keyboard.press('Escape');
      await closed(shown);
      await focused(popup.trigger(fixture), name);
    }
  });

  await step('Escape closes a tooltip before what is under it, whichever has the focus', async () => {
    const inner = await openPath(page, ['oodi']);
    const tooltip = inner.getByRole('tooltip').filter({ hasText: 'Esc' });
    for (const name of ['menu', 'selector', 'searchable selector', 'popover']) {
      const shown = POPUPS[name].popup(inner);
      await press(POPUPS[name], inner);
      await shown.waitFor();
      await settled(page);
      await button(inner, 'Close').hover();
      await tooltip.waitFor();
      await page.keyboard.press('Escape');
      await closed(tooltip);
      await settled(page);
      assert(await shown.isVisible(), `the ${name} stays`);
      await page.keyboard.press('Escape');
      await closed(shown);
      assert.deepEqual(await modals(page), ['oodi 1'], name);
      await page.mouse.move(0, 0);
    }
    await page.keyboard.press('Escape');
    await closed(inner);
    // And before a dialog's own handler.
    await button(fixture, 'Own keys').click();
    const own = dialog(page, 'Own keys');
    await focused(own.getByRole('textbox', { name: 'Title' }), 'the title');
    for (const [name, tip] of [
      ['Close', own.getByRole('tooltip').filter({ hasText: 'Esc' })],
      ['About keys', own.getByRole('tooltip').filter({ hasText: 'Astryx explains.' })],
    ] as const) {
      await button(own, name).hover();
      await tip.waitFor();
      await page.keyboard.press('Escape');
      await closed(tip);
      await settled(page);
      assert.deepEqual(await modals(page), ['Own keys'], name);
      await page.mouse.move(0, 0);
    }
    // Astryx's over our menu.
    await button(own, 'Short').click();
    const menu = own.getByRole('menu', { name: 'Short' });
    await menu.waitFor();
    await settled(page);
    const astryx = own.getByRole('tooltip').filter({ hasText: 'Astryx explains.' });
    await button(own, 'About keys').hover();
    await astryx.waitFor();
    await page.keyboard.press('Escape');
    await closed(astryx);
    await settled(page);
    assert(await menu.isVisible(), 'the menu stays under Astryx’s tip');
    await page.mouse.move(0, 0);
    await page.keyboard.press('Escape');
    await closed(menu);
    assert.deepEqual(await modals(page), ['Own keys']);
    await page.keyboard.press('Escape');
    await closed(own);
  });

  await step('a long tip stays in a narrow or short window, and scrolls', async () => {
    const before = page.viewportSize()!;
    await button(fixture, 'Own keys').click();
    const own = dialog(page, 'Own keys');
    for (const size of [
      { width: 320, height: 700 },
      { width: 900, height: 406 },
    ]) {
      await page.setViewportSize(size);
      await settled(page);
      await button(own, 'About everything').click();
      const tip = own.getByRole('tooltip').filter({ hasText: 'A long explanation' });
      await onTop(tip, `a tip in ${size.width}×${size.height}`);
      const scrolls = await tip.evaluate((el) => {
        const panel = el.querySelector('[role="presentation"]')!;
        panel.scrollTop = 1e6;
        return panel.scrollTop > 0 && panel.scrollWidth <= panel.clientWidth;
      });
      assert(scrolls, `it scrolls in ${size.width}×${size.height}`);
      await page.keyboard.press('Escape');
      await closed(tip);
    }
    await button(own, 'Close').click();
    await closed(own);
    await page.setViewportSize(before);
    await settled(page);
  });

  await step('popups close with their dialog and their button, and don’t come back', async () => {
    const stubborn = dialog(page, 'Stubborn');
    const field = stubborn.getByRole('textbox', { name: 'Task' });
    const openPopovers = () => page.locator('[data-ui-popup]:popover-open').count();
    for (const name of ['menu', 'selector', 'searchable selector']) {
      await button(fixture, 'Stubborn').click();
      await field.fill('Kept');
      await press(POPUPS[name], stubborn);
      await POPUPS[name].popup(stubborn).waitFor();
      await settled(page);
      await page.evaluate(() => (window as any).leave());
      await closed(stubborn);
      await poll(async () => (await openPopovers()) === 0, { message: `the ${name} closes, too` });
      // Escape is for the page's own popup again.
      await press(POPUPS.menu, fixture);
      await POPUPS.menu.popup(page).waitFor();
      await page.keyboard.press('Escape');
      await closed(POPUPS.menu.popup(page));
      await button(fixture, 'Stubborn').click();
      await stubborn.waitFor();
      await settled(page);
      assert.equal(await openPopovers(), 0, `the ${name} stays closed`);
      assert.equal(await field.inputValue(), 'Kept');
      await button(stubborn, 'Leave').click();
      await closed(stubborn);
    }
    await button(fixture, 'Stubborn').click();
    await press(POPUPS.menu, stubborn);
    await POPUPS.menu.popup(stubborn).waitFor();
    await page.evaluate(() => (window as any).setBusy(true));
    await closed(POPUPS.menu.popup(stubborn));
    await page.evaluate(() => (window as any).setBusy(false));
    await settled(page);
    assert.equal(await openPopovers(), 0, 'an enabled button doesn’t open its menu');
    await field.fill('');
    await button(stubborn, 'Leave').click();
    await closed(stubborn);
  });

  await step('a selector in a popover leaves it open', () => inPopover(page));

  await step('one library closes the other’s popup by a press outside', async () => {
    for (const [first, second] of [
      ['menu', 'Astryx menu'],
      ['Astryx selector', 'selector'],
      ['Astryx menu', 'popover'],
    ]) {
      await press(POPUPS[first], fixture);
      const shown = POPUPS[first].popup(page);
      await shown.waitFor();
      await settled(page);
      await press(POPUPS[second], fixture);
      await closed(shown);
      await page.mouse.move(0, 0);
      await page.keyboard.press('Escape');
      await closed(POPUPS[second].popup(page));
    }
  });

  await step('a dialog opened from a menu gives focus back to its button', async () => {
    for (const [menu, item, title] of [
      ['Menu', 'Open oodi dialog', 'oodi 1'],
      ['Menu', 'Confirm', 'Sure?'],
      ['Area', 'Open oodi dialog', 'oodi 1'],
      ['Astryx menu', 'Open oodi dialog', 'oodi 1'],
    ]) {
      const trigger = button(fixture, menu);
      // With the keyboard, and in WebKit with a press, which doesn't focus a button there.
      for (const keyboard of [true, false]) {
        if (menu === 'Area') await trigger.click({ button: 'right' });
        else if (keyboard) {
          await trigger.focus();
          await page.keyboard.press('Enter');
        } else await trigger.click();
        const pick = page.getByRole('menuitem', { name: item, exact: true });
        await pick.waitFor();
        await settled(page);
        if (keyboard) await pick.press('Enter');
        else await pick.click();
        const shown = page.locator('dialog:modal').filter({ hasText: title });
        await shown.waitFor();
        await settled(page);
        assert.deepEqual(await modals(page), [title]);
        assert(await shown.evaluate((el) => el.contains(document.activeElement)), `focus moved into ${title}`);
        await page.mouse.move(0, 0);
        await page.keyboard.press('Escape');
        await closed(shown);
        if (keyboard || !menu.startsWith('Astryx')) await focused(trigger, `${title} from ${menu}`);
      }
    }
  });

  await step('confirmation starts on Cancel, and a press outside leaves it open', async () => {
    const confirm = page.getByRole('alertdialog', { name: 'Sure?' });
    await button(fixture, 'Menu').click();
    await page.getByRole('menuitem', { name: 'Confirm' }).click();
    await focused(button(confirm, 'Cancel'), 'Cancel');
    await settled(page);
    await page.mouse.click(5, 5);
    await settled(page);
    assert.deepEqual(await modals(page), ['Sure?']);
    await button(confirm, 'Do it').click();
    await closed(confirm);
    assert.equal(await picked(fixture).textContent(), 'confirmed');
    // Other dialogs close.
    const plain = await openPath(page, ['oodi']);
    await page.mouse.click(5, 5);
    await closed(plain);
  });

  await step('tooltips: hover and Tab open them, a returning focus doesn’t, and Escape closes only them', async () => {
    const inner = await openPath(page, ['oodi']);
    const menu = button(inner, 'Menu');
    const tooltip = inner.getByRole('tooltip').filter({ hasText: 'Opens a menu' });
    await menu.hover();
    await onTop(tooltip, 'the tooltip');
    await page.keyboard.press('Escape');
    await closed(tooltip);
    assert.deepEqual(await modals(page), ['oodi 1']);
    await menu.click();
    await inner.getByRole('menu').waitFor();
    // absence: no tooltip beside the open menu, nor once focus is back.
    await settled(page);
    assert.equal(await tooltip.count(), 0);
    await page.mouse.move(0, 0);
    await page.keyboard.press('Escape');
    await focused(menu, 'the menu');
    await settled(page);
    assert.equal(await tooltip.count(), 0);
    // Nor by a press after keys.
    await page.keyboard.press('Enter');
    await inner.getByRole('menu').waitFor();
    await page.keyboard.press('ArrowDown');
    await inner.getByRole('menuitem', { name: 'Remove' }).click();
    await focused(menu, 'the menu');
    await settled(page);
    assert.equal(await tooltip.count(), 0);
    await page.keyboard.press('Escape');
    await closed(inner);
  });

  await step('key bindings stay off while a popup has the keyboard', async () => {
    const before = await store(page);
    for (const name of ['menu', 'selector', 'searchable selector', 'popover']) {
      await press(POPUPS[name], fixture);
      const shown = POPUPS[name].popup(page);
      await shown.waitFor();
      await settled(page);
      await pressBindings(page);
      assert.deepEqual(await store(page), before, name);
      await page.mouse.move(0, 0);
      await page.keyboard.press('Escape');
      await closed(shown);
    }
    // They are back with the terminal.
    await page
      .locator('[data-pane-terminal]')
      .first()
      .click({ position: { x: 20, y: 400 } });
    await page.keyboard.press('Control+a');
    await page.keyboard.press('c');
    await poll(async () => (await store(page)).windows === before.windows + 1, { message: 'a new window' });
    await settled(page);
  });

  await step('notifications and pressed keys show above dialogs and popups', async () => {
    const host = page.locator('.btm-toasts');
    const card = host.locator('[data-toast-id]');
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.setState({ keyOverlay: true });
    });
    for (const path of PATHS) {
      const inner = await openPath(page, path);
      const menu = POPUPS.menu.popup(inner);
      await press(POPUPS.menu, inner);
      await menu.waitFor();
      await notify(page, 'Over all of it');
      await onTop(card, `a notification over ${path}`);
      await onTop(menu, `the menu beside a notification in ${path}`);
      await page.keyboard.press('ArrowDown');
      const overlay = page.locator('[popover]:popover-open:has([data-key-overlay-entry])');
      await overlay.waitFor();
      // It passes presses, so what it covers is on top for them.
      assert(await overlay.evaluate((el) => el.closest('dialog') === null || el.closest('dialog:modal') !== null));
      await card.getByRole('button', { name: /dismiss/i }).click();
      await closed(card);
      assert.deepEqual((await modals(page)).length, path.length);
      if (await menu.isVisible()) await page.keyboard.press('Escape');
      await closed(menu);
      for (const _ of path) {
        await page.keyboard.press('Escape');
        await settled(page);
      }
      assert.deepEqual(await modals(page), []);
    }
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.setState({ keyOverlay: false });
    });
  });

  await step('Back closes the top layer, and a dialog that stays keeps the keyboard', async () => {
    // Playwright's evaluations count as input, so none happens between the presses.
    const back = async (count = 1) => {
      await page.evaluate(() => void ((window as any).native = true));
      for (let i = 0; i < count; i++) await page.keyboard.press('Escape');
      await page.evaluate(() => void ((window as any).native = false));
      await settled(page);
    };
    const names = ['menu', 'selector', 'searchable selector', 'popover', 'info tip', 'Astryx menu', 'Astryx selector'];
    for (const path of [['Astryx'], ['oodi', 'Astryx'], ['oodi', 'oodi']]) {
      const inner = await openPath(page, path);
      const open = await modals(page);
      for (const name of names) {
        const shown = POPUPS[name].popup(inner);
        await press(POPUPS[name], inner);
        await shown.waitFor();
        await settled(page);
        await page.mouse.move(0, 0);
        await back();
        await closed(shown);
        assert.deepEqual(await modals(page), open, `Back with the ${name}`);
        if (returnsFocus(page, name)) await focused(POPUPS[name].trigger(inner), `after Back, ${name}`);
      }
      if (path.join() === 'oodi,oodi') break;
      await back(path.length);
      assert.deepEqual(await modals(page), [], `Back in ${path}`);
    }
    await back();
    assert.deepEqual(await modals(page), ['oodi 1']);
    await focused(button(dialog(page, 'oodi 1'), 'oodi dialog'), 'after Back');
    await press(POPUPS.menu, dialog(page, 'oodi 1'));
    await POPUPS.menu.popup(page).waitFor();
    await settled(page);
    // One for each layer.
    await back(2);
    assert.deepEqual(await modals(page), []);

    await button(fixture, 'Stubborn').click();
    const stubborn = dialog(page, 'Stubborn');
    const field = stubborn.getByRole('textbox', { name: 'Task' });
    await focused(field, 'the field');
    await press(POPUPS.selector, stubborn);
    await POPUPS.selector.popup(stubborn).waitFor();
    await settled(page);
    await back(6);
    assert.deepEqual(await modals(page), ['Stubborn']);
    await closed(POPUPS.selector.popup(stubborn));
    assert(await stubborn.evaluate((el) => el.contains(document.activeElement)), 'focus stays in the dialog');
    await button(stubborn, 'Leave').click();
    await closed(stubborn);
    // It is kept, and takes the focus again.
    assert.equal(await page.getByLabel('Asked').count(), 1);
    await button(fixture, 'Stubborn').click();
    await focused(field, 'the field, again');
    await button(stubborn, 'Leave').click();
    await closed(stubborn);

    if (!chromium) return;
    // Without a dialog, only Chromium tells a page of a Back.
    for (const name of ['menu', 'popover']) {
      await press(POPUPS[name], fixture);
      const shown = POPUPS[name].popup(page);
      await shown.waitFor();
      await settled(page);
      await back();
      await closed(shown);
    }
  });
}

const notify = (page: Page, message: string) =>
  page.evaluate(async (message) => {
    const { showNotification } = await import('/src/lib/notifications.ts' as string);
    showNotification({ message, level: 'error' });
  }, message);

const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true };
const SAFE = 34;
const KEYBOARD = 300;

/** Selectors and menus as sheets. */
async function onPhone(page: Page) {
  const fixture = page.locator('#popups-fixture');
  const css = (name: string, value: string) =>
    page.evaluate(([name, value]) => document.documentElement.style.setProperty(name, value), [name, value]);
  const tops = (scope: Scope) => scope.locator('dialog:modal').last();
  // A long press comes as a right click.
  const touch = (popup: Popup, scope: Scope) => (popup.right ? press(popup, scope) : popup.trigger(scope).tap());

  await step('menus and selectors open as sheets, clear of the safe area and keyboard', async () => {
    for (const path of [[], ['oodi'], ['Astryx'], ['oodi', 'oodi']]) {
      let scope: Scope = fixture;
      for (const [i, lib] of path.entries()) {
        await button(scope, `${lib} dialog`).tap();
        scope = dialog(page, `${lib} ${i + 1}`);
        await scope.waitFor();
        await settled(page);
      }
      for (const name of ['menu', 'context menu', 'selector', 'searchable selector']) {
        const what = `${name} in ${path.join(', ') || 'the page'}`;
        await css('--btm-safe-bottom', `${SAFE}px`);
        await touch(POPUPS[name], scope);
        const list = page.getByRole(name.endsWith('menu') ? 'menu' : 'listbox');
        await list.waitFor();
        const sheet = tops(page);
        await settled(page);
        assert.equal((await modals(page)).length, path.length + 1, what);
        const box = async () => (await sheet.boundingBox())!;
        let { x, y, width, height } = await box();
        assert.deepEqual([x, width, Math.round(y + height)], [0, 390, 664], what);
        const last = sheet.getByRole('option').or(sheet.getByRole('menuitem')).last();
        await last.scrollIntoViewIfNeeded();
        const end = (await last.boundingBox())!;
        assert(end.y + end.height <= 664 - SAFE, `${what}: ${end.y + end.height} reaches the safe area`);
        assert(end.height >= 44, `${what}: ${end.height}px for a finger`);
        // The keyboard shrinks the visual viewport.
        await css('--btm-safe-bottom', '0px');
        await css('--btm-viewport-height', `${664 - KEYBOARD}px`);
        await settled(page);
        ({ y, height } = await box());
        assert(y >= 0 && y + height <= 664 - KEYBOARD + 1, `${what}: ${y}–${y + height} over the keyboard`);
        await last.scrollIntoViewIfNeeded();
        await onTop(last, what);
        await css('--btm-viewport-height', '664px');
        await button(sheet, 'Close').tap();
        await closed(list);
        await settled(page);
        assert.equal((await modals(page)).length, path.length, what);
        await focused(POPUPS[name].trigger(scope), what);
      }
      // Picking one, and a tap on the page above.
      await POPUPS.selector.trigger(scope).tap();
      await tops(page).getByRole('option', { name: 'Beta' }).tap();
      await poll(async () => (await picked(scope).textContent()) === 'Beta', { message: 'picks Beta' });
      await settled(page);
      await touch(POPUPS['context menu'], scope);
      await tops(page).getByRole('menuitem', { name: 'Pick area' }).tap();
      await poll(async () => (await picked(scope).textContent()) === 'Area', { message: 'picks Area' });
      await settled(page);
      for (const name of ['menu', 'context menu']) {
        await touch(POPUPS[name], scope);
        await tops(page).getByRole('menu').waitFor();
        await settled(page);
        await page.touchscreen.tap(195, 8);
        await closed(page.getByRole('menu'));
        await settled(page);
        assert.equal((await modals(page)).length, path.length, `a tap above closes just the ${name}`);
      }
      for (let i = path.length; i > 0; i--) {
        await page.keyboard.press('Escape');
        await settled(page);
      }
      assert.deepEqual(await modals(page), []);
    }
  });

  await step('key bindings stay off in a sheet, before anything in it has the focus', async () => {
    const before = await store(page);
    for (const name of ['searchable selector', 'selector', 'menu']) {
      await POPUPS[name].trigger(fixture).tap();
      const list = page.getByRole(name === 'menu' ? 'menu' : 'listbox');
      await list.waitFor();
      await settled(page);
      for (const focus of [false, true]) {
        if (focus) await button(tops(page), 'Close').focus();
        await pressBindings(page);
        assert.deepEqual(await store(page), before, name);
      }
      await button(tops(page), 'Close').tap();
      await closed(list);
      await settled(page);
    }
  });

  await step('a selector in a popover opens as a sheet, and leaves it open', () => inPopover(page));

  // Only Chromium can pretend to have a notch.
  if (!isWebKit(page))
    await step('dialogs, sheets, and popovers stay clear of a notch', async () => {
      await css('--btm-safe-bottom', '');
      const cdp = await page.context().newCDPSession(page);
      const inset = (insets: { top?: number; right?: number; bottom?: number; left?: number }) =>
        // Newer than Playwright's types.
        cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets } as never);
      for (const { width, height, ...insets } of [
        { width: 390, height: 664, top: 59, right: 0, bottom: SAFE, left: 0 },
        { width: 844, height: 390, top: 0, right: 59, bottom: 21, left: 59 },
      ]) {
        await page.setViewportSize({ width, height });
        await inset(insets);
        await settled(page);
        for (const [name, shown] of [
          ['Large', dialog(page, 'Large')],
          ['oodi dialog', dialog(page, 'oodi 1')],
          ['Menu', tops(page)],
          ['Edge', page.getByRole('dialog', { name: 'Edge' })],
        ] as const) {
          await button(fixture, name).tap();
          await shown.waitFor();
          await settled(page);
          const controls = await shown.evaluate((el) =>
            [...el.querySelectorAll('button, input, h2, [role="menuitem"]')]
              .filter((control) => control.checkVisibility() && control.clientWidth > 1)
              .map((control) => control.getBoundingClientRect().toJSON() as DOMRect),
          );
          assert(controls.length > 0, name);
          for (const { left, right, top, bottom } of controls) {
            const what = `${name} at ${width}px: ${[left, top, right, bottom]}`;
            assert(left >= insets.left && right <= width - insets.right, what);
            // The rest of a long dialog scrolls.
            if (name !== 'oodi dialog') assert(top >= insets.top && bottom <= height - insets.bottom, what);
          }
          await page.keyboard.press('Escape');
          await closed(shown);
        }
      }
      await inset({});
      await page.setViewportSize(PHONE.viewport!);
      await settled(page);
    });

  await step('a full screen dialog keeps its controls above the keyboard and safe area', async () => {
    await css('--btm-safe-bottom', `${SAFE}px`);
    await button(fixture, 'Stubborn').tap();
    const stubborn = dialog(page, 'Stubborn');
    await focused(stubborn.getByRole('textbox', { name: 'Task' }), 'the field');
    const bottom = async () => {
      const { y, height } = (await stubborn.boundingBox())!;
      return Math.round(y + height);
    };
    await settled(page);
    assert.equal(await bottom(), 664);
    assert.equal(await stubborn.evaluate((el) => getComputedStyle(el).paddingBottom), `${SAFE}px`);
    await css('--btm-viewport-height', `${664 - KEYBOARD}px`);
    await css('--btm-safe-bottom', '0px');
    await settled(page);
    assert.equal(await bottom(), 664 - KEYBOARD);
    const leave = (await button(stubborn, 'Leave').boundingBox())!;
    assert(leave.y + leave.height <= 664 - KEYBOARD, `Leave ends at ${leave.y + leave.height}`);
    await css('--btm-viewport-height', '664px');
  });

  await step('sheets: Back, notifications, and the search field', async () => {
    const stubborn = dialog(page, 'Stubborn');
    await POPUPS.menu.trigger(stubborn).tap();
    await tops(page).getByRole('menu').waitFor();
    await notify(page, 'Over the sheet');
    const card = page.locator('.btm-toasts [data-toast-id]');
    await onTop(card, 'a notification over a sheet');
    await card.getByRole('button', { name: /dismiss/i }).tap();
    await closed(card);
    await settled(page);
    if ((await modals(page)).length === 1) await POPUPS.menu.trigger(stubborn).tap();
    await tops(page).getByRole('menu').waitFor();
    await settled(page);
    // With animations, the first is still sliding out as the next Back comes.
    await animate(page, true);
    const rapid = async (count: number) => {
      await page.evaluate(() => void ((window as any).native = true));
      await Promise.all(Array.from({ length: count }, () => page.keyboard.press('Escape')));
      await page.evaluate(() => void ((window as any).native = false));
      await settled(page);
    };
    const asked = async () => Number(await stubborn.getByLabel('Asked').textContent());
    for (const name of ['menu', 'searchable selector']) {
      if (name !== 'menu') {
        await POPUPS[name].trigger(stubborn).tap();
        await page.getByRole('listbox').waitFor();
        await settled(page);
      }
      const before = await asked();
      await rapid(4);
      assert.deepEqual(await modals(page), ['Stubborn']);
      assert.equal(await asked(), before + 3, `the first Back is the ${name}'s, and the others the dialog's`);
    }
    await button(stubborn, 'Leave').tap();
    await closed(stubborn);
    await button(fixture, 'oodi dialog').tap();
    await dialog(page, 'oodi 1').waitFor();
    await settled(page);
    await POPUPS.menu.trigger(dialog(page, 'oodi 1')).tap();
    await page.getByRole('menu').waitFor();
    await settled(page);
    await rapid(2);
    assert.deepEqual(await modals(page), [], 'one Back for each');
    await animate(page, false);
    await button(fixture, 'Stubborn').tap();
    await stubborn.waitFor();
    await settled(page);
    // A tap on the selector must not raise the keyboard, so it leaves the field alone.
    await POPUPS['searchable selector'].trigger(stubborn).tap();
    await POPUPS['searchable selector'].popup(page).waitFor();
    const sheet = tops(page);
    const search = sheet.getByRole('searchbox');
    await settled(page);
    assert(!(await hasFocus(search)));
    const before = (await sheet.boundingBox())!;
    await search.fill('Row 42');
    await sheet.getByRole('option').nth(1).waitFor({ state: 'detached' });
    assert.deepEqual(await sheet.boundingBox(), before, 'filtering keeps the height');
    await sheet.getByRole('option', { name: 'Row 42' }).tap();
    await settled(page);
    assert.deepEqual(await modals(page), ['Stubborn']);
    await button(stubborn, 'Leave').tap();
    await closed(stubborn);
  });
}

/** Runs all of it in one engine. */
export async function checkPopups(type: BrowserType) {
  const errors: string[] = [];
  const browser = await launchBrowser(type);
  const open = async (options: BrowserContextOptions, run: (page: Page) => Promise<unknown>) => {
    const context = await browser.newContext(options);
    await context.addInitScript(instrument);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() !== 'error' || message.text().startsWith('Failed to load resource')) return;
      // Linux WebKit reports the Android viewport directive as a parser error.
      if (
        isWebKit(page) &&
        message.args().length === 0 &&
        message.text() === 'Viewport argument key "interactive-widget" not recognized and ignored.'
      ) return;
      errors.push(message.text());
    });
    await signIn(page, url);
    await page.evaluate(() => import('/test-fixtures/ui-popups.tsx' as string));
    await page.locator('#popups-fixture').getByRole('button').first().waitFor();
    await settled(page);
    await run(page);
    await context.close();
  };
  const desktop = { viewport: { width: 1100, height: 760 } };
  try {
    await open(desktop, everywhere);
    await open(desktop, (page) => onPage(page, type === chromium));
    await open(PHONE, onPhone);
  } finally {
    await browser.close();
  }
  assert.deepEqual(errors, []);
}
