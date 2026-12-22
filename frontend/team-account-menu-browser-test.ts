// browser-test-stack: team
/**
 * Who is signed in, in the shell's top-left corner (team mode): the avatar on
 * the rail, with the name when expanded and in the phone drawer, its menu by
 * keyboard, changes without a reload, and short windows.
 */
import assert from 'node:assert/strict';
import { devices, type Page } from 'playwright';
import { contrastRatio } from './src/lib/astryx-theme';
import {
  command,
  fullRecentRows,
  launchBrowser,
  openSettingsSection,
  poll,
  settingsSection,
  settled,
  signInAs,
  step,
  teamMembers,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const { Ada, Bob } = teamMembers();

const nav = (page: Page) => page.locator('nav.btm-side-nav');
const trigger = (page: Page) => page.locator('[data-account-menu]');
const details = (page: Page) => page.locator('[data-account-details]');
const initials = (page: Page) =>
  trigger(page)
    .locator('.astryx-avatar-fallback')
    .evaluate((el) => getComputedStyle(el, '::before').content.match(/"([^"]*)"/)?.[1]);
/** Waits for the menu item reading `item` to have the keyboard. */
const focused = (page: Page, item: string) =>
  waitForAsync(
    page,
    (item) => !!document.activeElement?.matches('[role="menuitem"]') && document.activeElement.textContent === item,
    item,
  );
const post = (page: Page, path: string, body: object) =>
  page.evaluate(
    ([path, body]) =>
      fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).then((r) => r.status),
    [path, JSON.stringify(body)] as const,
  );
const rgbHex = (color: string) =>
  `#${color
    .match(/\d+(\.\d+)?/g)!
    .slice(0, 3)
    .map((v) => Math.round(Number(v)).toString(16).padStart(2, '0'))
    .join('')}`;

const browser = await launchBrowser();
try {
  let ada: Page;
  let bob: Page;
  await step('the rail shows only the avatar, in the top-left corner', async () => {
    ada = await signInAs(browser, url, Ada);
    bob = await signInAs(browser, url, Bob);
    const button = ada.getByRole('button', { name: 'Account: Ada', exact: true });
    await button.waitFor();
    await settled(ada);
    assert.equal(await initials(ada), 'A');
    assert.equal(await button.innerText(), '');
    const box = (await button.boundingBox())!;
    const rail = (await nav(ada).boundingBox())!;
    assert(box.x >= rail.x && box.x + box.width <= rail.x + rail.width, 'the avatar fits the rail');
    assert(box.y - rail.y < 16, 'the avatar is at the top');
    const centered = box.x + box.width / 2 - (rail.x + rail.width / 2);
    assert(Math.abs(centered) <= 1, `the avatar is ${centered}px off the rail's center`);
  });

  await step('the menu works by keyboard', async () => {
    // Ada is seeded without an email.
    assert.equal(await post(ada, '/api/team/account', { name: 'Ada', email: 'ada@example.com' }), 200);
    await trigger(ada).focus();
    await ada.keyboard.press('Enter');
    // Named by its trigger, with who it is beside the items.
    const dialog = ada.getByRole('dialog', { name: 'Account: Ada' });
    await dialog.waitFor();
    for (const text of ['Ada', 'ada@example.com', 'Admin']) {
      await dialog.locator('[data-account-details]').getByText(text, { exact: true }).waitFor();
    }
    const items = dialog.getByRole('menuitem');
    assert.deepEqual(await items.allInnerTexts(), ['Account settings', 'Members', 'Sign out']);
    await focused(ada, 'Account settings');
    await settled(ada);
    assert.equal(await ada.getByRole('tooltip').filter({ visible: true }).count(), 0, 'a tooltip behind the menu');
    await ada.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await waitForAsync(ada, () => !!document.activeElement?.matches('[data-account-menu]'));

    await ada.keyboard.press('Enter');
    await focused(ada, 'Account settings');
    await ada.keyboard.press('ArrowDown');
    await focused(ada, 'Members');
    await ada.keyboard.press('Enter');
    const settings = ada.getByRole('dialog', { name: 'Settings' });
    await settingsSection(settings, 'Members', true).waitFor();
  });

  await step('Settings → Members has the same avatars', async () => {
    const settings = ada.getByRole('dialog', { name: 'Settings' });
    for (const name of ['Ada', 'Bob']) {
      await settings.locator(`[data-member="${name}"] [data-member-avatar]`).waitFor();
    }
    await settled(ada);
    await ada.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    // Opened any other way, Settings starts on General.
    await ada.getByRole('button', { name: 'Settings', exact: true }).click();
    await settingsSection(settings, 'General', true).waitFor();
    await ada.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
  });

  await step('profile and config edits survive switching sections and search with separate actions', async () => {
    await ada.getByRole('button', { name: 'Settings', exact: true }).click();
    const dialog = ada.getByRole('dialog', { name: 'Settings' });
    const view = (name: string) => openSettingsSection(dialog, name);
    const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
    const actions = dialog.getByRole('button', { name: /^(Apply|Save|Reset)/ });
    await dialog.getByLabel('Prefix key', { exact: true }).fill('C-g');
    await view('Account');
    await name.fill('Ada with a long unsaved profile name');
    assert.deepEqual(await actions.allInnerTexts(), ['Save']);
    for (const tab of ['Members', 'Connect']) {
      await view(tab);
      assert.equal(await actions.count(), 0);
    }
    const search = dialog.getByLabel('Search settings');
    await search.fill('account');
    assert.deepEqual(await actions.allInnerTexts(), ['Save']);
    assert.equal(await name.inputValue(), 'Ada with a long unsaved profile name');
    await ada.keyboard.press('Escape');
    await ada.keyboard.press('Escape');
    const alert = ada.getByRole('alertdialog');
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    await view('General');
    const prefix = dialog.getByLabel('Prefix key', { exact: true });
    assert.equal(await prefix.inputValue(), 'C-g');
    await prefix.fill('C-a');
    await ada.keyboard.press('Escape');
    await alert.getByText('Your unsaved profile edits will be lost.').waitFor();
    await alert.getByRole('button', { name: 'Discard changes' }).click();
    await dialog.waitFor({ state: 'hidden' });
  });

  await step('profile Save preserves a refreshed email while the name is pending', async () => {
    await ada.getByRole('button', { name: 'Settings', exact: true }).click();
    const dialog = ada.getByRole('dialog', { name: 'Settings' });
    const account = settingsSection(dialog, 'Account');
    await account.click();
    const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
    const email = dialog.getByRole('textbox', { name: /Email/ });
    await name.fill('Ada Lovelace');
    await email.fill('temporary@example.com');
    await email.fill('ada@example.com');
    await openSettingsSection(dialog, 'General');
    const update = (email: string) => post(ada, '/api/team/account', { name: 'Ada', email });
    assert.equal(await update('updated@example.com'), 200);
    await account.click();
    await poll(async () => (await email.inputValue()) === 'updated@example.com');
    assert.equal(await update('latest@example.com'), 200);
    await poll(async () => (await email.inputValue()) === 'latest@example.com');
    assert.equal(await name.inputValue(), 'Ada Lovelace');
    const submitted = ada.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/team/account'));
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    assert.deepEqual((await submitted).postDataJSON(), { name: 'Ada Lovelace' });
    await dialog.getByText('Unsaved profile').waitFor({ state: 'hidden' });
    const saved = await ada.evaluate(() => fetch('/api/team/account').then((r) => r.json()));
    assert.equal(saved.email, 'latest@example.com');
    assert.equal(saved.name, 'Ada Lovelace');
    await ada.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await update('ada@example.com'), 200);
  });

  await step('a member gets Account settings but not Members', async () => {
    await trigger(bob).click();
    await details(bob).getByText('Member', { exact: true }).waitFor();
    assert.deepEqual(await bob.getByRole('menuitem').allInnerTexts(), ['Account settings', 'Sign out']);
    await bob.getByRole('menuitem', { name: 'Account settings' }).click();
    const settings = bob.getByRole('dialog', { name: 'Settings' });
    await settingsSection(settings, 'Account', true).waitFor();
    await bob.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
  });

  await step('name, email, and role changes show without a reload', async () => {
    const { id } = (await bob.evaluate(() => fetch('/api/team/me').then((r) => r.json()))) as { id: string };
    await trigger(bob).click();
    assert.equal(await post(ada, `/api/team/members/${id}`, { role: 'admin' }), 200);
    // In the open menu too.
    await details(bob).getByText('Admin', { exact: true }).waitFor();
    await bob.getByRole('menuitem', { name: 'Members' }).waitFor();
    assert.equal(await post(ada, `/api/team/members/${id}`, { role: 'member' }), 200);
    await details(bob).getByText('Member', { exact: true }).waitFor();
    await bob.getByRole('menuitem', { name: 'Members' }).waitFor({ state: 'detached' });
    const renamed = { name: 'Bob van der Berg', email: 'berg@example.com' };
    assert.equal(await post(bob, '/api/team/account', renamed), 200);
    await details(bob).getByText(renamed.email).waitFor();
    await bob.keyboard.press('Escape');
    await bob.getByRole('button', { name: `Account: ${renamed.name}`, exact: true }).waitFor();
    assert.equal(await initials(bob), 'BB');
  });

  await step('role changes keep the open menu’s keyboard focus', async () => {
    const { id } = (await bob.evaluate(() => fetch('/api/team/me').then((r) => r.json()))) as { id: string };
    const members = bob.getByRole('menuitem', { name: 'Members' });
    await trigger(bob).focus();
    await bob.keyboard.press('Enter');
    await focused(bob, 'Account settings');
    await bob.keyboard.press('ArrowDown');
    await focused(bob, 'Sign out');
    assert.equal(await post(ada, `/api/team/members/${id}`, { role: 'admin' }), 200);
    await members.waitFor();
    await settled(bob);
    await focused(bob, 'Sign out');
    await bob.keyboard.press('ArrowUp');
    await focused(bob, 'Members');
    // The focused item goes: the first one takes over.
    assert.equal(await post(ada, `/api/team/members/${id}`, { role: 'member' }), 200);
    await members.waitFor({ state: 'detached' });
    await focused(bob, 'Account settings');
    await bob.keyboard.press('ArrowDown');
    await focused(bob, 'Sign out');
    await bob.keyboard.press('Escape');
    await details(bob).waitFor({ state: 'hidden' });
  });

  const name = `Bob ${'van der Berg '.repeat(5)}`.trim();
  await step('the expanded nav shows the name, cut when it is too long', async () => {
    await nav(bob).getByRole('button', { name: 'Expand sidebar' }).click();
    await trigger(bob).getByText('Bob van der Berg').waitFor();
    await settled(bob);
    assert.equal(await post(bob, '/api/team/account', { name, email: 'berg@example.com' }), 200);
    await trigger(bob).getByText(name).waitFor();
    await settled(bob);
    const box = (await trigger(bob).boundingBox())!;
    const bar = (await nav(bob).boundingBox())!;
    assert(box.x + box.width <= bar.x + bar.width, 'a long name widens the nav');
    assert(box.height <= 40, 'a long name wraps');
  });

  await step('initials keep contrast in light and dark', async () => {
    for (const appearance of ['light', 'dark'] as const) {
      await command(bob, { type: 'update_config', update: { appearance } });
      await waitForAsync(
        bob,
        async (mode) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          return useStore.getState().config.appearance === mode;
        },
        appearance,
      );
      await settled(bob);
      const [ink, fill] = await trigger(bob)
        .locator('.astryx-avatar-fallback')
        .evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
      const ratio = contrastRatio(rgbHex(ink), rgbHex(fill));
      assert(ratio >= 4.5, `${appearance}: initials ${ink} on ${fill} have contrast ${ratio}`);
    }
  });

  await step('the pinned account leaves room for Recent in a short sidebar', async () => {
    const session = await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions[0].id;
    });
    for (let i = 1; i < 7; i++) await command(bob, { type: 'create_window', session_id: session });
    await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const places = useStore.getState().allSessions[0].windows.map(({ id }: { id: string }) => ({ kind: 'window', id }));
      localStorage.setItem('oodi-recent', JSON.stringify(places));
      window.dispatchEvent(new Event('oodi-recent'));
    });
    const links = nav(bob).locator('[data-recent-item]');
    await links.nth(6).waitFor();
    for (const [height, minimum] of [[600, 4], [700, 6], [720, 7], [768, 5]]) {
      await bob.setViewportSize({ width: 1280, height });
      await settled(bob);
      const rows = await fullRecentRows(bob);
      assert(rows >= minimum, `${rows} clear Recent links with an account at ${height}px`);
    }
    await bob.setViewportSize({ width: 1280, height: 600 });
    await links.last().focus();
    await settled(bob);
    assert(await trigger(bob).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }), 'account reachable while viewing the last link');
  });

  await step('short windows keep the list its room', async () => {
    const body = nav(bob).locator('div:has(> .btm-nav-body)');
    for (const rail of [false, true]) {
      if (rail) await nav(bob).getByRole('button', { name: 'Collapse sidebar' }).click();
      for (const height of [900, 700, 560, 480, 400, 320]) {
        await bob.setViewportSize({ width: 1000, height });
        await settled(bob);
        const { room, pinned } = await body.evaluate((el) => {
          const account = document.querySelector('[data-account-menu]')!;
          return { room: el.clientHeight, pinned: !el.contains(account) };
        });
        assert.equal(await trigger(bob).innerText(), rail ? '' : name, 'the nav is collapsed or expanded');
        const at = `${rail ? 'rail' : 'expanded'} at ${height}px`;
        assert(room >= 120, `${at}: the list has ${room}px`);
        if (height === 900) assert(pinned, `${at}: the avatar scrolls`);
        // The rail's footer icons stack, so only it runs short of room.
        if (height === 320 && rail) assert(!pinned, `${at}: the avatar takes the list's room`);
        // Reachable either way.
        await trigger(bob).scrollIntoViewIfNeeded();
        assert(await trigger(bob).isVisible(), at);
      }
    }
    await trigger(bob).click();
    const signOut = bob.getByRole('menuitem', { name: 'Sign out' });
    await signOut.scrollIntoViewIfNeeded();
    await settled(bob);
    const box = (await signOut.boundingBox())!;
    assert(box.y >= 0 && box.y + box.height <= 320, 'the menu fits a short window');
    await bob.keyboard.press('Escape');
  });

  // The longest the server takes.
  const longName = 'N'.repeat(100);
  const longEmail = `${'e'.repeat(242)}@example.com`;
  await step('long details scroll instead of hiding the items in a short window', async () => {
    const before = await ada.evaluate(() => fetch('/api/team/me').then((r) => r.json()));
    assert.equal(await post(ada, '/api/team/account', { name: longName, email: longEmail }), 200);
    await ada.setViewportSize({ width: 1000, height: 320 });
    await ada.getByRole('button', { name: `Account: ${longName}` }).waitFor();
    await settled(ada);
    await trigger(ada).focus();
    await ada.keyboard.press('Enter');
    await focused(ada, 'Account settings');
    await settled(ada);
    // All in view at once, with no scrolling.
    for (const item of await ada.getByRole('menuitem').all()) {
      const box = (await item.boundingBox())!;
      assert(box.y + box.height <= 320, `${await item.innerText()} ends at ${box.y + box.height}px`);
      await item.click({ trial: true });
    }
    await ada.keyboard.press('Shift+Tab');
    await waitForAsync(ada, () => !!document.activeElement?.matches('[data-account-details]'));
    await ada.keyboard.press('End');
    await waitForAsync(ada, () => {
      const el = document.querySelector('[data-account-details]')!;
      return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    });
    await ada.getByRole('menuitem', { name: 'Account settings' }).click();
    const settings = ada.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('group', { name: 'Account', exact: true }).waitFor();
    // A short window has the sections behind this one.
    await ada.keyboard.press('Escape');
    await settingsSection(settings, 'Account').waitFor();
    await ada.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });

    // The sheet, on a phone held sideways.
    const context = await browser.newContext({
      ...devices['Pixel 7 landscape'],
      storageState: await ada.context().storageState(),
    });
    const phone = await context.newPage();
    await phone.goto(url);
    await phone.getByRole('button', { name: /^Menu, session / }).tap();
    await trigger(phone).tap();
    await details(phone).waitFor();
    await settled(phone);
    // Demoted with Members focused, as with a phone's keyboard.
    const item = (name: string) => phone.getByRole('button', { name, exact: true });
    const { id } = before as { id: string };
    const bobId = (await bob.evaluate(() => fetch('/api/team/me').then((r) => r.json()))).id as string;
    assert.equal(await post(ada, `/api/team/members/${bobId}`, { role: 'admin' }), 200);
    await item('Members').focus();
    assert.equal(await post(bob, `/api/team/members/${id}`, { role: 'member' }), 200);
    await item('Members').waitFor({ state: 'detached' });
    await waitForAsync(phone, () => document.activeElement?.closest('li')?.textContent?.includes('Account settings') ?? false);
    assert.equal(await post(bob, `/api/team/members/${id}`, { role: 'admin' }), 200);
    assert.equal(await post(ada, `/api/team/members/${bobId}`, { role: 'member' }), 200);
    await item('Members').waitFor();
    await phone.getByText('Account settings', { exact: true }).tap();
    await phone.getByRole('dialog', { name: 'Settings' }).getByRole('textbox', { name: 'Name', exact: true }).waitFor();
    await context.close();
    assert.equal(await post(ada, '/api/team/account', { name: before.name, email: before.email }), 200);
    await ada.setViewportSize({ width: 1200, height: 800 });
  });

  await step('the phone drawer shows the avatar and name beside its close button', async () => {
    // Ada's session: a second authenticator with her passkey would be refused as a clone.
    const context = await browser.newContext({
      ...devices['Pixel 7'],
      storageState: await ada.context().storageState(),
    });
    const phone = await context.newPage();
    await phone.goto(url);
    await phone.getByLabel('Terminal').first().waitFor({ state: 'attached' });
    await settled(phone);
    await phone.getByRole('button', { name: /^Menu, session / }).tap();
    const drawer = phone.getByRole('dialog', { name: 'Navigation' });
    const account = drawer.getByRole('button', { name: 'Account: Ada', exact: true });
    await account.getByText('Ada').waitFor();
    await settled(phone);
    const row = (await account.boundingBox())!;
    const close = (await drawer.getByRole('button', { name: 'Close navigation' }).boundingBox())!;
    assert(row.x < 16, 'the avatar is at the left');
    assert(row.x + row.width <= close.x, 'the account overlaps the close button');
    assert(Math.abs(row.y + row.height / 2 - (close.y + close.height / 2)) <= 2, 'they share a row');
    await account.tap();
    await details(phone).getByText('ada@example.com').waitFor();
    await settled(phone);
    await phone.getByText('Account settings', { exact: true }).tap();
    const settings = phone.getByRole('dialog', { name: 'Settings' });
    await settings.waitFor();
    await settings.getByRole('textbox', { name: 'Name', exact: true }).waitFor();
    await phone.locator('dialog.btm-side-nav').waitFor({ state: 'hidden' });
    await settled(phone);
    await context.close();
  });

  await step('the drawer of a narrow desktop window opens the menu over it', async () => {
    await ada.setViewportSize({ width: 600, height: 800 });
    await settled(ada);
    await ada.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setMobileNavOpen(true);
    });
    const drawer = ada.getByRole('dialog', { name: 'Navigation' });
    await drawer.getByRole('button', { name: 'Account: Ada', exact: true }).click();
    await ada.getByRole('menuitem', { name: 'Members' }).click();
    const settings = ada.getByRole('dialog', { name: 'Settings' });
    await settings.locator('[data-member="Ada"]').waitFor();
    await drawer.waitFor({ state: 'hidden' });
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await settings.waitFor({ state: 'hidden' });
    await ada.setViewportSize({ width: 1200, height: 800 });
  });

  await step('Sign out ends the session', async () => {
    await trigger(ada).click();
    await ada.getByRole('menuitem', { name: 'Sign out' }).click();
    // Not waitForURL: the app's own 401 redirect may abort this one's.
    await ada.getByRole('button', { name: 'Sign in with a passkey' }).waitFor();
    assert.equal(await ada.evaluate(() => fetch('/api/sessions').then((r) => r.status)), 401);
  });

  await step('Account warns before signing out with a profile and settings draft', async () => {
    await bob.setViewportSize({ width: 1200, height: 800 });
    await bob.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = bob.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('switch', { name: 'VS Code keys' }).click();
    await openSettingsSection(settings, 'Account');
    const name = settings.getByRole('textbox', { name: 'Name', exact: true });
    await name.fill('Pending name');
    const alert = bob.getByRole('alertdialog');
    await settings.getByRole('button', { name: 'Sign out everywhere' }).click();
    await alert.getByText(/Pending changes in Settings will be lost/).waitFor();
    await bob.keyboard.press('Escape');
    await alert.waitFor({ state: 'hidden' });
    const signOut = settings.getByRole('button', { name: 'Sign out', exact: true });
    await signOut.click();
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    await alert.waitFor({ state: 'hidden' });
    await settings.getByText('1 pending change · Unsaved profile').waitFor();
    assert.equal(await name.inputValue(), 'Pending name');
    await signOut.click();
    await alert.getByRole('button', { name: 'Discard and sign out' }).click();
    await bob.getByRole('button', { name: 'Sign in with a passkey' }).waitFor();
  });
} finally {
  await browser.close();
}
