/** Run with `bun browser-test-stack.ts epic-planner-browser-test.ts`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  checkContrast,
  command,
  expectActionKeys,
  expectPageHints,
  expectEpicScrollClear,
  expectNoSectionRing,
  hasFocus,
  launchBrowser,
  poll,
  pressKey,
  settled,
  step,
  waitForAsync,
  writeConfig,
} from './browser-test-utils';
import { checkReferences } from './epic-reference-checks';
import type { Locator, Page } from 'playwright';
import type { EpicView, NewEpic, Task, Workspace } from './src/generated/protocol';

async function checkFirstTip(form: Locator, name: string) {
  const tip = form.getByRole('button', { name, exact: true });
  await form.page().keyboard.press('Shift+Tab');
  assert(await hasFocus(tip), name);
  const room = await tip.evaluate((button) => {
    let body = button.parentElement!;
    while (getComputedStyle(body).overflowY !== 'auto') body = body.parentElement!;
    const style = getComputedStyle(button);
    const ring = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    return { ring, above: button.getBoundingClientRect().top - body.getBoundingClientRect().top };
  });
  assert(room.ring > 0 && room.above >= room.ring, `${name}: ${JSON.stringify(room)}`);
  await form.page().keyboard.press('Tab');
}

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
const agents = process.env.OODI_TEST_AGENTS;
assert(token, 'OODI_AUTH_TOKEN is required');
assert(agents, 'OODI_TEST_AGENTS is required (run through browser-test-stack.ts)');
mkdirSync(agents, { recursive: true });
const headers = { Authorization: `Bearer ${token}` };

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-planner-test-')));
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

// The planner runs the fake agent in a terminal. The workspaces setting tells the reload.
writeConfig(
  '[chat]\ndefault-agent = "codex"\n\n[epics]\ninterface = "terminal"\nagent = "claude"\n\n[workspaces]\nstale-after-days = 30.5\n',
);

const rest = async (method: string, route: string, body?: unknown) => {
  const response = await fetch(`${url}${route}`, {
    method,
    headers: { ...headers, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Errors are plain text.
  }
  return { status: response.status, body: parsed };
};
type TaskSummary = Pick<Task, 'id' | 'title' | 'epic' | 'phase' | 'limit_wait'>;
const tasks = async () => (await rest('GET', '/api/tasks')).body as TaskSummary[];
const workspaces = async () => (await rest('GET', '/api/workspaces')).body as Workspace[];
const planner = async (epic: number) =>
  (await workspaces()).find(
    (ws) => ws.owner && 'epic' in ws.owner && ws.owner.epic === epic && ws.phase !== 'cleaned_up',
  );
const planner4 = () => planner(4);
const agentFile = (name: string) => path.join(agents, name);
const read = (name: string) => readFileSync(agentFile(name), 'utf8');

const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  assert(found, 'not shown');
  return found;
};
/** The epic page's planner panel for `pane`, once it shows the agent. */
const plannerPanel = async (page: Page, epic: number, pane: string) => {
  const panel = page.locator(`[data-epic-page="${epic}"] [data-task-agent-panel="${pane}"]`);
  await panel.locator(`[data-task-agent="${pane}"]`).waitFor({ timeout: 30_000 });
  return panel;
};

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
try {
  const errors: string[] = [];
  const startsSent: { id: number; action: unknown }[] = [];
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/ws/control') return;
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.includes('"start_planner"')) return;
      const msg = JSON.parse(payload);
      if (msg.type === 'epic_action' && msg.action.type === 'start_planner') startsSent.push(msg);
    });
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/s/0`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await waitForAsync(page, async () => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    const { config, allSessions } = useStore.getState();
    return config?.workspace_stale_after_days === 30.5 && allSessions.length > 0;
  });

  await step('an epic starts its planner in a workspace of its repository', async () => {
    const other = await rest('POST', '/api/epics', { title: 'Other' });
    assert.equal(other.status, 200, String(other.body));
    writeFileSync(agentFile('other-epic'), 'E1');
    const created = await rest('POST', '/api/epics', { title: 'Ship it', repo, planner: true });
    assert.equal(created.status, 200, String(created.body));
    await poll(async () => (await planner(2))?.phase === 'active', { timeout: 30_000, message: 'no planner' });
    const ws = (await planner(2))!;
    assert.equal(ws.repo_root, repo);
    assert.equal(ws.agent?.interface, 'terminal');
  });

  await step('the planner drafts tasks in its epic only, and starts none', async () => {
    await poll(() => existsSync(agentFile('planner-start')), { timeout: 30_000, message: 'the planner never ran' });
    assert.equal(read('epic-planner-pane').trim(), (await planner(2))!.agent?.pane_id);
    const drafts = (await tasks()).filter((t) => t.title === 'Planned');
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].epic, 2);
    assert.equal(drafts[0].phase, 'draft');
    assert.match(read('planner-elsewhere'), /outside its epic/);
    assert.match(read('planner-start'), /doesn't let its planner start/);
    assert.deepEqual(
      (await tasks()).map((t) => t.title),
      ['Planned'],
    );
  });

  await step('the Workspaces tab lists it as the epic’s planner', async () => {
    await page.goto(`${url}/workspaces`);
    const ws = (await planner(2))!;
    await page.locator(`[data-workspace-row="${ws.id}"] [data-workspace-planner]`).getByText('E2 planner').waitFor();
    const planners = page.getByRole('button', { name: /^Epic planners \d+$/ });
    await planners.click();
    await page.locator(`[data-workspace-row="${ws.id}"]`).waitFor({ state: 'detached' });
    assert.equal(await planners.getAttribute('aria-expanded'), 'false');
    await planners.press('Enter');
    await page.locator(`[data-workspace-row="${ws.id}"]`).waitFor();
  });

  await step('the planner hears of a finished task', async () => {
    const id = (await tasks())[0].id;
    const canceled = await rest('POST', '/api/epics/2/action', { type: 'cancel_all' });
    assert.equal(canceled.status, 200, String(canceled.body));
    await poll(() => existsSync(agentFile('planner-news')), { timeout: 30_000, message: 'no news' });
    const news = read('planner-news');
    assert.match(news, new RegExp(`## T${id} Planned: canceled`));
    assert.match(news, /The epic's tasks now/);
  });

  await step('a refused planner start stays in view on a short touch screen', async () => {
    const phone = await browser.newPage({
      viewport: { width: 390, height: 450 },
      hasTouch: true,
      storageState: await context.storageState(),
    });
    await phone.goto(`${url}/epics/1`);
    await phone.getByRole('button', { name: 'Start planner', exact: true }).tap();
    const form = phone.getByRole('dialog', { name: 'Start planner' });
    assert(!(await form.locator('[data-submit-hint]').isVisible()));
    await checkContrast(form, 'Start planner on a phone');
    await checkFirstTip(form, 'About Primary repository');
    const starts = form.getByRole('checkbox', { name: 'Planner may start tasks' });
    await starts.tap();
    assert(await starts.isChecked());
    const input = form.getByRole('textbox', { name: 'Primary repository' });
    await input.fill('proj');
    await form.getByRole('button', { name: 'Start planner' }).tap();
    const error = form.getByText(/neither an absolute path nor a URL/);
    await error.waitFor();
    await settled(phone);
    const visible = await error.evaluate(
      (node) =>
        new Promise<number>((resolve) => {
          const observer = new IntersectionObserver(([entry]) => {
            observer.disconnect();
            resolve(entry.intersectionRatio);
          });
          observer.observe(node);
        }),
    );
    assert(visible > 0.99, `only ${visible * 100}% of the refusal is visible`);
    await checkContrast(form, 'Start planner with error');
    assert.equal(await input.inputValue(), 'proj');
    await phone.close();
  });

  await step('a late planner refusal shows one toast naming its epic after Escape', async () => {
    const client = await context.newPage();
    let release: (() => void) | undefined;
    await client.routeWebSocket(/\/ws\/control/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((frame) => {
        const msg = JSON.parse(frame.toString());
        if (msg.type === 'epic_action' && msg.action.type === 'start_planner') {
          release = () => server.send(frame);
        } else server.send(frame);
      });
    });
    await client.goto(`${url}/epics/1`);
    const form = client.getByRole('dialog', { name: 'Start planner' });
    const error = /neither an absolute path nor a URL/;
    const toast = client.locator('[data-toast-id]').filter({ hasText: error });
    for (const leave of [false, true]) {
      release = undefined;
      await client.getByRole('button', { name: 'Start planner', exact: true }).click();
      await form.getByRole('textbox', { name: 'Primary repository' }).fill('proj');
      await form.getByRole('button', { name: 'Start planner' }).click();
      const send = await poll(() => release, { message: 'no planner request' });
      await pressKey(client, 'Escape');
      await form.waitFor({ state: 'hidden' });
      if (leave) {
        await client.locator('[data-epic-row="2"]').getByText('Ship it').click();
        await client.locator('[data-epic-page="2"]').waitFor();
      }
      // The retry dismissed the first refusal, so the next toast is this one's.
      await toast.waitFor({ state: 'detached' });
      send();
      await toast.waitFor();
      assert.match(await toast.innerText(), /E1/);
      assert.equal(await toast.count(), 1);
    }
    await client.close();
  });

  await step('a late close refusal follows the user in a toast', async () => {
    const client = await context.newPage();
    let reopens = 0;
    let reply: ((error: string) => void) | undefined;
    await client.routeWebSocket(/\/ws\/control/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((frame) => {
        const msg = JSON.parse(frame.toString());
        if (msg.type === 'epic_action' && msg.action.type === 'close') {
          reply = (error) => socket.send(JSON.stringify({ type: 'command_result', request_id: msg.request_id, error }));
        } else if (msg.type === 'epic_action' && msg.action.type === 'reopen') {
          reopens++;
          socket.send(JSON.stringify({ type: 'command_result', request_id: msg.request_id, error: null }));
        } else server.send(frame);
      });
    });
    await client.goto(`${url}/epics/2`);
    const actions = client.locator('[data-epic-page="2"] [data-epic-actions]');
    const navigate = (route: string) => client.evaluate(async (route) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().navigateFn(route);
    }, route);
    const holdClose = async () => {
      reply = undefined;
      await actions.getByRole('button', { name: 'Close', exact: true }).click();
      await client.getByRole('alertdialog').getByRole('button', { name: 'Close epic' }).click();
      return poll(() => reply, { message: 'no close request' });
    };
    for (const route of ['/tasks', '/epics/1', 'editor']) {
      const release = await holdClose();
      if (route === 'editor') {
        await client.getByRole('tab', { name: /^Docs/ }).click();
        await client.locator('[data-epic-doc="index.md"] [data-page-action="epic-doc-open"]').click();
        await client.locator('[data-epic-editor]').waitFor();
      } else {
        await navigate(route);
        await client.locator(route === '/tasks' ? '[data-pages-view="tasks"]' : '[data-epic-page="1"]').waitFor();
      }
      release('E2 has unfinished tasks (task T31, task T32): cancel them, or close with --cancel-tasks');
      const toast = client.locator('[data-toast-id]').filter({ hasText: /unfinished tasks/i });
      await toast.waitFor();
      await settled(client);
      assert.equal(await toast.count(), 1);
      const text = await toast.innerText();
      assert.match(text, /E2/);
      assert.match(text, /T31, T32/);
      assert.doesNotMatch(text, /--|task T/);
      await toast.getByRole('button', { name: 'Dismiss notification' }).click();
      await toast.waitFor({ state: 'hidden' });
      if (route === 'editor') await client.locator('[data-epic-editor-close]').click();
      else await navigate('/epics/2');
      await actions.waitFor();
    }

    // A pending Close survives leaving Epics, and its refusal shows on the page opened since.
    const pending = await holdClose();
    await navigate('/tasks');
    await client.locator('[data-pages-view="tasks"]').waitFor();
    await navigate('/epics/2');
    const closing = actions.getByRole('button', { name: 'Close', exact: true });
    await closing.waitFor();
    assert(await closing.isDisabled());
    pending('E2 is busy');
    const busy = client.locator('[data-toast-id]').filter({ hasText: 'E2 is busy' });
    await busy.waitFor();
    assert(await closing.isEnabled());

    // Closing commits before planner cleanup finishes. Simulate a failure after that commit.
    const release = await holdClose();
    await busy.waitFor({ state: 'detached' });
    await client.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      state.setEpics(state.epics.map((epic: EpicView) => epic.id === 2 ? { ...epic, state: 'closed' } : epic));
    });
    const reopen = actions.getByRole('button', { name: 'Reopen' });
    await reopen.waitFor();
    await actions.getByText(/Cleaning up planner workspace W/).waitFor();
    await client.locator('[data-pages-view]').focus();
    await pressKey(client, 'x');
    assert.equal(reopens, 0, 'x must wait for the close reply');
    assert(await reopen.isDisabled());
    release("E2 is closed, but its planner's workspace wasn't cleaned up: busy. Close the epic again to retry.");
    await actions.getByText(/reopen it and close it again to retry cleanup/).waitFor();
    assert(await reopen.isEnabled());
    const cleanup = client.locator('[data-toast-id]').filter({ hasText: /Reopen the epic, then close it again/ });
    await cleanup.waitFor();
    assert.match(await cleanup.innerText(), /E2/);
    assert.equal(await actions.getByRole('button', { name: 'Delete' }).count(), 0);
    await pressKey(client, 'x');
    assert.equal(reopens, 1, 'x reopens after cleanup fails');
    await client.close();
  });

  await step('closing checks the planner worktree before cleanup and deletion', async () => {
    const { id, worktree } = (await planner(2))!;
    assert(worktree);
    const file = path.join(worktree, 'uncommitted.txt');
    writeFileSync(file, 'Keep this change', { flag: 'wx' });
    await page.goto(`${url}/epics/2`);
    const actions = page.locator('[data-epic-actions]');
    await actions.getByText(`To delete this epic, close it first to clean up planner workspace W${id}.`).waitFor();
    assert.equal(await actions.getByRole('button', { name: 'Delete' }).count(), 0);
    await page.locator('[data-pages-view]').focus();
    await pressKey(page, 'd');
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    await page.locator('[data-task-group-toggle="finished"]').click();
    await actions.getByRole('button', { name: 'Close', exact: true }).click();
    const prompt = page.getByRole('alertdialog', { name: 'Close E2?' });
    await prompt.waitFor();
    const original = await page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const state = useStore.getState();
      state.setWorkspaces(state.workspaces.filter((ws: Workspace) => ws.id !== id));
      return state.workspaces as Workspace[];
    }, id);
    await prompt.waitFor({ state: 'hidden' });
    await page.evaluate(async (workspaces) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setWorkspaces(workspaces);
    }, original);
    await settled(page);
    const close = async () => {
      await actions.getByRole('button', { name: 'Close', exact: true }).click();
      const confirm = page.getByRole('alertdialog', { name: 'Close E2?' });
      await confirm.getByText(`Closing stops the planner and cleans up W${id}.`, { exact: false }).waitFor();
      await confirm.getByRole('button', { name: 'Close epic' }).click();
      await settled(page);
    };
    await close();
    const refusal = page.locator('[data-toast-id]').filter({ hasText: /1 file has uncommitted changes/ });
    await refusal.waitFor();
    assert.equal(await refusal.count(), 1);
    assert.match(await refusal.innerText(), /E2/);
    assert.doesNotMatch(await refusal.innerText(), /--/);
    assert(await actions.getByRole('button', { name: 'Close', exact: true }).isEnabled());
    assert.equal(readFileSync(file, 'utf8'), 'Keep this change');
    rmSync(file);
    await close();
    await refusal.waitFor({ state: 'detached' });
    await actions.getByRole('button', { name: 'Reopen' }).waitFor();
    await actions.getByRole('button', { name: 'Delete' }).waitFor();
    await poll(async () => (await workspaces()).find((ws) => ws.id === id)?.phase === 'cleaned_up', {
      timeout: 30_000,
      message: 'never cleaned up',
    });
    assert.equal(await planner(2), undefined);
  });

  await step('a workspace becomes a planner’s beside what was typed in its shell', async () => {
    const created = await rest('POST', '/api/workspaces', { repo, title: 'Research', interface: 'none' });
    assert.equal(created.status, 200, String(created.body));
    const id = (created.body as Workspace).id;
    let shell = '';
    await poll(
      async () => {
        const ws = (await workspaces()).find((w) => w.id === id);
        shell = ws?.phase === 'active' ? (ws.shell_pane ?? '') : '';
        return !!shell;
      },
      { timeout: 30_000, message: 'W never set up' },
    );
    const status = `/api/panes/${shell}/agent-status`;
    const question = `Which runner should handle ${'x'.repeat(120)}?`;
    assert.equal((await rest('POST', status, { state: 'blocked', message: question })).status, 204);
    const tablet = await browser.newPage({
      viewport: { width: 780, height: 720 }, hasTouch: true, colorScheme: 'light',
      storageState: await context.storageState(),
    });
    await tablet.goto(`${url}/needs-you`);
    const row = tablet.locator(`[data-blocked-agent="${shell}"]`);
    await row.getByText(question).waitFor();
    assert.match(await row.innerText(), new RegExp(`W${id} Research`));
    const filter = tablet.getByRole('searchbox', { name: 'Filter tasks and agents' });
    await filter.fill('absent');
    await tablet.getByRole('heading', { name: 'No tasks or agents match the filter.' }).waitFor();
    await filter.fill(`W${id} runner`);
    await row.waitFor();
    const rect = await box(row);
    assert(rect.x >= 0 && rect.x + rect.width <= 780 && rect.height >= 44, JSON.stringify(rect));
    assert(await tablet.locator('[data-task-list]').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await row.tap();
    await tablet.waitForURL(/\/s\//);
    await tablet.close();
    assert.equal((await rest('DELETE', status)).status, 204);

    // Typed, never sent: the planner mustn't run it.
    const marker = path.join(parent, 'unsent');
    const typed = await rest('POST', `/api/panes/${shell}/input`, { text: `touch ${marker}` });
    assert.equal(typed.status, 200, String(typed.body));
    const adopted = await rest('POST', '/api/epics', { title: 'Adopted', from_workspace: id });
    assert.equal(adopted.status, 200, String(adopted.body));
    const ws = (await planner(3))!;
    assert.equal(ws.id, id);
    assert.notEqual(ws.agent?.pane_id, shell);
    // Its own pane, split beside the shell.
    await poll(() => read('epic-planner-pane').trim() === ws.agent?.pane_id, {
      timeout: 30_000,
      message: 'the planner never ran there',
    });
    assert(!existsSync(marker), 'the unsent command ran');
  });

  await step('Needs you opens the planner pane beside the original shell', async () => {
    const ws = (await planner(3))!;
    const pane = ws.agent!.pane_id!;
    const status = `/api/panes/${pane}/agent-status`;
    await page.goto(`${url}/needs-you`);
    // Let the fake planner's Stop hook finish before setting its next request.
    await waitForAsync(page, async (pane) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().allSessions.some((s: any) =>
        s.windows.some((w: any) => w.panes.some((p: any) => p.id === pane && p.agent_status.state === 'done')),
      );
    }, pane, 30_000);
    await command(page, { type: 'select_pane', session_id: ws.session_id!, pane_id: ws.shell_pane! });
    assert.equal((await rest('POST', status, { state: 'blocked', agent: 'claude', message: 'Which milestone?' })).status, 204);
    const row = page.locator(`[data-blocked-agent="${pane}"]`);
    await row.getByText('Which milestone?').waitFor();
    assert.match(await row.innerText(), /E3 planner Adopted/);
    await page.getByRole('searchbox', { name: 'Filter tasks and agents' }).fill('E3 milestone');
    await pressKey(page, 'ArrowDown');
    assert(await row.evaluate((el) => el.contains(document.activeElement)));
    await pressKey(page, 'Enter');
    await page.waitForURL(/\/s\//);
    const atPlanner = () =>
      waitForAsync(
        page,
        async (pane) => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const s = useStore.getState();
          const session = s.allSessions.find(
            (item: any) => item.name === decodeURIComponent(location.pathname.split('/')[2]),
          );
          return session && s.getActivePaneId(session.id) === pane;
        },
        pane,
      );
    await atPlanner();
    const shellStatus = `/api/panes/${ws.shell_pane}/agent-status`;
    assert.equal(
      (await rest('POST', shellStatus, { state: 'blocked', agent: 'claude', message: 'Shell question' })).status,
      204,
    );
    for (const route of [`workspaces/${ws.id}`, 'live']) {
      await command(page, { type: 'select_pane', session_id: ws.session_id!, pane_id: ws.shell_pane! });
      await page.goto(`${url}/${route}`);
      if (route === 'live') {
        const agent = page.locator(`[data-agent-row="${pane}"]`);
        await agent.filter({ hasText: 'Which milestone?' }).waitFor();
        assert.match(await agent.innerText(), /E3 planner/);
        const shell = page.locator(`[data-agent-row="${ws.shell_pane}"]`);
        await shell.filter({ hasText: 'Shell question' }).waitFor();
        assert.match(await shell.innerText(), new RegExp(`W${ws.id}`));
        assert.doesNotMatch(await shell.innerText(), /E3 planner/);
        await agent.locator('button:not([aria-pressed])').click();
      } else {
        for (const area of ['row', 'detail']) {
          const place = page.locator(`[data-workspace-${area}="${ws.id}"]`);
          await place.locator(`[data-workspace-pane="${pane}"]`).filter({ hasText: 'Which milestone?' }).waitFor();
          await place
            .locator(`[data-workspace-pane="${ws.shell_pane}"]`)
            .filter({ hasText: 'Shell question' })
            .waitFor();
        }
        await page.getByRole('button', { name: 'Open planner', exact: true }).click();
      }
      await page.waitForURL(/\/s\//);
      await atPlanner();
    }
    assert.equal((await rest('DELETE', shellStatus)).status, 204);
    assert.equal((await rest('DELETE', status)).status, 204);
  });

  await step('the New epic form starts a planner once it has a repository', async () => {
    await page.goto(`${url}/epics`);
    await page.getByRole('button', { name: 'New epic' }).first().click();
    const form = page.getByRole('dialog', { name: 'New epic' });
    await form.waitFor();
    await form.getByRole('textbox', { name: 'Title' }).fill('From the form');
    const planner = form.getByRole('checkbox', { name: 'Start a planner' });
    assert(await planner.isDisabled(), 'a planner needs a repository');
    await form.getByRole('textbox', { name: 'Primary repository' }).fill(repo);
    assert.equal(await form.getByRole('checkbox', { name: 'Planner may start tasks' }).count(), 0);
    await planner.click();
    await form.getByRole('checkbox', { name: 'Planner may start tasks' }).waitFor();
    const agent = form.getByRole('combobox', { name: 'Planner agent' });
    await agent.getByText('Claude Code').waitFor();
    // Removing the epic default while the form is open exposes the chat default.
    writeConfig('[chat]\ndefault-agent = "codex"\n\n[epics]\ninterface = "terminal"\n');
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().config?.epics_agent === null;
    });
    await settled(page);
    assert.match(await agent.innerText(), /Codex/);
    await agent.click();
    await page.getByRole('option', { name: 'Claude Code', exact: true }).click();
    const model = form.getByRole('combobox', { name: 'Model' });
    await model.getByText('Default (Fake Opus)').waitFor();
    await model.click();
    await page.getByRole('option', { name: /^Fake Opus/ }).click();
    await form.getByRole('combobox', { name: 'Effort' }).click();
    await page.getByRole('option', { name: 'max', exact: true }).click();
    // The create request starts it, so it starts even if the tab goes away before the reply.
    const request = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/epics');
    await form.getByRole('button', { name: 'Create epic' }).click();
    const sent = (await request).postDataJSON() as NewEpic;
    assert.equal(sent.agent, 'claude');
    assert.equal(sent.model, 'fake-opus');
    assert.equal(sent.effort, 'max');
    assert.equal(sent.planner, true);
    assert.equal(sent.planner_starts, false);
    await form.waitFor({ state: 'hidden' });
    await page.waitForURL(/\/epics\/4$/);
    const section = page.locator('[data-epic-page="4"] [data-epic-planner]');
    await page.locator('[data-epic-page="4"] [data-epic-planner="running"]').waitFor({ timeout: 30_000 });
    const row = page.locator('[data-epic-row="4"] [data-epic-row-planner="running"]');
    for (const planner of [section, row]) {
      await planner.getByText('Planner running', { exact: true }).waitFor();
      assert.equal(await planner.locator('[data-badge]').count(), 0);
    }
    const ws = (await planner4())!;
    assert.equal(ws.repo_root, repo);
    await section.locator(`[data-epic-planner-workspace="${ws.id}"]`).waitFor();
    await section.locator(`[data-epic-planner-pane="${ws.agent?.pane_id}"]`).waitFor();
    await section.getByText(/Claude Code · fake-opus · max effort/).waitFor();
    await section.getByText('May start tasks').waitFor();
    const epic = (await rest('GET', '/api/epics/4')).body as { planner_starts: boolean };
    assert.equal(epic.planner_starts, false);
  });

  await step('the planner shows beside the details, or below its section on a narrow page', async () => {
    const pane = (await planner4())!.agent!.pane_id!;
    const epicPage = page.locator('[data-epic-page="4"]');
    const panel = await plannerPanel(page, 4, pane);
    assert.equal(await panel.locator('[data-task-agent-role]').textContent(), 'Planner');
    const terminal = panel.locator(`[data-task-agent="${pane}"]`);
    await terminal.evaluate((el) => el.setAttribute('data-kept', ''));
    // Beside: to the details' right, at the page's full height.
    const whole = await box(page.locator('[data-page-section="detail"]'));
    const section = await box(epicPage.locator('[data-epic-planner]'));
    const tabs = await box(epicPage.getByRole('tablist', { name: 'Epic sections' }));
    const agent = await box(panel);
    assert(agent.x >= section.x + section.width && agent.x >= tabs.x + tabs.width, JSON.stringify({ agent, section }));
    assert(Math.abs(agent.y - whole.y) < 1, JSON.stringify({ agent, whole }));
    assert(Math.abs(agent.y + agent.height - (whole.y + whole.height)) < 1, JSON.stringify({ agent, whole }));
    const checkTasks = async () => {
      await page.locator('[data-pages-view]').focus();
      await pressKey(page, '1');
      // The planner can be running before it creates the row expectEpicScrollClear clones.
      await epicPage.locator('[data-task-row]').filter({ hasText: 'Planned' }).waitFor();
      // A populated tab normally gives focus to its selected row.
      await epicPage.locator('[data-page-section="tasks"]').focus();
      await expectNoSectionRing(page, 'tasks');
      await epicPage.locator('[data-task-row]').first().waitFor();
      await expectEpicScrollClear(page);
    };
    await checkTasks();
    // In forced colors the detail's outline must paint above the terminal.
    await page.emulateMedia({ forcedColors: 'active' });
    await page.keyboard.press('Shift');
    const detail = page.locator('[data-page-section="detail"]');
    await detail.focus();
    await settled(page);
    const ring = await box(detail);
    const pixel = async (x: number) =>
      (await page.screenshot({ clip: { x, y: ring.y + ring.height * 0.75, width: 1, height: 1 } })).toString('base64');
    assert.equal(await pixel(ring.x + ring.width - 1), await pixel(ring.x), "the terminal covers the detail's ring");
    assert.notEqual(await pixel(ring.x + ring.width - 8), await pixel(ring.x));
    await page.emulateMedia({ forcedColors: 'none' });
    // Narrow: one column, between the planner's section and the tabs.
    await page.setViewportSize({ width: 760, height: 900 });
    // Stacked at once, the page still moves as the epic list goes, then the nav rail.
    await page.locator('[data-page-section="list"]').waitFor({ state: 'detached' });
    await page.locator('nav.btm-side-nav').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => {
      const page = document.querySelector('[data-epic-page="4"]');
      const panel = page?.querySelector('[data-task-agent-panel]')?.getBoundingClientRect();
      const section = page?.querySelector('[data-epic-planner]')?.getBoundingClientRect();
      const tabs = page?.querySelector('[role="tablist"]')?.getBoundingClientRect();
      return !!panel && !!section && !!tabs && panel.top >= section.bottom && tabs.top >= panel.bottom;
    });
    const stacked = await box(panel);
    const details = await box(epicPage.locator('[data-epic-planner]'));
    assert(Math.abs(stacked.x - details.x) < 1, JSON.stringify({ stacked, details }));
    await checkTasks();
    // One tree for both: the same terminal.
    assert.equal(await panel.locator('[data-kept]').count(), 1);
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForFunction(() => {
      const page = document.querySelector('[data-epic-page="4"]');
      const panel = page?.querySelector('[data-task-agent-panel]')?.getBoundingClientRect();
      const section = page?.querySelector('[data-epic-planner]')?.getBoundingClientRect();
      return !!panel && !!section && panel.left >= section.right;
    });
    assert.equal(await panel.locator('[data-kept]').count(), 1);
  });

  await step('the page starts a new agent in the planner’s workspace once its agent is gone', async () => {
    const ws = (await planner4())!;
    const old = ws.agent!.pane_id!;
    const closed = await rest('DELETE', `/api/panes/${old}`);
    assert.equal(closed.status < 300, true, String(closed.body));
    const section = page.locator('[data-epic-page="4"] [data-epic-planner="stopped"]');
    await section.waitFor();
    // No agent, no split.
    await page.locator('[data-epic-page="4"] [data-task-agent-panel]').waitFor({ state: 'detached' });
    await section.getByRole('button', { name: 'Start new agent' }).click();
    const form = page.getByRole('dialog', { name: 'Start new agent' });
    await form.getByText(`Workspace W${ws.id}`).waitFor();
    await poll(() => hasFocus(form.getByRole('combobox', { name: 'Planner agent' })), { message: 'focus on agent' });
    await checkFirstTip(form, 'About the workspace');
    assert.equal(await form.getByRole('textbox', { name: 'Primary repository' }).count(), 0);
    await form.getByRole('combobox', { name: 'Planner agent' }).getByText('Claude Code').waitFor();
    await form.getByRole('combobox', { name: 'Model' }).getByText('Fake Opus', { exact: true }).waitFor();
    await form.getByRole('combobox', { name: 'Effort' }).getByText('max').waitFor();
    await pressKey(page, 'ControlOrMeta+Enter');
    await poll(
      async () => {
        const pane = (await planner4())?.agent?.pane_id;
        return !!pane && pane !== old && read('epic-planner-pane').trim() === pane;
      },
      { timeout: 30_000, message: 'no new planner agent' },
    );
    const restarted = (await planner4())!;
    assert.equal(restarted.id, ws.id);
    assert.equal(restarted.agent?.model, 'fake-opus');
    assert.equal(restarted.agent?.effort, 'max');
    await page.locator('[data-epic-page="4"] [data-epic-planner="running"]').waitFor({ timeout: 30_000 });
    await plannerPanel(page, 4, (await planner4())!.agent!.pane_id!);
  });

  await step('an agent that exits while its pane stays counts as gone', async () => {
    const ws = (await planner4())!;
    const pane = ws.agent!.pane_id!;
    rmSync(agentFile('epic-planner-pane'));
    // Typed in the planner's terminal on the epic page.
    const panel = await plannerPanel(page, 4, pane);
    // The terminal shows once its replay has; a click before then leaves focus elsewhere.
    await panel.locator(`[data-task-terminal="${pane}"]`).click();
    await page.waitForFunction((pane) => !!document.activeElement?.closest(`[data-task-terminal="${pane}"]`), pane);
    await page.keyboard.press('Control+c');
    const section = page.locator('[data-epic-page="4"] [data-epic-planner="stopped"]');
    await section.waitFor({ timeout: 30_000 });
    await panel.waitFor({ state: 'detached' });
    const row = page.locator('[data-epic-row="4"] [data-epic-row-planner="stopped"]');
    for (const planner of [section, row]) {
      await planner.locator('[data-badge="warning"]', { hasText: 'Planner stopped' }).waitFor();
    }
    // Its pane is still there to go to.
    await section.locator(`[data-epic-planner-pane="${pane}"]`).waitFor();
    await section.getByRole('button', { name: 'Start new agent' }).click();
    const form = page.getByRole('dialog', { name: 'Start new agent' });
    await form.getByRole('combobox', { name: 'Model' }).click();
    await page.getByRole('option', { name: /^Default/ }).click();
    await form.getByRole('button', { name: 'Start new agent' }).click();
    await form.waitFor({ state: 'hidden' });
    assert.equal(((await rest('GET', '/api/epics/4')).body as EpicView).planner_agent?.model, null);

    await poll(() => existsSync(agentFile('epic-planner-pane')), {
      timeout: 30_000,
      message: 'no new planner agent',
    });
    await page.locator('[data-epic-page="4"] [data-epic-planner="running"]').waitFor({ timeout: 30_000 });
  });

  await step('the page starts a planner, asking for a repository, and shows a refusal', async () => {
    const created = await rest('POST', '/api/epics', { title: 'No repo yet' });
    assert.equal(created.status, 200, String(created.body));
    await page.goto(`${url}/epics/5`);
    const section = page.locator('[data-epic-page="5"] [data-epic-planner="none"]');
    await section.getByRole('button', { name: 'Start planner' }).click();
    const form = page.getByRole('dialog', { name: 'Start planner' });
    const start = form.getByRole('button', { name: 'Start planner' });
    assert(await start.isDisabled(), 'a planner needs a repository');
    await checkFirstTip(form, 'About Primary repository');
    const input = form.getByRole('textbox', { name: 'Primary repository' });
    await input.fill('proj');
    const agent = form.getByRole('combobox', { name: 'Planner agent' });
    await agent.getByText('Codex').waitFor();
    await agent.click();
    await page.getByRole('option', { name: 'Claude Code', exact: true }).click();
    const model = form.getByRole('combobox', { name: 'Model' });
    await model.getByText('Default (Fake Opus)').waitFor();
    await model.click();
    await page.getByRole('option', { name: /^Fake Opus/ }).click();
    const effort = form.getByRole('combobox', { name: 'Effort' });
    await effort.click();
    await page.getByRole('option', { name: 'max', exact: true }).click();
    const starts = form.getByRole('checkbox', { name: 'Planner may start tasks' });
    await starts.press('Space');
    assert(await starts.isChecked());
    await form.getByRole('button', { name: 'About Planner may start tasks' }).click();
    const tip = page.getByRole('tooltip').filter({ hasText: 'Lets the planner start tasks' });
    await tip.waitFor();
    await pressKey(page, 'Escape');
    await tip.waitFor({ state: 'hidden' });
    assert(await form.isVisible());
    assert.equal(startsSent.filter((msg) => msg.id === 5).length, 0);
    await start.click();
    await form.getByText(/neither an absolute path nor a URL/).waitFor();
    assert.equal(await input.inputValue(), 'proj');
    assert(await starts.isChecked());
    assert.match(await model.innerText(), /Fake Opus/);
    assert.match(await effort.innerText(), /max/);
    await input.fill(repo);
    await start.click();
    await form.waitFor({ state: 'hidden' });
    await page.locator('[data-epic-page="5"] [data-epic-planner="running"]').waitFor({ timeout: 30_000 });
    const epic = (await rest('GET', '/api/epics/5')).body as EpicView;
    const requests = startsSent.filter((msg) => msg.id === 5).map((msg) => msg.action);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1], {
      type: 'start_planner',
      agent: 'claude',
      model: 'fake-opus',
      effort: 'max',
      repo,
      planner_starts: true,
    });
    assert.deepEqual(epic.planner_agent, { cli: 'claude', model: 'fake-opus', effort: 'max' });
    assert.equal(epic.repo, repo);
    assert.equal(epic.planner_starts, true);
    // So the task it starts runs.
    await poll(async () => (await tasks()).some((t) => t.epic === 5 && t.title === 'Started' && t.phase !== 'draft'), {
      timeout: 30_000,
      message: 'the planner started no task',
    });
  });

  await step('the planner appends reviews via CLI, REST and MCP but cannot remove one', async () => {
    await poll(() => existsSync(agentFile('planner-remove')), {
      timeout: 30_000,
      message: 'the planner never finished its review commands',
    });
    const started = (await tasks()).find((t) => t.epic === 5 && t.title === 'Started')!;
    const detail = (await rest('GET', `/api/tasks/${started.id}`)).body as Task;
    assert.deepEqual(
      detail.stages.map((stage) => stage.reviewer?.cli ?? 'self'),
      ['codex', 'self', 'claude'],
      [read('planner-add'), read('planner-rest'), read('planner-mcp')].join('\n'),
    );
    assert.match(read('planner-remove'), /planner.*can't remove reviews/);
  });

  await step('a planner switches held launches and a paused implementation via REST, MCP and CLI', async () => {
    const launch = async (via: string) => {
      const made = await rest('POST', '/api/tasks', {
        title: `Switch ${via}`,
        repo,
        epic: 5,
        interface: 'chat',
        implementer: { cli: 'claude' },
        stages: via === 'CLI' ? [{ reviewer: null }] : [],
      });
      assert.equal(made.status, 200, JSON.stringify(made.body));
      const { id } = made.body as { id: number };
      await poll(async () => !!(await tasks()).find((t) => t.id === id)?.limit_wait, {
        timeout: 30_000,
        message: `${via} never reached a usage hold`,
      });
      return (await rest('GET', `/api/tasks/${id}`)).body as Task & { worktree: string };
    };
    const paused = await launch('CLI');
    assert.equal(paused.limit_wait?.step, 0);
    const held = [await launch('REST'), await launch('MCP')];
    for (const task of held) assert.equal(task.limit_wait?.step, null);
    const pane = (await planner(5))!.agent!.pane_id!;
    const sent = await rest('POST', `/api/panes/${pane}/prompt`, { prompt: 'Switch the held providers', wait: false });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    await poll(() => existsSync(agentFile('switch-cli')), { timeout: 30_000, message: 'no switch commands' });
    assert.equal(read('switch-rest'), '');
    assert.match(read('switch-mcp'), /"text":"ok"/);
    assert.equal(read('switch-cli'), '');
    for (const task of [...held, paused]) {
      await poll(async () => (await tasks()).find((t) => t.id === task.id)?.phase === 'ready', {
        timeout: 60_000,
        message: `${task.title} never finished`,
      });
      const detail = (await rest('GET', `/api/tasks/${task.id}`)).body as typeof task;
      assert.equal(detail.limit_wait, null);
      assert.equal(detail.worktree, task.worktree);
      assert.equal(detail.implementer.cli, 'codex');
      assert.equal(detail.steps[0].attempts.length, task === paused ? 1 : 0);
      assert.equal(detail.steps[0].chat?.agent, 'codex');
      assert(detail.steps[0].report);
      if (task === paused) {
        assert.equal(readFileSync(path.join(task.worktree, 'partial.txt'), 'utf8'), 'Started before the usage limit.\n');
        assert.equal(detail.implementer.model, 'fake-gpt');
        assert.equal(detail.implementer.effort, 'high');
        assert.notEqual(detail.steps[0].pane_id, task.steps[0].pane_id);
        assert.equal(detail.steps[1].kind, 'self_review');
        assert.equal(detail.steps[1].pane_id, detail.steps[0].pane_id);
        assert.equal(detail.steps[1].agent.cli, 'codex');
        assert.match(read('chat-codex.log'), /A usage limit interrupted this step/);
      }
    }
  });

  await step('after three resolutions the planner can request one more via CLI, REST or MCP', async () => {
    const gh = process.env.OODI_TEST_GH;
    assert(gh, 'the stack must provide a fake forge');
    mkdirSync(path.join(gh, 'pr'), { recursive: true });
    for (const flag of ['conflict', 'pass']) writeFileSync(path.join(gh, 'pr', flag), '');
    const origin = path.join(parent, 'origin.git');
    const remote = 'https://github.com/test/moving-base.git';
    git('init', '-q', '--bare', '-b', 'main', origin);
    git('config', `url.${origin}.insteadOf`, remote);
    git('remote', 'add', 'origin', remote);
    git('push', '-q', 'origin', 'main');
    const made = await rest('POST', '/api/tasks', {
      title: 'Moving base',
      repo,
      epic: 5,
      interface: 'tui',
      implementer: { cli: 'claude' },
      stages: [],
      outcome: { type: 'pull_request', merge: 'manual' },
    });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const { id } = made.body as { id: number };
    writeFileSync(agentFile('conflicting-task'), String(id));
    const current = async () => (await rest('GET', `/api/tasks/${id}`)).body as Task;
    const ready = async (count: number) => {
      await poll(
        async () => {
          const task = await current();
          return (
            task.steps.length === count &&
            task.phase === 'ready' &&
            task.pr?.status === 'open' &&
            !task.pr.conflicts &&
            task.pr.head === task.steps.at(-1)?.head
          );
        },
        { timeout: 60_000, message: `step ${count} did not finish` },
      );
    };
    const request = async (epic: number, via: string) => {
      const pane = (await planner(epic))!.agent!.pane_id;
      const sent = await rest('POST', `/api/panes/${pane}/prompt`, {
        prompt: `Resolve conflicts via ${via}`,
        wait: false,
      });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      const file = `resolve-${epic}-${via}`;
      await poll(() => existsSync(agentFile(file)), { timeout: 30_000, message: `no ${via} response` });
      return read(file);
    };
    await ready(1);
    // The fake forge calls any branch behind main conflicting.
    for (let round = 1; round <= 6; round++) {
      writeFileSync(path.join(repo, 'base.txt'), `Base ${round}\n`);
      git('add', 'base.txt');
      git('commit', '-qm', `Move main ${round}`);
      git('push', '-q', 'origin', 'main');
      if (round > 3) {
        await poll(async () => (await current()).attention?.reason === 'conflicts', {
          timeout: 30_000,
          message: 'the runner never handed conflicts back',
        });
        const via = ['CLI', 'REST', 'MCP'][round - 4];
        assert.match(await request(4, via), /outside its epic/);
        assert.equal((await current()).steps.length, round);
        const response = await request(5, via);
        if (via === 'MCP') assert.match(response, /"text":"ok"/);
        else assert.equal(response, '');
      }
      await ready(round + 1);
      const task = await current();
      const step = task.steps[round];
      assert.equal(step.kind, 'resolve_conflicts');
      assert.equal(step.pane_id, task.implementer_pane);
      assert.equal(git('show', `${step.head}:base.txt`), `Base ${round}`);
      assert.deepEqual(task.outcome, { type: 'pull_request', merge: 'manual' });
      assert.equal(task.merge_requested_at, null);
    }
    assert.doesNotMatch(readFileSync(path.join(gh, 'log'), 'utf8'), /^pr merge |dequeuePullRequest/m);
  });

  await step('a closed epic starts no planner', async () => {
    await page.goto(`${url}/epics/1`);
    await page.getByRole('button', { name: 'Start planner', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'Start planner' });
    await form.waitFor();
    const closed = await rest('POST', '/api/epics/1/action', { type: 'close' });
    assert.equal(closed.status, 200, String(closed.body));
    await form.waitFor({ state: 'hidden' });
    const section = page.locator('[data-epic-page="1"] [data-epic-planner="none"]');
    await section.getByText('Reopen the epic to start a planner.').waitFor();
    assert.equal(await section.getByRole('button', { name: 'Start planner' }).count(), 0);
  });

  await step("a planner whose setup failed is retried with r, as a workspace's is", async () => {
    const created = await rest('POST', '/api/epics', {
      title: 'Missing repo',
      repo: path.join(parent, 'missing'),
      planner: true,
    });
    assert.equal(created.status, 200, String(created.body));
    const id = (created.body as { id: number }).id;
    await page.goto(`${url}/epics/${id}`);
    const section = page.locator(`[data-epic-page="${id}"] [data-epic-planner="failed"]`);
    await section.waitFor({ timeout: 30_000 });
    await section.locator('[data-badge="error"]', { hasText: 'Planner setup failed' }).waitFor();
    await page.locator('[data-pages-view]').focus();
    await settled(page);
    await expectPageHints(page, ['r: retry planner setup'], ['p:']);
    assert((await expectActionKeys(page)).includes('epic-planner-retry'));
    await pressKey(page, 'r');
    const retry = page.getByRole('dialog', { name: 'Retry setup' });
    await retry.getByText(`Workspace W${(await planner(id))!.id}`).waitFor();
    await retry.getByRole('button', { name: 'Retry setup' }).click();
    await retry.waitFor({ state: 'hidden' });
    assert.equal(startsSent.filter((msg) => msg.id === id).length, 1);
    await section.waitFor({ timeout: 30_000 });
  });

  await checkReferences(page, { url, repo, agents, rest });

  await step('a chat planner shows its chat beside the details, which takes messages', async () => {
    writeConfig('[epics]\ninterface = "chat"\nagent = "claude"\n\n[workspaces]\nstale-after-days = 31.5\n');
    await waitForAsync(page, async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      return useStore.getState().config?.workspace_stale_after_days === 31.5;
    });
    const created = await rest('POST', '/api/epics', { title: 'Chatty', repo, planner: true });
    assert.equal(created.status, 200, String(created.body));
    const id = (created.body as { id: number }).id;
    await page.goto(`${url}/epics/${id}`);
    await page.locator(`[data-epic-page="${id}"] [data-epic-planner="running"]`).waitFor({ timeout: 30_000 });
    const pane = (await planner(id))!.agent!.pane_id!;
    const panel = await plannerPanel(page, id, pane);
    const input = panel.getByRole('combobox', { name: 'Message', exact: true });
    await input.waitFor({ timeout: 30_000 });
    const section = await box(page.locator(`[data-epic-page="${id}"] [data-epic-planner]`));
    assert((await box(panel)).x >= section.x + section.width, 'the chat is beside the details');
    await input.click();
    await page.keyboard.type('hello from the epic page');
    await page.keyboard.press('Enter');
    await panel.getByText('You said: hello from the epic page').waitFor({ timeout: 30_000 });
    // <prefix> <prefix> presses the prefix in the composer, and leaves no prefix armed.
    await panel.locator('[data-chat-pane]').evaluate((chat) => {
      const keys: string[] = [];
      (window as unknown as { composerKeys: string[] }).composerKeys = keys;
      chat.addEventListener('keydown', (e) => {
        if (e.key !== 'Control' && (e.target as Element).closest('[contenteditable="true"], textarea'))
          keys.push(`${e.ctrlKey ? 'C-' : ''}${e.key}`);
      });
    });
    await input.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+a');
    assert.deepEqual(await page.evaluate(() => (window as unknown as { composerKeys: string[] }).composerKeys), [
      'C-a',
    ]);
    assert.equal(
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        return useStore.getState().prefixActive;
      }),
      false,
    );
    // So `c` is typed, not new-window.
    await page.keyboard.type('c');
    await waitForAsync(page, async () => {
      const input = document.querySelector<HTMLTextAreaElement>('[data-chat-pane] [data-chat-input] textarea');
      return input?.value === 'c';
    });
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
console.log('Epic planner browser tests passed.');
process.exit(0);
