// browser-test-stack: team
// browser-test-stack: restarts
/**
 * Automation paused after `oodi restore`: everyone sees the banner, starting a
 * task says why it's refused, and only an admin can resume. Then a task whose
 * worktree was gone goes on once it's back and retried.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchBrowser, poll, signInAs, step, teamMembers } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const backend = process.env.OODI_TEST_BACKEND_URL ?? url;
const token = process.env.OODI_AUTH_TOKEN;
const configHome = process.env.OODI_TEST_CONFIG_HOME;
const agents = process.env.OODI_TEST_AGENTS;
assert(token && configHome && agents, 'run through browser-test-stack.ts');
const { Ada, Bob } = teamMembers();

const headers = { Authorization: `Bearer ${token}` };
const paused = async () => {
  const response = await fetch(`${backend}/api/server/automation`, { headers }).catch(() => undefined);
  return response?.ok ? ((await response.json()) as { paused: object | null }).paused !== null : undefined;
};
const title = (page: Page) => page.getByText('Automation is paused', { exact: true });
const resume = (page: Page) => page.getByRole('button', { name: 'Resume', exact: true });

type Task = { phase: string; attention: { reason: string } | null; workspace: number | null };
const api = async <T>(route: string, body?: object) => {
  const response = await fetch(`${backend}/api/${route}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  assert(response.ok, `${route}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
};

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-automation-paused-')));
const repo = path.join(parent, 'repo');
const away = path.join(parent, 'away');
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });

const browser = await launchBrowser();
try {
  const { task, worktree } = await step('a task works in its worktree', async () => {
    mkdirSync(repo);
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'Initial');
    // Its agent works until the server stops.
    mkdirSync(agents, { recursive: true });
    writeFileSync(path.join(agents, 'hold-implementer'), '');
    const { id } = await api<{ id: number }>('tasks', {
      title: 'Say hello',
      repo,
      implementer: { cli: 'claude' },
      stages: [],
      outcome: { type: 'pull_request', merge: 'manual' },
      interface: 'tui',
    });
    // Running precedes the shell spawn. Moving its cwd then can fail the launch.
    await poll(
      async () =>
        (await api<Task>(`tasks/${id}`)).phase === 'running' &&
        readdirSync(agents).some((file) => /^claude-\d+\.args$/.test(file)),
      { timeout: 30_000, message: 'the task never launched its implementer' },
    );
    const listed = git('worktree', 'list', '--porcelain').match(/^worktree .*$/gm)!;
    return { task: id, worktree: listed.at(-1)!.slice('worktree '.length) };
  });
  assert.notEqual(worktree, repo);

  await step('a server whose state was restored starts paused', async () => {
    const state = path.join(path.dirname(configHome), 'state', 'oodi');
    const backup = Date.UTC(2026, 0, 2, 12) / 1000;
    writeFileSync(path.join(state, 'state.paused'), JSON.stringify({ restored_at: backup + 60, backup_at: backup }));
    const stopped = await fetch(`${backend}/api/server/shutdown`, { method: 'POST', headers });
    assert(stopped.ok, await stopped.text());
    renameSync(worktree, away);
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

  await step("a task whose worktree is gone is retried once it's back", async () => {
    await ada.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(`/tasks/${id}`);
    }, task);
    const detail = ada.locator(`[data-task-detail="${task}"]`);
    const retry = detail.getByRole('button', { name: 'Retry', exact: true });
    const changes = detail.getByRole('button', { name: 'View changes', exact: true });
    await detail.getByText(/Its worktree .* is gone/).first().waitFor();
    assert.equal(await changes.count(), 0);
    await retry.click();
    // Refused, as it's still gone.
    await ada.locator('[data-toast-id]').getByText(/Its worktree .* is gone/).first().waitFor();
    assert.equal((await api<Task>(`tasks/${task}`)).attention?.reason, 'missing');
    renameSync(away, worktree);
    // Keep Retry reachable beside the notification when scrolled to the agent.
    await retry.evaluate((button) => button.scrollIntoView({ block: 'start' }));
    await retry.click();
    await retry.waitFor({ state: 'hidden' });
    await changes.waitFor();
    rmSync(path.join(agents, 'hold-implementer'));
    await poll(async () => (await api<Task>(`tasks/${task}`)).phase === 'ready' || undefined, { timeout: 60_000 });
  });
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
