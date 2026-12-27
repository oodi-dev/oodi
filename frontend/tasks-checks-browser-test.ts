/** Run with `bun browser-test-stack.ts tasks-checks-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { expectActionKeys, expectPageHints, launchBrowser, poll, pressKey, settled, testBinary, waitForAsync, writeConfig } from './browser-test-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const backend = process.env.OODI_TEST_BACKEND_URL ?? url;
const token = process.env.OODI_AUTH_TOKEN;
const agents = process.env.OODI_TEST_AGENTS;
const gh = process.env.OODI_TEST_GH;
assert(token, 'OODI_AUTH_TOKEN is required');
assert(agents && gh, 'OODI_TEST_AGENTS and OODI_TEST_GH are required (run through browser-test-stack.ts)');

// A repository whose origin is on GitHub, rewritten to a local bare repository,
// so oodi opens pull requests with the fake `gh`, which fails the checks until
// a commit adds ci-fixed.txt.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-task-checks-test-')));
const origin = path.join(parent, 'hello-ci.git');
const originUrl = 'https://github.com/test/hello-ci.git';
const repo = path.join(parent, 'hello-ci');
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
mkdirSync(origin, { recursive: true });
git(origin, 'init', '-q', '--bare', '-b', 'main');
mkdirSync(repo);
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.name', 'Test');
git(repo, 'config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Hello\n');
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'Initial');
git(repo, 'remote', 'add', 'origin', originUrl);
git(repo, 'config', `url.${origin}.insteadOf`, originUrl);
git(repo, 'push', '-q', 'origin', 'main');
mkdirSync(path.join(gh, 'pr'), { recursive: true });
mkdirSync(agents, { recursive: true });

type Task = {
  id: number;
  phase: string;
  implementer_pane: string | null;
  attention: { reason: string; message: string | null } | null;
  steps: { kind: string; head: string | null; launched: boolean }[];
  pr: { checks: string | null } | null;
  check_rounds: { after: number; state: string; done: number }[];
  /** Its workspace's. */
  worktree: string | null;
  outcome: { merge: 'auto' | 'auto_unchecked' | 'manual' };
  merge_requested_at: number | null;
  marked_ready: boolean | null;
};
const taskOf = (page: Page, id: number) =>
  page.evaluate(async (id) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { tasks, workspaces } = useStore.getState();
    const task = tasks.find((task: { id: number }) => task.id === id);
    if (!task) return null;
    const workspace = workspaces.find((w: { id: number }) => w.id === task.workspace);
    return { ...task, worktree: workspace?.worktree ?? null } as Task;
  }, id);

// Agents run in terminals here; chats are the default.
const configHome = process.env.OODI_TEST_CONFIG_HOME;
assert(configHome, 'OODI_TEST_CONFIG_HOME is required');
mkdirSync(path.join(configHome, 'oodi'), { recursive: true });
writeConfig('[tasks]\ninterface = "tui"\n');

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
try {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Notifications' titles, as the server sent them.
  const notified: string[] = [];
  page.on('websocket', (socket) => {
    if (!socket.url().includes('/ws/control')) return;
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('"notification"')) return;
      const msg = JSON.parse(payload);
      if (msg.type === 'notification') notified.push(msg.title);
    });
  });
  const notifiedOf = (prefix: string) => notified.filter((title) => title.startsWith(prefix)).length;
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    if (useStore.getState().config?.task_interface !== 'tui') return false;
    const state = useStore.getState();
    if (state.allSessions.length === 0) return false;
    state.navigateFn('/tasks');
    return true;
  });

  const create = async (title: string, merge: 'Merge once checks pass' | 'Merge without waiting for checks' | 'I merge the pull request') => {
    await page.getByRole('button', { name: 'New task' }).first().click();
    const form = page.getByRole('dialog', { name: 'New task' });
    await form.getByRole('textbox', { name: 'Title' }).fill(title);
    await form.getByRole('textbox', { name: 'Repository' }).fill(repo);
    const remove = form.getByRole('button', { name: 'Remove stage 1' });
    if (await remove.isVisible()) await remove.click();
    await form.getByRole('combobox', { name: 'Merging' }).click();
    await page.getByRole('option', { name: merge }).click();
    await form.getByRole('button', { name: 'Create task' }).click();
    await form.waitFor({ state: 'hidden' });
  };

  const waitForTask = async (id: number, check: (task: Task) => boolean) => {
    let last: Task | null = null;
    return (await poll(
      async () => {
        last = await taskOf(page, id);
        return last && check(last) ? last : undefined;
      },
      { timeout: 30_000, interval: 100, message: `task T${id} never got there` },
    ).catch((error) => {
      throw new Error(`${error.message}: ${JSON.stringify(last)}`);
    })) as Task;
  };

  // While checks run, the task is among those running checks, and its steps
  // say how far they got.
  writeFileSync(path.join(gh, 'pr', 'queue'), '');
  writeFileSync(path.join(gh, 'pr', 'pending'), '');
  await create('Say hello', 'Merge once checks pass');
  const checking = await waitForTask(1, (task) => task.check_rounds[0]?.state === 'running');
  await page.locator('[data-task-group="checks"] [data-task-row="1"]').waitFor();
  const detail = page.locator('[data-task-detail="1"]');
  const checks = detail.locator('[data-task-step="checks"]');
  await checks.getByText(/^1 of 2 done/).waitFor();
  await detail.getByText('Checks running: 1 of 2 done').first().waitFor();
  await detail.getByText(/1 of 3 steps done/).waitFor();
  await detail.getByRole('img', { name: /Task progress .*Checks running, Merge remaining/ }).waitFor();
  await detail
    .locator('[data-task-step="merge"]')
    .getByText(/^Automatic, once checks pass/)
    .waitFor();
  // The implementer's model, as its telemetry reported it.
  await detail
    .locator('[data-task-step="implement"]')
    .getByText(/^Claude Code · fake-opus-1/)
    .waitFor();

  // A follow-up after reporting needs an answer even while checks run without task attention.
  assert.equal(checking.attention, null);
  assert(checking.implementer_pane);
  const status = `${backend}/api/panes/${checking.implementer_pane}/agent-status`;
  const reportStatus = async (state: string, message?: string) => {
    const response = await page.request.post(status, {
      headers: { Authorization: `Bearer ${token}` },
      data: { state, agent: 'claude', message },
    });
    assert(response.ok());
  };
  await reportStatus('blocked', 'Which test should I run?');
  await page.locator('a[data-nav-page="needs-you"][aria-label="Needs you, 1"]').click();
  const asking = page.locator('[data-task-group="checks"] [data-task-row="1"]');
  await asking.getByText('Pending request').waitFor();
  assert.equal(await page.locator('[data-blocked-agent]').count(), 0);
  await asking.click();
  await page.waitForURL(/\/needs-you\/1$/);
  await detail.getByRole('button', { name: 'Go to agent' }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await detail.getByRole('button', { name: 'Needs you', exact: true }).waitFor();
  await page.locator('[data-pages-view]').focus();
  await settled(page);
  await expectPageHints(page, ['esc: needs you'], ['esc: all tasks']);
  await pressKey(page, 'Escape');
  await page.waitForURL(/\/needs-you$/);
  await asking.click();
  await page.waitForURL(/\/needs-you\/1$/);
  await reportStatus('done');
  await page.waitForURL(/\/needs-you$/);
  await page.getByRole('heading', { name: 'Nothing needs you' }).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('a[data-nav-page="needs-you"][aria-label="Needs you, 0"]').waitFor();
  await page.locator('a[data-nav-page="tasks"]').click();
  await checks.getByText(/^1 of 2 done/).waitFor();

  // Failed checks go to the implementer, whose fix passes them. The merge only
  // queues the pull request, so the task waits for GitHub to merge it.
  writeFileSync(path.join(gh, 'pr', 'workflow'), '');
  rmSync(path.join(gh, 'pr', 'pending'));
  await waitForTask(
    1,
    (task) =>
      task.attention?.reason === 'checks_blocked' &&
      task.pr?.checks === 'pending' &&
      task.check_rounds.at(-1)?.done === 2,
  );
  await checks
    .last()
    .getByText(/^2 done · Checks pending/)
    .waitFor();
  await detail.getByText('Checks held up on the pull request').waitFor();
  await detail.getByText(/GitHub Actions needs approval for CI/).waitFor();
  rmSync(path.join(gh, 'pr', 'workflow'));
  const queued = await waitForTask(1, (task) => task.merge_requested_at != null);
  assert.equal(queued.phase, 'ready');
  assert.equal(queued.attention, null);
  assert.deepEqual(
    queued.steps.map((s) => s.kind),
    ['implement', 'fix_checks'],
  );
  await detail.getByText('Merging', { exact: false }).first().waitFor();
  await detail.locator('[data-task-step="fix_checks"]').getByText('Fix checks', { exact: true }).waitFor();
  await detail.getByText(/4 of 5 steps done/).waitFor();
  await detail.getByText('Fixed the build.').waitFor();
  await page.locator('[data-task-group="merging"] [data-task-row="1"]').waitFor();
  // The failed round, with what failed, the fix, then the round that passed.
  assert.deepEqual(
    queued.check_rounds.map((round) => [round.after, round.state]),
    [
      [1, 'failed'],
      [2, 'passed'],
    ],
  );
  const steps = detail.locator('[data-task-stage="merge"] [data-task-step]');
  await checks
    .nth(1)
    .getByText(/^2 passed/)
    .waitFor();
  assert.deepEqual(await steps.evaluateAll((els) => els.map((el) => el.getAttribute('data-task-step'))), [
    'checks',
    'fix_checks',
    'checks',
    'merge',
  ]);
  await checks
    .first()
    .getByText(/^1 of 2 failed/)
    .waitFor();
  await checks.first().getByRole('link', { name: 'CI / test' }).waitFor();
  await detail
    .locator('[data-task-step="merge"]')
    .getByText(/^Requested · GitHub merges it once it can/)
    .waitFor();
  const calls = readFileSync(path.join(gh, 'log'), 'utf8');
  // The repository from origin's URL, then the pull request by URL, merged at the checked commit.
  assert.match(calls, /^pr create --repo github\.com\/test\/hello-ci --draft --head 1-hello --base main /m);
  assert.match(calls, /^pr ready https:\/\/github\.com\/test\/repo\/pull\/7$/m);
  const fixHead = queued.steps[1].head;
  assert(fixHead);
  assert(calls.includes(`pr merge https://github.com/test/repo/pull/7 --squash --match-head-commit ${fixHead}\n`));

  // Dropped by the queue: the user hears of it, and Retry asks again.
  rmSync(path.join(gh, 'pr', 'queued'));
  const dropped = await waitForTask(1, (task) => task.attention?.reason === 'error');
  assert.match(dropped.attention!.message!, /GitHub dropped the merge/);
  assert.equal(dropped.merge_requested_at, null);
  await detail.getByRole('button', { name: 'Retry' }).click();
  await waitForTask(1, (task) => task.merge_requested_at != null);
  const mergeTime = detail.locator('[data-task-step="merge"] [data-task-time]');
  await mergeTime.waitFor();
  const queuedTime = await mergeTime.textContent();
  await waitForAsync(
    page,
    (previous) => {
      const current = document.querySelector('[data-task-detail="1"] [data-task-step="merge"] [data-task-time]');
      return current != null && current.textContent !== previous;
    },
    queuedTime,
  );

  // Merged on GitHub, but the worktree has the user's edit: it waits for them.
  const worktree = queued.worktree!;
  writeFileSync(path.join(worktree, 'notes.txt'), 'mine\n');
  writeFileSync(path.join(gh, 'pr', 'state'), 'MERGED\n');
  const stuck = await waitForTask(1, (task) => task.attention?.reason === 'error');
  assert.equal(stuck.phase, 'merged');
  assert.match(stuck.attention!.message!, /uncommitted changes/);
  assert.equal(readFileSync(path.join(worktree, 'notes.txt'), 'utf8'), 'mine\n', 'the edit is kept');
  const mergeStep = detail.locator('[data-task-step="merge"]');
  await mergeStep.getByText('Merged · cleanup blocked').waitFor();
  await detail.getByText(/5 of 5 steps done/).waitFor();
  const done = mergeStep.getByRole('img', { name: 'Done', exact: true });
  await done.waitFor();
  assert.equal(await done.getAttribute('data-state-shape'), 'done');
  assert.equal(await mergeStep.getAttribute('aria-current'), null);
  await detail.locator('[data-status="error"]').getByText(/uncommitted changes/).waitFor();
  await detail.getByText(worktree, { exact: true }).waitFor();
  await mergeTime.waitFor();
  const mergedTime = await mergeTime.textContent();
  assert.match(mergedTime ?? '', /^\d+(s|m \d+s)$/);
  rmSync(path.join(worktree, 'notes.txt'));
  await detail.getByRole('button', { name: 'Retry' }).click();
  await waitForTask(1, (task) => task.phase === 'done');
  assert.equal(git(origin, 'branch', '--list', '1-hello'), '', 'the merged branch is deleted');
  await detail.locator('[data-task-step="merge"]').getByText('Merged', { exact: true }).waitFor();
  assert.equal(await mergeTime.textContent(), mergedTime, 'cleanup keeps the completed merge duration');
  // The merge queue stays on the timeline once merged.
  await detail.locator('[data-task-timeline="1"] [data-timeline-track] [data-timeline-segment="merge"]').waitFor();
  assert.notEqual((await taskOf(page, 1))!.merge_requested_at, null);
  rmSync(path.join(gh, 'pr', 'queue'));

  // A fix that changes nothing leaves the failure to the user, who can ask again.
  writeFileSync(path.join(agents, 'flaky'), '');
  await create('Say hello again', 'I merge the pull request');
  await page.locator('[data-task-group="attention"] [data-task-row="2"]').click();
  const second = page.locator('[data-task-detail="2"]');
  await second
    .getByText(/changed nothing: The failure is flaky\./)
    .first()
    .waitFor({ timeout: 30_000 });
  const task = (await taskOf(page, 2))!;
  assert.equal(task.attention?.reason, 'checks_failed');
  assert.equal(task.phase, 'ready');
  const failedCheck = second.getByRole('link', { name: 'CI / test' }).first();
  assert.equal(await failedCheck.getAttribute('href'), 'https://github.com/test/repo/actions/runs/1');
  // By keys: the filter finds it, Enter opens its detail, and C asks the implementer to fix them.
  const press = (key: string) => pressKey(page, key);
  await page.locator('[data-pages-view]').focus();
  await press('/');
  await page.keyboard.type('Say hello again');
  await settled(page);
  await press('ArrowDown');
  await press('Enter');
  await page.waitForURL(/\/tasks\/2$/);
  assert(
    await page.evaluate(() => !!document.activeElement?.matches('[data-page-section="detail"]')),
    'Enter focuses the detail',
  );
  const hintLabels = await page
    .locator('[data-pages-view] [data-page-hints] button')
    .evaluateAll((keys) => keys.map((key) => key.getAttribute('aria-label') ?? ''));
  assert(hintLabels.includes('C: fix checks'), hintLabels.join(', '));
  assert((await expectActionKeys(page)).includes('task-fix-checks'));
  await press('C');
  await waitForTask(
    2,
    (task) => task.phase === 'ready' && !!task.attention && task.steps.filter((s) => s.kind === 'fix_checks').length === 2,
  );
  await settled(page);
  await expectActionKeys(page);
  // esc from the detail clears the filter.
  await press('Escape');
  assert.equal(await page.getByRole('searchbox', { name: 'Filter tasks' }).first().inputValue(), '');

  // A closed pull request can't be fixed or merged.
  await second.getByRole('button', { name: 'Merge', exact: true }).waitFor();
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const tasks = useStore
      .getState()
      .tasks.map((t: { id: number; pr: object | null }) =>
        t.id === 2 ? { ...t, pr: { ...t.pr, status: 'closed' } } : t,
      );
    useStore.setState({ tasks });
  });
  await second.getByRole('button', { name: 'Merge', exact: true }).waitFor({ state: 'detached' });
  assert.equal(await second.getByRole('button', { name: 'Fix checks', exact: true }).count(), 0);
  // The fake serves one pull request, which task T3 takes over.
  const action = async (id: number, body: object) => {
    const result = await fetch(`${backend}/api/tasks/${id}/action`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert(result.ok, await result.text());
  };
  await action(2, { type: 'cancel' });
  rmSync(path.join(agents, 'flaky'));

  // The base moved on: GitHub finds the conflict only when asked to merge, and
  // the implementer merges the base in.
  writeFileSync(path.join(repo, 'ci-fixed.txt'), 'Passes.\n');
  git(repo, 'add', 'ci-fixed.txt');
  git(repo, 'commit', '-qm', 'Pass the checks');
  git(repo, 'push', '-q', 'origin', 'main');
  writeFileSync(path.join(gh, 'pr', 'conflict'), '');
  writeFileSync(path.join(gh, 'pr', 'unknown'), '');
  const logged = readFileSync(path.join(gh, 'log'), 'utf8').length;
  await create('Say hello once more', 'I merge the pull request');
  const third = page.locator('[data-task-detail="3"]');
  const readyToMerge = page.locator('[data-task-group="ready"] [data-task-row="3"]');
  const implemented = await waitForTask(3, (task) => task.steps[0]?.head != null);
  // The task's hello.txt meets another on main.
  writeFileSync(path.join(repo, 'hello.txt'), 'Hi.\n');
  git(repo, 'add', 'hello.txt');
  git(repo, 'commit', '-qm', 'Say hi');
  git(repo, 'push', '-q', 'origin', 'main');
  await readyToMerge.click({ timeout: 30_000 });
  // Ready to merge, it waits on the user: Needs you lists it in its own group, and counts it.
  await page.locator('a[data-nav-page="needs-you"][aria-label="Needs you, 1"]').waitFor();
  await poll(() => notifiedOf('Task T3 is ready to merge: Say hello once more') === 1, {
    message: 'no ready to merge notification',
  });
  // Hold the first snapshot so even a fast server exercises the loading state.
  for (const route of ['tasks', 'needs-you', 'workspaces']) {
    const client = await context.newPage();
    const snapshot = route === 'workspaces' ? 'workspaces' : 'tasks';
    const pending: (() => void)[] = [];
    let loading = true;
    await client.routeWebSocket(/\/ws\/control/, (socket) => {
      socket.connectToServer().onMessage((frame) => {
        if (loading && JSON.parse(frame.toString()).type === snapshot) pending.push(() => socket.send(frame));
        else socket.send(frame);
      });
    });
    await client.addInitScript(() => {
      const announcements: string[] = [];
      Object.assign(window, { announcements });
      new MutationObserver((records) => {
        for (const record of records) {
          if (!(record.target instanceof Element && record.target.matches('[aria-live="polite"]'))) continue;
          for (const node of record.addedNodes) announcements.push(node.textContent ?? '');
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await client.goto(`${url}/${route}`);
    await client.locator('[data-pages-view]').waitFor();
    await settled(client);
    const column = client.locator('[data-page-section="list"]');
    assert(pending.length, `no ${snapshot} snapshot held`);
    const empty = /No tasks yet|Nothing needs you|No workspaces yet|match the filter/;
    assert.equal(await client.getByRole('heading', { name: empty }).count(), 0, route);
    const width = (await column.boundingBox())!.width;
    loading = false;
    for (const send of pending) send();
    await client.locator(route === 'workspaces' ? '[data-workspace-row]' : '[data-task-row="3"]').first().waitFor();
    await settled(client);
    const spoken = await client.evaluate(() => (window as unknown as { announcements: string[] }).announcements);
    assert.doesNotMatch(spoken.join(' '), empty, route);
    assert.equal((await column.boundingBox())!.width, width, route);
    await client.close();
  }
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn('/needs-you/3');
  });
  await page.locator('[data-task-group="ready"] [data-task-row="3"]').waitFor();
  const merge = async () => {
    await third.getByRole('button', { name: 'Merge', exact: true }).click();
    await page
      .getByRole('alertdialog', { name: 'Merge pull request #7?' })
      .getByRole('button', { name: 'Merge', exact: true })
      .click();
  };
  await merge();
  await waitForTask(3, (task) => task.steps.length === 2);
  // Working again, it leaves Needs you, which has no other task to select.
  await page.waitForURL(/\/needs-you$/);
  await page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn('/tasks/3');
  });
  await readyToMerge.waitFor({ timeout: 30_000 });
  const thirdSteps = third.locator('[data-task-stage="merge"] [data-task-step]');
  assert.deepEqual(await thirdSteps.evaluateAll((els) => els.map((el) => el.getAttribute('data-task-step'))), [
    'checks',
    'resolve_conflicts',
    'checks',
    'merge',
  ]);
  await third.getByRole('button', { name: 'View changes for step 2, Resolve conflicts' }).click();
  const conflictDiff = page.getByRole('dialog', { name: 'Git', exact: true });
  await conflictDiff.getByText('This diff includes changes from the merged base.').waitFor();
  await page.keyboard.press('Escape');
  await conflictDiff.waitFor({ state: 'hidden' });
  await page.goBack();
  await third.waitFor();
  await settled(page);
  await merge();
  const merged = await waitForTask(3, (task) => task.phase === 'done' || !!task.attention);
  assert.equal(merged.attention, null, JSON.stringify(merged.attention));
  // Once per head: the conflict's resolution was ready again. Each merge is told once;
  // a task oodi merges by itself is never ready to merge.
  assert.equal(notifiedOf('Task T3 is ready to merge: '), 2, JSON.stringify(notified));
  assert.equal(notifiedOf('Task T3 merged: Say hello once more'), 1, JSON.stringify(notified));
  assert.equal(notifiedOf('Task T1 is ready to merge: '), 0, JSON.stringify(notified));
  assert.equal(notifiedOf('Task T1 merged: Say hello'), 1, JSON.stringify(notified));
  assert.deepEqual(
    merged.check_rounds.map((round) => [round.after, round.state]),
    [
      [1, 'passed'],
      [2, 'passed'],
    ],
  );
  assert.deepEqual(
    merged.steps.map((s) => s.kind),
    ['implement', 'resolve_conflicts'],
  );
  const merges = readFileSync(path.join(gh, 'log'), 'utf8')
    .slice(logged)
    .match(/^pr merge /gm);
  assert.equal(merges?.length, 2, 'refused, then merged once resolved');
  // A merge commit of the task's work and main's, both kept.
  const resolution = merged.steps[1].head!;
  assert.equal(git(origin, 'rev-list', '--parents', '-n', '1', resolution).split(' ').length, 3);
  assert.equal(git(origin, 'merge-base', '--is-ancestor', implemented.steps[0].head!, resolution), '');
  assert.equal(git(origin, 'show', `${resolution}:hello.txt`), 'Hello.\nHi.');

  // A review added once oodi marked the pull request ready: the auto-merge its
  // merge turned on goes off, and the pull request is a draft until the review is done.
  for (const file of ['conflict', 'unknown']) rmSync(path.join(gh, 'pr', file), { force: true });
  writeFileSync(path.join(gh, 'pr', 'auto'), '');
  await create('Say hello for review', 'I merge the pull request');
  await waitForTask(4, (task) => task.phase === 'ready' && task.marked_ready);
  await page.locator('[data-task-row="4"]').click();
  const fourth = page.locator('[data-task-detail="4"]');
  await fourth.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Merge', exact: true }).click();
  await waitForTask(4, (task) => task.merge_requested_at != null);
  assert(existsSync(path.join(gh, 'pr', 'automerge')), 'GitHub merges it by itself');
  // Switched to automatic, then back to merging by hand: oodi turns off the
  // auto-merge it asked for, and merges again only when asked.
  const merging = fourth.getByRole('combobox', { name: 'Merging' });
  const setMerge = async (label: string) => {
    await merging.click();
    await page.getByRole('option', { name: label }).click();
  };
  await setMerge('Automatic, once checks pass');
  await waitForTask(4, (task) => task.outcome.merge === 'auto');
  assert(existsSync(path.join(gh, 'pr', 'automerge')), 'still merging');
  await setMerge('By you');
  const withdrawn = await waitForTask(4, (task) => task.outcome.merge === 'manual' && task.merge_requested_at == null);
  assert.equal(withdrawn.phase, 'ready');
  assert(!existsSync(path.join(gh, 'pr', 'automerge')), 'auto-merge is off');
  await fourth.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Merge', exact: true }).click();
  await waitForTask(4, (task) => task.merge_requested_at != null);
  assert(existsSync(path.join(gh, 'pr', 'automerge')));
  const reopened = readFileSync(path.join(gh, 'log'), 'utf8').length;
  await fourth.getByRole('button', { name: 'Add review' }).click();
  const addForm = page.getByRole('dialog', { name: 'Add a review stage to task T4' });
  await addForm.getByText(/becomes a draft again/).waitFor();
  await addForm.getByRole('button', { name: 'Add stage' }).click();
  await addForm.waitFor({ state: 'hidden' });
  // The fake review can finish before a poll sees the task running.
  const reviewed = await waitForTask(4, (task) => task.phase === 'ready' && task.steps.length === 2);
  assert.equal(reviewed.merge_requested_at, null);
  assert.equal(reviewed.attention, null, JSON.stringify(reviewed.attention));
  assert.deepEqual(
    reviewed.steps.map((s) => s.kind),
    ['implement', 'review'],
  );
  assert(!existsSync(path.join(gh, 'pr', 'automerge')), 'auto-merge is off');
  const pr = 'https://github.com/test/repo/pull/7';
  const reviewCalls = readFileSync(path.join(gh, 'log'), 'utf8')
    .slice(reopened)
    .split('\n')
    .filter((call) => /^pr (merge|ready) /.test(call));
  assert.deepEqual(reviewCalls, [`pr merge ${pr} --disable-auto`, `pr ready ${pr} --undo`, `pr ready ${pr}`]);
  assert.equal(readFileSync(path.join(gh, 'pr', 'draft'), 'utf8').trim(), 'false', 'ready again after the review');
  assert.equal(reviewed.marked_ready, true);

  // Only task T5 should be polling when the fake holds the next view.
  await action(4, { type: 'cancel' });
  const extraReview = { type: 'add_stages', stages: [{ reviewer: null, fixer: 'implementer' }] };

  // A merge already in GitHub's queue has to be taken out of the queue.
  rmSync(path.join(gh, 'pr', 'auto'));
  writeFileSync(path.join(gh, 'pr', 'queue'), '');
  await create('Say hello to the queue', 'I merge the pull request');
  await waitForTask(5, (task) => task.phase === 'ready');
  await action(5, { type: 'merge' });
  assert(existsSync(path.join(gh, 'pr', 'queued')));
  const queuedLog = readFileSync(path.join(gh, 'log'), 'utf8').length;
  await action(5, extraReview);
  const dequeued = await waitForTask(5, (task) => task.phase === 'ready' && task.steps.length === 2);
  assert.equal(dequeued.steps[1].kind, 'self_review');
  assert.equal(dequeued.merge_requested_at, null);
  assert(!existsSync(path.join(gh, 'pr', 'queued')));
  const queuedCalls = readFileSync(path.join(gh, 'log'), 'utf8').slice(queuedLog);
  assert.match(queuedCalls, /dequeuePullRequest.*id=PR_test\n(?:.*\n)*?pr ready .* --undo\n/);

  // A Ready poll saw a merge while the user added a review. The review never launches.
  writeFileSync(path.join(gh, 'pr', 'hold-view'), '');
  await poll(() => existsSync(path.join(gh, 'pr', 'view-held')), {
    timeout: 15_000,
    interval: 100,
    message: 'the Ready poll never reached its GitHub view',
  });
  await action(5, extraReview);
  writeFileSync(path.join(gh, 'pr', 'state'), 'MERGED\n');
  rmSync(path.join(gh, 'pr', 'hold-view'));
  const alreadyMerged = await waitForTask(5, (task) => task.phase === 'done');
  assert.equal(alreadyMerged.steps.length, 3);
  assert.equal(alreadyMerged.steps[2].launched, false);

  // Without waiting for checks, a task merges while they run. A refusal, as
  // for a required check, is asked about once rather than tried again.
  rmSync(path.join(gh, 'pr', 'queue'));
  writeFileSync(path.join(gh, 'pr', 'pending'), '');
  writeFileSync(path.join(gh, 'pr', 'refuse'), '');
  const uncheckedLog = readFileSync(path.join(gh, 'log'), 'utf8').length;
  const mergeCalls = () => readFileSync(path.join(gh, 'log'), 'utf8').slice(uncheckedLog).match(/^pr merge .*$/gm) ?? [];
  await page.goto(`${url}/tasks`);
  await create('Say hello at once', 'Merge without waiting for checks');
  const refused = await waitForTask(6, (task) => task.attention != null);
  assert.equal(refused.attention!.reason, 'error');
  assert.match(refused.attention!.message!, /base branch policy prohibits the merge\. Checks are still running/);
  await page.locator('[data-task-row="6"]').click();
  const sixth = page.locator('[data-task-detail="6"]');
  await sixth.locator('[data-task-step="checks"]').getByText('1 of 2 done · Not waited for').waitFor();
  await sixth.getByText('1 of 2 steps done').waitFor();
  await sixth.getByRole('img', { name: 'Task progress · Implement finished, Merge needs you', exact: true }).waitFor();
  await sixth.locator('[data-task-step="merge"]').getByText('Waiting for you').waitFor();
  const failure = sixth.locator('[data-task-step="merge"]').getByRole('img', { name: 'Failed', exact: true });
  await failure.waitFor();
  assert.equal(await failure.getAttribute('data-state-shape'), 'error');
  assert.equal(mergeCalls().length, 1);
  rmSync(path.join(gh, 'pr', 'refuse'));
  await sixth.getByRole('button', { name: 'Retry' }).click();
  const unchecked = await waitForTask(6, (task) => task.phase === 'done');
  assert.equal(unchecked.check_rounds[0]?.state, 'stopped');
  await sixth.getByText('2 of 2 steps done').waitFor();
  await sixth.getByRole('img', { name: 'Task progress · Implement finished, Merge finished', exact: true }).waitFor();
  assert.deepEqual(unchecked.steps.map((s) => s.kind), ['implement'], 'nothing to fix');
  assert.equal(mergeCalls().length, 2);
  for (const call of mergeCalls()) assert(call.endsWith(`--squash --match-head-commit ${unchecked.steps[0].head}`), call);
  assert.equal(notifiedOf('Task T6 is ready to merge: '), 0, JSON.stringify(notified));

  // Switched while its checks run, a ready task merges at the next poll.
  await create('Say hello after all', 'I merge the pull request');
  await waitForTask(7, (task) => task.phase === 'ready' && task.check_rounds[0]?.state === 'running');
  await page.locator('[data-task-row="7"]').click();
  await page.locator('[data-task-detail="7"]').getByRole('combobox', { name: 'Merging' }).click();
  await page.getByRole('option', { name: 'Automatic, without waiting for checks' }).click();
  const switched = await waitForTask(7, (task) => task.phase === 'done');
  assert.equal(switched.outcome.merge, 'auto_unchecked');
  assert.equal(mergeCalls().length, 3);
  rmSync(path.join(gh, 'pr', 'pending'));

  // The dependent implementer reads the accepted Markdown from its own pane.
  const cli = (...args: string[]) =>
    execFileSync(testBinary(), args, {
      env: { ...process.env, OODI_API_URL: backend }, encoding: 'utf8',
    }).trim();
  writeFileSync(path.join(gh, 'pr', 'pass'), '');
  for (const inEpic of [false, true]) {
    const epic = inEpic ? cli('epic', 'create', 'Greetings', 'Say hello.', '--repo', repo) : '';
    const linked = path.join(parent, 'linked');
    if (epic) git(repo, 'worktree', 'add', '-q', '--detach', linked, 'main');
    const options = ['--repo', epic ? linked : repo, '--interface=tui', ...(epic ? ['--epic', epic] : [])];
    const source = cli('task', 'create', 'Study greetings', 'Gather handoff evidence', '--report', ...options);
    const form = page.getByRole('dialog', { name: 'New task' });
    const followUp = page.locator(`[data-task-detail="${source}"]`).getByRole('button', { name: 'Create task from report' });
    const field = (name: string) => form.getByRole('textbox', { name });
    const visitReport = async () => {
      // A saved repository matching the report would mask a missing prefill.
      await page.evaluate((other) => {
        const defaults = JSON.parse(localStorage.getItem('oodi-task-defaults') ?? '{}');
        localStorage.setItem('oodi-task-defaults', JSON.stringify({ ...defaults, repo: other }));
      }, path.join(parent, 'other'));
      await page.goto(`${url}/tasks/${source}`);
      await followUp.waitFor({ timeout: 30_000 });
    };
    const checkRepository = async () => {
      assert.equal(realpathSync(await field('Repository').inputValue()), repo);
      assert.equal(await field('Base branch').inputValue(), 'main');
    };
    let next: string;
    if (epic) {
      await visitReport();
      await followUp.click();
      await form
        .getByRole('radiogroup', { name: 'Outcome' })
        .getByRole('radio', { name: 'Pull request', checked: true })
        .waitFor();
      await form.getByRole('combobox', { name: 'Epic' }).getByText(/Greetings/).waitFor();
      await form.locator(`[data-task-dependency="${source}"]`).waitFor();
      await checkRepository();
      git(repo, 'worktree', 'remove', linked);
      assert.equal(await field('Title').inputValue(), '');
      assert.equal(await field('Description').inputValue(), '');
      await field('Title').fill('Greet');
      await field('Description').fill('Use the handoff');
      await form.getByRole('button', { name: 'Create task' }).click();
      await form.waitFor({ state: 'hidden' });
      next = String(Number(source) + 1);
    } else {
      next = cli('task', 'create', 'Greet', 'Use the handoff', '--after', source, ...options);
    }
    await waitForTask(Number(next), (task) => task.phase === 'blocked');
    await waitForTask(Number(source), (task) => task.phase === 'ready');
    cli('task', 'accept', source);
    await waitForTask(Number(next), (task) => task.phase === 'ready');
    assert(JSON.parse(cli('task', 'show', next)).pr);
    const prompt = readFileSync(path.join(agents, `handoff-${next}`), 'utf8');
    const command = `oodi task show T${source} --report`;
    assert(prompt.includes(`Task T${source}, Study greetings`));
    assert.equal(prompt.split(command).length, 2);
    assert(!prompt.includes('Use a greeting.'));
    assert.equal(readFileSync(path.join(agents, `report-${next}`), 'utf8'),
      '# Evidence\r\n\r\nUse a greeting.\r\n\r\n    Hello, world!');
    if (epic) {
      const log = readFileSync(path.join(cli('epic', 'docs', epic), 'log.md'), 'utf8');
      assert(log.includes('Study greetings: accepted') && log.includes('Use a greeting.'));
      assert(log.includes(command) && !log.includes('Hello, world!'));
    }
    await action(Number(next), { type: 'cancel' });
    if (epic) {
      cli('epic', 'close', epic);
      await visitReport();
      await press('N');
      await form.locator(`[data-task-dependency="${source}"]`).waitFor();
      await checkRepository();
      assert.equal(await form.getByRole('combobox', { name: 'Epic' }).count(), 0);
      await press('Escape');
    }
  }

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
console.log('Task checks browser tests passed.');
process.exit(0);
