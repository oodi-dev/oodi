// browser-test-stack: team sso
/**
 * Team mode with single sign-on, in Chromium and WebKit: signing in through a
 * fake Entra tenant on another site, roles, refusals, photos, and members from
 * before it, who link their account with a passkey.
 */
import { checkPasskeyReadiness } from './passkey-readiness-checks';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, webkit, type BrowserContext, type Page } from 'playwright';
import {
  addAuthenticator,
  launchBrowser,
  openSettingsSection,
  provider,
  step,
  teamMembers,
  trustStack,
  waitForAsync,
} from './browser-test-utils';

const url = process.env.OODI_TEST_URL!;
const token = process.env.OODI_AUTH_TOKEN!;
const providerUrl = process.env.OODI_TEST_SSO_PROVIDER!;

const grace = { id: 'oid-grace', name: 'Grace Hopper', email: 'grace@example.com', roles: ['oodi.member'] };
const root = { id: 'oid-root', name: 'Root', email: 'root@example.com', roles: ['oodi.admin'] };
// Has the address of Bob, a member with a passkey.
const bob = { id: 'oid-bob', name: 'Robert', email: 'bob@example.com', roles: ['oodi.member'] };
const stranger = { id: 'oid-stranger', name: 'Stranger', email: 'stranger@example.com', roles: [] };
// The company accounts of Bob and Ada, members with passkeys.
const bobs = { id: 'oid-bobs', name: 'Bob Ross', email: 'ross@example.com', roles: ['oodi.member'] };
const adas = { id: 'oid-adas', name: 'Ada Lovelace', email: 'ada@example.com', roles: ['oodi.member'] };
await provider({ users: [grace, root, bob, stranger, bobs, adas] });

// Two 1x1 PNGs, told apart by their bytes.
const photos = [
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
];
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');

type Me = { id: string; name: string; email: string; role: string };
const me = (page: Page) =>
  page.evaluate(() => fetch('/api/team/me', { cache: 'no-store' }).then((r) => r.json())) as Promise<Me>;
const status = (page: Page) => page.evaluate(() => fetch('/api/sessions', { cache: 'no-store' }).then((r) => r.status));
const terminal = (page: Page) => page.getByLabel('Terminal').first().waitFor({ state: 'attached', timeout: 15_000 });
const ssoButton = (page: Page) => page.getByRole('link', { name: 'Sign in with Microsoft' });
const pick = async (page: Page, name: string) => {
  await ssoButton(page).click();
  await page.getByRole('link', { name, exact: true }).click();
};
const refused = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text }).waitFor();

for (const type of [chromium, webkit]) {
  const name = type.name();
  const browser = await launchBrowser(type, type === chromium ? trustStack() : {});
  const open = async (): Promise<[Page, BrowserContext]> => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, ignoreHTTPSErrors: true });
    if (type === webkit) {
      // WebKit drops some of Vite's thousand module requests over HTTPS, so
      // Playwright makes those; the app's own requests stay the browser's.
      await context.route(/^https:[/][/][^/]+[/](src|node_modules|@[^/]+)[/]/, async (route) => {
        // Once more: on a busy machine, some of so many at once fail.
        const response = await route
          .fetch()
          .catch(() => route.fetch())
          .catch(() => undefined);
        // The page may be gone by now.
        await (response ? route.fulfill({ response }) : route.abort()).catch(() => {});
      });
    }
    return [await context.newPage(), context];
  };
  try {
    const [page, context] = await open();
    await step(`${name}: signing in through the provider returns where it started`, async () => {
      await page.goto(`${url}/s/0?from=${name}`);
      await ssoButton(page).waitFor();
      const callbacks: string[] = [];
      const visited: string[] = [];
      page.on('framenavigated', (frame) => visited.push(frame.url()));
      page.on('request', (r) => {
        // Nothing after the callback may carry the code along.
        if (r.url().includes('code=') && !r.url().startsWith(`${url}/sso/callback?`)) callbacks.push(r.url());
        if (r.headers().referer?.includes('code=')) callbacks.push(`referer of ${r.url()}`);
      });
      await ssoButton(page).click();
      await page.getByText('Pick an account').waitFor();
      assert(page.url().startsWith(`${providerUrl}/authorize?`), page.url());
      const cookies = await context.cookies(url);
      const state = cookies.find((c) => c.name === '__Host-oodi_sso');
      assert(state?.httpOnly && state.secure && state.sameSite === 'Lax', JSON.stringify(cookies));
      assert(!cookies.some((c) => c.name === '__Host-oodi_member'));
      await page.getByRole('link', { name: grace.name }).click();
      await terminal(page);
      const callback = visited.findIndex((visit) => visit.startsWith(`${url}/sso/callback?`));
      assert(callback >= 0, `no callback in ${visited.length} pages`);
      assert.equal(visited[callback + 1], `${url}/s/0?from=${name}`);
      assert.deepEqual(callbacks, []);
      const { name: who, email, role } = await me(page);
      assert.deepEqual({ who, email, role }, { who: grace.name, email: grace.email, role: 'member' });
      const after = await context.cookies(url);
      assert(!after.some((c) => c.name === '__Host-oodi_sso'), 'the state cookie stayed');
      const session = after.find((c) => c.name === '__Host-oodi_member');
      assert(session?.httpOnly && session.secure && session.sameSite === 'Strict');
    });

    await step(`${name}: the callback isn't left in the history, and can't be replayed`, async () => {
      let callback = '';
      page.on('response', (r) => {
        if (r.url().startsWith(`${url}/sso/callback?`)) callback = r.url();
      });
      const { id } = await me(page);
      await page.goto(`${url}/connect/login`);
      // Signed in already, so the page goes on by itself.
      await terminal(page);
      const [other, otherContext] = await open();
      other.on('response', (r) => {
        if (r.url().startsWith(`${url}/sso/callback?`)) callback = r.url();
      });
      await other.goto(url);
      await pick(other, grace.name);
      await terminal(other);
      assert.equal((await me(other)).id, id, 'a second sign-in made another member');
      assert(callback, 'saw no callback');
      await other.goBack();
      assert(!other.url().includes('/sso/callback'), `back leads to ${other.url()}`);
      const [thief, thiefContext] = await open();
      await thief.goto(callback);
      await refused(thief, 'This sign-in expired or was already used.');
      assert(!thief.url().includes('code='), thief.url());
      assert.equal(await status(thief), 401);
      await Promise.all([otherContext.close(), thiefContext.close()]);
    });

    await step(`${name}: an older tab's answer leaves the latest sign-in waiting`, async () => {
      const [older, tabs] = await open();
      const latest = await tabs.newPage();
      for (const tab of [older, latest]) {
        await tab.goto(url);
        await ssoButton(tab).click();
        await tab.getByText('Pick an account').waitFor();
      }
      await older.getByRole('link', { name: grace.name }).click();
      await refused(older, 'This sign-in expired or was already used.');
      await latest.getByRole('link', { name: grace.name }).click();
      await terminal(latest);
      await tabs.close();
    });

    await step(`${name}: the provider's refusals are told in oodi's words`, async () => {
      const [denied, deniedContext] = await open();
      await provider({ users: [{ ...stranger, disabled: true }] });
      await denied.goto(url);
      await pick(denied, stranger.name);
      await refused(denied, "The identity provider didn't sign you in.");
      assert.equal(await denied.getByText('AADSTS').count(), 0, "the provider's text is echoed");
      // Let in by the tenant, but without a role here.
      await provider({ users: [stranger] });
      await pick(denied, stranger.name);
      await refused(denied, 'Your account has no access to this server.');
      await provider({ tokenError: 'invalid_client' });
      await pick(denied, grace.name);
      await refused(denied, "oodi couldn't finish signing you in.");
      await provider({ tokenError: null });
      assert.equal(await status(denied), 401);
      // The page it was on before still leads back there.
      await pick(denied, grace.name);
      await terminal(denied);
      await deniedContext.close();
    });

    await step(`${name}: an app role makes an admin, and losing it ends that`, async () => {
      const [admin, adminContext] = await open();
      await admin.goto(url);
      await pick(admin, root.name);
      await terminal(admin);
      assert.equal((await me(admin)).role, 'admin');
      await provider({ users: [{ ...root, roles: ['oodi.member'] }] });
      // Its socket closes, and the app goes to the sign-in page by itself.
      await Promise.all([
        admin.waitForURL(/\/connect\/login/),
        admin.evaluate(() => void fetch('/team/logout', { method: 'POST' })),
      ]);
      await pick(admin, root.name);
      await terminal(admin);
      assert.equal((await me(admin)).role, 'member');
      await provider({ users: [root] });
      await adminContext.close();
    });

    await step(`${name}: a photo shows, changes without a reload, and is for members only`, async () => {
      await provider({ users: [{ ...root, photo: photos[0] }] });
      const [first, firstContext] = await open();
      const asked: string[] = [];
      first.on('request', (r) => asked.push(r.url()));
      await first.goto(url);
      await pick(first, root.name);
      await terminal(first);
      const image = first.locator('[data-account-menu] img');
      const drawn = async (previous?: string | null) => {
        await waitForAsync(
          first,
          (previous) => {
            const img = document.querySelector<HTMLImageElement>('[data-account-menu] img');
            return !!img?.complete && img.naturalWidth > 0 && img.getAttribute('src') !== previous;
          },
          previous ?? null,
        );
        return (await image.getAttribute('src'))!;
      };
      const before = await drawn();
      const { id } = await me(first);
      assert(before.startsWith(`/api/team/members/${id}/avatar?v=`), before);
      await first.evaluate(() => ((window as { kept?: boolean }).kept = true));

      // Another browser's sign-in brings a new one; this tab stays as it is.
      const signInAgain = async (photo?: string) => {
        await provider({ users: [{ ...root, photo }] });
        const [again, againContext] = await open();
        await again.goto(url);
        await pick(again, root.name);
        await terminal(again);
        await againContext.close();
      };
      await signInAgain(photos[1]);
      const after = await drawn(before);
      // One oodi doesn't take leaves the initials, and the sign-in works.
      await signInAgain(svg);
      await image.waitFor({ state: 'detached' });
      await first.locator('[data-account-menu] .astryx-avatar-fallback').waitFor();
      await signInAgain(photos[0]);
      await drawn(after);
      assert(await first.evaluate(() => (window as { kept?: boolean }).kept), 'the tab was reloaded');
      const elsewhere = asked.filter((u) => u.startsWith(providerUrl) && !/\/(authorize|pick)\?/.test(u));
      assert.deepEqual(elsewhere, [], 'the browser asked the provider');

      const [outsider, outsiderContext] = await open();
      await outsider.goto(url);
      await ssoButton(outsider).waitFor();
      const refusedStatus = await outsider.evaluate((src) => fetch(src).then((r) => r.status), before);
      assert.equal(refusedStatus, 401);
      await provider({ users: [{ ...root, photo: undefined }] });
      await Promise.all([firstContext.close(), outsiderContext.close()]);
    });
  } finally {
    await browser.close();
  }
}

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-team-sso-')));
const browser = await launchBrowser(chromium, trustStack());
try {
  await checkPasskeyReadiness(browser, url, 'sso');

  await step('SSO stays available without passkey support', async () => {
    const unsupported = await browser.newPage({ ignoreHTTPSErrors: true });
    await unsupported.addInitScript(() => {
      Reflect.deleteProperty(window, 'PublicKeyCredential');
    });
    await unsupported.goto(`${url}/connect/login`);
    const login = unsupported.locator('#login');
    assert(await login.isHidden());
    assert(await login.isDisabled());
    const sso = unsupported.locator('#sso');
    assert(await sso.isVisible());
    assert.equal(await sso.getAttribute('href'), '/sso/start');
    await unsupported.close();
  });

  await step('a wrong origin directs sign-in to the team address', async () => {
    const wrong = await browser.newPage({ ignoreHTTPSErrors: true });
    const origin = 'https://team.example.test';
    await wrong.route('**/connect/login', async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/data-origin="[^"]+"/, `data-origin="${origin}"`);
      await route.fulfill({ response, body });
    });
    await wrong.goto(`${url}/connect/login`);
    assert(await wrong.locator('#login').isDisabled());
    assert.equal(await wrong.locator('#sso').count(), 0);
    const status = wrong.locator('#status');
    assert.equal(await status.innerText(), `Sign in at ${origin}.`);
    assert.equal(await status.getByRole('link').getAttribute('href'), `${origin}/`);
    await wrong.close();
  });

  const { Ada, Bob } = teamMembers();
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();

  const passkeyButton = (page: Page) => page.getByRole('button', { name: 'Sign in with a passkey' });
  const openSettings = async (page: Page, tab: string) => {
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await openSettingsSection(settings, tab);
    return settings;
  };
  const wide = { viewport: { width: 1200, height: 800 }, ignoreHTTPSErrors: true };
  const ada = await (await browser.newContext(wide)).newPage();

  await step('an admin signs in with a passkey while the provider is down', async () => {
    await provider({ down: true });
    await addAuthenticator(ada, Ada);
    await ada.goto(url);
    await passkeyButton(ada).click();
    await terminal(ada);
    assert.equal((await me(ada)).id, Ada.id);
    await provider({ down: false });
  });

  await step('an account with a member’s address is someone else', async () => {
    await page.goto(url);
    await pick(page, bob.name);
    await terminal(page);
    const { id, email } = await me(page);
    assert.equal(email, bob.email);
    assert.notEqual(id, Bob.id);
  });

  await step('removing a member says they can come back through the provider', async () => {
    const context = await browser.newContext(wide);
    const admin = await context.newPage();
    await admin.goto(url);
    await pick(admin, root.name);
    await terminal(admin);
    const settings = await openSettings(admin, 'Members');
    // How each signs in; nobody is invited.
    await settings.locator(`[data-member="${bob.name}"]`).getByText('· Microsoft').waitFor();
    await settings.locator(`[data-member="${Bob.name}"]`).getByText('1 passkey, not linked to Microsoft').waitFor();
    assert.equal(await settings.getByRole('button', { name: 'Create invite link' }).count(), 0);
    const invited = await admin.evaluate(() =>
      fetch('/api/team/invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }).then((r) => r.status),
    );
    assert.equal(invited, 409);
    // The provider sets the role of those it signs in.
    await settings.getByRole('button', { name: `Manage ${bob.name}` }).click();
    const role = admin.getByRole('menuitem', { name: 'Make admin' });
    await role.getByText('Microsoft sets their role').waitFor();
    assert.equal(await role.getAttribute('aria-disabled'), 'true');
    await admin.keyboard.press('Escape');
    await role.waitFor({ state: 'detached' });
    const remove = async (name: string) => {
      await settings.getByRole('button', { name: `Manage ${name}` }).click();
      await admin.getByRole('menuitem', { name: 'Remove' }).click();
    };
    const dialog = admin.getByRole('alertdialog');
    await remove(bob.name);
    await dialog.getByText('They can come back through single sign-on').waitFor();
    await dialog.getByText('To keep them out, disable them instead.').waitFor();
    assert.equal(await dialog.getByText('Invite them again').count(), 0);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    // Disabling wouldn't keep out one the provider isn't linked to.
    await remove(Bob.name);
    await dialog.getByText('To keep them out, remove their access there.').waitFor();
    await context.close();
  });

  await step('a member’s passkey leads only to linking their account', async () => {
    const context = await browser.newContext(wide);
    const member = await context.newPage();
    await addAuthenticator(member, Bob);
    // Work of his from before: made an admin for a moment, he gets a session.
    const setRole = async (role: string) => {
      const response = await fetch(`${url}/api/team/members/${Bob.id}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      });
      assert.equal(response.status, 200);
    };
    await setRole('admin');
    await member.goto(url);
    await passkeyButton(member).click();
    await terminal(member);
    const home = async () =>
      ((await (await member.request.get(`${url}/api/team/account`)).json()) as { home: string }).home;
    const before = await home();
    const marker = path.join(before, 'marker');
    writeFileSync(marker, 'from before');
    const repo = path.join(scratch, 'hello');
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args]);
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Initial', '--allow-empty');
    const created = await member.request.post(`${url}/api/tasks`, {
      data: {
        title: 'Say hello',
        repo,
        implementer: { cli: 'claude' },
        stages: [],
        outcome: { type: 'pull_request', merge: 'manual' },
        interface: 'tui',
        draft: true,
      },
    });
    assert(created.ok(), await created.text());
    const task = (await created.json()) as { id: number };
    const owner = async () =>
      ((await (await member.request.get(`${url}/api/tasks/${task.id}`)).json()) as { owner: string | null }).owner;
    assert.equal(await owner(), Bob.id);
    // His session ends with the role, and the app goes to the sign-in page.
    await Promise.all([member.waitForURL(/\/connect\/login/), setRole('member')]);
    await member.goto(`${url}/s/0?from=link`);
    // The app goes on to the sign-in page, whose requests the route must see.
    await member.waitForURL(/\/connect\/login/);
    await passkeyButton(member).waitFor();
    // A provider outage leaves the link step available for another attempt.
    await member.route('**/team/link', (route) => route.fulfill({ status: 503, body: 'Gateway details' }), {
      times: 1,
    });
    await passkeyButton(member).click();
    await member.getByRole('button', { name: 'Continue with Microsoft' }).click();
    await member.getByRole('alert').filter({ hasText: "The identity provider can't be reached. Try again later." }).waitFor();
    // Left until it expires, the link step leads back to the passkey.
    await member.route('**/team/link', (route) => route.fulfill({ status: 401, body: 'This sign-in expired.' }), {
      times: 1,
    });
    await member.getByRole('button', { name: 'Continue with Microsoft' }).click();
    await member.getByText('This sign-in expired.').waitFor();
    const link = async (name: string) => {
      await passkeyButton(member).click();
      await member.getByRole('heading', { name: 'Link your Microsoft account' }).waitFor();
      assert.equal(await status(member), 401);
      await member.getByRole('button', { name: 'Continue with Microsoft' }).click();
      await member.getByRole('link', { name, exact: true }).click();
    };
    await link(bob.name);
    await refused(member, 'already belongs to another member');
    assert.equal(await status(member), 401);
    const visited: string[] = [];
    member.on('framenavigated', (frame) => visited.push(frame.url()));
    await link(bobs.name);
    await terminal(member);
    assert(visited.includes(`${url}/s/0?from=link`), visited.join(', '));
    const { id, name, role } = await me(member);
    assert.deepEqual({ id, name, role }, { id: Bob.id, name: 'Bob', role: 'member' });
    assert.equal(await owner(), Bob.id);
    assert.equal(await home(), before);
    assert.equal(readFileSync(marker, 'utf8'), 'from before');
    const settings = await openSettings(member, 'Account');
    await settings.getByText('You sign in with Microsoft.').waitFor();
    assert.equal(await settings.getByRole('button', { name: 'Add a passkey' }).count(), 0);
    await context.close();
    // From now on the provider signs them in.
    const again = await browser.newContext(wide);
    const next = await again.newPage();
    await next.goto(url);
    await pick(next, bobs.name);
    await terminal(next);
    assert.equal((await me(next)).id, Bob.id);
    await again.close();
  });

  await step('an admin links from Settings, and keeps their passkey', async () => {
    const link = async () => {
      const settings = await openSettings(ada, 'Account');
      await settings.getByRole('button', { name: 'Link Microsoft account' }).click();
      await ada.getByRole('alertdialog').getByRole('button', { name: 'Continue' }).click();
      await ada.getByRole('link', { name: adas.name, exact: true }).click();
    };
    // Ada is the only admin with a passkey, and not one at the provider.
    await link();
    await refused(ada, 'leave this team without an admin');
    await ada.getByRole('link', { name: 'Continue to oodi' }).click();
    await terminal(ada);
    assert.equal((await me(ada)).role, 'admin');
    await provider({ users: [{ ...adas, roles: ['oodi.admin'] }] });
    const tab = await ada.context().newPage();
    await tab.goto(url);
    await terminal(tab);
    await link();
    await terminal(ada);
    assert.equal((await me(ada)).id, Ada.id);
    const settings = await openSettings(ada, 'Account');
    await settings.getByText('You sign in with Microsoft.').waitFor();
    await settings.getByRole('list', { name: 'Your passkeys' }).getByRole('listitem').waitFor();
    // Signing out leaves no session behind, in the other tab either.
    await terminal(tab);
    await Promise.all([
      tab.waitForURL(/\/connect\/login/),
      ada.evaluate(() => void fetch('/team/logout', { method: 'POST' })),
    ]);
    assert.equal(await status(tab), 401);
  });

  await step('a member disabled here stays out, whatever the provider says', async () => {
    const { id } = await me(page);
    const response = await fetch(`${url}/api/team/members/${id}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ disabled: true }),
    });
    assert.equal(response.status, 200);
    // Their connections are cut, so the app shows the sign-in page by itself.
    await pick(page, bob.name);
    await refused(page, 'This member is disabled.');
    assert.equal(await status(page), 401);
  });
} finally {
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
}
