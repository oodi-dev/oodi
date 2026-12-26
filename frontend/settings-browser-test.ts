// browser-test-stack: surface-stubs
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { command, launchBrowser, openSettingsSection, poll, setColorScheme, settled, step } from './browser-test-utils';

/** Check the computed values against the active token rules. */
const compareTokens = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement('div');
    document.querySelector('#root')!.append(probe);
    const tokens = new Map<string, string>();
    const collect = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue;
        if (rule instanceof CSSStyleRule)
          for (const name of rule.style) if (name.startsWith('--')) tokens.set(name, rule.style.getPropertyValue(name));
        if (rule instanceof CSSGroupingRule) collect(rule.cssRules);
      }
    };
    collect(document.querySelector<HTMLStyleElement>('style[data-oodi-tokens]')!.sheet!.cssRules);
    const resolve = (name: string, value: string) => {
      const property = /^--(font-size-|text-.*-size$)/.test(name) ? 'font-size' : '--probe';
      probe.style.setProperty(property, value);
      return getComputedStyle(probe).getPropertyValue(property);
    };
    const different = [...tokens].filter(([name, value]) => resolve(name, value) !== resolve(name, `var(${name})`));
    const [body, code] = ['--text-body-size', '--font-family-code'].map((name) => resolve(name, `var(${name})`));
    probe.style.removeProperty('font-size');
    const inherited = getComputedStyle(probe).fontSize;
    probe.remove();
    const root = document.documentElement;
    return {
      count: tokens.size, different, body, code, inherited,
      mode: root.dataset.theme,
      scheme: getComputedStyle(root).colorScheme,
    };
  });

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ colorScheme: 'dark' });
  let paneSockets = 0;
  let resets = 0;
  page.on('websocket', (socket) => {
    if (socket.url().includes('/ws/pane/')) paneSockets++;
    if (!socket.url().includes('/ws/control')) return;
    socket.on('framesent', ({ payload }) => {
      if (JSON.parse(String(payload)).type === 'reset_config') resets++;
    });
  });
  await page.goto(process.env.OODI_TEST_URL!);
  await page.getByLabel('Access token').fill(process.env.OODI_AUTH_TOKEN!);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const alert = page.getByRole('alertdialog');
  const view = (name: string) => openSettingsSection(dialog, name);
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  const keys = dialog.getByRole('switch', { name: 'VS Code keys' });
  const state = () =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { config, configPreview } = useStore.getState();
      return { current: config.vscode_keys, preview: configPreview?.vscode_keys, overrides: config.has_overrides };
    });
  const reset = button('Reset temporary settings');

  await step('only pending changes need a discard prompt', async () => {
    await settings.click();
    await view('Config file');
    assert(await reset.isDisabled());
    await view('General');
    await keys.click();
    await dialog.getByText('1 pending change', { exact: true }).waitFor();
    await keys.click();
    assert.equal(await button('Apply').count(), 0);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(resets, 0);
  });

  await step('dirty Escape and Close preserve the preview until explicit discard', async () => {
    const original = (await state()).current;
    await settings.click();
    await keys.click();
    await view('Connect');
    assert.equal(await dialog.getByRole('button', { name: /^(Apply|Save|Reset)/ }).count(), 0);
    await dialog.getByText('1 pending change', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await alert.getByRole('button', { name: 'Keep editing' }).waitFor();
    await page.keyboard.press('Escape');
    await alert.waitFor({ state: 'hidden' });
    assert.equal((await state()).preview, !original);
    await view('General');
    await button('Close').last().click();
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    assert.equal(await keys.isChecked(), !original);
    await button('Close').first().click();
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await settled(page);
    assert.deepEqual(await state(), { current: original, preview: undefined, overrides: false });
    assert(await page.evaluate(() => !!document.activeElement?.closest('[data-pane-terminal]')));
  });

  await step('typing scrollback rebuilds the terminal only on Enter or blur', async () => {
    await settings.click();
    await view('Terminal');
    const lines = dialog.getByRole('textbox', { name: 'Scrollback lines' });
    const preview = () =>
      page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().configPreview?.terminal.scrollback;
      });
    await poll(() => paneSockets > 0);
    for (const [value, key] of [['50000', 'Enter'], ['60000', 'Tab']]) {
      const previous = await preview();
      const before = paneSockets;
      await lines.fill('');
      await lines.pressSequentially(value);
      await settled(page);
      assert.equal(paneSockets, before, 'a new pane socket while typing');
      assert.equal(await preview(), previous);
      await lines.press(key);
      await poll(() => paneSockets > before);
      assert.equal(await preview(), Number(value));
      assert.equal(paneSockets, before + 1);
      assert.equal(await lines.evaluate((el) => el === document.activeElement), key === 'Enter');
    }
    await lines.fill('');
    await lines.press('Tab');
    assert.equal(await lines.inputValue(), '60000');
    assert.equal(await preview(), 60000);
    await button('Close').first().click();
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    await dialog.waitFor({ state: 'hidden' });
  });

  await step('server updates, Apply and reset keep pending edits separate', async () => {
    await settings.click();
    await keys.click();
    await command(page, { type: 'update_config', update: { prefix: 'C-g' } });
    assert.equal(await dialog.getByLabel('Prefix key', { exact: true }).inputValue(), 'C-g');
    await button('Apply').click();
    await dialog.waitFor({ state: 'hidden' });
    assert((await state()).overrides);
    await settings.click();
    await dialog.getByLabel('Prefix key', { exact: true }).fill('C-x');
    await view('Config file');
    await reset.click();
    await alert.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(resets, 0);
    await reset.click();
    await alert.getByRole('button', { name: 'Reset temporary settings' }).click();
    await alert.waitFor({ state: 'hidden' });
    await poll(async () => !(await state()).overrides);
    assert(await reset.isDisabled());
    assert.equal(resets, 1);
    await page.locator('[data-toast-id]').filter({ hasText: 'Temporary settings cleared' }).waitFor();
    await view('General');
    assert.equal(await dialog.getByLabel('Prefix key', { exact: true }).inputValue(), 'C-x');
    await page.keyboard.press('Escape');
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    await dialog.waitFor({ state: 'hidden' });
  });

  await step('a displaced action can reclaim its original key', async () => {
    await settings.click();
    await view('Key binds');
    const record = async (action: string) => {
      await button(`Change key for ${action}`).click();
      await button(`Press a key for ${action}`).press('b');
    };
    await record('Display panes');
    await button('Change key for Browser').getByText('Unbound').waitFor();
    await record('Browser');
    await button('Change key for Browser').locator('kbd', { hasText: /^b$/ }).waitFor();
    await button('Change key for Display panes').getByText('Unbound').waitFor();
    await dialog.getByText('2 pending changes').waitFor();
    await view('Config file');
    const file = dialog.getByRole('textbox', { name: 'Generated TOML' });
    await poll(async () => (await file.inputValue()).includes('browser = "b"'));
    assert.match(await file.inputValue(), /display-panes = "b"/);
    await page.keyboard.press('Escape');
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    await dialog.waitFor({ state: 'hidden' });
  });

  await step('undoing a font change restores the original weight without a pending edit', async () => {
    await command(page, { type: 'update_config', update: { font_family: 'Geist Mono', font_weight: 900 } });
    await settings.click();
    const font = dialog.getByRole('combobox', { name: 'Terminal font', exact: true });
    const select = async (family: string) => {
      await font.click();
      await page.getByRole('option', { name: family, exact: true }).click();
    };
    await select('Fira Code');
    await view('Config file');
    const file = dialog.getByRole('textbox', { name: 'Generated TOML' });
    await poll(async () => (await file.inputValue()).includes('font-weight = 700'));
    await view('General');
    await select('Geist Mono');
    await view('Terminal');
    assert.equal(
      await dialog.getByRole('slider', { name: 'Terminal font weight' }).getAttribute('aria-valuenow'),
      '900',
    );
    assert.equal(await button('Apply').count(), 0);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  });

  await step('design tokens follow the preview and touch typography', async () => {
    const check = async (font: string, body: string, target = page) => {
      const tokens = await compareTokens(target);
      assert(tokens.count > 150, `${tokens.count} tokens`);
      assert.deepEqual(tokens.different, []);
      assert(tokens.code.startsWith(`"${font}"`), tokens.code);
      assert.equal(tokens.body, body);
      assert.equal(tokens.inherited, body);
      assert.equal(tokens.mode, tokens.scheme);
      assert.match(tokens.scheme, /^(dark|light)$/);
    };
    await check('Geist Mono', '14px');
    await settings.click();
    await dialog.getByRole('combobox', { name: 'Terminal font', exact: true }).click();
    await page.getByRole('option', { name: 'Fira Code', exact: true }).click();
    await dialog.getByText(/pending change/).waitFor();
    await check('Fira Code', '14px');
    await setColorScheme(page, 'light');
    await check('Fira Code', '14px');
    await setColorScheme(page, 'dark');
    await page.keyboard.press('Escape');
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await check('Geist Mono', '14px');

    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
    const phone = await context.newPage();
    // Supply WebKit's system font measurements in Chromium.
    await phone.addInitScript(() => {
      CSS.supports = new Proxy(CSS.supports, {
        apply: (supports, css, args) =>
          (args[0] === 'font' && args[1] === '-apple-system-body') || Reflect.apply(supports, css, args),
      });
    });
    await phone.goto(`${process.env.OODI_TEST_URL}/s/0`);
    await phone.getByLabel('Access token').fill(process.env.OODI_AUTH_TOKEN!);
    await phone.getByRole('button', { name: 'Connect', exact: true }).click();
    await phone.locator('[data-pane-terminal]').first().waitFor();
    const scale = await phone.addStyleTag({ content: '[data-text-scale] { font-size: 13px !important }' });
    await poll(async () => (await compareTokens(phone)).body === '16px');
    await check('Geist Mono', '16px', phone);
    const geometry = () => phone.evaluate(async () => {
      const { terminalTypeScale } = await import('/src/ui/tokens.ts' as string);
      const styles = getComputedStyle(document.documentElement);
      return [styles.fontSize, styles.getPropertyValue('--spacing-4'), terminalTypeScale(14)['--font-size-base']];
    });
    const original = await geometry();
    await scale.evaluate((el) => {
      el.textContent = '[data-text-scale] { font-size: 44px !important } [data-text-scale=body] { font-size: 34px !important }';
    });
    await poll(async () => (await compareTokens(phone)).body === '32px');
    await check('Geist Mono', '32px', phone);
    assert.deepEqual(await geometry(), original);
    await context.close();
  });

  await step('View task waits for discard and keeps the toast on cancel', async () => {
    const original = await state();
    const url = page.url();
    await settings.click();
    await keys.click();
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().showToast('Check this task', 'attention', { id: 'task', taskId: 1, persistent: true });
    });
    const jump = page.getByRole('button', { name: 'View task' });
    await jump.click();
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    await alert.waitFor({ state: 'hidden' });
    assert.equal(page.url(), url);
    assert.equal((await state()).preview, !original.current);
    await jump.click();
    // The confirmation must not dismiss a replacement in the same row.
    await alert.waitFor();
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().showToast('Newer update', 'attention', { id: 'task', persistent: true });
    });
    const replacement = page.locator('[data-toast-id]').filter({ hasText: 'Newer update' });
    await replacement.waitFor();
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    await page.waitForURL(/\/tasks\/1$/);
    await jump.waitFor({ state: 'hidden' });
    await dialog.waitFor({ state: 'hidden' });
    await settled(page);
    assert(await replacement.isVisible());
    assert.deepEqual(await state(), original);
  });
} finally {
  await browser.close();
}
