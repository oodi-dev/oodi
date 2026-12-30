/** Run with `bun browser-test-stack.ts workspaces-promote-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { expectActionKeys, focusName, hasFocus, launchBrowser, pickIn, poll, pressKey, settled, step, tabToIn, testBinary, waitForAsync } from './browser-test-utils';
import type { TaskView, Workspace } from './src/generated/protocol';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
const agents = process.env.OODI_TEST_AGENTS;
const gh = process.env.OODI_TEST_GH;
assert(token, 'OODI_AUTH_TOKEN is required');
assert(agents && gh, 'OODI_TEST_AGENTS and OODI_TEST_GH are required (run through browser-test-stack.ts)');
const headers = { Authorization: `Bearer ${token}` };

// A repository whose origin is on GitHub, rewritten to a local bare
// repository, so the task opens its pull request with the fake `gh`, whose
// checks pass.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-promote-test-')));
const origin = path.join(parent, 'proj.git');
const originUrl = 'https://github.com/test/proj.git';
const repo = path.join(parent, 'proj');
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
mkdirSync(origin, { recursive: true });
git(origin, 'init', '-q', '--bare', '-b', 'main');
mkdirSync(repo);
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.name', 'Test');
git(repo, 'config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'Initial');
git(repo, 'remote', 'add', 'origin', originUrl);
git(repo, 'config', `url.${origin}.insteadOf`, originUrl);
git(repo, 'push', '-q', 'origin', 'main');
mkdirSync(path.join(gh, 'pr'), { recursive: true });
writeFileSync(path.join(gh, 'pr', 'pass'), '');
mkdirSync(agents, { recursive: true });

const store = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { tasks, workspaces } = useStore.getState();
    return { tasks: tasks as TaskView[], workspaces: workspaces as Workspace[] };
  });
const workspace = async (page: Page, id: number) => (await store(page)).workspaces.find((ws) => ws.id === id);
const task = async (page: Page, id: number) => (await store(page)).tasks.find((task) => task.id === id);
const until = <T>(check: () => Promise<T | undefined | false>, message: string, timeout = 60_000) =>
  poll(async () => (await check()) || undefined, { timeout, interval: 200, message }) as Promise<T>;
const rest = async (method: string, route: string, body?: unknown) => {
  const response = await fetch(`${url}${route}`, {
    method,
    headers: { ...headers, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  // Errors are plain text.
  const json = response.headers.get('content-type')?.includes('json');
  return { status: response.status, body: json ? JSON.parse(text) : text || null };
};
/** A chat's state, as `GET /api/panes/{id}/chat` gives it. */
const chat = async (pane: string) => (await rest('GET', `/api/panes/${pane}/chat`)).body;
/** Once the chat in `pane` ended a turn and runs none. */
const turnEnded = (pane: string, what: string) =>
  until(async () => {
    const { status, body } = await rest('GET', `/api/panes/${pane}/chat`);
    // No chat until its host attaches.
    return status === 200 && body.live && body.state.last_turn && !body.state.running;
  }, what);
/** What the fake Claude chats were sent, in order. */
const chatLog = (): Record<string, any>[] =>
  readFileSync(path.join(agents, 'chat-claude.log'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
/** The pane IDs of every pane. */
const panes = (page: Page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore
      .getState()
      .allSessions.flatMap((s: any) => s.windows)
      .flatMap((w: any) => w.panes)
      .map((p: any) => p.id as string);
  });

/** The prompts fake agents were started or prompted with. */
const prompts = () =>
  readdirSync(agents)
    .filter((name) => name.endsWith('.args'))
    .map((name) => readFileSync(path.join(agents, name), 'utf8'));

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const press = (key: string) => pressKey(page, key);

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
try {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState().allSessions.length > 0;
  });

  let ws!: Workspace;
  let worktree!: string;
  await step('a workspace with commits and an idle agent', async () => {
    const created = await rest('POST', '/api/workspaces', { repo, prompt: 'hello there' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.id, 1);
    ws = await until(async () => {
      const ws = await workspace(page, 1);
      return ws?.phase === 'active' && ws.agent?.chat_id ? ws : undefined;
    }, 'W1 never set up');
    worktree = ws.worktree!;
    // The agent answered and waits, in its auto mode.
    await turnEnded(ws.agent!.pane_id!, 'W1’s agent never answered');
    assert.equal((await chat(ws.agent!.pane_id!)).state.info.mode, 'auto');
    writeFileSync(path.join(worktree, 'notes.txt'), 'Found it.\n');
    git(worktree, 'add', 'notes.txt');
    git(worktree, 'commit', '-qm', 'Take notes');
    // Left for the task to commit.
    writeFileSync(path.join(worktree, 'draft.txt'), 'Not yet committed.\n');
    // The base moves on meanwhile; reviews still cover all the workspace did.
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'Later on main');
    git(repo, 'push', '-q', 'origin', 'main');
    assert.notEqual(git(repo, 'rev-parse', 'main'), ws.base_commit);
  });

  await step('Make a task hands it to a task, whose first step goes to its agent', async () => {
    await page.goto(`${url}/workspaces/1`);
    await page.locator('[data-workspace-detail="1"]').waitFor();
    await page.locator('[data-pages-view]').focus();
    await settled(page);
    assert((await expectActionKeys(page)).includes('workspace-promote'));
    await press('t');
    const form = page.getByRole('dialog', { name: 'Make W1 a task' });
    await form.waitFor();
    assert.equal(await form.getByRole('textbox', { name: 'Title' }).inputValue(), 'hello there');
    assert.match(await form.locator('[data-promote-agent]').innerText(), /W1's agent \(.+\) takes the first step/);
    // Neither a repository nor dependencies: the workspace's.
    assert.equal(await form.getByRole('textbox', { name: 'Repository' }).count(), 0);
    // By keyboard: the title has focus first.
    const title = form.getByRole('textbox', { name: 'Title' });
    assert(await hasFocus(title), `the title has focus, not ${await focusName(page)}`);
    await press(`${mod}+a`);
    await page.keyboard.type('Say hello');
    await settled(page);
    // Its agent is switched to the task's mode before it gets the step.
    const mode = form.getByRole('combobox', { name: 'Approval mode' });
    await tabToIn(page, mode, 'the approval mode');
    await pickIn(page, mode, 'Ask');
    await press(`${mod}+Enter`);
    await form.waitFor({ state: 'hidden' });
    await page.waitForURL(/\/tasks\/1$/);
    const promoted = (await task(page, 1))!;
    assert.equal(promoted.workspace, 1);
    assert.equal(promoted.title, 'Say hello');
    assert(promoted.steps[0].adopted, 'a new agent took the first step');
    assert.equal(promoted.implementer_pane, ws.agent!.pane_id);
    assert.equal(promoted.permissions, 'ask');
    assert.deepEqual((await workspace(page, 1))!.owner, { task: 1 });
    assert.equal((await chat(ws.agent!.pane_id!)).state.info.mode, 'default');
    const log = await until(async () => {
      const log = chatLog();
      return log.some((e) => e.prompt?.includes('is now oodi task T1')) && log;
    }, 'the task’s prompt never reached the agent');
    const switched = log.findIndex((e) => e.control?.subtype === 'set_permission_mode' && e.control.mode === 'default');
    const prompted = log.findIndex((e) => e.prompt?.includes('is now oodi task T1'));
    assert(switched >= 0 && switched < prompted, 'the step went to the agent before its mode changed');
    await page.locator('[data-task-detail="1"] [data-task-workspace-link]').getByText('W1').waitFor();
  });

  await step('the pull request is the workspace’s branch, reviewed from where it started', async () => {
    const ready = await until(async () => {
      const t = await task(page, 1);
      return t?.phase === 'ready' ? t : undefined;
    }, 'task T1 never got ready', 120_000);
    // The agent named the branch, as a task's implementer does.
    const branch = readFileSync(path.join(gh, 'pr', 'branch'), 'utf8').trim();
    assert.equal(branch, '1-hello');
    assert.equal(readFileSync(path.join(gh, 'pr', 'base'), 'utf8').trim(), 'main');
    assert.equal((await workspace(page, 1))!.branch, '1-hello');
    // The workspace's commit, the leftover, and the agent's are on it.
    for (const file of ['notes.txt', 'draft.txt', 'hello.txt']) git(origin, 'cat-file', '-e', `1-hello:${file}`);
    assert(ready.pr, 'no pull request');
    const short = ws.base_commit!.slice(0, 12);
    const reviews = prompts().filter((text) => text.includes('Review the changes since the base'));
    assert(reviews.length > 0, 'no review ran');
    for (const review of reviews) assert(review.includes(`git diff ${short}...HEAD`), review);
  });

  await step('canceling with Keep the workspace hands it back', async () => {
    const row = page.locator('[data-workspace-row="1"]');
    await page.goto(`${url}/workspaces/1`);
    await row.getByText('T1', { exact: true }).waitFor();
    const taskGroup = page.getByRole('button', { name: /^Task workspaces \d+$/ });
    await row.locator('[data-workspace-task="1"]').focus();
    await pressKey(page, ' ');
    assert(await hasFocus(taskGroup));
    assert.equal(await row.count(), 0);
    await page.locator('[data-workspace-detail="1"]').waitFor();
    await pressKey(page, ' ');
    await row.waitFor();
    const role = page.locator(`[data-task-agent-panel="${ws.agent!.pane_id}"] [data-task-agent-role]`);
    await role.filter({ hasText: /^Implementer$/ }).waitFor();
    const standalone = await rest('POST', '/api/workspaces', { repo, interface: 'none', title: 'Other work' });
    assert.equal(standalone.status, 200, JSON.stringify(standalone.body));
    const shell = await until(
      async () => (await workspace(page, standalone.body.id))?.shell_pane ?? undefined,
      'no shell',
    );
    await page.getByText('Standalone workspaces', { exact: true }).waitFor();
    const { taskStatus } = await import('./src/lib/tasks');
    const status = taskStatus((await task(page, 1))!);
    for (const place of [row, page.locator('[data-workspace-detail="1"]')])
      await place.getByText(status, { exact: true }).waitFor();
    const path = `/api/panes/${shell}/agent-status`;
    assert.equal((await rest('POST', path, { state: 'blocked', message: 'Other question' })).status, 204);
    await page.locator(`[data-workspace-row="${standalone.body.id}"]`).getByText('Other question').waitFor();
    await page.goto(`${url}/live`);
    await page
      .locator(`[data-agent-row="${shell}"]`)
      .filter({ hasText: `W${standalone.body.id} ·` })
      .waitFor();
    const agent = page.locator(`[data-agent-row="${ws.agent!.pane_id}"]`);
    await agent.filter({ hasText: 'T1 ·' }).waitFor();
    await agent.getByText(/Implementer/).waitFor();
    await agent.locator('[data-agent-eye]').click();
    await page
      .locator(`[data-agent-tile="${ws.agent!.pane_id}"] [data-agent-title]`)
      .filter({ hasText: 'T1' })
      .waitFor();
    assert.equal((await rest('DELETE', path)).status, 204);
    await page.goto(`${url}/tasks/1`);
    await settled(page);
    const detail = page.locator('[data-task-detail="1"]');
    await detail.getByRole('button', { name: 'Cancel task' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Cancel task T1?' });
    await confirm.waitFor();
    await confirm.getByRole('checkbox', { name: 'Keep the workspace' }).click();
    await confirm.getByRole('button', { name: 'Cancel task' }).click();
    const canceled = await until(async () => {
      const t = await task(page, 1);
      return t?.phase === 'canceled' ? t : undefined;
    }, 'task T1 was never canceled');
    assert.equal(canceled.workspace, null);
    assert.equal(canceled.released_workspace, 1);
    const kept = await until(async () => {
      const ws = await workspace(page, 1);
      return ws?.owner == null ? ws : undefined;
    }, 'W1 still belongs to the task');
    assert.equal(kept.phase, 'active');
    assert(existsSync(worktree), 'the worktree went');
    assert.equal(git(worktree, 'branch', '--show-current'), '1-hello');
    // Its agent stays; the task offers no cleanup of it.
    assert((await panes(page)).includes(ws.agent!.pane_id!), 'its agent was closed');
    assert.equal((await chat(ws.agent!.pane_id!)).live, true);
    assert.equal(await detail.getByRole('button', { name: 'Clean up', exact: true }).count(), 0);
    await detail.locator('[data-task-workspace-link]').click();
    await page.waitForURL(/\/workspaces\/1$/);
    await row.waitFor();
    assert.equal(await row.getByText('T1', { exact: true }).count(), 0);
    await role.filter({ hasText: /^Agent$/ }).waitFor();
    await page.locator('[data-workspace-detail="1"]').getByRole('button', { name: 'Make a task' }).waitFor();
  });

  await step('canceling during the first turn stops it, keeping the agent', async () => {
    const pane = ws.agent!.pane_id!;
    const hold = path.join(agents, 'hold-implementer');
    writeFileSync(hold, '');
    const oodi = testBinary();
    const output = execFileSync(oodi, ['workspace', 'promote', '1', '--title', 'Again'], {
      env: { ...process.env, OODI_PANE_ID: '', OODI_API_URL: process.env.OODI_TEST_BACKEND_URL ?? url },
      encoding: 'utf8',
    });
    const id = (await rest('GET', '/api/workspaces/1')).body.owner.task as number;
    assert.equal(output, `${id}\n`);
    const again = await until(async () => await task(page, id), 'the task never showed');
    assert(again.steps[0].adopted);
    // Mid-turn, held before it changes anything.
    await until(async () => (await chat(pane)).state.running && prompts().some((p) => p.includes(`is now oodi task T${id}`)), 'the turn never started');
    const canceled = await rest('POST', `/api/tasks/${id}/action`, { type: 'cancel', keep_workspace: true });
    assert(canceled.status < 300, JSON.stringify(canceled.body));
    // Stopped by the time cancel returns, with its chat.
    const after = await chat(pane);
    assert(after.live && !after.state.running, JSON.stringify(after.state));
    assert.equal(after.state.last_turn.reason, 'interrupted');
    assert.equal((await rest('GET', '/api/workspaces/1')).body.owner, null);
    rmSync(hold);
    // absence: the interrupted turn would rename the branch within a second.
    await Bun.sleep(1500);
    assert.equal(git(worktree, 'branch', '--show-current'), '1-hello');
    assert.equal((await chat(pane)).state.running, false);
  });

  await step('a planning first step commits the workspace’s changes and keeps its agent', async () => {
    const created = await rest('POST', '/api/workspaces', { repo, prompt: 'look around' });
    const id = created.body.id as number;
    const planned = await until(async () => {
      const ws = await workspace(page, id);
      return ws?.phase === 'active' && ws.agent?.chat_id ? ws : undefined;
    }, 'the workspace never set up');
    const pane = planned.agent!.pane_id!;
    await turnEnded(pane, 'its agent never answered');
    writeFileSync(path.join(planned.worktree!, 'idea.txt'), 'An idea.\n');
    // Its branch rename would have Git show every file as new for a moment.
    const hold = path.join(agents, 'hold-implementer');
    writeFileSync(hold, '');
    const request = { title: 'Plan it', plan: { planner: { cli: 'claude' } }, implementer: { cli: 'claude' }, stages: [] };
    const promoted = await rest('POST', `/api/workspaces/${id}/action`, { type: 'promote', task: request });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
    const owner = promoted.body.owner.task as number;
    const implementing = await until(async () => {
      const t = await task(page, owner);
      return t && t.steps.length > 1 && t.implementer_pane ? t : undefined;
    }, 'the implementation never started');
    assert.equal(implementing.steps[0].kind, 'plan');
    assert(implementing.steps[0].adopted);
    assert.notEqual(implementing.implementer_pane, pane);
    // Committed after the plan, before the implementer started.
    assert.equal(git(planned.worktree!, 'status', '--porcelain', '--', 'idea.txt'), '');
    assert.match(git(planned.worktree!, 'log', '-1', '--format=%s', '--', 'idea.txt'), new RegExp(`^Task T${owner}: work from W${id}$`));
    rmSync(hold);
    assert((await panes(page)).includes(pane), 'the workspace’s agent was closed');
    assert.equal((await chat(pane)).live, true);
  });

  await step('a detached checkout is refused until it is on a branch', async () => {
    git(repo, 'tag', 'v1', 'main');
    const created = await rest('POST', '/api/workspaces', { repo, ref: 'v1', interface: 'none' });
    const id = created.body.id as number;
    const detached = await until(async () => {
      const ws = await workspace(page, id);
      return ws?.phase === 'active' ? ws : undefined;
    }, 'the detached workspace never set up');
    const promote = { type: 'promote', task: { title: 'Fix v1', implementer: { cli: 'claude' } } };
    const refused = await rest('POST', `/api/workspaces/${id}/action`, promote);
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.match(refused.body.error, /detached checkout/);
    assert.equal((await rest('GET', `/api/workspaces/${id}`)).body.owner, null);
    git(detached.worktree!, 'switch', '-q', '-c', 'fix-v1');
    const promoted = await rest('POST', `/api/workspaces/${id}/action`, promote);
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
    const owner = promoted.body.owner.task as number;
    assert.equal(promoted.body.branch, 'fix-v1');
    assert.equal(promoted.body.base, 'main');
    const canceled = await rest('POST', `/api/tasks/${owner}/action`, { type: 'cancel', keep_workspace: true });
    assert(canceled.status < 300, JSON.stringify(canceled.body));
    assert.equal((await rest('GET', `/api/workspaces/${id}`)).body.owner, null);
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
console.log('Workspace promotion browser tests passed.');
process.exit(0);
