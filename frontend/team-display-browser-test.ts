// browser-test-stack: team
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devices, type Page } from 'playwright';
import {
  addMutedSchemes,
  command,
  dismissNotifications,
  launchBrowser,
  openSettingsSection,
  poll,
  settled,
  signInAs,
  step,
  teamMembers,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL!;
const path = join(process.env.OODI_TEST_CONFIG_HOME!, 'oodi', 'config.toml');
const file = () => readFileSync(path, 'utf8');
addMutedSchemes();
const original = file();
const { Ada, Bob } = teamMembers();
const browser = await launchBrowser();
try {
  const ada = await signInAs(browser, url, Ada);
  const bob = await signInAs(browser, url, Bob);
  const tab = await bob.context().newPage();
  await tab.goto(url);
  await settled(tab);
  const state = (page: Page) =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { config, serverConfig, displayPreferences, configPreview } = useStore.getState();
      return { config, serverConfig, displayPreferences, configPreview };
    });
  const settings = () => bob.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = bob.getByRole('dialog', { name: 'Settings', exact: true });
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  const view = (name: string) => openSettingsSection(dialog, name);
  const choose = async (name: string, label: string) => {
    await bob.getByRole('button', { name: 'Commands', exact: true }).click();
    await bob.locator('dialog[open] input').fill(name);
    await bob.getByRole('option').filter({ hasText: name }).first().click();
    const picker = bob.getByRole('dialog', { name: /This browser/ });
    await picker.getByText(label, { exact: true }).click();
    await bob.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
  };
  const mutations: any[] = [];
  const previews: any[] = [];
  bob.on('websocket', (ws) => {
    if (!ws.url().includes('/ws/control')) return;
    ws.on('framesent', ({ payload }) => {
      const message = JSON.parse(String(payload));
      if (['update_config', 'save_config', 'reset_config'].includes(message.type)) mutations.push(message);
    });
  });
  bob.on('request', (r) => {
    if (r.url().endsWith('/api/config/preview')) previews.push(r.postDataJSON());
  });
  await bob.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(url, location.href).pathname !== '/ws/control') return;
        (window as any).control = this;
        if ((window as any).rejectControl) this.close();
      }
    };
  });
  await bob.reload();
  await settled(bob);

  await step('rail and pickers change both Bob tabs without changing Ada', async () => {
    await bob.waitForFunction(() => document.activeElement?.closest('[data-pane-terminal]') != null);
    const appearance = bob.getByRole('button', { name: /Appearance: Auto.*This browser/ });
    await appearance.focus();
    await bob.keyboard.press('Enter');
    await bob.getByRole('button', { name: 'Appearance: Dark · This browser', exact: true }).waitFor();
    await bob.locator('nav.btm-side-nav').getByRole('button', { name: 'More', exact: true }).click();
    const resume = bob.getByRole('menuitem', { name: 'Resume animations', exact: true });
    await resume.hover();
    await bob.getByRole('tooltip').filter({ hasText: 'Resume animations · This browser' }).waitFor();
    await resume.click();
    await choose('Choose colors', 'muted-dark');
    await choose('Choose appearance', 'Light');
    await choose('Choose colors', 'muted-light');
    await choose('Choose font', 'Fira Code (300–700)');
    await choose('Choose font weight', '600');
    await settled(bob);
    const { config, serverConfig, displayPreferences } = await state(bob);
    assert.deepEqual(displayPreferences, {
      appearance: 'light',
      animations: true,
      colors_dark: 'muted-dark',
      colors_light: 'muted-light',
      font_family: 'Fira Code',
      font_weight: 600,
    });
    assert.equal(config.color_scheme, 'muted-light');
    assert.deepEqual(config.theme, config.color_scheme_themes['muted-light']);
    assert.equal(config.terminal.fontWeight, 600);
    await poll(async () => (await state(tab)).config.terminal.fontWeight === 600);
    assert.deepEqual((await state(tab)).displayPreferences, displayPreferences);
    await settled(ada);
    assert.equal(serverConfig.appearance, 'auto');
    assert.equal((await state(ada)).config.appearance, 'auto');
    assert.equal((await state(ada)).config.animations, false);
    assert.equal((await state(ada)).config.has_overrides, false);
    assert.deepEqual(mutations, []);
  });

  await step('cached light palette paints before config and preferences survive reload', async () => {
    const expected = (await state(bob)).config.theme.background;
    const loading = await bob.context().newPage();
    await loading.routeWebSocket(/\/ws\/control/, () => {});
    await loading.goto(url);
    await loading.getByRole('status').getByText('Connecting to oodi').waitFor();
    assert(
      await loading.evaluate((color) => {
        const node = document.createElement('div');
        node.style.background = color;
        return document.body.style.backgroundColor === node.style.backgroundColor;
      }, expected),
    );
    assert.equal(
      await loading.evaluate(() => document.documentElement.style.getPropertyValue('--oodi-font-weight')),
      '600',
    );
    await loading.close();
    await bob.reload();
    await settled(bob);
    assert.equal((await state(bob)).config.color_scheme, 'muted-light');
  });

  await step('live defaults fill unset fields and preserve personal drafts', async () => {
    await command(ada, { type: 'update_config', update: { appearance: 'dark', font_size: 20 } });
    await poll(async () => (await state(bob)).config.terminal.fontSize === 20);
    assert.equal((await state(bob)).config.appearance, 'light');
    await settings();
    await view('Terminal');
    await tab.locator('nav.btm-side-nav').getByRole('button', { name: 'More', exact: true }).click();
    await tab.getByRole('menuitem', { name: 'Pause animations', exact: true }).click();
    await poll(async () => !(await state(bob)).config.animations);
    const size = dialog.getByRole('slider', { name: 'Terminal font size' });
    await size.press('ArrowRight');
    await command(ada, { type: 'update_config', update: { font_size: 22 } });
    await poll(async () => (await state(bob)).config.terminal.fontSize === 22);
    await settled(bob);
    assert.equal((await state(bob)).configPreview.terminal.fontSize, 21);
    await view('Config file');
    await poll(async () => previews.length > 0);
    assert.deepEqual(previews.at(-1), {});
    assert.equal(await button('Save to config.toml').count(), 0);
    await button('Apply to browser').click();
    await dialog.waitFor({ state: 'hidden' });
    await poll(async () => (await state(tab)).config.terminal.fontSize === 21);
    assert.equal((await state(ada)).config.terminal.fontSize, 22);
    assert.deepEqual(mutations, []);
    assert.equal(file(), original);
  });

  await step('restoring browser defaults keeps shared overrides and pending shared edits', async () => {
    await settings();
    await dialog.getByLabel('Prefix key', { exact: true }).fill('C-g');
    await button('Use server defaults').click();
    await poll(async () => (await state(tab)).config.appearance === 'dark');
    assert.equal((await state(tab)).config.terminal.fontSize, 22);
    assert.equal((await state(ada)).config.has_overrides, true);
    assert.deepEqual(mutations, []);
    assert.equal(await dialog.getByLabel('Prefix key', { exact: true }).inputValue(), 'C-g');
    await dialog.getByRole('switch', { name: 'Animations' }).click();
    await button('Apply to browser and team').click();
    await dialog.waitFor({ state: 'hidden' });
    await settled(ada);
    assert.equal((await state(ada)).config.prefix, 'C-g');
    assert.equal((await state(ada)).config.animations, false);
    assert.equal((await state(bob)).config.animations, true);
    assert.deepEqual(
      mutations.map((m) => m.update),
      [{ prefix: 'C-g' }],
    );
  });

  await step('a temporary font limit only clamps the rendered weight', async () => {
    await settings();
    await view('Terminal');
    await dialog.getByRole('slider', { name: 'Terminal font weight' }).press('End');
    await poll(async () => (await state(bob)).configPreview.terminal.fontWeight === 900);
    await command(ada, { type: 'update_config', update: { font_family: 'Fira Code' } });
    await poll(async () => (await state(bob)).configPreview.terminal.fontWeight === 700);
    await button('Apply to browser').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal((await state(bob)).config.terminal.fontWeight, 700);
    assert.equal((await state(bob)).displayPreferences.font_weight, 900);
    await settings();
    await dialog.getByRole('combobox', { name: 'Terminal font', exact: true }).click();
    await bob.getByRole('option', { name: 'Geist Mono', exact: true }).click();
    await view('Terminal');
    const weight = dialog.getByRole('slider', { name: 'Terminal font weight' });
    assert.equal(await weight.getAttribute('aria-valuenow'), '900');
    await weight.press('ArrowLeft');
    await weight.press('ArrowLeft');
    await settled(bob);
    assert.equal((await state(bob)).configPreview.terminal.fontWeight, 700);
    await dialog.getByText('2 pending changes').waitFor();
    await bob.keyboard.press('Escape');
    await bob.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await command(ada, { type: 'update_config', update: { font_family: 'Geist Mono' } });
    await poll(async () => (await state(tab)).config.terminal.fontWeight === 900);
    assert.deepEqual(
      mutations.map((m) => m.update),
      [{ prefix: 'C-g' }],
    );
  });

  await step('file reload, mixed preview and Save keep personal fields out of config.toml', async () => {
    writeFileSync(path, 'appearance = "light"\n' + original);
    await poll(async () => (await state(bob)).config.appearance === 'light');
    assert.equal((await state(bob)).config.animations, true);
    await settings();
    await dialog.getByLabel('Prefix key', { exact: true }).fill('C-x');
    await view('Terminal');
    await dialog.getByRole('slider', { name: 'Terminal font size' }).press('ArrowRight');
    await view('Config file');
    await poll(async () => previews.at(-1)?.prefix === 'C-x');
    assert.deepEqual(previews.at(-1), { prefix: 'C-x' });
    const save = button('Save to browser and config.toml');
    await save.focus();
    await bob.evaluate(() => {
      (window as any).rejectControl = true;
      (window as any).control.close();
    });
    const lost = bob.getByRole('alertdialog', { name: 'Connection lost' });
    await lost.getByText(/Failed attempts/).waitFor();
    await bob.keyboard.press('Escape');
    const retry = lost.getByRole('button', { name: 'Retry now' });
    await retry.focus();
    await bob.evaluate(() => ((window as any).rejectControl = false));
    await bob.keyboard.press('Enter');
    await lost.waitFor({ state: 'detached' });
    await settled(bob);
    await poll(() => save.evaluate(el => document.activeElement === el));
    const restored = await state(bob);
    assert.equal(restored.config.animations, true);
    assert.equal(restored.serverConfig.animations, false);
    assert.equal(restored.configPreview.terminal.fontSize, 19);
    const toml = dialog.getByRole('textbox', { name: 'Generated TOML' });
    await poll(async () => (await toml.inputValue()).includes('prefix = "C-x"'));
    assert.doesNotMatch(await toml.inputValue(), /font-size = 19|font-weight = 900|animations = true/);

    // A failed Save from General opens the file preview with both edits intact.
    await view('General');
    chmodSync(path, 0o444);
    try {
      await save.click();
      await dialog.getByRole('group', { name: 'Config file' }).waitFor();
      await bob.locator('[data-toast-id]').filter({ hasText: `${path} is read-only` }).waitFor();
      await dialog.getByText('2 pending changes').waitFor();
      assert.deepEqual(mutations.at(-1).update, { prefix: 'C-x' });
      assert.equal((await state(bob)).config.terminal.fontSize, 18);
      assert.equal((await state(bob)).configPreview.terminal.fontSize, 19);
      assert.equal((await state(ada)).config.prefix, 'C-a');
      assert.doesNotMatch(file(), /C-x/);
      assert.match(await toml.inputValue(), /prefix = "C-x"/);
      assert.deepEqual(previews.at(-1), { prefix: 'C-x' });
    } finally {
      chmodSync(path, 0o644);
    }
    await save.click();
    await dialog.waitFor({ state: 'hidden' });
    await settled(ada);
    assert.equal(mutations.at(-1).type, 'save_config');
    assert.deepEqual(mutations.at(-1).update, { prefix: 'C-x' });
    assert.match(file(), /prefix = "C-x"/);
    assert.doesNotMatch(file(), /font-size|font-weight|animations = true/);
    assert.equal((await state(bob)).config.terminal.fontSize, 19);
    assert.equal((await state(ada)).config.terminal.fontSize, 18);
  });
  await step('stale and malformed choices fall back independently and Auto follows this browser', async () => {
    await bob.evaluate(() => {
      localStorage.setItem('oodi-team-display-colors_light', '"gone"');
      localStorage.setItem('oodi-team-display-font_family', '"Missing font T329"');
      localStorage.setItem('oodi-team-display-font_weight', '9999');
      localStorage.setItem('oodi-team-display-appearance', '{');
    });
    await bob.reload();
    await settled(bob);
    const { config, serverConfig } = await state(bob);
    assert.equal(config.appearance, 'light');
    assert.equal(config.color_scheme, serverConfig.color_scheme);
    assert.equal(config.terminal.fontFamily, serverConfig.terminal.fontFamily);
    assert.equal(config.terminal.fontWeight, serverConfig.terminal.fontWeight);
    assert.equal(config.terminal.fontSize, 19);
    await bob.getByRole('button', { name: /Appearance: Light/ }).click();
    for (const colorScheme of ['dark', 'light'] as const) {
      await bob.emulateMedia({ colorScheme });
      await poll(async () => (await state(bob)).config.color_mode === colorScheme);
      assert.equal((await state(ada)).config.color_mode, 'light');
    }
  });

  await step('explicit shared reset preserves personal choices', async () => {
    await command(ada, { type: 'update_config', update: { font_size: 25 } });
    await poll(async () => (await state(bob)).serverConfig.terminal.fontSize === 25);
    await settings();
    await view('Config file');
    const reset = button('Reset shared settings');
    const alert = bob.getByRole('alertdialog');
    await reset.click();
    await alert.getByText(/everyone on this server/).waitFor();
    await bob.keyboard.press('Escape');
    await alert.waitFor({ state: 'hidden' });
    assert.equal((await state(ada)).config.terminal.fontSize, 25);
    await reset.click();
    await alert.getByRole('button', { name: 'Reset shared settings' }).click();
    await alert.waitFor({ state: 'hidden' });
    assert(await reset.isDisabled());
    assert.equal(mutations.filter((m) => m.type === 'reset_config').length, 1);
    await poll(async () => !(await state(ada)).config.has_overrides);
    assert.equal((await state(ada)).config.terminal.fontSize, 18);
    assert.equal((await state(bob)).config.terminal.fontSize, 19);
    assert.equal(mutations.at(-1).type, 'reset_config');
    await bob.keyboard.press('Escape');
  });

  await step(
    'a pending window or page key follows other members’ bindings through preview, Apply and Save',
    async () => {
      const otherWindow = button('Change key for New window');
      const pages = dialog.getByRole('group', { name: 'Pages', exact: true });
      const otherPage = pages.getByRole('button', { name: 'Change key for New epic', exact: true });
      const update = (key: string, pageKey: string) =>
        command(ada, {
          type: 'update_config',
          update: { keys: { 'new-window': key }, page_keys: { 'new-epic': pageKey } },
        });
      await update('F6', 'F2');
      await settings();
      await view('Key binds');
      await otherWindow.filter({ hasText: 'F6' }).waitFor();
      await button('Change key for Kill pane').click();
      await button('Press a key for Kill pane').press('F8');
      await update('F9', 'F3');
      await otherWindow.filter({ hasText: 'F9' }).waitFor();
      await button('Change key for Kill pane').filter({ hasText: 'F8' }).waitFor();
      await view('Config file');
      const toml = dialog.getByRole('textbox', { name: 'Generated TOML' });
      await poll(async () => (await toml.inputValue()).includes('kill-pane = "F8"'));
      assert.match(await toml.inputValue(), /new-window = "F9"/);
      assert.deepEqual(previews.at(-1), { keys: { 'kill-pane': 'F8' } });
      await button('Apply to team').click();
      await dialog.waitFor({ state: 'hidden' });
      await settled(ada);
      assert.deepEqual(mutations.at(-1).update, { keys: { 'kill-pane': 'F8' } });
      assert.deepEqual((await state(ada)).config.keys, { 'new-window': 'F9', 'kill-pane': 'F8' });

      await settings();
      await view('Key binds');
      await otherPage.filter({ hasText: 'F3' }).waitFor();
      await pages.getByRole('button', { name: 'Change key for New task', exact: true }).click();
      await pages.getByRole('button', { name: 'Press a key for New task', exact: true }).press('F4');
      await update('F9', 'F5');
      await otherPage.filter({ hasText: 'F5' }).waitFor();
      await button('Save to config.toml').click();
      await dialog.waitFor({ state: 'hidden' });
      assert.deepEqual(mutations.at(-1).update, { page_keys: { 'new-task': 'F4' } });
      assert.match(file(), /new-epic = "F5"/);
      assert.match(file(), /new-task = "F4"/);
      assert.match(file(), /new-window = "F9"/);
    },
  );

  await step('blocked permission is separate from the shared preference, also in search', async () => {
    await bob.evaluate(() => Object.defineProperty(Notification, 'permission', { configurable: true, value: 'denied' }));
    await settings();
    await view('Notifications');
    const panel = dialog.getByRole('group', { name: 'Notifications' });
    assert.match(await panel.innerText(),
      /This browser[\s\S]*OS notifications are off in this browser[\s\S]*site settings[\s\S]*Shared with everyone[\s\S]*OS notifications preference[\s\S]*Minimum level/,
    );
    assert.equal(await button('Use server defaults').count(), 0);
    const preference = dialog.getByRole('switch', { name: 'OS notifications preference' });
    assert(await preference.isChecked());
    await dialog.getByLabel('Search settings').fill('OS notifications');
    await dialog.getByText('OS notifications are off in this browser').waitFor();
    await preference.click();
    assert(!(await preference.isChecked()));
    await preference.click();
    assert.equal(await button('Apply to team').count(), 0);
    await bob.keyboard.press('Escape');
    await bob.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await command(ada, { type: 'update_config', update: { os_notifications: false } });
    await poll(async () => !(await state(bob)).config.notifications.os);
    await settings();
    await view('Notifications');
    await panel.getByText(/The server preference is off/).waitFor();
    await bob.evaluate(() => {
      Object.defineProperty(Notification, 'permission', { configurable: true, value: 'default' });
      window.dispatchEvent(new Event('focus'));
    });
    await button('Allow').waitFor();
    assert.match(await panel.innerText(), /needs permission.*The server preference is off/);
    await bob.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await command(ada, { type: 'reset_config' });
    await bob.reload();
    await settled(bob);
  });

  await step('a quota failure keeps only the unsaved field local until the next successful write', async () => {
    await bob.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'oodi-team-display-appearance') {
          Storage.prototype.setItem = write;
          throw new DOMException('Storage full', 'QuotaExceededError');
        }
        write.call(this, key, value);
      };
    });
    await bob.getByRole('button', { name: /Appearance: Auto/ }).click();
    await bob.getByRole('button', { name: /Appearance: Dark/ }).waitFor();
    assert.equal(await tab.evaluate(() => localStorage.getItem('oodi-appearance')), 'auto');
    await tab.locator('nav.btm-side-nav').getByRole('button', { name: 'More', exact: true }).click();
    await tab.getByRole('menuitem', { name: 'Pause animations', exact: true }).click();
    await poll(async () => !(await state(bob)).config.animations);
    assert.equal((await state(bob)).config.appearance, 'dark');
    assert.equal((await state(tab)).config.appearance, 'auto');
    assert.equal(await tab.evaluate(() => localStorage.getItem('oodi-appearance')), 'auto');
    await bob.getByRole('button', { name: /Appearance: Dark/ }).click();
    await tab.getByRole('button', { name: /Appearance: Light/ }).click();
    await bob.getByRole('button', { name: /Appearance: Auto/ }).waitFor();
  });

  await step('blocked storage keeps display changes in a touch tab', async () => {
    const phone = await browser.newPage({
      ...devices['iPhone 13'],
      colorScheme: 'light',
      viewport: { width: 820, height: 1180 },
      storageState: await ada.context().storageState(),
    });
    await phone.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new Error('Storage denied');
        },
      });
    });
    // A tablet's rail has the switch. Turned into a phone, the form has to fit.
    await phone.goto(url);
    const rail = phone.getByRole('navigation', { name: 'Navigation' });
    await rail.getByRole('button', { name: /Appearance: Light.*This browser/ }).waitFor();
    assert(
      await phone.evaluate(async () => {
        const { STARTUP_THEME, FALLBACK_LIGHT_THEME } = await import('/src/state/startupTheme.ts' as string);
        return STARTUP_THEME.background === FALLBACK_LIGHT_THEME.background;
      }),
    );
    await rail.getByRole('button', { name: /Appearance: Light.*This browser/ }).tap();
    await rail.getByRole('button', { name: /Appearance: Auto/ }).waitFor();
    await rail.getByRole('button', { name: 'Settings', exact: true }).tap();
    await phone.getByRole('dialog', { name: 'Settings', exact: true }).waitFor();
    await phone.setViewportSize({ width: 390, height: 664 });
    const form = phone.getByRole('dialog', { name: 'Settings', exact: true });
    const unavailable = form.locator('[data-toast-id]').filter({ hasText: 'Browser storage unavailable' });
    await unavailable.first().waitFor();
    await dismissNotifications(phone);
    // The phone's layout shows one section at a time.
    await form.getByRole('button', { name: /^(All settings|Back to Settings)$/ }).waitFor();
    await openSettingsSection(form, 'General');
    const reset = phone.getByRole('button', { name: 'Use server defaults' });
    await reset.waitFor();
    const box = (await reset.boundingBox())!;
    assert(box.x >= 0 && box.x + box.width <= 390 && box.y + box.height <= 664);
    await reset.tap();
    assert.equal((await state(phone)).config.appearance, 'light');
    assert.equal((await state(ada)).config.appearance, 'light');
    assert.equal((await state(ada)).config.has_overrides, false);
    console.log('Touch reset button', box);

    await unavailable.first().waitFor();
    await dismissNotifications(phone);
    await form.getByRole('switch', { name: 'Animations' }).tap();
    await form.getByRole('switch', { name: 'Chat prompt suggestions' }).tap();
    await form.getByText('2 pending changes').waitFor();
    await settled(phone);
    for (const name of ['Apply to browser and team', 'Save']) {
      const action = form.getByRole('button', { name, exact: true });
      await action.scrollIntoViewIfNeeded();
      const bounds = await action.boundingBox();
      assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 664);
      assert(await action.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }));
      console.log(name, bounds);
    }
    await phone.setViewportSize({ width: 320, height: 568 });
    await openSettingsSection(form, 'Account');
    await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Pending profile');
    await form.getByText('2 pending changes · Unsaved profile').waitFor();
    await settled(phone);
    const title = form.getByRole('heading', { name: 'Account', exact: true });
    const lines = await title.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return Array.from(range.getClientRects(), r => r.y);
    });
    assert.equal(new Set(lines).size, 1);
    await form.getByRole('button', { name: 'Back to Settings', exact: true }).tap();
    await form.getByRole('button', { name: /^Back to (?!Settings)/ }).tap();
    await phone.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).tap();
    await form.waitFor({ state: 'hidden' });
    assert.equal((await state(phone)).configPreview, null);
  });

  await step('personal Apply returns to a pending profile and profile Save leaves config edits alone', async () => {
    await settings();
    await view('Account');
    const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
    await name.fill('Bobby');
    await view('General');
    await dialog.getByRole('switch', { name: 'Animations' }).click();
    await button('Apply to browser').click();
    assert.equal(await name.inputValue(), 'Bobby');
    await view('General');
    await dialog.getByLabel('Prefix key', { exact: true }).fill('C-g');
    await view('Account');
    await button('Save').click();
    await dialog.getByText('1 pending change', { exact: true }).waitFor();
    await view('General');
    assert.equal(await dialog.getByLabel('Prefix key', { exact: true }).inputValue(), 'C-g');
    assert.equal((await state(ada)).config.prefix, 'C-x');
    await bob.keyboard.press('Escape');
    await bob.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await settings();
    await view('Account');
    assert.equal(await name.inputValue(), 'Bobby');
    await bob.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  });

  await step('View task protects a profile draft without config edits', async () => {
    await settings();
    await view('Account');
    const url = bob.url();
    const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
    await name.fill('Unsaved name');
    await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().showToast('Profile task', 'attention', { taskId: 1, persistent: true });
    });
    const jump = bob.getByRole('button', { name: 'View task' });
    const alert = bob.getByRole('alertdialog');
    await jump.click();
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    await alert.waitFor({ state: 'hidden' });
    assert.equal(bob.url(), url);
    assert.equal(await name.inputValue(), 'Unsaved name');
    await jump.click();
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    await bob.waitForURL(/\/tasks\/1$/);
    await dialog.waitFor({ state: 'hidden' });
    await jump.waitFor({ state: 'hidden' });
  });
} finally {
  await browser.close();
}
