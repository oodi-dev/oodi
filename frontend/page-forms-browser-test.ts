/** Run with `bun browser-test-stack.ts page-forms-browser-test.ts`. */
// The pages' dialogs and forms, by keyboard alone.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator } from 'playwright';
import { command, expectActionKeys, expectSegmentsFit, hasFocus, launchBrowser, pickIn, poll, pressKey, settled, step, tabToIn, waitForAsync } from './browser-test-utils';
import type { EpicView, TaskView, Workspace } from './src/generated/protocol';
import { lateAnswerChecks } from './late-answer-checks';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

// A repository for the workspace, with no remote.
const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-forms-test-')));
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
// Tasks here never get past setup, so no agent runs.
const missing = (name: string) => path.join(parent, `missing-${name}`);

const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
const page = await context.newPage();
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

const store = <K extends 'tasks' | 'epics' | 'workspaces'>(key: K) =>
  page.evaluate(async (key) => {
    const { useStore } = await import('/src/state/store.tsx' as string);
    return useStore.getState()[key];
  }, key) as Promise<{ tasks: TaskView[]; epics: EpicView[]; workspaces: Workspace[] }[K]>;

const press = (key: string) => pressKey(page, key);
const type = async (text: string) => {
  await page.keyboard.type(text);
  await settled(page);
};

const isFocused = (locator: Locator) =>
  locator.evaluate((el) => el === document.activeElement || el.contains(document.activeElement));
const focusName = () =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el ? `${el.tagName} ${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? ''}` : 'none';
  });
const expectFocus = async (locator: Locator, what: string) =>
  assert(await isFocused(locator), `${what} has focus, not ${await focusName()}`);

const tabTo = (locator: Locator, what: string, options?: { back?: boolean; max?: number }) =>
  tabToIn(page, locator, what, options);

/**
 * Checks Tab visits every control in `scope` after the focused one, in
 * document order, and Shift+Tab goes back: none is skipped or out of reach.
 */
const tabOrder = async (scope: Locator, what: string) => {
  const count = await scope.evaluate((root) => {
    const tabbable = [
      ...root.querySelectorAll<HTMLElement>('a[href], button, input:not([type="hidden"]), textarea, select, [tabindex]'),
    ]
      // Toasts come and go over any dialog.
      .filter((el) => !el.closest('[data-toast-id]'))
      .filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.checkVisibility());
    root.querySelectorAll('[data-tab-order]').forEach((el) => el.removeAttribute('data-tab-order'));
    tabbable.forEach((el, i) => el.setAttribute('data-tab-order', String(i)));
    return tabbable.length;
  });
  const order = async () =>
    Number(
      await page.evaluate(
        () => document.activeElement?.closest('[data-tab-order]')?.getAttribute('data-tab-order') ?? -1,
      ),
    );
  const start = await order();
  assert(start >= 0, `${what}: focus is on one of its controls, not ${await focusName()}`);
  // Only info tips and a dialog's close button come before the first field.
  const before = await scope.evaluate(
    (root, start) =>
      [...root.querySelectorAll('[data-tab-order]')]
        .slice(0, start)
        .map((el) => el.getAttribute('aria-label') ?? el.textContent ?? '')
        .filter((label) => !label.startsWith('About ') && label !== 'Close'),
    start,
  );
  assert.deepEqual(before, [], `${what}: focus starts at its first field`);
  // React commits what a focus shows before `order` reads it, so settle once per pass, where focus must stay.
  for (let i = start + 1; i < count; i++) {
    await page.keyboard.press('Tab');
    assert.equal(await order(), i, `${what}: Tab goes to control ${i}, not ${await focusName()}`);
  }
  await settled(page);
  assert.equal(await order(), count - 1, `${what}: focus stays on the last control, not ${await focusName()}`);
  for (let i = count - 2; i >= start; i--) {
    await page.keyboard.press('Shift+Tab');
    assert.equal(await order(), i, `${what}: Shift+Tab goes back to control ${i}, not ${await focusName()}`);
  }
  await settled(page);
  assert.equal(await order(), start, `${what}: focus stays on the first field, not ${await focusName()}`);
  return count;
};

/**
 * Checks a form footer's submit hint and buttons, by their real text, sit in
 * the viewport and the footer, apart, with none clipped or overlapping.
 */
const expectFooterFits = async (form: Locator, buttons: string[], key: string, what: string) => {
  const footer = form.locator('[data-form-footer]');
  const hint = form.locator('[data-submit-hint]');
  await hint.waitFor();
  assert((await hint.innerText()).includes(key), `${what}: the hint shows ${key}, not ${await hint.innerText()}`);
  const parts = [hint, ...buttons.map((name) => footer.getByRole('button', { name, exact: true }))];
  const viewport = form.page().viewportSize()!;
  const bounds = await footer.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { left: box.left, right: box.right, scroll: el.scrollWidth, client: el.clientWidth };
  });
  assert(bounds.scroll <= bounds.client, `${what}: the footer scrolls sideways (${bounds.scroll} > ${bounds.client})`);
  const boxes = [];
  for (const [i, part] of parts.entries()) {
    const name = i === 0 ? 'the hint' : buttons[i - 1];
    const box = await part.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, scroll: el.scrollWidth, client: el.clientWidth };
    });
    assert(box.right > box.left, `${what}: ${name} is shown`);
    assert(box.left >= 0 && box.right <= viewport.width, `${what}: ${name} (${box.left}–${box.right}) is in the viewport`);
    assert(box.left >= bounds.left && box.right <= bounds.right, `${what}: ${name} is in the footer`);
    assert(box.scroll <= box.client, `${what}: ${name} isn't clipped`);
    boxes.push({ name, ...box });
  }
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1)) {
      // At least a 4px gap, across or down.
      const apart = a.right + 4 <= b.left || b.right + 4 <= a.left || a.bottom + 4 <= b.top || b.bottom + 4 <= a.top;
      assert(apart, `${what}: ${a.name} and ${b.name} are apart`);
    }
};

const pick = (picker: Locator, option: string | RegExp, key: 'Enter' | ' ' = 'Enter') =>
  pickIn(page, picker, option, key);

try {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}/tasks`);
  await page.getByLabel('Access token').fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.locator('[data-pages-view]').waitFor();
  await settled(page);
  const dialog = page.locator('[data-new-dialog]');
  const taskForm = page.locator('[data-new-form="task"]');

  const upstream = await step('a task, created by keyboard', async () => {
    // The new-task binding opens the dialog on its Task form, focused on the title.
    await press('Control+a');
    await press('T');
    await dialog.waitFor();
    await expectFocus(taskForm.getByRole('textbox', { name: 'Title' }), 'the title');
    await type('Upstream');
    // Past the description's info tip.
    await tabTo(taskForm.getByRole('textbox', { name: 'Description' }), 'the description');
    await type('First.');
    await tabTo(taskForm.getByRole('textbox', { name: 'Repository' }), 'the repository');
    await type(missing('upstream'));
    // The submit key is shown by the buttons.
    await taskForm.locator('[data-submit-hint]').getByText('create task').waitFor();
    await press(`${mod}+Enter`);
    await dialog.waitFor({ state: 'hidden' });
    const task = (await poll(async () => (await store('tasks')).find((t) => t.title === 'Upstream')))!;
    assert(!('body' in task));
    await page.locator(`[data-task-detail="${task.id}"] [data-task-description]`).getByText('First.').waitFor();
    return task.id;
  });

  // Another task to wait for, which the picker lists beside the first.
  const spec = await page.evaluate(async () => (await import('/src/lib/tasks.ts' as string)).emptySpec());
  await command(page, {
    type: 'create_task',
    task: { ...spec, title: 'Other', repo: missing('other') },
    draft: true,
    dependencies: [],
    epic: null,
  });
  const other = (await poll(async () => (await store('tasks')).find((t) => t.title === 'Other')))!.id;

  await step('the task form: every control by Tab, pickers by arrows, a dependency and a stage', async () => {
    await press('Control+a');
    await press('T');
    await dialog.waitFor();
    const title = taskForm.getByRole('textbox', { name: 'Title' });
    await expectFocus(title, 'the title');
    const controls = await tabOrder(taskForm, 'the task form');
    assert(controls > 20, `the task form has its controls (${controls})`);
    await type('Downstream');
    await tabTo(taskForm.getByRole('textbox', { name: 'Repository' }), 'the repository');
    await type(missing('downstream'));

    // Two options: one Tab stop, and arrows choose.
    const runAs = taskForm.getByRole('radiogroup', { name: 'Agents run as' });
    await tabTo(runAs.getByRole('radio', { checked: true }), 'Agents run as');
    await press('ArrowRight');
    await press('Home');
    const terminals = runAs.getByRole('radio', { name: 'Terminals', checked: true });
    await terminals.waitFor();
    await expectFocus(terminals, 'Terminals');

    // The dependency picker filters as you type.
    const waitFor = taskForm.locator('[data-dependency-add] [role="combobox"]');
    await tabTo(waitFor, 'the dependency picker');
    await type(`T${upstream}`);
    const options = page.getByRole('listbox').getByRole('option');
    await options.first().waitFor();
    assert.deepEqual(await options.allInnerTexts(), [`T${upstream} Upstream`]);
    await press('ArrowDown');
    await press('Enter');
    await taskForm.locator(`[data-task-dependency="${upstream}"]`).waitFor();
    // Focus stays on the picker, now with the row before it.
    await expectFocus(waitFor, 'the dependency picker');
    // The row's rule is a picker too, before it.
    const rule = taskForm.getByRole('combobox', { name: `If T${upstream} is canceled` });
    await tabTo(rule, "the dependency's rule", { back: true, max: 4 });
    await pick(rule, 'start anyway');
    await rule.getByText('start anyway').waitFor();
    // Changing a rule keeps the row, and focus on it.
    await expectFocus(rule, "the dependency's rule");

    // A stage added and set by keyboard.
    const stages = taskForm.locator('[data-task-form-stage="review"]');
    const before = await stages.getByRole('combobox', { name: /^Stage \d+ reviewer agent$/ }).count();
    const addStage = taskForm.getByRole('button', { name: 'Add stage' });
    await tabTo(addStage, 'Add stage');
    await press('Enter');
    const stage = before + 1;
    const reviewer = taskForm.getByRole('combobox', { name: `Stage ${stage} reviewer agent` });
    await reviewer.waitFor();
    // Removing a stage leaves focus on Add stage.
    await tabTo(taskForm.getByRole('button', { name: `Remove stage ${stage}` }), `stage ${stage}'s remove`);
    await press('Enter');
    await reviewer.waitFor({ state: 'detached' });
    await expectFocus(addStage, 'Add stage');
    await press('Enter');
    await tabTo(reviewer, `stage ${stage}'s reviewer`);
    await pick(reviewer, 'Claude Code');
    await reviewer.getByText('Claude Code').waitFor();
    const fixes = taskForm.getByRole('combobox', { name: 'Fixes' }).nth(stage - 1);
    await tabTo(fixes, `stage ${stage}'s fixer`);
    await pick(fixes, 'Implementer fixes');
    await fixes.getByText('Implementer fixes').waitFor();

    // Mod+Enter submits from an open menu's search too, not picking what it highlights: the form owns the key.
    await tabTo(waitFor, 'the dependency picker', { back: true });
    await type('oth');
    await page.getByRole('listbox').getByRole('option', { name: `T${other} Other` }).waitFor();
    await press('ArrowDown');
    await press(`${mod}+Enter`);
    await dialog.waitFor({ state: 'hidden' });
    const task = (await poll(async () => (await store('tasks')).find((t) => t.title === 'Downstream')))!;
    assert.deepEqual(task.dependencies, [{ task: upstream, on_cancel: 'unblock' }]);
    assert.equal(task.stages.length, stage);
    assert.equal(task.stages[stage - 1].reviewer?.cli, 'claude');
    assert.equal(task.stages[stage - 1].fixer, 'implementer');
    assert.equal(task.interface, 'tui');
  });

  await step('Esc keeps the form; Discard starts it over, by keyboard', async () => {
    const title = taskForm.getByRole('textbox', { name: 'Title' });
    const discard = taskForm.getByRole('button', { name: 'Discard', exact: true });
    const alert = page.getByRole('alertdialog');
    const open = async () => {
      await press('Control+a');
      await press('T');
      await dialog.waitFor();
      await expectFocus(title, 'the title');
    };
    await open();
    assert(await discard.isDisabled(), 'an untouched form has nothing to discard');
    await type('Never created');
    await press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await open();
    assert.equal(await title.inputValue(), 'Never created');
    await tabTo(discard, 'Discard', { max: 60 });
    await press('Enter');
    await alert.waitFor();
    await expectFocus(alert.getByRole('button', { name: 'Keep editing' }), 'Keep editing');
    // Esc answers the question, not the dialog under it.
    await press('Escape');
    await alert.waitFor({ state: 'hidden' });
    assert(await dialog.isVisible());
    await expectFocus(discard, 'Discard');
    assert.equal(await title.inputValue(), 'Never created');
    await press('Enter');
    await alert.waitFor();
    await tabTo(alert.getByRole('button', { name: 'Discard' }), "the question's Discard", { max: 3 });
    await press('Enter');
    await alert.waitFor({ state: 'hidden' });
    await expectFocus(title, 'the title');
    assert.equal(await title.inputValue(), '');
    assert(await discard.isDisabled());
    await press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await open();
    assert.equal(await title.inputValue(), '');
    await press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert(!(await store('tasks')).some((t) => t.title === 'Never created'));
  });

  await step('an epic: the dialog’s tabs switch by keyboard', async () => {
    await press('Control+a');
    await press('T');
    await dialog.waitFor();
    // Back from the title to the tab strip: the close button, then the tabs.
    const tabs = dialog.getByRole('tablist');
    await press('Shift+Tab');
    for (let i = 0; i < 4 && !(await isFocused(tabs)); i++) await press('Shift+Tab');
    await expectFocus(dialog.getByRole('tab', { name: 'Task' }), 'the Task tab');
    await press('ArrowRight');
    await press('Enter');
    const epicForm = page.locator('[data-new-form="epic"]');
    await epicForm.waitFor();
    assert.equal(await dialog.getAttribute('data-new-dialog'), 'epic');
    await press('Tab');
    const title = epicForm.getByRole('textbox', { name: 'Title' });
    // The first field, or its label's tip.
    await tabTo(title, "the epic's title");
    await tabOrder(epicForm, 'the epic form');
    await type('Keyboard epic');
    await press('Tab');
    await type('All by keys.');
    await epicForm.locator('[data-submit-hint]').getByText('create epic').waitFor();
    await press(`${mod}+Enter`);
    await dialog.waitFor({ state: 'hidden' });
    const epic = await poll(async () => (await store('epics')).find((e) => e.title === 'Keyboard epic'));
    assert(epic, 'the epic was created');
  });

  await step('a workspace, with no agent, by keyboard', async () => {
    await press('Control+a');
    await press('T');
    await dialog.waitFor();
    await press('Shift+Tab');
    for (let i = 0; i < 4 && !(await isFocused(dialog.getByRole('tablist'))); i++) await press('Shift+Tab');
    await press('End');
    await press('Enter');
    const form = page.locator('[data-new-form="workspace"]');
    await form.waitFor();
    await press('Tab');
    const repoField = form.getByRole('textbox', { name: 'Repository' });
    await tabTo(repoField, "the workspace's repository");
    await type(repo);
    const start = form.getByRole('combobox', { name: 'Start' });
    await tabTo(start, 'Start');
    await pick(start, 'No agent');
    await tabTo(form.getByRole('textbox', { name: 'Title' }), "the workspace's title");
    await type('Keyboard workspace');
    await form.locator('[data-submit-hint]').getByText('create workspace').waitFor();
    await press(`${mod}+Enter`);
    await dialog.waitFor({ state: 'hidden' });
    const ws = (await poll(async () => (await store('workspaces')).find((w) => w.title === 'Keyboard workspace')))!;
    assert.equal(ws.repo, repo);
    assert.equal(ws.agent, null);
  });

  await step('the workspace form starts in its repository, filled or not', async () => {
    await page.evaluate(() => localStorage.removeItem('oodi-workspace-defaults'));
    await press('Control+a');
    await press('T');
    await dialog.waitFor();
    await press('Shift+Tab');
    for (let i = 0; i < 4 && !(await isFocused(dialog.getByRole('tablist'))); i++) await press('Shift+Tab');
    await press('End');
    await press('Enter');
    await press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    // Opened on it, it focuses the repository, empty here.
    await page.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setNewRequested({ kind: 'workspace', repo: '' });
    });
    await dialog.waitFor();
    await settled(page);
    const form = page.locator('[data-new-form="workspace"]');
    await expectFocus(form.getByRole('textbox', { name: 'Repository' }), 'the repository');
    await tabOrder(form, 'the workspace form');
    await press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    // Filled in, from the active pane's, it still starts there, so Tab passes every field.
    await page.evaluate(async (repo) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setNewRequested({ kind: 'workspace', repo });
    }, repo);
    await dialog.waitFor();
    await settled(page);
    const repoField = form.getByRole('textbox', { name: 'Repository' });
    assert.equal(await repoField.inputValue(), repo);
    await expectFocus(repoField, 'the filled repository');
    await tabOrder(form, 'the filled workspace form');
    await press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  });

  await step('the workspace and epic footers fit narrow screens, with either modifier', async () => {
    for (const mac of [true, false]) {
      const narrow = await browser.newContext({ viewport: { width: 320, height: 650 } });
      // Kbd reads client hints first, then `navigator.platform`.
      await narrow.addInitScript((platform) => {
        Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined });
        Object.defineProperty(Navigator.prototype, 'platform', { get: () => platform });
      }, mac ? 'MacIntel' : 'Linux x86_64');
      const small = await narrow.newPage();
      small.on('pageerror', (error) => errors.push(error.message));
      await small.goto(`${url}/tasks`);
      await small.getByLabel('Access token').fill(token);
      await small.getByRole('button', { name: 'Connect', exact: true }).click();
      await small.locator('[data-pages-view]').waitFor();
      await settled(small);
      const key = mac ? '⌘' : 'Ctrl';
      const forms = [
        { binding: 'W', form: 'workspace', submit: 'Create workspace' },
        { binding: 'E', form: 'epic', submit: 'Create epic' },
      ];
      for (const size of [
        { width: 320, height: 650 },
        { width: 390, height: 740 },
      ]) {
        await small.setViewportSize(size);
        for (const { binding, form, submit } of forms) {
          await pressKey(small, 'Control+a');
          await pressKey(small, binding);
          const shown = small.locator(`[data-new-form="${form}"]`);
          await shown.waitFor();
          await settled(small);
          await expectFooterFits(shown, ['Discard', submit], key, `${form} at ${size.width}px with ${key}`);
          await pressKey(small, 'Escape');
          await small.locator('[data-new-dialog]').waitFor({ state: 'hidden' });
        }
      }
      await narrow.close();
    }
  });

  await step('the task form fits small phones, down to its reviewer and merge pickers', async () => {
    // An epic and a profile show their pickers too.
    assert((await store('epics')).some((epic) => epic.state === 'open'));
    await command(page, {
      type: 'save_task_profile',
      profile: await page.evaluate(async () => {
        const { emptySpec, profileOf } = await import('/src/lib/tasks.ts' as string);
        return profileOf('Small phone', emptySpec(), false);
      }),
    });
    const phone = await browser.newContext({ viewport: { width: 320, height: 610 }, hasTouch: true });
    const small = await phone.newPage();
    small.on('pageerror', (error) => errors.push(error.message));
    await small.goto(`${url}/tasks`);
    await small.getByLabel('Access token').fill(token);
    await small.getByRole('button', { name: 'Connect', exact: true }).click();
    await small.locator('[data-phone-page]').waitFor();
    await settled(small);
    await small.evaluate(async () => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      useStore.getState().setNewRequested({ kind: 'task' });
    });
    const form = small.locator('[data-new-form="task"]');
    await form.waitFor();
    const review = form.locator('[data-task-form-stage="review"]');
    const reviewer = review.getByRole('combobox', { name: /^Stage \d+ reviewer agent$/ });
    if (!(await reviewer.count())) await form.getByRole('button', { name: 'Add stage' }).click();
    await reviewer.first().waitFor();
    const merging = form.getByRole('combobox', { name: 'Merging' });
    await form.getByRole('checkbox', { name: 'Plan first' }).click();
    for (const width of [320, 360, 375]) {
      await small.setViewportSize({ width, height: 610 });
      await settled(small);
      for (const [picker, name] of [
        [form.getByRole('combobox', { name: 'Profile' }), 'Profile'],
        [form.getByRole('combobox', { name: 'Epic' }), 'Epic'],
        [form.locator('[data-dependency-add] [role="combobox"]'), 'Wait for'],
        [merging, 'Merging'],
      ] as const) {
        const what = `${name} at ${width}px`;
        await picker.scrollIntoViewIfNeeded();
        const box = await picker.evaluate((el) => {
          // The dialog body: what scrolls the form.
          let body = el.parentElement!;
          while (!/auto|scroll/.test(getComputedStyle(body).overflowY)) body = body.parentElement!;
          // The trigger's whole box, chevron included.
          let trigger = el as HTMLElement;
          while (!trigger.querySelector('svg')) trigger = trigger.parentElement!;
          const r = trigger.getBoundingClientRect();
          const chevron = [...trigger.querySelectorAll('svg')].at(-1)!.getBoundingClientRect();
          const within = body.getBoundingClientRect();
          const clipped = [trigger, ...trigger.querySelectorAll<HTMLElement>('*')].some(
            (part) => part.scrollWidth > part.clientWidth && getComputedStyle(part).textOverflow === 'ellipsis',
          );
          const padding = parseFloat(getComputedStyle(body).paddingRight);
          return {
            scroll: body.scrollWidth,
            client: body.clientWidth,
            left: r.left - within.left,
            right: within.left + body.clientWidth - padding - r.right,
            chevron: r.right - chevron.right,
            chevronWidth: chevron.width,
            clipped,
          };
        });
        assert(box.scroll <= box.client, `${what}: the body scrolls sideways (${box.scroll} > ${box.client})`);
        assert(box.left >= 0 && box.right >= 0, `${what}: the trigger is in the body (${JSON.stringify(box)})`);
        assert(box.chevronWidth > 0 && box.chevron >= 0, `${what}: the chevron is in the trigger`);
        assert(!box.clipped, `${what}: the selection isn't cut off`);
      }
      for (const name of [
        'Outcome',
        'Agents run as',
        "Planner's questions",
        "Implementer's questions",
        "Reviewers' questions",
      ])
        await expectSegmentsFit(form.getByRole('radiogroup', { name }), `${name} at ${width}px`);
      // The menu opens by its trigger and picks.
      for (const [picker, option] of [
        [merging, 'Merge once checks pass'],
        [merging, 'I merge the pull request'],
      ] as const) {
        await picker.click();
        const choice = small.getByRole('option', { name: option, exact: true });
        await choice.waitFor();
        await settled(small);
        const box = (await choice.boundingBox())!;
        assert(box.x >= 0 && box.x + box.width <= width, `${option} at ${width}px is in the viewport`);
        await choice.click();
        await choice.waitFor({ state: 'hidden' });
        await picker.getByText(option, { exact: true }).waitFor();
      }
    }
    // With room, it keeps its usual width.
    await small.setViewportSize({ width: 1400, height: 1000 });
    await settled(small);
    assert.equal(
      Math.round(await merging.evaluate((el) => el.closest('[data-field]')!.getBoundingClientRect().width)),
      320,
    );
    // Segmented fields line up with the fields beside them, labels and controls.
    for (const [segmented, beside] of [
      ['Agents run as', 'Approval mode'],
      ["Planner's questions", 'Planner agent'],
      ["Implementer's questions", 'Implementer agent'],
    ]) {
      const rows = (role: 'radiogroup' | 'combobox', name: string) =>
        form.getByRole(role, { name }).evaluate((el) => {
          const field = el.closest('[data-field]')!;
          const label = field.firstElementChild!.getBoundingClientRect();
          const box = field.getBoundingClientRect();
          return [label.top, label.bottom, box.top, box.bottom].map(Math.round);
        });
      assert.deepEqual(await rows('radiogroup', segmented), await rows('combobox', beside), `${segmented} lines up`);
    }
    await phone.close();
    await command(page, { type: 'delete_task_profile', name: 'Small phone' });
  });

  await step("repository fields and an epic's docs fit narrow screens", async () => {
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const post = async (route: string, body: object) => {
      const response = await fetch(`${url}/api/${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
      assert(response.ok, `${route}: ${response.status}`);
      return response.json();
    };
    // A pane in the repository offers it under Open repositories.
    await post('sessions', { name: 'proj', cwd: repo });
    const long = 'notes/an-unusually-long-document-name-for-phones.md';
    const { id } = (await post('epics', { title: 'Narrow', body: `See [notes](${long}).` })) as EpicView;
    // A draft adds Start all and Cancel all, so the actions wrap on a phone.
    const drafted = (await post('tasks', {
      title: 'Drafted',
      body: '',
      repo,
      implementer: { cli: 'claude', model: null, effort: null },
      draft: true,
      epic: id,
    })) as { id: number };
    const dir = await poll(async () => (await store('epics')).find((e) => e.id === id)?.dir);
    mkdirSync(path.join(dir, 'notes'), { recursive: true });
    // About 123k tokens, for a wide count.
    writeFileSync(path.join(dir, long), `# Notes\n${'word '.repeat(98_400)}`);
    // Edits made in the folder show once it's quiet.
    await poll(async () => (await store('epics')).find((e) => e.id === id)?.docs.some((d) => d.path === long), {
      timeout: 30_000,
    });

    const small = await context.newPage();
    small.on('pageerror', (error) => errors.push(error.message));
    /** The field's parts: its label on one line, its example whole, and the selector below or beside it. */
    const expectRepoField = async (scope: Locator, side: 'below' | 'beside', what: string) => {
      const input = scope.getByRole('textbox', { name: /repository/i });
      const picker = scope.getByRole('combobox', { name: 'Known repositories' });
      await picker.waitFor();
      await input.scrollIntoViewIfNeeded();
      await settled(small);
      const field = await input.evaluate((el: HTMLInputElement) => {
        const root = el.closest('[data-field]')!;
        const texts = document.createTreeWalker(root.firstElementChild!, 4);
        const lines: { text: string; top: number; bottom: number; rects: number }[] = [];
        while (texts.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(texts.currentNode);
          const box = range.getBoundingClientRect();
          // Skips visually hidden text.
          if (box.width > 1 && box.height > 1)
            lines.push({
              text: texts.currentNode.textContent!,
              top: box.top,
              bottom: box.bottom,
              rects: range.getClientRects().length,
            });
        }
        const value = el.value;
        el.value = el.placeholder;
        const example = { needs: el.scrollWidth, has: el.clientWidth };
        el.value = value;
        const { left, right, top, bottom } = el.getBoundingClientRect();
        return { lines, example, left, right, top, bottom };
      });
      const box = (await picker.boundingBox())!;
      const detail = `${what}: ${JSON.stringify({ field, box })}`;
      assert(field.lines.length > 0, detail);
      // Each text on one line, and all on the same one.
      assert(
        field.lines.every((line) => line.rects === 1),
        detail,
      );
      assert(Math.max(...field.lines.map((l) => l.top)) < Math.min(...field.lines.map((l) => l.bottom)), detail);
      assert(field.example.needs <= field.example.has, detail);
      const width = small.viewportSize()!.width;
      assert(field.left >= 0 && field.right <= width && box.x >= 0 && box.x + box.width <= width, detail);
      if (side === 'below') assert(box.y >= field.bottom, detail);
      else assert(box.x >= field.right && Math.abs(box.y + box.height / 2 - (field.top + field.bottom) / 2) <= 2, detail);
    };
    const epicPage = small.locator(`[data-epic-page="${id}"]`);
    const docs = epicPage.locator('[data-epic-doc]');
    const dismissForm = async (kind: 'epic' | 'task') => {
      const form = small.locator(`[data-new-form="${kind}"]`);
      await form.waitFor();
      // A tooltip on Close or Save as draft would take Escape.
      await small.mouse.move(0, 0);
      await small.locator('[role="tooltip"]:popover-open').waitFor({ state: 'detached' });
      await pressKey(small, 'Escape');
      await form.waitFor({ state: 'hidden' });
      await small.locator('[data-new-dialog]').waitFor({ state: 'hidden' });
    };
    for (const [width, side] of [
      [390, 'below'],
      [320, 'below'],
      [1400, 'beside'],
    ] as const) {
      await small.setViewportSize({ width, height: 800 });
      // A fresh load, as crossing 768px moves the page in steps.
      const newEpic = small.getByRole('button', { name: 'New epic', exact: true });
      if (width === 320) {
        await small.goto(`${url}/epics`);
        const row = small.locator(`[data-epic-row="${id}"]`);
        await row.waitFor();
        await newEpic.click();
        await dismissForm('epic');
        await row.click();
      } else {
        await small.goto(`${url}/epics/${id}`);
      }
      await newEpic.waitFor();
      await epicPage.waitFor();
      await settled(small);
      const group = epicPage.getByRole('group', { name: 'Epic actions' });
      const create = epicPage.getByRole('button', { name: 'New task', exact: true });
      await create.waitFor();
      const bounds = await group.getByRole('button').evaluateAll((buttons) =>
        buttons.map((button) => {
          const { left, right, top, width, height } = button.getBoundingClientRect();
          return {
            top,
            fits:
              left >= 0 &&
              right <= innerWidth &&
              button.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
          };
        }),
      );
      assert(
        bounds.every((b) => b.fits),
        JSON.stringify(bounds),
      );
      if (width === 320) assert(new Set(bounds.map((b) => b.top)).size > 1);
      await newEpic.click();
      await dismissForm('epic');
      await epicPage.getByRole('button', { name: 'Start planner', exact: true }).click();
      const planner = small.getByRole('dialog', { name: 'Start planner' });
      await expectRepoField(planner, side, `the planner dialog at ${width}px`);
      await pressKey(small, 'Escape');
      await planner.waitFor({ state: 'hidden' });
      for (const [binding, form] of [
        ['T', 'task'],
        ['E', 'epic'],
        ['W', 'workspace'],
      ]) {
        await pressKey(small, 'Control+a');
        await pressKey(small, binding);
        const shown = small.locator(`[data-new-form="${form}"]`);
        await shown.waitFor();
        await expectRepoField(shown, side, `${form} at ${width}px`);
        await pressKey(small, 'Escape');
        await small.locator('[data-new-dialog]').waitFor({ state: 'hidden' });
      }

      await epicPage.getByRole('tab', { name: /^Docs/ }).click();
      await epicPage.getByRole('tab', { name: /Docs/, selected: true }).waitFor();
      await create.click();
      const presetEpic = small.getByRole('combobox', { name: 'Epic' }).getByText(`E${id} Narrow`);
      await presetEpic.waitFor();
      const kept = small.locator('[data-new-form="task"]');
      const keptTitle = kept.getByRole('textbox', { name: 'Title' });
      await keptTitle.fill('Never created');
      await dismissForm('task');
      await pressKey(small, 'Control+a');
      await pressKey(small, 'T');
      await kept.waitFor();
      assert.equal(await keptTitle.inputValue(), 'Never created');
      // The epic it opened with again: nothing to ask.
      assert.equal(await kept.locator('[data-preset-conflict]').count(), 0);
      await kept.getByRole('button', { name: 'Discard', exact: true }).click();
      const alert = small.getByRole('alertdialog');
      await alert.getByRole('button', { name: 'Discard' }).click();
      await alert.waitFor({ state: 'hidden' });
      assert.equal(await keptTitle.inputValue(), '');
      await presetEpic.waitFor();
      await dismissForm('task');
      await epicPage.getByRole('tab', { name: /Docs/, selected: true }).waitFor();
      await epicPage.locator(`[data-epic-doc="${long}"]`).waitFor();
      await settled(small);
      const rows = await docs.evaluateAll((all) =>
        all.map((row) => {
          const name = row.querySelector('[data-page-action="epic-doc-open"]')!;
          const text = document.createTreeWalker(name, NodeFilter.SHOW_TEXT).nextNode()!;
          // The name may break after a slash or hyphen, not within a word.
          const broken = [...text.textContent!.matchAll(/[^/-]+/g)].filter((word) => {
            const range = document.createRange();
            range.setStart(text, word.index);
            range.setEnd(text, word.index + word[0].length);
            return range.getClientRects().length !== 1;
          });
          const box = (el: Element) => el.getBoundingClientRect().toJSON() as DOMRect;
          // The token count, Compact, and Included, each with its label.
          const ends = row.querySelector('[data-epic-doc-tokens]')!.parentElement!;
          // Rendered ones: a tooltip's hidden parts aren't.
          const controls = [...ends.children].filter((el) => el.getClientRects().length > 0);
          // The name and first line: the column beside or above the controls.
          let column: Element = name;
          while (!column.parentElement!.contains(ends)) column = column.parentElement!;
          const { paddingLeft, paddingRight } = getComputedStyle(row);
          const outer = box(row);
          return {
            path: row.getAttribute('data-epic-doc'),
            broken: broken.map(([word]) => word),
            text: box(column),
            row: {
              left: outer.left + parseFloat(paddingLeft),
              right: outer.right - parseFloat(paddingRight),
              bottom: outer.bottom,
            },
            controls: controls.map(box),
          };
        }),
      );
      assert.deepEqual(rows.map((row) => row.path).sort(), ['index.md', 'log.md', long].sort());
      // Beside a large count's badge too.
      const compactAll = epicPage.getByRole('button', { name: 'Compact all' });
      await epicPage.locator('[data-epic-docs] [data-epic-tokens] [data-badge]').first().waitFor();
      const cut = await compactAll.evaluate((el) =>
        [el, ...el.querySelectorAll('*')].some((part) => part.clientWidth > 0 && part.scrollWidth > part.clientWidth),
      );
      assert(!cut, `Compact all is cut off at ${width}px`);
      for (const row of rows) {
        const what = `${row.path} at ${width}px: ${JSON.stringify(row)}`;
        assert.deepEqual(row.broken, [], what);
        assert.equal(row.controls.length, 3, what);
        assert(
          row.controls.every((c) => c.left >= row.row.left - 0.5 && c.right <= row.row.right + 0.5 && c.bottom <= row.row.bottom),
          what,
        );
        // One line of controls, below the text or beside it.
        const middles = row.controls.map((c) => (c.top + c.bottom) / 2);
        assert(Math.max(...middles) - Math.min(...middles) <= 2, what);
        assert(
          row.controls.every((c) => (side === 'below' ? c.top >= row.text.bottom : c.left >= row.text.right)),
          what,
        );
      }
    }

    // A focused action that goes away leaves focus on the epic, and Tab goes on to the first one left.
    const actions = epicPage.getByRole('group', { name: 'Epic actions' });
    const names = async () => (await actions.getByRole('button').allInnerTexts()).map((name) => name.trim());
    assert.deepEqual(await names(), ['New task', 'Start all', 'Cancel all', 'Close']);
    const startAll = actions.getByRole('button', { name: 'Start all', exact: true });
    await startAll.focus();
    const deleted = await fetch(`${url}/api/tasks/${drafted.id}/action`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'delete' }),
    });
    assert(deleted.ok, await deleted.text());
    await startAll.waitFor({ state: 'detached' });
    await waitForAsync(small, () => !!document.activeElement?.matches('[data-page-section="detail"]'));
    assert.deepEqual(await names(), ['New task', 'Close', 'Delete']);
    await pressKey(small, 'Tab');
    assert(await hasFocus(actions.getByRole('button', { name: 'New task', exact: true })));
    await small.close();
  });

  await step("a blocked task's dependencies, by keyboard", async () => {
    const downstream = (await store('tasks')).find((t) => t.title === 'Downstream')!;
    assert.equal(downstream.phase, 'blocked');
    await page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { taskPath } = await import('/src/lib/views.ts' as string);
      useStore.getState().navigateFn(taskPath(id));
    }, downstream.id);
    const detail = page.locator(`[data-task-detail="${downstream.id}"]`);
    const picker = detail.locator('[data-dependency-add] [role="combobox"]');
    await picker.waitFor();
    await detail.locator('[data-dependency-add] [data-submit-hint]').getByText('add').waitFor();
    // The detail's keys are task T45's; here, the picker by focus.
    await picker.focus();
    await type('oth');
    await page.getByRole('listbox').getByRole('option', { name: `T${other} Other` }).waitFor();
    await press('ArrowDown');
    // Outside a form, Mod+Enter adds the highlighted task, as Enter does.
    await press(`${mod}+Enter`);
    await detail.locator(`[data-task-dependency="${other}"]`).waitFor();
    await page.getByRole('listbox').waitFor({ state: 'hidden' });
    await expectFocus(picker, 'the dependency picker');
    await poll(async () => (await store('tasks')).find((t) => t.id === downstream.id)?.dependencies.length === 2);
    // The picker is a field, with its rows' remove buttons: every other button there has a key.
    await expectActionKeys(page);
    // Removing one leaves focus on the picker, though its row goes only once the server agrees.
    const remove = detail.getByRole('button', { name: `Don't wait for T${other}` });
    await tabTo(remove, `T${other}'s remove button`, { back: true });
    await press('Enter');
    await detail.locator(`[data-task-dependency="${other}"]`).waitFor({ state: 'detached' });
    await expectFocus(picker, 'the dependency picker');
    assert.deepEqual(
      (await store('tasks')).find((t) => t.id === downstream.id)?.dependencies,
      [{ task: upstream, on_cancel: 'unblock' }],
    );
  });

  await step('add review, by keyboard', async () => {
    // Its repository is missing, so it waits for the user, where stages can still be added.
    await poll(async () => (await store('tasks')).find((t) => t.id === upstream)?.attention, {
      timeout: 30_000,
      message: 'the upstream task never failed its setup',
    });
    await page.evaluate(async (id) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { taskPath } = await import('/src/lib/views.ts' as string);
      useStore.getState().navigateFn(taskPath(id));
    }, upstream);
    const detail = page.locator(`[data-task-detail="${upstream}"]`);
    const add = detail.getByRole('button', { name: 'Add review' });
    await add.waitFor();
    // The detail's keys are task T45's; here, the button by focus.
    await add.focus();
    await press('Enter');
    const review = page.getByRole('dialog', { name: `Add a review stage to task T${upstream}` });
    await review.waitFor();
    await settled(page);
    const reviewer = review.getByRole('combobox', { name: /reviewer agent$/ });
    await expectFocus(reviewer, "the stage's reviewer");
    await tabOrder(review, 'the add review dialog');
    await review.locator('[data-submit-hint]').getByText('add stage').waitFor();
    const stages = (await store('tasks')).find((t) => t.id === upstream)!.stages.length;
    await pick(reviewer, 'Codex');
    await tabTo(review.getByRole('combobox', { name: 'Fixes' }), 'Fixes');
    await pick(review.getByRole('combobox', { name: 'Fixes' }), 'Reviewer fixes', ' ');
    await press(`${mod}+Enter`);
    await review.waitFor({ state: 'hidden' });
    const task = (await poll(async () => {
      const task = (await store('tasks')).find((t) => t.id === upstream);
      return task?.stages.length === stages + 1 ? task : null;
    }))!;
    assert.equal(task.stages[stages].reviewer?.cli, 'codex');
    assert.equal(task.stages[stages].fixer, 'reviewer');
  });

  await lateAnswerChecks(browser);

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  rmSync(parent, { recursive: true, force: true });
}
console.log('Page forms browser tests passed.');
process.exit(0);
