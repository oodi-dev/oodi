import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expectPageHints, launchBrowser, settled, takesConversion, testBinary, waitForAsync, writeConfig } from './browser-test-utils';

const { OODI_AUTH_TOKEN, OODI_TEST_URL, OODI_TEST_AGENTS } = process.env;
assert(OODI_AUTH_TOKEN && OODI_TEST_URL && OODI_TEST_AGENTS);
writeConfig('[tasks]\ninterface = "tui"\n');
const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-report-')));
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd });
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'commit', '--allow-empty', '-qm', 'Initial');
const source = [
  '# Final report', '', '| Metric | Value |', '| --- | --- |', '| Speed | ' + 'wide'.repeat(100) + ' |',
  '', '```js', 'const result = "' + 'code'.repeat(200) + '";', '```', '',
  '<script>alert(1)</script>', '', '![tracker](https://example.invalid/image)', '',
  '[unsafe](javascript:alert)', '', 'Evidence. '.repeat(4000), '', '**Conclusion**',
].join('\n');
mkdirSync(OODI_TEST_AGENTS, { recursive: true });
writeFileSync(path.join(OODI_TEST_AGENTS, 'report.md'), source);

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ permissions: ['clipboard-read', 'clipboard-write'] });
  await page.goto(`${OODI_TEST_URL}/tasks`);
  await page.getByLabel('Access token').fill(OODI_AUTH_TOKEN);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('button', { name: 'New task' }).first().click();
  const form = page.getByRole('dialog', { name: 'New task' });
  const outcome = form.getByRole('radiogroup', { name: 'Outcome' });
  await outcome.getByRole('radio', { name: 'Pull request', checked: true }).waitFor();
  const merging = form.getByRole('combobox', { name: 'Merging' });
  await merging.click();
  await page.getByRole('option', { name: 'Merge once checks pass' }).click();
  await outcome.getByRole('radio', { name: 'Report' }).click();
  await form.getByRole('combobox', { name: 'Researcher agent' }).waitFor();
  await page.setViewportSize({ width: 375, height: 720 });
  await settled(page);
  assert(await outcome.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  await page.setViewportSize({ width: 1280, height: 900 });
  await settled(page);
  assert.equal(await form.getByRole('combobox', { name: 'Merging' }).count(), 0);
  await form.getByRole('textbox', { name: 'Title' }).fill('Compare measurements');
  await form.getByRole('textbox', { name: 'Description' }).fill('Compare the two measurements.');
  await form.getByRole('textbox', { name: 'Repository' }).fill(repo);
  await form.getByRole('combobox', { name: 'Revisions' }).click();
  await page.getByRole('option', { name: 'Researcher revises' }).click();
  assert(!(await takesConversion(form.getByRole('textbox', { name: 'Title' }), { ctrlKey: true })));
  await form.getByRole('button', { name: 'Save as profile' }).click();
  const profile = page.getByRole('dialog', { name: 'Save as profile' });
  const name = profile.getByRole('textbox', { name: 'Profile name' });
  await name.fill('Investigate');
  for (const ctrlKey of [false, true]) assert(!(await takesConversion(name, { ctrlKey })));
  await settled(page);
  assert(await name.isVisible());
  await name.press('Control+Enter');
  await profile.waitFor({ state: 'hidden' });
  await outcome.getByRole('radio', { name: 'Pull request' }).click();
  await merging.getByText('Merge once checks pass').waitFor();
  await form.getByRole('combobox', { name: 'Profile' }).click();
  await page.getByRole('option', { name: /^Investigate/ }).click();
  await outcome.getByRole('radio', { name: 'Report', checked: true }).waitFor();
  await form.getByRole('button', { name: 'Create task' }).click();
  await form.waitFor({ state: 'hidden' });
  await page.goto(`${OODI_TEST_URL}/tasks/1`);
  const detail = page.locator('[data-task-detail="1"]');
  const report = detail.locator('[data-task-markdown]');
  const trigger = report.getByRole('button', { name: 'Report', exact: true });
  const maximize = report.getByRole('button', { name: 'Maximize report' });
  const reader = page.getByRole('dialog', { name: 'Report', exact: true });
  const accept = detail.getByRole('button', { name: 'Accept', exact: true });
  await accept.waitFor({ timeout: 60_000 });
  await report.getByRole('heading', { name: 'With evidence' }).waitFor();
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
  await maximize.click();
  await reader.getByRole('heading', { name: 'With evidence' }).waitFor();
  await page.keyboard.press('Escape');
  await settled(page);
  assert(await maximize.evaluate(el => el === document.activeElement));
  await trigger.click();
  await report.getByRole('heading', { name: 'With evidence' }).waitFor({ state: 'hidden' });
  await detail.getByText(/3 of 4 steps done/).waitFor();
  await detail.getByRole('img', { name: /Task progress .*Accept report needs you/ }).waitFor();
  await page.locator('[data-task-group="accept"] [data-task-row="1"]').waitFor();
  await detail.getByText('Findings for the researcher.').waitFor();
  await detail.locator('[data-task-step="implement"]').getByText('Research', { exact: true }).waitFor();
  await detail.locator('[data-task-step="fix"]').getByText('Revise 1', { exact: true }).waitFor();
  await detail.locator('[data-timeline-segment="research"]').first().waitFor();
  await detail.locator('[data-timeline-segment="revise"]').first().waitFor();
  assert.doesNotMatch(await detail.innerText(), /pull request|merge|checks|implementer|view changes/i);
  await detail.getByRole('button', { name: 'Add review' }).click();
  const review = page.getByRole('dialog', { name: /Add a review stage/ });
  await review.getByRole('combobox', { name: 'Revisions' }).click();
  await page.getByRole('option', { name: 'Reviewer revises' }).click();
  await review.getByRole('button', { name: 'Add stage' }).click();
  await detail.getByText(/4 of 5 steps done/).waitFor({ timeout: 60_000 });
  await accept.waitFor();
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  await trigger.focus();
  await settled(page);
  await expectPageHints(page, ['u: toggle report', 'Z: maximize report']);
  await page.keyboard.press('u');
  await settled(page);
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
  await report.getByRole('heading', { name: 'Final report' }).waitFor();
  await detail.locator('[data-task-step="fix"]').getByText('# With evidence').waitFor();
  await page.getByRole('button', { name: 'New task' }).first().click();
  await outcome.getByRole('radio', { name: 'Pull request', checked: true }).waitFor();
  await merging.getByText('Merge once checks pass').waitFor();
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'hidden' });

  const dialog = page.getByRole('alertdialog');
  await detail.getByRole('button', { name: 'Clean up' }).click();
  await dialog.getByText(/cannot accept it later/).waitFor();
  await dialog.getByRole('button', { name: 'Back' }).click();
  const tree = await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().workspaces[0].worktree as string;
  });
  for (let i = 0; i < 8; i++) git(tree, 'commit', '--allow-empty', '-qm', 'Experimental result ' + i);
  for (let i = 0; i < 30; i++) writeFileSync(path.join(tree, 'file-' + i + '.txt'), 'work');

  const actionUrl = '**/api/tasks/1/action';
  // Only a structured cleanup conflict can offer to discard work.
  await page.route(actionUrl, route => route.fulfill({
    status: 503,
    json: { error: 'Service unavailable', reasons: [{ kind: 'changes', count: 1, files: ['file'] }] },
  }), { times: 1 });
  await accept.click();
  await page.getByText(/Service unavailable/).first().waitFor();
  assert.equal(await dialog.count(), 0);

  // Hold the response until the user has navigated away.
  const received = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  await page.route(actionUrl, async route => {
    const response = await route.fetch();
    received.resolve();
    await resume.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await accept.click();
  await received.promise;
  assert.equal(await accept.getAttribute('aria-busy'), 'true', 'Accept must load while its request runs');
  await page.locator('a[data-nav-page="epics"]').click();
  await page.waitForURL(/\/epics$/);
  await settled(page);
  resume.resolve();
  await page.getByText(/Cannot accept the report because/).first().waitFor();
  assert.equal(await dialog.count(), 0);
  // Opening a task loads its text independently of its actions and list entry.
  const fail = Promise.withResolvers<void>();
  await page.route('**/api/tasks/1', async route => {
    await fail.promise;
    await route.fulfill({ status: 503 });
  }, { times: 1 });
  await page.goto(`${OODI_TEST_URL}/tasks/1`);
  await detail.getByText('Loading task details…').waitFor();
  await accept.waitFor();
  assert.equal(await report.count(), 0);
  fail.resolve();
  await detail.getByRole('alert').getByText('Couldn’t load task details').waitFor();
  await detail.getByRole('button', { name: 'Retry loading details' }).click();
  await report.getByRole('heading', { name: 'Final report' }).waitFor();
  await page.setViewportSize({ width: 375, height: 720 });
  await settled(page);
  await report.locator('table').waitFor();
  await report.locator('pre').first().waitFor();
  await report.getByText('Conclusion', { exact: true }).scrollIntoViewIfNeeded();
  assert.equal(await report.locator('img, script, a[href^="javascript:"]').count(), 0);
  assert(await report.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth));
  const copied = page.locator('[data-toast-id]').filter({ hasText: 'Report copied' });
  await report.getByRole('button', { name: 'Copy Markdown' }).click();
  await settled(page);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), source);
  await copied.getByRole('button', { name: 'Dismiss notification' }).click();
  await copied.waitFor({ state: 'hidden' });
  await trigger.click();
  await maximize.click();
  await reader.getByRole('heading', { name: 'Final report' }).waitFor();
  assert(await reader.evaluate(el => el.clientWidth === innerWidth && el.clientHeight === innerHeight));
  assert.equal(await reader.getByRole('button', { name: 'Accept' }).count(), 0);
  const conclusion = reader.getByText('Conclusion', { exact: true });
  assert(await conclusion.evaluate(el => el.getBoundingClientRect().top > innerHeight));
  await page.keyboard.press('End');
  await waitForAsync(page, () => {
    const body = document.activeElement;
    return body && body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 1;
  });
  assert(await conclusion.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  // A change elsewhere in the task must not interrupt a maximized reader.
  const contents = reader.getByRole('region', { name: 'Report contents' });
  const scroll = await contents.evaluate(el => el.scrollTop);
  const stillReading = async () => {
    assert(await reader.isVisible());
    assert(await conclusion.isVisible());
    assert.equal(await contents.evaluate(el => el.scrollTop), scroll);
    assert(await detail.getByText('Compare the two measurements.').isVisible());
  };
  const refresh = (version: string) => page.evaluate(async version => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.setState(({ tasks }) => ({
      tasks: tasks.map(t => t.id === 1 ? { ...t, detail_version: version } : t),
    }));
  }, version);
  const refreshing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/tasks/1', async route => {
    refreshing.resolve();
    await release.promise;
    await route.fulfill({ status: 503 });
  }, { times: 1 });
  await refresh('unrelated');
  await refreshing.promise;
  await stillReading();
  release.resolve();
  await detail.getByText('Couldn’t load task details').waitFor();
  await stillReading();
  await page.route('**/api/tasks/1', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), body: 'Updated description.' } });
  }, { times: 1 });
  await refresh('updated');
  await detail.getByText('Updated description.').waitFor();
  assert.equal(await contents.evaluate(el => el.scrollTop), scroll);
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await reader.getByRole('button', { name: 'Copy Markdown' }).click();
  await settled(page);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), source);
  await copied.getByRole('button', { name: 'Dismiss notification' }).click();
  await copied.waitFor({ state: 'hidden' });
  await reader.getByRole('button', { name: 'Close', exact: true }).click();
  await settled(page);
  assert(await maximize.evaluate(el => el === document.activeElement));
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  await trigger.focus();
  await settled(page);
  await page.keyboard.press('Shift+Z');
  await reader.waitFor();
  await page.keyboard.press('Escape');
  await settled(page);
  assert(await trigger.evaluate(el => el === document.activeElement));
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  await trigger.click();
  await accept.click();
  const files = dialog.locator('[data-report-loss="changes"]');
  const commits = dialog.locator('[data-report-loss="commits"]');
  await files.getByText(/file-0\.txt/).waitFor();
  assert.match(await files.innerText(), /30 uncommitted changes[\s\S]*and 10 more/);
  assert.match(await commits.innerText(), /8 commits[\s\S]*Experimental result 7[\s\S]*and 3 more/);
  for (const label of ['Back', 'Discard and accept']) {
    const button = dialog.getByRole('button', { name: label, exact: true });
    assert(await button.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
        ![el, ...el.querySelectorAll('*')].some(part => part.scrollWidth > part.clientWidth &&
          getComputedStyle(part).textOverflow === 'ellipsis');
    }), label + ' must fit');
  }
  await dialog.getByRole('button', { name: 'Back' }).click();
  await settled(page);
  assert(existsSync(tree));
  await page.locator('[data-page-section="detail"]').focus();
  await page.keyboard.press('m');
  await dialog.getByRole('button', { name: 'Discard and accept' }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().tasks[0]?.accepted;
  });
  assert(!existsSync(tree));
  await detail.getByText(/5 of 5 steps done/).waitFor();
  await detail.getByRole('img', { name: /Task progress .*Accept report finished/ }).waitFor();
  await report.getByRole('heading', { name: 'Final report' }).waitFor();
  await detail.getByRole('button', { name: 'Delete', exact: true }).click();
  await dialog.getByText(/deletes the task and its report/i).waitFor();
  await dialog.getByRole('button', { name: 'Back' }).click();

  // After reporting, the fake chat matches “resolve questions” in the researcher's follow-up.
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = execFileSync(testBinary(),
    ['task', 'create', 'Compare ' + 'long-title-'.repeat(10), 'Check evidence.', '--repo', repo, '--report', '--interface=chat',
      '--implementer=claude', '--review=claude,fixer=implementer'],
    { encoding: 'utf8', env: { ...process.env, OODI_API_URL: process.env.OODI_TEST_BACKEND_URL } }).trim();
  await page.goto(`${OODI_TEST_URL}/needs-you/${id}`);
  const pending = page.locator(`[data-task-detail="${id}"]`);
  const row = page.locator(`[data-task-row="${id}"]`);
  const card = pending.locator('[data-chat-requests]');
  await pending.getByRole('button', { name: 'Accept', exact: true }).waitFor({ timeout: 60_000 });
  await card.getByText('Which color?').filter({ visible: true }).waitFor({ timeout: 10_000 });
  await row.getByText('Pending request').waitFor();
  await row.getByText('Which color?', { exact: true }).waitFor();
  await row.getByText('Ready to accept').waitFor();
  await pending.locator('[data-task-details]').getByText('Which color?', { exact: true }).waitFor();
  await pending.getByText(/Ready to accept/).first().waitFor();
  const deliver = pending.getByRole('button', { name: 'Accept', exact: true });
  const go = pending.getByRole('button', { name: 'Go to agent' });
  await go.click();
  await waitForAsync(page, () => !!document.activeElement?.closest('[data-chat-request]'));
  await card.getByRole('button', { name: 'Collapse request' }).click();
  await card.getByRole('button', { name: 'Expand request' }).waitFor();
  await go.click();
  await card.locator('[data-chat-request]:focus').waitFor();
  await card.getByRole('button', { name: 'Blue', exact: true }).waitFor();
  // Restoring the hidden chat must wait for the snapshot before choosing where to focus.
  for (const via of ['click', 'key']) {
    await pending.getByRole('button', { name: 'Show the terminal' }).click();
    await pending.locator('[data-pane-terminal]').waitFor();
    if (via === 'click') await go.click();
    else {
      await page.locator('[data-page-section="detail"]').focus();
      await page.keyboard.press('i');
    }
    await card.getByText('Which color?').filter({ visible: true }).waitFor();
    await settled(page);
    await card.locator('[data-chat-request]:focus').waitFor();
  }
  await deliver.click();
  await dialog.getByText(/Which color/).waitFor();
  await dialog.getByRole('button', { name: 'Back' }).click();
  await settled(page);
  assert(await card.isVisible());
  await page.locator('[data-page-section="detail"]').focus();
  await page.keyboard.press('m');
  await dialog.getByRole('button', { name: 'Accept anyway' }).waitFor();
  await page.keyboard.press('n');
  await dialog.waitFor({ state: 'hidden' });
  // Confirming the question still runs the ordinary, non-forced cleanup check.
  const endpoint = `**/api/tasks/${id}/action`;
  await page.route(endpoint, route => route.fulfill({
    status: 409, json: { error: 'Changes', reasons: [{ kind: 'changes', count: 1, files: ['work.txt'] }] },
  }), { times: 1 });
  await deliver.click();
  const accepting = page.waitForRequest(endpoint);
  await dialog.getByRole('button', { name: 'Accept anyway' }).click();
  assert.deepEqual((await accepting).postDataJSON(), { type: 'accept', force: false });
  await dialog.getByText('work.txt').waitFor();
  await dialog.getByRole('button', { name: 'Back' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await row.locator('button').first().focus();
  await page.keyboard.press('m');
  await dialog.getByText(/Which color/).waitFor();

  // Answer on a tablet while the desktop confirmation is still open.
  const tablet = await browser.newPage({ viewport: { width: 820, height: 1180 }, hasTouch: true,
    storageState: await page.context().storageState() });
  await tablet.goto(`${OODI_TEST_URL}/needs-you/${id}`);
  const small = tablet.locator(`[data-task-detail="${id}"]`);
  await small.locator('[data-chat-requests]').getByText('Which color?').filter({ visible: true }).waitFor();
  // A refusal for a request that has since resolved must still be reported.
  const held = Promise.withResolvers<void>();
  await tablet.route(endpoint, async route => {
    await held.promise;
    await route.fulfill({
      status: 409, json: { error: 'Uncommitted work remains', reasons: [{ kind: 'changes', count: 1, files: ['work.txt'] }] },
    });
  }, { times: 1 });
  await small.getByRole('button', { name: 'Accept', exact: true }).tap();
  const sent = tablet.waitForRequest(endpoint);
  await tablet.getByRole('alertdialog').getByRole('button', { name: 'Accept anyway' }).tap();
  await sent;
  await small.getByRole('button', { name: 'Go to agent' }).tap();
  const blue = small.getByRole('button', { name: 'Blue', exact: true });
  await waitForAsync(tablet, () => !!document.activeElement?.closest('[data-chat-request]'));
  assert(await blue.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
  }));
  await blue.tap();
  await small.getByText('You picked Blue.').first().waitFor();
  await dialog.waitFor({ state: 'hidden' });
  await row.getByText('Pending request').waitFor({ state: 'detached' });
  await go.waitFor({ state: 'detached' });
  await row.getByText('Ready to accept').waitFor();
  await small.getByRole('button', { name: 'Go to agent' }).waitFor({ state: 'detached' });
  held.resolve();
  await tablet.getByText(/Uncommitted work remains/).first().waitFor();
  assert.equal(await tablet.getByRole('alertdialog').count(), 0);
  await tablet.close();
  await deliver.click();
  await waitForAsync(page, async (id) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().tasks.find((task: { id: number }) => task.id === id)?.accepted;
  }, Number(id));

  // oodi accepts this report itself, once its reviews are done.
  await page.getByRole('button', { name: 'New task' }).first().click();
  await outcome.getByRole('radio', { name: 'Pull request', checked: true }).waitFor();
  const acceptance = form.getByRole('combobox', { name: 'Acceptance' });
  assert.equal(await acceptance.count(), 0, 'only reports are accepted');
  await outcome.getByRole('radio', { name: 'Report' }).click();
  await acceptance.getByText('I accept the report').waitFor();
  await acceptance.click();
  await page.getByRole('option', { name: 'Accept once the work is done' }).click();
  await outcome.getByRole('radio', { name: 'Pull request' }).click();
  await acceptance.waitFor({ state: 'detached' });
  await outcome.getByRole('radio', { name: 'Report' }).click();
  await acceptance.getByText('Accept once the work is done').waitFor();
  await page.setViewportSize({ width: 375, height: 720 });
  await settled(page);
  assert(await acceptance.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  await page.setViewportSize({ width: 1440, height: 900 });
  await settled(page);
  await form.getByRole('textbox', { name: 'Title' }).fill('Accepted by oodi');
  await form.getByRole('textbox', { name: 'Repository' }).fill(repo);
  await form.getByRole('button', { name: 'Create task' }).click();
  await form.waitFor({ state: 'hidden' });
  const last = Number(id) + 1;
  // Elsewhere, as the task's own page shows no toast. No reload, which could miss it.
  await page.locator('a[data-nav-page="epics"]').click();
  await page.waitForURL(/\/epics$/);
  const toast = page.locator('[data-toast-id]').filter({ hasText: `Task T${last} report was accepted: Accepted by oodi` });
  await toast.getByRole('button', { name: 'View task' }).click({ timeout: 60_000 });
  await page.waitForURL(new RegExp(`/tasks/${last}$`));
  const accepted = page.locator(`[data-task-detail="${last}"]`);
  const folded = accepted.locator('[data-task-markdown]');
  await folded.getByRole('button', { name: 'Report', exact: true, expanded: false }).waitFor();
  assert.equal(await folded.getByRole('heading').count(), 0);
  await accepted.getByText('Automatic, once the work is done').waitFor();
  await page.locator(`[data-task-group="finished"] [data-task-row="${last}"]`).waitFor();
} finally {
  await browser.close();
  rmSync(repo, { recursive: true, force: true });
}
