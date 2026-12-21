/** What pulses for agents, and what stays still. Run with `bun browser-test-stack.ts agent-motion-browser-test.ts`. */
// browser-test-stack: animations
import assert from 'node:assert/strict';
import { devices, type Locator, type Page } from 'playwright';
import { launchBrowser, settled, step, waitForAsync } from './browser-test-utils';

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
  const pulses = (dot: Locator) => dot.evaluate((el) => el.getAnimations().length > 0);
  /** A pulsing dot stops for both motion settings. */
  const expectPulse = async (page: Page, dot: Locator, what: string) => {
    assert(await pulses(dot), `${what} pulses`);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert(!(await pulses(dot)), `${what} pulses with reduced motion`);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await setAnimations(page, false);
    assert(!(await pulses(dot)), `${what} pulses without animations`);
    await setAnimations(page, true);
  };

  // The location bar: a plain session's window tabs, and the window's tools.
  const controls = page.locator('[data-location-bar]');
  const tabDot = (name: string | RegExp) => controls.getByRole('img', { name });

  await step('a working agent has a steady gray dot on its window tab', async () => {
    await setState('working');
    const working = tabDot('Agent working');
    await working.waitFor();
    assert.equal(await working.getAttribute('data-variant'), 'neutral');
    assert(!(await pulses(working)));
    assert.equal(await controls.getByRole('progressbar').count(), 0);
    // Filled, where a waiting agent's is a dashed ring and a finished one's a ring.
    const shape = (dot: Locator) =>
      dot.evaluate((el) => [el.dataset.stateShape, el.querySelectorAll('circle').length]);
    assert.deepEqual(await shape(working), ['working', 0]);
    for (const [state, expected] of [
      ['waiting', ['pending', 2]],
      ['done', ['done', 1]],
    ] as const) {
      await setState(state);
      const dot = tabDot(`Agent ${state}`);
      await dot.waitFor();
      assert.equal(await dot.getAttribute('data-variant'), 'neutral');
      assert.deepEqual(await shape(dot), expected);
      assert(!(await pulses(dot)));
    }
  });

  await step('a blocked agent pulses on its window tab, on Live agents, and in the phone dock', async () => {
    await setState('blocked');
    const blocked = tabDot('Agent blocked');
    await blocked.waitFor();
    assert.equal(await blocked.getAttribute('data-variant'), 'warning');
    await expectPulse(page, blocked, 'a blocked window tab');

    const phoneContext = await browser.newContext({ ...devices['iPhone 15'], defaultBrowserType: undefined });
    await phoneContext.addCookies(await context.cookies());
    await phoneContext.addInitScript(unfocus);
    const phone = await phoneContext.newPage();
    phone.on('pageerror', (error) => errors.push(error.message));
    await phone.goto(`${url}/s/0`);
    const dockDot = (state: string) =>
      phone.getByRole('button', { name: `Last page, an agent is ${state}` }).locator('.astryx-status-dot');
    await dockDot('blocked').waitFor();
    await expectPulse(phone, dockDot('blocked'), 'the dock');
    // On the icon's corner.
    const [dot, icon] = await Promise.all(
      [dockDot('blocked'), dockDot('blocked').locator('xpath=..')].map(async (el) => (await el.boundingBox())!),
    );
    assert.equal(Math.round(dot.x + dot.width - icon.x - icon.width), 2);
    assert.equal(Math.round(icon.y - dot.y), 2);

    const go = (to: string) =>
      page.evaluate(async (to) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateFn(to);
      }, to);
    await go('/live');
    // The list's header is beside it.
    const header = (group: string) =>
      page.locator(`:has(> [data-agent-group="${group}"])`).locator('.astryx-status-dot').first();
    await header('blocked').waitFor();
    await expectPulse(page, header('blocked'), "the blocked group's header");

    await setState('working');
    await header('working').waitFor();
    assert(!(await pulses(header('working'))), 'the working group is still');

    await setState('done');
    await dockDot('done').waitFor();
    assert(!(await pulses(dockDot('done'))), 'a finished agent is still in the dock');
    await phoneContext.close();
    await go('/s/0');
    await request('DELETE', 'agent-status');
  });

  await step('a blocked agent pulses over an informational alert', async () => {
    await request('POST', 'notify', { level: 'info', title: 'Build', body: 'Build started' });
    const started = tabDot('Build started');
    await started.waitFor();
    assert(!(await pulses(started)), 'an informational alert is still');
    await setState('blocked');
    const blocked = tabDot('Agent blocked');
    await blocked.waitFor();
    assert.equal(await blocked.getAttribute('data-variant'), 'warning');
    assert(await pulses(blocked), 'a blocked agent pulses over an informational alert');
    await request('DELETE', 'agent-status');
  });

  await step('a finished turn stays still, unless the agent is blocked', async () => {
    await hook({ hook_event_name: 'UserPromptSubmit' });
    await hook({ hook_event_name: 'Stop', last_assistant_message: 'All done' });
    const finished = tabDot(/^All done/);
    await finished.waitFor();
    assert.equal(await finished.getAttribute('data-variant'), 'success');
    assert(!(await pulses(finished)), 'a finished turn is still');
    await setState('blocked');
    await tabDot('Agent blocked').waitFor();
    assert(await pulses(tabDot('Agent blocked')), 'a blocked agent pulses over a finished turn');
    await request('DELETE', 'agent-status');
  });

  await step('an error alert pulses', async () => {
    await request('POST', 'notify', { level: 'error', title: 'Failed', body: 'Build failed' });
    const failed = tabDot('Build failed');
    await failed.waitFor();
    assert.equal(await failed.getAttribute('data-variant'), 'error');
    await expectPulse(page, failed, 'an error');
  });

  assert.deepEqual(errors, []);
  console.log('Agent motion browser test passed');
} finally {
  await browser.close();
}
