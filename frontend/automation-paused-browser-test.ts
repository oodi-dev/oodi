// browser-test-stack: team
// browser-test-stack: restarts
/**
 * Automation paused after `oodi restore`: everyone sees the banner, starting a
 * task says why it's refused, and only an admin can resume.
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchBrowser, poll, signInAs, step, teamMembers } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const backend = process.env.OODI_TEST_BACKEND_URL ?? url;
const token = process.env.OODI_AUTH_TOKEN;
const configHome = process.env.OODI_TEST_CONFIG_HOME;
assert(token && configHome, 'OODI_AUTH_TOKEN and OODI_TEST_CONFIG_HOME are required');
const { Ada, Bob } = teamMembers();

const headers = { Authorization: `Bearer ${token}` };
const paused = async () => {
  const response = await fetch(`${backend}/api/server/automation`, { headers }).catch(() => undefined);
  return response?.ok ? ((await response.json()) as { paused: object | null }).paused !== null : undefined;
};
const title = (page: Page) => page.getByText('Automation is paused', { exact: true });
const resume = (page: Page) => page.getByRole('button', { name: 'Resume', exact: true });

const browser = await launchBrowser();
try {
  await step('a server whose state was restored starts paused', async () => {
    const state = path.join(path.dirname(configHome), 'state', 'oodi');
    const backup = Date.UTC(2026, 0, 2, 12) / 1000;
    writeFileSync(path.join(state, 'state.paused'), JSON.stringify({ restored_at: backup + 60, backup_at: backup }));
    const stopped = await fetch(`${backend}/api/server/shutdown`, { method: 'POST', headers });
    assert(stopped.ok, await stopped.text());
    await poll(async () => (await paused()) || undefined, { timeout: 30_000 });
  });

  const ada = await signInAs(browser, url, Ada);
  const bob = await signInAs(browser, url, Bob);

  await step('a member sees why, and that an admin resumes it', async () => {
    await title(bob).waitFor();
    await bob.getByText(/restored from a backup made Jan 2, 2026.* until an admin resumes them\./).waitFor();
    assert.equal(await resume(bob).count(), 0);
    const response = await bob.request.post(`${url}/api/server/automation/resume`);
    assert.equal(response.status(), 403);
    assert.equal(await paused(), true);
  });

  await step('starting a task is refused with the reason', async () => {
    const task = { title: 'New', repo: '/tmp', implementer: { cli: 'claude' } };
    const response = await ada.request.post(`${url}/api/tasks`, { data: task });
    assert(!response.ok());
    assert.match(await response.text(), /Automation is paused, as this server was restored from a backup/);
  });

  await step('the banner fits a phone', async () => {
    const size = ada.viewportSize()!;
    await ada.setViewportSize({ width: 375, height: 667 });
    await title(ada).waitFor();
    const box = await resume(ada).boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 375, JSON.stringify(box));
    if (process.env.OODI_TEST_SHOTS) await ada.screenshot({ path: path.join(process.env.OODI_TEST_SHOTS, 'phone.png') });
    await ada.setViewportSize(size);
  });

  await step('an admin resumes it, and every tab drops the banner', async () => {
    await ada.getByText(/until you resume them/).waitFor();
    if (process.env.OODI_TEST_SHOTS) await ada.screenshot({ path: path.join(process.env.OODI_TEST_SHOTS, 'wide.png') });
    // A failure says so, and the banner stays.
    await ada.route('**/api/server/automation/resume', (route) => route.fulfill({ status: 500, body: 'Disk is full' }), {
      times: 1,
    });
    await resume(ada).click();
    await ada.getByRole('alert').getByText("Couldn't resume automation: Disk is full").waitFor();
    await title(ada).waitFor();
    await resume(ada).click();
    await title(ada).waitFor({ state: 'hidden' });
    await title(bob).waitFor({ state: 'hidden' });
    assert.equal(await paused(), false);
  });
} finally {
  await browser.close();
}
