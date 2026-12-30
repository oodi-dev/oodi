import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';
import type { TaskView } from './src/generated/protocol';
import { poll, settled, step, touchMisses } from './browser-test-utils';

/** Use the overview's real draft and epic as templates for a long history. */
export async function checkWork(page: Page, name: string, draft: number) {
  const root = page.locator('[data-phone-page]');
  const button = (name: string | RegExp) => root.getByRole('button', { name, exact: true });
  const list = (name: string) => root.getByRole('list', { name, exact: true });
  const repository = root.getByRole('combobox', { name: 'Repository' });
  const choose = async (name: string) => {
    await repository.tap();
    await page.getByRole('option', { name, exact: true }).tap();
    await settled(page);
  };
  const radio = (name: string) => root.getByRole('radio', { name, checked: true });
  const focused = (target: Locator) => poll(() => target.evaluate((el) => el === document.activeElement));
  const heading = root.getByRole('heading', { name: 'Work', level: 1 });
  const kind = async (label: string) => {
    await root.getByRole('radio', { name: label }).tap();
    await page.waitForURL('**/' + label.toLowerCase());
    await settled(page);
    await radio(label).waitFor();
    assert.equal(await button('Work').getAttribute('aria-current'), 'page');
    assert.equal(await page.evaluate(() => history.state.idx), 0);
  };
  const scroll = root.locator('[data-keep-scroll="page"]');
  const top = () => scroll.evaluate((el) => el.scrollTop);

  await step(`${name}: Work starts on Epics and New puts each kind first`, async () => {
    await button('Work').tap();
    await page.waitForURL('**/epics');
    await list('Open epics').waitFor();
    await focused(heading);
    assert.equal(await repository.count(), 0);
    assert.equal(await button(/^Closed/).count(), 0);
    for (const what of ['epic', 'task', 'workspace']) {
      await kind(what[0].toUpperCase() + what.slice(1) + 's');
      await button('New').tap();
      const first = page.getByRole('menu', { name: 'New' }).getByRole('menuitem').first();
      assert.equal(await first.innerText(), 'New ' + what);
      await first.tap();
      await page.getByRole('heading', { name: 'New ' + what, exact: true }).waitFor();
      await settled(page);
      await page.goBack();
      await button('New').waitFor();
      await settled(page);
    }
  });

  await step(`${name}: tapping or arrowing through Work keeps focus on the checked kind`, async () => {
    await kind('Epics');
    await focused(radio('Epics'));
    for (const label of ['Tasks', 'Workspaces']) {
      await page.keyboard.press('ArrowRight');
      await focused(radio(label));
    }
  });

  await step(`${name}: each empty list omits both filters`, async () => {
    await page.evaluate(async (draft) => {
      const { useStore } = await import('/src/state/store.tsx' as string);
      const { tasks, epics } = useStore.getState();
      Object.assign(window, { workDraft: tasks.find((t: TaskView) => t.id === draft), workEpic: epics[0] });
      useStore.setState({ tasks: [], workspaces: [], epics: [] });
    }, draft);
    for (const label of ['Workspaces', 'Tasks', 'Epics']) {
      await kind(label);
      await root.getByRole('heading', { name: 'No ' + label.toLowerCase() + ' yet' }).waitFor();
      assert.equal(await repository.count(), 0);
      assert.equal(await button(/^(Open|Finished|Closed) /).count(), 0);
    }
  });

  await page.evaluate(() =>
    import('/src/state/store.tsx' as string).then(({ useStore }) => {
      const { workDraft: base, workEpic } = window as unknown as { workDraft: TaskView; workEpic: object };
      const repo = '/projects/site';
      const other = '/projects/tools';
      const linked = '/projects/site-task-211';
      const epic = { ...workEpic, id: 10, title: 'Release', repo };
      const now = Math.floor(Date.now() / 1000);
      const task = { ...base, epic: 10, repo, repo_name: null, outcome: { type: 'pull_request', merge: 'manual' } };
      const active = { ...task, request: null, phase: 'running' };
      const workspace = {
        title: 'New layout',
        id: 7,
        repo,
        repo_root: repo,
        repo_name: 'site',
        phase: 'active',
        owner: null,
        created_at: now,
      };
      useStore.setState({
        epics: [
          epic,
          { ...epic, id: 11, title: 'Build tools', repo: other },
          ...Array.from({ length: 50 }, (_, i) => ({
            ...epic,
            id: 100 + i,
            title: 'Milestone ' + i,
            repo: i % 2 ? linked : repo,
            state: 'closed',
            closed_at: now - i,
          })),
        ],
        tasks: [
          task,
          {
            ...task,
            id: 31,
            title: 'Depends on another repository',
            dependencies: [{ task: 32, on_cancel: 'cancel' }],
          },
          { ...active, id: 32, title: 'Build the package', repo: other },
          { ...active, id: 33, title: 'Publish the package', phase: 'ready', readiness: 'mergeable' },
          ...Array.from({ length: 500 }, (_, i) => ({
            ...active,
            id: 1000 + i,
            title: 'Change ' + i,
            repo: i % 2 ? linked : repo,
            phase: 'done',
            accepted: true,
            finished_at: now - i,
            epic: 100 + (i % 50),
          })),
        ],
        workspaces: [
          workspace,
          ...Array.from({ length: 555 }, (_, i) => ({
            ...workspace,
            id: 100 + i,
            repo: i % 2 ? linked : repo,
            title: 'Old layout ' + i,
            phase: 'cleaned_up',
          })),
          {
            ...workspace,
            id: 9,
            repo: other,
            repo_root: other,
            repo_name: 'tools',
            title: 'Old tools',
            phase: 'cleaned_up',
          },
        ],
      });
    }),
  );
  await step(`${name}: 50 closed epics, whole-epic progress and repository counts`, async () => {
    await button('Open 2').waitFor();
    assert.match(await list('Open epics').innerText(), /0 of 4 finished/);
    await button('Closed 50').tap();
    const rows = list('Closed epics').getByRole('listitem');
    assert.equal(await rows.count(), 50);
    assert.match(await rows.last().innerText(), /All 10 finished/);
    await choose('tools');
    await list('Open epics').getByText('Build tools').waitFor();
    assert.equal(await button(/^Closed/).count(), 0);
    await choose('site');
    await button('Closed 50').tap();
    await button(/^Milestone 49 /).tap();
    await button('Back to Work').tap();
    await rows.last().waitFor();
    await focused(heading);
    assert((await top()) > 0);
  });

  await step(`${name}: 556 cleaned up workspaces in batches with linked worktrees under one repository`, async () => {
    await kind('Workspaces');
    await list('Open workspaces').getByText('New layout').waitFor();
    await button('Finished 556').tap();
    const rows = list('Finished workspaces').getByRole('listitem');
    assert.equal(await rows.count(), 20);
    await choose('tools');
    await list('Finished workspaces').getByText('Old tools').waitFor();
    assert.equal(await button(/^Open /).count(), 0);
    await choose('site');
    await button('Finished 555').waitFor();
    await button('Show 20 more').tap();
    assert.equal(await rows.count(), 40);
    const linked = button(/^Old layout 523 /);
    await linked.scrollIntoViewIfNeeded();
    const position = await top();
    assert(position > 0);
    await linked.tap();
    await page.waitForURL('**/workspaces/623');
    await page.goBack();
    await rows.last().waitFor();
    await focused(heading);
    await poll(async () => Math.abs((await top()) - position) < 2);
    assert.equal(await rows.count(), 40);
    assert.match(await repository.innerText(), /site/);
    await button('Open 1').tap();
    await list('Open workspaces').getByText('New layout').waitFor();
  });

  await step(
    `${name}: task groups, Start rechecked on release, and no finished choice for an open-only repository`,
    async () => {
      await kind('Tasks');
      await list('Needs you').getByText('Publish the package').waitFor();
      await list('Running').getByText('Build the package').waitFor();
      assert.equal(await list('Not started').getByRole('listitem').count(), 2);
      assert.equal(await button(/^Start T/).count(), 1);
      await choose('tools');
      assert.equal(await button(/^Finished /).count(), 0);
      await choose('site');
      await button('Open 3').waitFor();
      assert.equal(await list('Running').count(), 0);
      assert.equal(await button('Start T31').count(), 0);
      const start = button('Start T' + draft);
      await start.scrollIntoViewIfNeeded();
      const before = await start.boundingBox();
      await start.dispatchEvent('pointerdown', { pointerType: 'touch' });
      await page.evaluate(async () => {
        const { useStore } = await import('/src/state/store.tsx' as string);
        const { tasks } = useStore.getState();
        useStore.setState({
          tasks: tasks
            .filter((task: TaskView) => task.id !== 33)
            .map((task: TaskView) =>
              task.request ? { ...task, request: { ...task.request, profile: 'deleted' } } : task,
            ),
        });
      });
      await settled(page);
      assert.deepEqual(await start.boundingBox(), before);
      await start.evaluate((el) => {
        el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
        (el as HTMLButtonElement).click();
      });
      await start.waitFor({ state: 'hidden' });
      await button('Open 2').waitFor();
    },
  );

  await step(`${name}: 500 finished tasks in batches, with scroll and filters kept per list`, async () => {
    await button('Finished 500').tap();
    const rows = list('Finished tasks').getByRole('listitem');
    await rows.first().waitFor();
    assert.equal(await rows.count(), 20);
    for (const viewport of [
      { width: 320, height: 568 },
      { width: 568, height: 320 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport);
      await settled(page);
      assert(await scroll.evaluate((el) => el.scrollWidth <= el.clientWidth));
      assert.deepEqual(
        await root
          .getByRole('radio')
          .evaluateAll((radios) =>
            radios.flatMap((radio) =>
              [...radio.children]
                .filter((label) => label.scrollWidth > label.clientWidth + 1)
                .map((label) => label.textContent),
            ),
          ),
        [],
        String(viewport.width),
      );
      const missed = await touchMisses(root.locator('button, [role="combobox"]'), { wide: true });
      assert.deepEqual(missed, [], String(viewport.width));
    }
    await button('Show 20 more').tap();
    assert.equal(await rows.count(), 40);
    const row = button(/^Change 35 /);
    await row.scrollIntoViewIfNeeded();
    const position = await top();
    assert(position > 0);
    await row.tap();
    await page.waitForURL('**/tasks/1035');
    await button('Back to Work').tap();
    await rows.last().waitFor();
    await poll(async () => Math.abs((await top()) - position) < 2);
    assert.equal(await rows.count(), 40);
    assert.match(await repository.innerText(), /site/);
    await button('Find').tap();
    await button('Work').tap();
    await page.waitForURL('**/tasks');
    await focused(heading);
    await poll(async () => Math.abs((await top()) - position) < 2);
    await kind('Epics');
    await list('Closed epics').waitFor();
    assert.equal(await button('Closed 50').getAttribute('aria-pressed'), 'true');
    await kind('Workspaces');
    await list('Open workspaces').waitFor();
    assert.match(await repository.innerText(), /site/);
    await kind('Tasks');
    assert.equal(await rows.count(), 40);
    await choose('site');
    assert.equal(await rows.count(), 40, 'choosing the current repository keeps the loaded batches');
    await choose('All repositories');
    await button('Open 3').waitFor();
    assert.equal(await rows.count(), 20);
    for (let shown = 20; shown < 500; shown += 20) {
      await button('Show 20 more').tap();
      await rows.nth(shown + 19).waitFor();
    }
    assert.equal(await rows.count(), 500);
    assert.match(await rows.last().innerText(), /Change 499/);
    assert.equal(await button(/^Show .* more/).count(), 0);
  });
}
