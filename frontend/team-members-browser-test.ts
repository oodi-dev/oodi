// browser-test-stack: team
/**
 * Team mode's members in Chromium with virtual authenticators: an admin
 * invites a member from Settings → Members, who joins with a passkey;
 * disabling them closes their open tab's sockets; members manage their own
 * passkeys in Settings → Account.
 */
import assert from 'node:assert/strict';
import type { Page, WebSocket } from 'playwright';
import {
  addAuthenticator,
  expectSegmentsFit,
  hasFocus,
  launchBrowser,
  openSettingsSection,
  poll,
  settingsSection,
  settled,
  signInAs,
  step,
  teamMembers,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const { Ada, Bob } = teamMembers();

type Init = { method?: string; headers?: Record<string, string>; body?: string };
/** A request from the page, with its cookies. */
const status = (page: Page, path: string, init: Init = {}) =>
  page.evaluate(
    ([path, init]) => fetch(path, { cache: 'no-store', ...init }).then((r) => r.status),
    [path, init] as const,
  );
const json = { 'Content-Type': 'application/json' };
const terminal = (page: Page) => page.getByLabel('Terminal').first().waitFor({ state: 'attached', timeout: 15_000 });

/** Opens Settings on `tab`; returns the dialog. */
async function settings(page: Page, tab: string) {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await openSettingsSection(dialog, tab);
  return dialog;
}

const browser = await launchBrowser();
try {
  let ada: Page;
  let bob: Page;
  await step('members sign in', async () => {
    ada = await signInAs(browser, url, Ada);
    bob = await signInAs(browser, url, Bob);
  });

  await step('only admins manage members and invites', async () => {
    for (const path of ['/api/team/members', '/api/team/invites']) {
      assert.equal(await status(bob, path), 403, path);
      assert.equal(await status(ada, path), 200, path);
    }
    assert.equal(
      await status(bob, '/api/team/invites', { method: 'POST', headers: json, body: '{"role":"admin"}' }),
      403,
    );
    // The access token invites too, as `oodi invite` does.
    const invited = await fetch(`${url}/api/team/invites`, {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${token}` },
      body: '{}',
    });
    assert.equal(invited.status, 201);
    const { url: link, invite } = (await invited.json()) as { url: string; invite: { id: string; role: string } };
    assert(link.startsWith(`${url}/team/join#`), 'expected a team invite');
    assert.equal(invite.role, 'member');
    const revoked = await fetch(`${url}/api/team/invites/${invite.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(revoked.status, 204);
    // Bob sees his account, not the members.
    const dialog = await settings(bob, 'Account');
    await dialog.getByRole('list', { name: 'Your passkeys' }).waitFor();
    assert.equal(await settingsSection(dialog, 'Members').count(), 0);
    await bob.keyboard.press('Escape');
  });

  let link = '';
  await step('an admin invites a member from Settings', async () => {
    const dialog = await settings(ada, 'Members');
    const members = dialog.getByRole('list', { name: 'Members' });
    await members.locator('[data-member="Bob"]').waitFor();
    const role = dialog.getByRole('radiogroup', { name: 'Role' });
    const viewport = ada.viewportSize()!;
    await ada.setViewportSize({ width: 320, height: 650 });
    await expectSegmentsFit(role, 'Role at 320px');
    await ada.setViewportSize(viewport);
    await role.getByRole('radio', { name: 'Admin' }).click();
    await dialog.getByRole('button', { name: 'Create invite link' }).click();
    await dialog.getByText('Invite for a new admin').waitFor();
    await dialog.getByRole('button', { name: 'Revoke invite' }).click();
    await dialog.getByText('Invite for a new admin').waitFor({ state: 'detached' });
    await role.getByRole('radio', { name: 'Member' }).click();
    await dialog.getByRole('button', { name: 'Create invite link' }).click();
    link = (await dialog.locator('[data-invite-link]').innerText()).trim();
    assert(link.startsWith(`${url}/team/join#`), 'expected a team invite');
    await dialog.getByRole('list', { name: 'Pending invites' }).getByRole('listitem').first().waitFor();
    // Left open: the join shows up in it.
  });

  let cy: Page;
  const sockets: WebSocket[] = [];
  await step('the invited member joins with a passkey', async () => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    cy = await context.newPage();
    await addAuthenticator(cy);
    // oodi's sockets, not Vite's own.
    cy.on('websocket', (socket) => {
      if (new URL(socket.url()).pathname.startsWith('/ws/')) sockets.push(socket);
    });
    const again = await browser.newPage({ viewport: { width: 320, height: 568 } });
    await addAuthenticator(again);
    await again.goto(link);
    await again.getByLabel('Your name').waitFor();
    await again.reload();
    await again.getByRole('alert').filter({ hasText: 'Open the original invite link again' }).waitFor();
    assert(await again.locator('#join').isHidden());
    // Reopening in the same tab changes only the fragment.
    await again.goto(link);
    await again.getByLabel('Your name').waitFor();
    await cy.setViewportSize({ width: 320, height: 568 });
    await cy.goto(link);
    assert(!new URL(cy.url()).hash, 'the code stayed in the address');
    await cy.getByRole('heading', { name: /Join oodi on/ }).waitFor();
    const form = cy.locator('#join');
    await form.waitFor();
    assert(await cy.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await cy.keyboard.press('Tab');
    assert(await form.getByLabel('Your name').evaluate((input) => input === document.activeElement));
    await cy.keyboard.type('Cy');
    await cy.keyboard.press('Tab');
    await cy.keyboard.type('cy@example.com');
    await cy.keyboard.press('Tab');
    assert(await form.getByRole('button').evaluate((button) => button.matches(':focus-visible')));
    await cy.keyboard.press('Enter');
    await cy.setViewportSize({ width: 1200, height: 800 });
    await cy.waitForURL(`${url}/`);
    await terminal(cy);
    const me = (await cy.evaluate(() => fetch('/api/team/me').then((r) => r.json()))) as {
      name: string;
      email: string;
      role: string;
    };
    const { name, email, role } = me;
    assert.deepEqual({ name, email, role }, { name: 'Cy', email: 'cy@example.com', role: 'member' });
    // A form opened before redemption must still fail on submit.
    await again.getByLabel('Your name').fill('Mallory');
    await again.getByLabel('Email').fill('m@example.com');
    await again.getByRole('button', { name: 'Create your passkey' }).click();
    const spent = again.getByRole('alert').filter({ hasText: 'This invite was used, revoked, or has expired.' });
    await spent.waitFor();
    assert(await again.locator('#join').isHidden());
    // A fresh visit needs no profile entry.
    await again.goto('about:blank');
    await again.goto(link);
    await spent.waitFor();
    assert(!new URL(again.url()).hash);
    assert(await again.locator('#join').isHidden());
    assert(await again.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await again.close();
    // Ada's open Members list picks up the join by itself.
    const members = ada.getByRole('dialog', { name: 'Settings' });
    await members.locator('[data-member="Cy"]').waitFor();
    await members.getByRole('list', { name: 'Pending invites' }).waitFor({ state: 'detached' });
    await ada.keyboard.press('Escape');
    await settled(cy);
    assert(
      sockets.some((s) => s.url().includes('/ws/control')) && sockets.some((s) => s.url().includes('/ws/pane/')),
      `expected control and pane sockets: ${sockets.map((s) => s.url()).join(', ')}`,
    );
  });

  await step('disabling a member closes their open sockets', async () => {
    const open = sockets.filter((s) => !s.isClosed());
    assert(open.length >= 2, 'no open sockets');
    const dialog = await settings(ada, 'Members');
    await dialog.getByRole('button', { name: 'Manage Cy' }).click();
    await ada.getByRole('menuitem', { name: 'Disable' }).click();
    await ada.getByRole('alertdialog').getByRole('button', { name: 'Disable' }).click();
    await dialog.locator('[data-member="Cy"]').getByText('Disabled').waitFor();
    await poll(() => open.every((s) => s.isClosed()), {
      message: () => `still open: ${open.filter((s) => !s.isClosed()).map((s) => s.url())}`,
    });
    // Their tab goes to the sign-in page, where the passkey no longer works.
    await cy.waitForURL(/\/connect\/login/);
    assert.equal(await status(cy, '/api/sessions'), 401);
    await cy.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await cy.getByText('This member is disabled. Ask an admin.').waitFor();
    // Others stay.
    assert.equal(await status(bob, '/api/sessions'), 200);
    await ada.keyboard.press('Escape');
  });

  await step('an enabled admin always remains', async () => {
    const me = (await ada.evaluate(() => fetch('/api/team/me').then((r) => r.json()))) as { id: string };
    const demote = { method: 'POST', headers: json, body: '{"role":"member"}' };
    assert.equal(await status(ada, `/api/team/members/${me.id}`, demote), 409);
    assert.equal(await status(ada, `/api/team/members/${me.id}`, { method: 'DELETE' }), 409);
  });

  await step('a role change shows in the member’s open Settings', async () => {
    const mine = await settings(bob, 'Account');
    await mine.getByRole('list', { name: 'Your passkeys' }).waitFor();
    const dialog = await settings(ada, 'Members');
    await dialog.getByRole('button', { name: 'Manage Bob' }).click();
    await ada.getByRole('menuitem', { name: 'Make admin' }).click();
    await dialog.locator('[data-member="Bob"]').getByText('Admin', { exact: true }).waitFor();
    await openSettingsSection(mine, 'Members');
    // An invite Bob sends ends when he stops being an admin.
    await mine.getByRole('button', { name: 'Create invite link' }).click();
    const link = (await mine.locator('[data-invite-link]').innerText()).trim();
    const pending = dialog.getByRole('list', { name: 'Pending invites' });
    await pending.waitFor();
    await dialog.getByRole('button', { name: 'Manage Bob' }).click();
    await ada.getByRole('menuitem', { name: 'Make member' }).click();
    await pending.waitFor({ state: 'detached' });
    // His Members tab goes, and with it the page he was on.
    await settingsSection(mine, 'Members').waitFor({ state: 'detached' });
    await settingsSection(mine, 'General', true).waitFor();
    const code = new URL(link).hash.slice(1);
    const start = await fetch(`${url}/team/join/start`, {
      method: 'POST',
      headers: { ...json, Origin: url },
      body: JSON.stringify({ code, name: 'Dee', email: 'dee@example.com' }),
    });
    assert.equal(start.status, 401);
    await ada.keyboard.press('Escape');
    await bob.keyboard.press('Escape');
  });

  await step('members add, rename, and remove their own passkeys', async () => {
    // A security key beside the platform authenticator holding the first.
    await addAuthenticator(bob, undefined, 'usb');
    const dialog = await settings(bob, 'Account');
    const passkeys = dialog.getByRole('list', { name: 'Your passkeys' });
    await passkeys.getByText('This browser').waitFor();
    // The last one stays.
    assert(await dialog.getByRole('button', { name: 'Remove Seeded' }).isDisabled());
    // An unsaved name survives the passkey changes.
    const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
    await name.fill('Bobby');
    const add = dialog.getByRole('button', { name: 'Add a passkey' });
    await add.click();
    await passkeys.getByRole('listitem').nth(1).waitFor();
    assert.equal(await name.inputValue(), 'Bobby');
    const added = passkeys.getByRole('listitem').nth(1);
    const rename = added.getByRole('button', { name: /^Rename / });
    const editor = passkeys.getByRole('textbox', { name: 'Passkey name' });
    await rename.click();
    assert(await hasFocus(editor));
    await bob.keyboard.press('Escape');
    assert(await hasFocus(rename));
    await bob.keyboard.press('Enter');
    await editor.fill('Backup key');
    await passkeys.getByRole('button', { name: 'Save' }).click();
    await passkeys.getByText('Backup key').waitFor();
    assert(await hasFocus(rename));

    // Keep typing or move to another field while the server handles the rename.
    const saveWhile = async (edit: () => Promise<void>) => {
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await bob.route('**/api/team/account/passkeys/*', async (route) => {
        await held;
        await route.continue();
      }, { times: 1 });
      await editor.press('Enter');
      await poll(() => add.isDisabled());
      try {
        await edit();
      } finally {
        release();
      }
      await poll(() => add.isEnabled());
    };
    await rename.click();
    await editor.fill('Spare');
    await saveWhile(() => editor.fill('Travel key'));
    assert(await editor.isVisible(), 'a late save closed a newer edit');
    assert(await hasFocus(editor));
    assert.equal(await editor.inputValue(), 'Travel key');
    await saveWhile(() => name.focus());
    await passkeys.getByText('Travel key').waitFor();
    assert(await hasFocus(name));

    await dialog.getByRole('button', { name: 'Remove Travel key' }).click();
    await bob.getByRole('alertdialog').getByRole('button', { name: 'Remove passkey' }).click();
    await passkeys.getByText('Travel key').waitFor({ state: 'detached' });
    assert.equal(await passkeys.getByRole('listitem').count(), 1);
    assert.equal(await name.inputValue(), 'Bobby');
    assert.equal(await status(bob, '/api/sessions'), 200);
  });
} finally {
  await browser.close();
}
