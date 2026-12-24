/** Run with `bun browser-test-stack.ts new-dialog-browser-test.ts`. */
// The New dialog keeps each form's unfinished input until it's created, saved, or discarded.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright';
import { checkContrast, command, focusName, hasFocus, launchBrowser, poll, pressKey, setColorScheme, settled, step, watchNotifications } from './browser-test-utils';
import type { EpicView, TaskView, Workspace } from './src/generated/protocol';
import type { NewKind, NewRequest } from './src/lib/newItem';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-new-test-')));
const repo = path.join(parent, 'proj');
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.com');
writeFileSync(path.join(repo, 'README.md'), '# Proj\n');
git('add', '.');
git('commit', '-qm', 'Initial');
// Tasks here never get past setup, so no agent runs.
const missing = (name: string) => path.join(parent, `missing-${name}`);
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
const page = await context.newPage();
const errors: string[] = [];

const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const post = async <T>(route: string, body: object): Promise<T> => {
  const response = await fetch(`${url}/api/${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
  assert(response.ok, `${route}: ${response.status}`);
  return (await response.json()) as T;
};
const store = <K extends 'tasks' | 'epics' | 'workspaces'>(key: K) =>
  page.evaluate(async (key) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState()[key];
  }, key) as Promise<{ tasks: TaskView[]; epics: EpicView[]; workspaces: Workspace[] }[K]>;
const go = async (to: string, on = page) => {
  await on.evaluate(async (to) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().navigateFn(to);
  }, to);
  await settled(on);
};
/** Opens the dialog as an entry point does. */
const request = async (request: NewRequest, on = page) => {
  await on.evaluate(async (request) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    useStore.getState().setNewRequested(request);
  }, request);
  await form(request.kind, on).waitFor();
  await settled(on);
};
const connect = async (on: Page, to = '/tasks') => {
  on.on('pageerror', (error) => errors.push(error.message));
  await on.goto(`${url}${to}`);
  const access = on.getByLabel('Access token');
  await access.or(on.locator('[data-pages-view]')).first().waitFor();
  if (await access.isVisible()) {
    await access.fill(token);
    await on.getByRole('button', { name: 'Connect', exact: true }).click();
  }
  await on.locator('[data-pages-view]').waitFor();
  await settled(on);
};

const form = (kind: NewKind, on = page) => on.locator(`[data-new-form="${kind}"]`);
const dialogOf = (on = page) => on.locator('[data-new-dialog]');
const hidden = (on = page) => dialogOf(on).waitFor({ state: 'hidden' });
const field = (kind: NewKind, name: string | RegExp, on = page) => form(kind, on).getByRole('textbox', { name });
const button = (kind: NewKind, name: string, on = page) => form(kind, on).getByRole('button', { name, exact: true });
const picker = (kind: NewKind, name: string, on = page) => form(kind, on).getByRole('combobox', { name });
const conflict = (kind: NewKind, on = page) => form(kind, on).locator('[data-preset-conflict]');
const tab = (name: string, on = page) => dialogOf(on).getByRole('tab', { name });
const choose = async (from: Locator, option: string | RegExp) => {
  await from.click();
  await from.page().getByRole('option', { name: option }).first().click();
  await settled(from.page());
};
const focused = async (locator: Locator, what: string) => {
  const on = locator.page();
  await poll(() => hasFocus(locator), { message: `${what} has no focus: ${await focusName(on)}` });
};
/** Escape, with the pointer clear, as a tooltip would take the key. */
const escape = async (on = page) => {
  await on.mouse.move(0, 0);
  await on.locator('[role="tooltip"]:popover-open').waitFor({ state: 'detached' });
  await pressKey(on, 'Escape');
};
const dismiss = async (on = page) => {
  await escape(on);
  await hidden(on);
};
const discard = async (kind: NewKind, on = page) => {
  await button(kind, 'Discard', on).click();
  const alert = on.getByRole('alertdialog', { name: `Discard this ${kind}?` });
  await alert.getByRole('button', { name: 'Discard' }).click();
  await alert.waitFor({ state: 'hidden' });
  await settled(on);
};

try {
  await connect(page);
  const newTask = page.getByRole('button', { name: 'New task', exact: true }).first();

  await step('every dismissal keeps the form and gives focus back', async () => {
    const title = field('task', 'Title');
    const dismissals: [string, () => Promise<unknown>][] = [
      ['Escape', () => escape()],
      ['Close', () => dialogOf().getByRole('button', { name: 'Close' }).click()],
      ['a click outside', () => page.mouse.click(20, 500)],
    ];
    let typed = '';
    for (const [name, close] of dismissals) {
      await newTask.click();
      await focused(title, 'the title');
      assert.equal(await title.inputValue(), typed, `before ${name}`);
      typed = `Kept by ${name}`;
      await title.fill(typed);
      await close();
      await hidden();
      await focused(newTask, 'New task');
    }
    // Leaving for a window, with the dialog open.
    await go('/s/0');
    await go('/tasks');
    await newTask.click();
    assert.equal(await title.inputValue(), typed);
    await title.fill('Kept by Back');
    await page.goBack();
    await hidden();
    await go('/tasks');
    await newTask.click();
    assert.equal(await title.inputValue(), 'Kept by Back');
    await discard('task');
    await focused(title, 'the title');
    assert.equal(await title.inputValue(), '');
    await dismiss();
  });

  await step('only a press that starts and ends outside dismisses', async () => {
    const title = field('task', 'Title');
    await newTask.click();
    await title.fill('Selected by dragging');
    const box = (await title.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(20, 500, { steps: 5 });
    await page.mouse.up();
    await settled(page);
    assert(await form('task').isVisible(), 'a selection dragged out of the title');
    // An open menu takes the first press.
    const approval = picker('task', 'Approval mode');
    await approval.click();
    await page.getByRole('option').first().waitFor();
    await page.mouse.click(20, 500);
    await page.getByRole('option').first().waitFor({ state: 'hidden' });
    assert(await form('task').isVisible(), 'a press that closed a menu');
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().showToast('Over the dialog', 'error', { persistent: true });
    });
    const toast = page.locator('[data-toast-id]').filter({ hasText: 'Over the dialog' });
    const dismissToast = toast.getByRole('button', { name: 'Dismiss notification' });
    await dismissToast.waitFor();
    await settled(page);
    const point = await dismissToast.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2,
        y = box.top + box.height / 2;
      return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    });
    assert(point);
    await page.mouse.click(point.x, point.y);
    await toast.waitFor({ state: 'detached' });
    assert(await form('task').isVisible(), 'a press on a notification');
    assert(await dialogOf().evaluate((el) => el.matches(':modal') && el.contains(document.activeElement)));
    assert.equal(await title.inputValue(), 'Selected by dragging');
    await page.mouse.click(20, 500);
    await hidden();
    await focused(newTask, 'New task');
    await newTask.click();
    assert.equal(await title.inputValue(), 'Selected by dragging');
    await discard('task');
    await dismiss();
  });

  await command(page, {
    type: 'create_task',
    task: {
      ...(await page.evaluate(async () => (await import('/src/lib/tasks.ts' as string)).emptySpec())),
      title: 'Upstream',
      repo: missing('upstream'),
    },
    draft: true,
    dependencies: [],
    epic: null,
  });
  const upstream = (await poll(async () => (await store('tasks')).find((t) => t.title === 'Upstream')))!.id;
  const alpha = await post<EpicView>('epics', { title: 'Alpha', body: '' });
  const beta = await post<EpicView>('epics', { title: 'Beta', body: '' });
  await poll(async () => (await store('epics')).length === 2);

  /** Fills all three forms with something besides their defaults. */
  const fillAll = async () => {
    await request({ kind: 'task' });
    await field('task', 'Title').fill('Kept task');
    await field('task', 'Description').fill('Its description.\nTwo lines.');
    await field('task', 'Repository').fill(missing('kept'));
    await field('task', 'Base branch').fill('develop');
    await form('task').getByRole('radio', { name: 'Terminals' }).click();
    await choose(picker('task', 'Approval mode'), 'Ask');
    await choose(picker('task', 'Epic'), 'E1 Alpha');
    await form('task').locator('[data-dependency-add] [role="combobox"]').click();
    await page.getByRole('option', { name: `T${upstream} Upstream` }).click();
    await choose(picker('task', `If T${upstream} is canceled`), 'start anyway');
    await form('task').getByRole('checkbox', { name: 'Plan first' }).click();
    await choose(picker('task', 'Implementer agent'), 'Codex');
    await button('task', 'Add stage').click();
    await choose(picker('task', 'Stage 2 reviewer agent'), 'Claude Code');
    await choose(picker('task', 'Merging'), 'Merge once checks pass');
    await tab('Epic').click();
    await field('epic', 'Title').fill('Kept epic');
    await field('epic', 'Goal').fill('Its goal.');
    await field('epic', 'Primary repository').fill(repo);
    await form('epic').getByRole('checkbox', { name: 'Start a planner' }).click();
    await form('epic').getByRole('checkbox', { name: 'Planner may start tasks' }).click();
    await choose(picker('epic', 'Planner agent'), 'Codex');
    await tab('Workspace').click();
    await field('workspace', 'Repository').fill(repo);
    await choose(picker('workspace', 'Check out'), 'A branch by name');
    await field('workspace', /^Branch/).fill('kept-branch');
    await field('workspace', 'Base branch').fill('main');
    await field('workspace', 'Prompt').fill('Kept prompt');
    await field('workspace', 'Title').fill('Kept workspace');
    await choose(picker('workspace', 'First agent'), 'Codex');
  };
  const expectTask = async () => {
    assert.equal(await field('task', 'Title').inputValue(), 'Kept task');
    assert.equal(await field('task', 'Description').inputValue(), 'Its description.\nTwo lines.');
    assert.equal(await field('task', 'Repository').inputValue(), missing('kept'));
    assert.equal(await field('task', 'Base branch').inputValue(), 'develop');
    await form('task').getByRole('radio', { name: 'Terminals', checked: true }).waitFor();
    await picker('task', 'Approval mode').getByText('Ask').waitFor();
    await picker('task', 'Epic').getByText('E1 Alpha').waitFor();
    await picker('task', `If T${upstream} is canceled`).getByText('start anyway').waitFor();
    assert(await form('task').getByRole('checkbox', { name: 'Plan first' }).isChecked());
    await picker('task', 'Implementer agent').getByText('Codex').waitFor();
    await picker('task', 'Stage 2 reviewer agent').getByText('Claude Code').waitFor();
    await picker('task', 'Merging').getByText('Merge once checks pass').waitFor();
  };
  const expectEpic = async () => {
    assert.equal(await field('epic', 'Title').inputValue(), 'Kept epic');
    assert.equal(await field('epic', 'Goal').inputValue(), 'Its goal.');
    assert.equal(await field('epic', 'Primary repository').inputValue(), repo);
    assert(await form('epic').getByRole('checkbox', { name: 'Start a planner' }).isChecked());
    assert(await form('epic').getByRole('checkbox', { name: 'Planner may start tasks' }).isChecked());
    await picker('epic', 'Planner agent').getByText('Codex').waitFor();
  };
  const expectWorkspace = async () => {
    assert.equal(await field('workspace', 'Repository').inputValue(), repo);
    assert.equal(await field('workspace', /^Branch/).inputValue(), 'kept-branch');
    assert.equal(await field('workspace', 'Base branch').inputValue(), 'main');
    assert.equal(await field('workspace', 'Prompt').inputValue(), 'Kept prompt');
    assert.equal(await field('workspace', 'Title').inputValue(), 'Kept workspace');
    await picker('workspace', 'First agent').getByText('Codex').waitFor();
  };

  await step('three filled forms survive navigation, and open on the kind asked for', async () => {
    await fillAll();
    await dismiss();
    await go('/s/0');
    await go('/usage');
    await request({ kind: 'epic' });
    await expectEpic();
    await tab('Task').click();
    await expectTask();
    await dismiss();
    await go('/workspaces');
    await request({ kind: 'workspace' });
    await expectWorkspace();
    await dismiss();
    // Nothing was created, and nothing was stored where other tabs or accounts could read it.
    assert.deepEqual((await store('tasks')).map((t) => t.title), ['Upstream']);
    assert.equal((await store('epics')).length, 2);
    assert.equal((await store('workspaces')).length, 0);
    const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    assert(!stored.includes('Kept') && !stored.includes('kept'), stored);
  });

  await step('other browser tabs have forms of their own', async () => {
    const [opened] = await Promise.all([context.waitForEvent('page'), page.evaluate(() => void window.open('/tasks'))]);
    await connect(opened);
    for (const kind of ['task', 'epic', 'workspace'] as const) {
      await request({ kind }, opened);
      assert.equal(await field(kind, 'Title', opened).inputValue(), '');
      assert(await button(kind, 'Discard', opened).isDisabled());
    }
    await field('workspace', 'Title', opened).fill('Theirs');
    await dismiss(opened);
    await opened.close();
    await request({ kind: 'workspace' });
    await expectWorkspace();
    await dismiss();
  });

  await step('a failed request keeps the form; a retry clears only it', async () => {
    await page.route('**/api/epics', (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 500, body: 'Not today' }) : route.fallback(),
    );
    await go('/epics');
    await request({ kind: 'epic' });
    await form('epic').getByRole('checkbox', { name: 'Start a planner' }).click();
    await button('epic', 'Create epic').click();
    await form('epic').getByText('Not today').waitFor();
    assert.equal(await field('epic', 'Title').inputValue(), 'Kept epic');
    await dismiss();
    await request({ kind: 'epic' });
    assert.equal(await field('epic', 'Title').inputValue(), 'Kept epic');
    assert.equal(await field('epic', 'Goal').inputValue(), 'Its goal.');
    await page.unroute('**/api/epics');
    await button('epic', 'Create epic').click();
    await hidden();
    await poll(async () => (await store('epics')).some((e) => e.title === 'Kept epic'));
    await request({ kind: 'epic' });
    assert.equal(await field('epic', 'Title').inputValue(), '');
    assert.equal(await field('epic', 'Goal').inputValue(), '');
    assert.equal(await form('epic').getByText('Not today').count(), 0);
    assert(await button('epic', 'Discard').isDisabled());
    await tab('Task').click();
    await expectTask();
    await tab('Workspace').click();
    await expectWorkspace();
    await dismiss();
  });

  await step('a kept task its epic refuses stays, and can leave the epic', async () => {
    const act = async (type: 'close' | 'reopen') => {
      const response = await fetch(`${url}/api/epics/${alpha.id}/action`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ type }),
      });
      assert(response.ok, await response.text());
    };
    await act('close');
    await poll(async () => (await store('epics')).find((e) => e.id === alpha.id)?.state === 'closed');
    await request({ kind: 'task' });
    await button('task', 'Create task').click();
    await form('task').getByText("Can't create the task").waitFor();
    await expectTask();
    await dismiss();
    await act('reopen');
    await request({ kind: 'task' });
    await expectTask();
    await dismiss();
    // Deleted elsewhere, as this tab hears of it.
    await page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { epics, setEpics } = useStore.getState();
      setEpics(epics.filter((e: { id: number }) => e.id !== id));
    }, alpha.id);
    await request({ kind: 'task' });
    await picker('task', 'Epic').getByText(`E${alpha.id} (deleted)`).waitFor();
    await choose(picker('task', 'Epic'), 'None');
    await dismiss();
  });

  await step('Save as draft clears only the task', async () => {
    await request({ kind: 'task' });
    assert.equal(await field('task', 'Title').inputValue(), 'Kept task');
    await button('task', 'Save as draft').click();
    await hidden();
    const saved = (await poll(async () => (await store('tasks')).find((t) => t.title === 'Kept task')))!;
    assert.equal(saved.phase, 'draft');
    assert.deepEqual(saved.dependencies, [{ task: upstream, on_cancel: 'unblock' }]);
    await request({ kind: 'task' });
    assert.equal(await field('task', 'Title').inputValue(), '');
    assert.equal(await form('task').locator('[data-task-dependency]').count(), 0);
    await tab('Workspace').click();
    await expectWorkspace();
    await dismiss();
  });

  await step('Discard asks, and resets only the form shown', async () => {
    await request({ kind: 'epic' });
    await field('epic', 'Title').fill('Another epic');
    await tab('Workspace').click();
    await button('workspace', 'Discard').click();
    const alert = page.getByRole('alertdialog', { name: 'Discard this workspace?' });
    await alert.getByRole('button', { name: 'Keep editing' }).click();
    await alert.waitFor({ state: 'hidden' });
    await expectWorkspace();
    await discard('workspace');
    await focused(field('workspace', 'Repository'), 'the repository');
    assert.equal(await field('workspace', 'Title').inputValue(), '');
    assert.equal(await field('workspace', 'Prompt').inputValue(), '');
    await picker('workspace', 'Check out').getByText('A new branch').waitFor();
    await tab('Epic').click();
    assert.equal(await field('epic', 'Title').inputValue(), 'Another epic');
    await discard('epic');
    await dismiss();
  });

  await step('an unfinished task asks before it moves to another epic', async () => {
    const third = (await store('epics')).find((e) => e.title === 'Kept epic')!;
    await go('/tasks');
    await request({ kind: 'task', epic: beta.id });
    await field('task', 'Title').fill('Which epic');
    await field('task', 'Repository').fill(missing('which'));
    await dismiss();
    // From nowhere in particular, or the same epic: nothing to ask.
    for (const same of [{ kind: 'task' }, { kind: 'task', epic: beta.id }] as NewRequest[]) {
      await request(same);
      assert.equal(await conflict('task').count(), 0);
      await focused(field('task', 'Title'), 'the title');
      await dismiss();
    }
    const tasks = (await store('tasks')).length;
    await request({ kind: 'task', epic: third.id });
    const keep = conflict('task').getByRole('button', { name: `Keep E${beta.id}` });
    await focused(keep, 'the first choice');
    // Until it's answered, nothing is submitted, and the submit key leads back to it.
    assert(await button('task', 'Create task').isDisabled());
    assert(await button('task', 'Save as draft').isDisabled());
    await field('task', 'Title').focus();
    await pressKey(page, `${mod}+Enter`);
    await focused(keep, 'the first choice');
    assert.equal((await store('tasks')).length, tasks);
    await picker('task', 'Epic').getByText(`E${beta.id} Beta`).waitFor();
    // Dismissed without an answer, the task stays where it was, and it's asked again.
    await dismiss();
    await request({ kind: 'task', epic: third.id });
    await keep.click();
    await focused(field('task', 'Title'), 'the title');
    await picker('task', 'Epic').getByText(`E${beta.id} Beta`).waitFor();
    assert.equal(await conflict('task').count(), 0);
    await dismiss();
    // Answered, it isn't asked again.
    await request({ kind: 'task', epic: third.id });
    assert.equal(await conflict('task').count(), 0);
    await dismiss();
    await request({ kind: 'task', epic: beta.id });
    assert.equal(await conflict('task').count(), 0);
    await dismiss();
    await request({ kind: 'task', epic: third.id });
    await conflict('task').getByRole('button', { name: `Move to E${third.id}` }).click();
    await picker('task', 'Epic').getByText(`E${third.id} Kept epic`).waitFor();
    assert.equal(await field('task', 'Title').inputValue(), 'Which epic');
    await button('task', 'Save as draft').click();
    await hidden();
    const saved = (await poll(async () => (await store('tasks')).find((t) => t.title === 'Which epic')))!;
    assert.equal(saved.epic, third.id);
  });

  await step('a report hands an unfinished task its repository, branch, and dependency only when chosen', async () => {
    const fromReport = { id: upstream, repo, base: 'main' };
    await request({ kind: 'task' });
    await field('task', 'Title').fill('From elsewhere');
    await field('task', 'Repository').fill(missing('elsewhere'));
    await dismiss();
    await request({ kind: 'task', epic: beta.id, fromReport });
    assert.equal(await field('task', 'Repository').inputValue(), missing('elsewhere'));
    assert.equal(await form('task').locator('[data-task-dependency]').count(), 0);
    await conflict('task').getByRole('button', { name: `Use T${upstream}` }).click();
    assert.equal(await field('task', 'Title').inputValue(), 'From elsewhere');
    assert.equal(await field('task', 'Repository').inputValue(), repo);
    assert.equal(await field('task', 'Base branch').inputValue(), 'main');
    await form('task').locator(`[data-task-dependency="${upstream}"]`).waitFor();
    await picker('task', 'Epic').getByText('E2 Beta').waitFor();
    // Discarded, it starts from the report again.
    await discard('task');
    assert.equal(await field('task', 'Title').inputValue(), '');
    assert.equal(await field('task', 'Repository').inputValue(), repo);
    await form('task').locator(`[data-task-dependency="${upstream}"]`).waitFor();
    await dismiss();
    // Untouched, it takes the next opening's defaults.
    await request({ kind: 'task' });
    assert.equal(await form('task').locator('[data-task-dependency]').count(), 0);
    await dismiss();
  });

  await step('an unfinished epic or workspace asks before it changes repository', async () => {
    for (const kind of ['epic', 'workspace'] as const) {
      const name = kind === 'epic' ? 'Primary repository' : 'Repository';
      await request({ kind, repo: missing('first') });
      assert.equal(await field(kind, name).inputValue(), missing('first'));
      await field(kind, 'Title').fill(`Which ${kind}`);
      await dismiss();
      // Opened for another form, it isn't asked about.
      await request({ kind: 'task' });
      await tab(kind === 'epic' ? 'Epic' : 'Workspace').click();
      assert.equal(await conflict(kind).count(), 0);
      await dismiss();
      await request({ kind, repo });
      assert.equal(await field(kind, name).inputValue(), missing('first'));
      assert(await button(kind, `Create ${kind}`).isDisabled());
      await conflict(kind).getByRole('button', { name: 'Switch repository' }).click();
      assert.equal(await field(kind, name).inputValue(), repo);
      assert.equal(await field(kind, 'Title').inputValue(), `Which ${kind}`);
      assert(await button(kind, `Create ${kind}`).isEnabled());
      await discard(kind);
      await dismiss();
    }
  });

  await step('a late reply closes no later opening, and clears no newer edits', async () => {
    let posts = 0;
    let reply!: () => void;
    await page.route('**/api/workspaces', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      posts++;
      await new Promise<void>((resolve) => (reply = resolve));
      await route.fulfill({ status: 200, json: { id: 900 + posts, title: 'Late' } });
    });
    for (const edited of [true, false]) {
      await go('/s/0');
      await go('/tasks');
      await request({ kind: 'epic' });
      await field('epic', 'Title').fill('Beside it');
      await tab('Workspace').click();
      await field('workspace', 'Repository').fill(repo);
      await field('workspace', 'Title').fill('Late');
      const before = posts;
      await button('workspace', 'Create workspace').click();
      await poll(() => posts === before + 1);
      // Busy, it stays open against every dismissal, and can't be discarded.
      assert(await button('workspace', 'Discard').isDisabled());
      await escape();
      await dialogOf().getByRole('button', { name: 'Close' }).click();
      await page.mouse.click(20, 500);
      await settled(page);
      assert(await form('workspace').isVisible());
      // Leaving the pages closes it all the same.
      await page.goBack();
      await hidden();
      await go('/tasks');
      await request({ kind: 'workspace' });
      assert.equal(await field('workspace', 'Title').inputValue(), 'Late');
      if (edited) await field('workspace', 'Title').fill('Newer');
      reply();
      await page.getByText(`Workspace W${900 + posts} setting up: Late`).first().waitFor();
      await poll(async () => (await field('workspace', 'Title').inputValue()) === (edited ? 'Newer' : ''));
      await settled(page);
      assert(await form('workspace').isVisible(), 'the later opening stays');
      assert.match(page.url(), /\/tasks$/);
      assert.equal(posts, before + 1);
      if (edited) await discard('workspace');
      await tab('Epic').click();
      assert.equal(await field('epic', 'Title').inputValue(), 'Beside it');
      await dismiss();
    }
    await page.unroute('**/api/workspaces');
    await request({ kind: 'epic' });
    await discard('epic');
    await dismiss();
  });

  await step('a failure out of view is told once, without what was entered or answered', async () => {
    const own = await context.newPage();
    // Holds new tasks, to send as they were or for an epic that isn't there.
    await own.addInitScript(() => {
      const w = window as any;
      w.held = [];
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        const msg = typeof data === 'string' ? JSON.parse(data) : null;
        if (msg?.type !== 'create_task') return send.call(this, data);
        w.held.push((refuse: boolean) => send.call(this, JSON.stringify(refuse ? { ...msg, epic: 99999 } : msg)));
      };
    });
    await connect(own);
    const { sent, queued } = await watchNotifications(own);
    const posts: ((status: number) => Promise<void>)[] = [];
    let abort = () => Promise.resolve();
    for (const route of ['epics', 'workspaces'])
      await own.route(`**/api/${route}`, async (held) => {
        if (held.request().method() !== 'POST') return held.fallback();
        await new Promise<void>((resolve, reject) => {
          abort = () => held.abort().then(resolve, reject);
          posts.push((status) =>
            (status === 200
              ? held.fulfill({ status, json: { id: 950, title: 'Private title' } })
              : held.fulfill({ status, body: 'Private detail' })
            ).then(resolve, reject),
          );
        });
      });
    const heldTasks = () => own.evaluate(() => (window as any).held.length as number);
    const cases = [
      { kind: 'task', submit: 'Create task', what: 'create the task', doing: 'creating the task' },
      { kind: 'task', submit: 'Save as draft', what: 'save the draft', doing: 'saving the draft' },
      { kind: 'epic', submit: 'Create epic', what: 'create the epic', doing: 'creating the epic' },
      { kind: 'workspace', submit: 'Create workspace', what: 'create the workspace', doing: 'creating the workspace' },
    ] as const;
    type Case = (typeof cases)[number];
    const isBusy = (kind: NewKind) => form(kind, own).locator('button[aria-busy="true"]:not([role="combobox"])');
    const submit = async ({ kind, submit }: Case) => {
      const before = (await heldTasks()) + posts.length;
      await button(kind, submit, own).click();
      await poll(async () => (await heldTasks()) + posts.length === before + 1);
      await isBusy(kind).waitFor({ state: 'attached' });
    };
    /** Answers the one held submission. */
    const answer = async (kind: NewKind, ok = false) => {
      if (kind === 'task') {
        assert.equal(await heldTasks(), 1, 'one submission');
        await own.evaluate((ok) => (window as any).held.pop()(!ok), ok);
      } else {
        assert.equal(posts.length, 1, 'one submission');
        await posts.pop()!(ok ? 200 : 500);
      }
      await isBusy(kind).waitFor({ state: 'detached' });
      await settled(own);
    };
    const start = async ({ kind }: Case) => {
      await go('/tasks', own);
      await request({ kind }, own);
      await field(kind, 'Title', own).fill('Private title');
      if (kind !== 'epic') await field(kind, 'Repository', own).fill(missing('private'));
    };
    const alertOf = (kind: NewKind) => form(kind, own).getByText(/^Can't (create|save) the/);
    const cards = own.locator('.btm-toasts [data-toast-id]');
    const expectNotice = async ({ kind, what }: Case) => {
      const notices = await sent();
      assert.equal(notices.length, 1, JSON.stringify(notices));
      assert.equal(
        notices[0],
        `Couldn't ${what}Go back to the ${kind[0].toUpperCase()}${kind.slice(1)} form in New to see why and try again. Your input is still there.`,
      );
      assert.equal(await queued(), 1);
    };
    const focusedOn = () =>
      own.evaluateHandle(() => document.activeElement).then((el) => own.evaluate((el) => (window as any).kept = el, el));
    const keptFocus = () => own.evaluate(() => document.activeElement === (window as any).kept);

    for (const each of cases) {
      const { kind } = each;
      const title = field(kind, 'Title', own);

      // In view, in the same opening and in a later one with newer edits.
      await start(each);
      await submit(each);
      await answer(kind);
      await alertOf(kind).waitFor();
      assert.deepEqual([await sent(), await queued()], [[], 0], `${each.submit}, in view`);
      await submit(each);
      await go('/s/0', own);
      await go('/tasks', own);
      await request({ kind }, own);
      await title.fill('Private title, newer');
      await title.evaluate((el: HTMLInputElement) => el.setSelectionRange(3, 5));
      await answer(kind);
      await alertOf(kind).waitFor();
      assert.equal(await title.inputValue(), 'Private title, newer');
      assert(await hasFocus(title));
      assert.deepEqual([await sent(), await queued()], [[], 0], `${each.submit}, in a later opening`);

      // In a window: nothing opens, moves, or takes the keyboard.
      await submit(each);
      await go('/s/0', own);
      await own.locator('[data-pane-terminal]').first().click();
      await focusedOn();
      const at = own.url();
      await answer(kind);
      await expectNotice(each);
      assert(await keptFocus(), await focusName(own));
      assert.equal(own.url(), at);
      assert(!(await dialogOf(own).isVisible()));

      // Back at the form, the error is there and the notification isn't, however often.
      for (let i = 0; i < 2; i++) {
        await go('/tasks', own);
        await request({ kind }, own);
        await alertOf(kind).waitFor();
        assert.equal(await title.inputValue(), 'Private title, newer');
        assert.deepEqual([await sent(), await queued()], [[], 0], `${each.submit}, returned`);
        await dismiss(own);
      }

      // Over another form, which stays as it is through the notification's dismissal.
      const other = kind === 'epic' ? 'workspace' : 'epic';
      await request({ kind }, own);
      await submit(each);
      await go('/s/0', own);
      await go('/tasks', own);
      await request({ kind: other, repo: missing('preset') }, own);
      const beside = field(other, 'Title', own);
      await beside.fill('Beside it');
      await answer(kind);
      await expectNotice(each);
      assert(await hasFocus(beside));
      assert(await dialogOf(own).evaluate((el) => el.matches(':modal') && !!el.querySelector('[data-toast-id]')));
      await cards.getByRole('button', { name: 'Dismiss notification' }).click();
      await cards.waitFor({ state: 'detached' });
      await focused(beside, 'the other form');
      assert(await form(other, own).isVisible());
      assert.equal(await beside.inputValue(), 'Beside it');
      assert.equal(
        await field(other, other === 'epic' ? 'Primary repository' : 'Repository', own).inputValue(),
        missing('preset'),
      );
      assert.equal(await conflict(other, own).count(), 0);
      assert.equal(await queued(), 0);
      await discard(other, own);
      // The tab leads back too.
      await tab(kind[0].toUpperCase() + kind.slice(1), own).click();
      await alertOf(kind).waitFor();

      // Retried and created while away, it's told as before, and the form starts over.
      await submit(each);
      assert.equal(await alertOf(kind).count(), 0);
      if (kind === 'epic')
        await own.evaluate(async () => {
          const { useStore } = await import('/src/state/store.tsx' as string);
          const { epics, setEpics } = useStore.getState();
          setEpics([...epics, { ...epics[0], id: 950 }]);
        });
      await go('/s/0', own);
      await answer(kind, true);
      const notices = await sent();
      // Started for real, it then needs a repository that exists.
      const needsUser = (text: string) => /^Task T\d+ needs you/.test(text);
      if (each.submit === 'Create task')
        await poll(async () => notices.push(...(await sent())) && notices.some(needsUser));
      const [done, ...rest] = notices.filter((text) => !needsUser(text));
      assert.match(done, /^(Task queued|Draft saved|Epic E950 created|Workspace W950 setting up): /);
      assert.deepEqual(rest, []);
      assert.match(own.url(), /\/s\//);
      await own.evaluate(async () => (await import('/src/lib/notifications.ts' as string)).dismissAllNotifications());
      await go('/tasks', own);
      await request({ kind }, own);
      assert.equal(await title.inputValue(), '');
      assert.equal(await alertOf(kind).count(), 0);
      await dismiss(own);
    }

    // Without an answer, it may have gone through.
    for (const each of cases.filter(({ kind }) => kind !== 'task')) {
      await start(each);
      await submit(each);
      await go('/s/0', own);
      posts.pop();
      await abort();
      await isBusy(each.kind).waitFor({ state: 'detached' });
      const [notice, ...rest] = await sent();
      assert(notice.startsWith(`No answer about ${each.doing}`), notice);
      assert.deepEqual(rest, []);
      await go('/tasks', own);
      await request({ kind: each.kind }, own);
      await alertOf(each.kind).waitFor();
      await discard(each.kind, own);
      await dismiss(own);
    }

    // Over a form still asking about its preset, behind a notification that was already there.
    const epic = cases[2];
    await request({ kind: 'workspace', repo: missing('one') }, own);
    await field('workspace', 'Title', own).fill('Undecided');
    await dismiss(own);
    await start(epic);
    await submit(epic);
    await go('/s/0', own);
    await go('/tasks', own);
    await own.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().showToast('Already there', 'error');
    });
    await request({ kind: 'workspace', repo: missing('two') }, own);
    const keep = conflict('workspace', own).getByRole('button', { name: 'Keep repository' });
    await focused(keep, 'the first choice');
    await sent();
    await answer('epic');
    assert.match((await sent()).join(), /^Couldn't create the epic/);
    assert.equal(await queued(), 2);
    assert(await hasFocus(keep));
    await cards.first().getByRole('button', { name: 'Dismiss notification' }).click();
    await poll(async () => (await queued()) === 1);
    await cards.getByText('Already there').waitFor();
    await focused(keep, 'the first choice');
    await keep.click();
    assert.equal(await field('workspace', 'Repository', own).inputValue(), missing('one'));
    assert.equal(await field('workspace', 'Title', own).inputValue(), 'Undecided');
    await discard('workspace', own);
    // Going back to the form clears only its own.
    await tab('Epic', own).click();
    await submit(epic);
    await go('/s/0', own);
    await answer('epic');
    assert.equal(await queued(), 2);
    await go('/tasks', own);
    await request({ kind: 'epic' }, own);
    await poll(async () => (await queued()) === 1);
    await cards.getByText('Already there').waitFor();
    await discard('epic', own);
    await cards.getByRole('button', { name: 'Dismiss notification' }).click();
    await dismiss(own);
    await sent();

    // A form submitted as it opened keeps its error and repository too, and asks before taking another.
    const workspace = cases[3];
    await request({ kind: 'workspace', repo: missing('untouched') }, own);
    await submit(workspace);
    await go('/s/0', own);
    await answer('workspace');
    await expectNotice(workspace);
    await go('/tasks', own);
    await request({ kind: 'workspace', repo }, own);
    await alertOf('workspace').waitFor();
    await conflict('workspace', own).waitFor();
    assert.equal(await field('workspace', 'Repository', own).inputValue(), missing('untouched'));
    await discard('workspace', own);
    assert.equal(await alertOf('workspace').count(), 0);
    assert.equal(await field('workspace', 'Repository', own).inputValue(), repo);
    await dismiss(own);
    await own.close();
  });

  await step('arrows move between the tabs, and Enter opens one', async () => {
    await request({ kind: 'task' });
    await tab('Task').focus();
    await pressKey(page, 'ArrowLeft');
    await focused(tab('Workspace'), 'the last tab');
    assert(await form('task').isVisible(), 'moving shows no other form');
    await pressKey(page, 'Enter');
    await form('workspace').waitFor();
    await dismiss();
  });

  await step('every form fits and reads in light and dark, on a desktop and a phone', async () => {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const small = await phone.newPage();
    await connect(small);
    // The server follows the last tab whose scheme changed, so end on what a new tab has.
    for (const [on, size] of [
      [page, 'desktop'],
      [small, 'phone'],
    ] as const) {
      await request({ kind: 'task' }, on);
      await form('task', on).getByRole('checkbox', { name: 'Plan first' }).check();
      await choose(picker('task', 'Approval mode', on), 'Bypass');
      await tab('Epic', on).click();
      await field('epic', 'Primary repository', on).fill(repo);
      await form('epic', on).getByRole('checkbox', { name: 'Start a planner' }).check();
      for (const scheme of ['dark', 'light'] as const) {
        await setColorScheme(on, scheme);
        for (const kind of ['task', 'epic', 'workspace'] as const) {
          await tab(kind[0].toUpperCase() + kind.slice(1), on).click();
          await form(kind, on).waitFor();
          const what = `${kind}, ${size}, ${scheme}`;
          await checkContrast(dialogOf(on), what);
          const wide = await dialogOf(on).evaluate((el) =>
            [el, ...el.querySelectorAll('*')]
              .filter((part) => /auto|scroll|hidden/.test(getComputedStyle(part).overflowX) && part.checkVisibility())
              .filter(
                (part) => !part.matches('.truncate, .sr-only, input, textarea') && part.scrollWidth > part.clientWidth,
              )
              .map((part) => part.className),
          );
          assert.deepEqual(wide, [], `${what}: wider than the dialog`);
        }
      }
      await tab('Epic', on).click();
      await discard('epic', on);
      await tab('Task', on).click();
      await discard('task', on);
      await dismiss(on);
    }
    await phone.close();
  });

  await step('a field keeps the focus as its options arrive', async () => {
    const own = await context.newPage();
    let answer!: () => void;
    const asked = new Promise<void>((resolve) => (answer = resolve));
    const models = Array.from({ length: 10 }, (_, i) => ({ id: `model-${i}`, label: `Model ${i}`, description: null, efforts: [] }));
    await own.route('**/api/agent-models/*', async (route) => {
      await asked;
      await route.fulfill({ json: { models, default: null, error: null } });
    });
    await connect(own);
    await request({ kind: 'task' }, own);
    const model = picker('task', 'Model', own).first();
    await own.waitForFunction((el) => el!.ariaBusy === 'true', await model.elementHandle());
    await model.focus();
    answer();
    await poll(async () => (await model.getAttribute('aria-busy')) === null);
    await settled(own);
    await focused(model, 'the model');
    // They work from there, and once left they get their search.
    await pressKey(own, 'ArrowDown');
    await own.getByRole('option', { name: 'Model 9' }).waitFor();
    await pressKey(own, 'Escape');
    await own.getByRole('option').first().waitFor({ state: 'hidden' });
    await focused(model, 'the model after its menu');
    await pressKey(own, 'Tab');
    await pressKey(own, 'Shift+Tab');
    await focused(model, 'the model again');
    await pressKey(own, 'ArrowDown');
    await own.getByRole('searchbox', { name: 'Search Model' }).waitFor();
    await pressKey(own, 'Escape');
    await own.close();
  });

  await step('a field that was left by a press outside its menu gets its search', async () => {
    const own = await context.newPage();
    const model = (i: number) => ({ id: `model-${i}`, label: `Model ${i}`, description: null, efforts: [] });
    await own.route('**/api/agent-models/*', (route) => {
      const count = route.request().url().endsWith('/claude') ? 3 : 12;
      return route.fulfill({ json: { models: Array.from({ length: count }, (_, i) => model(i)), default: null, error: null } });
    });
    await connect(own);
    await request({ kind: 'task' }, own);
    // Earlier tasks may leave a planner's before it.
    const models = form('task', own).locator('[data-task-form-stage="implement"]').getByRole('combobox', { name: 'Model' });
    await choose(picker('task', 'Implementer agent', own), 'Claude Code');
    await models.click();
    await own.getByRole('option', { name: 'Model 2' }).waitFor();
    assert.equal(await own.getByRole('searchbox', { name: 'Search Model' }).count(), 0, 'a short list has no search');
    await field('task', 'Title', own).click();
    await own.getByRole('option').first().waitFor({ state: 'hidden' });
    await focused(field('task', 'Title', own), 'the title');
    await choose(picker('task', 'Implementer agent', own), 'Codex');
    await models.click();
    await own.getByRole('searchbox', { name: 'Search Model' }).waitFor();
    await pressKey(own, 'Escape');
    await own.close();
  });

  await step('on phones, a tap near an edge stays with its control', async () => {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const small = await phone.newPage();
    await connect(small);
    const long = 'A title that is much longer than the row it is in on a phone, so it is cut off';
    const { id } = await post<{ id: number }>('tasks', {
      title: long,
      body: '',
      repo: missing('long'),
      implementer: { cli: 'claude', model: null, effort: null },
      draft: true,
    });
    /** What taps 2px inside the top and bottom of each control of the form reach instead. */
    const strays = (kind: NewKind) =>
      form(kind, small).evaluate((form) => {
        const controls = form.querySelectorAll<HTMLElement>(
          'a, button, label:has(input), [role="combobox"], input:not([type]), input[type="text"], textarea',
        );
        const missed: string[] = [];
        for (const control of controls) {
          // Base UI's inputs for forms are hidden.
          if (!control.checkVisibility() || control.ariaHidden === 'true') continue;
          control.scrollIntoView({ block: 'center' });
          const box = control.getBoundingClientRect();
          const { left, top, bottom } = box;
          // The visible part of a link that is cut off.
          const right = Math.min(box.right, control.closest('.truncate')?.getBoundingClientRect().right ?? Infinity);
          const reached = [top + 2, bottom - 2].flatMap((y) =>
            [0.1, 0.3, 0.5, 0.7, 0.9].map((x) => document.elementFromPoint(left + (right - left) * x, y)!),
          );
          // An input's box takes its presses too.
          const other = reached.find(
            (hit) => !control.contains(hit) && !(control.matches('input, textarea') && hit.contains(control)),
          );
          if (other) missed.push(`${control.ariaLabel ?? (control.textContent || control.tagName)}: ${other.outerHTML.slice(0, 200)}`);
        }
        return missed;
      });
    await request({ kind: 'task' }, small);
    await form('task', small).getByRole('checkbox', { name: 'Plan first' }).check();
    await form('task', small).locator('[data-dependency-add] [role="combobox"]').click();
    await small.getByRole('option', { name: long }).click();
    await form('task', small).locator(`[data-task-dependency="${id}"]`).waitFor();
    await settled(small);
    assert.deepEqual(await strays('task'), []);
    // A row's button is level with its field.
    const middle = async (target: Locator) => {
      const box = (await target.boundingBox())!;
      return box.y + box.height / 2;
    };
    const remove = form('task', small).getByRole('button', { name: 'Remove stage 1' });
    const apart = (await middle(remove)) - (await middle(picker('task', 'Fixes', small).first()));
    assert(Math.abs(apart) <= 1, `the remove button is ${apart}px off`);
    // Lines and buttons end where the form does.
    const end = async (target: Locator) => {
      const box = (await target.boundingBox())!;
      return Math.round(box.x + box.width);
    };
    const edge = await end(picker('task', 'Merging', small));
    assert.equal(await end(remove), edge, 'the stage fills its line');
    assert.equal(await end(button('task', 'Create task', small)), edge, 'the buttons are at the end');
    await discard('task', small);
    await tab('Epic', small).click();
    await field('epic', 'Primary repository', small).fill(repo);
    const planner = form('epic', small).getByRole('checkbox', { name: 'Start a planner' });
    const starts = form('epic', small).getByRole('checkbox', { name: 'Planner may start tasks' });
    await planner.check();
    await settled(small);
    assert.deepEqual(await strays('epic'), []);
    const label = (await form('epic', small).locator('label').filter({ hasText: 'Start a planner' }).boundingBox())!;
    await small.touchscreen.tap(label.x + label.width / 2, label.y + label.height - 2);
    await poll(async () => !(await planner.isChecked()), { message: 'the tap missed its checkbox' });
    await planner.check();
    assert(!(await starts.isChecked()), 'the planner may not start tasks');
    await discard('epic', small);
    // Disabled without a repository, it changes nothing.
    assert(await planner.isDisabled());
    await planner.click({ force: true });
    assert(await button('epic', 'Discard', small).isDisabled(), 'the form is still untouched');
    await field('epic', 'Primary repository', small).fill(repo);
    assert(!(await planner.isChecked()), 'nor later');
    await discard('epic', small);
    await phone.close();
  });

  await step('on phones, the choice, Discard, and its question fit and take taps', async () => {
    const phone = await browser.newContext({ viewport: { width: 320, height: 650 }, hasTouch: true, isMobile: true });
    const small = await phone.newPage();
    await connect(small);
    /** Each is inside the viewport, unclipped, and on top at its center. */
    const expectReachable = async (scope: Locator, names: string[], what: string) => {
      for (const name of names) {
        const target = scope.getByRole('button', { name, exact: true });
        await target.scrollIntoViewIfNeeded();
        const hit = await target.evaluate((el) => {
          const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
          return {
            fits: left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight,
            whole: [el, ...el.querySelectorAll('*')].every((part) => part.scrollWidth <= part.clientWidth || part.matches('svg *')),
            top: el.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
          };
        });
        assert.deepEqual(hit, { fits: true, whole: true, top: true }, `${what}: ${name}`);
      }
    };
    for (const width of [320, 390]) {
      await small.setViewportSize({ width, height: 650 });
      await settled(small);
      for (const [kind, first, second, choices, submit] of [
        ['task', { epic: beta.id }, { epic: null, fromReport: { id: upstream, repo, base: 'main' } }, ['Keep as is', `Use T${upstream}`], ['Save as profile', 'Discard', 'Save as draft', 'Create task']],
        ['epic', { repo: missing('first') }, { repo }, ['Keep repository', 'Switch repository'], ['Discard', 'Create epic']],
        ['workspace', { repo: missing('first') }, { repo }, ['Keep repository', 'Switch repository'], ['Discard', 'Create workspace']],
      ] as const) {
        const what = `${kind} at ${width}px`;
        await request({ kind, ...first }, small);
        await field(kind, 'Title', small).fill('By touch');
        await dialogOf(small).getByRole('button', { name: 'Close' }).tap();
        await hidden(small);
        await request({ kind, ...second }, small);
        assert.equal(await field(kind, 'Title', small).inputValue(), 'By touch', what);
        await expectReachable(conflict(kind, small), [...choices], what);
        const body = await conflict(kind, small).evaluate((el) => el.scrollWidth <= el.clientWidth);
        assert(body, `${what}: the question wraps`);
        await conflict(kind, small).getByRole('button', { name: choices[1] }).tap();
        await conflict(kind, small).waitFor({ state: 'detached' });
        await expectReachable(form(kind, small), [...submit], what);
        await button(kind, 'Discard', small).tap();
        const alert = small.getByRole('alertdialog', { name: `Discard this ${kind}?` });
        await alert.waitFor();
        await settled(small);
        await expectReachable(alert, ['Keep editing', 'Discard'], what);
        await alert.getByRole('button', { name: 'Discard' }).tap();
        await alert.waitFor({ state: 'hidden' });
        assert.equal(await field(kind, 'Title', small).inputValue(), '', what);
        await dialogOf(small).getByRole('button', { name: 'Close' }).tap();
        await hidden(small);
      }
    }
    // A failure over another form, on the narrowest.
    await small.setViewportSize({ width: 320, height: 650 });
    let refuse!: () => void;
    await small.route('**/api/epics', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await new Promise<void>((resolve) => (refuse = resolve));
      await route.fulfill({ status: 500, body: 'Private detail' });
    });
    await go('/tasks', small);
    await request({ kind: 'epic' }, small);
    await field('epic', 'Title', small).fill('By touch');
    await button('epic', 'Create epic', small).tap();
    await poll(() => refuse);
    await go('/s/0', small);
    await go('/tasks', small);
    await request({ kind: 'workspace' }, small);
    await field('workspace', 'Title', small).fill('Beside it');
    refuse();
    const card = small.locator('.btm-toasts [data-toast-id]');
    await card.getByText("Couldn't create the epic").waitFor();
    await settled(small);
    assert(await hasFocus(field('workspace', 'Title', small)));
    // Its title shows whole, and the icon takes the tap.
    for (const part of [card.getByText("Couldn't create the epic"), card.getByRole('button')])
      assert(
        await part.evaluate((el) => {
          const { left, right, top, bottom } = el.getBoundingClientRect();
          const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
          return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && el.contains(hit);
        }),
        'the failure at 320px',
      );
    await card.getByRole('button', { name: 'Dismiss notification' }).tap();
    await card.waitFor({ state: 'detached' });
    assert(await form('workspace', small).isVisible());
    assert.equal(await field('workspace', 'Title', small).inputValue(), 'Beside it');
    await phone.close();
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
console.log('New dialog browser tests passed.');
process.exit(0);
