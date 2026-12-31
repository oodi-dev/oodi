// browser-test-stack: team sso
// For its HTTPS: WebKit on Linux keeps no `Secure` session cookie over HTTP.
import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, devices, webkit, type Locator, type Page } from 'playwright';
import {
  addMutedSchemes,
  checkContrast,
  command,
  dismissNotifications,
  fetchModules,
  hasFocus,
  launchBrowser,
  openSettingsSection,
  poll,
  setColorScheme,
  settingsSection,
  settled,
  signInAs,
  step,
  teamMembers,
  trustStack,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL!;
const configFile = join(process.env.OODI_TEST_CONFIG_HOME!, 'oodi', 'config.toml');
const SECTIONS = [
  'General',
  'Notifications',
  'Key binds',
  'Logging',
  'Wallpaper',
  'Terminal',
  'Effects',
  'Connect',
  'Account',
  'Members',
  'Config file',
];
/** Everyone's, unlike Animations, and on phones too. */
const SHARED = 'chat_prompt_suggestions';
const { Ada } = teamMembers();

const settingsOf = (page: Page) => page.getByRole('dialog', { name: 'Settings', exact: true });
const button = (scope: Locator | Page, name: string) => scope.getByRole('button', { name, exact: true });
const searchOf = (page: Page) => settingsOf(page).getByRole('textbox', { name: 'Search settings' });
/** Settings lists Account and Members only once the member is known, which can be after the terminal attaches. */
const memberKnown = (page: Page) =>
  waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return !!useStore.getState().teamMe;
  });
const openSettings = async (page: Page, tab?: 'account') => {
  await page.evaluate(async (tab) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().setSettingsOpen(true, tab);
  }, tab);
  await settingsOf(page).waitFor();
  await settled(page);
};
const preview = (page: Page, key = 'vscode_keys') =>
  page.evaluate(async (key) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().configPreview?.[key] as boolean | undefined;
  }, key);
const focused = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return `${active?.tagName}:${active?.innerText?.split('\n')[0] ?? ''}`;
  });
const expectFocus = (page: Page, want: string) =>
  poll(async () => (await focused(page)) === want, { timeout: 3000, message: `focus never reached ${want}` });

/** Its center takes a press, all of it is on screen, and none of its text is cut. */
const pressProblems = (els: Element[], scroll: boolean) =>
  els.map((el) => {
    if (scroll) el.scrollIntoView({ block: 'nearest' });
    const box = el.getBoundingClientRect();
    if (box.left < 0 || box.top < 0 || box.right > innerWidth + 0.5 || box.bottom > innerHeight + 0.5)
      return `off screen at ${JSON.stringify(box)}`;
    for (let at = el.parentElement; at && !at.matches('dialog'); at = at.parentElement) {
      const clip = at.getBoundingClientRect();
      if (getComputedStyle(at).overflowY !== 'visible' && (box.top < clip.top - 0.5 || box.bottom > clip.bottom + 0.5))
        return `clipped by ${at.className}`;
    }
    const cut = [el, ...el.querySelectorAll('*')].find(
      (part) => getComputedStyle(part).overflowX !== 'visible' && part.scrollWidth > part.clientWidth + 1,
    );
    if (cut) return `cuts "${cut.textContent}"`;
    // The first line, as the center of wrapped text can fall between two.
    const line = el.getClientRects()[0];
    const hit = document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2);
    return el.contains(hit) ? '' : `covered by ${hit?.outerHTML.slice(0, 120)}`;
  });
async function expectPressable(target: Locator, what: string, scroll = false) {
  await target.waitFor({ state: 'attached' });
  let problems: string[] = [];
  // WebKit scrolls to a focused element only after the focus.
  await poll(
    async () => {
      problems = await target.evaluateAll(pressProblems, scroll);
      return problems.length === 1 && !problems[0];
    },
    { timeout: 3000, message: () => `${what}: ${problems}` },
  );
}
/** `expectPressable` for the row of every section at once. */
async function expectSectionsPressable(settings: Locator, what: string, scroll = false, sections = SECTIONS) {
  const rows = settings
    .locator('[data-tab-strip]')
    .getByRole('button', { name: new RegExp(`^(${sections.join('|')})$`) });
  const named = await Promise.all(sections.map((name) => settingsSection(settings, name).count()));
  assert.deepEqual(named, sections.map(() => 1), `${what}: one button by each name, not ${named}`);
  const problems = await rows.evaluateAll(pressProblems, scroll);
  assert.deepEqual(problems, sections.map(() => ''), `${what}: ${problems}`);
  return rows;
}
/**
 * The same after scrolling to it, for what a short screen can't fit.
 */
const expectReachable = (target: Locator, what: string) => expectPressable(target, what, true);

addMutedSchemes();
const browser = await launchBrowser(chromium, trustStack());
const touch = await launchBrowser(webkit);
try {
  const page = await signInAs(browser, url, Ada);
  page.setDefaultTimeout(10_000);
  await memberKnown(page);
  const settings = settingsOf(page);
  const search = searchOf(page);
  const alert = page.getByRole('alertdialog');
  const prefix = settings.getByLabel('Prefix key', { exact: true });
  const shown = async () =>
    (await settings.locator('[data-tab-strip] [aria-current="page"]').allInnerTexts()).join() || null;

  await step('every section shows in full beside the settings', async () => {
    await openSettings(page);
    for (const [width, height] of [
      [1280, 800],
      [1024, 560],
      [768, 1024],
    ]) {
      await page.setViewportSize({ width, height });
      await settled(page);
      assert.deepEqual(await settings.locator('[data-tab-value]').allInnerTexts(), SECTIONS);
      await expectSectionsPressable(settings, `sections at ${width}×${height}`);
      assert.equal(await shown(), 'General');
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await settled(page);
  });

  await step('arrows move through the sections, and Right enters one', async () => {
    await settingsSection(settings, 'General').focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await shown(), 'Notifications');
    await expectFocus(page, 'BUTTON:Notifications');
    await page.keyboard.press('End');
    assert.equal(await shown(), 'Config file');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowUp');
    assert.equal(await shown(), 'Config file');
    // Tab cycles as in other dialogs' tab strips.
    await page.keyboard.press('Shift+Tab');
    assert.equal(await shown(), 'Members');
    await openSettingsSection(settings, 'Logging');
    await page.keyboard.press('ArrowRight');
    const level = settings.getByRole('textbox', { name: 'Console level', exact: true });
    assert(await hasFocus(level));
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expectFocus(page, 'BUTTON:Logging');
    assert.equal(await shown(), 'Logging');
  });

  await step('Down enters the number itself from search', async () => {
    for (const label of ['Scrollback lines', 'Recent windows shown']) {
      await search.fill(label);
      await search.press('ArrowDown');
      assert(await hasFocus(settings.getByRole('textbox', { name: label, exact: true })), label);
    }
  });

  await step('a search counts matches by section and finds the config file', async () => {
    await search.fill('toolbar');
    await button(settings, 'Effects, 3 found').waitFor();
    assert.equal(await shown(), null);
    await search.fill('home manager');
    await button(settings, 'Open Config file').waitFor();
    const actions = settings.getByRole('button', { name: /^(Apply|Save|Reset)/ });
    assert.equal(await actions.count(), 0);
    assert.equal(await settings.locator('#settings-search-status').innerText(), 'Config file section found');
    await button(settings, 'Open Config file').click();
    await button(settings, 'Reset shared settings').waitFor();
    assert.equal(await search.inputValue(), '');
    assert.equal(await shown(), 'Config file');
    // From the config file itself, focus still lands on its row.
    await search.fill('home manager');
    await button(settings, 'Open Config file').waitFor();
    await page.keyboard.press('ArrowDown');
    await expectFocus(page, 'BUTTON:Open Config file');
    await page.keyboard.press('Enter');
    await expectFocus(page, 'BUTTON:Config file');
    await page.keyboard.press('ArrowUp');
    assert.equal(await shown(), 'Members');
    // Sections stay reachable from the results.
    await search.fill('toolbar');
    await settingsSection(settings, 'Members').click();
    await settings.getByRole('group', { name: 'Members', exact: true }).waitFor();
    assert.equal(await search.inputValue(), '');
    assert.equal(await shown(), 'Members');
  });

  await step('zooming in keeps the field, its focus and the draft', async () => {
    await openSettingsSection(settings, 'General');
    await prefix.fill('C-x');
    const field = (await prefix.elementHandle())!;
    // 200% on a 1280×800 window.
    await page.setViewportSize({ width: 640, height: 400 });
    await settled(page);
    await settings.getByRole('heading', { name: 'General', exact: true }).waitFor();
    assert(await field.evaluate((el) => el === document.activeElement), 'the field lost focus');
    await settings.getByText('1 pending change', { exact: true }).waitFor();
    for (const name of ['Apply to team', 'Save to config.toml', 'All settings', 'Close'])
      await expectPressable(button(settings, name), `${name} at 640×400`);
    await page.setViewportSize({ width: 1280, height: 800 });
    await settled(page);
    assert(await field.evaluate((el) => el === document.activeElement), 'the field lost focus');
    assert.equal(await prefix.inputValue(), 'C-x');
    // A focused section goes away with the list.
    await settingsSection(settings, 'General').focus();
    await page.setViewportSize({ width: 640, height: 400 });
    await expectFocus(page, 'H2:General');
    // A search stays, above the list.
    await page.setViewportSize({ width: 1280, height: 800 });
    await search.fill('prefix');
    await page.setViewportSize({ width: 640, height: 400 });
    await settled(page);
    assert(await hasFocus(search));
    assert.equal(await prefix.inputValue(), 'C-x');
  });

  await step('Escape and Back leave the search, the section, then Settings', async () => {
    await page.keyboard.press('Escape');
    assert.equal(await search.inputValue(), '');
    assert(await hasFocus(search));
    await page.keyboard.press('ArrowDown');
    await expectFocus(page, 'BUTTON:General');
    await page.keyboard.press('ArrowDown');
    await expectFocus(page, 'BUTTON:Notifications');
    assert.equal(await shown(), 'General', 'arrows in the full list only move focus');
    await page.keyboard.press('Enter');
    await expectFocus(page, 'H2:Notifications');
    await page.keyboard.press('Escape');
    await expectFocus(page, 'BUTTON:Notifications');
    // Right opens the focused row, not the last one shown.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await expectFocus(page, 'H2:Key binds');
    await page.keyboard.press('Escape');
    await expectFocus(page, 'BUTTON:Key binds');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Space');
    await expectFocus(page, 'H2:Notifications');
    await page.keyboard.press('Escape');
    // Typing in a section searches.
    await page.keyboard.press('Enter');
    await expectFocus(page, 'H2:Notifications');
    await page.keyboard.type('vs code');
    assert.equal(await search.inputValue(), 'vs code');
    await settings.getByRole('switch', { name: 'VS Code keys' }).waitFor();
    await page.keyboard.press('Escape');
    await settingsSection(settings, 'Notifications').click();
    // The close request an Android back gesture makes.
    const back = () => settings.evaluate((el) => el.dispatchEvent(new Event('cancel', { cancelable: true })));
    await back();
    await expectFocus(page, 'BUTTON:Notifications');
    await back();
    await button(alert, 'Keep editing').click();
    await alert.waitFor({ state: 'hidden' });
    await expectFocus(page, 'BUTTON:Notifications');
    await settings.getByText('1 pending change', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await button(alert, 'Discard changes').click();
    await settings.waitFor({ state: 'hidden' });
  });

  await step('repeated system Back keeps the draft and Settings on screen', async () => {
    // Hidden from the page, Escape reaches Chromium's close watcher, as Android's Back does.
    await page.evaluate(() => {
      const hide = (e: KeyboardEvent) => e.key === 'Escape' && e.stopImmediatePropagation();
      window.addEventListener('keydown', hide, true);
      (window as any).showEscape = () => window.removeEventListener('keydown', hide, true);
    });
    // Playwright's own evaluations count as input, which would let the page block every Back.
    const cdp = await page.context().newCDPSession(page);
    const until = (expression: string) =>
      poll(async () => (await cdp.send('Runtime.evaluate', { expression, returnByValue: true })).result.value === true, {
        timeout: 5000,
        message: `never: ${expression}`,
      });
    const onRow = `document.activeElement?.dataset.tabValue === 'general'`;
    const open = (selector: string) => `!!document.querySelector('${selector}:modal')`;
    await openSettings(page);
    await openSettingsSection(settings, 'General');
    await settings.getByRole('switch', { name: 'VS Code keys' }).click();
    const draft = await preview(page);
    assert.notEqual(draft, undefined);
    await prefix.click();
    await page.keyboard.press('Escape');
    await until(onRow);
    await page.keyboard.press('Escape');
    await until(open('[role="alertdialog"]'));
    await until(open('[aria-label="Settings"]'));
    await settled(page);
    await button(alert, 'Keep editing').click();
    await alert.waitFor({ state: 'hidden' });
    await expectFocus(page, 'BUTTON:General');
    await settings.getByText('1 pending change', { exact: true }).waitFor();
    assert.equal(await preview(page), draft);
    await button(settings, 'Close').click();
    await button(alert, 'Discard changes').click();
    await settings.waitFor({ state: 'hidden' });
    // Without a draft the second Back closes Settings.
    await openSettings(page);
    await openSettingsSection(settings, 'General');
    await page.keyboard.press('Escape');
    await until(onRow);
    await page.keyboard.press('Escape');
    await until(`!document.querySelector('dialog:modal')`);
    assert.equal(
      await page.evaluate(async () => (await import('/src/state/store.tsx' as string)).useStore.getState().settingsOpen),
      false,
    );
    await page.evaluate(() => (window as any).showEscape());
    await cdp.detach();
  });

  const context = await touch.newContext({
    ...devices['iPhone 15'],
    viewport: { width: 390, height: 844 },
    storageState: await page.context().storageState(),
    ignoreHTTPSErrors: true,
  });
  await fetchModules(context);
  const phone = await context.newPage();
  phone.setDefaultTimeout(10_000);
  const load = async () => {
    await phone.goto(url, { timeout: 30_000 });
    await phone.locator('[data-app-shell]').waitFor({ timeout: 30_000 });
    await memberKnown(phone);
    await settled(phone);
  };
  await load();
  const form = settingsOf(phone);
  const phoneAlert = phone.getByRole('alertdialog');
  const toList = async () => {
    const back = form.getByRole('button', { name: /^(All settings|Back to Settings)$/ });
    if (await back.isVisible()) await back.tap();
  };
  /** Out of Settings, to the place under it. */
  const leave = async () => {
    await toList();
    await form.getByRole('button', { name: /^Back to (?!Settings)/ }).tap();
  };
  const tapSection = async (name: string) => {
    await toList();
    await settingsSection(form, name).tap();
    await form.getByRole('group', { name, exact: true }).waitFor();
  };
  const resize = async (width: number, height: number) => {
    await phone.setViewportSize({ width, height });
    await settled(phone);
  };

  await page.setViewportSize({ width: 1280, height: 800 });
  await settled(page);
  for (const target of [page, phone]) {
    const dialog = settingsOf(target);
    const width = target.viewportSize()!.width;
    for (const scheme of ['light', 'dark'] as const) {
      await step(`Settings at ${width}px in ${scheme} previews the palette and font`, async () => {
        await setColorScheme(target, scheme);
        await openSettings(target);
        await openSettingsSection(dialog, 'General');
        const pick = async (name: string, option: string) => {
          const trigger = dialog.getByRole('combobox', { name, exact: true });
          await trigger.click();
          await target.getByRole('option', { name: option, exact: true }).click();
          await settled(target);
          assert(await hasFocus(trigger), name);
        };
        const surface = () => dialog.evaluate((el) => getComputedStyle(el).backgroundColor);
        const original = await surface();
        await checkContrast(dialog, 'General');
        await pick(scheme === 'light' ? 'Light color scheme' : 'Dark color scheme', `muted-${scheme}`);
        assert.notEqual(await surface(), original);
        await pick('Terminal font', 'Fira Code');
        await dialog.getByText('2 pending changes', { exact: true }).waitFor();
        for (const section of ['Terminal', 'Members', 'Account', 'Connect', 'Wallpaper', 'Config file']) {
          await openSettingsSection(dialog, section);
          if (section === 'Members') await button(dialog, 'Manage Bob').waitFor();
          if (section === 'Account') await button(dialog, 'Create token').waitFor();
          if (section === 'Wallpaper') {
            await pick('Add shader layer', 'Aurora');
            await dialog.getByRole('textbox', { name: 'Color A value', exact: true }).waitFor();
            await pick('Add shader layer', 'Grid');
            await dialog.getByRole('switch', { name: 'Layer 2 enabled' }).waitFor();
            const overflow = await dialog.locator('footer').evaluate((footer) => {
              const column = footer.parentElement!;
              return column.scrollHeight - column.clientHeight;
            });
            assert.equal(overflow, 0, 'the footer should stay pinned while the shader controls scroll');
          }
          if (section === 'Config file') {
            const file = dialog.getByRole('textbox', { name: 'Generated TOML' });
            await poll(async () => (await file.inputValue()).includes('aurora'));
            assert.match(await file.evaluate((el) => getComputedStyle(el).fontFamily), /^"?Fira Code/);
          }
          await settled(target);
          await checkContrast(dialog, section);
          const panel = dialog.getByRole('group', { name: section, exact: true });
          assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), section);
        }
        await (target === phone ? leave() : button(dialog, 'Close').first().click());
        await button(target.getByRole('alertdialog'), 'Discard changes').click();
        await dialog.waitFor({ state: 'hidden' });
        await settled(target);
        await openSettings(target);
        assert.equal(await surface(), original);
        await (target === phone ? leave() : button(dialog, 'Close').first().click());
        await dialog.waitFor({ state: 'hidden' });
      });
    }
  }

  await step('a phone lists the sections and Back returns to the one left', async () => {
    await openSettings(phone);
    // Key binds are for a keyboard.
    const sections = SECTIONS.filter((name) => name !== 'Key binds');
    assert.deepEqual(await form.locator('[data-tab-value]').allInnerTexts(), sections);
    for (const [width, height] of [
      [390, 844],
      [320, 568],
      [844, 390],
    ]) {
      await resize(width, height);
      const rows = await expectSectionsPressable(form, `sections at ${width}×${height}`, true, sections);
      const heights = await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      assert(Math.min(...heights) >= 44, `${heights}`);
    }
    await settingsSection(form, 'Members').tap();
    await expectFocus(phone, 'H2:Members');
    await expectPressable(button(form, 'Back to Settings'), 'Back in landscape');
    await button(form, 'Back to Settings').tap();
    await expectFocus(phone, 'BUTTON:Members');
    await expectPressable(settingsSection(form, 'Members'), 'the section left');
    await leave();
    await form.waitFor({ state: 'hidden' });
    // The account menu goes straight to its section.
    await openSettings(phone, 'account');
    await form.getByRole('group', { name: 'Account', exact: true }).waitFor();
    await leave();
    await form.waitFor({ state: 'hidden' });
  });

  await step('long actions and the reset stay reachable at 390×664', async () => {
    await command(page, { type: 'update_config', update: { show_pane_titles: true } });
    await resize(390, 664);
    await openSettings(phone);
    await tapSection('General');
    await form.getByRole('switch', { name: 'Animations' }).tap();
    await form.getByRole('switch', { name: 'Chat prompt suggestions' }).tap();
    await form.getByText('2 pending changes', { exact: true }).waitFor();
    // Save is in the bar, the rest at the end of the section.
    await expectPressable(button(form, 'Save'), 'Save');
    await expectReachable(button(form, 'Apply to browser and team'), 'Apply');
    await tapSection('Config file');
    await expectPressable(button(form, 'Save'), 'Save');
    for (const name of ['Reset shared settings', 'Apply to browser and team']) await expectReachable(button(form, name), name);
    await button(form, 'Reset shared settings').tap();
    await phoneAlert.waitFor();
    await settled(phone);
    await expectPressable(button(phoneAlert, 'Reset shared settings'), 'the reset confirmation');
    await button(phoneAlert, 'Cancel').tap();
    await phoneAlert.waitFor({ state: 'hidden' });
  });

  await step('reopening Config file retries a failed preview', async () => {
    await toList();
    let failed = 0;
    await phone.route('**/api/config/preview', (route) => (failed++, route.fulfill({ status: 500, body: 'No preview' })), {
      times: 1,
    });
    await tapSection('Config file');
    const failure = form.getByRole('group', { name: 'Config file', exact: true }).getByText('No preview');
    await failure.waitFor();
    assert.equal(failed, 1);
    await toList();
    await settingsSection(form, 'Config file').tap();
    await failure.waitFor({ state: 'hidden' });
    await button(form, 'Copy TOML').and(form.locator(':not([aria-disabled=true])')).waitFor();
  });

  await step('a failed mixed save keeps focus and both drafts', async () => {
    await tapSection('General');
    const draft = await preview(phone, SHARED);
    assert.notEqual(draft, undefined);
    const save = button(form, 'Save');
    chmodSync(configFile, 0o444);
    try {
      await save.focus();
      await phone.keyboard.press('Enter');
      await form.getByRole('group', { name: 'Config file', exact: true }).waitFor();
      await settled(phone);
    } finally {
      chmodSync(configFile, 0o644);
    }
    assert(await hasFocus(save), `focus went to ${await focused(phone)}`);
    assert.equal(await preview(phone, SHARED), draft);
    await form.getByText('2 pending changes', { exact: true }).waitFor();
  });

  await step('everything stays reachable with config and profile edits', async () => {
    // The failed save left an error notification.
    const toast = form.locator('[data-toast-id]');
    await toast.first().waitFor();
    await expectPressable(toast.first().getByRole('button', { name: 'Dismiss notification' }), 'Dismiss');
    await dismissNotifications(phone);
    await tapSection('Account');
    assert.equal(await form.getByRole('button', { name: /^(Apply|Reset)/ }).count(), 0);
    await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Ada Pending');
    await form.getByText('2 pending changes · Unsaved profile').waitFor();
    const draft = await preview(phone, SHARED);
    for (const [width, height] of [
      [320, 568],
      [320, 400],
      [844, 390],
    ]) {
      const at = ` at ${width}×${height}`;
      await resize(width, height);
      await tapSection('General');
      for (const name of ['Back to Settings', 'Save']) await expectPressable(button(form, name), name + at);
      await expectReachable(form.getByRole('switch', { name: 'Chat prompt suggestions' }), 'a setting' + at);
      await expectReachable(button(form, 'Apply to browser and team'), 'Apply' + at);
      await tapSection('Config file');
      await expectReachable(button(form, 'Reset shared settings'), 'Reset' + at);
      await expectPressable(button(form, 'Save'), 'Save' + at);
      const note = form.getByText(/Save writes/);
      const generated = await form.getByRole('textbox', { name: 'Generated TOML' }).boundingBox();
      assert(generated!.height >= 100, `the preview is ${generated!.height}px tall` + at);
      // The note scrolls with the preview.
      const gap = (await note.boundingBox())!.y - generated!.y - generated!.height;
      assert(gap >= 0, `the note overlaps the preview by ${-gap}px` + at);
      await expectReachable(note, 'the note' + at);
      await tapSection('Account');
      await expectReachable(button(form, 'Save'), 'the profile’s Save' + at);
      await leave();
      await phoneAlert.waitFor();
      await settled(phone);
      for (const name of ['Discard changes', 'Keep editing']) await expectReachable(button(phoneAlert, name), name + at);
      await button(phoneAlert, 'Keep editing').tap();
      await phoneAlert.waitFor({ state: 'hidden' });
      assert(await phone.evaluate(() => !!document.activeElement?.closest('dialog:modal')), 'focus left Settings' + at);
      assert.equal(await preview(phone, SHARED), draft);
      await tapSection('Account');
      assert.equal(await form.getByRole('textbox', { name: 'Name', exact: true }).inputValue(), 'Ada Pending');
    }
    await toList();
    await form.getByText('2 pending changes · Unsaved profile').waitFor();
    // T308-H1: what takes focus on touch, and whether the tap could raise the keyboard.
    await phone.evaluate(() => {
      const log: string[] = ((window as any).focusLog = []);
      let tapping = false;
      document.addEventListener('click', () => ((tapping = true), setTimeout(() => (tapping = false))), true);
      document.addEventListener('focusin', (e) => {
        const input = (e.target as Element).matches('textarea');
        if (input) log.push(`textarea during ${tapping ? 'the tap' : 'a later task'}`);
      });
    });
    await leave();
    await button(phoneAlert, 'Discard changes').tap();
    await form.waitFor({ state: 'hidden' });
    await settled(phone);
    console.log('Focus after closing on touch', await focused(phone), await phone.evaluate(() => (window as any).focusLog));
    assert.equal(await preview(phone, SHARED), undefined);
    await command(page, { type: 'reset_config' });
  });

  await step('a short touch window keeps the shown section in view', async () => {
    await resize(1024, 560);
    await load();
    const inView = async (name: string, when: string) => {
      const row = settingsSection(form, name, true);
      await row.waitFor();
      await settled(phone);
      await expectPressable(row, `${name} ${when}`);
    };
    await openSettings(phone, 'account');
    await inView('Account', 'on opening');
    await button(form, 'Close').tap();
    await form.waitFor({ state: 'hidden' });
    await openSettings(phone);
    await expectFocus(phone, 'H2:Settings');
    await phone.keyboard.press('Shift+Tab');
    await inView('Config file', 'after Shift+Tab');
    await expectFocus(phone, 'H2:Settings');
    await phone.keyboard.press('Tab');
    await inView('General', 'after Tab');
    await form.getByRole('switch', { name: 'VS Code keys' }).tap();
    const save = button(form, 'Save to config.toml');
    chmodSync(configFile, 0o444);
    try {
      await save.focus();
      await phone.keyboard.press('Enter');
      await form.locator('[data-toast-id]').first().waitFor();
      await inView('Config file', 'after a failed save and its notification');
      assert(await hasFocus(save));
    } finally {
      chmodSync(configFile, 0o644);
    }
    await dismissNotifications(phone);
    await button(form, 'Close').first().tap();
    await button(phoneAlert, 'Discard changes').tap();
    await form.waitFor({ state: 'hidden' });
  });

  await step('system details stack in narrow windows without breaking words', async () => {
    const path = '/System/Volumes/' + 'a-long-volume-name-'.repeat(6);
    await page.route('**/api/system', async (route) => {
      const info = await (await route.fetch()).json();
      const host = { model: 'MacBook Pro (16-inch, M5 Pro)', shell: '/opt/' + 'x'.repeat(80) };
      const disk = { mount: path, usage: { used: 1, total: 2 }, file_system: 'apfs', removable: false };
      await route.fulfill({ json: { ...info, ...host, disks: [disk] } });
    });
    const about = page.getByRole('dialog', { name: 'oodi' });
    const open = (tab: string) =>
      page.evaluate(async (tab) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setOverlay({ mode: 'info', tab });
      }, tab);
    await page.setViewportSize({ width: 390, height: 664 });
    await open('system');
    await about.getByText('MacBook Pro').waitFor();
    for (const width of [390, 320, 844]) {
      await page.setViewportSize({ width, height: 664 });
      await settled(page);
      const report = await about.locator('dl').first().evaluate((list) => {
        const dialog = list.closest('dialog')!.getBoundingClientRect();
        const split: string[] = [];
        for (const value of list.querySelectorAll('dd')) {
          const texts = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
          while (texts.nextNode()) {
            const text = texts.currentNode as Text;
            // Words longer than a line may wrap, as paths do.
            for (const { index, 0: word } of text.data.matchAll(/[^\s-]+-?/g)) {
              const range = document.createRange();
              range.setStart(text, index);
              range.setEnd(text, index + word.length);
              if (word.length < 24 && new Set([...range.getClientRects()].map((r) => r.top)).size > 1) split.push(word);
            }
          }
        }
        const label = [...list.querySelectorAll('dt')].find((dt) => dt.textContent === 'Host')!;
        const value = label.nextElementSibling!.getBoundingClientRect();
        const wide = [...list.querySelectorAll('dt, dd')].filter((el) => el.getBoundingClientRect().right > dialog.right);
        const over = [...list.querySelectorAll('*')].filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 1);
        return { split, stacked: value.top >= label.getBoundingClientRect().bottom, wide: wide.length, over: over.length };
      });
      assert.deepEqual(report, { split: [], stacked: width < 560, wide: 0, over: 0 }, `${width}px`);
    }
    await page.keyboard.press('Escape');
  });
} finally {
  await browser.close();
  await touch.close();
}
