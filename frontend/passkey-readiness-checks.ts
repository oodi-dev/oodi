import assert from 'node:assert/strict';
import type { Browser } from 'playwright';

export async function checkPasskeyReadiness(browser: Browser, url: string, mode: 'connect' | 'team' | 'sso') {
  const page = await browser.newPage({ ignoreHTTPSErrors: mode === 'sso', hasTouch: mode === 'sso' });
  const session = mode === 'connect' ? '**/connect/session' : '**/team/session';
  const start = mode === 'connect' ? '**/connect/passkeys/login/start' : '**/team/login/start';
  const script = Promise.withResolvers<void>();
  const check = Promise.withResolvers<void>();
  const login = Promise.withResolvers<void>();
  let starts = 0;
  try {
    await page.route('**/connect/signin.js', async (route) => {
      await script.promise;
      await route.continue();
    });
    await page.route(session, async (route) => {
      await check.promise;
      await route.fulfill({ status: 401 });
    });
    await page.route(start, async (route) => {
      starts++;
      await login.promise;
      await route.fulfill({ status: 503 });
    });

    const loading = page.waitForRequest('**/connect/signin.js');
    await page.goto(url, { waitUntil: 'commit' });
    await loading;
    const button = page.getByRole('button', { name: 'Sign in with a passkey' });
    await button.waitFor();
    assert(await button.isDisabled(), 'passkey sign-in enabled before signin.js loaded');
    const box = await button.boundingBox();
    assert(box && box.height >= 44);
    // A locator click would wait for enablement.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    if (mode === 'sso') assert.equal(await page.locator('#sso').getAttribute('href'), '/sso/start');

    const checking = page.waitForRequest(session);
    script.resolve();
    await checking;
    assert(await button.isEnabled());
    assert.equal(starts, 0, 'early click replayed');
    const started = page.waitForRequest(start);
    if (mode === 'sso') await button.tap();
    else if (mode === 'connect') await button.press('Enter');
    else await button.click();
    await started;
    assert(await button.isDisabled());
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    login.resolve();
    await page.getByRole('alert').waitFor();
    assert(await button.isEnabled());
    assert.equal(starts, 1);
    const checked = page.waitForResponse(session);
    check.resolve();
    await checked;
  } finally {
    script.resolve();
    login.resolve();
    check.resolve();
    await page.close();
  }
}
