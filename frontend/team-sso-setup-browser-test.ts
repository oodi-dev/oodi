// browser-test-stack: team sso bootstrap
/**
 * Single sign-on on a team server without an admin: the sign-in page stays
 * the provider's, and a setup link still makes an admin with a passkey.
 */
import assert from 'node:assert/strict';
import { addAuthenticator, launchBrowser, step, trustStack } from './browser-test-utils';

const url = process.env.OODI_TEST_URL!;
const browser = await launchBrowser(undefined, trustStack());
try {
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  await addAuthenticator(page);
  const setup = page.getByRole('button', { name: "Create the admin's passkey" });
  const provider = page.getByRole('link', { name: 'Sign in with Microsoft' });

  await step('with no admin, the page still leads with the provider', async () => {
    await page.goto(`${url}/connect/login?sso=unavailable`);
    await provider.waitFor();
    await page.getByRole('alert').filter({ hasText: "can't be reached" }).waitFor();
    assert(!(await setup.isVisible()), 'the setup form shows without a setup link');
  });

  await step('a setup link makes the first admin', async () => {
    const response = await fetch(`${url}/api/team/setup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.OODI_AUTH_TOKEN}` },
    });
    assert.equal(response.status, 200);
    await page.goto(`${url}/connect/login`);
    await provider.waitFor();
    await page.goto(((await response.json()) as { url: string }).url);
    await setup.waitFor();
    assert(!(await provider.isVisible()), 'both forms show');
    await page.getByLabel('Your name').fill('Breakglass');
    await setup.click();
    await page.getByLabel('Terminal').first().waitFor({ state: 'attached', timeout: 15_000 });
    const me = await page.evaluate(() => fetch('/api/team/me').then((r) => r.json()));
    assert.deepEqual([me.name, me.role], ['Breakglass', 'admin']);
  });
} finally {
  await browser.close();
}
