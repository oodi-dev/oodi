// browser-test-stack: team
/**
 * Who is signed in, in the shell's top-left corner (team mode): the avatar on
 * the rail, with the name when expanded and in the phone drawer, its menu by
 * keyboard, changes without a reload, and short windows.
 */
import assert from 'node:assert/strict';
import { devices, type Page } from 'playwright';
import { contrastRatio } from './src/lib/astryx-theme';
import { command, launchBrowser, settled, signInAs, step, teamMembers, waitForAsync } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const { Ada, Bob } = teamMembers();
// Screenshots to look at, when set.
const shots = process.env.OODI_TEST_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

const nav = (page: Page) => page.locator('nav.btm-side-nav');
const trigger = (page: Page) => page.locator('[data-account-menu]');
const details = (page: Page) => page.locator('[data-account-details]');
const initials = (page: Page) =>
  trigger(page)
    .locator('.astryx-avatar-fallback')
    .evaluate((el) => getComputedStyle(el, '::before').content.match(/"([^"]*)"/)?.[1]);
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
    await shot(ada, 'rail');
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
    const focused = (item: string) =>
      waitForAsync(ada, (item) => document.activeElement?.textContent === item, item);
    await focused('Account settings');
    await settled(ada);
    await shot(ada, 'menu');
    await ada.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await waitForAsync(ada, () => !!document.activeElement?.matches('[data-account-menu]'));

    await ada.keyboard.press('Enter');
    await focused('Account settings');
    await ada.keyboard.press('ArrowDown');
    await focused('Members');
    await ada.keyboard.press('Enter');
    const settings = ada.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('tab', { name: 'Members', exact: true, selected: true }).waitFor();
  });

  await step('Settings → Members has the same avatars', async () => {
    const settings = ada.getByRole('dialog', { name: 'Settings' });
    for (const name of ['Ada', 'Bob']) {
      await settings.locator(`[data-member="${name}"] [data-member-avatar]`).waitFor();
    }
    await settled(ada);
    await shot(ada, 'members');
    await ada.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    // Opened any other way, Settings starts on General.
    await ada.getByRole('button', { name: 'Settings', exact: true }).click();
    await settings.getByRole('tab', { name: 'General', exact: true, selected: true }).waitFor();
    await ada.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
  });

  await step('a member gets Account settings but not Members', async () => {
    await trigger(bob).click();
    await details(bob).getByText('Member', { exact: true }).waitFor();
    assert.deepEqual(await bob.getByRole('menuitem').allInnerTexts(), ['Account settings', 'Sign out']);
    await bob.getByRole('menuitem', { name: 'Account settings' }).click();
    const settings = bob.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('tab', { name: 'Account', exact: true, selected: true }).waitFor();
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

  const name = `Bob ${'van der Berg '.repeat(5)}`.trim();
  await step('the expanded nav shows the name, cut when it is too long', async () => {
    await nav(bob).getByRole('button', { name: 'Expand sidebar' }).click();
    await trigger(bob).getByText('Bob van der Berg').waitFor();
    await settled(bob);
    await shot(bob, 'expanded');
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
      await shot(bob, `expanded-${appearance}`);
    }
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
        if (height === 320) assert(!pinned, `${at}: the avatar takes the list's room`);
        // Reachable either way.
        await trigger(bob).scrollIntoViewIfNeeded();
        assert(await trigger(bob).isVisible(), at);
        if (height === 320) await shot(bob, rail ? 'short-rail' : 'short-expanded');
      }
    }
    await trigger(bob).click();
    const signOut = bob.getByRole('menuitem', { name: 'Sign out' });
    await signOut.scrollIntoViewIfNeeded();
    await settled(bob);
    const box = (await signOut.boundingBox())!;
    assert(box.y >= 0 && box.y + box.height <= 320, 'the menu fits a short window');
    await shot(bob, 'short-menu');
    await bob.keyboard.press('Escape');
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
    await phone.getByRole('button', { name: 'Menu', exact: true }).tap();
    const drawer = phone.getByRole('dialog', { name: 'Navigation' });
    const account = drawer.getByRole('button', { name: 'Account: Ada', exact: true });
    await account.getByText('Ada').waitFor();
    await settled(phone);
    await shot(phone, 'drawer');
    const row = (await account.boundingBox())!;
    const close = (await drawer.getByRole('button', { name: 'Close navigation' }).boundingBox())!;
    assert(row.x < 16, 'the avatar is at the left');
    assert(row.x + row.width <= close.x, 'the account overlaps the close button');
    assert(Math.abs(row.y + row.height / 2 - (close.y + close.height / 2)) <= 2, 'they share a row');
    await account.tap();
    await details(phone).getByText('ada@example.com').waitFor();
    await settled(phone);
    await shot(phone, 'drawer-menu');
    await phone.getByText('Account settings', { exact: true }).tap();
    const settings = phone.getByRole('dialog', { name: 'Settings' });
    await settings.waitFor();
    await settings.getByRole('textbox', { name: 'Name', exact: true }).waitFor();
    await phone.locator('dialog.btm-side-nav').waitFor({ state: 'hidden' });
    await settled(phone);
    await context.close();
  });

  await step('Sign out ends the session', async () => {
    await trigger(ada).click();
    await ada.getByRole('menuitem', { name: 'Sign out' }).click();
    await ada.waitForURL(/\/connect\/login/);
    assert.equal(await ada.evaluate(() => fetch('/api/sessions').then((r) => r.status)), 401);
  });
} finally {
  await browser.close();
}
