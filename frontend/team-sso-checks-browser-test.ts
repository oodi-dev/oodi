// browser-test-stack: team sso checks
/**
 * Losing access at the identity provider: oodi asks it about each member and
 * suspends those it refuses, closing their terminals and refusing their pane
 * tokens and passkeys until they sign in there again. Outages change nothing.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { chromium } from 'playwright';
import {
  addAuthenticator,
  command,
  launchBrowser,
  poll,
  provider,
  step,
  teamMembers,
  trustStack,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL!;
const grace = { id: 'oid-grace', name: 'Grace Hopper', email: 'grace@example.com', roles: ['oodi.member'] };
const adas = { id: 'oid-adas', name: 'Ada Lovelace', email: 'ada@example.com', roles: ['oodi.admin'] };
const root = { id: 'oid-root', name: 'Root', email: 'root@example.com', roles: ['oodi.admin'] };
await provider({ users: [grace, adas, root] });

const { Ada } = teamMembers();
const scratch = mkdtempSync(path.join(tmpdir(), 'oodi-team-sso-checks-'));
const browser = await launchBrowser(chromium, trustStack());

const open = async () =>
  (await browser.newContext({ viewport: { width: 1200, height: 800 }, ignoreHTTPSErrors: true })).newPage();
const terminal = (page: Page) => page.getByLabel('Terminal').first().waitFor({ state: 'attached', timeout: 15_000 });
const signIn = async (page: Page, name: string) => {
  await page.getByRole('link', { name: 'Sign in with Microsoft' }).click();
  await page.getByRole('link', { name, exact: true }).click();
};
const signInPage = (page: Page) => page.waitForURL(/\/connect\/login/, { timeout: 20_000 });
const role = (page: Page) =>
  page.evaluate(() => fetch('/api/team/me', { cache: 'no-store' }).then((r) => r.json())).then((me) => me.role);
const openSettings = async (page: Page, tab: string) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('tab', { name: tab, exact: true }).click();
  return settings;
};

try {
  const admin = await open();
  await admin.goto(url);
  await signIn(admin, root.name);
  await terminal(admin);

  const member = await open();
  await member.goto(url);
  await signIn(member, grace.name);
  await terminal(member);

  // Her pane asks who it is with its token, over and over.
  const answers = path.join(scratch, 'answers');
  const latest = () => (existsSync(answers) ? readFileSync(answers, 'utf8').trim().split('\n').at(-1) : '');
  await step('her pane runs something that uses its token', async () => {
    const before = await member.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { allSessions, terminals } = useStore.getState();
      return { session: (allSessions as { id: string }[])[0].id, terminals: [...terminals.keys()] as string[] };
    });
    await command(member, { type: 'create_window', session_id: before.session });
    await waitForAsync(
      member,
      async (known) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return [...useStore.getState().terminals.keys()].some((id) => !known.includes(id as string));
      },
      before.terminals,
    );
    const pane = await member.evaluate(async (known) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return ([...useStore.getState().terminals.keys()] as string[]).find((id) => !known.includes(id))!;
    }, before.terminals);
    const text =
      `while :; do curl -sS -o /dev/null -w '%{http_code}\\n' -H "Authorization: Bearer $OODI_AUTH_TOKEN" ` +
      `"$OODI_API_URL/api/team/me" >> '${answers}'; sleep 0.2; done`;
    const sent = await member.request.post(`${url}/api/panes/${pane}/input`, { data: { text, keys: ['Enter'] } });
    assert(sent.ok(), await sent.text());
    await poll(() => latest() === '200', { timeout: 20_000 });
  });

  const settings = await openSettings(admin, 'Members');
  const row = settings.locator(`[data-member="${grace.name}"]`);

  await step('an expired client secret and an outage suspend nobody, and admins see why', async () => {
    await settings.getByText('Last checked with Microsoft:').waitFor();
    for (const [change, reason] of [
      [{ tokenError: 'invalid_client' }, "Microsoft refused oodi's request."],
      [{ tokenError: null, down: true }, "Microsoft can't be reached."],
    ] as const) {
      await provider(change);
      await settings.getByText(reason).waitFor({ timeout: 20_000 });
      await settings.getByText('Last successful check:').waitFor();
      assert.equal(await settings.getByText('Suspended').count(), 0);
      assert.equal(latest(), '200');
      assert(!member.url().includes('/connect/login'));
    }
    await provider({ down: false });
    await settings.getByText('Last checked with Microsoft:').waitFor({ timeout: 20_000 });
  });

  await step('a member disabled at the provider loses their terminal and pane token', async () => {
    await provider({ users: [{ ...grace, disabled: true }] });
    await signInPage(member);
    await poll(() => latest() === '401', { timeout: 20_000 });
    await row.getByText('Suspended').waitFor({ timeout: 20_000 });
    // What runs in their pane goes on.
    const size = statSync(answers).size;
    await poll(() => statSync(answers).size > size, { timeout: 10_000 });
    await signIn(member, grace.name);
    await member.getByRole('alert').filter({ hasText: "The identity provider didn't sign you in." }).waitFor();
  });

  await step('signing in through the provider again restores it', async () => {
    await provider({ users: [grace] });
    await signIn(member, grace.name);
    await terminal(member);
    await poll(() => latest() === '200', { timeout: 20_000 });
    await row.getByText('Suspended').waitFor({ state: 'detached', timeout: 20_000 });
  });

  await step('a suspended admin’s passkey is refused', async () => {
    const ada = await open();
    await addAuthenticator(ada, Ada);
    const passkey = () => ada.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await ada.goto(url);
    await passkey();
    await terminal(ada);
    const account = await openSettings(ada, 'Account');
    await account.getByRole('button', { name: 'Link Microsoft account' }).click();
    await ada.getByRole('alertdialog').getByRole('button', { name: 'Continue' }).click();
    await ada.getByRole('link', { name: adas.name, exact: true }).click();
    await terminal(ada);
    await provider({ users: [{ ...adas, disabled: true }] });
    await signInPage(ada);
    await passkey();
    await ada.getByText('Your access is suspended. Sign in with Microsoft to restore it.').waitFor();
    assert.equal(await ada.evaluate(() => fetch('/api/sessions').then((r) => r.status)), 401);
    // Her admin role back at the provider, the passkey works once she signed in there.
    await provider({ users: [adas] });
    await signIn(ada, adas.name);
    await terminal(ada);
    await ada.context().close();
  });

  await step('a removed admin role demotes without signing in again', async () => {
    assert.equal(await role(admin), 'admin');
    await provider({ users: [{ ...root, roles: ['oodi.member'] }] });
    await waitForAsync(admin, () =>
      fetch('/api/team/me', { cache: 'no-store' })
        .then((r) => r.json())
        .then((me) => me.role === 'member'),
    );
    await settings.getByRole('tab', { name: 'Members', exact: true }).waitFor({ state: 'detached' });
  });
} finally {
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
}
