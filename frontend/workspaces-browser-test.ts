/** Run with `bun browser-test-stack.ts workspaces-browser-test.ts`. */
// browser-test-stack: restarts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { command, expectActionKeys, expectPageHints, expectNoSectionRing, expectSelectionTint, focusMatches, hasFocus, launchBrowser, poll, pressKey, settled, step, tabToIn, testBinary, waitForAsync, writeConfig } from './browser-test-utils';
import type { ServerInfo, SessionSnapshot, Workspace } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL;
const backend = process.env.OODI_TEST_BACKEND_URL;
const config = process.env.OODI_TEST_CONFIG_HOME;
assert(url && backend && config);
assert.match(url, /^http:\/\/localhost:\d+$/);
assert.match(backend, /^http:\/\/127\.0\.0\.1:\d+$/);
const stack = path.dirname(config);
assert.match(path.basename(path.dirname(stack)), /^oodi-browser-test-/);
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');
const headers = { Authorization: `Bearer ${token}` };

// A repository with no remote: a workspace whose branch has no commits of its own counts as merged.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-workspace-test-')));
const repo = path.join(parent, 'proj');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
git('add', '.');
git('commit', '-qm', 'Initial');
const branches = () => git('branch', '--format=%(refname:short)').split('\n');

// Stale 9 s after a workspace is merged and clean.
writeConfig('[workspaces]\nstale-after-days = 0.0001\n');

const workspaces = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().workspaces as Workspace[];
  });
const workspace = async (page: Page, id: number) => (await workspaces(page)).find((ws) => ws.id === id);
const untilWorkspace = (page: Page, id: number, check: (ws: Workspace) => boolean, what: string, timeout = 30_000) =>
  poll(
    async () => {
      const ws = await workspace(page, id);
      return !!ws && check(ws);
    },
    { timeout, message: `W${id}: ${what}` },
  );
const rest = async (method: string, route: string, body?: unknown) => {
  const response = await fetch(`${url}${route}`, {
    method,
    headers: { ...headers, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

async function stackInfo() {
  const response = await fetch(`${backend}/api/info`, { headers, redirect: 'error' });
  assert.equal(response.status, 200);
  const info = (await response.json()) as ServerInfo;
  assert.equal(info.pid, Number(readFileSync(path.join(stack, 'backend.pid'), 'utf8')));
  assert.equal(info.listen_address, new URL(backend!).host);
  assert.equal(realpathSync(info.config_file!), realpathSync(path.join(stack, 'config/oodi/config.toml')));
  assert.equal(realpathSync(path.dirname(info.state_file!)), realpathSync(path.join(stack, 'state/oodi')));
  assert.equal(path.basename(info.state_file!), 'state.json');
  assert.equal(realpathSync(info.executable!), realpathSync(testBinary()));
  assert.equal((await rest('GET', '/api/info')).body.instance, info.instance);
  return info;
}

async function restart(release?: () => void) {
  const before = await stackInfo();
  try {
    const shutdown = await fetch(`${backend}/api/server/shutdown`, { method: 'POST', headers, redirect: 'error' });
    assert.equal(shutdown.status, 202);
  } finally {
    release?.();
  }
  await poll(
    async () => {
      try {
        const after = await stackInfo();
        return after.pid !== before.pid && after.instance !== before.instance;
      } catch {
        return false;
      }
    },
    { timeout: 30_000, message: 'the stack never restarted' },
  );
}

// Block Git until the shutdown acknowledgment. The old process can wait for Git on exit.
async function restartDuringCheckout(page: Page, start: () => Promise<number>) {
  const hold = path.join(parent, 'hold');
  const started = path.join(parent, 'started');
  const hook = path.join(repo, '.git', 'hooks', 'post-checkout');
  execFileSync('mkfifo', [hold]);
  const pipe = openSync(hold, constants.O_RDWR);
  writeFileSync(hook, `#!/bin/bash
exec 3<'${hold}'
mkdir '${started}' || exit 1
read -r -t 60 <&3
`, { mode: 0o755 });
  try {
    const id = await start();
    await poll(() => existsSync(started), { timeout: 30_000, message: 'the checkout never started' });
    const pending = await readWorkspace(id);
    assert.equal(pending.phase, 'setup');
    await restart(() => writeSync(pipe, 'go\n'));
    await poll(async () => (await readWorkspace(id)).phase === 'active', {
      timeout: 30_000,
      message: `W${id}: setup never finished after the restart`,
    });
    const ws = await checkRestart(page, id);
    assert.equal(ws.session_id, pending.session_id);
    assert.equal(ws.worktree, pending.worktree);
    assert.equal(ws.branch, pending.branch);
    return ws;
  } finally {
    closeSync(pipe);
    rmSync(hook);
    rmSync(hold);
    rmSync(started, { recursive: true, force: true });
  }
}

const press = pressKey;
const expectHints = expectPageHints;
const focused = focusMatches;
const activePane = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const state = useStore.getState();
    return state.allSessions.map((s: { id: string }) => state.getActivePaneId(s.id));
  });

const readWorkspace = async (id: number): Promise<Workspace> => (await rest('GET', `/api/workspaces/${id}`)).body;
const sessionOf = async (ws: Workspace): Promise<SessionSnapshot> =>
  (await rest('GET', `/api/sessions/${ws.session_id}`)).body;
const target = (ws: Workspace) => [ws.session_id, ws.window_id, ws.shell_pane, ws.worktree, ws.branch];

function checkShell(ws: Workspace, session: SessionSnapshot) {
  assert.equal(ws.phase, 'active');
  assert.equal(ws.session_id, session.id);
  assert.equal(ws.branch, `ws-${ws.id}`);
  assert.equal(ws.worktree, path.join(parent, `proj-ws-${ws.id}`));
  assert(existsSync(ws.worktree!), 'no worktree');
  assert(existsSync(path.join(ws.worktree!, 'README.md')));
  assert(ws.window_id, 'no window');
  assert(ws.shell_pane, 'no shell');
  const window = session.windows.find((w) => w.id === ws.window_id);
  assert(window, 'workspace window missing from its session');
  assert.deepEqual(window.panes.map((p) => p.id), [ws.shell_pane]);
  assert.deepEqual(
    session.windows.flatMap((w) => w.panes.filter((p) => p.cwd === ws.worktree).map((p) => p.id)),
    [ws.shell_pane],
  );
}

async function openShell(page: Page, before: Workspace) {
  const detail = page.locator(`[data-workspace-detail="${before.id}"]`);
  await detail.getByRole('button', { name: 'Open', exact: true }).click();
  await page.waitForURL(`${url}/s/proj/w/${before.branch}`);
  await settled(page);
  const ws = await readWorkspace(before.id);
  const session = await sessionOf(ws);
  checkShell(ws, session);
  if (before.window_id) assert.deepEqual(target(ws), target(before));
  assert.deepEqual(target((await workspace(page, ws.id))!), target(ws));
  assert.equal(session.windows[session.active_window].id, ws.window_id);
  assert((await activePane(page)).includes(ws.shell_pane!));
  const terminal = page.locator(`[data-pane-id="${ws.shell_pane}"] [data-pane-terminal]`);
  await terminal.waitFor();
  await terminal.locator('textarea:focus').waitFor({ state: 'attached' });
  await page.keyboard.type(`test "$(pwd -P)" = '${ws.worktree}' && printf 'W%s:%s\\n' ${ws.id} "$(git branch --show-current)"`);
  await page.keyboard.press('Enter');
  await poll(async () => {
    const screen = await page.request.get(`${url}/api/panes/${ws.shell_pane}/capture`);
    return (await screen.text()).includes(`W${ws.id}:${ws.branch}`);
  }, { message: 'Open did not reach the expected worktree and branch' });
  return ws;
}

async function checkRestart(page: Page, id: number) {
  const ws = await readWorkspace(id);
  checkShell(ws, await sessionOf(ws));
  await page.goto(`${url}/workspaces/${id}`);
  await page.locator(`[data-workspace-row="${id}"]`).waitFor();
  await settled(page);
  assert.deepEqual(target((await workspace(page, id))!), target(ws));
  await command(page, { type: 'create_session', name: `broadcast-${id}` });
  await settled(page);
  const after = await readWorkspace(id);
  assert.deepEqual(target(after), target(ws));
  assert.deepEqual(target((await workspace(page, id))!), target(ws));
  checkShell(after, await sessionOf(after));
  return openShell(page, ws);
}

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
try {
  await stackInfo();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { config, allSessions } = useStore.getState();
    return config?.workspace_stale_after_days === 0.0001 && allSessions.length > 0;
  });

  await step('new-workspace starts from the active pane’s repository', async () => {
    await page.locator('[data-pane-terminal]').first().click();
    await page.keyboard.type(`cd ${repo}\n`);
    await waitForAsync(
      page,
      async (repo) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        const pane = state.getActivePaneId(state.allSessions[0].id);
        return state.allSessions[0].windows.some(
          (w: { panes: { id: string; git: { worktree_root: string } | null }[] }) =>
            w.panes.some((p) => p.id === pane && p.git?.worktree_root === repo),
        );
      },
      repo,
    );
    // Unbound: the palette runs it.
    await page.keyboard.press('Control+a');
    await page.keyboard.press(':');
    await page.keyboard.type('New workspace');
    await page.keyboard.press('Enter');
    const form = page.getByRole('dialog', { name: 'New workspace' });
    await form.waitFor();
    assert.match(page.url(), /\/workspaces$/);
    assert.equal(await form.getByRole('textbox', { name: 'Repository' }).inputValue(), repo);
    // Two lines: the detail shows the first, and Show more the rest.
    await form.getByRole('textbox', { name: 'Prompt' }).fill('hello there\nand more');
    await form.getByRole('button', { name: 'Create workspace' }).click();
    await form.waitFor({ state: 'hidden' });
    await page.waitForURL(/\/workspaces\/1$/);
  });

  await step('setup checks out a branch and starts the agent as a chat', async () => {
    await untilWorkspace(page, 1, (ws) => ws.phase === 'active' && !!ws.agent?.chat_id, 'never set up');
    const ws = (await workspace(page, 1))!;
    assert.equal(ws.title, 'hello there');
    assert.equal(ws.branch, 'ws-1');
    assert(ws.own_branch);
    assert(existsSync(ws.worktree!), 'no worktree');
    assert(branches().includes('ws-1'));
    const detail = page.locator('[data-workspace-detail="1"]');
    await detail.locator('[data-workspace-prompt]').getByText('hello there').waitFor();
    const agent = page.locator(`[data-task-agent-panel="${ws.agent!.pane_id}"]`);
    await agent.getByText('You said: hello there').waitFor({ timeout: 20_000 });
    const branch = detail.locator('[data-workspace-fact="Branch"]');
    assert.deepEqual(await branch.locator('.btm-mono').allTextContents(), ['ws-1', 'main']);
    assert(
      await branch.evaluate((el) => {
        const value = el.lastElementChild!;
        return (
          getComputedStyle(value).wordBreak !== 'break-all' &&
          getComputedStyle(value).fontFamily !== getComputedStyle(value.querySelector('.btm-mono')!).fontFamily
        );
      }),
    );
    // The row shows its agent's status.
    await page.locator('[data-workspace-row="1"] [data-workspace-agent]:not([data-workspace-agent="closed"])').waitFor();
  });

  await step('keys act on the selected workspace and its agent', async () => {
    const ws = (await workspace(page, 1))!;
    await page.locator('[data-pages-view]').focus();
    await settled(page);
    await expectHints(
      page,
      [
        'up: select workspace',
        'enter: open',
        'n: new workspace',
        '/: filter',
        'g: go to window',
        't: make a task',
        'o: open agent',
        'x: clean up',
        'X: clean up anyway',
        'B: keep the branch',
      ],
      ['d:', 'r:', 'K:', 'S:'],
    );
    assert.deepEqual((await expectActionKeys(page)).sort(), [
      'workspace-agent',
      'workspace-clean-up',
      'workspace-go',
      'workspace-open',
      'workspace-promote',
      'workspace-prompt',
      'workspaces-fold',
    ]);
    const standalone = page.getByRole('button', { name: 'Standalone workspaces 1' });
    await standalone.click();
    assert.equal(await standalone.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('[data-workspace-row]').count(), 0);
    await page.locator('[data-workspace-detail="1"]').waitFor();
    await press(page, ' ');
    await page.locator('[data-workspace-row="1"]').waitFor();
    await page.locator('[data-pages-view]').focus();
    // p shows the whole prompt, and the first line again.
    const prompt = page.locator('[data-workspace-detail="1"] [data-workspace-prompt]');
    await expectHints(page, ['p: whole prompt']);
    await press(page, 'p');
    await prompt.getByText('and more').waitFor();
    await expectHints(page, ['p: shorter prompt']);
    await press(page, 'p');
    await prompt.getByText('and more').waitFor({ state: 'detached' });
    // Hidden, the chat gives way to the agent's terminal: h shows it again.
    const hideChat = (on: Page) =>
      on.evaluate(async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().toggleChat(pane, false);
      }, ws.agent!.pane_id!);
    await hideChat(page);
    await settled(page);
    await page.locator(`[data-task-agent-panel="${ws.agent!.pane_id}"]`).getByRole('button', { name: 'Show the chat' }).waitFor();
    await expectHints(page, ['h: show the chat']);
    assert((await expectActionKeys(page)).includes('workspace-agent-chat'));
    // A second viewer of its terminal follows this one's size: = fits it there.
    const other = await context.newPage();
    await other.goto(`${url}/workspaces/1`);
    await other.locator('[data-workspace-detail="1"]').waitFor();
    await hideChat(other);
    const fit = other.locator('[data-task-agent-panel]').getByRole('button', { name: 'Fit to this screen' });
    await fit.waitFor();
    await other.locator('[data-pages-view]').focus();
    await settled(other);
    await expectHints(other, ['=: fit to this screen']);
    assert((await expectActionKeys(other)).includes('workspace-agent-fit'));
    await press(other, '=');
    await fit.waitFor({ state: 'hidden' });
    await other.close();
    await press(page, 'h');
    await page.locator(`[data-task-agent-panel="${ws.agent!.pane_id}"]`).getByRole('button', { name: 'Show the chat' }).waitFor({ state: 'detached' });
    await expectHints(page, [], ['h:']);
    // Enter on the view opens the selected one: focus goes to its detail.
    await page.locator('[data-pages-view]').focus();
    await expectSelectionTint(page.locator('[data-workspace-row="1"]'));
    await press(page, 'Enter');
    assert(await focused(page, '[data-page-section="detail"]'), 'enter focuses the detail');
    await expectNoSectionRing(page, 'detail');
    const row = page.locator('[data-workspace-row="1"]');
    const fill = () => row.evaluate((el) => getComputedStyle(el).backgroundColor);
    const pale = await fill();
    await expectHints(page, ['tab: next control']);
    await press(page, 'Shift+Tab');
    assert(await focused(page, '[data-workspace-row="1"] button'), 'shift+tab goes to the list');
    assert.notEqual(await fill(), pale, 'the workspace selection strengthens in the list');
    await press(page, 'o');
    await page.waitForURL(/\/s\//);
    await poll(async () => (await activePane(page)).includes(ws.agent!.pane_id!), {
      message: 'o never showed the agent’s pane',
    });
    await page.goto(`${url}/workspaces/1`);
    await page.locator('[data-workspace-detail="1"]').waitFor();
  });

  await step('its window opens again once closed', async () => {
    const ws = (await workspace(page, 1))!;
    await command(page, { type: 'kill_window', window_id: ws.window_id! });
    await untilWorkspace(page, 1, (ws) => ws.window_id == null && ws.shell_pane == null, 'kept the closed window');
    // Still active: the worktree stays.
    assert.equal((await workspace(page, 1))!.phase, 'active');
    await page.locator('[data-workspace-row="1"] [data-workspace-agent="closed"]').waitFor();
    await page.locator('[data-pages-view]').focus();
    await expectHints(page, ['g: go to window'], ['a:']);
    await press(page, 'g');
    await page.waitForURL(/\/s\//);
    await untilWorkspace(page, 1, (ws) => ws.window_id != null && ws.shell_pane != null, 'no window');
    const reopened = (await workspace(page, 1))!;
    await waitForAsync(
      page,
      async (pane) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const state = useStore.getState();
        return state.allSessions.some((s: { id: string }) => state.getActivePaneId(s.id) === pane);
      },
      reopened.shell_pane,
    );
  });

  await step('cleanup is refused while it would lose changes, and forced', async () => {
    const ws = (await workspace(page, 1))!;
    // A commit only its branch has, and a change.
    writeFileSync(path.join(ws.worktree!, 'kept.txt'), 'kept\n');
    execFileSync('git', ['-C', ws.worktree!, '-c', 'user.name=T', '-c', 'user.email=t@t', 'add', 'kept.txt']);
    execFileSync('git', ['-C', ws.worktree!, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-qm', 'Kept']);
    const kept = execFileSync('git', ['-C', ws.worktree!, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    writeFileSync(path.join(ws.worktree!, 'notes.txt'), 'draft\n');
    await page.goto(`${url}/workspaces/1`);
    await page.locator('[data-workspace-detail="1"]').waitFor();
    await page.locator('[data-pages-view]').focus();
    await settled(page);
    const keepBranch = page.getByRole('checkbox', { name: 'Keep the branch' });
    await press(page, 'B');
    assert(await keepBranch.isChecked(), 'B keeps the branch');
    await expectHints(page, ['B: delete the branch']);
    await press(page, 'B');
    assert(!(await keepBranch.isChecked()), 'B again deletes it');
    await press(page, 'x');
    const refusal = page.locator('[data-workspace-refusal]');
    await refusal.locator('[data-workspace-reason="changes"]').waitFor();
    await refusal.locator('[data-workspace-reason="commits"]').waitFor();
    assert.match(await refusal.innerText(), /notes\.txt/);
    assert(existsSync(ws.worktree!), 'removed despite the refusal');
    await settled(page);
    await expectHints(page, ['K: keep it', 'X: clean up anyway']);
    assert((await expectActionKeys(page)).includes('workspace-keep'));
    // Keep it forgets the refusal, from its own button too: focus stays on the page.
    await press(page, 'Enter');
    await tabToIn(page, refusal.getByRole('button', { name: 'Keep it' }), 'Keep it');
    await press(page, 'K');
    await refusal.waitFor({ state: 'detached' });
    await poll(() => focused(page, '[data-page-section="detail"]'), { message: 'focus left the detail' });
    await press(page, '/');
    assert(await focused(page, '[data-page-filter] input'), '/ still reaches the filter');
    await press(page, 'Escape');
    assert(await focused(page, '[data-workspace-row="1"] button'), 'esc goes on to the list');
    // Keeping the branch drops the refusal that counted its commits; the cleanup is refused for the change alone.
    await press(page, 'x');
    await refusal.waitFor();
    await press(page, 'B');
    assert(await keepBranch.isChecked(), 'B keeps the branch');
    await refusal.waitFor({ state: 'detached' });
    await press(page, 'x');
    await refusal.locator('[data-workspace-reason="changes"]').waitFor();
    assert.equal(await refusal.locator('[data-workspace-reason="commits"]').count(), 0);
    const confirm = page.getByRole('alertdialog');
    // Both send a cleanup, but only the pressed button loads, and neither sends another meanwhile.
    const detail = page.locator('[data-workspace-detail="1"]');
    const plain = detail.getByRole('button', { name: 'Clean up', exact: true });
    const anyway = detail.getByRole('button', { name: 'Clean up anyway' });
    const cleanups: boolean[] = [];
    let answer = Promise.withResolvers<void>();
    const actionUrl = '**/api/workspaces/1/action';
    await page.route(actionUrl, async (route) => {
      const action = route.request().postDataJSON() as { type: string; force?: boolean };
      if (action.type === 'clean_up') {
        cleanups.push(!!action.force);
        await answer.promise;
      }
      await route.continue();
    });
    const width = () => plain.evaluate((button) => button.getBoundingClientRect().width);
    const idleWidth = await width();
    await plain.focus();
    await page.keyboard.press('Enter');
    await detail.locator('[data-page-action="workspace-clean-up"][aria-busy="true"]').waitFor();
    assert.equal(await anyway.getAttribute('aria-busy'), null, 'the other button loads too');
    assert.equal(await anyway.getAttribute('aria-disabled'), 'true');
    assert.equal(await width(), idleWidth, 'loading changed the width');
    // Forced, as Playwright waits for a disabled button.
    await plain.click({ force: true });
    await anyway.click({ force: true });
    await plain.focus();
    for (const key of ['Enter', 'x', 'X']) await press(page, key);
    assert.equal(await confirm.count(), 0, 'X asked while cleaning up');
    assert(await hasFocus(plain), 'loading lost the focus');
    await expectHints(page, ['K: keep it'], ['x:', 'X:']);
    assert((await expectActionKeys(page)).includes('workspace-clean-up'));
    answer.resolve();
    await detail.locator('[data-page-action="workspace-clean-up"]:not([aria-busy])').waitFor();
    assert(await hasFocus(plain), 'the answer lost the focus');
    assert.equal(await anyway.getAttribute('aria-disabled'), null);
    assert.deepEqual(cleanups, [false]);
    // Clean up anyway asks; n refuses.
    await press(page, 'X');
    await confirm.waitFor();
    assert.match(await confirm.innerText(), /uncommitted change/);
    await press(page, 'n');
    await confirm.waitFor({ state: 'hidden' });
    assert.equal((await workspace(page, 1))!.phase, 'active');
    answer = Promise.withResolvers<void>();
    await press(page, 'X');
    await confirm.waitFor();
    await press(page, 'y');
    await detail.locator('[data-page-action="workspace-clean-up-anyway"][aria-busy="true"]').waitFor();
    assert.equal(await plain.getAttribute('aria-busy'), null, 'Clean up loads for Clean up anyway');
    assert.equal(await plain.getAttribute('aria-disabled'), 'true');
    answer.resolve();
    await untilWorkspace(page, 1, (ws) => ws.phase === 'cleaned_up', 'not cleaned up');
    assert.deepEqual(cleanups, [false, true]);
    await page.unroute(actionUrl);
    assert(!existsSync(ws.worktree!), 'the worktree stayed');
    // Kept, as the checkbox said.
    assert(branches().includes('ws-1'), 'the kept branch was deleted');
    assert.equal(git('rev-parse', 'ws-1'), kept);
    await refusal.waitFor({ state: 'detached' });
    await settled(page);
    await expectHints(page, ['d: delete'], ['x:', 'X:', 'g:', 'K:']);
    assert.deepEqual((await expectActionKeys(page)).sort(), ['workspace-delete', 'workspace-prompt', 'workspaces-fold']);
    await press(page, 'd');
    await confirm.waitFor();
    await press(page, 'y');
    await poll(async () => !(await workspace(page, 1)), { message: 'never deleted' });
  });

  await step('the list by keyboard: filter, stale, cleanup, and delete', async () => {
    const ids: number[] = [];
    for (const title of ['Alpha', 'Beta']) {
      const created = await rest('POST', '/api/workspaces', { repo, interface: 'none', title });
      assert.equal(created.status, 200, JSON.stringify(created.body));
      ids.push(created.body.id as number);
    }
    const [alpha, beta] = ids;
    for (const id of ids)
      await untilWorkspace(page, id, (ws) => ws.phase === 'active' && ws.quiet_since != null, 'never quiet');
    await page.goto(`${url}/workspaces`);
    // Stale within a second or two from here. Earlier steps check that nothing is.
    writeConfig('[workspaces]\nstale-after-days = 0.00001\n');
    const staleGroup = page.locator('[data-workspace-group="stale"]');
    for (const id of ids) await staleGroup.locator(`[data-workspace-row="${id}"]`).waitFor({ timeout: 30_000 });
    await page.locator('[data-pages-view]').focus();
    await settled(page);
    await expectHints(page, ['space: fold group', 'S: clean up stale']);
    assert((await expectActionKeys(page)).includes('workspaces-clean-up-stale'));
    // Space belongs to the cleanup button and the filter while they have focus.
    await staleGroup.getByRole('button', { name: 'Clean up stale' }).focus();
    await settled(page);
    await expectHints(page, ['S: clean up stale'], ['space:']);
    await press(page, ' ');
    await page.getByRole('alertdialog').waitFor();
    await press(page, 'Escape');
    await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
    // The filter, then its results with the query kept.
    await press(page, '/');
    assert(await focused(page, '[data-page-filter] input'), '/ focuses the filter');
    await expectHints(page, [], ['space:', 'F:', 'U:', 'shift+up:']);
    await page.keyboard.type('Alpha');
    await settled(page);
    await press(page, 'ArrowDown');
    await page.waitForURL(new RegExp(`/workspaces/${alpha}$`));
    assert(await focused(page, `[data-workspace-row="${alpha}"] button`), 'down goes to the match');
    assert.equal(await page.locator(`[data-workspace-row="${beta}"]`).count(), 0);
    await expectHints(page, ['esc: clear filter']);
    await expectActionKeys(page);
    await press(page, 'Escape');
    await page.locator(`[data-workspace-row="${beta}"]`).waitFor();
    // Space hides and shows the stale group.
    await press(page, ' ');
    await expectHints(page, ['space: unfold group']);
    assert.equal(await staleGroup.locator('[data-workspace-row]').count(), 0);
    assert(await focused(page, '[data-workspace-group-toggle="stale"]'), 'focus follows the folded row');
    await page.locator(`[data-workspace-detail="${alpha}"]`).waitFor();
    await page.reload();
    const staleHeader = page.getByRole('button', { name: 'Stale 2' });
    await staleHeader.waitFor();
    assert.equal(await staleHeader.getAttribute('aria-expanded'), 'false');
    await press(page, '/');
    await page.keyboard.type('Alpha');
    await staleGroup.locator(`[data-workspace-row="${alpha}"]`).waitFor();
    await press(page, 'ArrowDown');
    await expectHints(page, ['esc: clear filter'], ['space:', 'F:', 'U:']);
    await press(page, 'Escape');
    await staleHeader.waitFor();
    assert.equal(await staleHeader.getAttribute('aria-expanded'), 'false');
    assert(await focused(page, '[data-workspace-group-toggle="stale"]'));
    assert((await expectActionKeys(page)).includes('workspaces-fold'));
    await press(page, ' ');
    await staleGroup.locator(`[data-workspace-row="${alpha}"]`).waitFor();
    // n opens the New dialog on the workspace form.
    await press(page, 'n');
    const form = page.getByRole('dialog', { name: 'New workspace' });
    await form.waitFor();
    await press(page, 'Escape');
    await form.waitFor({ state: 'hidden' });
    await page.locator('[data-pages-view]').focus();
    // Up and down select, newest first: Beta, then Alpha.
    await press(page, 'k');
    await page.waitForURL(new RegExp(`/workspaces/${beta}$`));
    assert(await focused(page, `[data-workspace-row="${beta}"] button`), 'focus follows the selection');
    await press(page, 'Tab');
    assert(await focused(page, '[data-page-section="detail"]'), 'tab goes to the detail');
    await expectHints(page, [], ['space:']);
    await press(page, 'Shift+Tab');
    // A plain cleanup, then delete: the neighbor takes selection and focus.
    await press(page, 'x');
    await untilWorkspace(page, beta, (ws) => ws.phase === 'cleaned_up', 'not cleaned up');
    const cleaned = page.getByRole('button', { name: 'Cleaned up 1' });
    await cleaned.waitFor();
    assert.equal(await cleaned.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator(`[data-workspace-row="${beta}"]`).count(), 0);
    await cleaned.click();
    await page.reload();
    await page.locator(`[data-workspace-row="${beta}"]`).waitFor();
    await page.locator('[data-pages-view]').focus();
    await press(page, 'Shift+ArrowUp');
    await press(page, 'Shift+ArrowUp');
    assert(await focused(page, '[data-workspace-group-toggle="stale"]'));
    await press(page, ' ');
    assert.equal(await cleaned.getAttribute('aria-expanded'), 'true');
    assert.equal(await staleGroup.locator('[data-workspace-row]').count(), 0);
    await press(page, 'k');
    assert(page.url().endsWith(`/workspaces/${beta}`), 'up skips the folded group');
    // With no ID, only a visible workspace can be selected by default.
    await page.goto(`${url}/workspaces`);
    await page.locator(`[data-workspace-detail="${beta}"]`).waitFor();
    await page.locator('[data-pages-view]').focus();
    await expectHints(page, ['F: fold all', 'U: unfold all'], ['x:']);
    await press(page, 'F');
    await page.waitForURL(new RegExp(`/workspaces/${beta}$`));
    assert.equal(await page.locator('[data-workspace-row]').count(), 0);
    await page.locator(`[data-workspace-detail="${beta}"]`).waitFor();
    await page.goto(`${url}/workspaces`);
    await page.getByRole('heading', { name: 'All groups are folded' }).waitFor();
    assert.equal(await page.locator('[data-workspace-detail]').count(), 0);
    await page.locator('[data-page-section="detail"]').focus();
    await press(page, 'Shift+Tab');
    assert(await focused(page, '[data-workspace-group-toggle="stale"]'));
    await press(page, 'U');
    await page.locator(`[data-workspace-detail="${alpha}"]`).waitFor();
    assert.equal(await page.locator('[data-workspace-row]').count(), 2);
    await cleaned.focus();
    await press(page, 'ArrowDown');
    await page.waitForURL(new RegExp(`/workspaces/${beta}$`));
    await cleaned.focus();
    await press(page, 'ArrowDown');
    assert(await focused(page, `[data-workspace-row="${beta}"] button`), 'down enters the group even when its row is already selected');
    await cleaned.focus();
    await press(page, 'ArrowUp');
    await page.waitForURL(new RegExp(`/workspaces/${alpha}$`));

    // On a narrow list the focused row is the only target.
    const wide = page.viewportSize()!;
    await page.setViewportSize({ width: 420, height: wide.height });
    await page.goto(`${url}/workspaces`);
    const betaButton = page.locator(`[data-workspace-row="${beta}"] button`).first();
    await betaButton.focus();
    await press(page, 'Shift+ArrowUp');
    assert(await hasFocus(cleaned));
    await betaButton.focus();
    await settled(page);
    await expectHints(page, ['space: fold group']);
    await press(page, ' ');
    assert.equal(await cleaned.getAttribute('aria-expanded'), 'false');
    assert(await hasFocus(cleaned));
    await press(page, ' ');
    await betaButton.waitFor();
    await page.setViewportSize(wide);
    await page.goto(`${url}/workspaces/${beta}`);
    await betaButton.focus();
    await press(page, 'd');
    const confirm = page.getByRole('alertdialog');
    await confirm.waitFor();
    // Esc refuses, keeping focus where it was.
    await press(page, 'Escape');
    await confirm.waitFor({ state: 'hidden' });
    assert(await focused(page, `[data-workspace-row="${beta}"] button`), 'focus came back');
    await press(page, 'd');
    await press(page, 'y');
    await page.waitForURL(new RegExp(`/workspaces/${alpha}$`));
    await poll(() => focused(page, `[data-workspace-row="${alpha}"] button`), {
      message: 'focus never went to the neighbor',
    });
    // The server counts whole seconds.
    await poll(async () => (await rest('GET', `/api/workspaces/${alpha}`)).body.stale === true, {
      message: 'the server never called it stale',
    });
    await press(page, 'S');
    await confirm.waitFor();
    assert.match(await confirm.innerText(), /Clean up 1 stale workspace\?/);
    await press(page, 'y');
    await untilWorkspace(page, alpha, (ws) => ws.phase === 'cleaned_up', 'not cleaned up');
    await staleGroup.waitFor({ state: 'detached' });
    await settled(page);
    assert((await expectActionKeys(page)).includes('workspace-delete'));
  });

  await step('Clean up stale loads until every workspace is done, and starts once', async () => {
    const ids: number[] = [];
    for (const title of ['Gamma', 'Delta', 'Epsilon']) {
      const created = await rest('POST', '/api/workspaces', { repo, interface: 'none', title });
      assert.equal(created.status, 200, JSON.stringify(created.body));
      ids.push(created.body.id as number);
    }
    const staleGroup = page.locator('[data-workspace-group="stale"]');
    for (const id of ids) {
      await staleGroup.locator(`[data-workspace-row="${id}"]`).waitFor({ timeout: 30_000 });
      await poll(async () => (await rest('GET', `/api/workspaces/${id}`)).body.stale === true, {
        message: 'the server never called it stale',
      });
    }
    // Each cleanup waits to be let through.
    const cleanups: number[] = [];
    const held: (() => void)[] = [];
    const actions = '**/api/workspaces/*/action';
    await page.route(actions, async (route) => {
      if (route.request().postDataJSON().type !== 'clean_up') return route.continue();
      cleanups.push(Number(/workspaces\/(\d+)\//.exec(route.request().url())![1]));
      await new Promise<void>((resolve) => held.push(resolve));
      await route.continue();
    });
    await staleGroup.getByRole('button', { name: 'Stale 3' }).click();
    assert.equal(await staleGroup.locator('[data-workspace-row]').count(), 0);
    const button = staleGroup.getByRole('button', { name: 'Clean up stale' });
    const confirm = page.getByRole('alertdialog');
    const view = page.locator('[data-pages-view]');
    await button.click();
    await confirm.waitFor();
    await press(page, 'y');
    await confirm.waitFor({ state: 'hidden' });
    /** Neither the button nor its key asks again. */
    const expectLoading = async (count: number) => {
      await poll(() => cleanups.length === count, { message: () => `cleanups: ${cleanups}` });
      await settled(page);
      assert.equal(await button.getAttribute('aria-busy'), 'true', `loading during cleanup ${count}`);
      await button.click({ force: true });
      await view.focus();
      await press(page, 'S');
      assert.equal(await confirm.count(), 0, 'it asked again');
      await expectHints(page, [], ['S:']);
    };
    await expectLoading(1);
    // Later restart checks need to see rows even after they turn stale.
    await staleGroup.getByRole('button', { name: 'Stale 3' }).click();
    await staleGroup.locator('[data-workspace-row]').first().waitFor();
    held[0]();
    await expectLoading(2);
    // Also on coming back to the page.
    const go = (to: string) =>
      page.evaluate(async (to) => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        useStore.getState().navigateFn(to);
      }, to);
    await go('/tasks');
    await button.waitFor({ state: 'detached' });
    await go('/workspaces');
    await button.waitFor();
    await expectLoading(2);
    held[1]();
    await expectLoading(3);
    held[2]();
    await staleGroup.waitFor({ state: 'detached' });
    assert.deepEqual(cleanups.toSorted(), ids.toSorted(), 'each was cleaned up once');
    for (const id of ids) await untilWorkspace(page, id, (ws) => ws.phase === 'cleaned_up', 'not cleaned up');
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return !useStore.getState().cleaningUpStale;
    });
    await page.unroute(actions);
  });

  await step('a commit or a staged change rechecks it unselected', async () => {
    const created = await rest('POST', '/api/workspaces', { repo, interface: 'none', title: 'Watched' });
    const id = created.body.id as number;
    await untilWorkspace(page, id, (ws) => ws.phase === 'active' && ws.git?.merged === true, 'never merged');
    const worktree = (await workspace(page, id))!.worktree!;
    const wt = (...args: string[]) =>
      execFileSync('git', ['-C', worktree, '-c', 'user.name=T', '-c', 'user.email=t@t', ...args]);
    writeFileSync(path.join(worktree, 'a'), 'a\n');
    wt('add', 'a');
    await untilWorkspace(page, id, (ws) => ws.git?.changed === 1, 'the staged file never showed');
    wt('commit', '-qm', 'a');
    await untilWorkspace(
      page,
      id,
      (ws) => ws.git?.changed === 0 && ws.git.merged === false && ws.quiet_since == null,
      'the commit never showed',
    );
    const cleaned = await rest('POST', `/api/workspaces/${id}/action`, { type: 'clean_up', force: true });
    assert.equal(cleaned.status, 200, JSON.stringify(cleaned.body));
  });

  await step('`oodi workspace rm` cleans up the workspace it runs in', async () => {
    const created = await rest('POST', '/api/workspaces', { repo, interface: 'none', title: 'From inside' });
    const id = created.body.id as number;
    await untilWorkspace(page, id, (ws) => ws.phase === 'active' && ws.shell_pane != null, 'never set up');
    await page.goto(`${url}/workspaces/${id}`);
    await page.locator(`[data-workspace-detail="${id}"]`).waitFor();
    await page.locator('[data-pages-view]').focus();
    await press(page, 'g');
    await page.waitForURL(/\/s\//);
    const pane = (await workspace(page, id))!.shell_pane!;
    const ran = await rest('POST', `/api/panes/${pane}/input`, {
      text: '"$OODI_BIN" workspace rm || echo refused',
      keys: ['Enter'],
    });
    assert(ran.status < 300, JSON.stringify(ran.body));
    await untilWorkspace(page, id, (ws) => ws.phase === 'cleaned_up', 'it refused itself');
  });

  await step('setup goes on after a restart', async () => {
    await restartDuringCheckout(page, async () => {
      const created = await rest('POST', '/api/workspaces', { repo, interface: 'none', title: 'Restarted' });
      assert.equal(created.status, 200, JSON.stringify(created.body));
      return created.body.id as number;
    });
  });

  const retried = await step('a retried setup goes on after a restart', async () => {
    // Where the next workspace's worktree goes, taken.
    const next = Math.max(...(await workspaces(page)).map((ws) => ws.id)) + 1;
    const taken = path.join(parent, `proj-ws-${next}`);
    mkdirSync(taken);
    const created = await rest('POST', '/api/workspaces', { repo, interface: 'none', title: 'Retried' });
    const id = created.body.id as number;
    assert.equal(id, next);
    await poll(async () => (await rest('GET', `/api/workspaces/${id}`)).body.phase === 'error', {
      message: 'setup took a directory it found',
    });
    rmSync(taken, { recursive: true });
    await page.goto(`${url}/workspaces/${id}`);
    await page.locator(`[data-workspace-detail="${id}"]`).waitFor();
    await page.locator('[data-pages-view]').focus();
    await settled(page);
    await expectHints(page, ['r: retry', 'x: clean up'], ['g:', 't:']);
    assert((await expectActionKeys(page)).includes('workspace-retry'));
    return restartDuringCheckout(page, async () => {
      await press(page, 'r');
      return id;
    });
  });

  await step('a deliberately closed window stays closed across restart until Open', async () => {
    const { id, window_id, shell_pane, worktree } = retried;
    const windows = (await sessionOf(retried)).windows.length;
    await command(page, { type: 'kill_window', window_id });
    await untilWorkspace(page, id, (ws) => ws.window_id == null && ws.shell_pane == null, 'kept the closed window');
    await restart();
    await page.goto(`${url}/workspaces/${id}`);
    await page.locator(`[data-workspace-detail="${id}"]`).waitFor();
    await command(page, { type: 'create_session', name: 'broadcast-closed' });
    await settled(page);
    const closed = await readWorkspace(id);
    assert.equal(closed.phase, 'active');
    assert.deepEqual(target(closed), [retried.session_id, null, null, worktree, retried.branch]);
    assert.deepEqual(target((await workspace(page, id))!), target(closed));
    const session = await sessionOf(closed);
    assert.equal(session.windows.length, windows - 1);
    assert(!session.windows.some((w) => w.id === window_id || w.panes.some((p) => p.cwd === worktree)));
    const replacement = await openShell(page, closed);
    assert.equal(replacement.session_id, retried.session_id);
    assert.notEqual(replacement.window_id, window_id);
    assert.notEqual(replacement.shell_pane, shell_pane);
    assert.equal((await sessionOf(replacement)).windows.length, windows);
  });

  await step('ordinary cleanup protects a chat with an outstanding question', async () => {
    const title = 'Long workspace ' + 'x'.repeat(90);
    const created = await rest('POST', '/api/workspaces', {
      repo,
      title,
      prompt: 'a question',
      interface: 'chat',
      agent: 'claude',
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = created.body.id;
    await page.goto(`${url}/workspaces/${id}`);
    await untilWorkspace(page, id, (ws) => !!ws.agent?.chat_id, 'chat never started');
    const ws = (await workspace(page, id))!;
    const detail = page.locator(`[data-workspace-detail="${id}"]`);
    const row = page.locator(`[data-workspace-row="${id}"]`);
    const question = '[data-workspace-pane]';
    for (const area of [row, detail]) {
      const request = area.locator(question).filter({ hasText: 'Which color?' });
      await request.getByText('Agent', { exact: true }).waitFor();
    }
    const openAgent = detail.getByRole('button', { name: 'Open agent', exact: true });
    await openAgent.waitFor();
    const blue = detail.getByRole('button', { name: 'Blue', exact: true });
    await blue.waitFor();
    assert(existsSync(path.join(ws.worktree!, 'README.md')));
    await detail.locator('[data-page-action="workspace-clean-up"]').click();
    await detail
      .locator('[data-workspace-reason="programs"]')
      .filter({ hasText: /claude.*still running/i })
      .waitFor();
    assert(existsSync(path.join(ws.worktree!, 'README.md')));
    assert.equal((await rest('GET', `/api/workspaces/${id}`)).body.phase, 'active');
    await blue.waitFor();
    await detail.getByRole('button', { name: 'Keep it', exact: true }).click();
    await page.setViewportSize({ width: 375, height: 720 });
    await detail.locator(question).filter({ hasText: 'Which color?' }).waitFor();
    assert(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await openAgent.focus();
    // Answer without moving keyboard focus off the disappearing action.
    await blue.evaluate((button: HTMLElement) => button.click());
    await detail.locator('[data-workspace-agent="blocked"]').waitFor({ state: 'detached' });
    await waitForAsync(page, () => !!document.activeElement?.closest('[data-page-section="detail"]'));
    await page.goto(`${url}/workspaces`);
    await row.filter({ hasText: title }).waitFor();
    assert.equal(await row.locator('[data-workspace-agent="blocked"]').count(), 0);
    assert(await row.evaluate((el) => el.scrollWidth <= el.clientWidth));
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
console.log('Workspace browser tests passed.');
process.exit(0);
