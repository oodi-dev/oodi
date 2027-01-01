/** Run with `just test-browser-files sessions-browser-test.ts`. */
import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';
import { command, launchBrowser, poll, settled, step, waitForAsync, writeConfig } from './browser-test-utils';
import type { SessionSnapshot } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
writeConfig('session-sort = "alphabetical"\n[keys]\npage-sessions = "F2"\n');

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const sessions = () => page.evaluate(async () => {
  const { useStore } = await import('/src/state/store.tsx' as string);
  return useStore.getState().allSessions as SessionSnapshot[];
});
const named = async (name: string) => (await sessions()).find((s) => s.name === name);
const go = async (path: string) => {
  await page.evaluate(async (path) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(path);
  }, path);
  await settled(page);
};
const sessionLink = (nav: Locator) => nav.locator('a[data-nav-page="sessions"]');
const nav = page.locator('nav.btm-side-nav');
const trigger = (p: Page) => p.locator('[data-session-menu]');
const terminal = (p: Page) => p.locator('[aria-label="Terminal"]:focus');
const menuItem = (p: Page, name: string) => p.getByRole('menuitem', { name, exact: true });
const openAction = async (p: Page, action: string, method: 'click' | 'tap' | 'keyboard') => {
  if (method === 'keyboard') {
    await trigger(p).press('Enter');
    await poll(() => p.getByRole('textbox', { name: 'Filter sessions' }).evaluate((el) => el === document.activeElement));
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('End');
    for (let i = ['Kill', 'Rename', 'New session'].indexOf(action); i > 0; i--)
      await p.keyboard.press('ArrowUp');
    assert(await menuItem(p, action).evaluate((el) => el === document.activeElement));
    await p.keyboard.press('Enter');
  } else {
    await trigger(p)[method]();
    await menuItem(p, action)[method]();
  }
};
const groups = async (p: Page, nav: Locator, rail: boolean) => {
  const names = ['Dialogs', 'Pages', ...(rail ? ['Sessions and Recent'] : ['Sessions', 'Recent'])];
  for (const name of names) await nav.getByRole('group', { name, exact: true }).waitFor();
  const rows = nav.locator('.btm-nav-body a, .btm-nav-body button');
  const order = await rows.evaluateAll((items) => items.slice(0, 12).map((item) => {
    const group = item.closest('[role="group"]')!;
    return [
      document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent,
      item.hasAttribute('data-recent-item') ? 'Recent' :
        (item.getAttribute('aria-label') ?? item.textContent!).split(/[,·]/)[0].trim(),
    ];
  }));
  assert.deepEqual(order, [
    [names[0], 'Go to'], [names[0], 'Commands'],
    ...['Needs you', 'Epics', 'Tasks', 'Workspaces', 'Live agents', 'Usage', 'Resources'].map((title) => [names[1], title]),
    [names[2], 'Sessions'], [names[2], 'Recent windows'], [names.at(-1), 'Recent'],
  ]);
  const gaps = await rows.evaluateAll((items) => items.slice(1, 12).map((item, i) =>
    item.getBoundingClientRect().top - items[i].getBoundingClientRect().bottom,
  ));
  // Only the expanded sidebar has dividers between groups, with larger gaps where every row fits.
  const limit = await nav.locator('.btm-nav-divider').count() ? 17 : 8;
  for (const gap of [gaps[1], gaps[8]]) assert(gap > gaps[0] && gap <= limit, String(gaps));
  assert.equal(gaps[9], gaps[0], 'Recent windows shares the Sessions group');
  if (rail) assert.equal(gaps[10], gaps[0], 'Sessions and Recent share the rail group');
  else assert(gaps[10] > gaps[0], 'Recent has a heading and gap');
  await rows.first().focus();
  for (let i = 1; i < 12; i++) {
    await p.keyboard.press('Tab');
    assert(await rows.nth(i).evaluate((el) => el === document.activeElement), String(order[i]));
  }
};
try {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url + '/s/0');
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await terminal(page).waitFor();
  const original = new URL(page.url()).pathname;
  await step('the last session cannot be killed, and New session opens the usual prompt', async () => {
    await trigger(page).click();
    assert(await menuItem(page, 'Kill').isDisabled());
    await menuItem(page, 'New session').click();
    const prompt = page.getByRole('dialog', { name: 'New session' });
    await prompt.getByRole('textbox', { name: 'Name' }).fill('alpha');
    await page.keyboard.press('Enter');
    await poll(() => named('alpha'));
  });
  const alpha = (await named('alpha'))!;
  await command(page, { type: 'create_window', session_id: alpha.id });
  await go('/s/alpha');
  const latest = new URL(page.url()).pathname;
  assert.match(latest, /^\/s\/alpha\/w\//);
  for (const rail of [true, false]) {
    await step(`Sessions returns to the active window and stays there in the ${rail ? 'rail' : 'sidebar'}`, async () => {
      if (!rail) await nav.getByRole('button', { name: 'Expand sidebar' }).click();
      await page.setViewportSize({ width: 1200, height: rail ? 330 : 800 });
      await settled(page);
      await groups(page, nav, rail);
      const link = sessionLink(nav);
      assert.equal(await link.getAttribute('aria-label'), 'Sessions, 2');
      await nav.locator('[data-nav-page="tasks"]').click();
      await page.waitForURL('**/tasks');
      assert.equal(await link.getAttribute('aria-current'), null);
      assert.equal(await link.getAttribute('href'), latest);
      await link.click();
      await page.waitForURL(url + latest);
      assert.equal(await link.getAttribute('aria-current'), 'page');
      await link.click();
      await settled(page);
      assert.equal(new URL(page.url()).pathname, latest);
      await page.goBack();
      await page.waitForURL('**/tasks');
      await link.click();
      await page.waitForURL(url + latest);
    });
  }
  await step('narrow drawer order, return from a page, and dismiss from the same window', async () => {
    const narrow = await browser.newPage({ viewport: { width: 390, height: 520 }, storageState: await context.storageState() });
    await narrow.goto(url + latest);
    const menu = narrow.getByRole('toolbar', { name: 'Terminal controls' }).getByRole('button', { name: 'alpha', exact: true });
    const drawer = narrow.locator('dialog.btm-side-nav');
    await menu.click();
    await groups(narrow, drawer, false);
    await drawer.locator('[data-nav-page="usage"]').click();
    await narrow.waitForURL('**/usage');
    await narrow.getByRole('button', { name: 'Menu', exact: true }).click();
    const link = sessionLink(drawer);
    await link.click();
    await narrow.waitForURL(url + latest);
    await drawer.waitFor({ state: 'hidden' });
    await menu.click();
    assert.equal(await link.getAttribute('aria-current'), 'page');
    await link.click();
    await drawer.waitFor({ state: 'hidden' });
    assert.equal(new URL(narrow.url()).pathname, latest);
    await narrow.context().close();
  });
  await step('a configured page-sessions key follows a rename and falls back after a kill', async () => {
    await go('/usage');
    await command(page, { type: 'rename_session', session_id: alpha.id, name: 'renamed' });
    await settled(page);
    const renamed = latest.replace('/alpha/', '/renamed/');
    assert.equal(await sessionLink(nav).getAttribute('href'), renamed);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('F2');
    await page.waitForURL(url + renamed);
    await terminal(page).waitFor();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('F2');
    await settled(page);
    assert.equal(new URL(page.url()).pathname, renamed);
    await go('/tasks');
    await command(page, { type: 'kill_session', id: alpha.id });
    await sessionLink(nav).click();
    await page.waitForURL(url + original);
  });
  await step('pointer actions follow the session ID and live window count', async () => {
    await command(page, { type: 'create_session', name: 'beta' });
    const beta = (await named('beta'))!;
    await go('/s/beta');
    await openAction(page, 'Rename', 'click');
    const prompt = page.getByRole('dialog', { name: 'Rename session' });
    const name = prompt.getByRole('textbox', { name: 'Name' });
    assert.equal(await name.inputValue(), 'beta');
    await name.fill('gamma');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/s\/gamma\/w\//);
    assert.equal((await named('gamma'))?.id, beta.id);
    await openAction(page, 'Kill', 'click');
    const confirm = page.getByRole('alertdialog', { name: 'Kill session "gamma"?' });
    await confirm.getByText('Its window and pane close').waitFor();
    await command(page, { type: 'create_window', session_id: beta.id });
    await confirm.getByText('Its 2 windows and 2 panes close').waitFor();
    await go('/s/0');
    await confirm.getByRole('button', { name: 'Kill session' }).click();
    await poll(async () => !(await named('gamma')));
    await terminal(page).waitFor();
    assert.equal(new URL(page.url()).pathname, original);
  });
  await step('when the target disappears the confirmation closes and the fallback terminal gets focus', async () => {
    await command(page, { type: 'create_session', name: 'delta' });
    const delta = (await named('delta'))!;
    await go('/s/delta');
    await terminal(page).waitFor();
    await openAction(page, 'Kill', 'keyboard');
    const confirm = page.getByRole('alertdialog', { name: 'Kill session "delta"?' });
    await confirm.waitFor();
    await command(page, { type: 'kill_session', id: delta.id });
    await confirm.waitFor({ state: 'hidden' });
    await page.waitForURL(url + original);
    await terminal(page).waitFor();
  });
  await step('system sessions offer Kill and no Rename', async () => {
    const headers = { Authorization: `Bearer ${token}` };
    const epic = await page.request.post(url + '/api/epics', { headers, data: { title: 'Plans' } });
    assert(epic.ok());
    const id = (await epic.json()).id;
    const doc = await page.request.post(`${url}/api/epics/${id}/action`, { headers, data: { type: 'open_doc', doc: 'index.md' } });
    assert(doc.ok());
    const system = await poll(async () => (await sessions()).find((s) => s.owner));
    // The editor loads once the menu is open, and leaves it the keyboard.
    let load!: () => void;
    const held = new Promise<void>((resolve) => (load = resolve));
    const module = '**/nativeEditor/paneEditor.ts*';
    await page.route(module, async (route) => {
      await held;
      await route.continue();
    });
    await go('/s/' + system!.name);
    await trigger(page).click();
    await menuItem(page, 'Kill').waitFor();
    assert.equal(await page.locator('.cm-content').count(), 0);
    load();
    await page.locator('.cm-content').waitFor();
    await settled(page);
    const keepsFocus = await page.getByRole('menu').evaluate((el) => el.contains(document.activeElement));
    assert(keepsFocus, 'the editor took the keyboard from the menu');
    assert.equal(await menuItem(page, 'Rename').count(), 0);
    await page.keyboard.press('Escape');
    await page.locator('.cm-content:focus').waitFor();
    await page.unroute(module);
    await go(original);
  });
  await step('all sessions scroll, filter immediately and open by keyboard', async () => {
    for (let i = 1; i <= 25; i++) await command(page, { type: 'create_session', name: 'test' + i });
    await go('/s/test9');
    await terminal(page).waitFor();
    const current = page.url();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('>');
    const rows = page.getByRole('menuitemradio');
    const filter = page.getByRole('textbox', { name: 'Filter sessions' });
    await filter.waitFor();
    const focused = () => filter.evaluate((el) => el === document.activeElement);
    await poll(focused);
    assert.equal(await rows.count(), (await sessions()).length);
    const checked = page.getByRole('menuitemradio', { checked: true });
    assert.match(await checked.innerText(), /test9/);
    const menu = page.getByRole('menu');
    const group = menu.getByRole('group', { name: 'Sessions' });
    assert(await group.evaluate((el) => el.scrollHeight > el.clientHeight));
    const inView = (item: Locator) => item.evaluate((el) => {
      const bounds = el.closest('[role="group"], [role="menu"]')!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return box.top >= bounds.top && box.bottom <= bounds.bottom;
    });
    assert(await inView(checked), 'current session is visible on open');
    for (const name of ['New session', 'Rename', 'Kill']) {
      assert(await inView(menu.getByRole('menuitem', { name, exact: true })), name);
    }
    await page.setViewportSize({ width: 1280, height: 350 });
    await settled(page);
    await poll(() => inView(checked), { message: 'the shorter menu hid the current session' });
    assert(await focused());
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.keyboard.press('Enter');
    await menu.waitFor({ state: 'hidden' });
    await settled(page);
    assert.equal(page.url(), current);
    await trigger(page).click();
    await poll(focused);
    await page.keyboard.press('ArrowDown');
    assert(await checked.evaluate((el) => el === document.activeElement));
    await page.keyboard.press('ArrowUp');
    const previous = menu.getByRole('menuitemradio', { name: /^test8\b/ });
    assert(await previous.evaluate((el) => el === document.activeElement));
    await command(page, { type: 'kill_session', id: (await named('test8'))!.id });
    await previous.waitFor({ state: 'hidden' });
    await poll(focused, { message: 'removing the focused session lost menu focus' });
    await page.keyboard.press('ArrowDown');
    assert(await checked.evaluate((el) => el === document.activeElement));
    await page.keyboard.press('End');
    assert(await menuItem(page, 'Kill').evaluate((el) => el === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await focused());
    await page.keyboard.type('TEST2');
    assert.equal(await rows.count(), 7);
    await page.keyboard.press('ArrowDown');
    assert(await rows.first().evaluate((el) => el === document.activeElement));
    await page.keyboard.press('End');
    assert(await menuItem(page, 'Kill').evaluate((el) => el === document.activeElement));
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await poll(() => trigger(page).evaluate((el) => el === document.activeElement));
    await trigger(page).press('Enter');
    await poll(focused);
    assert.equal(await filter.inputValue(), '');
    await filter.fill('absent');
    await menu.getByText('No matching sessions').waitFor();
    await page.keyboard.press('Enter');
    assert(await focused());
    await filter.fill('test12');
    assert.equal(await rows.count(), 1);
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/s\/test12\/w\//);
    await terminal(page).waitFor();
  });
  for (const method of ['keyboard', 'tap'] as const) {
    await step(`session menu prompts by ${method}`, async () => {
      const p = method === 'keyboard' ? page : await browser.newPage({
        hasTouch: true, viewport: { width: 1024, height: 768 }, storageState: await context.storageState(),
      });
      if (p !== page) await p.goto(url + original);
      for (const action of ['New session', 'Rename', 'Kill']) {
        await openAction(p, action, method);
        const dialog = p.getByRole(action === 'Kill' ? 'alertdialog' : 'dialog', {
          name: action === 'Kill' ? /^Kill session/ : action === 'Rename' ? 'Rename session' : action,
        });
        await dialog.waitFor();
        await p.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      }
      if (p !== page) await p.context().close();
    });
  }
  await step('retired paths, remembered pages, and Back with start-view page', async () => {
    writeConfig('start-view = "page"\n');
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().config?.start_view === 'page';
    });
    await page.evaluate(() => {
      localStorage.setItem('oodi-page', 'sessions');
      sessionStorage.setItem('oodi-last-page', '/sessions');
    });
    await page.goto(url + '/');
    await page.waitForURL('**/tasks');
    await go('/sessions/test13');
    await page.waitForURL('**/tasks');
    await go('/usage');
    await go('/sessions');
    await page.waitForURL(/\/s\/test12\/w\//);
    await page.goBack();
    await page.waitForURL('**/usage');
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
