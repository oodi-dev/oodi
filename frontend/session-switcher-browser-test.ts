/** Sessions (prefix + s) by keyboard: reopening selects the attached session with focus in the dialog. */
import assert from 'node:assert/strict';
import { command, focusName, launchBrowser, settled, step, waitForAsync, writeConfig } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

writeConfig('session-sort = "created"\n');

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    return state.terminals.size > 0 && state.config?.session_sort === 'created';
  });

  const first = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions[0].id as string;
  });
  await command(page, { type: 'rename_session', session_id: first, name: 'alpha' });
  for (const name of ['bravo', 'charlie', 'delta']) await command(page, { type: 'create_session', name });
  await page.goto(`${url}/s/alpha`);
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions.length === 4;
  });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Terminal');
  await settled(page);

  const dialog = page.locator('dialog[open]');
  const rows = () => dialog.locator('[data-switcher-row]').evaluateAll((els) => els.map((el) => el.dataset.switcherRow));
  const selected = () => dialog.locator('[data-switcher-row][data-selected]').getAttribute('data-switcher-row');
  const activeWindow = (session: string) =>
    page.evaluate(async (session) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const sess = useStore.getState().allSessions.find((s: { name: string }) => s.name === session);
      return sess.windows[sess.active_window].name as string;
    }, session);
  const terminalFocused = (session: string) =>
    page.waitForFunction(
      (session) =>
        location.pathname.startsWith(`/s/${session}/`) && document.activeElement?.getAttribute('aria-label') === 'Terminal',
      session,
    );
  const openSwitcher = async () => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('s');
    await dialog.waitFor();
    await settled(page);
  };
  /** The fresh tree: all sessions, collapsed, `session` selected and previewed, keys on the dialog. */
  const expectReopened = async (session: string) => {
    assert.deepEqual(await rows(), ['alpha', 'bravo', 'charlie', 'delta']);
    assert.equal(await selected(), session);
    assert(
      await dialog.evaluate((el) => el.contains(document.activeElement)),
      `focus is in the dialog, not ${await focusName(page)}`,
    );
    const row = dialog.locator('[data-switcher-row][data-selected]');
    assert(
      await row.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight;
      }),
      'the selected row is in view',
    );
    await page.waitForFunction(
      (name) => document.querySelector('dialog[open] [data-switcher-preview]')?.textContent?.endsWith(name),
      await activeWindow(session),
    );
  };

  await step('a filtered switch to a later session, then reopening, selects it', async () => {
    await openSwitcher();
    await expectReopened('alpha');
    await page.keyboard.press('/');
    await page.keyboard.type('charlie');
    await settled(page);
    assert.deepEqual(await rows(), ['charlie', `charlie:${await activeWindow('charlie')}`]);
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('charlie');

    await openSwitcher();
    await expectReopened('charlie');
    // Keys work without a click or Tab.
    await page.keyboard.press('ArrowDown');
    await settled(page);
    assert.equal(await selected(), 'delta');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await settled(page);
    assert.equal(await selected(), 'bravo');
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('bravo');
  });

  await step('/ filters at once on reopening, and Escape closes the filter, then the dialog', async () => {
    await openSwitcher();
    await expectReopened('bravo');
    await page.keyboard.press('/');
    await page.getByRole('textbox', { name: 'Filter sessions' }).waitFor();
    await page.keyboard.type('delta');
    await settled(page);
    assert.deepEqual(await rows(), ['delta', `delta:${await activeWindow('delta')}`]);
    await page.keyboard.press('Escape');
    await settled(page);
    assert.equal(await page.getByRole('textbox', { name: 'Filter sessions' }).count(), 0);
    assert(await dialog.evaluate((el) => el.contains(document.activeElement)), 'focus stays in the dialog');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('bravo');
  });

  await step('reopening after expanding a session starts collapsed on the attached one', async () => {
    await openSwitcher();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await settled(page);
    assert.equal(await selected(), `charlie:${await activeWindow('charlie')}`);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('bravo');

    await openSwitcher();
    await expectReopened('bravo');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await settled(page);
    assert.equal(await selected(), 'delta');
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await terminalFocused('delta');
  });

  assert.deepEqual(errors, []);
  console.log('PASS session switcher reopening');
} finally {
  await browser.close();
}
