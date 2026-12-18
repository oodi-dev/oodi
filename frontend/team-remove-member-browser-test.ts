// browser-test-stack: team
/**
 * Removing a member: Ada removes Bob from Settings → Members, whose
 * confirmation says what it affects. His task passes to her, his pane
 * closes, and his home moves to `<homes>/.archived/bob-<date>`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { command, launchBrowser, poll, signInAs, step, teamMembers } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const configHome = process.env.OODI_TEST_CONFIG_HOME;
assert(configHome, 'run through browser-test-stack.ts');
const homes = path.join(path.dirname(configHome), 'homes');
const { Ada, Bob } = teamMembers();

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-team-remove-')));
const repo = path.join(parent, 'hello');
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
writeFileSync(path.join(repo, 'README.md'), '# Hello\n');
git('add', '.');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Initial');

type Pane = { id: string; owner?: string };
const panes = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return (
      useStore.getState().allSessions as { windows: { panes: { id: string; owner?: string }[] }[] }[]
    ).flatMap((s) => s.windows.flatMap((w) => w.panes.map(({ id, owner }) => ({ id, owner }))));
  }) as Promise<Pane[]>;
const me = (page: Page) =>
  page.evaluate(() => fetch('/api/team/me', { cache: 'no-store' }).then((r) => r.json())) as Promise<{ id: string }>;

const browser = await launchBrowser();
try {
  const bob = await signInAs(browser, url, Bob);
  const ada = await signInAs(browser, url, Ada);
  const [{ id: bobId }, { id: adaId }] = [await me(bob), await me(ada)];

  const task = await step('Bob has a task, a pane, and a home', async () => {
    const response = await bob.request.post(`${url}/api/tasks`, {
      data: { title: 'Say hello', repo, implementer: { cli: 'claude' }, stages: [], outcome: { type: 'pull_request', merge: 'manual' }, draft: true },
    });
    assert(response.ok(), await response.text());
    const { id } = (await response.json()) as { id: number };
    const sessionId = await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return (useStore.getState().allSessions as { id: string }[])[0].id;
    });
    await command(bob, { type: 'create_window', session_id: sessionId });
    await poll(async () => (await panes(ada)).some((p) => p.owner === bobId), { timeout: 10_000 });
    assert(existsSync(path.join(homes, 'bob')));
    return id;
  });

  await step('Ada removes him; the confirmation says what that affects', async () => {
    await ada.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const dialog = ada.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('tab', { name: 'Members', exact: true }).click();
    // Until its preview arrives, nothing removes him; a failed one retries.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let fail = true;
    await ada.route('**/api/team/members/*/removal', async (route) => {
      await held;
      if (fail) await route.fulfill({ status: 500, contentType: 'text/plain', body: 'Nope' });
      else await route.continue();
    });
    await dialog.getByRole('button', { name: 'Manage Bob' }).click();
    await ada.getByRole('menuitem', { name: 'Remove' }).click();
    const confirm = ada.getByRole('alertdialog');
    await confirm.getByText('Checking what they own…', { exact: false }).waitFor();
    await confirm.locator('button').last().click({ force: true });
    release();
    await confirm.getByText('Couldn’t check what they own: Nope', { exact: false }).waitFor();
    assert(existsSync(path.join(homes, 'bob')));
    assert.equal(await dialog.locator('[data-member="Bob"]').count(), 1);
    fail = false;
    await confirm.getByRole('button', { name: 'Try again' }).click();
    await confirm
      .getByText(
        'Their 1 pane closes, running task steps included. Their 1 task passes to you. Their home is archived, not deleted.',
        { exact: false },
      )
      .waitFor();
    await confirm.getByRole('button', { name: 'Remove' }).click();
    await dialog.locator('[data-member="Bob"]').waitFor({ state: 'detached' });
  });

  await step('his task is now Ada’s, his pane is gone, his home archived', async () => {
    const detail = (await (await ada.request.get(`${url}/api/tasks/${task}`)).json()) as { owner: string | null };
    assert.equal(detail.owner, adaId);
    await poll(async () => !(await panes(ada)).some((p) => p.owner === bobId), {
      timeout: 10_000,
      message: 'his pane is still open',
    });
    assert(!existsSync(path.join(homes, 'bob')));
    const archived = readdirSync(path.join(homes, '.archived'));
    assert.equal(archived.length, 1, archived.join(','));
    assert.match(archived[0], /^bob-\d{4}-\d{2}-\d{2}$/);
    assert(existsSync(path.join(homes, '.archived', archived[0], '.skel-marker')));
  });
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
