// browser-test-stack: team
/**
 * Team mode: what oodi runs for a member outside panes runs in their home.
 * Plan limits come from each member's own CLI logins, and Git mode's push
 * and worktree list run with the asking member's `HOME`.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchBrowser, mcpClient, poll, signInAs, step, teamMembers, testBinary } from './browser-test-utils';
import type { AgentLimits } from './src/generated/protocol';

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

const limitsOf = (page: Page): Promise<AgentLimits[]> =>
  page.evaluate(() => fetch('/api/agent-limits', { cache: 'no-store' }).then((r) => r.json()));

/** Run the CLI with the member's pane token. */
async function paneLimits(page: Page, home: string) {
  const [session] = await (await page.request.get(`${url}/api/sessions`)).json();
  const window = await page.request.post(`${url}/api/sessions/${session.id}/windows`, {
    data: { select: false, command: { shell: '"$OODI_BIN" agent-limits > "$HOME/limits.json"' } },
  });
  assert(window.ok(), await window.text());
  const { pane_id } = await window.json();
  const exit = await page.request.get(`${url}/api/panes/${pane_id}/exit?timeout_ms=20000`);
  assert(exit.ok(), await exit.text());
  assert.equal((await exit.json()).status, 0);
  return JSON.parse(readFileSync(path.join(home, 'limits.json'), 'utf8'));
}

const browser = await launchBrowser();
try {
  // Hold the first sidebar reads until the fake logins exist.
  const ready = Promise.withResolvers<void>();
  const prepare = (page: Page) =>
    page.route('**/api/agent-limits?sidebar=true', async (route) => {
      await ready.promise;
      await route.continue();
    });
  const ada = await signInAs(browser, url, Ada, prepare);
  const bob = await signInAs(browser, url, Bob, prepare);
  const adaHome = await homeOf(ada);
  const bobHome = await homeOf(bob);
  assert.notEqual(adaHome, bobHome);

  await step("REST, CLI and MCP share the caller's plan limits", async () => {
    // The fake claude answers only in a home with this file, named after it.
    for (const home of [adaHome, bobHome]) writeFileSync(path.join(home, '.fake-limits'), '');
    writeFileSync(
      path.join(bobHome, '.fake-codex-limits'),
      JSON.stringify({
        planType: 'pro',
        primary: { windowDurationMins: 300, usedPercent: 100, resetsAt: 1900000000 },
        secondary: { windowDurationMins: 10080, usedPercent: 83.5, resetsAt: 1900100000 },
      }),
    );
    ready.resolve();
    const auth = { Authorization: `Bearer ${token}` };
    const mcp = await mcpClient(url, auth);
    const tool = (await mcp.list()).find((t: { name: string }) => t.name === 'agent_limits');
    assert.equal(tool?.annotations?.readOnlyHint, true);
    // One MCP session, a different caller on each request.
    for (const [page, home] of [
      [ada, adaHome],
      [bob, bobHome],
    ] as const) {
      const cookie = (await page.context().cookies()).find((c) => c.name === '__Host-oodi_member');
      assert(cookie);
      // Both callers wait for the first read, then REST sees the same sample.
      const [fromMcp, fromCli] = await Promise.all([
        mcp.call('agent_limits', {}, { Cookie: `${cookie.name}=${cookie.value}` }),
        paneLimits(page, home),
      ]);
      const limits = await limitsOf(page);
      const sidebar = page.getByRole('group', { name: 'Plan limits' });
      await sidebar.getByRole('link', { name: /Claude Code/ }).waitFor();
      assert.equal(await sidebar.getByRole('link').count(), limits.length);
      assert.deepEqual(fromMcp, limits);
      assert.deepEqual(fromCli, limits);
      assert.equal(limits.length, page === bob ? 2 : 1);
      assert.equal(limits[0].agent, 'Claude Code');
      assert.equal(limits[0].plan, path.basename(home));
      assert.deepEqual(limits[0].limits, [
        { type: 'session', label: 'Current session', percent: 10, severity: 'normal', resets_at: null },
      ]);
      if (page === bob) {
        assert.equal(limits[1].agent, 'Codex');
        assert.equal(limits[1].plan, 'pro');
        assert.deepEqual(limits[1].limits, [
          { type: 'session', label: '5-hour', percent: 100, severity: 'critical', resets_at: 1900000000 },
          { type: 'weekly', label: 'Weekly', percent: 83.5, severity: 'warning', resets_at: 1900100000 },
        ]);
      }
      assert(limits.every((row) => row.updated_at > 0 && row.refreshing === false));
    }
    // The server has no logins. No readings is a successful empty array.
    assert.deepEqual(await (await fetch(`${url}/api/agent-limits`, { headers: auth })).json(), []);
    assert.deepEqual(await mcp.call('agent_limits', {}), []);
    await assert.rejects(mcp.call('agent_limits', {}, {}), /mcp: 401/);
  });

  await step('the CLI distinguishes no readings from failed authentication', () => {
    const cli = (token: string) =>
      spawnSync(testBinary(), ['agent-limits'], {
        // Not as the pane running the tests.
        env: {
          ...process.env,
          OODI_PANE_ID: '',
          OODI_API_URL: process.env.OODI_TEST_BACKEND_URL ?? url,
          OODI_AUTH_TOKEN: token,
        },
        encoding: 'utf8',
      });
    const empty = cli(token);
    assert.equal(empty.status, 0);
    assert.deepEqual(JSON.parse(empty.stdout), []);
    const denied = cli('invalid');
    assert.equal(denied.status, 1);
    assert.equal(denied.stdout, '');
  });

  await step("the Usage tab shows Bob's readings", async () => {
    await bob.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn('/usage');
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
    let home: string | undefined;
    await poll(
      () => {
        home = existsSync(pushed) ? readFileSync(pushed, 'utf8') : undefined;
        return home === bobHome;
      },
      { timeout: 20_000, message: () => `pre-push HOME: expected ${bobHome}, got ${JSON.stringify(home)}` },
    );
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
