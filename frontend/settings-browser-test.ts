// browser-test-stack: surface-stubs
import assert from 'node:assert/strict';
import { command, launchBrowser, poll, settled, step } from './browser-test-utils';

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ colorScheme: 'dark' });
  let resets = 0;
  page.on('websocket', (socket) => {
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
  const view = (name: string) => dialog.getByRole('tab', { name, exact: true }).click();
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
    await page.locator('.astryx-toast').filter({ hasText: 'Temporary settings cleared' }).waitFor();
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
    const replacement = page.locator('.astryx-toast').filter({ hasText: 'Newer update' });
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
