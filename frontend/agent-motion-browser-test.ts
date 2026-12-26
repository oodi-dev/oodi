/** Still agent marks and alert priority. Run with `bun browser-test-stack.ts agent-motion-browser-test.ts`. */
// browser-test-stack: animations
import assert from 'node:assert/strict';
import { devices, type Locator, type Page } from 'playwright';
import { command, launchBrowser, settled, step, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

// Unfocused, a page doesn't count alerts and results as read.
const unfocus = () => Object.defineProperty(document, 'hasFocus', { value: () => false });

const browser = await launchBrowser();
try {
  const errors: string[] = [];
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  await context.addInitScript(unfocus);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().terminals.size > 0;
  });
  const paneId = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    return state.getActivePaneId(state.allSessions[0].id) as string;
  });

  const request = async (method: string, route: string, body?: object) => {
    const response = await fetch(`${url}/api/panes/${paneId}/${route}`, {
      method,
      headers,
      body: body && JSON.stringify(body),
    });
    assert(response.ok, `${method} ${route}: ${response.status}`);
    await settled(page);
  };
  const hook = (event: object) => request('POST', 'notify', { agent: 'claude', session_id: 'motion', ...event });
  const setState = (state: string) => request('POST', 'agent-status', { state, agent: 'claude' });
  const setAnimations = (page: Page, on: boolean) =>
    page.evaluate(async (animations) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.setState({ config: { ...useStore.getState().config, animations } });
      await new Promise(requestAnimationFrame);
    }, on);
  const moves = (dot: Locator) => dot.evaluate((el) => el.getAnimations({ subtree: true }).length > 0);
  const expectStill = async (page: Page, dot: Locator, what: string) => {
    assert(!(await moves(dot)), `${what} moves`);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert(!(await moves(dot)), `${what} moves with reduced motion`);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await setAnimations(page, false);
    assert(!(await moves(dot)), `${what} moves without animations`);
    await setAnimations(page, true);
  };

  await command(page, { type: 'update_config', update: { show_pane_titles: true } });
  const title = page.locator('[data-pane-title-bar]');
  // The location bar: a plain session's window tabs, and the window's tools.
  const controls = page.locator('[data-location-bar]');
  const tabDot = (name: string | RegExp) => controls.getByRole('img', { name });

  await step('a working agent has a steady gray dot on its window tab', async () => {
    await setState('working');
    const working = tabDot('Agent working');
    await working.waitFor();
    assert.equal(await working.getAttribute('data-state-shape'), 'working');
    assert(!(await moves(working)));
    await title.getByText('working', { exact: true }).waitFor();
    assert(!(await moves(title)), 'the pane label and its dot stay still');
    assert.equal(await controls.getByRole('progressbar').count(), 0);
    // Filled, where a waiting agent's is a dashed ring and a finished one's a ring.
    for (const [state, shape] of [
      ['waiting', 'pending'],
      ['done', 'done'],
    ] as const) {
      await setState(state);
      const dot = tabDot(`Agent ${state}`);
      await dot.waitFor();
      assert.equal(await dot.getAttribute('data-state-shape'), shape);
      assert(!(await moves(dot)));
    }
  });

  await step('a blocked agent stays still on its window tab, on Live agents, and in a phone\'s place', async () => {
    await setState('blocked');
    const blocked = tabDot('Agent blocked');
    await blocked.waitFor();
    assert.equal(await blocked.getAttribute('data-state-shape'), 'attention');
    await expectStill(page, blocked, 'a blocked window tab');
    await title.getByText('blocked', { exact: true }).waitFor();
    assert(!(await moves(title)));

    const phoneContext = await browser.newContext({ ...devices['iPhone 15'], defaultBrowserType: undefined });
    await phoneContext.addCookies(await context.cookies());
    await phoneContext.addInitScript(unfocus);
    const phone = await phoneContext.newPage();
    phone.on('pageerror', (error) => errors.push(error.message));
    await phone.goto(`${url}/s/0`);
    const placeDot = phone.locator('[data-place-state="attention"] [data-state-shape]');
    await placeDot.waitFor();
    await expectStill(phone, placeDot, "the phone's place");

    const go = (to: string) =>
      page.evaluate(async (to) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateFn(to);
      }, to);
    await go('/live');
    // The list's header is beside it.
    const header = (group: string) =>
      page.locator(`[data-agent-group="${group}"] [data-agent-state] [data-state-shape]`);
    await header('blocked').waitFor();
    await expectStill(page, header('blocked'), "the blocked group's header");

    await setState('working');
    await header('working').waitFor();
    assert(!(await moves(header('working'))), 'the working group is still');

    await setState('done');
    const finished = phone.locator('[data-place-state="done"] [data-state-shape]');
    await finished.waitFor();
    assert(!(await moves(finished)), "a finished agent is still in the phone's place");
    await phoneContext.close();
    await go('/s/0');
    await request('DELETE', 'agent-status');
  });

  await step('a blocked agent takes precedence over an informational alert', async () => {
    await request('POST', 'notify', { level: 'info', title: 'Build', body: 'Build started' });
    const started = tabDot('Build started');
    await started.waitFor();
    assert(!(await moves(started)), 'an informational alert is still');
    await setState('blocked');
    const blocked = tabDot('Agent blocked');
    await blocked.waitFor();
    assert.equal(await blocked.getAttribute('data-state-shape'), 'attention');
    assert(!(await moves(blocked)), 'a blocked agent takes precedence over an informational alert');
    await request('DELETE', 'agent-status');
  });

  await step('a blocked agent takes precedence over a finished turn', async () => {
    await hook({ hook_event_name: 'UserPromptSubmit' });
    await hook({ hook_event_name: 'Stop', last_assistant_message: 'All done' });
    const finished = tabDot(/^All done/);
    await finished.waitFor();
    assert.equal(await finished.getAttribute('data-state-shape'), 'success');
    assert(!(await moves(finished)), 'a finished turn is still');
    await setState('blocked');
    await tabDot('Agent blocked').waitFor();
    assert(!(await moves(tabDot('Agent blocked'))), 'a blocked agent takes precedence over a finished turn');
    await request('DELETE', 'agent-status');
  });

  await step('an error alert stays still', async () => {
    await request('POST', 'notify', { level: 'error', title: 'Failed', body: 'Build failed' });
    const failed = tabDot('Build failed');
    await failed.waitFor();
    assert.equal(await failed.getAttribute('data-state-shape'), 'error');
    await expectStill(page, failed, 'an error');
  });

  assert.deepEqual(errors, []);
  console.log('Agent motion browser test passed');
} finally {
  await browser.close();
}
