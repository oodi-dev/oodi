// browser-test-stack: team
/**
 * Team mode: what oodi runs for a member outside panes runs in their home.
 * Plan limits come from each member's own CLI logins, and Git mode's push
 * and worktree list run with the asking member's `HOME`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchBrowser, poll, signInAs, step, teamMembers } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const { Ada, Bob } = teamMembers();
const scratch = mkdtempSync(path.join(tmpdir(), 'oodi-team-work-'));

const homeOf = (page: Page) =>
  page.evaluate(() =>
    fetch('/api/team/account', { cache: 'no-store' })
      .then((r) => r.json())
      .then((account) => account.home as string),
  );

type Limits = { agent: string; plan: string | null }[];
const limitsOf = (page: Page) =>
  page.evaluate(() => fetch('/api/agent-limits', { cache: 'no-store' }).then((r) => r.json())) as Promise<Limits>;

const browser = await launchBrowser();
try {
  const ada = await signInAs(browser, url, Ada);
  const bob = await signInAs(browser, url, Bob);
  const adaHome = await homeOf(ada);
  const bobHome = await homeOf(bob);
  assert.notEqual(adaHome, bobHome);

  await step("each member gets their own logins' plan limits", async () => {
    // The fake claude answers only in a home with this file, named after it.
    for (const home of [adaHome, bobHome]) writeFileSync(path.join(home, '.fake-limits'), '');
    const plan = (limits: Limits) => limits.find((agent) => agent.agent === 'Claude Code')?.plan;
    // A first read is waited for.
    assert.equal(plan(await limitsOf(ada)), path.basename(adaHome));
    assert.equal(plan(await limitsOf(bob)), path.basename(bobHome));
    // The access token runs them as the server, whose home has no logins here.
    const server = (await (
      await fetch(`${url}/api/agent-limits`, { headers: { Authorization: `Bearer ${token}` } })
    ).json()) as Limits;
    assert.equal(plan(server), undefined);
    // The Usage tab shows Bob his.
    await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn('/agents/usage');
    });
    const card = bob.locator('[data-agent-limit-agent="Claude Code"]');
    await card.waitFor();
    assert((await card.innerText()).includes(path.basename(bobHome)));
  });

  await step("a Git mode push from Bob's tab runs in his home", async () => {
    const remote = path.join(scratch, 'remote.git');
    const repo = path.join(scratch, 'repo');
    const pushed = path.join(scratch, 'pushed-home');
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=oodi', '-c', 'user.email=oodi@example.invalid', ...args], { cwd, env });
    git(scratch, 'init', '--bare', '--initial-branch=main', remote);
    git(scratch, 'init', '--initial-branch=main', repo);
    writeFileSync(path.join(repo, 'README'), 'one\n');
    git(repo, 'add', 'README');
    git(repo, 'commit', '-m', 'Initial');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '--set-upstream', 'origin', 'main');
    writeFileSync(path.join(repo, 'README'), 'two\n');
    git(repo, 'commit', '-am', 'Second');
    const hook = path.join(repo, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, `#!/bin/sh\nprintf %s "$HOME" > '${pushed}'\n`);
    chmodSync(hook, 0o755);

    const pane = await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return (useStore.getState().allSessions as { windows: { panes: { id: string }[] }[] }[])[0].windows[0].panes[0]
        .id;
    });
    await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn('/');
    });
    await bob.evaluate(
      async ({ pane, repo }) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().setFileBrowserOpen(true, repo, pane, 'git');
      },
      { pane, repo },
    );
    await bob.getByText('main', { exact: true }).first().waitFor();
    await bob
      .getByRole('button', { name: 'Close file browser' })
      .evaluate((button) => (button.closest('[tabindex="-1"]') as HTMLElement).focus());
    await bob.keyboard.press('P');
    const push = bob.getByRole('dialog', { name: 'Push', exact: true });
    await push.getByText('To upstream', { exact: true }).waitFor();
    await bob.keyboard.press('u');
    await poll(() => existsSync(pushed), { timeout: 20_000 });
    assert.equal(readFileSync(pushed, 'utf8'), bobHome);
    // And it went through, as Bob.
    await poll(() => git(remote, 'rev-parse', 'main').toString() === git(repo, 'rev-parse', 'HEAD').toString(), {
      timeout: 20_000,
    });
    // The actions disappear while the push dialog still captures keys.
    await push.waitFor({ state: 'detached' });
  });

  await step("Bob's worktree picker lists worktrees with Git in his home", async () => {
    // A `git` only his PATH has, first in it, logging where it runs.
    const log = path.join(scratch, 'git-calls');
    const realGit = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
    const bin = path.join(bobHome, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      path.join(bin, 'git'),
      `#!/bin/sh\nprintf '%s %s\\n' "$HOME" "$*" >> '${log}'\nexec '${realGit}' "$@"\n`,
    );
    chmodSync(path.join(bin, 'git'), 0o755);
    await bob
      .getByRole('button', { name: 'Close file browser' })
      .evaluate((button) => (button.closest('[tabindex="-1"]') as HTMLElement).focus());
    await bob.keyboard.press('%');
    const list = bob
      .getByRole('dialog', { name: 'Worktrees', exact: true })
      .getByRole('list', { name: 'Worktrees', exact: true });
    await list.getByText('main', { exact: true }).waitFor();
    const calls = readFileSync(log, 'utf8');
    assert(calls.includes(`${bobHome} `) && calls.includes('worktree list'), calls);
    await bob.keyboard.press('Escape');
  });
} finally {
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
}
